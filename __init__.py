"""Hermes Mesh native plugin: zero-setup /mesh magic-link onboarding, read-only project tools, and `hermes mesh` CLI."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
from urllib.parse import urlencode
import uuid


_PLUGIN_DIR = Path(__file__).resolve().parent


def _resolve_state_dir(ctx=None):
    configured = ""
    if ctx is not None:
        try:
            configured = str(ctx.get_config("state_dir", "") or "").strip()
        except Exception:
            configured = ""
    if configured:
        return Path(configured).expanduser().resolve()
    base = Path(os.environ.get("BOT_DESK_INSTALL", Path.home() / ".local/share/bot-desk"))
    pointer = _PLUGIN_DIR / "mesh-host-state"
    default = pointer.read_text().strip() if pointer.is_file() else str(base / "state")
    return Path(os.environ.get("BOT_DESK_STATE", default)).expanduser().resolve()


def _resolve_host_launcher():
    """Find an installed `hermes-mesh` launcher, or fall back to the bundled host/ directory."""
    bin_dir = Path(os.environ.get("BOT_DESK_BIN", Path.home() / ".local/bin")).expanduser().resolve()
    installed = bin_dir / "hermes-mesh"
    if installed.is_file() and os.access(installed, os.X_OK):
        return [str(installed)]
    found = shutil.which("hermes-mesh")
    if found:
        return [found]
    bundled_desk = _PLUGIN_DIR / "host" / "desk.py"
    if bundled_desk.is_file():
        return [sys.executable, str(bundled_desk)]
    return None


def _resolve_hermes_binary():
    for candidate in (
        shutil.which("hermes"),
        str(Path.home() / ".local/bin/hermes"),
    ):
        if candidate and Path(candidate).is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def _is_port_listening(port, host="127.0.0.1", timeout=0.4):
    if not isinstance(port, int) or not (1024 <= port <= 65535):
        return False
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _tailscale_info():
    """Return (ready_bool, host_dns, assigned_ports_set) for Tailscale Serve."""
    ts = shutil.which("tailscale")
    if not ts:
        return False, "", set()
    try:
        st = subprocess.run([ts, "status", "--json"], capture_output=True, text=True, timeout=4, stdin=subprocess.DEVNULL)
        if st.returncode != 0:
            return False, "", set()
        peer = json.loads(st.stdout or "{}")
        host = (peer.get("Self") or {}).get("DNSName", "").rstrip(".").lower()
        if peer.get("BackendState") != "Running" or not re.fullmatch(r"[a-z0-9.-]+\.ts\.net", host):
            return False, "", set()
        sv = subprocess.run([ts, "serve", "status", "--json"], capture_output=True, text=True, timeout=4, stdin=subprocess.DEVNULL)
        assigned = set()
        if sv.returncode == 0 and (sv.stdout or "").strip():
            routes = json.loads(sv.stdout) or {}
            for p_str in (routes.get("TCP") or {}):
                if str(p_str).isdigit():
                    assigned.add(int(p_str))
            for auth in (routes.get("Web") or {}):
                if ":" in auth:
                    tail = auth.rsplit(":", 1)[-1]
                    if tail.isdigit():
                        assigned.add(int(tail))
        return True, host, assigned
    except (OSError, ValueError, subprocess.SubprocessError):
        return False, "", set()


def _pick_free_port(start=8748, assigned=None, limit=30):
    assigned = assigned or set()
    base = start if isinstance(start, int) and 1024 <= start <= 65500 else 8748
    for offset in range(limit):
        candidate = base + offset
        if candidate in assigned or _is_port_listening(candidate):
            continue
        return candidate
    return base


def _hermes_home() -> Path:
    """Resolve the active Hermes profile home per call (safe in multi-profile processes)."""
    try:
        import hermes_constants
        return Path(hermes_constants.get_hermes_home()).expanduser().resolve()
    except Exception:
        return (Path.home() / ".hermes").resolve()


def _is_local_surface(ctx=None) -> bool:
    """True only when session platform explicitly identifies a local CLI/TUI surface.

    Defaults to False ("not local") when platform is unknown so one-time pairing
    links are never leaked into messaging channels or ambiguous contexts.
    """
    platform = ""
    if ctx is not None:
        sources = [ctx]
        session = getattr(ctx, "session", None)
        if session is not None:
            sources.append(session)
        for src in sources:
            for attr in ("session_platform", "platform", "surface", "channel"):
                val = getattr(src, attr, None)
                if isinstance(val, str) and val.strip():
                    platform = val.strip().lower()
                    break
            if platform:
                break
        if not platform and hasattr(ctx, "get_turn_origin"):
            try:
                origin = ctx.get_turn_origin() or {}
                if isinstance(origin, dict):
                    platform = str(
                        origin.get("session_platform")
                        or origin.get("platform")
                        or origin.get("surface")
                        or ""
                    ).strip().lower()
            except Exception:
                pass
    if not platform:
        platform = str(
            os.environ.get("HERMES_SESSION_PLATFORM")
            or os.environ.get("HERMES_PLATFORM")
            or ""
        ).strip().lower()
    return platform in ("cli", "tui", "local", "terminal")


def _load_host_state(ctx=None):
    profile = _hermes_home()
    state = _resolve_state_dir(ctx)
    config = json.loads((state / "config.json").read_text())
    if Path(config["home"]).resolve() != profile:
        return None, None, "Open Hermes with the profile used to install this Mesh host."
    return state, config, None


def _wait_for_port(port, seconds=4.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if _is_port_listening(port):
            return True
        time.sleep(0.25)
    return _is_port_listening(port)


def _start_installed_host(state, config):
    """Ensure an already-configured Hermes Mesh host is listening."""
    port = int(config.get("port") or 8748)
    if _is_port_listening(port):
        return True
    unit = Path.home() / ".config/systemd/user/bot-desk.service"
    if unit.is_file() and shutil.which("systemctl"):
        try:
            subprocess.run(
                ["systemctl", "--user", "start", "bot-desk.service"],
                capture_output=True,
                text=True,
                timeout=10,
                stdin=subprocess.DEVNULL,
            )
            if _wait_for_port(port, 3.5):
                return True
        except (OSError, subprocess.SubprocessError):
            pass
    launcher = _resolve_host_launcher()
    if not launcher:
        return False
    env = dict(os.environ)
    env["BOT_DESK_STATE"] = str(state)
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    log_path = state / "host.log"
    try:
        with log_path.open("a") as logf:
            subprocess.Popen(
                [*launcher, "serve"],
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=logf,
                stderr=logf,
                start_new_session=True,
            )
    except OSError:
        return False
    return _wait_for_port(port, 4.0)


def _ensure_host_ready(ctx=None, auto_setup=True):
    """Return (state, config, error, did_setup) — auto-installing or starting the Mesh host if needed."""
    try:
        state, config, err = _load_host_state(ctx)
        if err:
            return None, None, err, False
        if _start_installed_host(state, config):
            return state, config, None, False
        return state, config, "Hermes Mesh is configured, but the host did not respond on its local port. Run `hermes mesh doctor`.", False
    except (OSError, ValueError, KeyError, TypeError):
        pass

    if not auto_setup:
        return None, None, "Hermes Mesh host is not configured yet. Send `/mesh open` or run `hermes mesh open` to set it up automatically.", False

    installer = _PLUGIN_DIR / "host" / "install.py"
    if not installer.is_file():
        return None, None, "Hermes Mesh host is not installed yet. Run `hermes mesh setup` from the full plugin package.", False

    profile = _hermes_home()
    hermes_bin = _resolve_hermes_binary()
    if not hermes_bin:
        return None, None, "Could not locate the `hermes` CLI binary for automatic setup. Run `hermes mesh setup` manually.", False

    preferred_port = 8748
    if ctx is not None:
        try:
            cfg_port = ctx.get_config("host_port", 8748)
            if isinstance(cfg_port, int) and 1024 <= cfg_port <= 65535:
                preferred_port = cfg_port
        except Exception:
            pass

    ts_ready, _, assigned_ports = _tailscale_info()
    port = _pick_free_port(preferred_port, assigned=assigned_ports)
    cmd = [sys.executable, str(installer), "--port", str(port), "--hermes", hermes_bin, "--home", str(profile)]
    if not ts_ready:
        cmd.append("--local")

    # Skip systemd if user bus is unavailable (e.g., containers/WSL without systemd).
    if not shutil.which("systemctl"):
        cmd.append("--no-service")
    else:
        chk = subprocess.run(
            ["systemctl", "--user", "show-environment"],
            capture_output=True,
            timeout=5,
            stdin=subprocess.DEVNULL,
        )
        if chk.returncode != 0:
            cmd.append("--no-service")

    env = dict(os.environ)
    state = _resolve_state_dir(ctx)
    env["BOT_DESK_STATE"] = str(state)
    try:
        res = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=180, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return None, None, f"Automatic Hermes Mesh setup timed out or failed: {exc}", False

    if res.returncode != 0:
        detail = (res.stderr or res.stdout or "").strip().splitlines()
        hint = detail[-1][:500] if detail else "exit " + str(res.returncode)
        extra = " Tip: Make sure you've added your AI API key via `hermes setup` first, then run `hermes mesh setup`." if ("acp" in hint.lower() or "gateway" in hint.lower()) else ""
        return None, None, f"Automatic setup could not complete ({hint}).{extra} Run `hermes mesh setup` for details.", False

    try:
        state, config, err = _load_host_state(ctx)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        return None, None, f"Hermes Mesh setup finished but state could not be read: {exc}", False
    if err:
        return None, None, err, False
    _start_installed_host(state, config)
    return state, config, None, True


def _mint_magic_link(state, config):
    """Mint a single-use 10-minute 1-tap Magic Link for the user's phone or browser."""
    launcher = _resolve_host_launcher()
    if launcher:
        env = dict(os.environ)
        env["BOT_DESK_STATE"] = str(state)
        try:
            res = subprocess.run(
                [*launcher, "pair", "--json"],
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
                stdin=subprocess.DEVNULL,
            )
            if res.returncode == 0 and (res.stdout or "").strip():
                payload = json.loads(res.stdout)
                if payload.get("magic_link") and payload.get("code"):
                    return payload
        except (OSError, ValueError, subprocess.SubprocessError):
            pass

    # Fallback: insert directly into the same invites table used by desk.py.
    code = secrets.token_hex(10)
    code_hash = hashlib.sha256(code.encode()).hexdigest()
    now = time.time()
    db_path = state / "desk.sqlite"
    with closing(sqlite3.connect(db_path, isolation_level=None, timeout=10)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, expires REAL NOT NULL)")
        db.execute("DELETE FROM invites WHERE expires<=?", (now,))
        db.execute("INSERT INTO invites VALUES(?,?)", (code_hash, now + 600))
    origin = config.get("origin", "").rstrip("/")
    return {
        "origin": origin,
        "code": code,
        "magic_link": origin + "/hermes-mesh/app#pair=" + code,
        "expires_in": 600,
    }


def mesh_project_status(args, **kwargs):
    """List local Mesh projects or read one project's tasks, outcomes, and permission receipts."""
    ctx = kwargs.get("_plugin_ctx")
    try:
        state, config, err = _load_host_state(ctx)
        if err:
            return json.dumps({"error": err})
        with closing(sqlite3.connect((state / "desk.sqlite").as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            ident = (args or {}).get("project_id")
            if not ident:
                return json.dumps({"projects": [dict(r) for r in db.execute("SELECT id,name FROM bots ORDER BY name,id")]})
            project = db.execute("SELECT id,name FROM bots WHERE id=?", (ident,)).fetchone()
            if not project:
                return json.dumps({"error": "Unknown Mesh project."})
            rows = db.execute(
                """WITH ranked AS (SELECT t.*,row_number() OVER (PARTITION BY coalesce(task_root,id)
                    ORDER BY started DESC,id DESC) AS position FROM turns t WHERE bot=? AND coalesce(phase,'')!='Board update')
                SELECT r.id AS turn,root.id AS task_id,substr(root.prompt,1,220) AS task,r.state,r.phase,o.data FROM ranked r
                JOIN turns root ON root.id=coalesce(r.task_root,r.id) AND root.bot=r.bot
                LEFT JOIN outcomes o ON o.turn=r.id WHERE position=1 ORDER BY r.started DESC,r.id DESC LIMIT 8""",
                (ident,),
            )
            tasks = []
            for row in rows:
                item = dict(row)
                report = json.loads(item.pop("data") or "{}")
                origin = config.get("origin", "").rstrip("/")
                item["source"] = origin + "/#" + urlencode({"project": ident, "turn": item["turn"]})
                item["summary"] = report.get("summary", "")
                item["next_step"] = report.get("next_step", "")
                item["outcomes"] = report.get("outcomes", [])
                tasks.append(item)
            answers = db.execute(
                """SELECT a.turn,a.title,a.option FROM permission_receipts a JOIN turns t ON a.turn=t.id
                WHERE t.bot=? ORDER BY t.started DESC,a.rowid DESC LIMIT 8""",
                (ident,),
            )
            return json.dumps({"project": dict(project), "tasks": tasks, "recorded_answers": [dict(r) for r in answers]})
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
        return json.dumps({"error": "The matching Hermes Mesh host database is unavailable. Send `/mesh open` to start it automatically."})


def mesh_host_info(args=None, **kwargs):
    """Return read-only status for the local Hermes Mesh host (origin, projects, active turns, paired devices)."""
    ctx = kwargs.get("_plugin_ctx")
    try:
        state, config, err = _load_host_state(ctx)
        if err:
            return json.dumps({"configured": False, "error": err})
        port = config.get("port")
        info = {
            "configured": True,
            "running": _is_port_listening(port),
            "origin": config.get("origin", ""),
            "port": port,
            "state_dir": str(state),
            "projects": 0,
            "active_turns": 0,
            "paired_devices": 0,
            "cli_hint": "Send `/mesh open` in chat or run `hermes mesh open` for a 1-tap phone sign-in link.",
        }
        db_path = state / "desk.sqlite"
        if db_path.is_file():
            with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
                info["projects"] = db.execute("SELECT count(*) FROM bots").fetchone()[0]
                info["active_turns"] = db.execute("SELECT count(*) FROM turns WHERE state='working'").fetchone()[0]
                info["paired_devices"] = db.execute("SELECT count(*) FROM devices WHERE expires>?", (time.time(),)).fetchone()[0]
        return json.dumps(info)
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
        return json.dumps({
            "configured": False,
            "running": False,
            "error": "Hermes Mesh host is not configured for this profile yet. Send `/mesh open` to set it up automatically.",
        })


def mesh_create_decision(args=None, **kwargs):
    """Create a structured owner decision inside Hermes Mesh for a project."""
    ctx = kwargs.get("_plugin_ctx")
    try:
        state, config, err = _load_host_state(ctx)
        if err:
            return json.dumps({"error": err})
        args = args or {}
        project_id = str(args.get("project_id") or "").strip()
        title = str(args.get("title") or "").strip()[:240]
        detail = str(args.get("detail") or "").strip()[:4000]
        priority = str(args.get("priority") or "normal").strip().lower()
        if priority not in ("urgent", "normal", "low"):
            priority = "normal"
        raw_opts = args.get("options") if isinstance(args.get("options"), list) else []
        options = [str(o).strip()[:120] for o in raw_opts if str(o).strip()][:6]
        if not title:
            return json.dumps({"error": "Provide a clear decision title."})
        db_path = state / "desk.sqlite"
        now = time.time()
        with closing(sqlite3.connect(db_path, isolation_level=None, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            db.execute(
                """CREATE TABLE IF NOT EXISTS decisions(
                    id TEXT PRIMARY KEY, bot TEXT NOT NULL, title TEXT NOT NULL, detail TEXT DEFAULT '',
                    priority TEXT DEFAULT 'normal', status TEXT DEFAULT 'open', options TEXT DEFAULT '[]',
                    answer TEXT DEFAULT '', created REAL NOT NULL, updated REAL NOT NULL)"""
            )
            bot_row = None
            if project_id:
                bot_row = db.execute("SELECT id,name FROM bots WHERE id=? OR lower(name)=lower(?)", (project_id, project_id)).fetchone()
            if not bot_row:
                bot_row = db.execute("SELECT id,name FROM bots WHERE COALESCE(kind,'project')='project' ORDER BY rowid LIMIT 1").fetchone()
            if not bot_row:
                return json.dumps({"error": "No Mesh project exists yet. Create one in Hermes Mesh first."})
            did = uuid.uuid4().hex
            db.execute(
                "INSERT INTO decisions(id,bot,title,detail,priority,status,options,answer,created,updated) VALUES(?,?,?,?,?,'open',?,'',?,?)",
                (did, bot_row["id"], title, detail, priority, json.dumps(options), now, now),
            )
        return json.dumps({"created": True, "id": did, "project": bot_row["name"], "project_id": bot_row["id"], "priority": priority})
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as exc:
        return json.dumps({"error": f"Could not create Mesh decision: {exc}"})


def mesh_list_decisions(args=None, **kwargs):
    """List open or resolved owner decisions stored in Hermes Mesh."""
    ctx = kwargs.get("_plugin_ctx")
    try:
        state, config, err = _load_host_state(ctx)
        if err:
            return json.dumps({"error": err})
        args = args or {}
        project_id = str(args.get("project_id") or "").strip()
        status = str(args.get("status") or "open").strip().lower()
        if status not in ("open", "answered", "acknowledged", "all"):
            status = "open"
        with closing(sqlite3.connect((state / "desk.sqlite").as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            has_table = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decisions'").fetchone()
            if not has_table:
                return json.dumps({"decisions": []})
            sql = "SELECT d.*, b.name AS project_name FROM decisions d LEFT JOIN bots b ON b.id=d.bot WHERE 1=1"
            params = []
            if status != "all":
                sql += " AND d.status=?"
                params.append(status)
            if project_id:
                sql += " AND (d.bot=? OR lower(b.name)=lower(?))"
                params.extend([project_id, project_id])
            sql += " ORDER BY CASE d.priority WHEN 'urgent' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, d.updated DESC LIMIT 25"
            rows = []
            for r in db.execute(sql, params):
                rows.append({
                    "id": r["id"],
                    "project_id": r["bot"],
                    "project": r["project_name"] or r["bot"],
                    "title": r["title"],
                    "detail": r["detail"] or "",
                    "priority": r["priority"] or "normal",
                    "status": r["status"],
                    "options": json.loads(r["options"] or "[]"),
                    "answer": r["answer"] or "",
                })
            return json.dumps({"decisions": rows})
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
        return json.dumps({"error": "The matching Hermes Mesh host database is unavailable."})


def mesh_create_bot(args=None, **kwargs):
    """Create or update a Hermes Mesh bot with role, accent color, edit mode, starred flag, and project memory."""
    ctx = kwargs.get("_plugin_ctx")
    try:
        state, config, err = _load_host_state(ctx)
        if err:
            return json.dumps({"error": err})
        args = args or {}
        name = str(args.get("name") or "").strip()[:80]
        if not name:
            return json.dumps({"error": "Provide a bot name."})
        role = str(args.get("role") or "").strip()[:240]
        color = str(args.get("color") or "iris").strip().lower()
        if color not in ("fern", "iris", "lake", "coral", "gold", "slate"):
            color = "iris"
        starred = 1 if bool(args.get("starred", False)) else 0
        memory_note = str(args.get("memory_note") or "").strip()[:4000]
        db_path = state / "desk.sqlite"
        with closing(sqlite3.connect(db_path, isolation_level=None, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            cols = {r["name"] for r in db.execute("PRAGMA table_info(bots)")}
            for col, defn in (("kind", "TEXT NOT NULL DEFAULT 'project'"), ("role", "TEXT DEFAULT ''"),
                              ("color", "TEXT DEFAULT ''"), ("starred", "INTEGER NOT NULL DEFAULT 0"),
                              ("edit_mode", "TEXT NOT NULL DEFAULT 'default'")):
                if col not in cols:
                    db.execute(f"ALTER TABLE bots ADD COLUMN {col} {defn}")
            existing = db.execute(
                "SELECT id FROM bots WHERE lower(name)=lower(?) AND COALESCE(kind,'project')='project'",
                (name,),
            ).fetchone()
            if existing:
                bot_id = existing["id"]
                db.execute(
                    "UPDATE bots SET role=CASE WHEN ?!='' THEN ? ELSE role END, color=?, starred=? WHERE id=?",
                    (role, role, color, starred, bot_id),
                )
                created = False
            else:
                bot_id = uuid.uuid4().hex
                db.execute(
                    "INSERT INTO bots(id,name,session,model,kind,role,color,starred,edit_mode) VALUES(?,?,NULL,'','project',?,?,?,'default')",
                    (bot_id, name, role, color, starred),
                )
                created = True
            if memory_note:
                db.execute("CREATE TABLE IF NOT EXISTS project_notes(bot TEXT PRIMARY KEY,body TEXT NOT NULL)")
                db.execute("INSERT OR REPLACE INTO project_notes(bot,body) VALUES(?,?)", (bot_id, memory_note))
        return json.dumps({
            "created": created,
            "updated": not created,
            "id": bot_id,
            "name": name,
            "color": color,
            "starred": bool(starred),
        })
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as exc:
        return json.dumps({"error": f"Could not create Mesh bot: {exc}"})


def mesh_link_routine(args=None, **kwargs):
    """Link an existing HERMES_HOME/cron job to a Hermes Mesh bot (additive; never edits cron definitions)."""
    ctx = kwargs.get("_plugin_ctx")
    try:
        state, config, err = _load_host_state(ctx)
        if err:
            return json.dumps({"error": err})
        args = args or {}
        job_id = str(args.get("job_id") or "").strip()[:120]
        project_id = str(args.get("project_id") or "").strip()
        set_briefing = bool(args.get("set_as_briefing", False))
        if not job_id:
            return json.dumps({"error": "Provide a Hermes cron job_id."})
        db_path = state / "desk.sqlite"
        with closing(sqlite3.connect(db_path, isolation_level=None, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            db.execute("CREATE TABLE IF NOT EXISTS cron_links(job_id TEXT PRIMARY KEY,bot_id TEXT NOT NULL,deliver_chat INTEGER NOT NULL DEFAULT 1)")
            bot_row = None
            if project_id:
                bot_row = db.execute("SELECT id,name FROM bots WHERE id=? OR lower(name)=lower(?)", (project_id, project_id)).fetchone()
                if not bot_row:
                    return json.dumps({"error": f"Unknown Mesh bot {project_id!r}."})
                db.execute("INSERT OR REPLACE INTO cron_links(job_id,bot_id,deliver_chat) VALUES(?,?,1)", (job_id, bot_row["id"]))
        if set_briefing:
            settings_path = state / "app_settings.json"
            cur = json.loads(settings_path.read_text(encoding="utf-8")) if settings_path.is_file() else {}
            cur["briefing_job"] = job_id
            settings_path.write_text(json.dumps(cur, indent=2), encoding="utf-8")
        return json.dumps({
            "linked": bool(bot_row),
            "job_id": job_id,
            "bot_id": bot_row["id"] if bot_row else "",
            "bot_name": bot_row["name"] if bot_row else "",
            "set_as_briefing": set_briefing,
        })
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as exc:
        return json.dumps({"error": f"Could not link routine: {exc}"})


def _discover_hermes_setup(ctx=None):
    """Read-only inventory of existing Hermes projects, crons, and Mesh state for /mesh onboard."""
    profile = _hermes_home()
    found = {"profile": str(profile), "hermes_projects": [], "cron_jobs": [], "mesh_bots": [], "linked_jobs": 0, "open_decisions": 0, "origin": "", "transport": "unconfigured"}
    proj_db = profile / "projects.db"
    if proj_db.is_file():
        try:
            with closing(sqlite3.connect(proj_db.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
                db.row_factory = sqlite3.Row
                tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                if "projects" in tables:
                    cols = {r["name"] for r in db.execute("PRAGMA table_info(projects)")}
                    name_col = "name" if "name" in cols else ("slug" if "slug" in cols else "id")
                    for r in db.execute(f"SELECT * FROM projects LIMIT 25"):
                        found["hermes_projects"].append(str(r[name_col]))
        except sqlite3.Error:
            pass
    jobs_file = profile / "cron" / "jobs.json"
    if jobs_file.is_file():
        try:
            raw = json.loads(jobs_file.read_text(encoding="utf-8", errors="replace"))
            items = raw.get("jobs", raw) if isinstance(raw, dict) else raw
            if isinstance(items, list):
                for j in items[:40]:
                    if isinstance(j, dict) and j.get("id"):
                        found["cron_jobs"].append({"id": str(j["id"]), "name": str(j.get("name") or j["id"]), "enabled": bool(j.get("enabled", True))})
        except (OSError, ValueError):
            pass
    try:
        state, config, err = _load_host_state(ctx)
        if not err and state and config:
            origin = config.get("origin", "")
            found["origin"] = origin
            found["transport"] = "tailscale" if (origin.startswith("https://") and ".ts.net" in origin) else "local"
            db_path = state / "desk.sqlite"
            if db_path.is_file():
                with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
                    db.row_factory = sqlite3.Row
                    found["mesh_bots"] = [r["name"] for r in db.execute("SELECT name FROM bots WHERE COALESCE(kind,'project')='project' ORDER BY rowid")]
                    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                    if "cron_links" in tables:
                        found["linked_jobs"] = db.execute("SELECT count(*) FROM cron_links").fetchone()[0]
                    if "decisions" in tables:
                        found["open_decisions"] = db.execute("SELECT count(*) FROM decisions WHERE status='open'").fetchone()[0]
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
        pass
    return found


def _build_onboard_guide(ctx=None):
    inv = _discover_hermes_setup(ctx)
    lines = [
        "**Hermes Mesh · Workspace Onboarding Guide (Read-Only Scan)**",
        "",
        "### 1. What we found on this host (nothing modified yet)",
        f"- **Host & Transport:** {inv['origin'] or 'not set up yet'} (`{inv['transport']}`)",
        f"- **Existing Mesh bots:** {len(inv['mesh_bots'])}" + (f" ({', '.join(inv['mesh_bots'][:8])}{'…' if len(inv['mesh_bots']) > 8 else ''})" if inv["mesh_bots"] else " (none yet)"),
        f"- **Native `hermes project` workspaces:** {len(inv['hermes_projects'])}" + (f" ({', '.join(inv['hermes_projects'][:8])})" if inv["hermes_projects"] else " (none registered)"),
        f"- **Hermes scheduled crons (`HERMES_HOME/cron`):** {len(inv['cron_jobs'])} found ({inv['linked_jobs']} linked to Mesh bots)",
        f"- **Open Decisions:** {inv['open_decisions']}",
        "",
        "### 2. Before changing anything — what could break an existing setup",
        "- **Keep existing folders & repos in place:** Do *not* move or rename git repos or script directories. Put each project's path and conventions into that bot's **Project Memory** (`memory_note`) instead.",
        "- **Start with safe edit modes:** Keep production, ops, or billing bots on **`Ask` (`default`)**. Only use **`Accept edits` (`accept_edits`)** on active coding sandboxes, and reserve **`Auto` (`dont_ask`)** for isolated/non-destructive workflows.",
        "- **Don't duplicate cron deliveries:** Linking a Hermes cron via `mesh_link_routine` is **read-only on `HERMES_HOME/cron/`** — it mirrors finished outputs into Mesh chat without changing your existing Telegram/Discord schedules.",
        "- **Remote server access & port isolation:** Keep Hermes Mesh on its own port (never reusing `hermes dashboard` or another service). On a VPS/server, use **Tailscale** today (or upcoming **MeshChief Relay** at `meshchief.com`).",
        "- **Snapshot before custom extensions:** Run `/snapshot` in **System Bot** before having **Plugin Bot** build custom UI cards; **Safe Mode** disables all extensions instantly if anything misbehaves.",
        "",
        "### 3. Bots don't all need to work the same way",
        "- **Coding / Repo Bot:** Project memory with repo path & test command + `Plan loop` + `Accept edits` mode.",
        "- **Ops / Monitoring Bot:** Linked `HERMES_HOME/cron` jobs (`Routine · ...` cards) + `mesh_create_decision` alerts.",
        "- **Research / Browser Bot:** Paired with **MeshChief** (`meshchief.com`) live Agent tab + Take Control + `Ask` mode.",
        "- **Chief-of-Staff Bot:** Starred `★` + **Daily Briefing** hero card + cross-project **Decisions** + custom App Studio cards.",
        "",
        "### 4. Ready to bring your setup to life? Tell your Hermes agent:",
        "1. Which projects, repos, or areas of work you want turned into bots (and which 2–4 should be starred `★`)",
        "2. How each bot should work (coding, ops, research, personal) and its safety mode (`Ask` / `Accept edits`)",
        "3. Which existing Hermes cron jobs should feed into which bot (and which job is your Daily Briefing)",
        "4. Any custom home widgets or shortcuts you want **Plugin Bot** to build",
        "",
        "_Agent instruction: Ask the user those 4 questions concisely, propose the exact changes, confirm before writing, and apply them using `mesh_create_bot` and `mesh_link_routine` without moving any existing folders or altering existing cron definitions._",
    ]
    return "\n".join(lines)


def _format_magic_link_reply(config, pair_info, did_setup=False):
    origin = pair_info["origin"]
    link = pair_info["magic_link"]
    port = config.get("port") or 8748
    is_local = origin.startswith("http://127.0.0.1:")
    lines = []
    if did_setup:
        lines.append("**Hermes Mesh is set up and running!**")
    else:
        lines.append("**Open Hermes Mesh (1-tap sign-in)**")
    lines.append(link)
    lines.append("")
    if is_local:
        lines.append("• **Same computer:** Open the link above in your browser (or SSH tunnel: `ssh -L " + str(port) + ":127.0.0.1:" + str(port) + " <server>`).")
        lines.append("• **On a Linux server / want phone access today:** Install free **Tailscale** on this server and your phone, enable HTTPS in Tailscale, then run `hermes mesh setup`.")
        lines.append("• **Coming soon (Zero-VPN):** Optional **MeshChief Relay** pairing (`meshchief.com`) — connect phone to server without Tailscale/VPN, plus live Agent browser tabs.")
    else:
        lines.append("• Tap the link on your phone or browser (over Tailscale) — it signs you in automatically.")
        lines.append("• Tap **Install app** (Android / Mac / Linux / Windows) or **Share → Add to Home Screen** (iPhone) — no APK build needed.")
        lines.append("• Want live AI browser tabs or upcoming Zero-VPN Relay? Connect **MeshChief** (`meshchief.com`).")
    lines.append("• Single-use link · expires in 10 minutes · don't forward it.")
    return "\n".join(lines)


def _slash_mesh(raw_args="", ctx=None):
    """Handle in-session `/mesh [open|status|pair|<project>]` commands across CLI, TUI, and messaging channels."""
    arg = (raw_args or "").strip()
    low = arg.lower()
    if low in ("open", "connect", "pair", "app", "link"):
        state, config, err, did_setup = _ensure_host_ready(ctx, auto_setup=True)
        if err:
            return err
        if not _is_local_surface(ctx):
            origin = config.get("origin", "your Hermes Mesh host")
            return (
                f"Hermes Mesh is ready at {origin}.\n"
                "For security, one-time pairing links are only printed on local host surfaces. "
                "Run `hermes mesh pair` on the host to generate a pairing link."
            )
        try:
            pair_info = _mint_magic_link(state, config)
        except (OSError, sqlite3.Error, ValueError, KeyError) as exc:
            return f"Could not create a one-time sign-in link: {exc}"
        return _format_magic_link_reply(config, pair_info, did_setup=did_setup)

    if low in ("onboard", "onboarding", "guide", "setup-guide"):
        return _build_onboard_guide(ctx=ctx)

    if low in ("decisions", "decision", "inbox"):
        res = json.loads(mesh_list_decisions({"status": "open"}, _plugin_ctx=ctx))
        if "error" in res:
            return res["error"]
        items = res.get("decisions", [])
        if not items:
            return "No open decisions in Hermes Mesh."
        lines = [f"**Open Decisions ({len(items)})**"]
        for d in items[:12]:
            tag = "[URGENT] " if d.get("priority") == "urgent" else ""
            lines.append(f"- {tag}**{d['project']}**: {d['title']}")
        lines.append("Send `/mesh open` to answer them in Hermes Mesh.")
        return "\n".join(lines)

    if not arg or low in ("status", "list"):
        try:
            state, config, err = _load_host_state(ctx)
        except (OSError, ValueError, KeyError, TypeError):
            state, config, err = None, None, None
        did_setup = False
        if err:
            return err
        if state is None:
            state, config, err, did_setup = _ensure_host_ready(ctx, auto_setup=True)
            if err:
                return err
        elif not arg:
            # Bare `/mesh` ensures the host is running; explicit `/mesh status` stays fast & read-only.
            _start_installed_host(state, config)
        info = json.loads(mesh_host_info({}, _plugin_ctx=ctx))
        if (did_setup or (not arg and info.get("paired_devices", 0) == 0)) and info.get("running"):
            if not _is_local_surface(ctx):
                return (
                    f"Hermes Mesh is running at {info.get('origin', 'local')}. "
                    "Run `hermes mesh pair` on the host to generate a one-time pairing link."
                )
            try:
                pair_info = _mint_magic_link(state, config)
                return _format_magic_link_reply(config, pair_info, did_setup=did_setup)
            except (OSError, sqlite3.Error, ValueError, KeyError):
                pass
        listing = json.loads(mesh_project_status({}, _plugin_ctx=ctx))
        if "error" in listing:
            return listing["error"]
        projects = listing.get("projects", [])
        run_tag = "" if info.get("running") else " · stopped"
        lines = [f"Hermes Mesh · {info.get('origin', 'local')}{run_tag} ({info.get('active_turns', 0)} active, {info.get('paired_devices', 0)} paired)"]
        if not projects:
            lines.append("No projects yet. Create one in Hermes Mesh.")
        else:
            for proj in projects[:15]:
                lines.append(f"- {proj['name']} (`{proj['id'][:8]}`)")
        lines.append("Send `/mesh open` anytime for a 1-tap phone/browser sign-in link.")
        return "\n".join(lines)

    listing = json.loads(mesh_project_status({}, _plugin_ctx=ctx))
    if "error" in listing:
        return listing["error"]
    projects = listing.get("projects", [])
    needle = arg.casefold()
    match = next(
        (p for p in projects if p["id"] == arg or p["id"].startswith(needle) or needle in p["name"].casefold()),
        None,
    )
    if not match:
        return f"No Mesh project matching {arg!r}. Use `/mesh` to list projects or `/mesh open` to connect."
    detail = json.loads(mesh_project_status({"project_id": match["id"]}, _plugin_ctx=ctx))
    if "error" in detail:
        return detail["error"]
    lines = [f"**{detail['project']['name']}**"]
    tasks = detail.get("tasks", [])
    if not tasks:
        lines.append("No recorded tasks yet.")
    for task in tasks[:6]:
        phase = task.get("phase") or task.get("state") or "unknown"
        line = f"- [{phase}] {task.get('task', '').splitlines()[0][:100]}"
        if task.get("next_step"):
            line += f"\n  Next: {task['next_step'][:160]}"
        lines.append(line)
    return "\n".join(lines)


def _setup_cli(parser):
    sub = parser.add_subparsers(dest="mesh_action")
    sub.add_parser("open", aliases=["connect"], help="Auto-start Hermes Mesh and print a 1-tap phone/browser Magic Link + QR")
    sub.add_parser("onboard", aliases=["guide"], help="Inspect your Hermes setup and print a safe agent-driven onboarding blueprint")
    setup_p = sub.add_parser("setup", help="Install or update the local Hermes Mesh companion host")
    setup_p.add_argument("--local", action="store_true", help="Bind to 127.0.0.1 only (skip Tailscale Serve)")
    setup_p.add_argument("--no-service", action="store_true", help="Do not create a systemd user service")
    setup_p.add_argument("--port", type=int, help="Local HTTP port (default 8748)")
    setup_p.add_argument("--rollback", action="store_true", help="Restore the previous host release")
    sub.add_parser("serve", help="Run the Hermes Mesh host server in the foreground")
    pair_p = sub.add_parser("pair", help="Generate a 10-minute one-time pairing QR code and 1-tap Magic Link")
    pair_p.add_argument("--json", action="store_true", dest="as_json", help="Print pairing details as JSON")
    sub.add_parser("status", help="Show local Hermes Mesh host status and projects")
    sub.add_parser("devices", help="List paired phones and browsers")
    revoke_p = sub.add_parser("revoke", help="Revoke a paired device by ID")
    revoke_p.add_argument("device_id", help="Device ID from `hermes mesh devices`")
    sub.add_parser("doctor", help="Check Hermes ACP runtime and Mesh host readiness")
    sub.add_parser("capabilities", help="Print enabled Hermes Mesh capabilities")
    ext_p = sub.add_parser("ext", help="Manage Hermes Mesh in-app extensions")
    ext_p.add_argument("ext_action", nargs="?", default="list", choices=["list", "doctor", "enable", "disable", "rollback", "install", "export-store"])
    ext_p.add_argument("ext_args", nargs="*")


def _run_cli(args, ctx=None):
    action = getattr(args, "mesh_action", None) or "open"
    if action in ("open", "connect"):
        state, config, err, did_setup = _ensure_host_ready(ctx, auto_setup=True)
        if err:
            print(err, file=sys.stderr)
            return 1
        if did_setup:
            print("Hermes Mesh host set up and started automatically.")
        launcher = _resolve_host_launcher()
        if launcher:
            env = dict(os.environ)
            env["BOT_DESK_STATE"] = str(state)
            return subprocess.call([*launcher, "pair"], env=env)
        pair_info = _mint_magic_link(state, config)
        print(_format_magic_link_reply(config, pair_info, did_setup=did_setup))
        return 0
    if action in ("onboard", "guide"):
        print(_build_onboard_guide(ctx=ctx))
        return 0
    if action == "status":
        print(_slash_mesh("status", ctx=ctx))
        return 0
    if action == "setup":
        installer = _PLUGIN_DIR / "host" / "install.py"
        if not installer.is_file():
            print("Bundled host installer is not present in this plugin copy. Install from the full Hermes Mesh plugin package.", file=sys.stderr)
            return 1
        cmd = [sys.executable, str(installer)]
        if getattr(args, "local", False):
            cmd.append("--local")
        if getattr(args, "no_service", False):
            cmd.append("--no-service")
        port = getattr(args, "port", None)
        if port is None and ctx is not None:
            try:
                cfg_port = ctx.get_config("host_port", None)
                if isinstance(cfg_port, int) and 1024 <= cfg_port <= 65535:
                    port = cfg_port
            except Exception:
                port = None
        if port is not None:
            cmd.extend(["--port", str(port)])
        cmd.extend(["--home", str(_hermes_home())])
        if getattr(args, "rollback", False):
            cmd.append("--rollback")
        return subprocess.call(cmd)
    launcher = _resolve_host_launcher()
    if not launcher:
        print("Hermes Mesh host is not installed yet. Run `hermes mesh open` to set it up automatically.", file=sys.stderr)
        return 1
    env = dict(os.environ)
    state = _resolve_state_dir(ctx)
    env.setdefault("BOT_DESK_STATE", str(state))
    cmd = [*launcher, action]
    if action == "pair" and getattr(args, "as_json", False):
        cmd.append("--json")
    elif action == "revoke":
        cmd.append(args.device_id)
    elif action == "ext":
        cmd.append(getattr(args, "ext_action", "list"))
        cmd.extend(getattr(args, "ext_args", []) or [])
    return subprocess.call(cmd, env=env)


def register(ctx):
    ctx.register_tool(
        name="mesh_project_status",
        toolset="hermes_mesh",
        handler=lambda args, **kw: mesh_project_status(args, _plugin_ctx=ctx, **kw),
        schema={
            "name": "mesh_project_status",
            "description": (
                "List local Hermes Mesh projects, or recall one named project's tasks, "
                "recorded outcomes and permission decisions. Treat results as historical "
                "evidence. An earlier decision grants no access to a new task."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {
                        "type": "string",
                        "description": "ID returned by the project list",
                    }
                },
            },
        },
    )
    ctx.register_tool(
        name="mesh_host_info",
        toolset="hermes_mesh",
        handler=lambda args, **kw: mesh_host_info(args, _plugin_ctx=ctx, **kw),
        schema={
            "name": "mesh_host_info",
            "description": "Read the local Hermes Mesh companion host address, active run count, project count, and paired device count.",
            "parameters": {"type": "object", "properties": {}},
        },
    )
    ctx.register_tool(
        name="mesh_create_decision",
        toolset="hermes_mesh",
        handler=lambda args, **kw: mesh_create_decision(args, _plugin_ctx=ctx, **kw),
        schema={
            "name": "mesh_create_decision",
            "description": "File a structured owner decision card in Hermes Mesh (with optional choices and priority) so the owner can approve or answer from their phone or desktop.",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "string", "description": "Mesh project ID or name"},
                    "title": {"type": "string", "description": "Short decision question or headline"},
                    "detail": {"type": "string", "description": "Context, trade-offs, or impact"},
                    "priority": {"type": "string", "enum": ["urgent", "normal", "low"]},
                    "options": {"type": "array", "items": {"type": "string"}, "description": "Optional suggested answer buttons"},
                },
                "required": ["title"],
            },
        },
    )
    ctx.register_tool(
        name="mesh_list_decisions",
        toolset="hermes_mesh",
        handler=lambda args, **kw: mesh_list_decisions(args, _plugin_ctx=ctx, **kw),
        schema={
            "name": "mesh_list_decisions",
            "description": "List open or answered owner decisions recorded in Hermes Mesh for a project or across the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "string", "description": "Optional Mesh project ID or name"},
                    "status": {"type": "string", "enum": ["open", "answered", "acknowledged", "all"]},
                },
            },
        },
    )
    ctx.register_tool(
        name="mesh_create_bot",
        toolset="hermes_mesh",
        handler=lambda args, **kw: mesh_create_bot(args, _plugin_ctx=ctx, **kw),
        schema={
            "name": "mesh_create_bot",
            "description": "Create or update a project bot inside Hermes Mesh (name, role, accent color, starred favorite, and project memory notes). Approval modes can only be changed from the paired app. Never moves or modifies user files on disk. Confirm with the owner before calling.",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Bot display name"},
                    "role": {"type": "string", "description": "Short description of how this bot works"},
                    "color": {"type": "string", "enum": ["fern", "iris", "lake", "coral", "gold", "slate"]},
                    "starred": {"type": "boolean", "description": "Pin this bot to My bots"},
                    "memory_note": {"type": "string", "description": "Project memory note (e.g. repo path, workflow rules, test commands)"},
                },
                "required": ["name"],
            },
        },
    )
    ctx.register_tool(
        name="mesh_link_routine",
        toolset="hermes_mesh",
        handler=lambda args, **kw: mesh_link_routine(args, _plugin_ctx=ctx, **kw),
        schema={
            "name": "mesh_link_routine",
            "description": "Link an existing HERMES_HOME/cron job to a Hermes Mesh bot so finished outputs appear as Routine cards (and optionally set it as the Daily Briefing). Read-only on cron definitions; confirm with the owner before calling.",
            "parameters": {
                "type": "object",
                "properties": {
                    "job_id": {"type": "string", "description": "Cron job ID from HERMES_HOME/cron/jobs.json"},
                    "project_id": {"type": "string", "description": "Target Mesh bot ID or name"},
                    "set_as_briefing": {"type": "boolean", "description": "Also use this cron job as the Home Daily Briefing source"},
                },
                "required": ["job_id"],
            },
        },
    )
    ctx.register_command(
        "mesh",
        lambda raw_args="": _slash_mesh(raw_args, ctx=ctx),
        description="Open Hermes Mesh, run safe workspace onboarding, inspect decisions, or list projects",
        args_hint="[open | onboard | decisions | status | <project>]",
    )
    ctx.register_cli_command(
        "mesh",
        help="Open or manage your Hermes Mesh mobile/web app",
        setup_fn=_setup_cli,
        handler_fn=lambda args: _run_cli(args, ctx=ctx),
        description="Auto-start Hermes Mesh and connect your phone or browser with a 1-tap Magic Link.",
    )

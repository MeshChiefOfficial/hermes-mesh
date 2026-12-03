"""Hermes Mesh 1.8 extensions: bot avatars & backgrounds, per-project cron CRUD + System bucket,
bot control preferences (quick chips, notify mode, safe mode, pins), git status, thread export, and live overview."""

import asyncio
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
import uuid

import routines

VERSION = "1.9.8"
SYSTEM_BOT_ID = "system"
SAFE_ASSET_RE = re.compile(r"^[a-z0-9._-]{1,64}\.(?:png|jpg|jpeg|svg|webp)$", re.I)

DEFAULT_CHIPS = {
    "system": ["Check failing crons", "Show upcoming schedule", "System health check"],
    "default": ["Status check", "Summarize recent work", "Run tests", "What's next?"],
}

BOT_TEMPLATES = [
    {"id": "webapp", "label": "Web App", "avatar": "builder.jpg", "background": "bg-obsidian-mesh.jpg", "role": "Full-stack app builder & tester", "chips": ["Status check", "Run tests", "Build & verify", "Check git diff"]},
    {"id": "ops", "label": "Server Ops", "avatar": "ops.svg", "background": "bg-carbon-topo.svg", "role": "Deployments, health & cron automation", "chips": ["Service health", "Check logs", "Verify live endpoints", "Check disk & memory"]},
    {"id": "research", "label": "Research", "avatar": "researcher.svg", "background": "bg-midnight-aurora.jpg", "role": "Deep research, audits & briefs", "chips": ["Deep dive", "Summarize findings", "Compare options", "List sources"]},
    {"id": "creative", "label": "Creative", "avatar": "creative.svg", "background": "bg-midnight-aurora.jpg", "role": "UI/UX design, copy & visual polish", "chips": ["Audit UI", "Draft copy", "Review contrast", "Propose layout"]},
    {"id": "meshchief", "label": "Browser / MeshChief", "avatar": "meshchief.jpg", "background": "bg-obsidian-mesh.jpg", "role": "Browser automation & device control", "chips": ["Check open tabs", "Check connected devices", "Verify live site", "Ship update"]},
]


def init_tables(db):
    db.execute(
        """CREATE TABLE IF NOT EXISTS bot_prefs(
            bot_id TEXT PRIMARY KEY,
            avatar TEXT NOT NULL DEFAULT '',
            background TEXT NOT NULL DEFAULT '',
            quick_chips TEXT NOT NULL DEFAULT '[]',
            notify_mode TEXT NOT NULL DEFAULT 'all',
            safe_mode INTEGER NOT NULL DEFAULT 0,
            workspace_path TEXT NOT NULL DEFAULT '',
            browser_primary TEXT NOT NULL DEFAULT 'host',
            browser_backup TEXT NOT NULL DEFAULT '',
            browser_mode TEXT NOT NULL DEFAULT 'auto',
            updated REAL NOT NULL DEFAULT 0
        )"""
    )
    existing_cols = {r[1] for r in db.execute("PRAGMA table_info(bot_prefs)")}
    for col, ddl in (
        ("browser_primary", "TEXT NOT NULL DEFAULT 'host'"),
        ("browser_backup", "TEXT NOT NULL DEFAULT ''"),
        ("browser_mode", "TEXT NOT NULL DEFAULT 'auto'"),
    ):
        if col not in existing_cols:
            db.execute(f"ALTER TABLE bot_prefs ADD COLUMN {col} {ddl}")
    db.execute(
        """CREATE TABLE IF NOT EXISTS turn_pins(
            turn_id TEXT PRIMARY KEY,
            bot_id TEXT NOT NULL,
            pinned_at REAL NOT NULL
        )"""
    )
    # Ensure a dedicated System bot exists for global / unassigned / large crons.
    row = db.execute("SELECT id FROM bots WHERE id=?", (SYSTEM_BOT_ID,)).fetchone()
    if not row:
        db.execute(
            """INSERT OR IGNORE INTO bots(id, name, session, model, kind, role, color, starred, edit_mode)
               VALUES(?, 'System', 'system-crons', '', 'project', 'System & Global Crons', '#38bdf8', 0, 'plan')""",
            (SYSTEM_BOT_ID,),
        )
    db.commit()


CHARACTER_POOL = [
    "bot-scout.svg",
    "bot-coder.svg",
    "bot-spark.svg",
    "bot-sage.svg",
    "bot-nova.svg",
    "bot-pixel.svg",
    "bot-builder.svg",
    "bot-researcher.svg",
    "bot-ops.svg",
]


def default_avatar(bot_id, name="", role=""):
    hay = f"{bot_id} {name} {role}".casefold()
    if bot_id == SYSTEM_BOT_ID or "system" in hay or "cron" in hay:
        return "bot-ops.svg"
    if "meshchief" in hay or "browser" in hay or "relay" in hay:
        return "bot-meshchief.svg"
    if "research" in hay or "audit" in hay or "analyst" in hay:
        return "bot-researcher.svg"
    if "ops" in hay or "deploy" in hay or "server" in hay or "infra" in hay:
        return "bot-ops.svg"
    if "design" in hay or "creative" in hay or "ui" in hay or "brand" in hay:
        return "bot-spark.svg"
    # Deterministic varied 16-bit animated character per bot
    seed = f"{bot_id}:{name}".encode("utf-8", "ignore")
    idx = int.from_bytes(hashlib.sha256(seed).digest()[:4], "big") % len(CHARACTER_POOL)
    return CHARACTER_POOL[idx]


def save_custom_avatar(state_dir, bot_id, data):
    if not data or len(data) > 2 * 1024 * 1024:
        raise ValueError("Image must be non-empty and under 2 MB.")
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        ext = "png"
    elif data.startswith(b"\xff\xd8\xff"):
        ext = "jpg"
    elif len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        ext = "webp"
    else:
        raise ValueError("Only PNG, JPEG, or WebP images are supported.")
    safe_bot = re.sub(r"[^a-z0-9_-]", "", (bot_id or "bot").lower())[:24] or "bot"
    d = Path(state_dir) / "custom-avatars"
    d.mkdir(parents=True, exist_ok=True)
    # Auto-resize custom uploads to crisp 192x192 (~8 KB) so avatars load instantaneously on mobile
    try:
        from io import BytesIO
        from PIL import Image
        im = Image.open(BytesIO(data)).convert("RGBA")
        w, h = im.size
        side = min(w, h)
        im = im.crop(((w - side) // 2, (h - side) // 2, (w + side) // 2, (h + side) // 2)).resize((192, 192), Image.Resampling.LANCZOS)
        fname = f"custom-{safe_bot}-{uuid.uuid4().hex[:8]}.webp"
        im.save(d / fname, format="WEBP", quality=85)
        return fname
    except Exception:
        fname = f"custom-{safe_bot}-{uuid.uuid4().hex[:8]}.{ext}"
        (d / fname).write_bytes(data)
        return fname


def list_assets(web_dir, state_dir=None):
    base = Path(web_dir) / "assets"
    raw_avatars = [p.name for p in (base / "avatars").iterdir() if p.is_file() and SAFE_ASSET_RE.match(p.name)] if (base / "avatars").is_dir() else []
    # Show animated 16-bit bot-*.svg sprites first, then legacy static icons
    anim_svgs = sorted(f for f in raw_avatars if f.startswith("bot-") and f.endswith(".svg"))
    others = sorted(f for f in raw_avatars if f not in anim_svgs)
    avatars = anim_svgs + others
    custom = []
    if state_dir is not None:
        cd = Path(state_dir) / "custom-avatars"
        if cd.is_dir():
            custom = sorted(p.name for p in cd.iterdir() if p.is_file() and SAFE_ASSET_RE.match(p.name))
    backgrounds = sorted(p.name for p in (base / "backgrounds").iterdir() if p.is_file() and SAFE_ASSET_RE.match(p.name)) if (base / "backgrounds").is_dir() else []
    def _av_label(f):
        stem = Path(f).stem
        if stem.startswith("bot-"):
            return stem[4:].replace("-", " ").title() + " (16-bit)"
        return stem.replace("-", " ").title()
    return {
        "avatars": [
            {"file": f, "url": f"/assets/avatars/{f}", "label": _av_label(f)}
            for f in avatars
        ] + [
            {"file": f, "url": f"/assets/avatars/{f}", "label": "Custom", "custom": True}
            for f in custom
        ],
        "backgrounds": [{"file": "", "url": "", "label": "None (Solid)"}] + [
            {"file": f, "url": f"/assets/backgrounds/{f}", "label": Path(f).stem.replace("bg-", "").replace("-", " ").title()}
            for f in backgrounds
        ],
        "templates": BOT_TEMPLATES,
    }


def get_bot_prefs(db, bot_id, name="", role=""):
    init_tables(db)
    row = db.execute("SELECT * FROM bot_prefs WHERE bot_id=?", (bot_id,)).fetchone()
    if not row:
        chips = DEFAULT_CHIPS["system"] if bot_id == SYSTEM_BOT_ID else DEFAULT_CHIPS["default"]
        return {
            "bot_id": bot_id,
            "avatar": default_avatar(bot_id, name, role),
            "background": "",
            "quick_chips": chips,
            "notify_mode": "all",
            "safe_mode": False,
            "workspace_path": "",
            "browser_primary": "host",
            "browser_backup": "",
            "browser_mode": "auto",
        }
    try:
        chips = json.loads(row["quick_chips"] or "[]")
        if not isinstance(chips, list) or not chips:
            chips = DEFAULT_CHIPS["system"] if bot_id == SYSTEM_BOT_ID else DEFAULT_CHIPS["default"]
    except ValueError:
        chips = DEFAULT_CHIPS["default"]
    avatar = row["avatar"] or default_avatar(bot_id, name, role)
    keys = row.keys()
    b_primary = (row["browser_primary"] if "browser_primary" in keys else "host") or "host"
    b_backup = (row["browser_backup"] if "browser_backup" in keys else "") or ""
    b_mode = (row["browser_mode"] if "browser_mode" in keys else "auto") or "auto"
    if b_mode not in ("auto", "interactive", "headless"):
        b_mode = "auto"
    return {
        "bot_id": bot_id,
        "avatar": avatar,
        "background": row["background"] or "",
        "quick_chips": [str(c)[:80] for c in chips[:8]],
        "notify_mode": row["notify_mode"] if row["notify_mode"] in ("all", "alerts", "muted") else "all",
        "safe_mode": bool(row["safe_mode"]),
        "workspace_path": row["workspace_path"] or "",
        "browser_primary": b_primary,
        "browser_backup": b_backup,
        "browser_mode": b_mode,
    }


def set_bot_prefs(db, bot_id, patch):
    cur = get_bot_prefs(db, bot_id)
    avatar = cur["avatar"]
    if "avatar" in patch:
        av = str(patch.get("avatar") or "").strip()
        if av == "" or SAFE_ASSET_RE.match(av):
            avatar = av
    background = cur["background"]
    if "background" in patch:
        bg = str(patch.get("background") or "").strip()
        if bg == "" or SAFE_ASSET_RE.match(bg):
            background = bg
    chips = cur["quick_chips"]
    if "quick_chips" in patch and isinstance(patch["quick_chips"], list):
        chips = [str(x).strip()[:80] for x in patch["quick_chips"] if str(x).strip()][:8]
    notify = cur["notify_mode"]
    if "notify_mode" in patch and patch["notify_mode"] in ("all", "alerts", "muted"):
        notify = patch["notify_mode"]
    safe_mode = cur["safe_mode"]
    if "safe_mode" in patch:
        safe_mode = bool(patch["safe_mode"])
    workspace = cur["workspace_path"]
    if "workspace_path" in patch:
        wp = str(patch.get("workspace_path") or "").strip()[:300]
        if wp == "" or (wp.startswith("/") and ".." not in wp):
            workspace = wp
    b_primary = cur["browser_primary"]
    if "browser_primary" in patch:
        bp = re.sub(r"[^A-Za-z0-9._ -]", "", str(patch.get("browser_primary") or "host")).strip()[:64] or "host"
        b_primary = bp
    b_backup = cur["browser_backup"]
    if "browser_backup" in patch:
        bb = re.sub(r"[^A-Za-z0-9._ -]", "", str(patch.get("browser_backup") or "")).strip()[:64]
        b_backup = bb
    b_mode = cur["browser_mode"]
    if "browser_mode" in patch and patch["browser_mode"] in ("auto", "interactive", "headless"):
        b_mode = patch["browser_mode"]
    db.execute(
        """INSERT OR REPLACE INTO bot_prefs(bot_id, avatar, background, quick_chips, notify_mode, safe_mode, workspace_path, browser_primary, browser_backup, browser_mode, updated)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
        (bot_id, avatar, background, json.dumps(chips), notify, 1 if safe_mode else 0, workspace, b_primary, b_backup, b_mode, time.time()),
    )
    db.commit()
    return get_bot_prefs(db, bot_id)


def list_pins(db, bot_id):
    init_tables(db)
    return [r["turn_id"] for r in db.execute("SELECT turn_id FROM turn_pins WHERE bot_id=? ORDER BY pinned_at DESC", (bot_id,))]


def toggle_pin(db, bot_id, turn_id, pinned=None):
    init_tables(db)
    exists = db.execute("SELECT 1 FROM turn_pins WHERE turn_id=?", (turn_id,)).fetchone() is not None
    want = (not exists) if pinned is None else bool(pinned)
    if want:
        db.execute("INSERT OR REPLACE INTO turn_pins(turn_id, bot_id, pinned_at) VALUES(?,?,?)", (turn_id, bot_id, time.time()))
    else:
        db.execute("DELETE FROM turn_pins WHERE turn_id=?", (turn_id,))
    db.commit()
    return want


# ---- Cron CRUD + Automatic System Bucket ----

def _jobs_path(home):
    return Path(home) / "cron" / "jobs.json"


def _load_jobs_doc(home):
    p = _jobs_path(home)
    if not p.is_file():
        return {"jobs": []}, True
    try:
        raw = json.loads(p.read_text("utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("jobs"), list):
            return raw, True
        if isinstance(raw, list):
            return {"jobs": raw}, False
    except (OSError, ValueError):
        pass
    return {"jobs": []}, True


def _save_jobs_doc(home, doc, wrapped=True):
    p = _jobs_path(home)
    p.parent.mkdir(parents=True, exist_ok=True)
    payload = doc if wrapped else doc.get("jobs", [])
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", "utf-8")
    os.replace(tmp, p)


def _assign_bot(job, links, bots):
    jid = job["id"]
    if jid in links and links[jid].get("bot_id"):
        return links[jid]["bot_id"], bool(links[jid].get("deliver_chat", True)), "linked"
    matched = routines._auto_match_bot(job.get("name", ""), bots)
    if matched and matched != SYSTEM_BOT_ID:
        return matched, False, "auto"
    return SYSTEM_BOT_ID, False, "system"


def cron_inventory(home, db, filter_bot=""):
    init_tables(db)
    routines.init_tables(db)
    doc, _ = _load_jobs_doc(home)
    raw_by_id = {str(j["id"]): j for j in doc.get("jobs", []) if isinstance(j, dict) and j.get("id")}
    bots = [dict(r) for r in db.execute("SELECT id, name, role FROM bots WHERE COALESCE(kind,'project')='project'")]
    bot_names = {b["id"]: b["name"] for b in bots}
    links = routines.get_links(db)
    jobs = routines.list_jobs(home)
    enriched = []
    counts_by_bot = {}
    failed = []
    for j in jobs:
        raw = raw_by_id.get(j["id"], {})
        bot_id, deliver_chat, source = _assign_bot(j, links, bots)
        out = routines.latest_output(home, j["id"])
        preview = ""
        if out and out[2]:
            preview = next((ln.strip().lstrip("#*>- ").strip() for ln in out[2].splitlines() if ln.strip()), "")[:180]
        prompt = str(raw.get("prompt") or "")[:400]
        next_run = str(raw.get("next_run_at") or "")
        item = {
            **j,
            "bot_id": bot_id,
            "bot_name": bot_names.get(bot_id, "System" if bot_id == SYSTEM_BOT_ID else bot_id),
            "deliver_chat": deliver_chat,
            "assignment": source,
            "prompt": prompt,
            "next_run_at": next_run,
            "preview": preview,
        }
        counts_by_bot[bot_id] = counts_by_bot.get(bot_id, 0) + 1
        if str(j.get("last_status") or "").lower() in ("error", "failed", "timeout"):
            failed.append(item)
        if not filter_bot or bot_id == filter_bot:
            enriched.append(item)
    enriched.sort(key=lambda x: (0 if x["enabled"] else 1, x["name"].casefold()))
    return {
        "jobs": enriched,
        "counts_by_bot": counts_by_bot,
        "failed": failed,
        "system_count": counts_by_bot.get(SYSTEM_BOT_ID, 0),
        "total": len(jobs),
    }


def create_cron(home, db, name, schedule, prompt, bot_id=SYSTEM_BOT_ID, deliver_chat=True):
    name = str(name or "").strip()[:120]
    schedule = str(schedule or "").strip()[:80]
    prompt = str(prompt or "").strip()[:4000]
    if not name or not schedule or not prompt:
        raise ValueError("name, schedule, and prompt are required")
    doc, wrapped = _load_jobs_doc(home)
    jid = "mc-" + uuid.uuid4().hex[:10]
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    entry = {
        "id": jid,
        "name": name,
        "prompt": prompt,
        "schedule": {"kind": "cron", "expr": schedule, "display": schedule},
        "enabled": True,
        "state": "scheduled",
        "created_at": now_iso,
        "last_status": "",
        "last_run_at": "",
    }
    doc.setdefault("jobs", []).append(entry)
    _save_jobs_doc(home, doc, wrapped)
    routines.set_link(db, jid, bot_id or SYSTEM_BOT_ID, bool(deliver_chat))
    db.commit()
    return entry


def update_cron(home, db, job_id, patch):
    doc, wrapped = _load_jobs_doc(home)
    target = next((j for j in doc.get("jobs", []) if isinstance(j, dict) and str(j.get("id")) == str(job_id)), None)
    if not target:
        raise KeyError("Cron job not found")
    if "name" in patch and str(patch["name"]).strip():
        target["name"] = str(patch["name"]).strip()[:120]
    if "prompt" in patch and str(patch["prompt"]).strip():
        target["prompt"] = str(patch["prompt"]).strip()[:4000]
    if "schedule" in patch and str(patch["schedule"]).strip():
        s = str(patch["schedule"]).strip()[:80]
        target["schedule"] = {"kind": "cron", "expr": s, "display": s}
    if "enabled" in patch:
        en = bool(patch["enabled"])
        target["enabled"] = en
        target["state"] = "scheduled" if en else "paused"
    _save_jobs_doc(home, doc, wrapped)
    if "bot_id" in patch:
        routines.set_link(db, job_id, str(patch["bot_id"] or ""), bool(patch.get("deliver_chat", True)))
        db.commit()
    return target


def delete_cron(home, db, job_id):
    doc, wrapped = _load_jobs_doc(home)
    before = len(doc.get("jobs", []))
    doc["jobs"] = [j for j in doc.get("jobs", []) if not (isinstance(j, dict) and str(j.get("id")) == str(job_id))]
    if len(doc["jobs"]) == before:
        raise KeyError("Cron job not found")
    _save_jobs_doc(home, doc, wrapped)
    routines.set_link(db, job_id, "", False)
    db.commit()
    return True


async def run_cron_now(home, job_id):
    doc, _ = _load_jobs_doc(home)
    target = next((j for j in doc.get("jobs", []) if isinstance(j, dict) and str(j.get("id")) == str(job_id)), None)
    if not target:
        raise KeyError("Cron job not found")
    hermes_bin = os.environ.get("HERMES_BIN") or str(Path.home() / ".local" / "bin" / "hermes")
    if not Path(hermes_bin).exists():
        hermes_bin = "hermes"
    proc = await asyncio.create_subprocess_exec(
        hermes_bin, "cron", "run", str(job_id),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    return {"triggered": True, "job_id": str(job_id), "pid": proc.pid}


# ---- Workspace Git Status & Thread Markdown Export ----

def git_status_summary(workspace_path):
    wp = Path(str(workspace_path or ""))
    if not wp.is_dir() or not (wp / ".git").exists():
        return {"has_git": False}
    try:
        branch = subprocess.check_output(["git", "-C", str(wp), "rev-parse", "--abbrev-ref", "HEAD"], timeout=3, stderr=subprocess.DEVNULL).decode().strip()
        status = subprocess.check_output(["git", "-C", str(wp), "status", "--porcelain"], timeout=3, stderr=subprocess.DEVNULL).decode()
        dirty = len([ln for ln in status.splitlines() if ln.strip()])
        last = subprocess.check_output(["git", "-C", str(wp), "log", "-1", "--pretty=%h %s"], timeout=3, stderr=subprocess.DEVNULL).decode().strip()
        return {"has_git": True, "branch": branch, "dirty": dirty, "last_commit": last[:120]}
    except Exception:
        return {"has_git": False}


def export_thread_markdown(db, bot_id):
    bot = db.execute("SELECT id, name, role, model FROM bots WHERE id=?", (bot_id,)).fetchone()
    if not bot:
        return ""
    pins = set(list_pins(db, bot_id))
    rows = db.execute(
        "SELECT id, prompt, reply, state, started, ended, phase FROM turns WHERE bot=? ORDER BY started ASC LIMIT 120",
        (bot_id,),
    ).fetchall()
    lines = [f"# {bot['name']} — Thread Export", f"Role: {bot['role'] or 'Project Bot'} · Exported {dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}", ""]
    if pins:
        lines.append("## Pinned Receipts")
        for r in rows:
            if r["id"] in pins:
                lines.append(f"- **{r['prompt'][:120]}** ({r['state']})")
        lines.append("")
    lines.append("## Conversation")
    for r in rows:
        stamp = dt.datetime.fromtimestamp(r["started"] or 0, dt.timezone.utc).strftime("%Y-%m-%d %H:%M")
        pin_mark = " [PINNED]" if r["id"] in pins else ""
        lines.append(f"### {stamp}{pin_mark} — User\n{r['prompt']}\n")
        if r["reply"]:
            lines.append(f"#### {bot['name']} ({r['state']})\n{r['reply'][:4000]}\n")
    return "\n".join(lines)


def _meshchief_status(hermes_home=None):
    candidates = [
        Path.home() / ".local" / "share" / "meshchief" / "bin" / "meshchief",
        Path.home() / "Applications" / "MeshChief.AppImage",
        Path("/usr/bin/meshchief"),
    ]
    if Path("/home").is_dir():
        for u in Path("/home").iterdir():
            if u.is_dir():
                candidates.append(u / "Applications" / "MeshChief.AppImage")
                candidates.append(u / ".local" / "share" / "meshchief" / "bin" / "meshchief")
    has_bin = bool(shutil.which("meshchief")) or any(p.is_file() and os.access(p, os.X_OK) for p in candidates)
    mcp_configured = False
    cfg_paths = [Path.home() / ".hermes" / "config.yaml"]
    if hermes_home:
        cfg_paths.insert(0, Path(hermes_home) / "config.yaml")
    for cfg_yaml in cfg_paths:
        if cfg_yaml.is_file():
            try:
                txt = cfg_yaml.read_text("utf-8", errors="ignore")
                if re.search(r"(?m)^\s*meshchief\s*:", txt):
                    mcp_configured = True
                    break
            except Exception:
                pass
    installed = has_bin or mcp_configured
    signed_in = False
    acct_candidates = [
        Path.home() / ".config" / "orbit-agent-browser" / "account-link.json",
        Path.home() / ".config-meshchief" / "orbit-agent-browser" / "account-link.json",
    ]
    if Path("/home").is_dir():
        for u in Path("/home").iterdir():
            if u.is_dir():
                acct_candidates.append(u / ".config" / "orbit-agent-browser" / "account-link.json")
                acct_candidates.append(u / ".config-meshchief" / "orbit-agent-browser" / "account-link.json")
    for cp in acct_candidates:
        if cp.is_file():
            try:
                data = json.loads(cp.read_text("utf-8"))
                if isinstance(data, dict) and data.get("device") and (data.get("account") or data.get("token") or data.get("tokenEnc")):
                    signed_in = True
                    break
            except Exception:
                pass
    extra_args = []
    if os.geteuid() == 0:
        extra_args.append("--no-sandbox")
    if not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY"):
        extra_args.append("--ozone-platform=headless")
    mcp_flags = " ".join(extra_args + ["--mcp"])
    return {
        "installed": installed,
        "mcp_configured": mcp_configured,
        "signed_in": signed_in,
        "download_url": "https://github.com/MeshChiefOfficial/meshchief/releases/latest",
        "install_cmd": f"mkdir -p ~/.local/share/meshchief/bin && curl -fsSL https://github.com/MeshChiefOfficial/meshchief/releases/latest/download/MeshChief-linux-x86_64.AppImage -o ~/.local/share/meshchief/bin/meshchief && chmod +x ~/.local/share/meshchief/bin/meshchief && hermes mcp add meshchief --command ~/.local/share/meshchief/bin/meshchief --args {mcp_flags}",
    }


async def discover_browser_devices(desk=None):
    import socket
    hostname = socket.gethostname()
    devices = [{
        "id": "host",
        "name": hostname,
        "label": f"This Hermes host ({hostname})",
        "source": "host",
        "online": True,
    }]
    seen = {"host", hostname.lower()}

    def _add(dev_id, name, source, online=True, detail=""):
        key = str(dev_id or name or "").strip()
        if not key:
            return
        lk = key.lower()
        if lk in seen:
            return
        seen.add(lk)
        if name:
            seen.add(str(name).strip().lower())
        status = "online" if online else "offline"
        parts = [p for p in (detail, source, status) if p]
        devices.append({
            "id": key,
            "name": name or key,
            "label": f"{name or key} ({' · '.join(parts)})",
            "source": source,
            "online": bool(online),
        })

    # 1. Live MeshChief account devices via MCP (if connected)
    try:
        srv = getattr(getattr(desk, "research", None), "server", None) if desk else None
        if srv and getattr(srv, "url", None):
            raw = await asyncio.wait_for(srv.tool("browser_devices", {}), timeout=2.5)
            if isinstance(raw, tuple) and raw:
                raw = raw[0]
            parsed = json.loads(raw) if isinstance(raw, str) else raw
            items = parsed.get("devices") if isinstance(parsed, dict) else (parsed if isinstance(parsed, list) else [])
            for d in items or []:
                if not isinstance(d, dict):
                    continue
                plat = str(d.get("platform") or d.get("kind") or "").lower()
                if plat in ("phone", "android", "ios"):
                    continue
                nm = d.get("name") or d.get("hostname") or d.get("device") or d.get("id") or ""
                is_ready = bool(d.get("online") or d.get("relayReady") or d.get("reachableDirect"))
                _add(nm, nm, "MeshChief", online=is_ready)
    except Exception:
        pass

    # 2. Local MeshChief mesh-peers.json files
    peer_files = [
        Path.home() / ".config" / "orbit-agent-browser" / "mesh-peers.json",
        Path.home() / ".config-meshchief" / "orbit-agent-browser" / "mesh-peers.json",
    ]
    if Path("/home").is_dir():
        for u in Path("/home").iterdir():
            if u.is_dir():
                peer_files.append(u / ".config" / "orbit-agent-browser" / "mesh-peers.json")
                peer_files.append(u / ".config-meshchief" / "orbit-agent-browser" / "mesh-peers.json")
    for pf in peer_files:
        if not pf.is_file():
            continue
        try:
            pdata = json.loads(pf.read_text("utf-8"))
            for p in (pdata.get("peers") or []):
                if isinstance(p, dict) and p.get("name"):
                    _add(p["name"], p["name"], "MeshChief peer", online=True)
        except Exception:
            pass

    # 3. Tailscale desktop/server peers (if tailscale CLI is present)
    ts_bin = shutil.which("tailscale")
    if ts_bin:
        try:
            proc = await asyncio.create_subprocess_exec(
                ts_bin, "status", "--json",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            )
            out, _ = await asyncio.wait_for(proc.communicate(), timeout=1.5)
            if proc.returncode == 0 and out:
                ts = json.loads(out.decode("utf-8", errors="ignore"))
                peers = list((ts.get("Peer") or {}).values())
                peers.sort(key=lambda x: (not bool(x.get("Online")), str(x.get("HostName") or "").lower()))
                for p in peers:
                    os_name = str(p.get("OS") or "").lower()
                    if os_name not in ("linux", "windows", "macos"):
                        continue
                    hn = str(p.get("HostName") or "").strip()
                    if not hn:
                        continue
                    _add(hn, hn, "Tailscale", online=bool(p.get("Online")), detail=os_name.capitalize())
        except Exception:
            pass

    return devices


def overview_payload(desk):
    init_tables(desk.db)
    bots = [dict(r) for r in desk.db.execute("SELECT id, name, role, model, color, starred, edit_mode FROM bots WHERE COALESCE(kind,'project')='project'")]
    working = []
    pending_perms = 0
    for bot_id, run in desk.active.items():
        working.append({"bot_id": bot_id, "turn_id": run.get("id", "")})
        pending_perms += len(run.get("permissions") or {})
    pending_decisions = desk.db.execute("SELECT COUNT(*) FROM decisions WHERE status='pending'").fetchone()[0]
    crons = cron_inventory(desk.home, desk.db)
    prefs_map = {}
    for b in bots:
        p = get_bot_prefs(desk.db, b["id"], b.get("name", ""), b.get("role", ""))
        p["meshchief_profile"] = f"Bot: {b.get('name') or b['id']}"
        prefs_map[b["id"]] = p
    mc = _meshchief_status(getattr(desk, "home", None))
    app_ready = False
    has_apk = False
    try:
        import app_builder
        st = app_builder.status(desk.state)
        app_ready = bool(st.get("ready"))
        has_apk = bool(st.get("apk"))
    except Exception:
        pass
    return {
        "version": VERSION,
        "plugin_version": VERSION,
        "app_builder_ready": app_ready,
        "has_built_apk": has_apk,
        "meshchief_installed": mc["installed"],
        "meshchief_signed_in": mc["signed_in"],
        "meshchief_download_url": mc["download_url"],
        "meshchief_install_cmd": mc["install_cmd"],
        "working": working,
        "pending_approvals": int(pending_perms) + int(pending_decisions),
        "cron_total": crons["total"],
        "cron_system_count": crons["system_count"],
        "cron_failed_count": len(crons["failed"]),
        "counts_by_bot": crons["counts_by_bot"],
        "prefs": prefs_map,
    }

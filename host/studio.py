"""Built-in App Studio bots (System Bot + Plugin Bot), app defaults, and state snapshots."""

import io
import json
import os
from pathlib import Path
import re
import shutil
import tarfile
import time

if __package__:
    from .extensions import EXT_ID_RE, VALID_PERMISSIONS, VALID_SLOTS, doctor_extension
else:
    from extensions import EXT_ID_RE, VALID_PERMISSIONS, VALID_SLOTS, doctor_extension

SYSTEM_BOT_ID = "system"
PLUGIN_BOT_ID = "plugins"
STUDIO_IDS = frozenset({SYSTEM_BOT_ID, PLUGIN_BOT_ID})

DEFAULT_APP_SETTINGS = {
    "default_model": "",
    "default_cron_model": "",
    "default_heal_model": "",
    "plan_loop_default": False,
    "theme_default": "auto",
    "briefing_job": "",
}


def seed_studio_bots(db):
    """Ensure System Bot, Plugin Bot, and a default Chief of Staff Orchestrator exist without altering user projects."""
    cols = {r["name"] for r in db.execute("PRAGMA table_info(bots)")}
    if "kind" not in cols:
        db.execute("ALTER TABLE bots ADD COLUMN kind TEXT NOT NULL DEFAULT 'project'")
    db.execute(
        "INSERT OR IGNORE INTO bots(id,name,session,model,kind) VALUES(?,?,NULL,'','system')",
        (SYSTEM_BOT_ID, "System Bot"),
    )
    db.execute(
        "INSERT OR IGNORE INTO bots(id,name,session,model,kind) VALUES(?,?,NULL,'','plugins')",
        (PLUGIN_BOT_ID, "Plugin Bot"),
    )
    # Auto-seed a universal Chief of Staff Orchestrator for brand-new Hermes Mesh installs
    has_chief = db.execute("SELECT 1 FROM bots WHERE id='chief-of-staff' LIMIT 1").fetchone()
    if not has_chief:
        if {"role", "color", "starred"}.issubset(cols):
            db.execute(
                "INSERT OR IGNORE INTO bots(id,name,session,model,kind,role,color,starred) VALUES(?,?,NULL,'','project',?,?,1)",
                ("chief-of-staff", "Chief of Staff", "Head Orchestrator — 2-hour fleet sweeps, delegation & standing rules", "gold"),
            )
        else:
            db.execute(
                "INSERT OR IGNORE INTO bots(id,name,session,model,kind) VALUES(?,?,NULL,'','project')",
                ("chief-of-staff", "Chief of Staff"),
            )
    has_threads_tbl = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_threads'").fetchone()
    if has_threads_tbl:
        has_sweep = db.execute(
            "SELECT 1 FROM bot_threads WHERE bot='chief-of-staff' AND title LIKE '%Fleet Sweep%' AND archived=0 LIMIT 1"
        ).fetchone()
        if not has_sweep:
            tcols = {r["name"] for r in db.execute("PRAGMA table_info(bot_threads)")}
            now = int(time.time())
            generic_prompt = (
                "You are the Head Orchestrator (Chief of Staff) for this Hermes Mesh workspace. "
                "Every 2 hours, review all active (non-paused) project bots—prioritizing Starred bots first. "
                "Follow every standing rule in LEARNED_PREFERENCES.md. Delegate concrete next steps to specialist bots, "
                "avoid duplicate work, and surface only high-value decisions that need the owner's tap."
            )
            if {"role_prompt", "schedule_mins", "schedule_mode"}.issubset(tcols):
                db.execute(
                    "INSERT OR IGNORE INTO bot_threads(id,bot,title,archived,created,last_activity,role,role_prompt,schedule_mins,schedule_mode) "
                    "VALUES(?,?,?,0,?,?, 'orchestrator', ?, 120, 'review')",
                    ("th-chief-fleet-sweep", "chief-of-staff", "2h Fleet Sweep", now, now, generic_prompt),
                )


DEFAULT_NOTIFICATIONS = {
    "enabled": True,
    "failed_crons": True,
    "failed_cron_interval_min": 15,
    "approvals": True,
    "bot_replies": True,
    "reply_cooldown_min": 0,
    "social_cron_jitter_min": 15,
    "max_concurrent_bots": 4,
    "quiet_start": "",
    "quiet_end": "",
}
VALID_CRON_INTERVALS = (-1, 0, 2, 5, 15, 30, 60, 240, 1440)
VALID_REPLY_COOLDOWNS = (0, 2, 5, 15, 30, 60)
VALID_SOCIAL_JITTERS = (0, 5, 15, 30)
VALID_CONCURRENT_BOTS = (0, 1, 2, 3, 4, 5, 6, 8)


def _clean_hhmm(val):
    s = str(val or "").strip()[:5]
    if len(s) == 5 and s[2] == ":" and s[:2].isdigit() and s[3:].isdigit():
        hh, mm = int(s[:2]), int(s[3:])
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            return f"{hh:02d}:{mm:02d}"
    return ""


def _normalize_notifications(raw):
    out = dict(DEFAULT_NOTIFICATIONS)
    if not isinstance(raw, dict):
        return out
    for k in ("enabled", "failed_crons", "approvals", "bot_replies"):
        if k in raw:
            out[k] = bool(raw[k])
    if "failed_cron_interval_min" in raw:
        try:
            v = int(raw["failed_cron_interval_min"])
            if v in VALID_CRON_INTERVALS:
                out["failed_cron_interval_min"] = v
        except (TypeError, ValueError):
            pass
    if "reply_cooldown_min" in raw:
        try:
            v = int(raw["reply_cooldown_min"])
            if v in VALID_REPLY_COOLDOWNS:
                out["reply_cooldown_min"] = v
        except (TypeError, ValueError):
            pass
    if "social_cron_jitter_min" in raw:
        try:
            v = int(raw["social_cron_jitter_min"])
            if v in VALID_SOCIAL_JITTERS:
                out["social_cron_jitter_min"] = v
        except (TypeError, ValueError):
            pass
    if "max_concurrent_bots" in raw:
        try:
            v = int(raw["max_concurrent_bots"])
            if v in VALID_CONCURRENT_BOTS:
                out["max_concurrent_bots"] = v
        except (TypeError, ValueError):
            pass
    if "quiet_start" in raw:
        out["quiet_start"] = _clean_hhmm(raw["quiet_start"])
    if "quiet_end" in raw:
        out["quiet_end"] = _clean_hhmm(raw["quiet_end"])
    return out


def load_app_settings(state_dir):
    path = Path(state_dir) / "app_settings.json"
    if not path.is_file():
        return {**DEFAULT_APP_SETTINGS, "notifications": dict(DEFAULT_NOTIFICATIONS)}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            res = {
                "default_model": str(raw.get("default_model") or "")[:240],
                "default_cron_model": str(raw.get("default_cron_model") or "")[:240],
                "default_heal_model": str(raw.get("default_heal_model") or "")[:240],
                "plan_loop_default": bool(raw.get("plan_loop_default", False)),
                "theme_default": raw.get("theme_default") if raw.get("theme_default") in ("auto", "dark", "light") else "auto",
                "briefing_job": str(raw.get("briefing_job") or "")[:120],
                "notifications": _normalize_notifications(raw.get("notifications")),
            }
            if isinstance(raw.get("meshchief_fleet"), dict):
                res["meshchief_fleet"] = raw["meshchief_fleet"]
            return res
    except (OSError, ValueError):
        pass
    return {**DEFAULT_APP_SETTINGS, "notifications": dict(DEFAULT_NOTIFICATIONS)}


def save_app_settings(state_dir, updates, allowed_models=None):
    current = load_app_settings(state_dir)
    for mkey in ("default_model", "default_cron_model", "default_heal_model"):
        if mkey in updates:
            choice = str(updates[mkey] or "")[:240]
            if choice and allowed_models is not None and choice not in allowed_models:
                raise ValueError("Select a model advertised by Hermes.")
            current[mkey] = choice
    if "plan_loop_default" in updates:
        current["plan_loop_default"] = bool(updates["plan_loop_default"])
    if "theme_default" in updates:
        theme = str(updates["theme_default"] or "auto").lower()
        if theme not in ("auto", "dark", "light"):
            raise ValueError("Theme must be auto, dark, or light.")
        current["theme_default"] = theme
    if "meshchief_fleet" in updates and isinstance(updates["meshchief_fleet"], dict):
        current["meshchief_fleet"] = updates["meshchief_fleet"]
    if "briefing_job" in updates:
        current["briefing_job"] = str(updates["briefing_job"] or "")[:120]
    if "notifications" in updates and isinstance(updates["notifications"], dict):
        merged = dict(current.get("notifications") or DEFAULT_NOTIFICATIONS)
        merged.update(updates["notifications"])
        current["notifications"] = _normalize_notifications(merged)
    path = Path(state_dir) / "app_settings.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(current, indent=2), encoding="utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    return current


def list_snapshots(state_dir):
    sdir = Path(state_dir) / "snapshots"
    if not sdir.is_dir():
        return []
    out = []
    for item in sorted(sdir.glob("snap-*.tar.gz"), reverse=True):
        stat = item.stat()
        out.append({"name": item.name, "size": stat.st_size, "created": stat.st_mtime})
    return out


def create_snapshot(state_dir, label=""):
    state = Path(state_dir)
    sdir = state / "snapshots"
    sdir.mkdir(mode=0o700, parents=True, exist_ok=True)
    slug = re.sub(r"[^a-z0-9_-]+", "-", str(label or "").lower()).strip("-")[:24]
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    name = f"snap-{stamp}-{int(time.time()*1000)%1000}" + (f"-{slug}" if slug else "") + ".tar.gz"
    target = sdir / name
    with tarfile.open(target, "w:gz") as tar:
        for rel in ("extensions.json", "app_settings.json"):
            p = state / rel
            if p.is_file():
                tar.add(p, arcname=rel)
        for folder in ("extensions", "extension-data"):
            root = state / folder
            if not root.is_dir():
                continue
            for item in sorted(root.rglob("*")):
                if ".versions" in item.parts or ".staging" in item.parts or "__pycache__" in item.parts or item.is_symlink():
                    continue
                if item.is_file():
                    tar.add(item, arcname=str(item.relative_to(state)))
    os.chmod(target, 0o600)
    # Retain last 10 snapshots
    for old in sorted(sdir.glob("snap-*.tar.gz"), reverse=True)[10:]:
        old.unlink(missing_ok=True)
    return {"name": name, "size": target.stat().st_size, "created": target.stat().st_mtime}


def restore_snapshot(state_dir, snap_name, ext_manager=None):
    state = Path(state_dir)
    if not isinstance(snap_name, str) or not re.fullmatch(r"snap-[A-Za-z0-9_.-]+\.tar\.gz", snap_name):
        raise ValueError("Invalid snapshot name.")
    snap = state / "snapshots" / snap_name
    if not snap.is_file():
        raise FileNotFoundError(f"Snapshot {snap_name!r} not found.")
    with tarfile.open(snap, "r:gz") as tar:
        members = tar.getmembers()
        for m in members:
            parts = Path(m.name).parts
            if m.issym() or m.islnk() or m.name.startswith("/") or ".." in parts:
                raise ValueError(f"Unsafe snapshot entry: {m.name}")
            if not parts or parts[0] not in ("extensions.json", "app_settings.json", "extensions", "extension-data"):
                raise ValueError(f"Unexpected snapshot entry: {m.name}")
        for folder in ("extensions", "extension-data"):
            target = state / folder
            if target.is_dir():
                for child in list(target.iterdir()):
                    if child.name == ".staging":
                        continue
                    if child.is_dir():
                        shutil.rmtree(child)
                    else:
                        child.unlink()
        tar.extractall(state)
    if ext_manager is not None:
        ext_manager.reload()
    return {"restored": snap_name}


def health_report(desk):
    ext_state = desk.extensions.list_extensions()
    projects = desk.db.execute("SELECT count(*) FROM bots WHERE COALESCE(kind,'project')='project'").fetchone()[0]
    devices = desk.db.execute("SELECT count(*) FROM devices WHERE expires>?", (time.time(),)).fetchone()[0]
    return {
        "ready": desk.ready,
        "check_error": desk.check_error,
        "models_count": len(desk.models),
        "meshchief_connected": bool(desk.research.server),
        "projects": projects,
        "active_runs": len(desk.active),
        "paired_devices": devices,
        "app_settings": load_app_settings(desk.state),
        "safe_mode": ext_state["safe_mode"],
        "extensions_installed": len(ext_state["installed"]),
        "extensions_active": sum(1 for e in ext_state["installed"] if e["active"]),
        "extensions_staged": len(ext_state["staged"]),
        "extensions_errored": [
            {"id": e["id"], "error": e["error"] or "; ".join(e["doctor_errors"])}
            for e in ext_state["installed"]
            if e["error"] or not e["doctor_ok"]
        ],
        "snapshots": list_snapshots(desk.state),
    }


def scaffold_extension(ext_manager, ext_id, name=None):
    """Create a clean, doctor-passing starter extension in .staging/<ext_id>/."""
    ext_id = re.sub(r"[^a-z0-9_-]+", "-", str(ext_id or "").lower()).strip("-_")[:40]
    if not EXT_ID_RE.fullmatch(ext_id):
        raise ValueError("Choose a lowercase extension ID like 'daily-notes'.")
    title = (name or ext_id.replace("-", " ").title())[:80]
    files = {
        "extension.yaml": (
            f"id: {ext_id}\n"
            f"name: {title}\n"
            'version: "0.1.0"\n'
            f"description: Custom Hermes Mesh extension for {title}.\n"
            "author: Local Owner\n"
            "slots:\n"
            "  - home_card\n"
            "  - api_route\n"
            "  - settings_panel\n"
            "permissions:\n"
            "  - write_storage\n"
            "settings_schema:\n"
            "  heading:\n"
            "    type: str\n"
            "    label: Card heading\n"
            f"    default: {title}\n"
            "backend: backend.py\n"
            "ui: ui.js\n"
            "style.css: style.css\n"
        ).replace("style.css: style.css", "css: style.css"),
        "backend.py": (
            '"""Custom Hermes Mesh extension backend."""\n\n'
            "def register(ctx):\n"
            "    def status(query, body):\n"
            '        count = int(ctx.storage.get("views", 0)) + 1\n'
            '        ctx.storage.set("views", count)\n'
            '        return {"heading": ctx.settings.get("heading", "Custom Widget"), "views": count}\n\n'
            '    ctx.register_route("GET", "/status", status)\n'
        ),
        "ui.js": (
            '"use strict";\n'
            "(() => {\n"
            "  const sdk = window.HermesMeshExt;\n"
            "  if (!sdk) return;\n"
            f'  const ID = "{ext_id}";\n'
            "  sdk.registerHomeCard(ID, async (slot) => {\n"
            '    const data = await sdk.api(ID, "GET", "/status");\n'
            '    const card = document.createElement("section");\n'
            '    card.className = "ext-card";\n'
            "    card.dataset.ext = ID;\n"
            '    const title = document.createElement("strong");\n'
            "    title.textContent = data.heading;\n"
            '    const note = document.createElement("small");\n'
            '    note.textContent = "Views: " + data.views;\n'
            "    card.append(title, document.createElement('br'), note);\n"
            "    slot.append(card);\n"
            "  });\n"
            "})();\n"
        ),
        "style.css": f'[data-ext="{ext_id}"].ext-card {{ border: 1px solid #d4dbd1; border-radius: 14px; padding: 0.85rem 1rem; margin: 0.65rem 0; }}\n',
        "tests/test_extension.py": (
            "import importlib.util\n"
            "from pathlib import Path\n"
            "import tempfile\n"
            "import unittest\n"
            "from extensions import ExtensionContext, ExtensionManager, _parse_manifest\n\n"
            "class ExtensionTest(unittest.TestCase):\n"
            "    def test_status_route(self):\n"
            "        ext_dir = Path(__file__).resolve().parent.parent\n"
            "        manifest = _parse_manifest(ext_dir)\n"
            "        with tempfile.TemporaryDirectory() as tmp:\n"
            "            mgr = ExtensionManager(Path(tmp))\n"
            '            ctx = ExtensionContext(mgr, manifest, {"heading": "Demo"})\n'
            '            spec = importlib.util.spec_from_file_location("ext_test_mod", ext_dir / "backend.py")\n'
            "            mod = importlib.util.module_from_spec(spec)\n"
            "            spec.loader.exec_module(mod)\n"
            "            mod.register(ctx)\n"
            '            res = ctx.routes[("GET", "/status")]({}, {})\n'
            '            self.assertEqual(res["heading"], "Demo")\n'
            '            self.assertEqual(res["views"], 1)\n\n'
            'if __name__ == "__main__":\n'
            "    unittest.main()\n"
        ),
    }
    return ext_id, ext_manager.stage_files(ext_id, files)


def handle_studio_command(desk, bot_id, prompt):
    """Handle instant System Bot / Plugin Bot slash commands without waiting on an LLM turn."""
    text = (prompt or "").strip()
    if not text.startswith("/"):
        return None, None
    parts = text.split()
    cmd = parts[0].lower()
    args = parts[1:]

    if bot_id == SYSTEM_BOT_ID:
        if cmd in ("/health", "/status"):
            r = health_report(desk)
            lines = [
                f"**Hermes Mesh Health** · ACP {'ready' if r['ready'] else 'checking/unavailable'} ({r['models_count']} models)",
                f"- Projects: {r['projects']} · Active runs: {r['active_runs']} · Paired devices: {r['paired_devices']}",
                f"- MeshChief browser: {'connected' if r['meshchief_connected'] else 'not configured'}",
                f"- Extensions: {r['extensions_active']} active / {r['extensions_installed']} installed ({r['extensions_staged']} staged) · Safe Mode: {'ON' if r['safe_mode'] else 'OFF'}",
                f"- Defaults: plan loop={'on' if r['app_settings']['plan_loop_default'] else 'off'}, theme={r['app_settings']['theme_default']}, model={r['app_settings']['default_model'] or 'Hermes default'}",
                f"- Snapshots: {len(r['snapshots'])}",
            ]
            if r["extensions_errored"]:
                lines.append("- **Errored extensions:** " + ", ".join(f"{e['id']} ({e['error']})" for e in r["extensions_errored"]))
            lines.append("\nCommands: `/health`, `/organize`, `/audit-fleet`, `/onboard`, `/safemode on|off`, `/snapshot`, `/restore <name>`, `/ext list|enable|disable|rollback <id>`, `/defaults plan_loop on|off`")
            return "\n".join(lines), None
        if cmd in ("/organize", "/tips"):
            lines = [
                "**How to Organize Your Hermes Mesh Fleet (Best Practices)**",
                "",
                "1. **1 Bot = 1 Business, Product, or Life Area** — Create a bot per major domain (e.g., `My SaaS`, `Client Agency`, `Operations`, `Personal`) instead of a separate bot for every tiny task.",
                "2. **Use Sub-Threads for Roles** — Inside each bot, add role threads (`SEO`, `Outreach`, `Social`, `Bug Fixes`) with their own schedules and Do's/Don'ts so context stays clean.",
                "3. **Star (`⭐`) Only Your Top 3–5 Priorities** — Starred bots appear in `⭐ Priority` at the top and get first focus from `👑 Chief of Staff` during 2-hour sweeps.",
                "4. **Pause Side Projects (`⏸️`)** — Pause automations on low-priority or seasonal bots so they tuck cleanly into the collapsed `⏸️ Paused / Manual` drawer.",
                "5. **Teach Permanent Rules Once (`🧠 Rules`)** — Tap `👑 Chief of Staff → Rules` to add standing guardrails (pricing, tone, approval rules) instead of repeating yourself in chats.",
                "6. **Triage Everything in One Place (`Decisions`)** — Use the single `Decisions` tab at the bottom for all approvals, blocked runs, and 1-tap choices.",
                "",
                "Run `/audit-fleet` anytime to scan your current bots for cleanup suggestions.",
            ]
            return "\n".join(lines), None
        if cmd in ("/audit-fleet", "/audit"):
            rows = desk.db.execute(
                "SELECT id, name, COALESCE(starred,0) AS starred, COALESCE(automations_paused,0) AS paused FROM bots WHERE kind='project' ORDER BY name"
            ).fetchall()
            non_chief = [r for r in rows if r["id"] != "chief-of-staff"]
            starred = [r for r in non_chief if r["starred"] and not r["paused"]]
            active = [r for r in non_chief if not r["starred"] and not r["paused"]]
            paused = [r for r in non_chief if r["paused"]]
            has_chief = any(r["id"] == "chief-of-staff" for r in rows)
            pref_path = Path(desk.state) / "workspaces" / "chief-of-staff" / "LEARNED_PREFERENCES.md"
            rule_cnt = sum(1 for ln in pref_path.read_text(encoding="utf-8").splitlines() if ln.strip().startswith("- ")) if pref_path.exists() else 0
            lines = [
                "**Fleet Organization Audit**",
                f"- **Orchestrator:** {'Active (`👑 Chief of Staff`)' if has_chief else 'Not found (restart or create Chief of Staff)'} · **Standing rules:** {rule_cnt}",
                f"- **Breakdown:** {len(starred)} Priority (`⭐`) · {len(active)} Active · {len(paused)} Paused (`⏸️`)",
                "",
                "**Suggestions:**",
            ]
            if len(starred) > 6:
                lines.append(f"- You have **{len(starred)} starred bots**. Trimming `⭐ Priority` to your top 3–5 helps Chief of Staff focus sweeps on your highest-leverage projects.")
            elif len(starred) == 0 and non_chief:
                lines.append("- None of your bots are starred yet — star (`⭐`) your top 2–3 projects so they pin to `⭐ Priority`.")
            if len(active) > 10:
                lines.append(f"- You have **{len(active)} active unstarred bots**. Consider pausing (`⏸`) any seasonal or one-off bots so your Home screen stays calm.")
            if rule_cnt == 0:
                lines.append("- Add 2–3 standing guardrails in `👑 Chief of Staff → 🧠 Rules` (e.g., approval rules, brand tone, budget limits).")
            if len(lines) == 5:
                lines.append("- Looking super clean! Your priority focus, active list, and standing rules are well-balanced.")
            return "\n".join(lines), None
        if cmd in ("/onboard", "/guide"):
            r = health_report(desk)
            lines = [
                "**Workspace Onboarding & Safety Checklist**",
                f"- **Bots configured:** {r['projects']} · **Hermes:** {'ready' if r['hermes_ready'] else 'check needed'} · **MeshChief:** {'connected' if r['meshchief_connected'] else 'not configured'}",
                "",
                "**Before changing anything (protect your existing setup):**",
                "- **Don't move existing repos or scripts:** Store repo paths and rules inside each bot's **Project Memory** (`⋯ → Project memory`) so existing paths & git worktrees stay intact.",
                "- **Pick safety modes per bot:** Keep ops/production bots on **`Ask` (`🛡`)**; use **`Accept edits`** for coding sandboxes; reserve **`Auto` (`⚡`)** for isolated workflows.",
                "- **Linking crons is non-destructive:** Open **Settings → Routines & Crons** to link `HERMES_HOME/cron` jobs to bots without modifying your Hermes schedules.",
                "- **Snapshot before custom UI upgrades:** Run `/snapshot` here before asking **Plugin Bot** to build extensions.",
                "",
                "**Bot styles you can mix & match:**",
                "- **Coding Bot:** Repo path in Memory + `Plan loop` + `Accept edits`",
                "- **Ops / Routine Bot:** Linked `HERMES_HOME/cron` routines + Decisions alerts",
                "- **Research Bot:** MeshChief Agent tab + Take Control",
                "- **Home / Chief-of-Staff Bot:** Starred `★` + Daily Briefing + Decisions triage",
                "",
                "Tip: Send `/mesh onboard` in your main Hermes chat (Telegram/CLI) to have your Hermes agent scan your folders & crons and configure bots for you with your approval.",
            ]
            return "\n".join(lines), None
        if cmd == "/safemode":
            want = (args[0].lower() if args else "on") in ("on", "true", "1", "yes")
            desk.extensions.set_safe_mode(want)
            desk.live.notify()
            return ("Safe Mode enabled — all extensions paused cleanly. Use `/safemode off` to re-enable." if want
                    else "Safe Mode disabled — enabled extensions reloaded."), None
        if cmd == "/snapshot":
            snap = create_snapshot(desk.state, args[0] if args else "manual")
            return f"Snapshot saved: `{snap['name']}` ({snap['size']} bytes). Restore anytime with `/restore {snap['name']}`.", None
        if cmd == "/restore" and args:
            res = restore_snapshot(desk.state, args[0], desk.extensions)
            desk.live.notify()
            return f"Restored snapshot `{res['restored']}` and reloaded extensions.", None
        if cmd == "/defaults":
            if len(args) >= 2 and args[0].lower() == "plan_loop":
                val = args[1].lower() in ("on", "true", "1", "yes")
                s = save_app_settings(desk.state, {"plan_loop_default": val})
                desk.live.notify()
                return f"Default Plan loop set to **{'ON' if s['plan_loop_default'] else 'OFF'}**.", None
            if len(args) >= 2 and args[0].lower() == "theme":
                s = save_app_settings(desk.state, {"theme_default": args[1].lower()})
                desk.live.notify()
                return f"Default theme set to **{s['theme_default']}**.", None
            s = load_app_settings(desk.state)
            return f"App defaults: model=`{s['default_model'] or 'Hermes default'}`, plan_loop=`{s['plan_loop_default']}`, theme=`{s['theme_default']}`.", None
        if cmd == "/ext":
            sub = args[0].lower() if args else "list"
            if sub == "list":
                data = desk.extensions.list_extensions()
                lines = [f"**Extensions** (Safe Mode: {'ON' if data['safe_mode'] else 'OFF'})"]
                for e in data["installed"]:
                    state_lbl = "active" if e["active"] else ("error" if e["error"] else "disabled")
                    lines.append(f"- `{e['id']}` v{e['version']} ({state_lbl}) — slots: {', '.join(e['slots']) or 'none'}" + (f" · snapshots: {len(e['versions'])}" if e["versions"] else ""))
                for e in data["staged"]:
                    lines.append(f"- [staged] `{e['id']}` v{e['version']} — doctor: {'PASS' if e['doctor_ok'] else 'FAIL'}")
                return "\n".join(lines), None
            if sub in ("enable", "approve") and len(args) >= 2:
                info = desk.extensions.approve_and_enable(args[1])
                desk.live.notify()
                return f"Enabled `{info['id']}` v{info['version']}.", None
            if sub == "disable" and len(args) >= 2:
                desk.extensions.disable(args[1])
                desk.live.notify()
                return f"Disabled `{args[1]}`.", None
            if sub == "rollback" and len(args) >= 2:
                info = desk.extensions.rollback(args[1], args[2] if len(args) >= 3 else None)
                desk.live.notify()
                return f"Rolled back `{info['id']}` to v{info['version']}.", None

    if bot_id == PLUGIN_BOT_ID:
        if cmd in ("/list", "/ext"):
            data = desk.extensions.list_extensions()
            lines = ["**Installed & Staged Extensions**"]
            for e in data["installed"]:
                lines.append(f"- `{e['id']}` v{e['version']} ({'active' if e['active'] else 'disabled'}) — {e['description'][:100]}")
            for e in data["staged"]:
                lines.append(f"- [staged awaiting approval] `{e['id']}` v{e['version']} — doctor: {'PASS' if e['doctor_ok'] else 'FAIL'}")
            lines.append("\nCommands: `/list`, `/scaffold <id> [name]`, `/doctor <id>`, `/approve <id>`, `/rollback <id>`, `/export <id>` — or describe an upgrade in plain English.")
            return "\n".join(lines), None
        if cmd == "/scaffold" and args:
            ext_id, report = scaffold_extension(desk.extensions, args[0], " ".join(args[1:]) or None)
            desk.live.notify()
            staged = next((e for e in desk.extensions.list_extensions()["staged"] if e["id"] == ext_id), None)
            outcome = {"summary": f"Staged starter extension `{ext_id}`.", "staged_extension": staged, "doctor": report, "outcomes": []}
            return f"Staged `{ext_id}` in `.staging/{ext_id}/` and passed all doctor checks. Tap **Approve & Enable** below to activate it.", outcome
        if cmd == "/doctor" and args:
            ext_id = args[0]
            staged = desk.extensions.staging_dir / ext_id
            installed = desk.extensions.ext_dir / ext_id
            target = staged if staged.is_dir() else installed
            if not target.is_dir():
                return f"Extension `{ext_id}` not found in staged or installed extensions.", None
            report = doctor_extension(target, run_tests=True)
            lines = [f"**Extension Doctor · `{ext_id}`** ({'PASS' if report['ok'] else 'FAIL'})"]
            for c in report["checks"]:
                lines.append(f"- {'✓' if c['ok'] else '✗'} {c['name']}: {c['detail']}")
            return "\n".join(lines), None
        if cmd == "/approve" and args:
            info = desk.extensions.approve_and_enable(args[0])
            desk.live.notify()
            return f"Approved & enabled `{info['id']}` v{info['version']}.", None
        if cmd == "/rollback" and args:
            info = desk.extensions.rollback(args[0], args[1] if len(args) >= 2 else None)
            desk.live.notify()
            return f"Rolled back `{info['id']}` to v{info['version']}.", None
        if cmd == "/export" and args:
            out_root = desk.state / "exports"
            out_root.mkdir(mode=0o700, parents=True, exist_ok=True)
            exported = desk.extensions.export_hermes_plugin(args[0], out_root)
            return f"Exported Hermes Plugin Store package to `{exported}` (ready for `hermes plugins validate` and GitHub PR).", None
    return None, None


def extract_staged_extension_block(reply_text):
    """Parse a fenced ```mesh-extension JSON payload emitted by Plugin Bot."""
    matches = re.findall(r"```mesh-extension\s*(\{.*?\})\s*```", reply_text or "", re.S)
    for raw in reversed(matches):
        try:
            data = json.loads(raw)
            if isinstance(data, dict) and isinstance(data.get("id"), str) and isinstance(data.get("files"), dict):
                return data["id"].strip(), data["files"]
        except ValueError:
            pass
    return None, None


def studio_system_prefix(desk, bot_id):
    if bot_id == SYSTEM_BOT_ID:
        return (
            "You are System Bot, the dedicated App Operations & Diagnostics assistant for Hermes Mesh.\n"
            "Help the owner check host health, manage defaults, toggle Safe Mode, create/restore snapshots, and disable or roll back extensions.\n"
            "Never edit Hermes Mesh core source files. Current host health snapshot:\n"
            + json.dumps(health_report(desk), ensure_ascii=False)
            + "\n\nOwner request:\n"
        )
    if bot_id == PLUGIN_BOT_ID:
        return (
            "You are Plugin Bot, the dedicated App Extension Builder & Upgrader for Hermes Mesh.\n"
            "Build or upgrade modular app extensions strictly inside the Hermes Mesh Extension Host contract—NEVER modify core app files.\n"
            f"Valid slots: {sorted(VALID_SLOTS)}. Valid permissions: {sorted(VALID_PERMISSIONS)}.\n"
            "Extension files:\n"
            "- extension.yaml (id, name, version, description, slots, permissions, settings_schema, backend, ui, css)\n"
            "- backend.py with `def register(ctx):` using ctx.storage (get/set/delete), ctx.settings, ctx.list_projects(), ctx.list_board(), ctx.register_route(method, sub_path, handler), ctx.register_board_hook(fn)\n"
            "- ui.js using `window.HermesMeshExt` (`registerHomeCard(id, fn)`, `registerChatTool(id, fn)`, `api(id, method, path, body)`, `insertPrompt(text)`)\n"
            "- style.css scoped under `[data-ext=\"<id>\"]`\n"
            "- tests/test_extension.py exercising backend.py in isolation\n"
            "Safety rules enforced by extension doctor: no forbidden imports (subprocess/sqlite3/ctypes/shutil/socket), no eval/exec, no reading host secrets or desk.sqlite, no touching #gate/#pair or document.cookie.\n"
            "To stage a new or upgraded extension for doctor validation and one-tap owner approval, include a fenced ```mesh-extension JSON block:\n"
            '```mesh-extension\n{"id":"my-ext","files":{"extension.yaml":"...","backend.py":"...","ui.js":"...","style.css":"...","tests/test_extension.py":"..."}}\n```\n'
            "Current extensions state:\n"
            + json.dumps(desk.extensions.list_extensions(), ensure_ascii=False)
            + "\n\nOwner request:\n"
        )
    return ""

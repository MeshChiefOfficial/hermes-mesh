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
import urllib.request
import uuid

import routines

VERSION = "2.0.1"
SYSTEM_BOT_ID = "system"
SAFE_ASSET_RE = re.compile(r"^[a-z0-9._-]{1,64}\.(?:png|jpg|jpeg|svg|webp)$", re.I)

DEFAULT_CHIPS = {
    "system": ["Check failing crons", "Show upcoming schedule", "System health check"],
    "default": ["Status check", "Summarize recent work", "Run tests", "What's next?"],
}

BOT_TEMPLATES = [
    {"id": "webapp", "label": "Web App", "avatar": "builder.jpg", "background": "bg-obsidian-mesh.jpg", "role": "Full-stack app builder & tester. Whenever asking the user to decide or pick a next step, end with 'Choose an option:' and 2-4 crisp numbered options (1.-4.) so Hermes Mesh renders 1-tap decision bubbles.", "chips": ["Status check", "Run tests", "Build & verify", "Check git diff"]},
    {"id": "ops", "label": "Server Ops", "avatar": "ops.svg", "background": "bg-carbon-topo.svg", "role": "Deployments, health & cron automation. Whenever asking the user to decide or pick a next step, end with 'Choose an option:' and 2-4 crisp numbered options (1.-4.) so Hermes Mesh renders 1-tap decision bubbles.", "chips": ["Service health", "Check logs", "Verify live endpoints", "Check disk & memory"]},
    {"id": "research", "label": "Research", "avatar": "researcher.svg", "background": "bg-midnight-aurora.jpg", "role": "Deep research, audits & briefs. Whenever asking the user to decide or pick a next step, end with 'Choose an option:' and 2-4 crisp numbered options (1.-4.) so Hermes Mesh renders 1-tap decision bubbles.", "chips": ["Deep dive", "Summarize findings", "Compare options", "List sources"]},
    {"id": "creative", "label": "Creative", "avatar": "creative.svg", "background": "bg-midnight-aurora.jpg", "role": "UI/UX design, copy & visual polish. Whenever asking the user to decide or pick a next step, end with 'Choose an option:' and 2-4 crisp numbered options (1.-4.) so Hermes Mesh renders 1-tap decision bubbles.", "chips": ["Audit UI", "Draft copy", "Review contrast", "Propose layout"]},
    {"id": "meshchief", "label": "Browser / MeshChief", "avatar": "meshchief.jpg", "background": "bg-obsidian-mesh.jpg", "role": "Browser automation & device control. Whenever asking the user to decide or pick a next step, end with 'Choose an option:' and 2-4 crisp numbered options (1.-4.) so Hermes Mesh renders 1-tap decision bubbles.", "chips": ["Check open tabs", "Check connected devices", "Verify live site", "Ship update"]},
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


GEN_PALETTES = [
    # bg1, bg2, body, hi, sh, visor, eye, accent
    ("#10211e", "#1a3530", "#3a635b", "#568a80", "#24423c", "#0a1715", "#5eead4", "#fbbf24"),  # emerald & gold
    ("#181c2e", "#252c47", "#4a5680", "#6b7ab0", "#313a59", "#0e1221", "#7dd3fc", "#a78bfa"),  # twilight slate
    ("#211929", "#332640", "#5e4973", "#81679c", "#3e2f4d", "#140e1a", "#e879f9", "#fde047"),  # dusty plum
    ("#1f1a16", "#332922", "#695547", "#8c7462", "#47382e", "#14100d", "#fdba74", "#38bdf8"),  # warm espresso
    ("#122129", "#1c3440", "#3c687a", "#588da3", "#264654", "#0a151a", "#67e8f9", "#f472b6"),  # ocean mist
    ("#152119", "#213628", "#436b50", "#619471", "#2c4a36", "#0b140e", "#86efac", "#fb923c"),  # cozy sage
    ("#24171d", "#3b232e", "#73465a", "#99627a", "#4f2d3c", "#170d12", "#fda4af", "#fde68a"),  # muted rose
    ("#1a1e24", "#29303b", "#525e70", "#738299", "#37404d", "#0f1217", "#93c5fd", "#4ade80"),  # soft steel
    ("#1d1b29", "#2e2a42", "#59527d", "#7b73a8", "#3b3657", "#11101a", "#c4b5fd", "#2dd4bf"),  # lavender night
    ("#1f1d14", "#332f1e", "#6b6342", "#91875d", "#4a442c", "#14130c", "#fde047", "#34d399"),  # olive & honey
    ("#131f24", "#1d3138", "#3e626e", "#5b8796", "#27414a", "#0a1317", "#a5f3fc", "#facc15"),  # arctic teal
    ("#211717", "#362323", "#6e4747", "#946464", "#4a2e2e", "#140d0d", "#fca5a5", "#7dd3fc"),  # soft terracotta
]


def render_procedural_bot_svg(seed_str):
    h = hashlib.sha256(str(seed_str or "bot").encode("utf-8", "ignore")).digest()
    bg1, bg2, body, hi, sh, visor, eye, acc = GEN_PALETTES[h[0] % len(GEN_PALETTES)]
    head_style = h[1] % 4        # 0: classic, 1: rounded-top, 2: wide-crt, 3: compact-chibi
    hat_style = h[2] % 8         # 0: antenna, 1: twin-ears, 2: sprout, 3: headphones, 4: tiny-crown, 5: halo-orb, 6: cap, 7: radar
    eye_style = h[3] % 6         # 0: classic-blink, 1: happy-arcs, 2: cyclops, 3: tall-cute, 4: pixel-specs, 5: chill-bar
    chest_style = h[4] % 4       # 0: core-dot, 1: eq-bars, 2: tiny-tie, 3: heart-spark
    bob_dur = f"{2.3 + (h[5] % 14) * 0.12:.2f}s"
    blink_dur = f"{3.2 + (h[6] % 24) * 0.14:.2f}s"
    glow_dur = f"{1.9 + (h[7] % 15) * 0.12:.2f}s"
    star_x1, star_y1 = 1 + (h[8] % 3), 1 + (h[9] % 3)
    star_x2, star_y2 = 13 + (h[10] % 2), 1 + (h[11] % 3)
    gid = hashlib.sha256(str(seed_str).encode("utf-8", "ignore")).hexdigest()[:8]

    # Head geometry
    if head_style == 1:  # rounded-top
        head = (
            f'<rect x="4" y="4" width="8" height="1" fill="{hi}"/>'
            f'<rect x="3" y="5" width="10" height="5" fill="{body}"/>'
            f'<rect x="4" y="10" width="8" height="1" fill="{sh}"/>'
        )
    elif head_style == 2:  # wide CRT
        head = (
            f'<rect x="2" y="4" width="12" height="7" fill="{body}"/>'
            f'<rect x="2" y="4" width="12" height="1" fill="{hi}"/>'
            f'<rect x="2" y="10" width="12" height="1" fill="{sh}"/>'
        )
    elif head_style == 3:  # compact chibi
        head = (
            f'<rect x="4" y="5" width="8" height="6" fill="{body}"/>'
            f'<rect x="4" y="5" width="8" height="1" fill="{hi}"/>'
            f'<rect x="4" y="10" width="8" height="1" fill="{sh}"/>'
            f'<rect x="3" y="7" width="1" height="2" fill="{sh}"/>'
            f'<rect x="12" y="7" width="1" height="2" fill="{sh}"/>'
        )
    else:  # classic
        head = (
            f'<rect x="3" y="4" width="10" height="7" fill="{body}"/>'
            f'<rect x="3" y="4" width="10" height="1" fill="{hi}"/>'
            f'<rect x="3" y="10" width="10" height="1" fill="{sh}"/>'
            f'<rect x="2" y="6" width="1" height="3" fill="{sh}"/>'
            f'<rect x="13" y="6" width="1" height="3" fill="{sh}"/>'
        )

    # Fun headgear
    if hat_style == 0:  # pulsing antenna
        hat = (
            f'<rect x="7" y="2" width="2" height="2" fill="{hi}"/>'
            f'<rect x="7" y="1" width="2" height="1" fill="{acc}">'
            f'<animate attributeName="opacity" values="1;0.35;1" dur="{glow_dur}" repeatCount="indefinite"/></rect>'
        )
    elif hat_style == 1:  # cute twin ears
        hat = (
            f'<rect x="3" y="2" width="2" height="2" fill="{body}"/>'
            f'<rect x="11" y="2" width="2" height="2" fill="{body}"/>'
            f'<rect x="4" y="3" width="1" height="1" fill="{acc}"/>'
            f'<rect x="11" y="3" width="1" height="1" fill="{acc}"/>'
        )
    elif hat_style == 2:  # cozy leaf sprout
        hat = (
            f'<rect x="7" y="2" width="1" height="2" fill="#4ade80"/>'
            f'<rect x="8" y="1" width="2" height="1" fill="#86efac"/>'
            f'<rect x="6" y="2" width="1" height="1" fill="#86efac"/>'
        )
    elif hat_style == 3:  # headphones
        hat = (
            f'<rect x="4" y="3" width="8" height="1" fill="{acc}"/>'
            f'<rect x="2" y="5" width="1" height="4" fill="{acc}"/>'
            f'<rect x="13" y="5" width="1" height="4" fill="{acc}"/>'
        )
    elif hat_style == 4:  # tiny crown
        hat = (
            f'<rect x="5" y="2" width="1" height="2" fill="{acc}"/>'
            f'<rect x="7" y="1" width="2" height="3" fill="{acc}"/>'
            f'<rect x="10" y="2" width="1" height="2" fill="{acc}"/>'
            f'<rect x="5" y="3" width="6" height="1" fill="{acc}"/>'
        )
    elif hat_style == 5:  # floating orb
        hat = (
            f'<rect x="7" y="1" width="2" height="2" fill="{acc}">'
            f'<animate attributeName="y" values="1.2;0.4;1.2" dur="{glow_dur}" repeatCount="indefinite"/></rect>'
        )
    elif hat_style == 6:  # mini visor cap
        hat = (
            f'<rect x="4" y="2" width="8" height="2" fill="{acc}"/>'
            f'<rect x="3" y="3" width="10" height="1" fill="{acc}"/>'
        )
    else:  # mini radar
        hat = (
            f'<rect x="7" y="2" width="2" height="2" fill="{hi}"/>'
            f'<rect x="6" y="1" width="4" height="1" fill="{acc}"/>'
        )

    # Expressive eyes
    if eye_style == 1:  # happy ^ ^
        eyes = (
            f'<rect x="5" y="7" width="2" height="1" fill="{eye}"/>'
            f'<rect x="5" y="8" width="1" height="1" fill="{eye}" opacity="0.5"/>'
            f'<rect x="9" y="7" width="2" height="1" fill="{eye}"/>'
            f'<rect x="10" y="8" width="1" height="1" fill="{eye}" opacity="0.5"/>'
        )
    elif eye_style == 2:  # cyclops scanner
        eyes = (
            f'<rect x="5" y="7" width="6" height="2" fill="{eye}" opacity="0.25"/>'
            f'<rect x="6" y="7" width="2" height="2" fill="{eye}">'
            f'<animate attributeName="x" values="5;9;5" dur="{blink_dur}" repeatCount="indefinite"/></rect>'
        )
    elif eye_style == 3:  # tall cute blinking eyes
        eyes = (
            f'<rect x="5" y="6" width="2" height="3" fill="{eye}">'
            f'<animate attributeName="height" values="3;3;0.4;3;3" keyTimes="0;0.88;0.92;0.96;1" dur="{blink_dur}" repeatCount="indefinite"/></rect>'
            f'<rect x="9" y="6" width="2" height="3" fill="{eye}">'
            f'<animate attributeName="height" values="3;3;0.4;3;3" keyTimes="0;0.88;0.92;0.96;1" dur="{blink_dur}" repeatCount="indefinite"/></rect>'
            f'<rect x="5" y="6" width="1" height="1" fill="#ffffff" opacity="0.8"/>'
            f'<rect x="9" y="6" width="1" height="1" fill="#ffffff" opacity="0.8"/>'
        )
    elif eye_style == 4:  # pixel specs
        eyes = (
            f'<rect x="4" y="7" width="3" height="2" fill="{acc}" opacity="0.35"/>'
            f'<rect x="9" y="7" width="3" height="2" fill="{acc}" opacity="0.35"/>'
            f'<rect x="7" y="7" width="2" height="1" fill="{acc}" opacity="0.6"/>'
            f'<rect x="5" y="7" width="2" height="2" fill="{eye}">'
            f'<animate attributeName="height" values="2;2;0.3;2;2" keyTimes="0;0.89;0.93;0.97;1" dur="{blink_dur}" repeatCount="indefinite"/></rect>'
            f'<rect x="9" y="7" width="2" height="2" fill="{eye}">'
            f'<animate attributeName="height" values="2;2;0.3;2;2" keyTimes="0;0.89;0.93;0.97;1" dur="{blink_dur}" repeatCount="indefinite"/></rect>'
        )
    elif eye_style == 5:  # chill sleek bar
        eyes = (
            f'<rect x="5" y="7" width="6" height="1" fill="{eye}">'
            f'<animate attributeName="opacity" values="1;0.55;1" dur="{blink_dur}" repeatCount="indefinite"/></rect>'
            f'<rect x="6" y="8" width="4" height="1" fill="{eye}" opacity="0.3"/>'
        )
    else:  # classic friendly blink
        eyes = (
            f'<rect x="5" y="7" width="2" height="2" fill="{eye}">'
            f'<animate attributeName="height" values="2;2;0.3;2;2" keyTimes="0;0.88;0.92;0.96;1" dur="{blink_dur}" repeatCount="indefinite"/></rect>'
            f'<rect x="9" y="7" width="2" height="2" fill="{eye}">'
            f'<animate attributeName="height" values="2;2;0.3;2;2" keyTimes="0;0.88;0.92;0.96;1" dur="{blink_dur}" repeatCount="indefinite"/></rect>'
            f'<rect x="5" y="7" width="1" height="1" fill="#ffffff" opacity="0.7"/>'
            f'<rect x="9" y="7" width="1" height="1" fill="#ffffff" opacity="0.7"/>'
        )

    # Subtle chest detail
    if chest_style == 1:  # mini equalizer
        chest = (
            f'<rect x="6" y="13" width="1" height="2" fill="{eye}" opacity="0.8"/>'
            f'<rect x="8" y="14" width="1" height="1" fill="{acc}"/>'
            f'<rect x="9" y="13" width="1" height="2" fill="{eye}" opacity="0.6"/>'
        )
    elif chest_style == 2:  # tiny pixel bowtie
        chest = (
            f'<rect x="6" y="12" width="1" height="2" fill="{acc}"/>'
            f'<rect x="7" y="13" width="2" height="1" fill="{eye}"/>'
            f'<rect x="9" y="12" width="1" height="2" fill="{acc}"/>'
        )
    elif chest_style == 3:  # pulsing heart spark
        chest = (
            f'<rect x="7" y="13" width="2" height="2" fill="{acc}">'
            f'<animate attributeName="opacity" values="0.95;0.35;0.95" dur="{glow_dur}" repeatCount="indefinite"/></rect>'
        )
    else:  # core badge
        chest = (
            f'<rect x="6" y="13" width="4" height="2" fill="{visor}"/>'
            f'<rect x="7" y="13" width="2" height="1" fill="{acc}">'
            f'<animate attributeName="opacity" values="0.9;0.35;0.9" dur="{glow_dur}" repeatCount="indefinite"/></rect>'
        )

    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">'
        f'<defs><linearGradient id="g{gid}" x1="0" y1="0" x2="0" y2="1">'
        f'<stop offset="0%" stop-color="{bg2}"/><stop offset="100%" stop-color="{bg1}"/>'
        f'</linearGradient></defs>'
        f'<rect width="16" height="16" fill="url(#g{gid})"/>'
        f'<rect x="{star_x1}" y="{star_y1}" width="1" height="1" fill="{acc}" opacity="0.22"/>'
        f'<rect x="{star_x2}" y="{star_y2}" width="1" height="1" fill="{eye}" opacity="0.22"/>'
        f'<g><animateTransform attributeName="transform" type="translate" values="0,0;0,-0.4;0,0" dur="{bob_dur}" repeatCount="indefinite"/>'
        f'{hat}{head}'
        f'<rect x="4" y="6" width="8" height="4" fill="{visor}"/>'
        f'{eyes}'
        f'<rect x="6" y="11" width="4" height="1" fill="{sh}"/>'
        f'<rect x="3" y="12" width="10" height="4" fill="{body}"/>'
        f'<rect x="3" y="12" width="10" height="1" fill="{hi}"/>'
        f'{chest}'
        f'</g></svg>'
    )


def default_avatar(bot_id, name="", role=""):
    hay = f"{bot_id} {name} {role}".casefold()
    if "meshchief" in hay:
        return "bot-meshchief.svg"
    # Every single bot gets its own unique, subtly randomized 16-bit animated character!
    seed = f"{bot_id}:{name}:{role}".encode("utf-8", "ignore")
    tag = hashlib.sha256(seed).hexdigest()[:10]
    return f"gen-{tag}.svg"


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
    if patch.get("clear_error"):
        target["last_status"] = "ok"
        target["last_error"] = None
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


# ---- GitHub 1-Click Update Checker & Applier ----
GITHUB_REPO = "MeshChiefOfficial/hermes-mesh"
_UPDATE_CACHE = {"ts": 0.0, "data": None}


def _local_git_sha():
    here = Path(__file__).resolve().parent
    sha_file = here / ".git-sha"
    if sha_file.is_file():
        s = sha_file.read_text(encoding="utf-8", errors="ignore").strip()
        if s:
            return s[:40]
    try:
        r = subprocess.run(
            ["git", "-C", str(here), "rev-parse", "HEAD"],
            capture_output=True, text=True, timeout=3,
        )
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout.strip()[:40]
    except Exception:
        pass
    return ""


def check_github_update(force=False):
    now = time.time()
    if not force and _UPDATE_CACHE["data"] and (now - _UPDATE_CACHE["ts"]) < 1800:
        return _UPDATE_CACHE["data"]
    cur_sha = _local_git_sha()
    out = {
        "ok": True,
        "repo": GITHUB_REPO,
        "repo_url": f"https://github.com/{GITHUB_REPO}",
        "current_sha": cur_sha[:7] if cur_sha else "",
        "latest_sha": "",
        "latest_message": "",
        "latest_date": "",
        "update_available": False,
        "checked_at": int(now),
    }
    try:
        req = urllib.request.Request(
            f"https://api.github.com/repos/{GITHUB_REPO}/commits/main",
            headers={
                "User-Agent": "hermes-mesh-updater/2.0",
                "Accept": "application/vnd.github+json",
            },
        )
        with urllib.request.urlopen(req, timeout=6) as resp:
            body = json.loads(resp.read().decode("utf-8", "ignore"))
        sha = str(body.get("sha") or "")
        commit = body.get("commit") or {}
        msg = str(commit.get("message") or "").splitlines()[0][:120]
        date_str = str((commit.get("committer") or {}).get("date") or "")
        out["latest_sha"] = sha[:7]
        out["latest_full_sha"] = sha
        out["latest_message"] = msg
        out["latest_date"] = date_str
        if sha and cur_sha and not sha.startswith(cur_sha[:7]):
            out["update_available"] = True
    except Exception as exc:
        out["ok"] = False
        out["error"] = str(exc)[:160]
    _UPDATE_CACHE["ts"] = now
    _UPDATE_CACHE["data"] = out
    return out


def apply_github_update():
    """Apply the latest Hermes Mesh update from GitHub cleanly and schedule a service reload."""
    here = Path(__file__).resolve().parent
    info = check_github_update(force=True)
    if not info.get("ok") or not info.get("latest_full_sha"):
        return {"ok": False, "error": info.get("error") or "Could not reach GitHub"}

    # 1. If running directly from a git checkout, fast-forward pull
    if (here / ".git").exists():
        r = subprocess.run(
            ["git", "-C", str(here), "pull", "--ff-only", "origin", "main"],
            capture_output=True, text=True, timeout=45,
        )
        if r.returncode != 0:
            return {"ok": False, "error": (r.stderr or r.stdout or "git pull failed").strip()[:240]}
        (here / ".git-sha").write_text(info["latest_full_sha"] + "\n", encoding="utf-8")
    else:
        # 2. Download clean tarball from GitHub main and sync host/ files
        import tarfile, tempfile, shutil
        tar_url = f"https://github.com/{GITHUB_REPO}/archive/{info['latest_full_sha']}.tar.gz"
        with tempfile.TemporaryDirectory(prefix="hm-upd-") as td:
            tgz = Path(td) / "src.tar.gz"
            req = urllib.request.Request(tar_url, headers={"User-Agent": "hermes-mesh-updater/2.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                tgz.write_bytes(resp.read())
            with tarfile.open(tgz, "r:gz") as tf:
                tf.extractall(td)
            roots = [p for p in Path(td).iterdir() if p.is_dir()]
            if not roots:
                return {"ok": False, "error": "Downloaded archive was empty"}
            host_src = roots[0] / "host"
            if not host_src.is_dir():
                return {"ok": False, "error": "Archive missing host/ directory"}
            for item in host_src.iterdir():
                if item.name in ("state", "venv", ".git", "__pycache__"):
                    continue
                dst = here / item.name
                if item.is_dir():
                    shutil.copytree(item, dst, dirs_exist_ok=True)
                else:
                    shutil.copy2(item, dst)
        (here / ".git-sha").write_text(info["latest_full_sha"] + "\n", encoding="utf-8")

    _UPDATE_CACHE["ts"] = 0.0
    _UPDATE_CACHE["data"] = None
    # Schedule non-blocking service restart so HTTP response returns cleanly first
    subprocess.Popen(
        ["bash", "-c", "sleep 1.2 && (systemctl --user restart bot-desk.service 2>/dev/null || systemctl restart bot-desk.service 2>/dev/null || true)"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    return {
        "ok": True,
        "updated_to": info["latest_sha"],
        "message": info["latest_message"],
        "restarting": True,
    }

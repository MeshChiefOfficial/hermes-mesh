"""Generic HERMES_HOME/cron/ reader for Daily Briefing, Since-the-brief digest, and Routine chat cards."""

import datetime as dt
import json
import os
from pathlib import Path
import re
import time
import uuid

SILENT = {"[silent]", "silent", "no_reply", "no reply", ""}
BRIEF_RE = re.compile(r"\b(daily\s+brief(?:ing)?|morning\s+brief(?:ing)?|daily\s+digest|daily\s+summary)\b", re.I)
STAMP_RE = re.compile(r"(\d{4}-\d{2}-\d{2})_(\d{2}-\d{2}-\d{2})\.md$")
SECRET_LINE_RE = re.compile(
    r"(?im)^.*(?:BEGIN [A-Z ]*PRIVATE KEY|\bBearer\s+[A-Za-z0-9_.-]{8,}|"
    r"(?:api[_ -]?key|access[_ -]?token|password|secret)\s*[:=]\s*\S+).*$"
)


MAX_AUTO_HEALS_24H = 2
RECOVERY_COOLDOWN_SECS = 1800
STREAK_BREAKER = 3

FAIL_BODY_RE = re.compile(
    r"(?i)(?:exited with code [1-9]\d*|traceback \(most recent call last\)|"
    r"\bfatal\b|\bfailed\s+rc=|code:(?:control_refused|connect_pending|pro_required|remote_admin_disabled|lease_invalid)|"
    r"^\s*error:\s+\S)",
    re.M,
)
HUMAN_ONLY_RE = re.compile(
    r"(?i)(?:not signed in|signed out|logged out|login wall|\b2fa\b|\bcaptcha\b|"
    r"stop-x-warning|account suspended|account locked|code:pro_required|"
    r"code:remote_admin_disabled|budget guard|spend guard|billing|payment required)"
)


def init_tables(db):
    db.execute(
        """CREATE TABLE IF NOT EXISTS cron_links(
            job_id TEXT PRIMARY KEY,
            bot_id TEXT NOT NULL,
            deliver_chat INTEGER NOT NULL DEFAULT 1,
            auto_heal INTEGER NOT NULL DEFAULT 1,
            thread_id TEXT NOT NULL DEFAULT ''
        )"""
    )
    for col_sql in (
        "ALTER TABLE cron_links ADD COLUMN auto_heal INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE cron_links ADD COLUMN thread_id TEXT NOT NULL DEFAULT ''",
    ):
        try:
            db.execute(col_sql)
        except Exception:
            pass
    db.execute(
        """CREATE TABLE IF NOT EXISTS routine_deliveries(
            run_key TEXT PRIMARY KEY,
            job_id TEXT NOT NULL,
            bot_id TEXT NOT NULL,
            turn_id TEXT NOT NULL,
            delivered REAL NOT NULL
        )"""
    )
    db.execute(
        """CREATE TABLE IF NOT EXISTS cron_recovery_attempts(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_id TEXT NOT NULL,
            run_key TEXT NOT NULL UNIQUE,
            bot_id TEXT NOT NULL,
            action TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            turn_id TEXT NOT NULL DEFAULT '',
            created REAL NOT NULL
        )"""
    )


def _read_bounded(path, limit=512_000):
    try:
        if path.is_symlink() or not path.is_file():
            return ""
        with path.open("rb") as f:
            raw = f.read(limit)
        return raw.decode("utf-8", "replace")
    except OSError:
        return ""


def _parse_iso(value):
    if not value:
        return 0.0
    try:
        return dt.datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except (ValueError, TypeError):
        return 0.0


def _stamp_from_filename(path):
    m = STAMP_RE.search(path.name)
    if not m:
        try:
            return path.stat().st_mtime
        except OSError:
            return 0.0
    try:
        return dt.datetime.strptime(m.group(1) + " " + m.group(2).replace("-", ":"), "%Y-%m-%d %H:%M:%S").timestamp()
    except ValueError:
        return 0.0


def extract_response(path):
    """Extract only the final response body from a Hermes cron markdown output file."""
    text = _read_bounded(path)
    if not text:
        return ""
    header, sep, body = text.partition("\n---\n")
    if sep and "**Mode:** no_agent (script)" in header and "## Prompt" not in header:
        out = body.strip()
    else:
        parts = re.split(r"(?m)^## Response[ \t]*$", text)
        out = parts[-1].strip() if len(parts) > 1 else ""
    if not out:
        return ""
    out = SECRET_LINE_RE.sub("[redacted]", out).strip()
    if out.lower() in SILENT:
        return ""
    return out[:28_000]


def list_jobs(home):
    """Read scheduled jobs from HERMES_HOME/cron/jobs.json."""
    jobs_file = Path(home) / "cron" / "jobs.json"
    text = _read_bounded(jobs_file, limit=2_000_000)
    if not text:
        return []
    try:
        data = json.loads(text)
    except ValueError:
        return []
    raw_jobs = data.get("jobs", data) if isinstance(data, dict) else data
    if not isinstance(raw_jobs, list):
        return []
    result = []
    for j in raw_jobs:
        if not isinstance(j, dict) or not j.get("id"):
            continue
        sched = j.get("schedule")
        sched_disp = sched.get("display") or sched.get("expr") or "" if isinstance(sched, dict) else str(sched or "")
        result.append(
            {
                "id": str(j["id"]),
                "name": str(j.get("name") or j["id"])[:120],
                "schedule": str(sched_disp)[:80],
                "enabled": bool(j.get("enabled", True)),
                "state": str(j.get("state") or ("scheduled" if j.get("enabled", True) else "paused")),
                "last_status": str(j.get("last_status") or ""),
                "last_error": str(j.get("last_error") or "")[:300],
                "failure_streak": int(j.get("failure_streak") or 0),
                "script": str(j.get("script") or "")[:200],
                "last_run_at": str(j.get("last_run_at") or ""),
                "last_run_ts": _parse_iso(j.get("last_run_at")),
            }
        )
    return result


def latest_output(home, job_id):
    """Return (filename, timestamp, text) for the newest non-empty output of job_id."""
    out_dir = Path(home) / "cron" / "output" / str(job_id)
    if not out_dir.is_dir():
        return None
    try:
        files = sorted((p for p in out_dir.iterdir() if p.is_file() and p.suffix == ".md"), reverse=True)
    except OSError:
        return None
    for path in files[:6]:
        body = extract_response(path)
        if body:
            return path.name, _stamp_from_filename(path), body
    return None


def _auto_match_bot(job_name, bots):
    """Match a cron job to a bot when the job name clearly starts with or names that bot."""
    low = job_name.casefold().strip()
    for b in sorted(bots, key=lambda r: len(r["name"]), reverse=True):
        name = (b["name"] or "").strip()
        if len(name) < 3:
            continue
        nlow = name.casefold()
        if low.startswith(nlow + " ") or low.startswith(nlow + ":") or low == nlow:
            return b["id"]
    return ""


def get_links(db):
    init_tables(db)
    out = {}
    for r in db.execute("SELECT * FROM cron_links"):
        keys = r.keys() if hasattr(r, "keys") else ()
        ah = bool(r["auto_heal"]) if "auto_heal" in keys else True
        tid = str(r["thread_id"] or "") if "thread_id" in keys else ""
        out[r["job_id"]] = {"bot_id": r["bot_id"], "deliver_chat": bool(r["deliver_chat"]), "auto_heal": ah, "thread_id": tid}
    return out


def set_link(db, job_id, bot_id, deliver_chat=True, auto_heal=True, thread_id=""):
    init_tables(db)
    if not bot_id:
        db.execute("DELETE FROM cron_links WHERE job_id=?", (job_id,))
        return
    db.execute(
        "INSERT OR REPLACE INTO cron_links(job_id, bot_id, deliver_chat, auto_heal, thread_id) VALUES(?,?,?,?,?)",
        (job_id, bot_id, 1 if deliver_chat else 0, 1 if auto_heal else 0, str(thread_id or "")[:64]),
    )


def classify_cron_failure(job, body):
    """Return None (healthy), 'human_only' (auth/CAPTCHA/billing), or 'recoverable'."""
    status = str(job.get("last_status") or "").strip().lower()
    streak = int(job.get("failure_streak") or 0)
    err = str(job.get("last_error") or "").strip()
    text = f"{err}\n{body or ''}"
    is_fail = status in ("error", "failed", "timeout") or streak >= 1 or bool(FAIL_BODY_RE.search(body or ""))
    if not is_fail:
        return None
    if HUMAN_ONLY_RE.search(text):
        return "human_only"
    return "recoverable"


def plan_cron_recoveries(home, db, *, max_24h=MAX_AUTO_HEALS_24H, cooldown_secs=RECOVERY_COOLDOWN_SECS, streak_breaker=STREAK_BREAKER):
    """Evaluate newly failed linked crons and return bounded auto-heal plans (with circuit breaker)."""
    init_tables(db)
    jobs = {j["id"]: j for j in list_jobs(home)}
    if not jobs:
        return []
    bot_rows = [
        {"id": r["id"], "name": r["name"]}
        for r in db.execute("SELECT id,name FROM bots WHERE COALESCE(kind,'project')='project'")
    ]
    bots = {r["id"]: r["name"] for r in bot_rows}
    links = get_links(db)
    now = time.time()
    recent_cutoff = now - 6 * 3600
    day_cutoff = now - 24 * 3600
    plans = []
    for job_id, job in jobs.items():
        if not job.get("enabled"):
            continue
        info = links.get(job_id)
        if info is not None:
            if not info.get("auto_heal", True):
                continue
            bot_id = info.get("bot_id")
        else:
            bot_id = _auto_match_bot(job["name"], bot_rows)
        if not bot_id or bot_id not in bots:
            continue
        out = latest_output(home, job_id)
        if not out:
            continue
        fname, ts, body = out
        if ts and ts < recent_cutoff:
            continue
        run_key = f"{job_id}:{fname}"
        if db.execute("SELECT 1 FROM cron_recovery_attempts WHERE run_key=?", (run_key,)).fetchone():
            continue
        kind = classify_cron_failure(job, body)
        if not kind:
            continue
        if kind == "human_only":
            turn_id = uuid.uuid4().hex
            msg = (
                f"Routine **{job['name']}** hit a human-only blocker (auth/CAPTCHA/account/plan gate), "
                f"so auto-recovery was skipped.\n\n"
                f"Choose an option:\n"
                f"1. I resolved it — retry {job['name']} now\n"
                f"2. Pause {job['name']} for now\n"
                f"3. Show full failure output"
            )
            db.execute(
                """INSERT INTO turns(id,bot,prompt,reply,state,started,ended,activity,phase)
                   VALUES(?,?,?,?,'blocked',?,?,'{}',?)""",
                (turn_id, bot_id, f"Routine needs you · {job['name']}", msg, now, now, f"Needs you · {job['name']}"),
            )
            db.execute(
                "INSERT INTO cron_recovery_attempts(job_id,run_key,bot_id,action,reason,turn_id,created) VALUES(?,?,?,?,?,?,?)",
                (job_id, run_key, bot_id, "human_handoff", "human_only_blocker", turn_id, now),
            )
            continue
        rec_24h = db.execute(
            "SELECT COUNT(*) FROM cron_recovery_attempts WHERE job_id=? AND action='auto_heal' AND created>?",
            (job_id, day_cutoff),
        ).fetchone()[0]
        last_row = db.execute(
            "SELECT created FROM cron_recovery_attempts WHERE job_id=? AND action='auto_heal' ORDER BY created DESC LIMIT 1",
            (job_id,),
        ).fetchone()
        streak = int(job.get("failure_streak") or 0)
        if rec_24h >= max_24h or streak >= streak_breaker:
            turn_id = uuid.uuid4().hex
            why = f"{rec_24h} auto-recoveries in 24h" if rec_24h >= max_24h else f"{streak} consecutive failures"
            msg = (
                f"Auto-recovery paused for **{job['name']}** ({why} — guardrail circuit breaker tripped). "
                f"Needs your call before trying again.\n\n"
                f"Choose an option:\n"
                f"1. Run 1 manual fix pass now\n"
                f"2. Pause {job['name']} until fixed\n"
                f"3. Inspect full error log"
            )
            db.execute(
                """INSERT INTO turns(id,bot,prompt,reply,state,started,ended,activity,phase)
                   VALUES(?,?,?,?,'blocked',?,?,'{}',?)""",
                (turn_id, bot_id, f"Auto-recovery paused · {job['name']}", msg, now, now, f"Circuit breaker · {job['name']}"),
            )
            db.execute(
                "INSERT INTO cron_recovery_attempts(job_id,run_key,bot_id,action,reason,turn_id,created) VALUES(?,?,?,?,?,?,?)",
                (job_id, run_key, bot_id, "circuit_breaker", why, turn_id, now),
            )
            continue
        if last_row and (now - float(last_row["created"] or 0)) < cooldown_secs:
            continue
        attempt_num = rec_24h + 1
        db.execute(
            "INSERT INTO cron_recovery_attempts(job_id,run_key,bot_id,action,reason,turn_id,created) VALUES(?,?,?,?,?,?,?)",
            (job_id, run_key, bot_id, "auto_heal", f"attempt_{attempt_num}_of_{max_24h}", "", now),
        )
        script_hint = f" (script: `{job['script']}`)" if job.get("script") else ""
        excerpt = (body or "")[-1800:].strip()
        agent_prompt = (
            f"[Autonomous Cron Self-Heal · Attempt {attempt_num}/{max_24h}]\n"
            f"Scheduled routine **{job['name']}** (`{job_id}`{script_hint}) failed.\n"
            f"Last status: {job.get('last_status') or 'error'} · Failure streak: {streak}"
            + (f" · Last error: {job['last_error']}" if job.get("last_error") else "")
            + f"\n\nRecent failure output:\n```\n{excerpt}\n```\n\n"
            "Instructions (strict guardrails):\n"
            "1. Read the failing script/logs to diagnose the real root cause.\n"
            "2. Back up any file before editing and only apply safe, reversible fixes.\n"
            "3. Verify your fix with a read-only check or dry-run (do NOT double-post live content).\n"
            "4. If this requires human sign-in, CAPTCHA, billing, or cannot be safely fixed in 1 pass, stop immediately and end with `Choose an option:` (2-3 crisp options)."
        )
        plans.append(
            {
                "job_id": job_id,
                "job_name": job["name"],
                "run_key": run_key,
                "bot_id": bot_id,
                "thread_id": str(info.get("thread_id") or "") if info else "",
                "attempt": attempt_num,
                "display_prompt": f"Auto-heal ({attempt_num}/{max_24h}) · {job['name']}",
                "agent_prompt": agent_prompt,
            }
        )
    return plans


def daily_briefing(home, preferred_job_id=""):
    """Locate and return the latest Daily Briefing output from HERMES_HOME/cron/."""
    jobs = list_jobs(home)
    candidates = []
    if preferred_job_id:
        match = next((j for j in jobs if j["id"] == preferred_job_id), None)
        if match:
            candidates.append(match)
    for j in jobs:
        if j["id"] == preferred_job_id:
            continue
        if BRIEF_RE.search(j["name"]):
            candidates.append(j)
    # Prefer exact "daily briefing" / "morning briefing" first, then most recent run
    candidates.sort(
        key=lambda j: (
            0 if j["id"] == preferred_job_id else 1,
            0 if "daily brief" in j["name"].casefold() or "morning brief" in j["name"].casefold() else 1,
            -j["last_run_ts"],
        )
    )
    for job in candidates:
        out = latest_output(home, job["id"])
        if not out:
            continue
        fname, ts, body = out
        first_line = next((ln.strip().lstrip("#*>- ").strip() for ln in body.splitlines() if ln.strip()), "")
        date_label = ""
        if ts:
            try:
                date_label = dt.datetime.fromtimestamp(ts).strftime("%b %-d, %Y")
            except ValueError:
                date_label = dt.datetime.fromtimestamp(ts).strftime("%b %d, %Y")
        return {
            "job_id": job["id"],
            "name": job["name"],
            "date_label": date_label,
            "timestamp": ts,
            "preview": first_line[:180],
            "body": body,
            "run_file": fname,
        }
    return None


def sync_linked_routines(home, db):
    """Deliver any newly finished linked cron job outputs as clean Routine cards in bot chats."""
    init_tables(db)
    jobs = {j["id"]: j for j in list_jobs(home)}
    if not jobs:
        return 0
    bots = {
        r["id"]: r["name"]
        for r in db.execute("SELECT id,name FROM bots WHERE COALESCE(kind,'project')='project'")
    }
    links = get_links(db)
    delivered = 0
    cutoff = time.time() - 72 * 3600
    for job_id, info in links.items():
        if not info.get("deliver_chat"):
            continue
        bot_id = info.get("bot_id")
        job = jobs.get(job_id)
        if not job or bot_id not in bots:
            continue
        out = latest_output(home, job_id)
        if not out:
            continue
        fname, ts, body = out
        if ts and ts < cutoff:
            continue
        run_key = f"{job_id}:{fname}"
        if db.execute("SELECT 1 FROM routine_deliveries WHERE run_key=?", (run_key,)).fetchone():
            continue
        # Avoid duplicating if a turn with identical prompt/reply already exists from a prior import
        dup = db.execute(
            "SELECT id FROM turns WHERE bot=? AND (prompt=? OR substr(reply,1,160)=substr(?,1,160)) AND started>? LIMIT 1",
            (bot_id, job["name"], body, (ts or time.time()) - 600),
        ).fetchone()
        turn_id = dup["id"] if dup else uuid.uuid4().hex
        if not dup:
            stamp = ts or time.time()
            tid = str(info.get("thread_id") or "")
            db.execute(
                """INSERT INTO turns(id,bot,prompt,reply,state,started,ended,activity,phase,thread_id)
                   VALUES(?,?,?,?,'done',?,?,'{}',?,?)""",
                (turn_id, bot_id, job["name"], body, stamp, stamp, "Routine · " + job["name"], tid),
            )
            delivered += 1
        db.execute(
            "INSERT OR IGNORE INTO routine_deliveries(run_key,job_id,bot_id,turn_id,delivered) VALUES(?,?,?,?,?)",
            (run_key, job_id, bot_id, turn_id, time.time()),
        )
    return delivered


def digest_payload(home, db, preferred_brief_job=""):
    """Build the Home Daily Briefing + Since the brief + Routines summary payload."""
    init_tables(db)
    brief = daily_briefing(home, preferred_job_id=preferred_brief_job)
    since_ts = brief["timestamp"] if brief and brief.get("timestamp") else (time.time() - 24 * 3600)
    bots = {
        r["id"]: {"name": r["name"], "color": r["color"] or ""}
        for r in db.execute("SELECT id,name,COALESCE(color,'') AS color FROM bots WHERE COALESCE(kind,'project')='project'")
    }
    rows = db.execute(
        """SELECT id,bot,prompt,reply,phase,started,ended FROM turns
           WHERE COALESCE(ended,started) > ? AND trim(COALESCE(reply,'')) != ''
           ORDER BY COALESCE(ended,started) DESC LIMIT 20""",
        (since_ts,),
    ).fetchall()
    updates = []
    seen_bots = {}
    for r in rows:
        meta = bots.get(r["bot"])
        if not meta:
            continue
        if seen_bots.get(r["bot"], 0) >= 2:
            continue
        seen_bots[r["bot"]] = seen_bots.get(r["bot"], 0) + 1
        reply_clean = re.sub(r"\s+", " ", (r["reply"] or "").strip())
        updates.append(
            {
                "turn_id": r["id"],
                "bot_id": r["bot"],
                "bot_name": meta["name"],
                "bot_color": meta["color"],
                "title": (r["phase"] if (r["phase"] or "").startswith("Routine · ") else (r["prompt"] or "")[:90]),
                "excerpt": reply_clean[:220],
                "timestamp": r["ended"] or r["started"] or 0,
            }
        )
        if len(updates) >= 8:
            break
    return {"briefing": brief, "since_brief": updates}


def routines_inventory(home, db, preferred_brief_job=""):
    """Return all Hermes cron jobs with their bot link status and suggested auto-match."""
    init_tables(db)
    bots = [
        {"id": r["id"], "name": r["name"]}
        for r in db.execute("SELECT id,name FROM bots WHERE COALESCE(kind,'project')='project' ORDER BY COALESCE(starred,0) DESC, name")
    ]
    links = get_links(db)
    jobs = list_jobs(home)
    threads_by_bot = {}
    try:
        for tr in db.execute("SELECT id, bot, title FROM bot_threads WHERE archived=0 ORDER BY created ASC"):
            threads_by_bot.setdefault(tr["bot"], []).append({"id": tr["id"], "title": tr["title"]})
    except Exception:
        pass
    day_cutoff = time.time() - 24 * 3600
    out = []
    for j in jobs:
        link = links.get(j["id"])
        suggested = "" if link else _auto_match_bot(j["name"], bots)
        rec_24h = db.execute(
            "SELECT COUNT(*) FROM cron_recovery_attempts WHERE job_id=? AND action='auto_heal' AND created>?",
            (j["id"], day_cutoff),
        ).fetchone()[0]
        out.append(
            {
                **j,
                "bot_id": link["bot_id"] if link else "",
                "deliver_chat": link["deliver_chat"] if link else True,
                "auto_heal": link.get("auto_heal", True) if link else True,
                "thread_id": link.get("thread_id", "") if link else "",
                "recoveries_24h": int(rec_24h or 0),
                "suggested_bot_id": suggested,
                "is_briefing": bool(preferred_brief_job and j["id"] == preferred_brief_job) or (not preferred_brief_job and bool(BRIEF_RE.search(j["name"]))),
            }
        )
    out.sort(key=lambda r: (0 if r["bot_id"] else 1, 0 if r["enabled"] else 1, -r["last_run_ts"]))
    return {"jobs": out, "bots": bots, "bot_threads": threads_by_bot, "briefing_job": preferred_brief_job}

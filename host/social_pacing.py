"""Reusable natural pacing, anti-old-reddit URL guard, positive auth check, and anti-double-post ledger for Hermes Mesh bots."""
import hashlib
import json
import os
import pathlib
import random
import re
import time
from urllib.parse import urlparse, urlunparse

DEFAULT_LEDGER = pathlib.Path.home() / ".local/share/bot-desk/state/social-post-ledger.json"

POSITIVE_AUTH_SIGNALS = {
    "reddit": ("create post", "open inbox", "expand user menu", "open chat"),
    "x": ("account menu", "post text", "notifications", "direct messages"),
    "linkedin": ("start a post", "notifications", "messaging", "me"),
}


def normalize_social_url(url: str) -> str:
    """Rewrite legacy scrape URLs (like old.reddit.com) to modern UI URLs."""
    raw = str(url or "").strip()
    if not raw:
        return raw
    p = urlparse(raw)
    host = (p.netloc or "").lower()
    if host in ("old.reddit.com", "np.reddit.com", "i.reddit.com"):
        p = p._replace(netloc="www.reddit.com")
        return urlunparse(p)
    return raw


def has_positive_auth(platform: str, elements: list) -> bool:
    """Return True if any verified logged-in DOM signal is present (prevents false sign-in prompts)."""
    needles = POSITIVE_AUTH_SIGNALS.get((platform or "").lower(), ())
    if not needles or not isinstance(elements, list):
        return False
    for el in elements:
        if not isinstance(el, dict):
            continue
        lbl = (el.get("label") or "").strip().lower()
        href = (el.get("href") or "").strip().lower()
        for n in needles:
            if n in lbl or (n == "open inbox" and "/notifications" in href):
                return True
    return False


def jitter_sleep(min_secs: float = 2.0, max_secs: float = 6.5) -> float:
    """Sleep a randomized human-like duration and return the actual seconds slept."""
    lo = max(0.2, float(min_secs))
    hi = max(lo, float(max_secs))
    dur = round(random.uniform(lo, hi), 2)
    time.sleep(dur)
    return dur


def _load_ledger(path: pathlib.Path = DEFAULT_LEDGER) -> dict:
    try:
        if path.is_file():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except (OSError, ValueError):
        pass
    return {"posts": []}


def _content_hash(platform: str, account: str, target: str, text: str) -> str:
    norm = re.sub(r"\s+", " ", (text or "").strip().lower())
    key = f"{platform.lower()}|{account.lower()}|{target.lower()}|{norm}"
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]


def is_already_posted(platform: str, account: str, target: str, text: str, *, window_hours: float = 48.0, path: pathlib.Path = DEFAULT_LEDGER) -> bool:
    """Check whether identical content was already posted within window_hours (anti-double-post guard)."""
    h = _content_hash(platform, account, target, text)
    cutoff = time.time() - max(1.0, float(window_hours)) * 3600.0
    for item in _load_ledger(path).get("posts", []):
        if item.get("hash") == h and float(item.get("ts") or 0) >= cutoff:
            return True
    return False


def record_post(platform: str, account: str, target: str, text: str, *, live_url: str = "", path: pathlib.Path = DEFAULT_LEDGER) -> dict:
    """Record a verified live post in the anti-double-post ledger."""
    data = _load_ledger(path)
    entry = {
        "hash": _content_hash(platform, account, target, text),
        "platform": platform.lower(),
        "account": account,
        "target": target,
        "preview": (text or "").strip()[:140],
        "live_url": live_url,
        "ts": round(time.time(), 2),
    }
    posts = [p for p in data.get("posts", []) if p.get("hash") != entry["hash"]][-400:]
    posts.append(entry)
    data["posts"] = posts
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    return entry

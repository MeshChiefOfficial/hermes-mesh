"""Built-in Remote Desktops & VNC Connector starter extension."""
import asyncio
import time
import urllib.parse
import uuid

import aiohttp

VALID_KINDS = ("vnc_container", "remote_pc", "meshchief_live")


def _clean_url(raw):
    text = str(raw or "").strip()
    if not text or len(text) > 1000:
        return ""
    try:
        parsed = urllib.parse.urlsplit(text)
    except ValueError:
        return ""
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return ""
    if parsed.username is not None or parsed.password is not None:
        return ""
    return text


async def _probe_url(session, url):
    try:
        async with session.get(
            url,
            timeout=aiohttp.ClientTimeout(total=2.0),
            allow_redirects=True,
            ssl=False,
        ) as resp:
            return resp.status < 500, resp.status
    except Exception:
        return False, 0


def register(ctx):
    cache = {"at": 0.0, "statuses": {}}

    def _load_entries():
        raw = ctx.storage.get("desktops", [])
        if not isinstance(raw, list):
            return []
        out = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            url = _clean_url(item.get("url"))
            if not url:
                continue
            kind = str(item.get("kind") or "vnc_container")
            if kind not in VALID_KINDS:
                kind = "vnc_container"
            out.append({
                "id": str(item.get("id") or uuid.uuid4().hex[:12]),
                "name": str(item.get("name") or "Remote Desktop").strip()[:60] or "Remote Desktop",
                "kind": kind,
                "url": url,
                "note": str(item.get("note") or "").strip()[:120],
                "pinned": bool(item.get("pinned")),
            })
        return out

    def _save_entries(entries):
        ctx.storage.set("desktops", entries[:30])
        cache["at"] = 0.0

    async def list_desktops(query, body):
        force = str((query or {}).get("force") or "") in ("1", "true")
        entries = _load_entries()
        now = time.monotonic()
        if entries and (force or now - cache["at"] > 10.0):
            statuses = {}
            async with aiohttp.ClientSession() as session:
                results = await asyncio.gather(
                    *(_probe_url(session, e["url"]) for e in entries),
                    return_exceptions=True,
                )
            for e, res in zip(entries, results):
                if isinstance(res, tuple):
                    statuses[e["id"]] = {"online": bool(res[0]), "http_status": int(res[1])}
                else:
                    statuses[e["id"]] = {"online": False, "http_status": 0}
            cache["statuses"] = statuses
            cache["at"] = now
        out = []
        for e in entries:
            st = cache["statuses"].get(e["id"], {"online": False, "http_status": 0})
            out.append({**e, "online": st["online"], "http_status": st["http_status"]})
        out.sort(key=lambda x: (not x["pinned"], not x["online"], x["name"].lower()))
        return {
            "show_home_card": bool(ctx.settings.get("show_home_card", True)),
            "prefer_meshchief_android": bool(ctx.settings.get("prefer_meshchief_android", False)),
            "desktops": out,
            "online_count": sum(1 for d in out if d["online"]),
            "total_count": len(out),
        }

    def add_desktop(query, body):
        data = body if isinstance(body, dict) else {}
        name = str(data.get("name") or "").strip()[:60]
        url = _clean_url(data.get("url"))
        if not name:
            return {"ok": False, "error": "Enter a name for this desktop or VNC container."}
        if not url:
            return {"ok": False, "error": "Enter a valid http:// or https:// VNC / noVNC URL."}
        kind = str(data.get("kind") or "vnc_container")
        if kind not in VALID_KINDS:
            kind = "vnc_container"
        note = str(data.get("note") or "").strip()[:120]
        entries = _load_entries()
        entry = {
            "id": uuid.uuid4().hex[:12],
            "name": name,
            "kind": kind,
            "url": url,
            "note": note,
            "pinned": False,
        }
        entries.append(entry)
        _save_entries(entries)
        return {"ok": True, "desktop": entry}

    def delete_desktop(query, body):
        data = body if isinstance(body, dict) else {}
        target_id = str(data.get("id") or "").strip()
        entries = [e for e in _load_entries() if e["id"] != target_id]
        _save_entries(entries)
        return {"ok": True}

    def toggle_pin(query, body):
        data = body if isinstance(body, dict) else {}
        target_id = str(data.get("id") or "").strip()
        entries = _load_entries()
        for e in entries:
            if e["id"] == target_id:
                e["pinned"] = not e["pinned"]
        _save_entries(entries)
        return {"ok": True}

    ctx.register_route("GET", "/desktops", list_desktops)
    ctx.register_route("POST", "/desktops", add_desktop)
    ctx.register_route("POST", "/desktops/delete", delete_desktop)
    ctx.register_route("POST", "/desktops/pin", toggle_pin)

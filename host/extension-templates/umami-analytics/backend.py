"""Generic self-hosted Umami Site Analytics extension template for Hermes Mesh.
Reads {base_url, token, sites: [{id, name, domain, website_id}]} from state/umami-analytics.json
(or settings.config_path). Loopback-only by default for safety.
"""
import asyncio
import datetime as dt
import json
from pathlib import Path
import time
from urllib.parse import urlsplit

import aiohttp


def _num(v):
    if isinstance(v, dict):
        v = v.get("value", 0)
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _load_cfg(ctx):
    custom = str(ctx.settings.get("config_path") or "").strip()
    path = Path(custom) if custom else (Path(ctx.state_dir) / "umami-analytics.json")
    default_url = str(ctx.settings.get("umami_url") or "http://127.0.0.1:9200").rstrip("/")
    if not path.is_file():
        return {"configured": False, "config_path": str(path), "base_url": default_url, "token": "", "sites": []}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        base = str(raw.get("base_url") or default_url).rstrip("/")
        parsed = urlsplit(base)
        if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
            return {"configured": False, "config_path": str(path), "error": "umami_url must be loopback http"}
        return {
            "configured": bool(raw.get("token")) and isinstance(raw.get("sites"), list),
            "config_path": str(path),
            "base_url": base,
            "token": str(raw.get("token") or ""),
            "sites": raw.get("sites") or [],
        }
    except Exception as exc:
        return {"configured": False, "config_path": str(path), "error": str(exc)[:120]}


async def _fetch(session, base, token, wid, endpoint, params=None):
    try:
        url = f"{base}/api/websites/{wid}/{endpoint}"
        async with session.get(
            url, params=params, headers={"Authorization": "Bearer " + token},
            timeout=aiohttp.ClientTimeout(total=8), allow_redirects=False,
        ) as resp:
            if resp.status != 200:
                return None
            return await resp.json()
    except Exception:
        return None


def register(ctx):
    async def overview(query, body):
        cfg = _load_cfg(ctx)
        if not cfg.get("configured"):
            return {"configured": False, "config_path": cfg.get("config_path"), "error": cfg.get("error"), "sites": []}
        now_ms = int(time.time() * 1000)
        r7 = {"startAt": now_ms - 7 * 86400000, "endAt": now_ms}
        r1 = {"startAt": now_ms - 86400000, "endAt": now_ms}
        async with aiohttp.ClientSession() as session:
            async def one(s):
                wid = str(s.get("website_id") or "")
                st1, st7, act = await asyncio.gather(
                    _fetch(session, cfg["base_url"], cfg["token"], wid, "stats", r1),
                    _fetch(session, cfg["base_url"], cfg["token"], wid, "stats", r7),
                    _fetch(session, cfg["base_url"], cfg["token"], wid, "active"),
                )
                vis7 = int(_num((st7 or {}).get("visitors", 0)))
                visits7 = int(_num((st7 or {}).get("visits", 0)))
                bounces7 = int(_num((st7 or {}).get("bounces", 0)))
                comp = (st7 or {}).get("comparison") if isinstance((st7 or {}).get("comparison"), dict) else {}
                prev7 = _num(comp.get("visitors", 0))
                delta = round(((vis7 - prev7) / prev7) * 100.0, 1) if prev7 > 0 else None
                return {
                    "id": s.get("id") or s.get("domain") or wid,
                    "name": s.get("name") or s.get("domain") or wid,
                    "domain": s.get("domain") or "",
                    "visitors_today": int(_num((st1 or {}).get("visitors", 0))),
                    "visitors_7d": vis7,
                    "bounce_rate_7d": round(min(100.0, bounces7 / visits7 * 100.0), 1) if visits7 > 0 else None,
                    "delta_7d_pct": delta,
                    "active": int(_num((act or {}).get("visitors", act) if act is not None else 0)),
                }
            cards = await asyncio.gather(*(one(s) for s in cfg["sites"][:20]))
        cards.sort(key=lambda c: -c["visitors_7d"])
        return {
            "configured": True,
            "sites": cards,
            "total_active": sum(c["active"] for c in cards),
            "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        }

    async def site_live(query, body):
        cfg = _load_cfg(ctx)
        sid = str(query.get("id") or "")
        site = next((s for s in cfg.get("sites", []) if (s.get("id") or s.get("domain")) == sid), None)
        if not cfg.get("configured") or not site:
            return {"error": "Site not configured"}
        now_ms = int(time.time() * 1000)
        p5 = {"startAt": now_ms - 5 * 60 * 1000, "endAt": now_ms}
        async with aiohttp.ClientSession() as session:
            pages = await _fetch(session, cfg["base_url"], cfg["token"], site["website_id"], "metrics", dict(p5, type="path", limit=15))
        return {
            "id": sid,
            "live_pages": [{"name": str(r.get("x") or "/"), "value": int(_num(r.get("y")))} for r in (pages or []) if isinstance(r, dict)],
        }

    ctx.register_route("GET", "/overview", overview)
    ctx.register_route("GET", "/live", site_live)

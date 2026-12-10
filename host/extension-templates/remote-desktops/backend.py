"""Generic VNC / Remote Desktops extension template for Hermes Mesh.
Reads user-defined targets from state/remote-desktops.json (or settings.config_path).
Example remote-desktops.json:
[
  {"id": "workstation", "name": "My Linux PC", "subtitle": "VNC desktop", "host": "", "port": 6080, "path": "websockify"}
]
"""
import json
from pathlib import Path


def _load_targets(ctx):
    cfg = str(ctx.settings.get("config_path") or "").strip()
    path = Path(cfg) if cfg else (Path(ctx.state_dir) / "remote-desktops.json")
    if not path.is_file():
        return [], str(path)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        rows = raw.get("desktops", raw) if isinstance(raw, dict) else raw
        if not isinstance(rows, list):
            return [], str(path)
        out = []
        for r in rows[:20]:
            if not isinstance(r, dict) or not r.get("port"):
                continue
            out.append({
                "id": str(r.get("id") or r.get("name") or r.get("port")),
                "name": str(r.get("name") or f"Desktop :{r.get('port')}"),
                "subtitle": str(r.get("subtitle") or f"VNC port {r.get('port')}"),
                "host": str(r.get("host") or ""),
                "port": int(r.get("port")),
                "path": str(r.get("path") or "websockify"),
                "view_only": bool(r.get("view_only", False)),
            })
        return out, str(path)
    except Exception:
        return [], str(path)


def register(ctx):
    async def list_desktops(query, body):
        rows, cfg_path = _load_targets(ctx)
        return {"desktops": rows, "config_path": cfg_path}

    ctx.register_route("GET", "/list", list_desktops)

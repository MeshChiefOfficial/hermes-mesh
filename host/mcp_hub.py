"""Unified MCP Connectors Hub for Hermes Mesh.

Ports upstream Hermes Desktop v0.23.4-v0.23.6 connector management concepts:
- Categorized MCP server cards (Browser / MeshChief, Social, Dev, Custom)
- Per-tool allow/block gating (tools.include / tools.exclude)
- Per-server prompt-token cost overlay (~X.Xk tok/call from tool schema_chars)
- Paste-anything MCP importer (mcp.json, claude mcp add, npx/uvx/docker, URL)
- Cached live probes + direct HTTP JSON-RPC tools/list with CLI fallback
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import re
import shlex
import shutil
import sqlite3
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import aiohttp
try:
    import yaml
except ImportError:
    yaml = None

SAFE_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")

BROWSER_HINTS = ("meshchief", "orbit", "playwright", "puppeteer", "browser", "chrome", "cdp")
SOCIAL_HINTS = ("fanvue", "twitter", "x-", "reddit", "telegram", "discord", "slack", "social", "mail")
DEV_HINTS = ("github", "gitlab", "linear", "jira", "postgres", "sqlite", "docker", "fs", "filesystem", "git", "sentry", "vercel", "supabase")


def _categorize(name: str, cfg: dict[str, Any]) -> str:
    blob = f"{name} {cfg.get('url', '')} {cfg.get('command', '')}".lower()
    if any(k in blob for k in BROWSER_HINTS):
        return "browser"
    if any(k in blob for k in SOCIAL_HINTS):
        return "social"
    if any(k in blob for k in DEV_HINTS):
        return "dev"
    return "custom"


def _read_tools_filter(cfg: dict[str, Any]) -> tuple[list[str] | None, list[str] | None]:
    tools = cfg.get("tools")
    if not isinstance(tools, dict):
        return None, None
    inc = tools.get("include")
    exc = tools.get("exclude")
    inc_list = [str(x) for x in inc if isinstance(x, str)] if isinstance(inc, list) else None
    exc_list = [str(x) for x in exc if isinstance(x, str)] if isinstance(exc, list) else None
    return inc_list, exc_list


def is_tool_enabled(cfg: dict[str, Any], tool_name: str) -> bool:
    inc, exc = _read_tools_filter(cfg)
    if inc is not None:
        return tool_name in inc
    if exc is not None:
        return tool_name not in exc
    return True


def _load_config(home: Path) -> dict[str, Any]:
    path = home / "config.yaml"
    if not path.is_file():
        return {}
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    return data if isinstance(data, dict) else {}


def _save_config(home: Path, data: dict[str, Any]) -> None:
    path = home / "config.yaml"
    if path.is_file():
        try:
            shutil.copy2(path, path.with_suffix(".yaml.bak"))
        except OSError:
            pass
    text = yaml.safe_dump(data, sort_keys=False, allow_unicode=True, default_flow_style=False)
    tmp = path.with_suffix(".yaml.tmp")
    tmp.write_text(text, encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, path)


def _probe_cache_path(state_dir: Path) -> Path:
    return state_dir / "mcp_probes.json"


def _load_probes(state_dir: Path) -> dict[str, Any]:
    p = _probe_cache_path(state_dir)
    if not p.is_file():
        return {}
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_probes(state_dir: Path, probes: dict[str, Any]) -> None:
    p = _probe_cache_path(state_dir)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(probes, indent=2), encoding="utf-8")
    os.replace(tmp, p)


def _estimate_tokens(tools: list[dict[str, Any]], cfg: dict[str, Any]) -> tuple[int | None, int, int]:
    total = 0
    saw_schema = False
    enabled_count = 0
    for t in tools:
        name = str(t.get("name") or "")
        en = is_tool_enabled(cfg, name)
        if en:
            enabled_count += 1
            sc = t.get("schema_chars")
            if isinstance(sc, (int, float)) and sc > 0:
                saw_schema = True
                total += math.ceil(sc / 4)
    return (total if saw_schema else None), enabled_count, len(tools)


def humanize_error(err: str | None) -> dict[str, str] | None:
    if not err:
        return None
    low = err.lower()
    if "401" in low or "403" in low or "auth" in low or "token" in low:
        return {
            "summary": "MeshChief rejected the MCP token or needs a fresh sign-in.",
            "action": "test",
            "action_label": "Re-test Connection",
        }
    if "lease_invalid" in low or "owned by" in low:
        return {
            "summary": "Another task is still holding this browser tab lease.",
            "action": "open_live",
            "action_label": "Open Live to Take Over",
        }
    if "control_refused" in low or "paused" in low:
        return {
            "summary": "Browser control is paused by the owner on that device.",
            "action": "open_live",
            "action_label": "Resume in Live Viewer",
        }
    if "connect" in low or "refused" in low or "timeout" in low or "unreachable" in low:
        return {
            "summary": "Server MeshChief browser is unreachable — you can fail over to your Omarchy PC.",
            "action": "switch_omarchy",
            "action_label": "Use Omarchy Backup",
        }
    return {"summary": err[:180], "action": "test", "action_label": "Retry"}


async def fetch_meshchief_fleet(home: Path) -> dict[str, Any]:
    """Read MeshChief account status and live profiles for the Unified Fleet Health Card."""
    account_email = None
    account_plan = None
    for p in (
        Path("/home/orbit/.config-meshchief/orbit-agent-browser/account-link.json"),
        Path.home() / ".config-meshchief/orbit-agent-browser/account-link.json",
    ):
        if p.is_file():
            try:
                al = json.loads(p.read_text(encoding="utf-8"))
                acc = al.get("account") if isinstance(al.get("account"), dict) else {}
                email = al.get("email") or acc.get("email")
                if email:
                    account_email = str(email)
                    account_plan = str(al.get("plan") or acc.get("plan") or acc.get("tier") or "")
                    break
            except Exception:
                pass

    profiles_out: list[dict[str, Any]] = []
    fleet_error: str | None = None
    cfg = _load_config(home)
    srv = (cfg.get("mcp_servers") or {}).get("meshchief")
    if isinstance(srv, dict) and srv.get("url") and srv.get("enabled", True) is not False:
        try:
            env_map = _load_dotenv(home)
            url = _expand_env(str(srv["url"]), env_map)
            hdrs = {
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
                **{str(k): _expand_env(str(v), env_map) for k, v in (srv.get("headers") or {}).items()},
            }
            timeout = aiohttp.ClientTimeout(total=4)
            async with aiohttp.ClientSession() as session:
                async with session.post(
                    url,
                    json={
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "hermes-mesh", "version": "2.0.2"}},
                    },
                    headers=hdrs,
                    timeout=timeout,
                ) as r1:
                    if r1.status >= 400:
                        raise RuntimeError(f"HTTP {r1.status}")
                    sid = r1.headers.get("Mcp-Session-Id")
                h2 = dict(hdrs)
                if sid:
                    h2["Mcp-Session-Id"] = sid
                async with session.post(
                    url,
                    json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "browser_profiles", "arguments": {}}},
                    headers=h2,
                    timeout=timeout,
                ) as r2:
                    txt = await r2.text()
                    if "text/event-stream" in (r2.headers.get("Content-Type") or "").lower():
                        for line in txt.splitlines():
                            if line.startswith("data:") and line[5:].strip().startswith("{"):
                                txt = line[5:].strip()
                                break
                    body = json.loads(txt)
                    content = ((body.get("result") or {}).get("content") or [])
                    if content and isinstance(content[0], dict) and content[0].get("text"):
                        raw_p = json.loads(content[0]["text"])
                        if isinstance(raw_p, list):
                            for pr in raw_p:
                                if not isinstance(pr, dict) or pr.get("archived"):
                                    continue
                                pid = str(pr.get("id") or "")
                                profiles_out.append({
                                    "id": pid,
                                    "name": str(pr.get("name") or pid),
                                    "color": str(pr.get("color") or "#3b82f6"),
                                    "agent_mode": str(pr.get("agentMode") or "ask"),
                                    "agent_uploads": bool(pr.get("agentUploads")),
                                    "home_host": str(pr.get("homeHostName") or ""),
                                    "online": pr.get("homeStatus") != "offline",
                                    "live_url": os.environ.get("HERMES_MESH_ORBIT_URL", "/orbit"),
                                })
        except Exception as exc:
            fleet_error = str(exc)

    return {
        "account_email": account_email,
        "account_plan": account_plan,
        "profiles": profiles_out,
        "error": fleet_error,
        "recovery": humanize_error(fleet_error),
    }


def list_connectors(
    home: Path,
    state_dir: Path,
    browser_devices: list[dict[str, Any]] | None = None,
    fleet: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cfg = _load_config(home)
    servers = cfg.get("mcp_servers")
    if not isinstance(servers, dict):
        servers = {}
    probes = _load_probes(state_dir)

    items = []
    for name, raw in servers.items():
        if not isinstance(raw, dict):
            continue
        enabled = raw.get("enabled", True) is not False
        transport = "http" if raw.get("url") else "stdio"
        category = _categorize(name, raw)
        inc, exc = _read_tools_filter(raw)
        probe = probes.get(name) if isinstance(probes.get(name), dict) else None
        raw_tools = (probe or {}).get("tools") or []
        est_tokens, enabled_tools, total_tools = _estimate_tokens(raw_tools, raw)

        tools_view = [
            {
                "name": t.get("name", ""),
                "description": (t.get("description") or "")[:140],
                "enabled": is_tool_enabled(raw, str(t.get("name") or "")),
                "est_tokens": math.ceil(t["schema_chars"] / 4) if isinstance(t.get("schema_chars"), (int, float)) and t["schema_chars"] > 0 else None,
            }
            for t in raw_tools
        ]

        has_auth = bool(raw.get("headers") or raw.get("auth") or raw.get("oauth"))
        items.append({
            "name": name,
            "category": category,
            "pinned": name.lower() == "meshchief",
            "transport": transport,
            "endpoint": str(raw.get("url") or raw.get("command") or ""),
            "args": raw.get("args") if isinstance(raw.get("args"), list) else [],
            "enabled": enabled,
            "has_auth": has_auth,
            "filter": {"include": inc, "exclude": exc},
            "probe": {
                "ok": probe.get("ok") if probe else None,
                "error": probe.get("error") if probe else None,
                "recovery": humanize_error(probe.get("error")) if (probe and not probe.get("ok")) else None,
                "latency_ms": probe.get("latency_ms") if probe else None,
                "tested_at": probe.get("tested_at") if probe else None,
                "total_tools": total_tools,
                "enabled_tools": enabled_tools,
                "est_tokens": est_tokens,
            },
            "tools": tools_view,
        })

    # Sort: MeshChief first, then enabled, then alphabetical
    items.sort(key=lambda x: (0 if x["pinned"] else 1, 0 if x["enabled"] else 1, x["name"].lower()))
    total_tokens = sum(i["probe"]["est_tokens"] or 0 for i in items if i["enabled"])
    return {
        "connectors": items,
        "summary": {
            "total": len(items),
            "enabled": sum(1 for i in items if i["enabled"]),
            "total_enabled_tools": sum(i["probe"]["enabled_tools"] for i in items if i["enabled"]),
            "est_tokens_per_call": total_tokens,
        },
        "meshchief_devices": browser_devices or [],
        "meshchief_fleet": fleet or {},
    }


def toggle_connector(home: Path, name: str, enabled: bool) -> dict[str, Any]:
    cfg = _load_config(home)
    servers = cfg.setdefault("mcp_servers", {})
    if name not in servers or not isinstance(servers[name], dict):
        raise ValueError(f"Unknown MCP connector: {name}")
    servers[name]["enabled"] = bool(enabled)
    _save_config(home, cfg)
    return {"ok": True, "name": name, "enabled": bool(enabled)}


def update_tools_filter(home: Path, name: str, include: list[str] | None, exclude: list[str] | None) -> dict[str, Any]:
    cfg = _load_config(home)
    servers = cfg.setdefault("mcp_servers", {})
    if name not in servers or not isinstance(servers[name], dict):
        raise ValueError(f"Unknown MCP connector: {name}")
    srv = servers[name]
    tools_obj: dict[str, Any] = {}
    if include is not None:
        tools_obj["include"] = sorted({str(x).strip() for x in include if str(x).strip()})
    elif exclude is not None:
        clean_exc = sorted({str(x).strip() for x in exclude if str(x).strip()})
        if clean_exc:
            tools_obj["exclude"] = clean_exc
    if tools_obj:
        srv["tools"] = tools_obj
    else:
        srv.pop("tools", None)
    _save_config(home, cfg)
    return {"ok": True, "name": name, "tools": tools_obj}


def delete_connector(home: Path, state_dir: Path, name: str) -> dict[str, Any]:
    cfg = _load_config(home)
    servers = cfg.get("mcp_servers")
    if not isinstance(servers, dict) or name not in servers:
        raise ValueError(f"Unknown MCP connector: {name}")
    del servers[name]
    _save_config(home, cfg)
    probes = _load_probes(state_dir)
    if name in probes:
        del probes[name]
        _save_probes(state_dir, probes)
    return {"ok": True, "name": name}


def _load_dotenv(home: Path) -> dict[str, str]:
    env_map = dict(os.environ)
    env_file = home / ".env"
    if not env_file.is_file():
        return env_map
    try:
        for line in env_file.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, _, v = s.partition("=")
            k = k.strip()
            if k.startswith("export "):
                k = k[7:].strip()
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
                v = v[1:-1]
            if k:
                env_map[k] = v
    except OSError:
        pass
    return env_map


def _expand_env(val: str, env_map: dict[str, str]) -> str:
    return re.sub(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", lambda m: env_map.get(m.group(1), m.group(0)), str(val))


async def _probe_http_mcp(url: str, headers: dict[str, str], env_map: dict[str, str]) -> list[dict[str, Any]]:
    req_headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        **{str(k): _expand_env(str(v), env_map) for k, v in (headers or {}).items()},
    }
    timeout = aiohttp.ClientTimeout(total=12)

    async def _rpc(session: aiohttp.ClientSession, method: str, params: dict[str, Any], req_id: int, sid: str | None = None):
        hdrs = dict(req_headers)
        if sid:
            hdrs["Mcp-Session-Id"] = sid
        payload = {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}
        async with session.post(url, json=payload, headers=hdrs, timeout=timeout) as resp:
            if resp.status in (401, 403):
                raise PermissionError(f"HTTP {resp.status} — authentication rejected or expired")
            if resp.status >= 400:
                body = (await resp.text())[:200]
                raise RuntimeError(f"HTTP {resp.status}: {body}")
            new_sid = resp.headers.get("Mcp-Session-Id") or sid
            ctype = (resp.headers.get("Content-Type") or "").lower()
            text = await resp.text()
            if "text/event-stream" in ctype:
                for line in text.splitlines():
                    if line.startswith("data:"):
                        chunk = line[5:].strip()
                        if chunk.startswith("{"):
                            return json.loads(chunk), new_sid
                raise RuntimeError("Empty SSE response from MCP server")
            return json.loads(text), new_sid

    async with aiohttp.ClientSession() as session:
        _, sid = await _rpc(
            session,
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "hermes-mesh", "version": "2.0"},
            },
            1,
        )
        res, _ = await _rpc(session, "tools/list", {}, 2, sid)
        tools_raw = ((res or {}).get("result") or {}).get("tools") or []
        out = []
        for t in tools_raw:
            if not isinstance(t, dict) or not t.get("name"):
                continue
            schema_chars = len(json.dumps(t, separators=(",", ":")))
            out.append({
                "name": str(t["name"]),
                "description": str(t.get("description") or "").strip(),
                "schema_chars": schema_chars,
            })
        return out


async def probe_connector(home: Path, state_dir: Path, hermes_bin: str, name: str) -> dict[str, Any]:
    cfg = _load_config(home)
    servers = cfg.get("mcp_servers") or {}
    srv = servers.get(name)
    if not isinstance(srv, dict):
        raise ValueError(f"Unknown MCP connector: {name}")

    t0 = time.monotonic()
    tools: list[dict[str, Any]] = []
    err_msg: str | None = None
    ok = False

    if srv.get("url"):
        try:
            env_map = _load_dotenv(home)
            tools = await _probe_http_mcp(_expand_env(str(srv["url"]), env_map), srv.get("headers") or {}, env_map)
            ok = True
        except Exception as exc:
            err_msg = str(exc)

    # Fallback to `hermes mcp test <name>` for stdio or OAuth-managed HTTP servers
    if not ok and (not srv.get("url") or srv.get("oauth")):
        env = dict(os.environ)
        env["HERMES_HOME"] = str(home)
        try:
            proc = await asyncio.create_subprocess_exec(
                hermes_bin,
                "mcp",
                "test",
                name,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                env=env,
            )
            out_b, _ = await asyncio.wait_for(proc.communicate(), timeout=20)
            out = out_b.decode("utf-8", "replace")
            if proc.returncode == 0 and "Tools discovered:" in out:
                ok = True
                err_msg = None
                for line in out.splitlines():
                    m = re.match(r"^\s{4}([a-zA-Z0-9_.-]+)\s{2,}(.+)$", line)
                    if m:
                        tools.append({
                            "name": m.group(1).strip(),
                            "description": m.group(2).strip(),
                            "schema_chars": 280,
                        })
            else:
                err_msg = (out.strip().splitlines()[-1] if out.strip() else f"Exit code {proc.returncode}")[:240]
        except Exception as exc:
            err_msg = str(exc)

    latency_ms = int((time.monotonic() - t0) * 1000)
    record = {
        "ok": ok,
        "error": err_msg,
        "latency_ms": latency_ms,
        "tested_at": int(time.time()),
        "tools": tools,
    }
    probes = _load_probes(state_dir)
    probes[name] = record
    _save_probes(state_dir, probes)

    est_tokens, enabled_tools, total_tools = _estimate_tokens(tools, srv)
    return {
        "ok": ok,
        "name": name,
        "error": err_msg,
        "latency_ms": latency_ms,
        "total_tools": total_tools,
        "enabled_tools": enabled_tools,
        "est_tokens": est_tokens,
        "tools": [
            {
                "name": t["name"],
                "description": t.get("description", "")[:140],
                "enabled": is_tool_enabled(srv, t["name"]),
                "est_tokens": math.ceil(t["schema_chars"] / 4) if t.get("schema_chars") else None,
            }
            for t in tools
        ],
    }


def _name_from_url(url: str) -> str:
    try:
        host = (urlsplit(url).hostname or "").split(".")
        while len(host) > 1 and host[0] in ("api", "mcp", "www"):
            host.pop(0)
        cand = re.sub(r"[^a-zA-Z0-9_-]+", "-", host[0] if host else "server").strip("-")
        return cand or "mcp-server"
    except Exception:
        return "mcp-server"


def _name_from_cmd(args: list[str]) -> str:
    for tok in args:
        if tok.startswith("-"):
            continue
        base = tok.split("/")[-1].split("@")[0]
        base = re.sub(r"^(mcp-server-|server-|mcp-)", "", base, flags=re.I)
        base = re.sub(r"[^a-zA-Z0-9_-]+", "-", base).strip("-")
        if base and base not in ("npx", "uvx", "docker", "run", "node", "python", "python3"):
            return base.lower()
    return "mcp-server"


def parse_paste_import(raw: str) -> list[tuple[str, dict[str, Any]]]:
    """Parse mcp.json, single server JSON, `claude mcp add`, `npx`/`uvx`/`docker`, or plain URL."""
    text = (raw or "").strip()
    if not text:
        return []

    # Strip markdown code fences if pasted from a README
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9_-]*\n?", "", text)
        text = re.sub(r"\n?```$", "", text).strip()

    # 1. JSON snippet
    if text.startswith("{"):
        try:
            obj = json.loads(text)
            if isinstance(obj, dict):
                if isinstance(obj.get("mcpServers"), dict):
                    out = []
                    for k, v in obj["mcpServers"].items():
                        if isinstance(v, dict) and SAFE_NAME_RE.match(str(k)):
                            out.append((str(k), v))
                    return out
                if isinstance(obj.get("mcp_servers"), dict):
                    out = []
                    for k, v in obj["mcp_servers"].items():
                        if isinstance(v, dict) and SAFE_NAME_RE.match(str(k)):
                            out.append((str(k), v))
                    return out
                if obj.get("url") or obj.get("command"):
                    nm = str(obj.get("name") or (_name_from_url(obj["url"]) if obj.get("url") else _name_from_cmd([str(obj["command"]), *(obj.get("args") or [])])))
                    clean = {k: v for k, v in obj.items() if k != "name"}
                    return [(nm, clean)]
                # Map of {name: {url|command}}
                out = []
                for k, v in obj.items():
                    if isinstance(v, dict) and (v.get("url") or v.get("command")) and SAFE_NAME_RE.match(str(k)):
                        out.append((str(k), v))
                if out:
                    return out
        except ValueError:
            pass

    # 2. Plain HTTP/HTTPS URL
    if re.match(r"^https?://\S+$", text, re.I):
        return [(_name_from_url(text), {"url": text, "enabled": True})]

    # 3. `claude mcp add ...`
    if re.match(r"^claude\s+mcp\s+add\b", text):
        try:
            tokens = shlex.split(text)[3:]
        except ValueError:
            tokens = text.split()[3:]
        # Filter flags like --transport http -s user
        positional = []
        headers: dict[str, str] = {}
        i = 0
        while i < len(tokens):
            tok = tokens[i]
            if tok in ("-t", "--transport", "-s", "--scope") and i + 1 < len(tokens):
                i += 2
                continue
            if tok in ("-H", "--header") and i + 1 < len(tokens):
                k, _, v = tokens[i + 1].partition(":")
                if k.strip():
                    headers[k.strip()] = v.strip()
                i += 2
                continue
            if tok == "--":
                positional.extend(tokens[i + 1:])
                break
            positional.append(tok)
            i += 1
        if len(positional) >= 2:
            name = re.sub(r"[^a-zA-Z0-9._-]+", "-", positional[0]).strip("-") or "mcp-server"
            target = positional[1]
            if re.match(r"^https?://", target, re.I):
                entry: dict[str, Any] = {"url": target, "enabled": True}
                if headers:
                    entry["headers"] = headers
                return [(name, entry)]
            return [(name, {"command": target, "args": positional[2:], "enabled": True})]

    # 4. Bare command (npx / uvx / docker / node / python)
    try:
        tokens = shlex.split(text)
    except ValueError:
        tokens = text.split()
    if tokens and tokens[0] in ("npx", "uvx", "docker", "node", "python", "python3", "bunx"):
        return [(_name_from_cmd(tokens), {"command": tokens[0], "args": tokens[1:], "enabled": True})]

    return []


def import_connectors(home: Path, raw: str) -> dict[str, Any]:
    parsed = parse_paste_import(raw)
    if not parsed:
        raise ValueError("Could not recognize an MCP URL, mcp.json snippet, claude mcp add line, or npx/uvx/docker command.")
    cfg = _load_config(home)
    servers = cfg.setdefault("mcp_servers", {})
    added = []
    for name, entry in parsed:
        clean_name = re.sub(r"[^a-zA-Z0-9._-]+", "-", name).strip("-") or "mcp-server"
        entry.setdefault("enabled", True)
        servers[clean_name] = entry
        added.append(clean_name)
    _save_config(home, cfg)
    return {"ok": True, "imported": added}


def _find_meshchief_bin() -> tuple[str | None, str | None]:
    """Return (binary_path, owner_user_or_None) for installed MeshChief."""
    candidates = [
        ("/home/orbit/Applications/MeshChief.AppImage", "orbit"),
        ("/root/Applications/MeshChief.AppImage", None),
        ("/root/.local/share/meshchief/bin/meshchief", None),
        ("/usr/bin/meshchief", None),
    ]
    for path, user in candidates:
        p = Path(path)
        if p.is_file() and os.access(p, os.X_OK):
            return str(p), user
    which = shutil.which("meshchief")
    if which:
        return which, None
    return None, None


async def onboarding_status(home: Path, state_dir: Path, browser_devices: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    bin_path, bin_user = _find_meshchief_bin()
    cfg = _load_config(home)
    servers = cfg.get("mcp_servers") or {}
    mc_srv = servers.get("meshchief") if isinstance(servers, dict) else None
    mcp_configured = isinstance(mc_srv, dict) and bool(mc_srv.get("url") or mc_srv.get("command"))
    mcp_enabled = bool(mcp_configured and mc_srv.get("enabled", True) is not False)
    fleet = await fetch_meshchief_fleet(home)
    probes = _load_probes(state_dir)
    mc_probe = probes.get("meshchief") if isinstance(probes.get("meshchief"), dict) else {}

    signed_in = bool(fleet.get("account_email"))
    installed = bool(bin_path or mcp_configured)
    return {
        "installed": installed,
        "binary_path": bin_path,
        "binary_user": bin_user,
        "mcp_configured": mcp_configured,
        "mcp_enabled": mcp_enabled,
        "signed_in": signed_in,
        "account_email": fleet.get("account_email"),
        "account_plan": fleet.get("account_plan"),
        "probe_ok": bool(mc_probe.get("ok")),
        "tool_count": len(mc_probe.get("tools") or []),
        "profiles": fleet.get("profiles") or [],
        "devices": browser_devices or [],
        "fleet_error": fleet.get("error"),
        "recovery": fleet.get("recovery"),
        "ready": bool(installed and mcp_enabled and signed_in and (mc_probe.get("ok") or len(fleet.get("profiles") or []) > 0)),
    }


def wire_meshchief_mcp(home: Path) -> dict[str, Any]:
    """Ensure meshchief MCP entry exists and is enabled in config.yaml."""
    cfg = _load_config(home)
    servers = cfg.setdefault("mcp_servers", {})
    if isinstance(servers.get("meshchief"), dict):
        servers["meshchief"]["enabled"] = True
        _save_config(home, cfg)
        return {"ok": True, "already_existed": True}
    bin_path, _ = _find_meshchief_bin()
    if not bin_path:
        raise ValueError("MeshChief is not installed on this host yet. Download it from https://meshchief.com/download/ first.")
    servers["meshchief"] = {"command": bin_path, "args": ["--mcp"], "enabled": True}
    _save_config(home, cfg)
    return {"ok": True, "already_existed": False, "command": bin_path}


async def start_meshchief_signin() -> dict[str, Any]:
    """Invoke `meshchief --sign-in` and return {linked, url, user_code, message}."""
    bin_path, bin_user = _find_meshchief_bin()
    if not bin_path:
        raise ValueError("MeshChief binary not found on this host.")
    cmd: list[str]
    if bin_user and os.geteuid() == 0:
        cmd = [
            "sudo", "-u", bin_user,
            "env", f"XDG_CONFIG_HOME=/home/{bin_user}/.config-meshchief",
            f"TMPDIR=/home/{bin_user}/.cache/meshchief-tmp",
            bin_path, "--sign-in",
        ]
    else:
        cmd = [bin_path, "--sign-in"]
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    out_b, _ = await asyncio.wait_for(proc.communicate(), timeout=20)
    out = out_b.decode("utf-8", "replace").strip()
    if "already signed in" in out.lower():
        return {"ok": True, "linked": True, "message": out}
    url_m = re.search(r"(https://\S+)", out)
    code_m = re.search(r"Code:\s*([A-Z0-9-]{4,16})", out, re.I)
    if url_m or code_m:
        return {
            "ok": True,
            "linked": False,
            "url": url_m.group(1) if url_m else "https://meshchief.com/activate",
            "user_code": code_m.group(1) if code_m else "",
            "message": out,
        }
    if proc.returncode != 0:
        raise RuntimeError(out or f"meshchief --sign-in exited with {proc.returncode}")
    return {"ok": True, "linked": False, "message": out}


async def create_meshchief_profile_mcp(home: Path, name: str, color: str = "#3b82f6", device: str = "") -> dict[str, Any]:
    """Create a new isolated MeshChief profile via MCP (locally or on a remote paired device like omarchy)."""
    clean = str(name or "").strip()[:60]
    if not clean:
        raise ValueError("Profile name is required.")
    cfg = _load_config(home)
    srv = (cfg.get("mcp_servers") or {}).get("meshchief")
    if not isinstance(srv, dict) or not srv.get("url"):
        return create_meshchief_profile(clean, color)
    env_map = _load_dotenv(home)
    url = _expand_env(str(srv["url"]), env_map)
    hdrs = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        **{str(k): _expand_env(str(v), env_map) for k, v in (srv.get("headers") or {}).items()},
    }
    target_dev = str(device or "").strip()
    slug = re.sub(r"[^a-z0-9]+", "-", clean.lower()).strip("-") or "bot"
    tool_args: dict[str, Any] = {
        "name": clean,
        "color": color if re.match(r"^#[0-9a-fA-F]{6}$", str(color or "")) else "#3b82f6",
        "project": f"hermes-{slug}"[:60],
        "note": "Created from Hermes Mesh",
        "agentsAllowed": True,
        "agentMode": "act",
    }
    local_hosts = {"host", "local", os.uname().nodename.lower()}
    if target_dev and target_dev.lower() not in local_hosts:
        call_name = "browser_device_call"
        call_args = {"device": target_dev, "method": "profile_create", "args": tool_args}
    else:
        call_name = "browser_profile_create"
        call_args = tool_args

    timeout = aiohttp.ClientTimeout(total=15)
    async with aiohttp.ClientSession() as session:
        async with session.post(
            url,
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "hermes-mesh", "version": "2.0.7"}}},
            headers=hdrs,
            timeout=timeout,
        ) as r1:
            if r1.status >= 400:
                raise RuntimeError(f"MeshChief MCP HTTP {r1.status}")
            sid = r1.headers.get("Mcp-Session-Id")
        h2 = dict(hdrs)
        if sid:
            h2["Mcp-Session-Id"] = sid
        async with session.post(
            url,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": call_name, "arguments": call_args}},
            headers=h2,
            timeout=timeout,
        ) as r2:
            txt = await r2.text()
            if "text/event-stream" in (r2.headers.get("Content-Type") or "").lower():
                for line in txt.splitlines():
                    if line.startswith("data:") and line[5:].strip().startswith("{"):
                        txt = line[5:].strip()
                        break
            data = json.loads(txt)
            res = data.get("result") or {}
            content = res.get("content") or []
            msg = content[0].get("text", "") if content and isinstance(content[0], dict) else ""
            if res.get("isError"):
                raise RuntimeError(msg or "MeshChief rejected profile creation.")
            try:
                parsed = json.loads(msg) if msg else {}
            except ValueError:
                parsed = {"message": msg}
            return {"ok": True, "device": target_dev or "local", "profile": parsed}


def create_meshchief_profile(name: str, color: str = "#3b82f6") -> dict[str, Any]:
    """Create a new isolated MeshChief profile and grant Hermes MCP access to it."""
    import uuid as _uuid
    clean = str(name or "").strip()[:48]
    if not clean:
        raise ValueError("Profile name is required.")
    base = Path("/home/orbit/.config-meshchief/orbit-agent-browser")
    if not base.is_dir():
        base = Path.home() / ".config-meshchief" / "orbit-agent-browser"
    p_file = base / "profiles.json"
    m_file = base / "agents-mcp.json"
    if not p_file.is_file():
        raise ValueError("MeshChief profiles.json not found on this host.")
    profiles = json.loads(p_file.read_text(encoding="utf-8"))
    if not isinstance(profiles, list):
        profiles = []
    if any(str(p.get("name") or "").strip().lower() == clean.lower() for p in profiles if isinstance(p, dict)):
        raise ValueError(f"Profile '{clean}' already exists.")
    host_id = (profiles[0].get("homeHostId") if profiles and isinstance(profiles[0], dict) else "") or ""
    pid = str(_uuid.uuid4())
    slug = re.sub(r"[^a-z0-9]+", "-", clean.lower()).strip("-") or "project"
    entry = {
        "id": pid,
        "name": clean,
        "project": slug,
        "color": color if re.match(r"^#[0-9a-fA-F]{6}$", str(color or "")) else "#3b82f6",
        "agentsAllowed": True,
        "agentMode": "act",
        "agentUploads": True,
        "hermesWork": False,
        "note": "Created from Hermes Mesh Onboarding Wizard",
        "archived": False,
        "order": len(profiles) + 1,
        "role": "owner",
        "bookmarks": [],
        "homeHostId": host_id,
    }
    profiles.append(entry)
    p_file.write_text(json.dumps(profiles, indent=2) + "\n", encoding="utf-8")
    if m_file.is_file():
        mcp = json.loads(m_file.read_text(encoding="utf-8"))
        for ag in mcp.get("remoteAgents") or []:
            if isinstance(ag, dict) and ag.get("name") == "Hermes":
                profs = list(ag.get("profiles") or [])
                if pid not in profs:
                    profs.append(pid)
                ag["profiles"] = profs
        m_file.write_text(json.dumps(mcp, indent=2) + "\n", encoding="utf-8")
    # Preserve orbit ownership if running as root
    if str(base).startswith("/home/orbit/") and os.geteuid() == 0:
        import pwd
        pw = pwd.getpwnam("orbit")
        for f in (p_file, m_file):
            if f.is_file():
                os.chown(f, pw.pw_uid, pw.pw_gid)
                os.chmod(f, 0o600)
    return {"ok": True, "profile": entry}


def cron_inbox(home: Path, limit: int = 30) -> dict[str, Any]:
    """Read recent scheduled job executions and latest output previews for the Cron Inbox."""
    jobs_map: dict[str, dict[str, Any]] = {}
    jobs_file = home / "cron" / "jobs.json"
    if jobs_file.is_file():
        try:
            raw_jobs = json.loads(jobs_file.read_text(encoding="utf-8"))
            rows = raw_jobs.get("jobs", raw_jobs) if isinstance(raw_jobs, dict) else raw_jobs
            if isinstance(rows, list):
                for j in rows:
                    if isinstance(j, dict) and j.get("id"):
                        jobs_map[str(j["id"])] = j
        except (OSError, ValueError):
            pass

    exec_db = home / "cron" / "executions.db"
    items: list[dict[str, Any]] = []
    if exec_db.is_file():
        try:
            con = sqlite3.connect(f"file:{exec_db}?mode=ro", uri=True)
            cur = con.execute(
                "SELECT id, job_id, status, started_at, finished_at, error, delivery_outcome "
                "FROM executions ORDER BY COALESCE(finished_at, started_at, claimed_at) DESC LIMIT ?",
                (max(1, min(limit, 80)),),
            )
            for row in cur.fetchall():
                eid, jid, status, started_at, finished_at, error, delivery = row
                jinfo = jobs_map.get(str(jid), {})
                name = str(jinfo.get("name") or jid)
                out_preview = ""
                out_dir = home / "cron" / "output" / str(jid)
                if out_dir.is_dir():
                    try:
                        files = sorted(out_dir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
                        if files and files[0].is_file():
                            out_preview = files[0].read_text(encoding="utf-8", errors="replace").strip()[:600]
                    except OSError:
                        pass
                items.append({
                    "id": str(eid),
                    "job_id": str(jid),
                    "name": name,
                    "status": str(status or "unknown"),
                    "started_at": started_at,
                    "finished_at": finished_at,
                    "error": (str(error).strip()[:320] if error else ""),
                    "delivery": str(delivery or ""),
                    "preview": out_preview,
                    "schedule": str(jinfo.get("schedule_display") or jinfo.get("schedule") or ""),
                })
            con.close()
        except sqlite3.Error:
            pass

    failed_count = sum(1 for i in items if i["status"] in ("failed", "missed"))
    running_count = sum(1 for i in items if i["status"] in ("running", "claimed"))
    return {
        "items": items,
        "summary": {
            "total": len(items),
            "failed": failed_count,
            "running": running_count,
        },
    }

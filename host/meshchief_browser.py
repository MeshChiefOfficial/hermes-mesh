"""Conversation-owned research tabs on the owner's paired MeshChief MCP endpoint."""

import asyncio
import base64
import hashlib
import ipaddress
import json
import os
import re
import secrets
import sys
import time
import uuid
from collections import defaultdict
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote_plus, urlsplit

import aiohttp
try:
    import yaml
except ImportError:
    yaml = None
from aiohttp import web
from dotenv import dotenv_values

from reply_media import image_type


class BrowserError(RuntimeError):
    pass


class BrowserDisconnected(BrowserError):
    pass


class BrowserCredentialError(BrowserError):
    pass


class LeaseEnded(BrowserError):
    pass


def research_url(value):
    if (
        not isinstance(value, str)
        or len(value) > 3500
        or re.search(r"[\s\\\x00-\x1f]", value)
    ):
        raise BrowserError("Enter a public web address.")
    try:
        parsed = urlsplit(value)
        host = (parsed.hostname or "").lower().rstrip(".")
        port = parsed.port
        if (
            parsed.scheme not in ("https", "http")
            or parsed.username is not None
            or parsed.password is not None
            or port not in (None, 80, 443)
            or "." not in host
            or host.endswith(
                (".local", ".localhost", ".internal", ".ts.net", ".lan", ".test")
            )
        ):
            raise ValueError()
        try:
            ip = ipaddress.ip_address(host)
        except ValueError:
            numeric = r"(?:0x[0-9a-f]+|[0-9]+)(?:\.(?:0x[0-9a-f]+|[0-9]+))*"
            if not re.fullmatch(r"[a-z0-9.-]+", host) or re.fullmatch(numeric, host):
                raise ValueError()
        else:
            if not ip.is_global:
                raise ValueError()
    except ValueError:
        raise BrowserError(
            "Choose a public HTTP or HTTPS page on its standard port."
        ) from None
    return value


def explicit_destination(prompt):
    """Short, unambiguous owner navigation commands; research questions still go to Hermes."""
    match = re.fullmatch(
        r"\s*(?:please\s+)?(?:go\s*to|open|visit|navigate to|pull\s+up)\s+(google|https?://[^\s]+|[a-z0-9.-]+\.[a-z]{2,}(?:/[^\s]*)?)(?:\s+(?:in|using|on)\s+(?:(?:our|the|my|your)\s+)?(?:meshchief(?:\s+browser)?|browser|agent tab)(?:\s+here)?)?(?:\s+for\s+(?:me|us))?[.!]?\s*",
        prompt,
        re.I,
    )
    if not match:
        return None
    raw = match[1]
    return (
        "https://www.google.com/"
        if raw.lower() == "google"
        else (
            raw if raw.lower().startswith(("http://", "https://")) else "https://" + raw
        )
    )


class MeshChief:
    def __init__(self, home):
        self.url = None
        self.headers = {}
        self.http = None
        self.session = None
        self.initialized = False
        self.lock = asyncio.Lock()
        try:
            if yaml is None:
                return "", ""
            config = yaml.safe_load((home / "config.yaml").read_text()) or {}
            spec = (config.get("mcp_servers") or {}).get("meshchief") or {}
            if not spec.get("enabled", True) or not spec.get("url"):
                return
            env = {**dotenv_values(home / ".env", interpolate=False), **os.environ}
            self.headers = {
                k: re.sub(
                    r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", lambda m: env.get(m[1]) or "", v
                )
                for k, v in spec.get("headers", {}).items()
            }
            self.url = spec["url"]
        except (OSError, ValueError, AttributeError, Exception):
            pass

    async def rpc(self, method, params, notify=False):
        packet = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            packet["id"] = uuid.uuid4().hex
        headers = {"Accept": "application/json, text/event-stream", **self.headers}
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        try:
            async with self.http.post(
                self.url, headers=headers, json=packet, allow_redirects=False
            ) as response:
                if response.status in (401, 403):
                    raise BrowserCredentialError(
                        "MeshChief refused the paired credential. Check Agents & MCP on the host."
                    )
                if response.status >= 300:
                    if response.status == 404:
                        self.initialized = False
                        self.session = None
                    raise BrowserError(
                        "MeshChief connection returned HTTP "
                        + str(response.status)
                        + "."
                    )
                if method == "initialize":
                    self.session = response.headers.get("Mcp-Session-Id")
                if notify:
                    return {}
                body = bytearray()
                async for chunk in response.content.iter_chunked(65536):
                    if len(body) + len(chunk) > 8 * 1024 * 1024:
                        raise BrowserError("The browser response was too large.")
                    body.extend(chunk)
                if response.content_type == "text/event-stream":
                    data = next(
                        (
                            line[5:].strip()
                            for line in body.splitlines()
                            if line.startswith(b"data:")
                        ),
                        b"",
                    )
                else:
                    data = body
                answer = json.loads(data)
        except (aiohttp.ClientError, TimeoutError, OSError) as exc:
            raise BrowserDisconnected(
                "MeshChief is unreachable. Check its private connection."
            ) from exc
        except (ValueError, TypeError) as exc:
            raise BrowserError("Invalid response from MeshChief.") from exc
        if "error" in answer:
            raise BrowserError("MeshChief refused this request.")
        return answer.get("result", {})

    async def tool(self, name, args):
        if not self.url:
            raise BrowserError("Connect MeshChief in the Hermes MCP settings first.")
        async with self.lock:
            if not self.http:
                self.http = aiohttp.ClientSession(
                    timeout=aiohttp.ClientTimeout(total=60, sock_connect=10)
                )
            if not self.initialized:
                r = await self.rpc(
                    "initialize",
                    {
                        "protocolVersion": "2025-03-26",
                        "capabilities": {},
                        "clientInfo": {"name": "Hermes MeshChief adapter", "version": "1"},
                    },
                )
                if (r.get("serverInfo") or {}).get("name", "").lower() != "meshchief":
                    raise BrowserError(
                        "The configured server did not identify itself as MeshChief."
                    )
                await self.rpc("notifications/initialized", {}, True)
                self.initialized = True
        result = await self.rpc("tools/call", {"name": name, "arguments": args})
        content = result.get("content", [])
        msg = next(
            (v.get("text", "") for v in content if v.get("type") == "text"), "null"
        )
        if result.get("isError"):
            if re.search(
                r"code:(?:lease_released|lease_expired|human_takeover)\b", msg
            ):
                raise LeaseEnded("MeshChief ended remote control of this tab.")
            if re.search(
                r"(?:unknown|no such|not found|closed|no longer exists).*tab|tab.*(?:not found|closed|no longer exists)",
                msg.replace("_", " "),
                re.I,
            ):
                raise MissingTab("The MeshChief tab was closed on the host.")
            if "switch to this tab" in msg:
                raise BrowserError(
                    "Another tab is visible on the host. Choose Show on host for a live image."
                )
            if "no painted frame" in msg.lower():
                raise BrowserError(
                    "Live image paused on the host browser. Open Agent tab to read the page or tap Show on host."
                )
            if "code:control_refused" in msg.lower():
                raise BrowserError("MeshChief refused browser control: " + msg[:280])
            raise BrowserError("MeshChief: " + msg[:320])
        try:
            data = json.loads(msg)
        except ValueError:
            data = msg
        if isinstance(data, dict) and data.get("pending"):
            raise BrowserError(
                "MeshChief is waiting for approval on the host. Check its Agents & MCP panel."
            )
        return data, content

    async def close(self):
        if self.http:
            await self.http.close()


class MissingTab(BrowserError):
    pass


@dataclass
class TabControl:
    tab: str
    device: str
    lease: str
    id: str
    expires: float
    frame_key: tuple = ()
    ticket: str = ""
    mouse_token: str = ""
    width: int = 0
    height: int = 0

    def bind_frame(self, meta, revision):
        identity = (
            revision,
            meta.get("url"),
            meta.get("documentGeneration"),
            meta.get("inputRevision"),
        )
        if self.frame_key != identity or not self.ticket:
            self.ticket = uuid.uuid4().hex
        self.frame_key = identity
        self.mouse_token = meta.get("token", "")
        self.width = meta.get("imageWidth", 0)
        self.height = meta.get("imageHeight", 0)
        if not self.mouse_token or not self.width or not self.height:
            self.ticket = ""


ACCOUNT_URL = "https://meshchief.com/account/"


class LoginForm(HTMLParser):
    def __init__(self):
        super().__init__()
        self.account_form = False
        self.fields = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "form":
            self.account_form = attrs.get("action") == "/account/" and attrs.get("method", "").lower() == "post"
        elif self.account_form and tag == "input":
            self.fields[attrs.get("name")] = attrs.get("value", "")

    def handle_endtag(self, tag):
        if tag == "form":
            self.account_form = False


async def request_account_email(email):
    if not isinstance(email, str) or len(email)>254 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+",email):
        raise web.HTTPBadRequest(text="Enter your MeshChief account email.")
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as session:
            async with session.get(ACCOUNT_URL, allow_redirects=False) as page:
                form = LoginForm()
                form.feed(await page.text())
                csrf = form.fields.get("csrf", "")
                if page.status != 200 or form.fields.get("a") != "login" or "email" not in form.fields or not csrf:
                    raise web.HTTPBadGateway(text="MeshChief’s email form is unavailable. Try again shortly.")
            async with session.post(ACCOUNT_URL, allow_redirects=False, headers={"Accept":"application/json"},
                                    data={"csrf":csrf, "a":"login", "next":"/account/", "email":email}) as result:
                if result.status == 429:
                    raise web.HTTPTooManyRequests(text="MeshChief has reached its email limit. Try again later.")
                if result.status != 200 or (await result.json()).get("ok") is not True:
                    raise web.HTTPBadGateway(text="MeshChief could not confirm the email request.")
    except (aiohttp.ClientError, TimeoutError, ValueError) as exc:
        raise web.HTTPBadGateway(text="Could not reach MeshChief’s email service.") from exc


def account_state(observed):
    location = urlsplit(observed.get("url",""))
    if location.scheme!="https" or location.netloc!="meshchief.com" or location.path.rstrip("/")!="/account":
        return "unknown"
    labels = {str(e.get("label","")).strip().casefold() for e in observed.get("elements",[]) if isinstance(e,dict)}
    text = str(observed.get("text","")).casefold()
    if labels & {"sign out","log out","logout"} and not ("password" in text and "sign in" in labels):
        return "connected"
    if ("sign in" in text or "log in" in text) and ("password" in text or "sign-in link" in text):
        return "signed_out"
    return "unknown"


class ResearchTabs:
    def __init__(self, desk, state):
        self.desk = desk
        self.remote = MeshChief(desk.home)
        self.path = state / "research.sock"
        self.server = None
        self.grants = {}
        self.controls = {}
        self.locks = defaultdict(asyncio.Lock)
        self.checked = {}
        self._bot_profiles = {}
        self.db = desk.db
        self.db.execute("""CREATE TABLE IF NOT EXISTS research_tabs(
            bot TEXT PRIMARY KEY,tab TEXT UNIQUE,turn TEXT,url TEXT,title TEXT,excerpt TEXT,
            changed REAL,frame BLOB,revision TEXT,seen REAL,note TEXT)""")

        origin = os.environ.get("DESK_MESHCHIEF_VIEWER_ORIGIN", "")
        self.viewer_origin = origin if re.fullmatch(r"https://[a-z0-9-]+\.[a-z0-9-]+\.ts\.net", origin) else ""
        self.account_lock = asyncio.Lock()
        self.db.execute("""CREATE TABLE IF NOT EXISTS meshchief_account_check(
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), tab TEXT, status TEXT, checked REAL)""")
        self.db.execute("""CREATE TABLE IF NOT EXISTS bot_browser_settings(
            bot TEXT PRIMARY KEY,
            primary_host TEXT NOT NULL DEFAULT '',
            backup_host TEXT NOT NULL DEFAULT '',
            access_mode TEXT NOT NULL DEFAULT 'act',
            approval_mode TEXT NOT NULL DEFAULT 'ask',
            auto_approve_tasks INTEGER NOT NULL DEFAULT 1,
            upload_policy TEXT NOT NULL DEFAULT 'ask',
            upload_max_mb INTEGER NOT NULL DEFAULT 25,
            upload_folder TEXT NOT NULL DEFAULT '',
            updated REAL NOT NULL DEFAULT 0)""")
        self.db.execute("""CREATE TABLE IF NOT EXISTS bot_extra_tabs(
            bot TEXT NOT NULL,
            tab_id TEXT NOT NULL,
            host TEXT NOT NULL DEFAULT '',
            created REAL NOT NULL DEFAULT 0,
            PRIMARY KEY(bot, tab_id))""")
        for col_sql in (
            "ALTER TABLE bot_browser_settings ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'ask'",
            "ALTER TABLE bot_browser_settings ADD COLUMN profile_id TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE bot_browser_settings ADD COLUMN profile_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE bot_browser_settings ADD COLUMN browser_mode TEXT NOT NULL DEFAULT 'interactive'",
        ):
            try:
                self.db.execute(col_sql)
            except Exception:
                pass

    async def account_status(self, *, open_signin=False, refresh=False):
        messages = {
            "connected": "The server browser is signed in to MeshChief.",
            "signed_out": "Browser connected. Open the account viewer in Settings → MeshChief account to sign in.",
            "unknown": "The browser is reachable, but MeshChief has not confirmed sign-in. Open Settings → MeshChief account.",
            "unconfigured": "Set up the server browser in Settings → MeshChief account.",
            "credential": "MeshChief rejected the browser connection. Open the connection guide in Settings → MeshChief account.",
            "unavailable": "The configured browser did not respond to the account check. Check that MeshChief is running and reachable on its private network."}
        async with self.account_lock:
            row = self.db.execute("SELECT tab,status,checked FROM meshchief_account_check WHERE singleton=1").fetchone()
            tab = row[0] if row else None
            if row and not refresh and not open_signin and time.time()-row[2]<30:
                return {"status":row[1],"message":messages[row[1]],"checked":row[2]}
            status = "unavailable"
            try:
                observed = None
                if tab and not open_signin:
                    try:
                        observed = await self.observe(tab)
                    except MissingTab:
                        tab = None
                if observed is None:
                    receipt,_ = await self.remote.tool("browser_new_tab",{"url":ACCOUNT_URL,"reuse":True,
                        "activate":open_signin,"requestId":uuid.uuid4().hex})
                    tab = receipt.get("tabId") if isinstance(receipt,dict) else None
                    if not isinstance(tab,str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}",tab):
                        raise BrowserError("Account tab unavailable.")
                    observed = await self.observe(tab)
                if not observed.get("text"):
                    await asyncio.sleep(1)
                    observed = await self.observe(tab)
                status = account_state(observed)
            except BrowserCredentialError:
                status = "credential"
            except (BrowserError,aiohttp.ClientError,TimeoutError,OSError,ValueError):
                if not self.remote.url:
                    status = "unconfigured"
            checked = time.time()
            self.db.execute("INSERT OR REPLACE INTO meshchief_account_check VALUES(1,?,?,?)",(tab,status,checked))
            return {"status":status,"message":messages[status],"checked":checked, **({"tab":tab} if open_signin else {})}

    async def account(self, req):
        from desk_io import request_data
        if "bot" in req.match_info and self.desk.portfolio.slug(self.desk.bot(req)["id"])!="meshchief":
            raise web.HTTPNotFound()
        data = await request_data(req)
        action = data.get("action")
        origin = self.viewer_origin
        if action == "email":
            await request_account_email(data.get("email"))
            return web.json_response({"requested": True})
        if action == "approve_device":
            expected = req.headers.get("X-Forwarded-For", "").split(",")[-1].strip()
            if not (origin and req["tailnet_https"] and expected and req.headers.get("Tailscale-User-Login")):
                raise web.HTTPForbidden(text="Open Settings using your private Tailscale address to approve this device.")
            await self.approve_viewer(origin, expected, req.headers["Tailscale-User-Login"], data)
            return web.json_response({"approved": True})
        if action not in ("check","connect"):
            raise web.HTTPBadRequest(text="Choose an account action.")
        receipt = await self.account_status(open_signin=action=="connect",refresh=True)
        return web.json_response({**receipt, "viewer_origin": origin})

    @staticmethod
    async def approve_viewer(origin, ip, login, data):
        ident, code = data.get("id"), data.get("code")
        if not isinstance(ident,str) or not re.fullmatch("[a-f0-9]{32}",ident) or not isinstance(code,str) or not re.fullmatch(r"[0-9]-[0-9]-[0-9]",code):
            raise web.HTTPBadRequest(text="Request pairing again to get a new confirmation.")
        async def owner(method, args):
            try:
                proc = await asyncio.create_subprocess_exec("/usr/local/bin/meshchief-owner", method, json.dumps(args),
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
                try:
                    out, _ = await asyncio.wait_for(proc.communicate(), 8)
                except (TimeoutError, asyncio.CancelledError):
                    proc.kill()
                    await proc.wait()
                    raise
                if proc.returncode == 0:
                    return json.loads(out)
            except (OSError,ValueError,TimeoutError):
                pass
            raise web.HTTPConflict(text="Open Devices in MeshChief and approve the matching request, then return here.")
        state = await owner("pair_list", {})
        request = next((r for r in state.get("incoming",[]) if r.get("requestId")==ident), {})
        identity = request.get("identity") or {}
        perms = {"viewTabs": True, "controlTabs": True, "agentDrive": False}
        if not (state.get("self",{}).get("origin")==origin and request.get("status")=="pending"
                and request.get("kind")=="phone" and request.get("matchingCode")==code
                and request.get("name")=="Bot Desk account viewer" and identity.get("verified") is True
                and identity.get("ip")==ip and identity.get("user")==login and request.get("permissions")==perms):
            raise web.HTTPConflict(text="MeshChief could not match this request to your current device. Open Devices on the browser host to review it.")
        await owner("pair_approve", {"requestId":ident, "permissions":perms})

    def row(self, bot):
        return self.db.execute(
            "SELECT * FROM research_tabs WHERE bot=?", (bot,)
        ).fetchone()

    def _failover_host(self, bot):
        """If primary_host is offline (from latest live_hosts cache) and backup_host is online, return (backup_remote_or_empty, backup_label, primary_label)."""
        if not bot:
            return None
        s = self.get_settings(bot)
        local_name = os.uname().nodename.split(".")[0]
        ph = str(s.get("primary_host") or "").strip()
        bh = str(s.get("backup_host") or "").strip()
        if not ph or not bh or ph.lower() == bh.lower():
            return None
        online_map = getattr(self, "_host_online_map", None)
        if not isinstance(online_map, dict) or not online_map:
            return None
        ph_online = online_map.get(ph.lower())
        bh_is_local = bh.lower() in ("local", local_name.lower(), os.uname().nodename.lower())
        bh_online = online_map.get(local_name.lower(), True) if bh_is_local else online_map.get(bh.lower())
        if ph_online is False and bh_online is True:
            return ("" if bh_is_local else bh, local_name if bh_is_local else bh, ph)
        return None

    def _target_host(self, bot):
        """Return remote device name/id if this bot is pinned to a non-local MeshChief computer (respecting live backup failover), else ''."""
        if not bot:
            return ""
        fo = self._failover_host(bot)
        if fo:
            return fo[0]
        s = self.get_settings(bot)
        ph = str(s.get("primary_host") or "").strip()
        if not ph or ph.lower() in ("local", os.uname().nodename.split(".")[0].lower(), os.uname().nodename.lower()):
            return ""
        return ph

    def _effective_host(self, bot):
        """Return remote device name for the currently viewed tab (allowing cross-host tab viewing), else primary_host."""
        if not bot:
            return ""
        vh_map = getattr(self, "_view_host", None)
        if isinstance(vh_map, dict) and bot in vh_map:
            v_tid, v_host = vh_map[bot]
            row = self.row(bot)
            if row and row["tab"] == v_tid:
                return v_host
        return self._target_host(bot)

    async def _host_tool(self, bot, name, args=None, host_override=None):
        """Invoke a MeshChief MCP tool on the effective host (or explicit host_override: '' for local, '<name>' for remote)."""
        payload = dict(args or {})
        if host_override is not None:
            host = host_override
        elif name in ("browser_profiles", "browser_profile_create", "browser_profile_update", "browser_new_tab"):
            host = self._target_host(bot)
        else:
            host = self._effective_host(bot)
        if not host:
            return await self.remote.tool(name, payload)
        method_map = {
            "browser_status": "status",
            "browser_tabs": "tabs",
            "browser_profiles": "profile_list",
            "browser_profile_create": "profile_create",
            "browser_profile_update": "profile_update",
            "browser_new_tab": "new_tab",
            "browser_switch_tab": "switch_tab",
            "browser_close_tab": "close_tab",
            "browser_navigate": "navigate",
            "browser_observe": "observe",
            "browser_screenshot": "screenshot",
            "browser_claim": "claim",
            "browser_release": "release",
            "browser_act": "act",
            "browser_mouse": "mouse",
            "settings_set": "settings_set",
            "settings_get": "settings_get",
        }
        method = method_map.get(name, name)
        return await self.remote.tool("browser_device_call", {"device": host, "method": method, "args": payload})

    def summary(self, bot):
        row = self.db.execute(
            "SELECT tab,turn,url,title,excerpt,changed,revision,seen,note FROM research_tabs WHERE bot=?",
            (bot,),
        ).fetchone()
        tab = dict(row) if row else None
        if tab:
            active = self.desk.active.get(bot) or {}
            tab["driver"] = "agent" if tab["turn"] and active.get("id")==tab["turn"] else "idle"
        s = self.get_settings(bot)
        remote_host = self._effective_host(bot)
        host = remote_host or (urlsplit(self.remote.url).hostname if self.remote.url else None)
        return {
            "configured": bool(self.remote.url),
            "host": host,
            "hostLabel": remote_host or os.uname().nodename.split(".")[0],
            "isRemoteHost": bool(remote_host),
            "profileId": s.get("profile_id") or self._bot_profiles.get(bot) or "",
            "profileName": s.get("profile_name") or "",
            "tab": tab,
        }

    def current_control(self, bot):
        control = self.controls.get(bot)
        if control and time.monotonic() >= control.expires:
            del self.controls[bot]
            return None
        return control

    async def observe(self, tab, lease=None, bot=None):
        target = {"tabId": tab}
        if lease:
            target["leaseToken"] = lease
        result, _ = await (self._host_tool(bot, "browser_observe", target) if bot else self.remote.tool("browser_observe", target))
        if not isinstance(result, dict) or result.get("tabId") != tab:
            raise BrowserError("MeshChief could not verify this tab.")
        return result

    async def capture(self, bot, tab, observed=None):
        self.checked[bot] = time.monotonic()
        control = self.current_control(bot)
        target = {"tabId": tab}
        if control and control.tab == tab:
            target["leaseToken"] = control.lease
        try:
            try:
                meta, blocks = await self._host_tool(bot, "browser_screenshot", target)
            except BrowserError as first_err:
                if "Viewport resized during capture" in str(first_err):
                    await asyncio.sleep(0.4)
                    meta, blocks = await self._host_tool(bot, "browser_screenshot", target)
                else:
                    raise
            if not isinstance(meta, dict) or meta.get("tabId") != tab:
                raise BrowserError("Frame identity was not confirmed.")
            raw = next(
                (
                    b.get("data")
                    for b in blocks
                    if b.get("type") == "image" and b.get("mimeType") == "image/jpeg"
                ),
                None,
            )
            if not raw and isinstance(meta.get("image"), str):
                img_str = meta["image"]
                raw = img_str.split(",", 1)[1] if img_str.startswith("data:image/") and "," in img_str else img_str
            if not raw and isinstance(meta.get("data"), str):
                raw = meta["data"]
            if not raw:
                raise BrowserError("No image returned for this tab.")
            image = base64.b64decode(raw, validate=True)
            if image_type(image)[0] != "image/jpeg":
                raise BrowserError("Invalid frame received.")
            revision = hashlib.sha256(image).hexdigest()[:24]
            source = str(meta.get("url") or "")
            if observed is None:
                row = self.row(bot)
                if not row or row["url"] != source:
                    observed = await self.observe(tab, target.get("leaseToken"), bot=bot)
            if observed and observed.get("url") == source:
                self.db.execute(
                    "UPDATE research_tabs SET url=?,title=?,excerpt=? WHERE bot=? AND tab=?",
                    (
                        source,
                        str(observed.get("title", ""))[:250],
                        str(observed.get("text", ""))[:1600],
                        bot,
                        tab,
                    ),
                )
            elif observed or self.row(bot)["url"] != source:
                self.db.execute(
                    "UPDATE research_tabs SET url=?,title='',excerpt='' WHERE bot=? AND tab=?",
                    (source, bot, tab),
                )
            if control:
                control.bind_frame(meta, revision)
            current = self.db.execute(
                "SELECT revision FROM research_tabs WHERE bot=? AND tab=?", (bot, tab)
            ).fetchone()
            if current and current[0] == revision:
                self.db.execute(
                    "UPDATE research_tabs SET seen=?,note='' WHERE bot=? AND tab=?",
                    (time.time(), bot, tab),
                )
            else:
                self.db.execute(
                    "UPDATE research_tabs SET frame=?,revision=?,seen=?,note='' WHERE bot=? AND tab=?",
                    (image, revision, time.time(), bot, tab),
                )
        except BrowserDisconnected as exc:
            if control:
                control.ticket = ""
            self.db.execute("UPDATE research_tabs SET note=? WHERE bot=? AND tab=?",(str(exc),bot,tab))
        except MissingTab:
            self.controls.pop(bot, None)
            self.db.execute(
                "DELETE FROM research_tabs WHERE bot=? AND tab=?", (bot, tab)
            )
        except (BrowserError, ValueError, web.HTTPException) as exc:
            if isinstance(exc, LeaseEnded):
                self.controls.pop(bot, None)
            elif control:
                control.ticket = ""
            self.db.execute(
                "UPDATE research_tabs SET note=?,revision='',frame=NULL WHERE bot=? AND tab=?",
                (str(exc)[:350], bot, tab),
            )

    def bot_slug(self, bot):
        return re.sub(r"[^a-z0-9-]+", "-", str(bot or "bot").lower()).strip("-") or "bot"

    def _meshchief_config_dir(self):
        env_dir = os.environ.get("MESHCHIEF_CONFIG_DIR", "").strip()
        if env_dir:
            return Path(env_dir)
        xdg = os.environ.get("XDG_CONFIG_HOME", "").strip()
        candidates = [
            Path("/home/orbit/.config-meshchief/orbit-agent-browser"),
            *( [Path(xdg) / "orbit-agent-browser"] if xdg else [] ),
            Path.home() / ".config" / "orbit-agent-browser",
            Path.home() / ".config" / "MeshChief",
        ]
        for c in candidates:
            if c.is_dir():
                return c
        return Path.home() / ".config" / "orbit-agent-browser"

    def _uploads_root(self):
        env_dir = os.environ.get("HERMES_UPLOADS_DIR", "").strip()
        if env_dir:
            return Path(env_dir)
        if Path("/home/orbit").is_dir():
            return Path("/home/orbit/hermes-uploads")
        return Path.home() / "hermes-uploads"

    def ensure_staging_folder(self, bot):
        slug = self.bot_slug(bot)
        root = self._uploads_root()
        folder = root / slug
        try:
            root.mkdir(parents=True, exist_ok=True)
            folder.mkdir(parents=True, exist_ok=True)
            if str(root).startswith("/home/orbit"):
                import pwd
                try:
                    pw = pwd.getpwnam("orbit")
                    os.chown(root, pw.pw_uid, pw.pw_gid)
                    os.chown(folder, pw.pw_uid, pw.pw_gid)
                except (KeyError, PermissionError, OSError):
                    pass
            os.chmod(root, 0o750)
            os.chmod(folder, 0o750)
        except OSError:
            pass
        return str(folder)

    def get_settings(self, bot):
        row = self.db.execute(
            "SELECT primary_host,backup_host,access_mode,approval_mode,auto_approve_tasks,upload_policy,upload_max_mb,upload_folder,updated,profile_id,profile_name,browser_mode FROM bot_browser_settings WHERE bot=?",
            (bot,),
        ).fetchone()
        folder = (row["upload_folder"] if row and row["upload_folder"] else self.ensure_staging_folder(bot))
        if not row:
            return {
                "primary_host": "",
                "backup_host": "",
                "access_mode": "act",
                "approval_mode": "ask",
                "auto_approve_tasks": True,
                "upload_policy": "ask",
                "upload_max_mb": 25,
                "upload_folder": folder,
                "profile_id": "",
                "profile_name": "",
                "browser_mode": "interactive",
                "updated": 0,
            }
        am = row["approval_mode"] if "approval_mode" in row.keys() else "ask"
        bm = row["browser_mode"] if "browser_mode" in row.keys() else "interactive"
        return {
            "primary_host": row["primary_host"] or "",
            "backup_host": row["backup_host"] or "",
            "access_mode": row["access_mode"] if row["access_mode"] in ("off", "read", "approval", "act") else "act",
            "approval_mode": am if am in ("ask", "auto_publish", "autonomous") else "ask",
            "auto_approve_tasks": bool(row["auto_approve_tasks"]),
            "upload_policy": row["upload_policy"] if row["upload_policy"] in ("off", "ask", "staging_auto") else "off",
            "upload_max_mb": max(1, min(200, int(row["upload_max_mb"] or 25))),
            "upload_folder": folder,
            "profile_id": row["profile_id"] or "" if "profile_id" in row.keys() else "",
            "profile_name": row["profile_name"] or "" if "profile_name" in row.keys() else "",
            "browser_mode": bm if bm in ("interactive", "headless") else "interactive",
            "updated": row["updated"] or 0,
        }

    def _owner_sock_call_sync(self, method, args):
        import socket as _sock
        owner_dir = self._meshchief_config_dir() / "owner-command"
        sock_path = owner_dir / "owner.sock"
        cap_path = owner_dir / "capability"
        if not sock_path.exists() or not cap_path.is_file():
            return None
        cap = cap_path.read_text(encoding="utf-8").strip()
        s = _sock.socket(_sock.AF_UNIX, _sock.SOCK_STREAM)
        s.settimeout(8.0)
        try:
            s.connect(str(sock_path))
            s.sendall((json.dumps({"capability": cap, "method": method, "args": args}) + "\n").encode("utf-8"))
            chunks = []
            while True:
                buf = s.recv(65536)
                if not buf:
                    break
                chunks.append(buf)
                if b"\n" in buf:
                    break
            raw = b"".join(chunks).split(b"\n", 1)[0].decode("utf-8", "replace")
            if not raw:
                return None
            res = json.loads(raw)
            if isinstance(res, dict) and res.get("ok"):
                return res.get("value")
        finally:
            s.close()
        return None

    async def _owner_call(self, method, args):
        try:
            res = await asyncio.to_thread(self._owner_sock_call_sync, method, args)
            if res is not None:
                return res
        except Exception:
            pass
        return None

    async def list_approvals(self):
        res = await self._owner_call("approvals_list", {})
        return res if isinstance(res, list) else []

    async def decide_approval(self, approval_id, decision):
        if decision not in ("once", "task", "deny", "allow", "always", "stop"):
            raise BrowserError("Choose once, task, or deny.")
        res = await self._owner_call("approval_decide", {"approvalId": str(approval_id), "decision": decision})
        if res is None:
            raise BrowserError("Could not reach MeshChief owner approval bridge on this host.")
        return res

    async def save_settings(self, bot, data):
        cur = self.get_settings(bot)
        primary_host = str(data.get("primary_host", cur["primary_host"]) or "").strip()[:120]
        backup_host = str(data.get("backup_host", cur["backup_host"]) or "").strip()[:120]
        if backup_host == primary_host:
            backup_host = ""
        access_mode = str(data.get("access_mode", cur["access_mode"]) or "act").strip()
        if access_mode not in ("off", "read", "approval", "act"):
            access_mode = "act"
        approval_mode = str(data.get("approval_mode", cur.get("approval_mode", "ask")) or "ask").strip()
        if approval_mode not in ("ask", "auto_publish", "autonomous"):
            approval_mode = "ask"
        auto_approve_tasks = 1 if data.get("auto_approve_tasks", cur["auto_approve_tasks"]) else 0
        upload_policy = str(data.get("upload_policy", cur["upload_policy"]) or "off").strip()
        if upload_policy not in ("off", "ask", "staging_auto"):
            upload_policy = "off"
        try:
            upload_max_mb = max(1, min(200, int(data.get("upload_max_mb", cur["upload_max_mb"]))))
        except (TypeError, ValueError):
            upload_max_mb = 25
        folder = self.ensure_staging_folder(bot) if upload_policy != "off" else ""
        host_changed = primary_host != cur["primary_host"]
        profile_id = str(data.get("profile_id", "" if host_changed else cur.get("profile_id", "")) or "").strip()[:120]
        profile_name = str(data.get("profile_name", "" if host_changed else cur.get("profile_name", "")) or "").strip()[:120]
        browser_mode = str(data.get("browser_mode", cur.get("browser_mode", "interactive")) or "interactive").strip()
        if browser_mode not in ("interactive", "headless"):
            browser_mode = "interactive"
        now = time.time()
        self.db.execute(
            """INSERT OR REPLACE INTO bot_browser_settings
               (bot,primary_host,backup_host,access_mode,approval_mode,auto_approve_tasks,upload_policy,upload_max_mb,upload_folder,updated,profile_id,profile_name,browser_mode)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (bot, primary_host, backup_host, access_mode, approval_mode, auto_approve_tasks, upload_policy, upload_max_mb, folder, now, profile_id, profile_name, browser_mode),
        )
        if host_changed:
            self._bot_profiles.pop(bot, None)
            self.controls.pop(bot, None)
            self.db.execute("DELETE FROM research_tabs WHERE bot=?", (bot,))
        # Sync settings live to MeshChief (local owner socket on local host, or browser_device_call profile_update on remote Pro host).
        pid = await self.ensure_bot_profile(bot)
        synced = False
        sync_error = ""
        if pid:
            payload = {
                "profileId": pid,
                "agentsAllowed": access_mode != "off",
                "agentMode": access_mode,
                "agentUploads": upload_policy != "off",
                "approvalMode": approval_mode,
                "agentUploadFolder": folder or None,
                "uploadAutoApprove": upload_policy == "staging_auto",
                "uploadMaxMb": upload_max_mb,
            }
            if self._target_host(bot):
                try:
                    await self._host_tool(bot, "browser_profile_update", payload)
                    synced = True
                except Exception as exc:
                    synced = False
                    sync_error = str(exc)[:240]
            else:
                res = await self._owner_call("profile_policy", payload)
                synced = res is not None
                if not synced:
                    try:
                        await self.remote.tool("browser_profile_update", payload)
                        synced = True
                    except Exception as exc:
                        synced = False
                        sync_error = str(exc)[:240]
            if not synced:
                try:
                    pfile = self._meshchief_config_dir() / "profiles.json"
                    if pfile.is_file():
                        plist = json.loads(pfile.read_text(encoding="utf-8"))
                        changed = False
                        for p in (plist if isinstance(plist, list) else []):
                            if isinstance(p, dict) and p.get("id") == pid:
                                p["agentsAllowed"] = access_mode != "off"
                                p["agentMode"] = access_mode
                                p["agentUploads"] = upload_policy != "off"
                                p["approvalMode"] = approval_mode
                                p["agentUploadFolder"] = folder or None
                                p["uploadAutoApprove"] = upload_policy == "staging_auto"
                                p["uploadMaxMb"] = upload_max_mb
                                changed = True
                        if changed:
                            tmp = pfile.with_suffix(".json.tmp")
                            tmp.write_text(json.dumps(plist, indent=2), encoding="utf-8")
                            if str(pfile).startswith("/home/orbit"):
                                import pwd
                                try:
                                    pw = pwd.getpwnam("orbit")
                                    os.chown(tmp, pw.pw_uid, pw.pw_gid)
                                except (KeyError, PermissionError, OSError):
                                    pass
                            os.chmod(tmp, 0o600)
                            os.replace(tmp, pfile)
                            # Disk-only update does not hot-reload a running MeshChief process; keep synced=False so UI reports honestly.
                            if not sync_error:
                                sync_error = "Saved to profiles.json on disk — restart MeshChief or enable Full Fleet Control (Pro) for live sync."
                except Exception:
                    pass
        return {**self.get_settings(bot), "synced": synced, "sync_error": sync_error, "profileId": pid or ""}

    async def live_hosts(self):
        hosts = []
        local_name = os.uname().nodename.split(".")[0]
        local_online = False
        try:
            st, _ = await self.remote.tool("browser_status", {})
            local_online = isinstance(st, dict) and (st.get("status") is not None or (st.get("ui") or {}).get("state") == "ok")
        except Exception:
            local_online = False
        hosts.append({
            "id": "",
            "hostId": "local",
            "name": local_name,
            "isLocal": True,
            "online": local_online,
            "paired": True,
            "status": "online" if local_online else "offline",
        })
        seen_names = {local_name.lower()}
        # 1. Include MeshChief Account signed-in computers (e.g. desktops, laptops) via browser_devices
        try:
            devs, _ = await self.remote.tool("browser_devices", {})
            if isinstance(devs, dict):
                for d in (devs.get("devices") or []):
                    if not isinstance(d, dict) or d.get("platform") == "android":
                        continue
                    dname = str(d.get("name") or d.get("device") or "").strip()
                    if not dname or dname.lower() in seen_names:
                        continue
                    seen_names.add(dname.lower())
                    online = bool(d.get("online"))
                    hosts.append({
                        "id": dname,
                        "hostId": str(d.get("device") or dname),
                        "name": dname,
                        "isLocal": False,
                        "online": online,
                        "paired": True,
                        "accountDevice": True,
                        "status": "online" if online else "offline",
                    })
        except Exception:
            pass
        # 2. Also include any local mesh-peers.json peers not already listed
        peers_path = self._meshchief_config_dir() / "mesh-peers.json"
        try:
            if peers_path.is_file():
                pdata = json.loads(peers_path.read_text(encoding="utf-8"))
                raw_peers = pdata.get("peers") or []
                plist = list(raw_peers.values()) if isinstance(raw_peers, dict) else (raw_peers if isinstance(raw_peers, list) else [])
                for p in plist:
                    if not isinstance(p, dict):
                        continue
                    pid = str(p.get("id") or "").strip()
                    pname = str(p.get("name") or pid).strip()
                    if not pid or pname.lower() in seen_names:
                        continue
                    seen_names.add(pname.lower())
                    status = str(p.get("status") or "offline").lower()
                    hosts.append({
                        "id": pname,
                        "hostId": pid,
                        "name": pname,
                        "isLocal": False,
                        "online": status == "online",
                        "paired": True,
                        "status": status,
                        "origin": str(p.get("origin") or ""),
                    })
        except Exception:
            pass
        self._host_online_map = {
            str(h.get("name") or h.get("id") or "").strip().lower(): bool(h.get("online"))
            for h in hosts if h.get("name") or h.get("id")
        }
        return hosts

    async def live_tabs(self, bot):
        pid = await self.ensure_bot_profile(bot)
        local_name = os.uname().nodename.split(".")[0]
        primary_remote = self._target_host(bot)
        primary_label = primary_remote or local_name

        # Build list of (host_override, label, is_local) starting with this bot's primary host, then other online hosts.
        targets = [(primary_remote, primary_label, not bool(primary_remote))]
        seen_labels = {primary_label.lower()}
        try:
            hosts = await self.live_hosts()
            for h in hosts:
                if not h.get("online"):
                    continue
                is_loc = bool(h.get("isLocal"))
                h_lbl = str(h.get("name") or (local_name if is_loc else h.get("id") or "")).strip()
                if not h_lbl or h_lbl.lower() in seen_labels:
                    continue
                seen_labels.add(h_lbl.lower())
                targets.append(("" if is_loc else h_lbl, h_lbl, is_loc))
        except Exception:
            if primary_remote and local_name.lower() not in seen_labels:
                targets.append(("", local_name, True))

        info = self.bot_profile_info(bot)
        pname_low = (info.get("name") or "").strip().lower()
        extra_ids = {r[0] for r in self.db.execute("SELECT tab_id FROM bot_extra_tabs WHERE bot=?", (bot,)).fetchall()}
        cur_row = self.row(bot)
        if cur_row and cur_row["tab"]:
            extra_ids.add(cur_row["tab"])
        out = []
        for h_override, h_lbl, is_loc in targets:
            raw_tabs = []
            try:
                res, _ = await self._host_tool(bot, "browser_tabs", {}, host_override=h_override)
                if isinstance(res, dict):
                    raw_tabs = res.get("tabs") or []
                elif isinstance(res, list):
                    raw_tabs = res
            except Exception:
                continue
            is_primary = (h_lbl.lower() == primary_label.lower())
            for t in raw_tabs:
                if not isinstance(t, dict) or not t.get("id"):
                    continue
                tid_str = str(t["id"])
                tpid = str(t.get("profileId") or "")
                tpname = str(t.get("profileName") or t.get("identity") or "").strip()
                tpname_low = tpname.lower()
                is_project_tab = bool(
                    tid_str in extra_ids
                    or (pid and tpid == pid)
                    or (pname_low and tpname_low and (tpname_low == pname_low or tpname_low.startswith(pname_low + " ")))
                )
                if not is_project_tab:
                    continue
                out.append({
                    "id": tid_str,
                    "title": str(t.get("title") or t.get("url") or "Tab")[:120],
                    "url": str(t.get("url") or ""),
                    "profileId": tpid,
                    "profileName": tpname,
                    "profileColor": str(t.get("profileColor") or t.get("color") or ""),
                    "host": h_lbl,
                    "isLocal": is_loc,
                    "isPrimaryHost": is_primary,
                    "asleep": bool(t.get("asleep")),
                    "mine": True,
                })
        # Auto-adopt a live tab for this bot if research_tabs is empty or points to a closed tab.
        row = self.row(bot)
        live_ids = {t["id"] for t in out}
        if (not row or row["tab"] not in live_ids) and out:
            pick = next((t for t in out if t["mine"] and not t["asleep"]), None) or next((t for t in out if t["mine"]), None)
            if pick:
                if not hasattr(self, "_view_host"):
                    self._view_host = {}
                self._view_host[bot] = (pick["id"], "" if pick["isLocal"] else pick["host"])
                self.db.execute(
                    """INSERT OR REPLACE INTO research_tabs
                       (bot,tab,turn,url,title,excerpt,changed,frame,revision,seen,note)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                    (bot, pick["id"], "", pick["url"], pick["title"], "", time.time(), None, "", time.time(), ""),
                )
        return out

    def bot_prompt_context(self, bot):
        """Compact Browser Home & 1-Tab instructions injected into every bot turn."""
        s = self.get_settings(bot)
        info = self.bot_profile_info(bot)
        pid = s.get("profile_id") or info.get("id") or ""
        pname = s.get("profile_name") or info["name"]
        remote_host = self._target_host(bot)
        local_name = os.uname().nodename.split(".")[0]
        row = self.row(bot)
        pinned_tab = row["tab"] if row and row["tab"] else ""
        pinned_url = (row["url"] or "")[:160] if row else ""
        parts = [f"[Browser Home for {info['name']}]"]
        if remote_host:
            parts.append(
                f"Host: {remote_host} (paired remote computer — call browser_device_call with device=\"{remote_host}\" for tabs, navigate, observe, act, screenshot, profile_list, profile_create, profile_update)."
            )
        else:
            parts.append(f"Host: {local_name} (local MeshChief MCP — call browser_* tools directly).")
        parts.append(
            f"Profile: {pname}" + (f" (profileId={pid})" if pid else "")
            + f" · Access: {s['access_mode']} · Approvals: {s.get('approval_mode','ask')} · Uploads: {s['upload_policy']} (max {s['upload_max_mb']} MB)."
        )
        if pinned_tab:
            parts.append(
                f"Assigned tab: {pinned_tab}" + (f" ({pinned_url})" if pinned_url else "")
                + " — REUSE this 1 tab with navigate instead of opening duplicate tabs."
            )
        else:
            parts.append("Assigned tab: none yet — open 1 tab in your assigned profile (with activate=true) and reuse it across turns.")
        fo = self._failover_host(bot)
        if fo:
            parts.append(
                f"[BACKUP FAILOVER ACTIVE: Primary PC {fo[2]} is offline — automatically running on backup PC {fo[1]}. If a site is not signed in on {fo[1]}, open the login page right now, focus the tab, release your lease, and give the owner clear 1-tap Take Control instructions to sign in on {fo[1]}.]"
            )
        if s.get("browser_mode") == "headless":
            parts.append(
                "Browser mode: HEADLESS / FAST SCRAPE — prefer lightweight HTTP/curl/Playwright headless scraping for public pages & data gathering without opening visible MeshChief tabs unless a site explicitly needs signed-in cookies or human takeover."
            )
        if s["upload_policy"] != "off" and s.get("upload_folder"):
            parts.append(f"Upload staging folder: {s['upload_folder']}.")
        parts.append(
            "IMPORTANT: Whenever the owner asks you to open a site/page OR you hit a sign-in/CAPTCHA wall, YOU MUST open the exact URL yourself right now in your Browser Home (`navigate` on your assigned tab, or `new_tab` with `profileId` and `activate=true`), focus it (`switch_tab`), and release any active lease (`release`) — NEVER ask the owner to manually open or direct the browser to a URL. Just confirm the tab is open and ready for Take control."
        )
        return " ".join(parts) + "\n\n"

    def bot_profile_info(self, bot):
        """Return lightweight cached profile metadata for the chat header pill."""
        row = self.db.execute("SELECT name FROM bots WHERE id=?", (bot,)).fetchone()
        bot_name = (row["name"] if row else bot) or bot
        s = self.get_settings(bot)
        pid = s.get("profile_id") or self._bot_profiles.get(bot) or ""
        return {"id": pid, "name": s.get("profile_name") or bot_name, "active_tab": bool(self.row(bot))}

    @staticmethod
    def _norm_profile_key(name):
        s = re.sub(r"\s+", " ", str(name or "").strip().lower())
        # Strip common platform/role suffixes so "Acme X" / "Acme Bot" / "Acme Browser" merge into "Acme"
        s = re.sub(r"[\s\-_]+(?:x|twitter|reddit|browser|bot|agent|profile)$", "", s).strip()
        return re.sub(r"[^a-z0-9]+", "", s)

    async def ensure_bot_profile(self, bot):
        """Return a dedicated MeshChief profileId for this bot on its primary_host (auto-creating if supported)."""
        s = self.get_settings(bot)
        saved_pid = s.get("profile_id") or ""
        cached = saved_pid or self._bot_profiles.get(bot)
        if cached:
            self._bot_profiles[bot] = cached
            return cached
        try:
            row = self.db.execute("SELECT name FROM bots WHERE id=?", (bot,)).fetchone()
            bot_name = (row["name"] if row else bot) or bot
            slug = re.sub(r"[^a-z0-9-]+", "-", bot.lower()).strip("-") or "bot"
            bot_norm = self._norm_profile_key(bot_name)
            profs, _ = await self._host_tool(bot, "browser_profiles", {})
            plist = profs if isinstance(profs, list) else (profs.get("profiles") if isinstance(profs, dict) else [])
            if isinstance(plist, list):
                active_profs = [p for p in plist if isinstance(p, dict) and not p.get("archived")]
                # 1. Exact project/slug/name match
                for p in active_profs:
                    proj = str(p.get("project") or "").lower()
                    pname = str(p.get("name") or "").lower()
                    if proj in (bot.lower(), slug, f"bot-{slug}", f"hermes-{slug}") or pname == bot_name.lower():
                        pid = p.get("id")
                        if isinstance(pid, str) and pid:
                            self._bot_profiles[bot] = pid
                            self._save_profile_pin(bot, pid, str(p.get("name") or bot_name))
                            return pid
                # 2. Normalized name match (prevents "Project" + "Project X" / "Project Bot" duplicates)
                if bot_norm:
                    for p in active_profs:
                        if self._norm_profile_key(p.get("name")) == bot_norm:
                            pid = p.get("id")
                            if isinstance(pid, str) and pid:
                                self._bot_profiles[bot] = pid
                                self._save_profile_pin(bot, pid, str(p.get("name") or bot_name))
                                return pid
            # 3. Create dedicated profile for this bot via profile_create (local or remote Pro host)
            created, _ = await self._host_tool(
                bot,
                "browser_profile_create",
                {
                    "name": bot_name[:60],
                    "project": f"bot-{slug}"[:60],
                    "agentsAllowed": True,
                    "agentMode": "act",
                    "note": f"Dedicated Hermes Mesh profile for {bot_name}",
                },
            )
            pid = None
            if isinstance(created, dict):
                pid = created.get("id") or (created.get("profile") or {}).get("id")
            if isinstance(pid, str) and pid:
                self._bot_profiles[bot] = pid
                self._save_profile_pin(bot, pid, bot_name[:60])
                return pid
        except Exception:
            pass
        return None

    def _save_profile_pin(self, bot, profile_id, profile_name):
        try:
            cur = self.get_settings(bot)
            self.db.execute(
                """INSERT OR REPLACE INTO bot_browser_settings
                   (bot,primary_host,backup_host,access_mode,approval_mode,auto_approve_tasks,upload_policy,upload_max_mb,upload_folder,updated,profile_id,profile_name)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    bot,
                    cur["primary_host"],
                    cur["backup_host"],
                    cur["access_mode"],
                    cur.get("approval_mode", "ask"),
                    1 if cur["auto_approve_tasks"] else 0,
                    cur["upload_policy"],
                    cur["upload_max_mb"],
                    cur["upload_folder"],
                    time.time(),
                    str(profile_id)[:120],
                    str(profile_name)[:120],
                ),
            )
        except Exception:
            pass

    async def operate(self, bot, turn, action, args, grant=None):
        async with self.locks[bot]:
            if self.current_control(bot):
                raise BrowserError(
                    "A person has control of this MeshChief tab. Try again after they give it back."
                )
            if grant is not None:
                active = self.desk.active.get(bot, {})
                if (
                    self.grants.get(grant) != (bot, turn)
                    or active.get("id") != turn
                    or active.get("stopping")
                ):
                    raise BrowserError("This chat turn has ended.")
            row = self.row(bot)
            if action == "search":
                q = args.get("query")
                if not isinstance(q, str) or not q.strip() or len(q) > 500:
                    raise BrowserError("Enter a search query of up to 500 characters.")
                args = {"url": "https://www.google.com/search?q=" + quote_plus(q)}
                action = "open"
            if action == "open":
                url = research_url(args.get("url"))
                request = uuid.uuid4().hex
                if row:
                    try:
                        receipt, _ = await self._host_tool(
                            bot,
                            "browser_navigate",
                            {
                                "tabId": row["tab"],
                                "url": url,
                                "requestId": request,
                                "wait": 3,
                            },
                        )
                        if (
                            not isinstance(receipt, dict)
                            or receipt.get("tabId") != row["tab"]
                        ):
                            raise BrowserError(
                                "MeshChief could not confirm which tab navigated."
                            )
                    except MissingTab:
                        row = None
                if not row:
                    new_tab_args = {
                        "url": url,
                        "reuse": False,
                        "activate": True,
                        "requestId": request,
                    }
                    bot_profile_id = await self.ensure_bot_profile(bot)
                    if bot_profile_id:
                        new_tab_args["profileId"] = bot_profile_id
                    result, _ = await self._host_tool(bot, "browser_new_tab", new_tab_args)
                    tab = result.get("tabId") if isinstance(result, dict) else None
                    if not isinstance(tab, str) or not re.fullmatch(
                        r"[a-zA-Z0-9_-]{1,128}", tab
                    ):
                        raise BrowserError("MeshChief did not return a new tab ID.")
                    if self.db.execute(
                        "SELECT 1 FROM research_tabs WHERE tab=? AND bot!=?", (tab, bot)
                    ).fetchone():
                        raise BrowserError(
                            "MeshChief returned a tab already bound to another conversation."
                        )
                    self.db.execute(
                        "INSERT OR REPLACE INTO research_tabs VALUES(?,?,?,'','','',?,NULL,'',0,'Loading page…')",
                        (bot, tab, turn, time.time()),
                    )
                else:
                    tab = row["tab"]
                    self.db.execute(
                        "UPDATE research_tabs SET turn=?,changed=?,frame=NULL,revision='',url='',title='',excerpt='',note='Loading page…' WHERE bot=?",
                        (turn, time.time(), bot),
                    )
                    await self._host_tool(bot, "browser_switch_tab", {"tabId": tab})
            elif action in ("focus", "read"):
                if not row:
                    raise BrowserError("Open a page in this conversation first.")
                tab = row["tab"]
                if action == "focus":
                    await self._host_tool(bot, "browser_switch_tab", {"tabId": tab})
            else:
                raise BrowserError("Unknown browser action.")
            observed = await self.observe(tab, bot=bot)
            if action == "open":
                for delay in (0.2, 0.5, 1, 2):
                    if observed.get("url") and observed["url"] != "about:blank":
                        break
                    await asyncio.sleep(delay)
                    observed = await self.observe(tab, bot=bot)
                if not observed.get("url") or observed["url"] == "about:blank":
                    raise BrowserError(
                        "MeshChief opened the tab and is still loading the page."
                    )
            url = str(observed.get("url", ""))
            title = str(observed.get("title", ""))
            text = str(observed.get("text", ""))
            self.db.execute(
                "UPDATE research_tabs SET url=?,title=?,excerpt=?,turn=?,changed=? WHERE bot=? AND tab=?",
                (
                    url,
                    title[:250],
                    text[:1600],
                    turn or self.row(bot)["turn"],
                    time.time(),
                    bot,
                    tab,
                ),
            )
            await self.capture(bot, tab, observed)
            links = [
                {"label": str(e.get("label", ""))[:160], "url": str(e["href"])[:2000]}
                for e in observed.get("elements", [])
                if isinstance(e, dict)
                and str(e.get("href", "")).startswith(("http://", "https://"))
            ][:35]
            return {
                "browser": "MeshChief",
                "tabId": tab,
                "url": url,
                "title": title,
                "page_text": text[:12000],
                "links": links,
            }

    @staticmethod
    def editable_fields(observation):
        fields = {}
        for item in observation.get("elements", []):
            if (
                item.get("disabled")
                or item.get("readOnly")
                or item.get("nodeKey") is None
            ):
                continue
            if item.get("tag") != "textarea" and not (
                item.get("tag") == "input"
                and item.get("type") in ("", "text", "email", "url", "tel", "search")
            ):
                continue
            # Origin, frame and stable DOM node identify the user's selected field even if its index moves.
            identity = [
                observation.get("url"),
                item.get("framePath"),
                item["nodeKey"],
                item.get("type"),
                item.get("label"),
            ]
            key = hashlib.sha256(
                json.dumps(identity, sort_keys=True).encode()
            ).hexdigest()[:24]
            fields[key] = item
        return fields

    async def control_action(self, bot, device, data):
        async with self.locks[bot]:
            row = self.row(bot)
            if not row or data.get("tab") != row["tab"]:
                raise BrowserError("This tab has changed. Reopen the viewer.")
            tab = row["tab"]
            action = data["action"]
            control = self.current_control(bot)
            if action == "take":
                if control and control.device != device:
                    raise BrowserError("Another paired device has control.")
                if not control:
                    task = uuid.uuid4().hex
                    started = time.monotonic()
                    claim, _ = await self._host_tool(
                        bot,
                        "browser_claim",
                        {
                            "tabId": tab,
                            "taskId": task,
                            "owner": "Workspace owner",
                            "ttlSeconds": 300,
                        },
                    )
                    if (
                        not isinstance(claim, dict)
                        or claim.get("tabId") != tab
                        or not claim.get("leaseToken")
                    ):
                        raise BrowserError(
                            "MeshChief did not confirm control of this tab."
                        )
                    control = TabControl(
                        tab, device, claim["leaseToken"], task, started + 300
                    )
                    self.controls[bot] = control
                await self._host_tool(
                    bot, "browser_switch_tab", {"tabId": tab, "leaseToken": control.lease}
                )
                await self.capture(bot, tab)
                return {}
            if (
                not control
                or control.device != device
                or control.id != data.get("controlId")
            ):
                raise BrowserError("Take control on this device first.")
            target = {"tabId": tab, "leaseToken": control.lease}
            if action == "release":
                try:
                    await self._host_tool(bot, "browser_release", target)
                except (LeaseEnded, MissingTab):
                    pass
                self.controls.pop(bot, None)
                return {}
            if not control.ticket or data.get("ticket") != control.ticket:
                raise BrowserError(
                    "The page changed. Check the refreshed view and try again."
                )
            if action in ("fields", "type"):
                observed = await self.observe(tab, control.lease, bot=bot)
                if observed.get("url") != row["url"]:
                    raise BrowserError("The page changed. Check the current tab.")
                fields = self.editable_fields(observed)
                if action == "fields":
                    return {
                        "fields": [
                            {
                                "id": key,
                                "label": str(item.get("label") or "Text field")[:100],
                            }
                            for key, item in fields.items()
                        ]
                    }
                field = fields.get(data.get("field"))
                value = data.get("text")
                if (
                    not field
                    or not isinstance(value, str)
                    or not 0 < len(value) <= 2000
                ):
                    raise BrowserError(
                        "Choose a current text field and enter up to 2,000 characters."
                    )
                params = {
                    **target,
                    "action": "type",
                    "token": observed["token"],
                    "element": field["element"],
                    "text": value,
                    "requestId": uuid.uuid4().hex,
                    "wait": 2,
                }
                tool = "browser_act"
            else:
                x, y = data.get("x"), data.get("y")
                if not all(type(v) in (int, float) and 0 <= v < 1 for v in (x, y)):
                    raise BrowserError("Tap inside the displayed page.")
                params = {
                    **target,
                    "action": action,
                    "token": control.mouse_token,
                    "x": int(x * control.width),
                    "y": int(y * control.height),
                    "wait": 2,
                }
                if action == "scroll":
                    delta = data.get("delta")
                    if type(delta) != int or not 0 < abs(delta) <= 1000:
                        raise BrowserError("Choose a valid scroll distance.")
                    params["deltaY"] = delta
                tool = "browser_mouse"
            control.ticket = ""
            try:
                receipt, _ = await self._host_tool(bot, tool, params)
                if (
                    not isinstance(receipt, dict)
                    or receipt.get("ok") is not True
                    or receipt.get("tabId") != tab
                ):
                    raise BrowserError(
                        "MeshChief could not confirm this input. Check the tab before trying again."
                    )
                if (
                    action == "type"
                    and (receipt.get("verification") or {}).get("status") == "failed"
                ):
                    raise BrowserError(
                        "MeshChief could not verify the text in that field."
                    )
            finally:
                await self.capture(bot, tab)
            return {}

    async def view(self, req):
        bot = self.desk.bot(req)["id"]
        if "frame" in req.query:
            row = self.row(bot)
            if not row or not row["frame"] or req.query["frame"] != row["revision"]:
                raise web.HTTPNotFound()
            return web.Response(body=row["frame"], content_type="image/jpeg")
        device = self.desk.device_digest(req, req.cookies["desk_session"])
        extra = {}
        if req.method == "POST":
            from desk_io import request_data

            data = await request_data(req)
            try:
                if data.get("action") in (
                    "take",
                    "release",
                    "click",
                    "scroll",
                    "fields",
                    "type",
                ):
                    extra = await self.control_action(bot, device, data)
                elif data.get("action") == "select_tab":
                    tid = str(data.get("tabId") or "").strip()
                    if not tid:
                        raise BrowserError("Choose a tab to view.")
                    async with self.locks[bot]:
                        tabs = await self.live_tabs(bot)
                        picked = next((t for t in tabs if t["id"] == tid), None)
                        if not picked:
                            raise BrowserError("That tab is no longer open.")
                        if not picked.get("mine") and not data.get("allowCrossProfile"):
                            pname = picked.get("profileName") or "another profile"
                            raise BrowserError(f"This tab belongs to {pname}. Confirm access to share it with this bot.")
                        if not hasattr(self, "_view_host"):
                            self._view_host = {}
                        self._view_host[bot] = (picked["id"], "" if picked.get("isLocal") else str(picked.get("host") or ""))
                        self.db.execute(
                            """INSERT OR REPLACE INTO research_tabs
                               (bot,tab,turn,url,title,excerpt,changed,frame,revision,seen,note)
                               VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                            (bot, picked["id"], "", picked["url"], picked["title"], "", time.time(), None, "", time.time(), ""),
                        )
                        await self.capture(bot, picked["id"])
                elif data.get("action") == "close_tab":
                    tid = str(data.get("tabId") or "").strip()
                    if not tid:
                        raise BrowserError("Choose a tab to close.")
                    async with self.locks[bot]:
                        tabs = await self.live_tabs(bot)
                        picked = next((t for t in tabs if t["id"] == tid), None)
                        h_ov = ("" if picked.get("isLocal") else str(picked.get("host") or "")) if picked else None
                        try:
                            await self._host_tool(bot, "browser_close_tab", {"tabId": tid, "requestId": uuid.uuid4().hex}, host_override=h_ov)
                        except MissingTab:
                            pass
                        self.db.execute("DELETE FROM bot_extra_tabs WHERE bot=? AND tab_id=?", (bot, tid))
                        row = self.row(bot)
                        if row and row["tab"] == tid:
                            self.db.execute("DELETE FROM research_tabs WHERE bot=?", (bot,))
                elif data.get("action") == "headless_fetch" or (data.get("action") == "new_tab_on_host" and str(data.get("mode") or "").lower() == "headless"):
                    raw_url = str(data.get("url") or "").strip()
                    if not raw_url:
                        raw_url = "https://www.google.com"
                    if not re.match(r"^https?://", raw_url, re.I):
                        raw_url = "https://" + raw_url
                    import aiohttp as _aiohttp, html as _html
                    from urllib.parse import urlparse as _urlparse
                    h_store = getattr(self, "_headless_last", None)
                    if h_store is None:
                        h_store = {}
                        self._headless_last = h_store
                    try:
                        timeout = _aiohttp.ClientTimeout(total=12)
                        headers = {"User-Agent": "Mozilla/5.0 (compatible; MeshChief-Headless/1.0)"}
                        async with _aiohttp.ClientSession(timeout=timeout, headers=headers) as sess:
                            async with sess.get(raw_url, allow_redirects=True) as resp:
                                body = await resp.text(errors="replace")
                                final_url = str(resp.url)
                                status_code = resp.status
                        m_title = re.search(r"<title[^>]*>(.*?)</title>", body, re.I | re.S)
                        title = _html.unescape(re.sub(r"\s+", " ", m_title.group(1)).strip()) if m_title else (_urlparse(final_url).netloc or final_url)
                        cleaned = re.sub(r"<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", body, flags=re.I | re.S)
                        cleaned = _html.unescape(re.sub(r"<[^>]+>", " ", cleaned))
                        cleaned = re.sub(r"\s+", " ", cleaned).strip()
                        h_store[bot] = {
                            "url": final_url,
                            "host": _urlparse(final_url).netloc or final_url,
                            "title": title[:160],
                            "status": status_code,
                            "snippet": cleaned[:700],
                            "fetchedAt": time.time(),
                        }
                        extra["headless"] = h_store[bot]
                        extra["headless_ok"] = True
                    except Exception as exc:
                        raise BrowserError(f"Headless fetch failed: {exc}") from exc
                elif data.get("action") in ("new_tab_on_host", "move_tab"):
                    is_move = data.get("action") == "move_tab"
                    target_host = str(data.get("targetHost") or data.get("host") or "").strip()
                    local_name = os.uname().nodename.split(".")[0]
                    is_target_local = (not target_host) or target_host.lower() in ("local", local_name.lower(), os.uname().nodename.lower())
                    h_ov = "" if is_target_local else target_host
                    raw_url = str(data.get("url") or "").strip()
                    old_tid = str(data.get("tabId") or "").strip()
                    old_host_ov = None
                    async with self.locks[bot]:
                        if is_move:
                            tabs = await self.live_tabs(bot)
                            src_tab = next((t for t in tabs if t["id"] == old_tid), None) if old_tid else None
                            if src_tab:
                                raw_url = raw_url or str(src_tab.get("url") or "")
                                old_host_ov = "" if src_tab.get("isLocal") else str(src_tab.get("host") or "")
                            elif not raw_url:
                                row = self.row(bot)
                                raw_url = str(row["url"] or "") if row else ""
                        if not raw_url:
                            raw_url = "https://www.google.com"
                        if not re.match(r"^https?://", raw_url, re.I):
                            raw_url = "https://" + raw_url
                        # Resolve matching profileId on target host (exact saved pid if same host, match by name, or first agent-enabled profile)
                        target_pid = ""
                        info = self.bot_profile_info(bot)
                        pname_low = (info.get("name") or "").strip().lower()
                        if h_ov == self._target_host(bot):
                            target_pid = await self.ensure_bot_profile(bot) or ""
                        else:
                            try:
                                pres, _ = await self._host_tool(bot, "browser_profiles", {}, host_override=h_ov)
                                plist = pres.get("profiles") if isinstance(pres, dict) else (pres if isinstance(pres, list) else [])
                                fallback_pid = ""
                                for p in (plist or []):
                                    if isinstance(p, dict) and not p.get("archived"):
                                        pn = str(p.get("name") or "").strip().lower()
                                        if pname_low and (pn == pname_low or pn.startswith(pname_low + " ")):
                                            target_pid = str(p.get("id") or "")
                                            break
                                        if not fallback_pid and p.get("agentsAllowed") and p.get("id"):
                                            fallback_pid = str(p.get("id"))
                                if not target_pid and fallback_pid:
                                    target_pid = fallback_pid
                            except Exception:
                                pass
                        new_args = {"url": raw_url, "activate": True, "requestId": uuid.uuid4().hex}
                        if target_pid:
                            new_args["profileId"] = target_pid
                        res, _ = await self._host_tool(bot, "browser_new_tab", new_args, host_override=h_ov)
                        inner = res.get("result") if isinstance(res, dict) and isinstance(res.get("result"), dict) else res
                        new_tid = str((inner.get("tabId") or inner.get("id") or (inner.get("tab") or {}).get("id") or "") if isinstance(inner, dict) else "")
                        if not new_tid:
                            raise BrowserError(f"Could not open tab on {target_host or local_name}.")
                        if is_move and old_tid and data.get("closeOld", True):
                            try:
                                await self._host_tool(bot, "browser_close_tab", {"tabId": old_tid, "requestId": uuid.uuid4().hex}, host_override=old_host_ov)
                            except Exception:
                                pass
                            self.db.execute("DELETE FROM bot_extra_tabs WHERE bot=? AND tab_id=?", (bot, old_tid))
                        self.db.execute(
                            "INSERT OR REPLACE INTO bot_extra_tabs(bot,tab_id,host,created) VALUES(?,?,?,?)",
                            (bot, new_tid, h_ov, time.time()),
                        )
                        if not hasattr(self, "_view_host"):
                            self._view_host = {}
                        self._view_host[bot] = (new_tid, h_ov)
                        self.db.execute(
                            """INSERT OR REPLACE INTO research_tabs
                               (bot,tab,turn,url,title,excerpt,changed,frame,revision,seen,note)
                               VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                            (bot, new_tid, "", raw_url, raw_url, "", time.time(), None, "", time.time(), ""),
                        )
                        await self.capture(bot, new_tid)
                elif data.get("action") == "reload":
                    async with self.locks[bot]:
                        row = self.row(bot)
                        if row and row["tab"] and row["url"]:
                            await self._host_tool(bot, "browser_navigate", {"tabId": row["tab"], "url": row["url"], "requestId": uuid.uuid4().hex})
                            await self.capture(bot, row["tab"])
                elif data.get("action") == "save_settings":
                    extra["settings_saved"] = await self.save_settings(bot, data)
                elif data.get("action") == "pair_request":
                    target_host = str(data.get("host") or "").strip()
                    mode = str(data.get("access_mode") or "act").strip()
                    hosts = await self.live_hosts()
                    match = next((h for h in hosts if h["id"] == target_host or h["name"] == target_host), None)
                    if not target_host or (match and match.get("isLocal")):
                        extra["pair_result"] = {"status": "paired", "message": f"{match['name'] if match else 'This server'} is paired locally and online with full access."}
                    elif match and match.get("online"):
                        extra["pair_result"] = {"status": "paired", "message": f"{match['name']} is paired and online in MeshChief. To grant Hermes {mode} access on {match['name']}, open MeshChief → Agents & MCP on {match['name']} and click Allow once."}
                    elif match:
                        extra["pair_result"] = {"status": "offline", "message": f"{match['name']} is paired but currently offline. Open MeshChief on {match['name']} to reconnect (your backup computer will be used automatically)."}
                    else:
                        extra["pair_result"] = {"status": "unpaired", "message": "Open MeshChief → Devices on both computers and accept the pairing request once to enable access."}
                elif data.get("action") == "close":
                    async with self.locks[bot]:
                        if self.current_control(bot):
                            raise BrowserError(
                                "Give back control before closing this tab."
                            )
                        row = self.row(bot)
                        if row:
                            try:
                                await self._host_tool(
                                    bot,
                                    "browser_close_tab",
                                    {
                                        "tabId": row["tab"],
                                        "requestId": uuid.uuid4().hex,
                                    },
                                )
                            except MissingTab:
                                pass
                            self.db.execute(
                                "DELETE FROM research_tabs WHERE bot=?", (bot,)
                            )
                else:
                    await self.operate(bot, "", data.get("action"), data)
            except BrowserError as exc:
                raise web.HTTPConflict(text=str(exc)) from exc
        elif req.query.get("refresh") == "1":
            async with self.locks[bot]:
                tabs = await self.live_tabs(bot)
                extra["tabs"] = tabs
                row = self.row(bot)
                if row and time.monotonic() - self.checked.get(bot, 0) > 1.5:
                    await self.capture(bot, row["tab"])
        if "tabs" not in extra:
            extra["tabs"] = await self.live_tabs(bot)
        extra["hosts"] = await self.live_hosts()
        extra["settings"] = self.get_settings(bot)
        if "headless" not in extra:
            extra["headless"] = getattr(self, "_headless_last", {}).get(bot)
        control = self.current_control(bot)
        details = None
        if control:
            details = {"mine": control.device == device}
            if details["mine"]:
                details.update(
                    id=control.id,
                    ticket=control.ticket,
                    remaining=max(0, int(control.expires - time.monotonic())),
                )
        return web.json_response({**self.summary(bot), "control": details, **extra})

    def grant(self, bot, turn):
        key = secrets.token_urlsafe(32)
        self.grants[key] = (bot, turn)
        spec = {
            "name": "desk_research",
            "command": sys.executable,
            "args": [str(Path(__file__).with_name("meshchief_mcp.py"))],
            "env": [
                {"name": "DESK_RESEARCH_SOCKET", "value": str(self.path)},
                {"name": "DESK_RESEARCH_GRANT", "value": key},
            ],
        }
        return key, spec

    async def request(self, reader, writer):
        try:
            message = json.loads(await asyncio.wait_for(reader.readline(), 4))
            grant = message.get("grant")
            pair = self.grants.get(grant)
            active = self.desk.active.get(pair[0], {}) if pair else {}
            if not pair or active.get("id") != pair[1] or active.get("stopping"):
                raise BrowserError("This chat turn has ended.")
            bot, turn = pair
            result = await self.operate(
                bot, turn, message.get("action"), message.get("args", {}), grant=grant
            )
            response = {"result": result}
        except Exception as exc:
            response = {
                "error": (
                    str(exc)[:350]
                    if isinstance(exc, BrowserError)
                    else "Research request was unavailable."
                )
            }
        try:
            writer.write(json.dumps(response).encode() + b"\n")
            await writer.drain()
        finally:
            writer.close()

    async def start(self, app):
        if self.remote.url:
            self.path.unlink(missing_ok=True)
            self.server = await asyncio.start_unix_server(
                self.request, path=self.path, limit=16384
            )
            self.path.chmod(0o600)

    async def close(self):
        self.grants.clear()
        if self.server:
            self.server.close()
            await self.server.wait_closed()
            self.path.unlink(missing_ok=True)
        if self.controls:
            await asyncio.gather(
                *(
                    self.remote.tool(
                        "browser_release",
                        {"tabId": control.tab, "leaseToken": control.lease},
                    )
                    for control in self.controls.values()
                ),
                return_exceptions=True
            )
            self.controls.clear()
        await self.remote.close()

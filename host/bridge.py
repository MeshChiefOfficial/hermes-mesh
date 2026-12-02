"""Hermes ACP transport. An initialized, session-free process can be claimed by one turn."""

import asyncio
from contextlib import nullcontext
import json
import os
import signal
import time
from pathlib import Path
from urllib.parse import urlsplit

from aiohttp import ClientSession


class ModelUnavailable(RuntimeError):
    """The selected model is unavailable before the prompt has been submitted."""


class HermesTurn:
    def __init__(
        self, argv, env, folder, session, on_session, on_update, on_permission, *, client_name="Hermes ACP client"
    ):
        self.client_name = client_name
        self.argv = argv
        self.env = env
        self.folder = folder
        self.session = session
        self.on_session = on_session
        self.on_update = on_update
        self.on_permission = on_permission
        self.proc = None
        self.reader = None
        self.gateway_http = None
        self.gateway_ws = None
        self.gateway_watch = None
        self.serial = 0
        self.pending = {}
        self.prompting = False
        self.selecting_model = False
        self.stopping = False
        self.start_lock = None
        self.route = None
        self.on_route = None
        self.on_ready = None
        self.first_text = False
        self.mcp_servers = []
        self.edit_mode = None
        self.explicit_edit_mode = False
        self.on_edit_mode = None

    async def send(self, **fields):
        line = json.dumps({"jsonrpc": "2.0", **fields}, ensure_ascii=False)
        self.proc.stdin.write((line + "\n").encode())
        await self.proc.stdin.drain()

    async def call(self, method, params):
        self.serial += 1
        key = self.serial
        future = self.pending[key] = asyncio.get_running_loop().create_future()
        try:
            await self.send(id=key, method=method, params=params)
            return await future
        finally:
            self.pending.pop(key, None)

    async def read(self):
        try:
            async for line in self.proc.stdout:
                packet = json.loads(line)
                method = packet.get("method")
                key = packet.get("id")
                params = packet.get("params", {})
                if not method:
                    future = self.pending.get(key)
                    if future is not None and not future.done():
                        if "error" in packet:
                            future.set_exception(
                                RuntimeError(
                                    packet["error"].get(
                                        "message", "Hermes request failed"
                                    )
                                )
                            )
                        else:
                            future.set_result(packet.get("result", {}))
                elif method == "session/update":
                    if self.prompting and params.get("sessionId") == self.session:
                        update = params["update"]
                        if (self.on_route and not self.first_text and update.get("sessionUpdate") == "agent_message_chunk"
                                and update.get("content", {}).get("type") == "text" and update["content"].get("text")):
                            self.first_text = True
                            self.on_route(first_text=time.time())
                        self.on_update(update)
                elif method == "session/request_permission" and key is not None:
                    if (
                        (self.prompting or self.selecting_model)
                        and not self.stopping
                        and params.get("sessionId") == self.session
                    ):
                        self.on_permission(key, params)
                    else:
                        await self.send(
                            id=key, result={"outcome": {"outcome": "cancelled"}}
                        )
                elif key is not None:
                    await self.send(
                        id=key,
                        error={"code": -32601, "message": "Client method unavailable"},
                    )
        finally:
            for future in self.pending.values():
                if not future.done():
                    future.set_exception(
                        RuntimeError(
                            "Hermes closed the connection. Check your Hermes provider and ACP installation."
                        )
                    )

    async def stop(self):
        self.stopping = True
        if self.proc and self.prompting:
            await self.send(method="session/cancel", params={"sessionId": self.session})

    async def apply_route(self, result, args):
        """Set the selected model before any prompt and obtain Hermes's reported selection."""
        requested = self.route["requested"]
        backup = self.route.get("backup")
        try:
            reported = await self.select_model(result, args, requested, self.route.get("host_discovered"))
        except ModelUnavailable as exc:
            if not backup or self.stopping:
                self.on_route(reason=str(exc))
                raise
            reason = f"{exc} Using this bot's backup model."
            self.on_route(reason=reason)
            # Re-read after a refused switch. Never send a prompt until the exact
            # fallback is confirmed, and never repeat a submitted prompt.
            refreshed = await self.call("session/load", {**args, "sessionId": self.session})
            reported = await self.select_model(refreshed, args, backup, self.route.get("backup_discovered"))
            if reported != backup:
                raise RuntimeError("Hermes could not confirm the backup model.")
        except RuntimeError as exc:
            self.on_route(reason=str(exc))
            raise
        self.on_route(reported=reported, ready=time.time())

    async def select_model(self, result, args, requested, host_discovered):
        models = result.get("models") or {}
        reported = models.get("currentModelId") or ""
        if not requested or reported == requested:
            return reported
        available = {item.get("modelId") for item in models.get("availableModels") or []}
        if requested not in available and not host_discovered:
            raise ModelUnavailable("Hermes does not offer the selected model for this session.")
        self.selecting_model = True
        try:
            await self.call("session/set_model", {"sessionId": self.session, "modelId": requested})
        except RuntimeError as exc:
            if any(text in str(exc).lower() for text in ("model not found", "model unavailable", "provider unavailable")):
                raise ModelUnavailable("Hermes reported that the selected model was unavailable.") from exc
            raise RuntimeError("Hermes could not apply the selected model. Check this bot’s settings.") from exc
        finally:
            self.selecting_model = False
        confirmed = await self.call("session/load", {**args, "sessionId": self.session})
        reported = (confirmed.get("models") or {}).get("currentModelId") or ""
        if reported != requested:
            raise RuntimeError("Hermes reported a different model after the switch. Check this bot’s settings.")
        return reported

    @property
    def connected(self):
        return (self.proc is not None and self.proc.returncode is None
                and self.reader is not None and not self.reader.done()
                and (self.gateway_watch is None or not self.gateway_watch.done()))

    async def initialize(self):
        self.proc = await asyncio.create_subprocess_exec(
            *self.argv, "acp", cwd=self.folder, env=self.env, stdin=-1, stdout=-1,
            stderr=asyncio.subprocess.DEVNULL, start_new_session=True, limit=16 * 1024 * 1024,
        )
        self.reader = asyncio.create_task(self.read())
        result = await self.call("initialize", {
            "protocolVersion": 1, "clientCapabilities": {},
            "clientInfo": {"name": self.client_name, "version": "1"},
        })
        if result.get("protocolVersion") != 1:
            raise RuntimeError("Hermes returned an incompatible ACP version.")

    async def verify_gateway(self, managed):
        # ACP initialize is answered by the adapter before it contacts the actual
        # gateway. Verify the owner via its private attach grant. Only the
        # Desk-managed project gateway may be started by a foreground warm-up.
        args = [*self.argv, "gateway", "attach", "--json", "--timeout", "60"]
        if managed:
            args.append("--start")
        cli = await asyncio.create_subprocess_exec(*args, cwd=self.folder, env=self.env,
                    stdin=asyncio.subprocess.DEVNULL, stdout=-1, stderr=asyncio.subprocess.DEVNULL,
                    start_new_session=True)
        try:
            raw, _ = await cli.communicate()
        finally:
            await self.terminate(cli)
        if cli.returncode or len(raw) > 65536:
            raise RuntimeError("The gateway did not accept the connection.")
        info = json.loads(raw)
        target = urlsplit(info["url"])
        if (target.scheme not in {"ws", "wss"} or target.hostname not in {"127.0.0.1", "localhost", "::1"}
                or target.username or target.password or target.path != "/api/ws" or target.query or target.fragment
                or info["state"] != "ready"):
            raise RuntimeError("The gateway did not report a ready local endpoint.")
        self.gateway_http = ClientSession()
        self.gateway_ws = await self.gateway_http.ws_connect(info["url"], protocols=info["protocols"],
                                                            heartbeat=25, max_msg_size=1024 * 1024)
        if not info.get("protocol") or self.gateway_ws.protocol != info["protocol"]:
            raise RuntimeError("The gateway did not negotiate its protocol.")
        await self.gateway_ws.send_json({"jsonrpc": "2.0", "id": 1, "method": "runtime.describe", "params": {}})
        while True:
            reply = await self.gateway_ws.receive_json()
            if reply.get("id") == 1:
                break
        result = reply.get("result") or {}
        if result.get("profile_id") != str(Path(self.env["HERMES_HOME"]).resolve()):
            raise RuntimeError("The gateway did not confirm the intended Hermes profile.")
        self.gateway_watch = asyncio.create_task(self.watch_gateway())

    async def watch_gateway(self):
        # Read control frames so a closed grant or a lost gateway invalidates the
        # idle connection. Sessions and model events belong to the ACP client.
        async for _ in self.gateway_ws:
            pass

    @staticmethod
    async def terminate(proc):
        if proc is None or proc.returncode is not None:
            return
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            await asyncio.wait_for(proc.wait(), 4)
        except (TimeoutError, ProcessLookupError):
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await proc.wait()

    async def close(self):
        try:
            await self.terminate(self.proc)
            if self.reader:
                await asyncio.gather(self.reader, return_exceptions=True)
        finally:
            if self.gateway_ws is not None:
                await self.gateway_ws.close()
            if self.gateway_http:
                await self.gateway_http.close()
            if self.gateway_watch:
                await asyncio.gather(self.gateway_watch, return_exceptions=True)

    async def apply_edit_mode(self, session_info):
        if self.edit_mode is None:
            return
        modes = session_info.get("modes") or {}
        supported = {item["id"] for item in modes.get("availableModes", [])}
        if self.edit_mode not in supported:
            if self.explicit_edit_mode:
                raise RuntimeError("This Hermes runtime does not advertise the selected edit permission mode.")
            effective = modes.get("currentModeId") or "runtime_default"
        else:
            if modes.get("currentModeId") != self.edit_mode:
                await self.call("session/set_mode", {"sessionId": self.session, "modeId": self.edit_mode})
            effective = self.edit_mode
        if self.on_edit_mode:
            self.on_edit_mode(effective)

    async def run(self, prompt):
        try:
            # Session selection remains inside turn admission. A warm adapter has
            # no bot/session/model history to leak to the next compatible turn.
            async with self.start_lock or nullcontext():
                if self.stopping:
                    return "cancelled"
                async with asyncio.timeout(120):
                    if self.proc is None:
                        await self.initialize()
                    args = {"cwd": str(self.folder), "mcpServers": self.mcp_servers}
                    if self.session:
                        result = await self.call("session/load", {**args, "sessionId": self.session})
                    else:
                        result = await self.call("session/new", args)
                        self.session = result["sessionId"]
                        self.on_session(self.session)
                    if self.route and not self.stopping:
                        await self.apply_route(result, args)
                    if not self.stopping:
                        await self.apply_edit_mode(result)
            if self.stopping:
                return "cancelled"
            if self.on_ready:
                self.on_ready()
            self.prompting = True
            result = await self.call("session/prompt", {
                "sessionId": self.session,
                "prompt": [{"type": "text", "text": prompt}],
            })
            return result.get("stopReason", "end_turn")
        finally:
            self.prompting = False
            await self.close()

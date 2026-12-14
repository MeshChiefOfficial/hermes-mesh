#!/usr/bin/env python3
"""Install Hermes Mesh for the Linux user who runs Hermes."""

import argparse
from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import uuid

if __package__:
    from .companion import NAME, check_plugin, plugins, selection
else:
    from companion import NAME, check_plugin, plugins, selection

VERSION = "1.7-beta8"
SRC = Path(__file__).resolve().parent
BASE = (
    Path(os.environ.get("BOT_DESK_INSTALL", Path.home() / ".local/share/bot-desk"))
    .expanduser()
    .resolve()
)
STATE = Path(os.environ.get("BOT_DESK_STATE", BASE / "state")).expanduser().resolve()
BIN = (
    Path(os.environ.get("BOT_DESK_BIN", Path.home() / ".local/bin"))
    .expanduser()
    .resolve()
)
UNIT = Path.home() / ".config/systemd/user/bot-desk.service"


def run(*argv, **kwargs):
    return subprocess.run(list(map(str, argv)), check=True, **kwargs)


def write(path, text, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        f.write(text)
    os.chmod(f.name, mode)
    os.replace(f.name, path)


def link(name, to):
    temp = BASE / ("." + uuid.uuid4().hex)
    temp.symlink_to(to)
    temp.replace(BASE / name)


def save_for_undo(stack, path):
    before = (path.read_bytes(), path.stat().st_mode & 0o777) if path.is_file() else None

    def restore():
        if before is None:
            path.unlink(missing_ok=True)
        else:
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
                tmp.write(before[0])
            os.chmod(tmp.name, before[1])
            os.replace(tmp.name, path)
    stack.callback(restore)


def set_selection(stack, binary, home, enabled):
    config = (home / "config.yaml").resolve()
    changes = ExitStack()
    save_for_undo(changes, config)
    enable = ("enable", NAME, "--no-allow-tool-override")
    disable = ("disable", NAME)
    try:
        plugins(binary, home, *(enable if enabled else disable))
    finally:
        after = config.read_bytes() if config.is_file() else None

        def undo():
            if (config.read_bytes() if config.is_file() else None) != after:
                print("The Hermes profile changed during setup. Check the plugin selection with hermes plugins list.", file=sys.stderr)
                return
            try:
                if (selection(binary, home) == "enabled") == enabled:
                    plugins(binary, home, *(disable if enabled else enable))
            finally:
                changes.close()
        stack.callback(undo)
    if (selection(binary, home) == "enabled") != enabled:
        raise RuntimeError("Hermes did not apply the requested project plugin selection.")


def verify_runtime(target, binary, home):
    try:
        run(target / "venv/bin/python", "-c",
            "import sys; from desk import runtime_doctor; runtime_doctor(*sys.argv[1:])",
            binary, home, cwd=target)
    except subprocess.CalledProcessError:
        profile = "HERMES_HOME=" + shlex.quote(str(home))
        cli = shlex.quote(binary)
        raise RuntimeError(f"Configure the running Hermes gateway for this profile, then run {profile} {cli} acp --check. "
                           f"If its protocol packages are missing, install the ACP extra in the owning Hermes installation "
                           f"with {profile} {cli} pm install --extra acp and repeat setup.") from None


def switch_release(stack, target, binary, home, request, rollback=False):
    current = BASE / "current"
    prior = current.resolve() if current.is_symlink() else None
    mount = home / "plugins" / NAME
    expected = current / "plugins" / NAME
    managed = mount.is_symlink() and mount.readlink() == expected
    marker = target / ".mesh-plugin"
    desired = marker.read_text().strip() if rollback and marker.is_file() else None
    if request:
        desired = "enabled"
    if (request or desired is not None) and os.path.lexists(mount) and not managed:
        raise RuntimeError(f"An independently installed plugin exists at {mount}. Its files are preserved. "
                           "Use host-only setup or move the existing plugin before using --with-plugin.")
    if managed:
        previous = selection(binary, home)
        if prior:
            write(prior / ".mesh-plugin", previous)
        if not rollback and desired is None:
            desired = previous
    if desired is not None:
        check_plugin(binary, home, target / "plugins" / NAME)
    elif managed:
        if previous == "enabled":
            set_selection(stack, binary, home, False)
        mount.unlink()
        stack.callback(mount.symlink_to, expected, target_is_directory=True)
    link("current", target)
    if prior:
        stack.callback(link, "current", prior)
    else:
        stack.callback(current.unlink, missing_ok=True)
    if desired is None:
        return
    if not managed:
        mount.parent.mkdir(parents=True, exist_ok=True)
        mount.symlink_to(expected, target_is_directory=True)
        stack.callback(mount.unlink, missing_ok=True)
    state = selection(binary, home)
    if state == "absent":
        raise RuntimeError("Hermes did not discover the bundled plugin in the selected profile.")
    if (desired == "enabled") != (state == "enabled"):
        set_selection(stack, binary, home, desired == "enabled")
    if not rollback:
        write(marker, desired)


def active_turns():
    if (STATE / "desk.sqlite").exists():
        with sqlite3.connect(
            (STATE / "desk.sqlite").as_uri() + "?mode=ro", uri=True
        ) as db:
            return db.execute(
                "SELECT count(*) FROM turns WHERE state='working'"
            ).fetchone()[0]
    return 0


def busy_port(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


def unit_path(path):
    return (
        '"'
        + str(path)
        .replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("%", "%%")
        .replace("$", "$$")
        + '"'
    )


def main():
    with ExitStack() as handles:
        install(handles)


def install(handles):
    if sys.version_info < (3, 11) or not sys.platform.startswith("linux"):
        sys.exit("Hermes Mesh requires Linux and Python 3.11 or newer.")
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--local", action="store_true", help="Use a browser on this host only"
    )
    p.add_argument(
        "--no-service",
        action="store_true",
        help="Run hermes-mesh serve in the foreground yourself",
    )
    p.add_argument("--port", type=int)
    p.add_argument("--hermes")
    p.add_argument("--home", type=Path)
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--rollback", action="store_true")
    mode.add_argument("--with-plugin", action="store_true", help="Register the bundled read-only project tool in the selected Hermes profile")
    args = p.parse_args()
    BASE.mkdir(parents=True, exist_ok=True)
    STATE.mkdir(parents=True, exist_ok=True)
    lock = handles.enter_context((BASE / "install.lock").open("a"))
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    current = BASE / "current"
    previous = BASE / "previous"
    cfgfile = STATE / "config.json"
    old = json.loads(cfgfile.read_text()) if cfgfile.is_file() else {}
    service = not args.no_service
    if service:
        run("systemctl", "--user", "show-environment", stdout=subprocess.DEVNULL)
    running = (
        service
        and subprocess.run(
            ["systemctl", "--user", "is-active", "--quiet", "bot-desk.service"]
        ).returncode
        == 0
    )
    if running and (not current.is_symlink() or active_turns()):
        sys.exit(
            "An existing service or active project task occupies this slot. Retry after it finishes."
        )
    if args.rollback:
        guard = handles.enter_context((STATE / "upgrade.lock").open("a"))
        fcntl.flock(guard, fcntl.LOCK_EX)
        if running and active_turns():
            sys.exit("A host task is running. Retry after it finishes.")
        if not previous.is_symlink() or not current.is_symlink():
            sys.exit("No previous installation is available.")
        if not running and old and busy_port(old["port"]):
            sys.exit("Stop the foreground host before rolling back.")
        prior = current.resolve()
        with ExitStack() as undo:
            if running:
                undo.callback(run, "systemctl", "--user", "restart", "bot-desk.service")
            restore = previous.resolve()
            switch_release(undo, restore, old["hermes"], Path(old["home"]), False, rollback=True)
            # Older hosts used their own doctor command and may predate runtime_doctor.
            if (restore / "companion.py").is_file():
                verify_runtime(restore, old["hermes"], Path(old["home"]))
            if running:
                run("systemctl", "--user", "restart", "bot-desk.service")
            undo.pop_all()
        link("previous", prior)
        print("Previous version restored.")
        return
    port = args.port or old.get("port", 8748)
    if not 1024 <= port <= 65535:
        sys.exit("Choose a port from 1024 through 65535.")
    if busy_port(port) and not (running and port == old.get("port")):
        sys.exit("This port is occupied. Choose another with --port.")
    home = (
        (
            args.home
            or Path(
                os.environ.get("HERMES_HOME", old.get("home", Path.home() / ".hermes"))
            )
        )
        .expanduser()
        .resolve()
    )
    binary = shutil.which(args.hermes or old.get("hermes", "hermes"))
    if not binary or not home.is_dir():
        sys.exit("Install and authenticate Hermes, or supply --home and --hermes.")
    local = args.local or old.get("origin", "").startswith("http://127.0.0.1:")
    origin = f"http://127.0.0.1:{port}"
    add_route = False
    if not local:
        ts_bin = shutil.which("tailscale")
        peer = None
        if ts_bin:
            try:
                peer = json.loads(subprocess.check_output([ts_bin, "status", "--json"], stderr=subprocess.DEVNULL))
            except Exception:
                peer = None
        host = (peer or {}).get("Self", {}).get("DNSName", "").rstrip(".").lower()
        if not peer or peer.get("BackendState") != "Running" or not re.fullmatch(
            r"[a-z0-9.-]+\.ts\.net", host
        ):
            print(f"Tailscale not connected — binding safely to {origin} (install Tailscale later for private HTTPS).", file=sys.stderr)
            local = True
    if not local:
        origin = f"https://{host}:{port}"
        routes = (
            json.loads(
                subprocess.check_output(["tailscale", "serve", "status", "--json"])
            )
            or {}
        )
        authority = f"{host}:{port}"
        if (routes.get("AllowFunnel") or {}).get(authority):
            sys.exit("This port has public Funnel access. Choose another private port.")
        routes_web = routes.get("Web") or {}
        if str(port) in (routes.get("TCP") or {}) or authority in routes_web:
            proxy = (
                routes_web.get(authority, {})
                .get("Handlers", {})
                .get("/", {})
                .get("Proxy")
            )
            if (
                not old
                or old.get("origin") != origin
                or proxy != f"http://127.0.0.1:{port}"
            ):
                sys.exit(
                    "This Tailscale Serve port is already assigned. Choose another --port."
                )
        else:
            add_route = True
    if old and (old["home"] != str(home) or old["origin"] != origin):
        sys.exit(
            "This installation already belongs to a different Hermes home or address. Use separate install and state directories."
        )
    if UNIT.exists() and service and not any(
        marker in UNIT.read_text() for marker in ("Hermes Mesh public beta", "Fermi’s Mesh public beta", "Bot Desk public beta")
    ):
        sys.exit("An unrelated bot-desk.service already exists.")
    launcher = BIN / "hermes-mesh"
    if launcher.exists() and "Hermes Mesh public beta" not in launcher.read_text(
        errors="replace"
    ):
        sys.exit(
            "Another hermes-mesh executable already exists in the install bin directory."
        )
    releases = BASE / "releases"
    releases.mkdir(exist_ok=True)
    target = Path(tempfile.mkdtemp(prefix=VERSION + "-", dir=releases))
    try:
        for f in (
            "desk.py",
            "companion.py",
            "extensions.py",
            "studio.py",
            "receipts.py",
            "routines.py",
            "voice_worker.py",
            "bridge.py",
            "desk_io.py",
            "meshchief_browser.py",
            "meshchief_mcp.py",
            "reply_media.py",
            "requirements.txt",
        ):
            shutil.copy2(SRC / f, target / f)
        shutil.copytree(SRC / "web", target / "web")
        shutil.copytree(SRC / "plugins", target / "plugins")
        if (SRC / "starter_extensions").is_dir():
            shutil.copytree(SRC / "starter_extensions", target / "starter_extensions")
        write(target / "plugins" / NAME / "mesh-host-state", str(STATE))
        import importlib.util

        if importlib.util.find_spec("ensurepip"):
            run(sys.executable, "-m", "venv", target / "venv")
            installer = [target / "venv/bin/python", "-m", "pip"]
        elif importlib.util.find_spec("pip"):
            run(sys.executable, "-m", "venv", "--without-pip", target / "venv")
            installer = [
                sys.executable,
                "-m",
                "pip",
                "--python",
                target / "venv/bin/python",
            ]
        else:
            sys.exit("Install Python venv support or pip 22.3+ for this interpreter.")
        run(
            *installer,
            "install",
            "--disable-pip-version-check",
            "-r",
            target / "requirements.txt",
        )
        verify_runtime(target, binary, home)
        run(target / "venv/bin/python", target / "desk.py", "version")
    except BaseException:
        shutil.rmtree(target)
        raise
    prior = current.resolve() if current.is_symlink() else None
    guard = handles.enter_context((STATE / "upgrade.lock").open("a"))
    fcntl.flock(guard, fcntl.LOCK_EX)
    if running and active_turns():
        sys.exit("A task started during installation. Retry when it finishes.")
    shell = (
        "#!/bin/sh\n# Hermes Mesh public beta\nexport BOT_DESK_STATE="
        + shlex.quote(str(STATE))
        + "\nexec "
        + shlex.quote(str(current / "venv/bin/python"))
        + " "
        + shlex.quote(str(current / "desk.py"))
        + ' "$@"\n'
    )
    with ExitStack() as undo:
        undo.callback(shutil.rmtree, target)
        if service:
            if running:
                undo.callback(run, "systemctl", "--user", "restart", "bot-desk.service")
            undo.callback(run, "systemctl", "--user", "daemon-reload")
            save_for_undo(undo, UNIT)
        save_for_undo(undo, launcher)
        save_for_undo(undo, cfgfile)
        write(launcher, shell, 0o700)
        write(cfgfile, json.dumps({**old, "origin": origin, "port": port, "home": str(home), "hermes": binary}))
        switch_release(undo, target, binary, home, args.with_plugin)
        if args.with_plugin:
            verify_runtime(target, binary, home)
        if service:
            write(
                UNIT,
                "[Unit]\nDescription=Hermes Mesh public beta\nAfter=network.target\n[Service]\nExecStart="
                + unit_path(launcher)
                + " serve\nRestart=on-failure\nUMask=0077\n[Install]\nWantedBy=default.target\n",
            )
            run("systemctl", "--user", "daemon-reload")
            enabled = subprocess.run(["systemctl", "--user", "is-enabled", "--quiet", "bot-desk.service"]).returncode == 0
            run("systemctl", "--user", "enable", "bot-desk.service")
            if not enabled:
                undo.callback(run, "systemctl", "--user", "disable", "bot-desk.service")
            if not running:
                undo.callback(run, "systemctl", "--user", "stop", "bot-desk.service")
            run("systemctl", "--user", "restart", "bot-desk.service")
        if add_route:
            run("tailscale", "serve", "--bg", "--https=" + str(port), f"http://127.0.0.1:{port}")
        undo.pop_all()
    if prior:
        link("previous", prior)
    run(launcher, "capabilities")
    if args.with_plugin:
        print("Open a new Hermes session and ask it to list your Mesh projects.")
    print("Hermes Mesh address", origin)
    if not service:
        print("Start the host with", str(launcher), "serve")
    print("Generate a pairing code with", str(launcher), "pair")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as exc:
        sys.exit(str(exc))

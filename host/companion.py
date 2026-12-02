"""Register the bundled read-only tool with the selected Hermes profile."""
import json
import os
from pathlib import Path
import subprocess

NAME = "hermes-mesh"


def plugins(binary, home, *args):
    command = [str(binary), "plugins", *map(str, args)]
    try:
        result = subprocess.run(command, env={**os.environ, "HERMES_HOME": str(home)},
                                text=True, capture_output=True, stdin=subprocess.DEVNULL, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError("Hermes could not finish its plugin command in the selected profile.") from exc
    if result.returncode:
        raise RuntimeError(f"Hermes plugins {args[0]} failed. Run it in the selected profile for diagnostics.")
    return result.stdout


def selection(binary, home):
    rows = json.loads(plugins(binary, home, "list", "--user", "--json"))
    if not isinstance(rows, list):
        raise ValueError("Unexpected Hermes plugin list")
    return next((row["status"] for row in rows if row.get("name") == NAME), "absent")


def check_plugin(binary, home, path):
    for subcommand, flags in (("doctor", ["--ci"]), ("list", ["--user", "--json"]),
                              ("enable", ["--no-allow-tool-override"])):
        usage = plugins(binary, home, subcommand, "--help")
        if any(flag not in usage for flag in flags):
            raise RuntimeError("This Hermes CLI lacks the native plugin controls required by --with-plugin. "
                               "Update Hermes or install the host without that option.")
    plugins(binary, home, "doctor", path, "--ci")


def capability_report(binary, home):
    from meshchief_browser import MeshChief

    print("Mesh host: project chat, task board, saved results, queued messages and phone pairing.")
    try:
        status = selection(binary, home)
    except (ValueError, RuntimeError, KeyError, TypeError):
        status = "could not verify native plugin support in this profile"
    print("Hermes project recall tool:", status)
    browser = "endpoint configured; test takeover in a project" if MeshChief(home).url else "add a paired MeshChief HTTP MCP endpoint to enable"
    print("MeshChief browser:", browser)
    print("Android notifications: optional periodic checks over the paired connection. Configure phone alerts in Connection.")
    print("Other computers, private build workers, project catalogs and scheduled jobs: bring your own integrations.")

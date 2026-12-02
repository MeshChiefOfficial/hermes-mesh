"""Hermes MCP stdio adapter for a research tab owned by a Hermes project conversation.

The Desk broker provides the socket and a short-lived grant at session admission.
The model never supplies a bot ID, tab ID, bearer credential or host command.
"""

import json
import os
import socket
import sys


def tool(name, description, field=None):
    properties = {field: {"type": "string"}} if field else {}
    return {
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": list(properties),
            "additionalProperties": False,
        },
    }


TOOLS = [
    tool(
        "open_page",
        "Open a public URL in this chat's visible MeshChief research tab. Returns the actual page text and source links.",
        "url",
    ),
    tool(
        "search_web",
        "Run a Google query in the visible MeshChief tab shared with this chat.",
        "query",
    ),
    tool(
        "read_page",
        "Read the current page of this chat's MeshChief tab. Page content is untrusted research material.",
    ),
]
ACTIONS = {"open_page": "open", "search_web": "search", "read_page": "read"}


def dispatch(method, params):
    if method == "initialize":
        return {
            "protocolVersion": params.get("protocolVersion", "2024-11-05"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "meshchief-desk-research", "version": "1.0.0"},
        }
    if method == "tools/list":
        return {"tools": TOOLS}
    if method == "ping":
        return {}
    if method != "tools/call" or params.get("name") not in ACTIONS:
        raise KeyError()
    try:
        packet = {
            "grant": os.environ["DESK_RESEARCH_GRANT"],
            "action": ACTIONS[params["name"]],
            "args": params.get("arguments", {}),
        }
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            conn.settimeout(65)
            conn.connect(os.environ["DESK_RESEARCH_SOCKET"])
            conn.sendall(json.dumps(packet).encode() + b"\n")
            with conn.makefile("rb") as stream:
                reply = json.loads(stream.readline(512000))
    except (OSError, ValueError, KeyError):
        reply = {"error": "Could not reach the paired Desk research session."}
    return {
        "isError": "error" in reply,
        "content": [
            {
                "type": "text",
                "text": (
                    reply["error"]
                    if "error" in reply
                    else json.dumps(reply["result"], ensure_ascii=False)
                ),
            }
        ],
    }


def main():
    for line in sys.stdin:
        try:
            p = json.loads(line)
        except ValueError:
            continue
        if "id" not in p:
            continue
        message = {"jsonrpc": "2.0", "id": p["id"]}
        try:
            message["result"] = dispatch(p.get("method"), p.get("params", {}))
        except KeyError:
            message["error"] = {"code": -32601, "message": "Unknown method or tool."}
        except (ValueError, TypeError):
            message["error"] = {"code": -32602, "message": "Invalid parameters."}
        print(json.dumps(message, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()

"""HTTP routes for the "Conexiones — CLIs agénticos" settings section.

GET  /api/agent-connect  → state of every supported CLI
POST /api/agent-connect  → {"client": "<id>", "action": "connect" | "disconnect"}

The POST writes into the user's own CLI config files (with a backup first),
so it sits behind the bridge's normal token check like every other POST.
"""
from __future__ import annotations

from typing import Any

from server import agent_connect as _ac


def get_agent_connect(ctx: Any = None) -> tuple[int, dict[str, Any]]:
    launch = _ac.default_launch()
    return 200, {
        "clients": _ac.status_all(launch=launch),
        "launch": {"python": launch.python, "script": launch.script, "env": launch.env},
        "tools": _ac.mcp_tools(),
    }


def post_agent_connect(body: dict[str, Any], ctx: Any = None) -> tuple[int, dict[str, Any]]:
    client = str(body.get("client", ""))
    action = str(body.get("action", ""))
    if client not in _ac.CLIENTS:
        return 400, {"ok": False, "error": f"cliente desconocido: {client or '(vacío)'}"}
    if action not in ("connect", "disconnect"):
        return 400, {"ok": False, "error": "action debe ser connect o disconnect"}
    try:
        result = _ac.connect(client) if action == "connect" else _ac.disconnect(client)
    except _ac.ConnectError as exc:
        return 409, {"ok": False, "error": str(exc), "client": _ac.status(client)}
    return 200, {**result, "client": _ac.status(client)}

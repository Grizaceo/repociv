"""Parameterised / prefix GET routes of the bridge (/harnesses/{id}, /api/wonders/{id}, /tasks/..., /api/roster/asset/..., /api/files/...). Exact-match routes live in server/routes/registry.py."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from urllib.parse import unquote

from server.routes.core import (
    get_harness_by_id,
    get_harness_profiles,
    get_mission_tree,
    get_profile_harness_options,
    get_profile_identity,
    get_roster,
    get_roster_asset,
)
from server.routes.external_agents import (
    get_external_agent_chat,
    get_external_agent_resume,
    get_herdr_launch,
)
from server.routes.foreign import get_repo_file_tree, get_report_by_id
from server.routes.graph import get_wonder_by_id, get_wonder_health
from server.routes.graph_relations import get_graph_relations_evidence
from server.routes.tasks import get_task_by_key
from server.routes.wonder_ops import get_wonder_launch_status

if TYPE_CHECKING:
    from server.bridge_handler import BridgeHandler


def dispatch_get_prefix(
    h: BridgeHandler, path: str, params: dict[str, str], ctx: dict[str, Any]
) -> bool:
    """Handle the request if the path matches one of these routes.

    Returns True when a response was written, False to let the caller answer 404.
    """
    # ── Prefix-match GET routes ────────────────────────────────────────────
    if path.startswith("/api/herdr/launches/"):
        ctx["command_id"] = path[len("/api/herdr/launches/") :]
        status, body = get_herdr_launch(ctx)
        h._respond(status, body)
        return True

    if path.startswith("/harnesses/"):
        ctx["harness_id"] = path.split("/", 2)[2]
        status, body = get_harness_by_id(ctx)
        h._respond(status, body)
        return True

    # ── External agent chat / resume (Suvadu, on demand) ───────────────────
    for suffix, handler in (
        ("/chat", get_external_agent_chat),
        ("/resume", get_external_agent_resume),
    ):
        if path.startswith("/api/external-agents/") and path.endswith(suffix):
            session_id = unquote(path[len("/api/external-agents/") : -len(suffix)])
            if not _b._EXTERNAL_SESSION_RE.match(session_id):
                h._err_json(400, "invalid session id")
                return True
            ctx["session_id"] = session_id
            status, body = handler(ctx)
            h._respond(status, body)
            return True

    if path.startswith("/api/wonders/") or path.startswith("/wonders/"):
        # Canonical: /api/wonders/{id}[/health|launch-status]; legacy: /wonders/{id}[...]
        prefix = "/api/wonders/" if path.startswith("/api/wonders/") else "/wonders/"
        rest = path[len(prefix) :]
        parts = rest.split("/")
        if len(parts) >= 2 and parts[1] == "health":
            status, body = get_wonder_health({"wonder_id": parts[0]})
            h._respond(status, body)
            return True
        if len(parts) >= 2 and parts[1] == "launch-status":
            status, body = get_wonder_launch_status({"wonder_id": parts[0]})
            h._respond(status, body)
            return True
        if parts[0]:
            status, body = get_wonder_by_id({"wonder_id": parts[0]})
            h._respond(status, body)
            return True

    if path.startswith("/tasks/"):
        parts = path.split("/")[2:]
        if len(parts) >= 3 and parts[2] == "circuit-status":
            ctx["repo"], ctx["issue_id"], ctx["circuit"] = parts[0], parts[1], True
        elif len(parts) >= 2:
            ctx["repo"], ctx["issue_id"], ctx["circuit"] = parts[0], parts[1], False
        else:
            h._err_json(404, "invalid task path")
            return True
        status, body = get_task_by_key(ctx)
        h._respond(status, body)
        return True

    # ── Mission tree (subagent swarm log) ────────────────────────────────
    if path.startswith("/missions/") and path.endswith("/tree"):
        mission_id = path[len("/missions/") : path.rfind("/tree")]
        if mission_id:
            ctx["mission_id"] = mission_id
            status, body = get_mission_tree(ctx)
            h._respond(status, body)
            return True

    # ── Foreign relations report by ID ─────────────────────────────────────
    if path.startswith("/api/foreign/reports/"):
        parts = path.split("/")
        if len(parts) >= 5:
            report_id = parts[4]
            status, body = get_report_by_id({"report_id": report_id})
            h._respond(status, body)
            return True

    # ── Graph relations evidence / refresh ──────────────────────────────────
    if path == "/api/graph-relations/evidence":
        status, body = get_graph_relations_evidence(ctx)
        h._respond(status, body)
        return True
    if path.startswith("/api/graph-relations/"):
        parts = path.split("/")
        if len(parts) >= 5 and parts[4] == "evidence":
            ctx["from_id"] = parts[5] if len(parts) > 5 else ""
            ctx["to_id"] = params.get("toId", "")
            status, body = get_graph_relations_evidence(ctx)
            h._respond(status, body)
            return True

    # ── Profile identity / harness-options ──────────────────────────────────
    if path == "/api/harness-profiles":
        status, body = get_harness_profiles(ctx)
        h._respond(status, body)
        return True
    # ── Bot Mode roster (read-only; ➕ Bot spawner + grid avatars) ──
    if path == "/api/roster":
        status, body = get_roster(ctx)
        h._respond(status, body)
        return True
    if path.startswith("/api/roster/asset/"):
        asset = path[len("/api/roster/asset/") :]
        ctx["asset"] = asset
        status, payload = get_roster_asset(ctx)
        if status == 200 and isinstance(payload, (bytes, bytearray)):
            h.send_response(200)
            ctype = "image/png"
            if asset.endswith(".webp"):
                ctype = "image/webp"
            h.send_header("Content-Type", ctype)
            h._cors()
            h.send_header("Content-Length", str(len(payload)))
            h.end_headers()
            h.wfile.write(bytes(payload))
            return True
        h._respond(status, payload if isinstance(payload, dict) else {"error": "not found"})
        return True
    if path.startswith("/api/profiles/"):
        parts = path.split("/")  # ['', 'api', 'profiles', '<name>', '<sub>']
        if len(parts) >= 5 and parts[4] == "identity":
            ctx["params"] = {"name": parts[3]}
            status, body = get_profile_identity(ctx)
            h._respond(status, body)
            return True
        if len(parts) >= 5 and parts[4] == "harness-options":
            ctx["params"] = {"name": parts[3]}
            status, body = get_profile_harness_options(ctx)
            h._respond(status, body)
            return True

    # ── File tree API for local view ──────────────────────────────────────────
    if path.startswith("/api/files/"):
        repo_id = path[len("/api/files/") :].split("/")[0]
        if repo_id:
            ctx["path"] = h.path  # full path for extraction
            ctx["repo_path"] = ""  # will be resolved from repo_id
            status, body = get_repo_file_tree(ctx)
            h._respond(status, body)
            return True
    return False


# Imported last on purpose (see bridge_handler.py): server.bridge imports this
# module while it loads; bridge names are looked up through `_b` at call time.
from server import bridge as _b  # noqa: E402

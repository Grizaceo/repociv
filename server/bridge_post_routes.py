"""Parameterised POST routes of the bridge (wonders, own sessions, external agents, cancels, approvals, harness recovery) and the legacy root POST (unit_command, quest_add, fatigue, rest areas). Exact-match routes live in server/routes/registry.py."""

from __future__ import annotations

import uuid
from typing import TYPE_CHECKING, Any
from urllib.parse import unquote

from server import approval_store as _approval_store
from server import harness_registry as _hr
from server import recovery as _recovery
from server import task_orchestrator as _to
from server.command_schema import CommandValidationError, validate_command
from server.routes.core import post_profile_identity
from server.routes.external_agents import (
    post_external_agent_chat,
    post_external_agent_reply,
    post_own_session_close,
)
from server.routes.wonder_ops import (
    post_wonder_disconnect,
    post_wonder_launch,
    post_wonder_stop,
)

if TYPE_CHECKING:
    from server.bridge_handler import BridgeHandler


def dispatch_post_prefix(h: BridgeHandler, path: str, body: dict[str, Any]) -> bool:
    """Handle the request if the path matches one of these routes.

    Returns True when a response was written, False to let the caller answer 404.
    """
    # ── Profile identity write ────────────────────────────────────────────
    if path.startswith("/api/profiles/") and path.endswith("/identity"):
        parts = path.split("/")  # ['', 'api', 'profiles', '<name>', 'identity']
        if len(parts) >= 5:
            pctx = {"params": {"name": parts[3]}}
            status, resp = post_profile_identity(body, pctx)
            h._respond(status, resp)
            return True

    # ─── Wonder auto-start (F2) ─────────────────────────────────────────────
    if path.startswith("/api/wonders/") or path.startswith("/wonders/"):
        prefix = "/api/wonders/" if path.startswith("/api/wonders/") else "/wonders/"
        rest = path[len(prefix) :]
        parts = rest.split("/")
        if len(parts) >= 2 and parts[1] == "launch":
            status, resp = post_wonder_launch(body, {"wonder_id": parts[0]})
            h._respond(status, resp)
            return True
        if len(parts) >= 2 and parts[1] == "stop":
            status, resp = post_wonder_stop(body, {"wonder_id": parts[0]})
            h._respond(status, resp)
            return True
        if len(parts) >= 2 and parts[1] == "disconnect":
            status, resp = post_wonder_disconnect(body, {"wonder_id": parts[0]})
            h._respond(status, resp)
            return True

    # ── Own session close (explicit retire of an own-session unit) ────────
    if path.startswith("/api/own-sessions/") and path.endswith("/close"):
        unit_id = unquote(path[len("/api/own-sessions/") : -len("/close")])
        status, resp = post_own_session_close(body, {"params": {"unit": unit_id}})
        h._respond(status, resp)
        return True

    # ── External live chat (transport selected from server-side snapshot) ──
    if path.startswith("/api/external-agents/") and path.endswith("/chat"):
        session_id = unquote(path[len("/api/external-agents/") : -len("/chat")])
        if not _b._EXTERNAL_SESSION_RE.match(session_id):
            h._err_json(400, "invalid session id")
            return True
        status, resp = post_external_agent_chat(body, {"session_id": session_id})
        h._respond(status, resp)
        return True

    # ── External agent reply (one turn over a foreign session) ─────────────
    if path.startswith("/api/external-agents/") and path.endswith("/reply"):
        session_id = unquote(path[len("/api/external-agents/") : -len("/reply")])
        if not _b._EXTERNAL_SESSION_RE.match(session_id):
            h._err_json(400, "invalid session id")
            return True
        status, resp = post_external_agent_reply(body, {"session_id": session_id})
        h._respond(status, resp)
        return True

    # ── Prefix-match POST routes ───────────────────────────────────────────
    if path.startswith("/commands/") and path.endswith("/cancel"):
        cmd_id = path.split("/")[2]
        removed = _b._sched.cancel(cmd_id)
        # Also check approval queue
        if not removed:
            removed = _b._pop_approval(cmd_id) is not None
            if removed:
                _b._es.record_rejected(cmd_id, "cancelled by user")
        # Cascade (M1): a cancelled unit_command IS a mission (agent_runner
        # uses command_id as mission_id), so its waiting_approval children
        # must be cascade-rejected instead of left orphaned.
        cascade = _approval_store.cancel_mission(cmd_id)
        for child in cascade:
            _b._es.record_rejected(child["id"], "parent mission cancelled")
        cancelled = removed or bool(cascade)
        _b.send_to_repociv(
            {
                "type": "log",
                "msg": f"Comando cancelado: {cmd_id}"
                if removed
                else f"Aprobaciones de misión canceladas: {cmd_id}"
                if cascade
                else f"Comando no encontrado: {cmd_id}",
                "level": "warn" if cancelled else "info",
            }
        )
        if cascade:
            _b.send_to_repociv(
                {
                    "type": "log",
                    "msg": f"{len(cascade)} aprobación(es) huerfana(s) "
                    f"rechazada(s) por cancel de mision",
                    "level": "warn",
                }
            )
        h._json({"ok": cancelled, "commandId": cmd_id, "cascade": len(cascade)})
        return True

    if path.startswith("/tasks/") and path.endswith("/cancel"):
        # URL pattern: /tasks/<encoded_key>/cancel where key = "repo::ISSUE-id"
        # We support both /tasks/repo::ISSUE-1/cancel and /tasks/repo/ISSUE-1/cancel
        inner = path[len("/tasks/") : path.rfind("/cancel")]
        if "::" in inner:
            parts = inner.split("::", 1)
            task_repo, task_issue = parts[0], parts[1]
        else:
            # fallback: /tasks/<repo>/<issueId>/cancel (3 path segments)
            segments = [s for s in inner.split("/") if s]
            if len(segments) >= 2:
                task_repo, task_issue = segments[0], segments[1]
            else:
                h._err_json(400, "invalid task key")
                return True
        cancelled = _to.cancel_task(task_repo, task_issue)
        h._json({"ok": cancelled, "key": f"{task_repo}::{task_issue}"})
        return True

    # ─── Approval endpoints ───────────────────────────────────────────────
    if path.startswith("/approvals/") and path.endswith("/approve"):
        cmd_id = path.split("/")[2]
        h._json(_approval_store.resolve_approval(cmd_id, approved=True))
        return True

    if path.startswith("/approvals/") and path.endswith("/reject"):
        cmd_id = path.split("/")[2]
        h._json(
            _approval_store.resolve_approval(cmd_id, approved=False, reject_reason="user rejected")
        )
        return True

    # ─── Legacy root POST (unit_command / quest_add / fatigue) ───────────
    t = body.get("type")

    if t == "unit_command":
        cmd_data = {
            "type": "unit_command",
            "target": body.get("city", "main"),
            "payload": {
                "unit": body.get("unit", "MAIN"),
                "city": body.get("city", "main"),
                "mission": body.get("mission", ""),
                "agentType": body.get("agentType", "hero"),
                # 3-layer config from chat UI
                "harness": body.get("harness", ""),
                "provider": body.get("provider", ""),
                "model": body.get("model", ""),
            },
            "created_by": "user",
        }
        try:
            cmd = validate_command(cmd_data)
            _b._handle_command(cmd)
        except CommandValidationError as e:
            h._json({"ok": False, "error": str(e)})
            return True
        h._json({"ok": True})
        return True

    if t == "tile_inspected":
        city_name = body.get("cityName", "")
        _b.send_to_repociv({"type": "log", "msg": f"Inspeccionando: {city_name}", "level": "info"})
        h._json({"ok": True})
        return True

    if t == "quest_add":
        cmd_data = {
            "type": "quest_add",
            "target": body.get("title", "Sin título"),
            "payload": {
                "title": body.get("title", "Sin título"),
                "description": body.get("description", ""),
            },
            "created_by": "user",
        }
        try:
            cmd = validate_command(cmd_data)
            _b._handle_command(cmd)
        except CommandValidationError as e:
            h._json({"ok": False, "error": str(e)})
            return True
        h._json({"ok": True})
        return True

    # ─── Fatigue commands (Phase 9) ───────────────────────────────────────
    if t == "unit_fatigue_delta":
        unit_id = body.get("unit", "")
        delta = int(body.get("delta", 0))
        entry = _b.update_unit_fatigue(unit_id, delta=delta)
        _b.send_to_repociv(
            {
                "type": "unit_fatigue_update",
                "unit": unit_id,
                "fatigue": entry["fatigue"],
                "maxFatigue": 100,
                "atRest": entry["isResting"],
                "restAreaId": entry["restAreaId"],
            }
        )
        h._json({"ok": True})
        return True

    if t == "discover_rest_area":
        ra_id = body.get("restAreaId", f"ra-{uuid.uuid4().hex[:6]}")
        area = _b.discover_rest_area(
            ra_id, body.get("roomId", ""), tuple(body.get("coord", [0, 0]))
        )
        _b.send_to_repociv({"type": "rest_area_discovered", "restArea": area})
        h._json({"ok": True})
        return True

    # ─── Recovery command ─────────────────────────────────────────────────────
    # POST /harnesses/<id>/recovery-command
    if path.startswith("/harnesses/") and path.endswith("/recovery-command"):
        parts = path.split("/")
        if len(parts) >= 3:
            harness_id = parts[2]
            harness = _hr.get_harness(harness_id)
            if harness is None:
                h._err_json(404, f"Harness '{harness_id}' not found")
                return True
            reason = body.get("reason", "unknown")
            failure_context = {
                "reason": reason,
                "command_type": body.get("command_type", ""),
                "target": body.get("target", ""),
                "details": body.get("details", ""),
            }
            plan = _recovery.build_recovery_plan(harness, failure_context)
            # Emit audit event
            _b._es.record_event(
                "HarnessRecoveryRequested",
                {
                    "harness_id": harness_id,
                    "reason": reason,
                    "mode": plan.get("mode", ""),
                },
            )
            h._json(plan)
            return True

    if t == "enter_rest_area":
        unit_id = body.get("unit", "")
        ra_id = body.get("restAreaId", "")
        ok = _b.enter_rest_area(unit_id, ra_id)
        if ok:
            _b.send_to_repociv({"type": "rest_area_entered", "unit": unit_id, "restAreaId": ra_id})
        else:
            _b.send_to_repociv(
                {"type": "log", "msg": f"Rest area {ra_id} llena o no existe", "level": "warn"}
            )
        h._json({"ok": ok})
        return True

    if t == "exit_rest_area":
        unit_id = body.get("unit", "")
        _b.exit_rest_area(unit_id)
        _b.send_to_repociv({"type": "rest_area_exited", "unit": unit_id, "restAreaId": ""})
        h._json({"ok": True})
        return True
    return False


# Imported last on purpose (see bridge_handler.py): server.bridge imports this
# module while it loads; bridge names are looked up through `_b` at call time.
from server import bridge as _b  # noqa: E402

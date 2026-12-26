"""POST handlers for commands, pending work, directives, session reset and model overrides. Split out of routes/core."""

from __future__ import annotations

from typing import Any

RouteContext = dict[str, Any]


def post_directives_record(body: dict[str, Any], ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import _ds

    command_id = str(body.get("commandId", ""))
    gesture = str(body.get("gesture", ""))
    agent_id = str(body.get("agentId", "MAIN"))
    cmd_type = str(body.get("cmdType", ""))
    target = str(body.get("target", ""))
    extra_ctx: dict[str, Any] = {}
    for k in ("repoType", "testStatus", "lastCmdType"):
        if body.get(k):
            extra_ctx[k] = str(body[k])
    if body.get("gameTick") is not None:
        extra_ctx["gameTick"] = int(body["gameTick"])
    if command_id and gesture and cmd_type:
        _ds.record_gesture(
            command_id, gesture, agent_id, cmd_type, target, extra_ctx if extra_ctx else None
        )
    return 200, {"ok": True}


def _validate_command_target(cmd: Any) -> str | None:
    if cmd.type != "execute_agent":
        return None
    from server import agent_runner as _runner
    from server import repo_roots_state as _rrs

    payload = cmd.payload
    harness = str(payload.get("harness") or "").strip().lower()
    city = str(payload.get("city") or cmd.target).strip()
    has_requested_city = bool(str(payload.get("city") or "").strip())
    raw_repo = str(payload.get("repoPath") or "").strip()
    if not raw_repo:
        selected = _rrs.resolve_selected_repo(city)
        if selected is not None:
            # The browser supplies only a city id. Keep the canonical filesystem
            # path server-side after validating it against the selected roots.
            payload["repoPath"] = selected
        elif has_requested_city:
            return "city must reference a selected RepoCiv repository"
        # Chat/hermes path: legacy callers without a requested city may talk
        # without a registered repoPath. CLI harnesses still require one.
        elif harness in {"", "auto", "hermes"}:
            return None
        else:
            return "execute_agent requires repoPath for non-MAIN or CLI harnesses"
    else:
        selected = _rrs.resolve_selected_repo(city, raw_repo)
        if selected is None:
            return "repoPath must reference a selected RepoCiv repository"
        payload["repoPath"] = selected
    file_path = str(payload.get("filePath") or "").strip()
    if file_path:
        try:
            _runner.resolve_absolute_file_path(selected, file_path)
        except ValueError as exc:
            return str(exc)
    return None


def post_commands(body: dict[str, Any], ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import _handle_command, _agent_rate_limiter, _endpoint_rate_limiter
    from server.command_schema import validate_command, CommandValidationError

    try:
        cmd = validate_command(body)
    except CommandValidationError as e:
        return 400, {"error": str(e)}
    target_error = _validate_command_target(cmd)
    if target_error:
        return 403, {"error": target_error}
    # Fase 1 / audit 1.2: per-endpoint cap (10/min). Defense in depth on
    # top of the per-IP limit in do_POST — stops bursts of agent spawns
    # from any number of callers.
    if not _endpoint_rate_limiter.check_and_consume("post_commands"):
        return 429, {"error": "rate_limit", "endpoint": "post_commands"}
    agent_type = str(cmd.payload.get("unit") or body.get("agentType") or "MAIN")
    if not _agent_rate_limiter.check_and_consume(agent_type):
        return 429, {"error": "rate_limit", "agent": agent_type}
    result = _handle_command(cmd)
    return 200, result


def post_pending_add(body: dict[str, Any], ctx: "RouteContext") -> tuple[int, Any]:
    from server.pending_local import add_local_task

    title = str(body.get("title", "")).strip()
    priority = str(body.get("priority", "MEDIA")).upper()
    detail = str(body.get("detail", "")).strip()
    if priority not in ("ALTA", "MEDIA", "BAJA"):
        priority = "MEDIA"
    if not title:
        return 400, {"error": "title is required"}
    new_id = add_local_task(title, priority, detail)
    if new_id is None:
        return 409, {"error": "write error"}
    return 200, {"ok": True, "id": new_id, "title": title, "priority": priority, "source": "local"}


def post_pending_resolve(body: dict[str, Any], ctx: "RouteContext") -> tuple[int, Any]:
    from server.pending_local import is_local_id, resolve_local_task
    from server.pending_tracker import resolve_pending_task

    item_id = str(body.get("id", "")).strip()
    if not item_id:
        return 400, {"error": "id is required"}
    ok = resolve_local_task(item_id) if is_local_id(item_id) else resolve_pending_task(item_id)
    if not ok:
        return 404, {"error": "item not found"}
    return 200, {"ok": True, "id": item_id}


def post_pending_edit(body: dict[str, Any], ctx: "RouteContext") -> tuple[int, Any]:
    from server.pending_local import is_local_id, edit_local_task
    from server.pending_tracker import edit_pending_task

    item_id = str(body.get("id", "")).strip()
    title = body.get("title")
    priority = body.get("priority")
    detail = body.get("detail")
    if not item_id:
        return 400, {"error": "id is required"}
    if is_local_id(item_id):
        ok = edit_local_task(
            item_id,
            title=str(title).strip() if title else None,
            priority=str(priority).upper().strip() if priority else None,
            detail=str(detail) if detail else None,
        )
    else:
        ok = edit_pending_task(
            item_id,
            title=str(title).strip() if title else None,
            priority=str(priority).upper().strip() if priority else None,
            detail=str(detail) if detail else None,
        )
    if not ok:
        return 404, {"error": "item not found"}
    return 200, {"ok": True, "id": item_id}


def post_pending_delete(body: dict[str, Any], ctx: "RouteContext") -> tuple[int, Any]:
    from server.pending_local import is_local_id, delete_local_task
    from server.pending_tracker import delete_pending_task

    item_id = str(body.get("id", "")).strip()
    if not item_id:
        return 400, {"error": "id is required"}
    ok = delete_local_task(item_id) if is_local_id(item_id) else delete_pending_task(item_id)
    if not ok:
        return 404, {"error": "item not found"}
    return 200, {"ok": True, "id": item_id}


def post_pending_state(body: dict[str, Any], ctx: "RouteContext") -> tuple[int, Any]:
    from server.pending_local import is_local_id, change_local_state
    from server.pending_tracker import change_pending_state

    item_id = str(body.get("id", "")).strip()
    new_state = str(body.get("state", "")).strip()
    if not item_id or not new_state:
        return 400, {"error": "id and state are required"}
    ok = (
        change_local_state(item_id, new_state)
        if is_local_id(item_id)
        else change_pending_state(item_id, new_state)
    )
    if not ok:
        return 404, {"error": "item not found or invalid state"}
    return 200, {"ok": True, "id": item_id, "state": new_state}


def _validate_unit_id(raw: Any) -> str | None:
    """Return sanitized unit_id (uppercase, alphanumeric + dash/underscore, 1–32 chars)
    or None if the value is invalid. Guards against path-traversal attacks.

    When the input is empty, defaults to "MAIN" — the user's first unit slot,
    which is configured during onboarding (harness selection).
    """
    import re

    uid = str(raw or "").strip().upper()
    if not uid:
        return "MAIN"
    if re.fullmatch(r"[A-Z0-9_-]{1,32}", uid):
        return uid
    return None


def post_session_reset(body: dict[str, Any], _ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /session/reset — delete session files and return a new session nonce.

    Body: { "unit": "<unit_id>" }
    Response: { "ok": True, "newSessionId": "repociv-<unit_id>-<timestamp>" }
    """
    from server import sessions as _sessions

    unit_id = _validate_unit_id(body.get("unit", "MAIN"))
    if unit_id is None:
        return 400, {
            "error": "Invalid unit_id — must be alphanumeric/dash/underscore, max 32 chars"
        }
    new_sid = _sessions.reset(unit_id)
    return 200, {"ok": True, "newSessionId": new_sid, "unit": unit_id}


def post_model_override(body: dict[str, Any], _ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /model/override — set per-unit provider/model override (in-memory).

    Body: { "unit": "<unit_id>", "provider": "<provider_id>", "model": "<model_id>" }
    Persists until bridge restart or another /model/override call for the same unit.
    Note: override applies to the Hermes harness only; other harnesses use their
    own model-selection logic.
    """
    from server import agent_runner as _ar

    unit_id = _validate_unit_id(body.get("unit", "MAIN"))
    if unit_id is None:
        return 400, {
            "error": "Invalid unit_id — must be alphanumeric/dash/underscore, max 32 chars"
        }
    provider = str(body.get("provider", "")).strip()
    model = str(body.get("model", "")).strip()
    if not provider or not model:
        return 400, {"error": "Both 'provider' and 'model' are required"}
    _ar.set_model_override(unit_id, provider, model)
    return 200, {"ok": True, "unit": unit_id, "provider": provider, "model": model}

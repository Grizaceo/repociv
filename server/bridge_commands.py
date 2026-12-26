"""Command Bus intake for the bridge: policy + approval gate (_handle_command), scheduler dispatch and the executor wiring (_dispatch_command). Shared state is read through server/bridge at call time."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from server import command_executors as _command_executors
from server import directive_store as _ds
from server import policy as _policy
from server import run_state as _run_state
from server import runtime_adapters as _runtime_adapters
from server import sessions as _sessions
from server import task_orchestrator as _to
from server import workspace_issue as _wi
from server.command_schema import Command
from server.context_pack import build_context_pack
from server.pending_tracker import append_pending_task


def _handle_command(cmd: Command) -> dict[str, Any]:
    """Apply policy, attach context pack, dispatch or queue command."""
    cmd, block_reason = _policy.apply_policy(cmd)
    _b._es.record_created(cmd.id, cmd.created_by, asdict(cmd))

    if cmd.status == "rejected":
        reason = block_reason or "blocked by policy"
        _b._es.record_rejected(cmd.id, reason)
        return {"ok": False, "status": "rejected", "commandId": cmd.id, "reason": reason}

    # Attach context pack to payload so the agent starts with context
    agent_id = str(cmd.payload.get("unit", "MAIN"))
    cmd.payload["_context"] = build_context_pack(agent_id, cmd.target, _b._es)

    if cmd.status == "waiting_approval":
        _b._es.record_waiting_approval(cmd.id)
        _b._add_approval(asdict(cmd))
        _b.send_to_repociv(
            {
                "type": "log",
                "msg": f"Aprobación requerida: {cmd.type} → {cmd.target}",
                "level": "warn",
            }
        )
        _b.send_to_repociv(
            {
                "type": "waiting_approval",
                "commandId": cmd.id,
                "commandType": cmd.type,
                "target": cmd.target,
                "risk": cmd.risk,
            }
        )
        return {"ok": True, "status": "waiting_approval", "commandId": cmd.id}

    # auto-safe: enqueue in scheduler (priority-sorted dispatch)
    _b._es.record_queued(cmd.id)
    _b.send_to_repociv(
        {"type": "log", "msg": f"Comando encolado: {cmd.type} → {cmd.target}", "level": "info"}
    )

    _b._sched.enqueue(cmd)
    return {"ok": True, "status": "queued", "commandId": cmd.id}


def _default_mission_for_command(cmd: Command) -> str:
    return _command_executors.default_mission_for_command(cmd)


def _register_issue_run(payload: dict[str, Any], run_id: str) -> None:
    _command_executors.register_issue_run(payload, run_id, _wi.register_run)


def _dispatch_command(cmd: Command) -> None:
    from server import subagent_tracker as _st  # noqa: PLC0415

    _command_executors.dispatch_command(
        cmd,
        run_agent=_b.run_agent,
        send_to_repociv=_b.send_to_repociv,
        append_pending_task=append_pending_task,
        save_mission=_b.save_mission,
        infer_adapter_for_command=lambda command_type, harness_id: (
            _runtime_adapters.infer_adapter_for_command(command_type, harness_id)
        ),
        sessions_patch=_sessions.patch,
        sessions_append_message=_sessions.append_message,
        run_state_save=_run_state.save,
        event_record_output_chunk=_b._es.record_output_chunk,
        event_record_completed=_b._es.record_completed,
        event_record_failed=_b._es.record_failed,
        record_outcome=_ds.record_outcome,
        register_issue_run_fn=_b._register_issue_run,
        task_run=_to.run_task,
        subagent_approve_spawn=_st.approve_spawn,
        subagent_request_dispatch=_st.request_dispatch,
    )


# ─── Scheduler dispatcher registration ───────────────────────────────────────
def _scheduler_dispatch(cmd_dict: dict[str, Any]) -> None:
    """Called by scheduler worker for each dequeued command."""
    from server.command_schema import Command as _Cmd

    cmd = _Cmd(
        id=cmd_dict.get("id", ""),
        type=cmd_dict.get("type", ""),
        target=cmd_dict.get("target", ""),
        payload=cmd_dict.get("payload", {}),
        created_by=cmd_dict.get("created_by", "system"),
        risk=cmd_dict.get("risk", "low"),
        requires_approval=False,
        status="running",
    )
    unit_id = cmd.payload.get("unit", "MAIN")
    _b._sched.heartbeat(unit_id)
    _b._dispatch_command(cmd)
    _b._sched.heartbeat(unit_id)


# Imported last on purpose: server.bridge imports this module while it loads,
# and every bridge name is looked up through `_b` at call time (so tests that
# patch bridge.* and state rebound by init_bridge_state keep working).
from server import bridge as _b  # noqa: E402

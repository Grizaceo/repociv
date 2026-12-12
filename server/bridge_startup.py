"""Bridge startup sequence (main): scheduler wiring, crash recovery, WebSocket and HTTP servers, background scanners, SIGTERM handling. Shared state and config stay in server/bridge.py and are read through it at call time."""

from __future__ import annotations

import signal
import threading
from http.server import ThreadingHTTPServer
from typing import Any

from server import directive_learner as _dl
from server import directive_store as _ds
from server import task_orchestrator as _to
from server import token_ledger as _token_ledger


def main() -> None:
    """Start the bridge: scheduler, recovery, WebSocket + HTTP servers, scanners."""
    _b._sched.set_dispatcher(_b._scheduler_dispatch)

    # Wire fatigue into scheduler priority scoring. Source of truth is token
    # consumption (XCOM: work = tokens, rest = idle time); an explicit manual
    # fatigue value (unit_fatigue_delta) still overrides it.
    def _fatigue_for(unit_id: str) -> int:
        manual = _b.get_unit_fatigue(unit_id).get("fatigue")
        if manual is not None and manual != 100:
            return int(manual)
        return _token_ledger.get_ledger().get_agent_fatigue(unit_id)

    _b._sched.set_fatigue_provider(_fatigue_for)
    _b._sched._init_from_disk()
    # Recover any commands that were running when the bridge last died
    recovered = _b._recover_hung_commands()

    # R12: reconcile orchestrator tasks left in flight BEFORE any replay, so a
    # replayed task_run finds them interrupted instead of re-executing them.
    from server import task_recovery as _task_recovery

    try:
        _recovery_view = _task_recovery.reconcile_on_startup()
        if _recovery_view["tasks"]:
            print(
                f"Bridge: [recovery] {len(_recovery_view['tasks'])} task(s) interrupted by the "
                "last shutdown; manual reconciliation required (no auto-resume)."
            )
    except Exception as exc:
        print(f"Bridge: [recovery] task reconciliation failed ({exc!r}); tasks stay as persisted.")

    # Replay durable approval dispatch intents before starting the worker loop
    from server import dispatch_ledger as _dispatch_ledger

    _dispatch_ledger.recover_intents()
    _b._sched.start_worker()
    _b._seed_initial_heartbeats()

    # Wire P4 step executor → orchestrator (agent dispatch: SCOUT/WORKER/DAVI)
    from server.step_executor import dispatch_plan_step

    _to.set_step_executor(dispatch_plan_step)

    # ─── WebSocket server (Phase 1: bidirectional transport) ───────────
    from server.sse_server import set_ws_broadcast_hook
    from server.websocket_handler import broadcast as ws_broadcast
    from server.websocket_handler import set_command_callback as ws_set_command_callback
    from server.websocket_handler import start_ws_server

    # Wire WS broadcast into SSE fan-out so send_to_repociv() reaches WS clients
    set_ws_broadcast_hook(ws_broadcast)

    # Wire bridge command dispatch for incoming WS commands
    def _ws_command_handler(data: dict[str, Any]) -> None:
        """Handle incoming commands from WebSocket clients."""
        from server.command_schema import CommandValidationError, validate_command

        cmd_type = data.get("type", "")
        if cmd_type == "command":
            raw = data.get("data", {})
            # Normalize: the frontend sends flat fields (unit, city, mission, ...)
            # but validate_command expects { type, target, payload: {...} }.
            # Mirror the same normalization done in the legacy HTTP POST handler
            # at lines ~849-862 so WS and HTTP produce identical Command objects.
            raw_type = raw.get("type", "")
            if raw_type in ("unit_command", "execute_agent"):
                # Build Command-compatible structure
                cmd_data = {
                    "type": raw_type,
                    "target": raw.get("city", "main"),
                    "payload": {
                        "unit": raw.get("unit", "MAIN"),
                        "city": raw.get("city", "main"),
                        "mission": raw.get("mission", ""),
                        "agentType": raw.get("agentType", "hero"),
                        "harness": raw.get("harness", ""),
                        "provider": raw.get("provider", ""),
                        "model": raw.get("model", ""),
                        "profile": raw.get("profile", ""),
                        "repoPath": raw.get("repoPath", ""),
                        "filePath": raw.get("filePath", ""),
                        "fileName": raw.get("fileName", ""),
                        "cwd": raw.get("cwd", ""),
                    },
                    "created_by": "user",
                }
            else:
                cmd_data = raw  # passthrough for other types
            try:
                cmd = validate_command(cmd_data)
                _b._handle_command(cmd)
            except CommandValidationError as e:
                _b.send_to_repociv(
                    {"type": "log", "msg": f"WS command rejected: {e}", "level": "warn"}
                )

    ws_set_command_callback(_ws_command_handler)

    _b._ensure_port_free(_b.BRIDGE_HOST, _b.BRIDGE_WS_PORT, "WebSocket")
    _b._ensure_port_free(_b.BRIDGE_HOST, _b.BRIDGE_PORT, "HTTP")

    # Start WS server in a daemon thread — use BRIDGE_HOST for remote support
    _ws_thread = start_ws_server(host=_b.BRIDGE_HOST, port=_b.BRIDGE_WS_PORT)

    server = ThreadingHTTPServer((_b.BRIDGE_HOST, _b.BRIDGE_PORT), _b.BridgeHandler)
    threading.Thread(target=_b.background_scanner, daemon=True).start()
    # External agents (Suvadu: Claude Code / Codex / Cursor…; Hermes state.db) → map units.
    from server import suvadu_tracker as _suvadu  # noqa: PLC0415

    _suvadu.start(send=_b.send_to_repociv)

    # Graceful shutdown on SIGTERM (systemd / dev-stop.sh)
    def _handle_sigterm(signum: int, frame: object) -> None:
        print("\nBridge: SIGTERM recibido — cerrando limpiamente.")
        # Shutdown HTTP immediately so systemd doesn't see a hung service
        threading.Thread(target=server.shutdown, daemon=True).start()

        # Persist learned directive templates with a hard timeout so a slow disk
        # or contested lock doesn't turn us into a zombie with an open socket.
        def _persist() -> None:
            try:
                records = _ds.read_records()
                saved = _dl.save_templates(records)
                if saved:
                    print(f"Bridge: {saved} directive templates persisted.")
            except Exception:
                pass

        persist_thread = threading.Thread(target=_persist, daemon=True)
        persist_thread.start()
        persist_thread.join(timeout=3.0)

    signal.signal(signal.SIGTERM, _handle_sigterm)

    has_gpu = _b.get_gpu_info() is not None
    auth_status = "ON" if _b.REPOCIV_TOKEN else "OFF (dev)"
    mode_str = "REMOTE" if _b.REPOCIV_REMOTE else "LOCAL"
    bind_url = f"http://{_b.BRIDGE_HOST}:{_b.BRIDGE_PORT}"
    ws_url = f"ws://{_b.BRIDGE_HOST}:{_b.BRIDGE_WS_PORT}"
    print(f"╭─ RepoCiv Bridge [{mode_str}] ───────────────────────╮")
    print(f"│ HTTP:      {bind_url:<38}│")
    print(f"│ WebSocket: {ws_url:<38}│")
    print(f"│ Auth:      {auth_status:<40}│")
    print(f"│ CORS:      {'0.0.0.0/0 (remote)' if _b.REPOCIV_REMOTE else 'localhost only':<40}│")
    print(f"│ Events:    {_b._es._store_path}  │")
    print(f"│ Missions:  {_b.MISSIONS_FILE}    │")
    print("│ default:   hermes (luego claude-code, openclaw)                        │")
    print(
        f"│ openclaw:  {'OK' if _b._has_openclaw() else 'NO'}                                      │"
    )
    print(
        f"│ claude-code: {'OK' if _b._has_claude_code() else 'NO'}                              │"
    )
    print(f"│ cursor:    {'OK' if _b._has_cursor() else 'NO'}                                    │")
    print(f"│ codex:     {'OK' if _b._has_codex() else 'NO'}                                    │")
    print(f"│ GPU:       {'OK (nvidia-smi)' if has_gpu else 'no disponible'}                    │")
    if recovered:
        print(f"│ Recuperados: {recovered} comando(s) colgado(s)              │")
    print("╰───────────────────────────────────────────────────╯")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nBridge detenido.")


# Imported last on purpose: server.bridge imports this module while it loads,
# and every bridge name is looked up through `_b` at call time (so tests that
# patch bridge.* and state rebound by init_bridge_state keep working).
from server import bridge as _b  # noqa: E402

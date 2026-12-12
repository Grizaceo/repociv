#!/usr/bin/env python3
"""RepoCiv ↔ DAVI bridge — hardened gateway (Sprint B).

Security:
  - All POST routes require X-RepoCiv-Token header.
  - CORS restricted to http://localhost:5273 and http://127.0.0.1:5273.
  - Request body limited to 128 KB.
  - Incoming commands validated via command_schema.py.
  - Rate limit: 60 requests/minute per IP (in-memory, resets on restart).

Endpoints:
  GET  /health                    — liveness
  GET  /ready                     — readiness
  GET  /missions                  — persisted missions list
  GET  /gpu                       — VRAM + temp via nvidia-smi
  GET  /pending                   — tasks from PENDING_TRACKER.md
  GET  /context                   — XCOM fatigue state
  GET  /events                    — event store replay (?since=<unix_ts>)
  GET  /approvals                 — commands waiting_approval
  GET  /agents                    — agent status + heartbeat + queue depth
  GET  /agents/capabilities       — capability model (Fase 6)
  GET  /api/external-agents       — Suvadu / Hermes agent sessions (metadata only)
  GET  /api/external-agents/sessions        — recent sessions, active or not
  GET  /api/external-agents/<session>/chat  — prompts + responses (on demand)
  GET  /metrics                   — observability metrics (Fase 7)
  POST /commands                  — new Command Bus intake
  POST /commands/<id>/cancel      — cancel a queued command
  POST /approvals/<id>/approve    — approve a pending command
  POST /approvals/<id>/reject     — reject a pending command
  POST /                          — legacy unit_command / quest_add

Uso:
    python3 -m server.bridge

Layout (see docs/SERVER_ARCHITECTURE.md):
  bridge.py            — env config, shared state, facades, re-exports, entrypoint
  bridge_startup.py    — main(): startup/shutdown sequence
  bridge_handler.py    — BridgeHandler: CORS, auth, limits, responses, dispatch
  bridge_get_routes.py / bridge_post_routes.py — parameterised routes
  bridge_commands.py   — Command Bus intake and dispatch
  bridge_background.py — periodic scanners, crash recovery, heartbeats
Shared state stays here; the other modules read it as `_b.NAME` at call time.
"""

from __future__ import annotations

import sys

if __name__ == "__main__":
    # Alias the __main__ module to server.bridge to prevent duplicate loading and state bifurcation
    sys.modules["server.bridge"] = sys.modules["__main__"]

from .sse_server import _fanout_sse, _register_sse_client, _unregister_sse_client, send_to_repociv  # noqa: F401 (_fanout_sse patched by tests)
# Re-exported for tests and external callers (`from server.bridge import ...`).
# ruff wants the F401 suppression per-name, not on the closing paren.
from .pending_tracker import (
    load_pending_tasks,  # noqa: F401
    append_pending_task,  # noqa: F401  (re-exported: imported or patched via server.bridge)
    change_pending_state,  # noqa: F401
    resolve_pending_task,  # noqa: F401
    edit_pending_task,  # noqa: F401
    delete_pending_task,  # noqa: F401
    PENDING_TRACKER,  # noqa: F401
)
from ._env import load_dotenv as _load_dotenv  # noqa: F401 (re-export for tests)
from .state_paths import repociv_home
import re
import os
import shutil  # noqa: F401 (patched by tests via bridge.shutil)
import subprocess
import threading
import time
import urllib.request  # noqa: F401 (patched by tests via bridge.urllib.request)
from http.server import ThreadingHTTPServer  # noqa: F401  (re-exported: imported or patched via server.bridge)
from pathlib import Path
from typing import Any


_load_dotenv()

REPOCIV_PORT = int(os.environ.get("REPOCIV_PORT", "5273"))
BRIDGE_PORT = int(os.environ.get("BRIDGE_PORT", "5274"))
BRIDGE_WS_PORT = int(os.environ.get("BRIDGE_WS_PORT", "5275"))
REPOCIV_TOKEN = os.environ.get("REPOCIV_TOKEN", "")  # empty = auth disabled (dev only)
REPOCIV_REMOTE = os.environ.get("REPOCIV_REMOTE", "").lower() in ("true", "1", "yes")
# Suvadu session ids look like claude-<uuid>, codex-<uuid>, cursor-<id>.
_EXTERNAL_SESSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")

# ─── Bind + token policy (Fase 0 / audit 0.4) ────────────────────────────────
# Single source of truth for the bridge startup checks. Same helper
# is also called from server/websocket_handler.py so HTTP and WS never
# drift on what counts as a safe config.
#   1. REPOCIV_TOKEN set but < 32 chars  → SystemExit(1) + loud error
#   2. bind non-loopback + token empty   → SystemExit(1) + loud error
#   3. bind loopback + token empty       → UserWarning (dev default, not exit)
# See server/_security.py for the full rules.
from server._security import build_allowed_origins, enforce_token_policy  # noqa: E402

# An explicit BRIDGE_HOST wins (the Docker entrypoint sets 0.0.0.0 so the
# published ports reach the container); otherwise derive it from remote mode.
BRIDGE_HOST = os.environ.get("BRIDGE_HOST", "").strip() or (
    "0.0.0.0" if REPOCIV_REMOTE else "127.0.0.1"
)
enforce_token_policy(
    token=REPOCIV_TOKEN,
    bind_host=BRIDGE_HOST,
    remote=REPOCIV_REMOTE,
    component="bridge",
)


def _ensure_port_free(host: str, port: int, label: str) -> None:
    """Fail fast with a helpful hint when HTTP/WS ports are already bound."""
    import socket
    import sys

    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        probe.bind((host, port))
    except OSError as exc:
        print(
            f"\n✗ Puerto {port} ({label}) ya está en uso en {host}.\n"
            f"  Probablemente hay otro bridge corriendo.\n"
            f"  Solución:  npm run stop\n"
            f"  O manual:   fuser -k {port}/tcp\n",
            file=sys.stderr,
        )
        raise SystemExit(1) from exc
    finally:
        probe.close()

CONFIG_DIR = repociv_home()
MISSIONS_FILE = CONFIG_DIR / "missions.json"
HERMES_ROOT = Path(os.path.expanduser(os.environ.get("HERMES_ROOT", "~/.hermes")))


def _build_allowed_origins(
    port: int, *, remote: bool, remote_origin: str, extra_origins: str
) -> set[str]:
    """CORS allowed-origins set. Thin alias over the shared builder in
    ``server/_security.py`` so the HTTP allowlist and the WebSocket one are
    literally the same code. Kept as a module-level name because
    ``test_bridge_cors.py`` exercises it directly."""
    return build_allowed_origins(
        port, remote=remote, remote_origin=remote_origin, extra_origins=extra_origins
    )


# ─── CORS allowed origins ─────────────────────────────────────────────────────
# Local mode: localhost + 127.0.0.1 (default).
# Remote mode: also accept REPOCIV_REMOTE_ORIGIN.
# Always: REPOCIV_CORS_ORIGINS (comma-separated) adds extra origins. Use
# this for WSL2/Tailscale setups where the browser hits the bridge at a
# non-localhost IP (e.g. http://100.123.206.92:5273) that isn't in
# REPOCIV_REMOTE mode.
_ALLOWED_ORIGINS: set[str] = _build_allowed_origins(
    port=REPOCIV_PORT,
    remote=REPOCIV_REMOTE,
    remote_origin=os.environ.get("REPOCIV_REMOTE_ORIGIN", ""),
    extra_origins=os.environ.get("REPOCIV_CORS_ORIGINS", ""),
)

# ─── Body size limit ──────────────────────────────────────────────────────────
_MAX_BODY = 128 * 1024  # 128 KB

# ─── Rate limiter (per-IP, in-memory) ────────────────────────────────────────
_rate_lock = threading.Lock()
_rate_buckets: dict[str, list[float]] = {}
_position_rate_buckets: dict[str, list[float]] = {}
_POSITION_RATE_LIMIT = 600  # independent telemetry budget; never consumes UI writes
_RATE_LIMIT = 60
_RATE_WINDOW = 60.0


def _rate_check(ip: str, *, position: bool = False) -> bool:
    """Return True if request is allowed, False if rate-limited."""
    now = time.time()
    with _rate_lock:
        buckets = _position_rate_buckets if position else _rate_buckets
        limit = _POSITION_RATE_LIMIT if position else _RATE_LIMIT
        bucket = buckets.setdefault(ip, [])
        bucket[:] = [t for t in bucket if now - t < _RATE_WINDOW]
        if len(bucket) >= limit:
            return False
        bucket.append(now)
        return True


# ─── Approval queue (disk-backed via approval_store) ─────────────────────────
from server import approval_store as _approval_store  # noqa: E402


def _add_approval(cmd_dict: dict[str, Any]) -> None:
    _approval_store.add_approval(cmd_dict)


def _get_approvals() -> list[dict[str, Any]]:
    return _approval_store.get_approvals()


def _pop_approval(cmd_id: str) -> dict[str, Any] | None:
    return _approval_store.pop_approval(cmd_id)


# ─── Event store init
from server import event_store as _es  # noqa: E402
from server import sessions as _sessions  # noqa: E402
from server import own_sessions as _own_sessions  # noqa: E402
from server import run_state as _run_state  # noqa: E402
from server import workspace_issue as _wi  # noqa: E402
from server import checkpoint as _checkpoint  # noqa: E402
from server import endpoint_usage as _endpoint_usage  # noqa: E402
from server import ui_telemetry as _ui_telemetry  # noqa: E402

# ─── Command schema + policy
from server import directive_store as _ds  # noqa: E402
from server import directive_learner as _dl  # noqa: E402
from server import agent_runner as _agent_runner  # noqa: E402
from server import task_orchestrator as _to  # noqa: E402,F401
from server import rate_limiter as _rl  # noqa: E402
from server import missions_store as _missions_store  # noqa: E402
from server import fatigue_state as _fatigue_state_mod  # noqa: E402

_BRIDGE_STATE_CONFIG_DIR: Path | None = None


def init_bridge_state(config_dir: Path | str | None = None) -> Path:
    """Initialize persistent bridge stores.

    The bridge historically initialized stores at import time. Keeping this
    function idempotent preserves runtime compatibility while allowing tests and
    future callers to rebind bridge state explicitly to a temporary directory.
    """
    global CONFIG_DIR, MISSIONS_FILE, _BRIDGE_STATE_CONFIG_DIR

    selected = Path(config_dir) if config_dir is not None else CONFIG_DIR
    selected = Path(os.path.expanduser(str(selected)))
    selected.mkdir(exist_ok=True, parents=True)

    CONFIG_DIR = selected
    MISSIONS_FILE = CONFIG_DIR / "missions.json"
    _missions_store.init(CONFIG_DIR)
    _es.init(CONFIG_DIR)
    _sessions.init(CONFIG_DIR)
    _own_sessions.init(CONFIG_DIR)
    _run_state.init(CONFIG_DIR)
    _wi.init(CONFIG_DIR)
    _checkpoint.init(CONFIG_DIR)
    _endpoint_usage.init(CONFIG_DIR)
    _ui_telemetry.init(CONFIG_DIR)
    _ds.init(CONFIG_DIR)
    _dl.set_templates_path(CONFIG_DIR / "directive_templates.json")
    _BRIDGE_STATE_CONFIG_DIR = CONFIG_DIR
    return CONFIG_DIR


init_bridge_state(CONFIG_DIR)

# ─── Per-agent-type rate limiter ──────────────────────────────────────────────
_agent_rate_limiter = _rl.RateLimiter()

# ─── Per-endpoint rate limiter (Fase 1 / audit 1.2) ──────────────────────────
# Tighter than the global per-IP limiter (60/60s in bridge.py). Caps the
# aggregate cost of expensive endpoints across all callers so a
# misbehaving tab or a burst of background work can't pin the CPU.
#   post_commands                 — agent spawns (10/min burst)
#   post_graph_relations_refresh  — full graph index rebuild (5/min burst)
_endpoint_rate_limiter = _rl.EndpointRateLimiter(
    capacities={
        "post_commands": 10,
        "post_graph_relations_refresh": 5,
    },
)

# ─── Scheduler ────────────────────────────────────────────────────────────────
from server import scheduler as _sched  # noqa: E402,F401


# ─── Mission persistence ──────────────────────────────────────────────────────
def load_missions() -> list[dict[str, Any]]:
    return _missions_store.load_missions()


def save_mission(mission: dict[str, Any]) -> None:
    _missions_store.save_mission(mission)


# ─── XCOM Context Fatigue state ───────────────────────────────────────────────
_fatigue_state = _fatigue_state_mod._fatigue_state
_rest_areas = _fatigue_state_mod._rest_areas


def get_unit_fatigue(unit_id: str) -> dict[str, Any]:
    return _fatigue_state_mod.get_unit_fatigue(unit_id)


def update_unit_fatigue(
    unit_id: str,
    *,
    fatigue: int | None = None,
    effective_speed: float | None = None,
    is_resting: bool | None = None,
    rest_area_id: str | None = None,
    delta: int = 0,
) -> dict[str, Any]:
    return _fatigue_state_mod.update_unit_fatigue(
        unit_id,
        fatigue=fatigue,
        effective_speed=effective_speed,
        is_resting=is_resting,
        rest_area_id=rest_area_id,
        delta=delta,
    )


def discover_rest_area(
    rest_area_id: str, room_id: str, coord: tuple, recovery_rate: float = 8.0, capacity: int = 4
) -> dict[str, Any]:
    return _fatigue_state_mod.discover_rest_area(
        rest_area_id,
        room_id,
        coord,
        recovery_rate=recovery_rate,
        capacity=capacity,
    )


def enter_rest_area(unit_id: str, rest_area_id: str) -> bool:
    return _fatigue_state_mod.enter_rest_area(unit_id, rest_area_id)


def exit_rest_area(unit_id: str) -> None:
    _fatigue_state_mod.exit_rest_area(unit_id)


# ─── GPU info ─────────────────────────────────────────────────────────────────
def get_gpu_info() -> dict[str, Any] | None:
    try:
        result = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=memory.used,memory.total,temperature.gpu",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=3,
        )
        if result.returncode != 0:
            return None
        line = result.stdout.strip().split("\n")[0]
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 3:
            return None
        return {"vramUsed": int(parts[0]), "vramTotal": int(parts[1]), "temp": int(parts[2])}
    except Exception:
        return None


# ─── Agent runner facade ──────────────────────────────────────────────────────
def _configure_agent_runner() -> None:
    _agent_runner.configure(send=send_to_repociv, save=save_mission)
    from server import subagent_tracker as _st  # noqa: PLC0415

    _st.configure(send=send_to_repociv, add_approval=_add_approval)


def _run_openclaw_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any],
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
) -> tuple[bool, str]:
    _configure_agent_runner()
    return _agent_runner._run_openclaw_streaming(
        unit_id, mission_id, mission, config, working_dir, city_id, model
    )


def _run_hermes_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any] | None = None,
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
) -> tuple[bool, str]:
    _configure_agent_runner()
    return _agent_runner._run_hermes_streaming(
        unit_id, mission_id, mission, config, working_dir, city_id, model
    )


def run_agent(
    unit_id: str,
    city_id: str,
    mission: str,
    agent_type: str = "hero",
    command_id: str | None = None,
    harness: str = "",
    provider: str = "",
    model: str = "",
    profile: str = "",
    repo_path: str = "",
    file_path: str = "",
) -> None:
    _configure_agent_runner()
    return _agent_runner.run_agent(
        unit_id,
        city_id,
        mission,
        agent_type,
        command_id,
        harness=harness,
        provider=provider,
        model=model,
        profile=profile,
        repo_path=repo_path,
        file_path=file_path,
    )


def _execute_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    working_dir: str | None = None,
    city_id: str = "",
    harness: str = "",
    provider: str = "",
    model: str = "",
) -> tuple[bool, str]:
    _configure_agent_runner()
    return _agent_runner._execute_streaming(
        unit_id,
        mission_id,
        mission,
        working_dir,
        city_id,
        harness=harness,
        provider=provider,
        model=model,
    )


def _has_openclaw() -> bool:
    return _agent_runner._has_openclaw()


def _find_openclaw() -> str | None:
    return _agent_runner._find_openclaw()


def _has_claude_code() -> bool:
    return _agent_runner._has_claude_code()


def _has_cursor() -> bool:
    return _agent_runner._has_cursor()


def _has_codex() -> bool:
    return _agent_runner._has_codex()


# ─── Command Bus intake ───────────────────────────────────────────────────────
from server.bridge_commands import (  # noqa: E402,F401  (re-exported; moved out of this module)
    _handle_command,
    _default_mission_for_command,
    _register_issue_run,
    _dispatch_command,
    _scheduler_dispatch,
)


# ─── HTTP Handler ─────────────────────────────────────────────────────────────
from .routes import registry as _registry  # noqa: E402,F401  (tests patch bridge._registry tables)


# ── MCP client liveness ───────────────────────────────────────────────────────
# The stdio MCP server (server/mcp_server.py) proxies every tool call to this
# bridge over HTTP, tagging requests with `X-RepoCiv-Client: mcp`. We stamp when
# such a request last arrived so the HUD can show a truthful "MCP conectado"
# indicator: a client is live iff a tagged request landed within the window.
_LAST_MCP_SEEN: float = 0.0
MCP_LIVENESS_WINDOW_S: float = 60.0


def mark_mcp_seen() -> None:
    global _LAST_MCP_SEEN
    _LAST_MCP_SEEN = time.time()


def mcp_status() -> dict[str, Any]:
    last = _LAST_MCP_SEEN
    return {
        "connected": last > 0.0 and (time.time() - last) < MCP_LIVENESS_WINDOW_S,
        "lastSeen": last,
    }


from server.bridge_handler import (  # noqa: E402,F401  (re-exported; moved out of this module)
    BridgeHandler,
)


# ─── Background scanner ───────────────────────────────────────────────────────
from server.bridge_background import (  # noqa: E402,F401  (re-exported; moved out of this module)
    _lexo_scan,
    background_scanner,
    _recover_hung_commands,
    _seed_initial_heartbeats,
)


# ─── Main ─────────────────────────────────────────────────────────────────────
from server.bridge_startup import (  # noqa: E402,F401  (re-exported; moved out of this module)
    main,
)


if __name__ == "__main__":
    main()

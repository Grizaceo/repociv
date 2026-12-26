"""Bridge startup (server/bridge_startup.py) and background work
(server/bridge_background.py).

Two levels:

* a real ``python -m server.bridge`` process in a throwaway config dir: it must
  recover a command left running by the previous run, serve HTTP and WebSocket
  on the configured ports, and stop with exit code 0 on SIGTERM;
* ``main()`` in-process with its servers replaced by fakes, to pin the startup
  order and the WebSocket command normalisation, which the process test can't
  see.
"""

from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any

import pytest

from server import bridge, bridge_background, bridge_startup
from server import event_store as es

ROOT = Path(__file__).resolve().parent.parent


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _event(kind: str, cid: str) -> dict[str, Any]:
    return {
        "id": f"{kind}-{cid}",
        "commandId": cid,
        "type": kind,
        "timestamp": 1.0,
        "actor": "system",
        "data": {},
    }


def _types_for(events_file: Path, cid: str) -> list[str]:
    rows = [json.loads(line) for line in events_file.read_text().splitlines() if line.strip()]
    return [r["type"] for r in rows if es.command_id(r) == cid]


# ─── Real process ────────────────────────────────────────────────────────────
def test_bridge_process_recovers_serves_and_stops_on_sigterm(tmp_path: Path) -> None:
    config = tmp_path / "repociv"
    config.mkdir()
    events_file = config / "events.jsonl"
    events_file.write_text(
        "\n".join(
            json.dumps(e)
            for e in (
                _event("CommandStarted", "hung-1"),
                _event("CommandStarted", "done-1"),
                _event("CommandCompleted", "done-1"),
            )
        )
        + "\n"
    )
    http_port, ws_port = _free_port(), _free_port()
    env = {
        **os.environ,
        "HOME": str(tmp_path / "home"),
        "REPOCIV_CONFIG_DIR": str(config),
        "REPOCIV_SKIP_DOTENV": "1",
        "BRIDGE_HOST": "127.0.0.1",
        "BRIDGE_PORT": str(http_port),
        "BRIDGE_WS_PORT": str(ws_port),
        "PATH": "/usr/bin:/bin",  # no suv / hermes / claude: external sources stay off
        "PYTHONUNBUFFERED": "1",
    }
    (tmp_path / "home").mkdir()
    proc = subprocess.Popen(
        [sys.executable, "-W", "ignore", "-m", "server.bridge"],
        cwd=ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        health: dict[str, Any] | None = None
        deadline = time.monotonic() + 40
        while time.monotonic() < deadline and proc.poll() is None:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{http_port}/health", timeout=2) as r:
                    health = json.load(r)
                break
            except OSError:
                time.sleep(0.3)
        assert health is not None and health.get("ok") is True, "bridge never answered /health"
        with socket.create_connection(("127.0.0.1", ws_port), timeout=5):
            pass  # WebSocket server is listening on its own port

        # The command left running by the "previous run" is failed exactly once;
        # the finished one is left alone.
        assert _types_for(events_file, "hung-1").count("CommandFailed") == 1
        assert "CommandFailed" not in _types_for(events_file, "done-1")

        proc.send_signal(signal.SIGTERM)
        out, _ = proc.communicate(timeout=20)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()
    assert proc.returncode == 0, out[-3000:]
    assert "Recuperados: 1 comando(s)" in out
    assert f"http://127.0.0.1:{http_port}" in out
    assert "SIGTERM recibido" in out


def test_bridge_refuses_to_start_when_its_port_is_taken(tmp_path: Path) -> None:
    taken = socket.socket()
    taken.bind(("127.0.0.1", 0))
    taken.listen()
    env = {
        **os.environ,
        "HOME": str(tmp_path),
        "REPOCIV_CONFIG_DIR": str(tmp_path / "repociv"),
        "REPOCIV_SKIP_DOTENV": "1",
        "BRIDGE_HOST": "127.0.0.1",
        "BRIDGE_PORT": str(taken.getsockname()[1]),
        "BRIDGE_WS_PORT": str(_free_port()),
        "PATH": "/usr/bin:/bin",
    }
    try:
        proc = subprocess.run(
            [sys.executable, "-W", "ignore", "-m", "server.bridge"],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=40,
        )
    finally:
        taken.close()
    assert proc.returncode != 0
    assert "ya está en uso" in proc.stderr


# ─── main() with fake servers ────────────────────────────────────────────────
class _FakeSched:
    def __init__(self, order: list[str]) -> None:
        self.order = order
        self.beats: list[str] = []

    def set_dispatcher(self, fn: Any) -> None:
        self.order.append("set_dispatcher")

    def set_fatigue_provider(self, fn: Any) -> None:
        self.fatigue = fn

    def _init_from_disk(self) -> None:
        self.order.append("scheduler_from_disk")

    def start_worker(self) -> None:
        self.order.append("start_worker")

    def heartbeat(self, agent_id: str) -> None:
        self.beats.append(agent_id)


class _FakeServer:
    instances: list["_FakeServer"] = []

    def __init__(self, addr: Any, handler: Any) -> None:
        self.addr, self.handler = addr, handler
        self.stopped = threading.Event()
        _FakeServer.instances.append(self)

    def serve_forever(self) -> None:
        return None

    def shutdown(self) -> None:
        self.stopped.set()


@pytest.fixture
def started(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Run main() once with every server and thread replaced; return what it wired."""
    from server import dispatch_ledger, sse_server, suvadu_tracker, task_recovery, websocket_handler
    from server import directive_learner, directive_store
    from server import task_orchestrator

    order: list[str] = []
    got: dict[str, Any] = {"order": order, "handled": [], "sent": []}
    sched = _FakeSched(order)
    got["sched"] = sched
    monkeypatch.setattr(bridge, "_sched", sched)
    monkeypatch.setattr(bridge, "_recover_hung_commands", lambda: order.append("recover_hung") or 2)
    monkeypatch.setattr(bridge, "_seed_initial_heartbeats", lambda: order.append("seed_heartbeats"))
    monkeypatch.setattr(
        bridge, "_ensure_port_free", lambda host, port, label: order.append(f"port:{label}")
    )
    monkeypatch.setattr(bridge, "_handle_command", got["handled"].append)
    monkeypatch.setattr(bridge, "send_to_repociv", got["sent"].append)
    monkeypatch.setattr(bridge, "background_scanner", lambda: order.append("scanner"))
    monkeypatch.setattr(bridge, "get_gpu_info", lambda: None)
    monkeypatch.setattr(
        task_recovery, "reconcile_on_startup", lambda: order.append("reconcile") or {"tasks": []}
    )
    monkeypatch.setattr(dispatch_ledger, "recover_intents", lambda: order.append("replay_intents"))
    monkeypatch.setattr(
        task_orchestrator, "set_step_executor", lambda fn: order.append("step_executor")
    )
    monkeypatch.setattr(sse_server, "set_ws_broadcast_hook", lambda fn: order.append("ws_hook"))
    monkeypatch.setattr(
        websocket_handler, "set_command_callback", lambda fn: got.__setitem__("ws_cb", fn)
    )
    monkeypatch.setattr(
        websocket_handler, "start_ws_server", lambda host, port: order.append("ws_server")
    )
    monkeypatch.setattr(suvadu_tracker, "start", lambda send: order.append("suvadu") or True)
    monkeypatch.setattr(
        bridge_startup.signal, "signal", lambda sig, fn: got.__setitem__("sigterm", fn)
    )
    monkeypatch.setattr(directive_store, "read_records", lambda: ["rec"])
    monkeypatch.setattr(
        directive_learner, "save_templates", lambda recs: got.__setitem__("saved", recs) or 1
    )
    _FakeServer.instances.clear()
    monkeypatch.setattr(bridge_startup, "ThreadingHTTPServer", _FakeServer)
    bridge_startup.main()
    time.sleep(0.2)  # the scanner thread is a daemon; let it record itself
    return got


def test_main_recovers_before_replaying_and_before_the_worker(started: dict[str, Any]) -> None:
    order = started["order"]
    for earlier, later in [
        ("set_dispatcher", "start_worker"),
        ("scheduler_from_disk", "recover_hung"),
        ("recover_hung", "reconcile"),
        ("reconcile", "replay_intents"),  # R12: interrupted tasks are marked before any replay
        ("replay_intents", "start_worker"),
        ("start_worker", "seed_heartbeats"),
        ("port:WebSocket", "ws_server"),
        ("port:HTTP", "ws_server"),
    ]:
        assert order.index(earlier) < order.index(later), (earlier, later, order)
    assert {"ws_hook", "step_executor", "scanner", "suvadu"} <= set(order)
    (server,) = _FakeServer.instances
    assert server.addr == (bridge.BRIDGE_HOST, bridge.BRIDGE_PORT)
    assert server.handler is bridge.BridgeHandler


def test_ws_unit_command_is_normalised_like_http(started: dict[str, Any]) -> None:
    started["ws_cb"](
        {
            "type": "command",
            "data": {"type": "unit_command", "unit": "SCOUT", "city": "repociv", "mission": "mapa"},
        }
    )
    (cmd,) = started["handled"]
    assert cmd.type == "unit_command"
    assert cmd.target == "repociv"
    assert cmd.payload["unit"] == "SCOUT"
    assert cmd.payload["mission"] == "mapa"
    assert cmd.created_by == "user"


def test_ws_invalid_command_is_logged_not_dispatched(started: dict[str, Any]) -> None:
    started["ws_cb"]({"type": "command", "data": {"type": "", "target": "x"}})
    started["ws_cb"]({"type": "ping"})  # not a command: ignored
    assert started["handled"] == []
    (log,) = started["sent"]
    assert log["type"] == "log" and log["level"] == "warn" and "rejected" in log["msg"]


def test_sigterm_stops_http_and_persists_directive_templates(started: dict[str, Any]) -> None:
    (server,) = _FakeServer.instances
    started["sigterm"](signal.SIGTERM, None)
    assert server.stopped.wait(2)
    assert started["saved"] == ["rec"]


def test_fatigue_prefers_manual_value_then_token_ledger(
    started: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from server import token_ledger

    class Ledger:
        def get_agent_fatigue(self, unit_id: str) -> int:
            return 37

    monkeypatch.setattr(token_ledger, "get_ledger", lambda: Ledger())
    fatigue = started["sched"].fatigue
    monkeypatch.setattr(bridge, "get_unit_fatigue", lambda unit: {"fatigue": 80})
    assert fatigue("A") == 80
    monkeypatch.setattr(
        bridge, "get_unit_fatigue", lambda unit: {"fatigue": 100}
    )  # 100 = "not set"
    assert fatigue("A") == 37


# ─── Background work ─────────────────────────────────────────────────────────
@pytest.fixture
def events(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(es, "_store_path", tmp_path / "events.jsonl")
    return tmp_path / "events.jsonl"


def test_recover_hung_commands_fails_only_unfinished_and_is_idempotent(events: Path) -> None:
    rows = [
        _event("CommandStarted", "run"),
        _event("CommandStarted", "ok"),
        _event("CommandCompleted", "ok"),
        _event("CommandStarted", "bad"),
        _event("CommandFailed", "bad"),
        _event("CommandStarted", "no"),
        _event("CommandRejected", "no"),
        _event("CommandQueued", "queued"),  # never started: not hung
        {"type": "CommandStarted", "command_id": "legacy", "data": {}},  # old spelling
    ]
    events.write_text("".join(json.dumps(r) + "\n" for r in rows))
    assert bridge_background._recover_hung_commands() == 2
    assert _types_for(events, "run")[-1] == "CommandFailed"
    assert _types_for(events, "legacy")[-1] == "CommandFailed"
    for cid in ("ok", "bad", "no", "queued"):
        assert _types_for(events, cid).count("CommandFailed") <= 1
    assert bridge_background._recover_hung_commands() == 0  # second boot: nothing left


def test_seed_initial_heartbeats_covers_main_configured_agents_and_sessions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from server import agent_runner

    sched = _FakeSched([])
    monkeypatch.setattr(bridge, "_sched", sched)
    monkeypatch.setattr(bridge, "CONFIG_DIR", tmp_path)
    monkeypatch.setattr(agent_runner, "AGENT_CONFIGS", {"SCOUT": {}, "WORKER": {}})
    (tmp_path / "sessions" / "scribe").mkdir(parents=True)
    (tmp_path / "sessions" / "notes.txt").write_text("x")  # a file, not a session
    bridge_background._seed_initial_heartbeats()
    assert sched.beats == ["MAIN", "SCOUT", "SCRIBE", "WORKER"]


@pytest.mark.parametrize("covered, expected", [(True, "retire"), (False, "detect")])
def test_lexo_scan_defers_to_hermes_profile(
    covered: bool, expected: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from server import suvadu_tracker

    calls: list[str] = []
    monkeypatch.setattr(
        suvadu_tracker, "covers_hermes_profile", lambda profile: covered and profile == "lexo-alpha"
    )
    monkeypatch.setattr(bridge_background, "retire_detected_lexo", lambda: calls.append("retire"))
    monkeypatch.setattr(bridge_background, "detect_lexo", lambda: calls.append("detect"))
    bridge_background._lexo_scan()
    assert calls == [expected]


def test_background_scanner_scans_processes_then_lexo_in_a_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    class Stop(Exception):
        pass

    sleeps: list[float] = []

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        if len(sleeps) > 3:
            raise Stop

    monkeypatch.setattr(bridge_background.time, "sleep", fake_sleep)
    monkeypatch.setattr(bridge_background, "scan_active_processes", lambda: calls.append("ps"))
    monkeypatch.setattr(bridge, "_lexo_scan", lambda: calls.append("lexo"))
    with pytest.raises(Stop):
        bridge_background.background_scanner()
    assert sleeps == [3, 60, 30, 60]
    assert calls == ["ps", "lexo", "ps", "lexo"]

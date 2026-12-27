import json
import threading
import time
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import pytest

from server import bridge
from server import suvadu_tracker as st
from server.live_session_chat import CodexLiveChatAdapter, LiveSessionChatRouter
from server.suvadu_tracker import ExternalAgentTracker, Observation, TrackerConfig


def test_init_bridge_state_rebinds_persistent_paths(tmp_path):
    original_config_dir = bridge.CONFIG_DIR
    try:
        selected = bridge.init_bridge_state(tmp_path)

        assert selected == tmp_path
        assert bridge.CONFIG_DIR == tmp_path
        assert bridge.MISSIONS_FILE == tmp_path / "missions.json"
        bridge._ds.record_gesture("cmd-1", "drag", "MAIN", "unit_command", "repo")
        assert (tmp_path / "directive_records.jsonl").exists()
    finally:
        bridge.init_bridge_state(original_config_dir)


def _start_test_server():
    server = ThreadingHTTPServer(("localhost", 0), bridge.BridgeHandler)
    thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
    thread.start()
    host, port = server.server_address
    return server, f"http://{host}:{port}"


def _auth_headers(extra=None):
    """Mirror a real client: send the token header when the bridge has one.

    bridge.py loads .env on import, so REPOCIV_TOKEN may be set even in local
    dev. Tests that hit auth-gated routes must send the header like the UI does.

    Auth-gated routes (require this helper): /events, /agents, /pending,
    /approvals, /missions, /metrics, /commands (POST), /approve (POST).
    Auth-exempt routes (no header needed): /health, /ready.
    """
    headers = dict(extra or {})
    if bridge.REPOCIV_TOKEN:
        headers["X-RepoCiv-Token"] = bridge.REPOCIV_TOKEN
    return headers


def _external_observation(session_id: str, native_id: str) -> Observation:
    return Observation(
        session_id=session_id,
        agent="codex",
        native_id=native_id,
        cwd="/repo",
        model="gpt-test",
        first_activity_ms=1,
        last_activity_ms=2,
        command_count=0,
        event_count=0,
        total_tokens=None,
        source="suvadu",
        live=True,
    )


def test_external_agent_post_chat_uses_server_snapshot_and_exact_session(monkeypatch):
    calls = []

    def run(argv, **kwargs):
        calls.append(argv)
        return __import__("subprocess").CompletedProcess(argv, 0, "queued", "")

    router = LiveSessionChatRouter({
        "codex": CodexLiveChatAdapter(codex_bin="/bin/codex", run=run),
    })
    tracker = ExternalAgentTracker(
        TrackerConfig(bin_path="suv"),
        send=lambda event: None,
        repo_paths=lambda: [],
        sources=[],
        live_chat_router=router,
    )
    tracker.reconcile(
        [
            _external_observation("codex-short", "native-short"),
            _external_observation("codex-short-extra", "native-extra"),
        ],
        now_ms=2,
        repo_paths=[],
    )
    monkeypatch.setattr(st, "_tracker", tracker)

    server, base = _start_test_server()
    try:
        payload = json.dumps({
            "text": "--hello",
            "native_id": "client-must-not-win",
            "transport": "client-must-not-win",
        }).encode()
        req = urllib.request.Request(
            f"{base}/api/external-agents/codex-short/chat",
            data=payload,
            headers=_auth_headers({"Content-Type": "application/json"}),
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=2) as resp:
            body = json.loads(resp.read().decode())
            status = resp.status
        assert status == 202
        assert body["state"] == "accepted"
        assert body["transport"] == "codex-queue"
        assert body["requestId"]
        assert calls == [[
            "/bin/codex",
            "queue",
            "--thread=native-short",
            "--message=--hello",
        ]]
    finally:
        server.shutdown()
        server.server_close()


def test_external_agent_post_chat_requires_auth(monkeypatch):
    monkeypatch.setattr(bridge, "REPOCIV_TOKEN", "integration-token")
    server, base = _start_test_server()
    try:
        req = urllib.request.Request(
            f"{base}/api/external-agents/codex-short/chat",
            data=b'{"text":"hello"}',
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(req, timeout=2)
        assert exc_info.value.code == 401
    finally:
        server.shutdown()
        server.server_close()


def test_external_agent_post_chat_rejects_invalid_json() -> None:
    server, base = _start_test_server()
    try:
        req = urllib.request.Request(
            f"{base}/api/external-agents/codex-short/chat",
            data=b"{not-json",
            headers=_auth_headers({"Content-Type": "application/json"}),
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(req, timeout=2)
        assert exc_info.value.code == 400
        body = json.loads(exc_info.value.read().decode())
        assert body["error"] == "invalid_json"
    finally:
        server.shutdown()
        server.server_close()


def test_external_agent_get_chat_remains_intact(monkeypatch):
    expected = {"session": {"sessionId": "codex-short"}, "messages": [], "available": True}
    monkeypatch.setattr(st, "chat", lambda session_id, limit=80, refresh=False: (200, expected))
    server, base = _start_test_server()
    try:
        req = urllib.request.Request(
            f"{base}/api/external-agents/codex-short/chat",
            headers=_auth_headers(),
        )
        with urllib.request.urlopen(req, timeout=2) as resp:
            assert resp.status == 200
            assert json.loads(resp.read().decode()) == expected
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (404, "unknown_session"),
        (413, "message_too_large"),
        (501, "transport_unavailable"),
        (502, "transport_failed"),
        (503, "tracker_not_running"),
        (504, "transport_timeout"),
    ],
)
def test_external_agent_post_chat_preserves_route_errors(monkeypatch, status, code):
    monkeypatch.setattr(st, "send_live_chat", lambda session_id, text, request_id: (status, {"error": code}))
    server, base = _start_test_server()
    try:
        req = urllib.request.Request(
            f"{base}/api/external-agents/codex-short/chat",
            data=b'{"text":"hello"}',
            headers=_auth_headers({"Content-Type": "application/json"}),
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(req, timeout=2)
        assert exc_info.value.code == status
        assert json.loads(exc_info.value.read().decode()) == {"error": code}
    finally:
        server.shutdown()
        server.server_close()


def test_external_agent_post_chat_preserves_completed_success(monkeypatch):
    expected = {"state": "completed", "transport": "future-safe", "requestId": "opaque"}
    monkeypatch.setattr(st, "send_live_chat", lambda session_id, text, request_id: (200, expected))
    server, base = _start_test_server()
    try:
        req = urllib.request.Request(
            f"{base}/api/external-agents/codex-short/chat",
            data=b'{"text":"hello"}',
            headers=_auth_headers({"Content-Type": "application/json"}),
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=2) as resp:
            assert resp.status == 200
            assert json.loads(resp.read().decode()) == expected
    finally:
        server.shutdown()
        server.server_close()


def test_health_endpoint_returns_liveness_shape():
    server, base = _start_test_server()
    try:
        with urllib.request.urlopen(f"{base}/health", timeout=2) as resp:
            data = json.loads(resp.read().decode())
        assert data["ok"] is True
        assert "openclaw" in data
        assert data.get("defaultTransport") == "hermes"
        # Extended health payload (2026-05-13)
        assert "version" in data
        assert "timestamp" in data
        assert "agents" in data
        assert isinstance(data["agents"].get("active"), int)
        assert isinstance(data["agents"].get("total"), int)
        assert isinstance(data["agents"].get("queueDepth"), int)
        assert "gpu" in data
        assert "eventStore" in data
        # MCP liveness block (plan C2)
        assert "mcp" in data
        assert isinstance(data["mcp"].get("connected"), bool)
        assert isinstance(data["mcp"].get("lastSeen"), (int, float))
    finally:
        server.shutdown()
        server.server_close()


def test_health_reports_mcp_liveness_after_tagged_request():
    """A request tagged X-RepoCiv-Client: mcp flips health.mcp.connected → True."""
    server, base = _start_test_server()
    try:
        tagged = urllib.request.Request(f"{base}/health", headers={"X-RepoCiv-Client": "mcp"})
        with urllib.request.urlopen(tagged, timeout=2):
            pass
        with urllib.request.urlopen(f"{base}/health", timeout=2) as resp:
            data = json.loads(resp.read().decode())
        assert data["mcp"]["connected"] is True
        assert data["mcp"]["lastSeen"] > 0
    finally:
        server.shutdown()
        server.server_close()


def test_events_endpoint_serves_history_as_json(monkeypatch, tmp_path):
    monkeypatch.setattr(bridge._es, "_store_path", tmp_path / "events.jsonl")
    bridge._es.record_queued("evt-history-1")
    server, base = _start_test_server()
    try:
        req = urllib.request.Request(f"{base}/events", headers=_auth_headers())
        with urllib.request.urlopen(req, timeout=2) as resp:
            data = json.loads(resp.read().decode())
        assert [e["type"] for e in data if e.get("commandId") == "evt-history-1"] == ["CommandQueued"]
    finally:
        server.shutdown()
        server.server_close()


def test_events_endpoint_accepts_token_via_query_param(monkeypatch):
    """EventSource cannot send headers — /events must accept ?token=<token>."""
    monkeypatch.setattr(bridge, "REPOCIV_TOKEN", "sse-test-token")
    server, base = _start_test_server()
    try:
        # Valid token via query param → 200
        with urllib.request.urlopen(f"{base}/events?token=sse-test-token", timeout=2) as resp:
            data = json.loads(resp.read().decode())
        assert isinstance(data, list)
        # Wrong token via query param → 401
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(f"{base}/events?token=wrong", timeout=2)
        assert exc_info.value.code == 401
        # Query token is only honored for /events, not other routes
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(f"{base}/missions?token=sse-test-token", timeout=2)
        assert exc_info.value.code == 401
    finally:
        server.shutdown()
        server.server_close()


def test_metrics_include_endpoint_usage():
    server, base = _start_test_server()
    try:
        with urllib.request.urlopen(f"{base}/health", timeout=2):
            pass
        req = urllib.request.Request(f"{base}/metrics", headers=_auth_headers())
        with urllib.request.urlopen(req, timeout=2) as resp:
            data = json.loads(resp.read().decode())
        assert any(
            row["method"] == "GET" and row["path"] == "/health" and row["count"] >= 1
            for row in data["endpointUsage"]
        )
    finally:
        server.shutdown()
        server.server_close()


def test_events_endpoint_streams_sse_fanout():
    server, base = _start_test_server()
    try:
        req = urllib.request.Request(
            f"{base}/events", headers=_auth_headers({"Accept": "text/event-stream"})
        )
        with urllib.request.urlopen(req, timeout=2) as resp:
            first = resp.readline().decode().strip()
            assert first == 'data: {"type":"ping"}'
            # consume blank line after first SSE frame
            resp.readline()

            bridge.send_to_repociv({"type": "log", "msg": "sse-ok"})
            deadline = time.time() + 2
            seen = ""
            while time.time() < deadline:
                line = resp.readline().decode().strip()
                if line:
                    seen = line
                    break
            assert seen.startswith("data: ")
            payload = json.loads(seen.removeprefix("data: "))
            assert payload == {"type": "log", "msg": "sse-ok"}
    finally:
        server.shutdown()
        server.server_close()


# ─── Remote mode tests ────────────────────────────────────────────────────────

def test_remote_mode_defaults_to_localhost(monkeypatch):
    """Without REPOCIV_REMOTE (or BRIDGE_HOST), bridge uses 127.0.0.1 as default host."""
    monkeypatch.delenv("REPOCIV_REMOTE", raising=False)
    monkeypatch.delenv("BRIDGE_HOST", raising=False)
    import importlib
    importlib.reload(bridge)
    assert bridge.BRIDGE_HOST == "127.0.0.1", f"Expected 127.0.0.1, got {bridge.BRIDGE_HOST}"
    assert bridge.REPOCIV_REMOTE is False


def test_remote_mode_with_token_host_is_0_0_0_0(monkeypatch):
    """With REPOCIV_REMOTE=true + REPOCIV_TOKEN, BRIDGE_HOST is 0.0.0.0."""
    monkeypatch.setenv("REPOCIV_REMOTE", "true")
    monkeypatch.setenv("REPOCIV_TOKEN", "test-token-for-remote-32-chars-min!!")
    import importlib
    importlib.reload(bridge)
    assert bridge.BRIDGE_HOST == "0.0.0.0"
    assert bridge.REPOCIV_REMOTE is True


def test_remote_mode_without_token_raises(monkeypatch):
    """With REPOCIV_REMOTE=true but no REPOCIV_TOKEN, bridge raises SystemExit."""
    monkeypatch.setenv("REPOCIV_REMOTE", "true")
    monkeypatch.setenv("REPOCIV_TOKEN", "")  # Override .env: empty = no token
    import importlib
    with pytest.raises(SystemExit):
        importlib.reload(bridge)


def test_dev_mode_works_without_token(monkeypatch):
    """Without REPOCIV_REMOTE, no token is required (dev mode)."""
    monkeypatch.delenv("REPOCIV_REMOTE", raising=False)
    monkeypatch.setenv("REPOCIV_TOKEN", "")  # Override .env: empty = dev mode
    import importlib
    importlib.reload(bridge)
    assert bridge.REPOCIV_REMOTE is False
    assert bridge.REPOCIV_TOKEN == ""  # Empty = dev mode
    assert bridge.BRIDGE_HOST == "127.0.0.1"


def test_bridge_host_env_overrides_derived_default():
    """BRIDGE_HOST env (the Docker entrypoint's contract) wins over the default."""
    with pytest.MonkeyPatch.context() as mp:
        mp.delenv("REPOCIV_REMOTE", raising=False)
        mp.setenv("REPOCIV_TOKEN", "test-token-for-remote-32-chars-min!!")
        mp.setenv("BRIDGE_HOST", "0.0.0.0")
        import importlib
        importlib.reload(bridge)
        assert bridge.BRIDGE_HOST == "0.0.0.0"
    importlib.reload(bridge)  # restore the suite baseline after the env undo


def test_bridge_host_blank_is_not_an_override():
    """A whitespace BRIDGE_HOST falls back to the derived default."""
    with pytest.MonkeyPatch.context() as mp:
        mp.delenv("REPOCIV_REMOTE", raising=False)
        mp.setenv("REPOCIV_TOKEN", "")
        mp.setenv("BRIDGE_HOST", "   ")
        import importlib
        importlib.reload(bridge)
        assert bridge.BRIDGE_HOST == "127.0.0.1"
    importlib.reload(bridge)  # restore the suite baseline after the env undo


# ─── Approval idempotency ─────────────────────────────────────────────────────

def test_approval_concurrent_requests_only_one_succeeds(monkeypatch):
    """Three simultaneous /approvals/<id>/approve requests — exactly one succeeds."""
    CMD_ID = "test-approval-idempotency-001"
    bridge._add_approval({
        "id": CMD_ID, "type": "unit_command", "target": "test-repo",
        "payload": {"unit": "MAIN", "mission": "smoke test"},
        "created_by": "user", "risk": "low",
    })

    enqueued = []
    monkeypatch.setattr(bridge._sched, "enqueue", enqueued.append)
    server, base = _start_test_server()
    results: list[dict] = []
    lock = threading.Lock()

    def do_approve():
        try:
            req = urllib.request.Request(
                f"{base}/approvals/{CMD_ID}/approve",
                data=b"{}",
                headers=_auth_headers({"Content-Type": "application/json"}),
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode())
                with lock:
                    results.append(data)
        except urllib.error.HTTPError as e:
            data = json.loads(e.read().decode())
            with lock:
                results.append(data)
        except Exception as exc:
            with lock:
                results.append({"error": str(exc)})

    try:
        threads = [threading.Thread(target=do_approve) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=20)

        ok_count = sum(1 for r in results if r.get("ok") is True)
        # A loser that arrives while the winner is still handing the command over
        # gets "already consumed" instead of "not found" (DURABLE_APPROVAL_DELIVERY.md).
        lost = [r for r in results if r.get("error") in {
            "approval not found",
            "approval already consumed; durable intent left for recovery",
        }]

        assert ok_count == 1, f"Expected exactly 1 success, got {ok_count}: {results}"
        assert len(lost) == 2, f"Expected 2 refusals, got {len(lost)}: {results}"
        assert [c.id for c in enqueued] == [CMD_ID], "the command must be queued once"
    finally:
        server.shutdown()
        server.server_close()


# ─── M1: cascade de cancel por misión sobre la cola de aprobaciones ──────────

@pytest.mark.parametrize(
    "queued,child_count", [(False, 2), (True, 2), (True, 0), (False, 0)]
)
def test_cancel_command_cascades_to_child_pendings(
    isolated_approval_store, monkeypatch, queued, child_count
):
    """Cancelling a mission command must cascade-reject its waiting_approval
    children instead of leaving them orphaned in the approval queue."""
    from server import approval_store as store

    original_config_dir = bridge.CONFIG_DIR
    messages = []
    monkeypatch.setattr(bridge._sched, "cancel", lambda _cmd_id: queued)
    monkeypatch.setattr(bridge, "send_to_repociv", messages.append)
    try:
        bridge.init_bridge_state(isolated_approval_store)
        mission_id = "mission-cascade-001"
        # Two child spawns pending under the mission + one from another mission.
        for cid in ("child-a", "child-b")[:child_count]:
            bridge._add_approval(
                {
                    "id": cid,
                    "type": "subagent_spawn",
                    "target": "MAIN",
                    "payload": {"parentMissionId": mission_id},
                    "created_by": "MAIN",
                    "risk": "high",
                }
            )
        bridge._add_approval(
            {
                "id": "child-other",
                "type": "subagent_spawn",
                "target": "MAIN",
                "payload": {"parentMissionId": "mission-other"},
                "created_by": "MAIN",
                "risk": "high",
            }
        )

        server, base = _start_test_server()
        try:
            req = urllib.request.Request(
                f"{base}/commands/{mission_id}/cancel",
                data=b"{}",
                headers=_auth_headers({"Content-Type": "application/json"}),
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=3) as resp:
                body = json.loads(resp.read().decode())
        finally:
            server.shutdown()
            server.server_close()

        assert body["ok"] is (queued or child_count > 0), body
        assert body["cascade"] == child_count, body
        expected_msg = (
            f"Comando cancelado: {mission_id}" if queued else
            f"Aprobaciones de misión canceladas: {mission_id}" if child_count else
            f"Comando no encontrado: {mission_id}"
        )
        assert messages[0]["msg"] == expected_msg
        assert messages[0]["level"] == ("warn" if body["ok"] else "info")
        assert len(messages) == (2 if child_count else 1)
        remaining = {c["id"] for c in store.get_approvals()}
        assert remaining == {"child-other"}, (
            f"cascade left orphans: {remaining} — only the other mission's "
            "pending must survive"
        )
    finally:
        bridge.init_bridge_state(original_config_dir)


def _post_empty(base, path):
    """POST with an empty body (Content-Length: 0) — the shape that the
    launch/stop/disconnect buttons send. Must NOT 400 'invalid JSON'."""
    req = urllib.request.Request(
        base + path,
        data=b"",
        method="POST",
        headers=_auth_headers({"Content-Type": "application/json"}),
    )
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def test_empty_body_post_launch_parses_as_empty_object():
    """Regression: empty-body POST used to crash json.loads -> 400 invalid JSON,
    which blocked the 'Levantar' button. Now it parses as {} and routes."""
    server, base = _start_test_server()
    try:
        status, body = _post_empty(base, "/api/wonders/nonexistent/launch")
        assert not (status == 400 and body.get("error") == "invalid JSON")
        assert status == 404
        assert body.get("code") == "unknown_wonder"
    finally:
        server.shutdown()
        server.server_close()


def test_empty_body_post_disconnect_unknown_is_404():
    server, base = _start_test_server()
    try:
        status, body = _post_empty(base, "/api/wonders/nonexistent/disconnect")
        assert not (status == 400 and body.get("error") == "invalid JSON")
        assert status == 404
    finally:
        server.shutdown()
        server.server_close()


def test_news_sources_list_shape():
    """GET /api/news/sources returns a list of {id, name, url} (plan D2)."""
    server, base = _start_test_server()
    try:
        req = urllib.request.Request(f"{base}/api/news/sources", headers=_auth_headers())
        with urllib.request.urlopen(req, timeout=3) as resp:
            data = json.loads(resp.read().decode())
        assert isinstance(data, list)
        for item in data[:3]:
            assert "id" in item and "name" in item and "url" in item
    finally:
        server.shutdown()
        server.server_close()


def test_news_source_add_requires_name_and_url():
    """Validation runs before any blogwatcher-cli call — empty body → 400, no mutation."""
    server, base = _start_test_server()
    try:
        status, body = _post_empty(base, "/api/news/sources/add")
        assert status == 400
        assert body.get("ok") is False
    finally:
        server.shutdown()
        server.server_close()


def test_news_source_remove_requires_name():
    server, base = _start_test_server()
    try:
        status, body = _post_empty(base, "/api/news/sources/remove")
        assert status == 400
        assert body.get("ok") is False
    finally:
        server.shutdown()
        server.server_close()


def _post_json(base, path, payload):
    req = urllib.request.Request(
        base + path,
        data=json.dumps(payload).encode(),
        method="POST",
        headers=_auth_headers({"Content-Type": "application/json"}),
    )
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def test_unknown_legacy_post_type_returns_404():
    server, base = _start_test_server()
    try:
        status, body = _post_json(base, "/", {"type": "totally_unknown_type"})
        assert status == 404
        assert body.get("error") == "unknown POST type: totally_unknown_type"
    finally:
        server.shutdown()
        server.server_close()

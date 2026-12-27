"""Real HTTP checks for the parameterised routes in bridge_get_routes /
bridge_post_routes. Only routes that need no user state are hit, so nothing
under the user's config dir is read or written."""

from __future__ import annotations

import json
import urllib.error
import urllib.request

import pytest

from server import bridge
from server.test_bridge_integration import _start_test_server

TOKEN = "isolated-test-token-xxxxxxxxxxxxxxxx"


@pytest.fixture
def call(monkeypatch):
    sent: list[dict] = []
    monkeypatch.setattr(bridge, "REPOCIV_TOKEN", TOKEN)
    monkeypatch.setattr(bridge, "_rate_buckets", {})
    monkeypatch.setattr(bridge, "send_to_repociv", sent.append)
    server, base = _start_test_server()

    def _call(method: str, path: str, raw: bytes | None = None):
        headers = {"X-RepoCiv-Token": TOKEN, "Content-Type": "application/json"}
        req = urllib.request.Request(base + path, data=raw, headers=headers, method=method)
        try:
            resp = urllib.request.urlopen(req, timeout=5)
        except urllib.error.HTTPError as err:
            resp = err
        with resp:
            return resp.status, json.load(resp)

    _call.sent = sent  # type: ignore[attr-defined]
    try:
        yield _call
    finally:
        server.shutdown()
        server.server_close()


def test_get_prefix_routes(call):
    assert call("GET", "/tasks/x") == (404, {"error": "invalid task path"})
    assert call("GET", "/api/external-agents/bad%20id/chat") == (
        400,
        {"error": "invalid session id"},
    )
    assert call("GET", "/api/graph-relations/evidence") == (
        400,
        {"error": "fromId and toId are required"},
    )
    assert call("GET", "/no/such/route") == (404, {"error": "not found"})


def test_post_prefix_and_legacy_routes(call):
    assert call("POST", "/tasks/x/cancel", b"{}") == (400, {"error": "invalid task key"})
    assert call("POST", "/harnesses/nope/recovery-command", b"{}") == (
        404,
        {"error": "Harness 'nope' not found"},
    )
    assert call("POST", "/api/external-agents/bad%20id/reply", b"{}") == (
        400,
        {"error": "invalid session id"},
    )
    assert call("POST", "/", b'{"type": "bogus"}') == (404, {"error": "unknown POST type: bogus"})
    assert call("POST", "/nothing", b"{}") == (404, {"error": "not found"})
    assert call("POST", "/", b"not json") == (400, {"error": "invalid JSON"})

    assert call("POST", "/", b'{"type": "tile_inspected", "cityName": "Roma"}') == (
        200,
        {"ok": True},
    )
    assert {"type": "log", "msg": "Inspeccionando: Roma", "level": "info"} in call.sent


def _raw(base: str, method: str, path: str, body: bytes = b"") -> bytes:
    """Send one request on a raw socket and return every byte until close."""
    import socket
    from urllib.parse import urlsplit

    host, port = urlsplit(base).hostname, urlsplit(base).port
    head = (
        f"{method} {path} HTTP/1.1\r\nHost: x\r\nX-RepoCiv-Token: {TOKEN}\r\n"
        f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n"
    ).encode()
    with socket.create_connection((host, port), timeout=5) as s:
        s.sendall(head + body)
        chunks = []
        while chunk := s.recv(65536):
            chunks.append(chunk)
    return b"".join(chunks)


@pytest.mark.parametrize(
    "method, path, body",
    [
        ("POST", "/api/profiles/nobody-xyz/identity", b'{"content": "x"}'),
        ("POST", "/api/wonders/nope/stop", b"{}"),
        ("POST", "/commands/abc/cancel", b"{}"),
        ("POST", "/tasks/x/cancel", b"{}"),
        ("POST", "/harnesses/nope/recovery-command", b"{}"),
        ("POST", "/api/external-agents/bad%20id/reply", b"{}"),
        ("POST", "/", b'{"type": "tile_inspected", "cityName": "Roma"}'),
        ("GET", "/harnesses/nope", b""),
        ("GET", "/tasks/x", b""),
        ("GET", "/api/external-agents/bad%20id/chat", b""),
        ("GET", "/api/graph-relations/evidence", b""),
    ],
)
def test_each_prefix_route_writes_exactly_one_response(monkeypatch, method, path, body):
    """A branch that answers but forgets to report it would fall through and
    append a second (404) response to the same connection."""
    monkeypatch.setattr(bridge, "REPOCIV_TOKEN", TOKEN)
    monkeypatch.setattr(bridge, "_rate_buckets", {})
    monkeypatch.setattr(bridge, "send_to_repociv", lambda event: None)
    server, base = _start_test_server()
    try:
        raw = _raw(base, method, path, body)
    finally:
        server.shutdown()
        server.server_close()
    assert raw.count(b"HTTP/1.") == 1, raw[:600]

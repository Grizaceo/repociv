"""Tests for bridge CORS allowed-origins builder (F2.2 — WSL2 / Tailscale).

The CORS allowlist is a frozen set at module import time, but the
build logic is exposed via ``_build_allowed_origins()`` so we can
test it without reloading ``server.bridge`` (which would invalidate
the class identity of ``WonderLauncherError`` for sibling tests).
"""

from __future__ import annotations

from server.bridge import _build_allowed_origins


def test_default_local_origins():
    out = _build_allowed_origins(port=5273, remote=False, remote_origin="", extra_origins="")
    assert "http://localhost:5273" in out
    assert "http://127.0.0.1:5273" in out
    assert len(out) == 2


def test_cors_origins_env_adds_extra():
    """F2.2 regression: WSL2 IP must be accepted without enabling remote."""
    out = _build_allowed_origins(
        port=5273,
        remote=False,
        remote_origin="",
        extra_origins="http://100.123.206.92:5273",
    )
    assert "http://100.123.206.92:5273" in out
    assert "http://localhost:5273" in out
    assert "http://127.0.0.1:5273" in out


def test_cors_origins_env_multiple():
    """F2.2: comma-separated extra origins."""
    out = _build_allowed_origins(
        port=5273,
        remote=False,
        remote_origin="",
        extra_origins=("http://100.123.206.92:5273, http://my-tailscale-host.ts.net:5273"),
    )
    assert "http://100.123.206.92:5273" in out
    assert "http://my-tailscale-host.ts.net:5273" in out


def test_cors_origins_env_strips_whitespace():
    """F2.2: trailing/leading whitespace per origin is trimmed."""
    out = _build_allowed_origins(
        port=5273,
        remote=False,
        remote_origin="",
        extra_origins="  http://100.123.206.92:5273  ",
    )
    assert "http://100.123.206.92:5273" in out


def test_remote_mode_with_remote_origin():
    """REPOCIV_REMOTE_ORIGIN still works (existing behavior)."""
    out = _build_allowed_origins(
        port=5273,
        remote=True,
        remote_origin="https://foo.example.com:5273",
        extra_origins="",
    )
    assert "https://foo.example.com:5273" in out
    # Localhost pair is still added (so Vite dev proxy works)
    assert "http://localhost:5273" in out
    assert "http://127.0.0.1:5273" in out


def test_remote_mode_without_remote_origin_uses_localhost():
    """REPOCIV_REMOTE without REMOTE_ORIGIN falls back to localhost pair."""
    out = _build_allowed_origins(
        port=5273,
        remote=True,
        remote_origin="",
        extra_origins="",
    )
    # Only the localhost pair (not the REMOTE_ORIGIN)
    assert "http://localhost:5273" in out
    assert "http://127.0.0.1:5273" in out
    assert len(out) == 2


def test_remote_mode_combined_with_extra_origins():
    """F2.2: REMOTE_ORIGIN + extra_origins both work together."""
    out = _build_allowed_origins(
        port=5273,
        remote=True,
        remote_origin="https://foo.example.com:5273",
        extra_origins="http://100.123.206.92:5273",
    )
    assert "https://foo.example.com:5273" in out
    assert "http://100.123.206.92:5273" in out
    assert "http://localhost:5273" in out
    assert len(out) == 4


# ─── The handler itself ──────────────────────────────────────────────────────
# The builder tests above never reach BridgeHandler._cors; a handler that
# echoed any Origin passed the whole suite. These pin the header it sends.
import urllib.error  # noqa: E402
import urllib.request  # noqa: E402

import pytest  # noqa: E402

from server import bridge  # noqa: E402
from server.test_bridge_integration import _start_test_server  # noqa: E402


@pytest.fixture
def base(monkeypatch):
    monkeypatch.setattr(bridge, "_ALLOWED_ORIGINS", {"http://localhost:5273", "http://100.64.0.7:5273"})
    monkeypatch.setattr(bridge, "REPOCIV_PORT", 5273)
    server, url = _start_test_server()
    try:
        yield url
    finally:
        server.shutdown()
        server.server_close()


def _acao(url: str, origin: str | None, method: str = "GET") -> str | None:
    headers = {"Origin": origin} if origin else {}
    req = urllib.request.Request(url, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=3) as resp:
        return resp.headers.get("Access-Control-Allow-Origin")


@pytest.mark.parametrize("origin", ["http://localhost:5273", "http://100.64.0.7:5273"])
def test_handler_echoes_allowlisted_origin(base, origin):
    assert _acao(f"{base}/health", origin) == origin
    assert _acao(f"{base}/health", origin, method="OPTIONS") == origin


@pytest.mark.parametrize("origin", ["http://evil.example", "http://localhost:9999", "null", None])
def test_handler_never_echoes_other_origins(base, origin):
    for method in ("GET", "OPTIONS"):
        got = _acao(f"{base}/health", origin, method=method)
        assert got == "http://localhost:5273"


# ─── Foreign pages against the auth-off bridge ───────────────────────────────


@pytest.mark.parametrize(
    ("method", "headers", "refused"),
    [
        ("POST", {"Origin": "https://evil.example"}, True),
        ("POST", {"Origin": "null"}, True),
        ("GET", {"Host": "evil.example:5274"}, True),  # DNS rebinding
        ("POST", {"Origin": "http://localhost:5273"}, False),
        ("POST", {}, False),
        ("GET", {"Host": "localhost:5274"}, False),
    ],
)
def test_auth_off_bridge_only_answers_local_clients(base, monkeypatch, method, headers, refused):
    monkeypatch.setattr(bridge, "REPOCIV_TOKEN", "")
    path, body = ("/commands", b"{}") if method == "POST" else ("/missions", None)
    req = urllib.request.Request(base + path, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            status = resp.status
    except urllib.error.HTTPError as err:
        status = err.code
    assert (status == 401) is refused

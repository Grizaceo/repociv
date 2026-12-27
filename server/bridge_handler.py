"""HTTP request handler for the bridge (BridgeHandler): CORS, token auth, rate limit, body parsing and response helpers, plus dispatch to the route tables. Prefix routes live in bridge_get_routes / bridge_post_routes. Shared state and config are read through server/bridge at call time, so tests that patch bridge.* keep working."""

from __future__ import annotations

import hmac
import json
import queue
from http.server import BaseHTTPRequestHandler
from typing import Any
from urllib.parse import urlsplit

from server import endpoint_usage as _endpoint_usage
from server.routes import registry as _registry
from server.sse_server import _register_sse_client, _unregister_sse_client


class BridgeHandler(BaseHTTPRequestHandler):
    def _origin(self) -> str:
        return self.headers.get("Origin", "")

    def _cors(self) -> None:
        # _ALLOWED_ORIGINS is always a concrete set (localhost pair, or the
        # configured REPOCIV_REMOTE_ORIGIN). We never emit a wildcard ACAO:
        # auth is token-based and credentials/headers depend on a known origin.
        origin = self._origin()
        if origin in _b._ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
        else:
            # Fallback for non-browser clients / curl (no/Origin not allowed):
            # reflect the canonical localhost origin, never the caller's.
            self.send_header("Access-Control-Allow-Origin", f"http://localhost:{_b.REPOCIV_PORT}")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-RepoCiv-Token")
        self.send_header("Vary", "Origin")

    def _check_token(self) -> bool:
        """True for a valid token or, with no token configured, a local client."""
        if not _b.REPOCIV_TOKEN:
            return not self._from_foreign_page()
        received = self.headers.get("X-RepoCiv-Token", "")
        # Constant-time comparison to avoid a timing oracle on the token
        # (relevant when REPOCIV_REMOTE=true exposes auth over the network).
        return hmac.compare_digest(received.encode("utf-8"), _b.REPOCIV_TOKEN.encode("utf-8"))

    def _from_foreign_page(self) -> bool:
        """A web page from another site is behind this request.

        CORS only hides the answer: the browser still sends a cross-site POST,
        so with auth off any page the user visited could queue commands. A
        rebound DNS name shows up in Host instead of Origin. With a token this
        is moot: a page cannot set X-RepoCiv-Token without a preflight.
        """
        origin = self._origin()
        if origin and origin not in _b._ALLOWED_ORIGINS:
            return True
        host = urlsplit(f"//{self.headers.get('Host', '')}").hostname
        allowed = {"localhost", "127.0.0.1", "::1"}
        allowed.update(urlsplit(o).hostname or "" for o in _b._ALLOWED_ORIGINS)
        return host is not None and host not in allowed

    def _client_ip(self) -> str:
        return self.client_address[0] if self.client_address else "unknown"

    def _rate_limited(self) -> bool:
        return not _b._rate_check(
            self._client_ip(), position=self.path.split("?", 1)[0] == "/api/agent-events"
        )

    def do_OPTIONS(self) -> None:
        self.send_response(200)
        self._cors()
        self.end_headers()

    def _parse_qs(self) -> dict[str, str]:
        """Parse query string into a flat dict, URL-decoding values."""
        params: dict[str, str] = {}
        qs = self.path.split("?", 1)[1] if "?" in self.path else ""
        for part in qs.split("&"):
            if "=" in part:
                k, _, v = part.partition("=")
                params[k] = v
        # URL-decode values
        import urllib.parse as _up

        decoded: dict[str, str] = {}
        for k, v in params.items():
            decoded[k] = _up.unquote_plus(v)
        return decoded

    def _respond(self, status: int, data: Any) -> None:
        """Write a JSON response with CORS headers."""
        _endpoint_usage.record(self.command, self.path, status)
        if status == 200:
            self._json(data, record_usage=False)
        else:
            payload = json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self._cors()
            self.end_headers()
            self.wfile.write(payload)

    def _err_json(self, status: int, error: str) -> None:
        """Write a plain error JSON response with Content-Type set."""
        _endpoint_usage.record(self.command, self.path, status)
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self._cors()
        self.end_headers()
        self.wfile.write(json.dumps({"error": error}).encode())

    def do_GET(self) -> None:
        path = self.path.split("?")[0]
        if self.headers.get("X-RepoCiv-Client", "") == "mcp":
            _b.mark_mcp_seen()
        params = self._parse_qs()
        ctx: dict[str, Any] = {"params": params}

        # Health and ready endpoints are exempt from token auth (used by monitors)
        if path not in ("/health", "/ready") and not self._check_token():
            # EventSource cannot send custom headers — accept the token via
            # query param for the SSE stream only.
            sse_token_ok = (
                path == "/events"
                and bool(_b.REPOCIV_TOKEN)
                and hmac.compare_digest(
                    params.get("token", "").encode("utf-8"),
                    _b.REPOCIV_TOKEN.encode("utf-8"),
                )
            )
            if not sse_token_ok:
                self._err_json(401, "unauthorized")
                return

        # ── Simple exact-match GET routes (table: routes/registry.py) ──────────
        if path in _registry.GET_EXACT:
            status, body = _registry.GET_EXACT[path](ctx)
            self._respond(status, body)
            return

        # ── SSE stream ────────────────────────────────────────────────────────
        if path == "/events":
            accept = self.headers.get("Accept", "")
            if "text/event-stream" in accept:
                _endpoint_usage.record("GET", self.path, 200)
                self._sse_stream()
                return
            try:
                since = float(params.get("since", "0"))
            except Exception:
                since = 0.0
            self._json(_b._es.read_events(since=since))
            return

        # ── Parameterised / prefix GET routes (bridge_get_routes.py) ──────────
        if dispatch_get_prefix(self, path, params, ctx):
            return

        self._err_json(404, "not found")

    def do_POST(self) -> None:
        origins = self.headers.get_all("Origin")
        if origins and (len(origins) != 1 or origins[0] not in _b._ALLOWED_ORIGINS):
            self._err_json(403, "origin_not_allowed")
            return

        # Telemetry can change another session's placement; never allow an
        # auth-off dev bridge to accept these writes (even on loopback).
        if self.path.split("?", 1)[0] == "/api/agent-events" and not _b.REPOCIV_TOKEN:
            self._err_json(503, "position_auth_required")
            return

        # Token auth first: an unauthenticated caller must not be able to
        # consume another IP's rate-limit budget (or trip the limiter at all).
        if not self._check_token():
            self._err_json(401, "unauthorized")
            return

        if self.headers.get("X-RepoCiv-Client", "") == "mcp":
            _b.mark_mcp_seen()

        if self._rate_limited():
            self._err_json(429, "rate limited")
            return

        # Body size guard — tolerate a missing/garbage Content-Length header
        # instead of crashing with an unhandled ValueError (500).
        try:
            length = int(self.headers.get("Content-Length", 0))
        except (TypeError, ValueError):
            self._err_json(400, "invalid Content-Length")
            return
        if length < 0 or length > _b._MAX_BODY:
            self._err_json(413, "payload too large")
            return

        raw = self.rfile.read(length) if length else b""
        if not raw or not raw.strip():
            # Empty body is valid for endpoints that take their args from the
            # URL (e.g. POST /api/wonders/{id}/launch|stop|disconnect). Treat it
            # as an empty object instead of a 400 "invalid JSON".
            body = {}
        else:
            try:
                body = json.loads(raw)
            except Exception:
                request_path = self.path.split("?")[0]
                is_external_chat = request_path.startswith(
                    "/api/external-agents/"
                ) and request_path.endswith("/chat")
                self._err_json(400, "invalid_json" if is_external_chat else "invalid JSON")
                return

        path = self.path.split("?")[0]

        # ── Simple exact-match POST routes (table: routes/registry.py) ─────────
        if path in _registry.POST_EXACT:
            status, resp = _registry.POST_EXACT[path](body, {})
            self._respond(status, resp)
            return

        if dispatch_post_prefix(self, path, body):
            return

        t = body.get("type")
        self._err_json(404, f"unknown POST type: {t}" if t else "not found")

    def _sse_stream(self) -> None:
        client: queue.Queue[dict[str, Any] | None] = queue.Queue()
        _register_sse_client(client)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self._cors()
        self.end_headers()
        self.wfile.write(b'data: {"type":"ping"}\n\n')
        self.wfile.flush()
        try:
            while True:
                try:
                    event = client.get(timeout=15)
                except queue.Empty:
                    event = {"type": "ping"}
                if event is None:
                    break
                payload = json.dumps(event).encode()
                self.wfile.write(b"data: " + payload + b"\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            pass
        finally:
            _unregister_sse_client(client)

    def _json(self, data: Any, *, record_usage: bool = True) -> None:
        if record_usage:
            _endpoint_usage.record(self.command, self.path, 200)
        payload = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self._cors()
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_args) -> None:
        pass


# Imported last on purpose: server.bridge imports this module while it loads,
# and every bridge name is looked up through `_b` at call time (so tests that
# patch bridge.* and state rebound by init_bridge_state keep working).
from server import bridge as _b  # noqa: E402
from server.bridge_get_routes import dispatch_get_prefix  # noqa: E402
from server.bridge_post_routes import dispatch_post_prefix  # noqa: E402

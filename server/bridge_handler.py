"""HTTP request handler for the bridge (BridgeHandler): CORS, token auth, rate limit, body parsing and response helpers, plus dispatch to the route tables. Prefix routes live in bridge_get_routes / bridge_post_routes. Shared state and config are read through server/bridge at call time, so tests that patch bridge.* keep working."""

from __future__ import annotations

import hmac
import json
import queue
import uuid
from http.server import BaseHTTPRequestHandler
from typing import Any
from urllib.parse import unquote

from server import approval_store as _approval_store
from server import endpoint_usage as _endpoint_usage
from server import harness_registry as _hr
from server import http_routes as _routes
from server import recovery as _recovery
from server import task_orchestrator as _to
from server.command_schema import CommandValidationError, validate_command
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
        """Return True if the request carries a valid token (or token is not configured)."""
        if not _b.REPOCIV_TOKEN:
            return True  # auth disabled in dev
        received = self.headers.get("X-RepoCiv-Token", "")
        # Constant-time comparison to avoid a timing oracle on the token
        # (relevant when REPOCIV_REMOTE=true exposes auth over the network).
        return hmac.compare_digest(received.encode("utf-8"), _b.REPOCIV_TOKEN.encode("utf-8"))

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

        # ── Prefix-match GET routes ────────────────────────────────────────────
        if path.startswith("/harnesses/"):
            ctx["harness_id"] = path.split("/", 2)[2]
            status, body = _routes.get_harness_by_id(ctx)
            self._respond(status, body)
            return

        # ── External agent chat / resume (Suvadu, on demand) ───────────────────
        for suffix, handler in (
            ("/chat", _routes.get_external_agent_chat),
            ("/resume", _routes.get_external_agent_resume),
        ):
            if path.startswith("/api/external-agents/") and path.endswith(suffix):
                session_id = unquote(path[len("/api/external-agents/") : -len(suffix)])
                if not _b._EXTERNAL_SESSION_RE.match(session_id):
                    self._err_json(400, "invalid session id")
                    return
                ctx["session_id"] = session_id
                status, body = handler(ctx)
                self._respond(status, body)
                return

        if path.startswith("/api/wonders/") or path.startswith("/wonders/"):
            # Canonical: /api/wonders/{id}[/health|launch-status]; legacy: /wonders/{id}[...]
            prefix = "/api/wonders/" if path.startswith("/api/wonders/") else "/wonders/"
            rest = path[len(prefix) :]
            parts = rest.split("/")
            if len(parts) >= 2 and parts[1] == "health":
                status, body = _routes.get_wonder_health({"wonder_id": parts[0]})
                self._respond(status, body)
                return
            if len(parts) >= 2 and parts[1] == "launch-status":
                status, body = _routes.get_wonder_launch_status({"wonder_id": parts[0]})
                self._respond(status, body)
                return
            if parts[0]:
                status, body = _routes.get_wonder_by_id({"wonder_id": parts[0]})
                self._respond(status, body)
                return

        if path.startswith("/tasks/"):
            parts = path.split("/")[2:]
            if len(parts) >= 3 and parts[2] == "circuit-status":
                ctx["repo"], ctx["issue_id"], ctx["circuit"] = parts[0], parts[1], True
            elif len(parts) >= 2:
                ctx["repo"], ctx["issue_id"], ctx["circuit"] = parts[0], parts[1], False
            else:
                self._err_json(404, "invalid task path")
                return
            status, body = _routes.get_task_by_key(ctx)
            self._respond(status, body)
            return

        # ── Mission tree (subagent swarm log) ────────────────────────────────
        if path.startswith("/missions/") and path.endswith("/tree"):
            mission_id = path[len("/missions/") : path.rfind("/tree")]
            if mission_id:
                ctx["mission_id"] = mission_id
                status, body = _routes.get_mission_tree(ctx)
                self._respond(status, body)
                return

        # ── Foreign relations report by ID ─────────────────────────────────────
        if path.startswith("/api/foreign/reports/"):
            parts = path.split("/")
            if len(parts) >= 5:
                report_id = parts[4]
                status, body = _routes.get_report_by_id({"report_id": report_id})
                self._respond(status, body)
                return

        # ── Graph relations evidence / refresh ──────────────────────────────────
        if path == "/api/graph-relations/evidence":
            status, body = _routes.get_graph_relations_evidence(ctx)
            self._respond(status, body)
            return
        if path.startswith("/api/graph-relations/"):
            parts = path.split("/")
            if len(parts) >= 5 and parts[4] == "evidence":
                ctx["from_id"] = parts[5] if len(parts) > 5 else ""
                ctx["to_id"] = params.get("toId", "")
                status, body = _routes.get_graph_relations_evidence(ctx)
                self._respond(status, body)
                return

        # ── Profile identity / harness-options ──────────────────────────────────
        if path == "/api/harness-profiles":
            status, body = _routes.get_harness_profiles(ctx)
            self._respond(status, body)
            return
        # ── Bot Mode roster (read-only; ➕ Bot spawner + grid avatars) ──
        if path == "/api/roster":
            status, body = _routes.get_roster(ctx)
            self._respond(status, body)
            return
        if path.startswith("/api/roster/asset/"):
            asset = path[len("/api/roster/asset/") :]
            ctx["asset"] = asset
            status, payload = _routes.get_roster_asset(ctx)
            if status == 200 and isinstance(payload, (bytes, bytearray)):
                self.send_response(200)
                ctype = "image/png"
                if asset.endswith(".webp"):
                    ctype = "image/webp"
                self.send_header("Content-Type", ctype)
                self._cors()
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(bytes(payload))
                return
            self._respond(status, payload if isinstance(payload, dict) else {"error": "not found"})
            return
        if path.startswith("/api/profiles/"):
            parts = path.split("/")  # ['', 'api', 'profiles', '<name>', '<sub>']
            if len(parts) >= 5 and parts[4] == "identity":
                ctx["params"] = {"name": parts[3]}
                status, body = _routes.get_profile_identity(ctx)
                self._respond(status, body)
                return
            if len(parts) >= 5 and parts[4] == "harness-options":
                ctx["params"] = {"name": parts[3]}
                status, body = _routes.get_profile_harness_options(ctx)
                self._respond(status, body)
                return

        # ── File tree API for local view ──────────────────────────────────────────
        if path.startswith("/api/files/"):
            repo_id = path[len("/api/files/") :].split("/")[0]
            if repo_id:
                ctx["path"] = self.path  # full path for extraction
                ctx["repo_path"] = ""  # will be resolved from repo_id
                status, body = _routes.get_repo_file_tree(ctx)
                self._respond(status, body)
                return

        self._err_json(404, "not found")

    def do_POST(self) -> None:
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

        # ── Profile identity write ────────────────────────────────────────────
        if path.startswith("/api/profiles/") and path.endswith("/identity"):
            parts = path.split("/")  # ['', 'api', 'profiles', '<name>', 'identity']
            if len(parts) >= 5:
                pctx = {"params": {"name": parts[3]}}
                status, resp = _routes.post_profile_identity(body, pctx)
                self._respond(status, resp)
                return

        # ─── Wonder auto-start (F2) ─────────────────────────────────────────────
        if path.startswith("/api/wonders/") or path.startswith("/wonders/"):
            prefix = "/api/wonders/" if path.startswith("/api/wonders/") else "/wonders/"
            rest = path[len(prefix) :]
            parts = rest.split("/")
            if len(parts) >= 2 and parts[1] == "launch":
                status, resp = _routes.post_wonder_launch(body, {"wonder_id": parts[0]})
                self._respond(status, resp)
                return
            if len(parts) >= 2 and parts[1] == "stop":
                status, resp = _routes.post_wonder_stop(body, {"wonder_id": parts[0]})
                self._respond(status, resp)
                return
            if len(parts) >= 2 and parts[1] == "disconnect":
                status, resp = _routes.post_wonder_disconnect(body, {"wonder_id": parts[0]})
                self._respond(status, resp)
                return

        # ── Own session close (explicit retire of an own-session unit) ────────
        if path.startswith("/api/own-sessions/") and path.endswith("/close"):
            unit_id = unquote(path[len("/api/own-sessions/") : -len("/close")])
            status, resp = _routes.post_own_session_close(body, {"params": {"unit": unit_id}})
            self._respond(status, resp)
            return

        # ── External live chat (transport selected from server-side snapshot) ──
        if path.startswith("/api/external-agents/") and path.endswith("/chat"):
            session_id = unquote(path[len("/api/external-agents/") : -len("/chat")])
            if not _b._EXTERNAL_SESSION_RE.match(session_id):
                self._err_json(400, "invalid session id")
                return
            status, resp = _routes.post_external_agent_chat(body, {"session_id": session_id})
            self._respond(status, resp)
            return

        # ── External agent reply (one turn over a foreign session) ─────────────
        if path.startswith("/api/external-agents/") and path.endswith("/reply"):
            session_id = unquote(path[len("/api/external-agents/") : -len("/reply")])
            if not _b._EXTERNAL_SESSION_RE.match(session_id):
                self._err_json(400, "invalid session id")
                return
            status, resp = _routes.post_external_agent_reply(body, {"session_id": session_id})
            self._respond(status, resp)
            return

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
            self._json({"ok": cancelled, "commandId": cmd_id, "cascade": len(cascade)})
            return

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
                    self._err_json(400, "invalid task key")
                    return
            cancelled = _to.cancel_task(task_repo, task_issue)
            self._json({"ok": cancelled, "key": f"{task_repo}::{task_issue}"})
            return

        # ─── Approval endpoints ───────────────────────────────────────────────
        if path.startswith("/approvals/") and path.endswith("/approve"):
            cmd_id = path.split("/")[2]
            self._json(_approval_store.resolve_approval(cmd_id, approved=True))
            return

        if path.startswith("/approvals/") and path.endswith("/reject"):
            cmd_id = path.split("/")[2]
            self._json(
                _approval_store.resolve_approval(
                    cmd_id, approved=False, reject_reason="user rejected"
                )
            )
            return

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
                self._json({"ok": False, "error": str(e)})
                return
            self._json({"ok": True})
            return

        if t == "tile_inspected":
            city_name = body.get("cityName", "")
            _b.send_to_repociv(
                {"type": "log", "msg": f"Inspeccionando: {city_name}", "level": "info"}
            )
            self._json({"ok": True})
            return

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
                self._json({"ok": False, "error": str(e)})
                return
            self._json({"ok": True})
            return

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
            self._json({"ok": True})
            return

        if t == "discover_rest_area":
            ra_id = body.get("restAreaId", f"ra-{uuid.uuid4().hex[:6]}")
            area = _b.discover_rest_area(
                ra_id, body.get("roomId", ""), tuple(body.get("coord", [0, 0]))
            )
            _b.send_to_repociv({"type": "rest_area_discovered", "restArea": area})
            self._json({"ok": True})
            return

        # ─── Recovery command ─────────────────────────────────────────────────────
        # POST /harnesses/<id>/recovery-command
        if path.startswith("/harnesses/") and path.endswith("/recovery-command"):
            parts = path.split("/")
            if len(parts) >= 3:
                harness_id = parts[2]
                harness = _hr.get_harness(harness_id)
                if harness is None:
                    self._err_json(404, f"Harness '{harness_id}' not found")
                    return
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
                self._json(plan)
                return

        if t == "enter_rest_area":
            unit_id = body.get("unit", "")
            ra_id = body.get("restAreaId", "")
            ok = _b.enter_rest_area(unit_id, ra_id)
            if ok:
                _b.send_to_repociv(
                    {"type": "rest_area_entered", "unit": unit_id, "restAreaId": ra_id}
                )
            else:
                _b.send_to_repociv(
                    {"type": "log", "msg": f"Rest area {ra_id} llena o no existe", "level": "warn"}
                )
            self._json({"ok": ok})
            return

        if t == "exit_rest_area":
            unit_id = body.get("unit", "")
            _b.exit_rest_area(unit_id)
            _b.send_to_repociv({"type": "rest_area_exited", "unit": unit_id, "restAreaId": ""})
            self._json({"ok": True})
            return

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

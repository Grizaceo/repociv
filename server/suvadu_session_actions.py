"""On-demand actions over one listed external session: chat transcript, live
chat, resume command and one-turn reply. Mixed into ``ExternalAgentTracker``
(suvadu_tracker.py); these run on HTTP threads, never on the poll loop."""

from __future__ import annotations

import threading
from dataclasses import replace
from typing import Any

from server import session_reply, session_resume
from server.suvadu_parse import Observation, SourceError
from server.suvadu_source import AgentSource


class SessionActions:
    """Needs the tracker's lock, listed sessions, rows and sources."""

    _lock: threading.Lock
    _listed: dict[str, Observation]
    _rows: list[dict[str, Any]]
    _sources: dict[str, AgentSource]
    _live_chat_router: Any

    def observation(self, session_id: str) -> Observation | None:
        """Return a detached immutable snapshot for server-side routing."""
        with self._lock:
            obs = self._listed.get(session_id)
        return replace(obs) if obs is not None else None

    def send_live_chat(
        self, session_id: str, text: Any, request_id: str
    ) -> tuple[int, dict[str, Any]]:
        obs = self.observation(session_id)
        if obs is None:
            return 404, {"error": "unknown_session", "sessionId": session_id}
        if self._live_chat_router is None:
            from server.live_session_chat import default_router

            self._live_chat_router = default_router()
        from server.live_session_chat import ChatError

        try:
            result = self._live_chat_router.send(obs, text, request_id)
        except ChatError as exc:
            return exc.status, {"error": exc.code, "sessionId": session_id}
        return 202, result.to_dict()

    # -- resume (on demand: the command, never the run) ----------------------
    def resume(self, session_id: str) -> tuple[int, dict[str, Any]]:
        """How to pick this session back up in a terminal (server/session_resume.py)."""
        with self._lock:
            obs = self._listed.get(session_id)
        if obs is None:
            return 404, {"error": "unknown_session"}
        hermes = self._sources.get("hermes")
        body = session_resume.plan(
            agent=obs.agent,
            native_id=obs.native_id,
            cwd=obs.cwd,
            profile=obs.profile,
            live=obs.live,
            hermes_home=getattr(hermes, "home", "~/.hermes"),
            ended=obs.ended,
        )
        body["sessionId"] = session_id
        return 200, body

    # -- reply (one turn over a session RepoCiv does not own) ----------------
    def reply(self, session_id: str, text: str) -> tuple[int, dict[str, Any]]:
        """Run one turn with the user's message (server/session_reply.py).

        The session's own model is left alone: resuming a thread and silently
        switching its model would be a surprise, not a feature."""
        with self._lock:
            obs = self._listed.get(session_id)
        if obs is None:
            return 404, {"error": "unknown_session"}
        hermes = self._sources.get("hermes")
        try:
            spec = session_reply.build(
                agent=obs.agent,
                native_id=obs.native_id,
                cwd=obs.cwd,
                text=text,
                profile=obs.profile,
                live=obs.live,
                hermes_home=getattr(hermes, "home", "~/.hermes"),
                ended=obs.ended,
            )
            run = session_reply.start(session_id, spec)
        except session_reply.ReplyRefused as exc:
            code = str(exc)
            status = 409 if code in ("session_is_live", "already_running") else 400
            return status, {"error": code, "sessionId": session_id}
        return 202, {"sessionId": session_id, **run}

    def reply_status(self, session_id: str) -> dict[str, Any] | None:
        return session_reply.status(session_id)

    # -- chat (on demand, never broadcast) -----------------------------------
    def _listed_source(self, session_id: str) -> tuple[Observation, AgentSource] | None:
        with self._lock:
            obs = self._listed.get(session_id)
        source = self._sources.get(obs.source) if obs is not None else None
        return (obs, source) if obs is not None and source is not None else None

    def refresh_transcript(self, session_id: str) -> str:
        """Ask the session's source for a fresher chat (Suvadu re-imports)."""
        found = self._listed_source(session_id)
        if found is None:
            return "unknown_session"
        obs, source = found
        try:
            return source.refresh(obs)
        except Exception:
            return "failed"

    def chat(
        self, session_id: str, *, limit: int = 80, refresh: bool = False
    ) -> tuple[int, dict[str, Any]]:
        """Last ``limit`` chat messages of a listed session, oldest first."""
        with self._lock:
            row = next((dict(r) for r in self._rows if r["sessionId"] == session_id), None)
        found = self._listed_source(session_id)
        if row is None or found is None:
            return 404, {"error": "unknown_session", "sessionId": session_id}
        obs, source = found
        limit = max(1, min(limit, 400))
        body: dict[str, Any] = {
            "session": row,
            "messages": [],
            "hasMore": False,
            "available": False,
        }
        if refresh:
            body["refresh"] = self.refresh_transcript(session_id)
        try:
            body.update(source.chat(obs, limit=limit))
        except SourceError as exc:
            body["error"] = str(exc)  # e.g. not imported yet, db locked
        except Exception:
            body["error"] = "unexpected"
        # The composer polls this endpoint anyway: it is where it learns whether
        # the turn RepoCiv started is still running, and how it ended.
        last_reply = session_reply.status(session_id)
        if last_reply is not None:
            body["lastReply"] = last_reply
        return 200, body

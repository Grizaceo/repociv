"""Where external agent sessions come from: the ``AgentSource`` protocol and
the Suvadu source (``suv agent sessions`` plus the live ``suv history``
heartbeat). Moved out of suvadu_tracker.py, which re-exports every name."""

from __future__ import annotations

import json
import os
import time
from dataclasses import replace
from typing import Any, Callable, Protocol

from server import claude_transcript, transcript_work
from server.suvadu_parse import (
    _CHAT_ROLES,
    _EVENT_PAGE,
    _HISTORY_LIMIT,
    _IMPORT_MIN_INTERVAL_S,
    _MAX_EVENT_PAGES,
    _SESSIONS_LIMIT,
    Observation,
    RunFn,
    SuvaduError,
    _as_int,
    _native_of,
    _str,
    merge,
    parse_history,
    parse_sessions,
)
from server.suvadu_places import transcript_path


def _chat_message(event: Any) -> dict[str, Any] | None:
    """Suvadu prompt/response event → chat message; everything else → None."""
    if not isinstance(event, dict):
        return None
    role = _CHAT_ROLES.get(_str(event.get("kind")))
    data = event.get("data")
    if role is None or not isinstance(data, dict) or not isinstance(data.get("text"), str):
        return None
    return {
        "role": role,
        "text": data["text"],
        "at": _as_int(event.get("at")),
        "truncated": bool(data.get("truncated")),
        "turn": _str(event.get("turn_id")) or None,
    }


# ─── Sources ─────────────────────────────────────────────────────────────────
class AgentSource(Protocol):
    """Where external sessions come from. ``poll`` runs on the tracker thread;
    ``refresh`` / ``chat`` run on HTTP threads, only for sessions the tracker
    listed."""

    name: str

    def poll(self) -> list[Observation]:
        """Sessions seen now (metadata only). Raises SourceError when unreadable."""
        ...

    def status(self) -> dict[str, Any]:
        """Source-specific health fields for /health — no session data."""
        ...

    def refresh(self, obs: Observation) -> str:
        """Make the source's copy of the chat fresher, if it needs that."""
        ...

    def chat(self, obs: Observation, *, limit: int) -> dict[str, Any]:
        """``{"messages", "hasMore", "available"[, "error"]}``, oldest first.
        May raise SourceError."""
        ...


class SuvaduSource:
    """``suv agent sessions`` plus the live ``suv history`` heartbeat."""

    name = "suvadu"

    def __init__(
        self,
        run: RunFn,
        clock: Callable[[], float] = time.time,
        *,
        owned_ids: Callable[[], frozenset[str]] = frozenset,
        home: str | None = None,
    ) -> None:
        """``owned_ids``: native ids of the Claude sessions RepoCiv launched
        itself (server/claude_sessions.py) — their mission unit already shows them.
        ``home``: where the native transcripts live (default ~)."""
        self._run = run
        self._clock = clock
        self._owned_ids = owned_ids
        self._home = home
        self._heartbeat: bool | None = None
        self._imported_at: dict[str, float] = {}
        # session → (transcript path or None, last activity when it was looked up)
        self._transcripts: dict[str, tuple[str | None, int]] = {}
        # transcript path → ((mtime_ns, size), work dirs): re-read only when it changes
        self._work: dict[str, tuple[tuple[int, int], tuple[str, ...]]] = {}

    def poll(self) -> list[Observation]:
        self._heartbeat = None
        sessions = parse_sessions(self._run(["agent", "sessions", "--limit", str(_SESSIONS_LIMIT)]))
        try:
            beats = parse_history(
                self._run(["history", "--executor", "agent", "--json", "-n", str(_HISTORY_LIMIT)])
            )
        except Exception:
            beats, self._heartbeat = {}, False
        else:
            self._heartbeat = True
        observations = merge(sessions, beats)
        try:
            owned = self._owned_ids()
        except Exception:
            owned = frozenset()
        if owned:

            def mine(session: str | None) -> bool:
                return bool(session) and (session in owned or _native_of(session or "") in owned)

            # Skip RepoCiv's own missions and the subagents they spawned.
            observations = [
                obs
                for obs in observations
                if obs.native_id not in owned and not mine(obs.parent_id)
            ]
        return self._with_work_dirs(observations)

    def _with_work_dirs(self, observations: list[Observation]) -> list[Observation]:
        """Attach the folders each session's transcript says it works in."""
        work: dict[str, tuple[tuple[int, int], tuple[str, ...]]] = {}
        out: list[Observation] = []
        for obs in observations:
            path = self._transcript(obs)
            try:
                st = os.stat(path) if path else None
            except OSError:
                st = None
            if path is None or st is None:
                out.append(obs)
                continue
            stamp = (st.st_mtime_ns, st.st_size)
            memo = self._work.get(path)
            if memo is None or memo[0] != stamp:
                memo = (stamp, transcript_work.transcript_work_dirs(obs.agent, path))
            work[path] = memo
            out.append(replace(obs, work_dirs=memo[1]))
        # Sessions (and transcripts) gone from the list drop out of both caches.
        self._work = work
        self._transcripts = {
            o.session_id: t for o in observations if (t := self._transcripts.get(o.session_id))
        }
        return out

    def _transcript(self, obs: Observation) -> str | None:
        """Cached :func:`transcript_path`; a miss is retried once the session moves on."""
        known = self._transcripts.get(obs.session_id)
        if known is not None and (known[0] is not None or known[1] == obs.last_activity_ms):
            return known[0]
        path = transcript_path(obs.agent, obs.native_id, home=self._home)
        self._transcripts[obs.session_id] = (path, obs.last_activity_ms)
        return path

    def status(self) -> dict[str, Any]:
        return {"heartbeat": self._heartbeat}

    def refresh(self, obs: Observation) -> str:
        """Ask Suvadu to re-import the native transcript (it only does so itself on
        prompt/stop, so a long turn would otherwise read stale)."""
        now = self._clock()
        if now - self._imported_at.get(obs.session_id, 0.0) < _IMPORT_MIN_INTERVAL_S:
            return "throttled"
        path = transcript_path(obs.agent, obs.native_id)
        if path is None:
            return "no_transcript"
        self._imported_at[obs.session_id] = now
        try:
            self._run(["agent", "import-session", path])
        except Exception:
            return "failed"
        return "ok"

    def chat(self, obs: Observation, *, limit: int) -> dict[str, Any]:
        """Last ``limit`` prompts/responses, paging back from the end."""
        if obs.agent.lower() in ("claude", "claude-code"):
            path = self._transcript(obs)
            if path:
                try:
                    return claude_transcript.read_chat(path, limit=limit)
                except OSError:
                    pass
        session_id = obs.session_id
        try:
            head = json.loads(self._run(["agent", "session", session_id, "--limit", "1"]))
            total = _as_int((head.get("session") or {}).get("event_count")) or 0
        except (ValueError, AttributeError) as exc:
            raise SuvaduError(
                "bad_json"
            ) from exc  # SuvaduError itself (e.g. not imported) propagates
        out: dict[str, Any] = {}
        messages: list[dict[str, Any]] = []
        offset = max(0, total - _EVENT_PAGE)
        try:
            for _ in range(_MAX_EVENT_PAGES):
                page = json.loads(
                    self._run(
                        [
                            "agent",
                            "session",
                            session_id,
                            "--limit",
                            str(_EVENT_PAGE),
                            "--offset",
                            str(offset),
                        ]
                    )
                )
                batch = [m for m in map(_chat_message, page.get("events") or []) if m]
                messages = batch + messages
                if len(messages) >= limit or offset == 0:
                    break
                offset = max(0, offset - _EVENT_PAGE)
        except (SuvaduError, ValueError, AttributeError) as exc:
            out["error"] = str(exc) if isinstance(exc, SuvaduError) else "bad_json"
        out.update(
            available=True,
            hasMore=offset > 0 or len(messages) > limit,
            messages=messages[-limit:],
        )
        return out

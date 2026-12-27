"""External AI-agent sessions → RepoCiv: ephemeral map units + Agents panel.

Layout: this module keeps the tracker and its module-level API. Parsing of
``suv`` output lives in suvadu_parse, repo/city mapping in suvadu_places, the
sources in suvadu_source and on-demand chat/resume/reply in
suvadu_session_actions. The session readers (hermes, codex, mcode,
devin, opencode) import only suvadu_parse, never this module. A test that patches
a moved function must patch it in its own module.

Two sources feed one tracker (``AgentSource``):

  * Suvadu (`suv`, github.com/AppachiTech/suvadu) records the Claude Code /
    Codex / Cursor / OpenCode sessions that run on this machine, whoever
    launched them (``SuvaduSource``, server/suvadu_source.py).
  * Hermes keeps its own sessions in ``~/.hermes/state.db`` and one state.db
    per profile (``server/hermes_sessions.py``).

The tracker polls every ~30 s and mirrors the recently active sessions onto
the map:

  * spawn   — a session with activity in the last WINDOW minutes becomes an
              ephemeral unit ``ext-<agent>-<native_id[:8]>`` in the city it is
              working in: the repo most of its latest touched folders belong
              to (``Observation.work_dirs``: Hermes tool calls, Claude Code /
              Codex transcripts), else the city whose repo path is the longest
              prefix of the session cwd (else capital). When that city changes
              the unit is relocated (``unit_relocate``: it walks over);
  * state   — ``working`` while the last activity is fresh, ``idle`` once it ages;
  * despawn — when the last activity falls out of the window.

Two read-only CLI calls (argv, no shell) feed each poll:

  - ``suv agent sessions`` — the session list (agent, cwd, model, counts).
    Suvadu only (re)imports a Claude Code session on UserPromptSubmit / Stop /
    SessionEnd, so ``last_activity_at`` freezes during a long agent turn and a
    brand-new session is missing until its first turn ends.
  - ``suv history --executor agent --json`` — agent commands recorded live by
    the PostToolUse hook, keyed by the same session id (``<prefix>-<native_id>``).
    Used only as a heartbeat: the command text is never read or kept.

Privacy: map events, /api/external-agents[/sessions] and /health carry only
metadata (agent, repo/city, model, counts, last activity) — no prompts, no
commands, no cwd. To place a unit the tracker reads the folders named by the
tool calls in the session's native transcript (``server/transcript_work.py``);
they stay in memory, and only the repo they resolve to is sent. Chat text (Suvadu's prompt/response events) is read only on
demand through the token-protected GET /api/external-agents/<session>/chat,
for sessions this tracker listed; it is never broadcast.

Fail-open: a missing binary, a timeout, a non-zero exit or bad JSON never
raises out of the poll loop; the error code is kept in ``status()`` for /health
and the units already on the map age out on their last known activity.
"""

from __future__ import annotations

import threading
import time
from dataclasses import replace
from typing import Any, Callable, Mapping, Sequence

from server import session_liveness
from server import transcript_work  # noqa: F401  (tests patch it via this module)
from server.suvadu_session_actions import SessionActions
from server.suvadu_parse import (  # noqa: E402,F401  (re-exported; moved out of this module)
    SendFn,
    LivenessFn,
    RepoPathsFn,
    RunFn,
    CAPITAL_ID,
    _WORK_RECENT,
    SourceError,
    SuvaduError,
    TrackerConfig,
    run_suv,
    Observation,
    parse_sessions,
    parse_history,
)
from server.suvadu_places import (  # noqa: E402,F401  (re-exported; moved out of this module)
    encode_repo_id,
    _canonical,
    city_candidates,
    _selected_city,
    city_for,
    work_place,
    busiest,
    city_for_cwd,
    selected_repo_paths,
    unit_id_for,
    unit_type_for,
    _mission_for,
    _unit_id,
    _unit_type,
    transcript_path,
)
from server.suvadu_source import (  # noqa: E402,F401  (re-exported; moved out of this module)
    AgentSource,
    SuvaduSource,
)


def _herdr_pane(panes: Mapping[str, Any], obs: Observation) -> dict[str, Any] | None:
    for native_id in (obs.native_id, *obs.related_native_ids):
        pane = panes.get(native_id)
        if pane is not None:
            return pane.to_dict()
    return None


# ─── Tracker ─────────────────────────────────────────────────────────────────
# ─── State ───────────────────────────────────────────────────────────────────
# The map unit vocabulary (src/types.ts UnitState) has no "thinking": on the map
# a thinking agent is simply a busy one. The distinction is for the panel, where
# it answers "can I write to it?".
_MAP_STATE = {"thinking": "working"}


def map_state(state: str) -> str:
    """The unit state the map understands, for a panel state."""
    return _MAP_STATE.get(state, state)


def derive_state(age_ms: float, working_ms: float, live: bool | None) -> str:
    """Panel state of a session that is still within the window.

    ``thinking`` is the honest answer when the activity clock went quiet but a
    process is still holding the session: it may be reasoning between tool
    calls, or waiting for its user — this tracker cannot tell the two apart,
    and both mean "do not fire a message at it blind". Without a liveness
    reading (``live is None``) the old timestamp-only answer stands.
    """
    if age_ms <= working_ms:
        return "working"
    return "thinking" if live else "idle"


class ExternalAgentTracker(SessionActions):
    """Owns ext-* units. Poll and position hooks share one serialized writer."""

    def __init__(
        self,
        config: TrackerConfig,
        *,
        send: SendFn,
        repo_paths: RepoPathsFn = selected_repo_paths,
        run: RunFn | None = None,
        clock: Callable[[], float] = time.time,
        sources: Sequence[AgentSource] | None = None,
        liveness: LivenessFn = session_liveness.probe,
        live_chat_router: Any | None = None,
        herdr_panes: Callable[[], Mapping[str, Any]] | None = None,
        positions: Any | None = None,
    ) -> None:
        """``sources`` defaults to Suvadu alone, driven by ``run`` (or the real CLI)."""
        from server.agent_positions import PositionStore

        self._positions = positions if positions is not None else PositionStore()
        self._writer_lock = threading.RLock()
        self.config = config
        self._send = send
        self._repo_paths = repo_paths
        self._clock = clock
        self._liveness = liveness
        self._live_chat_router = live_chat_router
        self._herdr_panes = herdr_panes
        if sources is None:
            suv_run: RunFn = run or (lambda args: run_suv(config.bin_path, args, config.timeout_s))
            sources = [SuvaduSource(suv_run, clock)]
        self._sources: dict[str, AgentSource] = {src.name: src for src in sources}
        self._lock = threading.Lock()
        self._units: dict[str, dict[str, Any]] = {}  # session_id → unit record
        self._rows: list[dict[str, Any]] = []  # recent sessions, Agents panel
        self._listed: dict[str, Observation] = {}  # session_id → its row's observation
        self._last_obs: dict[str, list[Observation]] = {}  # per source
        self._status: dict[str, dict[str, Any]] = {
            name: {"ok": None, "error": None, "lastPollAt": None} for name in self._sources
        }

    # -- polling -------------------------------------------------------------
    def poll_once(self) -> None:
        with self._writer_lock:
            self._poll_once()

    def _poll_once(self) -> None:
        """One poll cycle over every source. Never raises; a failing source keeps
        its last observations so its units age out instead of vanishing."""
        observations: list[Observation] = []
        for name, source in self._sources.items():
            try:
                seen = source.poll()
            except SourceError as exc:
                self._set_status(name, ok=False, error=str(exc))
                seen = self._last_obs.get(name, [])
            except Exception:
                self._set_status(name, ok=False, error="unexpected")
                seen = self._last_obs.get(name, [])
            else:
                self._last_obs[name] = seen
                self._set_status(name, ok=True, error=None)
            observations.extend(seen)
        observations = self._with_liveness(observations)
        try:
            repo_paths = self._repo_paths()
        except Exception:
            repo_paths = []
        for event in self.reconcile(observations, int(self._clock() * 1000), repo_paths):
            try:
                self._send(event)
            except Exception:
                pass

    def ingest_position(self, body: Any) -> dict[str, Any]:
        """Metadata-only hint; defer reconciliation while a source poll is busy."""
        # PositionStore owns its lock. Accept the hint without waiting for
        # source subprocess/DB I/O; the next poll overlays it if writer is busy.
        repo_paths = self._repo_paths()
        now_ms = int(self._clock() * 1000)
        result = self._positions.ingest(body, repo_paths, now_ms)
        if not result.get("accepted") or not self._writer_lock.acquire(blocking=False):
            return result
        try:
            observations = self._with_liveness(
                [obs for seen in self._last_obs.values() for obs in seen]
            )
            for event in self.reconcile(observations, now_ms, repo_paths):
                try:
                    self._send(event)
                except Exception:
                    pass
        finally:
            self._writer_lock.release()
        return result

    def _with_liveness(self, observations: list[Observation]) -> list[Observation]:
        """Tag every observation with "is a process still holding this session?".

        One /proc scan per poll, shared by every observation. A probe that fails
        leaves ``live`` as None and the states fall back to timestamps alone. An
        observation whose source already declared ``live`` keeps that verdict:
        the probe is approximate."""
        try:
            reading = self._liveness()
        except Exception:
            return observations
        tagged: list[Observation] = []
        for obs in observations:
            if obs.live is not None:
                tagged.append(obs)
                continue
            tagged.append(
                replace(
                    obs,
                    live=reading.live_for(
                        source=obs.source,
                        native_id=obs.native_id,
                        cwd=obs.cwd,
                        related_native_ids=obs.related_native_ids,
                    ),
                )
            )
        return tagged

    def reconcile(
        self,
        observations: list[Observation],
        now_ms: int,
        repo_paths: list[str],
    ) -> list[dict[str, Any]]:
        """Diff the desired unit set against what is on the map; return events."""
        from server import claude_sessions

        observations = self._positions.overlay(
            observations, now_ms, owned_ids=claude_sessions.owned_ids()
        )
        window_ms = self.config.window_s * 1000
        working_ms = self.config.working_s * 1000
        desired: dict[str, Observation] = {}
        for obs in observations:
            if obs.section or obs.ended or now_ms - obs.last_activity_ms > window_ms:
                continue  # panel-only, finished, or quiet for too long
            prev = desired.get(obs.session_id)
            if prev is None or obs.last_activity_ms > prev.last_activity_ms:
                desired[obs.session_id] = obs

        candidates = city_candidates(repo_paths)
        cities: dict[str, tuple[str, str]] = {}
        places: dict[str, tuple[str, str] | None] = {}

        def city_of(obs: Observation) -> tuple[str, str]:
            """Fresh native hook first; recent activity and launch cwd as fallback."""
            position = self._positions.location(obs, repo_paths, now_ms)
            if position is not None:
                return position
            recent: list[tuple[str, str]] = []
            for path in obs.work_dirs:
                if path not in places:
                    places[path] = work_place(path, candidates)
                place = places[path]
                if place is not None:
                    recent.append(place)
                    if len(recent) == _WORK_RECENT:
                        break
            working_in = busiest(recent)
            if working_in is not None:
                return working_in
            if obs.cwd not in cities:
                cities[obs.cwd] = city_for(obs.cwd, candidates)
            if cities[obs.cwd] == (CAPITAL_ID, "") and recent:
                # Launched outside any repo (~): whatever repo it touched says
                # more than "nowhere", even a single mention.
                return busiest(recent, min_hits=1) or cities[obs.cwd]
            return cities[obs.cwd]

        events: list[dict[str, Any]] = []
        with self._lock:
            for session_id in list(self._units):
                if session_id not in desired:
                    events.append(
                        {"type": "unit_despawn", "unit": self._units.pop(session_id)["unit"]}
                    )

            for session_id, obs in desired.items():
                city_id, repo = city_of(obs)
                age_ms = max(0, now_ms - obs.last_activity_ms)
                state = derive_state(age_ms, working_ms, obs.live)
                mapped = map_state(state)
                rec = self._units.get(session_id)
                if rec is not None and rec["cityId"] != city_id:
                    rec["cityId"] = city_id  # it walks over: same unit, new city
                    events.append({"type": "unit_relocate", "unit": rec["unit"], "cityId": city_id})
                if rec is None:
                    rec = {
                        "unit": _unit_id(obs),
                        "unitType": _unit_type(obs),
                        "cityId": city_id,
                        "state": "idle",  # GameState.spawnUnit starts every unit idle
                        "sessionState": "idle",
                    }
                    self._units[session_id] = rec
                    events.append(self._spawn_event(rec, obs))
                if rec["state"] != mapped:
                    rec["state"] = mapped
                    events.append({"type": "unit_state", "unit": rec["unit"], "state": mapped})
                rec["sessionState"] = state
                rec.update(
                    agent=obs.agent,
                    model=obs.model,
                    repo=repo,
                    mission=_mission_for(obs),
                    firstActivityAt=obs.first_activity_ms,
                    lastActivityAt=obs.last_activity_ms,
                    commandCount=obs.command_count,
                    eventCount=obs.event_count,
                    totalTokens=obs.total_tokens,
                )
            self._rows, self._listed = self._recent_rows(observations, now_ms, city_of)
        return events

    def _chat_capability(self, obs: Observation) -> dict[str, Any]:
        if self._live_chat_router is None:
            from server.live_session_chat import default_router

            self._live_chat_router = default_router()
        return self._live_chat_router.capability(obs).to_dict()

    def _herdr_panes_by_session(self) -> Mapping[str, Any]:
        """Session id → its herdr pane. Exact owners only: see ``panes_for_sessions``."""
        if self._herdr_panes is not None:
            return self._herdr_panes()
        from server import devin_sessions, herdr_runtime, session_liveness

        return herdr_runtime.panes_for_sessions(
            {
                **session_liveness.claude_session_pids(),
                **session_liveness.hermes_session_pids(),
                **devin_sessions.session_pids(),
            }
        )

    def _recent_rows(
        self,
        observations: list[Observation],
        now_ms: int,
        city_of: Callable[[Observation], tuple[str, str]],
    ) -> tuple[list[dict[str, Any]], dict[str, Observation]]:
        """Every session active within recent_s, newest first (caller holds the lock).

        A panel-only session (``section``) never has a unit; it still reads as
        working / thinking / idle while it is live, like the map ones.

        Known limit: the reading only covers sessions inside the window. Past
        it a session reads ``inactive`` even when its process is alive, because
        that is also when its unit leaves the map."""
        recent_ms = self.config.recent_s * 1000
        window_ms = self.config.window_s * 1000
        working_ms = self.config.working_s * 1000
        rows: list[dict[str, Any]] = []
        listed: dict[str, Observation] = {}
        panes = self._herdr_panes_by_session()
        for obs in sorted(observations, key=lambda o: o.last_activity_ms, reverse=True):
            age_ms = max(0, now_ms - obs.last_activity_ms)
            if obs.session_id in listed or age_ms > recent_ms:
                continue
            listed[obs.session_id] = obs
            city_id, repo = city_of(obs)
            rec = self._units.get(obs.session_id)
            if rec is not None:
                active, state = True, rec.get("sessionState") or rec["state"]
            elif obs.section and not obs.ended and age_ms <= window_ms:
                active, state = True, derive_state(age_ms, working_ms, obs.live)
            else:
                active, state = False, "inactive"
            rows.append(
                {
                    "sessionId": obs.session_id,
                    "source": obs.source,
                    "agent": obs.agent,
                    "profile": obs.profile,
                    "origin": obs.origin,
                    "section": obs.section,
                    "model": obs.model,
                    "repo": repo,
                    "cityId": city_id,
                    "active": active,
                    "state": state,
                    "unit": rec["unit"] if rec is not None else None,
                    "unitType": _unit_type(obs),
                    "firstActivityAt": obs.first_activity_ms,
                    "lastActivityAt": obs.last_activity_ms,
                    "commandCount": obs.command_count,
                    "eventCount": obs.event_count,
                    "totalTokens": obs.total_tokens,
                    "subagent": obs.parent_id is not None,
                    "imported": obs.imported,
                    "liveChat": self._chat_capability(obs),
                    "herdrPane": _herdr_pane(panes, obs),
                }
            )
        return rows, listed

    @staticmethod
    def _spawn_event(rec: dict[str, Any], obs: Observation) -> dict[str, Any]:
        return {
            "type": "unit_spawn",
            "unit": rec["unit"],
            "civ": "capital",
            "hex": [0, 0],  # no parent → the client places it next to cityId
            "unitType": rec["unitType"],
            "mission": _mission_for(obs)[:120],
            "cityId": rec["cityId"],
            "ephemeral": True,
        }

    # -- read side -----------------------------------------------------------
    def _set_status(self, name: str, *, ok: bool, error: str | None) -> None:
        with self._lock:
            self._status[name].update(ok=ok, error=error, lastPollAt=self._clock())

    def source(self, name: str) -> AgentSource | None:
        return self._sources.get(name)

    def source_ok(self, name: str) -> bool:
        with self._lock:
            return bool(self._status.get(name, {}).get("ok"))

    def status(self) -> dict[str, Any]:
        """Overall health plus one entry per source. ``ok`` is true only when every
        source's last poll worked; ``error`` is the first failing source's code."""
        extras = {name: src.status() for name, src in self._sources.items()}
        with self._lock:
            per = {name: {**st, **extras[name]} for name, st in self._status.items()}
            units = len(self._units)
        oks = [st["ok"] for st in per.values()]
        errors = [st["error"] for st in per.values() if st["error"]]
        polls = [st["lastPollAt"] for st in per.values() if st["lastPollAt"] is not None]
        return {
            "enabled": True,
            "ok": None if not oks or None in oks else all(oks),
            "error": errors[0] if errors else None,
            "heartbeat": per.get("suvadu", {}).get("heartbeat"),
            "lastPollAt": max(polls) if polls else None,
            "units": units,
            "sources": per,
        }

    def agents(self) -> list[dict[str, Any]]:
        """Map-facing rows. ``sessionState`` stays out: the map speaks the unit
        vocabulary (see ``map_state``), the finer state is the panel's."""
        with self._lock:
            rows = [
                {key: value for key, value in rec.items() if key != "sessionState"}
                for rec in self._units.values()
            ]
        return sorted(rows, key=lambda r: r.get("lastActivityAt") or 0, reverse=True)

    def sessions(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(row) for row in self._rows]


# ─── Module singleton (wired from bridge.py) ─────────────────────────────────
_tracker: ExternalAgentTracker | None = None
_thread: threading.Thread | None = None


def start(send: SendFn, config: TrackerConfig | None = None) -> bool:
    """Start the poll thread once. Returns False when disabled via env."""
    global _tracker, _thread
    cfg = config or TrackerConfig.from_env()
    if not cfg.enabled or _thread is not None:
        return False
    from server import (  # noqa: PLC0415
        claude_sessions,
        devin_sessions,
        devin_threads,
        hermes_sessions,
        mcode_sessions,
        opencode_sessions,
    )

    sources: list[AgentSource] = [
        SuvaduSource(
            lambda args: run_suv(cfg.bin_path, args, cfg.timeout_s),
            owned_ids=claude_sessions.owned_ids,
        ),
    ]
    hermes = hermes_sessions.source_from_env(recent_s=cfg.recent_s, window_s=cfg.window_s)
    if hermes is not None:
        sources.append(hermes)
    devin = devin_sessions.source_from_env(
        recent_s=cfg.recent_s, owned_ids=devin_threads.owned_ids
    )
    if devin is not None:
        sources.append(devin)
    mcode = mcode_sessions.source_from_env(recent_s=cfg.recent_s)
    if mcode is not None:
        sources.append(mcode)
    opencode = opencode_sessions.source_from_env(recent_s=cfg.recent_s)
    if opencode is not None:
        sources.append(opencode)
    tracker = ExternalAgentTracker(cfg, send=send, sources=sources)

    def _loop() -> None:
        time.sleep(3)
        while True:
            tracker.poll_once()
            time.sleep(cfg.poll_s)

    _tracker = tracker
    _thread = threading.Thread(target=_loop, name="external-agents-tracker", daemon=True)
    _thread.start()
    return True


def covers_hermes_profile(profile: str) -> bool:
    """True when the Hermes source is up and reads ``profile``: that profile's
    sessions are already on the map, so a ps-based detector would duplicate them."""
    tracker = _tracker
    if tracker is None or not tracker.source_ok("hermes"):
        return False
    source = tracker.source("hermes")
    reads = getattr(source, "reads_profile", None)
    return bool(reads(profile)) if callable(reads) else False


def status() -> dict[str, Any]:
    """Tracker health for /health — no session data."""
    if _tracker is None:
        return {"enabled": False, "ok": None, "error": None, "units": 0}
    return _tracker.status()


def sessions() -> dict[str, Any]:
    """Payload of GET /api/external-agents/sessions (metadata only)."""
    if _tracker is None:
        return {"status": status(), "sessions": []}
    return {
        "status": _tracker.status(),
        "windowMinutes": _tracker.config.window_s / 60,
        "recentHours": _tracker.config.recent_s / 3600,
        "sessions": _tracker.sessions(),
    }


def chat(session_id: str, *, limit: int = 80, refresh: bool = False) -> tuple[int, dict[str, Any]]:
    """Payload of GET /api/external-agents/<session>/chat — prompts and responses."""
    if _tracker is None:
        return 503, {"error": "tracker_not_running"}
    return _tracker.chat(session_id, limit=limit, refresh=refresh)


def send_live_chat(session_id: str, text: Any, request_id: str) -> tuple[int, dict[str, Any]]:
    """Payload of POST /api/external-agents/<session>/chat."""
    if _tracker is None:
        return 503, {"error": "tracker_not_running"}
    return _tracker.send_live_chat(session_id, text, request_id)


def resume(session_id: str) -> tuple[int, dict[str, Any]]:
    """Payload of GET /api/external-agents/<session>/resume — the command only."""
    if _tracker is None:
        return 503, {"error": "tracker_not_running"}
    return _tracker.resume(session_id)


def reply(session_id: str, text: str) -> tuple[int, dict[str, Any]]:
    """Payload of POST /api/external-agents/<session>/reply."""
    if _tracker is None:
        return 503, {"error": "tracker_not_running"}
    return _tracker.reply(session_id, text)


def snapshot() -> dict[str, Any]:
    """Payload of GET /api/external-agents."""
    if _tracker is None:
        return {"status": status(), "agents": []}
    return {
        "status": _tracker.status(),
        "windowMinutes": _tracker.config.window_s / 60,
        "agents": _tracker.agents(),
    }

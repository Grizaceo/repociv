"""Suvadu CLI wrapper, tracker config and session/history parsing (split out of suvadu_tracker)."""

from __future__ import annotations

import json
import os
import re
import subprocess
from dataclasses import dataclass, replace
from typing import Any, Callable
from server import session_liveness


SendFn = Callable[[dict[str, Any]], None]
LivenessFn = Callable[[], session_liveness.Liveness]
RepoPathsFn = Callable[[], list[str]]
RunFn = Callable[[list[str]], str]

CAPITAL_ID = "capital"  # src/map.ts CAPITAL_ID
_REPOCIV_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_SESSIONS_LIMIT = 50  # `agent sessions` is ordered by updated_at DESC
_HISTORY_LIMIT = 300
_EVENT_PAGE = 100  # `suv agent session --limit` max
_MAX_EVENT_PAGES = 30
_IMPORT_MIN_INTERVAL_S = 5.0
_CHAT_ROLES = {"prompt": "user", "response": "assistant"}
_NATIVE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{7,79}$")
_WORK_RECENT = 12  # latest in-repo folder mentions that vote for where a session works
_WORK_MIN_HITS = 3  # votes one repo needs before it outranks a cwd inside a repo

# Suvadu agent id → unitType from the bridgeSchema.ts picklist.
_UNIT_TYPES = {"claude-code": "claude", "claude": "claude", "codex": "codex"}
_DEFAULT_UNIT_TYPE = "scout"


class SourceError(Exception):
    """A source could not be read. ``str(err)`` is a short code safe for /health."""


class SuvaduError(SourceError):
    """A `suv` call failed."""


# ─── Config ──────────────────────────────────────────────────────────────────
def _env_float(name: str, default: float, minimum: float) -> float:
    try:
        value = float(os.environ.get(name, "") or default)
    except ValueError:
        value = default
    return max(minimum, value)


@dataclass(frozen=True)
class TrackerConfig:
    bin_path: str
    poll_s: float = 30.0
    window_s: float = 600.0  # last activity older than this → despawn
    working_s: float = 120.0  # last activity fresher than this → working, else idle
    recent_s: float = 86400.0  # sessions listed in the Agents panel (chat access)
    timeout_s: float = 5.0
    enabled: bool = True

    @classmethod
    def from_env(cls) -> TrackerConfig:
        window_s = _env_float("REPOCIV_EXT_AGENTS_WINDOW_MIN", 10.0, 1.0) * 60
        working_s = _env_float("REPOCIV_EXT_AGENTS_WORKING_MIN", 2.0, 0.5) * 60
        recent_s = _env_float("REPOCIV_EXT_AGENTS_RECENT_H", 24.0, 0.5) * 3600
        return cls(
            bin_path=os.path.expanduser(os.environ.get("SUVADU_BIN", "") or "~/.cargo/bin/suv"),
            poll_s=_env_float("REPOCIV_EXT_AGENTS_POLL_S", 30.0, 5.0),
            window_s=window_s,
            working_s=min(working_s, window_s),
            recent_s=max(recent_s, window_s),
            enabled=os.environ.get("REPOCIV_EXT_AGENTS", "1").lower() not in ("0", "false", "no"),
        )


# ─── CLI ─────────────────────────────────────────────────────────────────────
def run_suv(bin_path: str, args: list[str], timeout_s: float) -> str:
    """Run ``suv <args>`` without a shell; return stdout or raise SuvaduError."""
    try:
        proc = subprocess.run(
            [bin_path, *args],
            capture_output=True,
            text=True,
            timeout=timeout_s,
            stdin=subprocess.DEVNULL,
            check=False,
        )
    except FileNotFoundError as exc:
        raise SuvaduError("binary_not_found") from exc
    except PermissionError as exc:
        raise SuvaduError("binary_not_executable") from exc
    except subprocess.TimeoutExpired as exc:
        raise SuvaduError("timeout") from exc
    except OSError as exc:
        raise SuvaduError("os_error") from exc
    if proc.returncode != 0:
        raise SuvaduError(f"exit_{proc.returncode}")
    return proc.stdout


# ─── Parsing ─────────────────────────────────────────────────────────────────
@dataclass(frozen=True)
class Observation:
    """One agent session as seen in a poll. Metadata only."""

    session_id: str
    agent: str
    native_id: str
    cwd: str
    model: str
    first_activity_ms: int
    last_activity_ms: int
    command_count: int
    event_count: int
    total_tokens: int | None
    parent_id: str | None = None
    imported: bool = True  # False: seen only through the history heartbeat
    # Set by sources other than Suvadu; the defaults describe a Suvadu session.
    source: str = "suvadu"
    unit_id: str = ""  # "" → unit_id_for(agent, native_id)
    unit_type: str = ""  # "" → unit_type_for(agent)
    label: str = ""  # "" → "<agent> · <model>"
    section: str = ""  # "" → map + Activos; "cron" / "gateway" → panel only
    ended: bool = False  # the source knows the session is over → off the map
    profile: str = ""
    origin: str = ""  # how the session was started (Hermes: cli, desktop, cron…)
    # Folders the session's own recent activity touched, newest first, one per
    # mention (Hermes tool calls). Where it works now, which the launch cwd
    # (often ~, or nothing on desktop) does not tell.
    work_dirs: tuple[str, ...] = ()
    # Set by the tracker, not by the sources: is a process still holding this
    # session? None when it could not be told (see server/session_liveness.py).
    live: bool | None = None
    position_city_id: str = ""
    position_repo: str = ""
    position_at_ms: int = 0
    related_native_ids: tuple[str, ...] = ()  # source-verified compression lineage only


def _as_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    if isinstance(value, str):
        try:
            return int(value)
        except ValueError:
            return None
    return None


def _str(value: Any) -> str:
    return value if isinstance(value, str) else ""


def parse_sessions(raw: str) -> list[Observation]:
    """Parse ``suv agent sessions`` JSON. Malformed rows are skipped."""
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SuvaduError("bad_json") from exc
    rows = data.get("sessions") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise SuvaduError("bad_json")
    out: list[Observation] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        session_id = row.get("id")
        agent = row.get("agent")
        last = _as_int(row.get("last_activity_at"))
        if not isinstance(session_id, str) or not isinstance(agent, str) or last is None:
            continue
        native = row.get("native_id")
        usage = row.get("usage")
        out.append(
            Observation(
                session_id=session_id,
                agent=agent,
                native_id=native if isinstance(native, str) and native else _native_of(session_id),
                cwd=_str(row.get("cwd")),
                model=_str(row.get("model")),
                first_activity_ms=_as_int(row.get("first_activity_at")) or last,
                last_activity_ms=last,
                command_count=_as_int(row.get("command_count")) or 0,
                event_count=_as_int(row.get("event_count")) or 0,
                total_tokens=_as_int(usage.get("total_tokens"))
                if isinstance(usage, dict)
                else None,
                parent_id=_str(row.get("parent_id")) or None,
            )
        )
    return out


@dataclass
class _Beat:
    agent: str
    cwd: str
    first_ms: int
    last_ms: int
    count: int


def parse_history(raw: str) -> dict[str, _Beat]:
    """Group ``suv history --json`` agent lines by session id.

    Reads only session_id / executor / cwd / started_at — never ``command``.
    """
    beats: dict[str, _Beat] = {}
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(entry, dict) or entry.get("executor_type") != "agent":
            continue
        session_id = entry.get("session_id")
        agent = entry.get("executor")
        ts = _as_int(entry.get("started_at"))
        if (
            not isinstance(session_id, str)
            or not session_id
            or not isinstance(agent, str)
            or ts is None
        ):
            continue
        cwd = _str(entry.get("cwd"))
        beat = beats.get(session_id)
        if beat is None:
            beats[session_id] = _Beat(agent=agent, cwd=cwd, first_ms=ts, last_ms=ts, count=1)
            continue
        beat.count += 1
        beat.first_ms = min(beat.first_ms, ts)
        if ts > beat.last_ms:
            beat.last_ms = ts
            beat.cwd = cwd or beat.cwd
    return beats


def _native_of(session_id: str) -> str:
    """Suvadu ids are ``<prefix>-<native_id>`` (claude-…, codex-…, cursor-…)."""
    return session_id.split("-", 1)[1] if "-" in session_id else session_id


def merge(sessions: list[Observation], beats: dict[str, _Beat]) -> list[Observation]:
    """Refresh sessions with their live heartbeat; add sessions not imported yet."""
    out: list[Observation] = []
    seen: set[str] = set()
    for obs in sessions:
        seen.add(obs.session_id)
        beat = beats.get(obs.session_id)
        if beat is not None and beat.last_ms > obs.last_activity_ms:
            obs = replace(
                obs,
                last_activity_ms=beat.last_ms,
                command_count=max(obs.command_count, beat.count),
            )
        out.append(obs)
    for session_id, beat in beats.items():
        if session_id in seen:
            continue
        out.append(
            Observation(
                session_id=session_id,
                agent=beat.agent,
                native_id=_native_of(session_id),
                cwd=beat.cwd,
                model="",
                first_activity_ms=beat.first_ms,
                last_activity_ms=beat.last_ms,
                command_count=beat.count,
                event_count=0,
                total_tokens=None,
                imported=False,
            )
        )
    return out

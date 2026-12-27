"""Devin CLI threads that RepoCiv launches itself (agent_runner).

Unlike Claude, Devin does not let the caller choose a session id: the CLI
mints one (``camp-bandicoot``) when the first prompt creates a session. So the
runner records the id it discovered in ``sessions.db`` after a fresh run and
resumes it with ``--resume <id>`` on the next message, instead of ``--continue``
(which would pick whatever conversation was most recent in that directory,
including the user's own Devin session there).

State: ``$REPOCIV_CONFIG_DIR/devin-sessions.json`` (default ``~/.repociv``):
``{"threads": {"<unit>|<city>": "<devin-session-id>"}, "owned": ["<id>", …]}``,
with ``owned`` capped to the most recent ``_MAX_OWNED`` ids. ``owned`` is what
the external-agents tracker reads to skip the twin ``ext-devin-*`` unit for a
session a RepoCiv mission already shows on the map.
"""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Any

try:
    from .state_paths import repociv_home
except ImportError:  # imported as a top-level module (server/ on sys.path)
    from state_paths import repociv_home  # type: ignore[no-redef]

_MAX_OWNED = 500
# Devin session ids are slugs: letters/digits plus . _ - and a leading alnum.
_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_lock = threading.Lock()


def state_file() -> Path:
    return repociv_home() / "devin-sessions.json"


def is_session_id(value: Any) -> bool:
    return isinstance(value, str) and bool(_SESSION_ID_RE.match(value))


def _load() -> dict[str, Any]:
    try:
        data = json.loads(state_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    threads = data.get("threads") if isinstance(data, dict) else None
    owned = data.get("owned") if isinstance(data, dict) else None
    return {
        "threads": {k: v for k, v in (threads or {}).items() if isinstance(k, str) and is_session_id(v)},
        "owned": [v for v in (owned or []) if is_session_id(v)],
    }


def _save(data: dict[str, Any]) -> None:
    path = state_file()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        tmp.replace(path)
    except OSError:
        pass


def thread_key(unit_id: str, city_slug: str) -> str:
    unit = (unit_id or "main").strip().lower() or "main"
    return f"{unit}|{city_slug or 'main'}"


def resume_id(unit_id: str, city_slug: str, *, stateful: bool) -> str | None:
    """Session id to resume for this unit+city, or None for a fresh thread."""
    if not stateful:
        return None
    with _lock:
        return _load()["threads"].get(thread_key(unit_id, city_slug))


def remember(unit_id: str, city_slug: str, session_id: str) -> None:
    """Record the Devin session a fresh run created (and mark it as RepoCiv's)."""
    if not is_session_id(session_id):
        return
    with _lock:
        data = _load()
        data["threads"][thread_key(unit_id, city_slug)] = session_id
        data["owned"] = ([s for s in data["owned"] if s != session_id] + [session_id])[-_MAX_OWNED:]
        _save(data)


def forget_thread(unit_id: str, city_slug: str) -> None:
    """Drop a stored thread so the next mission starts fresh (e.g. resume failed)."""
    with _lock:
        data = _load()
        if data["threads"].pop(thread_key(unit_id, city_slug), None) is not None:
            _save(data)


def owned_ids() -> frozenset[str]:
    """Every Devin session id RepoCiv started itself."""
    data = _load()
    return frozenset(data["owned"]) | frozenset(data["threads"].values())

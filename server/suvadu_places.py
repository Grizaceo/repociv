"""Where an external session lives on the map: repo/city mapping, unit ids
and types, and the native transcript path. Moved out of suvadu_tracker.py,
which re-exports every name."""

from __future__ import annotations

import base64
import glob
import os
import re
from collections import Counter
from typing import Iterable, Sequence

from server.suvadu_parse import (
    _DEFAULT_UNIT_TYPE,
    _NATIVE_RE,
    _REPOCIV_ROOT,
    _UNIT_TYPES,
    _WORK_MIN_HITS,
    CAPITAL_ID,
    Observation,
)


# ─── Mapping ─────────────────────────────────────────────────────────────────
def encode_repo_id(repo_path: str) -> str:
    """Mirror of vite-plugins/repoRootsState.ts encodeRepoId (base64url, no pad)."""
    encoded = base64.urlsafe_b64encode(repo_path.encode("utf-8")).decode("ascii")
    return "repo:" + encoded.rstrip("=")


def _canonical(path: str) -> str:
    try:
        return os.path.realpath(os.path.expanduser(path))
    except (OSError, ValueError):
        return os.path.abspath(os.path.expanduser(path))


def _enclosing_git_repo(path: str) -> str | None:
    """Nearest ancestor of ``path`` (inclusive) holding a .git dir or file."""
    current = path
    while True:
        if os.path.exists(os.path.join(current, ".git")):
            return current
        parent = os.path.dirname(current)
        if parent == current:
            return None
        current = parent


_Candidate = tuple[str, str, bool]  # (canonical path, path as given, is RepoCiv's own checkout)


def city_candidates(
    repo_paths: Iterable[str], *, home_repo: str = _REPOCIV_ROOT
) -> list[_Candidate]:
    """Canonicalise the repo list once per poll (realpath is a syscall per path)."""
    out: list[_Candidate] = []
    for raw in repo_paths:
        if raw:
            repo_abs = os.path.abspath(os.path.expanduser(raw))
            out.append((_canonical(repo_abs), repo_abs, False))
    if home_repo:
        home_abs = os.path.abspath(home_repo)
        out.append((_canonical(home_abs), home_abs, True))
    return out


def _selected_city(path_c: str, candidates: list[_Candidate]) -> tuple[str, str] | None:
    """Rules 1–2 of :func:`city_for` for a canonical path, or None."""
    best: tuple[int, str, bool] | None = None
    for repo_c, repo_abs, is_home in candidates:
        try:
            inside = os.path.commonpath([path_c, repo_c]) == repo_c
        except ValueError:
            continue
        if inside and (best is None or len(repo_c) > best[0]):
            best = (len(repo_c), repo_abs, is_home)
    if best is None:
        return None
    city_id = CAPITAL_ID if best[2] else encode_repo_id(best[1])
    return city_id, os.path.basename(best[1])


def city_for(cwd: str, candidates: list[_Candidate]) -> tuple[str, str]:
    """(cityId, repo name) for a session cwd.

    1. The selected repo (a city) that is the longest prefix of ``cwd``, compared
       per path component on canonical paths: ``/w/repociv-old`` never matches
       the ``/w/repociv`` city.
    2. RepoCiv's own checkout is never a city (the workspace scan skips it): the
       capital stands for it.
    3. Otherwise the enclosing git repo even if it is not selected here — the
       browser may hold another selection, and it falls back to the capital when
       that city is not on its map.
    4. No repo at all → capital.
    """
    if not cwd:
        return CAPITAL_ID, ""
    cwd_c = _canonical(cwd)
    selected = _selected_city(cwd_c, candidates)
    if selected is not None:
        return selected
    enclosing = _enclosing_git_repo(cwd_c)
    if enclosing is not None:
        return encode_repo_id(enclosing), os.path.basename(enclosing)
    return CAPITAL_ID, ""


def work_place(path: str, candidates: list[_Candidate]) -> tuple[str, str] | None:
    """(cityId, repo name) of a folder a session touched; None outside any repo.

    Rules 1–3 of :func:`city_for`, but a folder in no repo (``~``, ``/tmp``)
    counts for nothing instead of for the capital, and a dotted repo
    (``~/.hermes``) claims only its own root: a stray file under a cache must
    not drag a whole home into one city.
    """
    path_c = _canonical(path)
    selected = _selected_city(path_c, candidates)
    if selected is not None:
        return selected
    root = _enclosing_git_repo(path_c)
    if root is None or (root != path_c and os.path.basename(root).startswith(".")):
        return None
    return encode_repo_id(root), os.path.basename(root)


def busiest(
    places: Sequence[tuple[str, str]], min_hits: int = _WORK_MIN_HITS
) -> tuple[str, str] | None:
    """The place most of ``places`` (newest first) name, from ``min_hits``;
    a tie goes to the one named most recently."""
    counts = Counter(places)  # insertion order = newest first; max keeps the first
    if not counts:
        return None
    best = max(counts, key=counts.__getitem__)
    return best if counts[best] >= min_hits else None


def city_for_cwd(
    cwd: str,
    repo_paths: Iterable[str],
    *,
    home_repo: str = _REPOCIV_ROOT,
) -> tuple[str, str]:
    """One-off form of :func:`city_for`."""
    return city_for(cwd, city_candidates(repo_paths, home_repo=home_repo))


def selected_repo_paths() -> list[str]:
    """Repos on the map: every root's selectedRepoPaths in the shared state file."""
    from server.repo_roots_state import load_state  # noqa: PLC0415

    roots = load_state().get("roots")
    if not isinstance(roots, dict):
        return []
    paths: list[str] = []
    for entry in roots.values():
        selected = entry.get("selectedRepoPaths") if isinstance(entry, dict) else None
        if isinstance(selected, list):
            paths.extend(p for p in selected if isinstance(p, str))
    return paths


def unit_id_for(agent: str, native_id: str) -> str:
    slug = re.sub(r"[^a-z0-9-]+", "-", agent.lower()).strip("-") or "agent"
    return f"ext-{slug}-{native_id[:8]}"


def unit_type_for(agent: str) -> str:
    return _UNIT_TYPES.get(agent.lower(), _DEFAULT_UNIT_TYPE)


def _mission_for(obs: Observation) -> str:
    if obs.label:
        return obs.label
    return f"{obs.agent} · {obs.model}" if obs.model else obs.agent


def _unit_id(obs: Observation) -> str:
    return obs.unit_id or unit_id_for(obs.agent, obs.native_id)


def _unit_type(obs: Observation) -> str:
    return obs.unit_type or unit_type_for(obs.agent)


def transcript_path(agent: str, native_id: str, *, home: str | None = None) -> str | None:
    """Native transcript Suvadu can (re)import for this session, if any.

    Claude Code: ~/.claude/projects/<project>/<native_id>.jsonl
    Codex:       ~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<native_id>.jsonl
    ``native_id`` is validated before it reaches a glob pattern.
    """
    if not _NATIVE_RE.match(native_id):
        return None
    base = home or os.path.expanduser("~")
    agent = agent.lower()
    if agent in ("claude-code", "claude"):
        pattern = os.path.join(base, ".claude", "projects", "*", f"{native_id}.jsonl")
    elif agent in ("codex", "openai-codex"):
        pattern = os.path.join(base, ".codex", "sessions", "*", "*", "*", f"*{native_id}*.jsonl")
    else:
        return None
    hits = [h for h in glob.glob(pattern) if os.path.isfile(h)]
    if not hits:
        return None
    try:
        return max(hits, key=os.path.getmtime)
    except OSError:
        return hits[0]

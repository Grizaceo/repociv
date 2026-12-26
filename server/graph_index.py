"""RepoCiv — Graph Relations: index persistence (signals, relation cache) and git co-activity."""
from __future__ import annotations

import json
import subprocess
from collections import defaultdict
from typing import Any

from server.graph_relations_base import (
    _REPO_SIGNALS_DIR,
    _RELATION_CACHE_DIR,
)
from server.graph_signals import (
    _slugify,
)


# ─── Index Persistence ─────────────────────────────────────────────────────────


def _save_repo_signals(repo_id: str, signals: dict[str, Any]) -> None:
    """Save repo signals to disk."""
    _REPO_SIGNALS_DIR.mkdir(parents=True, exist_ok=True)
    fp = _REPO_SIGNALS_DIR / f"{_slugify(repo_id)}.json"
    fp.write_text(json.dumps(signals, indent=2, ensure_ascii=False), encoding="utf-8")


def _load_all_signals() -> dict[str, dict[str, Any]]:
    """Load all repo signals from disk."""
    _REPO_SIGNALS_DIR.mkdir(parents=True, exist_ok=True)
    signals: dict[str, dict[str, Any]] = {}
    for fp in _REPO_SIGNALS_DIR.glob("*.json"):
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            rid = data.get("repoId", fp.stem)
            signals[rid] = data
        except (json.JSONDecodeError, OSError):
            continue
    return signals


def _save_relation_cache(key: str, data: dict[str, Any]) -> None:
    """Save relation pair cache to disk."""
    _RELATION_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    fp = _RELATION_CACHE_DIR / f"{_slugify(key)}.json"
    fp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def _load_relation_cache(key: str) -> dict[str, Any] | None:
    """Load relation pair cache from disk."""
    fp = _RELATION_CACHE_DIR / f"{_slugify(key)}.json"
    if not fp.exists():
        return None
    try:
        return json.loads(fp.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None


# ─── Git Co-activity ───────────────────────────────────────────────────────────


def _get_git_committers(repo_path: str, days: int = 14) -> dict[str, list[float]]:
    """Return {committer_email: [timestamp, ...]} from recent git log."""
    try:
        result = subprocess.run(
            ["git", "log", f"--since={days}.days", "--format=%ae|%at"],
            capture_output=True,
            text=True,
            timeout=15,
            cwd=repo_path,
        )
        committers: dict[str, list[float]] = defaultdict(list)
        for line in result.stdout.strip().splitlines():
            if "|" not in line:
                continue
            email, ts = line.split("|", 1)
            if email and ts:
                committers[email].append(float(ts))
        return dict(committers)
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
        return {}


def _check_coactivity(
    path_a: str, path_b: str, days: int = 14
) -> tuple[float, list[str]]:
    """Check temporal co-activity: do both repos have commits by same people in same time window?"""
    comm_a = _get_git_committers(path_a, days)
    comm_b = _get_git_committers(path_b, days)
    if not comm_a or not comm_b:
        return 0.0, []
    shared_emails = set(comm_a.keys()) & set(comm_b.keys())
    if not shared_emails:
        return 0.0, []
    evidence: list[str] = []
    for email in list(shared_emails)[:5]:
        timestamps_a = comm_a[email]
        timestamps_b = comm_b[email]
        # Count commits in both repos that are within 1 hour of each other
        near_commits = 0
        for ta in timestamps_a:
            for tb in timestamps_b:
                if abs(ta - tb) < 3600:
                    near_commits += 1
        if near_commits > 0:
            evidence.append(f"Commiter {email} active in both repos within 1h window ({near_commits}x)")
    if not evidence:
        return 0.0, []
    score = min(len(evidence) / 5.0, 1.0)
    return score, evidence

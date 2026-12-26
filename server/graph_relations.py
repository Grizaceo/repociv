"""RepoCiv — Graph Relations: public API facade.

Submodules:
    graph_relations_base.py: shared constants, _load_flags, _save_flags
    graph_signals.py: signal extraction from one repo, index metadata
    graph_index.py: index persistence and git co-activity
    graph_scoring.py: scoring, candidates, main public API
"""

from __future__ import annotations

from server.graph_relations_base import _DEFAULT_FLAGS, _MANIFEST_PARSERS, _load_flags
from server.graph_scoring import (
    build_or_refresh_index,
    get_candidates,
    get_network_stats,
    get_relation_evidence,
    score_pair,
    set_flags,
)
from server.graph_signals import (
    _extract_package_deps,
    _extract_repo_signals,
    _get_file_mtimes,
    _has_repo_changed,
    _repo_id_from_path,
)

__all__ = [
    "build_or_refresh_index",
    "get_candidates",
    "get_network_stats",
    "get_relation_evidence",
    "score_pair",
    "set_flags",
    # Internal, used by tests and city_graph_adapter
    "_DEFAULT_FLAGS",
    "_MANIFEST_PARSERS",
    "_extract_package_deps",
    "_extract_repo_signals",
    "_get_file_mtimes",
    "_has_repo_changed",
    "_load_flags",
    "_repo_id_from_path",
]

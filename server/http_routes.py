"""Every route handler in one place: re-exports routes/* for the route tables."""
# ruff: noqa: F401
from __future__ import annotations

import json as _json_lib
from typing import Any

from server import city_graph_adapter as _cga
from server import graph_relations as _gr

from server.routes.core import (
    get_agents,
    get_agents_capabilities,
    get_approvals,
    get_chat_config,
    get_context,
    get_default_harness,
    get_directives_stats,
    get_directives_suggest,
    get_external_agent_chat,
    get_external_agent_resume,
    get_external_agent_sessions,
    get_external_agents,
    get_gpu,
    get_harness_by_id,
    get_harness_profiles,
    get_harnesses,
    get_health,
    get_hermes_status_route,
    get_kanban,
    get_kanban_boards,
    get_log,
    get_metrics,
    get_mission_tree,
    get_missions,
    get_own_sessions,
    get_pending,
    get_profile_harness_options,
    get_profile_identity,
    get_profiles,
    get_providers_live,
    get_ready,
    get_roster,
    get_roster_asset,
    get_subagents,
    get_telemetry_usage,
    get_ws_info,
    post_claude_live_spawn,
    post_claude_live_stop,
    post_commands,
    post_default_harness,
    post_directives_record,
    post_external_agent_chat,
    post_external_agent_reply,
    post_model_override,
    post_own_session_close,
    post_pending_add,
    post_pending_delete,
    post_pending_edit,
    post_pending_resolve,
    post_pending_state,
    post_profile_identity,
    post_profiles,
    post_profiles_delete,
    post_session_reset,
    post_subagent_cancel,
    post_telemetry_ui,
)
from server.routes.tasks import (
    get_task_by_key,
    get_tasks,
)
from server.routes.graph import (
    get_latest_news,
    get_news_sources,
    get_wonder_by_id,
    get_wonder_health,
    get_wonders,
    post_news_read,
    post_news_scan,
    post_news_source_add,
    post_news_source_remove,
)
from server.routes.foreign import (
    get_repo_file_tree,
    get_repo_profile,
    get_repo_profile_cache,
    get_report_by_id,
    get_reports,
    post_foreign_report,
    post_foreign_score,
)
from server.routes.wonder_ops import (
    get_wonder_launch_status,
    get_wonder_launchable,
    post_wonder_connect,
    post_wonder_disconnect,
    post_wonder_launch,
    post_wonder_stop,
)
from server.routes.onboarding import (
    get_all_roots_repos,
    get_map_root,
    get_map_roots,
    get_repo_selections,
    get_scanned_repos,
    get_selected_repos,
    post_activate_map_root,
    post_add_map_root,
    post_add_selected_repo,
    post_persist_selection,
    post_pick_map_root,
    post_remove_map_root,
    post_remove_selected_repo,
)
from server.routes.roundtablet import (
    get_roundtablet_bots,
    post_roundtablet_round,
)

RouteContext = dict[str, Any]

def get_graph_relations(ctx: dict[str, Any]) -> tuple[int, Any]:
    """GET /api/graph-relations — candidate relations for a city.

    Query params:
        cityId (str, required): the city ID to find relations for.
        limit (int, optional): max candidates (default 10).
        all (str, optional): if "true", return all candidates with no limit.
        cities (list, optional): serialized city list for name resolution.
    """
    params = ctx.get("params", {})
    city_id = params.get("cityId") or params.get("repoId") or ""
    if not city_id:
        return 400, {"error": "cityId is required"}

    limit_str = params.get("limit", "10")
    try:
        limit = int(limit_str)
    except (ValueError, TypeError):
        limit = 10

    if params.get("all", "").lower() in ("true", "1", "yes"):
        limit = 0  # unlimited

    # Cities list — passed either in params or as a serialized JSON string
    cities_raw = params.get("cities", "")
    cities: list[dict] = []
    if cities_raw:
        try:
            cities = _json_lib.loads(cities_raw)
        except (_json_lib.JSONDecodeError, TypeError):
            pass

    result = _cga.get_city_relations(city_id, cities, limit=limit if limit > 0 else 999)
    return 200, {"cityId": city_id, "count": len(result), "relations": result}

def get_graph_relations_evidence(ctx: dict[str, Any]) -> tuple[int, Any]:
    """GET /api/graph-relations/evidence — evidence between two cities.

    Query params:
        fromId (str, required): source city ID.
        toId (str, required): target city ID.
        cities (list, optional): serialized city list for name resolution.
    """
    params = ctx.get("params", {})
    from_id = ctx.get("from_id") or params.get("fromId") or params.get("sourceId") or ""
    to_id = ctx.get("to_id") or params.get("toId") or params.get("targetId") or ""

    if not from_id or not to_id:
        return 400, {"error": "fromId and toId are required"}

    cities_raw = params.get("cities", "")
    cities: list[dict] = []
    if cities_raw:
        try:
            cities = _json_lib.loads(cities_raw)
        except (_json_lib.JSONDecodeError, TypeError):
            pass

    evidence = _cga.get_city_evidence(from_id, to_id, cities)
    return 200, evidence

def get_graph_relations_stats(_ctx: dict[str, Any]) -> tuple[int, Any]:
    """GET /api/graph-relations/stats — index stats."""
    stats = _gr.get_network_stats()
    return 200, stats

def post_graph_relations_flags(body: dict[str, Any], _ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /api/graph-relations/flags — sync opt-in flags from the UI."""
    flags = _gr.set_flags(
        graph_suggestions=body.get("graphSuggestions") if "graphSuggestions" in body else None,
        ai_relation_discovery=body.get("aiRelationDiscovery") if "aiRelationDiscovery" in body else None,
    )
    return 200, {"ok": True, "flags": flags}

def post_graph_relations_refresh(body: dict[str, Any], _ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /api/graph-relations/refresh — trigger index rebuild.

    Body:
        cities (list, optional): list of city dicts to rebuild index from.
        repoPaths (list, optional): direct repo paths for index build.
    """
    cities = body.get("cities", [])
    repo_paths = body.get("repoPaths", [])

    # Cheap validation first — don't burn rate-limit tokens on bad input.
    if not cities and not repo_paths:
        return 400, {"error": "Provide either 'cities' or 'repoPaths' in the request body"}

    # Fase 1 / audit 1.2: per-endpoint cap (5/min). A full graph index
    # rebuild reads + writes the whole index — one of the heaviest
    # operations the bridge can do. Cap it so a stuck "refresh" button
    # or a malicious extension can't pin the CPU.
    from server.bridge import _endpoint_rate_limiter
    if not _endpoint_rate_limiter.check_and_consume("post_graph_relations_refresh"):
        return 429, {"error": "rate_limit", "endpoint": "post_graph_relations_refresh"}

    if cities:
        result = _cga.build_repo_index_from_cities(cities)
        return 200, result
    else:
        result = _gr.build_or_refresh_index(repo_paths)
        return 200, result

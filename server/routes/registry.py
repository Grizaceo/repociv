"""Exact-match HTTP route tables (path → handler).

Extracted from ``bridge.py``'s ``BridgeHandler``, which used to rebuild these
dicts on every single request. Centralizing them in the routes/ layer keeps the
HTTP-server module lean and makes the route map a single, greppable source of
truth. Resolution is unchanged: the same paths map to the same handlers that
``bridge.py`` dispatched before.

Handlers are sourced straight from the ``routes/*`` domain modules; these only
import ``bridge`` lazily (inside functions), so this module loads cleanly at
import time.

Note: parameterised / prefix routes (``/tasks/{repo}/{id}``, ``/api/wonders/{id}``,
``/harnesses/{id}``, …) still dispatch imperatively in ``bridge.py`` because they
mutate the request context; only the no-param exact matches live here.
"""
from __future__ import annotations

from typing import Any, Callable

from server.agent_processes import get_agent_processes
from server.kanban_writer import post_kanban_board
from server.agent_positions import post_agent_events
from server.routes import core as _routes_core
from server.routes import external_agents as _routes_ext
from server.routes import foreign as _routes_foreign
from server.routes import graph as _routes_graph
from server.routes import graph_relations as _routes_grel
from server.routes import onboarding as _routes_onb
from server.routes import pending as _routes_pending
from server.routes import providers as _routes_prov
from server.routes import roundtablet as _routes_rt
from server.routes import tasks as _routes_tasks
from server.routes import wonder_ops as _routes_wops
from server.routes.pending_work import get_pending_work
from server.routes.agent_connect import get_agent_connect, post_agent_connect

# ── GET: no path params, matched by exact string ───────────────────────────────
GET_EXACT: dict[str, Callable[..., Any]] = {
    "/health": _routes_core.get_health,
    "/ready": _routes_core.get_ready,
    "/missions": _routes_core.get_missions,
    "/subagents": _routes_core.get_subagents,
    "/api/external-agents": _routes_ext.get_external_agents,
    "/api/external-agents/sessions": _routes_ext.get_external_agent_sessions,
    "/api/own-sessions": _routes_ext.get_own_sessions,
    "/api/own-sessions/chat": _routes_ext.get_own_session_chat,
    "/api/herdr/agents": _routes_ext.get_herdr_agents,
    "/gpu": _routes_core.get_gpu,
    "/pending": _routes_pending.get_pending,
    "/context": _routes_core.get_context,
    "/approvals": _routes_core.get_approvals,
    "/agents": _routes_core.get_agents,
    "/agents/capabilities": _routes_core.get_agents_capabilities,
    "/providers": _routes_core.get_chat_config,
    "/metrics": _routes_core.get_metrics,
    "/directives/stats": _routes_core.get_directives_stats,
    "/directives/suggest": _routes_core.get_directives_suggest,
    "/harnesses": _routes_core.get_harnesses,
    "/api/config/default-harness": _routes_core.get_default_harness,
    "/log": _routes_core.get_log,
    "/tasks": _routes_tasks.get_tasks,
    "/api/agent-processes": get_agent_processes,
    "/providers/live": _routes_prov.get_providers_live,
    "/api/hermes/status": _routes_core.get_hermes_status_route,
    "/api/kanban": _routes_core.get_kanban,
    "/api/kanban/boards": _routes_core.get_kanban_boards,
    "/ws": _routes_core.get_ws_info,
    "/api/news/latest": _routes_graph.get_latest_news,
    "/api/news/sources": _routes_graph.get_news_sources,
    "/api/wonders": _routes_graph.get_wonders,
    "/api/wonders/launchable": _routes_wops.get_wonder_launchable,
    "/wonders": _routes_graph.get_wonders,  # legacy alias
    "/api/graph-relations": _routes_grel.get_graph_relations,
    "/api/graph-relations/stats": _routes_grel.get_graph_relations_stats,
    "/api/foreign/repo-profile": _routes_foreign.get_repo_profile,
    "/api/foreign/reports": _routes_foreign.get_reports,
    "/api/profiles": _routes_core.get_profiles,
    # Onboarding: multi-root + repo selections
    "/api/map-roots": _routes_onb.get_map_roots,
    "/api/map-root": _routes_onb.get_map_root,
    "/api/repo-selections": _routes_onb.get_repo_selections,
    "/api/repos": _routes_onb.get_scanned_repos,
    "/api/repos/selected": _routes_onb.get_selected_repos,
    "/api/repos/all-roots": _routes_onb.get_all_roots_repos,
    "/api/pending-work": get_pending_work,
    "/api/agent-connect": get_agent_connect,
    "/api/telemetry/usage": _routes_core.get_telemetry_usage,
    "/api/roundtablet/bots": _routes_rt.get_roundtablet_bots,
}

# ── POST: no path params, matched by exact string ──────────────────────────────
POST_EXACT: dict[str, Callable[..., Any]] = {
    "/api/agent-events": post_agent_events,
    "/api/telemetry/ui": _routes_core.post_telemetry_ui,
    "/api/kanban/boards": post_kanban_board,
    "/api/agent-connect": post_agent_connect,
    "/directives/record": _routes_core.post_directives_record,
    "/commands": _routes_core.post_commands,
    "/pending/add": _routes_pending.post_pending_add,
    "/pending/resolve": _routes_pending.post_pending_resolve,
    "/pending/edit": _routes_pending.post_pending_edit,
    "/pending/delete": _routes_pending.post_pending_delete,
    "/pending/state": _routes_pending.post_pending_state,
    "/api/news/read": _routes_graph.post_news_read,
    "/api/news/scan": _routes_graph.post_news_scan,
    "/api/news/sources/add": _routes_graph.post_news_source_add,
    "/api/news/sources/remove": _routes_graph.post_news_source_remove,
    "/api/foreign/report": _routes_foreign.post_foreign_report,
    "/api/graph-relations/refresh": _routes_grel.post_graph_relations_refresh,
    "/session/reset": _routes_core.post_session_reset,
    "/model/override": _routes_core.post_model_override,
    "/api/config/default-harness": _routes_core.post_default_harness,
    "/subagents/cancel": _routes_core.post_subagent_cancel,
    "/api/profiles": _routes_core.post_profiles,
    "/api/profiles/delete": _routes_core.post_profiles_delete,
    "/api/roundtablet/round": _routes_rt.post_roundtablet_round,
    "/api/wonders/connect": _routes_wops.post_wonder_connect,
    # Onboarding POST: multi-root + repo selections
    "/api/map-roots": _routes_onb.post_add_map_root,
    "/api/map-roots/activate": _routes_onb.post_activate_map_root,
    "/api/map-roots/remove": _routes_onb.post_remove_map_root,
    "/api/map-roots/pick": _routes_onb.post_pick_map_root,
    "/api/map-root/pick": _routes_onb.post_pick_map_root,
    "/api/repo-selections": _routes_onb.post_persist_selection,
    "/api/repo-selections/add": _routes_onb.post_add_selected_repo,
    "/api/repo-selections/remove": _routes_onb.post_remove_selected_repo,
}

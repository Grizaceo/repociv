"""RepoCiv HTTP route handlers split by domain (Phase 4)."""
from __future__ import annotations

import json as _json_lib
import os
import time
from pathlib import Path
from typing import Any

from server.routes import health as _health_routes
from server.routes import profile_registry as _profile_routes

RouteContext = dict[str, Any]

from server.routes.providers_live import (  # noqa: E402,F401  (re-exported; moved out of this module)
    _auth_headers,
    _probe_url,
    _extract_model_ids,
    get_providers_live,
)

def _error(status: int, error: str, cause: str, hint: str) -> tuple[int, dict]:
    """Return a structured error envelope: {error, cause, hint}."""
    return status, {"error": error, "cause": cause, "hint": hint}


# Module-level indirection (R05) so tests can stub the diagnostic source.
_build_identity = None


def get_health(ctx: "RouteContext") -> tuple[int, Any]:
    return _health_routes.get_health(
        ctx, identity_source=lambda: _build_identity, now=lambda: time.time(),
    )

def get_external_agents(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/external-agents — Suvadu / Hermes agent sessions (metadata only)."""
    from server import suvadu_tracker as _suvadu
    return 200, _suvadu.snapshot()

def get_external_agent_sessions(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/external-agents/sessions — every recent session, active or not."""
    from server import suvadu_tracker as _suvadu
    return 200, _suvadu.sessions()

def get_own_sessions(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/own-sessions — RepoCiv's own sessions on disk + liveness."""
    from server import own_sessions as _own
    return 200, _own.snapshot()

def post_own_session_close(body: Any, ctx: "RouteContext") -> tuple[int, Any]:
    """POST /api/own-sessions/<unit>/close — retire the session's map unit.

    Explicit user action only: marks the canonical ``status: closed`` so the
    next snapshot reports the unit as closed (and the client despawns it).
    Never infers closure from liveness — an idle conversation is not a dead
    one (resumable-chat model, docs/plans/2026-09-19-hud-agentes-y-sesiones.md).
    """
    from server import sessions as _sessions

    unit_id = str((ctx or {}).get("params", {}).get("unit", ""))
    if not unit_id or not unit_id.replace("-", "").replace("_", "").isalnum():
        return 400, {"error": "invalid unit id"}
    canonical = _sessions.get(unit_id)
    if not isinstance(canonical, dict):
        return 404, {"error": "no such own session"}
    data = _sessions.patch(unit_id, status="closed")
    return 200, {"ok": True, "unit": unit_id, "status": data.get("status", "closed")}

def _resolve_claude_live_cwd(raw_cwd: str, city: str = "") -> str | None:
    """Resolve and confine a claude-live working directory.

    When workspace roots are configured in repo_roots_state, the directory must
    belong to a selected repository (or the RepoCiv capital checkout). Always
    reject system/credential directories (/etc, ~/.ssh, ~/.gnupg, state root).
    """
    from server import agent_paths as _ap
    from server import repo_roots_state as _rrs
    from server.state_paths import repociv_home

    expanded = os.path.realpath(os.path.expanduser(raw_cwd.strip())) if raw_cwd.strip() else ""
    if not expanded or not os.path.isdir(expanded):
        return None
    home = os.path.realpath(os.path.expanduser("~"))
    forbidden = (
        "/etc",
        "/proc",
        "/sys",
        "/dev",
        "/root",
        os.path.join(home, ".ssh"),
        os.path.join(home, ".gnupg"),
        os.path.realpath(str(repociv_home())),
    )
    if any(_ap.path_is_within(expanded, f) for f in forbidden if f):
        return None
    state = _rrs.load_state()
    roots = state.get("roots", {})
    if isinstance(roots, dict) and roots:
        selected = _rrs.resolve_selected_repo(city or os.path.basename(expanded), expanded)
        if selected:
            return selected
        capital = os.path.realpath(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
        if expanded == capital:
            return capital
        return None
    return expanded


def post_claude_live_spawn(body: Any, ctx: "RouteContext") -> tuple[int, Any]:
    """POST /api/claude-live/spawn — start a process-owned Claude session in {cwd}.

    The channel is RepoCiv's own (server/claude_live.py): the process stays warm
    between turns and is the only addressable Claude surface — never a resume
    of the user's terminal session.
    """
    from server import claude_live

    payload = body if isinstance(body, dict) else {}
    raw_cwd = str(payload.get("cwd", "") or "")
    city = str(payload.get("city", "") or "")
    if not raw_cwd.strip() or not os.path.isdir(os.path.expanduser(raw_cwd.strip())):
        return 400, {"error": "invalid_cwd"}
    resolved = _resolve_claude_live_cwd(raw_cwd, city)
    if resolved is None:
        return 400, {"error": "untrusted_cwd"}
    try:
        return 200, claude_live.get_manager().spawn(resolved)
    except claude_live.ClaudeLiveError as exc:
        return exc.status, {"error": exc.code}

def post_claude_live_stop(body: Any, ctx: "RouteContext") -> tuple[int, Any]:
    """POST /api/claude-live/stop — end the session's process ({sessionId|nativeId})."""
    from server import claude_live

    payload = body if isinstance(body, dict) else {}
    key = str(payload.get("sessionId") or payload.get("nativeId") or "")
    try:
        session_id = claude_live.get_manager().stop(key)
    except claude_live.ClaudeLiveError as exc:
        return exc.status, {"error": exc.code}
    return 200, {"ok": True, "sessionId": session_id}

def get_external_agent_chat(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/external-agents/<session>/chat[?limit=N&refresh=1] — prompts + responses."""
    from server import suvadu_tracker as _suvadu
    params = ctx.get("params", {})
    try:
        limit = int(params.get("limit", "80"))
    except (TypeError, ValueError):
        limit = 80
    refresh = str(params.get("refresh", "")).lower() in ("1", "true", "yes")
    return _suvadu.chat(str(ctx.get("session_id", "")), limit=limit, refresh=refresh)

def post_external_agent_chat(body: Any, ctx: "RouteContext") -> tuple[int, Any]:
    """POST /api/external-agents/<session>/chat — deliver to a verified live session."""
    import uuid

    from server import suvadu_tracker as _suvadu

    session_id = str(ctx.get("session_id", ""))
    text = body.get("text") if isinstance(body, dict) else None
    return _suvadu.send_live_chat(session_id, text, uuid.uuid4().hex)

def get_external_agent_resume(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/external-agents/<session>/resume — the command to pick it back up."""
    from server import suvadu_tracker as _suvadu
    return _suvadu.resume(str(ctx.get("session_id", "")))

def post_external_agent_reply(body: Any, ctx: "RouteContext") -> tuple[int, Any]:
    """POST /api/external-agents/<session>/reply — run one turn with {text}.

    Policy first: this is the ``external_reply`` command type, so a policies.d
    overlay can promote it to approve/blocked before anything spawns."""
    from server import suvadu_tracker as _suvadu
    from server.command_schema import COMMAND_RISK, Command
    from server.policy import decide

    session_id = str(ctx.get("session_id", ""))
    text = str((body or {}).get("text", ""))
    cmd = Command(
        type="external_reply",
        target=session_id,
        risk=COMMAND_RISK.get("external_reply", "high"),
    )
    decision, reason = decide(cmd)
    if decision == "blocked":
        return 403, {"error": "blocked_by_policy", "reason": reason, "sessionId": session_id}
    if decision == "approve":
        return 409, {"error": "needs_approval", "reason": reason, "sessionId": session_id}
    return _suvadu.reply(session_id, text)

def get_ready(ctx: "RouteContext") -> tuple[int, Any]:
    return _health_routes.get_ready(ctx)

def get_missions(ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import load_missions
    return 200, load_missions()


def get_telemetry_usage(_ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/telemetry/usage — audit-ready usage summary (counts only)."""
    from server import ui_telemetry as _ut

    return 200, _ut.get_usage_summary()


def post_telemetry_ui(body: Any, _ctx: "RouteContext") -> tuple[int, Any]:
    """POST /api/telemetry/ui — record panel/hotkey integer counts on the bridge."""
    from server import ui_telemetry as _ut

    if not isinstance(body, dict):
        return 400, {"error": "invalid_payload"}
    kind = str(body.get("kind") or "")
    name = str(body.get("name") or "")
    count = body.get("count", 1)
    if not _ut.record_ui_event(kind, name, count if isinstance(count, int) else 1):
        return 400, {"error": "invalid_telemetry_event"}
    return 200, _ut.get_usage_summary()

def post_subagent_cancel(body: dict[str, Any], _ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /subagents/cancel — Recall a running subagent by id."""
    from server import subagent_tracker as _st

    subagent_id = str(body.get("subagentId") or body.get("subagent_id") or "").strip()
    if not subagent_id:
        return 400, {"ok": False, "error": "subagentId required"}
    return 200, _st.request_cancel(subagent_id)

def get_subagents(ctx: "RouteContext") -> tuple[int, Any]:
    from server import research_ledger as _rl
    from server import subagent_tracker as _st
    params = ctx.get("params", {})
    parent_unit = str(params.get("parentUnit") or params.get("parent_unit") or "")
    parent_mission = str(params.get("parentMission") or params.get("parent_mission") or "")
    active = str(params.get("active", "")).lower() in ("1", "true", "yes")
    ledger_rows = _rl.get_ledger().list_subagent_runs(
        parent_unit=parent_unit,
        parent_mission=parent_mission,
        active_only=active,
    )
    if ledger_rows:
        return 200, {"subagents": ledger_rows, "source": "duckdb"}
    memory = _st.list_active(parent_unit or None)
    if parent_mission:
        memory = [r for r in memory if r.get("parentMissionId") == parent_mission]
    return 200, {"subagents": memory, "source": "memory"}

def get_mission_tree(ctx: "RouteContext") -> tuple[int, Any]:
    from server import research_ledger as _rl
    from server import run_state as _run_state
    mission_id = str(ctx.get("mission_id") or "")
    if not mission_id:
        return 400, {"error": "mission_id required"}
    tree = _rl.get_ledger().get_mission_tree(mission_id)
    run_snap = _run_state.load(mission_id)
    if run_snap:
        tree["runState"] = run_snap
    return 200, tree

def get_gpu(ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import get_gpu_info
    return 200, get_gpu_info()

def get_pending(ctx: "RouteContext") -> tuple[int, Any]:
    from server.pending_tracker import load_pending_tasks
    from server.pending_local import load_local_tasks
    hermes_items = []
    try:
        hermes_items = load_pending_tasks()
        for it in hermes_items:
            it["source"] = "hermes"
    except Exception:
        pass
    local_items = load_local_tasks()
    return 200, hermes_items + local_items

def get_context(ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import _fatigue_state, _rest_areas
    return 200, {"ok": True, "fatigue": _fatigue_state, "restAreas": _rest_areas}

def get_approvals(ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import _get_approvals
    return 200, _get_approvals()

def get_agents(ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import _sched
    return 200, {
        "agents": _sched.get_agent_status(),
        "queueDepth": len(_sched.queue_snapshot()),
        "queue": _sched.queue_snapshot()[:20],
    }

def get_agents_capabilities(ctx: "RouteContext") -> tuple[int, Any]:
    from server.capabilities import capabilities_snapshot
    return 200, capabilities_snapshot()

def get_chat_config(ctx: "RouteContext") -> tuple[int, Any]:
    from server.provider_registry import _get_chat_config
    params = ctx.get("params", {})
    harness = (params.get("harness") or "").strip()
    return 200, _get_chat_config(harness=harness if harness else None)

def get_metrics(ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import _es, _sched, get_gpu_info, _to
    from server.metrics import compute_metrics
    from server import endpoint_usage as _endpoint_usage
    events = _es.read_events(since=0, limit=500)
    agent_status = _sched.get_agent_status()
    queue_depth = len(_sched.queue_snapshot())
    gpu = get_gpu_info()
    payload = compute_metrics(events, agent_status, queue_depth, gpu)
    payload["circuitOpenCount"] = _to.count_circuit_open()
    payload["endpointUsage"] = _endpoint_usage.get_stats(limit=25)
    return 200, payload

def get_directives_stats(ctx: "RouteContext") -> tuple[int, Any]:
    from server import directive_learner as _dl
    from server.bridge import _ds
    records = _ds.read_records()
    return 200, _dl.stats_snapshot(records)

def get_directives_suggest(ctx: "RouteContext") -> tuple[int, Any]:
    from server import directive_learner as _dl
    from server.bridge import _ds
    params = ctx.get("params", {})
    gesture = params.get("gesture", "")
    agent_id = params.get("agent", "MAIN")
    records = _ds.read_records()
    extra_ctx: dict[str, Any] | None = None
    ctx_keys = ("repoType", "testStatus", "lastCmdType")
    if any(params.get(k) for k in ctx_keys):
        extra_ctx = {k: params[k] for k in ctx_keys if params.get(k)}
    return 200, _dl.suggest(gesture, agent_id, records, current_context=extra_ctx)

def get_harnesses(ctx: "RouteContext") -> tuple[int, Any]:
    from server import harness_registry as _hr
    return 200, _hr.list_harnesses()


def get_harness_by_id(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /harnesses/{id} — return a single harness descriptor by id.

    The bridge fills ``ctx['harness_id']`` from the path segment. Returns the
    bare descriptor (mirroring ``get_harnesses``' unwrapped list shape, which
    ``recoveryClient.getHarness`` consumes directly) on 200, or a structured
    404 envelope when no harness matches — never an unhandled 500.
    """
    from server import harness_registry as _hr
    harness_id = ctx.get("harness_id", "")
    harness = _hr.get_harness(harness_id)
    if harness is None:
        return _error(
            404,
            f"harness '{harness_id}' not found",
            "no registered harness has this id",
            "GET /harnesses to list the valid harness ids",
        )
    return 200, harness


def get_default_harness(_ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/config/default-harness — return the user's chosen default harness.

    Onboarding writes this in step 2 of the panel; until then it is None
    and MAIN's capabilities stay empty (the bridge does not crash on missing
    config — it just refuses capability-gated commands).
    """
    from server import config_store as _cs
    return 200, {"harness": _cs.get_default_harness()}


def post_default_harness(body: dict[str, Any], _ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /api/config/default-harness — persist the user's harness choice.

    Body: { "harness": "hermes" | "claude" | "codex" | "cursor" | "openclaw" | "opencode" }
    Response 200: { "harness": "<normalized>" }
    Response 400: { "error": "<reason>" }
    """
    from server import config_store as _cs
    harness = body.get("harness")
    if not isinstance(harness, str) or not harness.strip():
        return 400, {"error": "harness is required and must be a non-empty string"}
    try:
        normalized = _cs.set_default_harness(harness)
    except ValueError as exc:
        return 400, {"error": str(exc)}
    return 200, {"harness": normalized}


def get_profiles(_ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/profiles — return the user's profile registry.

    The registry is a dict of name -> {"harness": ..., ...optional fields}.
    The shipped default is one profile per built-in harness, but the user
    can rename, add, or remove profiles at any time.
    """
    return _profile_routes.get_profiles(_ctx)


def post_profiles(body: dict[str, Any], _ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /api/profiles — create or update a profile.

    Body: { "name": "<name>", "harness": "<harness>", ...optional }
    Response 200: { "profile": {...normalized entry...} }
    Response 400: { "error": "<reason>" }
    """
    return _profile_routes.post_profiles(body, _ctx)


def post_profiles_delete(body: dict[str, Any], _ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /api/profiles/delete — remove a profile by name.

    Body: { "name": "<name>" }
    Response 200: { "ok": True }
    Response 404: { "error": "profile '<name>' not found" }
    Response 400: { "error": "<reason>" }
    """
    return _profile_routes.post_profiles_delete(body, _ctx)


def get_profile_identity(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/profiles/{name}/identity — read identity (Alma) for a profile.

    URL param: name (profile name)
    Response 200: { "content": str, "path": str, "exists": bool }
    Response 404: { "error": "profile not found" }
    """
    from server import config_store as _cs
    from server import profile_identity as _pi
    params = ctx.get("params", {})
    name = str(params.get("name") or "").strip()
    if not name:
        return 400, {"error": "profile name is required"}
    profile = _cs.get_profile(name)
    if profile is None:
        return 404, {"error": f"profile {name!r} not found"}
    harness = profile.get("harness", "")
    harness_ref = profile.get("harness_ref", "default")
    identity_mode = profile.get("identity_mode", "managed")
    return 200, _pi.read_identity(name, harness, harness_ref, identity_mode)


def post_profile_identity(body: dict[str, Any], ctx: dict[str, Any]) -> tuple[int, Any]:
    """POST /api/profiles/{name}/identity — write identity (Alma) for a profile.

    URL param: name (profile name)
    Body: { "content": "<markdown text>" }
    Response 200: { "ok": bool, "path": str }
    """
    from server import config_store as _cs
    from server import profile_identity as _pi
    params = ctx.get("params", {})
    name = str(params.get("name") or "").strip()
    if not name:
        return 400, {"error": "profile name is required"}
    profile = _cs.get_profile(name)
    if profile is None:
        return 404, {"error": f"profile {name!r} not found"}
    content = body.get("content")
    if not isinstance(content, str):
        return 400, {"error": "content must be a string"}
    harness = profile.get("harness", "")
    harness_ref = profile.get("harness_ref", "default")
    identity_mode = profile.get("identity_mode", "managed")
    result = _pi.write_identity(name, harness, content, harness_ref, identity_mode)
    if not result.get("ok"):
        return 500, result
    return 200, result


def get_profile_harness_options(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/profiles/{name}/harness-options — list available harness_ref values.

    URL param: name (profile name)
    Response 200: { "options": [str, ...], "harness": str }
    """
    from server import config_store as _cs
    from server import profile_identity as _pi
    params = ctx.get("params", {})
    name = str(params.get("name") or "").strip()
    if not name:
        return 400, {"error": "profile name is required"}
    profile = _cs.get_profile(name)
    if profile is None:
        return 404, {"error": f"profile {name!r} not found"}
    harness = profile.get("harness", "")
    options = _pi.list_harness_options(harness)
    return 200, {"options": options, "harness": harness}


def get_harness_profiles(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/harness-profiles?harness=hermes — list native profiles for a harness.

    For hermes: subdirs of ~/.hermes/profiles/ (main, lexo-alpha, ...) — the
    same profiles the Hermes app shows in its own profile selector. For
    codex/openclaw: best-effort via list_harness_options. Claude, Cursor and
    OpenCode have no native profile list (empty).

    Response 200:
        {"profiles": [str, ...], "harness": str}
    With ?with_identity=1 (hermes only) each entry is enriched with the
    real identity already computed by get_roster (avatar_kind / avatar_url /
    pet / face_url) — single source of truth, no catalogue duplication, no
    profile.yaml read. Read-only; names come from list_harness_options
    (profile dir names, valid slugs — never concatenated into a path).
    """
    from server import profile_identity as _pi

    params = ctx.get("params", {})
    harness = str(params.get("harness") or "").strip().lower()
    if not harness:
        return 400, {"error": "harness query param is required"}
    options = _pi.list_harness_options(harness)

    want_identity = str(params.get("with_identity") or "").lower() in ("1", "true", "yes")
    if want_identity and harness == "hermes":
        # Reuse get_roster's computed identity (single source, read-only).
        _, body = get_roster({"params": {"harness": "hermes"}})
        by_name = {b["name"]: b for b in body.get("bots", [])}
        profiles = [
            {
                "name": name,
                "avatar_kind": by_name.get(name, {}).get("avatar_kind"),
                "avatar_url": by_name.get(name, {}).get("avatar_url"),
                "pet": by_name.get(name, {}).get("pet"),
                "face_url": by_name.get(name, {}).get("face_url"),
            }
            for name in options
        ]
        return 200, {"profiles": profiles, "harness": harness}

    return 200, {"profiles": options, "harness": harness}


# ─── Bot Mode roster (read-only) ─────────────────────────────────────────────
# GET /api/roster and /api/roster/asset/<file> expose each Hermes profile's
# installed identity (a pet spritesheet and/or its assets/avatar.png) for the
# "➕ Bot" spawner and the unit avatars on the grid. Design constraints
# (red-team, @cobalt / @user):
#   * The bridge NEVER reads or writes profile.yaml / memberships / routines.
#   * Only a coarse signal (avatar_kind) and allowlisted asset files are
#     served; never arbitrary profile-internal files (path-traversal /
#     metadata-leak risk).


def _slug_ok(s: str) -> bool:
    """Allow only alnum / dash / underscore — blocks any path separator."""
    return bool(s) and all(ch.isalnum() or ch in "-_" for ch in s)


def get_roster(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/roster?harness=hermes — Bot Mode roster (read-only).

    Response 200: {
      "harness": str,
      "bots": [ {
        "name": str, "is_bot": true,
        "avatar_kind": "pet" | "face" | "asset" | null,
        "avatar_url":  str | null,            # asset allowlist URL
        "pet":  {"id","displayName","description"} | null,
        "face_url": str | null                # /api/roster/asset/<name>/avatar.png
      } ]
    }

    Identity is REAL and consistent across views: each bot exposes its Hermes
    identity (a pet spritesheet and/or its face avatar.png), read read-only
    from profiles/<name>/{pets/<pet>,assets/avatar.png}.
      - shadow-davi keeps the curated DAVI render asset (avatar_kind "asset").
      - a bot with a pet gets avatar_kind "pet" (eidos) — richest identity.
      - every other bot with assets/avatar.png gets avatar_kind "face".
      - only bots with NEITHER fall back to null (frontend glyph). Today all
        25 profiles have assets/avatar.png, so everyone has a real identity.

    Read-only: never writes profile.yaml / memberships. Paths confined to the
    profiles dir and slug-validated (no traversal possible).
    """
    from server import profile_identity as _pi
    from server.bridge import HERMES_ROOT  # type: ignore

    params = ctx.get("params", {})
    harness = str(params.get("harness") or "hermes").strip().lower()
    names = _pi.list_harness_options(harness)
    profiles_dir = HERMES_ROOT / "profiles"
    # Canonical pet preference per profile (first match wins); else first by name.
    # shadow-davi has its real pet "shadow" (hedgehog), so it gets avatar_kind
    # "pet" like any other pet-bearing bot — consistent identity everywhere.
    preferred_pet = {"eidos": "squirrel-girl-marvel", "shadow-davi": "shadow"}
    bots = []
    for name in names:
        pet_detail = None
        pet_url = None
        pet_dir = profiles_dir / name / "pets"
        if pet_dir.is_dir():
            pet_ids = sorted(p.parent.name for p in pet_dir.glob("*/pet.json"))
            canon = next((p for p in pet_ids if p == preferred_pet.get(name)), None)
            if canon is None and pet_ids:
                canon = pet_ids[0]
            if canon:
                pj = pet_dir / canon / "pet.json"
                try:
                    meta = _json_lib.loads(pj.read_text())
                except Exception:
                    meta = {}
                pet_detail = {
                    "id": meta.get("id") or canon,
                    "displayName": meta.get("displayName", canon),
                    "description": meta.get("description", ""),
                }
                pet_url = f"/api/roster/asset/{name}/pet/{canon}.webp"
        face_url = None
        if (profiles_dir / name / "assets" / "avatar.png").is_file():
            face_url = f"/api/roster/asset/{name}/avatar.png"
        if pet_detail:
            bots.append(
                {
                    "name": name,
                    "is_bot": True,
                    "avatar_kind": "pet",
                    "avatar_url": pet_url,
                    "pet": pet_detail,
                    "face_url": face_url,
                }
            )
        elif face_url:
            bots.append(
                {
                    "name": name,
                    "is_bot": True,
                    "avatar_kind": "face",
                    "avatar_url": face_url,
                    "face_url": face_url,
                }
            )
        else:
            bots.append(
                {"name": name, "is_bot": True, "avatar_kind": None, "avatar_url": None}
            )
    return 200, {"harness": harness, "bots": bots}


def get_roster_asset(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/roster/asset/<file> — serve opt-in identity assets.

    Allowlist (no traversal, slug-validated, files confined to the profiles
    dir):
      - "davi_avatar_render.png"   (legacy curated DAVI render)
      - "<name>/avatar.png"        (a bot's face, kind "face")
      - "<name>/pet/<petid>.webp"  (a bot's pet spritesheet, kind "pet")

    Returns (200, bytes) on success. Read-only; never writes profile.yaml.
    """
    from server.bridge import HERMES_ROOT  # type: ignore

    asset = str(ctx.get("asset", "")).strip().lstrip("/")
    profiles_dir = HERMES_ROOT / "profiles"

    # Legacy single-file allowlist (DAVI render)
    if asset == "davi_avatar_render.png":
        candidates = [
            "/mnt/c/Users/usuario/Desktop/davi_avatar_render.png",
            str(HERMES_ROOT / "profiles" / "davi" / "davi_avatar_render.png"),
        ]
        for c in candidates:
            p = Path(c)
            if p.is_file():
                return 200, p.read_bytes()
        return 404, {"error": "asset not found"}

    parts = asset.split("/")
    if len(parts) == 2 and parts[1] == "avatar.png":
        name = parts[0]
        if not _slug_ok(name):
            return 400, {"error": "invalid name"}
        p = profiles_dir / name / "assets" / "avatar.png"
        if p.is_file():
            return 200, p.read_bytes()
        return 404, {"error": "asset not found"}

    if len(parts) == 3 and parts[1] == "pet" and parts[2].endswith(".webp"):
        name = parts[0]
        petid = parts[2].removesuffix(".webp")  # drop the extension exactly
        if not _slug_ok(name) or not _slug_ok(petid):
            return 400, {"error": "invalid name"}
        # Force the basename to spritesheet.webp so no other file can be served.
        p = profiles_dir / name / "pets" / petid / "spritesheet.webp"
        if p.is_file():
            return 200, p.read_bytes()
        return 404, {"error": "asset not found"}

    return 404, {"error": "unknown asset"}



def get_log(ctx: "RouteContext") -> tuple[int, Any]:
    from server.bridge import _es
    params = ctx.get("params", {})
    try:
        n = min(max(1, int(params.get("n", "100"))), 500)
        event_type_filter = params.get("type", "")
    except Exception:
        n, event_type_filter = 100, ""
    if params.get("metadata") == "1":
        # Read the canonical JSONL, not a second history store. Never send prompts,
        # command payloads, output, errors, credentials or arbitrary actor text.
        # ExecutionIdentityRecorded fields (harness, profileName, agentName,
        # unitId, provider, model, commandType) are safe identity metadata only.
        safe_fields = {
            "repo", "taskKey", "runId", "commandId", "agentId", "pid",
            "processIdentity", "phase",
            "harness", "profileName", "agentName", "unitId", "provider",
            "model", "commandType", "unitName",
        }
        rows = []
        cursor = 0
        path = _es._store_path
        if path is not None and path.exists():
            try:
                with path.open("rb") as stream:
                    stream.seek(0, 2)
                    size = stream.tell()
                    before = params.get("before")
                    end = min(size, max(0, int(before))) if before is not None else size
                    start = max(0, end - 262144)  # Bound disk work and response memory per page.
                    stream.seek(start)
                    chunk = stream.read(end - start)
                if start > 0:
                    boundary = chunk.find(b"\n")
                    if boundary < 0:
                        chunk = b""
                    else:
                        start += boundary + 1
                        chunk = chunk[boundary + 1:]
                offsets = []
                position = start
                for line in chunk.splitlines(keepends=True):
                    offsets.append((position, line))
                    position += len(line)
                cursor = start if offsets else max(0, end - 262144)
                for offset, raw in reversed(offsets):
                    try:
                        event = _json_lib.loads(raw)
                    except (ValueError, UnicodeError):
                        continue
                    if not isinstance(event, dict) or event.get("type") == "AgentOutputChunk":
                        continue
                    data = event.get("data") or {}
                    if not isinstance(data, dict):
                        data = {}
                    safe = {k: v for k, v in data.items() if k in safe_fields and isinstance(v, (str, int))}
                    if event.get("type") == "CommandCreated" and isinstance(data.get("type"), str):
                        safe["commandType"] = data["type"]
                    rows.append({"id": event.get("id"), "commandId": event.get("commandId", ""),
                                 "type": event.get("type", ""), "timestamp": event.get("timestamp", 0),
                                 "data": safe, "sourceOffset": offset})
                    if len(rows) >= n:
                        cursor = offset
                        break
            except ValueError:
                return 400, {"error": "invalid_history_cursor"}
            except OSError:
                return 503, {"error": "activity_unavailable"}
        result = list(reversed(rows))
        if params.get("paged") == "1":
            return 200, {"events": result, "before": cursor, "more": cursor > 0}
        # Compatibility: metadata arrays are also bounded, never full-history scans.
        return 200, result
    events = _es.read_events(since=0, limit=500)
    if event_type_filter:
        events = [e for e in events if e.get("type") == event_type_filter]
    return 200, events[-n:]

def get_ws_info(ctx: "RouteContext") -> tuple[int, Any]:
    """Return WebSocket connection info for the frontend."""
    from server.bridge import BRIDGE_WS_PORT
    return 200, {
        "wsUrl": f"ws://localhost:{BRIDGE_WS_PORT}",
        "wsPort": BRIDGE_WS_PORT,
        "protocol": "websocket",
        "authRequired": bool(os.environ.get("REPOCIV_TOKEN", "")),
    }

from server.routes.commands import (  # noqa: E402,F401  (re-exported; moved out of this module)
    post_directives_record,
    _validate_command_target,
    post_commands,
    post_pending_add,
    post_pending_resolve,
    post_pending_edit,
    post_pending_delete,
    post_pending_state,
    _validate_unit_id,
    post_session_reset,
    post_model_override,
)


# ─── Hermes status (Fase 1 / audit 1.1) ──────────────────────────────────────
# Endpoint that the frontend's "degraded mode" banner consults. Returns
# a structured reachability object (always 200, even when Hermes is down,
# so the UI can read the body and decide what to render). See
# server/hermes_status.py for the probe + cache details.
def get_hermes_status_route(_ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/hermes/status — Hermes reachability + cache metadata.

    Always returns 200 with a structured body. The UI reads ``available``
    to decide whether to show the "Hermes ausente" banner and
    ``error`` / ``latencyMs`` to populate the degraded-mode details.
    """
    from server.hermes_status import probe_hermes
    status = probe_hermes()
    return 200, status


def get_kanban(ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/kanban — Hermes kanban board (read-only).

    Query params:
        board (str, optional): board slug; omitted → the active board.
    """
    from server import kanban_reader as _kb

    params = ctx.get("params") or {}
    slug = str(params.get("board", "") or "").strip()
    return 200, _kb.get_board(slug)


def get_kanban_boards(_ctx: "RouteContext") -> tuple[int, Any]:
    """GET /api/kanban/boards — every board on disk with status counts."""
    from server import kanban_reader as _kb

    return 200, {"boards": _kb.list_boards()}

"""Agent execution layer for RepoCiv bridge.

Kept outside bridge.py so HTTP routing, transport, and long-running agent work
can be tested independently.
"""

from __future__ import annotations

import json  # noqa: F401  (read by harness_runners via this module)
import os
import re
import shutil as shutil  # Re-export shared module so patches to shutil.which still apply.
import subprocess  # noqa: F401  (read by harness_runners via this module)
import tempfile  # noqa: F401  (read by harness_runners via this module)
import time
import uuid
import urllib.request  # noqa: F401  (read by harness_runners via this module)
from pathlib import Path
from typing import Any, Callable

from server import claude_session_args  # noqa: F401  (read by harness_runners via this module)
from server import claude_sessions as _claude_sessions  # noqa: F401  (read by harness_runners via this module)
from server import devin_sessions as _devin_sessions  # noqa: F401  (read by harness_runners via this module)
from server import devin_threads as _devin_threads  # noqa: F401  (read by harness_runners via this module)
from server import cli_discovery, harness_output, hermes_request_payload, hermes_session_store, opencode_stream  # noqa: F401  (read by harness_runners via this module)
from server import event_store as _es
from server import subagent_tracker as _subagent_tracker
from server.mission_harness import MissionHarnessContext, log_swarm_tracking_capability, swarm_track_enabled  # noqa: F401  (read by harness_runners via this module)
from server import directive_store as _ds
from server import sessions as _sessions
from server import container_runtime as _container_runtime
from server._env_filter import redact_env_for_spawn  # noqa: F401  (read by harness_runners via this module)
from server import run_state as _run_state
from server import runtime_adapters as _runtime_adapters
from server import security_harness as _security_harness
from server import token_ledger as _token_ledger
from server import repo_roots_state as _rrs
from server import agent_paths as _agent_paths
from server.quest import generate_quest_name
from server import execution_identity as _exec_identity
from .state_paths import repociv_home

SendFn = Callable[[dict[str, Any]], None]
SaveMissionFn = Callable[[dict[str, Any]], None]


def _noop_send(_event: dict[str, Any]) -> None:
    return None


def _noop_save(_mission: dict[str, Any]) -> None:
    return None


send_to_repociv: SendFn = _noop_send
save_mission: SaveMissionFn = _noop_save

# Per-unit model overrides set by /model/override endpoint (in-memory, resets on bridge restart)
_model_overrides: dict[str, dict[str, str]] = {}  # unit_id → {provider, model}


def set_model_override(unit_id: str, provider: str, model: str) -> None:
    _model_overrides[unit_id] = {"provider": provider, "model": model}


def configure(*, send: SendFn | None = None, save: SaveMissionFn | None = None) -> None:
    global send_to_repociv, save_mission
    if send is not None:
        send_to_repociv = send
        _subagent_tracker.configure(send=send)
    if save is not None:
        save_mission = save


# ─── Agent configuration ──────────────────────────────────────────────────────
# Two categories:
#
#   Built-in agents (ship with RepoCiv, work out of the box):
#     WORKER — stateless general executor (hermes profile: worker)
#     SCOUT  — stateless read-only analyst (hermes profile: scout)
#
#   Harness bypasses (unit type = harness selection, no independent identity):
#     OPENCLAW — always routes to openclaw harness
#     CLAUDE   — always routes to claude-code harness
#     CODEX    — always routes to codex harness
#
#   Personal profiles (NOT shipped; each user adds their own):
#     Example: MY_AGENT — create a Hermes profile at
#     ~/.hermes/profiles/<name> and add an entry here with a "profile" key.
#     The bridge will set HERMES_HOME to that profile directory and run the
#     hermes CLI subprocess, giving the agent its own config, SOUL.md, skills,
#     memory, and subagents.
#
AGENT_CONFIGS: dict[str, dict[str, Any]] = {
    # ── Built-in agents ────────────────────────────────────────────────────────
    "WORKER": {
        "agent": "main", "personality": "concise", "stateful": False,
        "profile": str(Path.home() / ".hermes" / "profiles" / "worker"),
        "system": (
            "You are a specialized execution agent. You have no memory of previous "
            "sessions or workspace context beyond what is provided in this mission. "
            "Solve the task using the minimum tokens necessary and return the result. "
            "Do not ask clarifying questions; make reasonable assumptions and proceed."
        ),
    },
    "SCOUT": {
        "agent": "main", "personality": "helpful", "stateful": False,
        "profile": str(Path.home() / ".hermes" / "profiles" / "scout"),
        "system": (
            "You are a specialized exploration agent. You have no memory of previous "
            "sessions or workspace context beyond what is provided in this mission. "
            "Inspect code, files, and repositories, then return a brief and actionable "
            "summary. Prioritize facts over opinions."
        ),
    },

    # ── Harness bypasses ───────────────────────────────────────────────────────
    # These are routing aliases — the unit name selects the harness directly.
    "OPENCLAW": {
        "agent": "main", "stateful": True,
    },
    "CLAUDE": {
        "stateful": True,   # enables --continue flag for session persistence
    },
    "CODEX": {
        "stateful": False,  # codex exec is stateless by design; flag has no effect
    },

    # Cursor bypass (runs cursor CLI for agent execution)
    "CURSOR": {
        "stateful": False,
    },

    "PRAETORIAN": {
        # stateful: Ultra carries mission context across steps; the other two
        # tiers stay stateless so cheap enjambres can be spawned freely.
        "agent": "main", "personality": "concise", "stateful": True,
        "profile": str(Path.home() / ".hermes" / "profiles" / "praetorian"),
    },
    # ── Personal profile example (not shipped) ─────────────────────────────────
    # Copy and adapt this block to add your own Hermes-based agent.
    # The "profile" key must point to a valid ~/.hermes/profiles/<name> directory.
    #
    # "MY_AGENT": {
    #     "agent": "main", "stateful": True,
    #     "profile": str(Path.home() / ".hermes" / "profiles" / "my-agent"),
    #     "system": "Brief identity description passed to the agent.",
    # },
}


# Fallback for unit types not in AGENT_CONFIGS (personal profiles not yet registered,
# or any agent spawned with a custom unit-id). Acts like a generic stateful hermes agent.
_DEFAULT_AGENT_CONFIG: dict[str, Any] = {
    "agent": "main", "personality": "technical", "stateful": True,
}


def _find_registry_profile(unit_id: str) -> tuple[str, dict[str, Any]] | None:
    """Return (registry_name, profile_dict) for a unit id, or None."""
    try:
        from . import config_store as _cs  # noqa: WPS433
    except Exception:
        return None
    base = unit_id.split("-")[0]
    for key in (unit_id, base, base.upper(), base.lower()):
        profile = _cs.get_profile(key)
        if profile is not None:
            return key, profile
    for name, profile in _cs.list_profiles().items():
        if name.upper() == base.upper():
            return name, profile
    return None


def _apply_identity_overlay(unit_id: str, config: dict[str, Any]) -> dict[str, Any]:
    """Prepend Alma / identity file content to the system prompt when present."""
    found = _find_registry_profile(unit_id)
    if not found:
        return config
    pname, profile = found
    try:
        from . import profile_identity as _pi  # noqa: WPS433
        identity = _pi.read_identity(
            pname,
            profile.get("harness", "hermes"),
            profile.get("harness_ref", "default"),
            profile.get("identity_mode", "managed"),
        )
        content = (identity.get("content") or "").strip()
        if not content:
            return config
        out = dict(config)
        existing = (out.get("system") or "").strip()
        block = f"## Alma / identidad del agente\n{content}"
        out["system"] = f"{existing}\n\n{block}" if existing else block
        return out
    except Exception:
        return config


def _get_agent_config(unit_id: str) -> dict[str, Any]:
    """Resolve agent config for a unit.

    Priority:
    1. config_store registry (user-registered profiles)
    2. AGENT_CONFIGS (built-in agents and harness bypasses)
    3. _DEFAULT_AGENT_CONFIG (fallback)

    The registry profile is merged with AGENT_CONFIGS so that built-in
    presets (stateful, agent name, system prompt) are preserved unless
    the profile overrides them. Registry fields map to config keys as:
      profile["harness_ref"] → config["harness_ref"]  (new — used by dispatch)
      profile["model"]       → skipped (handled by run_agent caller)
      profile["system_prompt"] → config["system"] (overrides default prompt)
    """
    base = unit_id.split("-")[0].upper()
    builtin = AGENT_CONFIGS.get(base, _DEFAULT_AGENT_CONFIG)

    # Try registry lookup using base name (UPPERCASE) and exact unit_id
    try:
        found = _find_registry_profile(unit_id)
        if found:
            _pname, registry_profile = found
            config = dict(builtin)  # start from built-in
            harness_ref = registry_profile.get("harness_ref", "default")
            if harness_ref and harness_ref != "default":
                config["harness_ref"] = harness_ref
            if registry_profile.get("system_prompt"):
                config["system"] = registry_profile["system_prompt"]
            if registry_profile.get("profile_path"):
                config["profile"] = registry_profile["profile_path"]
            elif harness_ref and harness_ref != "default" and registry_profile.get("harness") == "hermes":
                from pathlib import Path as _Path
                config["profile"] = str(_Path.home() / ".hermes" / "profiles" / harness_ref)
            return _apply_identity_overlay(unit_id, config)
    except Exception:
        pass

    return _apply_identity_overlay(unit_id, dict(builtin))


def _record_execution_identity(
    unit_id: str,
    mission_id: str,
    harness: str,
    config: dict[str, Any],
    provider: str = "",
    model: str = "",
) -> None:
    """Record canonical ExecutionIdentityRecorded for a real execution.

    Uses the harness actually chosen by routing (never the requested ``auto``).
    profileName/unitId/provider/model are evidence-gated in execution_identity;
    a legacy agentId is never promoted to a unitId and no profile path is stored.
    """
    try:
        canonical = _sessions.get(unit_id)
    except (OSError, RuntimeError):
        canonical = None
    _exec_identity.record(
        mission_id,
        "execute_agent",
        harness,
        unit_id,
        _find_registry_profile(unit_id),
        config,
        provider=provider,
        model=model,
        canonical=canonical,
    )


def _infer_model_label(unit_id: str) -> str:
    """Return a descriptive model label for token ledger based on unit type."""
    base = unit_id.split("-")[0].upper()
    label_map = {
        "OPENCLAW": "openclaw",
        "CLAUDE": "claude-code",
        "PRAETORIAN": "praetorian",
        "CODEX": "codex",
        "CURSOR": "cursor",
    }
    return label_map.get(base, os.environ.get("HERMES_MODEL", "claude-code"))


def _repos_root() -> str:
    return _agent_paths.repos_root(lambda: _rrs.active_root())


def _path_is_within(path: str, root: str) -> bool:
    return _agent_paths.path_is_within(path, root)


def resolve_agent_working_dir(city_id: str, repo_path: str = "") -> str | None:
    return _agent_paths.resolve_agent_working_dir(
        city_id, repo_path, runner_file=__file__,
        resolve_selected_repo=lambda city, repo: _rrs.resolve_selected_repo(city, repo),
    )


def _session_city_slug(city_id: str) -> str:
    """Normalize city id for Hermes/OpenClaw session keys (unit+city isolation)."""
    slug = re.sub(r"[^a-z0-9]+", "-", (city_id or "").strip().lower()).strip("-")
    return slug


def _build_stateful_session_id(
    unit_id: str,
    city_id: str = "",
    mission_id: str = "",
    *,
    stateful: bool = True,
) -> str:
    """Session id for harness adapters.

    Stateful sessions are scoped by unit+city so chatting in CARCOSA does not
    continue a prior thread from another city on the same MAIN unit.
    Stateless / empty / ``main`` cities keep the legacy unit-only key.
    """
    unit = (unit_id or "main").strip().lower() or "main"
    if not stateful:
        return f"repociv-{unit}-{mission_id}"
    city = _session_city_slug(city_id)
    if city and city != "main":
        return f"repociv-{unit}-{city}"
    return f"repociv-{unit}"


def _spatial_context_block(city_id: str, working_dir: str | None) -> str:
    """Facts about which repo/city this mission targets — models must not invent a fixed home repo."""
    return _agent_paths.spatial_context_block(
        city_id, working_dir, repos_root=lambda: _repos_root(),
    )


def _agent_spawn_env(
    parent_env: dict[str, str] | None = None, extra_keep: set[str] | frozenset[str] = frozenset()
) -> dict[str, str]:
    """Env for adapter subprocesses: redacted secrets, but the RepoCiv runtime
    vars the mission prompt tells the agent about (bridge URL + token) do get
    through — spawned agents are first-class citizens of the dashboard."""
    env = redact_env_for_spawn(parent_env, extra_keep={*extra_keep, "REPOCIV_TOKEN"})
    env["REPOCIV_BRIDGE_URL"] = _agent_paths.repociv_bridge_url()
    return env



def resolve_absolute_file_path(repo_path: str, file_path: str) -> str:
    return _agent_paths.resolve_absolute_file_path(
        repo_path, file_path, path_is_within=lambda path, root: _path_is_within(path, root),
    )


def run_agent(unit_id: str, city_id: str, mission: str, agent_type: str = "hero",
              command_id: str | None = None, harness: str = "",
              provider: str = "", model: str = "",
              profile: str = "",
              repo_path: str = "", file_path: str = "") -> None:
    mission_id = command_id or str(uuid.uuid4())[:8]
    quest_name = generate_quest_name(mission)
    started_at = time.time()
    working_dir = resolve_agent_working_dir(city_id, repo_path)
    if repo_path and not working_dir:
        error = "repoPath is not a selected RepoCiv repository"
        _es.record_failed(mission_id, error)
        send_to_repociv({"type": "log", "msg": error, "level": "error"})
        send_to_repociv({
            "type": "mission_complete",
            "missionId": mission_id,
            "unit": unit_id,
            "success": False,
            "duration": 0,
            "error": error,
        })
        return
    if file_path:
        if not working_dir:
            error = "filePath requires a selected repository"
            _es.record_failed(mission_id, error)
            send_to_repociv({"type": "log", "msg": error, "level": "error"})
            return
        try:
            abs_file_path = resolve_absolute_file_path(working_dir, file_path)
        except ValueError as exc:
            _es.record_failed(mission_id, str(exc))
            send_to_repociv({"type": "log", "msg": str(exc), "level": "error"})
            return
        mission = f"Trabaja en el archivo: `{abs_file_path}`\nInstrucción: {mission}"

    if not working_dir:
        send_to_repociv({
            "type": "log",
            "msg": (
                f"city_id={city_id!r}: no hay carpeta bajo {_repos_root()} — "
                "cwd del adaptador puede ser el del bridge (confunde el repo)."
            ),
            "level": "warn",
        })

    runtime = _runtime_adapters.default_agent_runtime(unit_id)

    mission_record: dict[str, Any] = {
        "id": mission_id, "unit": unit_id, "city": city_id, "mission": mission,
        "questName": quest_name, "agentType": agent_type, "startedAt": started_at,
        "completedAt": None, "status": "running", "summary": "", "lines": 0, "duration": 0,
    }
    save_mission(mission_record)
    _es.record_started(mission_id)
    _sessions.patch(
        unit_id,
        runtimeId=runtime.harness_id,
        repo=city_id,
        workingDirectory=working_dir or "",
        summary=quest_name,
        lastMissionId=mission_id,
    )
    _sessions.append_message(unit_id, "user", mission, {"missionId": mission_id, "city": city_id})
    _run_state.save(mission_id, {
        "unitId": unit_id,
        "runtimeId": runtime.harness_id,
        "repo": city_id,
        "commandType": "execute_agent",
        "phase": "executing",
        "status": "running",
        "retries": 0,
        "checkpointApproved": [],
        "filesTouched": [],
        "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(started_at)),
    })

    send_to_repociv({"type": "mission_start", "missionId": mission_id, "unit": unit_id, "questName": quest_name})
    send_to_repociv({"type": "building_start", "city": city_id, "building": quest_name,
                     "durationSeconds": 120, "missionId": mission_id})
    send_to_repociv({"type": "unit_work", "unit": unit_id, "cityId": city_id, "progress": 0})
    send_to_repociv({"type": "unit_state", "unit": unit_id, "state": "working"})

    success, output = _execute_streaming(unit_id, mission_id, mission, working_dir, city_id,
                                         harness=harness, provider=provider, model=model,
                                         profile_ref=profile)
    # Adapters return after proc.wait(): the owned session is gone (R03).
    from server import process_control as _process_control
    _process_control.release_owned_process(mission_id)

    duration = time.time() - started_at

    # Log token usage — character-count estimate (~4 chars/token) for subprocess
    # adapters. The hermes adapter also logs with real counts when available;
    # this call provides a baseline for all adapters.
    tokens_in, tokens_out = max(1, len(mission) // 4), max(1, len(output) // 4)
    model_label = model or _infer_model_label(unit_id)
    _token_ledger.get_ledger().log_usage(
        model=model_label,
        prompt_tokens=tokens_in,
        completion_tokens=tokens_out,
        agent=unit_id,
        city=city_id,
    )
    # H2: terminal events carry who ran it, with what, since when and the
    # (estimated) token cost, so the ledger stops reading SYSTEM/0 s/0 tokens.
    attribution: dict[str, Any] = {"agent": unit_id, "model": model_label, "started_at": started_at,
                                   "tokens_in": tokens_in, "tokens_out": tokens_out}

    mission_record.update({"completedAt": time.time(), "status": "complete" if success else "failed",
                           "summary": output[-500:], "duration": duration, "lines": len(output.splitlines())})
    save_mission(mission_record)

    if success:
        _es.record_completed(mission_id, output[-500:], **attribution)
        _ds.record_outcome(mission_id, "success", duration)
        _run_state.patch(
            mission_id,
            status="completed",
            phase="completed",
            finishedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            result=output[-500:],
        )
        send_to_repociv({"type": "building_complete", "city": city_id, "building": quest_name, "missionId": mission_id})
        send_to_repociv({"type": "log", "msg": f"{unit_id} completó: {quest_name}", "level": "success"})
    else:
        _es.record_failed(mission_id, output[-500:], **attribution)
        _ds.record_outcome(mission_id, "failure", duration)
        _run_state.patch(
            mission_id,
            status="failed",
            phase="failed",
            finishedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            error=output[-500:],
        )
        send_to_repociv({"type": "building_failed", "city": city_id, "building": quest_name, "missionId": mission_id})
        send_to_repociv({"type": "log", "msg": f"{unit_id} falló en: {quest_name}", "level": "warn"})

    send_to_repociv({"type": "unit_state", "unit": unit_id, "state": "idle"})
    send_to_repociv({"type": "mission_complete", "missionId": mission_id, "unit": unit_id,
                     "success": success, "duration": int(duration)})


def _bind_owned_process(proc: Any, mission_id: str, unit_id: str) -> None:
    """Record a spawned agent for observation and for bounded stop (R03).

    Adapters spawn with ``start_new_session=True`` so the agent leads its own
    process group; ``process_control`` only ever signals such a dedicated,
    identity-pinned session, never the bridge's own group.
    """
    from server.agent_processes import record_process_binding
    from server import process_control

    pid = getattr(proc, "pid", 0)
    record_process_binding(pid, mission_id, unit_id)
    process_control.register_owned_process(pid, mission_id, unit_id)


def _execute_streaming(unit_id: str, mission_id: str, mission: str,
                       working_dir: str | None = None,
                       city_id: str = "",
                       harness: str = "",
                       provider: str = "",
                       model: str = "",
                       profile_ref: str = "") -> tuple[bool, str]:
    config = _get_agent_config(unit_id)
    # A profile chosen in the chat header overrides the registry-resolved
    # profile path (registry wins only when the payload has none).
    if profile_ref:
        config = dict(config)
        config["profile"] = os.path.expanduser(profile_ref)
    base = unit_id.split("-")[0].upper()

    security = _security_harness.get_harness()
    gate = security.pre_dispatch_gate(mission)
    if gate.blocked:
        text = f"[security blocked] {gate.reason}\n"
        send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text})
        _es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    if not working_dir:
        # Align with _validate_command_target: hermes/auto may run without a
        # selected repo for any unit; CLI harnesses still need a cwd.
        if harness not in ("", "auto", "hermes"):
            text = "[security blocked] selected repository required for CLI agent execution\n"
            send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text})
            _es.record_output_chunk(mission_id, unit_id, text)
            return False, text.strip()
        # Repo-less chat is conversational only: direct Hermes HTTP, no CLI
        # cascade and no inherited bridge working directory.
        _record_execution_identity(unit_id, mission_id, "hermes", config,
                                   provider=provider, model=model)
        return _run_hermes_streaming(
            unit_id,
            mission_id,
            mission,
            config,
            None,
            city_id,
            model=model,
            provider=provider,
        )

    # Resolve harness from registry if not provided by payload.
    # For any unit, if the registry has a harness entry, use it.
    if not harness:
        try:
            from . import config_store as _cs  # noqa: WPS433
            profile = _cs.get_profile(unit_id) or _cs.get_profile(base) or _cs.get_profile(base.lower())
            if profile and profile.get("harness"):
                harness = _cs.normalize_harness_id(profile["harness"])
                send_to_repociv({
                    "type": "log",
                    "msg": f"[{unit_id}] harness from registry: {harness}",
                    "level": "info",
                })
        except Exception:
            pass

    # MAIN fallback: use configured default harness if still unset
    if base == "MAIN" and not harness:
        try:
            from . import config_store as _cs  # noqa: WPS433
            configured = _cs.get_default_harness()
            if configured:
                harness = configured
                send_to_repociv({
                    "type": "log",
                    "msg": f"[{unit_id}] harness from config: {harness}",
                    "level": "info",
                })
        except Exception:
            pass

    # Normalise "claude-code" alias → "claude"
    if harness == "claude-code":
        harness = "claude"

    # Resolve harness_ref from config (set by _get_agent_config from registry)
    harness_ref = config.get("harness_ref", "default")

    if _container_mode_enabled():
        _record_execution_identity(unit_id, mission_id, "docker-agent", config)
        return _run_container_streaming(unit_id, mission_id, mission, config, working_dir, city_id)

    # OPENCLAW bypass: always direct to OpenClaw regardless of harness selector
    if base == "OPENCLAW":
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: openclaw", "level": "info"})
        _record_execution_identity(unit_id, mission_id, "openclaw", config)
        return _run_openclaw_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                       harness_ref=harness_ref)

    # CLAUDE bypass: always direct to claude-code regardless of harness selector
    if base == "CLAUDE":
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: claude-code (bypass)", "level": "info"})
        _record_execution_identity(unit_id, mission_id, "claude", config,
                                   model=model)
        return _run_claude_code_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                          model=model or provider)

    # CODEX bypass: always direct to codex regardless of harness selector
    if base == "CURSOR":
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: cursor (bypass)", "level": "info"})
        _record_execution_identity(unit_id, mission_id, "cursor", config,
                                   model=model)
        return _run_cursor_agent_streaming(unit_id, mission_id, mission, config, working_dir, city_id, model=model or provider)
    if base == "CODEX":
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: codex (bypass)", "level": "info"})
        _record_execution_identity(unit_id, mission_id, "codex", config,
                                   model=model)
        return _run_codex_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                    model=model or provider, harness_ref=harness_ref)

    # OPENCODE bypass: always direct to opencode regardless of harness selector
    if base == "OPENCODE":
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: opencode (bypass)", "level": "info"})
        _record_execution_identity(unit_id, mission_id, "opencode", config, model=model)
        return _run_opencode_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                       model=model or provider, harness_ref=harness_ref)

    # DEVIN bypass: always direct to the Devin CLI regardless of harness selector
    if base == "DEVIN":
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: devin (bypass)", "level": "info"})
        _record_execution_identity(unit_id, mission_id, "devin", config, model=model)
        return _run_devin_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                    model=model or provider)

    # ── 3-layer dispatch: harness → provider → model ──────────────────────────
    # If the user selected a specific harness, use it directly.
    # The provider+model are passed through to the harness runner so it can
    # pick the right API endpoint and model ID.
    if harness and harness != "auto":
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: {harness}", "level": "info"})
        if harness == "openclaw" and _has_openclaw():
            _record_execution_identity(unit_id, mission_id, "openclaw", config, model=model)
            return _run_openclaw_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                           model=model or provider, harness_ref=harness_ref)
        if harness in ("claude", "claude-code") and _has_claude_code():
            _record_execution_identity(unit_id, mission_id, "claude", config, model=model)
            # For claude-code: if model includes provider prefix (e.g. openrouter/deepseek),
            # pass it through — claude CLI --model accepts provider/model format
            return _run_claude_code_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                              model=model or provider)
        if harness == "cursor" and _has_cursor():
            _record_execution_identity(unit_id, mission_id, "cursor", config, model=model)
            return _run_cursor_agent_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                               model=model or provider)
        if harness == "codex" and _has_codex():
            _record_execution_identity(unit_id, mission_id, "codex", config, model=model)
            return _run_codex_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                        model=model or provider, harness_ref=harness_ref)
        if harness == "opencode" and _has_opencode():
            _record_execution_identity(unit_id, mission_id, "opencode", config, model=model)
            return _run_opencode_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                           model=model or provider, harness_ref=harness_ref)
        if harness == "devin":
            # No cascade on a missing binary: falling through to hermes would
            # answer as if Devin had run. _run_devin_streaming reports the error.
            _record_execution_identity(unit_id, mission_id, "devin", config, model=model)
            return _run_devin_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                        model=model or provider)
        if harness == "hermes":
            # Check profile first: agents with a profile need HERMES_HOME
            # pointing at their profile dir, not the HTTP gateway which always
            # routes to the main profile.
            if config.get("profile"):
                if _has_hermes_cli():
                    send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: hermes-cli (profile)", "level": "info"})
                    _record_execution_identity(unit_id, mission_id, "hermes-cli", config, model=model)
                    return _run_hermes_cli_streaming(unit_id, mission_id, mission, config, working_dir,
                                                     city_id, model=model or provider)
                send_to_repociv({"type": "log", "msg": f"[{unit_id}] perfil configurado pero hermes CLI no encontrado", "level": "warn"})
            _record_execution_identity(unit_id, mission_id, "hermes", config, provider=provider, model=model)
            return _run_hermes_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                         model=model, provider=provider)
        # Unknown harness — fall through to cascade with a warning
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness '{harness}' no reconocido, usando cascade", "level": "warn"})

    # ── Default cascade: hermes → claude-code → openclaw ────────────────────

    # Agents with a profile path run via hermes CLI with HERMES_HOME pointed
    # at their profile, giving them their own config, skills, SOUL.md, memory,
    # subagents, etc.
    if config.get("profile"):
        if _has_hermes_cli():
            send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: hermes-cli", "level": "info"})
            _record_execution_identity(unit_id, mission_id, "hermes-cli", config,
                                       model=model)
            return _run_hermes_cli_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                             model=model or provider)
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] perfil configurado pero hermes CLI no encontrado — cayendo a HTTP", "level": "warn"})

    send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: hermes", "level": "info"})
    _record_execution_identity(unit_id, mission_id, "hermes", config,
                               provider=provider, model=model)
    success, output = _run_hermes_streaming(
        unit_id, mission_id, mission, config, working_dir, city_id,
        model=model, provider=provider,
    )
    if success:
        return success, output

    send_to_repociv({"type": "log", "msg": f"[{unit_id}] hermes falló → probando claude-code", "level": "warn"})
    if _has_claude_code():
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: claude-code (fallback)", "level": "info"})
        _record_execution_identity(unit_id, mission_id, "claude", config,
                                   model=model)
        success, output = _run_claude_code_streaming(unit_id, mission_id, mission, config, working_dir, city_id, model=model or provider)
        if success:
            return success, output

    if _has_openclaw():
        send_to_repociv({"type": "log", "msg": f"[{unit_id}] harness: openclaw (fallback)", "level": "info"})
        _record_execution_identity(unit_id, mission_id, "openclaw", config,
                                   model=model)
        return _run_openclaw_streaming(unit_id, mission_id, mission, config, working_dir, city_id,
                                       model=model or provider, harness_ref=harness_ref)

    msg = "[offline] Ningún adaptador de agente disponible (hermes, claude-code, openclaw). Sin ejecución real.\n"
    send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": msg})
    return False, msg.strip()


def _container_mode_enabled() -> bool:
    return os.environ.get("REPOCIV_AGENT_CONTAINER", "").lower() in {"1", "true", "yes"}


def _harness_ctx(
    unit_id: str,
    mission_id: str,
    city_id: str,
    resolved_harness: str,
    working_dir: str | None = None,
    provider: str = "",
    model: str = "",
) -> MissionHarnessContext:
    ctx = MissionHarnessContext(
        mission_id=mission_id,
        unit_id=unit_id,
        city_id=city_id,
        resolved_harness=resolved_harness,
        provider=provider,
        model=model,
        working_dir=working_dir,
    )
    log_swarm_tracking_capability(send_to_repociv, resolved_harness)
    return ctx


def _run_container_streaming(unit_id: str, mission_id: str, mission: str,
                             config: dict[str, Any],
                             working_dir: str | None = None,
                             city_id: str = "") -> tuple[bool, str]:
    if not working_dir:
        text = "[docker error] working directory is required for container mode\n"
        send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text})
        _es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    system_prompt = config.get("system", "")
    spatial = _spatial_context_block(city_id, working_dir)
    full_prompt = (
        f"{system_prompt}{spatial}\n\n{mission}" if system_prompt else f"{spatial}\n\n{mission}"
    )
    token = (
        os.environ.get(_container_runtime.DEFAULT_TOKEN_ENV)
        or os.environ.get("REPOCIV_TOKEN")
        or os.environ.get("X_REPOCIV_TOKEN")
    )
    command = _container_runtime.build_docker_run_command(
        repo_root=working_dir,
        mission=full_prompt,
        token=token,
    )
    harness = _security_harness.get_harness()
    gate = harness.pre_launch_gate(full_prompt, container_command=command)
    if gate.blocked:
        text = f"[security blocked] {gate.reason}\n"
        send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text})
        _es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    runtime_gate = harness.runtime_enforce(container_command=command)
    if runtime_gate.blocked:
        text = f"[runtime blocked] {runtime_gate.reason}\n"
        send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text})
        _es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    result = _container_runtime.run_agent_container(
        repo_root=working_dir,
        mission=full_prompt,
        token=token,
    )
    audit = harness.post_container_exit_audit(
        working_dir,
        result.output,
        changed_files=result.changed_files,
    )
    output = result.output
    for line in output.splitlines(keepends=True):
        send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": line})
        _es.record_output_chunk(mission_id, unit_id, line)
    if not audit.clean:
        text = f"[security audit failed] {audit.incident_level}\n"
        send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text})
        _es.record_output_chunk(mission_id, unit_id, text)
        return False, (output + text).strip()
    return result.ok, output


def _has_openclaw() -> bool:
    return _find_openclaw() is not None


def _find_openclaw() -> str | None:
    return cli_discovery.find_openclaw()


def _find_codex() -> str | None:
    return cli_discovery.find_codex()


def _has_codex() -> bool:
    return _find_codex() is not None


def _find_opencode() -> str | None:
    return cli_discovery.find_opencode()


def _has_opencode() -> bool:
    return _find_opencode() is not None


def _find_devin() -> str | None:
    return cli_discovery.find_devin()


def _has_devin() -> bool:
    return _find_devin() is not None


def _find_hermes_cli() -> str | None:
    return cli_discovery.find_hermes_cli()


def _has_hermes_cli() -> bool:
    return _find_hermes_cli() is not None


def _hermes_session_state_file() -> Path:
    """State file mapping (profile|unit|city) → real hermes session id.

    hermes-cli's `--continue <name>` resolves by session *title* or *id*,
    and our synthetic names (repociv-main-<city>) never match either, so
    stateful agents must remember the real session id printed at the end of
    each run (`session_id: <id>`) and resume with `--resume <id>`.
    """
    return repociv_home() / "hermes-sessions.json"


def _hermes_session_key(profile_path: str, unit_id: str, city_id: str) -> str:
    profile = os.path.basename(os.path.expanduser(profile_path).rstrip("/")) or "default"
    unit = (unit_id or "main").strip().lower() or "main"
    city = _session_city_slug(city_id)
    return f"{profile}|{unit}|{city}"


def _load_hermes_session_id(profile_path: str, unit_id: str, city_id: str) -> str:
    return hermes_session_store.load_session_id(
        state_file=lambda: _hermes_session_state_file(),
        session_key=lambda: _hermes_session_key(profile_path, unit_id, city_id),
    )


def _save_hermes_session_id(profile_path: str, unit_id: str, city_id: str, session_id: str) -> None:
    hermes_session_store.save_session_id(
        session_id,
        state_file=lambda: _hermes_session_state_file(),
        session_key=lambda: _hermes_session_key(profile_path, unit_id, city_id),
    )


def _extract_hermes_session_id(output: str) -> str:
    return harness_output.extract_hermes_session_id(output)


from server.harness_runners import (  # noqa: E402,F401  (re-exported; moved out of this module)
    _run_hermes_cli_streaming,
    _has_claude_code,
    _find_claude_code,
    _claude_session_args,
    _run_claude_code_streaming,
    _find_cursor_agent,
    _find_cursor_ide,
    _has_cursor,
    _parse_cursor_ndjson_chunk,
    _run_cursor_agent_streaming,
    _run_openclaw_streaming,
    _run_opencode_streaming,
    _run_codex_streaming,
    _devin_args,
    _devin_turn,
    _run_devin_streaming,
    _QUICK_CHAT_MAX_CHARS,
    _ACTION_VERBS_RE,
    _is_quick_chat_message,
    _run_hermes_streaming,
)

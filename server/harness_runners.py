"""CLI harness runners (Hermes, Claude Code, Cursor, OpenClaw, OpenCode, Codex), split out of agent_runner. Module-level names are read through agent_runner at call time, so patches and configure() keep working."""

from __future__ import annotations

import re
from typing import Any


def _run_hermes_cli_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any],
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
) -> tuple[bool, str]:
    """Run hermes CLI as subprocess with HERMES_HOME pointing to a profile.

    Used when AGENT_CONFIGS specifies a profile path (e.g. LEXO → lexo-alpha).
    This gives the subprocess agent access to its own config, skills, SOUL.md,
    memory, subagents, etc. — it runs as a fully independent Hermes instance.
    """
    hermes_bin = _ar._find_hermes_cli()
    if not hermes_bin:
        text = "[hermes-cli error] binary not found in PATH or ~/.local/bin\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    profile_path = config.get("profile", "")
    if not profile_path:
        text = "[hermes-cli error] no profile path configured for this agent\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    profile_path = _ar.os.path.expanduser(profile_path)

    spatial = _ar._spatial_context_block(city_id, working_dir)
    cd_cmd = f"cd {working_dir}\n\n" if working_dir else ""
    full_query = f"{spatial}\n\n{cd_cmd}{mission}"

    cmd = [hermes_bin, "chat", "-q", full_query, "-Q", "--source", "tool"]
    # Don't pass --ignore-rules — we WANT the profile's AGENTS.md, SOUL.md, etc.
    if model:
        cmd.extend(["-m", model])

    # Stateful agents (LEXO) persist conversation history across missions via
    # --resume <real session id>. Stateless agents (WORKER, SCOUT) get a fresh
    # context each mission — omitting resume is intentional.
    # Session key is profile+unit+city so city moves do not leak prior-repo
    # history, and different profiles never share a thread.
    session_id = ""
    if config.get("stateful", True):
        session_id = _ar._load_hermes_session_id(profile_path, unit_id, city_id)
        if session_id:
            cmd.extend(["--resume", session_id])

    # Override HERMES_HOME to the profile path so the subprocess loads
    # the correct config, skills, memory, etc.
    parent_env = _ar.os.environ.copy()
    parent_env["HERMES_HOME"] = profile_path
    env = _ar._agent_spawn_env(parent_env, extra_keep={"HERMES_HOME"})

    _ar.send_to_repociv(
        {
            "type": "chat_chunk",
            "unit": unit_id,
            "missionId": mission_id,
            "text": f"[profile: {_ar.os.path.basename(profile_path)}]\n",
        }
    )

    proc = _ar.subprocess.Popen(
        cmd,
        stdout=_ar.subprocess.PIPE,
        stderr=_ar.subprocess.STDOUT,
        text=True,
        bufsize=1,
        cwd=working_dir or None,
        env=env,
        start_new_session=True,
    )
    _ar._bind_owned_process(proc, mission_id, unit_id)

    output_buf: list[str] = []
    assert proc.stdout is not None
    ctx = _ar._harness_ctx(unit_id, mission_id, city_id, "hermes-cli", working_dir, model=model)
    for line in proc.stdout:
        _ar._subagent_tracker.process_hermes_stream_line(line, ctx=ctx)
        output_buf.append(line)
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": line}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, line)

    proc.wait(timeout=600)
    output = "".join(output_buf)
    # Remember the real session id so the next mission can --resume it.
    if config.get("stateful", True):
        _extracted = _ar._extract_hermes_session_id(output)
        _ar._save_hermes_session_id(profile_path, unit_id, city_id, _extracted)
        # Expose it to GET /api/own-sessions liveness (server/own_sessions.py):
        # the lease registry keys on this native id.
        try:
            if _extracted:
                _ar._sessions.patch(unit_id, nativeSessionId=_extracted)
        except Exception:
            pass  # liveness is best-effort; never fail a finished mission
    return proc.returncode == 0, output


def _has_claude_code() -> bool:
    return _ar._find_claude_code() is not None


def _find_claude_code() -> str | None:
    return _ar.cli_discovery.find_claude()


def _claude_session_args(unit_id: str, city_id: str, *, stateful: bool) -> list[str]:
    """``--resume <id>`` for a stateful unit's own thread in this city, else
    ``--session-id <new uuid>``. Never ``--continue``: that resumes the most
    recent conversation in the directory, possibly the user's own session.
    Every id is recorded so the external-agents tracker skips these sessions."""
    from server.suvadu_places import transcript_path  # noqa: PLC0415

    city = _ar._session_city_slug(city_id)
    return _ar.claude_session_args.session_args(
        unit_id,
        city,
        stateful=stateful,
        session_for=lambda unit, slug, **kwargs: _ar._claude_sessions.session_for(
            unit, slug, **kwargs
        ),
        forget_thread=lambda unit, slug: _ar._claude_sessions.forget_thread(unit, slug),
        transcript_path=transcript_path,
    )


def _run_claude_code_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any],
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
) -> tuple[bool, str]:
    claude_bin = _ar._find_claude_code()
    if not claude_bin:
        text = "[claude-code error] binary not found in PATH, ~/.npm-global/bin or ~/.local/bin\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    system_prompt = config.get("system", "")
    spatial = _ar._spatial_context_block(city_id, working_dir)
    cd_cmd = f"cd {working_dir}\n\n" if working_dir else ""
    full_prompt = (
        f"{system_prompt}{spatial}\n\n{cd_cmd}{mission}"
        if system_prompt
        else f"{spatial}\n\n{cd_cmd}{mission}"
    )
    cmd = [claude_bin, "--print", "--dangerously-skip-permissions"]
    if _ar.swarm_track_enabled():
        cmd.extend(["--output-format", "stream-json"])
    if model:
        cmd.extend(["--model", model])
    cmd.extend(_ar._claude_session_args(unit_id, city_id, stateful=config.get("stateful", True)))
    cmd.append(full_prompt)
    proc = _ar.subprocess.Popen(
        cmd,
        stdout=_ar.subprocess.PIPE,
        stderr=_ar.subprocess.STDOUT,
        text=True,
        bufsize=1,
        cwd=working_dir or None,
        env=_ar._agent_spawn_env(),
        start_new_session=True,
    )
    _ar._bind_owned_process(proc, mission_id, unit_id)
    output_buf: list[str] = []
    assert proc.stdout is not None
    ctx = _ar._harness_ctx(unit_id, mission_id, city_id, "claude-code", working_dir, model=model)
    for raw_line in proc.stdout:
        if _ar.swarm_track_enabled():
            _ar._subagent_tracker.process_claude_stream_line(raw_line, ctx=ctx)
            chunk = _ar._parse_cursor_ndjson_chunk(raw_line)
            if chunk:
                output_buf.append(chunk)
                _ar.send_to_repociv(
                    {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": chunk}
                )
                _ar._es.record_output_chunk(mission_id, unit_id, chunk)
        else:
            output_buf.append(raw_line)
            _ar.send_to_repociv(
                {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": raw_line}
            )
            _ar._es.record_output_chunk(mission_id, unit_id, raw_line)
    proc.wait(timeout=600)
    return proc.returncode == 0, "".join(output_buf)


def _find_cursor_agent() -> str | None:
    return _ar.cli_discovery.find_cursor_agent()


def _find_cursor_ide() -> str | None:
    return _ar.cli_discovery.find_cursor_ide()


def _has_cursor() -> bool:
    """True if cursor-agent headless binary is available."""
    return _ar._find_cursor_agent() is not None


def _parse_cursor_ndjson_chunk(line: str) -> str:
    return _ar.harness_output.parse_cursor_ndjson_chunk(line)


def _run_cursor_agent_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any],
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
) -> tuple[bool, str]:
    """Run cursor-agent headless CLI subprocess.

    Requires cursor-agent to be installed:
        curl https://cursor.com/install | bash

    Flags used (verified against `cursor-agent --help`):
        --print               non-interactive, write output to stdout
        --trust               trust the current workspace without prompting
        --output-format stream-json   NDJSON stream; each line is a typed event
        --model <id>          optional model override
        --workspace <dir>     working directory for tool calls
    """
    cursor_bin = _ar._find_cursor_agent()
    if not cursor_bin:
        text = (
            "[cursor error] cursor-agent not found — "
            "install with: curl https://cursor.com/install | bash\n"
        )
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    spatial = _ar._spatial_context_block(city_id, working_dir)
    cd_cmd = f"cd {working_dir}\n\n" if working_dir else ""
    full_prompt = f"{spatial}\n\n{cd_cmd}{mission}"

    cmd = [cursor_bin, "--print", "--trust", "--output-format", "stream-json"]
    if model:
        cmd.extend(["--model", model])
    if working_dir:
        cmd.extend(["--workspace", working_dir])
    cmd.append(full_prompt)

    _ar.send_to_repociv(
        {
            "type": "chat_chunk",
            "unit": unit_id,
            "missionId": mission_id,
            "text": "[harness: cursor-agent]\n",
        }
    )

    proc = _ar.subprocess.Popen(
        cmd,
        stdout=_ar.subprocess.PIPE,
        stderr=_ar.subprocess.STDOUT,
        text=True,
        bufsize=1,
        cwd=working_dir or None,
        env=_ar._agent_spawn_env(),
        start_new_session=True,
    )
    _ar._bind_owned_process(proc, mission_id, unit_id)
    output_buf: list[str] = []
    assert proc.stdout is not None
    ctx = _ar._harness_ctx(unit_id, mission_id, city_id, "cursor", working_dir, model=model)
    for raw_line in proc.stdout:
        _ar._subagent_tracker.process_cursor_ndjson_line(raw_line, ctx=ctx)
        chunk = _ar._parse_cursor_ndjson_chunk(raw_line)
        if chunk:
            output_buf.append(chunk)
            _ar.send_to_repociv(
                {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": chunk}
            )
            _ar._es.record_output_chunk(mission_id, unit_id, chunk)
    proc.wait(timeout=600)
    return proc.returncode == 0, "".join(output_buf)


def _run_openclaw_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any],
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
    harness_ref: str = "",
) -> tuple[bool, str]:
    session_id = _ar._build_stateful_session_id(
        unit_id,
        city_id,
        mission_id,
        stateful=config.get("stateful", True),
    )

    openclaw_bin = _ar._find_openclaw()
    if not openclaw_bin:
        text = "[openclaw error] binary not found in PATH or ~/.npm-global/bin/openclaw\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    spatial = _ar._spatial_context_block(city_id, working_dir)
    cd_cmd = f"cd {working_dir}\n\n" if working_dir else ""
    full_message = f"{spatial}\n\n{cd_cmd}{mission}"

    # Resolve agent id: harness_ref from registry > config["agent"] > "main"
    agent_id = (harness_ref or "").strip()
    if not agent_id or agent_id == "default":
        agent_id = config.get("agent", "main")

    cmd = [
        openclaw_bin,
        "agent",
        "--agent",
        agent_id,
        "--session-id",
        session_id,
        "--message",
        full_message,
    ]
    if model:
        cmd.extend(["--model", model])
    proc = _ar.subprocess.Popen(
        cmd,
        stdout=_ar.subprocess.PIPE,
        stderr=_ar.subprocess.STDOUT,
        text=True,
        bufsize=1,
        cwd=working_dir or None,
        env=_ar._agent_spawn_env(),
        start_new_session=True,
    )
    _ar._bind_owned_process(proc, mission_id, unit_id)
    output_buf: list[str] = []
    assert proc.stdout is not None
    for line in proc.stdout:
        output_buf.append(line)
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": line}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, line)
    proc.wait(timeout=600)
    return proc.returncode == 0, "".join(output_buf)


def _run_opencode_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any],
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
    harness_ref: str = "",
) -> tuple[bool, str]:
    """One mission as an ``opencode run --format json`` NDJSON turn.

    The session id is deterministic (``ses_repociv-<unit>-<city>``) and the
    external-agents source skips that reserved prefix: the mission's unit is
    already on the map. ``opencode run`` exits 0 even for provider errors, so
    an ``error`` event in the stream is what marks the run failed.
    """
    opencode_bin = _ar._find_opencode()
    if not opencode_bin:
        text = "[opencode error] binary not found in PATH, ~/.local/bin or ~/.npm-global/bin\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    spatial = _ar._spatial_context_block(city_id, working_dir)
    cd_cmd = f"cd {working_dir}\n\n" if working_dir else ""
    full_message = f"{spatial}\n\n{cd_cmd}{mission}"

    session_id = "ses_" + _ar._build_stateful_session_id(
        unit_id,
        city_id,
        mission_id,
        stateful=config.get("stateful", True),
    )

    cmd = [opencode_bin, "run", "--session", session_id, "--format", "json", "--auto"]
    if model:
        cmd.extend(["-m", model])
    cmd.append(full_message)

    proc = _ar.subprocess.Popen(
        cmd,
        stdout=_ar.subprocess.PIPE,
        stderr=_ar.subprocess.STDOUT,
        text=True,
        bufsize=1,
        cwd=working_dir or None,
        env=_ar._agent_spawn_env(),
        start_new_session=True,
    )
    _ar._bind_owned_process(proc, mission_id, unit_id)

    assert proc.stdout is not None
    text_parts, errors, stray, tools_used = _ar.opencode_stream.consume_lines(
        proc.stdout,
        unit_id,
        mission_id,
        loads=lambda text: _ar.json.loads(text),
        send_to_repociv=lambda event: _ar.send_to_repociv(event),
        record_output_chunk=lambda *args: _ar._es.record_output_chunk(*args),
    )
    proc.wait(timeout=600)
    output = "".join(text_parts)

    if errors or proc.returncode != 0:
        tail = errors[0] if errors else " | ".join(stray[-3:])
        text = f"[opencode error] {tail or f'exit_{proc.returncode}'}\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, (output + text).strip()

    if not output and not tools_used:
        text = "[opencode error] empty final message\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()
    return True, output


def _run_codex_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any],
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
    harness_ref: str = "",
) -> tuple[bool, str]:
    codex_bin = _ar._find_codex()
    if not codex_bin:
        text = "[codex error] binary not found in PATH, ~/.npm-global/bin or ~/.local/bin\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    spatial = _ar._spatial_context_block(city_id, working_dir)
    cd_cmd = f"cd {working_dir}\n\n" if working_dir else ""
    full_prompt = f"{spatial}\n\n{cd_cmd}{mission}"

    # Encapsulate CLI flags — validate locally first
    with _ar.tempfile.NamedTemporaryFile(
        prefix="repociv-codex-last-message-", suffix=".txt", delete=False
    ) as tmp:
        last_message_path = tmp.name

    cmd = [
        codex_bin,
        "exec",
        "--dangerously-bypass-approvals-and-sandbox",
        "--output-last-message",
        last_message_path,
    ]
    # Pass --profile flag if a non-default harness_ref is set
    if harness_ref and harness_ref != "default":
        cmd.extend(["--profile", harness_ref])
    if model:
        cmd.extend(["-m", model])
    cmd.append(full_prompt)

    proc = _ar.subprocess.Popen(
        cmd,
        stdout=_ar.subprocess.DEVNULL,
        stderr=_ar.subprocess.PIPE,
        text=True,
        cwd=working_dir or None,
        env=_ar._agent_spawn_env(),
        start_new_session=True,
    )
    _ar._bind_owned_process(proc, mission_id, unit_id)
    _, stderr_text = proc.communicate(timeout=600)

    if proc.returncode != 0:
        err = (stderr_text or "").strip()
        text = f"[codex error] {err}\n" if err else "[codex error] codex exec failed\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    try:
        output = _ar.Path(last_message_path).read_text(encoding="utf-8").strip()
    except OSError:
        output = ""
    finally:
        try:
            _ar.os.unlink(last_message_path)
        except OSError:
            pass

    if not output:
        output = "[codex error] empty final message\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": output}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, output)
        return False, output.strip()

    text = output if output.endswith("\n") else f"{output}\n"
    _ar.send_to_repociv(
        {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
    )
    _ar._es.record_output_chunk(mission_id, unit_id, text)
    return True, output


_QUICK_CHAT_MAX_CHARS = 80
_ACTION_VERBS_RE = re.compile(
    r"\b(revisa|lee|edita|crea|borra|corre|ejecuta|busca|analiza|audita|arregla|fix|run|read|edit|write|test|commit|git|ls|grep)\b",
    re.IGNORECASE,
)


def _is_quick_chat_message(mission: str) -> bool:
    text = (mission or "").strip()
    if not text or len(text) > _ar._QUICK_CHAT_MAX_CHARS or "\n" in text:
        return False
    if "/" in text or "`" in text or _ar._ACTION_VERBS_RE.search(text):
        return False
    return True


def _run_hermes_streaming(
    unit_id: str,
    mission_id: str,
    mission: str,
    config: dict[str, Any] | None = None,
    working_dir: str | None = None,
    city_id: str = "",
    model: str = "",
    provider: str = "",
) -> tuple[bool, str]:
    HERMES_URL = _ar.os.environ.get("HERMES_URL", "http://localhost:8642/v1/chat/completions")
    HERMES_KEY = _ar.os.environ.get("HERMES_KEY", "")
    # Priority: explicit payload → per-unit /model/override → env default.
    # Hermes gateway ignores bare `model` unless `provider` is also set (or
    # direct_model_requests is enabled upstream). Always pair them when we have
    # a real provider selection.
    _override = _ar._model_overrides.get(unit_id) or {}
    eff_model = (
        (model or "").strip()
        or str(_override.get("model") or "").strip()
        or _ar.os.environ.get("HERMES_MODEL", "hermes-agent")
    )
    eff_provider = (provider or "").strip() or str(_override.get("provider") or "").strip()
    if eff_provider.lower() in {"", "auto"}:
        eff_provider = ""

    cfg = config if config is not None else _ar._get_agent_config(unit_id)
    # Build session_id matching _run_openclaw_streaming logic for consistency.
    # Include city so MAIN chat in one city does not continue another city's thread.
    session_id = _ar._build_stateful_session_id(
        unit_id,
        city_id,
        mission_id,
        stateful=cfg.get("stateful", True),
    )

    payload = _ar.hermes_request_payload.build_payload(
        mission,
        cfg,
        working_dir,
        city_id,
        eff_model,
        eff_provider,
        is_quick_chat_message=lambda text: _ar._is_quick_chat_message(text),
        spatial_context_block=lambda city, work: _ar._spatial_context_block(city, work),
    )
    try:
        data = _ar.json.dumps(payload).encode()
        headers = {
            "Content-Type": "application/json",
            "X-Hermes-Session-Id": session_id,
            "X-Hermes-Session-Key": session_id,
        }
        if HERMES_KEY:
            headers["Authorization"] = f"Bearer {HERMES_KEY}"
        req = _ar.urllib.request.Request(
            HERMES_URL,
            data=data,
            headers=headers,
            method="POST",
        )
        with _ar.urllib.request.urlopen(req, timeout=900) as resp:
            result = _ar.json.loads(resp.read().decode())
        content = result.get("choices", [{}])[0].get("message", {}).get("content", "")
        # Log real token usage from the OpenAI-compatible response when present.
        usage = result.get("usage") or {}
        if usage.get("prompt_tokens") or usage.get("completion_tokens"):
            _ar._token_ledger.get_ledger().log_usage(
                model=eff_model,
                prompt_tokens=int(usage.get("prompt_tokens", 0)),
                completion_tokens=int(usage.get("completion_tokens", 0)),
                agent=unit_id,
                city=city_id,
            )
        for i in range(0, len(content), 40):
            chunk = content[i : i + 40]
            _ar.send_to_repociv(
                {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": chunk}
            )
            _ar._es.record_output_chunk(mission_id, unit_id, chunk)
        return True, content
    except Exception as e:
        err = str(e)
        text = f"[hermes error] {err}\n"
        _ar.send_to_repociv(
            {"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text}
        )
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, err


def _devin_args(prompt: str, *, resume: str | None, model: str = "") -> list[str]:
    """argv for one headless Devin turn (no TUI, no permission prompts).

    Verified against ``devin --help`` (3000.17.20):
      ``--print``                          print the response and exit
      ``--permission-mode dangerous``       autonomous edits/shell (agent_mode
                                           ``bypass``, like Claude's
                                           ``--dangerously-skip-permissions``);
                                           ``autonomous`` additionally requires
                                           ``--sandbox``
      ``--respect-workspace-trust false``  never stall headless runs on a trust
                                           prompt in a fresh checkout
      ``--resume <id>``                    continue the thread RepoCiv recorded
                                           in ``devin_threads`` (never
                                           ``--continue``: that picks whatever
                                           conversation was last in the dir)
      ``-- <prompt>``                       prompt as a positional; without the
                                           separator Devin refuses ``--print``
                                           alongside ``[PATH]...`` ("the argument
                                           '--print [<PROMPT>]' cannot be used
                                           with '[PATH]...'")
    """
    cmd = ["devin", "--print", "--permission-mode", "dangerous",
           "--respect-workspace-trust", "false"]
    if model:
        cmd.extend(["--model", model])
    if resume:
        cmd.extend(["--resume", resume])
    cmd.extend(["--", prompt])
    return cmd


def _devin_turn(
    devin_bin: str,
    unit_id: str,
    mission_id: str,
    prompt: str,
    *,
    working_dir: str | None,
    city: str,
    model: str,
    resume: str | None,
) -> tuple[bool, str]:
    started = _ar.time.time()
    cmd = _ar._devin_args(prompt, resume=resume, model=model)
    cmd[0] = devin_bin
    proc = _ar.subprocess.Popen(cmd, stdout=_ar.subprocess.PIPE, stderr=_ar.subprocess.STDOUT,
                            text=True, bufsize=1, cwd=working_dir or None,
                            env=_ar._agent_spawn_env(), start_new_session=True)
    _ar._bind_owned_process(proc, mission_id, unit_id)
    output_buf: list[str] = []
    assert proc.stdout is not None
    for raw_line in proc.stdout:
        output_buf.append(raw_line)
        _ar.send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": raw_line})
        _ar._es.record_output_chunk(mission_id, unit_id, raw_line)
    proc.wait(timeout=600)
    ok = proc.returncode == 0
    if not resume and working_dir:
        # Devin mints the session id itself; discover it now so the next
        # message resumes this exact thread instead of the newest in the dir.
        session_id = _ar._devin_sessions.newest_session_for_cwd(working_dir, started)
        if session_id:
            _ar._devin_threads.remember(unit_id, city, session_id)
    return ok, "".join(output_buf)


def _run_devin_streaming(unit_id: str, mission_id: str, mission: str,
                         config: dict[str, Any],
                         working_dir: str | None = None,
                         city_id: str = "",
                         model: str = "") -> tuple[bool, str]:
    devin_bin = _ar._find_devin()
    if not devin_bin:
        text = ("[devin error] no encontré el CLI de Devin — "
                "instalalo con `curl -fsSL https://devin.ai/install.sh | sh` "
                "o apuntá REPOCIV_DEVIN_BIN al binario\n")
        _ar.send_to_repociv({"type": "chat_chunk", "unit": unit_id, "missionId": mission_id, "text": text})
        _ar._es.record_output_chunk(mission_id, unit_id, text)
        return False, text.strip()

    system_prompt = config.get("system", "")
    spatial = _ar._spatial_context_block(city_id, working_dir)
    cd_cmd = f"cd {working_dir}\n\n" if working_dir else ""
    full_prompt = (
        f"{system_prompt}{spatial}\n\n{cd_cmd}{mission}" if system_prompt else f"{spatial}\n\n{cd_cmd}{mission}"
    )
    city = _ar._session_city_slug(city_id)
    stateful = bool(config.get("stateful", True))
    resume = _ar._devin_threads.resume_id(unit_id, city, stateful=stateful)
    success, output = _ar._devin_turn(
        devin_bin, unit_id, mission_id, full_prompt,
        working_dir=working_dir, city=city, model=model, resume=resume,
    )
    if not success and resume:
        # The stored thread is gone (or Devin rotated the id): forget it and
        # retry once as a fresh conversation instead of failing the mission.
        _ar._devin_threads.forget_thread(unit_id, city)
        _ar.send_to_repociv({"type": "log", "msg": f"[{unit_id}] devin: resume falló, empezando hilo nuevo", "level": "warn"})
        success, output = _ar._devin_turn(
            devin_bin, unit_id, mission_id, full_prompt,
            working_dir=working_dir, city=city, model=model, resume=None,
        )
    return success, output


# Imported last on purpose: agent_runner imports this module while it loads. Names are
# looked up through `_ar` at call time, so patches on agent_runner stay effective.
from server import agent_runner as _ar  # noqa: E402

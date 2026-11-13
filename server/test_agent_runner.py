import json
from pathlib import Path
from urllib.error import URLError

from server import agent_runner


def test_build_stateful_session_id_scopes_by_city():
    assert agent_runner._build_stateful_session_id("MAIN", "CARCOSA") == "repociv-main-carcosa"
    assert agent_runner._build_stateful_session_id("MAIN", "carcosa") == "repociv-main-carcosa"
    assert agent_runner._build_stateful_session_id("MAIN", "main") == "repociv-main"
    assert agent_runner._build_stateful_session_id("MAIN", "") == "repociv-main"
    assert agent_runner._build_stateful_session_id(
        "MAIN", "CARCOSA", "m9", stateful=False,
    ) == "repociv-main-m9"


def test_spatial_context_block_scopes_to_city(tmp_path, monkeypatch):
    monkeypatch.setattr(agent_runner, "_repos_root", lambda: str(tmp_path))
    block = agent_runner._spatial_context_block("CARCOSA", str(tmp_path / "CARCOSA"))
    assert "CARCOSA" in block
    assert "otras ciudades" in block


def test_spatial_context_block_includes_repociv_runtime(tmp_path, monkeypatch):
    """Spawned agents must learn that RepoCiv exists and the bridge is live —
    dogfooding 2026-11-04: a mission asking about the map got a blind answer."""
    monkeypatch.setattr(agent_runner, "_repos_root", lambda: str(tmp_path))
    monkeypatch.delenv("REPOCIV_TOKEN", raising=False)
    monkeypatch.delenv("REPOCIV_BRIDGE_URL", raising=False)
    monkeypatch.delenv("BRIDGE_PORT", raising=False)
    block = agent_runner._spatial_context_block("CARCOSA", str(tmp_path / "CARCOSA"))
    assert "RepoCiv" in block
    assert "http://127.0.0.1:5274" in block
    assert "/api/repos" in block
    assert "no se exige auth" in block


def test_spatial_context_block_auth_line_with_token(tmp_path, monkeypatch):
    monkeypatch.setattr(agent_runner, "_repos_root", lambda: str(tmp_path))
    monkeypatch.setenv("REPOCIV_TOKEN", "x" * 40)
    block = agent_runner._spatial_context_block("CARCOSA", str(tmp_path / "CARCOSA"))
    assert "X-RepoCiv-Token" in block
    assert "x" * 40 not in block  # names only, never the value


def test_agent_spawn_env_keeps_repociv_runtime_vars(monkeypatch):
    monkeypatch.setenv("REPOCIV_TOKEN", "y" * 40)
    monkeypatch.delenv("REPOCIV_BRIDGE_URL", raising=False)
    monkeypatch.delenv("BRIDGE_PORT", raising=False)
    env = agent_runner._agent_spawn_env()
    assert env["REPOCIV_TOKEN"] == "y" * 40
    assert env["REPOCIV_BRIDGE_URL"] == "http://127.0.0.1:5274"


def test_agent_spawn_env_without_token_still_sets_bridge_url(monkeypatch):
    monkeypatch.delenv("REPOCIV_TOKEN", raising=False)
    env = agent_runner._agent_spawn_env()
    assert "REPOCIV_TOKEN" not in env
    assert env["REPOCIV_BRIDGE_URL"].startswith("http://127.0.0.1:")


def test_agent_spawn_env_keeps_caller_extra_keep_and_still_redacts(monkeypatch):
    monkeypatch.setenv("CUSTOM_TOKEN", "abc")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    env = agent_runner._agent_spawn_env(extra_keep={"CUSTOM_TOKEN"})
    assert env["CUSTOM_TOKEN"] == "abc"
    assert env["OPENAI_API_KEY"] == "<REDACTED_BY_REPOCIV>"


def test_run_hermes_streaming_sends_working_directory(monkeypatch, tmp_path):
    captured = {}
    sent = []
    recorded = []

    class FakeResponse:
        def __enter__(self):
            return self
        def __exit__(self, *_args):
            return False
        def read(self):
            return b'{"choices":[{"message":{"content":"ok"}}]}'

    def fake_urlopen(req, timeout=0):
        captured["payload"] = req.data
        captured["headers"] = dict(req.headers)
        return FakeResponse()

    monkeypatch.setattr(agent_runner.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda evt: sent.append(evt))
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda mission_id, unit_id, text: recorded.append((mission_id, unit_id, text)))

    ok, output = agent_runner._run_hermes_streaming(
        "MAIN", "m1", "hola", working_dir=str(tmp_path), city_id="CARCOSA",
    )

    assert ok is True
    assert output == "ok"
    assert f'"working_directory": "{tmp_path}"'.encode() in captured["payload"]
    assert captured["headers"].get("X-hermes-session-id") == "repociv-main-carcosa" or \
        captured["headers"].get("X-Hermes-Session-Id") == "repociv-main-carcosa"
    assert captured["headers"].get("X-hermes-session-key") == "repociv-main-carcosa" or \
        captured["headers"].get("X-Hermes-Session-Key") == "repociv-main-carcosa"
    body = json.loads(captured["payload"].decode())
    assert body.get("model_options") == {"reasoning_effort": "low"}
    assert body["messages"][1]["content"] == "hola"
    assert sent[-1] == {"type": "chat_chunk", "unit": "MAIN", "missionId": "m1", "text": "ok"}
    assert recorded[-1] == ("m1", "MAIN", "ok")


def test_resolve_agent_working_dir_maps_capital_to_repociv_root():
    resolved = agent_runner.resolve_agent_working_dir("capital")
    # The checkout root, whatever the directory is called (worktrees, CI).
    repo_root = Path(agent_runner.__file__).resolve().parent.parent
    assert resolved and Path(resolved).resolve() == repo_root


def test_run_hermes_streaming_sends_provider_and_model(monkeypatch):
    captured = {}

    class FakeResponse:
        def __enter__(self):
            return self
        def __exit__(self, *_args):
            return False
        def read(self):
            return b'{"choices":[{"message":{"content":"ok"}}]}'

    def fake_urlopen(req, timeout=0):
        captured["body"] = json.loads(req.data.decode())
        return FakeResponse()

    monkeypatch.setattr(agent_runner.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda _evt: None)
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *_a, **_k: None)
    agent_runner._model_overrides.clear()

    ok, _ = agent_runner._run_hermes_streaming(
        "SCOUT",
        "m2",
        "ping",
        model="MiniMax-M3",
        provider="minimax",
        city_id="CARCOSA",
    )

    assert ok is True
    assert captured["body"]["model"] == "MiniMax-M3"
    assert captured["body"]["provider"] == "minimax"


def test_run_hermes_streaming_payload_beats_override(monkeypatch):
    captured = {}

    class FakeResponse:
        def __enter__(self):
            return self
        def __exit__(self, *_args):
            return False
        def read(self):
            return b'{"choices":[{"message":{"content":"ok"}}]}'

    def fake_urlopen(req, timeout=0):
        captured["body"] = json.loads(req.data.decode())
        return FakeResponse()

    monkeypatch.setattr(agent_runner.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda _evt: None)
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *_a, **_k: None)
    agent_runner.set_model_override("MAIN", "openai", "gpt-stale")

    ok, _ = agent_runner._run_hermes_streaming(
        "MAIN", "m3", "ping", model="fresh-model", provider="anthropic",
    )

    assert ok is True
    assert captured["body"]["model"] == "fresh-model"
    assert captured["body"]["provider"] == "anthropic"


def test_run_hermes_streaming_emits_visible_error(monkeypatch):
    sent = []
    recorded = []

    def fake_urlopen(*_args, **_kwargs):
        raise URLError("connection refused")

    monkeypatch.setattr(agent_runner.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda evt: sent.append(evt))
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda mission_id, unit_id, text: recorded.append((mission_id, unit_id, text)))

    ok, output = agent_runner._run_hermes_streaming("MAIN", "m1", "hola")

    assert ok is False
    assert "connection refused" in output
    assert sent == [{"type": "chat_chunk", "unit": "MAIN", "missionId": "m1", "text": "[hermes error] <urlopen error connection refused>\n"}]
    assert recorded == [("m1", "MAIN", "[hermes error] <urlopen error connection refused>\n")]


def test_run_agent_persists_session_and_run_state(monkeypatch, tmp_path):
    sent = []
    saved = []
    completions = []
    failures = []
    outcomes = []

    agent_runner._sessions.init(tmp_path)
    agent_runner._run_state.init(tmp_path)

    monkeypatch.setattr(agent_runner, "save_mission", lambda mission: saved.append(dict(mission)))
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda evt: sent.append(dict(evt)))
    monkeypatch.setattr(agent_runner._es, "record_started", lambda mission_id: None)
    monkeypatch.setattr(agent_runner._es, "record_completed", lambda mission_id, result='', **_kw: completions.append((mission_id, result)))
    monkeypatch.setattr(agent_runner._es, "record_failed", lambda mission_id, error='', **_kw: failures.append((mission_id, error)))
    monkeypatch.setattr(agent_runner._ds, "record_outcome", lambda mission_id, status, duration: outcomes.append((mission_id, status)))
    monkeypatch.setattr(agent_runner, "resolve_agent_working_dir", lambda city_id, repo_path="": f"/tmp/{city_id}")
    monkeypatch.setattr(
        agent_runner,
        "_execute_streaming",
        lambda *args, **kwargs: (True, "done"),
    )

    agent_runner.run_agent("MAIN", "repociv", "arregla tests", command_id="m42")

    canonical = agent_runner._sessions.get_or_create("MAIN")
    run_state = agent_runner._run_state.load("m42")

    assert canonical["repo"] == "repociv"
    assert canonical["workingDirectory"] == "/tmp/repociv"
    assert canonical["lastMissionId"] == "m42"
    assert canonical["messageCount"] == 1
    assert run_state is not None
    assert run_state["status"] == "completed"
    assert run_state["phase"] == "completed"
    assert completions == [("m42", "done")]
    assert failures == []
    assert outcomes == [("m42", "success")]


# ─── cursor-agent harness ──────────────────────────────────────────────────────

def test_find_cursor_agent_returns_none_when_not_installed(monkeypatch):
    """_find_cursor_agent() returns None when the binary is absent."""
    monkeypatch.setattr(agent_runner.shutil, "which", lambda _name: None)
    # Patch Path.exists to False for all cursor-agent candidate paths
    from unittest.mock import patch
    with patch("pathlib.Path.exists", return_value=False):
        result = agent_runner._find_cursor_agent()
    assert result is None


def test_has_cursor_false_when_agent_not_installed(monkeypatch):
    """`_has_cursor()` is False when cursor-agent is absent."""
    monkeypatch.setattr(agent_runner, "_find_cursor_agent", lambda: None)
    assert agent_runner._has_cursor() is False


def test_run_cursor_agent_streaming_missing_binary(monkeypatch):
    """Returns (False, error) with an install hint when cursor-agent is absent."""
    sent = []
    recorded = []
    monkeypatch.setattr(agent_runner, "_find_cursor_agent", lambda: None)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda evt: sent.append(evt))
    monkeypatch.setattr(agent_runner._es, "record_output_chunk",
                        lambda m, u, t: recorded.append(t))

    ok, output = agent_runner._run_cursor_agent_streaming("WORKER", "m1", "list files", config={})

    assert ok is False
    assert "cursor-agent not found" in output
    assert "cursor.com/install" in output
    assert sent[0]["type"] == "chat_chunk"


def test_execute_streaming_cursor_bypass_uses_cursor_agent(monkeypatch, tmp_path):
    called = {}
    monkeypatch.setattr(agent_runner, "_container_mode_enabled", lambda: False)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda evt: None)

    def fake_cursor_runners(unit_id, mission_id, mission, config, working_dir=None, city_id="", model=""):
        called["args"] = (unit_id, mission_id, mission, city_id, model)
        return True, "ok"

    monkeypatch.setattr(agent_runner, "_run_cursor_agent_streaming", fake_cursor_runners)

    ok, output = agent_runner._execute_streaming(
        "CURSOR", "m-cur", "inspect repo",
        working_dir=str(tmp_path), city_id="repociv", model="gpt-5.4",
    )

    assert ok is True
    assert output == "ok"
    assert called["args"] == ("CURSOR", "m-cur", "inspect repo", "repociv", "gpt-5.4")


class TestParseCursorNdjsonChunk:
    """Unit tests for the NDJSON chunk parser."""

    def test_empty_line_returns_empty(self):
        assert agent_runner._parse_cursor_ndjson_chunk("") == ""
        assert agent_runner._parse_cursor_ndjson_chunk("   ") == ""

    def test_text_event_returns_text(self):
        line = '{"type": "text", "text": "hello world"}'
        assert agent_runner._parse_cursor_ndjson_chunk(line) == "hello world"

    def test_assistant_event_extracts_content_array(self):
        line = '{"type": "assistant", "message": {"content": [{"type": "text", "text": "done"}, {"type": "tool_use"}]}}'
        assert agent_runner._parse_cursor_ndjson_chunk(line) == "done"

    def test_assistant_event_string_content(self):
        line = '{"type": "assistant", "message": {"content": "simple string"}}'
        assert agent_runner._parse_cursor_ndjson_chunk(line) == "simple string"

    def test_tool_use_event_filtered_out(self):
        line = '{"type": "tool_use", "name": "read_file", "input": {}}'
        assert agent_runner._parse_cursor_ndjson_chunk(line) == ""

    def test_tool_result_filtered_out(self):
        line = '{"type": "tool_result", "content": "file contents"}'
        assert agent_runner._parse_cursor_ndjson_chunk(line) == ""

    def test_ping_filtered_out(self):
        assert agent_runner._parse_cursor_ndjson_chunk('{"type": "ping"}') == ""

    def test_result_event(self):
        line = '{"type": "result", "output": "task complete"}'
        assert agent_runner._parse_cursor_ndjson_chunk(line) == "task complete"

    def test_invalid_json_returns_raw_line(self):
        raw = "plain text output not json"
        assert agent_runner._parse_cursor_ndjson_chunk(raw) == raw

    def test_unknown_type_returns_empty(self):
        line = '{"type": "metadata", "tokens": 42}'
        assert agent_runner._parse_cursor_ndjson_chunk(line) == ""


def test_run_cursor_agent_streaming_success(monkeypatch, tmp_path):
    """Full streaming path with a fake cursor-agent subprocess."""
    import subprocess as _sp
    from io import StringIO

    sent = []
    recorded = []
    monkeypatch.setattr(agent_runner, "_find_cursor_agent", lambda: "/fake/cursor-agent")
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda evt: sent.append(evt))
    monkeypatch.setattr(agent_runner._es, "record_output_chunk",
                        lambda m, u, t: recorded.append(t))

    # Simulate cursor-agent emitting NDJSON lines
    fake_ndjson = "\n".join([
        '{"type": "text", "text": "Analyzing repo..."}',
        '{"type": "tool_use", "name": "read_file"}',   # should be filtered
        '{"type": "text", "text": "Done."}',
        "",
    ])

    class FakeProc:
        returncode = 0
        stdout = StringIO(fake_ndjson)
        def wait(self, timeout=None): pass

    monkeypatch.setattr(_sp, "Popen", lambda *_a, **_kw: FakeProc())

    ok, output = agent_runner._run_cursor_agent_streaming(
        "WORKER", "m99", "inspect repo", config={}, working_dir=str(tmp_path)
    )

    assert ok is True
    assert output == "Analyzing repo...Done."
    # tool_use was filtered — only 2 text chunks + 1 harness announcement
    text_chunks = [e["text"] for e in sent if e["type"] == "chat_chunk"]
    assert "[harness: cursor-agent]" in text_chunks[0]
    assert "Analyzing repo..." in text_chunks[1]
    assert "Done." in text_chunks[2]
    assert not any("tool_use" in c for c in text_chunks)


def test_cursor_streaming_detects_background_task(monkeypatch, tmp_path):
    """Task tool_use with run_in_background triggers subagent_tracker."""
    import subprocess as _sp
    from io import StringIO
    from server import subagent_tracker as _st

    _st._runs.clear()
    _st._tool_use_map.clear()
    sent = []
    monkeypatch.setattr(agent_runner, "_find_cursor_agent", lambda: "/fake/cursor-agent")
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *_a: None)
    def agentpatch(evt: dict) -> None:
        sent.append(evt)

    agent_runner.configure(send=agentpatch)

    fake_ndjson = "\n".join([
        '{"type":"tool_use","name":"Task","id":"tu-bg","input":'
        '{"subagent_type":"explore","description":"scan","run_in_background":true}}',
        '{"type":"tool_result","tool_use_id":"tu-bg","content":"summary text"}',
    ])

    class FakeProc:
        returncode = 0
        stdout = StringIO(fake_ndjson)
        def wait(self, timeout=None): pass

    monkeypatch.setattr(_sp, "Popen", lambda *_a, **_kw: FakeProc())

    ok, _output = agent_runner._run_cursor_agent_streaming(
        "MAIN", "m-task", "mission", config={}, working_dir=str(tmp_path), city_id="repociv",
    )
    assert ok is True
    assert any(e.get("type") == "subagent_spawn" for e in sent)
    assert any(e.get("type") == "subagent_complete" for e in sent)


def test_run_cursor_agent_streaming_model_flag(monkeypatch, tmp_path):
    """--model flag is passed when a model is specified."""
    import subprocess as _sp
    from io import StringIO

    captured_cmd = []
    monkeypatch.setattr(agent_runner, "_find_cursor_agent", lambda: "/fake/cursor-agent")
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda _e: None)
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *_a: None)

    class FakeProc:
        returncode = 0
        stdout = StringIO("")
        def wait(self, timeout=None): pass

    def fake_popen(cmd, **_kw):
        captured_cmd.extend(cmd)
        return FakeProc()

    monkeypatch.setattr(_sp, "Popen", fake_popen)

    agent_runner._run_cursor_agent_streaming(
        "WORKER", "m1", "task", config={}, model="claude-opus-4-5", working_dir=str(tmp_path)
    )

    assert "--model" in captured_cmd
    assert "claude-opus-4-5" in captured_cmd
    assert "--workspace" in captured_cmd
    assert "--trust" in captured_cmd
    assert "--print" in captured_cmd


# ─── _repos_root() env-var priority (regression: MAP_ROOT bug) ────────────────

def test_repos_root_prefers_map_root(monkeypatch, tmp_path):
    """REPOCIV_MAP_ROOT wins over REPOCIV_REPOS_ROOT and WORKSPACE_ROOT."""
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(tmp_path / "missing-state.json"))
    map_root = tmp_path / "map"
    repos_root = tmp_path / "repos"
    ws_root = tmp_path / "ws"
    for d in (map_root, repos_root, ws_root):
        d.mkdir()
    monkeypatch.setenv("REPOCIV_MAP_ROOT", str(map_root))
    monkeypatch.setenv("REPOCIV_REPOS_ROOT", str(repos_root))
    monkeypatch.setenv("WORKSPACE_ROOT", str(ws_root))
    assert agent_runner._repos_root() == str(map_root)


def test_repos_root_falls_back_to_repos_root(monkeypatch, tmp_path):
    """When MAP_ROOT is unset, REPOCIV_REPOS_ROOT is used."""
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(tmp_path / "missing-state.json"))
    repos_root = tmp_path / "repos"
    ws_root = tmp_path / "ws"
    for d in (repos_root, ws_root):
        d.mkdir()
    monkeypatch.delenv("REPOCIV_MAP_ROOT", raising=False)
    monkeypatch.setenv("REPOCIV_REPOS_ROOT", str(repos_root))
    monkeypatch.setenv("WORKSPACE_ROOT", str(ws_root))
    assert agent_runner._repos_root() == str(repos_root)


def test_repos_root_falls_back_to_workspace_root(monkeypatch, tmp_path):
    """When MAP_ROOT and REPOS_ROOT are unset, WORKSPACE_ROOT is used."""
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(tmp_path / "missing-state.json"))
    ws_root = tmp_path / "ws"
    ws_root.mkdir()
    monkeypatch.delenv("REPOCIV_MAP_ROOT", raising=False)
    monkeypatch.delenv("REPOCIV_REPOS_ROOT", raising=False)
    monkeypatch.setenv("WORKSPACE_ROOT", str(ws_root))
    assert agent_runner._repos_root() == str(ws_root)


def test_repos_root_falls_back_to_default(monkeypatch, tmp_path):
    """When all env vars are unset, the hardcoded default is used."""
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(tmp_path / "missing-state.json"))
    monkeypatch.delenv("REPOCIV_MAP_ROOT", raising=False)
    monkeypatch.delenv("REPOCIV_REPOS_ROOT", raising=False)
    monkeypatch.delenv("WORKSPACE_ROOT", raising=False)
    from pathlib import Path
    expected = str(Path.home() / ".hermes" / "workspace" / "repos")
    assert agent_runner._repos_root() == expected


def test_repos_root_expands_tilde(monkeypatch, tmp_path):
    """The result is os.path.expanduser'd — ~ gets resolved."""
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(tmp_path / "missing-state.json"))
    monkeypatch.delenv("REPOCIV_MAP_ROOT", raising=False)
    monkeypatch.delenv("REPOCIV_REPOS_ROOT", raising=False)
    monkeypatch.setenv("WORKSPACE_ROOT", "~/my-repos")
    from pathlib import Path
    assert agent_runner._repos_root() == str(Path.home() / "my-repos")


def test_repos_root_empty_string_treated_as_unset(monkeypatch, tmp_path):
    """An empty string in MAP_ROOT must not block fallback to REPOS_ROOT/WORKSPACE_ROOT.

    os.environ.get returns '' for an empty value; the previous implementation
    used nested os.environ.get which would treat '' as truthy-ish only in
    specific fall-through patterns. The new chain uses `or`, which short-
    circuits on '', correctly falling through to the next var.
    """
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(tmp_path / "missing-state.json"))
    repos_root = tmp_path / "repos"
    repos_root.mkdir()
    monkeypatch.setenv("REPOCIV_MAP_ROOT", "")
    monkeypatch.setenv("REPOCIV_REPOS_ROOT", str(repos_root))
    assert agent_runner._repos_root() == str(repos_root)


def test_repos_root_prefers_state_file(monkeypatch, tmp_path):
    active = tmp_path / "legal-roots"
    active.mkdir()
    state_file = tmp_path / "state.json"
    state_file.write_text(
        json.dumps({
            "version": 1,
            "activeRoot": str(active),
            "roots": {str(active): {"selectedRepoPaths": []}},
        }),
        encoding="utf-8",
    )
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(state_file))
    monkeypatch.setenv("REPOCIV_MAP_ROOT", "/should/not/win")

    assert agent_runner._repos_root() == str(active)


def test_resolve_city_path_decodes_repo_id(monkeypatch, tmp_path):
    repo = tmp_path / "repo-a"
    repo.mkdir()
    state_file = tmp_path / "state.json"
    state_file.write_text(
        json.dumps({
            "version": 1,
            "activeRoot": str(tmp_path),
            "roots": {str(tmp_path): {"selectedRepoPaths": [str(repo)]}},
        }),
        encoding="utf-8",
    )
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(state_file))

    repo_id = "repo:" + __import__("base64").urlsafe_b64encode(str(repo).encode("utf-8")).decode("ascii").rstrip("=")
    assert agent_runner._resolve_city_path(repo_id) == str(repo)


def test_get_agent_config_merges_registry_and_identity(monkeypatch):
    profile = {
        "name": "reviewer",
        "harness": "codex",
        "harness_ref": "ops",
        "system_prompt": "You review code.",
        "identity_mode": "managed",
    }
    monkeypatch.setattr(
        agent_runner,
        "_find_registry_profile",
        lambda uid: ("reviewer", profile),
    )
    monkeypatch.setattr(
        "server.profile_identity.read_identity",
        lambda *a, **k: {
            "content": "Always be terse.",
            "path": "/tmp/AGENTS.md",
            "exists": True,
        },
    )

    cfg = agent_runner._get_agent_config("reviewer-1")
    assert cfg["harness_ref"] == "ops"
    assert cfg["system"] == "You review code.\n\n## Alma / identidad del agente\nAlways be terse."


def test_run_codex_streaming_passes_profile_flag(monkeypatch):
    captured = {}

    def fake_popen(cmd, **kwargs):
        captured["cmd"] = cmd
        class Proc:
            returncode = 0
            def communicate(self, timeout=None):
                return (b"ok", b"")
        return Proc()

    monkeypatch.setattr(agent_runner, "_find_codex", lambda: "/usr/bin/codex")
    monkeypatch.setattr(agent_runner.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda evt: None)
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *a: None)

    agent_runner._run_codex_streaming(
        "CODEX", "m1", "task", {}, "/tmp", "", harness_ref="my-profile",
    )
    assert "--profile" in captured["cmd"]
    assert "my-profile" in captured["cmd"]


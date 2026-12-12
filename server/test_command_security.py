from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest

from server import agent_runner, repo_roots_state
from server import command_schema as _cs
from server.command_schema import validate_command
from server.routes.core import _validate_command_target


def encode_repo_id(path: Path) -> str:
    encoded = base64.urlsafe_b64encode(str(path).encode()).decode().rstrip("=")
    return f"repo:{encoded}"


def write_selection_state(path: Path, root: Path, selected: list[Path]) -> None:
    path.write_text(
        json.dumps(
            {
                "version": 1,
                "activeRoot": str(root),
                "roots": {
                    str(root): {
                        "selectedRepoPaths": [str(item) for item in selected],
                        "addedAt": "2026-07-12T00:00:00Z",
                        "lastSeen": "2026-07-12T00:00:00Z",
                    }
                },
            }
        ),
        encoding="utf-8",
    )


def test_execute_agent_without_repo_path_resolves_selected_city_for_cli(
    monkeypatch, tmp_path: Path
):
    root = tmp_path / "root"
    selected = root / "city-a"
    selected.mkdir(parents=True)
    state_file = tmp_path / "state.json"
    write_selection_state(state_file, root, [selected])
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(state_file))

    command = validate_command(
        {
            "type": "execute_agent",
            "target": "city-a",
            "payload": {
                "unit": "CLAUDE",
                "city": "city-a",
                "mission": "Inspect",
                "harness": "claude",
            },
        }
    )

    assert _validate_command_target(command) is None
    assert command.payload["repoPath"] == str(selected.resolve())


@pytest.mark.parametrize("city", ["unselected-city", "unknown-city", "../outside"])
def test_execute_agent_without_repo_path_rejects_unknown_or_unselected_city(
    monkeypatch, tmp_path: Path, city: str
):
    root = tmp_path / "root"
    selected = root / "selected-city"
    unselected = root / "unselected-city"
    selected.mkdir(parents=True)
    unselected.mkdir()
    state_file = tmp_path / "state.json"
    write_selection_state(state_file, root, [selected])
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(state_file))

    command = validate_command(
        {
            "type": "execute_agent",
            "target": city,
            "payload": {
                "unit": "CODEX",
                "city": city,
                "mission": "Inspect",
                "harness": "codex",
            },
        }
    )

    assert _validate_command_target(command) == "city must reference a selected RepoCiv repository"
    assert "repoPath" not in command.payload


def test_command_target_validation_fails_fast_on_unselected_or_repo_less_cli(
    monkeypatch, tmp_path: Path
):
    root = tmp_path / "root"
    selected = root / "selected"
    unselected = root / "unselected"
    selected.mkdir(parents=True)
    unselected.mkdir()
    state_file = tmp_path / "state.json"
    write_selection_state(state_file, root, [selected])
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(state_file))

    valid = validate_command(
        {
            "type": "execute_agent",
            "target": "selected",
            "payload": {
                "unit": "WORKER",
                "mission": "Inspect",
                "repoPath": str(selected),
            },
        }
    )
    assert _validate_command_target(valid) is None
    assert valid.payload["repoPath"] == str(selected.resolve())

    invalid = validate_command(
        {
            "type": "execute_agent",
            "target": "unselected",
            "payload": {
                "unit": "WORKER",
                "mission": "Inspect",
                "repoPath": str(unselected),
            },
        }
    )
    assert "selected" in (_validate_command_target(invalid) or "")

    repo_less_cli = validate_command(
        {
            "type": "execute_agent",
            "target": "main",
            "payload": {"unit": "CLAUDE", "mission": "Inspect", "harness": "claude"},
        }
    )
    assert "repoPath" in (_validate_command_target(repo_less_cli) or "")

    repo_less_worker = validate_command(
        {
            "type": "execute_agent",
            "target": "WORKER",
            "payload": {"unit": "WORKER", "mission": "Status check"},
        }
    )
    assert _validate_command_target(repo_less_worker) is None

    repo_less_scout = validate_command(
        {
            "type": "execute_agent",
            "target": "SCOUT",
            "payload": {"unit": "SCOUT", "mission": "Scout status", "harness": "hermes"},
        }
    )
    assert _validate_command_target(repo_less_scout) is None


def test_agent_workdir_requires_persisted_selection(monkeypatch, tmp_path: Path):
    root = tmp_path / "root"
    selected = root / "selected"
    unselected = root / "unselected"
    selected.mkdir(parents=True)
    unselected.mkdir()
    state_file = tmp_path / "state.json"
    write_selection_state(state_file, root, [selected])
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(state_file))

    assert agent_runner.resolve_agent_working_dir(encode_repo_id(selected)) == str(
        selected.resolve()
    )
    assert agent_runner.resolve_agent_working_dir(encode_repo_id(unselected)) is None
    assert agent_runner.resolve_agent_working_dir("selected", str(selected)) == str(
        selected.resolve()
    )


def test_selected_symlink_escape_is_rejected(monkeypatch, tmp_path: Path):
    root = tmp_path / "root"
    outside = tmp_path / "outside"
    root.mkdir()
    outside.mkdir()
    link = root / "linked"
    link.symlink_to(outside, target_is_directory=True)
    state_file = tmp_path / "state.json"
    write_selection_state(state_file, root, [link])
    monkeypatch.setenv("REPOCIV_STATE_FILE", str(state_file))

    assert repo_roots_state.resolve_selected_repo(encode_repo_id(link)) is None
    assert agent_runner.resolve_agent_working_dir(encode_repo_id(link)) is None


def test_file_path_cannot_escape_selected_repo(tmp_path: Path):
    repo = tmp_path / "repo"
    repo.mkdir()
    with pytest.raises(ValueError, match="outside selected repo"):
        agent_runner.resolve_absolute_file_path(str(repo), "../secret.txt")
    with pytest.raises(ValueError, match="outside selected repo"):
        agent_runner.resolve_absolute_file_path(str(repo), str(tmp_path / "secret.txt"))


def test_security_gate_runs_before_default_adapter(monkeypatch, tmp_path: Path):
    class BlockingHarness:
        def pre_dispatch_gate(self, mission):
            class Result:
                blocked = True
                reason = "blocked by test"

            return Result()

    called = {"hermes": False}
    monkeypatch.setattr(agent_runner._security_harness, "get_harness", lambda: BlockingHarness())
    monkeypatch.setattr(agent_runner, "_get_agent_config", lambda _unit: {})
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *_args: None)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda *_args: None)
    monkeypatch.setattr(
        agent_runner,
        "_run_hermes_streaming",
        lambda *_args, **_kwargs: called.__setitem__("hermes", True),
    )

    ok, output = agent_runner._execute_streaming(
        "MAIN", "m-1", "blocked mission", str(tmp_path), "repo-a"
    )
    assert ok is False
    assert "security blocked" in output
    assert called["hermes"] is False


def test_repo_less_main_never_falls_back_to_cli(monkeypatch):
    class CleanHarness:
        def pre_dispatch_gate(self, mission):
            class Result:
                blocked = False
                reason = ""

            return Result()

    monkeypatch.setattr(agent_runner._security_harness, "get_harness", lambda: CleanHarness())
    monkeypatch.setattr(agent_runner, "_get_agent_config", lambda _unit: {})
    monkeypatch.setattr(
        agent_runner,
        "_run_hermes_streaming",
        lambda *_args, **_kwargs: (False, "gateway unavailable"),
    )
    monkeypatch.setattr(
        agent_runner,
        "_run_claude_code_streaming",
        lambda *_args, **_kwargs: pytest.fail("CLI fallback must not run without selected repo"),
    )

    ok, output = agent_runner._execute_streaming(
        "MAIN", "m-2", "conversation", None, "main", harness=""
    )
    assert ok is False
    assert output == "gateway unavailable"


def test_command_target_and_payload_size_limits():
    """Oversized targets / payloads are refused before any policy or dispatch."""
    from server.command_schema import _MAX_STRING_LEN, CommandValidationError

    ok = validate_command({"type": "unit_command", "target": "x" * _MAX_STRING_LEN, "payload": {}})
    assert len(ok.target) == _MAX_STRING_LEN
    with pytest.raises(CommandValidationError, match="target exceeds max length"):
        validate_command({"type": "unit_command", "target": "x" * (_MAX_STRING_LEN + 1), "payload": {}})


# ─── Client-supplied risk can raise the level but never lower it ─────────────
#
# validate_command() used to take the "risk" field from the client as-is. A
# WebSocket passthrough command such as {"type": "git_commit", "risk": "low"}
# then reached policy.decide(), the approval card and the YAML overlay tagged
# "low". The server's own table (COMMAND_RISK) is now a floor.

_RISK_ORDER = ["low", "medium", "high", "destructive"]


@pytest.mark.parametrize("cmd_type", sorted(_cs.COMMAND_RISK))
@pytest.mark.parametrize("supplied", _RISK_ORDER)
def test_client_risk_never_lowers_the_server_default(cmd_type, supplied):
    default = _cs.COMMAND_RISK[cmd_type]
    cmd = _cs.validate_command({"type": cmd_type, "target": "main", "risk": supplied})
    expected = max(default, supplied, key=_RISK_ORDER.index)
    assert cmd.risk == expected


def test_client_can_still_raise_the_risk_and_the_floor_applies():
    from server import policy as _policy

    cmd = _cs.validate_command({"type": "read_file", "target": "main", "risk": "high"})
    assert cmd.risk == "high"
    assert _policy.decide(cmd)[0] == "approve"


def test_unknown_type_with_low_risk_stays_medium():
    cmd = _cs.validate_command({"type": "made_up", "target": "main", "risk": "low"})
    assert cmd.risk == "medium"


def test_invalid_client_risk_falls_back_to_the_default():
    cmd = _cs.validate_command({"type": "delete_file", "target": "x", "risk": "none"})
    assert cmd.risk == "destructive"


def test_low_risk_tag_cannot_dodge_an_operator_overlay_rule(tmp_path, monkeypatch):
    """An operator rule keyed on risk must still see the real risk."""
    from server import policies_yaml as pyaml
    from server import policy as _policy

    policies_dir = tmp_path / "policies.d"
    policies_dir.mkdir()
    (policies_dir / "block-high.yaml").write_text(
        """policies:
  - name: block_high_risk
    applies_to: {risk_levels: [high, destructive]}
    effect: {decision: blocked, reason: operator blocks high risk}
""",
        encoding="utf-8",
    )
    pyaml.reset_for_tests(policies_dir)
    try:
        cmd = _cs.validate_command({"type": "git_commit", "target": "main", "risk": "low"})
        decision, reason = _policy.decide(cmd)
    finally:
        pyaml.reset_for_tests()
    assert decision == "blocked"
    assert "operator blocks high risk" in reason

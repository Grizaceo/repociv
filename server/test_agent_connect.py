"""Tests for server/agent_connect.py — every write goes to a fake HOME."""
from __future__ import annotations

import json
import os
import stat
import tomllib
from pathlib import Path
from typing import Any

import pytest

from server import agent_connect as ac
from server.routes import agent_connect as routes

LAUNCH = ac.Launch(python="/venv/bin/python", script="/repo/server/mcp_server.py", env={"BRIDGE_PORT": "5274"})


@pytest.fixture
def home(tmp_path: Path) -> Path:
    h = tmp_path / "home"
    h.mkdir()
    return h


@pytest.fixture
def env(home: Path, tmp_path: Path) -> dict[str, str]:
    bindir = tmp_path / "bin"
    bindir.mkdir()
    return {"HOME": str(home), "PATH": str(bindir)}


def _do(fn: Any, cid: str, home: Path, env: dict[str, str]) -> dict[str, Any]:
    if fn is ac.disconnect:
        return fn(cid, home=home, env=env)
    return fn(cid, home=home, env=env, launch=LAUNCH)


def _backups(path: Path) -> list[Path]:
    return sorted(path.parent.glob(f"{path.name}.repociv-bak-*"))


# ─── Shapes each CLI documents ───────────────────────────────────────────────
EXPECTED_JSON = {
    "claude-code": (".claude.json", "mcpServers", {
        "type": "stdio", "command": "/venv/bin/python",
        "args": ["/repo/server/mcp_server.py"], "env": {"BRIDGE_PORT": "5274"},
    }),
    "gemini": (".gemini/settings.json", "mcpServers", {
        "command": "/venv/bin/python", "args": ["/repo/server/mcp_server.py"],
        "env": {"BRIDGE_PORT": "5274"},
    }),
    "opencode": (".config/opencode/opencode.json", "mcp", {
        "type": "local", "command": ["/venv/bin/python", "/repo/server/mcp_server.py"],
        "environment": {"BRIDGE_PORT": "5274"}, "enabled": True,
    }),
    "cursor": (".cursor/mcp.json", "mcpServers", {
        "command": "/venv/bin/python", "args": ["/repo/server/mcp_server.py"],
        "env": {"BRIDGE_PORT": "5274"},
    }),
    "copilot": (".copilot/mcp-config.json", "mcpServers", {
        "type": "local", "command": "/venv/bin/python", "args": ["/repo/server/mcp_server.py"],
        "env": {"BRIDGE_PORT": "5274"}, "tools": ["*"],
    }),
}


@pytest.mark.parametrize("cid", sorted(EXPECTED_JSON))
def test_json_connect_writes_the_documented_entry(cid: str, home: Path, env: dict[str, str]) -> None:
    rel, section, entry = EXPECTED_JSON[cid]
    res = _do(ac.connect, cid, home, env)
    path = home / rel
    assert res["changed"] is True and res["configPath"] == str(path)
    assert json.loads(path.read_text())[section]["repociv"] == entry
    assert ac.status(cid, home=home, env=env, launch=LAUNCH)["upToDate"] is True


def test_codex_connect_writes_a_valid_toml_table(home: Path, env: dict[str, str]) -> None:
    _do(ac.connect, "codex", home, env)
    data = tomllib.loads((home / ".codex" / "config.toml").read_text())
    assert data["mcp_servers"]["repociv"] == {
        "command": "/venv/bin/python",
        "args": ["/repo/server/mcp_server.py"],
        "env": {"BRIDGE_PORT": "5274"},
    }


# ─── Existing content is kept, backed up, and never duplicated ───────────────
@pytest.mark.parametrize("cid", sorted(EXPECTED_JSON))
def test_json_keeps_other_settings_and_backs_up(cid: str, home: Path, env: dict[str, str]) -> None:
    rel, section, _ = EXPECTED_JSON[cid]
    path = home / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    original = {"theme": "dark", section: {"other": {"command": "x"}}}
    path.write_text(json.dumps(original))
    _do(ac.connect, cid, home, env)
    data = json.loads(path.read_text())
    assert data["theme"] == "dark" and data[section]["other"] == {"command": "x"}
    [bak] = _backups(path)
    assert json.loads(bak.read_text()) == original


@pytest.mark.parametrize("cid", sorted(ac.CLIENTS))
def test_second_connect_changes_nothing(cid: str, home: Path, env: dict[str, str]) -> None:
    _do(ac.connect, cid, home, env)
    path = Path(ac.status(cid, home=home, env=env, launch=LAUNCH)["configPath"])
    before = path.read_text()
    res = _do(ac.connect, cid, home, env)
    assert res["changed"] is False
    assert path.read_text() == before
    assert _backups(path) == []  # first write created the file, nothing to back up


def test_codex_reconnect_replaces_the_table_and_keeps_the_rest(home: Path, env: dict[str, str]) -> None:
    path = home / ".codex" / "config.toml"
    path.parent.mkdir()
    path.write_text(
        'model = "o5"\n\n[mcp_servers.repociv]\ncommand = "/old/python"\nargs = ["old.py"]\n\n'
        '[mcp_servers.repociv.env]\nBRIDGE_PORT = "1"\n\n[mcp_servers.context7]\ncommand = "npx"\n'
    )
    assert ac.status("codex", home=home, env=env, launch=LAUNCH)["upToDate"] is False
    _do(ac.connect, "codex", home, env)
    text = path.read_text()
    data = tomllib.loads(text)
    assert data["model"] == "o5"
    assert data["mcp_servers"]["context7"] == {"command": "npx"}
    assert data["mcp_servers"]["repociv"]["command"] == "/venv/bin/python"
    assert text.count("[mcp_servers.repociv]") == 1
    assert len(_backups(path)) == 1


def test_disconnect_removes_only_our_entry(home: Path, env: dict[str, str]) -> None:
    path = home / ".cursor" / "mcp.json"
    path.parent.mkdir()
    path.write_text(json.dumps({"mcpServers": {"other": {"command": "x"}}}))
    _do(ac.connect, "cursor", home, env)
    res = _do(ac.disconnect, "cursor", home, env)
    assert res["changed"] is True
    assert json.loads(path.read_text()) == {"mcpServers": {"other": {"command": "x"}}}
    assert _do(ac.disconnect, "cursor", home, env)["changed"] is False


def test_codex_disconnect_keeps_other_tables(home: Path, env: dict[str, str]) -> None:
    path = home / ".codex" / "config.toml"
    path.parent.mkdir()
    path.write_text('[mcp_servers.context7]\ncommand = "npx"\n')
    _do(ac.connect, "codex", home, env)
    _do(ac.disconnect, "codex", home, env)
    assert tomllib.loads(path.read_text()) == {"mcp_servers": {"context7": {"command": "npx"}}}


# ─── Never overwrite a file we cannot understand ─────────────────────────────
def test_unparseable_json_is_left_untouched(home: Path, env: dict[str, str]) -> None:
    path = home / ".gemini" / "settings.json"
    path.parent.mkdir()
    path.write_text("{ not json")
    with pytest.raises(ac.ConnectError, match="no es JSON"):
        _do(ac.connect, "gemini", home, env)
    assert path.read_text() == "{ not json"
    assert _backups(path) == []
    assert "no es JSON" in ac.status("gemini", home=home, env=env, launch=LAUNCH)["error"]


def test_unparseable_toml_is_left_untouched(home: Path, env: dict[str, str]) -> None:
    path = home / ".codex" / "config.toml"
    path.parent.mkdir()
    path.write_text("model = \n")
    with pytest.raises(ac.ConnectError, match="no es TOML"):
        _do(ac.connect, "codex", home, env)
    assert path.read_text() == "model = \n"


def test_inline_codex_entry_is_refused_not_duplicated(home: Path, env: dict[str, str]) -> None:
    path = home / ".codex" / "config.toml"
    path.parent.mkdir()
    original = '[mcp_servers]\nrepociv = { command = "x" }\n'
    path.write_text(original)
    with pytest.raises(ac.ConnectError, match="a mano"):
        _do(ac.connect, "codex", home, env)
    assert path.read_text() == original


def test_section_that_is_not_an_object_is_refused(home: Path, env: dict[str, str]) -> None:
    path = home / ".claude.json"
    path.write_text(json.dumps({"mcpServers": ["weird"]}))
    with pytest.raises(ac.ConnectError):
        _do(ac.connect, "claude-code", home, env)
    assert json.loads(path.read_text()) == {"mcpServers": ["weird"]}


def test_file_permissions_survive_the_rewrite(home: Path, env: dict[str, str]) -> None:
    path = home / ".claude.json"
    path.write_text("{}")
    os.chmod(path, 0o600)
    _do(ac.connect, "claude-code", home, env)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_symlinked_config_keeps_the_link(home: Path, env: dict[str, str]) -> None:
    """Dotfiles kept in a repo: write the target, never replace the link."""
    target = home / "dotfiles" / "claude.json"
    target.parent.mkdir()
    target.write_text('{"theme": "dark"}', encoding="utf-8")
    link = home / ".claude.json"
    link.symlink_to(target)
    assert _do(ac.connect, "claude-code", home, env)["changed"]
    assert link.is_symlink()
    data = json.loads(target.read_text(encoding="utf-8"))
    assert data["theme"] == "dark" and "repociv" in data["mcpServers"]


def test_no_token_is_written_into_client_configs(home: Path, env: dict[str, str]) -> None:
    env = {**env, "REPOCIV_TOKEN": "s" * 40}
    for cid in ac.CLIENTS:
        ac.connect(cid, home=home, env=env)  # default launch, real env
    for f in home.rglob("*"):
        if f.is_file():
            assert "s" * 40 not in f.read_text()


# ─── Detection and env overrides ─────────────────────────────────────────────
def test_detection_by_binary_on_path(home: Path, env: dict[str, str]) -> None:
    exe = Path(env["PATH"]) / "codex"
    exe.write_text("#!/bin/sh\n")
    exe.chmod(0o755)
    rows = {r["id"]: r for r in ac.status_all(home=home, env=env, launch=LAUNCH)}
    assert rows["codex"]["detected"] is True and rows["codex"]["binary"] == "codex"
    assert rows["gemini"]["detected"] is False
    assert rows["claude-code"]["detected"] is False  # HOME existing is not a sign


def test_env_overrides_config_locations(home: Path, env: dict[str, str], tmp_path: Path) -> None:
    env = {**env, "XDG_CONFIG_HOME": str(tmp_path / "xdg"), "CODEX_HOME": str(tmp_path / "cx"),
           "COPILOT_HOME": str(tmp_path / "cp")}
    assert ac.status("opencode", home=home, env=env)["configPath"] == str(tmp_path / "xdg/opencode/opencode.json")
    assert ac.status("codex", home=home, env=env)["configPath"] == str(tmp_path / "cx/config.toml")
    assert ac.status("copilot", home=home, env=env)["configPath"] == str(tmp_path / "cp/mcp-config.json")


def test_unknown_client_is_an_error(home: Path, env: dict[str, str]) -> None:
    with pytest.raises(ac.ConnectError, match="desconocido"):
        ac.connect("vim", home=home, env=env)


# ─── HTTP routes ─────────────────────────────────────────────────────────────
def test_routes_list_connect_and_refuse(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HOME", str(home))
    status, body = routes.get_agent_connect()
    assert status == 200
    assert {c["id"] for c in body["clients"]} == set(ac.CLIENTS)
    assert body["launch"]["script"].endswith("server/mcp_server.py")

    status, body = routes.post_agent_connect({"client": "gemini", "action": "connect"})
    assert status == 200 and body["changed"] is True and body["client"]["connected"] is True
    status, body = routes.post_agent_connect({"client": "gemini", "action": "disconnect"})
    assert status == 200 and body["client"]["connected"] is False

    assert routes.post_agent_connect({"client": "vim", "action": "connect"})[0] == 400
    assert routes.post_agent_connect({"client": "gemini", "action": "nuke"})[0] == 400
    (home / ".gemini" / "settings.json").write_text("{ bad")
    status, body = routes.post_agent_connect({"client": "gemini", "action": "connect"})
    assert status == 409 and "no es JSON" in body["error"]


def test_console_command_status_and_connect(home: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any) -> None:
    import importlib.util

    spec = importlib.util.spec_from_file_location("connect_cli", ac.REPO_ROOT / "scripts" / "connect.py")
    assert spec and spec.loader
    cli = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cli)
    monkeypatch.setenv("HOME", str(home))
    assert cli.main([]) == 0
    assert "codex" in capsys.readouterr().out
    assert cli.main(["--client", "cursor"]) == 0
    assert "✓ cursor: conectado" in capsys.readouterr().out
    assert cli.main(["--client", "cursor"]) == 0
    assert "sin cambios" in capsys.readouterr().out
    assert cli.main(["--client", "cursor", "--disconnect"]) == 0
    assert "desconectado" in capsys.readouterr().out


def test_mcp_tools_lists_every_decorated_tool_with_its_kind() -> None:
    src = (ac.REPO_ROOT / "server" / "mcp_server.py").read_text()
    expected = src.count("@mcp.tool(")
    tools = {t["name"]: t for t in ac.mcp_tools()}
    assert len(tools) == expected
    assert tools["command_submit"]["mutates"] is True
    assert tools["agents_health"]["mutates"] is False
    assert not tools["command_submit"]["description"].startswith("[MUTATES]")

"""End-to-end tests: the MCP server against a real bridge process.

test_mcp_server.py mocks httpx, so it could not see that the documented
launch (``python server/mcp_server.py``) crashed on a relative import, or that
pending priorities and states were sent in a vocabulary the bridge ignores.
These tests start ``python -m server.bridge`` with a token on free ports and
drive the MCP tools against it, plus one real stdio session.
"""
from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

import server.mcp_server as _mcp

ROOT = Path(__file__).resolve().parent.parent
TOKEN = "e2e-" + "t" * 40


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.fixture(scope="module")
def bridge(tmp_path_factory: pytest.TempPathFactory) -> Iterator[dict[str, Any]]:
    tmp = tmp_path_factory.mktemp("mcp_e2e")
    config, home = tmp / "repociv", tmp / "home"
    config.mkdir()
    home.mkdir()
    http_port, ws_port = _free_port(), _free_port()
    env = {
        **os.environ,
        "HOME": str(home),
        "REPOCIV_CONFIG_DIR": str(config),
        "REPOCIV_SKIP_DOTENV": "1",
        "REPOCIV_TOKEN": TOKEN,
        "BRIDGE_HOST": "127.0.0.1",
        "BRIDGE_PORT": str(http_port),
        "BRIDGE_WS_PORT": str(ws_port),
        "PATH": "/usr/bin:/bin",  # no agent CLIs: nothing real gets launched
        "PYTHONUNBUFFERED": "1",
    }
    proc = subprocess.Popen(
        [sys.executable, "-W", "ignore", "-m", "server.bridge"],
        cwd=ROOT,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 40
        while time.monotonic() < deadline and proc.poll() is None:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{http_port}/health", timeout=2):
                    break
            except OSError:
                time.sleep(0.3)
        else:
            pytest.fail("bridge never answered /health")
        yield {"port": http_port, "env": env, "tmp": tmp}
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


@pytest.fixture
def mcp(bridge: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setattr(_mcp, "BRIDGE_BASE", f"http://127.0.0.1:{bridge['port']}")
    monkeypatch.setattr(_mcp, "TOKEN", TOKEN)
    return _mcp


# ─── Every read-only tool answers against the real routes ────────────────────
# providers_live is left out: it pings remote model providers.
_READ_TOOLS = [
    ("agents_list", {}),
    ("agents_capabilities", {}),
    ("agents_health", {}),
    ("agents_ready", {}),
    ("external_agents_list", {}),
    ("missions_list", {}),
    ("missions_log", {"n": 5}),
    ("approvals_list", {}),
    ("pending_list", {}),
    ("context_fatigue", {}),
    ("gpu_status", {}),
    ("metrics_snapshot", {}),
    ("providers_list", {}),
    ("harnesses_list", {}),
    ("tasks_list", {}),
    ("task_get", {"repo": "nope", "issue_id": "nope"}),
    ("directives_stats", {}),
    ("directives_suggest", {"gesture": "click", "agent": "MAIN"}),
    ("events_since", {"since_unix_ts": 0}),
    ("ws_info", {}),
    ("wonders_list", {}),
    ("wonder_health", {"wonder_id": "gaceta"}),
    ("graph_relations_list", {"repo_id": "nope"}),
    ("graph_relations_evidence", {"source_id": "a", "target_id": "b"}),
    ("graph_relations_stats", {}),
    ("foreign_reports_list", {}),
]


@pytest.mark.parametrize(("tool", "kwargs"), _READ_TOOLS, ids=[t for t, _ in _READ_TOOLS])
def test_read_tool_reaches_a_real_route(mcp: Any, tool: str, kwargs: dict[str, Any]) -> None:
    result = getattr(mcp, tool)(**kwargs)
    json.dumps(result)  # a real JSON answer, not an error string


def test_unknown_ids_surface_the_bridge_404(mcp: Any) -> None:
    with pytest.raises(RuntimeError, match="404"):
        mcp.wonders_get("nope")
    with pytest.raises(RuntimeError, match="404"):
        mcp.foreign_report_get("nope")


# ─── Commands keep the approval queue and the risk floor ─────────────────────
def test_low_risk_tag_cannot_skip_approval_for_git_commit(mcp: Any) -> None:
    res = mcp.command_submit("git_commit", "main", payload={"message": "x"}, risk="low")
    assert res["status"] == "waiting_approval"
    cid = res["commandId"]
    queued = {a.get("id") or a.get("commandId"): a for a in mcp.approvals_list()}
    assert cid in queued
    assert queued[cid].get("risk") == "high"
    assert mcp.approval_reject(cid)["ok"] is True
    assert cid not in {a.get("id") or a.get("commandId") for a in mcp.approvals_list()}


def test_raised_risk_waits_and_approve_releases_it(mcp: Any) -> None:
    res = mcp.command_submit("read_file", "main", payload={"path": "README.md"}, risk="high")
    assert res["status"] == "waiting_approval"
    cid = res["commandId"]
    assert mcp.approval_approve(cid)["ok"] is True
    types = [e["type"] for e in mcp.events_since(0) if e.get("commandId") == cid]
    assert "CommandApproved" in types


def test_safe_command_is_queued_without_approval(mcp: Any) -> None:
    res = mcp.command_submit("inspect_repo", "main")
    assert res["status"] == "queued"
    assert res["commandId"] not in {a.get("id") for a in mcp.approvals_list()}


def test_wrong_token_is_refused_by_the_bridge(mcp: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(_mcp, "TOKEN", "wrong-" + "x" * 40)
    with pytest.raises(RuntimeError, match="401|403"):
        mcp.command_submit("inspect_repo", "main")


# ─── Pending tasks: the vocabulary the bridge actually stores ────────────────
def test_pending_lifecycle_uses_bridge_priorities_and_states(mcp: Any) -> None:
    added = mcp.pending_add("e2e pendiente", priority="high")
    assert added["priority"] == "ALTA"
    pid = added["id"]
    assert mcp.pending_state(pid, "in_progress")["state"] == "🟡"
    assert mcp.pending_edit(pid, priority="low")["ok"] is True
    row = next(p for p in mcp.pending_list() if p["id"] == pid)
    assert row["priority"] == "BAJA"
    assert mcp.pending_delete(pid)["ok"] is True
    assert pid not in {p["id"] for p in mcp.pending_list()}


# ─── The documented launch works as a real stdio MCP server ──────────────────
def test_documented_launch_serves_tools_over_stdio(bridge: dict[str, Any]) -> None:
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    params = StdioServerParameters(
        command=sys.executable,
        args=[str(ROOT / "server" / "mcp_server.py")],  # as in README / docs/MCP.md
        env={**bridge["env"], "BRIDGE_PORT": str(bridge["port"])},
        cwd=str(bridge["tmp"]),  # not the repo root
    )

    async def run() -> tuple[set[str], Any]:
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                tools = {t.name for t in (await session.list_tools()).tools}
                health = await session.call_tool("agents_health", {})
                return tools, health

    tools, health = asyncio.run(asyncio.wait_for(run(), timeout=60))
    assert {"command_submit", "approval_approve", "pending_add", "agents_health"} <= tools
    assert not health.isError
    assert json.loads(health.content[0].text)["ok"] is True

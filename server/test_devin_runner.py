"""RepoCiv's own Devin CLI sessions: argv contract, threads, tracker dedupe."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from server import agent_runner
from server import devin_sessions as ds
from server import devin_threads as dt


@pytest.fixture(autouse=True)
def config_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("REPOCIV_CONFIG_DIR", str(tmp_path / "repociv"))
    return tmp_path / "repociv"


# ─── devin_threads: per-unit resume ids ───────────────────────────────────────


def test_fresh_unit_has_no_resume_id(config_dir: Path) -> None:
    assert dt.resume_id("DEVIN", "carcosa", stateful=True) is None


def test_remembered_thread_is_resumed_for_that_unit_and_city(config_dir: Path) -> None:
    dt.remember("DEVIN", "carcosa", "camp-bandicoot")
    assert dt.resume_id("devin", "carcosa", stateful=True) == "camp-bandicoot"
    assert dt.resume_id("DEVIN", "singevery", stateful=True) is None
    data = json.loads((config_dir / "devin-sessions.json").read_text())
    assert data["threads"] == {"devin|carcosa": "camp-bandicoot"}
    assert data["owned"] == ["camp-bandicoot"]


def test_stateless_units_never_resume(config_dir: Path) -> None:
    dt.remember("DEVIN", "carcosa", "camp-bandicoot")
    assert dt.resume_id("DEVIN", "carcosa", stateful=False) is None


def test_forget_thread_starts_fresh_and_keeps_ownership(config_dir: Path) -> None:
    dt.remember("DEVIN", "carcosa", "camp-bandicoot")
    dt.forget_thread("DEVIN", "carcosa")
    assert dt.resume_id("DEVIN", "carcosa", stateful=True) is None
    # The id was still launched by RepoCiv: the tracker must keep skipping it.
    assert "camp-bandicoot" in dt.owned_ids()


def test_invalid_session_ids_are_ignored(config_dir: Path) -> None:
    dt.remember("DEVIN", "carcosa", "bad id/with slash")
    dt.remember("DEVIN", "carcosa", "")
    assert dt.resume_id("DEVIN", "carcosa", stateful=True) is None
    assert not (config_dir / "devin-sessions.json").exists()


def test_owned_ids_are_capped_and_include_threads(
    config_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(dt, "_MAX_OWNED", 3)
    dt.remember("DEVIN", "carcosa", "thread-one")
    ids = [f"one-off-{n}" for n in range(5)]
    for sid in ids:
        dt.remember("W", "", sid)
    owned = dt.owned_ids()
    assert set(ids[-3:]) <= owned and "one-off-0" not in owned
    assert "thread-one" in owned  # threads survive the cap


# ─── devin_sessions: discovering the id the CLI minted ───────────────────────


def _devin_db(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.executescript(
        """
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          working_directory TEXT NOT NULL,
          backend_type TEXT NOT NULL,
          model TEXT NOT NULL,
          agent_mode TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_activity_at INTEGER NOT NULL,
          title TEXT,
          workspace_dirs TEXT,
          hidden INTEGER NOT NULL DEFAULT 0
        );
        """
    )
    conn.commit()
    conn.close()


def _insert(db: Path, sid: str, cwd: str, created_at: int, hidden: int = 0) -> None:
    conn = sqlite3.connect(str(db))
    conn.execute(
        "INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode,"
        " created_at, last_activity_at, hidden) VALUES (?,?,?,?,?,?,?,?)",
        (sid, cwd, "local", "swe-2", "bypass", created_at, created_at, hidden),
    )
    conn.commit()
    conn.close()


def test_newest_session_for_cwd_finds_the_fresh_thread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_dir = tmp_path / "devin"
    monkeypatch.setenv("REPOCIV_DEVIN_DATA_DIR", str(data_dir))
    repo = tmp_path / "repo"
    repo.mkdir()
    _devin_db(data_dir / "sessions.db")
    _insert(data_dir / "sessions.db", "old-thread", str(repo), 1000)
    _insert(data_dir / "sessions.db", "fresh-thread", str(repo), 2000)

    assert ds.newest_session_for_cwd(str(repo), since_s=1500) == "fresh-thread"
    # Nothing created after the mission started: no thread to resume.
    assert ds.newest_session_for_cwd(str(repo), since_s=5000) is None
    assert ds.newest_session_for_cwd("", since_s=0) is None


def test_newest_session_for_cwd_ignores_hidden_and_missing_db(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_dir = tmp_path / "devin"
    monkeypatch.setenv("REPOCIV_DEVIN_DATA_DIR", str(data_dir))
    assert ds.newest_session_for_cwd(str(tmp_path), since_s=0) is None
    _devin_db(data_dir / "sessions.db")
    _insert(data_dir / "sessions.db", "hidden-thread", str(tmp_path), 1000, hidden=1)
    assert ds.newest_session_for_cwd(str(tmp_path), since_s=0) is None


def test_source_skips_sessions_repociv_launched(tmp_path: Path) -> None:
    data_dir = tmp_path / "devin"
    _devin_db(data_dir / "sessions.db")
    _insert(data_dir / "sessions.db", "ours", str(tmp_path), 1000)
    _insert(data_dir / "sessions.db", "user", str(tmp_path), 1001)
    source = ds.DevinSource(
        data_dir=str(data_dir),
        recent_s=10**9,
        proc_root=str(tmp_path / "proc"),
        clock=lambda: 2000,
        owned_ids=lambda: frozenset({"ours"}),
    )
    observed = {obs.native_id for obs in source.poll()}
    assert "user" in observed
    assert "ours" not in observed


# ─── agent_runner: argv contract + dispatch ─────────────────────────────────


def test_devin_args_are_headless_and_resume_explicitly() -> None:
    argv = agent_runner._devin_args("responde ok", resume="camp-bandicoot", model="swe-2-1")
    assert argv == [
        "devin",
        "--print",
        "--permission-mode",
        "dangerous",
        "--respect-workspace-trust",
        "false",
        "--model",
        "swe-2-1",
        "--resume",
        "camp-bandicoot",
        "--",
        "responde ok",
    ]
    fresh = agent_runner._devin_args("hola", resume=None)
    # The prompt goes after `--`: `--print` plus a bare positional is rejected.
    assert "--resume" not in fresh and fresh[-2:] == ["--", "hola"]


def test_execute_streaming_devin_bypass_uses_the_cli(monkeypatch) -> None:
    called: dict[str, object] = {}
    monkeypatch.setattr(agent_runner, "_container_mode_enabled", lambda: False)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda _evt: None)
    monkeypatch.setattr(
        agent_runner, "_record_execution_identity", lambda *a, **k: None
    )

    def fake_devin(unit_id, mission_id, mission, config, working_dir=None, city_id="", model=""):
        called["args"] = (unit_id, mission_id, mission, city_id, model)
        return True, "ok"

    monkeypatch.setattr(agent_runner, "_run_devin_streaming", fake_devin)

    ok, output = agent_runner._execute_streaming(
        "DEVIN", "m-devin", "responde ok",
        working_dir="/tmp", city_id="repociv", model="swe-2-1",
    )

    assert (ok, output) == (True, "ok")
    assert called["args"] == ("DEVIN", "m-devin", "responde ok", "repociv", "swe-2-1")


def test_selected_devin_harness_never_cascades_to_hermes(monkeypatch, tmp_path) -> None:
    """A missing devin binary must report the error, not answer as Hermes."""
    sent: list[dict] = []
    monkeypatch.setattr(agent_runner, "_container_mode_enabled", lambda: False)
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda evt: sent.append(evt))
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *_a, **_k: None)
    monkeypatch.setattr(agent_runner, "_record_execution_identity", lambda *a, **k: None)
    monkeypatch.setattr(agent_runner, "_find_devin", lambda: None)
    monkeypatch.setattr(
        agent_runner,
        "_run_hermes_streaming",
        lambda *a, **k: pytest.fail("devin fell through to hermes"),
    )

    ok, output = agent_runner._execute_streaming(
        "HERO", "m-devin", "responde ok",
        working_dir=str(tmp_path), city_id="repociv", harness="devin",
    )

    assert ok is False
    assert "devin" in output.lower()
    assert any(evt["type"] == "chat_chunk" for evt in sent)


def _stub_devin(tmp_path: Path, log: Path, *, fail_on_resume: bool = False) -> Path:
    """Fake `devin` that records its argv NUL-separated and prints one line."""
    stub = tmp_path / "bin" / "devin"
    stub.parent.mkdir(parents=True, exist_ok=True)
    guard = 'case "$*" in *--resume*) exit 1;; esac\n' if fail_on_resume else ""
    stub.write_text(
        f'#!/bin/sh\nprintf \'%s\\000\' "$@" >> {log}\n{guard}echo ok\n',
        encoding="utf-8",
    )
    stub.chmod(0o755)
    return stub


def _argv_calls(log: Path) -> list[list[str]]:
    """Every invocation's argv, one list per ``--print`` anchor in the log."""
    calls: list[list[str]] = []
    for tok in log.read_text().split("\0"):
        if not tok:
            continue
        if tok == "--print" or not calls:
            calls.append([])
        calls[-1].append(tok)
    return calls


def test_devin_turn_discovers_the_session_then_resumes_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    argv_log = tmp_path / "argv.log"
    stub = _stub_devin(tmp_path, argv_log)
    monkeypatch.setattr(agent_runner, "_find_devin", lambda: str(stub))
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda _evt: None)
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *_a, **_k: None)
    monkeypatch.setattr(agent_runner, "_bind_owned_process", lambda *a, **k: None)
    monkeypatch.setattr(
        agent_runner._devin_sessions,
        "newest_session_for_cwd",
        lambda cwd, since_s: "camp-bandicoot" if cwd else None,
    )
    # A non-resume run only learns the id when it actually has a cwd.
    monkeypatch.setattr(agent_runner._devin_threads, "remember", dt.remember)

    ok, _ = agent_runner._run_devin_streaming(
        "DEVIN", "m1", "primer turno", {}, working_dir=str(tmp_path), city_id="carcosa",
    )
    assert ok is True
    assert dt.resume_id("DEVIN", "carcosa", stateful=True) == "camp-bandicoot"

    ok, _ = agent_runner._run_devin_streaming(
        "DEVIN", "m2", "segundo turno", {}, working_dir=str(tmp_path), city_id="carcosa",
    )
    assert ok is True
    first, second = _argv_calls(argv_log)
    assert "--resume" not in first
    assert second[second.index("--resume") + 1] == "camp-bandicoot"


def test_failed_resume_retries_once_as_a_fresh_thread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    argv_log = tmp_path / "argv.log"
    # Exit 1 only when resuming, like a thread Devin no longer has.
    stub = _stub_devin(tmp_path, argv_log, fail_on_resume=True)
    monkeypatch.setattr(agent_runner, "_find_devin", lambda: str(stub))
    monkeypatch.setattr(agent_runner, "send_to_repociv", lambda _evt: None)
    monkeypatch.setattr(agent_runner._es, "record_output_chunk", lambda *_a, **_k: None)
    monkeypatch.setattr(agent_runner, "_bind_owned_process", lambda *a, **k: None)
    monkeypatch.setattr(
        agent_runner._devin_sessions, "newest_session_for_cwd", lambda cwd, since_s: None
    )
    dt.remember("DEVIN", "carcosa", "gone-thread")

    ok, _ = agent_runner._run_devin_streaming(
        "DEVIN", "m1", "hola", {}, working_dir=str(tmp_path), city_id="carcosa",
    )

    assert ok is True
    first, second = _argv_calls(argv_log)
    assert first[first.index("--resume") + 1] == "gone-thread"
    assert "--resume" not in second
    assert dt.resume_id("DEVIN", "carcosa", stateful=True) is None

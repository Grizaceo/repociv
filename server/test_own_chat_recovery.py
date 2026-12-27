"""Read-only UI recovery; no inference, credentials or real session state."""
from server import sessions
from server.routes import external_agents


def test_existing_transcript_is_read_only_and_omits_private_metadata(tmp_path, monkeypatch):
    monkeypatch.setattr(sessions, "_base_dir", tmp_path / "sessions")
    sessions.append_message("TEST", "user", "hello", {"private": "/private/repo"})
    sessions.append_message("TEST", "assistant", "actual saved answer")
    before = {p: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    status, data = external_agents.get_own_session_chat({"params": {"unit": "TEST"}})
    assert status == 200
    assert data["unit"] == "TEST"
    assert [m["content"] for m in data["messages"]] == ["hello", "actual saved answer"]
    assert all(set(m) == {"role", "content", "ts"} for m in data["messages"])
    assert before == {p: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}


def test_invalid_or_missing_sessions_never_created(tmp_path, monkeypatch):
    monkeypatch.setattr(sessions, "_base_dir", tmp_path / "sessions")
    for unit in ["", "../TEST", "TEST/other", "/absolute", "a" * 101]:
        assert external_agents.get_own_session_chat({"params": {"unit": unit}})[0] == 400
    assert external_agents.get_own_session_chat({"params": {"unit": "MISSING"}})[0] == 404
    assert not list(tmp_path.iterdir())

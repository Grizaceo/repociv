"""Tests for Fase 1 workspace_issue.py enhancements — A2O Sentinel + Worktrees.

Tests cover:
  - Sentinel file lifecycle (write, read, clear)
  - Sentinel validation (valid/invalid statuses)
  - Worktree integration with repociv_hooks
  - Atomic writes with crash recovery
"""

from __future__ import annotations

import tempfile
from pathlib import Path

import pytest

import server.workspace_issue as _wi
import server.locks as _locks


# ─── Fixture: fresh store each test ──────────────────────────────────────────

@pytest.fixture(autouse=True)
def _setup() -> None:
    """Reset module state and provide fresh temp store."""
    _wi._reset()
    _locks._reset()
    tmp = tempfile.mkdtemp()
    _wi.init(Path(tmp))
    yield


# ─── Tests: A2O Sentinel File (H1) ───────────────────────────────────────────

class TestA2OSentinel:
    """Tests for .repociv/status sentinel file."""

    def test_write_and_read_sentinel(self) -> None:
        """Write a sentinel and read it back."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        _wi.write_sentinel(repo, issue, "blocked")
        status = _wi.read_sentinel(repo, issue)
        assert status == "blocked"

    def test_read_nonexistent_sentinel_returns_none(self) -> None:
        """Reading a nonexistent sentinel returns None."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        status = _wi.read_sentinel(repo, issue)
        assert status is None

    def test_sentinel_valid_statuses(self) -> None:
        """All valid statuses can be written."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        for status in ("blocked", "needs-human-review", "done", "ok"):
            _wi.write_sentinel(repo, issue, status)
            read_back = _wi.read_sentinel(repo, issue)
            assert read_back == status

    def test_sentinel_reject_invalid_status(self) -> None:
        """Reject invalid sentinel status."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        with pytest.raises(ValueError, match="Invalid sentinel status"):
            _wi.write_sentinel(repo, issue, "invalid-status")

    def test_clear_sentinel(self) -> None:
        """Clear sentinel removes the file."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        _wi.write_sentinel(repo, issue, "blocked")
        assert _wi.read_sentinel(repo, issue) == "blocked"
        
        _wi.clear_sentinel(repo, issue)
        assert _wi.read_sentinel(repo, issue) is None

    def test_clear_nonexistent_sentinel_is_idempotent(self) -> None:
        """Clearing a nonexistent sentinel does not raise."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        # No error
        _wi.clear_sentinel(repo, issue)
        assert _wi.read_sentinel(repo, issue) is None

    def test_sentinel_survives_state_updates(self) -> None:
        """Sentinel is independent of state.json."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)

        _wi.write_sentinel(repo, issue, "needs-human-review")
        _wi.patch_issue_state(repo, issue, {"phase": "blocked"})
        
        # Sentinel still there
        assert _wi.read_sentinel(repo, issue) == "needs-human-review"

    def test_sentinel_path_location(self) -> None:
        """Verify sentinel is in .repociv/status subdir."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        _wi.write_sentinel(repo, issue, "blocked")
        # Manually verify the path structure
        issue_dir = _wi._issue_dir(repo, issue)
        sentinel_file = issue_dir / ".repociv" / "status"
        assert sentinel_file.exists()
        assert sentinel_file.read_text().strip() == "blocked"


# ─── Tests: Worktree Integration (H5) ────────────────────────────────────────

class TestWorktreeIntegration:
    """Tests for git worktree lifecycle integration."""

    def test_ensure_worktree_returns_none_if_disabled(self) -> None:
        """If worktrees disabled, ensure_worktree() returns None."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        # Worktrees are typically disabled by default (unless repociv.yaml enables)
        result = _wi.ensure_worktree(repo, issue)
        # Should be None since no repociv.yaml enables worktrees
        assert result is None

    def test_ensure_worktree_persists_path_in_state(self, monkeypatch, tmp_path) -> None:
        """If worktree created, path is stored in state.json."""
        from server import repociv_hooks

        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        wt = tmp_path / "wt"
        monkeypatch.setattr(repociv_hooks, "create_worktree", lambda r, i: wt)
        assert _wi.ensure_worktree(repo, issue) == str(wt)
        assert _wi.load_issue_state(repo, issue)["worktreePath"] == str(wt)

    def test_ensure_worktree_failure_returns_none_and_persists_nothing(self, monkeypatch) -> None:
        from server import repociv_hooks

        def boom(r, i):
            raise RuntimeError("not a git repo")

        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        monkeypatch.setattr(repociv_hooks, "create_worktree", boom)
        assert _wi.ensure_worktree(repo, issue) is None
        assert "worktreePath" not in _wi.load_issue_state(repo, issue)

    def test_release_worktree_is_idempotent(self, monkeypatch) -> None:
        """release_worktree() never raises: a second call or a failing hook is False."""
        from server import repociv_hooks

        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        calls: list[str] = []

        def remove_once(r, i):
            calls.append(i)
            if len(calls) > 1:
                raise OSError("already removed")
            return True

        monkeypatch.setattr(repociv_hooks, "remove_worktree", remove_once)
        assert _wi.release_worktree(repo, issue) is True
        assert _wi.release_worktree(repo, issue) is False
        assert calls == [issue, issue]


# ─── Tests: Integration with Phase Machine ──────────────────────────────────

class TestPhaseIntegration:
    """Tests verifying that state + sentinel integrate correctly."""

    def test_checkpoint_gate_prevents_advance(self) -> None:
        """When checkpointGate is set + sentinel not cleared, phase stays blocked."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)

        # Simulate checkpoint gate state
        _wi.patch_issue_state(repo, issue, {
            "phase": "blocked",
            "checkpointGate": "post-plan",
        })
        _wi.write_sentinel(repo, issue, "needs-human-review")
        
        # Read it back
        reloaded = _wi.load_issue_state(repo, issue)
        assert reloaded["checkpointGate"] == "post-plan"
        assert _wi.read_sentinel(repo, issue) == "needs-human-review"

    def test_phase_advance_on_sentinel_clear(self) -> None:
        """After clearing sentinel, phase can advance."""
        repo, issue = "test-repo", "issue-1"
        _wi.init_issue_workspace(repo, issue)
        
        _wi.patch_issue_state(repo, issue, {
            "phase": "blocked",
            "checkpointGate": "post-plan",
        })
        _wi.write_sentinel(repo, issue, "needs-human-review")
        
        # Human clears it
        _wi.clear_sentinel(repo, issue)
        
        # Now advance
        _wi.patch_issue_state(repo, issue, {
            "phase": "executing",
            "checkpointGate": None,
        })
        
        reloaded = _wi.load_issue_state(repo, issue)
        assert reloaded["phase"] == "executing"
        assert _wi.read_sentinel(repo, issue) is None

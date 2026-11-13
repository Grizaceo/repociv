"""Tests for server/token_ledger.py (Fase 0)."""
from __future__ import annotations

import json
import threading
from pathlib import Path

import pytest

from server.token_ledger import TokenLedger


@pytest.fixture()
def ledger(tmp_path: Path) -> TokenLedger:
    """Fresh ledger backed by a temp directory."""
    return TokenLedger(state_dir=tmp_path)


# ── Basic accumulation ────────────────────────────────────────────────────────

def test_initial_state_is_zero(ledger: TokenLedger) -> None:
    s = ledger.get_summary()
    assert s["total_prompt_tokens"] == 0
    assert s["total_completion_tokens"] == 0
    assert s["total_tokens"] == 0
    assert s["total_cost_estimate"] == 0.0


def test_log_usage_accumulates(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 100, 50)
    s = ledger.get_summary()
    assert s["total_prompt_tokens"] == 100
    assert s["total_completion_tokens"] == 50
    assert s["total_tokens"] == 150


def test_log_usage_multiple_calls(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 200, 100)
    ledger.log_usage("claude-sonnet", 300, 150)
    s = ledger.get_summary()
    assert s["total_prompt_tokens"] == 500
    assert s["total_completion_tokens"] == 250
    assert s["total_tokens"] == 750


def test_cost_estimate_claude_sonnet(ledger: TokenLedger) -> None:
    # 1000 prompt tokens @ $0.003/1k + 1000 completion @ $0.015/1k = $0.018
    ledger.log_usage("claude-sonnet-4-5", 1000, 1000)
    s = ledger.get_summary()
    assert abs(s["total_cost_estimate"] - 0.018) < 1e-6


def test_cost_estimate_claude_haiku(ledger: TokenLedger) -> None:
    # 1000 prompt @ $0.00025/1k + 1000 completion @ $0.00125/1k = $0.0015
    ledger.log_usage("claude-haiku-3-5", 1000, 1000)
    s = ledger.get_summary()
    assert abs(s["total_cost_estimate"] - 0.0015) < 1e-6


def test_unknown_model_zero_cost(ledger: TokenLedger) -> None:
    ledger.log_usage("some-unknown-model-x", 500, 500)
    s = ledger.get_summary()
    assert s["total_cost_estimate"] == 0.0
    assert s["total_tokens"] == 1000


# ── Budget checks ──────────────────────────────────────────────────────────────

def test_check_budget_violation_below_limit(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 100, 50)
    assert ledger.check_budget_violation(500) is False


def test_check_budget_violation_at_limit(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 100, 50)  # total = 150
    assert ledger.check_budget_violation(150) is True


def test_check_budget_violation_above_limit(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 400, 200)  # total = 600
    assert ledger.check_budget_violation(500) is True


def test_get_budget_used_pct_zero_tokens(ledger: TokenLedger) -> None:
    pct = ledger.get_budget_used_pct(10_000)
    assert pct == 0.0


def test_get_budget_used_pct_half(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 5_000, 0)
    pct = ledger.get_budget_used_pct(10_000)
    assert abs(pct - 50.0) < 0.01


def test_get_budget_used_pct_over_100_clamped(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 20_000, 0)
    pct = ledger.get_budget_used_pct(10_000)
    assert pct == 100.0


def test_get_budget_used_pct_zero_limit(ledger: TokenLedger) -> None:
    assert ledger.get_budget_used_pct(0) == 100.0


# ── Persistence ────────────────────────────────────────────────────────────────

def test_persists_to_disk(tmp_path: Path) -> None:
    l1 = TokenLedger(state_dir=tmp_path)
    l1.log_usage("claude-sonnet", 300, 100)

    l2 = TokenLedger(state_dir=tmp_path)  # new instance, same dir
    s = l2.get_summary()
    assert s["total_prompt_tokens"] == 300
    assert s["total_completion_tokens"] == 100


def test_persisted_file_is_valid_json(tmp_path: Path) -> None:
    ledger = TokenLedger(state_dir=tmp_path)
    ledger.log_usage("claude-haiku", 50, 25)
    data = json.loads((tmp_path / "token_usage.json").read_text())
    assert "total_prompt_tokens" in data
    assert "total_completion_tokens" in data
    assert "total_cost_estimate" in data


# ── Reset ──────────────────────────────────────────────────────────────────────

def test_reset_clears_accumulators(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 100, 50)
    ledger.reset()
    s = ledger.get_summary()
    assert s["total_tokens"] == 0
    assert s["total_cost_estimate"] == 0.0


def test_reset_deletes_file(tmp_path: Path) -> None:
    ledger = TokenLedger(state_dir=tmp_path)
    ledger.log_usage("claude-haiku", 100, 50)
    assert (tmp_path / "token_usage.json").exists()
    ledger.reset()
    assert not (tmp_path / "token_usage.json").exists()


# ── Thread safety ──────────────────────────────────────────────────────────────

def test_concurrent_log_usage_is_thread_safe(tmp_path: Path) -> None:
    ledger = TokenLedger(state_dir=tmp_path)
    threads = [
        threading.Thread(target=ledger.log_usage, args=("claude-haiku", 10, 5))
        for _ in range(50)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    s = ledger.get_summary()
    assert s["total_prompt_tokens"] == 500
    assert s["total_completion_tokens"] == 250


# ── Per-agent tracking (XCOM fatigue source) ─────────────────────────────────

def test_log_usage_tracks_per_agent(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 100, 50, agent="WORKER")
    ledger.log_usage("claude-sonnet", 200, 100, agent="WORKER")
    ledger.log_usage("claude-haiku", 10, 5, agent="SCOUT")

    w = ledger.get_agent_usage("WORKER")
    assert w["prompt"] == 300
    assert w["completion"] == 150
    assert w["total"] == 450
    assert w["lastAt"] > 0

    s = ledger.get_agent_usage("SCOUT")
    assert s["total"] == 15

    # Unknown agent: zeros, never worked.
    assert ledger.get_agent_usage("nobody") == {"prompt": 0, "completion": 0, "total": 0, "lastAt": 0.0}


def test_agent_usage_persists_across_instances(tmp_path: Path) -> None:
    l1 = TokenLedger(state_dir=tmp_path)
    l1.log_usage("claude-haiku", 100, 50, agent="WORKER")

    l2 = TokenLedger(state_dir=tmp_path)
    assert l2.get_agent_usage("WORKER")["total"] == 150


def test_agent_fatigue_fresh_for_unknown_agent(ledger: TokenLedger) -> None:
    assert ledger.get_agent_fatigue("nobody") == 100


def test_agent_fatigue_drops_with_tokens(ledger: TokenLedger) -> None:
    # 100k tokens consumed recently against a 200k max → 50% fatigue.
    ledger.log_usage("claude-haiku", 100_000, 0, agent="WORKER")
    fatigue = ledger.get_agent_fatigue("WORKER", window_s=3600.0, max_tokens=200_000)
    assert fatigue == 50


def test_agent_fatigue_recovers_after_window(ledger: TokenLedger, monkeypatch) -> None:
    import time as _time

    ledger.log_usage("claude-haiku", 100_000, 0, agent="WORKER")
    # Simulate the agent resting: advance the clock past the window.
    real_time = _time.time
    monkeypatch.setattr(_time, "time", lambda: real_time() + 7200.0)
    assert ledger.get_agent_fatigue("WORKER", window_s=3600.0, max_tokens=200_000) == 100


def test_agent_fatigue_manual_override_wins(ledger: TokenLedger) -> None:
    # A heavy consumer still reports fresh if the manual fatigue state says so —
    # the bridge provider prefers explicit values over token-derived ones.
    ledger.log_usage("claude-haiku", 100_000, 0, agent="WORKER")
    assert ledger.get_agent_fatigue("WORKER", window_s=3600.0, max_tokens=200_000) < 100




def test_fatigue_ignores_lifetime_total_and_counts_only_the_window(tmp_path: Path) -> None:
    """Regression (2026-10-18): fatigue used lifetime_total × recency, so an
    agent past ~200k lifetime tokens was exhausted after any small call."""
    import json
    import time as _time

    (tmp_path / "token_usage.json").write_text(json.dumps({
        "total_prompt_tokens": 2_000_000, "total_completion_tokens": 0,
        "total_cost_estimate": 0.0,
        "per_agent": {"MAIN": {"prompt": 2_000_000, "completion": 0, "lastAt": _time.time()}},
    }), encoding="utf-8")
    ledger = TokenLedger(state_dir=tmp_path)
    assert ledger.get_agent_fatigue("MAIN", window_s=3600.0, max_tokens=200_000) == 100
    ledger.log_usage("claude-haiku", 2_000, 0, agent="MAIN")
    assert ledger.get_agent_fatigue("MAIN", window_s=3600.0, max_tokens=200_000) == 99
    assert ledger.get_agent_usage("MAIN")["total"] == 2_002_000  # lifetime stats kept


def test_fatigue_samples_survive_a_restart(tmp_path: Path) -> None:
    TokenLedger(state_dir=tmp_path).log_usage("claude-haiku", 100_000, 0, agent="WORKER")
    reloaded = TokenLedger(state_dir=tmp_path)
    assert reloaded.get_agent_fatigue("WORKER", window_s=3600.0, max_tokens=200_000) == 50


# ── Per-city tracking (producción ≈ tokens) ────────────────────────────────────

def test_log_usage_tracks_per_city(ledger: TokenLedger) -> None:
    ledger.log_usage("claude-haiku", 100, 50, agent="u1", city="repociv")
    ledger.log_usage("claude-sonnet", 200, 100, agent="u2", city="repociv")
    ledger.log_usage("claude-haiku", 10, 5, agent="u3")  # sin ciudad
    ledger.log_usage("claude-haiku", 7, 3, city="/abs/path-city")

    w = ledger.get_city_usage("repociv")
    assert w["prompt"] == 300
    assert w["completion"] == 150
    assert w["total"] == 450
    assert w["lastAt"] > 0
    assert ledger.get_city_usage("/abs/path-city")["total"] == 10

    # Ciudad desconocida: ceros, nunca produjo.
    assert ledger.get_city_usage("nunca") == {"prompt": 0, "completion": 0, "total": 0, "lastAt": 0.0}


def test_city_usage_persists_across_instances(tmp_path: Path) -> None:
    l1 = TokenLedger(state_dir=tmp_path)
    l1.log_usage("claude-haiku", 100, 50, agent="u", city="repociv")

    l2 = TokenLedger(state_dir=tmp_path)
    assert l2.get_city_usage("repociv")["total"] == 150


def test_scan_repos_emits_city_tokens(tmp_path: Path, monkeypatch) -> None:
    """El scan de onboarding emite tokens por repo sumando ambas formas de
    city_id (nombre y path) — la UI convierte a kTokens para producción."""
    from server import token_ledger as _tl
    from server.routes import onboarding as _onb

    repo_dir = tmp_path / "repociv"
    repo_dir.mkdir()
    (repo_dir / "x.py").write_text("print(1)\n")

    ledger = TokenLedger(state_dir=tmp_path / "state")
    ledger.log_usage("m", 1000, 500, city="repociv")          # city_id forma nombre
    ledger.log_usage("m", 700, 300, city=str(repo_dir))     # city_id forma path
    monkeypatch.setattr(_tl, "_singleton", ledger)

    repos = _onb._scan_repos_in_root(str(tmp_path))
    entry = next(r for r in repos if r["name"] == "repociv")
    assert entry["tokens"] == 2500  # 1500 (nombre) + 1000 (path)

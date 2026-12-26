"""RepoCiv — Model Router (Fase 2).

Dynamic model routing with FrugalGPT cascade and signal extraction.

Public API (Fase 2):
  route_model(agent_type, task_type, context) -> {
    "model": str,              — Starting model for this dispatch
    "cascade": bool,           — If True, use fallback chain on failure
    "fallback_chain": list,    — [haiku, sonnet, opus] in escalation order
    "enforced": bool,          — True if model is forced; False if recommended
    "reason": str,             — Human-readable routing rationale
    "tier": str,               — "ECONOMICO", "EQUILIBRIO", or "PREMIUM"
  }

Cascade logic (FrugalGPT pattern):
  1. Extract signals from mission_text (keywords, urgency, complexity, etc.)
  2. Check budget pressure
  3. Recommend starting tier → convert to model + cascade chain
  4. If first model fails, retry with next in chain (with configurable backoff)

Integration points:
  - SignalExtractor: keyword-based signal analysis
  - TokenLedger: budget pressure (tokens used % of limit)
"""
from __future__ import annotations

import logging
from typing import Any

from . import signal_extractor as _se
from . import token_ledger as _tl

logger = logging.getLogger(__name__)

# ─── Base agent→tier affinity (overridable by signals) ──────────────────────
#
# Only built-in shipped agents are listed here. Personal profiles (configured
# via the user's first unit / onboarding harness selection) fall through to
# the task_type default below.

_BASE_TIERS: dict[str, str] = {
    "HERMES":     "PREMIUM",
    "WORKER":     "EQUILIBRIO",
    "SCOUT":      "ECONOMICO",
    "PRAETORIAN": "PREMIUM",
    "OPENCLAW":   "EQUILIBRIO",
}

_BASE_ENFORCED: dict[str, bool] = {
    "HERMES":     False,
    "WORKER":     True,
    "SCOUT":      True,
    "PRAETORIAN": False,
    "OPENCLAW":   False,
}

_DEFAULT_BASE_TIER = "EQUILIBRIO"
_DEFAULT_ENFORCED = True

_TASK_TIER: dict[str, str] = {
    "orchestrate": "PREMIUM",
    "edit": "EQUILIBRIO",
    "read": "ECONOMICO",
}


def route_model(
    agent_type: str,
    task_type: str,
    context: dict[str, Any] | None = None,
    override_tier: str | None = None,
) -> dict[str, Any]:
    """Route to an optimal model using FrugalGPT cascade logic.

    Args:
        agent_type:    e.g. "HERMES", "WORKER", "SCOUT", "OPENCLAW", "CLAUDE", "CODEX", "CURSOR", or a personal unit type from the user's first unit
        task_type:     e.g. "orchestrate", "edit", "read"
        context:       Optional dict with:
          - "mission_text": str, for signal extraction
          - "budget_limit": int, for budget-based routing
        override_tier: Optional tier override for testing ("ECONOMICO", "EQUILIBRIO", "PREMIUM")

    Returns:
        {
          "model": str,                  — Starting Claude model
          "cascade": bool,               — Whether to use fallback chain
          "fallback_chain": list[str],   — Models in escalation order
          "enforced": bool,              — Whether model is forced
          "reason": str,                 — Routing rationale
          "tier": str,                   — Selected tier
        }
    """
    context = context or {}
    agent_upper = agent_type.upper() if agent_type else ""
    mission_text = context.get("mission_text", "")

    # ─── Step 1: Extract signals from mission text ────────────────────────────
    extractor = _se.SignalExtractor()
    signals = extractor.extract(mission_text)

    # ─── Step 2: Check budget pressure ────────────────────────────────────────
    budget_pct = _tl.get_instance().get_budget_used_pct(context.get("budget_limit", 1_000_000))

    # ─── Step 3: Get base tier from agent affinity ────────────────────────────
    if override_tier:
        base_tier = override_tier
    else:
        if agent_upper in _BASE_TIERS:
            base_tier = _BASE_TIERS[agent_upper]
        else:
            # Unknown agent: use task_type as tier signal
            base_tier = _TASK_TIER.get(task_type, _DEFAULT_BASE_TIER)

    # ─── Step 4: Apply signal-driven adjustments ─────────────────────────────
    if not override_tier:  # Only adjust if not overridden
        adjusted_tier = extractor.recommend_tier(signals, budget_pct)
        # Only override base_tier if actual signals drove the tier change.
        # "No signals" case returns "EQUILIBRIO" by default; we only escalate
        # if the mission had active signals (urgency, complexity, quality, cost).
        has_active_signals = (
            signals.urgency > 0
            or signals.complexity > 0
            or signals.is_quality_critical
            or signals.is_cost_critical
            or signals.is_debug_task
            or signals.is_creative_task
        )
        # Budget pressure (>80%) always wins even without textual signals
        is_budget_forced = budget_pct > 80.0
        if has_active_signals or is_budget_forced:
            tier_order = ["ECONOMICO", "EQUILIBRIO", "PREMIUM"]
            if tier_order.index(adjusted_tier) > tier_order.index(base_tier):
                base_tier = adjusted_tier

    # ─── Step 5: Build routing response ───────────────────────────────────────
    model = _se.tier_to_model(base_tier)
    cascade_chain = _se.tier_to_cascade_chain(base_tier)
    enforced = _BASE_ENFORCED.get(agent_upper, _DEFAULT_ENFORCED)

    reason_parts = [
        f"agent={agent_upper}",
        f"task={task_type}",
        f"tier={base_tier}",
        f"budget_pct={budget_pct:.1f}%",
    ]
    if signals.is_quality_critical:
        reason_parts.append("quality_critical")
    if signals.is_cost_critical:
        reason_parts.append("cost_critical")
    if signals.complexity > 0.7:
        reason_parts.append(f"high_complexity={signals.complexity:.1f}")
    if not enforced:
        reason_parts.append("recommended")

    return {
        "model": model,
        "cascade": True,  # FrugalGPT always enables cascade
        "fallback_chain": cascade_chain,
        "enforced": enforced,
        "reason": " | ".join(reason_parts),
        "tier": base_tier,
    }

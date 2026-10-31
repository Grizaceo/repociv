"""RepoCiv — Token Usage Ledger (Fase 0).

Thread-safe accumulator for prompt/completion tokens and cost estimates.
Persisted as a compact JSON file so totals survive bridge restarts.

Design choices (vs ART original):
  - Model cost table uses Claude-family pricing (RepoCiv's actual models).
  - No external YAML dependency — costs are hardcoded with override via env vars.
  - ``get_budget_used_pct(limit)`` added for FrugalGPT router (Fase 2).
  - ``reset()`` available for tests; not called in production.

Storage: ``~/.repociv/token_usage.json``
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any
try:
    from .atomic_io import atomic_write_json
except ImportError:  # imported as a top-level module (server/ on sys.path)
    from atomic_io import atomic_write_json  # type: ignore[no-redef]
try:
    from .state_paths import repociv_home
except ImportError:  # imported as a top-level module (server/ on sys.path)
    from state_paths import repociv_home  # type: ignore[no-redef]

logger = logging.getLogger(__name__)

# ── Model costs (USD per 1 000 tokens) ───────────────────────────────────────
# Source: Anthropic pricing as of 2026-05.
# Keys are lowercase substrings matched against the model name passed to
# log_usage(). First match wins.
_DEFAULT_COSTS: dict[str, dict[str, float]] = {
    "claude-opus":   {"prompt": 0.015,   "completion": 0.075},
    "claude-sonnet": {"prompt": 0.003,   "completion": 0.015},
    "claude-haiku":  {"prompt": 0.00025, "completion": 0.00125},
    # Gemini / GPT stubs for future adapters
    "gemini-pro":    {"prompt": 0.00125, "completion": 0.005},
    "gpt-4o":        {"prompt": 0.005,   "completion": 0.015},
    "gpt-4o-mini":   {"prompt": 0.00015, "completion": 0.0006},
}

_DEFAULT_STATE_DIR = repociv_home()

# Fatigue samples kept per agent: enough for any reasonable window, bounded so
# the ledger file cannot grow without limit.
_RECENT_HORIZON_S = 6 * 3600.0
_RECENT_MAX_SAMPLES = 500


def _clean_recent(raw: Any, now: float) -> list[list[float]]:
    out: list[list[float]] = []
    if isinstance(raw, list):
        for item in raw:
            if (isinstance(item, list) and len(item) == 2
                    and all(isinstance(v, (int, float)) for v in item)
                    and now - item[0] < _RECENT_HORIZON_S and item[1] >= 0):
                out.append([float(item[0]), float(item[1])])
    return out[-_RECENT_MAX_SAMPLES:]


class TokenLedger:
    """Accumulates token usage and cost across the lifetime of the bridge.

    Usage::

        ledger = TokenLedger()
        ledger.log_usage("claude-sonnet-4-5", prompt_tokens=1200, completion_tokens=450)
        summary = ledger.get_summary()
        if ledger.check_budget_violation(500_000):
            ...  # hard stop
        pct = ledger.get_budget_used_pct(100_000)  # 0.0 – 100.0
    """

    def __init__(
        self,
        state_dir: Path | str | None = None,
        model_costs: dict[str, dict[str, float]] | None = None,
    ) -> None:
        self._state_dir = Path(state_dir or os.environ.get(
            "REPOCIV_STATE_DIR", str(_DEFAULT_STATE_DIR)
        ))
        self._log_file = self._state_dir / "token_usage.json"
        self._lock = threading.Lock()
        self._model_costs = model_costs or _DEFAULT_COSTS

        # Accumulators
        self._prompt_tokens: int = 0
        self._completion_tokens: int = 0
        self._cost_estimate: float = 0.0

        # Per-agent usage (agent id → {prompt, completion, lastAt, recent}) —
        # feeds the XCOM fatigue provider: tokens consumed = work done, idle
        # time = rest. ``recent`` holds [timestamp, tokens] samples so fatigue
        # measures the window, not the agent's lifetime total.
        self._agent_tokens: dict[str, dict[str, Any]] = {}

        # Per-city usage (city id → {prompt, completion, lastAt}) — feeds the
        # city "production" yield on the map. Lifetime totals only; the key is
        # whatever city_id the runner got (name- or path-form).
        self._city_tokens: dict[str, dict[str, Any]] = {}

        self._state_dir.mkdir(parents=True, exist_ok=True)
        self._load()

    # ── Persistence ───────────────────────────────────────────────────────────

    def _load(self) -> None:
        if not self._log_file.exists():
            return
        try:
            data: dict[str, Any] = json.loads(self._log_file.read_text(encoding="utf-8"))
        except Exception:
            logger.warning("TokenLedger: could not read %s — starting fresh", self._log_file)
            return
        self._prompt_tokens = int(data.get("total_prompt_tokens", 0))
        self._completion_tokens = int(data.get("total_completion_tokens", 0))
        self._cost_estimate = float(data.get("total_cost_estimate", 0.0))
        raw_agents = data.get("per_agent", {})
        if isinstance(raw_agents, dict):
            now = time.time()
            self._agent_tokens = {
                str(agent): {
                    "prompt": int(entry.get("prompt", 0)),
                    "completion": int(entry.get("completion", 0)),
                    "lastAt": float(entry.get("lastAt", 0.0)),
                    "recent": _clean_recent(entry.get("recent"), now),
                }
                for agent, entry in raw_agents.items()
                if isinstance(entry, dict)
            }
        raw_cities = data.get("per_city", {})
        if isinstance(raw_cities, dict):
            self._city_tokens = {
                str(city): {
                    "prompt": int(entry.get("prompt", 0)),
                    "completion": int(entry.get("completion", 0)),
                    "lastAt": float(entry.get("lastAt", 0.0)),
                }
                for city, entry in raw_cities.items()
                if isinstance(entry, dict)
            }

    def _save(self) -> None:
        """Must be called with self._lock held."""
        try:
            atomic_write_json(self._log_file, {
                "total_prompt_tokens": self._prompt_tokens,
                "total_completion_tokens": self._completion_tokens,
                "total_cost_estimate": round(self._cost_estimate, 8),
                "per_agent": self._agent_tokens,
                "per_city": self._city_tokens,
            }, indent=2)
        except Exception:
            logger.warning("TokenLedger: failed to persist to %s", self._log_file)

    # ── Cost resolution ───────────────────────────────────────────────────────

    def _resolve_costs(self, model: str) -> tuple[float, float]:
        """Return (cost_per_1k_prompt, cost_per_1k_completion) for *model*."""
        model_lower = model.lower()
        for key, costs in self._model_costs.items():
            if key in model_lower:
                return costs["prompt"], costs["completion"]
        return 0.0, 0.0

    # ── Public API ────────────────────────────────────────────────────────────

    def log_usage(
        self,
        model: str,
        prompt_tokens: int,
        completion_tokens: int,
        agent: str = "",
        city: str = "",
    ) -> None:
        """Record token usage for a single agent call.

        Thread-safe. Persists to disk after every call.

        Args:
            model:             Model name (e.g. ``"claude-sonnet-4-5"``).
            prompt_tokens:     Input token count.
            completion_tokens: Output token count.
            agent:             Agent/unit id that consumed the tokens (e.g.
                               ``"WORKER"``). Empty string keeps the legacy
                               global-only behavior.
            city:              City/repo id the mission targeted (the runner's
                               ``city_id``, name- or path-form). Empty string
                               keeps agent/global-only attribution.
        """
        prompt_tokens = max(0, int(prompt_tokens))
        completion_tokens = max(0, int(completion_tokens))
        cost_p, cost_c = self._resolve_costs(model)
        cost = (prompt_tokens / 1_000.0) * cost_p + (completion_tokens / 1_000.0) * cost_c

        with self._lock:
            self._prompt_tokens += prompt_tokens
            self._completion_tokens += completion_tokens
            self._cost_estimate += cost
            if agent or city:
                now = time.time()
                if agent:
                    entry = self._agent_tokens.setdefault(
                        agent, {"prompt": 0, "completion": 0, "lastAt": 0.0, "recent": []},
                    )
                    entry["prompt"] += prompt_tokens
                    entry["completion"] += completion_tokens
                    entry["lastAt"] = now
                    entry["recent"] = _clean_recent(
                        [*entry.get("recent", []), [now, prompt_tokens + completion_tokens]], now,
                    )
                if city:
                    centry = self._city_tokens.setdefault(
                        city, {"prompt": 0, "completion": 0, "lastAt": 0.0},
                    )
                    centry["prompt"] += prompt_tokens
                    centry["completion"] += completion_tokens
                    centry["lastAt"] = now
            self._save()

        logger.debug(
            "TokenLedger: %s +%d/%d tokens  est $%.5f",
            model, prompt_tokens, completion_tokens, cost,
        )

    def get_agent_usage(self, agent: str) -> dict[str, Any]:
        """Return per-agent token usage: {prompt, completion, total, lastAt}.

        Unknown agents return zeros with ``lastAt=0`` (never worked).
        """
        with self._lock:
            entry = self._agent_tokens.get(agent)
            if not entry:
                return {"prompt": 0, "completion": 0, "total": 0, "lastAt": 0.0}
            return {
                "prompt": entry["prompt"],
                "completion": entry["completion"],
                "total": entry["prompt"] + entry["completion"],
                "lastAt": entry["lastAt"],
            }

    def get_city_usage(self, city: str) -> dict[str, Any]:
        """Return per-city token usage: {prompt, completion, total, lastAt}.

        Unknown cities return zeros with ``lastAt=0`` (never produced).
        """
        with self._lock:
            entry = self._city_tokens.get(city)
            if not entry:
                return {"prompt": 0, "completion": 0, "total": 0, "lastAt": 0.0}
            return {
                "prompt": entry["prompt"],
                "completion": entry["completion"],
                "total": entry["prompt"] + entry["completion"],
                "lastAt": entry["lastAt"],
            }

    def get_agent_fatigue(self, agent: str, window_s: float = 3600.0, max_tokens: int = 200_000) -> int:
        """XCOM-style fatigue (0–100) from token consumption.

        Fatigue = tokens consumed by *agent* in the last ``window_s``, mapped
        linearly onto 0–100 against ``max_tokens``. Each sample decays
        linearly with its age, so an agent that stops working recovers.
        Returns 100 (fresh) for unknown agents.

        Before 2026-10-18 this multiplied the agent's *lifetime* total by the
        recency of its last call: past ~200k lifetime tokens, any call left
        the agent fully exhausted for an hour regardless of actual load.
        """
        if max_tokens <= 0 or window_s <= 0:
            return 100
        now = time.time()
        with self._lock:
            samples = list((self._agent_tokens.get(agent) or {}).get("recent", []))
        consumed = sum(
            tokens * (1.0 - (now - ts) / window_s)
            for ts, tokens in samples
            if 0 <= now - ts < window_s
        )
        fatigue = max(0, min(100, int(100 - (consumed / max_tokens) * 100)))
        return fatigue

    def get_summary(self) -> dict[str, Any]:
        """Return a snapshot of accumulated totals (thread-safe)."""
        with self._lock:
            return {
                "total_prompt_tokens":     self._prompt_tokens,
                "total_completion_tokens": self._completion_tokens,
                "total_tokens":            self._prompt_tokens + self._completion_tokens,
                "total_cost_estimate":     round(self._cost_estimate, 6),
            }

    def check_budget_violation(self, limit: int) -> bool:
        """Return True if total tokens >= *limit*.

        Args:
            limit: Maximum allowed cumulative token count (prompt + completion).
        """
        with self._lock:
            return (self._prompt_tokens + self._completion_tokens) >= limit

    def get_budget_used_pct(self, limit: int) -> float:
        """Return percentage of *limit* consumed (0.0 – 100.0).

        Used by FrugalGPT router (Fase 2) to decide whether to force FLUIDO tier.
        Returns 100.0 if limit is 0 to avoid division by zero.
        """
        if limit <= 0:
            return 100.0
        with self._lock:
            total = self._prompt_tokens + self._completion_tokens
        return min(100.0, (total / limit) * 100.0)

    def reset(self) -> None:
        """Reset all counters to zero and delete the persisted file.

        Only for use in tests. Not called in production.
        """
        with self._lock:
            self._prompt_tokens = 0
            self._completion_tokens = 0
            self._cost_estimate = 0.0
            self._agent_tokens = {}
            self._city_tokens = {}
            if self._log_file.exists():
                self._log_file.unlink()


# ── Module-level singleton ────────────────────────────────────────────────────
# Lazily initialised on first import so tests can construct their own instances.

_singleton: TokenLedger | None = None
_singleton_lock = threading.Lock()


def get_ledger() -> TokenLedger:
    """Return the module-level singleton TokenLedger."""
    global _singleton
    if _singleton is None:
        with _singleton_lock:
            if _singleton is None:
                _singleton = TokenLedger()
    return _singleton


def get_instance() -> TokenLedger:
    """Compatibility alias for Fase 2 router/scheduler integrations."""
    return get_ledger()

import type { GameState } from '../game.ts';

// ─── First-unit slot ──────────────────────────────────────────────────────────
// "MAIN" is the user's first unit — the slot configured during onboarding
// (harness selection). It exists at boot in place of the historical hardcoded
// "DAVI" spawn. Its capabilities and runtime identity are wired up by PR 2's
// onboarding step; until then it spawns as a generic hero and the bridge
// routes commands through the harness the user picked.
export const DEFAULT_USER_UNIT_ID = 'MAIN';
export const DEFAULT_USER_UNIT_NAME = 'Main';

export function getFirstUserUnit(state: GameState) {
  return (
    state.getUnit(DEFAULT_USER_UNIT_ID) ??
    state.getAllUnits().find((u) => u.id === DEFAULT_USER_UNIT_ID) ??
    state.getAllUnits()[0]
  );
}

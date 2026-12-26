// ─── Hero bar roster — single source of truth ────────────────────────────────
// The bar draws these units, the number badges label these units, and the 1–9 /
// Tab / Space hotkeys select from these units. Keeping two different lists is
// exactly how the badge on chip 3 ends up selecting a different agent than
// pressing "3" does: renderHeroBar filtered out ephemeral detachments while the
// hotkey handler indexed the unfiltered world, so one detached subagent shifted
// every number by one.
import type { GameState } from '../game.ts';
import type { Unit } from '../types.ts';

/** Every unit the hero bar represents. Ephemeral subagent detachments are drawn
 *  on the map and in the orden de batalla, never as their own hero chip. */
export function heroBarRoster(state: GameState): Unit[] {
  return state.getAllUnits().filter((u) => !u.ephemeral);
}

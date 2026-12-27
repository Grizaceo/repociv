// ─── Spawn rail — click counterpart of the Ctrl+letter session spawns ────────
// A vertical rail pinned to the left-center of the HUD. Every button opens the
// same intentional-session wizard as its keyboard chord (Ctrl+Q hermes,
// Ctrl+C claude, Ctrl+X codex, R cursor, Ctrl+Shift+W openclaw); opencode and
// devin have no chord yet, so their buttons are the only way to reach them
// from the rail.
//
// The roster is HARNESS_META, the same source the wizard and the unit panel
// use, so a new harness shows up here without touching this module.
//
// Labels are rendered with textContent (never innerHTML): they come from a
// record that may grow from remote profile data.

import { HARNESS_META, VALID_HARNESSES, type HarnessId } from '../agentProfile.ts';
import { openNewAgentSession } from './agentsPanel.ts';

export interface SpawnRailItem {
  harness: HarnessId;
  label: string;
  emoji: string;
  /** Chord that opens the same wizard; null when the harness has no shortcut. */
  hotkey: string | null;
}

/** Chords mirror src/ui/hudWiring/hotkeys.ts (quickHarness map). */
const RAIL_HOTKEYS: Partial<Record<HarnessId, string>> = {
  hermes: 'Ctrl+Q',
  claude: 'Ctrl+C',
  codex: 'Ctrl+X',
  cursor: 'R',
  openclaw: 'Ctrl+Shift+W',
};

export const SPAWN_RAIL_ID = 'spawn-rail';

/** The rail's roster: every valid harness, in the registry's order. */
export function spawnRailItems(): SpawnRailItem[] {
  return VALID_HARNESSES.map((harness) => ({
    harness,
    label: HARNESS_META[harness].label,
    emoji: HARNESS_META[harness].emoji,
    hotkey: RAIL_HOTKEYS[harness] ?? null,
  }));
}

/** Accessible label/tooltip for one rail button. */
export function spawnRailTitle(item: SpawnRailItem): string {
  const base = `Nueva sesión de ${item.label}`;
  return item.hotkey ? `${base} [${item.hotkey}]` : base;
}

/**
 * Mounts the rail on <body> and returns it. Idempotent: a second call reuses
 * the node already in the document instead of stacking two rails.
 */
export function bindSpawnRail(): HTMLElement {
  const existing = document.getElementById(SPAWN_RAIL_ID);
  if (existing) return existing;

  const rail = document.createElement('nav');
  rail.id = SPAWN_RAIL_ID;
  rail.setAttribute('aria-label', 'Spawneo de agentes');

  for (const item of spawnRailItems()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'spawn-rail-btn';
    button.dataset.harness = item.harness;
    if (item.hotkey) button.dataset.hotkey = item.hotkey.toLowerCase();
    button.textContent = item.emoji;
    const title = spawnRailTitle(item);
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', () => {
      openNewAgentSession({ harness: item.harness });
    });
    rail.appendChild(button);
  }

  document.body.appendChild(rail);
  return rail;
}

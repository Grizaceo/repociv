import { describe, expect, it } from 'vitest';
import { HARNESS_META, VALID_HARNESSES } from '../agentProfile.ts';
import { SPAWN_RAIL_ID, spawnRailItems, spawnRailTitle } from './spawnRail.ts';

describe('spawn rail roster', () => {
  it('lists every valid harness once, in registry order', () => {
    const items = spawnRailItems();
    expect(items.map((item) => item.harness)).toEqual(VALID_HARNESSES);
    expect(new Set(items.map((item) => item.harness)).size).toBe(VALID_HARNESSES.length);
  });

  it('takes label and emoji from HARNESS_META', () => {
    for (const item of spawnRailItems()) {
      expect(item.label).toBe(HARNESS_META[item.harness].label);
      expect(item.emoji).toBe(HARNESS_META[item.harness].emoji);
    }
  });

  it('keeps the chords in sync with the hotkeys that spawn each harness', () => {
    const byHarness = Object.fromEntries(spawnRailItems().map((i) => [i.harness, i.hotkey]));
    expect(byHarness).toMatchObject({
      hermes: 'Ctrl+Q',
      claude: 'Ctrl+C',
      codex: 'Ctrl+X',
      cursor: 'R',
      openclaw: 'Ctrl+Shift+W',
    });
  });

  it('names the harness and its chord in the tooltip', () => {
    const [claude] = spawnRailItems().filter((item) => item.harness === 'claude');
    expect(spawnRailTitle(claude!)).toBe('Nueva sesión de Claude Code [Ctrl+C]');
    const [opencode] = spawnRailItems().filter((item) => item.harness === 'opencode');
    expect(spawnRailTitle(opencode!)).toBe('Nueva sesión de OpenCode');
  });

  it('includes Devin, whose only chord-less path is this rail', () => {
    const [devin] = spawnRailItems().filter((item) => item.harness === 'devin');
    expect(devin).toMatchObject({ label: 'Devin', hotkey: null });
    expect(spawnRailTitle(devin!)).toBe('Nueva sesión de Devin');
  });

  it('pins the DOM id the CSS and tour rely on', () => {
    expect(SPAWN_RAIL_ID).toBe('spawn-rail');
  });
});

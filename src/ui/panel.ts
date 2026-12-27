// ─── RepoCiv — Unit panel (Civ V Aesthetic) ─────────────────────────
import type { GameState } from '../game.ts';
import type { Unit, UnitState } from '../types.ts';
import { renderCapabilityBadges, clearCapabilityBadges } from './capabilityBadges.ts';
import {
  renderOrdenDeBatalla,
  hideOrdenDeBatalla,
  setOrdenHighlightCallback,
} from './ordenDeBatalla.ts';

setOrdenHighlightCallback((unitId) => {
  const ev = new CustomEvent('repociv:highlight-unit', { detail: { unitId } });
  window.dispatchEvent(ev);
});

function unitStateColor(state: UnitState): string {
  const colors: Record<UnitState, string> = {
    idle: 'var(--gold-mid, #c8a84b)',
    moving: 'var(--blue-mid, #5b9bd5)',
    working: 'var(--green-mid, #4caf50)',
    sleeping: 'var(--purple-mid, #9b5bd4)',
    building: 'var(--orange-mid, #ff9800)',
  };
  return colors[state] ?? '#888';
}

export function unitModelLabel(unit: Unit): string {
  const labels: Record<string, string> = {
    hero: 'Hermes (Principal)',
    claude: 'Claude Code',
    codex: 'Codex CLI',
    cursor: 'Cursor',
    praetorian: 'Praetorian',
    worker: 'Worker',
    scout: 'Scout',
    army: 'Ejército',
    caravan: 'Caravana',
    lexo: 'LexO-α',
    openclaw: 'OpenClaw',
    opencode: 'OpenCode',
    devin: 'Devin',
  };
  if (unit.type === 'hero' && unit.id) {
    const prefix = unit.id.split('-')[0]?.toLowerCase() ?? '';
    if (prefix && prefix !== 'main' && prefix !== 'hero' && labels[prefix]) {
      return labels[prefix];
    }
  }
  return labels[unit.type] ?? unit.type;
}

export function unitRankMedalUrl(unit: Pick<Unit, 'type'>): string {
  switch (unit.type) {
    case 'hero':
    case 'claude':
    case 'codex':
    case 'cursor':
    case 'openclaw':
      return '/assets/medals/shaded_medal1.png';
    case 'worker':
    case 'praetorian':
    case 'army':
      return '/assets/medals/shaded_medal2.png';
    case 'scout':
    case 'caravan':
    default:
      return '/assets/medals/shaded_medal3.png';
  }
}

export function showUnitPanel(unit: Unit, state?: GameState) {
  const panel = document.getElementById('unit-panel');
  if (!panel) return;
  panel.classList.remove('hidden');

  const sprite = document.getElementById('unit-sprite');
  if (sprite) {
    sprite.textContent = unit.name[0] ?? '?';
    sprite.style.background = unit.color;
    sprite.style.borderColor = 'var(--gold-mid)';
    sprite.dataset['medal'] = unitRankMedalUrl(unit);
  }

  const setText = (id: string, value: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };

  setText('unit-name', unit.name.toUpperCase());
  setText('unit-mission', unit.mission ? `"${unit.mission}"` : '"Esperando órdenes..."');
  setText('unit-moves', `${unit.movesLeft}/${unit.maxMoves} mov`);
  setText('unit-model', unitModelLabel(unit));

  const fill = document.getElementById('unit-moves-fill');
  if (fill) fill.style.width = `${(unit.movesLeft / unit.maxMoves) * 100}%`;

  const dot = document.getElementById('unit-status-dot');
  if (dot) dot.style.background = unitStateColor(unit.state);

  renderCapabilityBadges(unit);
  if (state) renderOrdenDeBatalla(state, unit);
}

export function hideUnitPanel() {
  document.getElementById('unit-panel')?.classList.add('hidden');
  clearCapabilityBadges();
  hideOrdenDeBatalla();
}

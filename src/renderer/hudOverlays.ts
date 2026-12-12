// ─── RepoCiv — Renderer HUD overlays: breadcrumb and unit hover tooltip ──────

import type { Unit, City } from '../types.ts';
import { escapeHtml } from '../ui/escapeHtml.ts';
import type { Renderer } from '../renderer.ts';

export function updateBreadcrumb(r: Renderer, unit: Unit | null, city: City | null) {
  const el = document.getElementById('selection-breadcrumb');
  if (!el) return;
  const path = el.querySelector('.bc-path')!;
  const icon = el.querySelector('.bc-icon')!;
  if (!unit && !city) {
    el.classList.remove('visible');
    return;
  }
  const parts: string[] = [];
  let iconChar = '⬡';
  if (unit) {
    iconChar =
      unit.type === 'hero' ? '⬡' : unit.type === 'worker' ? '⚒' : unit.type === 'scout' ? '◈' : '◆';
    parts.push(`<span class="bc-segment ${unit.type}">${escapeHtml(unit.name)}</span>`);
    if (unit.state) {
      parts.push(`<span class="bc-separator">·</span>`);
      parts.push(`<span class="bc-segment" style="opacity:0.7">${escapeHtml(unit.state)}</span>`);
    }
    if (unit.mission) {
      parts.push(`<span class="bc-separator">·</span>`);
      parts.push(
        `<span class="bc-segment" style="opacity:0.6">${escapeHtml(unit.mission.slice(0, 30))}</span>`,
      );
    }
    const swarm = r.state.getChildrenOfUnit(unit.id).filter((c) => c.ephemeral).length;
    if (swarm > 0) {
      parts.push(`<span class="bc-separator">·</span>`);
      parts.push(`<span class="bc-segment" style="opacity:0.75">+${swarm} det</span>`);
    }
  } else if (city) {
    iconChar = city.isCapital ? '★' : '⬡';
    parts.push(`<span class="bc-segment city">${escapeHtml(city.name)}</span>`);
    if (city.population) {
      parts.push(`<span class="bc-separator">·</span>`);
      parts.push(`<span class="bc-segment" style="opacity:0.7">pop ${city.population}</span>`);
    }
  }
  icon.textContent = iconChar;
  path.innerHTML = parts.join('');
  el.classList.add('visible');
}

export function updateUnitTooltip(r: Renderer, clientX: number, clientY: number) {
  const rect = r.canvas.getBoundingClientRect();
  const unit = r.hoveredHex
    ? r.unitAtPoint(r.hoveredHex, clientX - rect.left, clientY - rect.top)
    : null;
  if (!unit || r.isDragging) {
    if (r.unitTooltipEl) r.unitTooltipEl.style.display = 'none';
    return;
  }
  if (!r.unitTooltipEl) {
    const el = document.createElement('div');
    el.id = 'unit-tooltip';
    el.style.cssText =
      'position:fixed;z-index:9999;pointer-events:none;background:rgba(20,15,5,0.92);' +
      'border:1px solid #c8a84b;border-radius:4px;padding:6px 10px;font-family:"Cinzel",serif;' +
      'font-size:12px;color:#e8d5a0;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.6);';
    document.body.appendChild(el);
    r.unitTooltipEl = el;
  }
  const stateLabel: Record<string, string> = {
    idle: 'Idle',
    moving: 'Moving',
    working: 'Working',
    sleeping: 'Sleeping',
    building: 'Building',
  };
  const lines = [
    `<strong>${escapeHtml(unit.name)}</strong>`,
    `State: ${escapeHtml(stateLabel[unit.state] ?? unit.state)}`,
  ];
  if (unit.ephemeral && unit.parentUnitId) {
    const run = unit.subagentRunId ? r.state.subagents.get(unit.subagentRunId) : undefined;
    const kind = run?.kind ?? unit.type;
    const harness = run?.harness ?? run?.parentHarness ?? '';
    const parent = r.state.getUnit(unit.parentUnitId);
    const harnessBit = harness ? ` · ${escapeHtml(harness)}` : '';
    lines.unshift(
      `Detachment · ${escapeHtml(kind)}${harnessBit} · padre: ${escapeHtml(parent?.name ?? unit.parentUnitId)}`,
    );
  }
  if (unit.mission) lines.push(`Mission: ${escapeHtml(unit.mission)}`);
  if (unit.cityId) lines.push(`Repo: ${escapeHtml(unit.cityId)}`);
  r.unitTooltipEl.innerHTML = lines.join('<br>');
  r.unitTooltipEl.style.display = 'block';
  r.unitTooltipEl.style.left = `${clientX + 14}px`;
  r.unitTooltipEl.style.top = `${clientY - 10}px`;
}

// ─── RepoCiv — Iso local units: walking pose, direction and drawing ──────────

import type { LocalUnit } from '../types.ts';
import { ISO_TILE_W, ISO_TILE_H, ISO_WALL_H } from '../isoOfficeSprites.ts';
import { drawIsoPrism as renderIsoPrism } from '../isoOfficeRenderer.ts';
import { monoFont } from '../isoRenderStyle.ts';
import { worldToScreen } from '../hex.ts';
import { activityGlyphFor, ACTIVITY_TTL_MS } from '../localActivity.ts';
import {
  ISO_HELMET,
  ISO_SELECTION,
  ISO_SHADOW,
  IsoRenderState,
  isoProject,
} from './shared.ts';

/** True when the unit is mid-walk along its current path. */
export function isUnitMoving(unit: LocalUnit): boolean {
  return unit.path.length > 0 && unit.pathIndex < unit.path.length;
}

/**
 * Returns the angle (radians) used to rotate the unit's body in drawIsoUnit.
 *
 * Behavior:
 *   - If the unit is mid-walk, return the direction of the current step
 *     (atan2 of the delta from `path[pathIndex]` to the next waypoint).
 *   - If the unit is stationary (working, idle, resting, etc.), return 0.
 *
 * Why 0 for stationary: the iso unit sprite is a 3D-looking prism stack
 * (legs, torso, head, helmet) and rotating the whole body by 90° makes it
 * look like it is lying down, not "facing" the desk. For an iso sprite
 * the facing direction is implicit from the unit's position relative to
 * the workbench (it sits in the chair, in front of the desk). We only
 * rotate the body during walking, where the lean reads as "leaning into
 * the step".
 */
export function computeUnitDirAngle(unit: LocalUnit): number {
  if (!isUnitMoving(unit)) return 0;
  const from = unit.path[unit.pathIndex]!;
  const to = unit.path[Math.min(unit.pathIndex + 1, unit.path.length - 1)]!;
  return Math.atan2(to.y - from.y, to.x - from.x);
}

// Exported for the activity-pulse test: everything else in this module is
// reached through renderIso, but the glyph draw is worth pinning at the canvas
// level, since a pure-logic test cannot tell "the event arrived" from "the
// pixel showed up".
export function drawIsoUnit(state: IsoRenderState, unit: LocalUnit, gx: number, gy: number) {
  const { ctx } = state;
  const base = isoProject(gx, gy);
  const ux = base.px;
  const uy = base.py;

  if ((unit.state === 'idle_in_room' || unit.state === 'resting') && Math.random() < 0.02) {
    state.spawnZzz(ux, uy);
  }

  const isMoving = isUnitMoving(unit);
  const dirAngle = computeUnitDirAngle(unit);

  const speed = isMoving ? 3.6 * unit.effectiveSpeed : 0;
  const Sf = 1 + Math.min(0.25, speed * 0.08);
  const Sc = 1 / Sf;
  // Per-step bounce: smooth ease-in-out per tile transition (P1)
  const bobbingY = isMoving ? Math.sin(unit.pathProgress * Math.PI) * 3 : 0;

  // Idle breathing: subtle scale oscillation 0.98→1.02 over 2s cycle (P1)
  let breatheScale = 1;
  if (!isMoving && (unit.state === 'idle_in_room' || unit.state === 'resting')) {
    const now2 = performance.now();
    breatheScale = 1 + Math.sin((now2 / 1000) * Math.PI) * 0.02;
  }

  // Despawn fade-out alpha (P1)
  const fadeAlpha = unit.despawning ? Math.max(0, unit.fadeAlpha ?? 1) : 1;
  if (fadeAlpha <= 0) return;

  const scale = ISO_TILE_W / 64;

  ctx.save();
  ctx.globalAlpha = fadeAlpha;
  ctx.translate(ux, uy + bobbingY - ISO_WALL_H * 0.3);
  if (unit.ephemeral) ctx.scale(0.8, 0.8);
  ctx.scale(breatheScale, breatheScale);

  const isHovered = state.hoveredUnit?.id === unit.id;
  if (isHovered) {
    ctx.strokeStyle = ISO_SELECTION;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, ISO_TILE_W * 0.3, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.save();
  ctx.rotate(dirAngle);
  ctx.scale(Sf, Sc);

  const drawPrism = (
    cx: number,
    zBase: number,
    zTop: number,
    hw: number,
    hd: number,
    color: string,
  ) => renderIsoPrism(ctx, cx, zBase, zTop, hw, hd, color, scale);

  const shadowOffX = 1.5 * scale;
  const shadowOffY = 3 * scale;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.06)';
  ctx.beginPath();
  ctx.ellipse(
    shadowOffX,
    shadowOffY + 1 * scale,
    ISO_TILE_W * 0.22,
    ISO_TILE_H * 0.18,
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.fillStyle = ISO_SHADOW;
  ctx.beginPath();
  ctx.ellipse(shadowOffX, shadowOffY, ISO_TILE_W * 0.18, ISO_TILE_H * 0.15, 0, 0, Math.PI * 2);
  ctx.fill();

  const legColor = state.darkenHex(unit.color, 20);
  drawPrism(-5 * scale, 0, 8, 2.5, 2, legColor);
  drawPrism(5 * scale, 0, 8, 2.5, 2, legColor);
  drawPrism(0, 8, 18, 10, 6, unit.color);
  drawPrism(0, 18, 26, 5, 3.5, '#e8d8c8');
  drawPrism(0, 26, 28, 6, 4, ISO_HELMET);

  const now = performance.now();
  if (unit.state === 'working_on_file') {
    const flash = Math.sin(now / 150) > 0;
    ctx.fillStyle = flash ? '#22C55E' : '#14532d';
    ctx.beginPath();
    ctx.arc(6 * scale, -27 * scale, 1.2, 0, Math.PI * 2);
    ctx.arc(-6 * scale, -27 * scale, 1.2, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();

  const initials = unit.name.slice(0, 2).toUpperCase();
  ctx.save();
  ctx.translate(0, ISO_TILE_H * 0.55);
  ctx.font = `bold 8px ${monoFont(state)}`;
  const textW = ctx.measureText(initials).width + 8;
  ctx.fillStyle = 'rgba(30, 30, 30, 0.85)';
  ctx.fillRect(-textW / 2, -6, textW, 12);
  ctx.strokeStyle = 'rgba(200, 200, 200, 0.2)';
  ctx.lineWidth = 0.5;
  ctx.strokeRect(-textW / 2, -6, textW, 12);
  ctx.fillStyle = unit.color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initials, 0, 0);
  ctx.restore();

  if (unit.state === 'working_on_file' && unit.workProgress > 0) {
    ctx.strokeStyle = state.tokens.success || '#22C55E';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(
      0,
      0,
      ISO_TILE_W * 0.28,
      -Math.PI / 2,
      -Math.PI / 2 + (Math.PI * 2 * unit.workProgress) / 100,
    );
    ctx.stroke();
  }

  const statusIcon: Record<string, string> = {
    idle_in_room: '◌',
    walking_to_workbench: '→',
    walking_to_room: '→',
    working_on_file: '⚙',
    resting: '☾',
  };
  const icon = statusIcon[unit.state] ?? '?';
  ctx.fillStyle = unit.color;
  ctx.font = `${ISO_TILE_W * 0.18}px ${monoFont(state)}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(icon, 0, -ISO_TILE_H * 0.35 - 28 * scale);

  // ─── Local view activity pulse ────────────────────────────────────────────
  // A unit parked at a workbench looks idle, but the agent behind it is mid
  // tool call. Flash a glyph above the status icon, faded by the TTL it has
  // left, so a burst of calls reads as one pulse dimming out instead of a
  // blinking lamp. The glyph itself is decided in localActivity.ts.
  if (unit.activity) {
    const age = Date.now() - unit.activity.at;
    if (age < ACTIVITY_TTL_MS) {
      const { glyph, color } = activityGlyphFor(unit.activity.toolName);
      const remaining = 1 - age / ACTIVITY_TTL_MS;
      ctx.save();
      ctx.globalAlpha = fadeAlpha * (0.35 + 0.65 * remaining);
      ctx.fillStyle = color;
      ctx.font = `${ISO_TILE_W * 0.26}px ${monoFont(state)}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(glyph, 0, -ISO_TILE_H * 0.35 - 48 * scale);
      ctx.restore();
    }
  }

  ctx.restore();

  if (state.onUnitRendered) {
    const { sx, sy } = worldToScreen(state.cam, ux, uy + bobbingY);
    state.onUnitRendered(unit, sx, sy);
  }
}

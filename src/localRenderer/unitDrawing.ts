// ─── Unit rendering, movement, animations ──────────────────────────────────
import type { LocalUnit, LocalWorld } from '../types.ts';
import { isoProject } from '../isoLocalRenderer.ts';
import { screenToWorld } from '../hex.ts';
import type { CameraState } from './state.ts';

// ─── Hit-testing ───────────────────────────────────────────────────────────

export function getUnitAt(
  cam: CameraState,
  _localUnitsToScan: LocalUnit[],
  world: LocalWorld | null,
  screenX: number,
  screenY: number,
): LocalUnit | null {
  if (!world || _localUnitsToScan.length === 0) return null;
  const { wx, wy } = screenToWorld(cam, screenX, screenY);

  const threshold = 48 * 0.3;
  for (const unit of _localUnitsToScan) {
    const [gx, gy] = getUnitGridPos(unit);
    const up = isoProject(gx, gy);
    if (Math.hypot(wx - up.px, wy - up.py) < threshold) return unit;
  }
  return null;
}

export function getNpcAt(
  cam: CameraState,
  world: LocalWorld | null,
  screenX: number,
  screenY: number,
): import('../types.ts').LocalNpc | null {
  if (!world || !world.npcs || world.npcs.length === 0) return null;
  const { wx, wy } = screenToWorld(cam, screenX, screenY);

  const threshold = 48 * 0.18;
  for (const npc of world.npcs) {
    const np = isoProject(npc.gridX, npc.gridY);
    if (Math.hypot(wx - np.px, wy - np.py) < threshold) return npc;
  }
  return null;
}

// ─── Drag-to-assign ────────────────────────────────────────────────────────

/** Dashed line from the dragged unit to the cursor. The target desk is outlined by the hover highlight. */
export function drawDragAssignLine(
  ctx: CanvasRenderingContext2D,
  cam: CameraState,
  unit: LocalUnit,
  mouseX: number,
  mouseY: number,
): void {
  const [gx, gy] = getUnitGridPos(unit);
  const from = isoProject(gx, gy);
  const to = screenToWorld(cam, mouseX, mouseY);
  ctx.save();
  ctx.strokeStyle = unit.color;
  ctx.lineWidth = 2 / cam.zoom;
  ctx.setLineDash([6 / cam.zoom, 4 / cam.zoom]);
  ctx.beginPath();
  ctx.moveTo(from.px, from.py);
  ctx.lineTo(to.wx, to.wy);
  ctx.stroke();
  ctx.restore();
}

function getUnitGridPos(unit: LocalUnit): [number, number] {
  if (unit.path.length > 0 && unit.pathIndex < unit.path.length) {
    const from = unit.path[unit.pathIndex]!;
    const to = unit.path[Math.min(unit.pathIndex + 1, unit.path.length - 1)]!;
    const t = unit.pathProgress;
    return [from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t];
  }
  return [unit.gridX, unit.gridY];
}

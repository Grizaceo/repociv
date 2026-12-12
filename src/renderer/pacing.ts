// Renderer frame pacing: dirty checks for the frame pacer and zoom LOD with hysteresis

import { cameraSignature } from '../rts/framePacer.ts';
import type { Renderer } from '../renderer.ts';

export function rendererPacerDirtyCheck(r: Renderer, now: number): void {
  const sig = cameraSignature(r.cam);
  if (sig !== r.lastCamSig) {
    r.lastCamSig = sig;
    r.pacer.markDirty('camera', now);
  }
  if (r.state.viewMode === 'local') {
    r.pacer.markDirty('local', now);
    return;
  }
  if (r.draggedUnit || r.draggedCity || r.areaStart) {
    r.pacer.markDirty('drag', now);
    return;
  }
  if (r.minimapR.hasLivePings(now)) {
    r.pacer.markDirty('ping', now);
    return;
  }
  for (const u of r.state.world.units) {
    if (u.state === 'moving') {
      r.pacer.markDirty('moving', now);
      return;
    }
  }
}

export function computeRendererLod(r: Renderer): 'low' | 'medium' | 'high' {
  const webgl = r.worldRenderMode === 'webgl';
  // Hysteresis: different thresholds for zooming in vs out
  if (r._lastLod === 'low') {
    if (r.cam.zoom >= (webgl ? 0.55 : 0.55)) {
      r._lastLod = 'medium';
      return 'medium';
    }
    return 'low';
  }
  if (r._lastLod === 'medium') {
    if (r.cam.zoom < (webgl ? 0.45 : 0.45)) {
      r._lastLod = 'low';
      return 'low';
    }
    if (r.cam.zoom >= (webgl ? 1.05 : 1.25)) {
      r._lastLod = 'high';
      return 'high';
    }
    return 'medium';
  }
  // high
  if (r.cam.zoom < (webgl ? 0.95 : 1.15)) {
    r._lastLod = 'medium';
    return 'medium';
  }
  return 'high';
}

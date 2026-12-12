// ─── RepoCiv — RTS binding point ─────────────────────────────────────────────
// The one controller instance, behind functions the global hotkey listener and
// the canvas click hook can call without importing any DOM module. ui/
// rtsWiring.ts installs the controller at boot; until then every call is a no-op.

import type { Unit } from '../types.ts';
import type { RtsController, RtsKeyEvent } from './rtsController.ts';

let controller: RtsController | null = null;
let onKey: ((label: string) => void) | null = null;

export function setRtsController(c: RtsController | null, track?: (label: string) => void): void {
  controller = c;
  onKey = track ?? null;
}

/** Called by the global keydown listener; true when the RTS layer took the key. */
export function rtsHandleKey(e: RtsKeyEvent): boolean {
  if (!controller) return false;
  const handled = controller.handleKey(e);
  if (handled) onKey?.(`rts:${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`);
  return handled;
}

/** Escape with nothing else open also drops the multi-selection. */
export function rtsOnEscape(): void {
  controller?.clearSelection();
}

/** Canvas click of one agent: it becomes the whole selection. */
export function rtsOnPrimarySelect(unit: Unit | null): void {
  controller?.primarySelected(unit);
}

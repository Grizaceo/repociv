// ─── RepoCiv — Map layer toggle (button + popover) ───────────────────────────
// The "Capas" button in the minimap strip opens a small list of checkboxes, one
// per optional map layer. State lives in layers.ts (persisted); this module only
// mirrors it. `base` (terrain, cities, agents) is always on and not listed.

import { isLayerVisible, setLayer, subscribe } from '../layers.ts';
import type { MapLayerId } from '../types.ts';

export const TOGGLEABLE_LAYERS: ReadonlyArray<[MapLayerId, string]> = [
  ['structure', 'Estructura (carpetas, edificios, maravillas)'],
  ['ops', 'Operaciones (tareas, aprobaciones, fallas) [H]'],
  ['security', 'Seguridad (alertas de perímetro)'],
  ['labels', 'Etiquetas (ciudades, distritos, carpetas)'],
];

/**
 * Wire the layer button to a popover with one checkbox per layer.
 * Returns a cleanup that removes the popover and listeners.
 */
export function mountLayerToggle(
  button: HTMLElement,
  host: HTMLElement = document.body,
): () => void {
  const popover = document.createElement('div');
  popover.id = 'layer-popover';
  popover.className = 'layer-popover';
  popover.setAttribute('role', 'group');
  popover.setAttribute('aria-label', 'Capas del mapa');
  popover.hidden = true;

  const title = document.createElement('strong');
  title.textContent = 'Capas del mapa';
  popover.append(title);

  const boxes = new Map<MapLayerId, HTMLInputElement>();
  for (const [id, label] of TOGGLEABLE_LAYERS) {
    const row = document.createElement('label');
    row.className = 'layer-popover-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset['layer'] = id;
    box.checked = isLayerVisible(id);
    box.addEventListener('change', () => setLayer(id, box.checked));
    const text = document.createElement('span');
    text.textContent = label;
    row.append(box, text);
    popover.append(row);
    boxes.set(id, box);
  }
  host.append(popover);

  const syncBoxes = () => {
    for (const [id, box] of boxes) box.checked = isLayerVisible(id);
  };
  const unsubscribe = subscribe(syncBoxes);

  const placeAboveButton = () => {
    const rect = button.getBoundingClientRect();
    popover.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
    popover.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 6)}px`;
  };
  const setOpen = (open: boolean) => {
    if (open) placeAboveButton();
    popover.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('active', open);
  };
  setOpen(false);
  button.setAttribute('aria-controls', popover.id);

  const onButton = (e: Event) => {
    e.stopPropagation();
    setOpen(popover.hidden);
  };
  const onOutside = (e: Event) => {
    if (popover.hidden) return;
    const target = e.target as Node | null;
    if (target && (popover.contains(target) || button.contains(target))) return;
    setOpen(false);
  };
  button.addEventListener('click', onButton);
  document.addEventListener('click', onOutside);

  return () => {
    unsubscribe();
    button.removeEventListener('click', onButton);
    document.removeEventListener('click', onOutside);
    popover.remove();
  };
}

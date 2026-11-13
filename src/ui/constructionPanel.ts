import {
  addSelectedRepoPath,
  loadSelectedRepoPaths,
  removeSelectedRepoPath,
  saveSelectedRepoPaths,
  type ScannedRepo,
} from '../map';
import { removeManualRepoEntry, loadManualLayout } from '../manualLayout';
import { getMapEdits, removePlacedCity } from '../mapEdits.ts';
import { openMapEditor } from './mapEditor.ts';
import { showNotification } from './notificationBanner';
import { trackPanelOpen } from './analytics.ts';
import { resetTourState } from './firstRunTour.ts';

let isOpen = false;
let _rendererRef: {
  setPlacingMode(active: boolean): void;
  getPlacingMode(): boolean;
  setCityRelocateMode(active: boolean, panelRepoPath?: string | null): void;
  getCityRelocateMode(): boolean;
  /** Shared founding pipeline (validation + undo + placedCities persist). */
  foundRepoCity(repo: ScannedRepo, coord: { q: number; r: number }): boolean;
} | null = null;
let _onPickTileCb: ((coord: { q: number; r: number }) => void) | null = null;
let selectedRepo: ScannedRepo | null = null;

// Callback for dynamic city delete (no reload). City ADD now goes through
// renderer.foundRepoCity — the same pipeline the map editor uses.
type CityDeletedCallback = (repoPath: string) => void;

let _onCityDeleted: CityDeletedCallback | null = null;

export function setOnCityDeletedCb(cb: CityDeletedCallback): void {
  _onCityDeleted = cb;
}

interface RepoPickResponse {
  ok: boolean;
  repo?: ScannedRepo;
  error?: string;
}

function getPanel(): HTMLElement | null {
  return document.getElementById('construction-panel');
}

export function isConstructionPanelOpen(): boolean {
  return isOpen;
}

export function setRendererRef(renderer: {
  setPlacingMode(active: boolean): void;
  getPlacingMode(): boolean;
  setCityRelocateMode(active: boolean, panelRepoPath?: string | null): void;
  getCityRelocateMode(): boolean;
  foundRepoCity(repo: ScannedRepo, coord: { q: number; r: number }): boolean;
}) {
  _rendererRef = renderer;
}

/**
 * Commit a picked tile for `repo` through renderer.foundRepoCity — the same
 * pipeline as the map editor: canFoundCity validation, undo history and
 * placedCities persistence. The repo stays in the scan selection
 * (upsertSelection) so it survives reloads. Returns false when the hex
 * cannot host the city.
 */
export function placePickedCity(repo: ScannedRepo, coord: { q: number; r: number }): boolean {
  if (!_rendererRef?.foundRepoCity(repo, coord)) return false;
  void upsertSelection(repo.path);
  closeConstructionPanel();
  _rendererRef.setPlacingMode(false);
  return true;
}

export function closeConstructionPanel(): void {
  isOpen = false;
  _rendererRef?.setCityRelocateMode(false);
  // Do NOT clear _onPickTileCb here — placing mode keeps callback alive while panel is closed.
  getPanel()?.classList.add('hidden');
}

function openConstructionPanel(): void {
  _rendererRef?.setCityRelocateMode(false);
  if (!isOpen) trackPanelOpen('construction');
  isOpen = true;
  let panel = getPanel();
  if (!panel) {
    buildDOM();
    panel = getPanel();
  }
  panel?.classList.remove('hidden');
  refreshCityList();
  refreshRepoSelect();
}

export function toggleConstructionPanel(): void {
  if (isOpen) closeConstructionPanel();
  else openConstructionPanel();
}

async function pickRepoFromSystem(): Promise<ScannedRepo> {
  const res = await fetch('/api/repo/pick', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const data = (await res.json()) as RepoPickResponse;
  if (!res.ok || !data.repo) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data.repo;
}

async function inspectRepoPath(path: string): Promise<ScannedRepo> {
  const res = await fetch('/api/repo/inspect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  const data = (await res.json()) as RepoPickResponse;
  if (!res.ok || !data.repo) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data.repo;
}

async function upsertSelection(repoPath: string): Promise<void> {
  const selected = await addSelectedRepoPath(repoPath);
  saveSelectedRepoPaths([...selected]);
}

export function refreshCityList(): void {
  const list = document.getElementById('construction-city-list');
  if (!list) return;
  // Cities can be persisted in two stores: legacy manualLayout entries and
  // the map editor's placedCities (where new foundings land via
  // foundRepoCity). Merge both, deduped by repoPath.
  const manual = loadManualLayout().entries;
  const manualPaths = new Set(manual.map((e) => e.repoPath));
  const entries = [
    ...manual.map((e) => ({ repoPath: e.repoPath, repoName: e.repoName, coord: e.coord })),
    ...getMapEdits()
      .placedCities.filter((p) => !manualPaths.has(p.repoPath))
      .map((p) => ({ repoPath: p.repoPath, repoName: p.repoName, coord: p.coord })),
  ];
  if (entries.length === 0) {
    list.innerHTML =
      '<p class="construction-empty">No hay ciudades manuales. Agrega un repo primero.</p>';
    return;
  }
  list.innerHTML = entries
    .map(
      (entry) => `
    <div class="construction-city-item" data-path="${escapeHtml(entry.repoPath)}">
      <div class="construction-city-info">
        <span class="construction-city-name">${escapeHtml(entry.repoName)}</span>
        <span class="construction-city-coord">(${entry.coord.q}, ${entry.coord.r})</span>
      </div>
      <div class="construction-city-actions">
        <button class="btn-icon construction-delete-city" title="Eliminar ciudad">🗑</button>
      </div>
    </div>
  `,
    )
    .join('');

  // Wire delete buttons
  list.querySelectorAll<HTMLButtonElement>('.construction-delete-city').forEach((btn) => {
    btn.addEventListener('click', () => {
      const path = btn.closest('.construction-city-item')?.getAttribute('data-path');
      if (!path) return;
      if (confirm('Eliminar esta ciudad del mapa?')) {
        removeManualRepoEntry(path);
        removePlacedCity(path);
        void removeSelectedRepoPath(path)
          .then((selected) => saveSelectedRepoPaths([...selected]))
          .catch(() => {
            const selected = loadSelectedRepoPaths();
            if (selected) {
              selected.delete(path);
              saveSelectedRepoPaths([...selected]);
            }
          });
        // Notify main.ts to delete city dynamically (no reload)
        if (_onCityDeleted) {
          _onCityDeleted(path);
        } else {
          refreshCityList(); // Fallback if no callback
        }
      }
    });
  });
}

function escapeHtml(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function refreshRepoSelect(): void {
  const select = document.getElementById('construction-repo-select') as HTMLSelectElement;
  if (!select) return;

  const selectedPaths = loadSelectedRepoPaths();
  const manualLayout = loadManualLayout();

  // Repos already on the map (manualLayout + placedCities) are not offered.
  const placedPaths = new Set([
    ...manualLayout.entries.map((e) => e.repoPath),
    ...getMapEdits().placedCities.map((e) => e.repoPath),
  ]);
  const unplaced: string[] = [];

  if (selectedPaths) {
    for (const path of selectedPaths) {
      if (!placedPaths.has(path)) {
        unplaced.push(path);
      }
    }
  }

  // Also fetch repo names (try to get from /api/repos)
  select.innerHTML =
    '<option value="">-- Selecciona un repo --</option>' +
    unplaced.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
}

function buildDOM(): void {
  const app = document.getElementById('app');
  if (!app) return;
  const panel = document.createElement('div');
  panel.id = 'construction-panel';
  panel.className = 'construction-panel hidden';
  panel.innerHTML = `
    <div class="construction-panel-card">
      <header class="construction-panel-header">
        <h3>Modo construcción</h3>
        <div class="construction-inline">
          <button id="construction-edit-map" class="btn-accent" type="button" title="Abrir el editor de mapa (K)">🖌 Editar mapa</button>
          <button id="construction-close" class="icon-btn" aria-label="Cerrar">✕</button>
        </div>
      </header>
      <div class="construction-panel-body">
        <p class="construction-help">Agrega un nuevo repo o administra ciudades existentes.</p>

        <div class="construction-section">
          <h4>➕ Nueva ciudad</h4>
          <div class="construction-row">
            <label>Repositorio sin colocar</label>
            <select id="construction-repo-select" class="construction-select">
              <option value="">-- Selecciona un repo --</option>
            </select>
          </div>
          <div class="construction-row">
            <label>Ruta personalizada</label>
            <div class="construction-inline">
              <input id="construction-repo-path" type="text" placeholder="/ruta/al/repo" />
              <button id="construction-pick-repo" class="btn-secondary" type="button">Dialogo</button>
            </div>
            <div class="construction-inline">
              <span></span>
              <button id="construction-inspect-repo" class="btn-secondary" type="button">Inspeccionar ruta</button>
            </div>
          </div>
          <div class="construction-row">
            <div class="construction-inline">
              <button id="construction-pick-tile" class="btn-accent" type="button">🎯 Elegir casilla en mapa</button>
              <span id="construction-tile-label" class="tile-label">Sin casilla seleccionada</span>
            </div>
          </div>
      <div id="construction-preview" class="construction-preview">Selecciona un repositorio y elige una casilla en el mapa.</div>
      <div id="construction-error" class="construction-error hidden"></div>
    </div>

    <div class="construction-divider"></div>

    <div class="construction-section">
      <h4>🏙️ Ciudades existentes</h4>
      <div id="construction-city-list" class="construction-city-list">
        <p class="construction-empty">Cargando...</p>
      </div>
    </div>
  </div>
  <footer class="construction-panel-footer">
    <button id="construction-cancel" class="btn-secondary" type="button">Cancelar</button>
    <button id="construction-onboarding-reset" class="btn-secondary" type="button" title="Re-lanza la visita guiada para nuevos usuarios">Reiniciar visita guiada</button>
  </footer>
    </div>
  `;
  app.appendChild(panel);

  const close = () => closeConstructionPanel();
  panel.querySelector<HTMLButtonElement>('#construction-close')?.addEventListener('click', close);
  panel.querySelector<HTMLButtonElement>('#construction-cancel')?.addEventListener('click', close);

  // The map editor replaces the old per-city "✥ move" button: one mode for
  // moving, painting, aligning to a nation, placing and erasing.
  panel
    .querySelector<HTMLButtonElement>('#construction-edit-map')
    ?.addEventListener('click', () => {
      closeConstructionPanel();
      openMapEditor();
    });

  // Reboot onboarding tour from the Construction panel (user-requested reset)
  panel
    .querySelector<HTMLButtonElement>('#construction-onboarding-reset')
    ?.addEventListener('click', () => {
      // Call resetTourState immediately (clears storage + launches tour).
      // The construction panel stays open so the user can manage cities while
      // the coachmark takes them through the canvas.
      resetTourState();
    });

  const pathInput = panel.querySelector<HTMLInputElement>('#construction-repo-path')!;
  const error = panel.querySelector<HTMLElement>('#construction-error')!;

  panel
    .querySelector<HTMLButtonElement>('#construction-pick-repo')
    ?.addEventListener('click', () => {
      void (async () => {
        error.classList.add('hidden');
        try {
          selectedRepo = await pickRepoFromSystem();
          pathInput.value = selectedRepo.repoPath ?? selectedRepo.path;
          // Also update dropdown
          const select = document.getElementById('construction-repo-select') as HTMLSelectElement;
          if (select) {
            // Add option if not exists
            let found = false;
            for (const opt of select.options) {
              if (opt.value === selectedRepo.path) {
                found = true;
                break;
              }
            }
            if (!found) {
              const opt = document.createElement('option');
              opt.value = selectedRepo.path;
              opt.textContent = selectedRepo.name;
              select.appendChild(opt);
            }
            select.value = selectedRepo.path;
          }
        } catch (e) {
          error.textContent = `No se pudo abrir el selector (${e instanceof Error ? e.message : 'error desconocido'}).`;
          error.classList.remove('hidden');
        }
      })();
    });

  // Dropdown change handler
  panel
    .querySelector<HTMLSelectElement>('#construction-repo-select')
    ?.addEventListener('change', () => {
      const select = document.getElementById('construction-repo-select') as HTMLSelectElement;
      const path = select.value;
      if (!path) {
        selectedRepo = null;
      } else {
        // Try to get repo info from /api/repos
        void (async () => {
          try {
            const res = await fetch('/api/repos');
            if (res.ok) {
              const data = (await res.json()) as
                | { repos?: Array<{ name: string; path: string }> }
                | Array<{ name: string; path: string }>;
              const repos = Array.isArray(data) ? data : (data.repos ?? []);
              const found = repos.find((r) => r.path === path);
              if (found) {
                selectedRepo = found as ScannedRepo;
              } else {
                selectedRepo = { name: path, path, repoPath: path } as ScannedRepo;
              }
            } else {
              selectedRepo = { name: path, path, repoPath: path } as ScannedRepo;
            }
          } catch {
            selectedRepo = { name: path, path, repoPath: path } as ScannedRepo;
          }
          pathInput.value = selectedRepo?.repoPath ?? path;
        })();
      }
    });

  panel
    .querySelector<HTMLButtonElement>('#construction-inspect-repo')
    ?.addEventListener('click', () => {
      void (async () => {
        error.classList.add('hidden');
        try {
          const p = pathInput.value.trim();
          if (!p) throw new Error('Ruta vacia');
          selectedRepo = await inspectRepoPath(p);
          pathInput.value = selectedRepo.repoPath ?? selectedRepo.path;
        } catch (e) {
          error.textContent = `No se pudo inspeccionar la ruta (${e instanceof Error ? e.message : 'error desconocido'}).`;
          error.classList.remove('hidden');
        }
      })();
    });

  panel
    .querySelector<HTMLButtonElement>('#construction-pick-tile')
    ?.addEventListener('click', () => {
      if (!_rendererRef) {
        error.textContent = 'Renderer no disponible.';
        error.classList.remove('hidden');
        return;
      }
      if (!selectedRepo) {
        error.textContent = 'Selecciona un repositorio primero.';
        error.classList.remove('hidden');
        return;
      }
      error.classList.add('hidden');
      _onPickTileCb = (coord) => {
        if (!selectedRepo) return;
        // Found through the shared pipeline (validation + undo + placedCities)
        // instead of the old manualLayout side-channel.
        placePickedCity(selectedRepo, coord);
      };
      _rendererRef.setPlacingMode(true);
      closeConstructionPanel();
      showNotification({
        type: 'info',
        title: 'Nueva ciudad',
        body: `Haz click en una casilla para colocar "${selectedRepo.name}".`,
      });
    });
}

/** Called by renderer when an empty tile is clicked while placing. */
export function notifyTilePicked(coord: { q: number; r: number }): void {
  if (_onPickTileCb) {
    _onPickTileCb(coord);
    _onPickTileCb = null;
  }
  if (_rendererRef) {
    _rendererRef.setPlacingMode(false);
  }
}

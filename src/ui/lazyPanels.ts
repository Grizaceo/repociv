// ─── RepoCiv — panels loaded the first time they are opened ──────────────────
// These panels used to sit in the main bundle, so every visit downloaded and
// parsed them even if it never opened one. Each now lives in its own chunk,
// fetched on the first open (Vite turns each import() into one). The rest of
// the app keeps the same functions: toggle, close and "is it open".
//
// - Before a panel's chunk has loaded it cannot be open, so "is it open" is
//   false and close does nothing, exactly what the panel itself would answer.
// - A toggle before load fetches the chunk and then toggles, in call order,
//   so two quick toggles still open and close it.
// - After load every call goes straight to the panel, synchronously.
// - If loading takes longer than PANEL_LOADING_HINT_MS, the cursor shows
//   progress until it arrives; if it fails, a toast says so and the next
//   open tries again.

import { registerActivityPanel } from './activityCorrelation.ts';
import { showToast } from '../boot/toast.ts';
import { logger } from '../logger.ts';

/** Shorter loads show nothing: a hint that flashes would be worse. */
export const PANEL_LOADING_HINT_MS = 150;
/** Body class shown while a panel chunk is on its way (cursor: progress). */
export const PANEL_LOADING_CLASS = 'panel-loading';

let loadingCount = 0;

function hintWhile<T>(promise: Promise<T>): Promise<T> {
  const body = typeof document !== 'undefined' ? document.body : null;
  let shown = false;
  const timer = setTimeout(() => {
    shown = true;
    loadingCount++;
    body?.classList.add(PANEL_LOADING_CLASS);
  }, PANEL_LOADING_HINT_MS);
  const done = () => {
    clearTimeout(timer);
    if (!shown) return;
    loadingCount--;
    if (loadingCount === 0) body?.classList.remove(PANEL_LOADING_CLASS);
  };
  promise.then(done, done);
  return promise;
}

export interface LazyModule<M> {
  /** The module once loaded, else null. */
  readonly loaded: M | null;
  /** Loads it (once); a failed load can be retried. */
  load(): Promise<M>;
  /** Runs `fn` with the module: now if loaded, else after loading. */
  use(fn: (m: M) => void): void;
}

export function lazyModule<M>(load: () => Promise<M>, name: string): LazyModule<M> {
  let mod: M | null = null;
  let pending: Promise<M> | null = null;
  const self: LazyModule<M> = {
    get loaded() {
      return mod;
    },
    load() {
      if (mod) return Promise.resolve(mod);
      pending ??= hintWhile(
        load().then(
          (m) => (mod = m),
          (err: unknown) => {
            pending = null;
            throw err;
          },
        ),
      );
      return pending;
    },
    use(fn) {
      if (mod) {
        fn(mod);
        return;
      }
      self.load().then(fn, (err: unknown) => {
        logger.warn(`[repociv] No se pudo cargar el panel ${name}:`, err);
        showToast('No se pudo abrir el panel. Inténtalo de nuevo.');
      });
    },
  };
  return self;
}

// ─── The panels ──────────────────────────────────────────────────────────────

const logPanel = lazyModule(() => import('./logPanel.ts'), 'registro');
const taskPanel = lazyModule(() => import('./taskPanel.ts'), 'tareas');
const kanbanPanel = lazyModule(() => import('./kanbanPanel.ts'), 'kanban');
const pendingPanel = lazyModule(() => import('./pendingPanel.ts'), 'pendientes');
const settingsPanel = lazyModule(() => import('./settingsPanel.ts'), 'ajustes');
const priorityPanel = lazyModule(() => import('./priorityPanel.ts'), 'prioridades');
const taskAssignPanel = lazyModule(() => import('./taskAssignPanel.ts'), 'asignar tareas');
const capitalPanel = lazyModule(() => import('./capitalPanel.ts'), 'capital');

export function toggleLogPanel(): void {
  logPanel.use((m) => m.toggleLogPanel());
}
export function closeLogPanel(): void {
  logPanel.loaded?.closeLogPanel();
}
export function isLogPanelOpen(): boolean {
  return logPanel.loaded?.isLogPanelOpen() ?? false;
}

export function toggleTaskPanel(): void {
  taskPanel.use((m) => m.toggleTaskPanel());
}
export function closeTaskPanel(): void {
  taskPanel.loaded?.closeTaskPanel();
}
export function isTaskPanelOpen(): boolean {
  return taskPanel.loaded?.isTaskPanelOpen() ?? false;
}

export function toggleKanbanPanel(): void {
  kanbanPanel.use((m) => m.toggleKanbanPanel());
}
export function closeKanbanPanel(): void {
  kanbanPanel.loaded?.closeKanbanPanel();
}
export function isKanbanPanelOpen(): boolean {
  return kanbanPanel.loaded?.isKanbanPanelOpen() ?? false;
}

export function togglePendingPanel(): void {
  pendingPanel.use((m) => m.togglePendingPanel());
}
export function closePendingPanel(): void {
  pendingPanel.loaded?.closePendingPanel();
}
export function isPendingPanelOpen(): boolean {
  return pendingPanel.loaded?.isPendingPanelOpen() ?? false;
}

export function toggleSettingsPanel(): void {
  settingsPanel.use((m) => m.toggleSettingsPanel());
}
export function closeSettingsPanel(): void {
  settingsPanel.loaded?.closeSettingsPanel();
}

type PriorityArgs = Parameters<typeof import('./priorityPanel.ts').togglePriorityPanel>;
export function togglePriorityPanel(...args: PriorityArgs): void {
  priorityPanel.use((m) => m.togglePriorityPanel(...args));
}
export function isPriorityPanelOpen(): boolean {
  return priorityPanel.loaded?.isPriorityPanelOpen() ?? false;
}

type TaskAssignArgs = Parameters<typeof import('./taskAssignPanel.ts').toggleTaskAssignPanel>;
export function toggleTaskAssignPanel(...args: TaskAssignArgs): void {
  taskAssignPanel.use((m) => m.toggleTaskAssignPanel(...args));
}
export function isTaskAssignPanelOpen(): boolean {
  return taskAssignPanel.loaded?.isTaskAssignPanelOpen() ?? false;
}

export function openCapitalPanel(): void {
  capitalPanel.use((m) => m.openCapitalPanel());
}

// The task and log panels open, close and refresh each other through this
// registry. Each panel registers itself when its chunk loads; until then these
// stand in, loading the panel when it has to act. Closing a panel that never
// loaded is a no-op. Refreshing loads it: each panel's refresh feeds shared
// activity data (events, processes) the other one shows, even while closed.
registerActivityPanel('log', {
  open: () => logPanel.use((m) => m.openLogPanel()),
  close: () => logPanel.loaded?.closeLogPanel(),
  refresh: () => logPanel.load().then((m) => m.refreshActivityHistory()),
});
registerActivityPanel('tasks', {
  open: () => taskPanel.use((m) => m.openTaskPanel()),
  close: () => taskPanel.loaded?.closeTaskPanel(),
  refresh: () => taskPanel.load().then((m) => m.refreshTaskInventory()),
});

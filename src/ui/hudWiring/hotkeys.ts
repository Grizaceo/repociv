// ─── Global keyboard hotkeys ────────────────────────────────────────────────
import { type Renderer } from '../../renderer.ts';
import { type GameState } from '../../game.ts';
import { type BridgeEvents } from '../../bridge.ts';
import { terminalPanel } from '../../terminalPanel.ts';
import {
  hideUnitPanel,
  openSidePanel,
  closeSidePanel,
  isSidePanelOpen,
  toggleKeyboardHelp,
  closeCityPanel,
  isCityPanelOpen,
  togglePriorityPanel,
  isPriorityPanelOpen,
  toggleApprovalPanel,
  closeApprovalPanel,
  isApprovalPanelOpen,
  closeTaskPanel,
  toggleTaskPanel,
  isTaskPanelOpen,
  closePendingPanel,
  isPendingPanelOpen,
  closeLogPanel,
  toggleLogPanel,
  isLogPanelOpen,
  toggleTaskAssignPanel,
  isTaskAssignPanelOpen,
  toggleKanbanPanel,
  closeKanbanPanel,
  isKanbanPanelOpen,
} from '../index.ts';
import { toggleSettingsPanel, closeSettingsPanel } from '../lazyPanels.ts';
import {
  toggleAgentsPanel,
  closeAgentsPanel,
  isAgentsPanelOpen,
  openNewAgentSession,
  openExternalAgentChat,
} from '../agentsPanel.ts';
import { closeConstructionPanel, isConstructionPanelOpen } from '../constructionPanel.ts';
import { toggleMapEditor, isMapEditorOpen, closeMapEditor } from '../mapEditor.ts';
import { selectHero } from './spawn.ts';
import { takeScreenshot } from './screenshot.ts';
import { getSelectedProfile } from '../agentProfileStrip.ts';
import type { RepoCivProfile } from '../../agentProfile.ts';
import { heroBarRoster } from '../heroBarUnits.ts';
import { activeSessionDock, visibleSessionDock } from '../agentDock.ts';
import { externalSessionSnapshot } from '../externalSessionDirectory.ts';
import { trackHotkey, trackPanelOpen } from '../analytics.ts';
import { toggleLayer } from '../../layers.ts';
import { isPickerOpen } from '../chat/slashPicker.ts';
import { isCommandPaletteOpen } from '../commandPalette.ts';
import { sharedIdleFinder } from '../idleAgentFinder.ts';
import { rtsHandleKey, rtsOnEscape } from '../../rts/rtsBinding.ts';

export function wireHotkeys(
  renderer: Renderer,
  state: GameState,
  bridge: BridgeEvents,
  toggleView: () => void,
): void {
  let lastDockKey: string | null = null;
  const selectDockItem = (item: ReturnType<typeof activeSessionDock>[number]) => {
    lastDockKey = `${item.kind}:${item.key}`;
    if (item.kind === 'external') {
      state.selectUnit(null);
      renderer.selectUnit(null);
      hideUnitPanel();
      openExternalAgentChat(item.key);
      return;
    }
    const unit = state.getUnit(item.key);
    if (unit) selectHero(unit, renderer, state, bridge);
  };

  document.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    const inField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

    // A modal slash-picker (/model · /harness · /provider) owns the keyboard
    // while open: it handles Esc/arrows/Enter/digits/type-ahead itself, so no
    // global hotkey (spawn letters, hero numbers, panel toggles, or the
    // Esc-closes-panel branch) may fire underneath it.
    if (isPickerOpen()) return;

    // Same for the command palette (Ctrl/Cmd-K): while open it is modal, so no
    // global hotkey — including the F-key panel toggles (F6/F8/F9/F10/F11/F12)
    // below — may fire and open a panel behind the overlay.
    if (isCommandPaletteOpen()) return;

    // Native session wizard is modal too. Returning lets its form and the
    // browser's Esc-to-close behavior own this event without moving the map.
    if (document.querySelector('dialog[open]')) return;

    // The live terminal is the agent's keyboard: Esc interrupts its turn, and
    // every letter is a letter. Shift+Esc hands the keys back to the map.
    if (terminalPanel.hasFocus()) return;

    // Ctrl/Cmd+Z undoes and Ctrl/Cmd+Shift+Z (or Ctrl+Y) redoes — only while the
    // map editor is open. Inside a text field with text the browser's own undo
    // wins; an empty field sends the shortcut to the map.
    const modKey = e.ctrlKey || e.metaKey;
    const shortcut = e.key.toLowerCase();
    if (isMapEditorOpen() && modKey && (shortcut === 'z' || shortcut === 'y')) {
      const field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
      const text = field ? ((target as HTMLInputElement).value ?? '') : '';
      if (!field || text.length === 0) {
        e.preventDefault();
        if (shortcut === 'y' || e.shiftKey) renderer.redoLastMapEdit();
        else renderer.undoLastMapEdit();
        return;
      }
    }

    // Hotkey panels
    if (e.key === 'Escape') {
      if (terminalPanel.isVisible()) {
        terminalPanel.hide();
        return;
      }
      if (isTaskPanelOpen()) {
        closeTaskPanel();
        return;
      }
      if (isPendingPanelOpen()) {
        closePendingPanel();
        return;
      }
      if (isLogPanelOpen()) {
        closeLogPanel();
        return;
      }
      if (isAgentsPanelOpen()) {
        closeAgentsPanel();
        return;
      }
      if (isApprovalPanelOpen()) {
        closeApprovalPanel();
        return;
      }
      if (isKanbanPanelOpen()) {
        closeKanbanPanel();
        return;
      }
      if (isCityPanelOpen()) {
        closeCityPanel();
        return;
      }
      const help = document.getElementById('keyboard-help');
      if (help && !help.classList.contains('hidden')) {
        toggleKeyboardHelp(false);
        return;
      }
      if (isSidePanelOpen()) {
        closeSidePanel();
        return;
      }
      if (isConstructionPanelOpen()) {
        closeConstructionPanel();
        return;
      }
      // The map editor is one more panel in the chain: Escape closes it only
      // when nothing else is on top, and never from inside a text field.
      if (isMapEditorOpen() && !inField) {
        closeMapEditor();
        return;
      }
      closeSettingsPanel();
      rtsOnEscape();
      if (state.selectedUnit) {
        state.selectUnit(null);
        renderer.selectUnit(null);
        hideUnitPanel();
      }
      return;
    }

    // Inside a text field the browser owns typing keys (letters, digits,
    // Space, Enter, native undo…). Two families of global chords still reach
    // through because they can never be text input:
    //   • F-keys — no character; they keep toggling their panels below.
    //   • Ctrl/Cmd+S — "save" means sleep-the-unit here, never the browser
    //     save dialog. Ctrl/Cmd+A stays native (select-all in the field).
    if (inField) {
      if (/^F\d{1,2}$/.test(e.key)) {
        // fall through to the F-key block at the bottom of this listener
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && shortcut === 's') {
        e.preventDefault();
        trackHotkey('Ctrl+S:sleep-unit');
        renderer.sleepSelectedUnit();
        return;
      } else {
        return;
      }
    }

    // RTS layer: Alt/Shift+1..9 control groups, Alt+Shift+1..9 assign, L jump
    // to the newest alert. Runs before the dock digits so a modified digit
    // never also selects a dock slot.
    if (rtsHandleKey(e)) return;

    // N still manages the profile registry; session creation always goes through
    // the wizard so profile + territory + mission are explicit before dispatch.
    // Shift+N belongs to the mounted Gaceta widget.
    if (e.key.toLowerCase() === 'n' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      trackHotkey('N:new-profile');
      void import('../agentProfileStrip.ts').then(({ openNewProfileWizard }) => {
        void openNewProfileWizard();
      });
      return;
    }
    const quickHarness: Record<string, RepoCivProfile['harness']> = {
      q: 'hermes',
      w: 'openclaw',
      c: 'claude',
      x: 'codex',
      r: 'cursor',
    };
    const quickKey = e.key.toLowerCase();
    // Un chord por harness: Ctrl+Q hermes (o el perfil elegido), Ctrl+C claude,
    // Ctrl+Shift+W openclaw, Ctrl+X codex, R suelta cursor. Ctrl+G/E/O se
    // quitaron: duplicaban a los anteriores y el navegador los captura.
    if (
      (e.ctrlKey && !e.shiftKey && quickKey !== 'w' && quickHarness[quickKey]) ||
      (e.ctrlKey && e.shiftKey && quickKey === 'w') ||
      (!e.ctrlKey && !e.altKey && !e.metaKey && quickKey === 'r')
    ) {
      // Ctrl+C must never hijack a real text selection: copy wins over the
      // Claude wizard.
      if (quickKey === 'c' && e.ctrlKey && globalThis.getSelection?.()?.toString()) {
        return;
      }
      e.preventDefault();
      const selectedProfile = quickKey === 'q' ? getSelectedProfile() : null;
      trackHotkey(`session-wizard:${quickKey}`);
      openNewAgentSession({
        profileName: selectedProfile?.name,
        harness: selectedProfile ? undefined : quickHarness[quickKey],
      });
      return;
    }

    // Ctrl/Alt/Cmd que no es wizard ni S/A: el navegador reserva la mayoría
    // (Ctrl+1-9 cambia de tab, Ctrl+O/T/W/R, Alt+letra abre menús) y el resto
    // no significa nada en el mapa. Dejarlos caer a los handlers de letra
    // suelta era doble disparo real: Ctrl+3 elegía slot de sesión mientras el
    // navegador cambiaba de tab, Ctrl+M entraba en move mode, Ctrl+G tocaba
    // el grid… (Ctrl+Z/Y del map editor ya se manejaron arriba.)
    if (e.ctrlKey || e.metaKey || e.altKey) {
      if (!e.shiftKey && !e.altKey) {
        // Ctrl+S: sleep unit (bare S is reserved for camera pan down)
        if (shortcut === 's') {
          e.preventDefault();
          trackHotkey('Ctrl+S:sleep-unit');
          renderer.sleepSelectedUnit();
        } else if (shortcut === 'a') {
          // Ctrl+A: approvals panel (bare A is reserved for camera pan left)
          e.preventDefault();
          trackHotkey('Ctrl+A:approvals');
          if (!isApprovalPanelOpen()) trackPanelOpen('approvals');
          toggleApprovalPanel();
        }
      }
      return;
    }

    // Hero selection 1–9 is the same active-session dock the HUD renders.
    // The 2D/3D view toggle moved to F2 (owner decision), so every digit
    // selects its dock slot again.
    if (/^[1-9]$/.test(e.key)) {
      const idx = parseInt(e.key, 10) - 1;
      const target = visibleSessionDock(
        activeSessionDock(state.getAllUnits(), externalSessionSnapshot()),
      )[idx];
      if (target) {
        trackHotkey(`${e.key}:select-session`);
        selectDockItem(target);
      }
      return;
    }

    // Space: cycle to idle hero
    if (e.key === ' ') {
      e.preventDefault();
      const heroes = heroBarRoster(state).filter((u) => u.state === 'idle');
      if (heroes.length === 0) return;
      const cur = state.selectedUnit;
      const idx = cur ? heroes.findIndex((h) => h.id === cur.id) : -1;
      const next = heroes[(idx + 1) % heroes.length]!;
      trackHotkey('Space:cycle-idle-hero');
      selectHero(next, renderer, state, bridge);
      return;
    }

    // Tab: cycle through every active session, including external sessions.
    if (e.key === 'Tab') {
      e.preventDefault();
      const dock = activeSessionDock(state.getAllUnits(), externalSessionSnapshot());
      if (dock.length === 0) return;
      const selectedKey = state.selectedUnit ? `own:${state.selectedUnit.id}` : lastDockKey;
      const idx = selectedKey
        ? dock.findIndex((item) => `${item.kind}:${item.key}` === selectedKey)
        : -1;
      const next = dock[(idx + 1) % dock.length]!;
      trackHotkey('Tab:cycle-session');
      selectDockItem(next);
      return;
    }

    // ,: focus camera on next idle unit (Age of Empires pattern)
    if (e.key === ',') {
      e.preventDefault();
      if (document.body.classList.contains('local-view')) return;
      const idle = sharedIdleFinder.nextIdle(state.getAllUnits());
      if (idle) {
        trackHotkey(',:find-idle');
        renderer.focusOnCoord(idle.coord);
        renderer.flashIdleHighlight(idle.coord);
      }
      return;
    }

    // Enter: toggle side panel
    if (e.key === 'Enter') {
      const unit = state.selectedUnit;
      if (!unit) return;
      trackHotkey('Enter:side-panel');
      if (!isSidePanelOpen()) trackPanelOpen('side-panel');
      if (isSidePanelOpen()) closeSidePanel();
      else void openSidePanel(unit);
      return;
    }

    // Modes & toggles
    switch (e.key.toLowerCase()) {
      case 'm':
        trackHotkey('M:move-mode');
        renderer.setActionMode('move');
        break;
      case 'b':
        trackHotkey('B:build-mode');
        renderer.setActionMode('build');
        break;
      case 'g':
        trackHotkey('G:grid');
        renderer.toggleGrid();
        break;
      case 'f':
        if (state.viewMode === 'local') {
          trackHotkey('F:local-debug');
          renderer.toggleLocalDebugOverlay();
        } else {
          trackHotkey('F:debug');
          renderer.toggleDebug();
        }
        break;
      case 'v':
        trackHotkey('V:fog');
        renderer.toggleFog();
        break;
      case 't':
        // La vista local es dueña de T (overlay de temperatura, localRenderer).
        if (document.body.classList.contains('local-view')) break;
        trackHotkey('T:terminal');
        if (!terminalPanel.isVisible()) trackPanelOpen('terminal');
        void terminalPanel.toggle();
        break;
      case 'p':
        // La vista local es dueña de P (overlay de energía, localRenderer).
        if (document.body.classList.contains('local-view')) break;
        trackHotkey('P:priority');
        if (!isPriorityPanelOpen()) trackPanelOpen('priority');
        togglePriorityPanel(state.getMissionQueue(), (missionId) => {
          state.dispatchMissionById(missionId);
        });
        break;
      case 'h':
        if (e.ctrlKey || e.altKey || e.metaKey) break;
        trackHotkey('H:ops-layer');
        toggleLayer('ops');
        break;
      case 'j':
        trackHotkey('J:task-assign');
        if (!isTaskAssignPanelOpen()) trackPanelOpen('task-assign');
        toggleTaskAssignPanel(
          () => state.getLocalUnits(),
          (unitId, task) => {
            state.setLocalUnitTask(unitId, task);
          },
        );
        break;
      case 'u':
        trackHotkey('U:unhide-all');
        state.unhideAllUnits();
        break;
      case 'k':
        // K: map editor (move cities, paint terrain, align nations, place, erase)
        if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) break;
        e.preventDefault();
        trackHotkey('K:map-editor');
        if (!isMapEditorOpen()) trackPanelOpen('map-editor');
        toggleMapEditor(renderer, state);
        break;
      case '?':
        trackHotkey('?:keyboard-help');
        toggleKeyboardHelp();
        break;
    }

    if (e.key === 'F2') {
      e.preventDefault();
      trackHotkey('F2:cycle-render-mode');
      toggleView();
    }

    if (e.key === 'F6') {
      e.preventDefault();
      trackHotkey('F6:kanban');
      toggleKanbanPanel();
    }

    if (e.key === 'F8') {
      e.preventDefault();
      trackHotkey('F8:agents');
      toggleAgentsPanel();
    }

    if (e.key === 'F9') {
      e.preventDefault();
      trackHotkey('F9:tasks');
      toggleTaskPanel();
    }

    if (e.key === 'F10') {
      e.preventDefault();
      trackHotkey('F10:log');
      toggleLogPanel();
    }

    if (e.key === 'F11') {
      e.preventDefault();
      trackHotkey('F11:settings');
      toggleSettingsPanel();
    }

    if (e.key === 'F12') {
      e.preventDefault();
      trackHotkey('F12:screenshot');
      takeScreenshot(renderer);
    }
  });
}

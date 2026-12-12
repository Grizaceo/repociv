// ─── RepoCiv — RTS HUD (DOM) ─────────────────────────────────────────────────
// Three quiet pieces that only show when they have something:
//   #rts-alerts     newest alerts from the bridge event bus, L or click to jump
//   #rts-groups     the control groups in use, click to select
//   #rts-selection  one card per selected agent + batch orders (2+ selected)
// All text goes through textContent. Data shaping lives in rts/hudModel.ts.

import type { GameState } from '../game.ts';
import type { Unit } from '../types.ts';
import type { CommandDraft, CommandResponse } from '../commandSchema.ts';
import { isCommandable, type RtsController } from '../rts/rtsController.ts';
import { agentCards, alertRows, formatAttention, SEVERITY_COLOR } from '../rts/hudModel.ts';
import { registerPoll } from './pollScheduler.ts';

export interface RtsHudDeps {
  cityName(unit: Unit): string;
  sendCommand(draft: CommandDraft): Promise<CommandResponse>;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function mountRtsHud(state: GameState, rts: RtsController, deps: RtsHudDeps): () => void {
  const alertsBox = el('aside');
  alertsBox.id = 'rts-alerts';
  alertsBox.setAttribute('aria-label', 'Alertas de agentes');
  const groupsBar = el('nav');
  groupsBar.id = 'rts-groups';
  groupsBar.setAttribute('aria-label', 'Grupos de control');
  const selectionBox = el('section');
  selectionBox.id = 'rts-selection';
  selectionBox.setAttribute('aria-label', 'Agentes seleccionados');
  document.body.append(alertsBox, groupsBar, selectionBox);

  // Batch composer state survives repaints; only the cards are rebuilt.
  const composer = el('form', 'rts-batch');
  const missionInput = el('input', 'rts-batch-input');
  missionInput.type = 'text';
  missionInput.placeholder = 'Misión para todo el grupo…';
  missionInput.setAttribute('aria-label', 'Misión en lote');
  const sendBtn = el('button', 'rts-btn rts-btn-primary');
  sendBtn.type = 'submit';
  const sleepBtn = el('button', 'rts-btn', 'Dormir');
  sleepBtn.type = 'button';
  const clearBtn = el('button', 'rts-btn', 'Soltar');
  clearBtn.type = 'button';
  const batchStatus = el('div', 'rts-batch-status');
  batchStatus.setAttribute('role', 'status');
  composer.append(missionInput, sendBtn, sleepBtn, clearBtn, batchStatus);
  let confirming = false;
  let sending = false;

  const commandableCount = () => rts.selectedUnits().filter(isCommandable).length;
  const paintSendButton = () => {
    const n = commandableCount();
    sendBtn.textContent = sending
      ? 'Enviando…'
      : confirming
        ? `Confirmar envío a ${n}`
        : `Enviar a ${n}`;
    sendBtn.disabled = sending || n === 0;
  };
  missionInput.addEventListener('input', () => {
    confirming = false;
    paintSendButton();
  });
  composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = missionInput.value.trim();
    if (!text || sending) return;
    // Two steps: the first press shows how many agents get it, the second sends.
    if (!confirming) {
      confirming = true;
      paintSendButton();
      return;
    }
    confirming = false;
    sending = true;
    paintSendButton();
    void rts
      .dispatchBatch(text, deps.sendCommand)
      .then((r) => {
        const parts = [`${r.queued} en cola`];
        if (r.waitingApproval) parts.push(`${r.waitingApproval} esperan aprobación (Ctrl+A)`);
        if (r.rejected.length) parts.push(`${r.rejected.length} rechazadas`);
        if (r.skipped.length) parts.push(`${r.skipped.length} omitidas (externas o subagentes)`);
        batchStatus.textContent = parts.join(' · ');
        if (r.rejected.length === 0) missionInput.value = '';
      })
      .finally(() => {
        sending = false;
        paintSendButton();
      });
  });
  sleepBtn.addEventListener('click', () => {
    const n = rts.sleepSelected();
    batchStatus.textContent = n ? `${n} agente(s) durmiendo` : 'Nada que dormir';
  });
  clearBtn.addEventListener('click', () => rts.clearSelection());

  const paintAlerts = () => {
    const all = rts.alerts.all();
    alertsBox.replaceChildren();
    if (all.length === 0) {
      alertsBox.hidden = true;
      return;
    }
    alertsBox.hidden = false;
    const pending = rts.alerts.pending().length;
    const head = el('div', 'rts-head');
    head.append(el('strong', '', `Alertas${pending ? ` (${pending})` : ''}`), el('kbd', '', 'L'));
    const list = el('ol', 'rts-alert-list');
    for (const row of alertRows(all, Date.now())) {
      const li = el('li');
      const btn = el('button', `rts-alert${row.attended ? ' is-attended' : ''}`);
      btn.type = 'button';
      btn.disabled = !row.jumpable && row.attended;
      btn.title = row.jumpable ? 'Ir al lugar del evento' : 'Sin ubicación en el mapa';
      const dot = el('span', 'rts-dot');
      dot.style.background = SEVERITY_COLOR[row.severity];
      btn.append(
        dot,
        el('span', 'rts-alert-title', row.title),
        el('span', 'rts-alert-detail', row.detail),
        el('span', 'rts-alert-age', row.age),
      );
      btn.addEventListener('click', () => {
        const alert = rts.alerts.all().find((a) => a.id === row.id);
        if (alert) rts.attendAlert(alert);
      });
      li.append(btn);
      list.append(li);
    }
    alertsBox.append(
      head,
      list,
      el('div', 'rts-metric', formatAttention(rts.alerts.attentionStats())),
    );
  };

  const paintGroups = () => {
    const exists = (id: string) => state.getUnit(id) !== undefined;
    const used = rts.groups.usedSlots();
    groupsBar.replaceChildren();
    groupsBar.hidden = used.length === 0;
    for (const slot of used) {
      const live = rts.groups.live(slot, exists).length;
      const btn = el('button', 'rts-group');
      btn.type = 'button';
      btn.title = `Grupo ${slot}: Alt+${slot} o Shift+${slot} (dos veces centra)`;
      btn.append(el('b', '', String(slot)), el('span', '', String(live)));
      if (live === 0) btn.classList.add('is-empty');
      btn.addEventListener('click', () => rts.selectGroup(slot));
      groupsBar.append(btn);
    }
  };

  const paintSelection = () => {
    const units = rts.selectedUnits();
    if (units.length < 2) {
      selectionBox.hidden = true;
      confirming = false;
      return;
    }
    selectionBox.hidden = false;
    const cards = agentCards(units, {
      cityName: deps.cityName,
      groupsOf: (id) => rts.groups.slotsOf(id),
      pendingAlertsFor: (id) => rts.alerts.pending().filter((a) => a.unitId === id),
      commandable: isCommandable,
      primaryId: state.selectedUnit?.id ?? null,
    });
    const grid = el('div', 'rts-cards');
    for (const card of cards) {
      const btn = el('button', `rts-card${card.primary ? ' is-primary' : ''}`);
      btn.type = 'button';
      if (card.alert) btn.style.borderColor = SEVERITY_COLOR[card.alert];
      const top = el('div', 'rts-card-top');
      top.append(el('span', 'rts-card-name', card.name));
      if (card.groups.length) top.append(el('span', 'rts-card-groups', card.groups.join('·')));
      const bar = el('div', 'rts-fatigue');
      const fill = el('div');
      fill.style.width = `${card.fatiguePct}%`;
      bar.append(fill);
      bar.title = `Contexto disponible ${card.fatiguePct}%`;
      btn.append(
        top,
        el('div', 'rts-card-state', card.state + (card.commandable ? '' : ' · externo')),
        el('div', 'rts-card-city', card.city),
        bar,
      );
      btn.addEventListener('click', () => {
        const unit = state.getUnit(card.id);
        if (!unit) return;
        // A card click focuses one agent without dropping the rest of the group.
        rts.focusUnit(unit);
      });
      grid.append(btn);
    }
    paintSendButton();
    const head = el('div', 'rts-head');
    head.append(el('strong', '', `${units.length} agentes`), el('kbd', '', 'Alt+Shift+1…9 guarda'));
    selectionBox.replaceChildren(head, grid, composer);
  };

  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paintAlerts();
      paintGroups();
      paintSelection();
    });
  };
  const offs = [
    rts.alerts.subscribe(schedule),
    rts.groups.subscribe(schedule),
    rts.selection.subscribe(schedule),
    // Ages, states and fatigue drift without events: a slow repaint keeps them honest.
    registerPoll('rts:hud', schedule, 1000, { immediate: true }),
  ];
  return () => {
    for (const off of offs) off();
    alertsBox.remove();
    groupsBar.remove();
    selectionBox.remove();
  };
}

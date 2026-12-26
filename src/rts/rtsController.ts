// ─── RepoCiv — RTS controller ────────────────────────────────────────────────
// The verbs of the RTS layer: select/assign control groups, jump to the newest
// alert, Shift+click multi-select and batch orders. Everything it touches comes
// in through RtsDeps, so it runs in tests without a canvas or a bridge.
//
// Key map (see docs/RTS.md):
//   Alt+1..9 / Shift+1..9   select control group (twice quickly: center camera)
//   Alt+Shift+1..9          assign the current selection to that group
//   L                       jump camera to the newest unattended alert
// Bare 1–9 stay the session dock and Ctrl+digit belongs to the browser.

import { axialRound, type Axial } from '../hex.ts';
import type { Unit } from '../types.ts';
import type { CommandDraft, CommandResponse } from '../commandSchema.ts';
import { buildExecuteAgentPayload } from '../ui/hudWiring/executeAgentPayload.ts';
import { isExternalAgentUnit } from '../externalAgents.ts';
import { ControlGroups, isGroupSlot, type GroupSlot } from './controlGroups.ts';
import { MultiSelection } from './selection.ts';
import { AlertQueue, type RtsAlert } from './alertQueue.ts';

export const DOUBLE_TAP_MS = 400;

export interface RtsKeyEvent {
  key: string;
  code?: string;
  altKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
  preventDefault(): void;
}

export interface RtsCity {
  id: string;
  name: string;
  repoPath?: string;
}

export interface RtsDeps {
  getUnit(id: string): Unit | undefined;
  selectedUnitId(): string | null;
  /** Make this the primary selection (unit panel, chat target). */
  selectPrimary(unit: Unit): void;
  focus(coord: Axial): void;
  flash(coord: Axial): void;
  log(msg: string, level: 'info' | 'warn' | 'success'): void;
  isMacroView(): boolean;
  cityOf(unit: Unit): RtsCity | null;
  setUnitState(id: string, state: Unit['state']): void;
  now(): number;
}

export type RtsAction =
  | { kind: 'select-group'; slot: GroupSlot; centered: boolean; count: number }
  | { kind: 'assign-group'; slot: GroupSlot; count: number }
  | { kind: 'jump-alert'; alert: RtsAlert | null };

/** Slot from a key event: physical digit row or numpad, else the key itself. */
export function slotFromEvent(e: Pick<RtsKeyEvent, 'key' | 'code'>): GroupSlot | null {
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code ?? '');
  const n = m ? Number(m[1]) : /^[1-9]$/.test(e.key) ? Number(e.key) : NaN;
  return isGroupSlot(n) ? n : null;
}

/** Hex closest to the mean position of a set of coords. */
export function centroid(coords: readonly Axial[]): Axial | null {
  if (coords.length === 0) return null;
  const q = coords.reduce((s, c) => s + c.q, 0) / coords.length;
  const r = coords.reduce((s, c) => s + c.r, 0) / coords.length;
  return axialRound({ q, r });
}

/** Agents that can take an order from this page (not external sessions). */
export function isCommandable(unit: Unit): boolean {
  return !isExternalAgentUnit(unit.id) && !unit.ephemeral;
}

export interface BatchResult {
  batchId: string;
  sent: number;
  queued: number;
  waitingApproval: number;
  rejected: { unit: string; reason: string }[];
  skipped: string[];
}

export class RtsController {
  private lastGroupTap: { slot: GroupSlot; at: number } | null = null;
  private batchSeq = 0;

  constructor(
    readonly groups: ControlGroups,
    readonly selection: MultiSelection,
    readonly alerts: AlertQueue,
    private deps: RtsDeps,
  ) {}

  private exists = (id: string) => this.deps.getUnit(id) !== undefined;

  /** Units in hand: the multi-selection, or the primary alone. */
  selectedUnits(): Unit[] {
    this.selection.prune(this.exists);
    const ids = this.selection.size() > 0 ? this.selection.get() : [this.deps.selectedUnitId()];
    return ids.map((id) => (id ? this.deps.getUnit(id) : undefined)).filter((u): u is Unit => !!u);
  }

  /** Returns true when the event was an RTS key (caller stops there). */
  handleKey(e: RtsKeyEvent): boolean {
    if (e.ctrlKey || e.metaKey) return false;
    const slot = slotFromEvent(e);
    if (slot !== null && (e.altKey || e.shiftKey)) {
      e.preventDefault();
      if (e.repeat) return true;
      if (e.altKey && e.shiftKey) this.assignGroup(slot);
      else this.selectGroup(slot);
      return true;
    }
    const isL = e.code ? e.code === 'KeyL' : e.key.toLowerCase() === 'l';
    if (isL && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) this.jumpToLatestAlert();
      return true;
    }
    return false;
  }

  assignGroup(slot: GroupSlot): RtsAction {
    const ids = this.selectedUnits().map((u) => u.id);
    if (ids.length === 0) {
      this.deps.log(`Grupo ${slot}: no hay agentes seleccionados`, 'warn');
      return { kind: 'assign-group', slot, count: 0 };
    }
    this.groups.assign(slot, ids);
    this.deps.log(`Grupo ${slot} ← ${ids.length} agente(s)`, 'success');
    return { kind: 'assign-group', slot, count: ids.length };
  }

  selectGroup(slot: GroupSlot): RtsAction {
    const units = this.groups
      .live(slot, this.exists)
      .map((id) => this.deps.getUnit(id)!)
      .filter(Boolean);
    const now = this.deps.now();
    const doubleTap =
      this.lastGroupTap?.slot === slot && now - this.lastGroupTap.at <= DOUBLE_TAP_MS;
    this.lastGroupTap = { slot, at: now };
    if (units.length === 0) {
      this.deps.log(`Grupo ${slot} vacío (Alt+Shift+${slot} para asignar)`, 'info');
      return { kind: 'select-group', slot, centered: false, count: 0 };
    }
    this.selection.set(units.map((u) => u.id));
    const current = this.deps.selectedUnitId();
    const primary = units.find((u) => u.id === current) ?? units[0]!;
    if (primary.id !== current) this.deps.selectPrimary(primary);
    let centered = false;
    if (doubleTap && this.deps.isMacroView()) {
      const c = centroid(units.map((u) => u.coord));
      if (c) {
        this.deps.focus(c);
        this.deps.flash(c);
        centered = true;
      }
    }
    return { kind: 'select-group', slot, centered, count: units.length };
  }

  /** L: newest unattended alert with a place on the map. */
  jumpToLatestAlert(): RtsAction {
    const alert = this.alerts.nextJumpTarget();
    if (!alert) {
      this.deps.log('Sin alertas pendientes', 'info');
      return { kind: 'jump-alert', alert: null };
    }
    this.attendAlert(alert);
    return { kind: 'jump-alert', alert };
  }

  /** Jump to one alert (L or a click in the alert list) and mark it attended. */
  attendAlert(alert: RtsAlert): void {
    if (alert.coord && this.deps.isMacroView()) {
      this.deps.focus(alert.coord);
      this.deps.flash(alert.coord);
    }
    const unit = alert.unitId ? this.deps.getUnit(alert.unitId) : undefined;
    if (unit) this.deps.selectPrimary(unit);
    this.alerts.attend(alert.id);
  }

  /** Look at one agent of the selection: camera, primary, its alerts attended. */
  focusUnit(unit: Unit): void {
    if (this.deps.isMacroView()) {
      this.deps.focus(unit.coord);
      this.deps.flash(unit.coord);
    }
    if (unit.id !== this.deps.selectedUnitId()) this.deps.selectPrimary(unit);
    this.alerts.attendUnit(unit.id);
  }

  /** Shift+click: add/remove one agent without moving the primary selection. */
  shiftClick(unit: Unit): void {
    const primary = this.deps.selectedUnitId();
    if (this.selection.size() === 0 && primary && primary !== unit.id) {
      this.selection.set([primary]);
    }
    this.selection.toggle(unit.id);
    if (!primary) this.deps.selectPrimary(unit);
  }

  /**
   * Ctrl+drag result. Replaces the selection (or adds to it with Shift). The
   * primary agent stays if it is inside; otherwise the first boxed agent
   * becomes primary, which opens its panel like a click would.
   */
  boxSelect(ids: readonly string[], additive: boolean): number {
    const found = ids.filter(this.exists);
    if (found.length === 0) return 0;
    const primary = this.deps.selectedUnitId();
    const base: string[] = [];
    if (additive) {
      base.push(...this.selection.get());
      if (base.length === 0 && primary) base.push(primary);
    }
    const next = [...new Set([...base, ...found])];
    if (!primary || !next.includes(primary)) {
      const first = this.deps.getUnit(found[0]!);
      if (first) this.deps.selectPrimary(first);
    }
    this.selection.set(next);
    this.deps.log(`▣ ${next.length} agente(s) seleccionados`, 'info');
    return next.length;
  }

  /** A plain click (or panel pick) on one agent: it becomes the whole selection. */
  primarySelected(unit: Unit | null): void {
    if (!unit) {
      this.selection.clear();
      return;
    }
    this.selection.set([unit.id]);
    this.alerts.attendUnit(unit.id);
  }

  clearSelection(): void {
    this.selection.clear();
  }

  /** Locally put every selected agent to sleep (same as the context menu's Dormir). */
  sleepSelected(): number {
    const units = this.selectedUnits().filter(isCommandable);
    for (const u of units) this.deps.setUnitState(u.id, 'sleeping');
    if (units.length > 0) this.deps.log(`💤 ${units.length} agente(s) a dormir`, 'info');
    return units.length;
  }

  /** One execute_agent draft per selected agent; each goes through /commands. */
  buildBatch(mission: string): { batchId: string; drafts: CommandDraft[]; skipped: string[] } {
    const batchId = `batch-${this.deps.now().toString(36)}-${++this.batchSeq}`;
    const units = this.selectedUnits();
    const ok = units.filter(isCommandable);
    const skipped = units.filter((u) => !isCommandable(u)).map((u) => u.id);
    const drafts = ok.map((u, i) => {
      const payload = buildExecuteAgentPayload(
        this.deps.cityOf(u),
        u.id,
        mission,
        '',
        '',
        '',
        u.type,
      );
      payload['batchId'] = batchId;
      payload['batchIndex'] = i;
      payload['batchSize'] = ok.length;
      return {
        type: 'execute_agent' as const,
        target: u.id,
        payload,
        created_by: 'rts_batch',
      };
    });
    return { batchId, drafts, skipped };
  }

  /**
   * Send a batch. Every draft goes through the bridge's normal /commands path,
   * so its policy decides per command whether it waits for approval — the RTS
   * layer never approves anything itself.
   */
  async dispatchBatch(
    mission: string,
    send: (draft: CommandDraft) => Promise<CommandResponse>,
  ): Promise<BatchResult> {
    const text = mission.trim();
    const { batchId, drafts, skipped } = this.buildBatch(text);
    const result: BatchResult = {
      batchId,
      sent: 0,
      queued: 0,
      waitingApproval: 0,
      rejected: [],
      skipped,
    };
    if (!text || drafts.length === 0) return result;
    const responses = await Promise.all(
      drafts.map((d) =>
        send(d).catch((err: unknown): CommandResponse => ({
          ok: false,
          status: 'failed',
          commandId: '',
          reason: String(err),
        })),
      ),
    );
    responses.forEach((res, i) => {
      const unit = drafts[i]!.target;
      result.sent++;
      if (!res.ok) {
        result.rejected.push({ unit, reason: res.reason ?? res.status });
        return;
      }
      if (res.status === 'waiting_approval') {
        result.waitingApproval++;
        return;
      }
      result.queued++;
      this.deps.setUnitState(unit, 'working');
    });
    this.deps.log(
      `Orden en lote a ${result.sent}: ${result.queued} en cola, ${result.waitingApproval} esperan aprobación, ${result.rejected.length} rechazadas`,
      result.rejected.length > 0 ? 'warn' : 'success',
    );
    return result;
  }
}

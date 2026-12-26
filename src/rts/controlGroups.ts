// ─── RepoCiv — RTS control groups ────────────────────────────────────────────
// Nine numbered groups of agent ids, like an RTS player's 1–9. Pure state: the
// keyboard wiring lives in rtsKeys.ts and the camera in the renderer.
//
// Groups store ids, not Unit objects, so a group survives reloads (persisted
// to localStorage) and simply skips members that are not on the map right now.

export const GROUP_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
export type GroupSlot = (typeof GROUP_SLOTS)[number];

const STORAGE_KEY = 'repociv.rts.groups.v1';

export interface GroupStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function isGroupSlot(n: number): n is GroupSlot {
  return Number.isInteger(n) && n >= 1 && n <= 9;
}

export class ControlGroups {
  private groups = new Map<GroupSlot, string[]>();
  private listeners = new Set<() => void>();

  constructor(private storage: GroupStorage | null = null) {
    this.load();
  }

  /** Replace a group with these ids (order kept, duplicates dropped). */
  assign(slot: GroupSlot, ids: readonly string[]): void {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) this.groups.delete(slot);
    else this.groups.set(slot, unique);
    this.changed();
  }

  /** Add ids to a group without removing its current members. */
  add(slot: GroupSlot, ids: readonly string[]): void {
    this.assign(slot, [...(this.groups.get(slot) ?? []), ...ids]);
  }

  get(slot: GroupSlot): readonly string[] {
    return this.groups.get(slot) ?? [];
  }

  /** Members that still exist according to `exists` (the map is the truth). */
  live(slot: GroupSlot, exists: (id: string) => boolean): string[] {
    return this.get(slot).filter(exists);
  }

  /** Every slot an agent belongs to, ascending. */
  slotsOf(id: string): GroupSlot[] {
    return GROUP_SLOTS.filter((slot) => this.groups.get(slot)?.includes(id));
  }

  /** Non-empty slots, ascending. */
  usedSlots(): GroupSlot[] {
    return GROUP_SLOTS.filter((slot) => (this.groups.get(slot)?.length ?? 0) > 0);
  }

  clear(slot: GroupSlot): void {
    if (this.groups.delete(slot)) this.changed();
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private changed(): void {
    this.save();
    for (const cb of this.listeners) cb();
  }

  private load(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) {
        const slot = Number(key);
        if (!isGroupSlot(slot) || !Array.isArray(value)) continue;
        const ids = value.filter((v): v is string => typeof v === 'string' && v.length > 0);
        if (ids.length > 0) this.groups.set(slot, [...new Set(ids)]);
      }
    } catch {
      // Corrupt storage: start empty rather than break the HUD.
      this.groups.clear();
    }
  }

  private save(): void {
    if (!this.storage) return;
    try {
      const out: Record<string, string[]> = {};
      for (const [slot, ids] of this.groups) out[String(slot)] = ids;
      this.storage.setItem(STORAGE_KEY, JSON.stringify(out));
    } catch {
      // Quota or private mode: groups still work for this page.
    }
  }
}

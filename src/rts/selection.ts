// ─── RepoCiv — RTS multi-selection ───────────────────────────────────────────
// The set of agents the player has in hand. GameState keeps one selected unit
// (the "primary", which drives the unit panel and chat); this set sits next to
// it so group orders can reach several agents without changing that contract.

export class MultiSelection {
  private ids: string[] = [];
  private listeners = new Set<(ids: readonly string[]) => void>();

  get(): readonly string[] {
    return this.ids;
  }

  has(id: string): boolean {
    return this.ids.includes(id);
  }

  size(): number {
    return this.ids.length;
  }

  set(ids: readonly string[]): void {
    const next = [...new Set(ids.filter(Boolean))];
    if (next.length === this.ids.length && next.every((id, i) => id === this.ids[i])) return;
    this.ids = next;
    this.emit();
  }

  /** Shift+click: add when absent, remove when present. Returns true if added. */
  toggle(id: string): boolean {
    if (this.has(id)) {
      this.set(this.ids.filter((x) => x !== id));
      return false;
    }
    this.set([...this.ids, id]);
    return true;
  }

  /** Drop members the map no longer has (despawned agents). */
  prune(exists: (id: string) => boolean): void {
    const kept = this.ids.filter(exists);
    if (kept.length !== this.ids.length) this.set(kept);
  }

  clear(): void {
    this.set([]);
  }

  subscribe(cb: (ids: readonly string[]) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb(this.ids);
  }
}

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Minimal DOM stand-in (vitest runs in node here): just what layerToggle uses.
type Listener = (e: { target?: unknown; stopPropagation(): void }) => void;
class FakeEl {
  id = '';
  className = '';
  textContent = '';
  type = '';
  checked = false;
  hidden = false;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  attrs: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  classList = {
    set: new Set<string>(),
    toggle: (c: string, on: boolean) =>
      on ? this.classList.set.add(c) : this.classList.set.delete(c),
  };
  append(...els: FakeEl[]) {
    for (const el of els) {
      el.parent = this;
      this.children.push(el);
    }
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  addEventListener(t: string, fn: Listener) {
    (this.listeners[t] ??= []).push(fn);
  }
  removeEventListener(t: string, fn: Listener) {
    this.listeners[t] = (this.listeners[t] ?? []).filter((f) => f !== fn);
  }
  fire(t: string, target: unknown = this) {
    for (const fn of this.listeners[t] ?? []) fn({ target, stopPropagation() {} });
  }
  getBoundingClientRect() {
    return { right: 900, top: 500 };
  }
  find(pred: (e: FakeEl) => boolean): FakeEl | undefined {
    if (pred(this)) return this;
    for (const c of this.children) {
      const hit = c.find(pred);
      if (hit) return hit;
    }
    return undefined;
  }
}

const body = new FakeEl();
const doc = new FakeEl();
vi.stubGlobal('document', {
  body,
  createElement: () => new FakeEl(),
  addEventListener: (t: string, fn: Listener) => doc.addEventListener(t, fn),
  removeEventListener: (t: string, fn: Listener) => doc.removeEventListener(t, fn),
});
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800 });

const { mountLayerToggle } = await import('./layerToggle.ts');
const { isLayerVisible, resetLayers, setLayer } = await import('../layers.ts');

describe('mountLayerToggle', () => {
  let btn: FakeEl;
  let off: () => void;
  beforeEach(() => {
    resetLayers();
    btn = new FakeEl();
    off = mountLayerToggle(btn as unknown as HTMLElement);
  });
  afterEach(() => off());

  const popover = () => body.find((e) => e.id === 'layer-popover')!;

  it('abre el panel sobre el botón y lo cierra con un segundo clic', () => {
    expect(popover().hidden).toBe(true);
    btn.fire('click');
    expect(popover().hidden).toBe(false);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(popover().style['right']).toBe('100px');
    expect(popover().style['bottom']).toBe('306px');
    btn.fire('click');
    expect(popover().hidden).toBe(true);
  });

  it('se cierra al hacer clic fuera', () => {
    btn.fire('click');
    doc.fire('click', new FakeEl());
    expect(popover().hidden).toBe(true);
  });

  it('las casillas cambian la capa y siguen sus cambios', () => {
    const ops = body.find((e) => e.dataset['layer'] === 'ops')!;
    expect(ops.checked).toBe(false);
    ops.checked = true;
    ops.fire('change');
    expect(isLayerVisible('ops')).toBe(true);
    setLayer('ops', false);
    expect(ops.checked).toBe(false);
  });

  it('al desmontar quita el panel', () => {
    off();
    expect(body.find((e) => e.id === 'layer-popover')).toBeUndefined();
    off = () => {};
  });
});

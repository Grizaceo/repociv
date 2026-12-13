#!/usr/bin/env node
/**
 * RepoCiv — boot and frame timings in a real Chromium.
 *
 * `npm run perf` measures RepoCiv's own per-frame CPU work in Node. This
 * script measures what a person feels: how long the page takes to show and
 * to become usable, and how smooth the map is while idle and while you pan
 * and zoom. Run it against the app that is already running (npm run dev or
 * the installed service), once on the old branch and once on the new one,
 * then compare.
 *
 * Usage:
 *   node scripts/perf/browser-frames.mjs                       # print a table
 *   node scripts/perf/browser-frames.mjs --out before.json     # also save it
 *   node scripts/perf/browser-frames.mjs --compare before.json # table + diff
 *
 * Options:
 *   --url <base>        app address (default PLAYWRIGHT_BASE_URL or http://localhost:5273)
 *   --renderers a,b     flat,webgl by default
 *   --pacer off,on      pacer modes to try (default off,on; "on" = ?pacer=on)
 *   --seconds <n>       seconds per phase, idle and interaction (default 6)
 *   --runs <n>          repeat each scenario and keep the median (default 3)
 *   --headless          run without a window (GPU numbers are less realistic)
 *
 * It uses your real repo selection and never writes to the bridge: it only
 * loads the page, moves the mouse over the map and scrolls the wheel.
 * Chromium is the system one when present (/usr/bin/chromium on Omarchy),
 * else PLAYWRIGHT_CHROMIUM_PATH, else Playwright's own.
 */
import { chromium } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

// ─── Arguments ───────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
function opt(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}
const baseURL = opt('url', process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:5273');
const renderers = opt('renderers', 'flat,webgl').split(',').filter(Boolean);
const pacerModes = opt('pacer', 'off,on').split(',').filter(Boolean);
const seconds = Math.max(1, Number(opt('seconds', '6')));
const runs = Math.max(1, Number(opt('runs', '3')));
const outPath = opt('out', null);
const comparePath = opt('compare', null);
const headless = argv.includes('--headless');

const SYSTEM_CHROMIUM = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
];
const executablePath =
  (process.env.PLAYWRIGHT_CHROMIUM_PATH && existsSync(process.env.PLAYWRIGHT_CHROMIUM_PATH)
    ? process.env.PLAYWRIGHT_CHROMIUM_PATH
    : undefined) ?? SYSTEM_CHROMIUM.find((p) => existsSync(p));

// ─── Page-side probes ────────────────────────────────────────────────────────
// Installed before any app code runs. Records every animation frame and every
// long task (main thread busy > 50 ms) once window.__perf.recording is true.
function installProbes() {
  const perf = { recording: false, frames: [], longTasks: [] };
  window.__perf = perf;
  const tick = (t) => {
    if (perf.recording) perf.frames.push(t);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((list) => {
      if (!perf.recording) return;
      for (const e of list.getEntries()) perf.longTasks.push(e.duration);
    }).observe({ type: 'longtask', buffered: false });
  } catch {
    /* longtask not supported: counts stay empty */
  }
  // Skip the first-run tour and the Hermes banner so they never cover the map.
  try {
    localStorage.setItem('repociv:tour-seen:v1', '1');
    sessionStorage.setItem('repociv:hermes-banner-dismissed', '1');
  } catch {
    /* storage blocked: the run continues */
  }
}

function quantile(sorted, q) {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
}
function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
}
function summarizeFrames(frames, longTasks) {
  const deltas = [];
  for (let i = 1; i < frames.length; i++) deltas.push(frames[i] - frames[i - 1]);
  const sorted = [...deltas].sort((a, b) => a - b);
  const span = frames.length > 1 ? frames[frames.length - 1] - frames[0] : 0;
  return {
    fps: span > 0 ? ((frames.length - 1) * 1000) / span : 0,
    p50: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    p99: quantile(sorted, 0.99),
    worst: sorted.length ? sorted[sorted.length - 1] : 0,
    // A frame over 33 ms is a visible stutter at 60 Hz (two refreshes missed).
    stutterPct: deltas.length ? (100 * deltas.filter((d) => d > 33.4).length) / deltas.length : 0,
    longTasks: longTasks.length,
    longTaskMs: longTasks.reduce((a, b) => a + b, 0),
  };
}

async function cpuMetrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  return {
    task: m.TaskDuration ?? 0,
    script: m.ScriptDuration ?? 0,
    layout: m.LayoutDuration ?? 0,
  };
}

async function recordPhase(page, cdp, act) {
  const before = await cpuMetrics(cdp);
  await page.evaluate(() => {
    window.__perf.frames.length = 0;
    window.__perf.longTasks.length = 0;
    window.__perf.recording = true;
  });
  const t0 = Date.now();
  await act();
  const wall = (Date.now() - t0) / 1000;
  const { frames, longTasks } = await page.evaluate(() => {
    window.__perf.recording = false;
    return { frames: window.__perf.frames.slice(), longTasks: window.__perf.longTasks.slice() };
  });
  const after = await cpuMetrics(cdp);
  return {
    ...summarizeFrames(frames, longTasks),
    // Main-thread busy share of wall time: lower means more room for the rest.
    cpuPct: (100 * (after.task - before.task)) / wall,
    scriptPct: (100 * (after.script - before.script)) / wall,
    layoutPct: (100 * (after.layout - before.layout)) / wall,
  };
}

async function runScenario(browser, renderer, pacer) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(installProbes);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');

  const q = new URLSearchParams({ renderer });
  if (pacer === 'on') q.set('pacer', 'on');
  const t0 = Date.now();
  await page.goto(`${baseURL}/?${q}`, { waitUntil: 'domcontentloaded' });
  await page.locator('#loading-screen').waitFor({ state: 'hidden', timeout: 60_000 });
  // First-run repo picker: accept what is already selected.
  for (let i = 0; i < 2; i++) {
    if (
      !(await page
        .locator('#repo-onboarding')
        .isVisible()
        .catch(() => false))
    )
      break;
    await page.locator('#repo-onboarding-next').click();
    await page.waitForTimeout(300);
  }
  await page.locator('#main-canvas').waitFor({ state: 'visible', timeout: 60_000 });
  const usableMs = Date.now() - t0;

  const boot = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    const res = performance.getEntriesByType('resource');
    const js = res.filter((r) => r.initiatorType === 'script' || /\.m?js(\?|$)/.test(r.name));
    return {
      ttfb: nav ? nav.responseStart : 0,
      domContentLoaded: nav ? nav.domContentLoadedEventEnd : 0,
      fcp: fcp ? fcp.startTime : 0,
      jsKB: js.reduce((a, r) => a + (r.transferSize || r.encodedBodySize || 0), 0) / 1024,
      requests: res.length,
    };
  });

  await page.waitForTimeout(1500); // let lazy chunks and the first world draw settle
  const idle = await recordPhase(page, cdp, () => page.waitForTimeout(seconds * 1000));

  const box = await page.locator('#main-canvas').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const interact = await recordPhase(page, cdp, async () => {
    const end = Date.now() + seconds * 1000;
    let k = 0;
    await page.mouse.move(cx, cy);
    while (Date.now() < end) {
      // Pan with a drag, then zoom in and out with the wheel: the RTS gesture.
      await page.mouse.down();
      for (let s = 0; s < 12; s++) {
        const a = ((k * 12 + s) / 24) * Math.PI;
        await page.mouse.move(cx + Math.cos(a) * 220, cy + Math.sin(a) * 140, { steps: 2 });
      }
      await page.mouse.up();
      await page.mouse.wheel(0, k % 2 ? 240 : -240);
      await page.waitForTimeout(120);
      k++;
    }
  });

  await context.close();
  return { usableMs, boot, idle, interact };
}

function medianOf(results, pick) {
  return median(results.map(pick));
}
function collapse(results) {
  const keys = (o) => Object.keys(o);
  const out = { usableMs: medianOf(results, (r) => r.usableMs), boot: {}, idle: {}, interact: {} };
  for (const k of keys(results[0].boot)) out.boot[k] = medianOf(results, (r) => r.boot[k]);
  for (const ph of ['idle', 'interact'])
    for (const k of keys(results[0][ph])) out[ph][k] = medianOf(results, (r) => r[ph][k]);
  return out;
}

const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '-');
function row(label, cur, prev, d = 1, lowerIsBetter = true) {
  let diff = '';
  if (prev !== undefined && Number.isFinite(prev) && prev !== 0) {
    const pct = ((cur - prev) / Math.abs(prev)) * 100;
    const better = lowerIsBetter ? pct < 0 : pct > 0;
    diff = `  (${fmt(prev, d)} → ${pct >= 0 ? '+' : ''}${fmt(pct, 0)}%${Math.abs(pct) >= 5 ? (better ? ' mejor' : ' peor') : ''})`;
  }
  return `    ${label.padEnd(30)} ${fmt(cur, d).padStart(9)}${diff}`;
}

function printScenario(name, s, p) {
  console.log(`\n${name}`);
  console.log(row('listo para usar (ms)', s.usableMs, p?.usableMs, 0));
  console.log(row('primer pintado FCP (ms)', s.boot.fcp, p?.boot.fcp, 0));
  console.log(row('DOM listo (ms)', s.boot.domContentLoaded, p?.boot.domContentLoaded, 0));
  console.log(row('JavaScript bajado (KB)', s.boot.jsKB, p?.boot.jsKB, 0));
  for (const [ph, label] of [
    ['idle', 'quieto'],
    ['interact', 'moviendo el mapa'],
  ]) {
    const c = s[ph];
    const o = p?.[ph];
    console.log(`  ${label}:`);
    console.log(row('cuadros por segundo', c.fps, o?.fps, 1, false));
    console.log(row('cuadro típico p50 (ms)', c.p50, o?.p50));
    console.log(row('cuadro lento p95 (ms)', c.p95, o?.p95));
    console.log(row('peor cuadro (ms)', c.worst, o?.worst));
    console.log(row('tirones (% cuadros >33 ms)', c.stutterPct, o?.stutterPct));
    console.log(row('tareas largas (ms en total)', c.longTaskMs, o?.longTaskMs, 0));
    console.log(row('CPU hilo principal (%)', c.cpuPct, o?.cpuPct));
  }
}

const browser = await chromium.launch({
  headless,
  executablePath,
  args: ['--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
console.log(
  `RepoCiv perf en ${baseURL} · Chromium ${browser.version()}${executablePath ? ` (${executablePath})` : ''} · ${runs} corridas × ${seconds}s por fase${headless ? ' · sin ventana' : ''}`,
);
const report = {
  url: baseURL,
  chromium: browser.version(),
  when: new Date().toISOString(),
  scenarios: {},
};
try {
  for (const renderer of renderers) {
    for (const pacer of pacerModes) {
      const name = `${renderer} · pacer ${pacer}`;
      const results = [];
      for (let i = 0; i < runs; i++) {
        process.stdout.write(`  ${name}: corrida ${i + 1}/${runs}\r`);
        results.push(await runScenario(browser, renderer, pacer));
      }
      report.scenarios[name] = collapse(results);
    }
  }
} finally {
  await browser.close();
}

const previous = comparePath ? JSON.parse(readFileSync(comparePath, 'utf8')) : null;
for (const [name, s] of Object.entries(report.scenarios)) {
  printScenario(name, s, previous?.scenarios?.[name]);
}
if (outPath) {
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nGuardado en ${outPath}`);
}

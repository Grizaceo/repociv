// ─── RepoCiv — Vite Plugin ───────────────────────────────────────────────────
// Extracted from vite.config.ts to keep the config file lean.
// Provides:
//   - /api/repos          — workspace scan
//   - /api/repos/refresh  — cache invalidation
//   - /api/map-root       — GET/POST map root
//   - /api/map-root/pick  — system folder dialog
//   - /api/repo/pick      — pick individual repo
//   - /api/repo/inspect   — inspect arbitrary path
//   - /api/git/:name      — git status
//   - /api/files/:name    — file listing
//   - /api/city-status    — skill freshness and last session per city
//   - /event POST         — bridge event relay → Vite HMR WS

import type { Plugin, Connect } from 'vite';
import { timingSafeEqual } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { readdirSync, statSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';
import { homedir, platform } from 'node:os';
import { promisify } from 'node:util';
import type { ScannedRepo } from '../src/map.ts';
import type { Tile } from '../src/types.ts';
import {
  addRepoSelection,
  decodeRepoId,
  encodeRepoId,
  ensureRoot,
  loadState,
  removeRepoSelection,
  repoExists,
  saveState,
  setRootSelection,
  summarizeState,
} from './repoRootsState.ts';
import skipDirsJson from '../shared/skip-dirs.json' with { type: 'json' };

// ─── Types ───────────────────────────────────────────────────────────────────



// ─── Path helpers ─────────────────────────────────────────────────────────────

export const SKIP_DIRS = new Set(skipDirsJson);

export function expandUser(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

// ─── Repo scanning ────────────────────────────────────────────────────────────

export async function scanRepoPath(repoPath: string, rootPath?: string): Promise<ScannedRepo> {
  const resolvedRepoPath = resolve(repoPath);
  const exts: Record<string, number> = {};
  const population = countFiles(resolvedRepoPath, exts);
  const { commits, days, hasGit } = await gitStats(resolvedRepoPath);
  return {
    name: basename(resolvedRepoPath),
    path: encodeRepoId(resolvedRepoPath),
    repoPath: resolvedRepoPath,
    rootPath: rootPath ? resolve(rootPath) : undefined,
    population,
    extensions: exts,
    gold: commits,
    lastCommitDays: days,
    isLegacy: days > 180,
    hasGit,
  };
}

export function countFiles(dir: string, exts: Record<string, number>, depth = 0): number {
  if (depth > 6) return 0;
  let total = 0;
  try {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry) || entry.startsWith('.')) continue;
      const full = join(dir, entry);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) {
        total += countFiles(full, exts, depth + 1);
      } else if (st.isFile()) {
        total++;
        const dot = entry.lastIndexOf('.');
        if (dot > 0) {
          const ext = entry.slice(dot + 1).toLowerCase();
          if (ext.length <= 6) exts[ext] = (exts[ext] ?? 0) + 1;
        }
      }
    }
  } catch { /* unreadable */ }
  return total;
}

/** Run a binary with an argv array and return trimmed stdout, or '' on any
 *  failure. Replaces the old shell-string pattern (`cmd ... 2>/dev/null ||
 *  true`): with no shell there is nothing to quote, so a path or a
 *  query-string value can never become part of the command. */
function runOut(executable: string, args: string[]): string {
  try {
    return execFileSync(executable, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

const execFileAsync = promisify(execFile);

/** Async: git runs for every repo at once instead of holding the server one by one. */
export async function gitStats(repo: string): Promise<{ commits: number; days: number; hasGit: boolean }> {
  if (!existsSync(join(repo, '.git'))) return { commits: 0, days: 999, hasGit: false };
  const git = (...args: string[]) =>
    execFileAsync('git', ['-C', repo, ...args]).then((r) => parseInt(r.stdout, 10) || 0, () => 0);
  const [commits, lastTs] = await Promise.all([
    git('rev-list', '--count', 'HEAD'),
    git('log', '-1', '--format=%ct'),
  ]);
  const days = lastTs === 0 ? 999 : Math.floor((Date.now() / 1000 - lastTs) / 86400);
  return { commits, days, hasGit: true };
}

export function makeScanWorkspace(getMapRoot: () => string, getMapRoots?: () => string[]) {
  let cachedRepos: Promise<ScannedRepo[]> | null = null;
  let cachedRootsKey: string | null = null;
  let cwdReal: string | null = null;
  try {
    cwdReal = realpathSync(process.cwd());
  } catch {
    cwdReal = resolve(process.cwd());
  }

  async function scanSingleRoot(mapRoot: string): Promise<ScannedRepo[]> {
    const repos: Promise<ScannedRepo>[] = [];
    if (!existsSync(mapRoot)) return [];
    for (const entry of readdirSync(mapRoot)) {
      const full = join(mapRoot, entry);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (!st.isDirectory()) continue;
      if (entry.startsWith('.')) continue;
      try {
        if (cwdReal && realpathSync(full) === cwdReal) continue;
      } catch {
        /* skip compare */
      }
      if (entry === 'repociv') continue;
      repos.push(scanRepoPath(full, mapRoot));
    }
    return Promise.all(repos);
  }

  async function scanRoots(roots: string[]): Promise<ScannedRepo[]> {
    const byPath = new Map<string, ScannedRepo>();
    for (const repo of (await Promise.all(roots.map(scanSingleRoot))).flat()) {
      const key = repo.repoPath ?? repo.path;
      if (!byPath.has(key)) byPath.set(key, repo);
    }
    return [...byPath.values()];
  }

  function scanWorkspace(): Promise<ScannedRepo[]> {
    // Multi-root: scan all roots and deduplicate by resolved path
    const roots = getMapRoots ? getMapRoots() : [getMapRoot()];
    const rootsKey = roots.slice().sort().join('\0');
    if (cachedRepos && cachedRootsKey === rootsKey) return cachedRepos;
    cachedRootsKey = rootsKey;
    cachedRepos = scanRoots(roots);
    return cachedRepos;
  }

  return {
    scanWorkspace,
    clearCache: () => {
      cachedRepos = null;
      cachedRootsKey = null;
    },
  };
}

// ─── Request body helper ──────────────────────────────────────────────────────

export function readRequestBody(req: Connect.IncomingMessage): Promise<string> {
  return new Promise((resolveBody) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    req.on('end', () => resolveBody(body));
  });
}

// ─── System folder dialog ─────────────────────────────────────────────────────

function convertWindowsPathToWsl(path: string): string {
  const normalized = path.replace(/\r/g, '').trim();
  try {
    return execFileSync('wslpath', ['-u', normalized], { encoding: 'utf8' }).trim();
  } catch {
    const driveMatch = /^([a-zA-Z]):[\\/](.*)$/.exec(normalized);
    if (!driveMatch) return normalized;
    const drive = driveMatch[1].toLowerCase();
    const tail = driveMatch[2].replace(/\\/g, '/');
    return `/mnt/${drive}/${tail}`;
  }
}

function tryPickWithCommand(executable: string, args: string[]): string | null {
  const output = runOut(executable, args);
  return output.length > 0 ? output : null;
}

function canRunCommand(binary: string): boolean {
  try {
    if (binary.endsWith('.exe')) {
      execFileSync(binary, ['-NoProfile', '-Command', 'exit'], { stdio: 'ignore' });
    } else {
      execFileSync('which', [binary], { stdio: 'ignore' });
    }
    return true;
  } catch {
    return false;
  }
}

function buildEncodedPowershellArgs(script: string): string[] {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return ['-NoProfile', '-STA', '-EncodedCommand', encoded];
}

function tryPickWithWindowsDialog(executable: string): string | null {
  const commands = [
    buildEncodedPowershellArgs(
      [
        'Add-Type -AssemblyName System.Windows.Forms',
        'Add-Type -TypeDefinition "using System; using System.Runtime.InteropServices; public static class WinFg { [DllImport(\\"user32.dll\\")] public static extern bool AllowSetForegroundWindow(uint pid); [DllImport(\\"user32.dll\\")] public static extern bool SetForegroundWindow(IntPtr h); }"',
        '$hostForm = New-Object System.Windows.Forms.Form',
        '$hostForm.TopMost = $true',
        '$hostForm.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
        '$hostForm.Width = 1',
        '$hostForm.Height = 1',
        '$hostForm.Show()',
        '[WinFg]::AllowSetForegroundWindow([uint]0xFFFFFFFF)',
        '[WinFg]::SetForegroundWindow($hostForm.Handle)',
        '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
        '$f.UseDescriptionForTitle = $true',
        '$f.Description = "Selecciona una carpeta"',
        '$picked = $null',
        'if ($f.ShowDialog($hostForm) -eq [System.Windows.Forms.DialogResult]::OK) { $picked = $f.SelectedPath }',
        '$hostForm.Close()',
        '$hostForm.Dispose()',
        'if ($picked -ne $null) { $picked }',
      ].join('; '),
    ),
    buildEncodedPowershellArgs(
      [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$shell = New-Object -ComObject Shell.Application',
        '$folder = $shell.BrowseForFolder(0, "Selecciona la carpeta raiz del mapa", 0, 0)',
        'if ($folder -ne $null) { $folder.Self.Path }',
      ].join('; '),
    ),
  ];
  for (const args of commands) {
    const picked = tryPickWithCommand(executable, args);
    if (picked) return picked;
  }
  return null;
}

export function pickFolderWithSystemDialog(): string {
  const os = platform();
  if (os === 'darwin') {
    const output = execFileSync(
      'osascript',
      ['-e', 'POSIX path of (choose folder with prompt "Selecciona la carpeta raiz del mapa")'],
      { encoding: 'utf8' },
    ).trim();
    if (!output) throw new Error('Dialogo cancelado');
    return output;
  }

  if (os === 'win32') {
    const output = tryPickWithWindowsDialog('powershell');
    if (!output) throw new Error('Dialogo cancelado');
    return output;
  }

  // In WSL, prefer native Windows folder picker first for faster UX.
  if (canRunCommand('powershell.exe')) {
    const windowsPicked = tryPickWithWindowsDialog('powershell.exe');
    if (windowsPicked) return convertWindowsPathToWsl(windowsPicked);
  }

  const linuxCandidateCommands: Array<{ executable: string; args: string[] }> = [];
  if (canRunCommand('zenity')) {
    linuxCandidateCommands.push({
      executable: 'zenity',
      args: ['--file-selection', '--directory', '--title=Selecciona la carpeta raiz del mapa'],
    });
  }
  if (canRunCommand('kdialog')) {
    linuxCandidateCommands.push({
      executable: 'kdialog',
      args: ['--getexistingdirectory', homedir(), 'Selecciona la carpeta raiz del mapa'],
    });
  }

  for (const { executable, args } of linuxCandidateCommands) {
    const picked = tryPickWithCommand(executable, args);
    if (picked) return picked;
  }

  if (canRunCommand('powershell.exe')) {
    const windowsPicked = tryPickWithWindowsDialog('powershell.exe');
    if (windowsPicked) return convertWindowsPathToWsl(windowsPicked);
  }

  throw new Error(
    'No hay dialogo de carpetas disponible. Instala zenity/kdialog o usa WSL con powershell.exe.',
  );
}

export function resolveRepoPathFromId(repoIdOrPath: string, currentMapRoot: string): string | null {
  const decodedRaw = decodeURIComponent(repoIdOrPath);
  const decodedId = decodeRepoId(decodedRaw);
  if (decodedId && repoExists(decodedId)) return resolve(decodedId);
  if (decodedRaw.startsWith('/') || decodedRaw.startsWith('~')) {
    const direct = resolve(expandUser(decodedRaw));
    if (repoExists(direct)) return direct;
    return null;
  }
  // Plain ids are single folder names under the active root — reject traversal.
  if (decodedRaw.includes('/') || decodedRaw.includes('\\') || decodedRaw.includes('..')) {
    return null;
  }
  const legacy = join(currentMapRoot, decodedRaw);
  if (repoExists(legacy)) return resolve(legacy);
  return null;
}

async function scanSelectedRepos(state: ReturnType<typeof loadState>): Promise<ScannedRepo[]> {
  const seen = new Set<string>();
  const repos: Promise<ScannedRepo>[] = [];
  for (const [rootPath, entry] of Object.entries(state.roots)) {
    for (const repoPath of entry.selectedRepoPaths) {
      const resolvedRepoPath = resolve(repoPath);
      if (seen.has(resolvedRepoPath) || !repoExists(resolvedRepoPath)) continue;
      seen.add(resolvedRepoPath);
      repos.push(scanRepoPath(resolvedRepoPath, rootPath));
    }
  }
  return Promise.all(repos);
}

const DAY_MS = 86_400_000;

/** Skill freshness and last Hermes session of each city. A session older than
 *  30 days reads the same as none, so older files are never opened, and reading
 *  newest first lets each name stop at its first match. */
export function cityStatus(names: string[], hermesDir = join(homedir(), '.hermes')) {
  const ageDays = (path: string) => (Date.now() - statSync(path).mtimeMs) / DAY_MS;
  const status: Record<string, Pick<Tile, 'skillHealth' | 'sessionTint'>> = Object.create(null);
  for (const name of names) {
    let skillHealth: Tile['skillHealth'] = 'broken';
    try {
      const days = ageDays(join(hermesDir, 'skills', name));
      skillHealth = days < 7 ? 'ok' : days < 30 ? 'stale' : 'broken';
    } catch { /* no such skill */ }
    status[name] = { skillHealth, sessionTint: 'fog' };
  }
  const pending = new Set(names);
  const dir = join(hermesDir, 'sessions');
  let recent: Array<{ path: string; days: number }> = [];
  try {
    recent = readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .flatMap((f) => {
        const path = join(dir, f);
        try { return [{ path, days: ageDays(path) }]; } catch { return []; }
      })
      .filter((f) => f.days < 30)
      .sort((a, b) => a.days - b.days);
  } catch { /* no Hermes sessions on this machine */ }
  for (const { path, days } of recent) {
    if (pending.size === 0) break;
    let content: string;
    try { content = readFileSync(path, 'utf8'); } catch { continue; }
    for (const name of pending) {
      if (!content.includes(name)) continue;
      status[name]!.sessionTint = days < 7 ? 'bright' : 'normal';
      pending.delete(name);
    }
  }
  return status;
}

function respondJson(res: { setHeader: (name: string, value: string) => void; end: (body: string) => void }, body: unknown): void {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

type MutationHeaders = Record<string, string | string[] | undefined>;

function firstHeader(headers: MutationHeaders, name: string): string {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function tokenMatches(actual: string, expected: string): boolean {
  if (!actual || !expected) return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export function isTrustedJsonMutation(headers: MutationHeaders, expectedToken: string): boolean {
  const contentType = firstHeader(headers, 'content-type').split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') return false;
  if (tokenMatches(firstHeader(headers, 'x-repociv-token'), expectedToken)) return true;
  const host = firstHeader(headers, 'host').trim().toLowerCase();
  const origin = firstHeader(headers, 'origin').trim();
  if (!host || !origin) return false;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.host.toLowerCase() === host
    );
  } catch {
    return false;
  }
}

// ─── Main plugin factory ──────────────────────────────────────────────────────

export function repocivPlugin(mapRoot: string, expectedToken = ''): Plugin {
  let server: { ws: { send: (msg: object) => void } } | undefined;
  let rootsState = ensureRoot(loadState(resolve(mapRoot)), resolve(mapRoot));
  saveState(rootsState);
  const getCurrentMapRoot = () => rootsState.activeRoot;
  const getAllMapRoots = () => Object.keys(rootsState.roots).filter((r) => existsSync(r));
  const { scanWorkspace, clearCache } = makeScanWorkspace(getCurrentMapRoot, getAllMapRoots);
  const persistState = () => {
    saveState(rootsState);
    clearCache();
  };

  const handler: Connect.NextHandleFunction = async (req, res, next) => {
    const rawUrl = req.url ?? '';
    const path = rawUrl.split('?')[0] ?? rawUrl;

    const protectedMutation =
      req.method === 'POST' && (path === '/event' || path.startsWith('/api/'));
    if (
      protectedMutation &&
      !isTrustedJsonMutation((req.headers ?? {}) as MutationHeaders, expectedToken)
    ) {
      const contentType = firstHeader((req.headers ?? {}) as MutationHeaders, 'content-type')
        .split(';', 1)[0]
        ?.trim()
        .toLowerCase();
      res.statusCode = contentType === 'application/json' ? 403 : 415;
      respondJson(res, {
        error:
          res.statusCode === 415 ? 'application/json required' : 'trusted Origin or token required',
      });
      return;
    }

    // Bridge events from bridge.py → frontend HMR websocket
    if (path === '/event' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        try {
          const event = JSON.parse(body);
          server?.ws.send({ type: 'custom', event: 'bridge:event', data: event });
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.end(JSON.stringify({ ok: true }));
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Invalid JSON' }));
        }
      });
      return;
    }

    if (path === '/api/repos' && req.method === 'GET') {
      respondJson(res, await scanWorkspace());
      return;
    }

    if (path === '/api/repos/selected' && req.method === 'GET') {
      respondJson(res, await scanSelectedRepos(rootsState));
      return;
    }

    if (path === '/api/repos/refresh' && req.method === 'POST') {
      clearCache();
      respondJson(res, { ok: true, count: (await scanWorkspace()).length, selectedCount: (await scanSelectedRepos(rootsState)).length });
      return;
    }

    if (path === '/api/repo-selections' && req.method === 'GET') {
      respondJson(res, summarizeState(rootsState));
      return;
    }

    if (path === '/api/repo-selections' && req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const payload = JSON.parse(body) as { rootPath?: string; selectedRepoIds?: string[]; selectedRepoPaths?: string[] };
        const rootPath = resolve(expandUser(String(payload.rootPath ?? rootsState.activeRoot ?? '').trim()));
        if (!rootPath || !repoExists(rootPath)) {
          res.statusCode = 400;
          respondJson(res, { error: 'rootPath no es carpeta valida' });
          return;
        }
        const repoPaths = [
          ...((payload.selectedRepoIds ?? []).map((item) => decodeRepoId(String(item)) ?? '')),
          ...((payload.selectedRepoPaths ?? []).map((item) => String(item))),
        ]
          .map((item) => item.trim())
          .filter((item) => item.length > 0 && repoExists(item));
        setRootSelection(rootsState, rootPath, repoPaths);
        persistState();
        respondJson(res, summarizeState(rootsState));
      } catch (e) {
        res.statusCode = 500;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/repo-selections/add' && req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const payload = JSON.parse(body) as { repoId?: string; repoPath?: string };
        const repoPath = payload.repoPath
          ? resolve(expandUser(String(payload.repoPath)))
          : resolveRepoPathFromId(String(payload.repoId ?? ''), rootsState.activeRoot);
        if (!repoPath) {
          res.statusCode = 400;
          respondJson(res, { error: 'repoId/repoPath invalido' });
          return;
        }
        addRepoSelection(rootsState, repoPath);
        persistState();
        respondJson(res, summarizeState(rootsState));
      } catch (e) {
        res.statusCode = 500;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/repo-selections/remove' && req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const payload = JSON.parse(body) as { repoId?: string; repoPath?: string };
        const repoPath = payload.repoPath
          ? resolve(expandUser(String(payload.repoPath)))
          : resolveRepoPathFromId(String(payload.repoId ?? ''), rootsState.activeRoot);
        if (!repoPath) {
          res.statusCode = 400;
          respondJson(res, { error: 'repoId/repoPath invalido' });
          return;
        }
        removeRepoSelection(rootsState, repoPath);
        persistState();
        respondJson(res, summarizeState(rootsState));
      } catch (e) {
        res.statusCode = 500;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/map-root' && req.method === 'GET') {
      respondJson(res, { path: rootsState.activeRoot });
      return;
    }

    if (path === '/api/map-root' && req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const payload = JSON.parse(body) as { path?: string };
        const requested = String(payload.path ?? '').trim();
        const resolved = resolve(expandUser(requested));
        if (!requested) {
          res.statusCode = 400;
          respondJson(res, { error: 'path requerido' });
          return;
        }
        if (!repoExists(resolved)) {
          res.statusCode = 400;
          respondJson(res, { error: 'path no es carpeta valida' });
          return;
        }
        ensureRoot(rootsState, resolved);
        persistState();
        respondJson(res, { ok: true, path: rootsState.activeRoot, count: (await scanWorkspace()).length });
      } catch (e) {
        res.statusCode = 500;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/map-root/pick' && req.method === 'POST') {
      try {
        const pickedPath = resolve(pickFolderWithSystemDialog());
        if (!repoExists(pickedPath)) {
          res.statusCode = 400;
          respondJson(res, { error: 'carpeta invalida' });
          return;
        }
        ensureRoot(rootsState, pickedPath);
        persistState();
        respondJson(res, { ok: true, path: rootsState.activeRoot, count: (await scanWorkspace()).length });
      } catch (e) {
        res.statusCode = 400;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/repo/pick' && req.method === 'POST') {
      try {
        const pickedPath = resolve(pickFolderWithSystemDialog());
        if (!repoExists(pickedPath)) {
          res.statusCode = 400;
          respondJson(res, { error: 'carpeta invalida' });
          return;
        }
        respondJson(res, { ok: true, repo: await scanRepoPath(pickedPath, dirname(pickedPath)) });
      } catch (e) {
        res.statusCode = 400;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/repo/inspect' && req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const payload = JSON.parse(body) as { path?: string };
        const requested = String(payload.path ?? '').trim();
        const resolved = resolve(expandUser(requested));
        if (!requested) {
          res.statusCode = 400;
          respondJson(res, { error: 'path requerido' });
          return;
        }
        if (!repoExists(resolved)) {
          res.statusCode = 400;
          respondJson(res, { error: 'path no es carpeta valida' });
          return;
        }
        respondJson(res, { ok: true, repo: await scanRepoPath(resolved, dirname(resolved)) });
      } catch (e) {
        res.statusCode = 500;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    // ── Multi-root management ─────────────────────────────────────────────────
    if (path === '/api/map-roots' && req.method === 'GET') {
      const roots = Object.entries(rootsState.roots).map(([rootPath, entry]) => ({
        path: rootPath,
        label: entry.label,
        isActive: rootPath === rootsState.activeRoot,
        repoCount: existsSync(rootPath)
          ? readdirSync(rootPath).filter((e) => {
              try { return statSync(join(rootPath, e)).isDirectory() && !e.startsWith('.'); }
              catch { return false; }
            }).length
          : 0,
        selectedCount: entry.selectedRepoPaths.length,
        addedAt: entry.addedAt,
        lastSeen: entry.lastSeen,
      }));
      respondJson(res, { activeRoot: rootsState.activeRoot, roots });
      return;
    }

    if (path === '/api/map-roots' && req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const payload = JSON.parse(body) as { path?: string; label?: string };
        const requested = String(payload.path ?? '').trim();
        const resolved = resolve(expandUser(requested));
        if (!requested) {
          res.statusCode = 400;
          respondJson(res, { error: 'path requerido' });
          return;
        }
        if (!repoExists(resolved)) {
          res.statusCode = 400;
          respondJson(res, { error: 'path no es carpeta valida' });
          return;
        }
        ensureRoot(rootsState, resolved, payload.label);
        persistState();
        respondJson(res, {
          ok: true,
          activeRoot: rootsState.activeRoot,
          root: resolved,
          totalRepos: (await scanWorkspace()).length,
        });
      } catch (e) {
        res.statusCode = 500;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/map-roots/activate' && req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const payload = JSON.parse(body) as { path?: string };
        const requested = String(payload.path ?? '').trim();
        const resolved = resolve(expandUser(requested));
        if (!rootsState.roots[resolved]) {
          res.statusCode = 404;
          respondJson(res, { error: 'root no registrado' });
          return;
        }
        rootsState.activeRoot = resolved;
        persistState();
        respondJson(res, { ok: true, activeRoot: rootsState.activeRoot });
      } catch (e) {
        res.statusCode = 500;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/map-roots/remove' && req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const payload = JSON.parse(body) as { path?: string };
        const requested = String(payload.path ?? '').trim();
        const resolved = resolve(expandUser(requested));
        if (!rootsState.roots[resolved]) {
          res.statusCode = 404;
          respondJson(res, { error: 'root no registrado' });
          return;
        }
        delete rootsState.roots[resolved];
        // If we removed the active root, switch to the first remaining one
        if (rootsState.activeRoot === resolved) {
          const remaining = Object.keys(rootsState.roots);
          rootsState.activeRoot = remaining[0] ?? '';
        }
        persistState();
        respondJson(res, {
          ok: true,
          activeRoot: rootsState.activeRoot,
          totalRepos: (await scanWorkspace()).length,
        });
      } catch (e) {
        res.statusCode = 500;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path === '/api/map-roots/pick' && req.method === 'POST') {
      try {
        const pickedPath = resolve(pickFolderWithSystemDialog());
        if (!repoExists(pickedPath)) {
          res.statusCode = 400;
          respondJson(res, { error: 'carpeta invalida' });
          return;
        }
        ensureRoot(rootsState, pickedPath);
        persistState();
        respondJson(res, {
          ok: true,
          activeRoot: rootsState.activeRoot,
          root: pickedPath,
          totalRepos: (await scanWorkspace()).length,
        });
      } catch (e) {
        res.statusCode = 400;
        respondJson(res, { error: String(e) });
      }
      return;
    }

    if (path.startsWith('/api/git/') && req.method === 'GET') {
      const name = path.slice('/api/git/'.length);
      const repoPath = resolveRepoPathFromId(name, rootsState.activeRoot);
      if (!repoPath || !existsSync(join(repoPath, '.git'))) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'No git repo' }));
        return;
      }
      try {
        const qs = new URLSearchParams(rawUrl.includes('?') ? rawUrl.split('?')[1]! : '');
        const file = qs.get('file');

        if (file) {
          // Per-file git history + blame
          // `file` is attacker-controlled (query string). As one argv entry
          // after `--` it can never be reinterpreted as shell.
          const logRaw = runOut('git', ['-C', repoPath, 'log', '--oneline', '-n', '5', '--', file]);
          const blameRaw = runOut('git', [
            '-C',
            repoPath,
            'blame',
            '-L',
            '1,15',
            '--porcelain',
            '--',
            file,
          ]);

          const log = logRaw ? logRaw.split('\n').filter(Boolean) : [];
          const blame: Array<{ line: number; author: string; date: string }> = [];
          if (blameRaw) {
            const blameLines = blameRaw.split('\n');
            let currentAuthor = '';
            let currentTime = 0;
            let lineNum = 0;
            for (const line of blameLines) {
              if (line.startsWith('author ')) {
                currentAuthor = line.slice(7);
              } else if (line.startsWith('author-time ')) {
                currentTime = parseInt(line.slice(12), 10);
              } else if (line.startsWith('\t')) {
                lineNum++;
                blame.push({
                  line: lineNum,
                  author: currentAuthor.slice(0, 20),
                  date: currentTime ? new Date(currentTime * 1000).toLocaleDateString() : '',
                });
              }
            }
          }
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ log, blame }));
          return;
        }

        // Repo-wide git summary (existing behaviour)
        const status = runOut('git', ['-C', repoPath, 'status', '--short']);
        const branch = runOut('git', ['-C', repoPath, 'branch', '--show-current']);
        const lastCommit = runOut('git', [
          '-C',
          repoPath,
          'log',
          '-1',
          '--pretty=format:%h|%s|%ar',
        ]);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          branch, lastCommit,
          changes: status.split('\n').filter(Boolean).slice(0, 50),
        }));
      } catch (e) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: String(e) }));
      }
      return;
    }

    if (path.startsWith('/api/files/') && req.method === 'GET') {
      const name = path.slice('/api/files/'.length);
      const repoPath = resolveRepoPathFromId(name, rootsState.activeRoot);
      if (!repoPath || !existsSync(repoPath)) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }
      try {
        const files: string[] = [];
        const walk = (d: string, rel: string, depth: number) => {
          if (depth > 3 || files.length > 200) return;
          for (const e of readdirSync(d)) {
            if (SKIP_DIRS.has(e) || e.startsWith('.')) continue;
            const full = join(d, e);
            let st;
            try { st = statSync(full); } catch { continue; }
            const r = rel ? `${rel}/${e}` : e;
            if (st.isDirectory()) walk(full, r, depth + 1);
            else files.push(r);
            if (files.length > 200) return;
          }
        };
        walk(repoPath, '', 0);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ files }));
      } catch (e) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: String(e) }));
      }
      return;
    }

    if (path === '/api/city-status' && req.method === 'GET') {
      respondJson(res, cityStatus(new URLSearchParams(rawUrl.split('?')[1]).getAll('name')));
      return;
    }

    // An unmatched /api/* is a routing mistake, never a page request. Without
    // this guard it falls through to Vite's SPA fallback, which answers with
    // index.html and a 200 — so a caller that forgot bridgeUrl() reads it as
    // success and only fails later, parsing HTML as JSON, often inside a bare
    // catch. That is exactly how the onboarding harness GET silently discarded
    // the saved preference on every visit. Fail loudly and name the fix.
    //
    //   bare /api/x      → this middleware   (Vite-plugin routes only)
    //   bridgeUrl('/api/x') → /bridge/api/x → proxy → Python bridge :5274
    if (path.startsWith('/api/')) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: `No Vite-plugin API route for ${path}. If this is a bridge route, call it via bridgeUrl('${path}').`,
        }),
      );
      return;
    }

    next();
  };

  return {
    name: 'repociv-api',
    configureServer(s) {
      server = s as typeof server;
      s.middlewares.use(handler);
      console.log(`[repociv] Active map root: ${getCurrentMapRoot()}`);
      console.log('[repociv] Workspace se escaneara bajo demanda (/api/repos)');
    },
    // Production mode (`vite preview` over the built dist/): same /api routes,
    // no HMR channel — bridge events reach the UI over the bridge WS/SSE.
    configurePreviewServer(s) {
      s.middlewares.use(handler);
      console.log(`[repociv] (preview) Active map root: ${getCurrentMapRoot()}`);
    },
  };
}

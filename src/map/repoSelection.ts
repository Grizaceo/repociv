// ─── RepoCiv — Repo selection and map roots (bridge API + localStorage) ───────

import type { Axial } from '../hex.ts';
import { bridgeHeaders, bridgeUrl } from '../bridgeEnv.ts';

// ─── ScannedRepo from /api/repos ────────────────────────────────────────────
export interface ScannedRepo {
  name: string;
  path: string; // stable city/repo id used by the UI and bridge
  repoPath?: string; // absolute filesystem path
  rootPath?: string; // absolute parent root selected in onboarding
  population: number;
  extensions: Record<string, number>;
  gold: number;
  /** Lifetime tokens attributed to this repo by the server ledger. */
  tokens?: number;
  lastCommitDays: number;
  isLegacy: boolean;
  hasGit: boolean;
  manualCoord?: Axial;
}

const REPO_SELECTION_STORAGE_KEY = 'repociv:selected-repos:v1';

interface RepoSelectionSettings {
  version: 1;
  selectedRepoPaths: string[];
  filters: {
    owners: string[];
    topics: string[];
    languages: string[];
  };
}

interface RepoSelectionRootState {
  path: string;
  label?: string;
  selectedRepoIds: string[];
  selectedRepoPaths: string[];
}

export interface RepoSelectionState {
  activeRoot: string;
  roots: RepoSelectionRootState[];
  selectedRepoIds: string[];
  selectedRepoPaths: string[];
  hasSelections: boolean;
}

export function selectionKeysForRepo(repo: Pick<ScannedRepo, 'path' | 'repoPath'>): string[] {
  const keys = [repo.path];
  if (repo.repoPath && repo.repoPath.length > 0) keys.push(repo.repoPath);
  return keys;
}

export function repoMatchesSelection(
  repo: Pick<ScannedRepo, 'path' | 'repoPath'>,
  selection: Set<string>,
): boolean {
  return selectionKeysForRepo(repo).some((key) => selection.has(key));
}

function repoMatchesDisk(
  repo: Pick<ScannedRepo, 'path' | 'repoPath' | 'name'>,
  disk: Pick<ScannedRepo, 'path' | 'repoPath' | 'name'>,
): boolean {
  if (repo.name === disk.name) return true;
  return selectionKeysForRepo(repo).some((key) => selectionKeysForRepo(disk).includes(key));
}

export function findRepoOnDisk(
  repo: Pick<ScannedRepo, 'path' | 'repoPath' | 'name'>,
  diskRepos: ScannedRepo[],
): ScannedRepo | undefined {
  return diskRepos.find((disk) => repoMatchesDisk(repo, disk));
}

function reconcileRepoWithDisk(repo: ScannedRepo, diskRepos: ScannedRepo[]): ScannedRepo | null {
  const disk = findRepoOnDisk(repo, diskRepos);
  if (!disk) return null;
  return {
    ...disk,
    manualCoord: repo.manualCoord ?? disk.manualCoord,
  };
}

export function filterReposToDisk(repos: ScannedRepo[], diskRepos: ScannedRepo[]): ScannedRepo[] {
  return repos
    .map((repo) => reconcileRepoWithDisk(repo, diskRepos) ?? repo)
    .filter((repo) => findRepoOnDisk(repo, diskRepos));
}

export function selectionIncludesValue(selection: Set<string>, value: string | undefined): boolean {
  return typeof value === 'string' && value.length > 0 && selection.has(value);
}

function canUseLocalStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadSelectedRepoPaths(): Set<string> | null {
  if (!canUseLocalStorage()) return null;
  try {
    const raw = window.localStorage.getItem(REPO_SELECTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const legacyPaths = Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : null;
    const settings =
      typeof parsed === 'object' &&
      parsed !== null &&
      parsed['version'] === 1 &&
      Array.isArray(parsed['selectedRepoPaths'])
        ? (parsed as RepoSelectionSettings)
        : null;
    const paths = legacyPaths ?? settings?.selectedRepoPaths ?? null;
    if (!paths) return null;
    return paths.length > 0 ? new Set(paths) : new Set();
  } catch {
    return null;
  }
}

export function saveSelectedRepoPaths(paths: string[]): void {
  if (!canUseLocalStorage()) return;
  const dedupedPaths = Array.from(new Set(paths.filter((path) => path.length > 0)));
  const payload: RepoSelectionSettings = {
    version: 1,
    selectedRepoPaths: dedupedPaths,
    filters: {
      owners: [],
      topics: [],
      languages: [],
    },
  };
  window.localStorage.setItem(REPO_SELECTION_STORAGE_KEY, JSON.stringify(payload));
}

function normalizeSelectionState(payload: RepoSelectionState): RepoSelectionState {
  const ids = Array.from(new Set(payload.selectedRepoIds.filter((item) => item.length > 0)));
  const paths = Array.from(new Set(payload.selectedRepoPaths.filter((item) => item.length > 0)));
  return {
    activeRoot: payload.activeRoot,
    roots: payload.roots,
    selectedRepoIds: ids,
    selectedRepoPaths: paths,
    hasSelections: ids.length > 0,
  };
}

export async function fetchRepoSelectionState(): Promise<RepoSelectionState> {
  const res = await fetch('/api/repo-selections');
  if (!res.ok) throw new Error(`/api/repo-selections HTTP ${res.status}`);
  return normalizeSelectionState((await res.json()) as RepoSelectionState);
}

export async function persistRootSelection(
  rootPath: string,
  repoIds: string[],
): Promise<Set<string>> {
  const res = await fetch('/api/repo-selections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rootPath, selectedRepoIds: repoIds }),
  });
  if (!res.ok) throw new Error(`/api/repo-selections HTTP ${res.status}`);
  const data = normalizeSelectionState((await res.json()) as RepoSelectionState);
  saveSelectedRepoPaths(data.selectedRepoPaths);
  return new Set(data.selectedRepoPaths);
}

export async function addSelectedRepoPath(repoId: string): Promise<Set<string>> {
  const res = await fetch('/api/repo-selections/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoId }),
  });
  if (!res.ok) throw new Error(`/api/repo-selections/add HTTP ${res.status}`);
  const data = normalizeSelectionState((await res.json()) as RepoSelectionState);
  saveSelectedRepoPaths(data.selectedRepoPaths);
  return new Set(data.selectedRepoPaths);
}

export async function removeSelectedRepoPath(repoId: string): Promise<Set<string>> {
  const res = await fetch('/api/repo-selections/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoId }),
  });
  if (!res.ok) throw new Error(`/api/repo-selections/remove HTTP ${res.status}`);
  const data = normalizeSelectionState((await res.json()) as RepoSelectionState);
  saveSelectedRepoPaths(data.selectedRepoPaths);
  return new Set(data.selectedRepoPaths);
}

function unwrapReposPayload(data: unknown): ScannedRepo[] {
  // Newer bridge wraps scanned repos as {repos: [...]}; older returns the bare list.
  if (Array.isArray(data)) return data as ScannedRepo[];
  const repos = (data as { repos?: unknown } | null)?.repos;
  return Array.isArray(repos) ? (repos as ScannedRepo[]) : [];
}

export async function fetchScannedRepos(): Promise<ScannedRepo[]> {
  const res = await fetch('/api/repos');
  if (!res.ok) throw new Error(`/api/repos HTTP ${res.status}`);
  return unwrapReposPayload(await res.json());
}

export async function fetchAllRootsRepos(): Promise<ScannedRepo[]> {
  const res = await fetch(bridgeUrl('/api/repos/all-roots'), { headers: bridgeHeaders() });
  if (!res.ok) throw new Error(`/api/repos/all-roots HTTP ${res.status}`);
  return unwrapReposPayload(await res.json());
}

export async function fetchSelectedRepos(): Promise<ScannedRepo[]> {
  const res = await fetch('/api/repos/selected');
  if (!res.ok) throw new Error(`/api/repos/selected HTTP ${res.status}`);
  return unwrapReposPayload(await res.json());
}

// ─── Multi-root API ──────────────────────────────────────────────────────────

export interface MapRootInfo {
  path: string;
  label?: string;
  isActive: boolean;
  repoCount: number;
  selectedCount: number;
  addedAt: string;
  lastSeen: string;
}

export interface MapRootsResponse {
  activeRoot: string;
  roots: MapRootInfo[];
}

export async function fetchMapRoots(): Promise<MapRootsResponse> {
  const res = await fetch('/api/map-roots');
  if (!res.ok) throw new Error(`/api/map-roots HTTP ${res.status}`);
  return (await res.json()) as MapRootsResponse;
}

export async function addMapRoot(
  rootPath: string,
  label?: string,
): Promise<{ ok: boolean; totalRepos: number }> {
  const res = await fetch('/api/map-roots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: rootPath, label }),
  });
  if (!res.ok) throw new Error(`/api/map-roots HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean; totalRepos: number };
}

export async function activateMapRoot(rootPath: string): Promise<{ ok: boolean }> {
  const res = await fetch('/api/map-roots/activate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: rootPath }),
  });
  if (!res.ok) throw new Error(`/api/map-roots/activate HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean };
}

export async function removeMapRoot(
  rootPath: string,
): Promise<{ ok: boolean; totalRepos: number }> {
  const res = await fetch('/api/map-roots/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: rootPath }),
  });
  if (!res.ok) throw new Error(`/api/map-roots/remove HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean; totalRepos: number };
}

export async function pickMapRootFolder(): Promise<{
  ok: boolean;
  root: string;
  totalRepos: number;
}> {
  const res = await fetch('/api/map-roots/pick', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!res.ok) throw new Error(`/api/map-roots/pick HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean; root: string; totalRepos: number };
}

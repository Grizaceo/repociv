// ─── RepoCiv — Onboarding gate ───────────────────────────────────────────────
// Runs on every boot but almost always returns early: the repo selection is
// already stored on the bridge or locally. Only a first run (or a cleared
// selection) needs the picker, so its ~28 kB of UI loads on demand instead of
// sitting in the initial bundle.

import { fetchRepoSelectionState, loadSelectedRepoPaths, saveSelectedRepoPaths } from '../map.ts';

function hasStoredSelection(): boolean {
  const stored = loadSelectedRepoPaths();
  return stored !== null && stored.size > 0;
}

export async function openOnboardingPanel(): Promise<void> {
  try {
    const state = await fetchRepoSelectionState();
    const activeRootState = state.roots.find((r) => r.path === state.activeRoot);
    const hasActiveSelections = activeRootState && activeRootState.selectedRepoPaths.length > 0;
    if (hasActiveSelections) {
      saveSelectedRepoPaths(activeRootState.selectedRepoPaths);
      return;
    }
    if (hasStoredSelection()) return;
  } catch {
    if (hasStoredSelection()) return;
  }

  const { runRepoOnboarding } = await import('./onboardingPanel.ts');
  await runRepoOnboarding();
}

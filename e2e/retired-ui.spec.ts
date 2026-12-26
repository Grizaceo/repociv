import { expect, test } from '@playwright/test';

test('retired controls stay removed while tasks, Kanban and agent attention remain usable', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('repociv:tour-seen:v1', '1');
    // CI has no Hermes harness: the degraded-mode banner is a fixed
    // strip over the top bar that intercepts pointer events (measured in
    // CI run 38674628310). Dismiss it for the session so HUD clicks land.
    sessionStorage.setItem('repociv:hermes-banner-dismissed', '1');
    // Flat macro renderer (the old 'repociv:world-render-mode' key is dead).
    // This spec is HUD-only; the webgl default would put the CI runner
    // (SwiftShader, 2 workers) under load heavy enough to starve Playwright's
    // in-page queries.
    localStorage.setItem('repociv:renderer', 'flat');
  });
  await page.goto('/');
  await expect(page.locator('#agent-attention-strip')).toBeVisible({ timeout: 60_000 });
  // Hotkeys and buttons are wired by then.
  await expect(page.locator('html')).toHaveAttribute('data-app-ready', '1', { timeout: 60_000 });
  await expect(page.locator('#layer-panel')).toHaveCount(0);
  const ribbon = page.locator('#hotkeys-ribbon');
  await expect(ribbon).not.toContainText(/capas|gran libro|quests|laboratorio|gran biblioteca/i);
  await expect(ribbon).toContainText('Kanban');
  await expect(ribbon).toContainText('tareas');
  // The old layer panel is gone; its replacement is a button with a short list
  // of checkboxes, and H flips the operations layer.
  const layers = page.locator('#layer-popover');
  await expect(layers).toBeHidden();
  await page.locator('#btn-layers').click();
  const ops = layers.locator('input[data-layer="ops"]');
  await expect(ops).not.toBeChecked(); // off by default (DEFAULT_MAP_LAYERS)
  await page.locator('#btn-layers').click();
  await expect(layers).toBeHidden();
  await page.keyboard.press('h');
  await expect(ops).toBeChecked();
  await page.keyboard.press('h');
  await expect(ops).not.toBeChecked();
  await expect(page.locator('#layer-panel')).toHaveCount(0);
  await page.keyboard.press('?');
  await expect(page.locator('#keyboard-help')).toBeVisible();
  await expect(page.locator('#keyboard-help')).toContainText('Capa de operaciones');
  await expect(page.locator('#keyboard-help')).not.toContainText(
    /gran libro|quests|laboratorio|gran biblioteca/i,
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Kanban de Hermes', exact: true }).click();
  await expect(page.locator('#kanban-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('F9');
  await expect(page.locator('#task-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  const palette = page.locator('#command-palette');
  await expect(palette).toBeVisible();
  await expect(palette).not.toContainText(/capas|gran libro|quests|laboratorio|gran biblioteca/i);
});

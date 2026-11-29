import { expect, test } from '@playwright/test';
import { findItem, shot, waitForVideo } from './helpers';

test('progress saved in one browser context appears in Continue Watching in another, live', async ({ browser, page }, info) => {
  const film = await findItem(page.request, 'Saltwater');
  // Context B (e.g. the laptop) is already open on Home.
  const laptop = await browser.newContext({ storageState: '.auth/state.json', viewport: { width: 1280, height: 800 } });
  const home = await laptop.newPage();
  await home.goto('/');
  await expect(home.getByTestId('app-shell')).toBeVisible();

  // Context A (the phone) plays and pauses at a known position.
  await page.goto(`/watch/${film.id}?t=0`);
  await waitForVideo(page, 'readyState', 2);
  const res = await page.request.post('/api/progress', {
    data: { itemId: film.id, positionS: 7, durationS: 12, state: 'paused', deviceId: 'e2e-phone' },
  });
  expect(res.ok()).toBeTruthy();

  // B updates without a reload (SSE → query cache).
  const row = home.getByTestId('home-row-continue');
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row.getByText('Saltwater').first()).toBeVisible();
  await shot(home, info, 'sync-continue-watching');

  // Resume on B starts from the saved second: the session itself starts there (playing the
  // 12-second film from 0:00 would also pass 6.5 s, so check where it began, not just where it got).
  const created = home.waitForResponse((r) => r.url().endsWith('/api/playback/sessions') && r.request().method() === 'POST');
  await home.goto(`/watch/${film.id}`);
  const session = (await (await created).json()) as { startS: number };
  expect(session.startS).toBeGreaterThanOrEqual(6.5);
  await waitForVideo(home, 'currentTime', 6.5, 30_000);
  await laptop.close();
});

test('closing the player keeps the position: the film lands in Continue Watching', async ({ page }) => {
  const film = await findItem(page.request, 'Quiet Engines');
  await page.goto('/');
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await page.goto(`/watch/${film.id}?t=0`);
  const video = page.getByTestId('video-player');
  await waitForVideo(page, 'currentTime', 4);
  await video.evaluate((v: HTMLVideoElement) => v.pause());
  const at = await video.evaluate((v: HTMLVideoElement) => v.currentTime);

  // Leave through the player's own close button (the path that used to save 0).
  await page.mouse.move(200, 200);
  await page.getByRole('button', { name: 'Close player' }).click();
  await expect(video).toBeHidden();

  await expect
    .poll(async () => (await (await page.request.get(`/api/items/${film.id}`)).json()).state?.positionS ?? 0, { timeout: 10_000 })
    .toBeGreaterThan(at - 1.5);
  await page.goto('/');
  const row = page.getByTestId('home-row-continue');
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row.getByText('Quiet Engines').first()).toBeVisible();
});

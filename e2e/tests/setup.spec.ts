import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { PASS, USER, shot } from './helpers';

test('first-run setup wizard: admin → TMDB → libraries → transcoding → scan', async ({ page, request }, info) => {
  test.setTimeout(600_000);
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup/);
  await expect(page.getByTestId('setup-wizard')).toBeVisible();

  // 1. Admin
  await expect(page.getByTestId('setup-step-admin')).toBeVisible();
  await shot(page, info, 'setup-1-admin');
  // A server in Docker sees the browser as another device: pass the code from its log as SETUP_CODE.
  if (await page.getByTestId('setup-code').isVisible()) await page.getByTestId('setup-code').fill(process.env.SETUP_CODE ?? '');
  await page.locator('#s-user').fill(USER);
  await page.locator('#s-pass').fill(PASS);
  await page.locator('#s-pass2').fill(PASS);
  await page.getByRole('button', { name: 'Create account' }).click();

  // 2. TMDB (mock TMDB accepts any key except "invalid")
  await expect(page.getByTestId('setup-step-tmdb')).toBeVisible();
  await page.locator('#tmdb-key').fill('invalid');
  await page.getByRole('button', { name: /Validate/ }).click();
  await expect(page.getByTestId('setup-step-tmdb').getByRole('alert')).toBeVisible();
  await page.locator('#tmdb-key').fill('e2e-test-key');
  await shot(page, info, 'setup-2-tmdb');
  await page.getByRole('button', { name: /Validate/ }).click();

  // 3. Libraries
  const libs = page.getByTestId('setup-step-libraries');
  await expect(libs).toBeVisible();
  // Films on one side, TV shows on the other: each folder goes to the library it's typed into.
  await libs.getByLabel('Films folder path').fill('/media/fixtures/Movies');
  await libs.getByLabel('Films folder path').press('Enter');
  await libs.getByLabel('TV shows folder path').fill('/media/fixtures/TV');
  await libs.getByLabel('TV shows folder path').press('Enter');
  await expect(libs.getByRole('button', { name: 'Remove /media/fixtures/Movies' })).toBeVisible();
  await expect(libs.getByRole('button', { name: 'Remove /media/fixtures/TV' })).toBeVisible();
  await shot(page, info, 'setup-3-libraries');
  await libs.getByTestId('setup-libraries-continue').click();
  const created = (await (await page.request.get('/api/libraries')).json()) as { name: string; type: string; paths: string[] }[];
  expect(created.map((l) => [l.name, l.type, l.paths])).toEqual([
    ['Films', 'movies', ['/media/fixtures/Movies']],
    ['TV shows', 'shows', ['/media/fixtures/TV']],
  ]);

  // 4. Transcoding: hardware detection loads, then save
  const tx = page.getByTestId('setup-step-transcoding');
  await expect(tx).toBeVisible();
  await expect(tx.getByText(/NVENC|CPU|encoder/i).first()).toBeVisible({ timeout: 60_000 });
  await shot(page, info, 'setup-4-transcoding');
  await page.getByRole('button', { name: 'Save & continue' }).click();

  // 5. Scan with live progress
  await expect(page.getByTestId('setup-step-scan')).toBeVisible();
  await page.getByRole('button', { name: 'Start first scan' }).click();
  await expect(page.getByRole('button', { name: /^Continue/ })).toBeVisible();
  await shot(page, info, 'setup-5-scan');
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible({ timeout: 240_000 });
  await page.getByRole('button', { name: 'Continue', exact: true }).click();

  // 6. Optional import from Plex: skipped here.
  await expect(page.getByTestId('setup-step-plex')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with Plex' })).toBeVisible();
  await page.getByTestId('setup-plex-continue').click();

  await expect(page.getByTestId('setup-step-done')).toBeVisible();
  await page.getByRole('button', { name: 'Go to opex' }).click();
  await expect(page.getByTestId('app-shell')).toBeVisible();

  // Wait for probe/match/artwork jobs so later suites see a complete library.
  await expect
    .poll(
      async () => {
        const d = (await (await page.request.get('/api/admin/dashboard')).json()) as {
          jobs: { queued: number; running: number };
          library: { movies: number; files: number; unmatched: number };
        };
        return d.jobs.queued + d.jobs.running === 0 && d.library.files >= 21 ? d.library : null;
      },
      { timeout: 300_000, intervals: [2000] },
    )
    .toMatchObject({ movies: 12, unmatched: 1 });

  fs.mkdirSync('.auth', { recursive: true });
  await page.context().storageState({ path: '.auth/state.json' });
  void request;
});

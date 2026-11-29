import { expect, test } from '@playwright/test';
import { PASS, USER, device, episodesOf, findItem, getJson, list, shot } from './helpers';

test.describe('login', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('signs in from the login screen', async ({ page }, info) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByTestId('login-form')).toBeVisible();
    await page.locator('#username').fill(USER);
    await page.locator('#password').fill('wrong-password');
    await page.getByTestId('login-form').getByRole('button', { name: /sign in|log in/i }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await shot(page, info, 'login');
    await page.locator('#password').fill(PASS);
    await page.getByTestId('login-form').getByRole('button', { name: /sign in|log in/i }).click();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page).not.toHaveURL(/\/login/);
  });
});

test('home shows the hero and rows', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await expect(page.getByTestId(device(info) === 'phone' ? 'tabbar' : 'topnav')).toBeVisible();
  await expect(page.getByTestId('hero')).toBeVisible();
  await expect(page.getByTestId('home-row-recent-movies')).toBeVisible();
  await expect(page.getByTestId('home-row-recent-movies').getByTestId('poster-card').first()).toBeVisible();
  await expect(page.getByTestId('home-row-recent-episodes')).toBeVisible();
  await expect(page.locator('h1')).toHaveCount(1);
  await shot(page, info, 'home');
  await shot(page, info, 'home-full', true);
});

test('library grid lists every film and sorts', async ({ page, request }, info) => {
  const libs = list(await getJson<{ id: number; type: string }[] | { items: { id: number; type: string }[] }>(request, '/api/libraries'));
  const films = libs.find((l) => l.type === 'movies')!;
  await page.goto(`/library/${films.id}`);
  const grid = page.getByTestId('library-grid');
  await expect(grid).toBeVisible();
  const items = await getJson<{ total: number }>(request, `/api/libraries/${films.id}/items?limit=200`);
  expect(items.total).toBe(12);
  await expect(grid.getByTestId('poster-card')).toHaveCount(items.total);
  await expect(page.getByTestId('sort-select')).toBeVisible();
  await shot(page, info, 'library');
});

test('film detail: metadata, badges, cast, media info', async ({ page, request }, info) => {
  const film = await findItem(request, 'Chroma Peak');
  await page.goto(`/movie/${film.id}`);
  await expect(page.getByTestId('detail-title')).toBeVisible();
  await expect(page.getByTestId('play-button')).toBeVisible();
  await expect(page.getByText('4K', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/HDR10/).first()).toBeVisible();
  await expect(page.getByText('7.1', { exact: true }).first()).toBeVisible();
  await shot(page, info, 'film-detail');
  await shot(page, info, 'film-detail-full', true);
  await page.getByRole('button', { name: /more/i }).first().click();
  await page.getByRole('menuitem', { name: /media info/i }).click();
  const info2 = page.getByTestId('media-info');
  await expect(info2).toBeVisible();
  await expect(info2.getByText(/TrueHD/).first()).toBeVisible();
  await expect(info2.getByText(/PGS/).first()).toBeVisible();
  await shot(page, info, 'media-info');
});

test('show detail switches seasons and lists episodes', async ({ page, request }, info) => {
  const show = await findItem(request, 'Signal Lost', 'shows');
  await page.goto(`/show/${show.id}`);
  await expect(page.getByTestId('detail-title')).toBeVisible();
  await expect(page.getByTestId('season-picker')).toBeVisible();
  const s1 = await episodesOf(request, show.id, 1);
  await page.getByTestId('season-option-1').click();
  await expect(page.getByTestId('episode-row')).toHaveCount(s1.length);
  await shot(page, info, 'show-detail');
  const s2 = await episodesOf(request, show.id, 2);
  await page.getByTestId('season-option-2').click();
  await expect(page).toHaveURL(/season=2/);
  await expect(page.getByTestId('episode-row')).toHaveCount(s2.length);
  await expect(page.getByTestId('episode-row').first()).toHaveAttribute('data-episode-number', '1');
  await expect(page.getByTestId('episode-row').first()).toContainText('Return');
  await page.getByTestId('season-option-0').click();
  await expect(page.getByTestId('episode-row').first()).toContainText('Behind the Scenes');
  await shot(page, info, 'show-detail-specials');
});

test('search is instant, typo-tolerant and filterable', async ({ page }, info) => {
  await page.goto('/search');
  const input = page.getByTestId('search-input');
  await expect(input).toBeVisible();
  await input.fill('chrma peak');
  await expect(page.getByTestId('search-result').filter({ hasText: 'Chroma Peak' }).first()).toBeVisible();
  await input.fill('signal');
  await expect(page.getByTestId('search-result').filter({ hasText: 'Signal Lost' }).first()).toBeVisible();
  await page.getByTestId('search-chip-episodes').click();
  await expect(page.getByTestId('search-result').filter({ hasText: 'Pilot' }).first()).toBeVisible();
  await page.getByTestId('search-chip-all').click();
  await shot(page, info, 'search');
});

test('watchlist add and remove', async ({ page, request }, info) => {
  const film = await findItem(request, 'Orbit');
  await page.goto(`/movie/${film.id}`);
  const toggle = page.getByTestId('watchlist-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/lists');
  const grid = page.getByTestId('watchlist-grid');
  await expect(grid.getByText('Orbit').first()).toBeVisible();
  await page.getByTestId('watchlist-filter-tv').click();
  await expect(grid.getByText('Orbit')).toHaveCount(0);
  await page.getByTestId('watchlist-filter-films').click();
  await expect(grid.getByText('Orbit').first()).toBeVisible();
  await shot(page, info, 'watchlist');

  await page.goto(`/movie/${film.id}`);
  await page.getByTestId('watchlist-toggle').click();
  await expect(page.getByTestId('watchlist-toggle')).toHaveAttribute('aria-pressed', 'false');
  const wl = await getJson<{ item: { id: number } }[] | { items: { item: { id: number } }[] }>(request, '/api/watchlist');
  expect(list(wl).some((e) => e.item.id === film.id)).toBe(false);
});

test('person page and settings render', async ({ page, request }, info) => {
  const detail = await getJson<{ cast: { personId: number }[] }>(request, `/api/items/${(await findItem(request, 'Big Buck Test')).id}`);
  await page.goto(`/person/${detail.cast[0]!.personId}`);
  await expect(page.locator('h1')).toBeVisible();
  await shot(page, info, 'person');
  await page.goto('/settings');
  await expect(page.locator('h1')).toBeVisible();
  await shot(page, info, 'settings');
  await page.goto('/admin');
  await expect(page.locator('h1')).toBeVisible();
  await shot(page, info, 'admin');
});

import { expect, test } from '@playwright/test';
import { ensurePlaying, episodesOf, findItem, openPlayerTracks } from './helpers';

test('search finds a TMDB title that is not in the library and adds it to the Watchlist', async ({ page }) => {
  await page.request.delete('/api/wanted/movie/900101');
  await page.goto('/search?q=Orbit');
  const discover = page.getByTestId('discover-results');
  await expect(discover).toBeVisible({ timeout: 15_000 });
  // The 1997 decoy isn't in the library; the 2022 film is (it shows up in the library results instead).
  const row = discover.getByRole('listitem').filter({ hasText: '1997' });
  await expect(row).toHaveCount(1);
  await expect(discover.getByRole('listitem').filter({ hasText: '2022' })).toHaveCount(0);
  await row.getByTestId('discover-watchlist').click();
  await expect(row.getByTestId('discover-watchlist')).toHaveAttribute('aria-pressed', 'true');

  // It sits in the watchlist grid as a normal card, badged "Not in library" (no hover summary)…
  await page.goto('/lists');
  const card = page.getByTestId('wanted-card').filter({ hasText: 'Orbit' });
  await expect(card).toBeVisible();
  await expect(card.getByText('Not in library')).toBeVisible();
  await expect(card.getByRole('link')).not.toHaveAttribute('title');
  // …and opens opex's own info page for it, filled from TMDB.
  await card.getByRole('link').click();
  await expect(page.getByTestId('tmdb-title')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Orbit', level: 1 })).toBeVisible();
  await expect(page.getByText('Mission: survive.')).toBeVisible();
  // Removing it there takes it off the watchlist.
  await page.getByTestId('wanted-toggle').click();
  await expect(page.getByTestId('wanted-toggle')).toHaveAttribute('aria-pressed', 'false');
  await page.goto('/lists');
  await expect(page.getByTestId('wanted-card').filter({ hasText: 'Orbit' })).toHaveCount(0);

  // Added back from its page, it can also be removed with Edit.
  await page.goto('/title/movie/900101');
  await page.getByTestId('wanted-toggle').click();
  await expect(page.getByTestId('wanted-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/lists');
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('button', { name: /Select Orbit/ }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByTestId('wanted-card').filter({ hasText: 'Orbit' })).toHaveCount(0);
});

for (const styled of [true, false]) {
  test(`ASS subtitles ${styled ? 'render styled (JASSUB canvas)' : 'fall back to plain text when the toggle is off'}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.request.put('/api/me/prefs', { data: { styledSubtitles: styled } });
    try {
      const film = await findItem(page.request, 'Chroma Peak');
      await page.goto(`/watch/${film.id}?t=0`);
      await ensurePlaying(page);
      await openPlayerTracks(page);
      await page.getByRole('radiogroup', { name: 'Subtitles' }).getByRole('radio', { name: /ASS/ }).first().click();
      await page.keyboard.press('Escape');
      const supported = await page.evaluate(() => typeof OffscreenCanvas !== 'undefined' && 'transferControlToOffscreen' in HTMLCanvasElement.prototype);
      const canvas = page.locator('canvas.JASSUB');
      const nativeShowing = () =>
        page.evaluate(() => {
          const v = document.querySelector<HTMLVideoElement>('[data-testid="video-player"]')!;
          return Array.from(v.textTracks).some((t) => t.mode === 'showing');
        });
      if (styled && supported) {
        await expect(canvas).toBeAttached({ timeout: 20_000 });
        await expect.poll(nativeShowing, { timeout: 10_000 }).toBe(false);
      } else {
        await expect.poll(nativeShowing, { timeout: 20_000 }).toBe(true);
        await expect(canvas).toHaveCount(0);
      }
    } finally {
      await page.request.put('/api/me/prefs', { data: { styledSubtitles: true } });
    }
  });
}

test('subtitles turned on for a series apply to its episodes', async ({ page }) => {
  test.setTimeout(120_000);
  const show = await findItem(page.request, 'Signal Lost', 'shows');
  await page.request.put('/api/me/prefs', { data: { subtitleMode: 'off' } });
  await page.request.delete(`/api/shows/${show.id}/subtitles`);
  try {
    await page.goto(`/show/${show.id}`);
    // The series' subtitle choice opens from the Subtitles button.
    await page.getByTestId('series-subtitles-button').click();
    const select = page.getByTestId('series-subtitles');
    await expect(select).toBeVisible();
    await select.selectOption('always');
    await expect.poll(async () => (await (await page.request.get(`/api/shows/${show.id}/subtitles`)).json()).subtitles?.mode).toBe('always');
    // It says what the series now does, and offers a language for it.
    await expect(page.getByTestId('series-subtitles-summary')).toContainText('subtitles on');
    await expect(page.getByTestId('series-subtitles-language')).toBeVisible();

    const ep = (await episodesOf(page.request, show.id, 1))[0]!;
    await page.goto(`/watch/${ep.id}?t=0`);
    await ensurePlaying(page);
    await openPlayerTracks(page);
    const subs = page.getByRole('radiogroup', { name: 'Subtitles' });
    await expect(subs.getByRole('radio', { name: /^Off/ })).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByRole('switch', { name: /every episode of Signal Lost/ })).toHaveAttribute('aria-checked', 'true');
  } finally {
    await page.request.delete(`/api/shows/${show.id}/subtitles`);
    await page.request.put('/api/me/prefs', { data: { subtitleMode: 'forced' } });
  }
});

test('episode rows get the same hover actions as film cards (desktop)', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'hover actions are desktop-only');
  const show = await findItem(page.request, 'Signal Lost', 'shows');
  await page.goto(`/show/${show.id}`);
  const row = page.getByTestId('episode-row').first();
  await row.locator('button[aria-label^="Play episode"]').hover();
  await expect(row.getByRole('button', { name: 'Add to playlist' })).toBeVisible();
  await expect(row.getByRole('button', { name: /Mark as (un)?watched/ })).toBeVisible();
});

test('subtitle timing can be nudged from the player and is remembered for the title', async ({ page }) => {
  test.setTimeout(120_000);
  const film = await findItem(page.request, 'Chroma Peak');
  await page.goto(`/watch/${film.id}?t=0`);
  await ensurePlaying(page);
  await openPlayerTracks(page);
  await page.getByRole('button', { name: 'Subtitles 0.5 seconds later' }).click();
  await page.getByRole('button', { name: 'Subtitles 0.1 seconds earlier' }).click();
  await expect(page.getByTestId('subtitle-offset')).toHaveText('+0.4 s');
  expect(await page.evaluate((id) => localStorage.getItem(`opex:sub-offset:${id}`), film.id)).toBe('0.4');
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByTestId('subtitle-offset')).toHaveText('0.0 s');
});

test('a season in a playlist splits into episodes that can be reordered', async ({ page }) => {
  const show = await findItem(page.request, 'Signal Lost', 'shows');
  const seasons = (await (await page.request.get(`/api/items/${show.id}/seasons`)).json()) as { id: number; seasonNumber: number }[];
  const s1 = seasons.find((x) => x.seasonNumber === 1)!;
  const pl = (await (await page.request.post('/api/playlists', { data: { name: `Split test ${Date.now()}` } })).json()) as { id: number };
  try {
    await page.request.post(`/api/playlists/${pl.id}/entries`, { data: { itemIds: [s1.id] } });
    await page.goto(`/playlist/${pl.id}`);
    await expect(page.getByTestId('playlist-entry')).toHaveCount(1);
    // Outside Edit there's a menu per entry, not a drag handle.
    await expect(page.getByTestId('drag-handle')).toHaveCount(0);
    await page.getByTestId('entry-menu').click();
    await page.getByRole('menuitem', { name: 'Split into episodes' }).click();
    await expect(page.getByTestId('playlist-entry').nth(1)).toBeVisible();
    expect(await page.getByTestId('playlist-entry').count()).toBeGreaterThan(1);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByTestId('drag-handle').first()).toBeVisible();
  } finally {
    await page.request.delete(`/api/playlists/${pl.id}`);
  }
});

test('a playlist keeps its own progress: marking an entry watched moves Resume on', async ({ page }) => {
  const a = await findItem(page.request, 'Glass Harbor');
  const b = await findItem(page.request, 'Night Market');
  const pl = (await (await page.request.post('/api/playlists', { data: { name: `Progress test ${Date.now()}` } })).json()) as { id: number };
  try {
    await page.request.post(`/api/playlists/${pl.id}/entries`, { data: { itemIds: [a.id, b.id] } });
    await page.goto(`/playlist/${pl.id}`);
    await expect(page.getByTestId('playlist-entry')).toHaveCount(2);
    await expect(page.getByTestId('playlist-resume')).toHaveCount(0);
    await page.getByTestId('entry-menu').first().click();
    await page.getByRole('menuitem', { name: 'Mark as watched' }).click();
    await expect(page.getByTestId('playlist-resume')).toContainText('Play next');
    await expect(page.getByTestId('playlist-resume')).toContainText('Night Market');
    await page.getByTestId('playlist-resume').click();
    await expect(page).toHaveURL(new RegExp(`/watch/${b.id}\\?playlist=${pl.id}`));
  } finally {
    await page.request.delete(`/api/playlists/${pl.id}`);
  }
});

test('Continue Watching edit mode can mark selected items as watched', async ({ page }) => {
  const film = await findItem(page.request, 'Glass Harbor');
  await page.request.post(`/api/items/${film.id}/watched`, { data: { watched: false } });
  await page.request.post('/api/progress', { data: { itemId: film.id, positionS: 4, durationS: 12, state: 'paused', deviceId: 'e2e' } });
  await page.goto('/continue');
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Select Glass Harbor' }).click();
  await page.getByRole('button', { name: 'Mark watched' }).click();
  await expect
    .poll(async () => (await (await page.request.get(`/api/items/${film.id}`)).json()).state?.watched, { timeout: 10_000 })
    .toBe(true);
  await expect(page.getByRole('link', { name: /Glass Harbor/ })).toHaveCount(0);
  await page.request.post(`/api/items/${film.id}/watched`, { data: { watched: false } });
});

test('the picture button cycles fit / crop bars / fill and is remembered on this device', async ({ page }) => {
  test.setTimeout(120_000);
  const film = await findItem(page.request, 'Chroma Peak');
  await page.goto(`/watch/${film.id}?t=0`);
  await ensurePlaying(page);
  await page.evaluate(() => localStorage.removeItem('opex:picture-mode'));
  const video = page.getByTestId('video-player');
  const controls = page.getByTestId('player-controls');
  const cycle = async () => {
    if ((await controls.getAttribute('aria-hidden')) === 'true') await page.keyboard.press('z');
    else await page.getByTestId('picture-mode').click();
  };
  await cycle();
  await expect(page.getByRole('status').filter({ hasText: /Crop bars/ })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('opex:picture-mode'))).toBe('crop');
  await page.keyboard.press('z');
  await expect(video).toHaveClass(/object-cover/);
  await page.keyboard.press('z');
  await expect(video).toHaveClass(/object-contain/);
  expect(await page.evaluate(() => localStorage.getItem('opex:picture-mode'))).toBeNull();
});

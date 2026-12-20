import { expect, test } from '@playwright/test';
import { device, ensurePlaying, currentTime, episodesOf, findItem, getJson, list, shot } from './helpers';

interface Detail {
  id: number;
  entries: { id: number; item: { id: number; title: string; kind: string } }[];
}

test('build a mixed playlist (2 films, a full season, 3 episodes), reorder it and play it', async ({ page, request }, info) => {
  test.setTimeout(240_000);
  const name = `Marathon ${device(info)} ${Date.now() % 100000}`;

  // Create through the UI.
  await page.goto('/lists');
  await page.getByRole('tab', { name: /playlists/i }).click();
  await page.getByTestId('new-playlist').click();
  await page.locator('#pl-name').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: /create/i }).click();
  // Creating opens the new (empty) playlist; it is also listed under My Lists.
  await expect(page).toHaveURL(/\/playlist\/\d+/);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await page.goto('/lists');
  await page.getByRole('tab', { name: /playlists/i }).click();
  await expect(page.getByTestId('playlist-wide-card').filter({ hasText: name })).toBeVisible();
  const playlists = list(await getJson<{ id: number; name: string }[] | { items: { id: number; name: string }[] }>(request, '/api/playlists'));
  const pl = playlists.find((p) => p.name === name)!;

  // Add a film through the detail page's "Add to playlist" sheet.
  const bigBuck = await findItem(request, 'Big Buck Test');
  await page.goto(`/movie/${bigBuck.id}`);
  // Add to playlist is in the title page's More menu.
  await page.getByTestId('more-actions').click();
  await page.getByTestId('add-to-playlist').click();
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect.poll(async () => (await getJson<Detail>(request, `/api/playlists/${pl.id}`)).entries.length).toBe(1);

  // A second film, a whole season and three individual episodes.
  const night = await findItem(request, 'Night Market');
  const show = await findItem(request, 'Signal Lost', 'shows');
  const seasons = await getJson<{ id: number; seasonNumber: number }[]>(request, `/api/items/${show.id}/seasons`);
  const season2 = seasons.find((s) => s.seasonNumber === 2)!;
  const s1 = await episodesOf(request, show.id, 1);
  const harbour = await findItem(request, 'Harbour Lights', 'shows');
  const h1 = await episodesOf(request, harbour.id, 1);
  const r = await request.post(`/api/playlists/${pl.id}/entries`, {
    data: { itemIds: [night.id, season2.id, s1[0]!.id, s1[1]!.id, h1[0]!.id] },
  });
  expect(r.ok()).toBeTruthy();

  await page.goto(`/playlist/${pl.id}`);
  const entries = page.getByTestId('playlist-entry');
  await expect(entries).toHaveCount(6);
  await shot(page, info, 'playlist');

  // Reorder (an Edit-mode action): move the first entry (Big Buck Test) down two places.
  const before = (await getJson<Detail>(request, `/api/playlists/${pl.id}`)).entries.map((e) => e.id);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const handle = entries.first().getByTestId('drag-handle');
  await expect(handle).toBeVisible();
  // Edit mode adds controls above the list: centre the rows so the drag doesn't start or end
  // at a viewport edge (where dnd-kit auto-scrolls the page under the pointer).
  await entries.nth(1).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  if (device(info) === 'desktop') {
    const box = (await handle.boundingBox())!;
    const target = (await entries.nth(2).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 10, { steps: 4 });
    await page.mouse.move(box.x + box.width / 2, target.y + target.height * 0.8, { steps: 12 });
    await page.mouse.up();
  } else {
    // Touch emulation: dnd-kit's keyboard sensor exercises the same reorder path.
    // The sensor attaches its arrow-key listener a tick after pick-up, so wait for each
    // step's own screen-reader announcement rather than firing keys blind.
    const live = page.locator('[id^="DndLiveRegion"]');
    await handle.focus();
    await page.keyboard.press('Space');
    await expect(handle).toHaveAttribute('aria-pressed', 'true');
    // The region keeps only the latest message: pick-up is followed at once by "over itself".
    await expect(live).toContainText(`over droppable area ${before[0]}`);
    await page.keyboard.press('ArrowDown');
    await expect(live).toContainText(`over droppable area ${before[1]}`);
    await page.keyboard.press('ArrowDown');
    await expect(live).toContainText(`over droppable area ${before[2]}`);
    await page.keyboard.press('Space');
    await expect(live).toContainText(`was dropped over droppable area ${before[2]}`);
  }
  await expect
    .poll(async () => (await getJson<Detail>(request, `/api/playlists/${pl.id}`)).entries.map((e) => e.id))
    .toEqual([before[1], before[2], before[0], ...before.slice(3)]);
  await expect(entries.nth(2)).toContainText('Big Buck Test');
  await shot(page, info, 'playlist-reordered');

  // Play it straight through from the start: first queue item is Night Market.
  const queue = await getJson<{ items: { item: { id: number; title: string } }[] }>(request, `/api/playlists/${pl.id}/queue`);
  expect(queue.items.length).toBe(1 + 2 + 1 + 2 + 1); // Night Market, S2 (2 eps), Big Buck, 2 eps, 1 ep
  expect(queue.items[0]!.item.title).toBe('Night Market');
  await page.getByTestId('playlist-play').click();
  await expect(page).toHaveURL(new RegExp(`/watch/${queue.items[0]!.item.id}`));
  await ensurePlaying(page);
  await expect.poll(() => currentTime(page), { timeout: 30_000 }).toBeGreaterThan(2);
  await shot(page, info, 'player-playlist');
});

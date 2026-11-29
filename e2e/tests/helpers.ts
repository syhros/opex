import fs from 'node:fs';
import path from 'node:path';
import { expect, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

export const USER = process.env.E2E_USER ?? 'admin';
export const PASS = process.env.E2E_PASS ?? 'correct-horse-42';
const SHOT_DIR = process.env.SCREENSHOT_DIR ?? path.resolve('screenshots');

export function device(info: TestInfo): 'phone' | 'desktop' {
  return info.project.name.includes('iphone') ? 'phone' : 'desktop';
}

/** Screenshot to e2e/screenshots/<device>-<name>.png (not committed; README images are picked by hand). */
export async function shot(page: Page, info: TestInfo, name: string, fullPage = false): Promise<void> {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // Not 'networkidle': the app keeps an SSE stream (and HLS fetches) open, so the
  // network is never idle. Wait for load, fonts and in-flight images instead.
  await page.waitForLoadState('load');
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images]
        .filter((i) => !i.complete)
        .map((i) => new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r); setTimeout(r, 3000); })),
    );
    await new Promise((r) => setTimeout(r, 300));
  });
  await page.screenshot({ path: path.join(SHOT_DIR, `${device(info)}-${name}.png`), fullPage });
}

export function list<T>(x: T[] | { items: T[] }): T[] {
  return Array.isArray(x) ? x : x.items;
}

export async function getJson<T>(request: APIRequestContext, url: string): Promise<T> {
  const r = await request.get(url);
  expect(r.ok(), `${url} → ${r.status()}`).toBeTruthy();
  return (await r.json()) as T;
}

interface Summary {
  id: number;
  title: string;
  kind: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
}

export async function findItem(request: APIRequestContext, title: string, group: 'films' | 'shows' | 'episodes' = 'films'): Promise<Summary> {
  const res = await getJson<Record<string, Summary[]>>(request, `/api/search?q=${encodeURIComponent(title)}&type=all&limit=50`);
  const hit = res[group]?.find((x) => x.title === title);
  expect(hit, `search for "${title}" in ${group}`).toBeTruthy();
  return hit!;
}

export async function episodesOf(request: APIRequestContext, showId: number, season: number): Promise<Summary[]> {
  return list(await getJson<Summary[] | { items: Summary[] }>(request, `/api/items/${showId}/episodes?season=${season}`));
}

/**
 * Wait until the player's <video> reaches at least `atLeast` for `prop`. Polls with page.evaluate
 * instead of page.waitForFunction, whose predicate is evaluated as a string in the page and so is
 * refused by the app's Content-Security-Policy (no 'unsafe-eval'). The tests run under the same
 * CSP as real users, so a CSP that broke playback would fail them.
 */
export async function waitForVideo(
  page: Page,
  prop: 'readyState' | 'currentTime',
  atLeast: number,
  timeout = 60_000,
): Promise<void> {
  await expect
    .poll(
      () =>
        page
          .evaluate((p) => {
            const v = document.querySelector<HTMLVideoElement>('[data-testid="video-player"]');
            return v ? v[p] : 0;
          }, prop)
          .catch(() => 0), // the page may be mid-navigation
      { timeout, intervals: [100, 250, 500] },
    )
    .toBeGreaterThanOrEqual(atLeast);
}

/** Start playback if the browser blocked autoplay. */
export async function ensurePlaying(page: Page): Promise<void> {
  const video = page.getByTestId('video-player');
  await expect(video).toBeAttached({ timeout: 30_000 });
  await waitForVideo(page, 'readyState', 2);
  await page.evaluate(async () => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video-player"]')!;
    if (v.paused) {
      try {
        await v.play();
      } catch {
        v.muted = true;
        await v.play();
      }
    }
  });
}

/**
 * Open the player's audio & subtitles sheet the way a viewer does. The controls hide a few
 * seconds into playback (the tap layer then takes the touches), so bring them back first:
 * a tap on touch screens, a pointer move with a mouse.
 */
export async function openPlayerTracks(page: Page): Promise<void> {
  const controls = page.getByTestId('player-controls');
  if ((await controls.getAttribute('aria-hidden')) === 'true') {
    const box = (await page.getByTestId('video-player').boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    if (touch) await page.touchscreen.tap(x, y);
    else {
      await page.mouse.move(x - 20, y);
      await page.mouse.move(x, y);
    }
    await expect(controls).toHaveAttribute('aria-hidden', 'false');
  }
  await page.getByTestId('player-tracks').click();
}

export async function currentTime(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="video-player"]')?.currentTime ?? 0);
}

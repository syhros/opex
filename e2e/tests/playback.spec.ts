import { expect, test, type Page } from '@playwright/test';
import { currentTime, device, ensurePlaying, episodesOf, findItem, getJson, openPlayerTracks, shot } from './helpers';

interface Fixture {
  name: string;
  title: string;
  group?: 'films' | 'shows';
  /** Pick a track in the audio & subtitles sheet before testing. */
  pick?: { group: 'Audio track' | 'Subtitles'; label: RegExp };
}

const FIXTURES: Fixture[] = [
  { name: 'h264-aac-mp4', title: 'Big Buck Test' },
  { name: 'hevc10-hdr-truehd71-mkv', title: 'Chroma Peak' },
  { name: 'pgs-burn-in', title: 'Chroma Peak', pick: { group: 'Subtitles', label: /PGS/ } },
  { name: 'srt-subtitle', title: 'Chroma Peak', pick: { group: 'Subtitles', label: /^English · SRT/ } },
  { name: 'ass-subtitle', title: 'Chroma Peak', pick: { group: 'Subtitles', label: /ASS/ } },
  { name: 'second-audio-track', title: 'Chroma Peak', pick: { group: 'Audio track', label: /AAC/ } },
  { name: 'av1-opus-mkv', title: 'Orbit' },
  { name: 'h264-eac3-mkv', title: 'Night Market' },
  { name: 'episode-ac3-mkv', title: 'Signal Lost', group: 'shows' },
];

async function itemId(page: Page, f: Fixture): Promise<number> {
  if (f.group === 'shows') {
    const show = await findItem(page.request, f.title, 'shows');
    return (await episodesOf(page.request, show.id, 1))[0]!.id;
  }
  return (await findItem(page.request, f.title)).id;
}

async function sessionInfo(page: Page) {
  return page.evaluate(() => (window as unknown as { __opexSession?: { mode: string; decision: { summary: string } } }).__opexSession ?? null);
}

for (const f of FIXTURES) {
  test(`plays ${f.name}: >10s, seek to 50%, keeps playing within 3s`, async ({ page }, info) => {
    test.setTimeout(150_000);
    const id = await itemId(page, f);
    const sessions: { mode: string; summary: string }[] = [];
    page.on('response', async (r) => {
      if (r.url().endsWith('/api/playback/sessions') && r.request().method() === 'POST' && r.ok()) {
        const j = (await r.json()) as { mode: string; decision: { summary: string } };
        sessions.push({ mode: j.mode, summary: j.decision.summary });
      }
    });
    await page.goto(`/watch/${id}?t=0`);
    await ensurePlaying(page);

    if (f.pick) {
      const n = sessions.length;
      await openPlayerTracks(page);
      await page.getByRole('radiogroup', { name: f.pick.group }).getByRole('radio', { name: f.pick.label }).first().click();
      if (f.pick.label.source.includes('PGS') || f.pick.group === 'Audio track') {
        // Image subtitles and audio switches need a new server session.
        await expect.poll(() => sessions.length, { timeout: 20_000 }).toBeGreaterThan(n);
      }
      // Subtitle picks keep the sheet open; audio picks close it. Escape on the bare
      // player means "exit", so only send it while the sheet is still up.
      const sheet = page.getByRole('dialog');
      if (await sheet.isVisible()) {
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
      }
      await expect(page.getByTestId('video-player')).toBeAttached();
      await ensurePlaying(page);
    }

    // 1. Playback advances past 10 seconds.
    await expect.poll(() => currentTime(page), { timeout: 60_000, intervals: [500] }).toBeGreaterThan(10);
    await shot(page, info, `player-${f.name}`);

    // 2. Seek to 50% and resume within 3 seconds.
    const duration = await page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="video-player"]')!.duration);
    expect(duration).toBeGreaterThan(20);
    const target = duration / 2;
    const elapsed = await page.evaluate(async (t) => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="video-player"]')!;
      const start = performance.now();
      v.currentTime = t;
      return await new Promise<number>((resolve, reject) => {
        const tick = () => {
          if (!v.paused && !v.seeking && v.currentTime > t + 0.5) return resolve(performance.now() - start);
          if (performance.now() - start > 10_000) return reject(new Error(`stuck at ${v.currentTime} (readyState ${v.readyState})`));
          requestAnimationFrame(tick);
        };
        tick();
      });
    }, target);
    console.log(`[${info.project.name}] ${f.name}: ${sessions.map((s) => `${s.mode} — ${s.summary}`).join(' → ')}; seek→playing in ${Math.round(elapsed)} ms`);
    expect(elapsed).toBeLessThan(3000);

    // 3. It keeps playing after the seek.
    const after = await currentTime(page);
    await expect.poll(() => currentTime(page), { timeout: 5000 }).toBeGreaterThan(after + 1);
    if (f.pick?.label.source.includes('PGS')) expect(sessions.at(-1)?.mode).toBe('transcode');
    void sessionInfo;
    void device;
    void getJson;
  });
}

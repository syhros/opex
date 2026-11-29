// End-to-end HLS check through the public API (used for docs/verification).
//   BASE_URL=http://localhost:8099 TITLE="Chroma Peak" PROFILE=chrome node e2e/scripts/stream-check.mjs
// Logs in, finds the title, creates a playback session, prints the master playlist,
// downloads init + segments into OUT_DIR and leaves the session running unless STOP=1.
import fs from 'node:fs';
import path from 'node:path';

const base = process.env.BASE_URL ?? 'http://localhost:8099';
const title = process.env.TITLE ?? 'Chroma Peak';
const out = process.env.OUT_DIR ?? './stream-check';
const profiles = {
  chrome: {
    name: 'chrome', hlsNative: false, mse: true, directContainers: ['mp4', 'webm'], videoCodecs: ['h264', 'vp9', 'av1'],
    hevcTenBit: false, h264TenBit: false, hdr: false, dolbyVision: false, audioCodecs: ['aac', 'mp3', 'opus', 'flac'],
    hlsAudioCodecs: ['aac', 'mp3', 'opus', 'flac'], maxAudioChannels: 6, maxWidth: 3840, maxHeight: 2160, subtitlesRequireHls: false,
  },
  ios: {
    name: 'ios-safari', hlsNative: true, mse: false, directContainers: ['mp4', 'mov'], videoCodecs: ['h264', 'hevc'],
    hevcTenBit: true, h264TenBit: false, hdr: true, dolbyVision: false, audioCodecs: ['aac', 'mp3', 'ac3', 'eac3', 'alac', 'flac'],
    hlsAudioCodecs: ['aac', 'ac3', 'eac3', 'alac', 'flac'], maxAudioChannels: 8, maxWidth: 3840, maxHeight: 2160, subtitlesRequireHls: true,
  },
};

const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: process.env.E2E_USER ?? 'admin', password: process.env.E2E_PASS ?? 'correct-horse-42' }),
});
if (!login.ok) throw new Error(`login ${login.status}: ${await login.text()}`);
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
const api = async (p, init = {}) => {
  const r = await fetch(`${base}${p}`, { ...init, headers: { cookie, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`${init.method ?? 'GET'} ${p} → ${r.status}: ${await r.text()}`);
  return r;
};

const search = await (await api(`/api/search?q=${encodeURIComponent(title)}&type=films`)).json();
const item = search.films.find((f) => f.title === title) ?? search.films[0];
if (!item) throw new Error(`no film found for ${title}`);
const body = {
  itemId: item.id,
  profile: profiles[process.env.PROFILE ?? 'chrome'],
  quality: process.env.QUALITY ?? 'original',
  subtitleStreamId: process.env.SUB ? Number(process.env.SUB) : null,
};
const session = await (await api('/api/playback/sessions', { method: 'POST', body: JSON.stringify(body) })).json();
console.log(`session ${session.sessionId}: ${session.mode} — ${session.decision.summary}`);
for (const r of session.reasons) console.log(`  reason [${r.code}] ${r.message}`);
fs.mkdirSync(out, { recursive: true });
if (session.streamType === 'hls') {
  const master = await (await api(session.url)).text();
  console.log('\n--- master.m3u8 ---\n' + master);
  const media = await (await api(session.url.replace('master.m3u8', 'video.m3u8'))).text();
  console.log('--- video.m3u8 (head) ---\n' + media.split('\n').slice(0, 12).join('\n') + '\n...');
  const t0 = Date.now();
  const init = Buffer.from(await (await api(session.url.replace('master.m3u8', 'init.mp4'))).arrayBuffer());
  const n = Number(process.env.SEGMENTS ?? 3);
  const segs = [];
  for (let i = 0; i < n; i++) segs.push(Buffer.from(await (await api(session.url.replace('master.m3u8', `seg/${i}.m4s`))).arrayBuffer()));
  console.log(`fetched init + ${n} segments in ${Date.now() - t0} ms`);
  fs.writeFileSync(path.join(out, 'init.mp4'), init);
  fs.writeFileSync(path.join(out, 'seg0-with-init.mp4'), Buffer.concat([init, segs[0]]));
  const sub = master.match(/URI="(subs\/\d+\.m3u8)"/);
  if (sub) {
    const vtt = await (await api(session.url.replace('master.m3u8', sub[1].replace('.m3u8', '.vtt')))).text();
    console.log('--- first subtitle rendition (head) ---\n' + vtt.split('\n').slice(0, 8).join('\n'));
  }
}
fs.writeFileSync(path.join(out, 'session.json'), JSON.stringify(session, null, 2));
if (process.env.STOP === '1') {
  await api(`/api/playback/sessions/${session.sessionId}`, { method: 'DELETE' });
  console.log('session stopped');
} else {
  console.log(`SESSION_ID=${session.sessionId}`);
}

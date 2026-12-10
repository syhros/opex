// Headless first-run setup through the public API, then waits for the scan + probes.
//   BASE_URL=http://localhost:8098 MOVIES=/media/fixtures/Movies TV=/media/fixtures/TV node e2e/scripts/api-setup.mjs
//   A server in Docker also needs SETUP_CODE (from its log, or /data/setup-code.txt in the container).
const base = process.env.BASE_URL ?? 'http://localhost:8099';
const user = process.env.E2E_USER ?? 'admin';
const pass = process.env.E2E_PASS ?? 'correct-horse-42';
let cookie = '';
async function call(method, p, body) {
  const r = await fetch(`${base}${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const text = await r.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${text.slice(0, 300)}`);
  return json;
}
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(`${base}/api/health`)).ok) break;
  } catch {
    /* not up yet */
  }
  await new Promise((r) => setTimeout(r, 1000));
}
const status = await call('GET', '/api/setup/status');
console.log('setup status', status);
if (!status.complete) {
  // Resumable: a half-finished setup picks up at the step the server reports.
  if (!status.hasAdmin) await call('POST', '/api/setup/admin', { username: user, password: pass, setupCode: process.env.SETUP_CODE });
  else await call('POST', '/api/auth/login', { username: user, password: pass });
  if (status.step === 'admin' || status.step === 'tmdb') {
    await call('POST', '/api/setup/tmdb', { apiKey: process.env.TMDB_KEY ?? 'test-key', skipValidation: !process.env.TMDB_KEY });
  }
  if (status.libraryCount === 0) {
    await call('POST', '/api/setup/libraries', [
      { name: 'Films', type: 'movies', paths: [process.env.MOVIES] },
      { name: 'TV', type: 'shows', paths: [process.env.TV] },
    ]);
  }
  await call('POST', '/api/setup/complete', {});
} else {
  await call('POST', '/api/auth/login', { username: user, password: pass });
}
const t0 = Date.now();
for (;;) {
  const d = await call('GET', '/api/admin/dashboard');
  const busy = d.jobs.queued + d.jobs.running;
  if ((busy === 0 && d.library.files > 0) || Date.now() - t0 > 300_000) {
    console.log('library', d.library, 'jobs', { queued: d.jobs.queued, running: d.jobs.running, failed: d.jobs.failed });
    console.log('hw', JSON.stringify({ gpu: d.hw.gpu, nvenc: d.hw.nvenc, nvdec: d.hw.nvdec, toneMapCuda: d.hw.toneMapCuda, error: d.hw.error }));
    break;
  }
  await new Promise((r) => setTimeout(r, 2000));
}

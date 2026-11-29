// Lighthouse 11 (still ships the PWA category) — mobile run against the test server.
// Logs in through the API, passes the session cookie, and fails if PWA or Performance < 90.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';

const here = path.dirname(fileURLToPath(import.meta.url));
const base = process.env.BASE_URL ?? 'http://localhost:8099';
const user = process.env.E2E_USER ?? 'admin';
const pass = process.env.E2E_PASS ?? 'correct-horse-42';
const target = process.env.LH_PATH ?? '/';

const res = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: user, password: pass }),
});
if (!res.ok) throw new Error(`login failed: ${res.status}`);
const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];

const chrome = await chromeLauncher.launch({
  chromePath: process.env.CHROME_PATH ?? '/opt/google/chrome/chrome',
  chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu', '--unsafely-treat-insecure-origin-as-secure=' + base],
});
try {
  const result = await lighthouse(`${base}${target}`, {
    port: chrome.port,
    output: ['html', 'json'],
    onlyCategories: ['performance', 'pwa', 'accessibility', 'best-practices'],
    formFactor: 'mobile',
    screenEmulation: { mobile: true, width: 390, height: 844, deviceScaleFactor: 3, disabled: false },
    extraHeaders: { Cookie: cookie },
  });
  const [html, json] = result.report;
  fs.writeFileSync(path.join(here, 'report.html'), html);
  fs.writeFileSync(path.join(here, 'report.json'), json);
  const cats = result.lhr.categories;
  const scores = Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, Math.round((v.score ?? 0) * 100)]));
  console.log('Lighthouse (mobile)', target, JSON.stringify(scores));
  const failed = ['performance', 'pwa'].filter((k) => (scores[k] ?? 0) < 90);
  if (failed.length) {
    for (const k of failed) {
      const audits = cats[k].auditRefs
        .map((r) => result.lhr.audits[r.id])
        .filter((a) => a.score !== null && a.score < 0.9)
        .map((a) => `  - ${a.id}: ${a.title} (${a.displayValue ?? a.score})`);
      console.log(`${k} < 90; failing audits:\n${audits.join('\n')}`);
    }
    process.exitCode = 1;
  }
} finally {
  await chrome.kill();
}

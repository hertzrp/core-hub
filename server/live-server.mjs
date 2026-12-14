// Live-status server. Run this on an always-on machine (for example the Oracle server).
// It checks Twitch, Kick and YouTube every 30-60 seconds and serves the answer at /live.json,
// so the website gets a fresh answer on every visit instead of waiting for a GitHub run.
// No dependencies; Node 20+. See server/README.md for setup.
import http from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { makeFetcher, checkTwitch, checkKick, checkYouTubeLive, resolveLive, validateConfig } from '../collector/collect.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One round of checks. `slow` also checks YouTube (it needs one page request per channel).
export async function pollOnce({ config, fetcher, state, slow, nowIso }) {
  const health = () => ({ ok: 0, failed: [] });
  await Promise.all(config.members.map(async (m) => {
    const checks = (state.checks[m.id] = state.checks[m.id] || {});
    const jobs = [];
    if (m.twitch) jobs.push(checkTwitch(m.twitch, fetcher, health()).then((r) => { checks.Twitch = r; }));
    if (m.kick) jobs.push(checkKick(m.kick, fetcher, health()).then((r) => { checks.Kick = r; }));
    if (slow && m.channels.length) jobs.push(checkYouTubeLive(m, fetcher, health(), {}, health()).then((r) => { checks.YouTube = r; }));
    await Promise.all(jobs);
    state.live[m.id] = resolveLive(m, checks, state.live[m.id], nowIso);
  }));
  state.generatedAt = nowIso;
  return state;
}

export function publicPayload(state) {
  return { generatedAt: state.generatedAt, members: state.live };
}

async function main() {
  const config = JSON.parse(await readFile(join(HERE, '..', 'config', 'members.json'), 'utf8'));
  const errors = validateConfig(config);
  if (errors.length) { console.error('Config problems:\n - ' + errors.join('\n - ')); process.exit(2); }

  const PORT = Number(process.env.PORT || 8787);
  const HOST = process.env.HOST || '127.0.0.1';
  const ORIGIN = process.env.ALLOWED_ORIGIN || 'https://hertzrp.github.io';
  const STATE_FILE = resolve(process.env.STATE_FILE || join(HERE, 'live-state.json'));
  const base = makeFetcher();
  const fetcher = (url) => base(url, { attempts: 1 });

  const state = { checks: {}, live: {}, generatedAt: null };
  try { Object.assign(state, JSON.parse(await readFile(STATE_FILE, 'utf8')), { checks: {} }); } catch { /* first run */ }

  let tick = 0, running = false;
  async function loop() {
    if (running) return; // never overlap rounds
    running = true;
    try {
      await pollOnce({ config, fetcher, state, slow: tick % 2 === 0, nowIso: new Date().toISOString() });
      tick++;
      const tmp = STATE_FILE + '.tmp';
      await writeFile(tmp, JSON.stringify({ live: state.live, generatedAt: state.generatedAt }));
      await rename(tmp, STATE_FILE);
    } catch (e) { console.error('poll failed:', e.message); }
    running = false;
  }
  await loop();
  setInterval(loop, 30_000);

  // Per-address rate limit: 120 requests a minute is plenty for a page that asks once a minute.
  const hits = new Map();
  setInterval(() => hits.clear(), 60_000);

  http.createServer((req, res) => {
    const headers = {
      'access-control-allow-origin': ORIGIN, vary: 'Origin',
      'cache-control': 'public, max-age=10', 'content-type': 'application/json; charset=utf-8'
    };
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    const n = (hits.get(ip) || 0) + 1; hits.set(ip, n);
    if (n > 120) { res.writeHead(429, headers); return res.end('{"error":"slow down"}'); }
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...headers, 'access-control-allow-methods': 'GET' }); return res.end(); }
    const path = (req.url || '').split('?')[0];
    if (path === '/live.json') { res.writeHead(200, headers); return res.end(JSON.stringify(publicPayload(state))); }
    if (path === '/health') { res.writeHead(200, headers); return res.end(JSON.stringify({ ok: true, generatedAt: state.generatedAt })); }
    res.writeHead(404, headers); res.end('{"error":"not found"}');
  }).listen(PORT, HOST, () => console.log(`live server on http://${HOST}:${PORT}  (CORS origin ${ORIGIN})`));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

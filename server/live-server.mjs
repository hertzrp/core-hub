// CORE hub server. Run this on an always-on machine (for example the Oracle server).
// 1. It checks Twitch, Kick and YouTube every 30-60 seconds and serves the answer at /live.json.
// 2. Every few minutes it runs the full collector (videos, subscriber and view counts) and serves
//    the result at /data.json. The website prefers this over the copy on GitHub Pages, and falls
//    back to the GitHub copy if this server is ever down.
// No dependencies; Node 20+. See server/README.md for setup.
import http from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { access } from 'node:fs/promises';
import { makeFetcher, checkTwitch, checkKick, checkYouTubeLive, resolveLive, validateConfig, setTwitchProvider, setKickProvider, run as collect } from '../collector/collect.mjs';
import { helixFromEnv } from '../collector/twitch.mjs';
import { youtubeApiFromEnv } from '../collector/youtube.mjs';
import { kickApiFromEnv } from '../collector/kick.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One round of checks. `slow` also checks YouTube (it needs one page request per channel).
export async function pollOnce({ config, fetcher, state, slow, nowIso, ytApi = null }) {
  const health = () => ({ ok: 0, failed: [] });
  // Official YouTube API first (one batched check for everyone); the page check below is the backup.
  let ytMap = null;
  if (slow && ytApi) { try { ytMap = await ytApi.checkAll(config.members, nowIso); } catch { ytMap = null; } }
  await Promise.all(config.members.map(async (m) => {
    const checks = (state.checks[m.id] = state.checks[m.id] || {});
    const jobs = [];
    if (m.twitch) jobs.push(checkTwitch(m.twitch, fetcher, health()).then((r) => { checks.Twitch = r; }));
    if (m.kick) jobs.push(checkKick(m.kick, fetcher, health()).then((r) => { checks.Kick = r; }));
    const viaApi = ytMap && ytMap.get(m.id);
    if (viaApi && viaApi.status !== 'unknown') {
      checks.YouTube = { status: viaApi.status, url: viaApi.url || (m.channels[0] ? `https://www.youtube.com/${m.channels[0].handle}/live` : null) };
      if (Number.isFinite(viaApi.viewers)) checks.YouTube.viewers = viaApi.viewers;
    }
    else if (slow && m.channels.length) jobs.push(checkYouTubeLive(m, fetcher, health(), {}, health(), ytApi && ytApi.resolve ? ytApi.resolve : null).then((r) => { checks.YouTube = r; }));
    await Promise.all(jobs);
    // Second opinion: the API route reads each channel's feed, and YouTube's feed can miss a stream that is really live.
    // When the API says "offline" but they are live on Twitch or Kick, read the channel's /live page before believing it.
    const isLive = (r) => (typeof r === 'string' ? r : r && r.status) === 'live';
    if (viaApi && viaApi.status === 'offline' && m.channels.length && (isLive(checks.Twitch) || isLive(checks.Kick))) {
      const page = await checkYouTubeLive(m, fetcher, health(), {}, health(), ytApi && ytApi.resolve ? ytApi.resolve : null).catch(() => null);
      if (page && page.status === 'live') {
        checks.YouTube = page;
        const vid = String(page.url || '').match(/[?&]v=([\w-]{11})/);
        if (vid && ytApi && ytApi.adopt) ytApi.adopt(m.id, vid[1]);
      }
    }
    state.live[m.id] = resolveLive(m, checks, state.live[m.id], nowIso);
  }));
  state.generatedAt = nowIso;
  return state;
}

// Twitch-only round using the official API: quick, and it never touches Kick or YouTube.
// Returns true when Twitch answered.
export async function pollTwitchOnce({ config, helix, state, nowIso }) {
  const answers = await helix.refresh();
  if (!answers) return false;
  for (const m of config.members) {
    if (!m.twitch) continue;
    const status = answers.get(m.twitch.toLowerCase());
    if (!status) continue;
    const checks = (state.checks[m.id] = state.checks[m.id] || {});
    const v = status === 'live' && helix.viewers ? helix.viewers(m.twitch) : null;
    checks.Twitch = Number.isFinite(v) ? { status, viewers: v } : status;
    state.live[m.id] = resolveLive(m, checks, state.live[m.id], nowIso);
  }
  state.generatedAt = nowIso;
  return true;
}

export function publicPayload(state) {
  return { generatedAt: state.generatedAt, members: state.live };
}

// Runs the full collector into a file. Never throws and never overlaps itself.
export function makeDataRefresher({ outFile, seedUrl, collectFn = collect, log = console }) {
  const st = { running: false, generatedAt: null, lastRunAt: null, lastError: null, body: null, runs: 0 };
  async function load() {
    try { st.body = await readFile(outFile, 'utf8'); st.generatedAt = JSON.parse(st.body).generatedAt || null; } catch { /* none yet */ }
  }
  async function refresh() {
    if (st.running) return st;
    st.running = true;
    const started = Date.now();
    try {
      // The first ever run starts from the copy on the website, so video history carries over.
      const haveFile = await access(outFile).then(() => true, () => false);
      const args = ['--out', outFile];
      if (!haveFile && seedUrl) args.push('--previous', seedUrl);
      process.exitCode = undefined;
      const data = await collectFn(args, new Date().toISOString());
      if (!data) throw new Error('collector produced no data');
      await load();
      st.lastError = null;
      st.runs++;
    } catch (e) {
      st.lastError = e.message;
      log.error('data refresh failed:', e.message);
    } finally {
      process.exitCode = undefined; // the collector sets this on failure; a service must not carry it
      st.lastRunAt = new Date().toISOString();
      st.running = false;
      log.log(`data refresh took ${Math.round((Date.now() - started) / 1000)}s, generatedAt ${st.generatedAt}`);
    }
    return st;
  }
  return { st, load, refresh };
}

async function main() {
  const config = JSON.parse(await readFile(join(HERE, '..', 'config', 'members.json'), 'utf8'));
  const errors = validateConfig(config);
  if (errors.length) { console.error('Config problems:\n - ' + errors.join('\n - ')); process.exit(2); }

  const PORT = Number(process.env.PORT || 8787);
  const HOST = process.env.HOST || '127.0.0.1';
  // Websites allowed to read this server from a browser (comma separated).
  const ORIGINS = (process.env.ALLOWED_ORIGIN || 'https://hertzrp.github.io,https://arecoreboys.live,https://www.arecoreboys.live,http://127.0.0.1:5500,http://localhost:5500,http://127.0.0.1:8000,http://localhost:8000')
    .split(',').map((o) => o.trim()).filter(Boolean);
  const STATE_FILE = resolve(process.env.STATE_FILE || join(HERE, 'live-state.json'));
  const base = makeFetcher();
  const fetcher = (url, o) => base(url, { attempts: 1, ...(o || {}) });

  const state = { checks: {}, live: {}, generatedAt: null };
  try { Object.assign(state, JSON.parse(await readFile(STATE_FILE, 'utf8')), { checks: {} }); } catch { /* first run */ }

  // Official Twitch API (optional). Needs TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET; without them
  // Twitch is checked through decapi.me as before.
  const helix = helixFromEnv(process.env, config.members.map((m) => m.twitch).filter(Boolean));
  if (helix) setTwitchProvider(helix);
  console.log(helix ? 'Twitch: using the official API' : 'Twitch: using decapi.me (set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET to use the official API)');

  // Official Kick API (optional). Needs KICK_CLIENT_ID and KICK_CLIENT_SECRET; without them Kick is read from its website as before.
  const kickApi = kickApiFromEnv(process.env, config.members.map((m) => m.kick).filter(Boolean));
  if (kickApi) setKickProvider(kickApi);
  console.log(kickApi ? 'Kick: using the official API' : 'Kick: reading the website (set KICK_CLIENT_ID and KICK_CLIENT_SECRET to use the official API)');

  // Official YouTube API (optional). Needs YOUTUBE_API_KEY; without it YouTube is read from the channels' /live pages.
  const ytApi = youtubeApiFromEnv(process.env, fetcher);
  console.log(ytApi ? 'YouTube: using the official API' : 'YouTube: reading /live pages (set YOUTUBE_API_KEY to use the official API)');

  let tick = 0, running = false;
  async function loop() {
    if (running) return; // never overlap rounds
    running = true;
    try {
      await pollOnce({ config, fetcher, state, slow: tick % 2 === 0, nowIso: new Date().toISOString(), ytApi });
      tick++;
      const tmp = STATE_FILE + '.tmp';
      await writeFile(tmp, JSON.stringify({ live: state.live, generatedAt: state.generatedAt }));
      await rename(tmp, STATE_FILE);
    } catch (e) { console.error('poll failed:', e.message); }
    running = false;
  }
  await loop();
  setInterval(loop, 30_000);

  if (helix) {
    const TWITCH_EVERY_MS = Math.max(5_000, Number(process.env.TWITCH_INTERVAL_MS || 10_000));
    let twitchRunning = false;
    setInterval(async () => {
      if (twitchRunning || running) return; // never overlap with another round
      twitchRunning = true;
      try { await pollTwitchOnce({ config, helix, state, nowIso: new Date().toISOString() }); }
      catch (e) { console.error('twitch poll failed:', e.message); }
      twitchRunning = false;
    }, TWITCH_EVERY_MS);
  }

  // Full collector every few minutes (default 3). Starts after the first live check so the live
  // answer is available right away.
  const DATA_FILE = resolve(process.env.DATA_FILE || join(HERE, 'data.json'));
  const DATA_EVERY_MS = Math.max(60_000, Number(process.env.DATA_INTERVAL_MS || 180_000));
  const data = makeDataRefresher({ outFile: DATA_FILE, seedUrl: process.env.SEED_URL || 'https://hertzrp.github.io/core-hub/data.json' });
  await data.load();
  data.refresh();
  setInterval(() => data.refresh(), DATA_EVERY_MS);

  // Per-address rate limit: 120 requests a minute is plenty for a page that asks once a minute.
  const hits = new Map();
  setInterval(() => hits.clear(), 60_000);

  http.createServer((req, res) => {
    const headers = {
      'access-control-allow-origin': ORIGINS.includes(req.headers.origin) ? req.headers.origin : ORIGINS[0], vary: 'Origin',
      'cache-control': 'public, max-age=10', 'content-type': 'application/json; charset=utf-8'
    };
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    const n = (hits.get(ip) || 0) + 1; hits.set(ip, n);
    if (n > 120) { res.writeHead(429, headers); return res.end('{"error":"slow down"}'); }
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...headers, 'access-control-allow-methods': 'GET' }); return res.end(); }
    const path = (req.url || '').split('?')[0];
    if (path === '/live.json') { res.writeHead(200, headers); return res.end(JSON.stringify(publicPayload(state))); }
    if (path === '/data.json') {
      if (!data.st.body) { res.writeHead(503, headers); return res.end('{"error":"not ready yet"}'); }
      res.writeHead(200, headers); return res.end(data.st.body);
    }
    if (path === '/health') {
      res.writeHead(200, headers);
      return res.end(JSON.stringify({ ok: true, generatedAt: state.generatedAt, dataGeneratedAt: data.st.generatedAt, dataLastRunAt: data.st.lastRunAt, dataLastError: data.st.lastError, youtubeSource: ytApi ? (ytApi.info.ok ? 'official API' : 'official API (last check failed, using /live pages)') : '/live pages', youtubeApiLastOkAt: ytApi ? ytApi.info.lastOkAt : null, youtubeApiLastError: ytApi ? ytApi.info.lastError : null, kickSource: kickApi ? (kickApi.info.ok ? 'official API' : 'official API (last check failed, using website)') : 'website', kickApiLastOkAt: kickApi ? kickApi.info.lastOkAt : null, kickApiLastError: kickApi ? kickApi.info.lastError : null, twitchSource: helix ? (helix.info.ok ? 'official API' : 'official API failing, using decapi.me') : 'decapi.me', twitchApiLastError: helix ? helix.info.lastError : null, twitchApiLastOkAt: helix ? helix.info.lastOkAt : null }));
    }
    res.writeHead(404, headers); res.end('{"error":"not found"}');
  }).listen(PORT, HOST, () => console.log(`live server on http://${HOST}:${PORT}  (CORS origins ${ORIGINS.join(', ')})`));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

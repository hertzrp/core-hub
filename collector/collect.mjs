#!/usr/bin/env node
// CORE hub collector.
// Pulls each member's latest long-form YouTube uploads and who is live on
// Twitch and Kick, then writes one data file the website reads.
// No accounts or API keys: it only uses public, unauthenticated sources.
//
//   node collector/collect.mjs [--out site/data.json] [--previous <path-or-url>] [--fixtures <dir>]
//
// The run never fails just because one source is down: each source is checked
// on its own, and anything that fails keeps its last good value from the
// previous data file.

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USER_AGENT = 'core-hub-collector/1.0 (+unofficial fan hub)';
const TIMEOUT_MS = 10_000;
const LIVE_GRACE_MIN = 15; // keep a last known live status this long when a check fails
const NEW_SCHEMA = 1;

// ---------- small helpers ----------

export function parseArgs(argv) {
  const args = { out: join(ROOT, 'site', 'data.json'), previous: process.env.PREVIOUS_DATA_URL || null, fixtures: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === '--out') { args.out = resolve(v); i++; }
    else if (k === '--previous') { args.previous = v; i++; }
    else if (k === '--fixtures') { args.fixtures = resolve(v); i++; }
  }
  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// fetch with a timeout and one retry on network errors or 5xx/429.
export function makeFetcher({ fixtures } = {}) {
  if (fixtures) {
    // Test mode: map each URL to a file in the fixtures folder.
    return async (url) => {
      const key = url.replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9]+/g, '_');
      try {
        const body = await readFile(join(fixtures, key), 'utf8');
        return { ok: true, status: 200, text: body };
      } catch {
        return { ok: false, status: 404, text: '' };
      }
    };
  }
  return async (url, { attempts = 2 } = {}) => {
    let last = { ok: false, status: 0, text: '', error: 'not attempted' };
    for (let a = 1; a <= attempts; a++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try {
        const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: '*/*' }, signal: ctrl.signal, redirect: 'follow' });
        const text = await res.text();
        last = { ok: res.ok, status: res.status, text };
        if (res.ok || (res.status < 500 && res.status !== 429)) return last;
      } catch (e) {
        last = { ok: false, status: 0, text: '', error: e.name === 'AbortError' ? 'timeout' : e.message };
      } finally {
        clearTimeout(timer);
      }
      if (a < attempts) await sleep(1500 * a);
    }
    return last;
  };
}

// ---------- YouTube ----------

// The "UULF" playlist is a channel's long-form uploads only (no Shorts, no live replays).
export const longFormFeedUrl = (channelId) =>
  `https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${channelId.slice(2)}`;

export function parseFeed(xml, limit) {
  if (typeof xml !== 'string' || !xml.includes('<feed')) return null; // not a feed at all
  const videos = [];
  for (const chunk of xml.split('<entry>').slice(1)) {
    const entry = chunk.split('</entry>')[0];
    const pick = (re) => { const m = entry.match(re); return m ? m[1] : null; };
    const id = pick(/<yt:videoId>([\w-]{6,20})<\/yt:videoId>/);
    const title = pick(/<title>([\s\S]*?)<\/title>/);
    const published = pick(/<published>([^<]+)<\/published>/);
    const views = pick(/<media:statistics views="(\d+)"/);
    if (!id || !title || !published || Number.isNaN(Date.parse(published))) continue; // skip malformed entries
    videos.push({ id, title: decodeEntities(title).trim(), published: new Date(published).toISOString(), views: views ? Number(views) : null });
  }
  videos.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
  return videos.slice(0, limit);
}

async function collectYouTube(channelIds, fetcher, limit, health) {
  const results = {};
  for (const id of channelIds) {
    const res = await fetcher(longFormFeedUrl(id));
    const videos = res.ok ? parseFeed(res.text, limit) : null;
    // An empty or unreadable feed is treated as a failure, so it never wipes out good data.
    if (videos && videos.length) { results[id] = videos; health.ok++; }
    else { health.failed.push({ channel: id, status: res.status, error: res.error || (videos ? 'empty feed' : 'unreadable feed') }); }
    await sleep(250); // be polite: one request at a time with a small gap
  }
  return results;
}

// ---------- Live status ----------

// decapi answers in plain text: "<name> is offline", or an uptime like "2 hours, 5 minutes".
export function parseDecapiUptime(text) {
  const t = String(text || '').trim();
  if (/ is offline$/i.test(t)) return 'offline';
  if (/^\d+ (second|minute|hour|day)s?\b/i.test(t)) return 'live';
  return 'unknown'; // errors, rate limits, user not found
}

// Kick's channel data has livestream: null when offline, or an object with is_live.
export function parseKickChannel(text) {
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== 'object' || !('livestream' in j)) return 'unknown';
    return j.livestream && j.livestream.is_live ? 'live' : 'offline';
  } catch {
    return 'unknown'; // HTML block page, captcha, etc.
  }
}

async function checkTwitch(login, fetcher, health) {
  const res = await fetcher(`https://decapi.me/twitch/uptime/${encodeURIComponent(login)}`);
  const status = res.ok ? parseDecapiUptime(res.text) : 'unknown';
  if (status === 'unknown') health.failed.push({ login, status: res.status, error: res.error || res.text.slice(0, 80) });
  else health.ok++;
  return status;
}

async function checkKick(slug, fetcher, health) {
  const res = await fetcher(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`);
  const status = res.ok ? parseKickChannel(res.text) : 'unknown';
  if (status === 'unknown') health.failed.push({ slug, status: res.status, error: res.error || 'blocked or unreadable' });
  else health.ok++;
  return status;
}

// YouTube has no keyless live API, but a channel's /live page tells us: when the channel is
// live its canonical link points at the stream (watch?v=...) and the player says isLive:true.
// When it isn't, the canonical link points back at the channel. A scheduled stream that hasn't
// started yet also points at a watch page, but is marked isUpcoming, so it counts as offline.
export const youtubeLiveUrl = (channelId) => `https://www.youtube.com/channel/${channelId}/live`;

export function parseYouTubeLive(html, channelId) {
  const h = String(html || '');
  const canon = (h.match(/<link rel="canonical" href="([^"]+)"/) || [])[1] || '';
  if (canon.includes(`/channel/${channelId}`)) return { status: 'offline' };
  const vid = (canon.match(/watch\?v=([\w-]{11})/) || [])[1];
  if (!vid) return { status: 'unknown' }; // consent page, bot check, layout change
  if (/"isUpcoming":true/.test(h)) return { status: 'offline' };
  if (/"isLive":true/.test(h) || /"isLiveNow":true/.test(h)) return { status: 'live', videoId: vid };
  return { status: 'offline' }; // a watch page that isn't live (e.g. a stream that just ended)
}

// Check every YouTube channel a member has; the first one that's live wins.
async function checkYouTubeLive(member, fetcher, health) {
  let sawOffline = false;
  for (const ch of member.channels) {
    const res = await fetcher(youtubeLiveUrl(ch.id));
    const r = res.ok ? parseYouTubeLive(res.text, ch.id) : { status: 'unknown' };
    if (r.status === 'unknown') health.failed.push({ channel: ch.handle, status: res.status, error: res.error || 'unreadable' });
    else health.ok++;
    if (r.status === 'live') return { status: 'live', url: `https://www.youtube.com/watch?v=${r.videoId}` };
    if (r.status === 'offline') sawOffline = true;
    await sleep(250);
  }
  const main = member.channels[0];
  return { status: sawOffline ? 'offline' : 'unknown', url: main ? `https://www.youtube.com/${main.handle}/live` : null };
}

// Turn per-platform results into one status, falling back to the last known value.
export function resolveLive(member, checks, prevLive, nowIso) {
  const now = Date.parse(nowIso);
  const prevPlatforms = new Map((prevLive?.platforms || []).map((p) => [p.platform, p]));
  const platforms = [];
  for (const [platform, result] of Object.entries(checks)) {
    // A check is either a status string or { status, url } (YouTube links straight to the stream).
    const r = typeof result === 'string' ? { status: result } : result;
    const defaultUrl = platform === 'Twitch' ? `https://www.twitch.tv/${member.twitch}`
      : platform === 'Kick' ? `https://kick.com/${member.kick}` : null;
    let url = r.url || defaultUrl;
    let status = r.status;
    let checkedAt = nowIso;
    if (status === 'unknown') {
      const prev = prevPlatforms.get(platform);
      const fresh = prev && prev.checkedAt && now - Date.parse(prev.checkedAt) < LIVE_GRACE_MIN * 60_000;
      if (fresh) { status = prev.status; checkedAt = prev.checkedAt; if (prev.url) url = prev.url; }
    }
    platforms.push({ platform, url, status, checkedAt });
  }
  const liveOn = platforms.filter((p) => p.status === 'live');
  // Live anywhere → live. Otherwise one confirmed "offline" is enough; "unknown" only if nothing answered.
  const anyOffline = platforms.some((p) => p.status === 'offline');
  const status = liveOn.length ? 'live' : anyOffline ? 'offline' : 'unknown';
  const lastLiveAt = liveOn.length ? nowIso : (prevLive?.lastLiveAt || null);
  return { status, platforms, lastLiveAt };
}

// ---------- Assemble ----------

function daysSince(iso, nowIso) {
  return iso ? (Date.parse(nowIso) - Date.parse(iso)) / 86_400_000 : Infinity;
}

export function buildData({ config, videosById, liveByMember, prev, health, nowIso }) {
  const prevVideos = new Map();
  const collectPrev = (ch) => { if (ch && ch.id && Array.isArray(ch.videos) && ch.videos.length) prevVideos.set(ch.id, ch.videos); };
  if (prev) {
    collectPrev(prev.core?.channel);
    for (const m of prev.members || []) for (const ch of m.channels || []) collectPrev(ch);
  }
  const inactiveAfter = config.site.inactiveAfterDays ?? 150;

  const channelOut = (ch) => {
    const videos = videosById[ch.id] || prevVideos.get(ch.id) || [];
    const lastUpload = videos[0]?.published || null;
    return { ...ch, url: `https://www.youtube.com/${ch.handle}`, videos, lastUpload, inactive: daysSince(lastUpload, nowIso) > inactiveAfter, fresh: Boolean(videosById[ch.id]) };
  };

  return {
    schema: NEW_SCHEMA,
    generatedAt: nowIso,
    site: config.site,
    sources: health,
    core: { ...config.core, channel: channelOut(config.core.channel) },
    members: config.members.map((m) => ({ ...m, live: liveByMember[m.id], channels: m.channels.map(channelOut) }))
  };
}

export function validateConfig(config) {
  const errors = [];
  if (!config?.site || !config?.core?.channel?.id || !Array.isArray(config?.members)) errors.push('config needs site, core.channel and members');
  for (const m of config?.members || []) {
    if (!m.id || !m.name) errors.push('every member needs id and name');
    if (!Array.isArray(m.channels) || !m.channels.length) errors.push(`${m.name}: needs at least one channel`);
    for (const ch of m.channels || []) if (!/^UC[\w-]{22}$/.test(ch.id || '')) errors.push(`${m.name}: bad channel id ${ch.id}`);
  }
  return errors;
}

async function loadPrevious(source, fetcher) {
  if (!source) return null;
  try {
    const text = /^https?:/.test(source) ? (await fetcher(source)).text : await readFile(source, 'utf8');
    const j = JSON.parse(text);
    return j && j.schema === NEW_SCHEMA ? j : null;
  } catch {
    return null; // first run, or the previous file is unreadable: start fresh
  }
}

async function writeAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 1));
  await rename(tmp, path); // readers only ever see a complete file
}

export async function run(argv = process.argv.slice(2), nowIso = new Date().toISOString()) {
  const args = parseArgs(argv);
  const config = JSON.parse(await readFile(join(ROOT, 'config', 'members.json'), 'utf8'));
  const errors = validateConfig(config);
  if (errors.length) { console.error('Config problems:\n - ' + errors.join('\n - ')); process.exitCode = 2; return null; }

  const fetcher = makeFetcher({ fixtures: args.fixtures });
  const prev = await loadPrevious(args.previous || args.out, fetcher);

  const health = {
    youtube: { ok: 0, failed: [] },
    twitch: { ok: 0, failed: [] },
    kick: { ok: 0, failed: [] },
    youtubeLive: { ok: 0, failed: [] }
  };

  const channelIds = [...new Set([config.core.channel.id, ...config.members.flatMap((m) => m.channels.map((c) => c.id))])];
  const limit = config.site.videosPerChannel ?? 9;

  // Live checks first: they matter most for freshness.
  const liveByMember = {};
  for (const m of config.members) {
    const checks = {};
    if (m.twitch) checks.Twitch = await checkTwitch(m.twitch, fetcher, health.twitch);
    if (m.kick) checks.Kick = await checkKick(m.kick, fetcher, health.kick);
    if (m.channels.length) checks.YouTube = await checkYouTubeLive(m, fetcher, health.youtubeLive);
    const prevLive = prev?.members?.find((p) => p.id === m.id)?.live;
    liveByMember[m.id] = resolveLive(m, checks, prevLive, nowIso);
    await sleep(200);
  }

  const videosById = await collectYouTube(channelIds, fetcher, limit, health.youtube);

  for (const [name, h] of Object.entries(health)) {
    const prevH = prev?.sources?.[name];
    h.lastSuccessAt = h.ok ? nowIso : (prevH?.lastSuccessAt || null);
  }

  const data = buildData({ config, videosById, liveByMember, prev, health, nowIso });

  const nothingWorked = Object.values(health).every((h) => !h.ok);
  if (nothingWorked && !prev) {
    console.error('Every source failed and there is no previous data to fall back on. Not writing a file.');
    process.exitCode = 1;
    return null;
  }

  await writeAtomic(args.out, data);
  const summary = Object.entries(health).map(([n, h]) => `${n}: ${h.ok} ok, ${h.failed.length} failed`).join(' | ');
  console.log(`Wrote ${args.out} | ${summary}`);
  for (const [n, h] of Object.entries(health)) for (const f of h.failed) console.warn(`  ${n} failed:`, JSON.stringify(f));
  return data;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((e) => { console.error(e); process.exitCode = 1; });
}

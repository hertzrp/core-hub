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

// ---------- CORE full archive ----------
// The RSS feed only lists a channel's latest 15 uploads. For the CORE group channel the site
// shows every video, so the collector also reads the channel's public long-form uploads page.
// That page lists up to ~100 videos (CORE has far fewer), with view counts and "3 days ago"
// style dates. RSS data is exact, so it always wins for the videos it covers.
export const uploadsPageUrl = (channelId) => `https://www.youtube.com/playlist?list=UULF${channelId.slice(2)}`;

export function parseCompactNumber(text) {
  if (typeof text !== 'string') return null;
  const t = text.toLowerCase().replace(/,/g, '');
  if (/^no views/.test(t)) return 0;
  const m = t.match(/(\d+(?:\.\d+)?)\s*(k|m|b|thousand|million|billion)?/);
  if (!m) return null;
  const mult = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 }[m[2]] || 1;
  return Math.round(Number(m[1]) * mult);
}

export function agoToIso(text, nowIso) {
  if (typeof text !== 'string') return null;
  const m = text.toLowerCase().match(/(\d+)\s*(second|sec|s|minute|min|hour|hr|h|day|d|week|wk|w|month|mo|year|yr|y)s?\b\s*ago/);
  if (!m) return null;
  const unit = { second: 1, sec: 1, s: 1, minute: 60, min: 60, hour: 3600, hr: 3600, h: 3600, day: 86400, d: 86400, week: 604800, wk: 604800, w: 604800, month: 2629800, mo: 2629800, year: 31557600, yr: 31557600, y: 31557600 }[m[2]];
  return new Date(Date.parse(nowIso) - Number(m[1]) * unit * 1000).toISOString();
}

export function parseUploadsPage(html, nowIso) {
  if (typeof html !== 'string') return null;
  const m = html.match(/ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s);
  if (!m) return null;
  let data;
  try { data = JSON.parse(m[1]); } catch { return null; }
  const out = [];
  const seen = new Set();
  const push = (v) => { if (v.id && /^[\w-]{11}$/.test(v.id) && v.title && !seen.has(v.id)) { seen.add(v.id); out.push(v); } };
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (o.lockupViewModel) {
      const l = o.lockupViewModel;
      if (l.contentType && l.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return;
      const md = l.metadata?.lockupMetadataViewModel;
      const parts = (md?.metadata?.contentMetadataViewModel?.metadataRows || []).flatMap((r) => r.metadataParts || []);
      let views = null, published = null;
      for (const p of parts) {
        const label = p.accessibilityLabel || p.text?.content || '';
        if (views == null && /views?\b/i.test(label)) views = parseCompactNumber(label);
        if (!published && /ago/i.test(label)) published = agoToIso(label, nowIso);
      }
      push({ id: l.contentId, title: decodeEntities(md?.title?.content || '').trim(), published, views, approx: true });
      return;
    }
    if (o.playlistVideoRenderer) {
      const v = o.playlistVideoRenderer;
      const info = (v.videoInfo?.runs || []).map((r) => r.text).join('');
      const [viewsText = '', agoText = ''] = info.split('•').map((x) => x.trim());
      push({ id: v.videoId, title: decodeEntities((v.title?.runs || []).map((r) => r.text).join('') || v.title?.simpleText || '').trim(), published: agoToIso(agoText, nowIso), views: parseCompactNumber(viewsText), approx: true });
      return;
    }
    for (const k in o) walk(o[k]);
  })(data);
  return out;
}

// Merge the uploads page (complete, approximate) with RSS (latest 15, exact), falling back to
// the previous archive when the page can't be read. Newest first; every video appears once.
export function buildArchive({ page, rss, prevArchive }) {
  const exact = new Map((rss || []).map((v) => [v.id, v]));
  const base = page && page.length ? page : (prevArchive || []);
  const merged = base.map((v) => {
    const r = exact.get(v.id);
    return r ? { ...r } : { id: v.id, title: v.title, published: v.published || null, views: v.views ?? null, approx: true };
  });
  const have = new Set(merged.map((v) => v.id));
  const newer = (rss || []).filter((v) => !have.has(v.id)).map((v) => ({ ...v }));
  return [...newer, ...merged]; // RSS-only videos are the newest; the page is already newest first
}

async function collectCoreArchive(channelId, fetcher, nowIso, health) {
  const res = await fetcher(uploadsPageUrl(channelId));
  const page = res.ok ? parseUploadsPage(res.text, nowIso) : null;
  if (page && page.length) { health.ok++; return page; }
  health.failed.push({ channel: channelId, status: res.status, error: res.error || (page ? 'no videos found' : 'unreadable page') });
  return null;
}

// YouTube's feeds can still list a video the creator has since made private (it then opens as
// "Video unavailable" and has a grey thumbnail). The oEmbed endpoint answers 401 for private
// videos, so check the newest ones and drop those. Only a clear 401 removes a video; any other
// answer (errors, rate limits, timeouts) keeps it, so a hiccup never hides real uploads.
export async function dropPrivateVideos(videos, fetcher, checkCount, cache = null, ttlMs = 30 * 60 * 1000) {
  const out = [];
  let checked = 0;
  const now = Date.now();
  for (const v of videos) {
    if (checked < checkCount) {
      checked++;
      // A video confirmed public a little while ago is not asked about again (the live server
      // runs this every few minutes; this keeps the number of YouTube requests small).
      if (!(cache && now - (cache.get(v.id) || 0) < ttlMs)) {
        const res = await fetcher(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + v.id)}`);
        if (res.status === 401) { cache?.delete(v.id); continue; }
        if (res.ok && cache) cache.set(v.id, now);
        await sleep(100);
      }
    }
    out.push(v);
  }
  return out;
}

const PUBLIC_VIDEOS = new Map(); // video id -> when it was last confirmed public (lives as long as the process)

async function collectYouTube(channelIds, fetcher, limit, health) {
  const results = { full: {} };
  for (const id of channelIds) {
    const res = await fetcher(longFormFeedUrl(id));
    let all = res.ok ? parseFeed(res.text, Infinity) : null;
    if (all) all = await dropPrivateVideos(all, fetcher, limit + 3, PUBLIC_VIDEOS);
    const videos = all && all.slice(0, limit);
    // An empty or unreadable feed is treated as a failure, so it never wipes out good data.
    if (videos && videos.length) { results[id] = videos; results.full[id] = all; health.ok++; }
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

// Optional official Twitch checker (collector/twitch.mjs). When set it is asked first; decapi is the fallback.
let twitchProvider = null;
export function setTwitchProvider(p) { twitchProvider = p || null; }

export async function checkTwitch(login, fetcher, health) {
  if (twitchProvider) {
    const s = await twitchProvider.status(login).catch(() => null);
    if (s) { health.ok++; return s; }
  }
  const res = await fetcher(`https://decapi.me/twitch/uptime/${encodeURIComponent(login)}`);
  const status = res.ok ? parseDecapiUptime(res.text) : 'unknown';
  if (status === 'unknown') health.failed.push({ login, status: res.status, error: res.error || res.text.slice(0, 80) });
  else health.ok++;
  return status;
}

export async function checkKick(slug, fetcher, health) {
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

// Subscriber counts: YouTube shows a rounded count ("1.59M subscribers") on the same public page
// the live check already loads, so reading it costs no extra requests. On a channel page it's in
// the header; on a live watch page it's next to the channel's own name (matched by channel id,
// so counts of other channels shown on the page are never picked up).
export function parseSubscribers(html, channelId) {
  const h = String(html || '');
  const canon = (h.match(/<link rel="canonical" href="([^"]+)"/) || [])[1] || '';
  const NUM = '([\\d.,]+\\s?[KMB]?) subscribers?';
  let m;
  if (/watch\?v=/.test(canon)) {
    const id = channelId.replace(/[^\w-]/g, '');
    m = h.match(new RegExp(`"browseId":"${id}"[^{}]*\\}\\},"subscriberCountText":\\{"accessibility":\\{"accessibilityData":\\{"label":"[^"]*"\\}\\},"simpleText":"${NUM}"`));
  } else if (canon.includes(`/channel/${channelId}`)) {
    m = h.match(new RegExp(`"content":"${NUM}"`));
  }
  if (!m) return null;
  const v = m[1].replace(/\s/g, '');
  return /^\d[\d.,]*[KMB]?$/.test(v) ? v : null;
}

// Check every YouTube channel a member has; the first one that's live wins.
// Every page is read either way, so each channel's subscriber count is picked up too.
export async function checkYouTubeLive(member, fetcher, health, subsById, subsHealth) {
  let sawOffline = false, live = null;
  for (const ch of member.channels) {
    const res = await fetcher(youtubeLiveUrl(ch.id));
    const r = res.ok ? parseYouTubeLive(res.text, ch.id) : { status: 'unknown' };
    if (r.status === 'unknown') health.failed.push({ channel: ch.handle, status: res.status, error: res.error || 'unreadable' });
    else health.ok++;
    if (!(ch.id in subsById)) {
      const subs = res.ok ? parseSubscribers(res.text, ch.id) : null;
      if (subs) { subsById[ch.id] = subs; subsHealth.ok++; }
      else subsHealth.failed.push({ channel: ch.handle, status: res.status, error: res.error || 'count not found' });
    }
    if (r.status === 'live' && !live) live = { status: 'live', url: `https://www.youtube.com/watch?v=${r.videoId}` };
    if (r.status === 'offline') sawOffline = true;
    await sleep(250);
  }
  if (live) return live;
  const main = member.channels[0];
  return { status: sawOffline ? 'offline' : 'unknown', url: main ? `https://www.youtube.com/${main.handle}/live` : null };
}

async function checkCoreSubscribers(channel, fetcher, subsById, subsHealth) {
  const res = await fetcher(youtubeLiveUrl(channel.id));
  const subs = res.ok ? parseSubscribers(res.text, channel.id) : null;
  if (subs) { subsById[channel.id] = subs; subsHealth.ok++; }
  else subsHealth.failed.push({ channel: channel.handle, status: res.status, error: res.error || 'count not found' });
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

export function buildData({ config, videosById, liveByMember, prev, health, nowIso, corePage = null, subsById = {} }) {
  const prevVideos = new Map();
  const prevSubs = new Map();
  const collectPrev = (ch) => {
    if (ch && ch.id && Array.isArray(ch.videos) && ch.videos.length) prevVideos.set(ch.id, ch.videos);
    if (ch && ch.id && ch.subs) prevSubs.set(ch.id, ch.subs);
  };
  if (prev) {
    collectPrev(prev.core?.channel);
    for (const m of prev.members || []) for (const ch of m.channels || []) collectPrev(ch);
  }
  const inactiveAfter = config.site.inactiveAfterDays ?? 150;

  const channelOut = (ch) => {
    const videos = videosById[ch.id] || prevVideos.get(ch.id) || [];
    const lastUpload = videos[0]?.published || null;
    // Fresh count from this run, else last run's, else the number typed into the config.
    const subs = subsById[ch.id] || prevSubs.get(ch.id) || ch.subs;
    return { ...ch, subs, url: `https://www.youtube.com/${ch.handle}`, videos, lastUpload, inactive: daysSince(lastUpload, nowIso) > inactiveAfter, fresh: Boolean(videosById[ch.id]) };
  };

  return {
    schema: NEW_SCHEMA,
    generatedAt: nowIso,
    site: { ...config.site, subsUpdatedAt: Object.keys(subsById).length ? nowIso : (prev?.site?.subsUpdatedAt || null) },
    sources: health,
    core: (() => {
      const channel = channelOut(config.core.channel);
      const rss = videosById.full?.[config.core.channel.id] || channel.videos;
      channel.allVideos = buildArchive({ page: corePage, rss, prevArchive: prev?.core?.channel?.allVideos });
      return { ...config.core, channel };
    })(),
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
    youtubeLive: { ok: 0, failed: [] },
    coreArchive: { ok: 0, failed: [] },
    subscribers: { ok: 0, failed: [] }
  };
  const subsById = {};

  const channelIds = [...new Set([config.core.channel.id, ...config.members.flatMap((m) => m.channels.map((c) => c.id))])];
  const limit = config.site.videosPerChannel ?? 9;

  // Live checks first: they matter most for freshness.
  const liveByMember = {};
  for (const m of config.members) {
    const checks = {};
    if (m.twitch) checks.Twitch = await checkTwitch(m.twitch, fetcher, health.twitch);
    if (m.kick) checks.Kick = await checkKick(m.kick, fetcher, health.kick);
    if (m.channels.length) checks.YouTube = await checkYouTubeLive(m, fetcher, health.youtubeLive, subsById, health.subscribers);
    const prevLive = prev?.members?.find((p) => p.id === m.id)?.live;
    liveByMember[m.id] = resolveLive(m, checks, prevLive, nowIso);
    await sleep(200);
  }

  const videosById = await collectYouTube(channelIds, fetcher, limit, health.youtube);
  await checkCoreSubscribers(config.core.channel, fetcher, subsById, health.subscribers);
  const corePage = await collectCoreArchive(config.core.channel.id, fetcher, nowIso, health.coreArchive);

  for (const [name, h] of Object.entries(health)) {
    const prevH = prev?.sources?.[name];
    h.lastSuccessAt = h.ok ? nowIso : (prevH?.lastSuccessAt || null);
  }

  const data = buildData({ config, videosById, liveByMember, prev, health, nowIso, corePage, subsById });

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

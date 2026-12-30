// Tests for the collector. Run with: node --test test/collector.test.mjs
// Uses saved copies of real responses (fixtures), so it needs no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseFeed, dropPrivateVideos, parseDecapiUptime, parseKickChannel, resolveLive, decodeEntities, parseYouTubeLive, youtubeLiveUrl,
  longFormFeedUrl, validateConfig, run, parseUploadsPage, parseCompactNumber, agoToIso, buildArchive, uploadsPageUrl, parseSubscribers } from '../collector/collect.mjs';

const config = JSON.parse(await readFile(new URL('../config/members.json', import.meta.url), 'utf8'));

// A trimmed copy of a real long-form feed (Stable Ronaldo More, Dec 2026).
function feedFor(channelId, titles, startIso = '2026-12-09T20:24:44+00:00') {
  const entries = titles.map((t, i) => {
    const published = new Date(Date.parse(startIso) - i * 86_400_000).toISOString().replace('.000Z', '+00:00');
    const vid = (channelId.slice(2, 8) + 'v' + i).padEnd(11, 'x').slice(0, 11);
    return `<entry>
  <id>yt:video:${vid}</id>
  <yt:videoId>${vid}</yt:videoId>
  <yt:channelId>${channelId}</yt:channelId>
  <title>${t}</title>
  <published>${published}</published>
  <media:group>
   <media:thumbnail url="https://i3.ytimg.com/vi/${vid}/hqdefault.jpg" width="480" height="360"/>
   <media:description>desc &amp; more</media:description>
   <media:community><media:statistics views="${17209 + i}"/></media:community>
  </media:group>
 </entry>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <yt:channelId>${channelId}</yt:channelId>
 <title>Videos</title>
 ${entries.join('\n')}
</feed>`;
}

const fixtureKey = (url) => url.replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9]+/g, '_');

test('parses a real-shaped feed, decodes titles, sorts newest first', () => {
  const xml = feedFor('UCTWPP2qKNdc781NMVDGFAwg', ['I Went $5,000,000 Exotic Car Shopping!', 'Annoying CORE &amp; Friends For 25 Minutes..']);
  const v = parseFeed(xml, 9);
  assert.equal(v.length, 2);
  assert.equal(v[0].title, 'I Went $5,000,000 Exotic Car Shopping!');
  assert.equal(v[1].title, 'Annoying CORE & Friends For 25 Minutes..');
  assert.equal(v[0].views, 17209);
  assert.ok(Date.parse(v[0].published) > Date.parse(v[1].published));
});

test('rejects things that are not feeds and skips broken entries', () => {
  assert.equal(parseFeed('<html>blocked</html>', 9), null);
  assert.equal(parseFeed('', 9), null);
  const broken = '<feed><entry><title>no id</title></entry></feed>';
  assert.deepEqual(parseFeed(broken, 9), []);
});

test('long-form feed url uses the UULF playlist', () => {
  assert.equal(longFormFeedUrl('UC6H8_DvqnEp1tYEp10GzH0g'), 'https://www.youtube.com/feeds/videos.xml?playlist_id=UULF6H8_DvqnEp1tYEp10GzH0g');
});

test('reads decapi Twitch answers', () => {
  assert.equal(parseDecapiUptime('lacy is offline'), 'offline');
  assert.equal(parseDecapiUptime('2 hours, 5 minutes, 3 seconds'), 'live');
  assert.equal(parseDecapiUptime('1 minute, 2 seconds'), 'live');
  assert.equal(parseDecapiUptime('User not found: nobody'), 'unknown');
  assert.equal(parseDecapiUptime('Too Many Requests'), 'unknown');
  assert.equal(parseDecapiUptime(''), 'unknown');
});

test('reads Kick channel answers', () => {
  assert.equal(parseKickChannel(JSON.stringify({ slug: 'lacy', livestream: null })), 'offline');
  assert.equal(parseKickChannel(JSON.stringify({ slug: 'lacy', livestream: { is_live: true } })), 'live');
  assert.equal(parseKickChannel('<html>Just a moment...</html>'), 'unknown');
  assert.equal(parseKickChannel(JSON.stringify({ error: 'nope' })), 'unknown');
});

test('YouTube /live page: live, offline, upcoming and unreadable', () => {
  const id = 'UCabc';
  const live = '<link rel="canonical" href="https://www.youtube.com/watch?v=4t4AQ15yj1M">..."videoDetails":{"videoId":"4t4AQ15yj1M","isLive":true}';
  assert.deepEqual(parseYouTubeLive(live, id), { status: 'live', videoId: '4t4AQ15yj1M' });
  assert.equal(parseYouTubeLive('<link rel="canonical" href="https://www.youtube.com/channel/UCabc">', id).status, 'offline');
  assert.equal(parseYouTubeLive('<link rel="canonical" href="https://www.youtube.com/watch?v=4t4AQ15yj1M">"isUpcoming":true', id).status, 'offline');
  assert.equal(parseYouTubeLive('<html>Before you continue to YouTube</html>', id).status, 'unknown');
  // Canonical link reads "undefined" (seen from the server): the stream is read from the page data instead.
  const undef = '<link rel="canonical" href="undefined">{"videoDetails":{"videoId":"ZutkYexO-Ck","title":"x","lengthSeconds":"0","isLive":true,"isLiveContent":true}}';
  assert.deepEqual(parseYouTubeLive(undef, id), { status: 'live', videoId: 'ZutkYexO-Ck' });
  assert.equal(parseYouTubeLive('<link rel="canonical" href="undefined">var ytInitialData = {"header":{}}', id).status, 'offline');
  assert.equal(parseYouTubeLive('<link rel="canonical" href="undefined"><html>nothing useful</html>', id).status, 'unknown');
});

test('a failed live check keeps the last known status for 15 minutes, then says unknown', () => {
  const m = { twitch: 'lacy', kick: 'lacy' };
  const prev = { status: 'live', lastLiveAt: '2026-12-10T07:00:00Z', platforms: [{ platform: 'Twitch', status: 'live', checkedAt: '2026-12-10T07:00:00Z' }] };
  const soon = resolveLive(m, { Twitch: 'unknown', Kick: 'offline' }, prev, '2026-12-10T07:10:00Z');
  assert.equal(soon.status, 'live');
  const late = resolveLive(m, { Twitch: 'unknown', Kick: 'offline' }, prev, '2026-12-10T07:30:00Z');
  assert.equal(late.platforms.find((p) => p.platform === 'Twitch').status, 'unknown');
  assert.equal(late.status, 'offline'); // Kick confirmed offline, so the member shows offline
  assert.equal(resolveLive(m, { Twitch: 'unknown', Kick: 'unknown' }, prev, '2026-12-10T07:30:00Z').status, 'unknown');
  assert.equal(late.lastLiveAt, '2026-12-10T07:00:00Z');
});

test('multistream shows both platforms', () => {
  const r = resolveLive({ twitch: 'lacy', kick: 'lacy' }, { Twitch: 'live', Kick: 'live' }, null, '2026-12-10T07:00:00Z');
  assert.equal(r.status, 'live');
  assert.deepEqual(r.platforms.map((p) => p.url), ['https://www.twitch.tv/lacy', 'https://kick.com/lacy']);
});

test('entity decoding', () => {
  assert.equal(decodeEntities('Kai &amp; Friends &#39;24 &#x1F525;'), "Kai & Friends '24 \u{1F525}");
});

test('the member list is valid', () => {
  assert.deepEqual(validateConfig(config), []);
});

test('full run: partial failures fall back to the previous data and never wipe it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'corehub-'));
  const fx = join(dir, 'fx');
  await (await import('node:fs/promises')).mkdir(fx);
  const ids = [...new Set([config.core.channel.id, ...config.members.flatMap((m) => m.channels.map((c) => c.id))])];
  const failing = ids[1]; // this channel's feed will be missing
  for (const id of ids) if (id !== failing) await writeFile(join(fx, fixtureKey(longFormFeedUrl(id))), feedFor(id, ['Video A', 'Video B', 'Video C']));
  for (const m of config.members) {
    if (m.twitch) await writeFile(join(fx, fixtureKey(`https://decapi.me/twitch/uptime/${m.twitch}`)), m.id === 'lacy' ? '1 hour, 2 minutes' : `${m.twitch} is offline`);
    if (m.kick) await writeFile(join(fx, fixtureKey(`https://kick.com/api/v2/channels/${m.kick}`)), JSON.stringify({ slug: m.kick, livestream: m.id === 'lacy' ? { is_live: true } : null }));
    for (const c of m.channels) {
      const page = m.id === 'silky' && c === m.channels[0]
        ? `<link rel="canonical" href="https://www.youtube.com/watch?v=SilkyLive01">"isLive":true"browseId":"${c.id}","canonicalBaseUrl":"/@x"}},"subscriberCountText":{"accessibility":{"accessibilityData":{"label":"412 thousand subscribers"}},"simpleText":"412K subscribers"`
        : m.id === 'adapt' && c === m.channels[0]
          ? `<link rel="canonical" href="https://www.youtube.com/channel/${c.id}">` // count missing: falls back
          : `<link rel="canonical" href="https://www.youtube.com/channel/${c.id}">"content":"9.99M subscribers"`;
      await writeFile(join(fx, fixtureKey(youtubeLiveUrl(c.id))), page);
    }
  }
  // Previous data has videos for the failing channel.
  const prevPath = join(dir, 'prev.json');
  const prevVideos = [{ id: 'oldvideo001', title: 'Kept from last run', published: '2026-12-01T00:00:00.000Z', views: 5 }];
  const prev = {
    schema: 1,
    site: { subsUpdatedAt: '2026-12-01T00:00:00.000Z' },
    core: { channel: { id: config.core.channel.id, videos: [] } },
    members: config.members.map((m) => ({ id: m.id, channels: m.channels.map((c) => ({ id: c.id, videos: c.id === failing ? prevVideos : [] })) })),
    sources: {}
  };
  await writeFile(prevPath, JSON.stringify(prev));

  const out = join(dir, 'data.json');
  const data = await run(['--out', out, '--fixtures', fx, '--previous', prevPath], '2026-12-10T08:00:00.000Z');
  assert.ok(data, 'run produced data');
  const written = JSON.parse(await readFile(out, 'utf8'));
  const allChannels = written.members.flatMap((m) => m.channels);
  const kept = allChannels.find((c) => c.id === failing);
  assert.equal(kept.videos[0].title, 'Kept from last run');
  assert.equal(kept.fresh, false);
  assert.equal(written.sources.youtube.failed.length, 1);
  const lacy = written.members.find((m) => m.id === 'lacy');
  assert.equal(lacy.live.status, 'live');
  assert.equal(lacy.live.platforms.filter((p) => p.status === 'live').length, 2);
  const adapt = written.members.find((m) => m.id === 'adapt');
  assert.equal(adapt.live.status, 'offline');
  const silky = written.members.find((m) => m.id === 'silky');
  assert.equal(silky.live.status, 'live');
  const yt = silky.live.platforms.find((p) => p.platform === 'YouTube');
  assert.equal(yt.url, 'https://www.youtube.com/watch?v=SilkyLive01');
  assert.equal(written.core.channel.videos.length, 3);
  // The uploads page wasn't available here, so the full archive falls back to the RSS videos.
  assert.equal(written.sources.coreArchive.failed.length, 1);
  assert.equal(written.core.channel.allVideos.length, 3);
  // Subscriber counts: fresh where readable, config value where not.
  assert.equal(silky.channels[0].subs, '412K');
  assert.equal(adapt.channels[0].subs, config.members.find((m) => m.id === 'adapt').channels[0].subs);
  assert.equal(adapt.channels[1].subs, '9.99M');
  assert.equal(written.site.subsUpdatedAt, '2026-12-10T08:00:00.000Z');
  assert.equal(written.sources.subscribers.failed.length, 2); // Adapt main + CORE (no page saved)
});

test('subscriber counts: channel header, live watch page, and never another channel', () => {
  const id = 'UCabcdefghijklmnopqrstuv';
  const header = `<link rel="canonical" href="https://www.youtube.com/channel/${id}">` +
    `{"content":"1.59M subscribers"}...{"simpleText":"5.9M subscribers"}{"content":"2.1M subscribers"}`;
  assert.equal(parseSubscribers(header, id), '1.59M');
  const watch = `<link rel="canonical" href="https://www.youtube.com/watch?v=abc">` +
    `"browseId":"UCotherchannelxxxxxxxxxx","canonicalBaseUrl":"/@o"}},"subscriberCountText":{"accessibility":{"accessibilityData":{"label":"9 million"}},"simpleText":"9M subscribers"` +
    `"browseId":"${id}","canonicalBaseUrl":"/@me"}},"subscriberCountText":{"accessibility":{"accessibilityData":{"label":"488 thousand subscribers"}},"simpleText":"488K subscribers"`;
  assert.equal(parseSubscribers(watch, id), '488K');
  assert.equal(parseSubscribers(`<link rel="canonical" href="https://www.youtube.com/channel/UCsomeoneelse">{"content":"1M subscribers"}`, id), null);
  assert.equal(parseSubscribers('', id), null);
  assert.equal(parseSubscribers(`<link rel="canonical" href="https://www.youtube.com/channel/${id}">{"content":"1 subscriber"}`, id), '1');
});

test('CORE uploads page: reads every video with views and approximate dates', async () => {
  const html = await readFile(new URL('./fixtures/core-uploads.html', import.meta.url), 'utf8');
  const now = '2026-12-10T18:00:00.000Z';
  const vids = parseUploadsPage(html, now);
  assert.equal(vids.length, 30);
  assert.equal(vids[0].id, '35S7CRl1y4U');
  assert.equal(vids[0].title, 'CORE LAST TO PEE');
  assert.equal(vids[0].views, 2_300_000);
  assert.equal(vids[0].published, '2026-12-07T18:00:00.000Z');
  assert.equal(vids.at(-1).id, 'Wrc7pCsGKTI');
  assert.ok(vids.every((v) => v.approx && v.published && v.views > 0));
  assert.equal(parseUploadsPage('<html>consent page</html>', now), null);
  assert.equal(parseUploadsPage('<script>var ytInitialData = {broken;</script>', now), null);
  assert.equal(uploadsPageUrl('UC6H8_DvqnEp1tYEp10GzH0g'), 'https://www.youtube.com/playlist?list=UULF6H8_DvqnEp1tYEp10GzH0g');
});

test('compact numbers and "ago" dates', () => {
  assert.equal(parseCompactNumber('2.3 million views'), 2_300_000);
  assert.equal(parseCompactNumber('812K'), 812_000);
  assert.equal(parseCompactNumber('1,234 views'), 1234);
  assert.equal(parseCompactNumber('No views'), 0);
  assert.equal(parseCompactNumber('views'), null);
  const now = '2026-12-10T00:00:00.000Z';
  assert.equal(agoToIso('3 days ago', now), '2026-12-07T00:00:00.000Z');
  assert.equal(agoToIso('3d ago', now), '2026-12-07T00:00:00.000Z');
  assert.equal(agoToIso('2 weeks ago', now), '2026-11-26T00:00:00.000Z');
  assert.equal(agoToIso('Streamed 1 hour ago', now), '2026-12-09T23:00:00.000Z');
  assert.equal(agoToIso('yesterday', now), null);
});

test('CORE archive: exact RSS data wins, new uploads lead, previous archive is the fallback', () => {
  const page = [
    { id: 'aaaaaaaaaaa', title: 'A', published: '2026-12-07T00:00:00.000Z', views: 2_300_000, approx: true },
    { id: 'bbbbbbbbbbb', title: 'B', published: '2026-11-30T00:00:00.000Z', views: 3_500_000, approx: true },
    { id: 'ccccccccccc', title: 'C', published: '2026-06-01T00:00:00.000Z', views: 100, approx: true }
  ];
  const rss = [
    { id: 'nnnnnnnnnnn', title: 'Brand new', published: '2026-12-10T01:00:00.000Z', views: 10 },
    { id: 'aaaaaaaaaaa', title: 'A', published: '2026-12-06T21:37:11.000Z', views: 2_284_932 }
  ];
  const all = buildArchive({ page, rss, prevArchive: null });
  assert.deepEqual(all.map((v) => v.id), ['nnnnnnnnnnn', 'aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
  assert.equal(all[1].views, 2_284_932);
  assert.equal(all[1].approx, undefined);
  assert.equal(all[2].approx, true);
  // Page unreadable this run: keep last run's archive, refreshed with RSS.
  const fallback = buildArchive({ page: null, rss, prevArchive: page });
  assert.deepEqual(fallback.map((v) => v.id), ['nnnnnnnnnnn', 'aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
  // Nothing at all from the page or before: RSS alone.
  assert.equal(buildArchive({ page: null, rss, prevArchive: null }).length, 2);
});

test('private videos are dropped; errors never hide real uploads', async () => {
  const vids = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  const status = { b: 401, c: 500, d: 404 };
  const fetcher = async (url) => {
    const id = decodeURIComponent(url).match(/v=([a-z])/)[1];
    return { ok: !status[id], status: status[id] || 200, text: '' };
  };
  const out = await dropPrivateVideos(vids, fetcher, 4);
  assert.deepEqual(out.map((v) => v.id), ['a', 'c', 'd', 'e']);
  // Videos past the check window are never looked at.
  let calls = 0;
  await dropPrivateVideos(vids, async () => { calls++; return { ok: true, status: 200, text: '' }; }, 2);
  assert.equal(calls, 2);
});

test('live server: polls every platform, serves a payload, keeps last good on failure', async () => {
  const { pollOnce, publicPayload } = await import('../server/live-server.mjs');
  const config = { members: [{ id: 'a', twitch: 'aa', kick: 'ak', channels: [] }, { id: 'b', twitch: 'bb', channels: [] }] };
  let twitchBroken = false;
  const fetcher = async (url) => {
    if (url.includes('decapi.me/twitch/uptime/aa')) return { ok: true, status: 200, text: twitchBroken ? 'x' : '3 hours, 2 minutes' };
    if (url.includes('decapi.me/twitch/uptime/bb')) return { ok: true, status: 200, text: 'bb is offline' };
    if (url.includes('kick.com/api/v2/channels/ak')) return { ok: true, status: 200, text: JSON.stringify({ livestream: { is_live: true } }) };
    return { ok: false, status: 500, text: '' };
  };
  const state = { checks: {}, live: {}, generatedAt: null };
  await pollOnce({ config, fetcher, state, slow: true, nowIso: '2026-12-14T20:00:00.000Z' });
  const out = publicPayload(state);
  assert.equal(out.members.a.status, 'live');
  assert.deepEqual(out.members.a.platforms.map((p) => [p.platform, p.status]), [['Twitch', 'live'], ['Kick', 'live']]);
  assert.equal(out.members.b.status, 'offline');
  assert.equal(out.generatedAt, '2026-12-14T20:00:00.000Z');
  // A failed check keeps the last known status for a few minutes instead of flipping to offline.
  twitchBroken = true;
  await pollOnce({ config, fetcher, state, slow: false, nowIso: '2026-12-14T20:00:30.000Z' });
  assert.equal(state.live.a.platforms.find((p) => p.platform === 'Twitch').status, 'live');
});

test('private-video check: a video confirmed public is not asked about again for a while', async () => {
  const vids = [{ id: 'a' }, { id: 'b' }];
  const cache = new Map();
  let calls = 0;
  const ok = async () => { calls++; return { ok: true, status: 200, text: '' }; };
  await dropPrivateVideos(vids, ok, 5, cache);
  assert.equal(calls, 2);
  await dropPrivateVideos(vids, ok, 5, cache);
  assert.equal(calls, 2); // served from the cache
  // A video that later turns private is caught as soon as its cache entry expires.
  cache.set('b', Date.now() - 31 * 60 * 1000);
  const out = await dropPrivateVideos(vids, async (u) => (u.includes('watch%3Fv%3Db') ? { ok: false, status: 401, text: '' } : ok()), 5, cache);
  assert.deepEqual(out.map((v) => v.id), ['a']);
});

test('data refresher: runs the collector into a file, serves it, survives failures, never overlaps', async () => {
  const { makeDataRefresher } = await import('../server/live-server.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'corehub-'));
  const outFile = join(dir, 'data.json');
  const quiet = { log() {}, error() {} };
  const seen = [];
  let fail = false;
  const collectFn = async (args, nowIso) => {
    seen.push(args);
    if (fail) { process.exitCode = 1; return null; }
    await writeFile(outFile, JSON.stringify({ generatedAt: nowIso, members: [] }));
    return { generatedAt: nowIso };
  };
  const r = makeDataRefresher({ outFile, seedUrl: 'https://example.test/data.json', collectFn, log: quiet });
  await r.load();
  assert.equal(r.st.body, null); // nothing yet
  await r.refresh();
  assert.ok(r.st.generatedAt && JSON.parse(r.st.body).generatedAt === r.st.generatedAt);
  // First run seeds history from the website's copy; later runs read their own file.
  assert.deepEqual(seen[0], ['--out', outFile, '--previous', 'https://example.test/data.json']);
  await r.refresh();
  assert.deepEqual(seen[1], ['--out', outFile]);
  // A failing run keeps serving the last good file and records the error, and does not set a failing exit code.
  const good = r.st.body;
  fail = true;
  await r.refresh();
  assert.equal(r.st.body, good);
  assert.ok(r.st.lastError);
  assert.notEqual(process.exitCode, 1);
  // Two refreshes at once run the collector once.
  fail = false;
  const before = seen.length;
  await Promise.all([r.refresh(), r.refresh()]);
  assert.equal(seen.length, before + 1);
});

// ---------- Official Twitch API ----------

function fakeTwitch({ live = [], tokenFails = false, streamsStatus = 200, expireFirstToken = false } = {}) {
  const calls = { token: 0, streams: [] };
  const state = { live };
  const fetchFn = async (url, opts = {}) => {
    if (String(url).startsWith('https://id.twitch.tv/oauth2/token')) {
      calls.token++;
      if (tokenFails) return { ok: false, status: 400, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok' + calls.token, expires_in: 3600 }) };
    }
    calls.streams.push({ url: String(url), headers: opts.headers });
    if (expireFirstToken && calls.streams.length === 1) return { ok: false, status: 401, json: async () => ({}) };
    if (streamsStatus !== 200) return { ok: false, status: streamsStatus, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ data: state.live.map((l) => ({ user_login: l, type: 'live' })) }) };
  };
  return { fetchFn, calls, state };
}
const quiet = { error() {}, log() {} };

test('twitch api: one batch request answers for every member; missing means offline', async () => {
  const { makeHelix } = await import('../collector/twitch.mjs');
  const t = fakeTwitch({ live: ['Silky'] }); // Twitch can return names in any case
  const h = makeHelix({ clientId: 'id', clientSecret: 'secret', logins: ['silky', 'adapt', 'lacy'], fetchFn: t.fetchFn, log: quiet });
  const m = await h.refresh();
  assert.deepEqual([...m], [['silky', 'live'], ['adapt', 'offline'], ['lacy', 'offline']]);
  assert.equal(t.calls.streams.length, 1);
  assert.ok(t.calls.streams[0].url.includes('user_login=silky') && t.calls.streams[0].url.includes('user_login=adapt') && t.calls.streams[0].url.includes('user_login=lacy'));
  assert.equal(t.calls.streams[0].headers['Client-Id'], 'id');
  assert.equal(t.calls.streams[0].headers.Authorization, 'Bearer tok1');
  await h.refresh();
  assert.equal(t.calls.token, 1, 'the token is reused');
});

test('twitch api: an expired token is replaced once; errors return null and never throw', async () => {
  const { makeHelix } = await import('../collector/twitch.mjs');
  const t = fakeTwitch({ live: ['adapt'], expireFirstToken: true });
  const h = makeHelix({ clientId: 'id', clientSecret: 's', logins: ['adapt'], fetchFn: t.fetchFn, log: quiet });
  assert.equal((await h.refresh()).get('adapt'), 'live');
  assert.equal(t.calls.token, 2);
  const bad = makeHelix({ clientId: 'id', clientSecret: 'wrong', logins: ['adapt'], fetchFn: fakeTwitch({ tokenFails: true }).fetchFn, log: quiet });
  assert.equal(await bad.refresh(), null);
  assert.equal(bad.info.ok, false);
  assert.match(bad.info.lastError, /token request failed/);
  assert.equal(await bad.status('adapt'), null);
  const down = makeHelix({ clientId: 'id', clientSecret: 's', logins: ['adapt'], fetchFn: fakeTwitch({ streamsStatus: 503 }).fetchFn, log: quiet });
  assert.equal(await down.refresh(), null);
});

test('twitch api: needs both environment values; the collector uses it first and decapi as the fallback', async () => {
  const { helixFromEnv } = await import('../collector/twitch.mjs');
  const { checkTwitch, setTwitchProvider } = await import('../collector/collect.mjs');
  assert.equal(helixFromEnv({}, ['a']), null);
  assert.equal(helixFromEnv({ TWITCH_CLIENT_ID: 'x' }, ['a']), null);
  assert.ok(helixFromEnv({ TWITCH_CLIENT_ID: 'x', TWITCH_CLIENT_SECRET: 'y' }, ['a']));
  const decapi = async () => ({ ok: true, status: 200, text: 'aa is offline' });
  const t = fakeTwitch({ live: ['aa'] });
  const h = (await import('../collector/twitch.mjs')).makeHelix({ clientId: 'i', clientSecret: 's', logins: ['aa'], fetchFn: t.fetchFn, cacheMs: 0, log: quiet });
  setTwitchProvider(h);
  const health = { ok: 0, failed: [] };
  assert.equal(await checkTwitch('aa', decapi, health), 'live', 'the official answer wins over decapi');
  t.state.live = []; // Twitch API now fails
  const broken = (await import('../collector/twitch.mjs')).makeHelix({ clientId: 'i', clientSecret: 's', logins: ['aa'], fetchFn: fakeTwitch({ streamsStatus: 500 }).fetchFn, cacheMs: 0, log: quiet });
  setTwitchProvider(broken);
  assert.equal(await checkTwitch('aa', decapi, { ok: 0, failed: [] }), 'offline', 'falls back to decapi');
  setTwitchProvider(null);
});

test('twitch api: a quick round flips a member live then offline without touching other platforms', async () => {
  const { pollTwitchOnce } = await import('../server/live-server.mjs');
  const { makeHelix } = await import('../collector/twitch.mjs');
  const config = { members: [{ id: 'silky', twitch: 'silky', kick: 'silky', channels: [] }, { id: 'adapt', twitch: 'adapt', channels: [] }] };
  const t = fakeTwitch({ live: [] });
  const h = makeHelix({ clientId: 'i', clientSecret: 's', logins: ['silky', 'adapt'], fetchFn: t.fetchFn, cacheMs: 0, log: quiet });
  const state = { checks: { silky: { Kick: 'offline' } }, live: {}, generatedAt: null };
  assert.equal(await pollTwitchOnce({ config, helix: h, state, nowIso: '2026-12-15T20:38:00.000Z' }), true);
  assert.equal(state.live.silky.status, 'offline');
  t.state.live = ['silky'];
  await pollTwitchOnce({ config, helix: h, state, nowIso: '2026-12-15T20:38:10.000Z' });
  assert.equal(state.live.silky.status, 'live');
  assert.equal(state.live.silky.platforms.find((p) => p.platform === 'Kick').status, 'offline');
  t.state.live = [];
  await pollTwitchOnce({ config, helix: h, state, nowIso: '2026-12-15T20:38:20.000Z' });
  assert.equal(state.live.silky.status, 'offline', 'offline shows on the very next round, no holding');
  assert.equal(state.generatedAt, '2026-12-15T20:38:20.000Z');
  // If Twitch does not answer, nothing changes.
  const down = makeHelix({ clientId: 'i', clientSecret: 's', logins: ['silky'], fetchFn: fakeTwitch({ streamsStatus: 500 }).fetchFn, cacheMs: 0, log: quiet });
  assert.equal(await pollTwitchOnce({ config, helix: down, state, nowIso: '2026-12-15T20:39:00.000Z' }), false);
  assert.equal(state.generatedAt, '2026-12-15T20:38:20.000Z');
});

// ---------- Video lengths ----------

const pageWith = (renderers) => `<html><script>var ytInitialData = ${JSON.stringify({ contents: renderers })};</script></html>`;

test('video length: times parse, and anything else is ignored', async () => {
  const { parseDuration } = await import('../collector/collect.mjs');
  assert.equal(parseDuration('0:45'), 45);
  assert.equal(parseDuration('12:34'), 754);
  assert.equal(parseDuration('1:02:03'), 3723);
  assert.equal(parseDuration(' 8:05 '), 485);
  for (const bad of ['LIVE', 'UPCOMING', '', null, undefined, '1.2M views', 'Episode 1:23 recap', '0:00', '99:99:99:99']) assert.equal(parseDuration(bad), null, String(bad));
});

test('video length: found in each layout YouTube has used, and never read from a title', async () => {
  const { findDuration, parseUploadsPage } = await import('../collector/collect.mjs');
  assert.equal(findDuration({ lengthSeconds: '754' }), 754);
  assert.equal(findDuration({ lengthText: { simpleText: '12:34' } }), 754);
  assert.equal(findDuration({ thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: '1:02:03' } } }] }), 3723);
  assert.equal(findDuration({ contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: '9:59' } }] } }] } } }), 599);
  assert.equal(findDuration({ title: { runs: [{ text: '3:45' }] }, videoInfo: { runs: [{ text: '1.2M views' }] } }), null);
  assert.equal(findDuration({ lengthText: { simpleText: 'LIVE' } }), null);
  assert.equal(findDuration(null), null);

  const old = pageWith([{ playlistVideoRenderer: { videoId: 'aaaaaaaaaaa', title: { runs: [{ text: 'Old layout' }] }, videoInfo: { runs: [{ text: '1.2M views' }, { text: ' • ' }, { text: '2 days ago' }] }, lengthText: { simpleText: '14:21' }, lengthSeconds: '861' } }]);
  const next = pageWith([{ lockupViewModel: { contentId: 'bbbbbbbbbbb', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: '21:05' } }] } }] } },
    metadata: { lockupMetadataViewModel: { title: { content: 'New layout' }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: '3.4K views' } }, { text: { content: '5 hours ago' } }] }] } } } } } }]);
  const o = parseUploadsPage(old, '2026-12-15T00:00:00.000Z');
  const n = parseUploadsPage(next, '2026-12-15T00:00:00.000Z');
  assert.equal(o[0].duration, 861);
  assert.equal(n[0].duration, 1265);
  const none = parseUploadsPage(pageWith([{ playlistVideoRenderer: { videoId: 'ccccccccccc', title: { simpleText: 'No length here' } } }]), '2026-12-15T00:00:00.000Z');
  assert.equal(none[0].duration, null, 'a missing length stays missing');
});

test('video length: remembered from before, asked for only when missing, and never loops', async () => {
  const { collectDurations } = await import('../collector/collect.mjs');
  const pageFor = (items) => pageWith(items.map(([id, len]) => ({ playlistVideoRenderer: { videoId: id, title: { simpleText: 'T ' + id }, videoInfo: { runs: [{ text: '10 views' }, { text: ' • ' }, { text: '1 day ago' }] }, lengthText: { simpleText: len } } })));
  const calls = [];
  const fetcher = async (url) => { calls.push(url); return { ok: true, status: 200, text: pageFor([['nnnnnnnnnnn', '5:00'], ['ooooooooooo', '7:30']]) }; };
  const videosById = { UCaaaaaaaaaaaaaaaaaaaaaa: [{ id: 'nnnnnnnnnnn' }, { id: 'ooooooooooo' }, { id: 'kkkkkkkkkkk' }], full: {} };
  videosById.full.UCaaaaaaaaaaaaaaaaaaaaaa = videosById.UCaaaaaaaaaaaaaaaaaaaaaa;
  const prev = { members: [{ channels: [{ videos: [{ id: 'kkkkkkkkkkk', duration: 601 }] }] }] };
  const health = { ok: 0, failed: [] };
  const tried = new Map();
  const args = { videosById, corePage: null, prev, fetcher, nowIso: '2026-12-15T00:00:00.000Z', health, coreId: 'UCcore', tried };
  await collectDurations(args);
  assert.equal(calls.length, 1);
  assert.deepEqual(videosById.UCaaaaaaaaaaaaaaaaaaaaaa.map((v) => v.duration), [300, 450, 601]);
  // Everything is known now (and remembered from `prev`), so nothing more is requested.
  calls.length = 0;
  await collectDurations({ ...args, prev: { members: [{ channels: [{ videos: videosById.UCaaaaaaaaaaaaaaaaaaaaaa }] }] } });
  assert.equal(calls.length, 0);
  // A video whose length the page never gives is asked about once, not every run.
  const stuck = { UCbbbbbbbbbbbbbbbbbbbbbb: [{ id: 'zzzzzzzzzzz' }], full: {} };
  const empty = async (url) => { calls.push(url); return { ok: true, status: 200, text: pageFor([['yyyyyyyyyyy', '1:00']]) }; };
  await collectDurations({ ...args, videosById: stuck, prev: null, fetcher: empty });
  await collectDurations({ ...args, videosById: stuck, prev: null, fetcher: empty });
  assert.equal(calls.length, 1, 'same gap within 30 minutes is not retried');
  assert.equal(stuck.UCbbbbbbbbbbbbbbbbbbbbbb[0].duration, undefined);
  // A failed page is counted and changes nothing.
  const down = async () => ({ ok: false, status: 503, text: '' });
  const h2 = { ok: 0, failed: [] };
  const v3 = { UCcccccccccccccccccccccc: [{ id: 'qqqqqqqqqqq' }], full: {} };
  await collectDurations({ ...args, videosById: v3, prev: null, fetcher: down, health: h2 });
  assert.equal(h2.failed.length, 1);
  assert.equal(v3.UCcccccccccccccccccccccc[0].duration, undefined);
});

test('video length: the CORE archive keeps lengths from the page and from earlier runs', async () => {
  const { buildArchive } = await import('../collector/collect.mjs');
  const page = [{ id: 'a1', title: 'A', published: '2026-12-01T00:00:00.000Z', views: 10, duration: 100 }, { id: 'b2', title: 'B', published: '2026-11-01T00:00:00.000Z', views: 5, duration: 200 }];
  const rss = [{ id: 'a1', title: 'A', published: '2026-12-01T00:00:00.000Z', views: 12 }, { id: 'n9', title: 'New', published: '2026-12-10T00:00:00.000Z', views: 1, duration: 60 }];
  const out = buildArchive({ page, rss, prevArchive: null });
  assert.deepEqual(out.map((v) => [v.id, v.duration]), [['n9', 60], ['a1', 100], ['b2', 200]]);
  assert.equal(out.find((v) => v.id === 'a1').views, 12, 'exact RSS data still wins');
  const fallback = buildArchive({ page: null, rss: [], prevArchive: out });
  assert.deepEqual(fallback.map((v) => v.duration), [60, 100, 200], 'lengths survive when the page cannot be read');
});


// ---------- YouTube official API ----------
import { parseFeedIds, liveIdsFromApi, makeYouTubeApi } from '../collector/youtube.mjs';

test('YouTube feed: newest video ids, no duplicates, limited', () => {
  const xml = ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'AAAAAAAAAAA', 'CCCCCCCCCCC', 'DDDDDDDDDDD', 'EEEEEEEEEEE']
    .map((i) => `<entry><yt:videoId>${i}</yt:videoId></entry>`).join('');
  assert.deepEqual(parseFeedIds(xml), ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC', 'DDDDDDDDDDD', 'EEEEEEEEEEE']);
  assert.deepEqual(parseFeedIds(xml, 2), ['AAAAAAAAAAA', 'BBBBBBBBBBB']);
  assert.deepEqual(parseFeedIds(''), []);
});

test('YouTube API: live means started and not ended', () => {
  const live = liveIdsFromApi({ items: [
    { id: 'LIVE0000001', liveStreamingDetails: { actualStartTime: '2026-12-29T06:00:00Z' } },
    { id: 'ENDED000002', liveStreamingDetails: { actualStartTime: '2026-12-28T06:00:00Z', actualEndTime: '2026-12-28T09:00:00Z' } },
    { id: 'UPCOMING003', liveStreamingDetails: { scheduledStartTime: '2026-12-30T06:00:00Z' } },
    { id: 'PLAIN000004' },
  ] });
  assert.deepEqual([...live], ['LIVE0000001']);
  assert.equal(liveIdsFromApi(null).size, 0);
});

test('YouTube API: one batched check for all members, with a failure fallback', async () => {
  const feeds = { UCaaa: ['LIVE0000001', 'OLD00000002'], UCbbb: ['OLD00000003'], UCccc: [] };
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    const f = url.match(/channel_id=(\w+)/);
    if (f) return { ok: true, status: 200, text: (feeds[f[1]] || []).map((i) => `<yt:videoId>${i}</yt:videoId>`).join('') };
    const ids = decodeURIComponent(url.match(/[?&]id=([^&]+)/)[1]).split(',');
    return { ok: true, status: 200, text: JSON.stringify({ items: ids.map((id) => id === 'LIVE0000001'
      ? { id, liveStreamingDetails: { actualStartTime: 'x' } } : { id, liveStreamingDetails: { actualStartTime: 'x', actualEndTime: 'y' } }) }) };
  };
  const members = [{ id: 'a', channels: [{ id: 'UCaaa' }] }, { id: 'b', channels: [{ id: 'UCbbb' }, { id: 'UCccc' }] }];
  const api = makeYouTubeApi({ apiKey: 'KEY', fetcher });
  const res = await api.checkAll(members, '2026-12-29T20:00:00.000Z');
  assert.deepEqual(res.get('a'), { status: 'live', url: 'https://www.youtube.com/watch?v=LIVE0000001' });
  assert.equal(res.get('b').status, 'offline');
  assert.equal(calls.filter((u) => u.includes('googleapis.com')).length, 1);   // one videos request for everyone
  assert.equal(api.info.ok, true);
  // API failure -> null, so the caller uses the page check instead
  const bad = makeYouTubeApi({ apiKey: 'KEY', fetcher: async (u) => (u.includes('googleapis') ? { ok: false, status: 403, text: '' } : fetcher(u)) });
  assert.equal(await bad.checkAll(members), null);
  assert.match(bad.info.lastError, /403/);
});

test('live server: YouTube result comes from the official API, and the page check is the backup', async () => {
  const { pollOnce } = await import('../server/live-server.mjs');
  const config = { members: [{ id: 'a', channels: [{ id: 'UCaaa', handle: '@aaa' }] }] };
  let pageChecks = 0;
  const fetcher = async (url) => { if (url.includes('/live')) pageChecks++; return { ok: false, status: 500, text: '' }; };
  const live = { checkAll: async () => new Map([['a', { status: 'live', url: 'https://www.youtube.com/watch?v=LIVE0000001' }]]) };
  const s1 = { checks: {}, live: {}, generatedAt: null };
  await pollOnce({ config, fetcher, state: s1, slow: true, nowIso: '2026-12-29T20:00:00.000Z', ytApi: live });
  assert.equal(s1.live.a.status, 'live');
  assert.equal(s1.live.a.platforms[0].url, 'https://www.youtube.com/watch?v=LIVE0000001');
  assert.equal(pageChecks, 0);                       // the API answered, so no page was read
  const s2 = { checks: {}, live: {}, generatedAt: null };
  await pollOnce({ config, fetcher, state: s2, slow: true, nowIso: '2026-12-29T20:00:00.000Z', ytApi: { checkAll: async () => null } });
  assert.equal(pageChecks, 1);                       // the API failed, so the page check ran
});

test('viewer counts: Twitch, YouTube and Kick numbers reach the live answer; hidden or missing counts are left out', async () => {
  const { makeHelix } = await import('../collector/twitch.mjs');
  const { viewersFromApi, makeYouTubeApi } = await import('../collector/youtube.mjs');
  const { makeKickApi } = await import('../collector/kick.mjs');
  const { checkTwitch, checkKick, setTwitchProvider, setKickProvider, resolveLive } = await import('../collector/collect.mjs');
  const quietLog = { error() {}, log() {} };
  const json = (o, status = 200) => ({ ok: status < 300, status, json: async () => o });

  // Twitch
  const hx = makeHelix({ clientId: 'i', clientSecret: 's', logins: ['aa', 'bb'], cacheMs: 0, log: quietLog, fetchFn: async (url) => url.includes('oauth2/token')
    ? json({ access_token: 't', expires_in: 3600 }) : json({ data: [{ user_login: 'aa', type: 'live', viewer_count: 1234 }] }) });
  setTwitchProvider(hx);
  assert.deepEqual(await checkTwitch('aa', async () => ({ ok: false, status: 500, text: '' }), { ok: 0, failed: [] }), { status: 'live', viewers: 1234 });
  assert.equal(await checkTwitch('bb', async () => ({ ok: false, status: 500, text: '' }), { ok: 0, failed: [] }), 'offline');
  setTwitchProvider(null);

  // YouTube: a video that hides its count is skipped; counts add up per member
  const items = { items: [
    { id: 'AAAAAAAAAAA', liveStreamingDetails: { actualStartTime: 't', concurrentViewers: '500' } },
    { id: 'BBBBBBBBBBB', liveStreamingDetails: { actualStartTime: 't' } },
    { id: 'CCCCCCCCCCC', liveStreamingDetails: { actualStartTime: 't', actualEndTime: 'e', concurrentViewers: '9' } }] };
  assert.deepEqual([...viewersFromApi(items)], [['AAAAAAAAAAA', 500]]);
  const feed = (id) => `<yt:videoId>${id}</yt:videoId>`;
  const yt = makeYouTubeApi({ apiKey: 'k', log: quietLog, fetcher: async (url) => url.includes('/feeds/')
    ? { ok: true, status: 200, text: feed('AAAAAAAAAAA') + feed('BBBBBBBBBBB') } : { ok: true, status: 200, text: JSON.stringify(items) } });
  const got = await yt.checkAll([{ id: 'm', channels: [{ id: 'UC1' }] }]);
  assert.equal(got.get('m').status, 'live'); assert.equal(got.get('m').viewers, 500);

  // Kick
  const kk = makeKickApi({ clientId: 'i', clientSecret: 's', slugs: ['ka', 'kb'], cacheMs: 0, log: quietLog, fetchFn: async (url) => url.includes('/oauth/token')
    ? json({ access_token: 'x', expires_in: 3600 }) : json({ data: [{ slug: 'ka', stream: { is_live: true, viewer_count: 77 } }, { slug: 'kb', stream: { is_live: false, viewer_count: 0 } }] }) });
  setKickProvider(kk);
  assert.deepEqual(await checkKick('ka', async () => ({ ok: false, status: 500, text: '' }), { ok: 0, failed: [] }), { status: 'live', viewers: 77 });
  assert.equal(await checkKick('kb', async () => ({ ok: false, status: 500, text: '' }), { ok: 0, failed: [] }), 'offline');
  setKickProvider(null);
  const down = makeKickApi({ clientId: 'i', clientSecret: 's', slugs: ['ka'], cacheMs: 0, log: quietLog, fetchFn: async () => json({}, 503) });
  assert.equal(await down.refresh(), null);

  // The live answer carries a count only for a platform that is live
  const r = resolveLive({ twitch: 'a', kick: 'k' }, { Twitch: { status: 'live', viewers: 12.4 }, Kick: { status: 'offline', viewers: 5 }, YouTube: { status: 'live' } }, null, '2026-12-29T20:00:00Z');
  assert.equal(r.platforms.find((p) => p.platform === 'Twitch').viewers, 12);
  assert.equal('viewers' in r.platforms.find((p) => p.platform === 'Kick'), false);
  assert.equal('viewers' in r.platforms.find((p) => p.platform === 'YouTube'), false);
});

test('YouTube API: a live stream pushed down the feed, or missing from it, stays live; a failed feed is not "offline"', async () => {
  const ids = (n, live) => Array.from({ length: n }, (_, i) => (live && i === n - 1 ? 'LIVE0000001' : 'CLIP' + String(i).padStart(7, '0')));
  let feed = ids(10, true);             // the live stream is the 10th newest: past the old limit of 4
  let feedFails = false;
  let liveNow = true;
  const fetcher = async (url) => {
    const f = url.match(/channel_id=(\w+)/);
    if (f) { if (feedFails && f[1] === 'UCbbb') return { ok: false, status: 500, text: '' }; return { ok: true, status: 200, text: (f[1] === 'UCaaa' ? feed : []).map((i) => `<yt:videoId>${i}</yt:videoId>`).join('') }; }
    const want = decodeURIComponent(url.match(/[?&]id=([^&]+)/)[1]).split(',');
    return { ok: true, status: 200, text: JSON.stringify({ items: want.map((id) => id === 'LIVE0000001'
      ? { id, liveStreamingDetails: liveNow ? { actualStartTime: 'x', concurrentViewers: '123' } : { actualStartTime: 'x', actualEndTime: 'y' } } : { id }) }) };
  };
  const members = [{ id: 'a', channels: [{ id: 'UCaaa' }, { id: 'UCbbb' }] }];
  const api = makeYouTubeApi({ apiKey: 'KEY', fetcher });
  assert.equal((await api.checkAll(members)).get('a').status, 'live');
  // 1. the feed now lists 15 newer clips and no longer shows the stream: it is still checked directly
  feed = ids(15, false);
  assert.equal((await api.checkAll(members)).get('a').status, 'live');
  // 2. one of his channel feeds fails and the stream is not otherwise found: unknown, not offline
  const fresh = makeYouTubeApi({ apiKey: 'KEY', fetcher });
  feedFails = true;
  assert.equal((await fresh.checkAll(members)).get('a').status, 'unknown');
  feedFails = false;
  // 3. the stream really ended: offline, and it is no longer checked
  liveNow = false;
  assert.equal((await api.checkAll(members)).get('a').status, 'offline');
});

test('resolveLive: one "offline" blink from YouTube does not drop a stream that was live', () => {
  const m = { id: 'a', twitch: 'a' };
  const t0 = '2026-12-29T20:00:00.000Z', t1 = '2026-12-29T20:01:00.000Z', t2 = '2026-12-29T20:03:00.000Z', t6 = '2026-12-29T20:06:00.000Z';
  const live = resolveLive(m, { Twitch: { status: 'live' }, YouTube: { status: 'live', url: 'https://www.youtube.com/watch?v=X' } }, null, t0);
  const blink = resolveLive(m, { Twitch: { status: 'live' }, YouTube: { status: 'offline' } }, live, t1);
  assert.equal(blink.platforms.find((p) => p.platform === 'YouTube').status, 'live');
  assert.equal(blink.platforms.find((p) => p.platform === 'YouTube').url, 'https://www.youtube.com/watch?v=X');
  const still = resolveLive(m, { Twitch: { status: 'live' }, YouTube: { status: 'offline' } }, blink, t2);
  assert.equal(still.platforms.find((p) => p.platform === 'YouTube').status, 'live');       // 3 minutes since the last live check: still held
  const gone = resolveLive(m, { Twitch: { status: 'live' }, YouTube: { status: 'offline' } }, still, t6);
  assert.equal(gone.platforms.find((p) => p.platform === 'YouTube').status, 'offline');      // 6 minutes: it really ended
});

test('live server: API says offline but they are live on Twitch, so the /live page is read as a second opinion', async () => {
  const { pollOnce } = await import('../server/live-server.mjs');
  const config = { members: [{ id: 'a', channels: [{ id: 'UCaaaaaaaaaaaaaaaaaaaaaa', handle: '@aaa' }] }] };
  const page = '<link rel="canonical" href="https://www.youtube.com/watch?v=4t4AQ15yj1M">..."videoDetails":{"videoId":"4t4AQ15yj1M","isLive":true}';
  const calls = [];
  const fetcher = async (url) => { calls.push(url); return { ok: true, status: 200, text: page }; };
  const adopted = [];
  const ytApi = { checkAll: async () => new Map([['a', { status: 'offline' }]]), adopt: (m, v) => adopted.push([m, v]) };
  // live on Twitch: the page is read, and the stream is shown and handed to the API for next time
  const s1 = { checks: { a: { Twitch: { status: 'live' } } }, live: {}, generatedAt: null };
  await pollOnce({ config, fetcher, state: s1, slow: true, nowIso: '2026-12-29T20:00:00.000Z', ytApi });
  const yt = s1.live.a.platforms.find((p) => p.platform === 'YouTube');
  assert.equal(yt.status, 'live');
  assert.equal(yt.url, 'https://www.youtube.com/watch?v=4t4AQ15yj1M');
  assert.deepEqual(adopted, [['a', '4t4AQ15yj1M']]);
  // not live anywhere else: the API's "offline" is believed and no page is read
  calls.length = 0;
  const s2 = { checks: {}, live: {}, generatedAt: null };
  await pollOnce({ config, fetcher, state: s2, slow: true, nowIso: '2026-12-29T20:00:00.000Z', ytApi });
  assert.equal(calls.length, 0);
  assert.equal(s2.live.a.platforms.find((p) => p.platform === 'YouTube').status, 'offline');
});

// The watch-page layout the server really gets for a live stream: canonical link reads "undefined", no videoDetails block.
const WATCH_LAYOUT = '<link rel="canonical" href="undefined"><script>var ytInitialData = {"contents":{"twoColumnWatchNextResults":{"results":{"results":{"contents":[{"videoPrimaryInfoRenderer":{"title":{"runs":[{"text":"TRAPPED IN A WHITE ROOM"}]},"viewCount":{"videoViewCountRenderer":{"viewCount":{"runs":[{"text":"8,872"},{"text":" watching now"}]},"isLive":true}}}}]}}}},"currentVideoEndpoint":{"watchEndpoint":{"videoId":"LIVEVID0001"}},"secondary":[{"compactVideoRenderer":{"videoId":"OTHERVID002"}}]};</script>';

test('YouTube page: a live watch page without a canonical link or videoDetails is live, with the ids found on it', () => {
  const r = parseYouTubeLive(WATCH_LAYOUT, 'UCaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(r.status, 'live');
  assert.equal(r.videoId, null);
  assert.deepEqual(r.candidates, ['LIVEVID0001', 'OTHERVID002']);
  // a channel page that is not live is still offline, and a page with the flag but not the watch layout is not read as live
  assert.equal(parseYouTubeLive('<link rel="canonical" href="undefined">var ytInitialData = {"header":{}}', 'UCaaaaaaaaaaaaaaaaaaaaaa').status, 'offline');
  assert.equal(parseYouTubeLive(WATCH_LAYOUT.replace('"isLive":true', '"isLive":false'), 'UCaaaaaaaaaaaaaaaaaaaaaa').status, 'offline');
});

test('live server: a live watch page is resolved to the right video through the API (own channel only), and still shown live if the API cannot say', async () => {
  const { pollOnce } = await import('../server/live-server.mjs');
  const CH = 'UCaaaaaaaaaaaaaaaaaaaaaa';
  const config = { members: [{ id: 'a', channels: [{ id: CH, handle: '@aaa' }] }] };
  let apiWorks = true;
  const fetcher = async (url) => {
    if (url.includes('/feeds/videos.xml')) return { ok: true, status: 200, text: '' };
    if (url.includes('googleapis.com')) {
      if (!apiWorks) return { ok: false, status: 500, text: '' };
      const ids = decodeURIComponent(url.match(/[?&]id=([^&]+)/)[1]).split(',');
      return { ok: true, status: 200, text: JSON.stringify({ items: ids.map((id) => ({ id,
        snippet: { channelId: id === 'LIVEVID0001' ? CH : 'UCsomeoneelse000000000000' },
        liveStreamingDetails: { actualStartTime: 'x', concurrentViewers: '8872' } })) }) };   // both are live; only one is his
    }
    return { ok: true, status: 200, text: WATCH_LAYOUT };
  };
  const { makeYouTubeApi } = await import('../collector/youtube.mjs');
  const mk = () => ({ checks: { a: { Twitch: { status: 'live' } } }, live: {}, generatedAt: null });
  let s = mk();
  await pollOnce({ config, fetcher, state: s, slow: true, nowIso: '2026-12-29T20:00:00.000Z', ytApi: makeYouTubeApi({ apiKey: 'K', fetcher }) });
  let yt = s.live.a.platforms.find((p) => p.platform === 'YouTube');
  assert.equal(yt.status, 'live');
  assert.equal(yt.url, 'https://www.youtube.com/watch?v=LIVEVID0001');
  // the API cannot answer: still live, linking to the channel's /live page
  apiWorks = false;
  s = mk();
  await pollOnce({ config, fetcher, state: s, slow: true, nowIso: '2026-12-29T20:00:00.000Z', ytApi: { checkAll: async () => new Map([['a', { status: 'offline' }]]), resolve: async () => null } });
  yt = s.live.a.platforms.find((p) => p.platform === 'YouTube');
  assert.equal(yt.status, 'live');
  assert.equal(yt.url, 'https://www.youtube.com/@aaa/live');
});

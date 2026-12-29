// YouTube's official Data API for who is live. It needs a free API key (YOUTUBE_API_KEY), which stays
// on the server and never goes in the website or the repository. Without a key, or if YouTube does
// not answer, callers fall back to reading the channels' /live pages.
//
// How it stays cheap: each channel's public feed (free, no quota) lists its newest videos, and a live
// stream shows up there as soon as it starts. One videos.list request (1 quota unit) then tells us
// which of those videos are live right now, for every member at once.

const FEED = (id) => `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(id)}`;
const VIDEOS = 'https://www.googleapis.com/youtube/v3/videos';
const PER_CHANNEL = 4;   // newest videos looked at per channel
const BATCH = 50;        // videos.list takes at most 50 ids

export function parseFeedIds(xml, limit = PER_CHANNEL) {
  const ids = [];
  for (const m of String(xml || '').matchAll(/<yt:videoId>([\w-]{11})<\/yt:videoId>/g)) {
    if (!ids.includes(m[1])) ids.push(m[1]);
    if (ids.length >= limit) break;
  }
  return ids;
}

// A stream is live when it has started and not ended.
export function liveIdsFromApi(json) {
  const live = new Set();
  for (const v of (json && Array.isArray(json.items) ? json.items : [])) {
    const d = v && v.liveStreamingDetails;
    if (v && v.id && d && d.actualStartTime && !d.actualEndTime) live.add(v.id);
  }
  return live;
}

// Viewers per live video: Map(videoId -> number). A video that hides its count is left out.
export function viewersFromApi(json) {
  const out = new Map();
  for (const v of (json && Array.isArray(json.items) ? json.items : [])) {
    const d = v && v.liveStreamingDetails;
    const n = d && d.actualStartTime && !d.actualEndTime ? Number(d.concurrentViewers) : NaN;
    if (v && v.id && Number.isFinite(n)) out.set(v.id, n);
  }
  return out;
}

export function makeYouTubeApi({ apiKey, fetcher, log = console }) {
  const info = { source: 'youtube-api', ok: false, lastOkAt: null, lastError: null };

  // members: [{ id, channels: [{ id }] }]. Returns Map(memberId -> { status: 'live'|'offline'|'unknown', url? }).
  async function checkAll(members, nowIso = new Date().toISOString()) {
    const result = new Map();
    const owner = new Map();            // videoId -> memberId
    const feedOk = new Map();           // memberId -> { ok, total }
    const jobs = [];
    for (const m of members) {
      feedOk.set(m.id, { ok: 0, total: (m.channels || []).length });
      for (const ch of m.channels || []) {
        jobs.push(fetcher(FEED(ch.id)).then((res) => {
          if (res && res.ok) {
            feedOk.get(m.id).ok++;
            for (const id of parseFeedIds(res.text)) if (!owner.has(id)) owner.set(id, m.id);
          }
        }).catch(() => {}));
      }
    }
    await Promise.all(jobs);

    const ids = [...owner.keys()];
    const liveBy = new Map();           // memberId -> first live videoId
    const viewersBy = new Map();        // memberId -> viewers across all of their live videos
    let apiFailed = false;
    for (let i = 0; i < ids.length; i += BATCH) {
      const chunk = ids.slice(i, i + BATCH);
      const url = `${VIDEOS}?part=liveStreamingDetails&id=${chunk.join(',')}&key=${encodeURIComponent(apiKey)}`;
      let res = null;
      try { res = await fetcher(url); } catch (e) { res = { ok: false, status: 0, text: '', error: e.message }; }
      if (!res || !res.ok) {
        apiFailed = true;
        info.lastError = `videos request failed (${res && res.status})`;
        break;
      }
      let json = null;
      try { json = JSON.parse(res.text); } catch { apiFailed = true; info.lastError = 'unreadable API response'; break; }
      for (const vid of liveIdsFromApi(json)) { const mid = owner.get(vid); if (mid && !liveBy.has(mid)) liveBy.set(mid, vid); }
      for (const [vid, n] of viewersFromApi(json)) { const mid = owner.get(vid); if (mid) viewersBy.set(mid, (viewersBy.get(mid) || 0) + n); }
    }
    if (apiFailed) return null;         // caller falls back to the page check

    for (const m of members) {
      const f = feedOk.get(m.id);
      if (liveBy.has(m.id)) {
        const r = { status: 'live', url: `https://www.youtube.com/watch?v=${liveBy.get(m.id)}` };
        if (viewersBy.has(m.id)) r.viewers = viewersBy.get(m.id);
        result.set(m.id, r);
      }
      else if (f.total && f.ok === f.total) result.set(m.id, { status: 'offline' });
      else if (f.ok > 0) result.set(m.id, { status: 'offline' });   // some feeds answered and none show a live stream
      else result.set(m.id, { status: 'unknown' });
    }
    info.ok = true; info.lastOkAt = nowIso; info.lastError = null;
    return result;
  }
  return { checkAll, info };
}

export function youtubeApiFromEnv(env, fetcher) {
  const apiKey = env && env.YOUTUBE_API_KEY;
  return apiKey ? makeYouTubeApi({ apiKey, fetcher }) : null;
}

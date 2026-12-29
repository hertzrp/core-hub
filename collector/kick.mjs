// Kick's official public API for who is live and how many are watching. It needs a free Kick app's
// Client ID and Client Secret (KICK_CLIENT_ID, KICK_CLIENT_SECRET), which stay on the server and never go
// in the website or the repository. Without them, or if Kick does not answer, callers fall back to the
// older page check. No dependencies; Node 20+.

const TOKEN_URL = 'https://id.kick.com/oauth/token';
const CHANNELS_URL = 'https://api.kick.com/public/v1/channels';

export function makeKickApi({ clientId, clientSecret, slugs, fetchFn = fetch, now = () => Date.now(), cacheMs = 8000, log = console }) {
  const names = [...new Set((slugs || []).map((l) => String(l).toLowerCase()))];
  const info = { source: 'kick-api', ok: false, lastOkAt: null, lastError: null };
  let token = null, tokenExpires = 0;
  let cache = null, cacheAt = 0, inflight = null;
  const timeout = () => AbortSignal.timeout(8000);

  async function getToken(force = false) {
    if (!force && token && now() < tokenExpires - 60_000) return token;
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' });
    const res = await fetchFn(TOKEN_URL, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: timeout() });
    if (!res.ok) throw new Error(`token request failed (${res.status})`);
    const j = await res.json();
    if (!j.access_token) throw new Error('token response had no access_token');
    token = j.access_token;
    tokenExpires = now() + (Number(j.expires_in) || 3600) * 1000;
    return token;
  }

  async function fetchChannels(retry = true) {
    const t = await getToken();
    const qs = names.map((n) => 'slug=' + encodeURIComponent(n)).join('&');
    const res = await fetchFn(`${CHANNELS_URL}?${qs}`, { headers: { Authorization: 'Bearer ' + t, Accept: 'application/json' }, signal: timeout() });
    if (res.status === 401 && retry) { token = null; await getToken(true); return fetchChannels(false); }
    if (!res.ok) throw new Error(`channels request failed (${res.status})`);
    const j = await res.json();
    if (!j || !Array.isArray(j.data)) throw new Error('unexpected channels response');
    const out = new Map(names.map((n) => [n, { status: 'offline', viewers: null }]));
    for (const c of j.data) {
      const slug = String(c && c.slug || '').toLowerCase();
      if (!out.has(slug)) continue;
      const st = c.stream;
      if (st && st.is_live) {
        const n = Number(st.viewer_count);
        out.set(slug, { status: 'live', viewers: Number.isFinite(n) ? n : null });
      }
    }
    return out;
  }

  // Fresh answer for every channel: Map(slug -> { status: 'live' | 'offline', viewers }), or null if Kick did not answer.
  async function refresh() {
    if (!names.length) return new Map();
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        cache = await fetchChannels();
        cacheAt = now();
        info.ok = true; info.lastOkAt = new Date(cacheAt).toISOString(); info.lastError = null;
        return cache;
      } catch (e) {
        if (info.lastError !== e.message) log.error('kick api:', e.message);
        info.ok = false; info.lastError = e.message;
        cache = null;
        return null;
      } finally { inflight = null; }
    })();
    return inflight;
  }

  // One channel's answer from a recent fetch, or null when unavailable.
  async function result(slug) {
    const key = String(slug).toLowerCase();
    if (!cache || now() - cacheAt > cacheMs) await refresh();
    return cache ? (cache.get(key) ?? null) : null;
  }

  return { refresh, result, info, slugs: names };
}

export function kickApiFromEnv(env, slugs, opts = {}) {
  const clientId = (env.KICK_CLIENT_ID || '').trim();
  const clientSecret = (env.KICK_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) return null;
  return makeKickApi({ clientId, clientSecret, slugs, ...opts });
}

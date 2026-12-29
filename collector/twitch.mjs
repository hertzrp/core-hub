// Twitch's official API ("Helix") for who is live. One request answers for every member at once.
// It needs a free Twitch app's Client ID and Client Secret, which stay on the server (never in the
// website or the repository). Without them, or if Twitch does not answer, callers fall back to
// the older decapi.me check. No dependencies; Node 20+.

const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const STREAMS_URL = 'https://api.twitch.tv/helix/streams';

export function makeHelix({ clientId, clientSecret, logins, fetchFn = fetch, now = () => Date.now(), cacheMs = 8000, log = console }) {
  const names = [...new Set((logins || []).map((l) => String(l).toLowerCase()))];
  const info = { source: 'helix', ok: false, lastOkAt: null, lastError: null };
  let token = null, tokenExpires = 0;
  let cache = null, cacheAt = 0, inflight = null, counts = new Map();

  const timeout = () => AbortSignal.timeout(8000);

  async function getToken(force = false) {
    if (!force && token && now() < tokenExpires - 60_000) return token;
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' });
    const res = await fetchFn(TOKEN_URL, { method: 'POST', body, signal: timeout() });
    if (!res.ok) throw new Error(`token request failed (${res.status})`);
    const j = await res.json();
    if (!j.access_token) throw new Error('token response had no access_token');
    token = j.access_token;
    tokenExpires = now() + (Number(j.expires_in) || 3600) * 1000;
    return token;
  }

  async function fetchStreams(retry = true) {
    const t = await getToken();
    const qs = names.map((n) => 'user_login=' + encodeURIComponent(n)).join('&') + '&first=100';
    const res = await fetchFn(`${STREAMS_URL}?${qs}`, { headers: { 'Client-Id': clientId, Authorization: 'Bearer ' + t }, signal: timeout() });
    if (res.status === 401 && retry) { token = null; await getToken(true); return fetchStreams(false); }
    if (!res.ok) throw new Error(`streams request failed (${res.status})`);
    const j = await res.json();
    if (!j || !Array.isArray(j.data)) throw new Error('unexpected streams response');
    const liveRows = j.data.filter((s) => s && s.type === 'live');
    const live = new Set(liveRows.map((s) => String(s.user_login).toLowerCase()));
    counts = new Map(liveRows.filter((s) => Number.isFinite(Number(s.viewer_count))).map((s) => [String(s.user_login).toLowerCase(), Number(s.viewer_count)]));
    return new Map(names.map((n) => [n, live.has(n) ? 'live' : 'offline']));
  }

  // Fresh answer for every login: Map(login -> 'live' | 'offline'), or null if Twitch did not answer.
  async function refresh() {
    if (!names.length) return new Map();
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        cache = await fetchStreams();
        cacheAt = now();
        info.ok = true; info.lastOkAt = new Date(cacheAt).toISOString(); info.lastError = null;
        return cache;
      } catch (e) {
        if (info.lastError !== e.message) log.error('twitch api:', e.message);
        info.ok = false; info.lastError = e.message;
        cache = null;
        return null;
      } finally { inflight = null; }
    })();
    return inflight;
  }

  // One member's status from a recent answer ('live' | 'offline'), or null when unavailable.
  async function status(login) {
    const key = String(login).toLowerCase();
    if (!cache || now() - cacheAt > cacheMs) await refresh();
    return cache ? (cache.get(key) ?? null) : null;
  }

  // Viewers watching right now (a number), or null when not live or not reported.
  const viewers = (login) => (counts.has(String(login).toLowerCase()) ? counts.get(String(login).toLowerCase()) : null);

  return { refresh, status, viewers, info, logins: names };
}

// Builds a checker from environment variables, or null when they are not set.
export function helixFromEnv(env, logins, opts = {}) {
  const clientId = (env.TWITCH_CLIENT_ID || '').trim();
  const clientSecret = (env.TWITCH_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) return null;
  return makeHelix({ clientId, clientSecret, logins, ...opts });
}

// CORE hub front end. Reads data.json (written by the collector) and renders
// the page. Everything shown from the data file is escaped before it is placed
// in the page, and only https links are ever used.
(function () {
  'use strict';

  var DATA_URL = 'data.json';
  var REFRESH_MS = 60 * 1000;       // re-read data.json (videos, last-good live status)
  var LIVE_CHECK_MS = 30 * 1000;    // ask the live server (or, if it is down, Twitch/Kick directly)
  var SERVER_LIVE_MAX_MS = 3 * 60 * 1000; // an answer from the live server is trusted for this long
  var LIVE_FRESH_MS = 3 * 60 * 1000; // a browser check is trusted for this long, then data.json takes over again
  var PLATFORM_COLORS = {
    YouTube: '#FF0000', Twitch: '#772CE8', Kick: '#3BD80F', X: '#8A8A92', Instagram: '#E1306C',
    TikTok: '#25F4EE', Snapchat: '#F5E400', Discord: '#5865F2', Reddit: '#FF4500', Patreon: '#FF424D', Website: '#7A7A82'
  };

  // App-style icon tiles: brand color behind the platform's logo. The logos are SVG files in
  // assets/icons/ (from the Simple Icons project, CC0), so they load from this site with no outside service.
  var APP_ICONS = {
    YouTube: ['youtube', '#FF0000'], Twitch: ['twitch', '#9146FF'], Kick: ['kick', '#53FC18'],
    X: ['x', '#000000'], Instagram: ['instagram', 'linear-gradient(45deg,#F58529,#DD2A7B 50%,#8134AF 80%,#515BD4)'],
    TikTok: ['tiktok', '#000000'], Snapchat: ['snapchat', '#FFFC00'], Discord: ['discord', '#5865F2'],
    Reddit: ['reddit', '#FF4500'], Patreon: ['patreon', '#000000']
  };
  function appIcon(kind, cls, icon) {
    if (icon && /^assets\/icons\/[a-z0-9-]+\.(png|svg|jpg)$/.test(icon)) {
      return '<span class="app-icon app-icon-img' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><img src="' + icon + '" alt=""></span>';
    }
    var a = APP_ICONS[kind] || ['website', 'linear-gradient(135deg,#0EA5E9,#6366F1)'];
    return '<span class="app-icon' + (cls ? ' ' + cls : '') + '" style="background:' + a[1] + '" aria-hidden="true"><img src="assets/icons/' + a[0] + '.svg" alt="" width="14" height="14"></span>';
  }

  var state = {
    data: null,
    filter: 'core',
    openPopover: null,
    collapsed: {},   // channel rows the viewer rolled up, per creator view
    socialOpen: {},  // social rows the viewer opened
    corePage: 0,     // which page of CORE videos is showing
    serverLive: null, // last answer from the live server: { payload, at }
    liveNow: {},     // browser live checks: { memberId: { Twitch: {status, at}, Kick: {status, at} } }
    error: null
  };
  // Previewing on your own computer (Live Server): the saved data file in the folder is old, so also read the
  // live server's data. Visitors never see this; it only runs on localhost.
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) state.serverDataUrl = 'https://api.arecoreboys.live/data.json';

  // ---------- helpers ----------
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function safeUrl(u) { return /^https:\/\//i.test(String(u || '')) ? esc(u) : '#'; }
  function safeAsset(u) { return /^assets\/[\w.-]+$/.test(String(u || '')) ? esc(u) : ''; }
  function $(id) { return document.getElementById(id); }

  function ago(iso) {
    if (!iso) return '';
    var s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 60) return 'just now';
    var units = [[31536000, 'y'], [2592000, 'mo'], [604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'm']];
    for (var i = 0; i < units.length; i++) if (s >= units[i][0]) return Math.floor(s / units[i][0]) + units[i][1] + ' ago';
    return 'just now';
  }
  function compact(n) {
    if (n == null) return '';
    if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
    return String(n);
  }
  function subsToNumber(s) {
    var n = parseFloat(s); if (isNaN(n)) return 0;
    return n * (/M/i.test(s) ? 1e6 : /K/i.test(s) ? 1e3 : 1);
  }
  // The newest CORE group video gets a NEW badge for this many days after it's released.
  var CORE_NEW_DAYS = 8;
  function isRecent(iso, days) { var t = iso ? Date.parse(iso) : NaN; return t === t && Date.now() - t < days * 86400000; }
  function isNew(iso) { return iso && Date.now() - Date.parse(iso) < 48 * 3600 * 1000; }
  function totalSubs(member) {
    var seen = {}, sum = 0;
    member.channels.forEach(function (c) { if (!seen[c.id]) { seen[c.id] = 1; sum += subsToNumber(c.subs); } });
    return compact(sum);
  }
  function avatar(src, name, cls) {
    var a = safeAsset(src);
    return '<span class="av ' + (cls || '') + '">' + (a ? '<img src="' + a + '" alt="" loading="lazy">' : esc((name || '?').charAt(0))) + '</span>';
  }
  function member(id) {
    var ms = state.data ? state.data.members : [];
    for (var i = 0; i < ms.length; i++) if (ms[i].id === id) return ms[i];
    return null;
  }

  // ---------- live status ----------
  function liveInfo(m) {
    var live = m.live || { status: 'unknown', platforms: [] };
    var on = (live.platforms || []).filter(function (p) { return p.status === 'live'; });
    var text, tail = '';
    if (on.length > 1) text = 'Live on ' + on.map(function (p) { return p.platform; }).join(' + ');
    else if (on.length === 1) text = 'Live on ' + on[0].platform;
    else if (live.status === 'unknown') text = 'Status unavailable';
    else if (live.lastLiveAt) { tail = ' · last live ' + ago(live.lastLiveAt).replace(/ ago$/, ''); text = 'Offline' + tail; }
    else text = 'Offline';
    return { isLive: on.length > 0, on: on, text: text, tail: tail };
  }

  // Order platforms are listed in when someone streams on several at once.
  var RING_ORDER = ['Twitch', 'YouTube', 'Kick'];

  // One-off: Stable's 72-hour White Room stream. The door opens at midnight Eastern on New Year's (9:00 PM Pacific on Dec 31),
  // which is what the timer on his stream counts down to. Once it hits zero the strip says "Unlocked" for as long as he stays live, then goes away.
  var WHITE_ROOM = { id: 'stableronaldo', endsAt: Date.UTC(2027, 0, 1, 5, 0, 0) };
  function whiteRoomOn(m, isLive) { return m.id === WHITE_ROOM.id && (Date.now() < WHITE_ROOM.endsAt || !!isLive); }
  function whiteRoomTime() {
    var left = WHITE_ROOM.endsAt - Date.now();
    if (left <= 0) return null;
    var t = Math.floor(left / 1000), p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    return p2(Math.floor(t / 3600)) + ':' + p2(Math.floor(t % 3600 / 60)) + ':' + p2(t % 60);
  }
  function whiteRoomHtml() {
    var t = whiteRoomTime();
    return '<div class="wr' + (t ? '' : ' done') + '" role="timer" aria-label="White Room countdown"><div class="wr-label">' + (t ? 'Door opens in' : 'White room') + '</div><div class="wr-time">' + (t || 'Unlocked') + '</div></div>';
  }
  var wrWasOpen = null;
  function tickWhiteRoom() {
    var open = whiteRoomTime() === null;
    if (wrWasOpen !== null && open !== wrWasOpen && state.data) { renderStreamers(); }
    wrWasOpen = open;
    var el = document.querySelector('#streamers .wr-time');
    if (el && !open) el.textContent = whiteRoomTime();
  }

  // Viewers watching right now, summed over the platforms that are live (only platforms that report a number count).
  function viewerTotal(on) {
    var known = on.filter(function (p) { return typeof p.viewers === 'number' && isFinite(p.viewers) && p.viewers >= 0; });
    if (!known.length) return null;
    return { total: known.reduce(function (a, p) { return a + p.viewers; }, 0), parts: known };
  }
  function fmtViewers(n) {
    if (n >= 100000) return Math.round(n / 1000) + 'K';
    if (n >= 10000) return (Math.round(n / 100) / 10).toString().replace(/\.0$/, '') + 'K';
    return n.toLocaleString('en-US');
  }

  // Viewer numbers roll like an odometer: each digit is a column that slides to its new digit, so only the digits that
  // changed move. The last shown value is kept outside the render so a re-render carries on from it instead of snapping.
  var vStr = {}, vNum = {};
  function vnFmt(n, f) { return f === 'k' ? fmtViewers(n) : n.toLocaleString('en-US'); }
  function vnHtml(key, n, f) { var t = vnFmt(n, f); return '<span class="vn" role="img" aria-label="' + t + '" data-k="' + esc(key) + '" data-v="' + n + '" data-f="' + f + '">' + t + '</span>'; }
  function glideViewers() {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var seen = {}, rolls = [];
    Array.prototype.forEach.call(document.querySelectorAll('#streamers .vn, #feed .vn, #live-count .vn, #live-viewers-m .vn'), function (el) {
      var k = el.getAttribute('data-k'), to = Number(el.getAttribute('data-v')), txt = vnFmt(to, el.getAttribute('data-f'));
      seen[k] = 1;
      var ps = vStr[k] === undefined ? txt : vStr[k];
      var up = vNum[k] === undefined || to >= vNum[k];
      var animate = !reduce && ps !== txt;
      el.textContent = '';
      for (var i = txt.length - 1, j = ps.length - 1; i >= 0; i--, j--) {
        var ch = txt.charAt(i), pc = j >= 0 ? ps.charAt(j) : '', col = document.createElement('span');
        if (!/\d/.test(ch)) { col.className = 'oc'; col.textContent = ch; el.insertBefore(col, el.firstChild); continue; }
        var dn = +ch, dold = !animate ? dn : /\d/.test(pc) ? +pc : (up ? 0 : dn);
        var delta = up ? (dn - dold + 10) % 10 : (dold - dn + 10) % 10;
        var strip = document.createElement('span');
        strip.className = 'odr';
        for (var n = 0; n < 30; n++) { var dg = document.createElement('span'); dg.textContent = n % 10; strip.appendChild(dg); }
        col.className = 'od'; col.setAttribute('aria-hidden', 'true'); col.appendChild(strip);
        el.insertBefore(col, el.firstChild);
        var at = function (idx) { return 'translateY(' + (-idx * 100 / 30) + '%)'; };
        strip.style.transform = at(10 + dold);
        if (delta) rolls.push({ strip: strip, end: at(10 + dold + (up ? delta : -delta)), rest: at(10 + dn) });
      }
      vStr[k] = txt; vNum[k] = to;
    });
    Object.keys(vStr).forEach(function (k) { if (!seen[k]) { delete vStr[k]; delete vNum[k]; } });
    if (rolls.length) {
      void document.body.offsetWidth;
      rolls.forEach(function (r) {
        r.strip.style.transform = r.end;
        r.strip.addEventListener('transitionend', function () { r.strip.style.transition = 'none'; r.strip.style.transform = r.rest; }, { once: true });
      });
    }
  }

  // "Offline · last live 3h" shows in full when it fits on one line; when a card is too narrow it drops the "last live" part and just says Offline.
  function fitStatuses() {
    var els = document.querySelectorAll('#streamers .card-status .ll');
    Array.prototype.forEach.call(els, function (ll) {
      var st = ll.parentNode;
      ll.hidden = false;
      var lh = parseFloat(getComputedStyle(st).lineHeight) || (parseFloat(getComputedStyle(st).fontSize) * 1.4);
      if (st.getBoundingClientRect().height > lh * 1.5) ll.hidden = true;
    });
    // If any tile is too narrow, drop it on all of them so the row stays consistent.
    var any = Array.prototype.some.call(els, function (ll) { return ll.hidden; });
    if (any) Array.prototype.forEach.call(els, function (ll) { ll.hidden = true; });
  }
  var fitTimer = null;
  window.addEventListener('resize', function () { clearTimeout(fitTimer); fitTimer = setTimeout(fitStatuses, 80); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitStatuses);

  // The "watch on" popover: total watching, then one row per live platform. Used by the tiles and by a member's profile header.
  var EYE = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M12 5C6.5 5 2.7 9 1.5 12c1.2 3 5 7 10.5 7s9.3-4 10.5-7C21.3 9 17.5 5 12 5zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm0-2.2a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z"/></svg>';
  function popoverHtml(owner, m, li, cls) {
    var vt = viewerTotal(li.on);
    return '<div class="popover' + (cls || '') + '" role="dialog" aria-label="Choose where to watch ' + esc(m.name) + '"><div class="popover-head"><span class="ph-title">' + (vt ? EYE + '<b>' + vnHtml(owner + ':tot', vt.total, 'k') + '</b> watching' : 'Live on ' + li.on.length + ' platforms') + '</span><button type="button" class="popover-close" data-action="popover" data-id="' + esc(owner) + '" aria-label="Close">\u00d7</button></div>' +
      li.on.map(function (p, k) {
        var has = typeof p.viewers === 'number' && isFinite(p.viewers);
        return '<a class="watch" style="--i:' + k + '" href="' + safeUrl(p.url) + '" target="_blank" rel="noopener">' + appIcon(p.platform) + '<span class="w-name">' + esc(p.platform) + '</span><span class="w-count">' + (has ? EYE + vnHtml(owner + ':' + p.platform, p.viewers, 'n') : 'Live') + '</span></a>';
      }).join('') + '</div>';
  }
  // Re-draw whatever popover is open: the tiles, and the profile header when a member page is showing.
  function refreshPopovers() {
    renderStreamers();
    if (state.filter !== 'core' && member(state.filter)) {
      var el = document.querySelector('#feed .profile');
      if (el) { el.outerHTML = profileHtml(member(state.filter)); placeProfilePopover(); glideViewers(); }
    }
  }
  function placeProfilePopover() {
    var popEl = document.querySelector('#feed .profile .popover');
    if (!popEl) return;
    var pf = popEl.parentNode, av = pf.querySelector('.av-link');
    var pr = pf.getBoundingClientRect(), ar = av.getBoundingClientRect(), vw = document.documentElement.clientWidth;
    popEl.style.translate = 'none';
    popEl.style.top = Math.round(ar.bottom - pr.top + 10) + 'px';
    var w = popEl.getBoundingClientRect().width, left = ar.left - pr.left;
    if (pr.left + left + w > vw - 8) left = vw - 8 - w - pr.left;
    if (pr.left + left < 8) left = 8 - pr.left;
    popEl.style.left = Math.round(left) + 'px';
    var q = popEl.getBoundingClientRect();
    popEl.style.transformOrigin = Math.round(ar.left + ar.width / 2 - q.left) + 'px ' + Math.round(ar.top + ar.height / 2 - q.top) + 'px';
    if (state.popFresh === state.openPopover) popEl.classList.add('pop-in');
    state.popFresh = null;
  }

  // ---------- render: streamer cards ----------
  function renderStreamers() {
    var d = state.data;
    $('streamers').innerHTML = d.members.map(function (m) {
      var li = liveInfo(m);
      var multi = li.on.length > 1;
      if (multi) li.on.sort(function (a, b) { return RING_ORDER.indexOf(a.platform) - RING_ORDER.indexOf(b.platform); });
      var main = m.channels[0];
      // When offline, the picture links to their Twitch channel (falls back to YouTube if they have none).
      var offUrl = m.twitch ? 'https://www.twitch.tv/' + encodeURIComponent(m.twitch) : main.url;
      var offPlatform = m.twitch ? 'Twitch' : 'YouTube';
      var label = li.isLive ? (multi ? 'Choose where to watch ' + m.name : 'Watch ' + m.name + ' on ' + li.on[0].platform) : m.name + ' on ' + offPlatform;
      var avInner = safeAsset(m.avatar) ? '<img src="' + safeAsset(m.avatar) + '" alt="">' : esc(m.name.charAt(0));
      var icon = multi
        ? '<button type="button" class="av card-av" data-action="popover" data-id="' + esc(m.id) + '" aria-haspopup="dialog" aria-expanded="' + (state.openPopover === m.id) + '" aria-label="' + esc(label) + '">' + avInner + '</button>'
        : '<a class="av card-av" href="' + safeUrl(li.isLive ? li.on[0].url : offUrl) + '" target="_blank" rel="noopener" aria-label="' + esc(label) + '">' + avInner + '</a>';
      var badgeList = li.on.map(function (p) { return '<span class="badge' + (multi && (p.platform === 'Twitch' || p.platform === 'Kick') ? ' ' + p.platform.toLowerCase() : '') + '">' + esc(p.platform.toUpperCase()) + '</span>'; });
      if (badgeList.length === 3) badgeList.splice(1, 0, '<span class="br" aria-hidden="true"></span>');   // Twitch centered on top, YouTube + Kick side by side below
      var badges = badgeList.join('');
      var eye = EYE;
      var pop = multi && state.openPopover === m.id ? popoverHtml(m.id, m, li, '') : '';
      var vt = viewerTotal(li.on);
      var viewersHtml = vt ? '<div class="viewers" title="' + esc(vt.parts.map(function (p) { return p.platform + ' ' + p.viewers.toLocaleString('en-US'); }).join(' · ')) + '" aria-label="' + vt.total.toLocaleString('en-US') + ' watching now"><svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M12 5C6.5 5 2.7 9 1.5 12c1.2 3 5 7 10.5 7s9.3-4 10.5-7C21.3 9 17.5 5 12 5zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm0-2.2a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z"/></svg>' + vnHtml(m.id + ':tot', vt.total, 'k') + '</div>' : '';
      var wr = whiteRoomOn(m, li.isLive);
      var cardHtml = '<article class="card' + (li.isLive ? ' live' : '') + (vt ? ' has-viewers' : '') + (wr ? ' has-wr' : '') + '">' + icon +
        '<div class="card-text"><div class="card-name">' + esc(m.name) + '</div><div class="card-status">' + (!multi && li.tail ? 'Offline<span class="ll">' + esc(li.tail) + '</span>' : esc(multi ? 'Multistreaming' : li.text)) + '</div></div>' +
        (badges ? '<div class="badges' + (li.on.length === 2 ? ' pair' : li.on.length === 3 ? ' trio' : '') + '">' + badges + '</div>' : '') + (wr ? whiteRoomHtml() : '') + viewersHtml + pop + '</article>';
      return cardHtml;
    }).join('');

    // Place the watch-on popover under the picture that was pressed, keep it on screen, and make it grow out of that picture.
    var popEl = document.querySelector('#streamers .popover');
    if (popEl) {
      var cardEl = popEl.parentNode, avEl = cardEl.querySelector('.card-av');
      var cr = cardEl.getBoundingClientRect(), ar = avEl.getBoundingClientRect();
      popEl.style.top = Math.round(ar.bottom - cr.top + 8) + 'px';
      var vw = document.documentElement.clientWidth, dx = 0;
      popEl.style.translate = '-50% 0';
      var pr = popEl.getBoundingClientRect();
      if (pr.right > vw - 8) dx = vw - 8 - pr.right;
      if (pr.left + dx < 8) dx = 8 - pr.left;
      if (dx) popEl.style.translate = 'calc(-50% + ' + Math.round(dx) + 'px) 0';
      var pr2 = popEl.getBoundingClientRect();
      popEl.style.transformOrigin = Math.round(ar.left + ar.width / 2 - pr2.left) + 'px ' + Math.round(ar.top + ar.height / 2 - pr2.top) + 'px';
      if (state.popFresh === state.openPopover) popEl.classList.add('pop-in');
      state.popFresh = null;
    }

    fitStatuses();
    glideViewers();

    var liveN = d.members.filter(function (m) { return liveInfo(m).isLive; }).length;
    $('live-count').hidden = liveN === 0;
    $('live-count-text').textContent = liveN ? liveN + ' LIVE NOW' : 'NOBODY LIVE';
    // Everyone watching right now across all creators and platforms (computers only; hidden by CSS on phones).
    var all = 0, any = false;
    d.members.forEach(function (m) { var v = viewerTotal(liveInfo(m).on); if (v) { all += v.total; any = true; } });
    // Only worth showing when two or more people are live at once.
    var showAll = any && liveN >= 2;
    $('live-viewers').innerHTML = showAll ? EYE + vnHtml('all:tot', all, 'k') + ' watching' : '';
    $('live-viewers').hidden = !showAll;
    $('live-viewers-m').innerHTML = showAll ? EYE + vnHtml('all:m', all, 'k') + ' watching' : '';
    $('live-viewers-m').hidden = !showAll;
  }

  // Set to false when the "New!" tag on the Scoreboard button should go away.
  var WIKI_NEW_TAG = true;

  // ---------- render: filter bar ----------
  function renderFilters() {
    var d = state.data;
    var opts = [{ id: 'core', name: 'CORE', avatar: d.core.avatar }].concat(d.members.map(function (m) { return { id: m.id, name: m.name, label: m.shortName || m.name, avatar: m.avatar }; }));
    $('filters').innerHTML = opts.map(function (o) {
      var on = state.filter === o.id;
      return '<button type="button" role="tab" class="tab" title="' + esc(o.name) + '" aria-selected="' + on + '" data-action="filter" data-id="' + esc(o.id) + '">' +
        avatar(o.avatar, o.name) + '<span class="tab-label"><span class="name-full">' + esc(o.name) + '</span><span class="name-short" aria-hidden="true">' + esc(o.label || o.name) + '</span></span></button>';
    }).join('');
  }

  // ---------- render: videos ----------
  // newFlag: true/false forces the NEW badge on/off; leave it out to use the 48-hour rule.
  // 754 -> "12:34", 3723 -> "1:02:03". Nothing when the length is unknown.
  function fmtDuration(sec) {
    sec = Number(sec);
    if (!isFinite(sec) || sec < 1) return '';
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    return (h ? h + ':' + (m < 10 ? '0' : '') + m : m) + ':' + (s < 10 ? '0' : '') + s;
  }

  function videoCard(v, channel, av, showChannel, newFlag) {
    var meta = (showChannel ? esc(channel.name) + ' · ' : '') + (v.views != null ? compact(v.views) + ' views · ' : '') + ago(v.published);
    return '<a class="vid" href="https://www.youtube.com/watch?v=' + encodeURIComponent(v.id) + '" target="_blank" rel="noopener">' +
      '<div class="thumb"><img src="https://i.ytimg.com/vi/' + encodeURIComponent(v.id) + '/mqdefault.jpg" alt="" loading="lazy" width="320" height="180">' +
      ((newFlag == null ? isNew(v.published) : newFlag) ? '<span class="new">NEW</span>' : '') +
      (fmtDuration(v.duration) ? '<span class="dur">' + fmtDuration(v.duration) + '</span>' : '') + '</div>' +
      (av ? '<div class="vid-row">' + av + '<div><div class="vid-title">' + esc(v.title) + '</div><div class="vid-meta">' + meta + '</div></div></div>'
          : '<div class="vid-title">' + esc(v.title) + '</div><div class="vid-meta">' + meta + '</div>') + '</a>';
  }

  // CORE shows every group video, a page at a time. A page is always whole rows:
  // 2 rows on wide screens, 4 rows of 2 on phones.
  function corePageSize() {
    var feed = $('feed');
    var w = feed ? feed.clientWidth : window.innerWidth;
    if (window.innerWidth <= 720) return 8;
    var cols = Math.max(2, Math.floor((w + 16) / (220 + 16)));
    return cols * 2;
  }
  var CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5.5 15.5 12 9 18.5"/></svg>';

  function renderCore(dir) {
    var c = state.data.core;
    var all = (c.channel.allVideos && c.channel.allVideos.length ? c.channel.allVideos : c.channel.videos) || [];
    var av = avatar(c.avatar, 'CORE');
    var size = corePageSize();
    var pages = Math.max(1, Math.ceil(all.length / size));
    state.corePage = Math.min(Math.max(0, state.corePage), pages - 1);
    state.corePageSize = size;
    var from = state.corePage * size;
    var vids = all.slice(from, from + size);

    var head = '<div class="core-head">' + av +
      '<div class="core-head-text"><h1 class="section-title">Latest from CORE</h1><p class="section-note">Group videos from the CORE channel</p></div>' +
      '<span class="wiki-wrap"><a class="wiki-btn" href="wiki/"><span class="wiki-vs" aria-hidden="true">VS</span><span class="wiki-label">CORE Scoreboard</span><span class="wiki-arrow" aria-hidden="true">\u2192</span></a>' +
      (WIKI_NEW_TAG ? '<span class="wiki-new" aria-hidden="true"><span class="wiki-new-d">New!</span><span class="wiki-new-p">NEW</span><svg class="wiki-new-arrow" width="34" height="22" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3C10 17 20 19 30 14"/><path d="M23 11l8 2.800-4.600 6"/></svg></span>' : '') + '</span>' +
      '<a class="visit-btn" href="' + safeUrl(c.channel.url) + '" target="_blank" rel="noopener" aria-label="Visit the CORE channel on YouTube">' + appIcon('YouTube', 'app-icon-sm') + 'Visit channel</a></div>';

    var dots = '';
    for (var i = 0; i < pages; i++) dots += '<button type="button" class="pager-dot' + (i === state.corePage ? ' on' : '') + '" data-action="core-page" data-id="' + i + '" aria-label="Page ' + (i + 1) + '"' + (i === state.corePage ? ' aria-current="page"' : '') + '></button>';
    var pager = pages > 1
      ? '<nav class="pager" aria-label="More CORE videos">' +
          '<span class="pager-count"><b>' + (from + 1) + '–' + (from + vids.length) + '</b> of ' + all.length + ' videos</span>' +
          '<div class="pager-dots">' + dots + '</div>' +
          '<div class="pager-btns">' +
            '<button type="button" class="pager-btn prev" data-action="core-page" data-id="prev" aria-label="Newer videos"' + (state.corePage === 0 ? ' disabled' : '') + '>' + CHEVRON + '</button>' +
            '<button type="button" class="pager-btn next" data-action="core-page" data-id="next" aria-label="Older videos"' + (state.corePage >= pages - 1 ? ' disabled' : '') + '>' + CHEVRON + '</button>' +
          '</div></nav>'
      : '';

    $('feed').innerHTML = head +
      (vids.length ? '<div class="grid core-grid' + (dir ? ' slide-' + dir : '') + '">' + vids.map(function (v, i) {
          var idx = from + i;
          return videoCard(v, c.channel, av, true, idx === 0 && isRecent(v.published, CORE_NEW_DAYS));
        }).join('') + '</div>' + pager
                   : '<p class="notice">Videos will appear here after the next update.</p>');
  }

  function goCorePage(target) {
    var size = state.corePageSize || corePageSize();
    var c = state.data && state.data.core; if (!c) return;
    var total = ((c.channel.allVideos && c.channel.allVideos.length ? c.channel.allVideos : c.channel.videos) || []).length;
    var pages = Math.max(1, Math.ceil(total / size));
    var next = target === 'next' ? state.corePage + 1 : target === 'prev' ? state.corePage - 1 : Number(target);
    if (!(next >= 0 && next < pages) || next === state.corePage) return;
    var dir = next > state.corePage ? 'next' : 'prev';
    state.corePage = next;
    renderCore(dir);
    scrollToVideos();
  }

  // Phones: swipe left/right on the CORE videos to change page.
  (function setupCoreSwipe() {
    var x0 = null, y0 = 0, t0 = 0;
    document.addEventListener('touchstart', function (e) {
      if (state.filter !== 'core' || !e.target.closest || !e.target.closest('.core-grid')) { x0 = null; return; }
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
    }, { passive: true });
    document.addEventListener('touchend', function (e) {
      if (x0 == null) return;
      var dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Date.now() - t0 < 600 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.8) goCorePage(dx < 0 ? 'next' : 'prev');
    }, { passive: true });
  })();

  // Keep whole rows when the window is resized (the first video on screen stays on screen).
  (function setupCoreResize() {
    var timer = null;
    window.addEventListener('resize', function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (state.filter !== 'core' || !state.data) return;
        var size = corePageSize();
        if (size === state.corePageSize) return;
        var first = state.corePage * (state.corePageSize || size);
        state.corePage = Math.floor(first / size);
        renderCore();
      }, 120);
    });
  })();

  // Channels sort by subscribers, biggest first. A member with "channelOrder": "manual" in the config
  // keeps the order written there instead. Channels that stopped posting always go last.
  function sortedChannels(m) {
    var manual = m.channelOrder === 'manual';
    return m.channels.map(function (c, i) { return { c: c, i: i }; }).sort(function (a, b) {
      return (a.c.inactive - b.c.inactive) || (manual ? 0 : (subsToNumber(b.c.subs) - subsToNumber(a.c.subs))) || (a.i - b.i);
    }).map(function (x) { return x.c; });
  }

  function profileHtml(m, asOf) {
    var li = liveInfo(m);
    if (asOf === undefined) {
      var site = state.data.site || {};
      var subsDate = site.subsUpdatedAt ? new Date(site.subsUpdatedAt) : (site.subsAsOf ? new Date(site.subsAsOf + 'T12:00:00Z') : null);
      asOf = subsDate && !isNaN(subsDate) && (Date.now() - subsDate.getTime() > 2 * 86400000)
        ? ' (as of ' + subsDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ')' : '';
    }
    var multi = li.on.length > 1, owner = 'p:' + m.id;
    if (multi) li.on.sort(function (a, b) { return RING_ORDER.indexOf(a.platform) - RING_ORDER.indexOf(b.platform); });
    // While live, the picture links to the stream; on several platforms it opens the same "watch on" popup as the tiles.
    var pAv = avatar(m.avatar, m.name);
    if (multi) {
      pAv = '<button type="button" class="av-link" data-action="popover" data-id="' + esc(owner) + '" aria-haspopup="dialog" aria-expanded="' + (state.openPopover === owner) + '" aria-label="Choose where to watch ' + esc(m.name) + '">' + pAv + '</button>';
    } else if (li.isLive) {
      var first = li.on[0];
      pAv = '<a class="av-link" href="' + safeUrl(first.url) + '" target="_blank" rel="noopener" aria-label="Watch ' + esc(m.name) + ' on ' + esc(first.platform) + '">' + pAv + '</a>';
    }
    var statusHtml = multi
      ? '<button type="button" class="profile-status pick" data-action="popover" data-id="' + esc(owner) + '" aria-haspopup="dialog" aria-expanded="' + (state.openPopover === owner) + '">' + esc(li.text) + '<span class="pick-caret" aria-hidden="true"></span></button>'
      : '<span class="profile-status">' + esc(li.text) + '</span>';
    return '<div class="profile' + (li.isLive ? ' live' : '') + '">' + pAv +
      '<div class="profile-main"><div class="profile-name"><h1>' + esc(m.name) + '</h1>' + statusHtml + '</div>' +
      '<p class="profile-tagline">' + esc(m.tagline) + '</p><div class="tags">' + (m.tags || []).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div></div>' +
      '<div class="stats"><div><div class="stat-num">' + totalSubs(m) + '</div><div class="stat-label">YouTube subscribers' + esc(asOf) + '</div></div>' +
      '<div><div class="stat-num">' + m.channels.length + '</div><div class="stat-label">channels</div></div></div>' +
      (multi && state.openPopover === owner ? popoverHtml(owner, m, li, ' pf') : '') + '</div>';
  }

  function renderMember(m) {
    var li = liveInfo(m);
    var collapsed = state.collapsed[m.id] || {};
    var chans = sortedChannels(m);
    var anyOpen = chans.some(function (c) { return !collapsed[c.id]; });
    // Counts refresh with every update; only show a date if they've stopped refreshing (2+ days).
    var site = state.data.site || {};
    var subsDate = site.subsUpdatedAt ? new Date(site.subsUpdatedAt) : (site.subsAsOf ? new Date(site.subsAsOf + 'T12:00:00Z') : null);
    var asOf = subsDate && !isNaN(subsDate) && (Date.now() - subsDate.getTime() > 2 * 86400000)
      ? ' (as of ' + subsDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ')' : '';

    var profile = profileHtml(m, asOf);

    var rows = chans.map(function (c) {
      var open = !collapsed[c.id];
      var vids = (c.videos || []).slice(0, 5);
      var last = c.lastUpload ? 'last upload ' + ago(c.lastUpload) : 'no uploads found yet';
      return '<div class="row"><div class="row-head">' +
        '<button type="button" class="row-toggle" data-action="row" data-id="' + esc(c.id) + '" aria-expanded="' + open + '">' + avatar(c.avatar || m.avatar, c.name) +
        '<span class="row-text"><span class="row-name">' + esc(c.name) + '<span class="chip">' + esc(c.role) + '</span>' + (c.inactive ? '<span class="chip inactive">Inactive</span>' : '') + '</span>' +
        '<span class="row-meta">' + esc(c.handle) + ' · ' + esc(c.subs) + ' subscribers · ' + esc(last) + '</span></span><span class="chev" aria-hidden="true"></span></button>' +
        '<a class="visit" href="' + safeUrl(c.url) + '" target="_blank" rel="noopener">Visit channel</a></div>' +
        (open ? (vids.length ? '<div class="row-body">' + vids.map(function (v) { return videoCard(v, c, null, false); }).join('') + '</div>' : '<p class="empty">No long-form videos yet.</p>') : '') +
        '</div>';
    }).join('');

    $('feed').innerHTML = profile + '<div class="rows-head"><h2>Every channel</h2><button type="button" class="ghost-btn" data-action="all">' + (anyOpen ? 'Collapse all' : 'Expand all') + '</button></div><div class="rows">' + rows + '</div>';
    placeProfilePopover();
  }

  // ---------- render: socials ----------
  function renderSocials() {
    var d = state.data;
    var m = member(state.filter);
    var groups = m ? [{ id: m.id, name: m.name, avatar: m.avatar, links: m.socials, def: true }]
      : [{ id: 'core', name: 'CORE', avatar: d.core.avatar, links: d.core.socials, def: false }].concat(d.members.map(function (x) { return { id: x.id, name: x.name, avatar: x.avatar, links: x.socials, def: false }; }));
    var html = '<h2>' + (m ? 'Find ' + esc(m.name) + ' everywhere' : 'Follow CORE everywhere') + '</h2><p class="section-note">' + (m ? 'Every stream, social and community link in one place.' : 'Open a name to see every stream, social and community link.') + '</p><div class="social-list">';
    html += groups.map(function (g) {
      var open = g.id in state.socialOpen ? state.socialOpen[g.id] : g.def;
      var kinds = []; (g.links || []).forEach(function (l) { var k = l.label || l.kind; if (kinds.indexOf(k) < 0) kinds.push(k); });
      return '<div class="social-row"><button type="button" class="social-head" data-action="social" data-id="' + esc(g.id) + '" aria-expanded="' + open + '">' + avatar(g.avatar, g.name) +
        '<span class="row-text"><span class="row-name">' + esc(g.name) + '</span><span class="row-meta">' + (g.links || []).length + ' links · ' + esc(kinds.join(', ')) + '</span></span>' +
        '<span class="dots" aria-hidden="true">' + (g.links || []).map(function (l) { return appIcon(l.kind, 'app-icon-sm', l.icon); }).join('') + '</span><span class="chev" aria-hidden="true"></span></button>' +
        (open ? '<div class="pills">' + (g.links || []).map(function (l) {
          return '<a class="pill" href="' + safeUrl(l.url) + '" target="_blank" rel="noopener">' + appIcon(l.kind, '', l.icon) + '<strong>' + esc(l.label || l.kind) + '</strong><span class="pill-handle">' + esc(l.handle) + '</span></a>';
        }).join('') + '</div>' : '') + '</div>';
    }).join('');
    $('socials').innerHTML = html + '</div>';
  }

  function renderFreshness() {
    var d = state.data;
    var stale = Date.now() - Date.parse(d.generatedAt) > 60 * 60 * 1000;
    // Hidden while the data is fresh; it only appears as a warning if the data is more than an hour old.
    $('freshness').textContent = stale ? 'Data may be out of date · last updated ' + ago(d.generatedAt) : '';
  }

  function render() {
    if (!state.data) {
      $('feed').innerHTML = state.error ? '<p class="notice">' + esc(state.error) + '</p>' : '<div class="grid">' + new Array(7).join('<div class="skel" style="aspect-ratio:16/12"></div>') + '</div>';
      return;
    }
    if (state.filter !== 'core' && !member(state.filter)) state.filter = 'core';
    renderStreamers();
    renderFilters();
    if (state.filter === 'core') renderCore(); else renderMember(member(state.filter));
    renderSocials();
    renderFreshness();
  }


  // ---------- live checks straight from the browser ----------
  // The GitHub job only runs every ~10 minutes, so each visitor's browser also asks
  // Twitch (via decapi.me) and Kick directly. Those answers win while they're fresh;
  // if a check fails, the page quietly falls back to the status in data.json.
  function parseDecapi(t) {
    t = String(t || '').trim();
    if (/ is offline$/i.test(t)) return 'offline';
    if (/^\d+ (second|minute|hour|day)s?\b/i.test(t)) return 'live';
    return null;
  }
  function parseKick(t) {
    try {
      var j = JSON.parse(t);
      if (!j || typeof j !== 'object' || !('livestream' in j)) return null;
      return j.livestream && j.livestream.is_live ? 'live' : 'offline';
    } catch (e) { return null; }
  }
  function fetchText(url) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 8000);
    return fetch(url, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .catch(function () { return ''; })
      .then(function (t) { clearTimeout(timer); return t; });
  }
  function recordLive(id, platform, status) {
    if (!status) return;
    (state.liveNow[id] = state.liveNow[id] || {})[platform] = { status: status, at: Date.now() };
  }
  var checking = false, lastBrowserAt = 0;
  function browserChecks() {
    if (checking || !state.data || document.hidden || Date.now() - lastBrowserAt < 40000) return;
    checking = true; lastBrowserAt = Date.now();
    var jobs = [];
    state.data.members.forEach(function (m) {
      if (m.twitch) jobs.push(fetchText('https://decapi.me/twitch/uptime/' + encodeURIComponent(m.twitch)).then(function (t) { recordLive(m.id, 'Twitch', parseDecapi(t)); }));
      if (m.kick) jobs.push(fetchText('https://kick.com/api/v2/channels/' + encodeURIComponent(m.kick)).then(function (t) { recordLive(m.id, 'Kick', parseKick(t)); }));
    });
    Promise.all(jobs).then(function () {
      checking = false;
      if (state.data) { applyLiveNow(); renderStreamers(); if (state.filter !== 'core') renderMember(member(state.filter)); }
    });
  }
  // The live server (see server/README.md) answers 'who is live right now' for Twitch, Kick and YouTube.
  // When site.liveUrl is set and the server answers, its answer wins; otherwise we fall back to
  // asking Twitch/Kick from the browser and to the last good data in data.json.
  function liveServerUrl() {
    var u = state.data && state.data.site && state.data.site.liveUrl;
    return typeof u === 'string' && /^https:\/\//.test(u) ? u : '';
  }
  function fetchServerLive() {
    var url = liveServerUrl();
    if (!url) return Promise.resolve(false);
    return fetchText(url).then(function (t) {
      var j; try { j = JSON.parse(t); } catch (e) { return false; }
      var gen = j && Date.parse(j.generatedAt);
      if (!j || typeof j.members !== 'object' || !gen || Date.now() - gen > SERVER_LIVE_MAX_MS) return false;
      state.serverLive = { payload: j, at: Date.now() };
      return true;
    });
  }
  function applyServerLive() {
    var sl = state.serverLive;
    if (!sl || !state.data || Date.now() - sl.at > SERVER_LIVE_MAX_MS) return;
    state.data.members.forEach(function (m) {
      var s = sl.payload.members[m.id];
      if (!s || !Array.isArray(s.platforms)) return;
      m.live = { status: s.status, platforms: s.platforms, lastLiveAt: s.lastLiveAt || (m.live && m.live.lastLiveAt) || null };
    });
  }
  function refreshLiveUI() {
    if (!state.data) return;
    applyServerLive(); renderStreamers();
    if (state.filter !== 'core') renderMember(member(state.filter));
  }
  var serverChecking = false;
  function checkLive() {
    if (!state.data || document.hidden) return;
    if (!liveServerUrl()) { browserChecks(); return; }
    if (serverChecking) return;
    serverChecking = true;
    fetchServerLive().then(function (ok) {
      serverChecking = false;
      if (ok) refreshLiveUI(); else browserChecks();
    });
  }
  // Merge fresh browser checks into the live status from data.json.
  function applyLiveNow() {
    var now = Date.now();
    state.data.members.forEach(function (m) {
      var seen = state.liveNow[m.id];
      if (!seen || !m.live) return;
      var any = false;
      (m.live.platforms || []).forEach(function (p) {
        var c = seen[p.platform];
        if (c && now - c.at < LIVE_FRESH_MS) { p.status = c.status; p.checkedAt = new Date(c.at).toISOString(); any = true; }
      });
      if (!any) return;
      var statuses = m.live.platforms.map(function (p) { return p.status; });
      var wasLive = m.live.status === 'live';
      m.live.status = statuses.indexOf('live') >= 0 ? 'live' : statuses.indexOf('offline') >= 0 ? 'offline' : 'unknown';
      if (wasLive && m.live.status === 'offline') m.live.lastLiveAt = new Date(now).toISOString();
    });
  }

  // ---------- data loading ----------
  // data.json exists in two places: on this site (rebuilt by GitHub, can lag) and on the server
  // (rebuilt every few minutes). We read both and show whichever is newer, so a server outage
  // simply means the page uses the site's copy.
  function fetchData(url) {
    return fetch(url + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) { return j && Array.isArray(j.members) && j.core && Date.parse(j.generatedAt) ? j : null; })
      .catch(function () { return null; });
  }
  function newer(a, b) {
    if (!a) return b;
    if (!b) return a;
    return Date.parse(b.generatedAt) > Date.parse(a.generatedAt) ? b : a;
  }
  function serverDataUrlFrom(j) {
    var u = j && j.site && j.site.liveUrl;
    return typeof u === 'string' && /^https:\/\/.+\/live\.json$/.test(u) ? u.replace(/live\.json$/, 'data.json') : '';
  }
  function useData(j) {
    state.data = j; state.error = null; applyLiveNow(); applyServerLive(); render();
  }
  function load() {
    var known = state.serverDataUrl;
    return Promise.all([fetchData(DATA_URL), known ? fetchData(known) : Promise.resolve(null)]).then(function (r) {
      var best = newer(r[0], r[1]);
      if (!best) {
        // Keep showing what we already have; only show a message if there is nothing yet.
        if (!state.data) { state.error = 'Could not load the latest data. Trying again in a minute.'; render(); }
        return;
      }
      var learned = serverDataUrlFrom(best);
      if (learned) state.serverDataUrl = learned;
      useData(best);
      // First visit: we only now know where the server is, so ask it once more and switch if it is newer.
      if (!known && learned && best === r[0]) {
        fetchData(learned).then(function (v) { if (v && newer(best, v) === v) useData(v); });
      }
    });
  }

  // ---------- events ----------
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (!el) {
      if (state.openPopover && !e.target.closest('.popover')) { state.openPopover = null; refreshPopovers(); }
      return;
    }
    var id = el.getAttribute('data-id');
    var action = el.getAttribute('data-action');
    if (action === 'popover') { state.openPopover = state.openPopover === id ? null : id; state.popFresh = state.openPopover; refreshPopovers(); }
    else if (action === 'filter') { setFilter(id, true); scrollToVideos(); }
    else if (action === 'core-page') { goCorePage(id); }
    else if (action === 'row') {
      var c = state.collapsed[state.filter] = state.collapsed[state.filter] || {};
      c[id] = !c[id]; renderMember(member(state.filter));
    } else if (action === 'all') {
      var m = member(state.filter); var cur = state.collapsed[m.id] || {};
      var anyOpen = m.channels.some(function (ch) { return !cur[ch.id]; });
      var next = {}; if (anyOpen) m.channels.forEach(function (ch) { next[ch.id] = true; });
      state.collapsed[m.id] = next; renderMember(m);
    } else if (action === 'social') {
      // Same default as renderSocials: only a member's own page starts with its row open.
      var grpOpen = id in state.socialOpen ? state.socialOpen[id] : (!!member(state.filter) && id === state.filter);
      state.socialOpen[id] = !grpOpen; renderSocials();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.openPopover) { state.openPopover = null; refreshPopovers(); }
  });

  // After picking a filter, bring the start of the videos back into view (just under the
  // pinned filter bar). Only scrolls up: if the videos already start below you, nothing moves.
  function scrollToVideos() {
    var sentinel = $('filters-sentinel');
    if (!sentinel) return;
    var target = Math.max(0, Math.round(sentinel.getBoundingClientRect().top + window.scrollY - 8) + 1);
    if (window.scrollY <= target) return;
    var smooth = !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    window.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' });
  }

  // Visit counting with GoatCounter (no cookies, no personal data). The page switches views by changing
  // the part after '#', so each view is counted here. Only the real site's addresses are counted, and
  // nothing happens if the counter script is blocked or has not loaded.
  var lastTracked = '';
  function track() {
    if (!/(^|\.)arecoreboys\.live$|^hertzrp\.github\.io$/.test(location.hostname)) return;
    var path = '/' + (state.filter || 'core');
    var gc = window.goatcounter;
    if (path === lastTracked || !gc || typeof gc.count !== 'function') return;
    lastTracked = path;
    gc.count({ path: path });
  }
  window.addEventListener('load', track);
  // Counts every click on the "CORE Scoreboard" button as a GoatCounter event.
  document.addEventListener('click', function (e) {
    if (!e.target.closest || !e.target.closest('.wiki-btn')) return;
    if (!/(^|\.)arecoreboys\.live$|^hertzrp\.github\.io$/.test(location.hostname)) return;
    var gc = window.goatcounter;
    if (gc && typeof gc.count === 'function') gc.count({ path: 'click-scoreboard-button', title: 'Clicked the CORE Scoreboard button', event: true });
  });

  function setFilter(id, push) {
    if (id !== state.filter) { state.corePage = 0; state.openPopover = null; }
    state.filter = id; state.socialOpen = {};
    if (push) history.replaceState(null, '', '#' + id);
    render();
    track();
  }
  window.addEventListener('hashchange', function () { setFilter((location.hash || '#core').slice(1).toLowerCase(), false); });

  // theme
  function applyThemeLabel() {
    var dark = document.documentElement.dataset.theme === 'dark';
    var t = $('theme-toggle'); if (!t) return;
    t.setAttribute('aria-checked', String(dark));
    t.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  }
  if ($('theme-toggle')) $('theme-toggle').addEventListener('click', function () {
    var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('core-theme', next); } catch (e) {}
    applyThemeLabel();
  });

  // ---------- compact filter bar while scrolling ----------
  // Once the bar sticks to the top, names hide and only pictures show. The bar's lost height
  // is added back as margin so the content underneath doesn't jump.
  function setupStickyFilters() {
    var bar = $('filters'), sentinel = $('filters-sentinel'), feed = $('feed');
    if (!bar || !sentinel || !feed) return;
    // Checked on every scroll (once per frame) rather than with an observer: a fast scroll in a
    // short window can jump right past the trigger point, and an observer would never notice.
    function update() {
      var stuck = sentinel.getBoundingClientRect().top < 8;
      if (stuck === bar.classList.contains('stuck')) return;
      // Measure the collapsed height with animations off, then animate the bar and the space
      // above the videos together, so the page content doesn't jump. (The space goes on the
      // videos, not the bar's margin, so the bar still stops exactly where the videos end.)
      bar.classList.add('no-anim');
      bar.classList.remove('stuck');
      var full = bar.offsetHeight;
      bar.classList.add('stuck');
      var small = bar.offsetHeight;
      bar.classList.toggle('stuck', !stuck);
      void bar.offsetHeight;
      bar.classList.remove('no-anim');
      bar.classList.toggle('stuck', stuck);
      feed.style.paddingTop = stuck ? (22 + full - small) + 'px' : '';
    }
    var queued = false;
    function onScroll() { if (!queued) { queued = true; requestAnimationFrame(function () { queued = false; update(); }); } }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    update();
  }

  // ---------- start ----------
  state.filter = (location.hash || '#core').slice(1).toLowerCase() || 'core';
  applyThemeLabel();
  render();
  setupStickyFilters();
  // A thumbnail that fails to load leaves a clean placeholder instead of a broken-image icon.
  document.addEventListener('error', function (e) { var t = e.target; if (t && t.tagName === 'IMG') t.classList.add('broken'); }, true);
  load().then(checkLive);
  setInterval(function () { if (!document.hidden) load(); }, REFRESH_MS);
  setInterval(checkLive, LIVE_CHECK_MS);
  setInterval(tickWhiteRoom, 1000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load().then(checkLive); });
  setInterval(function () { if (state.data) renderFreshness(); }, 30 * 1000);
})();

/* CORE Boys Wiki. Reads wiki-data.json (built from the tracker sheet) and the main site's data.json / live.json. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var root = $('wiki');
  var params = new URLSearchParams(location.search);
  var MANY = true; // every revealed card stays open until hidden
  var PER_PAGE = 4;
  var DEFAULT_LIVE = 'https://api.arecoreboys.live/live.json';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var W = null;            // the data on screen (wiki-data.json, or the held-back copy)
  var WFULL = null, WPREV = null; // full data, and the same data without the newest video
  var DAY = 24 * 3600 * 1000;
  var site = null;         // newest data.json
  var state = {
    open: null,            // open member key
    shown: {},             // revealed member cards  { 'Lacy:8': true }
    gOpen: null,           // open guest key
    gRev: {},              // revealed guest cards (accumulate)
    gAll: false,           // all guests visible
    late: {},              // revealed competition winners { n: true }
    unlocked: {},          // phone: round winners unlocked { n: true }
    page: 0,
    ask: null,             // 'members' | 'late'
    rounds: null,          // competition n whose round popup is open
    notes: false
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtDate(iso) { var m = /^(\d{4})-(\d\d)-(\d\d)/.exec(iso || ''); return m ? MONTHS[+m[2] - 1] + ' ' + (+m[3]) : ''; }
  function pct(x) { return Math.round(x * 100) + '%'; }
  function one(x) { return (Math.round(x * 10) / 10).toFixed(1); }
  function plural(n, a, b) { return n + ' ' + (n === 1 ? a : b); }
  function person(name) { return (W.people && W.people[name]) || { name: name, display: name, avatar: W.unknownAvatar || 'assets/wiki/unknown.svg' }; }
  function av(name) { var p = person(name); return '../' + (p.avatar || 'assets/wiki/unknown.svg'); }
  function dn(name) { return person(name).display || name; }
  function yt(id, t) { return 'https://www.youtube.com/watch?v=' + encodeURIComponent(id) + (t ? '&t=' + Math.floor(t) + 's' : ''); }
  var PLAY = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1l7 4-7 4z"/></svg>';
  var CHEV = '<svg class="wchev" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6l5 5 5-5"/></svg>';
  function ytBadge() { return '<span class="yt">' + PLAY + '</span>'; }
  function stack(names, size) {
    return '<span class="stack">' + names.map(function (n) { return '<img src="' + esc(av(n)) + '" alt="' + esc(dn(n)) + '" title="' + esc(dn(n)) + '">'; }).join('') + '</span>';
  }
  function winnerText(names) { return names.length === 1 ? dn(names[0]) + ' won' : names.map(dn).join(', '); }
  function setOne(map, key) { if (MANY) map[key] = true; else { Object.keys(map).forEach(function (k) { delete map[k]; }); map[key] = true; } }

  // ---------- leaderboard ----------
  function renderMembers() {
    var ms = W.members, lead = ms[0].videoWins || 1;
    var rows = ms.map(function (m) {
      var top = m.rank <= 3, open = state.open === m.key;
      var rank = '<span class="rank' + (top ? ' medal medal-' + m.rank + ' sheen' : '') + '">' + m.rank + '</span>';
      var ring = top ? ' ring-' + m.rank : '';
      var width = Math.max(0, Math.min(100, m.videoWins / lead * 100));
      var fill = '<span class="fill' + (top ? ' fill-' + m.rank : '') + '" style="width:' + width.toFixed(1) + '%"></span>';
      var sub = plural(m.roundWins, 'round win', 'round wins') + ' · ' + pct(m.winRate) + ' · avg ' + one(m.avgPlace);
      var row = '<div class="lb-row' + (open ? ' open' : '') + '" role="button" tabindex="0" data-act="member" data-key="' + esc(m.key) + '" aria-expanded="' + open + '">' +
        rank +
        '<span class="who">' + (m.rank === 1 ? '<svg class="crown" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" fill="#F5B301" stroke="#B8860B" stroke-width="1.2" stroke-linejoin="round"/><circle cx="3" cy="8" r="1.6" fill="#F5B301" stroke="#B8860B"/><circle cx="12" cy="5" r="1.6" fill="#F5B301" stroke="#B8860B"/><circle cx="21" cy="8" r="1.6" fill="#F5B301" stroke="#B8860B"/></svg>' : '') + '<img class="av' + ring + '" width="48" height="48" decoding="async" src="' + esc(av(m.key)) + '" alt=""><span class="who-text"><span class="nm">' + esc(m.display) + '</span><span class="sub">' + esc(sub) + '</span></span></span>' +
        '<span class="barwrap"><span class="bar">' + fill + '</span><span class="vw">' + m.videoWins + '</span></span>' +
        '<span class="c">' + m.roundWins + '</span><span class="c">' + pct(m.winRate) + '</span><span class="c">' + one(m.avgPlace) + '</span>' +
        CHEV + '</div>';
      return row + (open ? memberPanel(m) : '');
    }).join('');
    var lead0 = ms[0];
    return '<section class="lb" aria-label="Leaderboard">' +
      '<div class="lb-head"><span class="hd">Rank</span><span class="hd">Member</span><span class="hd">Video wins*</span><span class="hd c">Round wins</span><span class="hd c">Win rate</span><span class="hd c">Avg place</span><span></span></div>' +
      rows + '<div class="lb-notes-wrap"><div class="lb-notes' + (state.notes ? ' show-all' : '') + '"><span>*Decided by video wins with round wins being a tie breaker</span><span class="more-note">**Multiple members can win in one video</span><span class="more-note">***Rounds played differ, so win % may not match round wins</span></div>' +
      '<button type="button" class="lb-notes-more" data-act="notes"><span>' + (state.notes ? 'Show less' : '2 more notes') + '</span></button></div></section>';
  }
  function memberPanel(m) {
    var all = m.wins.length && m.wins.every(function (w) { return state.shown[m.key + ':' + w.n]; });
    var any = m.wins.some(function (w) { return state.shown[m.key + ':' + w.n]; });
    var head = '<div class="panel-head"><span class="t">' + plural(m.videoWins, 'video win', 'video wins') + ' · oldest first</span>' +
      (m.wins.length ? revealCtl('members-all', any, all, state.ask === 'members:' + m.key, 'Reveal all winners?', 'This shows all of ' + esc(m.display) + '\'s ' + m.videoWins + ' video wins.', 'members-yes', m.key) : '') + '</div>';
    var cards = m.wins.map(function (w, i) {
      if (!state.shown[m.key + ':' + w.n]) {
        return '<button type="button" class="wcard hid" data-act="mreveal" data-hold="1" data-key="' + esc(m.key) + '" data-n="' + w.n + '"><span class="hfill"></span><span class="wthumb">?</span><span class="wmain"><b>Win ' + (i + 1) + '</b><span>Video hidden</span></span><span class="wact"><span class="la-d">Reveal</span><span class="la-p">Hold to reveal</span></span></button>';
      }
      var sub = fmtDate(w.date) + ' · ' + (w.with.length ? 'With ' + w.with.map(dn).join(', ') : 'Solo win');
      return '<div class="wcard">' + minus('mhide', m.key, w.n) + '<a class="wthumb" href="' + yt(w.id) + '" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><img src="https://i.ytimg.com/vi/' + esc(w.id) + '/mqdefault.jpg" alt="" loading="lazy"></a>' +
        '<span class="wmain"><b>' + esc(w.title) + '</b><span>' + esc(sub) + '</span></span>' + stack(w.winners) +
        '<a class="wwatch" href="' + yt(w.id) + '" target="_blank" rel="noopener">Watch now!' + ytBadge() + '</a></div>';
    }).join('');
    return '<div class="panel">' + head + '<div class="cards">' + cards + '</div></div>';
  }
  // "Reveal all" (with confirm) and, once anything is revealed, "Hide all" beside it.
  function revealCtl(act, any, all, askOn, title, text, yes, key) {
    var k = key ? ' data-key="' + esc(key) + '"' : '';
    return '<span class="reveal-wrap">' + (any ? '<button type="button" class="pill-btn" data-act="' + act + '"' + k + ' data-mode="hide">Hide all</button>' : '') +
      (all ? '' : '<button type="button" class="pill-btn" data-act="' + act + '"' + k + ' data-mode="show" data-ask-title="' + esc(title) + '" data-ask-text="' + esc(text) + '" data-ask-yes="' + yes + '">Reveal all</button>') + (askOn ? ask(title, text, yes) : '') + '</span>';
  }
  function ask(title, text, yes, label) {
    return '<div class="ask" role="dialog" aria-label="' + esc(title) + '"><div class="ask-title">' + esc(title) + '</div><div class="ask-text">' + text + '</div><div class="ask-btns"><button type="button" class="pill-btn ask-no" data-act="ask-no">Cancel</button><button type="button" class="pill-btn ask-yes" data-act="' + yes + '">' + esc(label || 'Yes, reveal') + '</button></div></div>';
  }

  // ---------- guests ----------
  function renderGuests() {
    var gs = W.guests, shownGs = state.gAll ? gs : gs.slice(0, 1);
    var winners = gs.filter(function (g) { return g.videoWins > 0; });
    var rows = shownGs.map(function (g) {
      var tall = g.videoWins > 0, has = g.cards.length > 0, open = state.gOpen === g.key && has;
      var tags = g.tags || [];
      var badge = (tags.indexOf('regular') >= 0 ? '<span class="tag-regular">Regular</span>' : '') +
        (tags.indexOf('sidemen') >= 0 ? '<img class="sidemen" src="../assets/wiki/sidemen-badge.png" alt="Sidemen" width="64" height="22">' : '');
      var sub = plural(g.roundWins, 'round win', 'round wins') + ' · ' + pct(g.winRate) + ' · avg ' + one(g.avgPlace);
      var row = '<div class="g-row' + (tall ? ' tall' : '') + (has ? '' : ' flat') + (open ? ' open' : '') + '"' + (has ? ' role="button" tabindex="0" data-act="guest" data-key="' + esc(g.key) + '" aria-expanded="' + open + '"' : '') + '>' +
        '<span class="gr">' + g.rank + '</span>' +
        '<span class="gwho"><img class="gav" width="32" height="32" decoding="async" src="' + esc(av(g.key)) + '" alt=""><span class="gtext"><span class="gname">' + esc(g.display) + badge + '</span><span class="gsub">' + esc(sub) + '</span></span></span>' +
        '<span class="gv">' + g.videoWins + '</span><span class="gc">' + g.roundWins + '</span><span class="gc">' + pct(g.winRate) + '</span><span class="gc">' + one(g.avgPlace) + '</span>' +
        (tall ? '<span class="gv-p"><b>' + g.videoWins + '</b><span class="gv-lab">' + (g.videoWins === 1 ? 'video win*' : 'video wins*') + '</span></span>' : '') +
        (has ? CHEV : '<span class="wchev-pad"></span>') + '</div>';
      return row + (open ? guestPanel(g) : '');
    }).join('');
    var rest = gs.length - 1;
    var names = winners.map(function (g) { return g.display; });
    var foot = '';
    if (winners.length === 1) foot = ['*' + names[0] + ' is the only guest with a full video win', '*Only guest with a full video win'];
    else if (winners.length > 1) foot = ['*' + names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + ' have full video wins', '*Guests with a full video win'];
    var moreD = rest > 0 ? '<button type="button" class="g-more g-more-d" data-act="gmore">' + (state.gAll ? 'Show less' : 'Show ' + rest + ' more guests') + '</button>' : '';
    var moreP = rest > 0 ? '<button type="button" class="g-more-p" data-act="gmore">' + (state.gAll ? 'Show less ▴' : rest + ' more guests ▾') + '</button>' : '';
    return '<section aria-label="Guest scoreboard"><div class="gb-head"><h2>Guest scoreboard</h2><span class="note">Ranked apart from CORE</span>' + guestAllBtn() + '</div>' +
      '<div class="gb"><div class="g-head"><span>Rank</span><span>Guest</span><span>Video wins*</span><span>Round wins</span><span>Win rate</span><span>Avg place</span><span></span></div>' + rows + moreD +
      '<div class="g-foot"><span>' + (foot ? '<span class="g-foot-d">' + esc(foot[0]) + '</span><span class="g-foot-p">' + esc(foot[1]) + '</span>' : '') + '</span>' + moreP + '</div></div></section>';
  }
  function guestKeys() { var k = []; W.guests.forEach(function (g) { g.cards.forEach(function (c, i) { k.push(g.key + ':' + i); }); }); return k; }
  function guestAllBtn() {
    var keys = guestKeys(); if (!keys.length) return '';
    var all = keys.every(function (k) { return state.gRev[k]; });
    var any = keys.some(function (k) { return state.gRev[k]; });
    return revealCtl('g-all', any, all, state.ask === 'guests', 'Reveal all wins?', 'This shows every guest\'s wins.', 'g-yes');
  }
  function guestPanel(g) {
    var ri = 0;
    return '<div class="gpanel">' + g.cards.map(function (c, i) {
      var key = g.key + ':' + i, label = c.kind === 'video' ? 'Video win 1' : 'Round win ' + (++ri);
      if (c.kind === 'video') ri = ri; // video card does not use the round counter
      if (!state.gRev[key]) return '<button type="button" class="gcard hid" data-act="greveal" data-hold="1" data-key="' + esc(key) + '"><span class="hfill"></span><span class="gtxt"><b>' + label + '</b><span>Hidden</span></span><span class="wact"><span class="la-d">Reveal</span><span class="la-p">Hold to reveal</span></span></button>';
      var head = c.kind === 'video' ? 'Video win' : c.label;
      var href = c.kind === 'video' ? yt(c.id) : yt(c.id, c.t);
      return '<div class="gcard on">' + minus('ghide', key) + '<span class="gtxt"><b>' + esc(head) + '</b><span>' + esc(c.title) + ' · ' + esc(fmtDate(c.date)) + '</span></span><a class="wwatch" href="' + esc(href) + '" target="_blank" rel="noopener">Watch now!' + ytBadge() + '</a></div>';
    }).join('') + '</div>';
  }

  // ---------- latest competitions ----------
  // The newest video always shows in Latest competitions (its winner stays behind hold to reveal); only the leaderboard is held back.
  // Videos on the channel that are newer than the last one in the sheet: not tallied yet, so no winner and no scoreboard change until Ryan logs them.
  function pendingVideos() {
    if (!WFULL || !WFULL.lastLogged || !site || !site.core || !site.core.channel || !Array.isArray(site.core.channel.allVideos)) return [];
    var logged = {}; WFULL.loggedIds.forEach(function (id) { logged[id] = 1; });
    var ll = WFULL.lastLogged, vs = site.core.channel.allVideos, base = vs.filter(function (x) { return x.id === ll.id; })[0];
    var cutoff = base && Date.parse(base.published) ? Date.parse(base.published) : Date.parse(ll.date + 'T00:00:00Z') + DAY;
    return vs.filter(function (v) { return !logged[v.id] && Date.parse(v.published) > cutoff; })
      .sort(function (a, b) { return Date.parse(b.published) - Date.parse(a.published); });
  }
  var pendSig = '';
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function latestComps() {
    var base = WFULL ? WFULL.competitions : W.competitions;
    var pend = pendingVideos().map(function (v) {
      var d = new Date(v.published);
      return { n: 'p-' + v.id, id: v.id, title: v.title || 'New video', date: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()), pending: true };
    });
    return pend.concat(base);
  }
  function realComps() { return latestComps().filter(function (c) { return !c.pending; }); }
  function renderLatest() {
    var cs = latestComps(), pages = Math.ceil(cs.length / PER_PAGE);
    if (state.page >= pages) state.page = pages - 1;
    var from = state.page * PER_PAGE, list = cs.slice(from, from + PER_PAGE);
    var real = cs.filter(function (c) { return !c.pending; }), npend = cs.length - real.length;
    var anyWin = real.length > 0;
    var allShown = real.every(function (c) { return state.late[c.n]; });
    var head = '<div class="lt-head"><h2>Latest competitions <span class="h2-count">' + real.length + ' total' + (npend ? ' · ' + npend + ' awaiting' : '') + '</span></h2>' + (anyWin ? revealCtl('late-all', real.some(function (c) { return state.late[c.n]; }), allShown, state.ask === 'late', 'Reveal all winners?', 'This shows the winners of all ' + cs.length + ' competitions.', 'late-yes') : '') + '</div>';
    var cards = list.map(function (c) {
      var link = yt(c.id), win;
      if (c.pending) {
        win = '<div class="lwin-box"><span class="tbd">TBD · waiting confirmation</span></div>';
      } else if (!state.late[c.n]) {
        win = '<div class="lwin-box">' + slider('Hold to reveal winner', c.n, 'reveal') + '</div>';
      } else if (c.noWinner) {
        win = '<span class="nowin">No overall video winner</span><div class="lwin-box"><button type="button" class="rbtn solid" data-act="rounds" data-n="' + c.n + '">See round winners</button>' +
          (state.rounds === c.n ? roundsPop(c) : '') + '</div>';
      } else {
        win = '<div class="winpill">' + stack(c.winners) + '<span class="names">' + esc(winnerText(c.winners)) + '</span></div>';
      }
      return '<article class="lcard">' + (state.late[c.n] ? minus('lhide', null, c.n) : '') + '<div class="lbody"><a class="lthumb" href="' + link + '" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><img src="https://i.ytimg.com/vi/' + esc(c.id) + '/mqdefault.jpg" alt="" loading="lazy">' + durBadge(c.id) + '</a>' +
        '<div class="ltxt"><h3 class="ltitle">' + esc(c.title) + '</h3><div class="lmeta"><span class="d">' + esc(fmtDate(c.date)) + (vinfo(c.id) && vinfo(c.id).views != null ? ' · ' + esc(viewsText(vinfo(c.id).views)) : '') + '</span><a class="wwatch" href="' + link + '" target="_blank" rel="noopener">Watch now!' + ytBadge() + '</a></div></div></div>' +
        '<div class="lwin">' + win + '</div></article>';
    }).join('');
    var dots = '';
    for (var i = 0; i < pages; i++) dots += '<button type="button" class="pager-dot' + (i === state.page ? ' on' : '') + '" data-act="page" data-p="' + i + '" aria-label="Page ' + (i + 1) + '"' + (i === state.page ? ' aria-current="true"' : '') + '></button>';
    var last = Math.min(cs.length, from + PER_PAGE);
    var pager = '<nav class="pager" aria-label="More competitions"><span class="pager-count"><b>' + (from + 1) + '–' + last + '</b> out of ' + cs.length + ' competitions</span>' +
      '<span class="pager-dots">' + dots + '</span>' +
      '<span class="pager-btns"><button type="button" class="pager-btn prev" data-act="newer" aria-label="Newer competitions"' + (state.page === 0 ? ' disabled' : '') + '><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>' +
      '<button type="button" class="pager-btn" data-act="older" aria-label="Older competitions"' + (state.page >= pages - 1 ? ' disabled' : '') + '><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button></span></nav>';
    return '<section aria-label="Latest competitions">' + head + '<div class="lt-grid">' + cards + '</div>' + pager + '</section>';
  }
  function minus(act, key, n) {
    return '<button type="button" class="minus" data-act="' + act + '"' + (key ? ' data-key="' + esc(key) + '"' : '') + (n != null ? ' data-n="' + n + '"' : '') + ' aria-label="Hide this video" title="Hide"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8"/></svg></button>';
  }
  function slider(label, n, kind) {
    return '<button type="button" class="holdbtn" data-kind="' + kind + '" data-n="' + n + '" aria-label="' + esc(label) + '"><span class="liq"></span><span class="lab">' + label + '</span></button>';
  }
  function roundsPop(c) {
    var rows = c.rounds.map(function (r) {
      return '<div class="rp-row"><span class="rp-n">' + r.round + '</span><span class="rp-t">' + esc(r.title) + (r.side ? '<small>' + esc(r.side) + '</small>' : '') + '</span><span class="rp-who">' +
        (r.winners.length > 1 ? stack(r.winners) : '<span class="rp-name">' + esc(r.winners.map(dn).join('')) + '</span>' + stack(r.winners)) + '</span></div>';
    }).join('');
    return '<div class="rounds-pop" role="dialog" aria-label="Round winners"><div class="rp-head"><b>Round winners</b><button type="button" class="rp-x" data-act="rounds-x" aria-label="Close">×</button></div>' + rows + '</div>';
  }

  // ---------- bottom banner ----------
  function renderBanner() {
    var y = W.youtube, subs = site && site.core && site.core.channel && site.core.channel.subs;
    return '<section class="yt-banner" aria-label="CORE on YouTube"><div class="yt-top"><span class="yt-pfp"><img src="../assets/wiki/youtube-pfp.png" alt=""><i>' + PLAY + '</i></span>' +
      '<div class="yt-text"><b>See what CORE is up to now</b><span>New videos on CORE\'s YouTube</span></div></div>' +
      '<div class="yt-sub">' + (subs ? '<span class="yt-count">' + esc(subs) + '</span>' : '') +
      '<a class="btn-sub" href="' + esc(y.subscribeUrl) + '" target="_blank" rel="noopener"><span class="yt-w">' + PLAY + '</span>Subscribe now</a></div>' +
      '<a class="btn-latest" href="' + esc(y.channelUrl + '/videos') + '" target="_blank" rel="noopener">Watch the latest →</a></section>';
  }

  // ---------- newest video is held back for 24 hours ----------
  function updFlag(id) { try { return localStorage.getItem('core-wiki-upd-' + id) === '1'; } catch (e) { return false; } }
  function clearUpdFlag(id) { try { localStorage.removeItem('core-wiki-upd-' + id); } catch (e) {} }
  function setUpdFlag(id) { try { localStorage.setItem('core-wiki-upd-' + id, '1'); } catch (e) {} }
  function publishedMs(id, date) {
    var vs = site && site.core && site.core.channel && site.core.channel.allVideos, v = vs && vs.filter(function (x) { return x.id === id; })[0];
    var t = v && Date.parse(v.published);
    if (t) return t;
    return Date.parse(date + 'T00:00:00Z') + DAY;   // upload time unknown: hold up to 48 hours from midnight UTC of its date
  }
  function vinfo(id) {
    var vs = site && site.core && site.core.channel && site.core.channel.allVideos;
    return (vs && vs.filter(function (x) { return x.id === id; })[0]) || null;
  }
  function viewsText(n) {
    n = Number(n); if (!isFinite(n) || n < 0) return '';
    var s = n >= 1e9 ? (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B' : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K' : String(Math.round(n));
    return s + (n === 1 ? ' view' : ' views');
  }
  function durBadge(id) { var t = lenText(id); return t ? '<span class="wdur">' + esc(t) + '</span>' : ''; }
  function lenText(id) {
    var vs = site && site.core && site.core.channel && site.core.channel.allVideos, v = vs && vs.filter(function (x) { return x.id === id; })[0];
    var sec = v && Number(v.duration);
    if (!isFinite(sec) || sec < 1) return '';
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    return (h ? h + ':' + (m < 10 ? '0' : '') + m : m) + ':' + (s < 10 ? '0' : '') + s;
  }
  function isHeld() {
    if (!WFULL || !WPREV || !WPREV.heldBack || !WFULL.lastLogged) return false;
    var id = WFULL.lastLogged.id;
    if (WPREV.heldBack.id !== id || state.updated === id || updFlag(id)) return false;
    return Date.now() - publishedMs(id, WFULL.lastLogged.date) < DAY;
  }
  function pickData() {
    var next = isHeld() ? WPREV : WFULL;
    if (next === W) return false;
    W = next; return true;
  }
  function boardSnapshot() {
    var s = {};
    Array.prototype.forEach.call(root.querySelectorAll('.lb-row'), function (r) {
      var f = r.querySelector('.fill'), v = r.querySelector('.vw');
      s[r.dataset.key] = { top: r.getBoundingClientRect().top, vw: v ? +v.textContent : 0, w: f ? f.style.width : '0%' };
    });
    return s;
  }
  // Rows slide to their new places, the bars grow and the win counts tick up.
  function animateBoard(before) {
    var rows = Array.prototype.slice.call(root.querySelectorAll('.lb-row'));
    var calm = document.documentElement.hasAttribute('data-reduce-motion') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (calm) return;
    var moved = [];
    rows.forEach(function (r) {
      var o = before[r.dataset.key]; if (!o) return;
      var dy = o.top - r.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) {
        r.style.position = 'relative'; r.style.zIndex = dy > 0 ? 3 : 2;
        r.style.transition = 'none'; r.style.transform = 'translateY(' + dy + 'px)';
        moved.push([r, dy]);
      }
      var f = r.querySelector('.fill'), v = r.querySelector('.vw');
      if (f && o.w !== f.style.width) { var nw = f.style.width; f.style.transition = 'none'; f.style.width = o.w; moved.push([f, 0, nw]); }
      if (v && o.vw !== +v.textContent) {
        var to = +v.textContent, t0 = performance.now(), from = o.vw;
        v.textContent = from; v.classList.add('tick');
        (function step(t) { var k = Math.min(1, (t - t0 - 250) / 700); if (k < 0) k = 0; v.textContent = Math.round(from + (to - from) * k); if (k < 1) requestAnimationFrame(step); else v.classList.remove('tick'); })(t0);
      }
    });
    void root.offsetWidth;
    moved.forEach(function (m) {
      var el = m[0];
      if (m[2]) { el.style.transition = 'width .9s cubic-bezier(.22, 1, .36, 1) .15s'; el.style.width = m[2]; return; }
      el.style.transition = 'transform .9s cubic-bezier(.22, 1, .36, 1)'; el.style.transform = '';
      if (m[1] > 0) el.classList.add('rise');
      setTimeout(function () { el.style.position = ''; el.style.zIndex = ''; el.style.transition = ''; el.classList.remove('rise'); }, 1100);
    });
  }
  function kingKey() { var c = root.querySelector('.crown'); return c ? c.closest('.lb-row').dataset.key : null; }
  function crownIntro(oldKing) {
    var cr = root.querySelector('.crown'), nk = cr && cr.closest('.lb-row').dataset.key;
    var calm = document.documentElement.hasAttribute('data-reduce-motion') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (cr && nk !== oldKing && !calm) { cr.classList.add('wait'); setTimeout(function () { cr.classList.remove('wait'); cr.classList.add('drop'); }, 950); }
  }
  // Undo is only offered inside the 24-hour window; after that the updated board is simply the board.
  function canUndo() {
    if (!WFULL || !WPREV || !WPREV.heldBack || !WFULL.lastLogged) return false;
    var id = WFULL.lastLogged.id;
    if (WPREV.heldBack.id !== id || W !== WFULL) return false;
    if (!(state.updated === id || updFlag(id))) return false;
    return Date.now() - publishedMs(id, WFULL.lastLogged.date) < DAY;
  }
  function undoUpdate() {
    if (!canUndo()) return;
    var id = WFULL.lastLogged.id, before = boardSnapshot(), oldKing = kingKey();
    var calm1 = document.documentElement.hasAttribute('data-reduce-motion') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    var arrowRect = $('undo-btn').getBoundingClientRect();
    state.updated = null; clearUpdFlag(id);
    W = WPREV; state.page = 0; state.rounds = null; state.open = null; closeAsk();
    try { if (window.goatcounter && window.goatcounter.count && /^(arecoreboys\.live|hertzrp\.github\.io)$/.test(location.hostname)) window.goatcounter.count({ path: 'click-wiki-undo-update', title: 'Undo scoreboard update', event: true }); } catch (e) {}
    renderTitle();
    if (!calm1 && arrowRect.width && !$('upd-card').hidden) cardIntro($('upd-card'), arrowRect);
    render(); animateBoard(before); crownIntro(oldKing);
  }
  $('undo-btn').addEventListener('click', undoUpdate);
  // Undo: the card comes back out of the undo arrow, which glows blue while it does.
  function cardIntro(real, ar) {
    var h = real.offsetHeight, u = $('undo-btn');
    var clone = real.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll('[id]'), function (n) { n.removeAttribute('id'); });
    Array.prototype.forEach.call(clone.querySelectorAll('.ask'), function (n) { n.remove(); });
    clone.removeAttribute('id'); clone.hidden = false;
    var wrap = document.createElement('div'); wrap.className = 'upd-ghost'; wrap.style.height = '0px'; wrap.style.margin = '0'; wrap.appendChild(clone);
    real.parentNode.insertBefore(wrap, real); real.hidden = true;
    var c = clone.getBoundingClientRect();
    clone.style.transition = 'none'; clone.style.opacity = '0';
    clone.style.transform = 'translate(' + Math.round(ar.left + ar.width / 2 - (c.left + c.width / 2)) + 'px,' + Math.round(ar.top + ar.height / 2 - (c.top + c.height / 2)) + 'px) scale(.05)';
    u.hidden = false; u.classList.add('link');
    void wrap.offsetWidth;
    clone.style.transition = ''; clone.style.opacity = '1'; clone.style.transform = '';
    wrap.style.height = h + 'px'; wrap.style.margin = '';
    setTimeout(function () { wrap.remove(); real.hidden = false; u.classList.remove('link'); u.hidden = !canUndo(); }, 750);
  }
  function cardOutro(clone, ref) {
    Array.prototype.forEach.call(clone.querySelectorAll('[id]'), function (n) { n.removeAttribute('id'); });
    Array.prototype.forEach.call(clone.querySelectorAll('.ask'), function (n) { n.remove(); });
    clone.removeAttribute('id'); clone.hidden = false;
    var wrap = document.createElement('div'); wrap.className = 'upd-ghost'; wrap.appendChild(clone);
    ref.parentNode.insertBefore(wrap, ref);
    var h0 = wrap.offsetHeight, u = $('undo-btn');
    wrap.style.height = h0 + 'px';
    setTimeout(function () {
      wrap.classList.add('done');
      clone.querySelector('.upd-card-main').innerHTML = '<div class="upd-ok"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>Scoreboard updated</div>';
      var bw = clone.querySelector('.upd-wrap'); if (bw) bw.remove();
      wrap.style.height = 'auto'; var h1 = wrap.offsetHeight; wrap.style.height = h0 + 'px'; void wrap.offsetWidth; wrap.style.height = h1 + 'px';
    }, 30);
    setTimeout(function () {
      var a = u.getBoundingClientRect(), c = clone.getBoundingClientRect();
      if (a.width) clone.style.transform = 'translate(' + Math.round(a.left + a.width / 2 - (c.left + c.width / 2)) + 'px,' + Math.round(a.top + a.height / 2 - (c.top + c.height / 2)) + 'px) scale(.05)';
      clone.style.opacity = '0'; wrap.style.height = '0px'; wrap.style.margin = '0';
      u.classList.add('link');
    }, 1250);
    setTimeout(function () { wrap.remove(); }, 2000);
    setTimeout(function () { u.classList.remove('link'); }, 2600);
  }
  function updateNow() {
    if (!WFULL || W === WFULL) return;
    var id = WFULL.lastLogged.id, before = boardSnapshot();
    var cardEl = $('upd-card'), calm0 = document.documentElement.hasAttribute('data-reduce-motion') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    var ghost = !cardEl.hidden && !calm0 ? cardEl.cloneNode(true) : null;
    var oldKing = (root.querySelector('.crown') || {}).closest ? (root.querySelector('.crown').closest('.lb-row') || {}).dataset : null; oldKing = oldKing && oldKing.key;
    state.updated = id; setUpdFlag(id);
    W = WFULL; state.page = 0; state.rounds = null; state.open = null;
    try { if (window.goatcounter && window.goatcounter.count && /^(arecoreboys\.live|hertzrp\.github\.io)$/.test(location.hostname)) window.goatcounter.count({ path: 'click-wiki-update-scoreboard', title: 'Update scoreboard from last video', event: true }); } catch (e) {}
    renderTitle(); render();
    if (ghost && $('upd-card').hidden) cardOutro(ghost, $('upd-card'));
    animateBoard(before);
    crownIntro(oldKing);
  }
  function toggleUpdAsk(btn) {
    if (state.ask === 'upd') { closeAsk(); return; }
    state.ask = 'upd'; openAsk(btn);
  }
  ['upd-d', 'upd-p', 'upd-c'].forEach(function (id) { $(id).addEventListener('click', function () { var b = $(id); if (b.getAttribute('aria-disabled') === 'true') { b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake'); return; } toggleUpdAsk(b); }); });

  // ---------- render ----------
  function render() {
    if (!W) return;
    var keep = window.scrollY;
    root.innerHTML = renderMembers() + renderGuests() + renderLatest() + renderBanner();
    window.scrollTo(0, keep);
    bindSliders();
  }
  function renderTitle() {
    var t = W.totals;
    $('sub-d').textContent = 'The competition leaderboard · ' + t.competitions + ' competitions from ' + t.videos + ' videos · updated weekly';
    $('sub-p').textContent = t.competitions + ' competitions · ' + t.videos + ' videos';
    var n = 0;
    if (site && site.core && site.core.channel && Array.isArray(site.core.channel.allVideos) && W.lastLogged) {
      var logged = {}; W.loggedIds.forEach(function (id) { logged[id] = 1; });
      n = site.core.channel.allVideos.filter(function (v) { return !logged[v.id] && String(v.published || '').slice(0, 10) >= W.lastLogged.date; }).length;
    }
    $('undo-btn').hidden = !canUndo();
    var held = W === WPREV && !!WPREV;
    if (held && n < 1) n = 1;
    ['upd-d', 'upd-p', 'upd-c'].forEach(function (id) {
      var b = $(id); if (id !== 'upd-c') b.hidden = !held;
      if (held && WFULL && WFULL.lastLogged) {
        var ll = WFULL.lastLogged, lv = WFULL.competitions.filter(function (c) { return c.id === ll.id; })[0];
        b.dataset.askTitle = 'Have you watched the latest video?';
        b.dataset.askNote = 'Avoid spoilers';
        {
          var href = esc(yt(ll.id)), len = lenText(ll.id);
          b.dataset.askClass = 'ask-video';
          b.dataset.askText = '<span class="ask-vrow"><a class="ask-thumb" href="' + href + '" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><img src="https://i.ytimg.com/vi/' + esc(ll.id) + '/mqdefault.jpg" alt="">' + (len ? '<span class="ask-dur">' + esc(len) + '</span>' : '') + '</a></span>' +
            '<a class="ask-vtitle" href="' + href + '" target="_blank" rel="noopener">' + esc(lv ? lv.title : 'Watch the latest video') + '</a>';
        }
      }
    });
    var pend = pendingVideos(), heldVid = held && WFULL && WFULL.lastLogged ? WFULL.lastLogged : null;
    var items = [];
    pend.forEach(function (v) { items.push({ id: v.id, title: v.title || 'New video', st: 'TBD · waiting confirmation', tbd: true }); });
    if (heldVid) { var hv = WFULL.competitions.filter(function (c) { return c.id === heldVid.id; })[0]; items.push({ id: heldVid.id, title: hv ? hv.title : 'Latest video', st: 'Ready to update · avoid spoilers', tbd: false }); }
    var card = $('upd-card'); card.hidden = !items.length;
    if (items.length) {
      $('upd-card-head').textContent = 'Scoreboard is ' + plural(items.length, 'video', 'videos') + ' behind · avoid spoilers';
      $('upd-items').innerHTML = items.map(function (it) {
        var u = esc(yt(it.id));
        return '<div class="upd-item' + (it.tbd ? ' tbd' : '') + '"><a class="upd-card-th" href="' + u + '" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><img src="https://i.ytimg.com/vi/' + esc(it.id) + '/mqdefault.jpg" alt="" width="128" height="72">' + durBadge(it.id) + '</a>' +
          '<div class="upd-card-txt"><a class="upd-card-title" href="' + u + '" target="_blank" rel="noopener">' + esc(it.title) + '</a></div></div>';
      }).join('');
      var ub = $('upd-c'); ub.hidden = false;
      var locked = !heldVid;
      ub.classList.toggle('locked', locked); ub.setAttribute('aria-disabled', locked ? 'true' : 'false');
      ub.innerHTML = locked ? '<svg class="lk" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>Update locked' : 'Update scoreboard';
      ub.title = locked ? 'Waiting for the newest video to be confirmed and tallied' : '';
    }
    $('upd-c').hidden = !items.length;
    n = items.length;
    ['behind-d', 'behind-p'].forEach(function (id) {
      var el = $(id); el.hidden = n <= 0;
      el.textContent = n > 0 ? 'Scoreboard is ' + plural(n, 'video', 'videos') + ' behind' : '';
    });
  }

  // ---------- events ----------
  function act(el) {
    var a = el.dataset.act, key = el.dataset.key, n = +el.dataset.n;
    if (/-yes$/.test(a) && document.querySelector('.ask:not(.out)')) { var keepAsk = state.ask; closeAsk(function () { state.ask = keepAsk; act(el); }); return; }
    if (a === 'upd-yes') { updateNow(); return; }
    if (a === 'member') { state.open = state.open === key ? null : key; state.ask = null; if (!MANY || true) { /* reveals persist per card */ } }
    else if (a === 'notes') state.notes = !state.notes;
    else if (a === 'mreveal') setOne(state.shown, key + ':' + n);
    else if (a === 'mhide') delete state.shown[key + ':' + n];
    else if (a === 'ghide') delete state.gRev[key];
    else if (a === 'lhide') { delete state.late[n]; if (state.rounds === n) state.rounds = null; }
    else if (a === 'members-all') {
      var m = W.members.filter(function (x) { return x.key === key; })[0];
      if (el.dataset.mode === 'hide') m.wins.forEach(function (w) { delete state.shown[key + ':' + w.n]; });
      else { state.ask = 'members:' + key; return openAsk(el); }
    }
    else if (a === 'members-yes') { var mm = W.members.filter(function (x) { return 'members:' + x.key === state.ask; })[0]; mm.wins.forEach(function (w) { state.shown[mm.key + ':' + w.n] = true; }); state.ask = null; }
    else if (a === 'g-all') {
      if (el.dataset.mode === 'hide') guestKeys().forEach(function (k) { delete state.gRev[k]; }); else { state.ask = 'guests'; return openAsk(el); }
    }
    else if (a === 'g-yes') { guestKeys().forEach(function (k) { state.gRev[k] = true; }); state.ask = null; }
    else if (a === 'ask-no') { closeAsk(); return; }
    else if (a === 'guest') state.gOpen = state.gOpen === key ? null : key;
    else if (a === 'greveal') state.gRev[key] = true;
    else if (a === 'gmore') { state.gAll = !state.gAll; if (!state.gAll && state.gOpen && W.guests[0].key !== state.gOpen) state.gOpen = null; }
    else if (a === 'lreveal') { setOne(state.late, n); state.rounds = null; }
    else if (a === 'late-all') {
      var wins = realComps();
      if (el.dataset.mode === 'hide') { wins.forEach(function (c) { delete state.late[c.n]; }); state.rounds = null; } else { state.ask = 'late'; return openAsk(el); }
    }
    else if (a === 'late-yes') { realComps().forEach(function (c) { state.late[c.n] = true; }); state.ask = null; }
    else if (a === 'rounds') state.rounds = n;
    else if (a === 'rounds-x') state.rounds = null;
    else if (a === 'page') { state.page = +el.dataset.p; state.rounds = null; state.ask = null; }
    else if (a === 'newer') { state.page = Math.max(0, state.page - 1); state.rounds = null; state.ask = null; }
    else if (a === 'older') { state.page += 1; state.rounds = null; state.ask = null; }
    else return;
    render();
  }
  function openAsk(btn) {
    var wrap = btn.parentNode, old = wrap.querySelector('.ask');
    if (old) old.remove();
    var tmp = document.createElement('div');
    tmp.innerHTML = ask(btn.dataset.askTitle, btn.dataset.askText, btn.dataset.askYes, btn.dataset.askLabel);
    var el = tmp.firstChild;
    if (btn.dataset.askClass) el.classList.add(btn.dataset.askClass);
    if (btn.dataset.askNote) { var nb = el.querySelector('.ask-btns'), ns = document.createElement('span'); ns.className = 'ask-note'; ns.textContent = btn.dataset.askNote; nb.insertBefore(ns, nb.firstChild); }
    el.style.animation = 'none';
    wrap.appendChild(el);
    var b = btn.getBoundingClientRect(), q = el.getBoundingClientRect();
    el.style.transformOrigin = Math.round(b.left + b.width / 2 - q.left) + 'px ' + Math.round(b.bottom - q.top) + 'px';
    void el.offsetWidth;
    el.style.animation = '';
  }
  function closeAsk(then) {
    var el = document.querySelector('.ask');
    state.ask = null;
    if (!el) { if (then) then(); return; }
    el.classList.add('out');
    setTimeout(function () { el.remove(); if (then) then(); }, 150);
  }
  function pageList() { var f = state.page * PER_PAGE; return latestComps().slice(f, f + PER_PAGE); }
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (el && (root.contains(el) || el.closest('.upd-wrap'))) {
      if (el.disabled) return;
      if (el.dataset.act === 'member' && e.target.closest('a')) return;
      if (el.dataset.hold && e.detail !== 0) return;
      return act(el);
    }
    // click outside a popup closes it
    if (!e.target.closest('.ask, .rounds-pop, .upd-btn')) {
      if (state.ask) closeAsk();
      else if (state.rounds != null) { state.rounds = null; render(); }
    }
  });
  // Counts clicks on "See who's live" (back to the main site) as a GoatCounter event.
  $('back-btn').addEventListener('click', function () {
    if (!/(^|\.)arecoreboys\.live$|^hertzrp\.github\.io$/.test(location.hostname)) return;
    var gc = window.goatcounter;
    if (gc && typeof gc.count === 'function') gc.count({ path: 'click-wiki-back-to-main', title: 'Clicked See who\'s live on the wiki', event: true });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && (state.ask || state.rounds != null)) { if (state.ask) closeAsk(); else { state.rounds = null; render(); } return; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role="button"][data-act]')) { e.preventDefault(); act(e.target); }
  });

  // ---------- phone slider ----------
  var HOLD_MS = 700;
  function isPhone() { return window.matchMedia('(max-width: 720px)').matches; }
  (function bindHoldCards() {
    var cur = null;
    function stopCur(finish) {
      if (!cur) return; var c = cur; cur = null; c.holding = false;
      if (!c.raf) { c.last = performance.now(); c.raf = requestAnimationFrame(c.tick); }
    }
    document.addEventListener('pointerdown', function (e) {
      var el = e.target.closest && e.target.closest('[data-hold]');
      if (!el || !root.contains(el) || el.disabled) return;
      var fill = el.querySelector('.hfill'); if (!fill) return;
      e.preventDefault();
      var c = { p: 0, holding: true, raf: null, last: performance.now() };
      c.tick = function (t) {
        c.p += (c.holding ? 1 : -1.8) * (t - c.last) / HOLD_MS; c.last = t;
        if (c.p >= 1) { c.p = 1; fill.style.transform = 'translateX(0)'; try { if (navigator.vibrate) navigator.vibrate(12); } catch (x) {} if (cur === c) cur = null; act(el); return; }
        if (c.p <= 0) { c.p = 0; fill.style.transform = ''; c.raf = null; return; }
        fill.style.transform = 'translateX(calc(' + (c.p * 100 - 100) + '% - ' + ((1 - c.p) * 10) + 'px))'; c.raf = requestAnimationFrame(c.tick);
      };
      cur = c; c.raf = requestAnimationFrame(c.tick);
    });
    ['pointerup', 'pointercancel'].forEach(function (n) { document.addEventListener(n, function () { stopCur(); }); });
    document.addEventListener('contextmenu', function (e) { if (e.target.closest && e.target.closest('[data-hold]')) e.preventDefault(); });
  })();
  function bindSliders() {
    Array.prototype.forEach.call(root.querySelectorAll('.holdbtn'), function (btn) {
      var liq = btn.querySelector('.liq'), lab = btn.querySelector('.lab'), idle = lab.textContent;
      var p = 0, holding = false, raf = null, last = 0, fin = false;
      function paint() {
        liq.style.transform = 'translateY(calc(' + (100 - p * 100) + '% + ' + ((1 - p) * 12) + 'px))';
        btn.classList.toggle('full', p > 0.5);
      }
      function tick(t) {
        p += (holding ? 1 : -1.8) * (t - last) / HOLD_MS; last = t;
        if (p >= 1) { p = 1; paint(); done(); return; }
        if (p <= 0) { p = 0; paint(); raf = null; lab.textContent = idle; return; }
        paint(); raf = requestAnimationFrame(tick);
      }
      function begin() { if (fin) return; holding = true; lab.textContent = 'Keep holding...'; if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } }
      function end() { if (fin) return; holding = false; if (!raf && p > 0) { last = performance.now(); raf = requestAnimationFrame(tick); } else if (!raf) lab.textContent = idle; }
      function done() {
        fin = true; holding = false;
        try { if (navigator.vibrate) navigator.vibrate(12); } catch (x) {}
        setOne(state.late, +btn.dataset.n); state.rounds = null; render();
      }
      btn.addEventListener('pointerdown', function (e) { e.preventDefault(); begin(); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (n) { btn.addEventListener(n, end); });
      btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
      btn.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); begin(); } });
      btn.addEventListener('keyup', function (e) { if (e.key === 'Enter' || e.key === ' ') end(); });
      btn.addEventListener('blur', end);
    });
  }

  // ---------- header: theme, live count ----------
  function themeLabel() {
    var dark = document.documentElement.dataset.theme === 'dark', t = $('theme-toggle');
    t.setAttribute('aria-checked', String(dark)); t.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  }
  $('theme-toggle').addEventListener('click', function () {
    var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('core-theme', next); } catch (e) {}
    themeLabel();
  });
  themeLabel();

  function getJson(url) {
    return fetch(url + (url.indexOf('?') < 0 ? '?t=' + Date.now() : ''), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
  }
  function validData(j) { return j && Array.isArray(j.members) && j.core && Date.parse(j.generatedAt) ? j : null; }
  function newer(a, b) { if (!a) return b; if (!b) return a; return Date.parse(b.generatedAt) > Date.parse(a.generatedAt) ? b : a; }
  function liveCount(d, lj) {
    var n = 0;
    d.members.forEach(function (m) {
      var s = lj && lj.members && lj.members[m.id], pl = (s && s.platforms) || (m.live && m.live.platforms) || [];
      if (pl.some(function (p) { return p.status === 'live'; })) n++;
    });
    return n;
  }
  function loadHeader() {
    var liveUrl = DEFAULT_LIVE;
    return getJson('../data.json').catch(function () { return null; }).then(function (local) {
      local = validData(local);
      var u = local && local.site && local.site.liveUrl;
      if (typeof u === 'string' && /^https:\/\//.test(u)) liveUrl = u;
      var serverData = liveUrl.replace(/live\.json$/, 'data.json');
      return Promise.all([getJson(serverData).catch(function () { return null; }), getJson(liveUrl).catch(function () { return null; })]).then(function (r) {
        site = newer(local, validData(r[0]));
        if (site) {
          var lj = r[1] && Date.parse(r[1].generatedAt) && Date.now() - Date.parse(r[1].generatedAt) < 5 * 60 * 1000 ? r[1] : null;
          var n = liveCount(site, lj);
          $('live-count').hidden = n === 0; $('live-count-text').textContent = n ? n + ' LIVE NOW' : '';
        }
        if (WFULL) { var changed = pickData(), sg = pendingVideos().map(function (v) { return v.id; }).join(','); renderTitle(); if (changed || sg !== pendSig) { pendSig = sg; render(); } }
      });
    });
  }

  // Load every avatar and badge up front (hidden guests included) so rows open instantly.
  var kept = [];
  function preload() {
    var urls = ['../assets/wiki/sidemen-badge.png', '../assets/wiki/youtube-pfp.png', '../' + (W.unknownAvatar || 'assets/wiki/unknown.svg')];
    Object.keys(W.people || {}).forEach(function (k) { if (W.people[k].avatar) urls.push('../' + W.people[k].avatar); });
    urls.forEach(function (u) { var i = new Image(); i.decoding = 'async'; i.src = u; kept.push(i); });
    // Video thumbnails (next pages, revealed cards) are fetched once the page is idle.
    var later = function () {
      var ids = {}; latestComps().forEach(function (c) { ids[c.id] = 1; }); W.members.forEach(function (m) { m.wins.forEach(function (w) { ids[w.id] = 1; }); });
      Object.keys(ids).forEach(function (id) { var i = new Image(); i.src = 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg'; kept.push(i); });
    };
    if (window.requestIdleCallback) requestIdleCallback(later, { timeout: 3000 }); else setTimeout(later, 1500);
  }

  // ---------- start ----------
  var firstHeader = loadHeader().catch(function () { return null; });
  Promise.all([getJson('../wiki-data.json'), getJson('../wiki-data-prev.json').catch(function () { return null; })]).then(function (r) {
    WFULL = r[0]; WPREV = r[1];
    // Wait (briefly) for the channel data, so the newest video's upload time is known before anything is drawn.
    return Promise.race([firstHeader, new Promise(function (res) { setTimeout(res, 4000); })]);
  }).then(function () {
    pickData(); if (!W) W = WFULL;
    state.open = null; preload();
    renderTitle(); render();
  }).catch(function () {
    root.innerHTML = '<p class="notice">Could not load the scoreboard. Please try again in a minute.</p>';
  });
  // "See who's live" rides in a sticky rail, so the browser itself pins it at the top of the screen (no scripted hop).
  // The red note is wiped like chalk as the title row leaves and rewritten when it comes back.
  (function () {
    var rail = $('back-rail'), ghost = document.querySelector('.back-ghost'), btn = $('back-btn');
    if (!rail || !ghost || !btn) return;
    var notes = [document.querySelector('.back-callout'), document.querySelector('.back-note-p')];
    var erased = false, tick = false, pinTop = 12;
    function layout() {
      var keep = rail.style.position; rail.style.position = 'static';
      var y = ghost.getBoundingClientRect().top - rail.getBoundingClientRect().top;
      rail.style.position = keep;
      rail.style.setProperty('--rail-y', Math.round(y * 10) / 10 + 'px');
      rail.style.setProperty('--rail-top', Math.round((pinTop - y) * 10) / 10 + 'px');
    }
    function chalk(erase) {
      notes.forEach(function (n) {
        if (!n) return;
        n.classList.remove('chalk-erase', 'chalk-write'); void n.offsetWidth;
        n.classList.add(erase ? 'chalk-erase' : 'chalk-write');
      });
    }
    function check() {
      tick = false;
      var top = ghost.getBoundingClientRect().top;
      rail.classList.toggle('pinned', top < pinTop - 0.5);
      var want = top < 96;
      if (want !== erased) { erased = want; chalk(erased); }
    }
    function onScroll() { if (!tick) { tick = true; requestAnimationFrame(check); } }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', function () { layout(); check(); });
    if (window.ResizeObserver) new ResizeObserver(function () { layout(); check(); }).observe(document.querySelector('.w-title'));
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { layout(); check(); });
    layout(); check();
  })();
  setInterval(loadHeader, 60 * 1000);
})();

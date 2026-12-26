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
  var SR = { on: false, busy: false };   // Season Reset (off unless wiki-data.json says seasonReset.enabled)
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
  function emptySeason() {
    var base = W.members.slice().sort(function (a, b) { return a.display.localeCompare(b.display); });   // a fresh season starts alphabetical: nobody is ahead
    return base.map(function (m, i) { return { key: m.key, name: m.name, display: m.display, rank: i + 1, videoWins: 0, roundWins: 0, roundsPlayed: 0, winRate: null, avgPlace: null, wins: [] }; });
  }
  function seasonMembersOf(year) {
    if (!SR.on) return W.members;
    var ms = W.seasons && W.seasons[year];
    return (!ms || (year === SR.cur && !ms.some(function (m) { return m.roundsPlayed > 0; }))) ? emptySeason() : ms;   // a season nobody has played yet opens in last season's order
  }
  function curMembers() { return seasonMembersOf(SR.view); }
  function seasonLive(ms) { return !SR.on || ms.some(function (m) { return m.roundsPlayed > 0; }); }
  function avgText(m) { return m.roundsPlayed ? one(m.avgPlace) : (SR.on ? '0' : one(m.avgPlace)); }
  function subText(m) { return plural(m.roundWins, 'round win', 'round wins') + ' · ' + pct(m.winRate) + ' · avg ' + avgText(m); }
  function capHtml(view) {
    if (view === SR.cur) return 'Showing <b>' + view + '</b> · tap the pill to see ' + SR.past;
    var ch = SR.cfg && SR.cfg.champion, m = ch && W.members.filter(function (x) { return x.key === ch; })[0];
    return 'Showing <b>' + view + '</b> · ' + (m ? 'we will reset stats for ' + SR.cur + ' and ' + esc(m.display) + ' will keep his crown for ' + view + '.' : 'tap the pill to go back');
  }
  function seasonBar() {
    if (!SR.on) return '';
    var cur = SR.view === SR.cur;
    return '<div class="season-bar"><button type="button" class="season-pill ' + (cur ? 'full' : 'empty') + '" id="season-pill" data-act="season" aria-pressed="' + (!cur) + '" aria-label="' + (cur ? 'Show the ' + SR.past + ' scoreboard' : 'Back to the ' + SR.cur + ' scoreboard') + '" style="--lv:' + (cur ? 1 : 0) + '"><span class="sp-fill"></span><span class="sp-t">' + SR.past + '</span></button>' +
      '<span class="season-cap">' + capHtml(SR.view) + '</span></div>';
  }
  function renderMembers() {
    var ms = curMembers(), lead = ms[0].videoWins || 1, live = seasonLive(ms);
    var rows = ms.map(function (m) {
      var top = m.rank <= 3 && live, open = state.open === m.key;
      var rank = '<span class="rank' + (top ? ' medal medal-' + m.rank + ' sheen' : '') + '">' + m.rank + '</span>';
      var ring = top ? ' ring-' + m.rank : '';
      var width = Math.max(0, Math.min(100, m.videoWins / lead * 100));
      var fill = '<span class="fill' + (top ? ' fill-' + m.rank : '') + '" style="width:' + width.toFixed(1) + '%"></span>';
      var sub = subText(m);
      var row = '<div class="lb-row' + (open ? ' open' : '') + '" role="button" tabindex="0" data-act="member" data-key="' + esc(m.key) + '" aria-expanded="' + open + '">' +
        rank +
        '<span class="who">' + (m.rank === 1 && !SR.on ? '<svg class="crown" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" fill="#F5B301" stroke="#B8860B" stroke-width="1.2" stroke-linejoin="round"/><circle cx="3" cy="8" r="1.6" fill="#F5B301" stroke="#B8860B"/><circle cx="12" cy="5" r="1.6" fill="#F5B301" stroke="#B8860B"/><circle cx="21" cy="8" r="1.6" fill="#F5B301" stroke="#B8860B"/></svg>' : '') + '<img class="av' + ring + '" width="48" height="48" decoding="async" src="' + esc(av(m.key)) + '" alt=""><span class="who-text"><span class="nm">' + esc(m.display) + '</span><span class="sub">' + esc(sub) + '</span></span></span>' +
        '<span class="barwrap"><span class="bar">' + fill + '</span><span class="vw">' + m.videoWins + '</span></span>' +
        '<span class="c">' + m.roundWins + '</span><span class="c">' + pct(m.winRate) + '</span><span class="c">' + avgText(m) + '</span>' +
        CHEV + '</div>';
      return row + (open ? memberPanel(m) : '');
    }).join('');
    var lead0 = ms[0];
    return seasonBar() + '<section class="lb" aria-label="Leaderboard">' +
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
  function latestComps(withDivider) {
    var base = WFULL ? WFULL.competitions : W.competitions;   // every competition, whichever season is showing
    var pend = pendingVideos().map(function (v) {
      var d = new Date(v.published);
      return { n: 'p-' + v.id, id: v.id, title: v.title || 'New video', date: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()), pending: true };
    });
    var all = pend.concat(base);
    var hasNew = SR.on && all.some(function (c) { return !c.pending && String(c.date || '').slice(0, 4) >= SR.cur; });   // only once the new season has a competition video
    if (withDivider && hasNew) {   // one tile marks where the new season's videos end and the old season's begin
      var at = all.length;
      for (var i = 0; i < all.length; i++) if (String(all[i].date || '').slice(0, 4) < SR.cur) { at = i; break; }
      all = all.slice(0, at).concat([{ n: 'season-div', divider: true }], all.slice(at));
    }
    return all;
  }
  function realComps() { return latestComps().filter(function (c) { return !c.pending; }); }
  function renderLatest() {
    var cs = latestComps(true), pages = Math.ceil(cs.length / PER_PAGE);
    if (!cs.length) return '<section aria-label="Latest competitions"><div class="lt-head"><h2>Latest competitions <span class="h2-count">0 total</span></h2></div><p class="season-empty">No ' + SR.view + ' competitions yet. The first one shows up here.</p></section>';
    if (state.page >= pages) state.page = pages - 1;
    var from = state.page * PER_PAGE, list = cs.slice(from, from + PER_PAGE);
    var items = cs.filter(function (c) { return !c.divider; }), real = items.filter(function (c) { return !c.pending; }), npend = items.length - real.length;
    var anyWin = real.length > 0;
    var allShown = real.every(function (c) { return state.late[c.n]; });
    var head = '<div class="lt-head"><h2>Latest competitions <span class="h2-count">' + real.length + ' total' + (npend ? ' · ' + npend + ' awaiting' : '') + '</span></h2>' + (anyWin ? revealCtl('late-all', real.some(function (c) { return state.late[c.n]; }), allShown, state.ask === 'late', 'Reveal all winners?', 'This shows the winners of all ' + items.length + ' competitions.', 'late-yes') : '') + '</div>';
    var cards = list.map(function (c) {
      if (c.divider) {
        var arrH = function (d) { return '<svg class="ar-h" viewBox="0 0 24 24" aria-hidden="true"><path d="' + (d < 0 ? 'M14.5 6.5L9 12l5.5 5.5' : 'M9.5 6.5L15 12l-5.5 5.5') + '"/></svg>'; };
        var arrV = function (d) { return '<svg class="ar-v" viewBox="0 0 24 24" aria-hidden="true"><path d="' + (d < 0 ? 'M6.5 14.5L12 9l5.5 5.5' : 'M6.5 9.5L12 15l5.5-5.5') + '"/></svg>'; };
        return '<article class="lcard ldiv" aria-label="' + SR.cur + ' videos come before this marker, ' + SR.past + ' videos after">' +
          '<div class="ldv n"><span class="ldv-b">' + arrH(-1) + arrV(-1) + '</span><span class="ldv-t"><b>' + SR.cur + '</b><small>Newer videos</small></span></div>' +
          '<span class="ldv-sep" aria-hidden="true"></span>' +
          '<div class="ldv o"><span class="ldv-b">' + arrH(1) + arrV(1) + '</span><span class="ldv-t"><b>' + SR.past + '</b><small>Older videos</small></span></div></article>';
      }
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
    var before = cs.slice(0, from).filter(function (c) { return !c.divider; }).length, inPage = list.filter(function (c) { return !c.divider; }).length;
    var pager = '<nav class="pager" aria-label="More competitions"><span class="pager-count"><b>' + (before + 1) + '–' + (before + inPage) + '</b> out of ' + items.length + ' competitions</span>' +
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
    if (!WFULL || !WPREV || !WPREV.heldBack || !heldRef()) return false;
    var id = heldRef().id;
    if (WPREV.heldBack.id !== id || state.updated === id || updFlag(id)) return false;
    return Date.now() - publishedMs(id, heldRef().date) < DAY;
  }
  // The video the 24-hour hold applies to: the newest competition (a non-competition upload is never held).
  function heldRef() { return WFULL && (WFULL.lastCompetition || WFULL.lastLogged); }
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
      var lag = SR.on ? 1100 : 0;   // Season Reset: the numbers tick up first, then the rows slide
      setTimeout(function () {
        el.style.transition = 'transform .9s cubic-bezier(.22, 1, .36, 1)'; el.style.transform = '';
        if (m[1] > 0) el.classList.add('rise');
      }, lag);
      setTimeout(function () { el.style.position = ''; el.style.zIndex = ''; el.style.transition = ''; el.classList.remove('rise'); }, 1100 + lag);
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
    if (!WFULL || !WPREV || !WPREV.heldBack || !heldRef()) return false;
    var id = heldRef().id;
    if (WPREV.heldBack.id !== id || W !== WFULL) return false;
    if (!(state.updated === id || updFlag(id))) return false;
    return Date.now() - publishedMs(id, heldRef().date) < DAY;
  }
  function undoUpdate() {
    if (!canUndo()) return;
    var id = heldRef().id, before = boardSnapshot(), oldKing = kingKey();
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
    var id = heldRef().id, before = boardSnapshot();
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
    if (!W || SR.busy) return;
    var keep = window.scrollY;
    root.innerHTML = renderMembers() + renderGuests() + renderLatest() + renderBanner();
    window.scrollTo(0, keep);
    bindSliders();
    srPlace();
  }
  function renderTitle() {
    var t = W.totals;
    if (SR.on) t = (W.seasonTotals && W.seasonTotals[SR.view]) || { competitions: 0, videos: 0 };
    $('sub-d').textContent = 'The competition leaderboard · ' + t.competitions + ' competitions from ' + t.videos + ' videos · updated weekly';
    $('sub-p').textContent = t.competitions + ' competitions · ' + t.videos + ' videos';
    var n = 0;
    if (site && site.core && site.core.channel && Array.isArray(site.core.channel.allVideos) && W.lastLogged) {
      var logged = {}; W.loggedIds.forEach(function (id) { logged[id] = 1; });
      n = site.core.channel.allVideos.filter(function (v) { return !logged[v.id] && String(v.published || '').slice(0, 10) >= W.lastLogged.date; }).length;
    }
    var in27 = SR.on && SR.view === SR.cur;   // the held video belongs to the finished season, so its notice only shows on that season's board
    $('undo-btn').hidden = in27 || !canUndo();
    var held = W === WPREV && !!WPREV && !in27;
    if (held && n < 1) n = 1;
    ['upd-d', 'upd-p', 'upd-c'].forEach(function (id) {
      var b = $(id); if (id !== 'upd-c') b.hidden = !held;
      if (held && WFULL && heldRef()) {
        var ll = heldRef(), lv = WFULL.competitions.filter(function (c) { return c.id === ll.id; })[0];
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
    var pend = in27 ? [] : pendingVideos(), heldVid = held && WFULL && heldRef() ? heldRef() : null;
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
    if (a === 'season') { srSwitch(SR.view === SR.cur ? SR.past : SR.cur); return; }
    if (a === 'member') { state.open = state.open === key ? null : key; state.ask = null; if (!MANY || true) { /* reveals persist per card */ } }
    else if (a === 'notes') state.notes = !state.notes;
    else if (a === 'mreveal') setOne(state.shown, key + ':' + n);
    else if (a === 'mhide') delete state.shown[key + ':' + n];
    else if (a === 'ghide') delete state.gRev[key];
    else if (a === 'lhide') { delete state.late[n]; if (state.rounds === n) state.rounds = null; }
    else if (a === 'members-all') {
      var m = curMembers().filter(function (x) { return x.key === key; })[0];
      if (el.dataset.mode === 'hide') m.wins.forEach(function (w) { delete state.shown[key + ':' + w.n]; });
      else { state.ask = 'members:' + key; return openAsk(el); }
    }
    else if (a === 'members-yes') { var mm = curMembers().filter(function (x) { return 'members:' + x.key === state.ask; })[0]; mm.wins.forEach(function (w) { state.shown[mm.key + ':' + w.n] = true; }); state.ask = null; }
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
  function pageList() { var f = state.page * PER_PAGE; return latestComps(true).slice(f, f + PER_PAGE).filter(function (c) { return !c.divider; }); }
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

  // ---------- Season Reset ----------
  // Hidden until wiki-data.json has seasonReset.enabled = true. The 2026 pill spills its liquid into the numbers and swaps
  // the board between seasons; the champion's crown flies between their head on the banner and their row.
  var srRb = null, srBub = null, srRt = [], crA = null, crB = null, crL = null, srCrown = null, srTip = null, srCv = null, srCtx = null, srP = [], srRaf = 0, srSlow = 2, srCslow = 3, srDpr = 1;
  var SR_GOLD = ['#FFD24A', '#F5B301', '#FFE08A', '#E09A00', '#FFC933'];
  function srCalm() { return document.documentElement.hasAttribute('data-reduce-motion') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function srChampion() { if (SR.cfg && SR.cfg.champion) return SR.cfg.champion; var a = W && W.seasons && W.seasons[SR.past]; return a && a.length ? a[0].key : null; }
  function srInit() {
    var cfg = WFULL && WFULL.seasonReset;
    if (!cfg || !cfg.enabled || !WFULL.seasons || SR.on) return;
    var cur = String(cfg.current), years = Object.keys(WFULL.seasons).filter(function (y) { return y < cur; }).sort();
    if (!years.length) return;                       // no finished season to look back on yet
    SR.on = true; SR.champ = null; SR.cfg = cfg; SR.cur = cur; SR.past = years[years.length - 1]; SR.view = (cfg.defaultView === 'past') ? SR.past : cur;
    if (cfg.defaultView === 'past') { try { var sv = localStorage.getItem('core-wiki-season'); if (sv === cur || sv === SR.past) SR.view = sv; } catch (e) {} }   // bridge period only: reopen on whichever season they last chose
    SR.crownAt = SR.view === cur ? 'head' : 'row';
    document.body.classList.add('sr-on');
    var yy = '\u2019' + SR.past.slice(2);
    srCrown = document.createElement('div'); srCrown.className = 'sr-crown'; srCrown.setAttribute('role', 'img');
    srCrown.innerHTML =
      '<svg class="cr-a" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" fill="#F5B301" stroke="#B8860B" stroke-width="1.2" stroke-linejoin="round"/><circle cx="3" cy="8" r="1.6" fill="#F5B301" stroke="#B8860B"/><circle cx="12" cy="5" r="1.6" fill="#F5B301" stroke="#B8860B"/><circle cx="21" cy="8" r="1.6" fill="#F5B301" stroke="#B8860B"/></svg>' +
      '<svg class="cr-b" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20L3 7L8.5 12L12 3L15.5 12L21 7L20 20Z" fill="#FFD84D"/><path d="M12 3L15.5 12L21 7L20 20H12Z" fill="#D9980A"/><path d="M12 3L8.5 12L12 20Z" fill="#F0B820"/><path d="M4 20L3 7L8.5 12L12 3L15.5 12L21 7L20 20Z" fill="none" stroke="#8A6000" stroke-width=".6" stroke-linejoin="round"/><path d="M8.5 12L12 20L15.5 12" fill="none" stroke="#8A6000" stroke-width=".4"/><rect x="4" y="15.2" width="16" height="4.8" fill="#2E1D00"/><text x="12" y="19.2" font-size="4.6" font-weight="900" fill="#FFE9A0" text-anchor="middle" font-family="Space Grotesk,Inter,system-ui,sans-serif">' + yy + '</text></svg>' +
      '<i class="cr-laser"></i>';
    SR.form = 'a'; crA = srCrown.querySelector('.cr-a'); crB = srCrown.querySelector('.cr-b'); crL = srCrown.querySelector('.cr-laser'); srSetForm('a');
    srTip = document.createElement('div'); srTip.className = 'sr-tip'; srTip.setAttribute('role', 'tooltip'); srTip.textContent = SR.past + ' CORE Challenge Champion';
    srCv = document.createElement('canvas'); srCv.className = 'sr-fx'; srCv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(srCrown); document.body.appendChild(srTip); document.body.appendChild(srCv);
    if (cfg.react) {
      var ban = document.querySelector('.banner');
      srRb = document.createElement('div'); srRb.className = 'sr-rb'; srRb.setAttribute('aria-hidden', 'true'); srRb.style.backgroundImage = 'url(../assets/banner-react.jpg)'; if (ban) ban.appendChild(srRb);
      srBub = document.createElement('div'); srBub.className = 'sr-bub'; srBub.setAttribute('aria-hidden', 'true');
      var cl = '<circle cx="15" cy="26" r="11"/><circle cx="29" cy="17" r="13"/><circle cx="46" cy="21" r="12"/><circle cx="33" cy="29" r="11"/>';
      srBub.innerHTML = '<svg viewBox="0 0 62 42"><g fill="#1B1B1F" stroke="#1B1B1F" stroke-width="5" stroke-linejoin="round">' + cl + '</g><g fill="#fff">' + cl + '</g><text x="31" y="29" text-anchor="middle" font-size="12" font-weight="700" fill="#1B1B1F" font-family="Space Grotesk,system-ui,sans-serif">' + (cfg.react.ronSays || 'sigh') + '</text></svg>';
      document.body.appendChild(srBub);
    }
    srCtx = srCv.getContext('2d'); srSize();
    srCrown.addEventListener('mouseenter', function () { srShowTip(true); });
    srCrown.addEventListener('mouseleave', function () { srShowTip(false); });
    srCrown.addEventListener('click', function (e) { e.stopPropagation(); srShowTip(!srTip.classList.contains('on')); });
    document.addEventListener('click', function () { if (srTip) srTip.classList.remove('on'); });
    window.addEventListener('resize', function () { srSize(); srPlace(); });
    if (window.ResizeObserver) new ResizeObserver(function () { if (!SR.busy) srPlace(); }).observe(document.body);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(srPlace);
    srCrown.setAttribute('aria-label', SR.past + ' CORE Challenge Champion');
  }
  function srSize() { if (!srCv) return; srDpr = Math.min(2, window.devicePixelRatio || 1); srCv.width = innerWidth * srDpr; srCv.height = innerHeight * srDpr; srCtx.setTransform(srDpr, 0, 0, srDpr, 0, 0); }
  // Where the crown rests, in page coordinates: on the champion's head in the banner, or on their avatar in the table.
  function srHome(where, who) {
    var cw = srCrown.offsetWidth || 34, sx = window.scrollX, sy = window.scrollY, champ = who || srChampion();
    if (where === 'row') {
      var img = champ && root.querySelector('.lb-row[data-key="' + champ + '"] .av'); if (!img) return null;
      var r = img.getBoundingClientRect(); return { x: r.left + sx - 8, y: r.top + sy - 14, rot: -18 };
    }
    var head = SR.cfg.heads && SR.cfg.heads[champ], ban = document.querySelector('.banner'); if (!head || !ban) return null;
    var b = ban.getBoundingClientRect(), iw = SR.cfg.banner[0], ih = SR.cfg.banner[1], k = Math.max(b.width / iw, b.height / ih);
    var py = parseFloat(getComputedStyle(ban).backgroundPositionY); if (isNaN(py)) py = 50;
    var ox = (b.width - iw * k) / 2, oy = (b.height - ih * k) * py / 100;
    var sp = SR.cfg.crown;   // hand-placed spot (banner-picture pixels): centre x, y, width and tilt
    if (sp && champ === SR.cfg.champion) return { x: b.left + sx + ox + sp.x * k - cw / 2, y: b.top + sy + oy + sp.y * k - cw / 2, rot: sp.rot || 0, s: sp.w * k / cw };
    return { x: b.left + sx + ox + head[0] * k - cw / 2, y: b.top + sy + oy + head[1] * k - cw * 0.62, rot: -8 };
  }
  function srPut(p, sc) { srCrown.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px) rotate(' + p.rot + 'deg) scale(' + ((sc || 1) * (p.s || 1)) + ')'; }
  function srPlace() {
    if (!SR.on || SR.busy || !srCrown) return;
    var champ = srChampion(), from = null;
    if (SR.champ && champ && champ !== SR.champ && SR.view === SR.cur && !srCalm()) from = srHome('head', SR.champ);   // someone new took the lead: the crown flies head to head
    SR.champ = champ || SR.champ;
    SR.crownAt = SR.view === SR.cur ? 'head' : 'row';
    srLayoutReact();
    if (!SR.flying && !SR.morphing) srSetForm(SR.crownAt === 'head' ? 'b' : 'a');
    var h = srHome(SR.crownAt); srCrown.style.visibility = h ? 'visible' : 'hidden';
    if (h && from && !SR.flying) { srPut(from); SR.flying = true; srFly('head', 700, from).then(function () { SR.flying = false; srPlace(); }); return; }
    if (h && !SR.flying) srPut(h);
    srCrown.classList.toggle('hoverable', SR.crownAt === 'head' && !!h);
    if (SR.crownAt !== 'head') srTip.classList.remove('on');
  }
  function srShowTip(on) {
    if (on && SR.crownAt === 'head' && !SR.busy) {
      var h = srHome('head'); if (!h) return; var tw = srTip.offsetWidth, cw = srCrown.offsetWidth || 34;
      var x = Math.max(window.scrollX + 6, Math.min(window.scrollX + document.documentElement.clientWidth - tw - 6, h.x + cw / 2 - tw / 2));
      srTip.style.left = x + 'px'; srTip.style.top = (h.y + cw * (1 + (h.s || 1)) / 2 + 12) + 'px'; srTip.style.setProperty('--ax', (h.x + cw / 2 - x) + 'px');
      srTip.classList.add('on');
    } else srTip.classList.remove('on');
  }
  function srEase(t) { return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  // Banner picture pixel -> page position.
  function srMap(px, py) {
    var ban = document.querySelector('.banner'); if (!ban) return null;
    var b = ban.getBoundingClientRect(), iw = SR.cfg.banner[0], ih = SR.cfg.banner[1], k = Math.max(b.width / iw, b.height / ih);
    var pyv = parseFloat(getComputedStyle(ban).backgroundPositionY); if (isNaN(pyv)) pyv = 50;
    var ox = (b.width - iw * k) / 2, oy = (b.height - ih * k) * pyv / 100;
    return { x: b.left + window.scrollX + ox + px * k, y: b.top + window.scrollY + oy + py * k, k: k };
  }
  function srLayoutReact() { /* the breath is placed when it starts, from the mouth spot in the config */ }
  function srReactOff() { srRt.forEach(clearTimeout); srRt = []; if (srRb) { srRb.classList.remove('on'); srBub.getAnimations().forEach(function (a) { a.cancel(); }); document.querySelectorAll('.sr-puff').forEach(function (e) { e.remove(); }); } }
  // Ron's sigh: little puffs of breath leave his mouth, then a cloud with "sigh" in it breathes out and drifts away.
  function srSigh() {
    var r = SR.cfg.react, m = srMap(r.ron.x, r.ron.y); if (!m) return;
    var k = m.k, dx = (r.drift ? r.drift.x : -16) * k, dy = (r.drift ? r.drift.y : 34) * k, w = 62 * Math.max(.75, Math.min(1.3, k * 1.45));
    for (var i = 0; i < 4; i++) (function (i) {
      var d = document.createElement('i'); d.className = 'sr-puff'; var sz = (5 + i * 1.6) * Math.max(.8, k * 1.3);
      d.style.cssText = 'left:' + m.x + 'px;top:' + m.y + 'px;width:' + sz + 'px;height:' + sz + 'px';
      document.body.appendChild(d);
      var an = d.animate([
        { transform: 'translate(-50%,-50%) scale(.2)', opacity: 0 },
        { transform: 'translate(calc(-50% + ' + dx * .15 + 'px),calc(-50% + ' + dy * .15 + 'px)) scale(1)', opacity: .95, offset: .25 },
        { transform: 'translate(calc(-50% + ' + dx * .6 + 'px),calc(-50% + ' + dy * .55 + 'px)) scale(1.5)', opacity: .6, offset: .7 },
        { transform: 'translate(calc(-50% + ' + dx * .8 + 'px),calc(-50% + ' + dy * .7 + 'px)) scale(1.9)', opacity: 0 }
      ], { duration: 1500, delay: i * 190, easing: 'ease-out', fill: 'both' });
      an.onfinish = function () { d.remove(); };
    })(i);
    srBub.style.left = m.x + 'px'; srBub.style.top = m.y + 'px'; srBub.style.width = w + 'px';
    srBub.animate([
      { transform: 'translate(-50%,-50%) scale(.15)', opacity: 0 },
      { transform: 'translate(calc(-50% + ' + dx * .2 + 'px),calc(-50% + ' + dy * .25 + 'px)) scale(.8)', opacity: 1, offset: .22 },
      { transform: 'translate(calc(-50% + ' + dx * .45 + 'px),calc(-50% + ' + dy * .5 + 'px)) scale(1.0)', opacity: 1, offset: .4 },
      { transform: 'translate(calc(-50% + ' + dx * .65 + 'px),calc(-50% + ' + dy * .68 + 'px)) scale(.92)', opacity: 1, offset: .58 },
      { transform: 'translate(calc(-50% + ' + dx * .85 + 'px),calc(-50% + ' + dy * .85 + 'px)) scale(1.04)', opacity: .9, offset: .8 },
      { transform: 'translate(calc(-50% + ' + dx + 'px),calc(-50% + ' + dy + 'px)) scale(1.1)', opacity: 0 }
    ], { duration: 3300, delay: 500, easing: 'ease-in-out', fill: 'both' });
  }
  // When the crown lands on the champion, the banner swaps to the reaction picture (Lacy crying, Ron tired, Adapt looking up at the crown), then goes back to normal.
  function srReact() {
    if (!srRb || srCalm()) return; srReactOff();
    srRb.classList.add('on');
    srRt.push(setTimeout(srSigh, 1700));
    srRt.push(setTimeout(function () { srRb.classList.remove('on'); }, 5800));
  }
  function srSetForm(f) {
    SR.form = f; crL.style.display = 'none';
    crA.style.clipPath = crB.style.clipPath = 'none'; crA.style.opacity = f === 'a' ? 1 : 0; crB.style.opacity = f === 'b' ? 1 : 0;
  }
  // The laser: a bright scan line sweeps down the crown, burning the old design into the new one.
  function srMorph(f) {
    if (SR.form === f || srCalm()) { srSetForm(f); return Promise.resolve(); }
    return new Promise(function (res) {
      var src = f === 'b' ? crA : crB, dst = f === 'b' ? crB : crA, t0 = performance.now(), dur = 1700, last = 0;
      SR.morphing = true; src.style.opacity = dst.style.opacity = 1; crL.style.display = 'block'; srCrown.classList.add('glow'); srShowTip(false);
      (function fr(now) {
        var t = Math.min(1, (now - t0) / dur), e = srEase(t), top = e * 100;
        dst.style.clipPath = 'inset(0 0 ' + (100 - top) + '% 0)'; src.style.clipPath = 'inset(' + top + '% 0 0 0)'; crL.style.top = top + '%';
        if (now - last > 55 && t < 1) { last = now; srSpark(top / 100); }
        if (t < 1) return requestAnimationFrame(fr);
        SR.morphing = false; srSetForm(f); srCrown.animate([{ filter: 'brightness(2.2)' }, { filter: 'brightness(1)' }], { duration: 420, easing: 'ease-out' });
        setTimeout(function () { srCrown.classList.remove('glow'); }, 450); res();
      })(t0);
    });
  }
  function srSpark(frac) {
    var r = srCrown.getBoundingClientRect(), d = document.createElement('i'); d.className = 'cr-spark';
    var x = r.left + window.scrollX + r.width * srRand(.05, .95), y = r.top + window.scrollY + r.height * frac;
    d.style.left = x + 'px'; d.style.top = y + 'px'; document.body.appendChild(d);
    var dx = srRand(-26, 26), dy = srRand(-6, 22);
    var an = d.animate([{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.2)', opacity: 0 }], { duration: srRand(420, 760), easing: 'ease-out' });
    an.onfinish = function () { d.remove(); };
  }
  function srFly(to, ms, fromPt) {
    if (to === 'row') { srReactOff(); return srMorph('a').then(function () { return srFly0(to, ms, fromPt); }); }
    return srFly0(to, ms, fromPt).then(function () { if (SR.form !== 'b') srReact(); return srMorph('b'); });
  }
  function srFly0(to, ms, fromPt) {
    return new Promise(function (res) {
      var a = fromPt || srHome(SR.crownAt), t0 = performance.now(), dur = ms * srCslow;
      if (!a || !srHome(to)) { SR.crownAt = to; return res(); }
      var lift = Math.max(90, Math.abs(srHome(to).y - a.y) * .35), turns = to === 'row' ? 360 : -360;
      srCrown.classList.add('glow'); srShowTip(false);
      (function f(now) {
        var t = Math.min(1, (now - t0) / dur), e = srEase(t), b = srHome(to) || a;
        srPut({ x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e - Math.sin(Math.PI * e) * lift, rot: a.rot + (b.rot - a.rot) * e + turns * e, s: (a.s || 1) + ((b.s || 1) - (a.s || 1)) * e }, 1 + Math.sin(Math.PI * e) * .55);
        if (t < 1) return requestAnimationFrame(f);
        SR.crownAt = to; srPut(b, 1);
        srCrown.animate([{ transform: srCrown.style.transform + ' scale(1.35)' }, { transform: srCrown.style.transform + ' scale(.92)' }, { transform: srCrown.style.transform }], { duration: 380, easing: 'ease-out' });
        setTimeout(function () { srCrown.classList.remove('glow'); }, 500); res();
      })(t0);
    });
  }
  // --- particles
  function srPt(c, p) { var r = c.getBoundingClientRect(); return { x: r.left + r.width * p.jx, y: r.top + r.height * p.jy }; }
  function srBez(a, c, b, t) { var u = 1 - t; return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y }; }
  function srRand(a, b) { return a + Math.random() * (b - a); }
  function srFrame(now) {
    srCtx.clearRect(0, 0, innerWidth, innerHeight); srCtx.shadowColor = 'rgba(245,179,1,.9)'; srCtx.shadowBlur = 9;
    var alive = 0;
    srP.forEach(function (p) {
      if (p.done) return; alive++;
      var t = now - p.t0; if (t < 0) return;
      if (!p.started) { p.started = true; p.start(); }
      var x, y, al = 1;
      if (t < p.tA) {
        var s = t / 1000;
        if (p.dir === 'out') { x = p.sx + p.vx * s; y = p.sy + p.vy * s + 520 * s * s; }
        else { var k = 1 - Math.pow(1 - t / p.tA, 2); x = p.sx + p.vx * p.tA / 2000 * k; y = p.sy + p.vy * p.tA / 2000 * k; }
        p.ax = x; p.ay = y;
      } else {
        var u = Math.min(1, (t - p.tA) / p.tB), e = u * u * (3 - 2 * u), tg = srPt(p.target(), p);
        var q = srBez({ x: p.ax, y: p.ay }, { x: (p.ax + tg.x) / 2 + p.bx, y: (p.ay + tg.y) / 2 + p.by }, tg, e); x = q.x; y = q.y;
        if (u >= 1) { p.done = true; p.end(); return; }
        al = u > .85 ? (1 - u) / .15 : 1;
      }
      srCtx.globalAlpha = al; srCtx.fillStyle = p.col; srCtx.beginPath(); srCtx.arc(x, y, p.r, 0, 6.2832); srCtx.fill();
    });
    srCtx.globalAlpha = 1; srP = srP.filter(function (p) { return !p.done; });
    if (alive) srRaf = requestAnimationFrame(srFrame); else { srRaf = 0; srCtx.clearRect(0, 0, innerWidth, innerHeight); }
  }
  function srKick() { if (!srRaf) srRaf = requestAnimationFrame(srFrame); }
  function srBeat(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }   // a real-time pause (not slowed like the particles)
  function srSleep(ms) { return new Promise(function (r) { setTimeout(r, ms * srSlow); }); }
  function srWaitP() { return new Promise(function (r) { (function chk() { if (srP.length) setTimeout(chk, 50); else r(); })(); }); }
  // --- the board, edited in place while the animation runs (one final render() makes it official)
  function srCells(row) {
    var list = [{ el: row.querySelector('.vw'), f: 'w' }];
    Array.prototype.forEach.call(row.querySelectorAll('.c'), function (c, i) { list.push({ el: c, f: ['r', 'p', 'a'][i] }); });
    var sub = row.querySelector('.sub'); list.push({ el: sub, f: 's' });
    return list.filter(function (c) { return c.el && getComputedStyle(c.el).display !== 'none'; });
  }
  function srSetCell(row, c, m, lead) {
    if (c.f === 'w') { c.el.textContent = m.videoWins; var fl = row.querySelector('.fill'); if (fl) fl.style.width = Math.max(0, Math.min(100, m.videoWins / lead * 100)).toFixed(1) + '%'; }
    else if (c.f === 'r') c.el.textContent = m.roundWins;
    else if (c.f === 'p') c.el.textContent = pct(m.winRate);
    else if (c.f === 'a') c.el.textContent = avgText(m);
    else c.el.textContent = subText(m);
  }
  function srSyncRanks(ms) {
    var live = seasonLive(ms);
    ms.forEach(function (m) {
      var row = root.querySelector('.lb-row[data-key="' + m.key + '"]'); if (!row) return;
      var top = m.rank <= 3 && live, rk = row.querySelector('.rank'), fl = row.querySelector('.fill'), av = row.querySelector('.av');
      rk.className = 'rank' + (top ? ' medal medal-' + m.rank + ' sheen' : ''); rk.textContent = m.rank;
      if (fl) fl.className = 'fill' + (top ? ' fill-' + m.rank : '');
      if (av) av.className = 'av' + (top ? ' ring-' + m.rank : '');
    });
  }
  // The rows reorder as a cascade: a beat after the numbers settle, each row that has to move lifts and glides to its place, top to bottom, one after another.
  function srReorder(ms, ms0) {
    return new Promise(function (res) {
      var lb = root.querySelector('.lb'), ref = lb && lb.querySelector('.lb-notes-wrap'); if (!lb || !ref) return res();
      var rows = {}; Array.prototype.forEach.call(lb.querySelectorAll('.lb-row'), function (r) { rows[r.dataset.key] = r; });
      var firsts = {}; Object.keys(rows).forEach(function (k) { firsts[k] = rows[k].getBoundingClientRect().top; });
      ms.forEach(function (m) { if (rows[m.key]) lb.insertBefore(rows[m.key], ref); });
      var dur = 1250, stag = 360, moved = [];
      ms.forEach(function (m) {
        var r = rows[m.key]; if (!r) return;
        var d = firsts[m.key] - r.getBoundingClientRect().top; if (!d) return;
        r.style.transition = 'none'; r.style.transform = 'translateY(' + d + 'px)'; r.style.position = 'relative'; moved.push(r);
      });
      if (!moved.length) { srSyncRanks(ms); return res(); }
      void lb.offsetWidth;
      moved.forEach(function (r, i) {
        var delay = i * stag;
        r.style.transition = 'transform ' + dur + 'ms cubic-bezier(.65,0,.35,1) ' + delay + 'ms, box-shadow ' + dur + 'ms ' + delay + 'ms';
        r.style.transform = '';
        setTimeout(function () { r.style.zIndex = 6; r.classList.add('sr-up'); }, delay);
        setTimeout(function () { r.classList.remove('sr-up'); r.style.zIndex = ''; }, delay + dur);
      });
      var total = dur + (moved.length - 1) * stag;
      setTimeout(function () { srSyncRanks(ms); }, total * .5);
      setTimeout(function () { moved.forEach(function (r) { r.style.transition = ''; r.style.transform = ''; r.style.position = ''; r.classList.remove('sr-up'); }); res(); }, total + 60);
    });
  }
  function srLevel(pill, v) { pill.style.setProperty('--lv', Math.max(0, Math.min(1, v))); pill.classList.toggle('full', v > .5); pill.classList.toggle('empty', v <= .02); }
  async function srSwitch(target) {
    if (!SR.on || SR.busy || SR.view === target) return;
    state.open = null; state.ask = null; state.rounds = null;
    if (srCalm()) { SR.view = target; srRemember(); renderTitle(); render(); return; }
    render();
    var pill = $('season-pill'), cap = root.querySelector('.season-cap'); if (!pill) { SR.view = target; renderTitle(); render(); return; }
    SR.busy = true; pill.disabled = true; srShowTip(false);
    try { localStorage.setItem('core-wiki-season', target); } catch (e) {}   // remembered the moment the pill is pressed, so a reload mid-animation still lands on the new season
    var toPast = target !== SR.cur, ms = seasonMembersOf(target), msFrom = seasonMembersOf(SR.view);
    var lead = ms[0].videoWins || 1, byKey = {}; ms.forEach(function (m) { byKey[m.key] = m; });
    var rowsEl = Array.prototype.slice.call(root.querySelectorAll('.lb-row')), cells = [];
    rowsEl.forEach(function (row) { srCells(row).forEach(function (c) { c.row = row; c.m = byKey[row.dataset.key]; c.arrived = 0; c.swapped = false; cells.push(c); }); });
    var PER = 9, total = cells.length * PER;
    cells.forEach(function (c) {
      c.el.classList.add('sr-cell'); var cl = document.createElement('span'); cl.className = 'sr-cloud'; c.el.appendChild(cl); c.cloud = cl;
    });
    cap.innerHTML = capHtml(target);
    pill.setAttribute('aria-pressed', String(toPast));
    function swap(c) { srSetCell(c.row, c, c.m, lead); }
    var crownDone, reorderDone = null;
    if (toPast) {
      pill.classList.add('pour'); await srSleep(200);
      var emitted = 0, finished = 0, crownSent = false, now0 = performance.now(), pr = pill.getBoundingClientRect();
      cells.forEach(function (c) {
        for (var n = 0; n < PER; n++) (function () {
          srP.push({ dir: 'out', t0: now0 + Math.random() * 700 * srSlow, jx: srRand(.2, .8), jy: srRand(.25, .75), target: function () { return c.el; },
            sx: pr.left + pr.width * srRand(.15, .85), sy: pr.top + pr.height * srRand(.5, .95),
            vx: Math.cos(srRand(-.4, .9)) * srRand(120, 330) * .8, vy: -Math.abs(Math.sin(srRand(-.4, .9))) * srRand(120, 330) * .7 - 40,
            tA: srRand(180, 300) * srSlow, tB: srRand(700, 1100) * srSlow, bx: srRand(-90, 90), by: srRand(-140, -30), r: srRand(1.8, 3.8), col: SR_GOLD[(Math.random() * 5) | 0],
            start: function () { emitted++; srLevel(pill, 1 - emitted / total); },
            end: function () {
              c.arrived++; var f = c.arrived / PER; finished++;
              if (!c.swapped) { c.cloud.style.opacity = Math.min(1, f * 1.15); c.cloud.style.transform = 'scale(' + (.7 + .5 * f) + ')'; }
              if (f >= .78 && !c.swapped) { c.swapped = true; swap(c); setTimeout(function () { c.cloud.classList.add('fade'); c.cloud.style.opacity = 0; c.cloud.style.transform = 'scale(1.5)'; }, 140 * srSlow); }
            } });
        })();
      });
      srKick(); await srSleep(650); pill.classList.remove('pour');
      await srWaitP();
      cells.forEach(function (c) { if (!c.swapped) { c.swapped = true; swap(c); c.cloud.classList.add('fade'); c.cloud.style.opacity = 0; } });   // every number has changed
      await srBeat(1000);                                                                                                                      // a beat to take it in, then the rows move
      reorderDone = srReorder(ms); crownDone = srFly('row', 1000);
      await Promise.all([reorderDone, crownDone]); await srSleep(450);
    } else {
      cells.forEach(function (c, i) { setTimeout(function () { c.cloud.style.opacity = 1; c.cloud.style.transform = 'scale(1.1)'; }, (i % 6) * 40 * srSlow + 20); });
      crownDone = srFly('head', 1000); await srSleep(420);
      cells.forEach(swap);
      var back = 0, left = 0, now1 = performance.now();
      cells.forEach(function (c) { c.left = PER;
        for (var n = 0; n < PER; n++) (function () {
          var r = c.el.getBoundingClientRect(), th = Math.random() * 6.2832, sp = srRand(160, 380);
          srP.push({ dir: 'in', t0: now1 + Math.random() * 650 * srSlow, jx: srRand(.15, .85), jy: srRand(.3, .8), target: function () { return pill; },
            sx: r.left + r.width * srRand(.3, .7), sy: r.top + r.height * srRand(.3, .7), vx: Math.cos(th) * sp, vy: Math.sin(th) * sp,
            tA: srRand(160, 260) * srSlow, tB: srRand(650, 1050) * srSlow, bx: srRand(-110, 110), by: srRand(-120, 40), r: srRand(1.8, 3.8), col: SR_GOLD[(Math.random() * 5) | 0],
            start: function () { c.left--; var f = c.left / PER; c.cloud.style.opacity = f; c.cloud.style.transform = 'scale(' + (.6 + .5 * f) + ')'; },
            end: function () { back++; srLevel(pill, back / total); } });
        })();
      });
      srKick(); await srWaitP(); await crownDone; srLevel(pill, 1);
      await srBeat(1000); await srReorder(ms);   // a second after the particles land, then the rows cascade
      pill.classList.add('pulse'); await srSleep(260); pill.classList.remove('pulse');
    }
    SR.view = target; SR.busy = false; SR.crownAt = toPast ? 'row' : 'head'; srRemember();
    renderTitle(); render();
  }

  function srRemember() { try { localStorage.setItem('core-wiki-season', SR.view); } catch (e) {} }

  // ---------- start ----------
  var firstHeader = loadHeader().catch(function () { return null; });
  Promise.all([getJson('../wiki-data.json'), getJson('../wiki-data-prev.json').catch(function () { return null; })]).then(function (r) {
    WFULL = r[0]; WPREV = r[1];
    // Wait (briefly) for the channel data, so the newest video's upload time is known before anything is drawn.
    return Promise.race([firstHeader, new Promise(function (res) { setTimeout(res, 4000); })]);
  }).then(function () {
    pickData(); if (!W) W = WFULL;
    srInit();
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
    var notes = [document.querySelector('.back-callout')]; // phone's in-button "Main site" stays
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

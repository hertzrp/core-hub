// Turns the CORE competition tracker (xlsx) into site/wiki-data.json for the CORE Boys Wiki page.
//   node wiki/build.mjs "path/to/CORE competition tracker.xlsx" [--out site/wiki-data.json] [--data site/data.json]
// Every number is recomputed from the raw tabs and then checked against the Standings tab.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readXlsx, table } from './xlsx.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCHEMA = 1;

const list = (s) => (s ? String(s).split(',').map((x) => x.trim()).filter(Boolean) : []);
const videoId = (url) => (/[?&]v=([\w-]{11})/.exec(url || '') || [])[1] || null;
const clockToSeconds = (s) => {
  const m = /(?:(\d+):)?(\d+):(\d+)/.exec(String(s || ''));
  return m ? (Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) : null;
};
const startSeconds = (link, text) => {
  const t = /[?&]t=(\d+)s?/.exec(link || '');
  return t ? Number(t[1]) : clockToSeconds(text) ?? 0;
};
const num = (v) => (typeof v === 'number' ? v : v == null || v === '' ? null : Number(v));
const dateOf = (v) => (v && typeof v === 'object' && v.date ? v.date : typeof v === 'string' ? v.slice(0, 10) : null);
const round4 = (x) => (x == null ? null : Math.round(x * 10000) / 10000);

export function buildWiki({ sheets, config, channelVideos = null, nowIso = new Date().toISOString(), excludeN = null, year = null }) {
  const report = { errors: [], warnings: [], notes: [] };
  const videos = table(sheets.Videos).map((r) => ({
    n: num(r['#']),
    title: String(r.Video || '').trim(),
    id: videoId(r._links.Video),
    competition: String(r['Competition?'] || '').trim().toLowerCase() === 'yes',
    winnerRaw: r['Video winner'] == null ? '' : String(r['Video winner']).trim(),
    date: dateOf(r.Uploaded),
    rounds: num(r.Rounds),
  }));
  const results = table(sheets.Results).map((r) => ({
    n: num(r['Video #']), round: num(r.Round), player: String(r.Player || '').trim(),
    role: String(r.Role || '').trim(), place: num(r.Place),
  }));
  const rounds = table(sheets.Rounds).map((r) => ({
    n: num(r['Video #']), round: num(r.Round), winner: list(r.Winner), game: String(r.Game || '').trim(),
    t: startSeconds(r._links['Round starts'], r['Round starts']),
  }));
  const matchups = table(sheets.Matchups).map((r) => ({
    n: num(r['Video #']), game: String(r.Game || '').trim(), match: num(r['Match #']), stage: String(r['Stage / format'] || '').trim(),
  }));
  const standingsTab = table(sheets.Standings).map((r) => ({
    player: String(r.Player || '').trim(), status: String(r.Status || '').trim(),
    played: num(r['Rounds played']), wins: num(r['Round wins']), rate: num(r['Win rate']), avg: num(r['Avg place']), videoWins: num(r['Video wins']),
  }));

  if (excludeN != null) {   // the same data without one video (used for the 24-hour hold-back copy)
    const keep = (r) => r.n !== excludeN;
    videos.splice(0, videos.length, ...videos.filter(keep));
    results.splice(0, results.length, ...results.filter(keep));
    rounds.splice(0, rounds.length, ...rounds.filter(keep));
    matchups.splice(0, matchups.length, ...matchups.filter(keep));
    standingsTab.length = 0;
  }
  if (year != null) {   // one season only: videos uploaded in that calendar year (used for the yearly stats)
    const keepN = new Set(videos.filter((v) => (v.date || '').slice(0, 4) === String(year)).map((v) => v.n));
    const keep = (r) => keepN.has(r.n);
    videos.splice(0, videos.length, ...videos.filter(keep));
    results.splice(0, results.length, ...results.filter(keep));
    rounds.splice(0, rounds.length, ...rounds.filter(keep));
    matchups.splice(0, matchups.length, ...matchups.filter(keep));
    standingsTab.length = 0;
  }

  // ---- sanity checks on the sheet itself
  const byN = new Map();
  for (const v of videos) {
    if (v.n == null || !v.title) { report.errors.push(`A Videos row has no number or title (${JSON.stringify(v.title)})`); continue; }
    if (byN.has(v.n)) report.errors.push(`Video #${v.n} appears twice on the Videos tab`);
    byN.set(v.n, v);
    if (!v.id) report.errors.push(`Video #${v.n} has no YouTube link on its title`);
    if (!v.date) report.errors.push(`Video #${v.n} has no Uploaded date`);
    if (v.competition && !v.winnerRaw) report.errors.push(`Video #${v.n} is marked a competition but "Video winner" is blank (use a name, Split or None)`);
  }
  for (const r of results) if (!byN.has(r.n)) report.errors.push(`Results has a row for video #${r.n}, which is not on the Videos tab`);

  // ---- people
  const memberNames = config.members.map((m) => m.name);
  const guestCfg = new Map(config.guestOrder.map((g, i) => [g.name, { ...g, order: i }]));
  const known = new Set([...memberNames, ...guestCfg.keys()]);
  const displayOf = (name) => guestCfg.get(name)?.display || name;
  const statusOf = (name) => (memberNames.includes(name) ? 'Member' : 'Guest');
  const people = {};
  for (const m of config.members) people[m.name] = { name: m.name, display: m.display || m.name, avatar: m.avatar, kind: 'member' };
  for (const g of config.guestOrder) people[g.name] = { name: g.name, display: g.display || g.name, avatar: g.avatar, kind: 'guest', tags: g.tags || [] };
  const unknownPeople = new Set();
  const ensurePerson = (name) => {
    if (!people[name]) { people[name] = { name, display: name, avatar: config.unknownAvatar, kind: 'guest', unknown: true, tags: [] }; unknownPeople.add(name); }
  };

  // ---- standings, recomputed from Results
  const stat = {};
  const touch = (p) => (stat[p] ||= { played: 0, wins: 0, places: [] });
  for (const r of results) {
    ensurePerson(r.player);
    const s = touch(r.player);
    if (r.role !== 'Seeker') s.played++;
    if (r.place === 1) s.wins++;
    if (r.place != null) s.places.push(r.place);
  }
  const vwin = {};
  const videoWinners = new Map();
  for (const v of videos) {
    const raw = v.winnerRaw;
    let w = [];
    if (v.competition && raw && !/^(split|none)$/i.test(raw)) w = list(raw);
    videoWinners.set(v.n, w);
    for (const name of w) { ensurePerson(name); vwin[name] = (vwin[name] || 0) + 1; }
  }
  const stats = (p) => {
    const s = stat[p] || { played: 0, wins: 0, places: [] };
    return {
      roundsPlayed: s.played, roundWins: s.wins, videoWins: vwin[p] || 0,
      winRate: s.played ? s.wins / s.played : null,
      avgPlace: s.places.length ? s.places.reduce((a, b) => a + b, 0) / s.places.length : null,
    };
  };

  // ---- compare with the Standings tab
  let mismatches = 0;
  for (const t of standingsTab) {
    const c = stats(t.player);
    const bad = [];
    if (c.roundsPlayed !== t.played) bad.push(`rounds played ${c.roundsPlayed} vs ${t.played}`);
    if (c.roundWins !== t.wins) bad.push(`round wins ${c.roundWins} vs ${t.wins}`);
    if (c.videoWins !== t.videoWins) bad.push(`video wins ${c.videoWins} vs ${t.videoWins}`);
    if ((c.winRate == null) !== (t.rate == null || t.rate === '') || (c.winRate != null && Math.abs(c.winRate - t.rate) > 1e-6)) bad.push(`win rate ${round4(c.winRate)} vs ${round4(t.rate)}`);
    if ((c.avgPlace == null) !== (t.avg == null || t.avg === '') || (c.avgPlace != null && Math.abs(c.avgPlace - t.avg) > 1e-6)) bad.push(`avg place ${round4(c.avgPlace)} vs ${round4(t.avg)}`);
    if (bad.length) { mismatches++; report.errors.push(`${t.player}: the Standings tab disagrees with the other tabs (${bad.join('; ')}). Excel may need to recalculate and save.`); }
    if (!known.has(t.player)) report.warnings.push(`${t.player} is on the Standings tab but not in config/wiki.json.`);
    else if (statusOf(t.player) !== t.status) report.warnings.push(`${t.player} is "${t.status}" on the sheet but listed as a ${statusOf(t.player).toLowerCase()} in config/wiki.json.`);
  }
  if (excludeN == null && year == null) for (const p of Object.keys(stat)) if (!standingsTab.some((t) => t.player === p)) report.errors.push(`${p} has results but is missing from the Standings tab.`);
  report.notes.push(`Standings check: ${standingsTab.length - mismatches} of ${standingsTab.length} players match the Standings tab exactly.`);
  if (unknownPeople.size) report.warnings.push(`New people without a photo or config entry: ${[...unknownPeople].join(', ')}. They show a "?" avatar until added to config/wiki.json.`);

  const compVideos = videos.filter((v) => v.competition).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.n - b.n));
  const withNames = (v, self) => (videoWinners.get(v.n) || []).filter((x) => x !== self).map(displayOf);
  const winCard = (v, self) => ({ n: v.n, id: v.id, title: v.title, date: v.date, with: withNames(v, self), winners: videoWinners.get(v.n) });

  // ---- members
  const ranked = (names, extra) => names.map((name, i) => ({ name, i, ...stats(name), ...extra?.(name) }))
    .sort((a, b) => (b.videoWins - a.videoWins) || (b.roundWins - a.roundWins) || ((b.winRate ?? -1) - (a.winRate ?? -1)) || (a.i - b.i));
  const members = ranked(memberNames).map((m, idx) => ({
    key: m.name, name: m.name, display: displayOf(m.name), rank: idx + 1,
    videoWins: m.videoWins, roundWins: m.roundWins, roundsPlayed: m.roundsPlayed,
    winRate: round4(m.winRate), avgPlace: round4(m.avgPlace),
    wins: compVideos.filter((v) => (videoWinners.get(v.n) || []).includes(m.name)).map((v) => winCard(v, m.name)),
  }));

  // ---- guests
  const gameLabel = (game) => config.gameNames?.[game] || game;
  const roundLabel = (n, round, game) => {
    const total = rounds.filter((x) => x.n === n).length;
    return config.numberedGames?.includes(game) && total > 1 ? `${gameLabel(game)} · Game ${round}` : gameLabel(game);
  };
  const guestNames = [...new Set([...config.guestOrder.map((g) => g.name), ...standingsTab.filter((t) => t.status === 'Guest').map((t) => t.player), ...Object.keys(stat).filter((p) => !memberNames.includes(p))])];
  const guestsRanked = ranked(guestNames, (name) => ({ order: guestCfg.get(name)?.order ?? 999 }))
    .sort((a, b) => (b.videoWins - a.videoWins) || (b.roundWins - a.roundWins) || ((b.winRate ?? -1) - (a.winRate ?? -1)) || (a.order - b.order) || a.name.localeCompare(b.name));
  const guests = guestsRanked.map((g, idx) => {
    const cards = [];
    for (const v of compVideos) if ((videoWinners.get(v.n) || []).includes(g.name)) cards.push({ kind: 'video', n: v.n, id: v.id, title: v.title, date: v.date, with: withNames(v, g.name) });
    const roundCards = results.filter((r) => r.player === g.name && r.place === 1).map((r) => {
      const v = byN.get(r.n); const rd = rounds.find((x) => x.n === r.n && x.round === r.round);
      return { kind: 'round', n: r.n, round: r.round, id: v?.id, title: v?.title, date: v?.date, label: roundLabel(r.n, r.round, rd?.game || r.round), t: rd?.t ?? 0 };
    }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.n - b.n || a.round - b.round));
    return {
      key: g.name, name: g.name, display: displayOf(g.name), rank: idx + 1, tags: guestCfg.get(g.name)?.tags || [],
      videoWins: g.videoWins, roundWins: g.roundWins, roundsPlayed: g.roundsPlayed, winRate: round4(g.winRate), avgPlace: round4(g.avgPlace),
      cards: [...cards, ...roundCards],
    };
  });
  const guestsWithVideoWin = guests.filter((g) => g.videoWins > 0).map((g) => g.name);
  if (guestsWithVideoWin.length !== 1 || guestsWithVideoWin[0] !== 'Kaysan') report.warnings.push(`Guests with a full video win: ${guestsWithVideoWin.join(', ') || 'none'}. The page footnote is written for this; check the wording looks right.`);

  // ---- latest competitions (newest first)
  const sideOf = (n, game, round) => {
    const rule = config.sideRules?.[game];
    if (!rule) return '';
    if (/winning side/.test(rule)) {
      const mu = matchups.find((x) => x.n === n && x.game === game && x.match === round);
      const m = mu && /^(\w+) won$/i.exec(mu.stage);
      return m ? m[1] : '';
    }
    return rule;
  };
  const competitions = [...compVideos].reverse().map((v) => {
    const winners = videoWinners.get(v.n) || [];
    const out = { n: v.n, id: v.id, title: v.title, date: v.date, winners, noWinner: winners.length === 0 };
    if (out.noWinner) {
      out.rounds = rounds.filter((r) => r.n === v.n).sort((a, b) => a.round - b.round).map((r) => ({
        round: r.round,
        title: config.numberedGames?.includes(r.game) && rounds.filter((x) => x.n === v.n).length > 1 ? `Game ${r.round}` : gameLabel(r.game),
        side: sideOf(v.n, r.game, r.round), winners: r.winner,
      }));
      if (!out.rounds.length) report.warnings.push(`Video #${v.n} has no video winner and no rows on the Rounds tab, so its round-winner popup would be empty.`);
      for (const r of out.rounds) for (const w of r.winners) ensurePerson(w);
    }
    return out;
  });

  // ---- how far behind the sheet is
  const last = [...videos].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.n - a.n))[0];
  const lastComp = [...videos].filter((v) => v.competition).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.n - a.n))[0];
  if (channelVideos && last) {
    const logged = new Set(videos.map((v) => v.id));
    const lastPub = channelVideos.find((c) => c.id === last.id)?.published;
    const missing = channelVideos.filter((c) => !logged.has(c.id));
    const newer = missing.filter((c) => !lastPub || c.published > lastPub);
    const older = missing.filter((c) => lastPub && c.published <= lastPub);
    report.notes.push(`Channel check: ${newer.length} channel video(s) newer than #${last.n} are not on the sheet yet${newer.length ? ' (' + newer.map((c) => c.title).join('; ') + ')' : ''}.`);
    if (older.length) report.warnings.push(`${older.length} older channel video(s) are not on the sheet: ${older.map((c) => c.title).join('; ')}`);
  }

  const data = {
    schema: SCHEMA,
    generatedAt: nowIso,
    totals: { videos: videos.length, competitions: compVideos.length },
    lastLogged: last ? { n: last.n, id: last.id, date: last.date } : null,
    lastCompetition: lastComp ? { n: lastComp.n, id: lastComp.id, date: lastComp.date } : null,   // the newest competition: this is the video the 24-hour hold applies to
    loggedIds: videos.map((v) => v.id),
    youtube: config.youtube,
    page: config.page,
    seasonReset: config.seasonReset || null,
    people,
    members,
    guests,
    competitions,
  };
  if (year == null) {   // yearly stats for the members (the Season Reset pill reads these)
    const years = new Set(videos.map((v) => (v.date || '').slice(0, 4)).filter(Boolean));
    if (config.seasonReset?.current) years.add(String(config.seasonReset.current));
    data.seasons = {}; data.seasonTotals = {};
    for (const y of [...years].sort()) { const sub = buildWiki({ sheets, config, nowIso, excludeN, year: y }).data; data.seasons[y] = sub.members; data.seasonTotals[y] = sub.totals; }
  }
  report.notes.push(`${videos.length} videos logged, ${compVideos.length} competitions (${competitions.filter((c) => !c.noWinner).length} with a video winner, ${competitions.filter((c) => c.noWinner).length} without). Newest logged: ${last ? `#${last.n} (${last.date})` : "none"}.`);
  return { data, report };
}

export function formatReport(report, data) {
  const lines = [];
  lines.push('LEADERBOARD');
  for (const m of data.members) lines.push(`  ${m.rank}. ${m.display.padEnd(7)} video wins ${m.videoWins}, round wins ${m.roundWins}, ${m.winRate == null ? '-' : Math.round(m.winRate * 100) + '%'}, avg ${m.avgPlace == null ? '-' : m.avgPlace.toFixed(1)}`);
  lines.push('GUESTS');
  for (const g of data.guests) lines.push(`  ${g.rank}. ${g.display.padEnd(9)} video wins ${g.videoWins}, round wins ${g.roundWins}, ${g.winRate == null ? '-' : Math.round(g.winRate * 100) + '%'}, avg ${g.avgPlace == null ? '-' : g.avgPlace.toFixed(1)}`);
  for (const n of report.notes) lines.push('NOTE   ' + n);
  for (const w of report.warnings) lines.push('WARN   ' + w);
  for (const e of report.errors) lines.push('ERROR  ' + e);
  return lines.join('\n');
}

function main(argv) {
  const args = argv.slice(2);
  const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
  const out = resolve(opt('--out', resolve(here, '../site/wiki-data.json')));
  const dataPath = resolve(opt('--data', resolve(here, '../site/data.json')));
  const force = args.includes('--force') && args.splice(args.indexOf('--force'), 1);
  const file = args[0];
  if (!file) { console.error('Usage: node wiki/build.mjs "CORE competition tracker.xlsx" [--out site/wiki-data.json] [--force]'); process.exit(2); }
  const config = JSON.parse(readFileSync(resolve(here, '../config/wiki.json'), 'utf8'));
  let channelVideos = null;
  try { const d = JSON.parse(readFileSync(dataPath, 'utf8')); channelVideos = d.core?.channel?.allVideos || null; } catch { /* the channel check is optional */ }
  const { data, report } = buildWiki({ sheets: readXlsx(file), config, channelVideos });
  console.log(formatReport(report, data));
  if (report.errors.length && !force) { console.error('\nNot written: fix the errors above (or add --force).'); process.exit(1); }
  writeFileSync(out, JSON.stringify(data) + '\n');
  console.log(`\nWrote ${out}`);
  // The same data without the newest video: the site shows this for the video's first 24 hours.
  const latest = data.lastCompetition;   // non-competition uploads (like a gift opening) are never held back
  const exempt = (config.holdExempt || []).includes(latest?.n);   // a video listed in config holdExempt is shown at once, no 24-hour hold
  if (latest && exempt) {
    const prevOut = out.replace(/wiki-data\.json$/, 'wiki-data-prev.json');
    writeFileSync(prevOut, JSON.stringify(data) + '\n');
    console.log(`Wrote ${prevOut} (video #${latest.n} is exempt from the hold: same as the full data)`);
  } else if (latest) {
    const prev = buildWiki({ sheets: readXlsx(file), config, channelVideos, excludeN: latest.n }).data;
    prev.heldBack = { n: latest.n, id: latest.id, date: latest.date };
    const prevOut = out.replace(/wiki-data\.json$/, 'wiki-data-prev.json');
    writeFileSync(prevOut, JSON.stringify(prev) + '\n');
    console.log(`Wrote ${prevOut} (without video #${latest.n}, held back for 24 hours)`);
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv);

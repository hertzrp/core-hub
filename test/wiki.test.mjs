import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readXlsx, table } from '../wiki/xlsx.mjs';
import { buildWiki } from '../wiki/build.mjs';

const config = JSON.parse(readFileSync(new URL('../config/wiki.json', import.meta.url), 'utf8'));
const real = () => buildWiki({ sheets: readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname), config, nowIso: '2026-12-24T00:00:00Z' });
const edge = () => buildWiki({ sheets: readXlsx(new URL('./fixtures/tracker-edge.xlsx', import.meta.url).pathname), config, nowIso: '2026-12-24T00:00:00Z' });

test('xlsx reader returns text, numbers, dates and link targets', () => {
  const s = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  assert.deepEqual(Object.keys(s), ['Standings', 'Videos', 'Results', 'Rounds', 'Matchups']);
  const v = table(s.Videos);
  assert.equal(v.length, 36);
  assert.equal(v[1]['#'], 2);
  assert.equal(v[1].Uploaded.date, '2026-05-07');
  assert.match(v[1]._links.Video, /watch\?v=Tq_SMdULMsg$/);
  assert.match(table(s.Rounds)[0]._links['Round starts'], /&t=20s$/);
});

test('real sheet: standings are recomputed and match the Standings tab exactly', () => {
  const { data, report } = real();
  assert.deepEqual(report.errors, []);
  assert.deepEqual(data.members.map((m) => [m.display, m.videoWins, m.roundWins]),
    [['Lacy', 8, 14], ['Silky', 8, 13], ['Jason', 7, 15], ['Marlon', 5, 13], ['Ron', 2, 6], ['Adapt', 2, 5]]);
  assert.equal(data.totals.videos, 36);
  assert.equal(data.totals.competitions, 25);
});

test('real sheet: guests are ranked and Kaysan is the only guest with a video win', () => {
  const { data } = real();
  assert.deepEqual(data.guests.map((g) => g.display), ['Kaysan', 'Simon', 'Josh', 'Tobi', 'Vik', 'LAIYS', 'Harry', 'Ethan', 'FaZe Rug']);
  assert.deepEqual(data.guests.filter((g) => g.videoWins > 0).map((g) => g.name), ['Kaysan']);
  const k = data.guests[0];
  assert.equal(k.cards.filter((c) => c.kind === 'video').length, 1);
  assert.equal(k.cards.filter((c) => c.kind === 'round').length, 4);
  const amongUs = k.cards.find((c) => c.kind === 'round' && c.n === 14);
  assert.equal(amongUs.label, 'Among Us · Game 1');
  assert.equal(amongUs.t, 18);
});

test('real sheet: latest competitions are newest first with the right winners', () => {
  const { data } = real();
  const c = data.competitions;
  assert.equal(c.length, 25);
  assert.equal(c[0].n, 36);
  assert.deepEqual(c[0].winners, ['Marlon']);
  assert.deepEqual(c.find((x) => x.n === 35).winners, ['Lacy', 'Jason', 'Adapt']);
  assert.deepEqual(c.filter((x) => x.noWinner).map((x) => x.n), [32, 25, 14, 10, 7, 4, 2]);
  const among = c.find((x) => x.n === 14);
  assert.deepEqual(among.rounds.map((r) => [r.title, r.side]), [['Game 1', 'Crewmates'], ['Game 2', 'Crewmates'], ['Game 3', 'Imposters']]);
  assert.deepEqual(c.find((x) => x.n === 25).rounds.map((r) => r.side), ['Mafia game', 'Mafia game']);
  assert.deepEqual(c.find((x) => x.n === 32).rounds.map((r) => r.title), ['Hide and seek', 'Hide and seek', 'Hide and seek']);
});

test('real sheet: a member win lists teammates, or none for a solo win', () => {
  const { data } = real();
  const lacy = data.members[0];
  assert.equal(lacy.wins.length, 8);
  assert.equal(lacy.wins[0].n, 8);
  assert.deepEqual(lacy.wins[0].with, ['Silky']);
  assert.deepEqual(lacy.wins.find((w) => w.n === 17).with, []);
  const silky = data.members[1];
  assert.deepEqual(silky.wins.find((w) => w.n === 20).with, ['Kaysan']);
});

test('real sheet: every logged video id is listed, for the "behind" count', () => {
  const { data } = real();
  assert.equal(data.loggedIds.length, 36);
  assert.equal(new Set(data.loggedIds).size, 36);
  assert.equal(data.lastLogged.n, 36);
});

test('edge sheet: split, non-competition, a guest win and an unknown person', () => {
  const { data, report } = edge();
  assert.equal(data.totals.competitions, 2);
  const split = data.competitions.find((c) => c.n === 3);
  assert.equal(split.noWinner, true);
  assert.equal(data.people.Newbie.unknown, true);
  assert.match(report.warnings.join(' '), /Newbie/);
  assert.equal(data.guests[0].name, 'Kaysan');
  assert.equal(data.guests[0].videoWins, 1);
  assert.equal(data.members[0].wins[0].with[0], 'Kaysan');
});

test('a Standings tab that disagrees with the other tabs is reported as an error', () => {
  const sheets = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  const row = sheets.Standings[1]; // Lacy
  row.cells[3] = 99; // round wins
  const { report } = buildWiki({ sheets, config });
  assert.ok(report.errors.some((e) => e.startsWith('Lacy:') && /round wins/.test(e)));
});

test('missing winner on a competition and missing links are errors', () => {
  const sheets = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  sheets.Videos[2].cells[5] = null; // video 2 winner blank
  sheets.Videos[3].links = [];     // video 3 loses its link
  const { report } = buildWiki({ sheets, config });
  assert.ok(report.errors.some((e) => /Video #2 .*blank/.test(e)));
  assert.ok(report.errors.some((e) => /Video #3 has no YouTube link/.test(e)));
});

test('the channel check counts videos that are not on the sheet yet', () => {
  const sheets = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  const base = buildWiki({ sheets, config }).data;
  const last = base.lastLogged;
  const channelVideos = [
    { id: 'NEWVIDEO001', title: 'Brand new', published: '2026-12-30T00:00:00Z' },
    { id: last.id, title: 'Newest logged', published: '2026-12-23T20:00:00Z' },
  ];
  const { report } = buildWiki({ sheets, config, channelVideos });
  assert.ok(report.notes.some((n) => /1 channel video\(s\) newer than #36/.test(n)));
});

test('held-back copy: same data without the newest video, no errors, Standings check skipped', () => {
  const sheets = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  const full = buildWiki({ sheets, config, nowIso: '2026-12-24T00:00:00Z' }).data;
  const { data: prev, report } = buildWiki({ sheets: readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname), config, nowIso: '2026-12-24T00:00:00Z', excludeN: full.lastLogged.n });
  assert.deepEqual(report.errors, []);
  assert.equal(prev.totals.videos, full.totals.videos - 1);
  assert.equal(prev.totals.competitions, full.totals.competitions - 1);
  assert.ok(!prev.loggedIds.includes(full.lastLogged.id));
  assert.ok(!prev.competitions.some((c) => c.n === full.lastLogged.n));
  const marlon = (d) => d.members.find((m) => m.display === 'Marlon').videoWins;
  assert.equal(marlon(prev), marlon(full) - 1);   // the newest video was a Marlon win
});

test('seasons: every member has yearly stats that add up to the all-time board', () => {
  const sheets = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  const { data } = buildWiki({ sheets, config, nowIso: '2026-12-24T00:00:00Z' });
  assert.deepEqual(Object.keys(data.seasons), ['2026', '2027']);       // 2027 comes from config.seasonReset.current
  const all = Object.fromEntries(data.members.map((m) => [m.key, [m.videoWins, m.roundWins, m.roundsPlayed]]));
  const y26 = Object.fromEntries(data.seasons['2026'].map((m) => [m.key, [m.videoWins, m.roundWins, m.roundsPlayed]]));
  assert.deepEqual(y26, all);
  const z = data.seasons['2027'];
  assert.equal(z.length, 6);
  assert.ok(z.every((m) => m.videoWins === 0 && m.roundWins === 0 && m.winRate == null && m.avgPlace == null && m.wins.length === 0));
});

test('seasons: videos uploaded in a new year only count toward that year', () => {
  const sheets = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  const vids = table(sheets.Videos);
  const base = buildWiki({ sheets, config, nowIso: '2026-12-24T00:00:00Z' }).data;
  // re-date the newest competition video (#36) into 2027 by editing the raw sheet rows
  const newest = base.competitions[0];
  const sheets2 = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  const { data } = buildWiki({ sheets: redate(sheets2, newest.n, '2027-01-03'), config, nowIso: '2027-01-04T00:00:00Z', });
  const y27 = Object.fromEntries(data.seasons['2027'].map((m) => [m.key, m.videoWins]));
  const y26 = Object.fromEntries(data.seasons['2026'].map((m) => [m.key, m.videoWins]));
  const total = Object.fromEntries(data.members.map((m) => [m.key, m.videoWins]));
  for (const k of Object.keys(total)) assert.equal(y26[k] + y27[k], total[k], k);
  const w = newest.winners.filter((n) => n in total);
  for (const k of w) assert.equal(y27[k], 1, k + ' keeps the 2027 win');
  assert.ok(data.seasons['2027'].every((m) => m.wins.every((c) => c.date.startsWith('2027'))));
  assert.ok(data.seasons['2026'].every((m) => m.wins.every((c) => c.date.startsWith('2026'))));
  void vids;
});

function redate(sheets, n, date) {
  const row = sheets.Videos.find((r) => r.cells[0] === n);
  row.cells[8] = { date };
  return sheets;
}

test('hold-back: a non-competition upload is never the held video', () => {
  const sheets = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  const base = buildWiki({ sheets, config, nowIso: '2026-12-24T00:00:00Z' }).data;
  const newest = base.lastLogged;
  const sheets2 = readXlsx(new URL('./fixtures/tracker-2026-12-23.xlsx', import.meta.url).pathname);
  sheets2.Videos.push({ ...sheets2.Videos.find((r) => r.cells[0] === newest.n), cells: sheets2.Videos.find((r) => r.cells[0] === newest.n).cells.map((c, i) => i === 0 ? newest.n + 1 : i === 2 ? 'No' : i === 8 ? { date: '2026-12-25' } : i === 5 ? null : c) });
  const { data } = buildWiki({ sheets: sheets2, config, nowIso: '2026-12-25T00:00:00Z' });
  assert.equal(data.lastLogged.n, newest.n + 1);               // the gift opening is the newest video logged
  assert.equal(data.lastCompetition.n, newest.n);              // but the newest competition is still the one on hold
  assert.equal(data.competitions.some((c) => c.n === newest.n + 1), false);
});

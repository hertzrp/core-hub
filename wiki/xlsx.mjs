// A small, dependency-free reader for .xlsx files (zip + XML). It returns each sheet as rows of
// plain values and, for linked cells, the link target. Written for the CORE competition tracker:
// it reads text, numbers, dates and hyperlinks; it does not evaluate formulas (it returns the
// value Excel last saved).
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip/xlsx file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Bad zip directory');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const lnlen = buf.readUInt16LE(lho + 26), lelen = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lnlen + lelen;
    const raw = buf.subarray(start, start + csize);
    files.set(name, method === 0 ? raw : inflateRawSync(raw));
    p += 46 + nlen + elen + clen;
  }
  return files;
}

const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&');

const attr = (tag, name) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : null;
};

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function textOf(xml) {
  // Concatenate every <t> run (rich text safe), skipping phonetic runs.
  const clean = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of clean.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += decode(m[1]);
  return out;
}

const DATE_BUILTIN = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

export function readXlsx(path) {
  const files = unzip(readFileSync(path));
  const get = (name) => (files.has(name) ? files.get(name).toString('utf8') : null);

  const shared = [];
  const sst = get('xl/sharedStrings.xml');
  if (sst) for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1]));

  // Which cell styles are dates.
  const dateStyle = new Set();
  const styles = get('xl/styles.xml');
  if (styles) {
    const custom = new Map();
    for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') || '');
    const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles);
    if (xfs) {
      let i = 0;
      for (const m of xfs[1].matchAll(/<xf\b[^>]*?(?:\/>|>)/g)) {
        const id = Number(attr(m[0], 'numFmtId') || 0);
        const code = custom.get(id);
        const isDate = DATE_BUILTIN.has(id) || (code && /[ymd]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) && !/^general$/i.test(code));
        if (isDate) dateStyle.add(i);
        i++;
      }
    }
  }

  const wb = get('xl/workbook.xml');
  const rels = get('xl/_rels/workbook.xml.rels') || '';
  const relTarget = new Map();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) relTarget.set(attr(m[0], 'Id'), attr(m[0], 'Target'));

  const sheets = {};
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name');
    const rid = attr(m[0], 'r:id');
    let target = relTarget.get(rid) || '';
    target = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    const xml = get(target);
    if (!xml) continue;

    const linkRels = new Map();
    const relsXml = get(target.replace(/worksheets\/(sheet[^/]*)$/, 'worksheets/_rels/$1.rels'));
    if (relsXml) for (const r of relsXml.matchAll(/<Relationship\b[^>]*>/g)) linkRels.set(attr(r[0], 'Id'), attr(r[0], 'Target'));
    const links = new Map();
    for (const h of xml.matchAll(/<hyperlink\b[^>]*>/g)) {
      const ref = attr(h[0], 'ref');
      const id = attr(h[0], 'r:id');
      const url = id ? linkRels.get(id) : attr(h[0], 'location');
      if (ref && url) links.set(ref, url);
    }

    const rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*?r="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowNum = Number(rm[1]);
      const cells = [];
      const linkAt = [];
      for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = cm[1];
        const ref = attr(tag, 'r');
        const type = attr(tag, 't');
        const style = Number(attr(tag, 's') || 0);
        const inner = cm[2] || '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        let val = null;
        if (type === 's' && v) val = shared[Number(v[1])];
        else if (type === 'inlineStr') val = textOf(inner);
        else if (type === 'str' && v) val = decode(v[1]);
        else if (type === 'b' && v) val = v[1] === '1';
        else if (type === 'e') val = null;
        else if (v) {
          const num = Number(v[1]);
          val = dateStyle.has(style) ? { date: new Date(Math.round((num - 25569) * 86400000)).toISOString().slice(0, 10) } : num;
        }
        const idx = colIndex(ref);
        cells[idx] = val;
        if (links.has(ref)) linkAt[idx] = links.get(ref);
      }
      rows[rowNum - 1] = { cells, links: linkAt };
    }
    sheets[name] = rows.filter(Boolean).map((r) => ({ cells: Array.from(r.cells, (c) => (c === undefined ? null : c)), links: r.links }));
  }
  return sheets;
}

// Turns a sheet into objects keyed by its header row.
export function table(rows) {
  const head = rows[0].cells.map((h) => (h == null ? '' : String(h).trim()));
  return rows.slice(1).filter((r) => r.cells.some((c) => c != null && c !== '')).map((r) => {
    const o = {}; const link = {};
    head.forEach((h, i) => { if (h) { o[h] = r.cells[i] ?? null; if (r.links[i]) link[h] = r.links[i]; } });
    Object.defineProperty(o, '_links', { value: link, enumerable: false });
    return o;
  });
}

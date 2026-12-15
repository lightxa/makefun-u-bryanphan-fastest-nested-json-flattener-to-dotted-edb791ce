import { readFileSync, readdirSync, openSync, writeSync, closeSync } from 'node:fs';

let inPath, outPath;
try {
  const name = readdirSync('/input')[0];
  inPath = '/input/' + name;
  outPath = '/output/' + name.slice(0, -3) + '.out';
} catch {
  inPath = process.argv[2];
  outPath = process.argv[3];
}

const rows = JSON.parse(readFileSync(inPath, 'utf8'));

// Column registry: discovery-order index per unique dotted name.
const colNames = [];
const colIndex = Object.create(null);
// Trie of key paths, so a dotted name string is built only the first time a
// path is seen; later rows just follow short-key lookups.
const root = { name: '', idx: -1, kids: Object.create(null) };
const NEEDS_QUOTE = /[",\n\r]/;

function cellOf(v) {
  const t = typeof v;
  if (t === 'string') {
    if (!NEEDS_QUOTE.test(v)) return v;
    return '"' + v.replaceAll('"', '""') + '"';
  }
  if (t === 'number') return '' + v;
  if (t === 'boolean') return v ? 'true' : 'false';
  if (v === null) return '';
  // array: compact JSON text, CSV-quoted when needed
  const s = JSON.stringify(v);
  if (s.indexOf('"') !== -1) return '"' + s.replaceAll('"', '""') + '"';
  if (s.indexOf(',') !== -1) return '"' + s + '"';
  return s;
}

function walk(obj, node, pairs) {
  const kids = node.kids;
  for (const k in obj) {
    let child = kids[k];
    if (child === undefined) {
      child = { name: node.name === '' ? k : node.name + '.' + k, idx: -1, kids: Object.create(null) };
      kids[k] = child;
    }
    const v = obj[k];
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      walk(v, child, pairs);
    } else {
      let idx = child.idx;
      if (idx < 0) {
        idx = colIndex[child.name];
        if (idx === undefined) {
          idx = colNames.length;
          colIndex[child.name] = idx;
          colNames.push(child.name);
        }
        child.idx = idx;
      }
      pairs.push(idx, cellOf(v));
    }
  }
}

const allPairs = new Array(rows.length);
let totalCells = 0;
for (let i = 0; i < rows.length; i++) {
  const pairs = [];
  walk(rows[i], root, pairs);
  allPairs[i] = pairs;
  totalCells += pairs.length;
}

// Sorted position for each discovery index (default UTF-16 sort of names).
const nCols = colNames.length;
const sortedNames = colNames.slice().sort();
const posOf = new Int32Array(nCols);
for (let i = 0; i < nCols; i++) posOf[colIndex[sortedNames[i]]] = i;

const fd = openSync(outPath, 'w');
let chunks = [];
let chunkLen = 0;
function emit(s) {
  chunks.push(s);
  chunkLen += s.length;
  if (chunkLen >= 65536) {
    writeSync(fd, chunks.join(''));
    chunks = [];
    chunkLen = 0;
  }
}

// Header (names CSV-escaped like any field).
let header = '';
for (let i = 0; i < nCols; i++) {
  const n = sortedNames[i];
  if (i) header += ',';
  header += NEEDS_QUOTE.test(n) ? '"' + n.replaceAll('"', '""') + '"' : n;
}
emit(header + '\n');

const avgCells = rows.length ? totalCells / (2 * rows.length) : 0;
const commaRuns = [','];
function commaRun(n) {
  let s = commaRuns[n];
  if (s === undefined) s = commaRuns[n] = ','.repeat(n);
  return s;
}
if (nCols === 0) {
  for (let i = 0; i < rows.length; i++) emit('\n');
} else if (avgCells * avgCells < nCols * 4) {
  // Sparse-ish: insertion-sort each row's pairs by column position in place,
  // then fill the gaps between present columns with comma runs.
  for (let i = 0; i < rows.length; i++) {
    const pairs = allPairs[i];
    for (let j = 0; j < pairs.length; j += 2) pairs[j] = posOf[pairs[j]];
    for (let j = 2; j < pairs.length; j += 2) {
      const p = pairs[j], c = pairs[j + 1];
      let k = j - 2;
      while (k >= 0 && pairs[k] > p) {
        pairs[k + 2] = pairs[k];
        pairs[k + 3] = pairs[k + 1];
        k -= 2;
      }
      pairs[k + 2] = p;
      pairs[k + 3] = c;
    }
    let line = '';
    let prev = -1;
    for (let j = 0; j < pairs.length; j += 2) {
      const p = pairs[j];
      const gap = prev < 0 ? p : p - prev;
      if (gap) line += commaRun(gap);
      line += pairs[j + 1];
      prev = p;
    }
    const tail = prev < 0 ? nCols - 1 : nCols - 1 - prev;
    if (tail) line += commaRun(tail);
    emit(line + '\n');
  }
} else {
  const cells = new Array(nCols).fill('');
  for (let i = 0; i < rows.length; i++) {
    const pairs = allPairs[i];
    for (let j = 0; j < pairs.length; j += 2) cells[posOf[pairs[j]]] = pairs[j + 1];
    emit(cells.join(',') + '\n');
    for (let j = 0; j < pairs.length; j += 2) cells[posOf[pairs[j]]] = '';
  }
}

if (chunks.length) writeSync(fd, chunks.join(''));
closeSync(fd);

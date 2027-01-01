// Minimal Myers diff over two already-keyed sequences. Used to align repeated
// nodes, loops and retried inputs without cascading a single insertion into a
// whole-report mismatch. No I/O, native binding or execution dependency.
const MAX_EDITS = 2000;

function coarseAlignment(keysA, keysB) {
  const n = keysA.length, m = keysB.length;
  let prefix = 0;
  while (prefix < n && prefix < m && keysA[prefix] === keysB[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix &&
    keysA[n - 1 - suffix] === keysB[m - 1 - suffix]) suffix++;
  const ops = [];
  for (let i = 0; i < prefix; i++) ops.push({ type: 'equal', ai: i, bi: i });
  for (let i = prefix; i < n - suffix; i++) ops.push({ type: 'delete', ai: i });
  for (let i = prefix; i < m - suffix; i++) ops.push({ type: 'insert', bi: i });
  for (let i = 0; i < suffix; i++) {
    ops.push({ type: 'equal', ai: n - suffix + i, bi: m - suffix + i });
  }
  return { ops, coarse: true };
}

function myers(keysA, keysB) {
  const n = keysA.length, m = keysB.length;
  if (!n) return { ops: Array.from({ length: m }, (_, bi) => ({ type: 'insert', bi })), coarse: false };
  if (!m) return { ops: Array.from({ length: n }, (_, ai) => ({ type: 'delete', ai })), coarse: false };
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let D = -1;
  const limit = Math.min(max, MAX_EDITS);
  for (let d = 0; d <= limit; d++) {
    let found = false;
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
      else x = v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && keysA[x] === keysB[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
    trace.push(v.slice(offset - d, offset + d + 1));
    if (found) { D = d; break; }
  }
  if (D < 0) return coarseAlignment(keysA, keysB);
  const get = (d, k) => (k < -d || k > d ? 0 : trace[d][k + d]);
  let x = n, y = m;
  const rev = [];
  for (let d = D; d > 0; d--) {
    const k = x - y;
    const prevK = k === -d || (k !== d && get(d, k - 1) < get(d, k + 1)) ? k + 1 : k - 1;
    const prevX = get(d, prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--; y--;
      rev.push({ type: 'equal', ai: x, bi: y });
    }
    if (x === prevX) {
      y--;
      rev.push({ type: 'insert', bi: y });
    } else {
      x--;
      rev.push({ type: 'delete', ai: x });
    }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    x--; y--;
    rev.push({ type: 'equal', ai: x, bi: y });
  }
  // The walk back ends at the origin after equal prefixes are emitted.
  while (x > 0) { x--; rev.push({ type: 'delete', ai: x }); }
  while (y > 0) { y--; rev.push({ type: 'insert', bi: y }); }
  return { ops: rev.reverse(), coarse: false };
}

/**
 * Compare two arrays using a string key per item. Returns hunks whose values
 * are the original items and aligned index pairs for equal items. Insertions
 * and deletions inside one hunk replace a run.
 */
export function diffSequences(before, after, keyOf = value => JSON.stringify(value)) {
  const { ops, coarse } = myers(before.map(keyOf), after.map(keyOf));
  const hunks = [], pairs = [];
  let open = null;
  let beforeIndex = 0, afterIndex = 0;
  const close = () => {
    if (!open) return;
    hunks.push(open);
    open = null;
  };
  for (const op of ops) {
    if (op.type === 'equal') {
      close();
      pairs.push([op.ai, op.bi]);
      beforeIndex = op.ai + 1;
      afterIndex = op.bi + 1;
      continue;
    }
    if (!open) open = { beforeIndex, afterIndex, removed: [], inserted: [] };
    if (op.type === 'delete') open.removed.push(before[op.ai]);
    else open.inserted.push(after[op.bi]);
  }
  close();
  return { hunks, pairs, ...(coarse && { coarse: true }) };
}

/** Multiset delta in original order. Duplicate entries are counted, not collapsed. */
export function multisetDelta(before, after, keyOf = value => JSON.stringify(value)) {
  const key = keyOf;
  const count = list => {
    const map = new Map();
    for (const item of list) map.set(key(item), (map.get(key(item)) ?? 0) + 1);
    return map;
  };
  const cb = count(before), ca = count(after);
  const used = new Map();
  const pick = (list, own, other, keyList) => list.filter(item => {
    const k = key(item);
    const allowed = Math.max(0, (own.get(k) ?? 0) - (other.get(k) ?? 0));
    const n = used.get(keyList + k) ?? 0;
    if (n >= allowed) return false;
    used.set(keyList + k, n + 1);
    return true;
  });
  return { added: pick(after, ca, cb, 'a'), removed: pick(before, cb, ca, 'r') };
}

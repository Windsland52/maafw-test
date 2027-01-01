import { isDeepStrictEqual } from 'node:util';
import { id, invalid, names } from '../shared/schema.mjs';

export const RESULT = 'maa-sample-result/1';

export function unavailable(actual) {
  return actual.hit == null || !!actual.error;
}

// Reports from before the status field still carry hit and error.
function comparable(row) {
  return !unavailable(row.actual) && row.status !== 'untestable' && row.status !== 'error';
}

// Match only explicit check and frame IDs. Node names can legitimately change.
// `nodes` is the node range the run was filtered to: a change belongs to the
// range when either its old or its new node is in it. When a filtered run leaves
// a baseline check unexecuted, the full `manifest` (pairs of check, frame and
// node) tells a rebinding apart from a real deletion: a changed node is reported
// as a binding only, without inventing recognition results for the unrun node.
export function compareSamples(before, after, { nodes, manifest } = {}) {
  function index(report) {
    if (report?.schema !== RESULT || !Array.isArray(report.results) || !report.results.length) throw Error('需要图例回归报告');
    const map = new Map();
    for (const r of report.results) {
      const key = JSON.stringify([id(r.check, 'check'), id(r.frame, 'frame')]);
      if (map.has(key) || !r.actual || !r.expect || typeof r.passed !== 'boolean' || !/^[a-f0-9]{64}$/.test(r.sha256)) {
        invalid(key, 'invalid or duplicate sample result');
      }
      map.set(key, r);
    }
    return map;
  }
  const old = index(before), current = index(after), changes = [];
  const scope = nodes === undefined ? undefined : new Set(names(nodes, 'nodes'));
  let registered;
  if (manifest !== undefined) {
    const pairs = Array.isArray(manifest) ? manifest : manifest?.pairs;
    if (!Array.isArray(pairs)) throw Error('需要完整图例登记');
    registered = new Map(pairs.map(p => [JSON.stringify([id(p.check, 'check'), id(p.frame, 'frame')]), p.node]));
  }
  for (const key of new Set([...current.keys(), ...old.keys()])) {
    const a = old.get(key), b = current.get(key);
    if (scope && !scope.has(a?.node) && !scope.has(b?.node)) continue;
    if (a && !b && registered) {
      if (registered.has(key)) {
        const mapped = registered.get(key);
        if (mapped !== a.node) {
          changes.push({ check: a.check, frame: a.frame, node: mapped, kinds: ['binding'], previous: a.actual });
        }
        continue;
      }
    }
    const kinds = [];
    if (!a || !b) kinds.push(b ? 'added' : 'removed');
    else {
      if (a.node !== b.node) kinds.push('binding');
      if (a.sha256 !== b.sha256) kinds.push('image');
      if (!isDeepStrictEqual(a.expect, b.expect)) kinds.push('expectation');
      if (!comparable(a) || !comparable(b)) {
        if (comparable(a) !== comparable(b) || a.actual.error !== b.actual.error) kinds.push('error');
      } else if (!kinds.includes('image') && !kinds.includes('expectation')) {
        if (a.passed !== b.passed) kinds.push(b.passed ? 'fixed' : 'regression');
        const fields = a.actual.hit && b.actual.hit ? ['text', 'box', 'action', 'completed'] : ['hit'];
        for (const field of fields) {
          if (!isDeepStrictEqual(a.actual[field], b.actual[field])) kinds.push(field);
        }
      }
    }
    const { check, frame, node } = b ?? a;
    if (kinds.length) changes.push({ check, frame, node, kinds, previous: a?.actual });
  }
  return changes;
}

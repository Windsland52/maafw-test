import { isDeepStrictEqual } from 'node:util';
import { canonical } from '../scenario/normalize.mjs';
import { diffSequences, multisetDelta } from './sequence.mjs';
import { issueView, normalizeText } from './report.mjs';

function isMainExecution(execution, taskId) {
  return execution.taskId != null && taskId != null && String(execution.taskId) === String(taskId);
}

function transitionView(t) {
  // matchingFrames is recognition context evidence and can be absent for
  // DirectHit; the explicit transition checks use it through evaluateScenario.
  return {
    from: t.from, to: t.to, list: t.list ?? null, completed: !!t.completed,
    action: t.action ?? null, text: t.text ?? null,
  };
}

function operationView(op) {
  if (op.op === 'click' || op.op === 'swipe') {
    return {
      op: op.op, from: op.from, to: op.to, region: op.region,
      matched: !!op.matched, moved: !!op.moved,
    };
  }
  if (op.op === 'touch_move') return { op: op.op, from: op.from, to: op.to };
  return { op: op.op, from: op.from, to: op.to, arg: op.arg ?? null };
}

function executionView(execution, taskId) {
  return {
    node: execution.node, action: execution.action ?? null, completed: !!execution.completed,
    main: isMainExecution(execution, taskId),
  };
}

// A recognition box is evidence, not behavior. A moved box only matters when
// it changes the resulting action, transition, final frame or declared check.
function probeView(probe) {
  return {
    frame: probe.frame, node: probe.node, hit: probe.hit ?? null,
    text: probe.text ?? null,
    error: probe.error == null ? null : normalizeText(String(probe.error)),
  };
}

function missingSide(aOk, bOk) {
  return !aOk && !bOk ? 'both' : !aOk ? 'before' : 'after';
}

function missingField(caveats, field, aOk, bOk) {
  caveats.push({ code: 'evidence', field, missing: missingSide(aOk, bOk) });
}

function buildResultDiff(a, b, caveats) {
  const result = {};
  for (const field of ['engineOk', 'rawStatus']) {
    const hasA = Object.hasOwn(a, field) && a[field] !== undefined && a[field] !== null;
    const hasB = Object.hasOwn(b, field) && b[field] !== undefined && b[field] !== null;
    if (!hasA || !hasB) {
      missingField(caveats, field, hasA, hasB);
      continue;
    }
    if (!isDeepStrictEqual(a[field], b[field])) result[field] = { before: a[field], after: b[field] };
  }
  const errorA = a.error == null ? null : normalizeText(String(a.error));
  const errorB = b.error == null ? null : normalizeText(String(b.error));
  if (errorA !== errorB) result.error = { before: errorA, after: errorB };
  if (Array.isArray(a.issues) && Array.isArray(b.issues)) {
    const delta = multisetDelta(a.issues.map(issueView), b.issues.map(issueView), canonical);
    if (delta.added.length || delta.removed.length) result.issues = delta;
  } else {
    missingField(caveats, 'issues', Array.isArray(a.issues), Array.isArray(b.issues));
  }
  return Object.keys(result).length ? result : null;
}

function buildNodesDiff(a, b) {
  const diff = diffSequences(a, b, value => String(value));
  if (!diff.hunks.length) return null;
  return { hunks: diff.hunks, ...(diff.coarse && { coarse: true }) };
}

function buildTransitionsDiff(a, b) {
  const before = a.map(transitionView), after = b.map(transitionView);
  const diff = diffSequences(before, after, t => t.from + '\u0000' + t.to);
  const modified = [];
  for (const [ai, bi] of diff.pairs) {
    const fields = ['list', 'completed', 'action', 'text']
      .filter(field => !isDeepStrictEqual(before[ai][field], after[bi][field]));
    if (fields.length) {
      modified.push({
        beforeIndex: ai, afterIndex: bi, from: before[ai].from, to: before[ai].to,
        fields, before: before[ai], after: after[bi],
      });
    }
  }
  if (!diff.hunks.length && !modified.length) return null;
  return {
    hunks: diff.hunks,
    ...(modified.length && { modified }),
    ...(diff.coarse && { coarse: true }),
  };
}

function buildOperationsDiff(a, b) {
  const before = a.map(operationView);
  const after = b.map(operationView);
  const diff = diffSequences(before, after, canonical);
  if (!diff.hunks.length) return null;
  return { hunks: diff.hunks, ...(diff.coarse && { coarse: true }) };
}

function buildExecutionsDiff(a, b, taskA, taskB) {
  const before = a.map(e => executionView(e, taskA)), after = b.map(e => executionView(e, taskB));
  const diff = diffSequences(before, after, canonical);
  if (!diff.hunks.length) return null;
  return { hunks: diff.hunks, ...(diff.coarse && { coarse: true }) };
}

function buildRecognitionDiff(a, b) {
  const key = p => JSON.stringify([p.frame, p.node]);
  const before = new Map(a.map(p => [key(p), probeView(p)]));
  const after = new Map(b.map(p => [key(p), probeView(p)]));
  const added = [...after].filter(([k]) => !before.has(k)).map(([, value]) => value);
  const removed = [...before].filter(([k]) => !after.has(k)).map(([, value]) => value);
  const changed = [];
  for (const [k, oldValue] of before) {
    if (!after.has(k)) continue;
    const value = after.get(k);
    const fields = {};
    for (const field of ['hit', 'text', 'error']) {
      if (!isDeepStrictEqual(oldValue[field], value[field])) fields[field] = { before: oldValue[field], after: value[field] };
    }
    if (Object.keys(fields).length) changed.push({ frame: value.frame, node: value.node, fields });
  }
  if (!added.length && !removed.length && !changed.length) return null;
  return { added, removed, changed };
}

function buildAvailabilityDiff(a, b, caveats) {
  const availability = {};
  if (Array.isArray(a.unavailable) && Array.isArray(b.unavailable)) {
    const normalize = list => list.map(x => ({ node: x?.node, reason: x?.reason == null ? null : normalizeText(String(x.reason)) }));
    const delta = multisetDelta(normalize(a.unavailable), normalize(b.unavailable), canonical);
    if (delta.added.length || delta.removed.length) availability.unavailable = delta;
  } else missingField(caveats, 'unavailable', Array.isArray(a.unavailable), Array.isArray(b.unavailable));
  if (Array.isArray(a.unsupportedActions) && Array.isArray(b.unsupportedActions)) {
    const delta = multisetDelta(a.unsupportedActions, b.unsupportedActions, canonical);
    if (delta.added.length || delta.removed.length) availability.unsupportedActions = delta;
  } else missingField(caveats, 'unsupportedActions', Array.isArray(a.unsupportedActions), Array.isArray(b.unsupportedActions));
  return Object.keys(availability).length ? availability : null;
}

/**
 * Compare stable observable behavior. Identification attempts, raw pointer
 * coordinates and recognition boxes are deliberately not compared: attempts
 * depend on timing and the others are evidence for humans, not effects.
 * `caveats` is appended with evidence gaps; the caller decides how to use them.
 */
export function buildDifferences(a, b, caveats) {
  const differences = {};
  const result = buildResultDiff(a, b, caveats);
  if (result) differences.result = result;
  const availability = buildAvailabilityDiff(a, b, caveats);
  if (availability) differences.availability = availability;

  const sequence = (key, build) => {
    if (!Array.isArray(a[key]) || !Array.isArray(b[key])) {
      missingField(caveats, key, Array.isArray(a[key]), Array.isArray(b[key]));
      return;
    }
    const diff = build(a[key], b[key]);
    if (diff) differences[key] = diff;
  };
  sequence('nodes', buildNodesDiff);
  sequence('transitions', buildTransitionsDiff);
  sequence('operations', buildOperationsDiff);
  if (!Array.isArray(a.executions) || !Array.isArray(b.executions)) {
    missingField(caveats, 'executions', Array.isArray(a.executions), Array.isArray(b.executions));
  } else {
    const diff = buildExecutionsDiff(a.executions, b.executions, a.taskId, b.taskId);
    if (diff) differences.executions = diff;
  }
  sequence('recognition', buildRecognitionDiff);

  const hasFinalA = Object.hasOwn(a, 'final'), hasFinalB = Object.hasOwn(b, 'final');
  if (!hasFinalA || !hasFinalB) missingField(caveats, 'final', hasFinalA, hasFinalB);
  else if (!isDeepStrictEqual(a.final ?? null, b.final ?? null)) {
    differences.final = { before: a.final ?? null, after: b.final ?? null };
  }
  return differences;
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { compareScenarios } from '@windsland52/maafw-test/scenario';

const sha = text => createHash('sha256').update(text).digest('hex');
const H = ch => ch.repeat(64);
const only = diff => { assert.equal(diff.cases.length, 1); return diff.cases[0]; };
const sum = diff => diff.summary;

function baseScenario() {
  return {
    start: 'start',
    clicks: [{ from: 'start', area: [30, 30, 30, 30], to: 'end' }],
    stopAfter: ['Finish'],
    expect: { final: 'end', nodes: ['Entry', 'Finish'] },
  };
}

const execution = (node, taskId = '100', actionId = node) =>
  ({ taskId, actionId, nodeId: actionId, node, action: 'DoNothing', completed: true });

function make(overrides = {}) {
  const scenario = overrides.scenario ?? baseScenario();
  const base = {
    schema: 'maa-scenario-result/1',
    entry: 'Entry',
    framework: 'v6.1.0-rc.1',
    resourceHash: 'res-1',
    engineOk: true,
    rawStatus: 3000,
    taskId: '100',
    nodes: ['Entry', 'Finish'],
    transitions: [{ from: 'Entry', to: 'Finish', list: 'next', completed: true, action: 'DoNothing' }],
    executions: [execution('Entry'), execution('Finish')],
    attempts: [{ node: 'Entry', hit: true, box: [0, 0, 10, 10] }, { node: 'Finish', hit: true, box: [0, 0, 10, 10] }],
    attemptCount: 2,
    operations: [],
    clicks: [],
    captures: [],
    final: 'end',
    recognition: [],
    unavailable: [],
    unsupportedActions: [],
    frameHashes: { start: H('a'), end: H('b') },
    options: { allowMissingResources: false },
    status: 'passed',
    passed: true,
    failures: [],
    issues: [],
  };
  const result = { ...base, ...overrides, scenario };
  result.revision = overrides.revision ?? sha(JSON.stringify(scenario));
  return result;
}

const failedPatch = () => ({
  status: 'failed', passed: false, final: 'start', nodes: ['Entry'],
  transitions: [], executions: [execution('Entry')],
  failures: ['预期结束于 end，实际为 start'], issues: [{ code: 'final-frame', expected: 'end', actual: 'start' }],
});

const collection = (entries, scope) => ({
  schema: 'maa-scenario-run/1', version: '6.1.0-rc.1', ...(scope && { scope }),
  passed: entries.every(([, r]) => r.status === 'passed'),
  results: entries.map(([id, result]) => ({ ...result, id })),
});
const scope = (ids, selected = ids) => ({ catalog: ids, selected });

test('identical reports: only core verdict fields, no derived flags or firstDifference', () => {
  const diff = compareScenarios(make(), make());
  assert.equal(diff.schema, 'maa-scenario-diff/2');
  assert.equal(diff.changed, false);
  assert.deepEqual(diff.summary, {
    compared: 1, unchanged: 1, regression: 0, fixed: 0,
    behaviorChange: 0, testabilityChange: 0, inconclusive: 0,
  });
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.notRun, []);
  assert.equal(diff.coverage.before, null);
  assert.equal(diff.environment.framework.changed, false);
  assert.equal(diff.environment.resource.changed, false);
  const item = only(diff);
  assert.deepEqual(Object.keys(item).sort(), ['caveats', 'differences', 'id', 'status', 'verdict']);
  assert.equal(item.verdict, 'unchanged');
  assert.deepEqual(item.caveats, []);
  assert.deepEqual(item.differences, {});
  assert.equal('firstDifference' in item, false);
  assert.equal('behaviorChanged' in item, false);
});

test('random coordinates inside the same region are unchanged; another region is a behavior change', () => {
  const click = (x, y, region = 0, to = 'end', matched = true) =>
    ({ op: 'click', x, y, from: 'start', to, matched, moved: matched, region, arg: { contact: 0 } });
  const swipe = (x1, y1, x2, y2, duration) =>
    ({ op: 'swipe', x: x2, y: y2, from: 'start', to: 'end', matched: true, moved: true, region: 0, arg: { x1, y1, x2, y2, duration } });
  const before = make({ operations: [click(41, 43), swipe(1, 2, 30, 30, 100)], clicks: [click(41, 43)] });
  const after = make({ operations: [click(12, 87), swipe(5, 9, 70, 70, 250)], clicks: [click(12, 87)] });
  assert.equal(compareScenarios(before, after).changed, false);
  const moved = only(compareScenarios(before, make({ operations: [click(10, 10, 1)] })));
  assert.equal(moved.verdict, 'behavior-change');
  assert.equal(moved.differences.operations.hunks[0].inserted[0].region, 1);
  assert.equal(compareScenarios(make({ operations: [click(20, 20)] }), make({ operations: [click(20, 20, null, 'start', false)] })).cases[0].verdict, 'behavior-change');
});

test('pass -> fail is regression, fail -> pass is fixed; both keep caveats empty', () => {
  const good = make(), bad = make(failedPatch());
  const regressed = compareScenarios(good, bad);
  assert.equal(regressed.changed, true);
  assert.equal(sum(regressed).regression, 1);
  assert.equal(sum(regressed).unchanged, 0);
  const item = only(regressed);
  assert.equal(item.verdict, 'regression');
  assert.equal(item.status.before, 'passed');
  assert.equal(item.status.after, 'failed');
  assert.deepEqual(item.caveats, []);
  assert.deepEqual(item.differences.final, { before: 'end', after: 'start' });
  assert.deepEqual(item.differences.nodes.hunks, [{ beforeIndex: 1, afterIndex: 1, removed: ['Finish'], inserted: [] }]);
  assert.deepEqual(item.differences.result.issues.added,
    [{ code: 'final-frame', expected: 'end', actual: 'start' }]);
  assert.equal(item.differences.attempts, undefined);
  const fixed = only(compareScenarios(bad, good));
  assert.equal(fixed.verdict, 'fixed');
  assert.deepEqual(fixed.caveats, []);
});

test('a changed branch or extra retry while both pass is behavior-change, with only hunks', () => {
  const transition = (to) => ({ from: 'Entry', to, list: 'next', completed: true, action: 'DoNothing' });
  const before = make({ nodes: ['Entry', 'A', 'Finish'], transitions: [transition('A'), transition('Finish')] });
  const after = make({ nodes: ['Entry', 'B', 'Finish'], transitions: [transition('B'), transition('Finish')] });
  const item = only(compareScenarios(before, after));
  assert.equal(item.verdict, 'behavior-change');
  assert.deepEqual(item.differences.nodes, { hunks: [
    { beforeIndex: 1, afterIndex: 1, removed: ['A'], inserted: ['B'] },
  ] });
  assert.equal('added' in item.differences.nodes, false);
  assert.equal('occurrences' in item.differences.nodes, false);
  const retry = only(compareScenarios(make({ nodes: ['Entry', 'Expand', 'Finish'] }),
    make({ nodes: ['Entry', 'Expand', 'Expand', 'Finish'] })));
  assert.equal(retry.verdict, 'behavior-change');
  assert.deepEqual(retry.differences.nodes.hunks, [{ beforeIndex: 2, afterIndex: 2, removed: [], inserted: ['Expand'] }]);
  const same = only(compareScenarios(make(), make()));
  assert.equal(same.verdict, 'unchanged');
});

test('next versus on_error to the same target stays a transition modification', () => {
  const before = make();
  const after = make({ transitions: [{ ...before.transitions[0], list: 'on_error' }] });
  const item = only(compareScenarios(before, after));
  assert.equal(item.verdict, 'behavior-change');
  assert.equal(item.differences.nodes, undefined);
  assert.equal(item.differences.transitions.hunks.length, 0);
  assert.deepEqual(item.differences.transitions.modified[0].fields, ['list']);
});

test('inserting an intermediate node is one insertion; final frame differences are reported directly', () => {
  const inserted = only(compareScenarios(make({ nodes: ['Entry', 'Expand', 'Finish'] }), make({ nodes: ['Entry', 'Noop', 'Expand', 'Finish'] })));
  assert.equal(inserted.verdict, 'behavior-change');
  assert.deepEqual(inserted.differences.nodes.hunks, [{ beforeIndex: 1, afterIndex: 1, removed: [], inserted: ['Noop'] }]);
  const final = only(compareScenarios(make(), make({ status: 'failed', passed: false, final: 'start',
    issues: [{ code: 'final-frame', expected: 'end', actual: 'start' }] })));
  assert.deepEqual(final.differences.final, { before: 'end', after: 'start' });
  assert.equal(final.verdict, 'regression');
});

test('screenshots, expectation and test input changes become structured caveats and block attribution', () => {
  const frameChanged = only(compareScenarios(make(), make({ frameHashes: { start: H('c'), end: H('b') } })));
  assert.equal(frameChanged.verdict, 'unchanged');
  assert.deepEqual(frameChanged.caveats, [{ code: 'frames', frame: 'start', change: 'changed' }]);
  const frameFailed = only(compareScenarios(make(), make({ ...failedPatch(), frameHashes: { start: H('c'), end: H('b') } })));
  assert.equal(frameFailed.verdict, 'inconclusive');
  assert.equal(frameFailed.caveats[0].code, 'frames');

  const scenario = baseScenario();
  scenario.expect = { ...scenario.expect, never: ['Unexpected'] };
  const expectation = only(compareScenarios(make(), make({ scenario, ...failedPatch() })));
  assert.equal(expectation.verdict, 'inconclusive');
  assert.deepEqual(expectation.caveats.find(c => c.code === 'expectation'),
    { code: 'expectation', field: 'never', before: [], after: ['Unexpected'] });

  const def = baseScenario();
  def.clicks[0].area = [31, 30, 30, 30];
  const definition = only(compareScenarios(make(), make({ scenario: def, ...failedPatch() })));
  assert.equal(definition.verdict, 'inconclusive');
  const caveat = definition.caveats.find(c => c.code === 'definition');
  assert.equal(caveat.field, 'clicks');
  assert.equal(caveat.after[0].area[0], 31);

  const entry = only(compareScenarios(make(), make({ entry: 'OtherEntry', ...failedPatch() })));
  assert.equal(entry.verdict, 'inconclusive');
  assert.deepEqual(entry.caveats.find(c => c.code === 'entry'), { code: 'entry', before: 'Entry', after: 'OtherEntry' });
  const framework = only(compareScenarios(make(), make({ framework: 'v6.2.0', ...failedPatch() })));
  assert.equal(framework.verdict, 'inconclusive');
  assert.deepEqual(framework.caveats.find(c => c.code === 'framework'), { code: 'framework', before: 'v6.1.0-rc.1', after: 'v6.2.0' });
  const resource = compareScenarios(make(), make({ resourceHash: 'res-2', ...failedPatch() }));
  assert.equal(only(resource).verdict, 'regression');
  assert.equal(resource.environment.resource.changed, true);
});

test('equivalent expectations compare equal without hashes; ordered milestones and inputs still matter', () => {
  const base = baseScenario();
  base.expect = {
    final: 'end', nodes: ['Entry', 'Finish'], never: ['A', 'B'],
    transitions: [{ from: 'Entry', to: 'Finish', first: true }, { from: 'Entry', to: 'Other' }],
    recognition: [{ frame: 'start', node: 'Enter', hit: true }, { frame: 'end', node: 'Exit', hit: false }],
  };
  const reordered = structuredClone(base);
  reordered.expect.never = ['B', 'A'];
  reordered.expect.transitions = [{ from: 'Entry', to: 'Other' }, { from: 'Entry', to: 'Finish', first: true }];
  reordered.expect.transitions[0].first = false;
  reordered.expect.recognition.reverse();
  const equal = only(compareScenarios(make({ scenario: base }), make({ scenario: reordered })));
  assert.deepEqual(equal.caveats, []);
  assert.equal(equal.verdict, 'unchanged');
  const ordered = structuredClone(base);
  ordered.expect.nodes = ['Finish', 'Entry'];
  const nodes = only(compareScenarios(make({ scenario: base }), make({ scenario: ordered })));
  assert.equal(nodes.caveats[0].field, 'nodes');
  assert.equal(nodes.verdict, 'unchanged');
  const inputs = structuredClone(base), reversed = structuredClone(base);
  inputs.expect.inputs = ['click', 'input_text'];
  reversed.expect.inputs = ['input_text', 'click'];
  assert.equal(only(compareScenarios(make({ scenario: inputs }), make({ scenario: reversed }))).caveats[0].field, 'inputs');
});

test('an options object without a boolean allowMissingResources is missing evidence', () => {
  const empty = make(); empty.options = {};
  const item = only(compareScenarios(make(), { ...empty, ...failedPatch() }));
  assert.equal(item.verdict, 'inconclusive');
  assert.deepEqual(item.caveats.find(c => c.code === 'evidence' && c.field === 'options'),
    { code: 'evidence', field: 'options', missing: 'after' });
  assert.equal(compareScenarios(make(), empty).changed, false);
});

test('allowMissingResources is a definition input', () => {
  const enabled = make();
  enabled.options = { allowMissingResources: true };
  const changed = only(compareScenarios(make(), { ...enabled, ...failedPatch() }));
  assert.equal(changed.verdict, 'inconclusive');
  assert.deepEqual(changed.caveats.find(c => c.code === 'definition'),
    { code: 'definition', field: 'allowMissingResources', before: false, after: true });
  assert.equal(compareScenarios(make(), make()).changed, false);
});

test('added, removed and not-run are collection facts, not verdicts', () => {
  const a = make(), b = make();
  const full = collection([['a', a], ['b', b]], scope(['a', 'b']));
  const afterA = collection([['a', a]], scope(['a', 'b'], ['a']));
  const partial = compareScenarios(full, afterA);
  assert.equal(partial.changed, false);
  assert.deepEqual(partial.notRun, [{ id: 'b', missing: 'after' }]);
  assert.deepEqual(partial.added, []);
  assert.deepEqual(partial.removed, []);
  assert.deepEqual(partial.cases.map(item => item.id), ['a']);
  assert.deepEqual(sum(partial), { compared: 1, unchanged: 1, regression: 0, fixed: 0, behaviorChange: 0, testabilityChange: 0, inconclusive: 0 });
  assert.equal(partial.coverage.after.partial, true);
  assert.equal(partial.coverage.before.partial, false);
  const beforePartial = compareScenarios(afterA, full);
  assert.deepEqual(beforePartial.notRun, [{ id: 'b', missing: 'before' }]);
  assert.equal(compareScenarios(collection([['a', a]], scope(['a'])), full).added[0], 'b');
  assert.deepEqual(compareScenarios(full, collection([['a', a]], scope(['a']))).removed, ['b']);
  assert.equal(compareScenarios(full, collection([['a', a]], scope(['a']))).changed, true);

  const filtered = compareScenarios(full, full, { cases: ['b'] });
  assert.deepEqual(filtered.cases.map(item => item.id), ['b']);
  assert.equal(filtered.summary.compared, 1);
  assert.throws(() => compareScenarios(full, full, { cases: ['missing'] }), /没有匹配的测试用例/);
  assert.throws(() => compareScenarios(full, full, { cases: [] }), /没有匹配的测试用例/);
  // With no common case compared, the count is explicit rather than implied.
  const disjoint = compareScenarios(collection([['a', a]], scope(['a'])), collection([['b', b]], scope(['b'])));
  assert.equal(disjoint.summary.compared, 0);
  assert.deepEqual(disjoint.added, ['b']);
  assert.deepEqual(disjoint.removed, ['a']);
  assert.equal(disjoint.changed, true);
});

test('untestable and error are testability changes, never regression or fixed', () => {
  const reason = '缺少 OCR 模型 rec.onnx / keys.txt（model/ocr）';
  const untestable = make({
    status: 'untestable', passed: false,
    unavailable: [{ node: 'Textual', reason }],
    issues: [{ code: 'unavailable', node: 'Textual', reason }],
  });
  const item = only(compareScenarios(make(), untestable));
  assert.equal(item.verdict, 'testability-change');
  assert.deepEqual(item.caveats, []);
  assert.deepEqual(item.differences.availability.unavailable.added, [{ node: 'Textual', reason }]);
  assert.equal(only(compareScenarios(untestable, make())).verdict, 'testability-change');
  const both = only(compareScenarios(untestable, { ...untestable,
    operations: [{ op: 'input_text', from: 'start', to: 'start', arg: { text: 'x' } }] }));
  assert.equal(both.verdict, 'testability-change');
  assert.ok(both.differences.operations);
  const errors = (log) => collection([['e', { id: 'e', status: 'error', passed: false, error: 'agent 启动失败：' + log }]], scope(['e']));
  const sameError = compareScenarios(errors('/tmp/a/maafw-test-agent-123-0.log'), errors('/tmp/b/maafw-test-agent-9999-4.log'));
  assert.equal(only(sameError).verdict, 'unchanged');
  assert.equal(compareScenarios(collection([['e', make()]], scope(['e'])), errors('/tmp/a/x.log')).cases[0].verdict, 'testability-change');
});

test('missing evidence is a caveat, never a fabricated difference', () => {
  const noOptions = make(); delete noOptions.options;
  const options = only(compareScenarios(make(), noOptions));
  assert.equal(options.verdict, 'unchanged');
  assert.deepEqual(options.caveats, [{ code: 'evidence', field: 'options', missing: 'after' }]);
  const noScenario = make(); delete noScenario.scenario;
  const scenario = only(compareScenarios(make(), { ...noScenario, ...failedPatch() }));
  assert.equal(scenario.verdict, 'inconclusive');
  assert.deepEqual(scenario.caveats.find(c => c.code === 'evidence'), { code: 'evidence', field: 'scenario', missing: 'after' });

  const noHashes = make(); delete noHashes.frameHashes;
  assert.deepEqual(only(compareScenarios(make(), noHashes)).caveats,
    [{ code: 'evidence', field: 'frames', side: 'after', missing: 'all' }]);
  const emptyHashes = make({ frameHashes: {} });
  assert.equal(only(compareScenarios(make(), emptyHashes)).verdict, 'unchanged');
  assert.equal(only(compareScenarios(make(), emptyHashes)).caveats[0].code, 'evidence');
  const partial = make({ frameHashes: { start: H('a') } });
  assert.deepEqual(only(compareScenarios(make(), partial)).caveats,
    [{ code: 'evidence', field: 'frames', side: 'after', missing: ['end'] }]);

  for (const field of ['engineOk', 'rawStatus']) {
    const missing = make(); delete missing[field];
    const missingItem = only(compareScenarios(make(), missing));
    assert.equal(missingItem.verdict, 'unchanged');
    assert.deepEqual(missingItem.caveats, [{ code: 'evidence', field, missing: 'after' }]);
    assert.deepEqual(missingItem.differences, {});
  }
  const noIssues = make(); delete noIssues.issues;
  const issueItem = only(compareScenarios(make({ issues: [{ code: 'final-frame' }] }), { ...noIssues, status: 'failed', passed: false }));
  assert.equal(issueItem.verdict, 'inconclusive');
  assert.deepEqual(issueItem.caveats.find(c => c.field === 'issues'), { code: 'evidence', field: 'issues', missing: 'after' });
  assert.equal(issueItem.differences.result, undefined);

  const noFinal = make(); delete noFinal.final;
  assert.deepEqual(only(compareScenarios(make(), noFinal)).caveats, [{ code: 'evidence', field: 'final', missing: 'after' }]);
  const noOps = make(); delete noOps.operations;
  assert.deepEqual(only(compareScenarios(make(), noOps)).caveats, [{ code: 'evidence', field: 'operations', missing: 'after' }]);
});

test('current-format pointer operations must carry a region consistent with matched', () => {
  const click = (x, y, region, matched = true) => ({
    op: 'click', x, y, from: matched ? 'start' : 'start', to: matched ? 'end' : 'start',
    matched, moved: matched, ...(region === undefined ? {} : { region }),
  });
  assert.throws(() => compareScenarios(make({ operations: [click(10, 10)] }), make()), /operations\[0\].*region/);
  assert.throws(() => compareScenarios(make({ operations: [click(10, 10, -1)] }), make()), /operations\[0\].*region/);
  assert.throws(() => compareScenarios(make({ operations: [click(10, 10, null, true)] }), make()), /operations\[0\].*region/);
  assert.throws(() => compareScenarios(make({ operations: [click(10, 10, 1, false)] }), make()), /operations\[0\].*region/);
  // A recorded region is compared; null is valid only for an unmatched pointer.
  const withRegion = make({ operations: [click(10, 10, 0)] });
  assert.equal(compareScenarios(withRegion, make({ operations: [click(50, 10, 0)] })).changed, false);
  assert.equal(only(compareScenarios(withRegion, make({ operations: [click(50, 10, 1)] }))).verdict, 'behavior-change');
  const missed = make({ operations: [click(10, 10, null, false)] });
  assert.equal(compareScenarios(missed, make({ operations: [click(20, 20, null, false)] })).changed, false);
});

test('recognition probes compare hit, text and error; box and score are evidence only', () => {
  const probe = { frame: 'start', node: 'Enter', hit: true, box: [1, 2, 3, 4], text: '生产', score: 0.9 };
  const before = make({ recognition: [probe] });
  assert.equal(compareScenarios(before, make({ recognition: [{ ...probe, box: [2, 3, 3, 4], score: 0.81 }] })).changed, false);
  const changed = make({
    status: 'failed', passed: false,
    recognition: [{ ...probe, hit: false, text: null, box: null }],
    issues: [{ code: 'recognition-result', frame: 'start', node: 'Enter' }],
  });
  const item = only(compareScenarios(before, changed));
  assert.equal(item.verdict, 'regression');
  assert.deepEqual(Object.keys(item.differences.recognition.changed[0].fields).sort(), ['hit', 'text']);
  const added = only(compareScenarios(before, make({ recognition: [probe, { frame: 'end', node: 'Other', hit: true, box: [0, 0, 1, 1] }] })));
  assert.deepEqual(added.differences.recognition.added[0], { frame: 'end', node: 'Other', hit: true, text: null, error: null });
  assert.equal(only(compareScenarios(before, make({ recognition: [] }))).differences.recognition.removed.length, 1);
});

test('transitions, attempts and recognition box shifts alone do not change behavior', () => {
  const transitions = box => make({ transitions: [{ from: 'Entry', to: 'Finish', list: 'next', completed: true, action: 'DoNothing', box }] });
  assert.equal(compareScenarios(transitions([0, 0, 10, 10]), transitions([1, 1, 10, 10])).changed, false);
  const attempts = box => make({ attempts: [{ node: 'Entry', hit: true, box }, { node: 'Finish', hit: true, box }] });
  assert.equal(compareScenarios(attempts([0, 0, 10, 10]), attempts([0, 0, 9, 9])).changed, false);
  const many = count => make({
    attemptCount: count,
    attempts: Array.from({ length: Math.min(count, 100) }, (_, i) => ({ node: 'Probe' + i, hit: false, box: [0, 0, 4, 4] })),
  });
  const attemptNoise = only(compareScenarios(many(150), many(151)));
  assert.equal(attemptNoise.verdict, 'unchanged');
  assert.deepEqual(attemptNoise.differences, {});
  assert.deepEqual(attemptNoise.caveats, []);
  // A missed candidate that changes no node/input/final frame is not behavior either.
  const missed = make({ attempts: [{ node: 'Entry', hit: true }, { node: 'Miss', hit: false }, { node: 'Finish', hit: true }], attemptCount: 3 });
  assert.equal(compareScenarios(make(), missed).changed, false);
});

test('non-pointer input payloads are compared', () => {
  const typed = text => ({ op: 'input_text', from: 'start', to: 'start', arg: { text } });
  const key = keycode => ({ op: 'click_key', from: 'start', to: 'start', arg: { keycode } });
  assert.equal(compareScenarios(make({ operations: [typed('hello'), key(4)] }), make({ operations: [typed('hello'), key(4)] })).changed, false);
  const item = only(compareScenarios(make({ operations: [typed('hello')] }), make({ operations: [typed('world')] })));
  assert.equal(item.verdict, 'behavior-change');
  assert.equal(item.differences.operations.hunks[0].removed[0].arg.text, 'hello');
  assert.equal(item.differences.operations.hunks[0].inserted[0].arg.text, 'world');
  assert.equal('counts' in item.differences.operations, false);
});

test('actions from a subtask are compared in executions; random task and action ids are noise', () => {
  const base = make();
  const withSubtask = make({ executions: [
    execution('Entry'),
    { taskId: '999', actionId: '888', nodeId: '777', node: 'Forbidden', action: 'InputText', completed: true },
    execution('Finish'),
  ] });
  const item = only(compareScenarios(base, withSubtask));
  assert.equal(item.verdict, 'behavior-change');
  assert.deepEqual(item.differences.executions.hunks[0].inserted[0], { node: 'Forbidden', action: 'InputText', completed: true, main: false });
  const renumbered = make({ taskId: '999999', executions: [
    { ...execution('Entry'), taskId: '999999' }, { ...execution('Finish'), taskId: '999999' },
  ] });
  assert.equal(compareScenarios(base, renumbered).changed, false);
  // Moving an action from the main task to a subtask is a behavior change.
  const moved = make({ executions: [{ ...execution('Entry'), taskId: '999' }, execution('Finish')] });
  const movedItem = only(compareScenarios(base, moved));
  assert.equal(movedItem.verdict, 'behavior-change');
  assert.equal(movedItem.differences.executions.hunks[0].removed[0].main, true);
  assert.equal(movedItem.differences.executions.hunks[0].inserted[0].main, false);
});

test('duplicate nodes and loops align by hunks without cascading differences', () => {
  const loopBefore = make({ nodes: ['A', 'B', 'A', 'B', 'C'] });
  const loopAfter = make({ nodes: ['A', 'B', 'C'] });
  const removed = only(compareScenarios(loopBefore, loopAfter));
  assert.deepEqual(removed.differences.nodes.hunks, [{ beforeIndex: 2, afterIndex: 2, removed: ['A', 'B'], inserted: [] }]);
  const added = only(compareScenarios(loopAfter, loopBefore));
  assert.deepEqual(added.differences.nodes.hunks, [{ beforeIndex: 2, afterIndex: 2, removed: [], inserted: ['A', 'B'] }]);
  const duplicate = only(compareScenarios(make(), make({ nodes: ['Entry', 'Finish', 'Finish'] })));
  assert.deepEqual(duplicate.differences.nodes.hunks, [{ beforeIndex: 2, afterIndex: 2, removed: [], inserted: ['Finish'] }]);
});

test('invalid reports are rejected with the side named; collections require a valid scope', () => {
  assert.throws(() => compareScenarios(null, make()), /before/);
  assert.throws(() => compareScenarios(make(), {}), /after/);
  assert.throws(() => compareScenarios({ schema: 'other/1' }, make()), /before/);
  assert.throws(() => compareScenarios(make({ status: 'bogus' }), make()), /unknown result status/);
  const noStatus = make(); delete noStatus.status;
  assert.throws(() => compareScenarios(noStatus, make()), /result needs a status/);
  assert.throws(() => compareScenarios(make({ operations: [null] }), make()), /operations\[0\].*operation/);
  assert.throws(() => compareScenarios(make({ operations: 'none' }), make()), /operations must be a list/);
  assert.throws(() => compareScenarios(make({ nodes: [null] }), make()), /nodes\[0\]/);
  const badClicks = make(); badClicks.scenario.clicks = [null];
  assert.throws(() => compareScenarios(badClicks, make()), /clicks\[0\].*expected a mapping/);
  const badRecognition = make(); badRecognition.scenario.expect.recognition = [null];
  assert.throws(() => compareScenarios(badRecognition, make()), /recognition\[0\].*expected a mapping/);
  const noTask = make(); delete noTask.taskId;
  assert.throws(() => compareScenarios(noTask, make()), /executions need a top-level taskId/);
  const noExecutionTask = make();
  delete noExecutionTask.executions[0].taskId;
  assert.throws(() => compareScenarios(noExecutionTask, make()), /executions\[0\] needs a taskId/);
  const noScope = collection([['a', make()]]);
  assert.throws(() => compareScenarios(noScope, noScope), /batch report needs a scope/);
  const dup = { ...collection([['a', make()], ['a', make()]], scope(['a'])) };
  assert.throws(() => compareScenarios(dup, dup), /duplicate case a/);
  const badScope = collection([['a', make()]], { catalog: ['a', 'b'], selected: ['c'] });
  assert.throws(() => compareScenarios(badScope, badScope), /selected case is not in catalog/);
  const missingResult = collection([['a', make()]], { catalog: ['a', 'b'], selected: ['a', 'b'] });
  assert.throws(() => compareScenarios(missingResult, missingResult), /selected case has no result: b/);
  const outside = collection([['a', make()], ['b', make()]], scope(['a']));
  assert.throws(() => compareScenarios(outside, outside), /result is outside the selected scope: b/);
  assert.throws(() => compareScenarios(make(), make(), { unknown: true }), /unknown option/);
  assert.throws(() => compareScenarios(make(), make(), { cases: 'a' }), /options.cases/);
  assert.throws(() => compareScenarios(make({ id: 'first' }), make({ id: 'second' })), /用例 ID 不一致/);
  assert.equal(compareScenarios(make({ id: 'same' }), make({ id: 'same' })).cases[0].id, 'same');
});

test('a single scenario result has no coverage but still compares', () => {
  const diff = compareScenarios(make({ id: 'x' }), make({ id: 'x' }));
  assert.equal(diff.coverage.before, null);
  assert.equal(diff.cases[0].id, 'x');
  assert.equal(diff.summary.compared, 1);
});

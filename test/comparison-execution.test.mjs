import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { compareScenarios, runScenario } from '@windsland52/maafw-test/scenario';

function png(pixel, paint) {
  const uint = n => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; };
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    return Buffer.concat([uint(data.length), body, uint(crc32(body))]);
  };
  const pixels = Buffer.alloc(385 * 96, pixel);
  for (let y = 0; y < 96; y++) pixels[y * 385] = 0;
  paint?.(pixels);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([uint(128), uint(96), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

const WHITE = [255, 255, 255];
const white = { recognition: 'ColorMatch', method: 4, lower: WHITE, upper: WHITE, count: 100 };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'maafw-test compare e2e '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  mkdirSync(join(dir, 'pipeline'));
  mkdirSync(join(dir, 'frames'));
  const files = { light: join(dir, 'frames', 'light.png'), dark: join(dir, 'frames', 'dark.png') };
  writeFileSync(files.light, png(255));
  writeFileSync(files.dark, png(0));
  const write = pipeline => {
    const normalized = {};
    for (const [name, node] of Object.entries(pipeline)) {
      normalized[name] = { pre_delay: 0, post_delay: 0, timeout: 500, ...node };
    }
    writeFileSync(join(dir, 'pipeline', 'test.json'), JSON.stringify(normalized));
  };
  const run = async (pipeline, scenario = defaultScenario()) => {
    write(pipeline);
    return runScenario({ entry: 'Entry', frames: files, bundles: [dir], scenario });
  };
  return { dir, files, write, run };
}

const defaultScenario = () => ({
  start: 'light', stopAfter: ['Finish'],
  expect: { final: 'light', nodes: ['Entry', 'Finish'] },
});

function passing() {
  return { Entry: { next: ['Finish'] }, Finish: { ...white, next: [] } };
}

const clean = value => JSON.stringify(value);

test('e2e: identical, skipped node regression, fixed and resource-only change from real MaaFW runs', async t => {
  const { run, write } = fixture(t);
  const baseline = await run(passing());
  assert.equal(baseline.status, 'passed', clean(baseline.failures));
  assert.deepEqual(baseline.nodes, ['Entry', 'Finish']);
  assert.deepEqual(baseline.options, { allowMissingResources: false });
  assert.deepEqual(baseline.scenario, defaultScenario());
  assert.ok(Array.isArray(baseline.issues));

  const again = await run(passing());
  const identical = compareScenarios(baseline, again);
  assert.equal(identical.changed, false);
  assert.equal(identical.cases[0].verdict, 'unchanged');
  assert.deepEqual(identical.cases[0].differences, {});
  assert.equal(identical.environment.resource.changed, false);

  // Removing the required milestone from the actual path: pass -> fail.
  const skipped = await run({ Entry: { next: ['Other'] }, Other: {}, Finish: { ...white, next: [] } });
  assert.equal(skipped.engineOk, true);
  assert.equal(skipped.status, 'failed');
  assert.deepEqual(skipped.nodes, ['Entry', 'Other']);
  const regression = compareScenarios(baseline, skipped);
  const regressed = regression.cases[0];
  assert.equal(regressed.verdict, 'regression');
  assert.deepEqual(regressed.caveats, []);
  assert.deepEqual(regressed.differences.nodes.hunks, [
    { beforeIndex: 1, afterIndex: 1, removed: ['Finish'], inserted: ['Other'] },
  ]);
  assert.ok(regressed.differences.transitions.hunks.length > 0);
  assert.ok(regressed.differences.result.issues.added.some(issue => issue.code === 'node-order'));
  assert.equal(regression.environment.resource.changed, true);

  const fixed = compareScenarios(skipped, baseline).cases[0];
  assert.equal(fixed.verdict, 'fixed');
  assert.deepEqual(fixed.caveats, []);

  // A resource change that leaves behavior identical is reported as environment
  // evidence, not as a behavior change or a blocked comparison.
  const extended = await run({ ...passing(), Unused: { ...white, next: [] } });
  assert.equal(extended.status, 'passed');
  assert.notEqual(extended.resourceHash, baseline.resourceHash);
  const resourceOnly = compareScenarios(baseline, extended);
  assert.equal(resourceOnly.changed, false);
  assert.equal(resourceOnly.environment.resource.changed, true);
  assert.equal(resourceOnly.cases[0].verdict, 'unchanged');
  assert.deepEqual(resourceOnly.cases[0].caveats, []);
});

test('e2e: changed candidate priority takes another branch while both runs pass', async t => {
  const { run } = fixture(t);
  const branch = () => ({ ...white, next: ['Finish'] });
  const before = await run({ Entry: { next: ['BranchA', 'BranchB'] }, BranchA: branch(), BranchB: branch(),
    Finish: { ...white, next: [] } });
  const after = await run({ Entry: { next: ['BranchB', 'BranchA'] }, BranchA: branch(), BranchB: branch(),
    Finish: { ...white, next: [] } });
  assert.equal(before.status, 'passed', clean(before.failures));
  assert.equal(after.status, 'passed', clean(after.failures));
  assert.deepEqual(before.nodes, ['Entry', 'BranchA', 'Finish']);
  assert.deepEqual(after.nodes, ['Entry', 'BranchB', 'Finish']);
  const diff = compareScenarios(before, after);
  const item = diff.cases[0];
  assert.equal(item.verdict, 'behavior-change');
  assert.equal(item.status.before, 'passed');
  assert.equal(item.status.after, 'passed');
  assert.deepEqual(item.differences.nodes.hunks, [
    { beforeIndex: 1, afterIndex: 1, removed: ['BranchA'], inserted: ['BranchB'] },
  ]);
  assert.deepEqual(item.caveats, []);
  assert.equal(diff.summary.behaviorChange, 1);
});

test('e2e: an inserted JumpBack node and an extra retry remain passing behavior changes', async t => {
  const { run } = fixture(t);
  const plain = await run(passing());
  const inserted = await run({
    Entry: { next: ['[JumpBack]Expand', 'Finish'] }, Expand: { max_hit: 1 }, Finish: { ...white, next: [] },
  });
  const retried = await run({
    Entry: { next: ['[JumpBack]Expand', 'Finish'] }, Expand: { max_hit: 2 }, Finish: { ...white, next: [] },
  });
  assert.equal(inserted.status, 'passed', clean(inserted.failures));
  assert.equal(retried.status, 'passed', clean(retried.failures));
  assert.deepEqual(inserted.nodes, ['Entry', 'Expand', 'Finish']);
  assert.deepEqual(retried.nodes, ['Entry', 'Expand', 'Expand', 'Finish']);

  const one = compareScenarios(plain, inserted).cases[0];
  assert.equal(one.verdict, 'behavior-change');
  assert.deepEqual(one.differences.nodes.hunks, [
    { beforeIndex: 1, afterIndex: 1, removed: [], inserted: ['Expand'] },
  ]);
  assert.equal('occurrences' in one.differences.nodes, false);
  assert.equal('firstDifference' in one, false);

  const twice = compareScenarios(inserted, retried).cases[0];
  assert.equal(twice.verdict, 'behavior-change');
  assert.deepEqual(twice.differences.nodes.hunks, [
    { beforeIndex: 2, afterIndex: 2, removed: [], inserted: ['Expand'] },
  ]);
  assert.equal(twice.differences.attempts, undefined, 'an extra identical poll round is not a behavior change');
});

test('e2e: final screen change, untestable dependency, screenshot change and expectation change', async t => {
  const { run, files } = fixture(t);
  const finalScenario = {
    start: 'light', clicks: [{ from: 'light', area: [30, 30, 30, 30], to: 'dark' }], stopAfter: ['Finish'],
    expect: { final: 'dark', nodes: ['Entry', 'Finish'] },
  };
  const clicked = await run({
    Entry: { action: 'Click', target: [40, 40, 4, 4], next: ['Finish'] }, Finish: {},
  }, finalScenario);
  assert.equal(clicked.status, 'passed', clean(clicked.failures));
  assert.equal(clicked.final, 'dark');
  assert.equal(clicked.operations.length, 1);
  const noClick = await run({ Entry: { next: ['Finish'] }, Finish: {} }, finalScenario);
  assert.equal(noClick.status, 'failed');
  assert.equal(noClick.final, 'light');
  const finalDiff = compareScenarios(clicked, noClick).cases[0];
  assert.equal(finalDiff.verdict, 'regression');
  assert.deepEqual(finalDiff.differences.final, { before: 'dark', after: 'light' });
  assert.ok(finalDiff.differences.operations.hunks.length > 0);
  assert.ok(finalDiff.differences.result.issues.added.some(issue => issue.code === 'final-frame'));

  const baseline = await run(passing());
  assert.equal(baseline.status, 'passed');
  const missing = await run({
    Entry: { next: ['MissingTemplate', 'Finish'] },
    MissingTemplate: { recognition: { type: 'TemplateMatch', param: { template: 'none.png' } }, next: [] },
    Finish: { ...white, next: [] },
  });
  assert.equal(missing.engineOk, true);
  assert.equal(missing.status, 'untestable', clean(missing.failures));
  const missingDiff = compareScenarios(baseline, missing).cases[0];
  assert.equal(missingDiff.verdict, 'testability-change');
  assert.notEqual(missingDiff.verdict, 'regression');
  assert.deepEqual(missingDiff.differences.availability.unavailable.added,
    [{ node: 'MissingTemplate', reason: '缺少模板图片 none.png' }]);
  assert.deepEqual(missingDiff.caveats, []);

  // Same pipeline, same assertions, but the screenshot content changed.
  writeFileSync(files.light, png(255, pixels => { pixels[48 * 385 + 1 + 64 * 3] = 0; }));
  const shiftedFrame = await run(passing());
  assert.equal(shiftedFrame.status, 'passed', clean(shiftedFrame.failures));
  assert.notEqual(shiftedFrame.frameHashes.light, baseline.frameHashes.light);
  const frameDiff = compareScenarios(baseline, shiftedFrame);
  assert.equal(frameDiff.changed, false);
  assert.equal(frameDiff.cases[0].verdict, 'unchanged');
  assert.deepEqual(frameDiff.cases[0].caveats, [{ code: 'frames', frame: 'light', change: 'changed' }]);
  writeFileSync(files.light, png(255));

  // Same actual path, but a changed expectation makes the result fail. This is
  // a test-definition change, not evidence of a pipeline regression.
  const changedExpectation = { ...defaultScenario(),
    expect: { final: 'light', nodes: ['Entry', 'Finish', 'Finish'] } };
  const expectationResult = await run(passing(), changedExpectation);
  assert.equal(expectationResult.status, 'failed');
  const expectationDiff = compareScenarios(baseline, expectationResult).cases[0];
  assert.equal(expectationDiff.verdict, 'inconclusive');
  assert.notEqual(expectationDiff.verdict, 'regression');
  assert.ok(expectationDiff.caveats.some(caveat => caveat.code === 'expectation'));
  assert.equal(expectationDiff.status.before, 'passed');
  assert.equal(expectationDiff.status.after, 'failed');
});


test('e2e: editing the caller scenario cannot rewrite an earlier report snapshot', async t => {
  const { run } = fixture(t);
  const scenario = {
    start: 'light', stopAfter: ['Finish'],
    expect: { final: 'light', nodes: ['Entry', 'Finish'], clicks: 0 },
  };
  const before = await run(passing(), scenario);
  assert.equal(before.status, 'passed', clean(before.failures));
  const recorded = clean(before.scenario);
  scenario.expect.clicks = 1;
  const after = await run(passing(), scenario);
  assert.equal(after.status, 'failed');
  assert.equal(clean(before.scenario), recorded);
  assert.equal(before.scenario.expect.clicks, 0);
  const item = compareScenarios(before, after).cases[0];
  assert.equal(item.verdict, 'inconclusive');
  assert.ok(item.caveats.some(caveat => caveat.code === 'expectation' && caveat.field === 'clicks'));
  assert.notEqual(item.verdict, 'regression');
});

test('e2e: input and node differences are reported side by side without a global first pointer', async t => {
  const { run } = fixture(t);
  const scenario = { start: 'light', expect: { final: 'light' } };
  const before = await run({
    Entry: { action: 'InputText', input_text: '1', next: ['Middle'] },
    Middle: { next: ['End'] },
    End: {}, Else: {},
  }, scenario);
  const after = await run({
    Entry: { action: 'InputText', input_text: '2', next: ['Middle'] },
    Middle: { next: ['Else'] },
    End: {}, Else: {},
  }, scenario);
  assert.equal(before.status, 'passed', clean(before.failures));
  assert.equal(after.status, 'passed', clean(after.failures));
  assert.deepEqual(before.nodes, ['Entry', 'Middle', 'End']);
  assert.deepEqual(after.nodes, ['Entry', 'Middle', 'Else']);
  assert.equal('order' in before.operations[0], false);
  const item = compareScenarios(before, after).cases[0];
  assert.equal(item.verdict, 'behavior-change');
  assert.ok(item.differences.operations);
  assert.ok(item.differences.nodes);
  assert.equal('firstDifference' in item, false);
  assert.equal(item.differences.operations.hunks[0].removed[0].arg.text, '1');
  assert.equal(item.differences.operations.hunks[0].inserted[0].arg.text, '2');
});

test('e2e: different click regions to the same destination are a behavior change', async t => {
  const { run } = fixture(t);
  const scenario = {
    start: 'light',
    clicks: [
      { from: 'light', area: [0, 0, 40, 40], to: 'dark' },
      { from: 'light', area: [80, 0, 40, 40], to: 'dark' },
    ],
    stopAfter: ['Finish'],
    expect: { final: 'dark' },
  };
  const pipeline = target => ({
    Entry: { action: 'Click', target: [target, 10, 4, 4], next: ['Finish'] },
    Finish: {},
  });
  const before = await run(pipeline(10), scenario);
  const after = await run(pipeline(90), scenario);
  assert.equal(before.status, 'passed', clean(before.failures));
  assert.equal(after.status, 'passed', clean(after.failures));
  assert.equal(before.operations[0].from, 'light');
  assert.equal(before.operations[0].to, 'dark');
  assert.equal(before.operations[0].region, 0);
  assert.equal(after.operations[0].region, 1);
  const item = compareScenarios(before, after).cases[0];
  assert.equal(item.verdict, 'behavior-change');
  assert.deepEqual(item.differences.nodes, undefined);
  assert.equal(item.differences.operations.hunks[0].removed[0].region, 0);
  assert.equal(item.differences.operations.hunks[0].inserted[0].region, 1);
  assert.equal('firstDifference' in item, false);
});


test('e2e: an extra missed candidate stays in attempts evidence without changing the verdict', async t => {
  const { run } = fixture(t);
  const scenario = { start: 'light', expect: { final: 'light' } };
  const before = await run({ Entry: { next: ['Main'] }, Main: { next: [] } }, scenario);
  const after = await run({
    Entry: { next: ['Miss', 'Main'] },
    Miss: { recognition: 'ColorMatch', method: 4, lower: [0, 255, 0], upper: [0, 255, 0], count: 100 },
    Main: { next: [] },
  }, scenario);
  assert.equal(before.status, 'passed', clean(before.failures));
  assert.equal(after.status, 'passed', clean(after.failures));
  assert.deepEqual(before.nodes, ['Entry', 'Main']);
  assert.deepEqual(after.nodes, ['Entry', 'Main']);
  assert.ok(before.attempts.every(attempt => attempt.node !== 'Miss'));
  assert.ok(after.attempts.some(attempt => attempt.node === 'Miss' && attempt.hit === false));
  const item = compareScenarios(before, after).cases[0];
  assert.equal(item.verdict, 'unchanged');
  assert.equal(item.differences.attempts, undefined);
  assert.deepEqual(item.differences, {});
});

test('e2e: both runs untestable with changed InputText stay a testability change', async t => {
  const { run } = fixture(t);
  const scenario = { start: 'light', expect: { final: 'light' } };
  const pipeline = text => ({
    Entry: { next: ['MissingTemplate', 'Main'] },
    MissingTemplate: { recognition: { type: 'TemplateMatch', param: { template: 'none.png' } }, next: [] },
    Main: { action: 'InputText', input_text: text, next: [] },
  });
  const before = await run(pipeline('1'), scenario);
  const after = await run(pipeline('2'), scenario);
  assert.equal(before.status, 'untestable', clean(before.failures));
  assert.equal(after.status, 'untestable', clean(after.failures));
  assert.deepEqual(before.unavailable, [{ node: 'MissingTemplate', reason: '缺少模板图片 none.png' }]);
  const item = compareScenarios(before, after).cases[0];
  assert.equal(item.verdict, 'testability-change');
  assert.ok(item.differences.operations);
  assert.equal(item.differences.availability, undefined);
  assert.deepEqual(item.caveats, []);
  assert.equal(item.differences.operations.hunks[0].removed[0].arg.text, '1');
  assert.equal(item.differences.operations.hunks[0].inserted[0].arg.text, '2');
});


test('e2e: repeated runs of the same timeout/on_error scenario stay unchanged despite polling jitter', async t => {
  const { run } = fixture(t);
  const pipeline = {
    Entry: { next: ['Wait'], on_error: ['After'], timeout: 500, rate_limit: 50 },
    Wait: { recognition: 'ColorMatch', method: 4, lower: [0, 255, 0], upper: [0, 255, 0], count: 100,
      next: [] },
    After: { next: [] },
  };
  const scenario = { start: 'light', expect: { final: 'light' } };
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const result = await run(pipeline, scenario);
    assert.equal(result.status, 'passed', clean(result.failures));
    runs.push(result);
  }
  for (let i = 1; i < runs.length; i++) {
    const diff = compareScenarios(runs[0], runs[i]);
    assert.equal(diff.changed, false, clean(diff));
    assert.equal(diff.cases[0].verdict, 'unchanged');
    assert.equal(diff.cases[0].differences.attempts, undefined);
  }
  assert.ok(runs.every(result => result.attemptCount === result.attempts.length));
  assert.ok(runs.every(result => {
    const polls = result.attempts.filter(attempt => attempt.node === 'Wait');
    return polls.length > 2 && polls.every(attempt => attempt.hit === false);
  }));
  assert.deepEqual(runs.map(result => result.nodes), runs.map(() => ['Entry', 'After']));
  assert.ok(runs.every(result => result.transitions[0].list === 'on_error'));
});

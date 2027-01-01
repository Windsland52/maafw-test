import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { evaluateScenario, parseCases, runScenario } from '@windsland52/maafw-test/scenario';

const sample = readFileSync(new URL('../examples/wilderness.cases.yaml', import.meta.url), 'utf8');

test('bad scenarios are rejected before starting the framework', () => {
  for (const [from, to, pattern] of [
    ['0, 600, 118', '0, 600, 0', /area/],
    ['from: bar', 'from: unknown', /unreachable/],
    ['final: inside', 'final: missing', /unreachable/],
    ['clicks: 1', 'clicks: -1', /non-negative/],
    ['never: [ExpandProduct]', 'never: [EnterProduct]', /forbidden/],
    ['frame: bar', 'frame: elsewhere', /unreachable frame/],
    ['frame: bar', 'source: bar', /unknown field/],
    ['list: next', 'list: typo', /list/],
    ['never: [ExpandProduct]', 'never: [WildernessProductTask]', /forbidden/],
    ['stopAfter:', 'script:', /unknown field/],
  ]) assert.throws(() => parseCases(sample.replace(from, to)), pattern);
});

test('milestones permit intermediate nodes but require order and engine success', () => {
  const scenario = { expect: { nodes: ['A', 'B', 'A'], final: 'end' } };
  const observed = { engineOk: true, nodes: ['A', 'C', 'B', 'A'], final: 'end', clicks: [] };
  assert.equal(evaluateScenario(scenario, observed).passed, true);
  assert.equal(evaluateScenario(scenario, { ...observed, nodes: ['A', 'A', 'B'] }).passed, false);
  assert.equal(evaluateScenario(scenario, { ...observed, engineOk: false }).passed, false);
});

test('decisions can be asserted independently but require an unambiguous frame and successful action', () => {
  const a = { from: 'Entry', to: 'Open' }, b = { from: 'Entry', to: 'Enter' };
  const expect = { final: 'end', transitions: [{ ...b, frame: 'page' }, a] };
  const result = { engineOk: true, final: 'end', clicks: [], nodes: ['Entry', 'Open', 'Enter'] };
  const evaluate = transitions => evaluateScenario({ expect }, { ...result, transitions });
  const seen = [{ ...a, completed: true }, { ...b, matchingFrames: ['page'], completed: true }];
  assert.equal(evaluate(seen).passed, true);
  assert.equal(evaluate([seen[0], { ...seen[1], matchingFrames: [] }]).status, 'untestable');
  assert.equal(evaluate([seen[0], { ...seen[1], matchingFrames: ['another'] }]).status, 'failed');
  for (const change of [{ matchingFrames: ['page', 'twin'] }, { matchingFrames: [] }, { matchingFrames: undefined },
    { completed: false }, { from: 'Open' }]) {
    assert.equal(evaluate([seen[0], { ...seen[1], ...change }]).passed, false);
  }
  assert.equal(evaluate().passed, false);
});

// Tiny monochrome test images keep native control-flow tests independent of OCR models.
function solid(pixel) {
  const uint = n => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; };
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    return Buffer.concat([uint(data.length), body, uint(crc32(body))]);
  };
  const pixels = Buffer.alloc(385 * 96, pixel);
  for (let y = 0; y < 96; y++) pixels[y * 385] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([uint(128), uint(96), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'maafw-test scenario '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  const files = { bar: join(dir, 'bar.png'), products: join(dir, 'products.png') };
  writeFileSync(files.bar, solid(0));
  writeFileSync(files.products, solid(255));
  const white = [255, 255, 255];
  const click = { action: 'Click', target: [40, 40, 4, 4] };
  const pipeline = {
    Entry: { anchor: { Result: 'Finish' }, next: ['Enter', '[JumpBack]Expand'] },
    Expand: { ...click, max_hit: 3 },
    Enter: { recognition: 'ColorMatch', method: 4, lower: white, upper: white, count: 100, next: ['[Anchor]Result'] },
    Finish: { next: ['Unwanted'] },
    Unwanted: {},
  };
  for (const node of Object.values(pipeline)) Object.assign(node, { pre_delay: 0, post_delay: 0, timeout: 500 });
  mkdirSync(join(dir, 'pipeline'));
  const write = () => writeFileSync(join(dir, 'pipeline/test.json'), JSON.stringify(pipeline));
  write();
  const scenario = { start: 'bar', clicks: [{ from: 'bar', area: [30, 30, 30, 30], to: 'products' }],
    stopAfter: ['Finish'], expect: { final: 'products', nodes: ['Expand', 'Enter', 'Finish'], never: ['Unwanted'], clicks: 1 } };
  const run = (opts = {}) => runScenario({ scenario, entry: 'Entry', frames: files, bundles: [dir], ...opts });
  return { dir, run, write, pipeline, scenario, files };
}

test('independent MaaFW recognition uses specified frames without adding actions or attempts', async t => {
  const { run, scenario } = fixture(t);
  scenario.expect.recognition = [
    { frame: 'bar', node: 'Enter', hit: false },
    { frame: 'products', node: 'Enter', hit: true, box: [0, 0, 128, 96] },
    { frame: 'products', node: 'Expand', hit: true },
  ];
  const result = await run();
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.recognition.map(r => r.hit), [false, true, true]);
  assert.equal(result.clicks.length, 1);
  assert.equal(result.attempts.filter(r => r.node === 'Expand').length, 1);
  assert.deepEqual(result.nodes, ['Entry', 'Expand', 'Enter', 'Finish']);
});

test('a missing Custom recognizer cannot count as a negative sample', async t => {
  const { run, scenario, write, pipeline } = fixture(t);
  pipeline.Unknown = { recognition: 'Custom', custom_recognition: 'not-loaded' };
  write();
  scenario.expect.recognition = [{ frame: 'bar', node: 'Unknown', hit: false }];
  await assert.rejects(run(), /Unknown.*Custom/);
});

test('unregistered Custom candidates invalidate a fallback even without explicit probes', async t => {
  const { run, scenario, write, pipeline } = fixture(t);
  pipeline.Unknown = { recognition: 'Custom', custom_recognition: 'not-loaded' };
  pipeline.Entry.next.unshift('Unknown');
  write();
  for (const allowMissingResources of [false, true]) {
    const result = await run({ scenario, allowMissingResources });
    assert.equal(result.engineOk, true);
    assert.equal(result.passed, false);
    assert.equal(result.status, 'untestable');
    assert.equal(result.unavailable[0].node, 'Unknown');
    assert.match(result.unavailable[0].reason, /Custom.*not-loaded/);
  }
  pipeline.Entry.next = ['Enter', 'Unknown'];
  write();
  const untouched = await run({ scenario: { start: 'products', stopAfter: ['Finish'], expect: { final: 'products' } } });
  assert.equal(untouched.status, 'passed');
});

test('next and on_error to the same target are distinguishable in actual replay', async t => {
  const { run, write, pipeline } = fixture(t);
  const step = { from: 'Entry', to: 'Finish', list: 'next', first: true };
  const scenario = { start: 'bar', stopAfter: ['Finish'], expect: { final: 'bar', transitions: [step] } };
  pipeline.Entry = { next: ['Finish'], pre_delay: 0, post_delay: 0 };
  write();
  const normal = await run({ scenario });
  assert.equal(normal.transitions[0].list, 'next');
  assert.equal(normal.status, 'passed');
  pipeline.Entry = { ...pipeline.Entry, next: ['Enter'], on_error: ['Finish'], timeout: 50 };
  write();
  const recovered = await run({ scenario });
  assert.equal(recovered.engineOk, true);
  assert.equal(recovered.transitions[0].list, 'on_error');
  assert.equal(recovered.status, 'failed');
  assert.match(recovered.failures.join(), /next.*on_error/);
  for (const first of [true, false]) {
    const check = (list, transitions = recovered.transitions) => evaluateScenario({
      expect: { final: 'bar', transitions: [{ ...step, first, list }] },
    }, { ...recovered, transitions });
    assert.equal(check('on_error').passed, true);
    assert.equal(check(undefined).passed, true);
    assert.equal(check('next').passed, false);
    assert.equal(check('next', [{ ...normal.transitions[0], list: undefined }]).status, 'untestable');
    assert.equal(check('next', [...recovered.transitions, ...normal.transitions]).passed, !first);
  }
});

test('MaaFW drives clicks, JumpBack, Anchor and stopAfter. Removing JumpBack is a false green', async t => {
  const { run, write, pipeline } = fixture(t);
  const good = await run();
  assert.equal(good.passed, true, JSON.stringify(good));
  assert.ok(good.captures.some(c => c.frame === 'bar' && c.afterInputs === 0));
  assert.ok(good.captures.some(c => c.frame === 'products' && c.afterInputs === 1));
  assert.deepEqual(good.nodes, ['Entry', 'Expand', 'Enter', 'Finish']);
  assert.deepEqual(good.transitions.map(t => [t.from, t.to]), [['Entry', 'Expand'], ['Entry', 'Enter'], ['Enter', 'Finish']]);
  assert.deepEqual(good.transitions[1].matchingFrames, ['products']);
  assert.deepEqual(good.attempts.filter(a => a.node === 'Enter').map(a => [a.hit, a.matchingFrames]),
    [[false, ['bar']], [true, ['products']]]);
  assert.match(good.frameHashes.bar, /^[a-f0-9]{64}$/);
  pipeline.Entry.next[1] = 'Expand';
  write();
  const bad = await run();
  assert.equal(bad.engineOk, true);
  assert.equal(bad.passed, false);
  assert.equal(bad.final, good.final);
  assert.match(bad.failures.join(' '), /Enter/);
});

test('a direct link replacing JumpBack can keep every milestone and click but changes the decision owner', async t => {
  const { run, write, pipeline, scenario } = fixture(t);
  scenario.expect.transitions = [{ from: 'Entry', frame: 'products', to: 'Enter' }];
  const original = await run();
  assert.equal(original.passed, true);
  pipeline.Entry.next[1] = 'Expand';
  pipeline.Expand.next = ['Enter'];
  write();
  const changed = await run();
  assert.equal(changed.engineOk, true);
  assert.deepEqual(changed.nodes, original.nodes);
  assert.equal(changed.final, original.final);
  assert.equal(changed.clicks.length, original.clicks.length);
  assert.equal(changed.transitions[1].from, 'Expand');
  assert.equal(changed.passed, false);
  assert.match(changed.failures.join(' '), /products.*Entry → Enter.*Expand → Enter/);
});

test('incorrect candidate priority is caught even when max_hit lets the task eventually finish', async t => {
  const { run, write, pipeline } = fixture(t);
  const scenario = { start: 'products', stopAfter: ['Finish'], expect: { final: 'products', never: ['Expand'], clicks: 0 } };
  assert.equal((await run({ scenario })).passed, true);
  pipeline.Entry.next.reverse();
  write();
  const bad = await run({ scenario });
  assert.equal(bad.engineOk, true);
  assert.equal(bad.passed, false);
  assert.equal(bad.clicks.length, 3);
  assert.ok(bad.clicks.every(c => !c.matched));
  assert.match(bad.failures.join(' '), /Expand/);
});

test('a later correct choice cannot satisfy a first-choice or no-input guard', async t => {
  const { run, write, pipeline } = fixture(t);
  const match = { recognition: 'ColorMatch', method: 4, lower: [0, 0, 0], upper: [255, 255, 255], count: 1,
    pre_delay: 0, post_delay: 0, timeout: 500 };
  pipeline.Entry = { next: ['[JumpBack]Wrong', 'Finish'], pre_delay: 0, post_delay: 0 };
  pipeline.Wrong = { ...match, action: 'InputText', input_text: 'unexpected', max_hit: 1 };
  pipeline.Finish = match;
  write();
  const choice = { from: 'Entry', frame: 'bar', to: 'Finish' };
  const expect = { final: 'bar', nodes: ['Entry', 'Finish'], clicks: 0, inputs: [], transitions: [{ ...choice, first: true }] };
  const result = await run({ scenario: { start: 'bar', expect } });
  assert.equal(result.engineOk, true);
  assert.equal(result.passed, false);
  assert.deepEqual(result.nodes, ['Entry', 'Wrong', 'Finish']);
  assert.match(result.failures.join(), /首次选择.*Wrong/);
  assert.match(result.failures.join(), /input_text/);
  const check = (transitions, inputs) => evaluateScenario({ expect: { ...expect, transitions, inputs } }, result);
  assert.equal(check([choice], ['input_text']).passed, true);
  result.transitions[0].matchingFrames = ['bar', 'twin'];
  assert.match(check(expect.transitions, ['input_text']).failures.join(), /无法确认/);
  result.transitions[0].matchingFrames = ['other'];
  assert.equal(check(expect.transitions, ['input_text']).passed, true);
  delete result.operations;
  assert.match(check([choice], []).failures.join(), /缺少输入记录/);
});

test('the frame controller records common MaaFW inputs and uses a swipe endpoint for flow', async t => {
  const { run, write, pipeline } = fixture(t);
  pipeline.Entry.next = ['Swipe'];
  Object.assign(pipeline, {
    Swipe: { action: 'Swipe', begin: [20, 50, 1, 1], end: [70, 50, 1, 1], next: ['Text'] },
    Text: { action: 'InputText', input_text: 'hello', next: ['Finish'] },
  });
  for (const node of [pipeline.Swipe, pipeline.Text]) {
    Object.assign(node, { pre_delay: 0, post_delay: 0, timeout: 500 });
  }
  write();
  const scenario = {
    start: 'bar',
    clicks: [{ from: 'bar', area: [60, 30, 40, 40], to: 'products' }],
    stopAfter: ['Finish'],
    expect: { final: 'products', nodes: ['Swipe', 'Text', 'Finish'], clicks: 0 },
  };
  const result = await run({ scenario });
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.clicks.length, 0);
  assert.deepEqual(result.operations.map(op => op.op), ['swipe', 'input_text']);
  assert.equal(result.operations[0].to, 'products');
  assert.equal(result.operations[0].matched, true);
  assert.equal(result.operations[0].moved, true);
  assert.ok(result.operations[0].arg.x1 < result.operations[0].arg.x2);
});

test('unsupported actions in unreached nodes do not block the scenario', async t => {
  const { run, write, pipeline } = fixture(t);
  pipeline.UnusedCustom = { action: 'Custom', custom_action: 'unused' };
  write();
  const result = await run();
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.unsupportedActions, []);
});

test('offline worker rejects bad inputs and times out independently of the engine', async t => {
  const { run, scenario, files } = fixture(t);
  await assert.rejects(run({ frames: {} }), /missing frame/);
  await assert.rejects(run({ timeoutMs: 1 }), /timed out/);
  await assert.rejects(run({ scenario: { ...scenario, stopAfter: ['Missing'] } }), /unknown scenario node/);
  await assert.rejects(run({ scenario: { ...scenario, expect: { ...scenario.expect,
    transitions: [{ from: 'Absent', to: 'Finish' }] } } }), /unknown scenario node Absent/);
  writeFileSync(files.bar, 'invalid');
  await assert.rejects(run(), /expected PNG/);
});

test('a missing template reached through the next list makes the scenario untestable', async t => {
  const { dir, run } = fixture(t);
  writeFileSync(join(dir, 'pipeline/test.json'), JSON.stringify({
    Entry: { next: ['MissingTemplate', 'Finish'], pre_delay: 0, post_delay: 0, timeout: 500 },
    MissingTemplate: { recognition: { type: 'TemplateMatch', param: { template: 'none.png' } },
      pre_delay: 0, post_delay: 0, timeout: 500 },
    Finish: { recognition: 'ColorMatch', method: 4, lower: [255, 255, 255], upper: [255, 255, 255], count: 100,
      pre_delay: 0, post_delay: 0, timeout: 500 },
  }));
  const scenario = { start: 'products', expect: { final: 'products', nodes: ['Entry', 'Finish'],
    transitions: [{ from: 'Entry', to: 'Finish', first: true }], inputs: [], clicks: 0 } };
  const result = await run({ scenario });
  assert.equal(result.engineOk, true);
  assert.equal(result.passed, false);
  assert.deepEqual(result.unavailable, [{ node: 'MissingTemplate', reason: '缺少模板图片 none.png' }]);
  assert.match(result.failures.join(), /无法测试 MissingTemplate/);
  const allowed = await run({ scenario, allowMissingResources: true });
  assert.equal(allowed.passed, true, JSON.stringify(allowed));
});

test('missing dependencies on attempts beyond the 100-entry detail cap are still caught', async t => {
  const { dir, run } = fixture(t);
  const misses = Array.from({ length: 100 }, (_, i) => 'Miss' + i);
  const pipeline = {
    Entry: { next: [...misses, 'MissingTemplate', 'Finish'], pre_delay: 0, post_delay: 0, timeout: 500 },
    MissingTemplate: { recognition: { type: 'TemplateMatch', param: { template: 'none.png' } },
      pre_delay: 0, post_delay: 0, timeout: 500 },
    Finish: { recognition: 'ColorMatch', method: 4, lower: [255, 255, 255], upper: [255, 255, 255], count: 100,
      pre_delay: 0, post_delay: 0, timeout: 500 },
  };
  for (const name of misses) pipeline[name] = { recognition: 'ColorMatch', method: 4, lower: [255, 0, 0],
    upper: [255, 0, 0], count: 399, pre_delay: 0, post_delay: 0, timeout: 500 };
  writeFileSync(join(dir, 'pipeline/test.json'), JSON.stringify(pipeline));
  const scenario = { start: 'products', expect: { final: 'products', nodes: ['Entry', 'Finish'] } };
  const result = await run({ scenario });
  assert.equal(result.engineOk, true);
  assert.ok(result.attemptCount > 101, JSON.stringify(result.attemptCount));
  assert.equal(result.attempts.length, 100);
  assert.deepEqual(result.unavailable, [{ node: 'MissingTemplate', reason: '缺少模板图片 none.png' }]);
  assert.equal(result.passed, false);
  assert.match(result.failures.join(), /无法测试 MissingTemplate/);
  const allowed = await run({ scenario, allowMissingResources: true });
  assert.equal(allowed.passed, true, JSON.stringify(allowed));
});

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFrameDevice } from '@windsland52/maafw-test/frames';
import { createFrameActor } from '@windsland52/maafw-test/frames/bench';
import { evaluateScenario, scenarioScreens } from '@windsland52/maafw-test/scenario';
import { createScenarioController } from '../src/execution/controller.mjs';

const png = name => fileURLToPath(new URL('../examples/frames/' + name + '.png', import.meta.url));
const files = { inside: png('inside'), bar: png('bar'), unused: 'not-read.png' };
const scenario = {
  start: 'bar',
  clicks: [
    { from: 'bar', area: [0, 0, 10, 10], to: 'bar' },
    { from: 'bar', area: [5, 5, 20, 20], to: 'inside' },
    { from: 'inside', area: [0, 0, 10, 10], to: 'bar' },
  ],
  stopAfter: ['Tap'],
  expect: { final: 'inside', nodes: ['Tap'] },
};
const screens = () => scenarioScreens(scenario, files);

test('screens carry only environment data in start-first order, preserving overlap priority', () => {
  const env = screens();
  assert.deepEqual(env, [
    { name: 'bar', path: files.bar, transitions: [
      { area: [0, 0, 10, 10], target: 'bar' },
      { area: [5, 5, 20, 20], target: 'inside' },
    ] },
    { name: 'inside', path: files.inside, transitions: [{ area: [0, 0, 10, 10], target: 'bar' }] },
  ]);
  env[0].transitions[0].area[0] = 100;
  assert.equal(scenario.clicks[0].area[0], 0);
  assert.throws(() => scenarioScreens(scenario, { bar: files.bar }), /missing frame inside/);
});

test('the device distinguishes misses, self-loops and screen changes', () => {
  const env = screens();
  const device = createFrameDevice(env);
  env[0].transitions.length = 0;
  assert.deepEqual(device.point(5, 5), { from: 'bar', to: 'bar', matched: true, moved: false, region: 0 });
  assert.equal(device.point(25, 24).matched, false);
  assert.equal(device.point(24, 25).matched, false);
  assert.throws(() => device.point('15', 15), /integer coordinates/);
  assert.deepEqual(device.point(10, 10), { from: 'bar', to: 'inside', matched: true, moved: true, region: 1 });
  assert.equal(device.point(0, 0).region, 0);
});

test('Bench adapter keeps independent devices and its direct touch behaviour', () => {
  const a = createFrameActor(screens());
  const b = createFrameActor(screens());
  assert.deepEqual(a.actor.get_features(), []);
  assert.deepEqual(JSON.parse(a.actor.get_info()), { type: 'custom' });
  assert.equal(a.actor.click(5, 5), true);
  assert.equal(a.actor.click(25, 24), true);
  assert.equal(a.actor.click(24, 25), true);
  assert.equal(a.actor.swipe(0, 0, 10, 10, 300), true);
  assert.deepEqual(a.ops().map(op => op.moved), [false, false, false, true]);
  assert.equal(a.screen(), 'inside');
  assert.equal(a.actor.touch_down(0, 0, 0, 1), true);
  assert.equal(a.screen(), 'bar');
  assert.equal(a.actor.touch_up(0), true);
  assert.equal(a.actor.shell('not executed', 10), null);
  assert.equal(a.ops().at(-1).ok, false);
  assert.deepEqual(a.state().map(h => h.screen), ['bar', 'inside', 'bar']);
  assert.equal(b.screen(), 'bar');
  assert.deepEqual(b.ops(), []);
});

test('shots preserve the exact delivered bytes and never expose screen IDs in names', t => {
  const dir = mkdtempSync(join(tmpdir(), 'frames '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shots = join(dir, 'shots');
  const a = createFrameActor(screens(), shots);
  assert.equal(existsSync(shots), false);
  for (const name of ['bar', 'bar', 'inside']) {
    if (name === 'inside') a.actor.click(15, 15);
    const bytes = Buffer.from(a.actor.screencap());
    const op = a.ops().at(-1);
    assert.equal(op.screen, name);
    assert.match(op.shot, /^\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d\.\d{3}\.png$/);
    assert.deepEqual(readFileSync(join(shots, op.shot)), bytes);
    assert.deepEqual(bytes, readFileSync(files[name]));
  }
  assert.equal(readdirSync(shots).length, 3);
  const b = createFrameActor(screens());
  b.actor.screencap();
  assert.equal(Object.hasOwn(b.ops()[0], 'shot'), false);
});

test('invalid screen graphs fail before an input can silently leave the screen unchanged', () => {
  const [a, b] = screens();
  assert.throws(() => createFrameDevice([]), /at least one/);
  assert.throws(() => createFrameDevice([a, a]), /duplicate/);
  assert.throws(() => createFrameDevice([a]), /unknown target inside/);
  assert.throws(() => createFrameDevice([{ ...a, image: Buffer.alloc(1) }, b]), /either path or image/);
  b.transitions[0].area[2] = 0;
  assert.throws(() => createFrameDevice([a, b]), /area/);
});

test('scenario gestures switch once on release and keep the order of delivered images', () => {
  const c = createScenarioController(screens());
  c.actor.screencap();
  c.actor.touch_down(1, 15, 15, 1);
  c.actor.screencap();
  c.actor.touch_up(1);
  c.actor.screencap();
  assert.deepEqual(c.captures, [
    { frame: 'bar', afterInputs: 0 }, { frame: 'bar', afterInputs: 0 }, { frame: 'inside', afterInputs: 1 },
  ]);
  c.actor.touch_down(2, 0, 0, 1);
  c.actor.touch_move(2, 80, 80, 1);
  c.actor.touch_move(2, 0, 0, 1);
  c.actor.touch_up(2);
  assert.deepEqual(c.operations.map(op => [op.op, op.from, op.to]), [
    ['click', 'bar', 'inside'], ['swipe', 'inside', 'bar'],
  ]);
  c.actor.touch_move(0, 15, 15, 1);
  c.actor.touch_up(0);
  assert.equal(c.current(), 'bar');
});

test('a missed swipe fails even when a later gesture reaches the expected screen', () => {
  const c = createScenarioController(screens());
  c.actor.swipe(0, 0, 80, 80, 1);
  c.actor.swipe(0, 0, 15, 15, 1);
  const result = evaluateScenario(scenario, {
    engineOk: true, nodes: ['Tap'], clicks: [], final: c.current(), operations: c.operations,
  });
  assert.equal(result.passed, false);
  assert.deepEqual(result.failures, ['bar 上的滑动终点 (80, 80) 未命中任何区域']);
});

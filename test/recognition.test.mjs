import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCases, evaluateScenario, scenarioNodes } from '@windsland52/maafw-test/scenario';

const probe = { frame: 'inside', node: 'Assign', hit: true, box: [10, 20, 30, 40] };
function scenario(recognition) {
  const item = { start: 'inside', expect: { final: 'inside', never: ['Assign'], recognition } };
  return parseCases(JSON.stringify({ schema: 'maa-scenarios/1', cases: { example: item } })).cases.example;
}
test('single frame checks validate the frame, node, hit and bounding box', () => {
  for (const bad of [{ frame: 'unknown' }, { hit: null }, { hit: false }, { box: [10, 0, 1, 0] }, { node: '' }]) {
    assert.throws(() => scenario([{ ...probe, ...bad }]), /recognition/);
  }
  assert.throws(() => scenario([probe, probe]), /duplicate recognition/);
  assert.ok(scenarioNodes(scenario([{ ...probe, node: 'Other' }])).includes('Other'));
});

test('recognition is independent of execution and a missing result cannot satisfy a miss', () => {
  const miss = { frame: 'inside', node: 'Collect', hit: false };
  const run = recognition => evaluateScenario(scenario([probe, miss]), {
    engineOk: true, final: 'inside', nodes: ['Enter'], clicks: [], recognition,
  });
  assert.ok(run([probe, miss]).passed);
  assert.ok(run([miss, { ...probe, box: [12, 21, 12, 20] }]).passed);
  for (const change of [{ hit: false }, { box: [12, 21, 30, 40] }, { box: undefined }, { frame: 'other' }]) {
    assert.equal(run([miss, { ...probe, ...change }]).passed, false);
  }
  assert.equal(run([probe]).passed, false);
  assert.equal(run([probe, { ...miss, hit: null }]).passed, false);
});

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { executePipeline } from '@windsland52/maafw-test';
import { serveFrames } from '@windsland52/maafw-test/frames/http';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'maafw-test executor '));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  mkdirSync(join(root, 'pipeline'));
  writeFileSync(join(root, 'pipeline/main.json'), JSON.stringify({
    Enter: { action: 'Click', target: [40, 40, 4, 4], pre_delay: 0, post_delay: 0 },
  }));
  const frames = fileURLToPath(new URL('../examples/frames/', import.meta.url));
  const screens = [
    { name: 'private-a', path: join(frames, 'bar.png'), transitions: [{ area: [30, 30, 30, 30], target: 'private-b' }] },
    { name: 'private-b', path: join(frames, 'products.png') },
  ];
  return { entry: 'Enter', bundles: [root], device: { screens } };
}

for (const remote of [false, true]) {
  test('one real task, ending on a click, ' + (remote ? 'HTTP' : 'local'), async t => {
    const input = fixture(t);
    const service = remote && await serveFrames(input.device.screens);
    if (service) {
      t.after(() => service.close());
      input.device = { url: service.url, token: service.token };
    }
    const events = [];
    const result = await executePipeline({ ...input, onEvent: event => events.push(event) });
    assert.equal(result.engineOk, true);
    assert.equal(result.rawStatus, 3000);
    assert.equal('passed' in result, false);
    assert.equal(events.filter(e => e.msg === 'Task.Starting').length, 1);
    assert.ok(events.some(e => e.msg === 'Task.Succeeded'));
    assert.ok(events.some(e => e.msg === 'Recognition.Succeeded' && e.text === null));
    assert.ok(events.every(e => Number.isFinite(e.at)));
    const ops = service ? service.frames.ops() : result.operations;
    assert.equal(ops.at(-1).op, 'click');
    assert.equal(ops.at(-1).screen, 'private-a');
    assert.equal(ops.at(-1).moved, true);
    if (service) {
      assert.equal(service.frames.screen(), 'private-b');
      for (const key of ['final', 'history', 'operations', 'frameHashes']) assert.equal(key in result, false);
      const serialized = JSON.stringify({ result, events });
      for (const secret of ['private-', 'bar.png', service.token, service.url]) assert.ok(!serialized.includes(secret));
    } else {
      assert.equal(result.final, 'private-b');
      assert.deepEqual(result.history.map(s => s.screen), ['private-a', 'private-b']);
    }
  });
}

test('execution rejects assertions, mixed devices and callbacks that fail to persist evidence', async t => {
  const input = fixture(t);
  await assert.rejects(executePipeline({ ...input, expect: {} }), /expect: unknown field/);
  await assert.rejects(executePipeline({ ...input, device: { ...input.device, url: 'http://localhost', token: 'x' } }),
    /device.screens/);
  await assert.rejects(executePipeline({ ...input, timeoutMs: 1 }), /timed out/);
  await assert.rejects(executePipeline({ ...input, onEvent() { throw new Error('disk full'); } }), /disk full/);
});

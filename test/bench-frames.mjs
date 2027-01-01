// Optional interoperability test. Run with Node 24 and an explicit, trusted Bench checkout.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFrameActor } from '@windsland52/maafw-test/frames/bench';
import { createScenarioController } from '../src/execution/controller.mjs';
import { parseCases, scenarioScreens } from '@windsland52/maafw-test/scenario';

if (!process.argv[2]) throw new Error('Usage: node test/bench-frames.mjs <MaaFrameworkBench>');
const bench = resolve(process.argv[2]);
const moduleUrl = name => pathToFileURL(join(bench, 'src/env/frames', name + '.ts')).href;
const { createActor } = await import(moduleUrl('actor'));
const { serveFrames } = await import(moduleUrl('service'));
const { remoteFramesActor } = await import(moduleUrl('remote'));
const root = fileURLToPath(new URL('../examples/', import.meta.url));
const { cases } = parseCases(readFileSync(join(root, 'wilderness.cases.yaml'), 'utf8'));
const paths = Object.fromEntries(['bar', 'products', 'inside'].map(id => [id, join(root, 'frames', id + '.png')]));
const screens = scenarioScreens(cases['wilderness.product.entry'], paths);

async function exercise(device, actor = device.actor) {
  const capture = async name => assert.deepEqual(Buffer.from(await actor.screencap()), readFileSync(paths[name]));
  await capture('bar');
  assert.equal(await actor.click(118, 600), true); // outside the right boundary
  await capture('bar');
  assert.equal(await actor.click(0, 600), true);
  await capture('products');
  assert.equal(await actor.swipe(10, 10, 330, 640, 100), true);
  await capture('inside');
  assert.equal(await actor.shell('denied', 10), null);
  assert.equal(device.screen(), 'inside');
  return {
    history: device.state().map(h => h.screen),
    ops: device.ops().map(({ op, arg, screen, moved, ok }) => ({ op, arg, screen, moved, ok })),
  };
}

const reference = await exercise(createActor(screens));
assert.deepEqual(await exercise(createFrameActor(screens)), reference);
const scenario = createScenarioController(screens);
const deliveries = [];
for (const { op, arg, screen } of reference.ops) {
  assert.equal(scenario.current(), screen);
  if (op === 'screencap') {
    assert.deepEqual(Buffer.from(scenario.actor.screencap()), readFileSync(paths[screen]));
    deliveries.push(screen);
  } else if (op === 'click') scenario.actor.click(arg.x, arg.y);
  else if (op === 'swipe') scenario.actor.swipe(arg.x1, arg.y1, arg.x2, arg.y2, 100);
  else if (op === 'shell') assert.equal(scenario.actor.shell(arg.cmd, 10), null);
}
assert.deepEqual(scenario.captures.map(c => c.frame), deliveries);
assert.deepEqual(scenario.operations.filter(o => o.moved).map(o => o.to), reference.history.slice(1));
assert.equal(scenario.current(), 'inside');
const service = await serveFrames(screens);
try {
  assert.deepEqual(await exercise(service.frames, remoteFramesActor(service.url, service.token)), reference);
} finally {
  await service.close();
}
console.log('荒原样例在 maafw-test、Bench 本地和 HTTP 设备上的截图、输入记录及画面历史一致');

// Run Bench's protocol assertions against this checkout, even if the local
// dependency installed in Bench is an older snapshot.
const dir = mkdtempSync(join(tmpdir(), 'maafw-test bench '));
try {
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const file of ['scripts/check-device.ts', 'scripts/lib/png.ts']) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(bench, file), join(dir, file));
  }
  mkdirSync(join(dir, 'src/env/frames'), { recursive: true });
  for (const [wrapper, file] of [['service', 'http'], ['remote', 'remote']]) {
    const url = import.meta.resolve('@windsland52/maafw-test/frames/' + file);
    writeFileSync(join(dir, 'src/env/frames', wrapper + '.ts'), 'export * from ' + JSON.stringify(url));
  }
  await import(pathToFileURL(join(dir, 'scripts/check-device.ts')).href);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

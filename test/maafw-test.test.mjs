import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { collectFrames, draftCases, parseCases, prepareRuntime } from '@windsland52/maafw-test';
import { competitions, scanTargets } from '../src/recognition/candidates.mjs';
import { compareVersions } from '../src/runtime/versions.mjs';
import { installedMaaVersion } from './runtime-version.mjs';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'maa-offline-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  return dir;
}

const refs = (...names) => names.map(name => ({ name }));
const visual = { recognition: { type: 'OCR' } };
const resource = {
  Root: { next: [{ name: 'X', anchor: true }, ...refs('Always', 'X', 'Off'), { name: 'Y', jump_back: true }],
    on_error: refs('Y', 'Z') },
  Other: { next: refs('X', 'Z') }, Disabled: { enabled: false, next: refs('X', 'Y') },
  Repeat: { next: refs('X', 'X') }, X: visual, Y: visual, Z: visual, Off: { ...visual, enabled: false },
  Always: { recognition: { type: 'DirectHit' } }, NeedsAgent: { recognition: { type: 'Custom' } },
  Combined: { recognition: { type: 'And', param: { all_of: ['X', 'NeedsAgent'] } } },
};
const loaded = { node_list: Object.keys(resource), get_node_data_parsed: id => resource[id] };

test('scan keeps resource ranks, excludes non-visual and nested Custom recognizers, and isolates decisions', () => {
  const { lists, targets, skipped } = scanTargets(loaded, { all: true });
  assert.deepEqual(targets, ['X', 'Y', 'Z']);
  assert.equal(skipped.find(s => s.node === 'Combined').reason, 'custom-recognition');
  assert.equal(skipped.find(s => s.node === 'Off').reason, 'disabled');
  const results = [
    { frame: 'a', node: 'X', hit: true }, { frame: 'a', node: 'Y', hit: true },
    { frame: 'a', node: 'Z', hit: null }, { frame: 'b', node: 'X', hit: false },
    { frame: 'b', node: 'Y', hit: true }, { frame: 'b', node: 'Z', hit: true },
  ];
  const actual = competitions(lists, results);
  assert.deepEqual(actual.map(c => [c.owner, c.list, c.frame, c.matched.map(m => m.rank)]),
    [['Root', 'next', 'a', [3, 5]], ['Root', 'on_error', 'b', [1, 2]]]);
  assert.equal(actual[0].matched[1].jumpBack, true);
  assert.throws(() => scanTargets(loaded, { owners: ['Unknown'] }), /Unknown/);
  assert.equal(draftCases({ competitions: [] }), null);
  const text = draftCases({ competitions: actual });
  const entries = Object.values(YAML.parse(text).cases);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].expect.transitions[0].to, null);
  assert.deepEqual(entries.map(e => e.expect.transitions[0].list), ['next', 'on_error']);
  assert.deepEqual(entries[0].expect.recognition.map(r => r.hit), [null, null]);
  assert.throws(() => parseCases(text), /final/);
});

test('PNG collection keeps stable IDs for subdirectories and rejects collisions', t => {
  const dir = scratch(t);
  for (const locale of ['中', 'en']) {
    mkdirSync(join(dir, locale));
    writeFileSync(join(dir, locale, 'home.png'), '');
  }
  const files = collectFrames([dir], ['home=fixture.png']);
  assert.equal(Object.keys(files).length, 3);
  assert.equal(files.home, 'fixture.png');
  assert.deepEqual(collectFrames([dir], ['home=fixture.png']), files);
  assert.throws(() => collectFrames([join(dir, '中'), join(dir, 'en')]), /重复截图/);
});

test('a version cannot escape the cache, select latest offline or fall back when missing', async t => {
  const cache = scratch(t);
  for (const version of ['../somewhere', '5.16.x', 'latest', 'auto', '5.14.2']) {
    await assert.rejects(prepareRuntime({ cache, version, offline: true }), /版本|缓存/);
  }
});

test('version ordering follows SemVer precedence, including prereleases', () => {
  const versions = ['6.0.0', '6.1.0-rc.1', '6.1.0-rc.2', '6.1.0-rc.10', '6.1.0', '6.1.1', '6.2.0-rc.1', '6.10.0'];
  assert.deepEqual([...versions].sort(compareVersions), versions);
});

test('auto offline selects the newest cached MaaFW 6.x and never silently uses a cached 5.x', async t => {
  const fakeBinding = version => () => 'module.exports = { Global: { version: "v' + version + '" } };';
  const cache = scratch(t);
  runtimeFixture(t, '6.0.0', fakeBinding('6.0.0'), cache);
  runtimeFixture(t, '6.1.0-rc.2', fakeBinding('6.1.0-rc.2'), cache);
  runtimeFixture(t, '6.10.0', fakeBinding('6.10.0'), cache);
  runtimeFixture(t, '5.16.1', fakeBinding('5.16.1'), cache);
  const selected = await prepareRuntime({ cache, offline: true });
  assert.equal(selected.version, '6.10.0');
  assert.equal(selected.main, join(cache, 'install', '6.10.0', 'node_modules/@maaxyz/maa-node/dist/index-client.js'));

  const legacyCache = scratch(t);
  runtimeFixture(t, '5.16.1', fakeBinding('5.16.1'), legacyCache);
  await assert.rejects(prepareRuntime({ cache: legacyCache, offline: true }), /MaaFW 6\.x 缓存/);
});

test('standalone CLI scans, drafts and catches priority regressions without a Stateplan or a network', t => {
  const dir = scratch(t);
  const version = installedMaaVersion;
  const install = join(dir, 'install', version);
  const main = 'maa-node', binary = main + '-' + process.platform + '-' + process.arch;
  const folder = name => join(install, 'node_modules/@maaxyz', name);
  for (const name of [main, binary]) {
    mkdirSync(join(folder(name), 'dist'), { recursive: true });
    writeFileSync(join(folder(name), 'package.json'), JSON.stringify({ name: '@maaxyz/' + name, version }));
  }
  // Use the existing native dev dependency in place of a downloaded binding.
  const binding = createRequire(import.meta.url).resolve('@maaxyz/maa-node');
  writeFileSync(join(folder(main), 'dist/index-client.js'), 'module.exports = require(' + JSON.stringify(binding) + ')');
  writeFileSync(join(install, 'timestamp'), '0');
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const image = fileURLToPath(new URL('../examples/frames/products.png', import.meta.url));
  const run = (cmd, ...args) => spawnSync(process.execPath, [cli, cmd, '--json', '--offline',
    '--cache', dir, '--maa-version', version, '--bundle', dir,
    ...(args.includes('--samples') ? [] : ['--images', image]), ...args],
    { cwd: dir, encoding: 'utf8', timeout: 30000, windowsHide: true });
  mkdirSync(join(dir, 'pipeline'));
  const match = { recognition: 'ColorMatch', method: 4, lower: [0, 0, 0], upper: [255, 255, 255],
    count: 1, roi: [10, 10, 20, 20], pre_delay: 0, post_delay: 0 };
  const save = next => writeFileSync(join(dir, 'pipeline/test.json'), JSON.stringify({
    Entry: { next, pre_delay: 0, post_delay: 0 }, First: match, Second: match,
  }));
  save(['First', 'Second']);
  writeFileSync(join(dir, 'menu.png'), readFileSync(image));
  const samples = join(dir, 'samples.yaml');
  writeFileSync(samples, YAML.stringify({ schema: 'maa-samples/1', frames: { menu: 'menu.png' },
    checks: { first: { node: 'First', expect: { menu: { hit: true, action: 'none' } } } } }));
  const check = run('check', '--samples', samples);
  assert.equal(check.status, 0, check.stderr + check.stdout);
  assert.equal(JSON.parse(check.stdout).results.length, 1);
  const baseline = join(dir, 'baseline.json');
  writeFileSync(baseline, check.stdout);
  const compared = run('check', '--samples', samples, '--baseline', baseline);
  assert.equal(compared.status, 0, compared.stderr + compared.stdout);
  assert.deepEqual(JSON.parse(compared.stdout).changes, []);
  const invalid = run('check', '--samples', samples, '--node', 'Unknown');
  assert.equal(invalid.status, 2);
  assert.equal(JSON.parse(invalid.stdout).status, 'error');
  const draft = join(dir, 'draft.yaml');
  const scan = run('scan', '--owner', 'Entry', '--draft', draft);
  assert.equal(scan.status, 0, scan.stderr);
  const report = JSON.parse(scan.stdout);
  assert.equal(report.framework, 'v' + version);
  assert.deepEqual(report.competitions[0].matched.map(c => c.node), ['First', 'Second']);
  const pending = readFileSync(draft, 'utf8');
  const cases = YAML.parse(pending);
  const example = Object.values(cases.cases)[0];
  assert.equal(run('run', '--entry', 'Entry', '--cases', draft).status, 2);
  example.expect.final = 'products';
  example.expect.transitions[0].to = 'First';
  example.expect.never = ['Second'];
  for (const expected of example.expect.recognition) expected.hit = true;
  writeFileSync(draft, YAML.stringify(cases));
  const replay = () => run('run', '--entry', 'Entry', '--cases', draft);
  const good = replay();
  assert.equal(good.status, 0, good.stderr + good.stdout);
  save(['Second', 'First']);
  const regression = replay();
  assert.equal(regression.status, 1, regression.stderr + regression.stdout);
  const actual = JSON.parse(regression.stdout).results[0];
  assert.equal(actual.engineOk, true);
  assert.equal(actual.final, 'products');
  assert.match(actual.failures.join(' '), /Second/);
  assert.equal(run('scan', '--owner', 'Entry', '--draft', draft).status, 2);
  assert.equal(readFileSync(draft, 'utf8'), YAML.stringify(cases));
  for (const extra of [{ recognition: 'Custom', custom_recognition: 'absent' },
    { action: 'Custom', custom_action: 'absent' }]) {
    writeFileSync(join(dir, 'pipeline/test.json'), JSON.stringify({
      Entry: { next: ['Gate', 'First'] }, Gate: extra, First: match, Second: match,
    }));
    const unavailable = replay();
    assert.equal(unavailable.status, 2, unavailable.stderr + unavailable.stdout);
    const output = JSON.parse(unavailable.stdout);
    assert.equal(output.status, 'untestable');
    assert.equal(output.results[0].status, 'untestable');
  }
});

function runtimeFixture(t, version, client, cache = scratch(t)) {
  const dir = cache;
  const install = join(dir, 'install', version);
  const binary = 'maa-node-' + process.platform + '-' + process.arch;
  const folder = name => join(install, 'node_modules/@maaxyz', name);
  for (const name of ['maa-node', binary]) {
    mkdirSync(join(folder(name), 'dist'), { recursive: true });
    writeFileSync(join(folder(name), 'package.json'), JSON.stringify({ name: '@maaxyz/' + name, version }));
  }
  const main = join(folder('maa-node'), 'dist', 'index-client.js');
  writeFileSync(main, client({ folder, binary }));
  writeFileSync(join(install, 'timestamp'), '0');
  return { dir, install, main };
}

test('setup is not green when the cached native binding cannot be loaded', async t => {
  const version = installedMaaVersion;
  const binding = createRequire(import.meta.url).resolve('@maaxyz/maa-node');
  const good = runtimeFixture(t, version, () => 'module.exports = require(' + JSON.stringify(binding) + ')');
  assert.deepEqual(await prepareRuntime({ cache: good.dir, version, offline: true }), { version, main: good.main });

  const nativeMissing = runtimeFixture(t, version, ({ folder, binary }) =>
    'module.exports = require(' + JSON.stringify(join(folder(binary), 'MaaNode.node')) + ')');
  await assert.rejects(prepareRuntime({ cache: nativeMissing.dir, version, offline: true }), error => {
    assert.match(error.message, /本地绑定无法加载/);
    assert.match(error.message, /MaaNode\.node/);
    assert.ok(error.message.includes(nativeMissing.install));
    assert.ok(error.message.includes('maafw-test setup --maa-version ' + version));
    return true;
  });

  const broken = runtimeFixture(t, version, () => 'throw new Error("native initialization failed")');
  await assert.rejects(prepareRuntime({ cache: broken.dir, version, offline: true }), error => {
    assert.match(error.message, /本地绑定无法加载/);
    assert.match(error.message, /native initialization failed/);
    assert.ok(error.message.includes(broken.main));
    return true;
  });

  const wrongVersion = runtimeFixture(t, version, () => 'module.exports = { Global: { version: "v5.16.1" } };');
  await assert.rejects(prepareRuntime({ cache: wrongVersion.dir, version, offline: true }), /版本不一致/);
});

test('CLI reports a check rebound to an unselected node as binding, not removed', t => {
  const version = installedMaaVersion;
  const binding = createRequire(import.meta.url).resolve('@maaxyz/maa-node');
  const runtime = runtimeFixture(t, version, () => 'module.exports = require(' + JSON.stringify(binding) + ')');
  const dir = scratch(t);
  mkdirSync(join(dir, 'pipeline'), { recursive: true });
  const match = { recognition: 'ColorMatch', method: 4, lower: [0, 0, 0], upper: [255, 255, 255],
    count: 1, roi: [10, 10, 20, 20], pre_delay: 0, post_delay: 0 };
  writeFileSync(join(dir, 'pipeline/test.json'), JSON.stringify({ First: match, Second: match }));
  copyFileSync(fileURLToPath(new URL('../examples/frames/products.png', import.meta.url)), join(dir, 'menu.png'));
  const manifest = moved => JSON.stringify({ schema: 'maa-samples/1', frames: { menu: 'menu.png' },
    checks: { stay: { node: 'First', expect: { menu: { hit: true } } },
      moved: { node: moved, expect: { menu: { hit: true } } },
      other: { node: 'Second', expect: { menu: { hit: true } } } } });
  writeFileSync(join(dir, 'before.yaml'), manifest('First'));
  writeFileSync(join(dir, 'after.yaml'), manifest('Second'));
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, 'check', '--offline', '--json',
    '--cache', runtime.dir, '--maa-version', version, '--bundle', dir, ...args],
    { cwd: dir, encoding: 'utf8', timeout: 60000, windowsHide: true });
  const before = run('--samples', join(dir, 'before.yaml'));
  assert.equal(before.status, 0, before.stderr + before.stdout);
  const baseline = join(dir, 'baseline.json');
  writeFileSync(baseline, before.stdout);
  for (const node of ['First', 'Second']) {
    const result = run('--samples', join(dir, 'after.yaml'), '--baseline', baseline, '--node', node);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.changes.map(c => [c.check, c.node, c.kinds]), [['moved', 'Second', ['binding']]]);
    if (node === 'First') assert.ok(!report.results.some(r => r.check === 'moved'));
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareSamples, parseSamples, readSamples, runSamples } from '@windsland52/maafw-test/samples';
import { scanFrames } from '@windsland52/maafw-test';

const frames = { home: { title: '主页', file: 'home.png' }, menu: 'menu.png' };
const match = { recognition: 'ColorMatch', method: 4, lower: [0, 0, 0], upper: [255, 255, 255], count: 1, roi: [8, 8, 16, 16] };
const click = { ...match, action: 'Click', target: [50, 50, 1, 1], next: ['Unexpected'] };
const expected = { hit: true, box: [0, 0, 48, 48], action: { click: [40, 40, 20, 20] } };
const base = { schema: 'maa-samples/1', frames, checks: { collect: { node: 'Collect', expect: { menu: expected } } } };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'offline samples '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  mkdirSync(join(dir, 'pipeline'));
  for (const [file, example] of [['home', 'bar'], ['menu', 'products']]) {
    copyFileSync(new URL('../examples/frames/' + example + '.png', import.meta.url), join(dir, file + '.png'));
  }
  const file = join(dir, 'samples.yaml');
  const write = (config, data) => {
    writeFileSync(file, JSON.stringify(config));
    writeFileSync(join(dir, 'pipeline', 'test.json'), JSON.stringify({ Unexpected: { action: 'InputText', input_text: 'bad' }, ...data }));
  };
  write(base, { Collect: click });
  return { dir, file, write, run: nodes => runSamples({ samples: readSamples(file), bundles: [dir], nodes }) };
}

test('project images are local and expectations must be explicit', t => {
  const { dir, file } = fixture(t);
  assert.equal(readSamples(file).frames.home.title, '主页');
  for (const path of ['../bad.png', 'C:/bad.png', '/bad.png', 'bad.jpg', 'a\\b.png']) {
    assert.throws(() => parseSamples(JSON.stringify({ ...base, frames: { menu: path } })), /PNG/);
  }
  for (const expect of [{}, { hit: null }, { ...expected, hit: false }, { ...expected, box: [] },
    { hit: true, action: { click: [1, 2, 0, 3] } }, { hit: true, action: 'Shell' }, { hit: true, typo: true }]) {
    assert.throws(() => parseSamples(JSON.stringify({ ...base, checks: { a: { node: 'A', expect: { menu: expect } } } })));
  }
  assert.throws(() => parseSamples(JSON.stringify({ ...base, frames: { home: 'a.png' } })), /unknown frame/);
  symlinkSync(dir, join(dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(file, JSON.stringify({ ...base, frames: { menu: 'link/menu.png' } }));
  assert.throws(() => readSamples(file), /linked sample/);
});

test('run only declared pairs, isolate real click without next, and reject the wrong click', async t => {
  const { run, write } = fixture(t);
  const report = await run();
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(report.results.length, 1);
  assert.deepEqual(report.results[0].actual.inputs, [{ op: 'click', end: [50, 50] }]);
  assert.doesNotMatch(JSON.stringify(report), /home\.png|menu\.png|offline samples/);
  await assert.rejects(run(['Missing']), /没有对应图例/);
  write(base, { Collect: { ...click, target: [85, 90, 1, 1] } });
  const changed = await run();
  assert.equal(changed.passed, false);
  assert.match(changed.results[0].failures.join(), /点击位置/);
  assert.deepEqual(compareSamples(report, changed)[0].kinds, ['regression']);
});

test('negative examples, unavailable bindings and unsupported actions cannot silently pass', async t => {
  const { run, write } = fixture(t);
  const checks = {
    ...base.checks,
    shouldMiss: { node: 'Other', expect: { menu: { hit: false } } },
    removed: { node: 'Removed', expect: { home: { hit: false } } },
    custom: { node: 'RequiresAgent', expect: { home: { hit: false } } },
    disabled: { node: 'Off', expect: { menu: { hit: false } } },
    read: { node: 'Read', expect: { menu: { hit: true, action: 'none' } } },
    written: { node: 'Read', expect: { home: { hit: true, text: 'unexpected' } } },
  };
  write({ ...base, checks }, { Collect: { ...match, action: 'InputText', input_text: 'not executed' }, Other: match,
    RequiresAgent: { recognition: 'Custom', custom_recognition: 'Missing' }, Off: { ...match, enabled: false }, Read: match });
  const report = await run();
  const items = Object.fromEntries(report.results.map(r => [r.check, r]));
  assert.equal(report.passed, false);
  assert.equal(report.results.length, 7);
  assert.match(items.collect.failures.join(), /InputText/);
  assert.equal(items.collect.actual.inputs, undefined);
  assert.match(items.shouldMiss.failures.join(), /意外命中/);
  for (const key of ['removed', 'custom', 'disabled']) assert.equal(items[key].actual.hit, null);
  assert.equal(items.read.passed, true, JSON.stringify(items.read));
  assert.match(items.written.failures.join(), /文字/);
  assert.equal((await run(['Read'])).results.length, 2);
});

test('a swipe checks both endpoints and a real miss can pass', async t => {
  const { run, write } = fixture(t);
  const checks = {
    drag: { node: 'Drag', expect: { menu: { hit: true, action: { swipe: [[5, 12, 20, 20], [300, 5, 50, 50]] } } } },
    negative: { node: 'NoHit', expect: { home: { hit: false } } },
  };
  write({ ...base, checks }, { Drag: { ...match, action: 'Swipe', begin: [15, 15, 1, 1], end: [320, 20, 1, 1], duration: 100 },
    NoHit: { ...match, lower: [0, 255, 1], upper: [0, 255, 1] } });
  const result = await run();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('an And probe can reuse an earlier match on this image by node name or sub_name', async t => {
  const { write, run } = fixture(t);
  const and = (...all_of) => ({ recognition: 'And', all_of });
  const probe = (node, hit = true) => ({ node, expect: { menu: { hit } } });
  const checks = { named: probe('Named'), inline: probe('Inline'), reversed: probe('Reversed', false),
    otherBranch: probe('OtherBranch', false), external: probe('B', false) };
  write({ ...base, checks }, {
    A: match, B: { ...match, roi: 'A' },
    Named: and('A', 'B'),
    Inline: and({ ...match, sub_name: 'icon' }, { ...match, roi: 'icon' }),
    Reversed: and('B', 'A'),
    OtherBranch: { recognition: 'Or', any_of: ['A', 'B'] },
  });
  const report = await run();
  const results = Object.fromEntries(report.results.map(r => [r.check, r]));
  for (const id of ['named', 'inline']) assert.equal(results[id].actual.hit, true, JSON.stringify(results[id]));
  for (const id of ['reversed', 'otherBranch', 'external']) {
    assert.equal(results[id].status, 'untestable');
    assert.match(results[id].actual.error, /ROI/);
  }
});

test('a named ROI cannot borrow another frame’s result, regardless of order or node filter', async t => {
  const { dir, write, run } = fixture(t);
  const parent = { node: 'A', expect: { home: { hit: true } } };
  const child = { node: 'B', expect: { menu: { hit: true } } };
  const pipeline = { A: match, B: { ...match, roi: 'A' } };
  write({ ...base, checks: { parent, child } }, pipeline);
  const full = await run();
  const filtered = await run(['B']);
  write({ ...base, checks: { child, parent } }, pipeline);
  const reversed = await run();
  for (const report of [full, filtered, reversed]) {
    const row = report.results.find(r => r.node === 'B');
    assert.equal(row.actual.hit, null);
    assert.match(row.actual.error, /ROI/);
    assert.equal(row.status, 'untestable');
    assert.equal(report.status, 'untestable');
  }
  assert.deepEqual(compareSamples(full, filtered, { nodes: ['B'] }), []);
  const scan = await scanFrames({ bundles: [dir], frames: { home: join(dir, 'home.png') }, nodes: ['A', 'B'] });
  assert.equal(scan.recognition.find(r => r.node === 'B').hit, null);
  assert.equal(scan.status, 'untestable');
});

test('compare by explicit IDs only, withholding behavior claims for changed PNGs or expectations', () => {
  const row = { check: 'open', frame: 'bar', node: 'Old', sha256: '1'.repeat(64), expect: { hit: true },
    actual: { hit: true, box: [0, 0, 1, 1] }, passed: true };
  const report = (...results) => ({ schema: 'maa-sample-result/1', results });
  const before = report(row);
  const compare = patch => compareSamples(before, report({ ...row, ...patch })).flatMap(c => c.kinds);
  assert.deepEqual(compare({ node: 'New' }), ['binding']);
  assert.deepEqual(compare({ check: 'another' }), ['added', 'removed']);
  assert.deepEqual(compare({ sha256: '2'.repeat(64), passed: false }), ['image']);
  assert.deepEqual(compare({ expect: { hit: false }, passed: false }), ['expectation']);
  assert.deepEqual(compare({ actual: { hit: false }, passed: false }), ['regression', 'hit']);
  const unavailable = { ...row, actual: { hit: null, error: 'missing template' }, passed: false };
  assert.deepEqual(compare(unavailable), ['error']);
  assert.deepEqual(compareSamples(report(unavailable), before)[0].kinds, ['error']);
  assert.deepEqual(compare({ actual: { hit: null }, passed: false }), ['error']);
  assert.throws(() => compareSamples(before, report(row, row)), /duplicate/);
});

test('filters compare an explicit node range and keep same-ID rebinding', () => {
  const row = (check, frame, node) => ({ check, frame, node, sha256: '1'.repeat(64), expect: { hit: true },
    actual: { hit: true, box: [0, 0, 1, 1] }, passed: true });
  const report = (...results) => ({ schema: 'maa-sample-result/1', results });
  const before = report(row('zh', 'f', 'First'), row('en', 'f', 'First'), row('other', 'f', 'Second'));
  const after = report(row('zh', 'f', 'First'), row('other', 'f', 'Second'));
  assert.deepEqual(compareSamples(before, after, { nodes: ['First'] }).map(c => [c.check, c.kinds]),
    [['en', ['removed']]]);
  assert.deepEqual(compareSamples(before, after, { nodes: ['Second'] }), []);
  const rebound = report(row('zh', 'f', 'Third'), row('other', 'f', 'Second'));
  assert.deepEqual(compareSamples(before, rebound, { nodes: ['First'] }).map(c => [c.check, c.kinds]),
    [['zh', ['binding']], ['en', ['removed']]]);

  // A filtered report drops the moved check. The full manifest shows it still
  // exists under another node: a binding only, with no invented recognition result.
  const manifest = { pairs: [
    { check: 'zh', frame: 'f', node: 'First' },
    { check: 'en', frame: 'f', node: 'Second' },
    { check: 'other', frame: 'f', node: 'Second' },
  ] };
  const filtered = report(row('zh', 'f', 'First'));
  const moved = compareSamples(before, filtered, { nodes: ['First'], manifest });
  assert.deepEqual(moved.map(c => [c.check, c.node, c.kinds]), [['en', 'Second', ['binding']]]);
  assert.ok(!('actual' in moved[0]));
  const full = report(row('zh', 'f', 'First'), row('en', 'f', 'Second'), row('other', 'f', 'Second'));
  assert.deepEqual(compareSamples(before, full, { nodes: ['Second'], manifest }).map(c => [c.check, c.kinds]),
    [['en', ['binding']]]);
  const deletedManifest = { pairs: manifest.pairs.filter(p => p.check !== 'en') };
  assert.deepEqual(compareSamples(before, filtered, { nodes: ['First'], manifest: deletedManifest }).map(c => [c.check, c.kinds]),
    [['en', ['removed']]]);
  assert.deepEqual(compareSamples(before, filtered, { nodes: ['First'] }).map(c => [c.check, c.kinds]),
    [['en', ['removed']]]);
});

test('a filtered read resolves only selected frames while the catalog is still validated', async t => {
  const { dir, file, write } = fixture(t);
  const manifest = { schema: 'maa-samples/1', frames: { ...frames, absent: 'gone.png' },
    checks: { ...base.checks, other: { node: 'Other', expect: { absent: { hit: true } } } } };
  write(manifest, { Collect: click, Other: match });
  assert.throws(() => readSamples(file), /ENOENT/);
  const partial = readSamples(file, { nodes: ['Collect'] });
  assert.deepEqual(Object.keys(partial.paths), ['menu']);
  const result = await runSamples({ samples: partial, bundles: [dir], nodes: ['Collect'] });
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(Object.keys(readSamples(file, { frames: ['home'] }).paths), ['home']);
  write({ ...manifest, frames: { ...manifest.frames, absent: '../gone.png' } }, { Collect: click, Other: match });
  assert.throws(() => readSamples(file, { nodes: ['Collect'] }), /PNG/);
});

test('a missing template or OCR model is untestable, not a passing negative sample', async t => {
  const { dir, file, write, run } = fixture(t);
  const templ = { node: 'Templated', expect: { menu: { hit: false } } };
  const writeNodes = { Collect: click,
    Templated: { recognition: { type: 'TemplateMatch', param: { template: 'absent.png' } } },
    Textual: { recognition: { type: 'OCR', param: { expected: ['不存在'] } } } };
  write({ ...base, checks: { templ, text: { node: 'Textual', expect: { menu: { hit: false } } } } }, writeNodes);
  const report = await run();
  const byCheck = Object.fromEntries(report.results.map(r => [r.check, r]));
  assert.equal(report.passed, false);
  assert.equal(byCheck.templ.actual.hit, null);
  assert.match(byCheck.templ.failures.join(), /缺少模板图片 absent\.png/);
  assert.equal(byCheck.text.actual.hit, null);
  assert.match(byCheck.text.failures.join(), /缺少 OCR 模型/);
  write({ ...base, checks: { templ } }, writeNodes);
  const allowed = await runSamples({ samples: readSamples(file), bundles: [dir], allowMissingResources: true });
  assert.equal(allowed.passed, true, JSON.stringify(allowed));
  mkdirSync(join(dir, 'image'), { recursive: true });
  copyFileSync(new URL('../examples/frames/inside.png', import.meta.url), join(dir, 'image', 'absent.png'));
  const genuineMiss = await run();
  assert.equal(genuineMiss.passed, true, JSON.stringify(genuineMiss));
  assert.equal(genuineMiss.results[0].actual.hit, false);
});

test('a later empty or undecodable template shadows an earlier valid one', async t => {
  const { dir, file, write } = fixture(t);
  mkdirSync(join(dir, 'image'), { recursive: true });
  copyFileSync(new URL('../examples/frames/products.png', import.meta.url), join(dir, 'image', 't.png'));
  write({ ...base, checks: { t: { node: 'Tpl', expect: { menu: { hit: true } } } } },
    { Collect: click, Tpl: { recognition: { type: 'TemplateMatch', param: { template: 't.png' } } } });
  const valid = await runSamples({ samples: readSamples(file), bundles: [dir] });
  assert.equal(valid.passed, true, JSON.stringify(valid));
  assert.equal(valid.results[0].actual.hit, true);
  const shadow = join(dir, 'shadow');
  mkdirSync(join(shadow, 'image'), { recursive: true });
  writeFileSync(join(shadow, 'image', 't.png'), '');
  const empty = await runSamples({ samples: readSamples(file), bundles: [dir, shadow] });
  assert.equal(empty.results[0].actual.hit, null);
  assert.match(empty.results[0].actual.error, /模板图片为空文件.*t\.png/);
  writeFileSync(join(shadow, 'image', 't.png'), 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 1\n');
  const lfs = await runSamples({ samples: readSamples(file), bundles: [dir, shadow] });
  assert.equal(lfs.results[0].actual.hit, null);
  assert.match(lfs.results[0].actual.error, /模板图片无法解码.*t\.png.*Git LFS/);
  const restored = await runSamples({ samples: readSamples(file), bundles: [shadow, dir] });
  assert.equal(restored.passed, true, JSON.stringify(restored));
  assert.equal(restored.results[0].actual.hit, true);
});

test('a broken image inside a template directory makes the check untestable', async t => {
  const { dir, file, write } = fixture(t);
  mkdirSync(join(dir, 'image', 'tpl'), { recursive: true });
  copyFileSync(new URL('../examples/frames/products.png', import.meta.url), join(dir, 'image', 'tpl', 'a.png'));
  copyFileSync(new URL('../examples/frames/inside.png', import.meta.url), join(dir, 'image', 'tpl', 'b.png'));
  write({ ...base, checks: { t: { node: 'Tpl', expect: { menu: { hit: true } } } } },
    { Collect: click, Tpl: { recognition: { type: 'TemplateMatch', param: { template: 'tpl/' } } } });
  const good = await runSamples({ samples: readSamples(file), bundles: [dir] });
  assert.equal(good.passed, true, JSON.stringify(good));
  writeFileSync(join(dir, 'image', 'tpl', 'b.png'), 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 1\n');
  const broken = await runSamples({ samples: readSamples(file), bundles: [dir] });
  assert.equal(broken.results[0].actual.hit, null);
  assert.match(broken.results[0].actual.error, /模板图片无法解码.*b\.png.*Git LFS/);
});

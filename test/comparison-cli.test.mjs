import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { recommendedVersion } from '@windsland52/maafw-test';

function png(pixel) {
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

const WHITE = [255, 255, 255];

function cliFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'maafw-test compare cli '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  const version = recommendedVersion;
  const cache = join(dir, 'cache');
  const install = join(cache, 'install', version);
  const binary = 'maa-node-' + process.platform + '-' + process.arch;
  const folder = name => join(install, 'node_modules/@maaxyz', name);
  for (const name of ['maa-node', binary]) {
    mkdirSync(join(folder(name), 'dist'), { recursive: true });
    writeFileSync(join(folder(name), 'package.json'), JSON.stringify({ name: '@maaxyz/' + name, version }));
  }
  const binding = createRequire(import.meta.url).resolve('@maaxyz/maa-node');
  writeFileSync(join(folder('maa-node'), 'dist/index-client.js'), 'module.exports = require(' + JSON.stringify(binding) + ')');
  writeFileSync(join(install, 'timestamp'), '0');

  const bundle = join(dir, 'bundle'), frames = join(dir, 'frames');
  mkdirSync(join(bundle, 'pipeline'), { recursive: true });
  mkdirSync(frames);
  writeFileSync(join(frames, 'light.png'), png(255));
  writeFileSync(join(frames, 'dark.png'), png(0));
  writeFileSync(join(bundle, 'pipeline/test.json'), JSON.stringify({
    Entry: { next: ['Finish'], pre_delay: 0, post_delay: 0, timeout: 500 },
    Finish: { recognition: 'ColorMatch', method: 4, lower: WHITE, upper: WHITE, count: 100,
      next: [], pre_delay: 0, post_delay: 0, timeout: 500 },
  }));
  const cases = join(dir, 'cases.yaml');
  const caseBody = { start: 'light', stopAfter: ['Finish'],
    expect: { final: 'light', nodes: ['Entry', 'Finish'], inputs: [], clicks: 0 } };
  writeFileSync(cases, JSON.stringify({
    schema: 'maa-scenarios/1', cases: { 'pass.one': caseBody, 'pass.two': caseBody },
  }));
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  const common = ['--offline', '--maa-version', version, '--cache', cache];
  const scenarios = (...extra) => run('run', ...common, '--json', '--bundle', bundle, '--images', frames,
    '--cases', cases, '--entry', 'Entry', ...extra);
  const skipFinish = () => writeFileSync(join(bundle, 'pipeline/test.json'), JSON.stringify({
    Entry: { next: ['Other'], pre_delay: 0, post_delay: 0, timeout: 500 },
    Other: { pre_delay: 0, post_delay: 0, timeout: 500 },
    Finish: { recognition: 'ColorMatch', method: 4, lower: WHITE, upper: WHITE, count: 100,
      next: [], pre_delay: 0, post_delay: 0, timeout: 500 },
  }));
  const restorePass = () => writeFileSync(join(bundle, 'pipeline/test.json'), JSON.stringify({
    Entry: { next: ['Finish'], pre_delay: 0, post_delay: 0, timeout: 500 },
    Finish: { recognition: 'ColorMatch', method: 4, lower: WHITE, upper: WHITE, count: 100,
      next: [], pre_delay: 0, post_delay: 0, timeout: 500 },
  }));
  return { dir, version, run, scenarios, skipFinish, restorePass, cases, frames, bundle, cache };
}

test('CLI: run --baseline attaches a structured comparison; compare reads two saved reports without MaaFW', t => {
  const f = cliFixture(t);
  const before = f.scenarios();
  assert.equal(before.status, 0, before.stderr + before.stdout);
  const beforeReport = JSON.parse(before.stdout);
  assert.equal(beforeReport.schema, 'maa-scenario-run/1');
  assert.deepEqual(beforeReport.scope, { catalog: ['pass.one', 'pass.two'], selected: ['pass.one', 'pass.two'] });
  assert.equal(beforeReport.results.length, 2);
  assert.ok(beforeReport.results.every(r => r.status === 'passed' && r.scenario && r.options && Array.isArray(r.issues)));
  assert.equal(beforeReport.comparison, undefined);
  const beforeFile = join(f.dir, 'before.json');
  writeFileSync(beforeFile, before.stdout);

  f.skipFinish();
  const afterRun = f.scenarios('--baseline', beforeFile);
  assert.equal(afterRun.status, 1, afterRun.stderr + afterRun.stdout);
  const afterReport = JSON.parse(afterRun.stdout);
  assert.equal(afterReport.status, 'failed');
  assert.equal(afterReport.comparison.schema, 'maa-scenario-diff/2');
  assert.equal(afterReport.comparison.changed, true);
  assert.equal(afterReport.comparison.summary.regression, 2);
  assert.ok(afterReport.comparison.cases.every(item => item.verdict === 'regression'));
  const afterFile = join(f.dir, 'after.json');
  writeFileSync(afterFile, afterRun.stdout);

  // Recognition probe differences have an object of changed fields. Human
  // output must format both that shape and transition field arrays.
  const textBefore = structuredClone(beforeReport), textAfter = structuredClone(beforeReport);
  for (const result of textBefore.results) {
    result.recognition = [{ frame: 'light', node: 'Finish', hit: true, box: [0, 0, 128, 96] }];
  }
  for (const result of textAfter.results) {
    result.recognition = [{ frame: 'light', node: 'Finish', hit: false, box: [0, 0, 128, 96] }];
  }
  const textBeforeFile = join(f.dir, 'recognition-before.json');
  const textAfterFile = join(f.dir, 'recognition-after.json');
  writeFileSync(textBeforeFile, JSON.stringify(textBefore));
  writeFileSync(textAfterFile, JSON.stringify(textAfter));
  const recognitionHuman = f.run('compare', '--before', textBeforeFile, '--after', textAfterFile);
  assert.equal(recognitionHuman.status, 1, recognitionHuman.stderr + recognitionHuman.stdout);
  assert.match(recognitionHuman.stdout, /识别检查/);
  assert.doesNotMatch(recognitionHuman.stdout, /firstDifference|首个分歧/);
  assert.equal(recognitionHuman.stderr, '');

  // Availability-only differences must render added/removed evidence without
  // reaching the indexed sequence branch (`[undefined]`).
  const availabilityBefore = structuredClone(beforeReport), availabilityAfter = structuredClone(beforeReport);
  for (const result of availabilityBefore.results) {
    result.status = 'untestable'; result.passed = false; result.failures = []; result.issues = [];
    result.unavailable = [{ node: 'MissingA', reason: '缺少模板图片 a.png' }];
  }
  for (const result of availabilityAfter.results) {
    result.status = 'untestable'; result.passed = false; result.failures = []; result.issues = [];
    result.unavailable = [{ node: 'MissingB', reason: '缺少模板图片 b.png' }];
  }
  const availabilityBeforeFile = join(f.dir, 'availability-before.json');
  const availabilityAfterFile = join(f.dir, 'availability-after.json');
  writeFileSync(availabilityBeforeFile, JSON.stringify(availabilityBefore));
  writeFileSync(availabilityAfterFile, JSON.stringify(availabilityAfter));
  const availabilityHuman = f.run('compare', '--before', availabilityBeforeFile, '--after', availabilityAfterFile);
  assert.equal(availabilityHuman.status, 1, availabilityHuman.stderr + availabilityHuman.stdout);
  assert.doesNotMatch(availabilityHuman.stdout, /undefined/);
  assert.match(availabilityHuman.stdout, /可测性变化/);
  assert.match(availabilityHuman.stdout, /可测性/);
  assert.equal(availabilityHuman.stderr, '');

  const direct = f.run('compare', '--before', beforeFile, '--after', afterFile, '--json');
  assert.equal(direct.status, 1, direct.stderr + direct.stdout);
  const diff = JSON.parse(direct.stdout);
  assert.equal(diff.schema, 'maa-scenario-diff/2');
  assert.equal(diff.changed, true);
  assert.equal(diff.summary.regression, 2);
  assert.equal(diff.environment.resource.changed, true);

  const human = f.run('compare', '--before', beforeFile, '--after', afterFile);
  assert.equal(human.status, 1, human.stderr + human.stdout);
  assert.match(human.stdout, /场景对比/);
  assert.match(human.stdout, /新增失败/);
  assert.match(human.stdout, /pass\.one/);

  const filtered = f.run('compare', '--before', beforeFile, '--after', afterFile, '--json', '--case', 'pass.one');
  assert.equal(filtered.status, 1);
  assert.equal(JSON.parse(filtered.stdout).summary.compared, 1);
  assert.deepEqual(JSON.parse(filtered.stdout).cases.map(item => item.id), ['pass.one']);

  const missing = f.run('compare', '--before', beforeFile, '--after', join(f.dir, 'absent.json'), '--json');
  assert.equal(missing.status, 2);
  assert.equal(JSON.parse(missing.stdout).status, 'error');
  assert.match(JSON.parse(missing.stdout).error, /无法读取/);
  const bad = f.run('compare', '--before', beforeFile, '--after', beforeFile, '--json', '--case', 'never.there');
  assert.equal(bad.status, 2);
  assert.match(JSON.parse(bad.stdout).error, /没有匹配的测试用例/);
});

test('CLI: a filtered run is recorded in scope and compared as not-run, not removed', t => {
  const f = cliFixture(t);
  const full = f.scenarios();
  assert.equal(full.status, 0, full.stderr + full.stdout);
  const fullFile = join(f.dir, 'full.json');
  writeFileSync(fullFile, full.stdout);

  const partialRun = f.scenarios('--case', 'pass.one');
  assert.equal(partialRun.status, 0, partialRun.stderr + partialRun.stdout);
  const partial = JSON.parse(partialRun.stdout);
  assert.deepEqual(partial.scope, { catalog: ['pass.one', 'pass.two'], selected: ['pass.one'] });
  assert.equal(partial.results.length, 1);
  const partialFile = join(f.dir, 'partial.json');
  writeFileSync(partialFile, partialRun.stdout);

  const partialCompare = f.run('compare', '--before', fullFile, '--after', partialFile, '--json');
  assert.equal(partialCompare.status, 0, partialCompare.stderr + partialCompare.stdout);
  const diff = JSON.parse(partialCompare.stdout);
  assert.equal(diff.changed, false);
  assert.deepEqual(diff.notRun, [{ id: 'pass.two', missing: 'after' }]);
  assert.deepEqual(diff.removed, []);
  assert.equal(diff.coverage.after.partial, true);
  assert.deepEqual(diff.cases.map(item => [item.id, item.verdict]), [['pass.one', 'unchanged']]);

  const partialBaseline = f.scenarios('--case', 'pass.one', '--baseline', fullFile);
  assert.equal(partialBaseline.status, 0, partialBaseline.stderr + partialBaseline.stdout);
  const attached = JSON.parse(partialBaseline.stdout).comparison;
  assert.equal(attached.changed, false);
  assert.deepEqual(attached.notRun, [{ id: 'pass.two', missing: 'after' }]);
  assert.equal(attached.coverage.after.partial, true);

  // Running the other direction shows "baseline not run", not a new test case.
  const unknownCase = f.scenarios('--case', 'pass.one', '--case', 'no.such.case');
  assert.equal(unknownCase.status, 2, unknownCase.stderr + unknownCase.stdout);
  assert.match(JSON.parse(unknownCase.stdout).error, /没有匹配的测试用例.*no\.such\.case/);

  const filteredUnknown = f.run('compare', '--before', fullFile, '--after', partialFile, '--json',
    '--case', 'pass.one', '--case', 'no.such.case');
  assert.equal(filteredUnknown.status, 2);
  assert.match(JSON.parse(filteredUnknown.stdout).error, /没有匹配的测试用例.*no\.such\.case/);

  const reverseBaseline = f.scenarios('--baseline', partialFile);
  assert.equal(reverseBaseline.status, 0, reverseBaseline.stderr + reverseBaseline.stdout);
  const reverse = JSON.parse(reverseBaseline.stdout).comparison;
  assert.deepEqual(reverse.notRun, [{ id: 'pass.two', missing: 'before' }]);
  assert.deepEqual(reverse.added, []);
  assert.equal(reverse.coverage.before.partial, true);
});


test('CLI: an invalid run baseline is rejected before executing any scenario', t => {
  const f = cliFixture(t);
  const badBaseline = join(f.dir, 'check-report.json');
  writeFileSync(badBaseline, JSON.stringify({
    schema: 'maa-sample-result/1',
    results: [{ check: 'sample', frame: 'menu', node: 'Any', passed: true }],
  }));
  // The missing runtime version would fail later; a baseline error first shows
  // validation happens before preparation and execution.
  const rejected = f.run('run', '--offline', '--maa-version', '0.0.0', '--cache', f.cache, '--json',
    '--bundle', f.bundle, '--images', f.frames, '--cases', f.cases, '--entry', 'Entry',
    '--baseline', badBaseline);
  assert.equal(rejected.status, 2, rejected.stderr + rejected.stdout);
  const output = JSON.parse(rejected.stdout);
  assert.match(output.error, /^before: unsupported report schema/);
  assert.equal('results' in output, false, 'no partially executed results are reported');
  assert.doesNotMatch(output.error, /未缓存|MaaFW/);

  const malformedBaseline = join(f.dir, 'malformed-baseline.json');
  writeFileSync(malformedBaseline, JSON.stringify({
    schema: 'maa-scenario-run/1', scope: { catalog: ['x'], selected: ['x'] },
    results: [{ id: 'x', status: 'passed', operations: [null] }],
  }));
  const malformed = f.run('run', '--offline', '--maa-version', '0.0.0', '--cache', f.cache, '--json',
    '--bundle', f.bundle, '--images', f.frames, '--cases', f.cases, '--entry', 'Entry',
    '--baseline', malformedBaseline);
  assert.equal(malformed.status, 2, malformed.stderr + malformed.stdout);
  assert.match(JSON.parse(malformed.stdout).error, /operations\[0\].*region|[0-9] operations/);
  assert.match(JSON.parse(malformed.stdout).error, /operations\[0\]/);

  const noStatusBaseline = join(f.dir, 'no-status-baseline.json');
  writeFileSync(noStatusBaseline, JSON.stringify({
    schema: 'maa-scenario-run/1', scope: { catalog: ['x'], selected: ['x'] }, results: [{ id: 'x' }],
  }));
  const noStatus = f.run('run', '--offline', '--maa-version', '0.0.0', '--cache', f.cache, '--json',
    '--bundle', f.bundle, '--images', f.frames, '--cases', f.cases, '--entry', 'Entry',
    '--baseline', noStatusBaseline);
  assert.equal(noStatus.status, 2, noStatus.stderr + noStatus.stdout);
  assert.match(JSON.parse(noStatus.stdout).error, /result needs a status/);

  for (const [name, scenario, pattern] of [
    ['bad-clicks', { start: 'light', clicks: [null], stopAfter: [], expect: { final: 'light' } }, /clicks\[0\]/],
    ['bad-recognition', { start: 'light', stopAfter: [], expect: { final: 'light', recognition: [null] } }, /recognition\[0\]/],
  ]) {
    const file = join(f.dir, name + '.json');
    writeFileSync(file, JSON.stringify({
      schema: 'maa-scenario-run/1', scope: { catalog: ['x'], selected: ['x'] },
      results: [{ id: 'x', status: 'passed', scenario }],
    }));
    const rejected = f.run('run', '--offline', '--maa-version', '0.0.0', '--cache', f.cache, '--json',
      '--bundle', f.bundle, '--images', f.frames, '--cases', f.cases, '--entry', 'Entry',
      '--baseline', file);
    assert.equal(rejected.status, 2, rejected.stderr + rejected.stdout);
    assert.match(JSON.parse(rejected.stdout).error, pattern);
  }

  const single = f.scenarios();
  assert.equal(single.status, 0, single.stderr + single.stdout);
  const singleFile = join(f.dir, 'single-result.json');
  writeFileSync(singleFile, JSON.stringify(JSON.parse(single.stdout).results[0]));
  const wrongKind = f.scenarios('--baseline', singleFile);
  assert.equal(wrongKind.status, 2, wrongKind.stderr + wrongKind.stdout);
  assert.match(JSON.parse(wrongKind.stdout).error, /--baseline 需要 run --json 生成的批量报告/);
});

// Exercise both packed packages from a clean project without source-tree imports.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const repo = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'maafw-test-consumer-'));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 600000, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(command + ' ' + args.join(' ') + ' exited ' + result.status + '\n' + result.stdout + result.stderr);
  }
  return result;
}

const npmCli = [
  join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
].find(existsSync);

function npm(args, cwd) {
  if (npmCli) return run(process.execPath, [npmCli, ...args], { cwd });
  return run('npm', args, { cwd, shell: process.platform === 'win32' });
}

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

async function main() {
  for (const dir of [repo, join(repo, 'packages', 'frames')]) {
    npm(['pack', '--json', '--pack-destination', work], dir);
  }
  const tarballs = readdirSync(work).filter(name => name.endsWith('.tgz'));
  assert.equal(tarballs.length, 2);
  const consumer = join(work, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'maafw-test-smoke', private: true, type: 'module' }));
  npm(['install', '--no-audit', '--no-fund', '--loglevel=error', ...tarballs.map(name => join(work, name))], consumer);

  const installed = join(consumer, 'node_modules', '@windsland52', 'maafw-test');
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  for (const dir of [installed, join(dirname(installed), 'maafw-frames')]) {
    const { exports } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    for (const entry of Object.values(exports)) {
      if (entry.types) assert.ok(existsSync(join(dir, entry.types)), 'missing ' + entry.types);
    }
  }
  const cli = join(installed, pkg.bin['maafw-test']);
  const runtimeCache = join(work, 'runtime');

  // A bundle with no OCR/template assets: the smoke test must not need the
  // optional peer binding, only the runtime fetched by setup.
  const bundle = join(work, 'bundle');
  mkdirSync(join(bundle, 'pipeline'), { recursive: true });
  writeFileSync(join(bundle, 'pipeline', 'smoke.json'), JSON.stringify({
    Entry: { next: ['Finish'], pre_delay: 0, post_delay: 0, timeout: 500 },
    Finish: { recognition: 'ColorMatch', method: 4, lower: [255, 255, 255], upper: [255, 255, 255],
      count: 100, pre_delay: 0, post_delay: 0, timeout: 500 },
  }));
  const frames = join(work, 'frames');
  mkdirSync(frames);
  writeFileSync(join(frames, 'dark.png'), solid(0));
  writeFileSync(join(frames, 'light.png'), solid(255));
  const samples = join(work, 'samples.yaml');
  writeFileSync(samples, JSON.stringify({ schema: 'maa-samples/1',
    frames: { dark: 'frames/dark.png', light: 'frames/light.png' },
    checks: { 'finish-light': { node: 'Finish', expect: { dark: { hit: false }, light: { hit: true } } } } }));
  const cases = join(work, 'cases.yaml');
  writeFileSync(cases, JSON.stringify({ schema: 'maa-scenarios/1', cases: { 'finish-light': {
    start: 'light', stopAfter: ['Finish'], expect: { final: 'light', nodes: ['Entry', 'Finish'], inputs: [], clicks: 0 } } } }));

  const cliRun = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--json', '--cache', runtimeCache], {
      cwd: consumer, encoding: 'utf8', timeout: 600000, windowsHide: true,
    });
    if (result.error) throw result.error;
    return result;
  };

  const setup = cliRun('setup');
  if (setup.status !== 0) throw new Error('setup failed: ' + setup.stderr + setup.stdout);
  const installedRuntime = JSON.parse(setup.stdout);
  assert.match(installedRuntime.version, /^6\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);

  // Exercise the same public package exports a downstream runner imports.
  const script = join(consumer, 'execute.mjs');
  writeFileSync(script, `
    import assert from 'node:assert/strict';
    import { prepareRuntime } from '@windsland52/maafw-test';
    import { parseCases, compareScenarios } from '@windsland52/maafw-test/scenario';
    import { parseSamples } from '@windsland52/maafw-test/samples';
    import { executePipeline } from '@windsland52/maafw-test/execution';
    import { runControllerTask } from '@windsland52/maafw-test/native';
    import { serveFrames } from '@windsland52/maafw-test/frames/http';
    for (const base of ['@windsland52/maafw-frames', '@windsland52/maafw-test/frames']) {
      for (const [path, name] of [['', 'createFrameDevice'], ['/bench', 'createFrameActor'],
        ['/http', 'serveFrames'], ['/remote', 'remoteFramesActor']]) {
        const module = await import(base + path);
        assert.equal(typeof module[name], 'function', base + path);
      }
    }
    for (const fn of [parseCases, compareScenarios, parseSamples, runControllerTask]) assert.equal(typeof fn, 'function');
    const runtime = await prepareRuntime({ version: process.argv[4], cache: process.argv[5], offline: true });
    const service = await serveFrames([{ name: 'light', path: process.argv[3] }]);
    try {
      const result = await executePipeline({
        entry: 'Entry', bundles: [process.argv[2]], device: { url: service.url, token: service.token }, runtime,
      });
      assert.equal(result.engineOk, true);
      assert.equal(service.frames.ops().some(op => op.op === 'screencap'), true);
      assert.equal('final' in result, false);
    } finally {
      await service.close();
    }
  `);
  run(process.execPath, [script, bundle, join(frames, 'light.png'), installedRuntime.version, runtimeCache], { cwd: consumer });

  const check = cliRun('check', '--offline', '--bundle', bundle, '--samples', samples);
  if (check.status !== 0) throw new Error('check failed: ' + check.stderr + check.stdout);
  const checkReport = JSON.parse(check.stdout);
  assert.equal(checkReport.passed, true);
  assert.equal(checkReport.framework, 'v' + installedRuntime.version);

  const replay = cliRun('run', '--offline', '--bundle', bundle, '--samples', samples,
    '--entry', 'Entry', '--cases', cases);
  if (replay.status !== 0) throw new Error('run failed: ' + replay.stderr + replay.stdout);
  const replayReport = JSON.parse(replay.stdout);
  assert.equal(replayReport.passed, true);
  assert.equal(replayReport.version, installedRuntime.version);
  const { compareScenarios } = await import(pathToFileURL(join(installed, pkg.exports['./scenario'])).href);
  const diff = compareScenarios(replayReport, replayReport);
  assert.equal(diff.schema, 'maa-scenario-diff/2');
  assert.equal(diff.changed, false);
  assert.equal(diff.cases.length, 1);

  console.log('consumer smoke passed: MaaFW ' + installedRuntime.version + ' (setup, executePipeline, check, run)');
}

try {
  await main();
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 4 });
}

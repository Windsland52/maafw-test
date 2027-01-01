import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { readInterfaceAgents } from '@windsland52/maafw-test';
import { runScenario } from '@windsland52/maafw-test/scenario';
import { installedMaaVersion } from './runtime-version.mjs';

const packageFile = fileURLToPath(new URL('../package.json', import.meta.url));

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'maafw-test agents '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  return dir;
}

function solid(pixel) {
  const uint = n => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; };
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    return Buffer.concat([uint(data.length), body, uint(crc32(body))]);
  };
  // Three color bytes per pixel plus one leading filter byte per row.
  const pixels = Buffer.alloc(385 * 96, pixel);
  for (let y = 0; y < 96; y++) pixels[y * 385] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([uint(128), uint(96), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

test('interface agents resolve relative paths, JSON comments and PI environment', t => {
  const dir = scratch(t);
  const file = join(dir, 'interface.json');
  writeFileSync(file, [
    '{',
    '  // interface used by the projects; JSONC is accepted',
    '  "version": "v1.2.3",',
    '  "agent": [',
    '    { "child_exec": "uv", "child_args": ["run", "python", "agent/main.py"] },',
    '    { "child_exec": "./agent/go-service", "identifier": "svc" },',
    '    { "child_args": ["ignored-without-child_exec"] }',
    '  ]',
    '}',
  ].join('\n'));
  const parsed = readInterfaceAgents(file, { maaVersion: installedMaaVersion, clientVersion: '0.1.0' });
  assert.equal(parsed.root, dir);
  assert.equal(parsed.version, 'v1.2.3');
  assert.equal(parsed.agents.length, 2);
  assert.equal(parsed.agents[0].childExec, 'uv');
  assert.deepEqual(parsed.agents[0].childArgs, ['run', 'python', 'agent/main.py']);
  assert.equal(parsed.agents[0].cwd, dir);
  assert.equal(parsed.agents[1].childExec, join(dir, 'agent', 'go-service'));
  assert.equal(parsed.agents[1].identifier, 'svc');
  assert.equal(parsed.agents[0].env.PI_CLIENT_MAAFW_VERSION, installedMaaVersion);
  assert.equal(parsed.agents[0].env.PI_CLIENT_VERSION, '0.1.0');
  assert.equal(parsed.agents[0].env.PI_VERSION, 'v1.2.3');
  assert.equal(parsed.agents[0].env.PI_INTERFACE_VERSION, 'v2.5.0');
  assert.equal(parsed.agents[0].connectTimeoutMs, 30000);

  const relative = join(dir, 'nested', 'interface.json');
  mkdirSync(join(dir, 'nested'));
  writeFileSync(relative, JSON.stringify({ agent: [{ child_exec: '{PROJECT_DIR}/run-agent', child_args: ['{PROJECT_DIR}'] }] }));
  const expanded = readInterfaceAgents(relative);
  assert.equal(expanded.agents[0].childExec, join(dir, 'nested', 'run-agent'));
  assert.deepEqual(expanded.agents[0].childArgs, [join(dir, 'nested')]);

  writeFileSync(file, '{ "agent": [{ "child_exec": "uv", "child_args": [1] }] }');
  assert.throws(() => readInterfaceAgents(file), /child_args/);
  writeFileSync(file, '{ "agent": [');
  assert.throws(() => readInterfaceAgents(file), /解析失败/);
});

test('an AgentServer runs Custom actions and recognitions for a scenario', async t => {
  const dir = scratch(t);
  const image = join(dir, 'bar.png');
  writeFileSync(image, solid(255));
  mkdirSync(join(dir, 'pipeline'));
  const white = [255, 255, 255];
  const pipeline = {
    Entry: { next: ['CustomNode'], pre_delay: 0, post_delay: 0, timeout: 500 },
    CustomNode: { action: { type: 'Custom', param: { custom_action: 'OfflineProbe',
      custom_action_param: { note: 'hello' } } }, next: ['Finish'], pre_delay: 0, post_delay: 0, timeout: 500 },
    Finish: { recognition: 'ColorMatch', method: 4, lower: white, upper: white, count: 100,
      pre_delay: 0, post_delay: 0, timeout: 500 },
    CustomMatch: { recognition: { type: 'Custom', param: { custom_recognition: 'OfflineReco' } },
      pre_delay: 0, post_delay: 0, timeout: 500 },
  };
  writeFileSync(join(dir, 'pipeline', 'test.json'), JSON.stringify(pipeline));

  const callLog = join(dir, 'calls.log');
  const script = join(dir, 'agent.mjs');
  writeFileSync(script, [
    "import { appendFileSync } from 'node:fs';",
    "import { createRequire } from 'node:module';",
    'const require = createRequire(' + JSON.stringify(packageFile) + ');',
    "const maa = require('@maaxyz/maa-node/server');",
    'const log = line => appendFileSync(process.env.MAAFW_TEST_AGENT_CALLS, line + "\\n");',
    "log('start');",
    "maa.Server.register_custom_action('OfflineProbe', async self => {",
    "  log('action:' + JSON.stringify(self.param));",
    "  if (self.param?.override) self.context.override_pipeline({Gate: {recognition: 'Custom', custom_recognition: 'Unregistered'}});",
    "  return true;",
    '});',
    "maa.Server.register_custom_recognition('OfflineReco', async self => {",
    "  log('reco');",
    "  return [[4, 5, 10, 12], 'probe detail'];",
    '});',
    'const ok = await maa.Server.start_up(process.argv[process.argv.length - 1]);',
    'if (!ok) process.exit(1);',
    'await maa.Server.join();',
  ].join('\n'));

  const scenario = {
    start: 'bar',
    expect: {
      final: 'bar',
      nodes: ['CustomNode', 'Finish'],
      clicks: 0,
    },
  };
  const frames = { bar: image };
  const base = { scenario, entry: 'Entry', frames, bundles: [dir] };

  const without = await runScenario(base);
  assert.equal(without.passed, false);
  assert.equal(without.status, 'untestable');
  assert.ok(without.unsupportedActions.some(item => item.includes('CustomNode') && item.includes('Custom')));

  const agents = [{ childExec: process.execPath, childArgs: [script], cwd: dir,
    env: { MAAFW_TEST_AGENT_CALLS: callLog }, identifier: 'agent-test', connectTimeoutMs: 15000 }];
  const result = await runScenario({ ...base, agents });
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.unsupportedActions, []);
  assert.equal(result.engineOk, true);
  const calls = readFileSync(callLog, 'utf8');
  assert.match(calls, /^start$/m);
  assert.match(calls, /action:\{"note":"hello"\}/);

  // A Custom recognition probe is refused without an agent, but works once the
  // agent has registered its recognizer with the same Resource.
  scenario.expect.recognition = [{ frame: 'bar', node: 'CustomMatch', hit: true, box: [0, 0, 128, 96] }];
  await assert.rejects(runScenario(base), { status: 'untestable', message: /CustomMatch.*Custom recognizer.*OfflineReco/ });
  const probed = await runScenario({ ...base, agents });
  assert.equal(probed.passed, true, JSON.stringify(probed));
  assert.deepEqual(probed.recognition[0].box, [4, 5, 10, 12]);
  assert.equal(probed.recognition[0].hit, true);
  assert.ok(probed.recognition[0].resourceHash);
  assert.match(readFileSync(callLog, 'utf8'), /^reco$/m);

  // The effective candidate differs from the DirectHit in the resource.
  pipeline.CustomNode.action.param.custom_action_param = { override: true };
  pipeline.CustomNode.next = ['Gate', 'Finish'];
  pipeline.Gate = {};
  writeFileSync(join(dir, 'pipeline', 'test.json'), JSON.stringify(pipeline));
  const changed = await runScenario({ ...base, agents,
    scenario: { start: 'bar', expect: { final: 'bar', nodes: ['Finish'] } } });
  assert.equal(changed.engineOk, true);
  assert.equal(changed.status, 'untestable');
  assert.equal(changed.unavailable[0].node, 'Gate');
  assert.match(changed.unavailable[0].reason, /Unregistered/);
});

test('probes have fresh agents and never covers nested actions without counting recognition attempts', async t => {
  const dir = scratch(t);
  const image = join(dir, 'page.png');
  writeFileSync(image, solid(255));
  mkdirSync(join(dir, 'pipeline'));
  const gate = { recognition: 'Custom', custom_recognition: 'Once' };
  const pipeline = {
    Entry: { next: ['Gate', 'Fallback'] },
    Gate: { ...gate, action: 'Custom', custom_action: 'Nest' },
    Probe: gate,
    Fallback: {},
    Forbidden: { action: 'InputText', input_text: 'nested' },
  };
  for (const node of Object.values(pipeline)) Object.assign(node, { pre_delay: 0, post_delay: 0 });
  writeFileSync(join(dir, 'pipeline', 'test.json'), JSON.stringify(pipeline));
  const script = join(dir, 'agent.mjs');
  writeFileSync(script, [
    "import { createRequire } from 'node:module';",
    'const maa = createRequire(' + JSON.stringify(packageFile) + ')("@maaxyz/maa-node/server");',
    'let calls = 0;',
    'maa.Server.register_custom_recognition("Once", async () => ++calls === 1 ? [[1, 2, 3, 4], "ok"] : null);',
    'maa.Server.register_custom_action("Nest", async ({context}) => {',
    '  await context.run_task("Forbidden"); return true;',
    '});',
    'if (!await maa.Server.start_up(process.argv.at(-1))) process.exit(1);',
    'await maa.Server.join();',
  ].join('\n'));
  const base = { entry: 'Entry', frames: { page: image }, bundles: [dir],
    agents: [{ childExec: process.execPath, childArgs: [script], cwd: dir }] };
  const expect = { final: 'page', nodes: ['Entry', 'Gate'], never: ['Forbidden', 'Probe'] };
  const plain = await runScenario({ ...base, scenario: { start: 'page', expect } });
  assert.equal(plain.passed, false);
  assert.match(plain.failures.join(), /意外执行 Forbidden/);
  const recognition = ['Gate', 'Probe'].map(node => ({ node, frame: 'page', hit: true }));
  const probed = await runScenario({ ...base, scenario: { start: 'page', expect: { ...expect, recognition } } });
  assert.deepEqual(probed.nodes, ['Entry', 'Gate']);
  assert.deepEqual(probed.operations.map(op => op.op), ['input_text']);
  assert.deepEqual(probed.failures, ['意外执行 Forbidden']);
  assert.deepEqual(probed.recognition.map(p => p.hit), [true, true]);
  assert.deepEqual(probed.executions.map(e => e.node), ['Entry', 'Gate', 'Forbidden']);
  assert.notEqual(probed.executions[2].taskId, probed.executions[0].taskId);
  assert.equal(probed.executions[2].completed, true);
});

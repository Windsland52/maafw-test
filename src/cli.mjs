#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { exitCode, summarize } from './shared/outcome.mjs';
import { loadReport } from './comparison/report.mjs';
import { collectFrames, compareSamples, compareScenarios, draftCases, parseCases, prepareRuntime, readInterfaceAgents, readSamples, recommendedVersion, runSamples, runScenario, scenarioFrames, scanFrames } from './index.mjs';

const clientVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const help = [
  'maafw-test setup [--maa-version 版本]',
  'maafw-test check --bundle 资源目录 --samples 图例.yaml [--node 节点] [--baseline 上次报告.json]',
  'maafw-test scan --bundle 资源目录 --images PNG或目录 (--owner 判断节点 | --node 识别节点 | --all) [--draft 草稿.yaml]',
  'maafw-test run --bundle 资源目录 --images PNG或目录 --cases 用例.yaml --entry 入口 [--interface interface.json] [--case 用例名] [--baseline 上次报告.json]',
  'maafw-test compare --before 上次报告.json --after 本次报告.json [--case 用例名]',
  '',
  '--bundle 按顺序叠加。--images、--image ID=路径、--node、--owner 可重复。',
  'scan 和 run 可用 --samples 图例.yaml 复用登记的图片，替代 --images。',
  '--owner 只扫描该节点 next 和 on_error 的直接候选。--all 扫描整个资源包。',
  '--interface 读取 interface.json 的 agent 声明并启动 AgentServer，供场景执行 Custom 动作和识别。',
  '--case 可重复指定。compare 只读两份已有报告，不加载 MaaFW；0 无差异，1 有差异，2 输入无效。',
  'run --baseline 在结果中附带 comparison；退出码仍只由本次场景结果决定。',
  '--maa-version auto（' + recommendedVersion + '）、确切版本或 latest，默认读取 MAAFW_VERSION。',
  '--registry npm|cnpm  --cache 版本缓存目录  --offline 仅使用缓存  --json  --timeout-ms 每批或每例超时',
  '--allow-missing-resources 明确允许识别依赖缺失（模板、OCR 或模型），否则报告无法测试并返回 2。',
].join('\n');

const string = { type: 'string' }, flag = { type: 'boolean' }, many = { type: 'string', multiple: true };
const common = { 'maa-version': string, registry: string, cache: string, offline: flag, json: flag,
  'allow-missing-resources': flag };
const base = { bundle: many, samples: string, 'timeout-ms': string };
const input = { ...base, images: many, image: many };
const commands = {
  setup: common,
  check: { ...common, ...base, node: many, baseline: string },
  scan: { ...common, ...input, owner: many, node: many, all: flag, draft: string },
  run: { ...common, ...input, entry: string, cases: string, case: many, interface: string, baseline: string },
  compare: { before: string, after: string, case: many, json: flag },
};

function summary(report) {
  const lines = ['MaaFW ' + report.framework + ' · ' + report.recognition.length + ' 次识别'];
  const results = new Map(report.recognition.map(r => [JSON.stringify([r.frame, r.node]), r.hit]));
  const ids = Object.keys(report.frames);
  lines.push(['节点', ...ids].join('\t'));
  for (const node of report.targets) {
    const cells = ids.map(frame => {
      const hit = results.get(JSON.stringify([frame, node]));
      return hit === true ? '命中' : hit === false ? '—' : '无结果';
    });
    lines.push([node, ...cells].join('\t'));
  }
  for (const [id, file] of Object.entries(report.frames)) if (id.startsWith('img-')) lines.push(id + '  ' + file);
  for (const { node, reason } of report.skipped) lines.push('未测  ' + node + '  ' + reason);
  for (const { node, reason } of report.unavailable) lines.push('无法测试  ' + node + '  ' + reason);
  for (const { owner, list, candidates } of report.lists) {
    for (const c of candidates) if (c.anchor) lines.push('动态锚点  ' + owner + '.' + list + '  #' + c.rank + ' ' + c.node);
  }
  for (const { frame, owner, list, matched } of report.competitions) {
    lines.push('同图命中  ' + frame + '  ' + owner + '.' + list + '  ' +
      matched.map(c => '#' + c.rank + ' ' + (c.jumpBack ? '[JumpBack]' : '') + c.node).join('  '));
  }
  return lines.join('\n');
}

function sampleSummary(report) {
  const failed = report.results.filter(r => !r.passed);
  const blocked = failed.filter(r => r.status === 'untestable').length;
  const lines = ['MaaFW ' + report.framework + ' · ' + report.results.length + ' 条图例 · ' +
    (failed.length - blocked) + ' 条失败 · ' + blocked + ' 条无法测试'];
  for (const r of failed) lines.push((r.status === 'untestable' ? '无法测试  ' : '失败  ') +
    r.node + ' / ' + r.frame + '  ' + r.failures.join('，'));
  const labels = { added: '新增', removed: '移除', binding: '绑定改变', image: '图片改变', expectation: '预期改变',
    fixed: '恢复通过', regression: '新增失败', hit: '命中变化', text: '文字变化', box: '位置变化',
    action: '动作变化', completed: '动作结果变化', error: '可测性变化' };
  if (report.changes) {
    lines.push('与基线相比 ' + report.changes.length + ' 条变化');
    for (const r of report.changes) lines.push('变化  ' + r.node + ' / ' + r.frame + '  ' + r.kinds.map(k => labels[k]).join('、'));
  }
  return lines.join('\n');
}

const statusLabels = { passed: '通过', failed: '失败', untestable: '无法测试', error: '运行错误' };
const verdictLabels = { unchanged: '一致', regression: '新增失败', fixed: '恢复通过',
  'behavior-change': '行为变化', 'testability-change': '可测性变化', inconclusive: '无法归因' };
const aspectLabels = { result: '结果', availability: '可测性', nodes: '节点', transitions: '流转',
  operations: '输入', executions: '动作', final: '结束画面', recognition: '识别检查' };
const caveatLabels = { definition: '场景输入已变化', expectation: '预期已变化', frames: '测试截图已变化',
  entry: '执行入口已变化', framework: '框架版本已变化', evidence: '证据不足' };

function comparisonLines(diff) {
  const s = diff.summary;
  const counts = [['regression', s.regression], ['fixed', s.fixed], ['behavior-change', s.behaviorChange],
    ['testability-change', s.testabilityChange], ['inconclusive', s.inconclusive]]
    .filter(([, n]) => n > 0).map(([verdict, n]) => verdictLabels[verdict] + ' ' + n);
  if (diff.added.length) counts.push('新增用例 ' + diff.added.length);
  if (diff.removed.length) counts.push('删除用例 ' + diff.removed.length);
  if (diff.notRun.length) counts.push('未执行 ' + diff.notRun.length);
  const state = s.compared === 0
    ? (diff.changed ? '，只有用例集合变化' : '，没有可比较的用例')
    : diff.changed ? '，存在变化' : '，一致';
  const lines = ['场景对比：比较 ' + s.compared + ' 条' + state +
    (counts.length ? '（' + counts.join('、') + '）' : '')];
  if (diff.coverage?.before?.partial) lines.push('注意  基线只执行了部分用例');
  if (diff.coverage?.after?.partial) lines.push('注意  本次只执行了部分用例');
  if (diff.added.length) lines.push('新增用例  ' + diff.added.join('、'));
  if (diff.removed.length) lines.push('删除用例  ' + diff.removed.join('、'));
  for (const item of diff.notRun) lines.push('未执行  ' + item.id +
    (item.missing === 'before' ? '  基线未执行' : '  本次未执行'));
  if (diff.environment?.framework?.changed) {
    lines.push('框架版本不同  ' + (diff.environment.framework.before.join('、') || '未记录') + ' → ' +
      (diff.environment.framework.after.join('、') || '未记录'));
  }
  if (diff.environment?.resource?.changed) {
    lines.push('资源哈希已变化  ' + (diff.environment.resource.before.join('、') || '未记录') + ' → ' +
      (diff.environment.resource.after.join('、') || '未记录'));
  }
  for (const item of diff.cases) {
    if (item.verdict === 'unchanged' && !item.caveats.length) continue;
    const status = item.status ? Object.entries(item.status).map(([side, value]) =>
      (side === 'before' ? '' : side === 'after' && item.status.before ? ' → ' : '') + statusLabels[value]).join('') : '';
    const aspects = Object.keys(item.differences ?? {}).map(aspect => aspectLabels[aspect] ?? aspect).join('、');
    const caveats = item.caveats.length
      ? '（' + [...new Set(item.caveats.map(caveat => caveatLabels[caveat.code] ?? caveat.code))].join('、') + '）' : '';
    lines.push(verdictLabels[item.verdict] + '  ' + (item.id ?? '(单条结果)') + (status ? '  ' + status : '') +
      (aspects ? '  ' + aspects : '') + caveats);
  }
  return lines;
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw Error('无法读取' + label + ' ' + file + '：' + error.message);
  }
}

async function main([cmd, ...args]) {
  if (!cmd || cmd === '--help' || args.includes('--help')) return console.log(help);
  if (!Object.hasOwn(commands, cmd)) throw Error(help);
  const { values: o } = parseArgs({ options: commands[cmd], args });
  if (cmd === 'compare') {
    if (!o.before || !o.after) throw Error('缺少 --before 或 --after');
    const diff = compareScenarios(readJson(o.before, '基线报告'), readJson(o.after, '本次报告'),
      o.case?.length ? { cases: o.case } : undefined);
    console.log(o.json ? JSON.stringify(diff) : comparisonLines(diff).join('\n'));
    process.exitCode = diff.changed ? 1 : 0;
    return;
  }
  const timeoutMs = o['timeout-ms'] === undefined ? undefined : Number(o['timeout-ms']);
  if (timeoutMs != null && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)) {
    throw Error('--timeout-ms 需要正整数');
  }
  const bundles = o.bundle;
  if (cmd !== 'setup' && !bundles?.length) throw Error('缺少 --bundle');
  if (cmd === 'check' && !o.samples) throw Error('缺少 --samples');
  if (o.samples && (o.image || o.images)) throw Error('--samples 与 --images、--image 不能同时使用');
  const baseline = o.baseline === undefined ? undefined : readJson(o.baseline, '基线报告');
  if (cmd === 'run' && baseline !== undefined) {
    // Reject an invalid baseline before spending frames on a run whose results
    // could not be compared. `check` keeps its own sample-report validation.
    const loaded = loadReport(baseline, 'before');
    if (loaded.kind !== 'collection') throw Error('--baseline 需要 run --json 生成的批量报告');
  }
  if (cmd === 'scan' && !o.owner && !o.node && !o.all) throw Error('请指定 --owner、--node 或 --all');
  let selected, caseIds;
  if (cmd === 'run') {
    if (!o.cases || !o.entry) throw Error('缺少 --cases 或 --entry');
    const { cases } = parseCases(readFileSync(o.cases, 'utf8'));
    caseIds = Object.keys(cases);
    if (o.case?.length) {
      const missing = o.case.filter(key => !Object.hasOwn(cases, key));
      if (missing.length) throw Error('没有匹配的测试用例: ' + missing.join(', '));
    }
    selected = Object.entries(cases).filter(([key]) => !o.case?.length || o.case.includes(key));
    if (!selected.length) throw Error('没有匹配的测试用例');
  }
  // Validate the whole catalog first, then resolve only the images the chosen
  // checks/cases actually use. An unrelated missing file must not block a
  // filtered run, while unfiltered runs still touch every registered path.
  const sampleOptions = cmd === 'check' ? { nodes: o.node }
    : cmd === 'run' ? { frames: [...new Set(selected.flatMap(([, scenario]) => scenarioFrames(scenario)))] }
    : undefined;
  const samples = o.samples ? readSamples(o.samples, sampleOptions) : undefined;
  const frames = cmd === 'setup' ? undefined : samples?.paths ?? collectFrames(o.images, o.image);
  const runtime = await prepareRuntime({
    version: o['maa-version'] ?? process.env.MAAFW_VERSION,
    cache: o.cache, registry: o.registry, offline: o.offline,
  });
  const agents = cmd === 'run' && o.interface
    ? readInterfaceAgents(o.interface, { maaVersion: runtime.version, clientVersion }).agents
    : [];
  const print = (report, describe) => console.log(o.json ? JSON.stringify(report) : describe(report));
  if (cmd === 'setup') return print(runtime, r => 'MaaFW ' + r.version + '  ' + r.main);
  const context = { runtime, frames, bundles, timeoutMs, allowMissingResources: !!o['allow-missing-resources'], agents };
  if (cmd === 'check') {
    const report = await runSamples({ ...context, samples, nodes: o.node });
    if (baseline !== undefined) {
      report.changes = compareSamples(baseline, report, { nodes: o.node, manifest: samples });
    }
    print(report, sampleSummary);
    process.exitCode = exitCode(report.status);
    return;
  }
  if (cmd === 'scan') {
    const report = await scanFrames({ ...context, owners: o.owner, nodes: o.node, all: o.all });
    if (o.draft) {
      const draft = draftCases(report);
      if (draft) {
        writeFileSync(o.draft, draft, { flag: 'wx' });
        report.draft = o.draft;
      } else if (!o.json) console.error('没有发现同组多项命中，未生成草稿');
    }
    print(report, summary);
    process.exitCode = exitCode(report.status);
    return;
  }
  const results = [];
  for (const [id, scenario] of selected) {
    try {
      const result = await runScenario({ ...context, entry: o.entry, scenario });
      results.push({ id, ...result });
    } catch (e) {
      results.push({ id, status: e.status ?? 'error', passed: false, error: e.message });
    }
  }
  const report = { schema: 'maa-scenario-run/1', version: runtime.version,
    scope: { catalog: caseIds, selected: selected.map(([id]) => id) },
    ...summarize(results), results };
  if (baseline !== undefined) report.comparison = compareScenarios(baseline, report);
  print(report, report => {
    const lines = report.results.map(r =>
      [statusLabels[r.status], r.id, r.framework, r.error ?? r.failures.join('，')].join('  ').trim());
    if (report.comparison) lines.push(...comparisonLines(report.comparison));
    return lines.join('\n');
  });
  process.exitCode = exitCode(report.status);
}

main(process.argv.slice(2)).catch(error => {
  if (process.argv.includes('--json')) console.log(JSON.stringify({ status: error.status ?? 'error', passed: false, error: error.message }));
  console.error(error.message);
  process.exitCode = 2;
});

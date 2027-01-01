import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import YAML from 'yaml';
import { competitions } from './candidates.mjs';
import { batches, recognizeFrames } from './frames.mjs';
import { CASES_SCHEMA } from '../scenario/cases.mjs';
import { id, names } from '../shared/schema.mjs';

const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 12);

// Reuse a directory of PNGs without maintaining another frame registry. Simple
// names stay readable. Use stable IDs for filenames outside the case ID grammar.
export function collectFrames(images = [], aliases = []) {
  const frames = Object.create(null);
  function add(key, file) {
    id(key, 'frame');
    if (Object.hasOwn(frames, key)) throw Error('重复截图标识 ' + key + '，请用 --image ID=路径 指定不同名称');
    frames[key] = file;
  }
  function walk(dir, root) {
    for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const file = join(dir, item.name);
      if (item.isDirectory()) walk(file, root);
      if (item.isFile() && /\.png$/i.test(item.name)) register(file, relative(root, file).replaceAll('\\', '/'));
    }
  }
  function register(file, name) {
    const stem = name.slice(0, -extname(name).length);
    add(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(stem) ? stem : 'img-' + digest(name), file);
  }
  for (const file of images) {
    if (statSync(file).isDirectory()) walk(file, file);
    else register(file, basename(file));
  }
  for (const alias of aliases) {
    const i = alias.indexOf('=');
    if (i < 1 || i === alias.length - 1) throw Error('需要 --image ID=路径');
    add(alias.slice(0, i), alias.slice(i + 1));
  }
  if (!Object.keys(frames).length) throw Error('请用 --images 指定 PNG 文件或目录，或用 --image ID=路径');
  return frames;
}

export async function scanFrames({ bundles, frames, runtime, owners, nodes, all = false, timeoutMs, allowMissingResources = false }) {
  const scan = { owners: names(owners, 'owners'), nodes: names(nodes, 'nodes'), all };
  let report;
  for (const chunk of batches(frames)) {
    const batch = await recognizeFrames({ bundles, frames: chunk, runtime, scan, timeoutMs, allowMissingResources });
    if (!report) report = { schema: 'maa-scan/1', frames, ...batch };
    else {
      if (batch.resourceHash !== report.resourceHash || batch.framework !== report.framework) {
        throw Error('扫描期间资源或 MaaFW 版本发生变化');
      }
      Object.assign(report.frameHashes, batch.frameHashes);
      for (const r of batch.recognition) report.recognition.push(r);
      report.unavailable ??= [];
      const known = new Set(report.unavailable.map(item => item.node));
      for (const item of batch.unavailable ?? []) {
        if (known.has(item.node)) continue;
        known.add(item.node);
        report.unavailable.push(item);
      }
    }
  }
  if (!report) throw Error('没有可扫描的截图');
  report.competitions = competitions(report.lists, report.recognition);
  report.status = !report.recognition.length || report.recognition.some(r => r.hit == null) ? 'untestable' : 'passed';
  return report;
}

// A draft is deliberately rejected by parseCases until the expected behavior
// has been filled in. Never use the first matching candidate as an oracle.
export function draftCases(report) {
  const cases = Object.create(null);
  const notes = [];
  for (const { owner, frame, list, matched } of report.competitions) {
    const key = 'check-' + digest(JSON.stringify([owner, list, frame]));
    const options = matched.map(c => '#' + c.rank + ' ' + (c.jumpBack ? '[JumpBack]' : '') + c.node);
    notes.push('# ' + key + ' ' + JSON.stringify([owner, list, frame, ...options]));
    cases[key] = {
      start: frame, clicks: [], stopAfter: [],
      expect: {
        final: null,
        recognition: [...new Set(matched.map(c => c.node))].map(node => ({ frame, node, hit: null })),
        transitions: [{ from: owner, frame, list, to: null }],
        never: [],
      },
    };
  }
  if (!notes.length) return null;
  return [
    '# 测试草稿。按需求填写 null，补齐模拟点击、停止条件和禁止执行的节点。',
    '# 编号只代表资源中的候选位置。回放时用 --entry 指定实际起点。',
    '# 按需求显式判断是否要求首次选择：默认只核对出现过该流转；要求首选时给对应 transitions 项加 first: true。',
    '# 需要约束输入时显式填写 expect.inputs（如 [] 表示禁止输入）。不要假设所有优先级都有业务含义。',
    ...notes, YAML.stringify({ schema: CASES_SCHEMA, cases }, { lineWidth: 0 }),
  ].join('\n');
}

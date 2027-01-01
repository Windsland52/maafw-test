import { invalid, names } from '../shared/schema.mjs';
import { summarize, verdict } from '../shared/outcome.mjs';
import { batches, probeSamples } from '../recognition/frames.mjs';
import { RESULT, unavailable } from './report.mjs';

export { SAMPLES_SCHEMA, parseSamples, readSamples, samplePath } from './manifest.mjs';
export { compareSamples } from './report.mjs';

function inside([x, y, w, h], point) {
  return point && point[0] >= x && point[0] < x + w && point[1] >= y && point[1] < y + h;
}

function actionType(action) {
  if (action === undefined) return undefined;
  if (action === 'none') return 'DoNothing';
  return action.click ? 'Click' : 'Swipe';
}

function assess(expect, actual) {
  if (unavailable(actual)) return [actual.error ?? '无识别结果'];
  if (actual.hit !== expect.hit) return [expect.hit ? '未命中' : '意外命中'];
  const issues = [];
  if (expect.text !== undefined && expect.text !== actual.text) issues.push('预期文字「' + expect.text + '」，实际「' + (actual.text ?? '无结果') + '」');
  if (expect.box) {
    const [x, y, w, h] = actual.box ?? [];
    if (!(w > 0 && h > 0 && inside(expect.box, [x, y]) && inside(expect.box, [x + w - 1, y + h - 1]))) issues.push('命中框超出预期范围');
  }
  const a = expect.action;
  if (a !== undefined) {
    const wanted = actionType(a);
    if (actual.action !== wanted) issues.push('预期 ' + wanted + '，实际 ' + (actual.action ?? '未知'));
    else if (!actual.completed) issues.push('动作未完成');
    else if (a === 'none' && actual.inputs.length) issues.push('出现非预期输入');
    else if (a !== 'none') {
      const [input] = actual.inputs;
      if (actual.inputs.length !== 1 || input.op !== wanted.toLowerCase()) issues.push('输入类型或次数不符');
      else if (a.click && !inside(a.click, input.end)) issues.push('点击位置超出预期范围');
      else if (a.swipe && (!inside(a.swipe[0], input.start) || !inside(a.swipe[1], input.end))) issues.push('滑动起点或终点超出预期范围');
    }
  }
  return issues;
}

export async function runSamples({ samples, bundles, nodes, runtime, timeoutMs, allowMissingResources = false }) {
  const selected = new Set(names(nodes, 'nodes'));
  const pairs = samples.pairs.filter(p => !selected.size || selected.has(p.node));
  for (const node of selected) if (!pairs.some(p => p.node === node)) invalid(node, '没有对应图例');
  const files = Object.fromEntries(pairs.map(p => [p.frame, samples.paths[p.frame]]));
  const results = [];
  let framework, resourceHash;
  for (const frames of batches(files)) {
    const group = pairs.filter(p => Object.hasOwn(frames, p.frame));
    const probes = group.map(({ node, frame, expect: { action } }) => ({
      node, frame, action: actionType(action),
    }));
    const batch = await probeSamples({ bundles, frames, probes, runtime, timeoutMs, allowMissingResources });
    if (framework && (batch.framework !== framework || resourceHash !== batch.resourceHash)) throw Error('复测期间资源或 MaaFW 版本发生变化');
    ({ framework, resourceHash } = batch);
    for (const [i, pair] of group.entries()) {
      const actual = batch.recognition[i];
      if (actual?.node !== pair.node || actual.frame !== pair.frame) throw Error('图例结果与请求不匹配');
      const failures = assess(pair.expect, actual);
      results.push({ ...pair, sha256: batch.frameHashes[pair.frame], actual, ...verdict(failures, unavailable(actual)) });
    }
  }
  if (!results.length) throw Error('没有可用图例');
  return { schema: RESULT, revision: samples.revision, framework, resourceHash, results, ...summarize(results) };
}

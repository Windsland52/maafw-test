import { verdict } from '../shared/outcome.mjs';

// Node expectations are ordered milestones. Intermediate nodes and retries are allowed.
// `failures` are the human-readable lines existing callers already consume; `issues`
// carries the same failures as structured data without nondeterministic coordinates.
export function evaluateScenario({ expect }, { engineOk, nodes, clicks, operations, final, executions = [],
  unsupportedActions = [], transitions = [], recognition = [], unavailable = [] }) {
  const failures = [];
  const issues = [];
  const fail = (message, issue) => {
    failures.push(message);
    issues.push(issue);
  };
  let untestable = unavailable.length > 0 || unsupportedActions.length > 0;
  if (!engineOk) fail('MaaFW 任务未成功', { code: 'engine-failed' });
  for (const { node, reason } of unavailable) {
    fail('无法测试 ' + node + '：' + reason, { code: 'unavailable', node, reason });
  }
  for (const action of unsupportedActions) {
    fail('执行器未支持已执行节点 ' + action, { code: 'unsupported-action', action });
  }
  let cursor = 0;
  for (const node of expect.nodes ?? []) {
    const i = nodes.indexOf(node, cursor);
    if (i === -1) {
      fail('未按顺序到达 ' + node, { code: 'node-order', node });
      break;
    }
    cursor = i + 1;
  }
  const executed = new Set([...nodes, ...executions.map(e => e.node)]);
  for (const node of expect.never ?? []) {
    if (executed.has(node)) fail('意外执行 ' + node, { code: 'unexpected-node', node });
  }
  for (const { frame, node, hit, box } of expect.recognition ?? []) {
    const result = recognition.find(p => p.frame === frame && p.node === node);
    const label = frame + ' 上的 ' + node;
    if (result?.hit == null || result.error) {
      untestable = true;
      fail(label + ' ' + (result?.error ?? '无识别结果'), {
        code: 'recognition-unavailable', frame, node, reason: result?.error ?? null,
      });
    } else if (result.hit !== hit) {
      fail(label + (hit ? ' 未命中' : ' 意外命中'), {
        code: 'recognition-result', frame, node, expected: hit, actual: result.hit,
      });
    } else if (box) {
      const [x, y, w, h] = result.box ?? [];
      if (!(w > 0 && h > 0 && x >= box[0] && y >= box[1] && x + w <= box[0] + box[2] && y + h <= box[1] + box[3])) {
        fail(label + ' 识别框超出预期范围', {
          code: 'recognition-box', frame, node, expected: box, box: result.box ?? null,
        });
      }
    }
  }
  // Each decision is independent. Only expect.nodes imposes milestone order.
  for (const { from, to, frame, first, list } of expect.transitions ?? []) {
    const listLabel = kind => list ? '.' + (kind ?? '来源无法确认') : '';
    const matches = t => t.from === from && t.to === to && t.completed;
    const possibleFrame = t => frame === undefined || !t.matchingFrames?.length || t.matchingFrames.includes(frame);
    const knownFrame = t => frame === undefined || (t.matchingFrames?.length === 1 && t.matchingFrames[0] === frame);
    if (first) {
      // An earlier decision with unknown provenance might be from this very frame.
      const choice = transitions.find(t => t.from === from && possibleFrame(t));
      const label = (frame === undefined ? '' : frame + ' 上') + from + ' 首次选择';
      if (!choice || !knownFrame(choice)) {
        if (choice) untestable = true;
        fail(label + '无法确认', {
          code: 'transition-first-unconfirmed', from, frame: frame ?? null, reason: choice ? 'frame-ambiguous' : 'missing',
        });
      } else if (!matches(choice) || (list && choice.list !== list)) {
        if (matches(choice) && list && !choice.list) untestable = true;
        const target = (name, kind) => list ? from + listLabel(kind) + ' → ' + name : name;
        fail(label + '预期 ' + target(to, list) + '，实际 ' + target(choice.to, choice.list) +
          (choice.completed ? '' : '（动作失败）'), {
          code: 'transition-first', from, frame: frame ?? null,
          expected: { to, list: list ?? null },
          actual: { to: choice.to, list: choice.list ?? null, completed: !!choice.completed },
        });
      }
      continue;
    }
    const choices = transitions.filter(t => (t.from === from || t.to === to) && knownFrame(t));
    if (!choices.some(t => matches(t) && (!list || t.list === list))) {
      if (transitions.some(t => matches(t) && possibleFrame(t) && (!list || !t.list || t.list === list))) untestable = true;
      const seen = [...new Set(choices.map(t => t.from + listLabel(t.list) + ' → ' + t.to + (t.completed ? '' : '（动作失败）')))];
      fail(`${frame ? frame + ' 上' : ''}预期 ${from}${listLabel(list)} → ${to}，实际为 ${seen.join('、') || '无可确认的流转'}`, {
        code: 'transition-missing', from, to, frame: frame ?? null, list: list ?? null, seen,
      });
    }
  }
  if (final !== expect.final) {
    fail('预期结束于 ' + expect.final + '，实际为 ' + final, {
      code: 'final-frame', expected: expect.final ?? null, actual: final ?? null,
    });
  }
  if (expect.clicks !== undefined && clicks.length !== expect.clicks) {
    fail('预期点击 ' + expect.clicks + ' 次，实际 ' + clicks.length + ' 次', {
      code: 'click-count', expected: expect.clicks, actual: clicks.length,
    });
  }
  for (const click of clicks) {
    if (!click.matched) {
      fail(`${click.from} 上的点击 (${click.x}, ${click.y}) 未命中任何区域`, {
        code: 'click-unmatched', frame: click.from, target: click.to ?? null,
      });
    }
  }
  if (expect.inputs !== undefined) {
    if (!operations) {
      untestable = true;
      fail('缺少输入记录', { code: 'inputs-missing' });
    } else if (operations.length !== expect.inputs.length || operations.some((input, i) => input.op !== expect.inputs[i])) {
      fail('预期输入 ' + JSON.stringify(expect.inputs) + '，实际 ' + JSON.stringify(operations.map(i => i.op)), {
        code: 'input-sequence', expected: expect.inputs, actual: operations.map(i => i.op),
      });
    }
  }
  for (const input of operations ?? []) {
    if (input.op === 'swipe' && !input.matched) {
      fail(`${input.from} 上的滑动终点 (${input.x}, ${input.y}) 未命中任何区域`, {
        code: 'swipe-unmatched', frame: input.from,
      });
    }
  }
  return { ...verdict(failures, untestable), issues };
}

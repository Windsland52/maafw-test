import { readFileSync } from 'node:fs';
import { unsupportedRecognition } from './candidates.mjs';
import { dependencyIssue } from './dependencies.mjs';

// Only the winning OCR result can describe a recognition. Composite recognizers
// may have several hits, in which case a single label would be misleading.
export function matchedText(reco) {
  if (!reco || reco.hit === false) return;
  if (Array.isArray(reco.detail)) {
    // Only use the sub-result owning the selected box.
    const hits = reco.detail.filter(child => child.box?.length === 4 &&
      child.box.every((n, i) => n === reco.box?.[i]));
    return hits.length === 1 ? matchedText(hits[0]) : undefined;
  }
  const text = reco.detail?.best?.text;
  if (typeof text === 'string' && text.length <= 40) return text.trim() || undefined;
}

// No task traversal. Only invoke a matching, explicitly requested input action.
async function isolatedAction(context, screen, probe, detail, node) {
  const { type: action, param } = node.action;
  if (action !== probe.action || !['Click', 'Swipe', 'DoNothing'].includes(action)) return { action };
  if ([param?.target, param?.begin, param?.end].some(v => typeof v === 'string')) {
    return { action, error: '动作依赖其他节点的识别结果，请使用场景测试' };
  }
  const start = screen.operations.length;
  const result = await context.run_action(probe.node, detail.box, JSON.stringify(detail.detail ?? {}), {
    [probe.node]: { pre_delay: 0, post_delay: 0, pre_wait_freezes: 0, post_wait_freezes: 0 },
  });
  const inputs = screen.operations.slice(start).map(({ op, x, y, arg }) => ({
    op, end: x === undefined ? undefined : [x, y],
    start: op === 'swipe' ? [arg.x1, arg.y1] : undefined,
  }));
  return { action, completed: result?.success === true, inputs };
}

// Decode through MaaFW's own image path (OpenCV) so a non-empty file that is
// not a usable image (Git LFS pointer, truncated PNG, ...) is reported.
function templateDecoder(maa) {
  const cache = new Map();
  return path => {
    if (cache.has(path)) return cache.get(path);
    let reason;
    try {
      const bytes = readFileSync(path);
      if (!bytes.length) reason = '文件为空';
      else if (bytes.subarray(0, 23).toString('utf8') === 'version https://git-lfs') reason = 'Git LFS 指针不是图片';
      else {
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        maa.Global.resize_image(buffer, 1, 1);
      }
    } catch {
      reason = '图片无法解码';
    }
    cache.set(path, reason);
    return reason;
  };
}

// Asset leniency never supplies missing execution capabilities. Only isolated
// probes lack the history required by a named ROI.
export function recognitionChecker({ maa, lookup, bundles, ocrModelDir, allowMissingResources, customRecognitions, isolated, rejectMissingCustom }) {
  const canDecode = templateDecoder(maa);
  return (node, data = lookup(node)) => {
    if (!data) return '节点不存在';
    if (isolated && data.enabled === false) return '节点未启用';
    let missing;
    const issue = unsupportedRecognition(data.recognition, lookup, {
      isolated,
      hasCustom(name) {
        if (customRecognitions?.has(name)) return true;
        missing = name;
        return false;
      },
    });
    if (issue === 'custom-recognition') {
      const reason = '未注册 Custom recognizer ' + (missing ?? '');
      // The explicit probe API has always rejected unregistered callbacks.
      if (rejectMissingCustom) throw Object.assign(Error(node + ': ' + reason), { status: 'untestable' });
      return reason;
    }
    if (issue) return issue;
    if (!allowMissingResources) return dependencyIssue(data.recognition, lookup, bundles, { canDecode, ocrModelDir });
  };
}

export async function probeFrames({ tasker, res, screen, probes, samples, lookup, check }) {
  const recognition = [];
  const unavailable = [];
  if (!probes.length) return { recognition, unavailable };
  const entry = '@maafw-test/recognition';
  if (res.node_list.includes(entry)) throw Error('reserved node ' + entry);
  const issues = new Map();
  for (const node of new Set(probes.map(p => p.node))) {
    const reason = check(node);
    if (reason) {
      issues.set(node, reason);
      unavailable.push({ node, reason });
    }
  }

  // One task context per pair. The Tasker also retains latest-node references
  // beyond a task's lifetime, so clear its cache between independent probes.
  let current;
  res.register_custom_action(entry, async ({ context }) => {
    const { frame, node } = current;
    const detail = await context.run_recognition(node, screen.image(frame));
    const score = detail?.detail?.best?.score;
    const action = samples && current.action && detail?.hit ?
      await isolatedAction(context, screen, current, detail, lookup(node)) : undefined;
    recognition.push({ frame, node, hit: detail?.hit ?? null, box: detail?.hit ? detail.box : undefined,
      text: matchedText(detail), score: Number.isFinite(score) ? score : undefined, ...action });
    return true;
  });
  const override = { [entry]: { action: 'Custom', custom_action: entry, next: [], pre_delay: 0, post_delay: 0 } };
  for (const [index, probe] of probes.entries()) {
    const { frame, node } = probe;
    if (issues.has(node)) {
      recognition.push({ frame, node, hit: null, error: issues.get(node) });
      continue;
    }
    current = probe;
    const job = tasker.post_task(entry, override);
    await job.wait();
    if (!job.succeeded || recognition.length !== index + 1) throw Error('单图识别任务未完成 ' + frame + ' / ' + node);
    tasker.clear_cache();
  }
  return { recognition, unavailable };
}

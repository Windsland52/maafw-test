import { closeSync, openSync, readSync, realpathSync } from 'node:fs';
import { invalid, list, names } from '../shared/schema.mjs';
import { execute } from '../execution/subprocess.mjs';

// A replay must stay in one controller coordinate system. For independent
// recognition probes a directory may contain multiple resolutions.
export function batches(frames) {
  const groups = new Map();
  for (const [frame, file] of Object.entries(frames)) {
    const header = Buffer.alloc(24);
    const fd = openSync(file, 'r');
    try {
      if (readSync(fd, header) !== 24 || header.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
        throw Error(file + ' 不是 PNG');
      }
    } finally {
      closeSync(fd);
    }
    const size = header.toString('hex', 16, 24);
    if (!groups.has(size)) groups.set(size, []);
    groups.get(size).push([frame, file]);
  }
  return [...groups.values()].flatMap(group => {
    const parts = [];
    for (let i = 0; i < group.length; i += 24) parts.push(Object.fromEntries(group.slice(i, i + 24)));
    return parts;
  });
}

// Only node examples may opt into an isolated action. Ordinary scans stay read-only.
export function probeSamples({ bundles, frames, probes, runtime, timeoutMs = 120000, allowMissingResources = false }) {
  if (!list(bundles, 'bundles').length) invalid('bundles', 'no resource bundles');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) invalid('timeoutMs', 'invalid timeout');
  const screens = Object.entries(frames).map(([name, file]) => ({ name, path: realpathSync(file), transitions: [] }));
  return execute({ recognitionOnly: true, samples: true, runtime, allowMissingResources,
    bundles: bundles.map(dir => realpathSync(dir)), screens, probes }, timeoutMs);
}

/** Probe registered frames without starting a project task or executing its actions. */
export function recognizeFrames({ bundles, frames, nodes, pairs, runtime, scan, timeoutMs = 120000, allowMissingResources = false }) {
  if (!list(bundles, 'bundles').length) invalid('bundles', 'no resource bundles');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) invalid('timeoutMs', 'invalid timeout');
  const screens = Object.entries(frames).map(([name, file]) => ({
    name, path: realpathSync(file), transitions: [],
  }));
  const dirs = bundles.map(dir => realpathSync(dir));
  if (scan) {
    if (!screens.length || !(scan.all || scan.nodes?.length || scan.owners?.length)) {
      invalid('scan', 'expected frames and at least one owner, node or --all');
    }
    return execute({ recognitionOnly: true, runtime, bundles: dirs, screens, scan, allowMissingResources }, timeoutMs);
  }
  const required = names(nodes, 'nodes');
  if (!screens.length || !required.length) invalid('recognition', 'expected frames and nodes');
  const probes = pairs === undefined
    ? screens.flatMap(({ name: frame }) => required.map(node => ({ frame, node })))
    : list(pairs, 'pairs').map(({ frame, node }) => {
      if (!Object.hasOwn(frames, frame) || !required.includes(node)) invalid('pairs', 'unregistered frame or node');
      return { frame, node };
    });
  if (!probes.length) invalid('pairs', 'no recognition pairs');
  return execute({ recognitionOnly: true, runtime, bundles: dirs, screens, required, probes, allowMissingResources }, timeoutMs);
}

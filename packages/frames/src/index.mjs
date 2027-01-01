// In-process FramesScreen device. The caller owns the native runtime and assertions.
import { readFileSync } from 'node:fs';

export function createFrameDevice(screens) {
  if (!Array.isArray(screens) || !screens.length) throw new Error('expected at least one screen');
  const byName = new Map();
  for (const { name, transitions = [] } of screens) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('expected screen name');
    if (byName.has(name)) throw new Error('duplicate screen ' + name);
    if (!Array.isArray(transitions)) throw new Error(name + ': expected transitions');
    byName.set(name, { name, transitions: structuredClone(transitions) });
  }
  for (const { name, transitions } of byName.values()) {
    for (const { area, target } of transitions) {
      if (!byName.has(target)) throw new Error(name + ': unknown target ' + target);
      if (!Array.isArray(area) || area.length !== 4 || ![...area].every(Number.isSafeInteger) ||
          area[2] <= 0 || area[3] <= 0) throw new Error(name + ': invalid transition area');
    }
  }
  for (const { name, path, image } of screens) {
    if ((image === undefined) === (path === undefined)) throw new Error(name + ': supply either path or image');
    if (path !== undefined && (typeof path !== 'string' || !path)) throw new Error(name + ': expected path');
    const bytes = path === undefined ? image : readFileSync(path);
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error(name + ': expected image bytes');
    // MaaFW expects exactly one encoded image, never the surrounding Node buffer pool.
    byName.get(name).image = Uint8Array.from(bytes).buffer;
  }
  let current = byName.get(screens[0].name);
  return {
    screen: () => current.name,
    screencap: () => current.image,
    point(x, y) {
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) throw new Error('expected integer coordinates');
      const from = current.name;
      const region = current.transitions.findIndex(({ area: [left, top, width, height] }) =>
        x >= left && x < left + width && y >= top && y < top + height);
      const hit = region === -1 ? undefined : current.transitions[region];
      if (hit) current = byName.get(hit.target);
      return { from, to: current.name, matched: !!hit, moved: current.name !== from,
        region: hit ? region : null };
    },
  };
}

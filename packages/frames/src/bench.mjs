import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFrameDevice } from './index.mjs';

function shotWriter(dir) {
  if (dir === undefined) return;
  let last = 0;
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return (image, at) => {
    last = Math.max(at, last + 1);
    const d = new Date(last);
    const day = [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('.');
    const time = [pad(d.getHours()), pad(d.getMinutes()), pad(d.getSeconds()), pad(d.getMilliseconds(), 3)].join('.');
    const name = day + '-' + time + '.png';
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), new Uint8Array(image), { flag: 'wx' });
    return name;
  };
}

/** Compatible with the local MaaFrameworkBench frames actor. Only the host sees the trace. */
export function createFrameActor(screens, shotsDir) {
  const device = createFrameDevice(screens);
  const save = shotWriter(shotsDir);
  const history = [{ screen: device.screen(), at: Date.now() }];
  const ops = [];

  function input(op, arg, x, y) {
    const { from, to, moved } = device.point(x, y);
    const at = Date.now();
    if (moved) history.push({ screen: to, at });
    ops.push({ op, arg, screen: from, ok: true, moved, at });
    return true;
  }

  const actor = {
    connect: () => true,
    request_uuid: () => 'custom-ctrl-0001',
    get_features: () => [],
    get_info: () => JSON.stringify({ type: 'custom' }),
    screencap() {
      const at = Date.now();
      const image = device.screencap();
      const shot = save?.(image, at);
      ops.push({ op: 'screencap', screen: device.screen(), ok: true, moved: false, at, ...(shot && { shot }) });
      return image;
    },
    click: (x, y) => input('click', { x, y }, x, y),
    swipe: (x1, y1, x2, y2) => input('swipe', { x1, y1, x2, y2 }, x2, y2),
    touch_down: (contact, x, y) => input('touch_down', { contact, x, y }, x, y),
    touch_up(contact) {
      ops.push({ op: 'touch_up', arg: { contact }, screen: device.screen(), ok: true, moved: false, at: Date.now() });
      return true;
    },
    shell(cmd) {
      ops.push({ op: 'shell', arg: { cmd }, screen: device.screen(), ok: false, moved: false, at: Date.now() });
      return null;
    },
    inactive: () => true,
  };
  return { actor, screen: device.screen, ops: () => ops.slice(), state: () => history.slice() };
}

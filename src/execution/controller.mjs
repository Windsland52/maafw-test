import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createFrameDevice } from '@windsland52/maafw-test/frames';
import { createFrameActor } from '@windsland52/maafw-test/frames/bench';
import { remoteFramesActor } from '@windsland52/maafw-test/frames/remote';

// Apply each completed gesture once. Keep the logical inputs separate from
// screenshot deliveries: polling can request the same image many times.
export function createScenarioController(screens) {
  const device = createFrameDevice(screens);
  const operations = [];
  const captures = [];
  const contacts = new Map();

  function point(op, x, y, arg) {
    operations.push({ op, x, y, ...device.point(x, y), ...(arg && { arg }) });
    return true;
  }

  function record(op, arg) {
    const from = device.screen();
    operations.push({ op, from, to: from, arg });
    return true;
  }

  const actor = {
    connect: () => true,
    request_uuid: () => 'offline-scenario',
    get_info: () => JSON.stringify({ type: 'offline-scenario', screen: device.screen() }),
    inactive: () => true,
    get_features: () => ['mouse', 'keyboard'],
    screencap() {
      captures.push({ frame: device.screen(), afterInputs: operations.length });
      return device.screencap();
    },
    click: (x, y) => point('click', x, y),
    swipe: (x1, y1, x2, y2, duration) => point('swipe', x2, y2, { x1, y1, x2, y2, duration }),
    touch_down(contact, x, y) {
      contacts.set(contact, { x1: x, y1: y, x2: x, y2: y, contact, moved: false });
      return true;
    },
    touch_move(contact, x, y, pressure) {
      const drag = contacts.get(contact);
      // Hover moves have no pressed contact. They must not cause a later click.
      if (!drag) return record('touch_move', { contact, x, y, pressure });
      drag.moved ||= x !== drag.x1 || y !== drag.y1;
      drag.x2 = x;
      drag.y2 = y;
      return true;
    },
    touch_up(contact) {
      const drag = contacts.get(contact);
      if (!drag) return record('touch_up', { contact });
      contacts.delete(contact);
      const { moved, ...arg } = drag;
      return moved ? point('swipe', arg.x2, arg.y2, arg) : point('click', arg.x2, arg.y2, { contact });
    },
    click_key: keycode => record('click_key', { keycode }),
    input_text: text => record('input_text', { text }),
    key_down: keycode => record('key_down', { keycode }),
    key_up: keycode => record('key_up', { keycode }),
    start_app: intent => record('start_app', { intent }),
    stop_app: intent => record('stop_app', { intent }),
    scroll: (dx, dy) => record('scroll', { dx, dy }),
    relative_move: (dx, dy) => record('relative_move', { dx, dy }),
    shell(cmd, timeout) {
      record('shell', { cmd, timeout });
      return null;
    },
  };
  return { actor, current: device.screen, operations, captures };
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function createScreens(maa, screens) {
  const images = [];
  const matches = new Map();
  const hashes = Object.create(null);
  let width, height;
  function imageKey(bytes) {
    // Re-encode with the same codec: the supplied PNG and reco.raw may use different compression.
    return digest(Buffer.from(maa.Global.resize_image(bytes, width, height)));
  }
  for (const { name: id, path: file, transitions } of screens) {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error(id + ': expected a PNG up to 32 MiB');
    const bytes = readFileSync(file);
    if (bytes.length < 33 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw new Error(id + ': expected PNG');
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
    if (!w || !h || w * h > 32 * 1024 * 1024) throw new Error(id + ': invalid PNG dimensions');
    width ??= w;
    height ??= h;
    if (width !== w || height !== h) throw new Error(id + ': mixed frame dimensions');
    for (const { area: [x, y, w, h] } of transitions) {
      if (x + w > width || y + h > height) throw new Error(id + ': click area outside frame');
    }
    images.push({ name: id, image: bytes, transitions });
    hashes[id] = digest(bytes);
    const key = imageKey(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    if (!matches.has(key)) matches.set(key, []);
    matches.get(key).push(id);
  }
  return {
    ...createScenarioController(images), hashes,
    image(id) {
      const bytes = images.find(i => i.name === id).image;
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    identify(raw) {
      if (!raw?.byteLength) return undefined;
      const buf = Buffer.from(raw);
      if (buf.length < 24 || buf.readUInt32BE(16) !== width || buf.readUInt32BE(20) !== height) return [];
      return matches.get(imageKey(raw)) ?? [];
    },
  };
}

export function openDevice(maa, screens, device) {
  if (!device) return createScreens(maa, screens);
  if (device.screens) {
    const local = createFrameActor(device.screens, device.shotsDir);
    return { actor: local.actor, local };
  }
  // MaaFW can retry after a rejected controller call. Retain the transport
  // failure even when a subsequent action succeeds.
  const remote = {};
  remote.actor = remoteFramesActor(device.url, device.token, error => { remote.error ??= error; });
  return remote;
}

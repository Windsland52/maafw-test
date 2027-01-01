// This file is also distributed alone with the remote controller in standalone
// self-tests. Keep the only runtime dependency here the caller's maa-node.
import { createRequire } from 'node:module';

// Pull the parsed nodes out of the engine so scans, samples and scenarios all
// inspect the same normalized recognition parameters MaaFW actually runs.
function nodeLookup(res) {
  const available = new Set(res.node_list);
  const cache = new Map();
  return name => {
    if (!available.has(name)) return;
    if (!cache.has(name)) cache.set(name, res.get_node_data_parsed(name));
    return cache.get(name);
  };
}

export function loadFramework(runtime, logDir) {
  const require = createRequire(import.meta.url);
  let maa;
  try {
    maa = require(runtime?.main ?? '@maaxyz/maa-node');
  } catch (error) {
    throw new Error('无法加载 MaaFW ' + (runtime?.version ?? '@maaxyz/maa-node') + ' 及对应平台的原生库。' + error.message);
  }
  if (runtime && maa.Global.version.replace(/^v/, '') !== runtime.version) {
    throw Error('MaaFW 版本不一致，要求 ' + runtime.version + '，实际 ' + maa.Global.version);
  }
  if (logDir) maa.Global.log_dir = logDir;
  maa.Global.stdout_level = 'Off';
  maa.Global.debug_mode = true;
  return maa;
}

export async function createSession(maa, actor, { bundles, ocrModelDir, checkActions = true }) {
  const res = new maa.Resource();
  const ctrl = new maa.CustomController(actor);
  const tasker = new maa.Tasker();
  function destroy() {
    tasker.destroy();
    ctrl.destroy();
    res.destroy();
  }
  try {
    for (const dir of bundles) {
      const job = res.post_bundle(dir);
      await job.wait();
      if (!job.succeeded) throw new Error('failed to load bundle ' + dir);
    }
    if (ocrModelDir) {
      const job = res.post_ocr_model(ocrModelDir);
      await job.wait();
      if (!job.succeeded) throw new Error('failed to load OCR model ' + ocrModelDir);
    }
    const lookup = nodeLookup(res);
    // Command bypasses the offline controller, including inside an agent.
    if (checkActions) {
      for (const name of res.node_list) {
        if (lookup(name)?.action?.type === 'Command') {
          throw new Error(name + ': Command actions are not run by the offline scenario worker');
        }
      }
    }
    ctrl.screenshot_use_raw_size = true;
    await ctrl.post_connection().wait();
    if (!ctrl.connected) throw new Error('offline controller failed to connect');
    tasker.controller = ctrl;
    tasker.resource = res;
    return { res, ctrl, tasker, lookup, destroy };
  } catch (error) {
    destroy();
    throw error;
  }
}

export async function postTask(tasker, { entry, override = {}, onEvent, onContext }) {
  // Stream full events independently of the capped recognition diagnostics.
  // Read the OCR result while its ID is still available in the native tasker.
  let eventError;
  function emit(msg, detail) {
    if (!onEvent || eventError) return;
    try {
      const event = { ...msg, at: Date.now() };
      if (msg.msg === 'Recognition.Succeeded') event.text = detail?.detail?.best?.text ?? null;
      onEvent(event);
    } catch (error) {
      eventError = error;
    }
  }
  if (onEvent) tasker.add_sink((_, msg) => emit(msg));
  tasker.add_context_sink((_, msg) => {
    let detail;
    const recognition = () => {
      if (msg.reco_id != null) detail ??= tasker.recognition_detail(String(msg.reco_id));
      return detail;
    };
    emit(msg, onEvent && msg.msg === 'Recognition.Succeeded' ? recognition() : undefined);
    onContext?.(msg, recognition);
  });
  const task = tasker.post_task(entry, override);
  await task.wait();
  if (eventError) throw eventError;
  return task;
}

/** Standalone diagnostics in a single-use process with a caller-provided controller. */
export async function runControllerTask({ actor, bundles, entry, ocrModelDir, logDir, onEvent }) {
  const maa = loadFramework(undefined, logDir);
  maa.Global.capture_config = true;
  const session = await createSession(maa, actor, { bundles, ocrModelDir });
  try {
    const task = await postTask(session.tasker, { entry, onEvent });
    return Number(session.tasker.task_detail(task.id)?.status ?? 0);
  } finally {
    session.destroy();
  }
}

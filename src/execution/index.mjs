import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fields, invalid, list, mapping, text } from '../shared/schema.mjs';
import { execute } from './subprocess.mjs';
import { runNative } from './engine.mjs';

function pipelineInput(options) {
  fields(options, 'pipeline', ['runtime', 'bundles', 'entry', 'agents', 'device', 'ocrModelDir',
    'logDir', 'allowMissingResources', 'onEvent']);
  const { entry, bundles, agents = [], device, runtime, ocrModelDir, logDir, allowMissingResources, onEvent } = options;
  text(entry, 'entry');
  if (!list(bundles, 'bundles').length) invalid('bundles', 'no resource bundles');
  list(agents, 'agents');
  if (onEvent !== undefined && typeof onEvent !== 'function') invalid('onEvent', 'expected a function');
  mapping(device, 'device');
  let target;
  if ('url' in device || 'token' in device) {
    fields(device, 'device', ['url', 'token']);
    target = { url: text(device.url, 'device.url'), token: text(device.token, 'device.token') };
  } else {
    fields(device, 'device', ['screens', 'shotsDir']);
    if (!list(device.screens, 'device.screens').length) invalid('device.screens', 'expected at least one screen');
    target = {
      screens: device.screens.map(({ name, path, transitions }) => ({ name, path: realpathSync(path), transitions })),
      shotsDir: device.shotsDir === undefined ? undefined : resolve(device.shotsDir),
    };
  }
  return {
    entry, runtime, agents, allowMissingResources, device: target,
    bundles: bundles.map(dir => realpathSync(dir)),
    ocrModelDir: ocrModelDir === undefined ? undefined : realpathSync(ocrModelDir),
    logDir: logDir === undefined ? undefined : resolve(logDir),
  };
}

/** Execute a pipeline in a disposable worker. No assertions, probes or task overrides. */
export async function executePipeline({ timeoutMs = 30000, ...options }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) invalid('timeoutMs', 'invalid timeout');
  return execute(pipelineInput(options), timeoutMs, options.onEvent);
}

/** Only for supervisors that already isolate, time out and terminate their own single-use child. */
export async function executePipelineInProcess(options) {
  return runNative(pipelineInput(options), options.onEvent);
}

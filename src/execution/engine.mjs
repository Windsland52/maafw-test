import { loadFramework, createSession } from '../runtime/native.mjs';
import { startAgents } from '../runtime/agents.mjs';
import { scanTargets } from '../recognition/candidates.mjs';
import { probeFrames, recognitionChecker } from '../recognition/probes.mjs';
import { openDevice } from './controller.mjs';
import { replay } from './replay.mjs';

async function runSession(maa, { bundles, screens, device, ocrModelDir, entry, stopAfter = [], required = [], probes = [],
  recognitionOnly = false, scan, samples, allowMissingResources = false, agents = [] }, onEvent) {
  maa.Global.capture_config = !recognitionOnly;
  const screen = openDevice(maa, screens, device);
  const { res, ctrl, tasker, lookup, destroy } = await createSession(maa, screen.actor, {
    bundles, ocrModelDir, checkActions: !recognitionOnly || agents.length > 0,
  });
  let agentState;
  try {
    const available = new Set(res.node_list);
    for (const name of recognitionOnly ? required : [entry, ...required]) {
      if (!available.has(name)) throw new Error('unknown scenario node ' + name);
    }
    const selection = scan && scanTargets(res, scan);
    if (selection) {
      probes = screens.flatMap(({ name: frame }) => selection.targets.map(node => ({ frame, node })));
    }
    if (agents.length) {
      agentState = await startAgents({ maa, resource: res, agents });
      // MSE's launch flow also forwards Resource/Controller/Tasker events to
      // every agent; sinks may be required for project custom actions.
      for (const client of agentState.clients) {
        client.register_controller_sink(ctrl);
        client.register_resource_sink(res);
        client.register_tasker_sink(tasker);
      }
    }
    const check = recognitionChecker({ maa, lookup, bundles, ocrModelDir, allowMissingResources,
      customRecognitions: agentState?.customRecognitions, isolated: recognitionOnly,
      rejectMissingCustom: recognitionOnly && !samples && !scan });
    const result = recognitionOnly
      ? await probeFrames({ tasker, res, screen, probes, samples, lookup, check })
      : await replay({ tasker, screen, entry, onEvent, stopAfter, lookup, check, customActions: agentState?.customActions });
    if (screen.error) throw screen.error;
    return { ...selection, ...result, ...(screen.hashes && { frameHashes: screen.hashes }), framework: maa.Global.version, resourceHash: res.hash };
  } finally {
    agentState?.stop();
    destroy();
  }
}

// The worker's timeout covers the entire case. Isolate probe state from the
// replay, including controller input, resource overrides and AgentServer state.
export async function runNative(input, onEvent) {
  const maa = loadFramework(input.runtime, input.logDir);
  if (input.recognitionOnly) return runSession(maa, input);
  const actual = await runSession(maa, input, onEvent);
  if (input.device) return actual;
  actual.recognition = [];
  if (!input.probes?.length) return actual;
  const groups = input.agents?.length ? input.probes.map(probe => [probe]) : [input.probes];
  for (const probes of groups) {
    const wanted = new Set(probes.map(p => p.frame));
    const screens = input.screens.filter(s => wanted.has(s.name)).map(s => ({ ...s, transitions: [] }));
    const result = await runSession(maa, { ...input, recognitionOnly: true, probes, screens });
    for (const row of result.recognition) {
      if (result.frameHashes[row.frame] !== actual.frameHashes[row.frame]) {
        throw Error('场景回放与独立识别之间截图发生变化 ' + row.frame);
      }
      // Even an agent log written under a bundle changes MaaFW's directory hash.
      // Attribute each observation to its own resource load.
      actual.recognition.push({ ...row, resourceHash: result.resourceHash });
    }
    for (const issue of result.unavailable) {
      if (!actual.unavailable.some(item => item.node === issue.node && item.reason === issue.reason)) {
        actual.unavailable.push(issue);
      }
    }
  }
  return actual;
}

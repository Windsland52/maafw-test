import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { cleanupOrphanAgents } from '../runtime/agents.mjs';

// Existing library users may provide maa-node themselves. Packaged consumers can
// also use a runtime prepared by the CLI, without a download during a test.
function hasBinding() {
  try {
    createRequire(import.meta.url).resolve('@maaxyz/maa-node');
    return true;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    return false;
  }
}

// One native runtime per case. A timeout/crash is an execution error, never a pass.
export async function execute(input, timeoutMs, onEvent) {
  if (!input.runtime && (process.env.MAAFW_VERSION || !hasBinding())) {
    const { prepareRuntime } = await import('../runtime/versions.mjs');
    input.runtime = await prepareRuntime({ version: process.env.MAAFW_VERSION, offline: true });
  }
  return new Promise((resolve, reject) => {
    const child = fork(new URL('./worker.mjs', import.meta.url), [], {
      execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      timeout: timeoutMs, killSignal: 'SIGKILL',
    });
    let message;
    let eventError;
    child.on('error', reject);
    child.on('message', value => {
      if (!value.event) {
        message = value;
        return;
      }
      if (eventError) return;
      try {
        onEvent(value.event);
      } catch (error) {
        eventError = error;
        child.kill('SIGKILL');
      }
    });
    child.once('close', (code, signal) => {
      // A SIGKILLed worker cannot stop the AgentServer children it spawned.
      cleanupOrphanAgents(child.pid);
      if (eventError) reject(eventError);
      else if (message?.error) reject(Object.assign(new Error(message.error), { status: message.status ?? 'error' }));
      else if (child.killed) reject(new Error('scenario timed out after ' + timeoutMs + ' ms'));
      else if (code !== 0 || !message?.result) reject(new Error('scenario worker exited: ' + (signal ?? code)));
      else resolve(message.result);
    });
    child.send({ ...input, stream: Boolean(onEvent) });
  });
}

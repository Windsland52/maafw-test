// AgentServer children for project Custom actions/recognitions.
//
// Same lifecycle as MSE's maa.launch-task path (maa-server setupInst/startAgent):
// resolve interface.json agent declarations, start one Client per agent, bind
// the same Resource and verify the handshake before a task runs. The MSE host
// starts children through vscode.Task / a debug session; this CLI has no VS Code
// host, so it spawns them directly. The worker registers controller/resource/
// tasker sinks on every client like setupInst does. Killing children before
// destroying clients avoids a disconnect handshake that may block after exit.
// The timeout/connection-race details follow maa-tools' test.agent launcher.
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_AGENT_CONNECT_TIMEOUT_MS = 30000;

export function agentPidFile(pid) {
  return join(tmpdir(), 'maafw-test-agent-pids-' + pid + '.json');
}

/** The worker was killed before it could stop children: kill the pids it recorded. */
export function cleanupOrphanAgents(pid) {
  const file = agentPidFile(pid);
  let pids;
  try { pids = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
  for (const childPid of Array.isArray(pids) ? pids : []) {
    if (!Number.isSafeInteger(childPid) || childPid === process.pid) continue;
    try { process.kill(childPid, 'SIGKILL'); } catch {}
  }
  try { rmSync(file, { force: true }); } catch {}
}

class AgentHandshakeError extends Error {
  constructor(connectSettled) {
    super('agent 进程在连接握手期间退出');
    this.connectSettled = connectSettled;
  }
}

/** Settle when connect settles or when the child exits, without waiting out the connect timeout. */
async function raceAgentHandshake(connect, child, onStranded) {
  let settled = false;
  const settledConnect = connect.finally(() => { settled = true; });
  settledConnect.catch(() => {});
  const exit = new Promise((_, reject) => {
    const fail = () => reject(new AgentHandshakeError(settled));
    if (child.exitCode !== null || child.signalCode !== null) { fail(); return; }
    child.once('exit', fail);
  });
  exit.catch(() => {});
  try {
    await Promise.race([settledConnect, exit]);
  } catch (error) {
    if (error instanceof AgentHandshakeError && !error.connectSettled) onStranded?.(settledConnect);
    throw error;
  }
}

async function spawnAgent(config, identifier, logPath) {
  let fd;
  try {
    fd = openSync(logPath, 'a');
  } catch (error) {
    throw Error('无法写入 agent 日志 ' + logPath + '：' + error.message);
  }
  let child;
  try {
    child = spawn(config.childExec, [...(config.childArgs ?? []), identifier], {
      cwd: config.cwd ?? process.cwd(),
      env: { ...process.env, ...(config.env ?? {}) },
      stdio: ['ignore', fd, fd],
      windowsHide: true,
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', error => reject(Error('无法启动 agent ' + config.childExec + '：' + error.message)));
    });
  } catch (error) {
    try { child?.kill(); } catch {}
    throw error;
  } finally {
    try { closeSync(fd); } catch {}
  }
  // Errors after spawn (e.g. a broken pipe) must not become an unhandled event.
  child.on('error', () => {});
  return child;
}

function makeIdentifier(prefix, index) {
  const suffix = process.pid + '-' + index + '-' + Date.now().toString(36);
  return prefix ? prefix + '-' + suffix : 'maafw-test-' + suffix;
}

/**
 * Start and connect every configured AgentServer against `resource`.
 * Returns the union of registered custom names plus `stop()`. On any failure
 * all already-started children are stopped before the error is rethrown.
 */
export async function startAgents({ maa, resource, agents, logDir = tmpdir() }) {
  const states = [];
  const pidFile = agentPidFile(process.pid);
  // connect() is native async work. Destroying its client before that work
  // settles can use freed memory; wait for settle in that one failure case.
  const pendingClients = new WeakSet();

  function destroyClient(client) {
    if (pendingClients.has(client)) return;
    try { client.destroy(); } catch {}
  }

  function stop() {
    for (const state of states) {
      try { state.child.kill(); } catch {}
    }
    for (const state of states) destroyClient(state.client);
    try { rmSync(pidFile, { force: true }); } catch {}
    states.length = 0;
  }

  function writePids() {
    try {
      writeFileSync(pidFile, JSON.stringify(states.map(state => state.child.pid).filter(Number.isSafeInteger)));
    } catch {
      // The pid file is only a fallback for a killed worker.
    }
  }

  for (const [index, config] of agents.entries()) {
    const logPath = join(logDir, 'maafw-test-agent-' + process.pid + '-' + index + '.log');
    const client = new maa.Client(makeIdentifier(config.identifier, index));
    let child;
    try {
      child = await spawnAgent(config, client.identifier, logPath);
      states.push({ client, child, logPath, label: config.childExec });
      writePids();
      client.bind_resource(resource);
      client.timeout = String(config.connectTimeoutMs ?? DEFAULT_AGENT_CONNECT_TIMEOUT_MS);
      try {
        await raceAgentHandshake(client.connect(), child, settled => {
          pendingClients.add(client);
          settled.finally(() => {
            pendingClients.delete(client);
            try { client.destroy(); } catch {}
          }).catch(() => {});
        });
      } catch (error) {
        throw Error(error instanceof AgentHandshakeError ? error.message : (error?.message ?? String(error)));
      }
      if (!client.connected || !client.alive) throw Error('连接后 agent 不可用');
      client.timeout = String(Number.MAX_SAFE_INTEGER);
    } catch (error) {
      stop();
      throw Error('agent 启动失败：' + config.childExec + '（' + (error?.message ?? String(error)) + '）；日志 ' + logPath);
    }
  }

  const customActions = new Set(states.flatMap(state => state.client.custom_action_list ?? []));
  const customRecognitions = new Set(states.flatMap(state => state.client.custom_recognition_list ?? []));
  return {
    customActions,
    customRecognitions,
    clients: states.map(state => state.client),
    logs: states.map(state => state.logPath),
    stop,
  };
}

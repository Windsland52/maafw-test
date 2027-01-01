import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parse as parseJsonc, printParseErrorCode } from 'jsonc-parser';
import { DEFAULT_AGENT_CONNECT_TIMEOUT_MS } from './agents.mjs';

function expandProjectDir(value, root) {
  return value.replaceAll('{PROJECT_DIR}', root);
}

// A bare command (no path separator, not relative) is resolved by the OS via PATH.
function isBareCommand(command) {
  return !isAbsolute(command) && !command.includes('/') && !command.includes('\\') && !command.startsWith('.');
}

function resolveCommand(command, root) {
  return isBareCommand(command) ? command : resolve(root, command);
}

function parseError(source, error) {
  let line = 1;
  let column = 1;
  for (let i = 0; i < error.offset && i < source.length; i++) {
    if (source[i] === '\n') { line++; column = 1; } else column++;
  }
  return printParseErrorCode(error.error) + ' (' + line + ':' + column + ')';
}

/** PI v2.5.0 client variables. No PI_CONTROLLER / PI_RESOURCE: there is no real UI selection. */
export function buildAgentEnv({ maaVersion, interfaceVersion, clientVersion } = {}) {
  return {
    PI_INTERFACE_VERSION: 'v2.5.0',
    PI_CLIENT_NAME: 'maafw-test',
    PI_CLIENT_VERSION: clientVersion ?? '',
    PI_CLIENT_LANGUAGE: 'zh_cn',
    PI_CLIENT_MAAFW_VERSION: maaVersion ?? '',
    PI_VERSION: interfaceVersion ?? '',
  };
}

/**
 * Read top-level `agent` declarations from an interface.json (JSON comments and
 * trailing commas are accepted, as both projects use them). Relative programs,
 * args and `{PROJECT_DIR}` resolve against the interface directory, matching
 * the Interface V2 convention. Declarations without child_exec are ignored.
 */
export function readInterfaceAgents(interfacePath, options = {}) {
  const file = resolve(interfacePath);
  let source;
  try {
    source = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    throw Error('无法读取 interface.json：' + error.message);
  }
  const errors = [];
  const data = parseJsonc(source, errors, { allowTrailingComma: true });
  if (errors.length) throw Error('interface.json 解析失败：' + parseError(source, errors[0]));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('interface.json: expected an object');
  const root = dirname(file);
  const version = typeof data.version === 'string' ? data.version : '';
  const env = buildAgentEnv({ ...options, interfaceVersion: version });
  const declarations = data.agent === undefined ? [] : Array.isArray(data.agent) ? data.agent : [data.agent];
  const agents = [];
  for (const [index, item] of declarations.entries()) {
    const at = 'interface.json agent[' + index + ']';
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(at + ': expected an object');
    const exec = item.child_exec;
    // Interface files may keep incomplete declarations; extension ignores them too.
    if (exec === undefined) continue;
    if (typeof exec !== 'string' || !exec.trim()) throw Error(at + '.child_exec: expected non-empty text');
    const args = item.child_args ?? [];
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) {
      throw Error(at + '.child_args: expected a string array');
    }
    if (item.identifier !== undefined && (typeof item.identifier !== 'string' || !item.identifier.trim())) {
      throw Error(at + '.identifier: expected non-empty text');
    }
    agents.push({
      childExec: resolveCommand(expandProjectDir(exec, root), root),
      childArgs: args.map(arg => expandProjectDir(arg, root)),
      cwd: root,
      env: { ...env },
      identifier: item.identifier,
      connectTimeoutMs: DEFAULT_AGENT_CONNECT_TIMEOUT_MS,
    });
  }
  return { root, version, agents };
}

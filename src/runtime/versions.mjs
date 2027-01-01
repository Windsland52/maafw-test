import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { MaaVersionManager } from '@nekosu/maa-version-manager';

const SUPPORTED_MAJOR = 6;
const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function runtimeRoot() {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_CACHE_HOME;
  return join(base || join(homedir(), '.cache'), 'maafw', 'runtime');
}

export function exactVersion(version) {
  // The manager uses the requested version as a directory name. Never accept paths or ranges.
  if (typeof version !== 'string' || !EXACT_VERSION_PATTERN.test(version)) {
    throw Error('需要明确的 MaaFW 版本号，例如 6.0.0');
  }
  return version;
}

function versionParts(version) {
  const separator = version.indexOf('-');
  const core = separator === -1 ? version : version.slice(0, separator);
  const prerelease = separator === -1 ? [] : version.slice(separator + 1).split('.');
  return { core: core.split('.').map(Number), prerelease };
}

/** SemVer precedence without build metadata (MaaFW releases do not use it). */
export function compareVersions(a, b) {
  exactVersion(a);
  exactVersion(b);
  const left = versionParts(a);
  const right = versionParts(b);
  for (let index = 0; index < 3; index++) {
    if (left.core[index] !== right.core[index]) return left.core[index] - right.core[index];
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index++) {
    if (index >= left.prerelease.length) return -1;
    if (index >= right.prerelease.length) return 1;
    const l = left.prerelease[index];
    const r = right.prerelease[index];
    const lNumeric = /^\d+$/.test(l);
    const rNumeric = /^\d+$/.test(r);
    if (lNumeric && rNumeric) {
      const ln = l.replace(/^0+(?=\d)/, '');
      const rn = r.replace(/^0+(?=\d)/, '');
      if (ln.length !== rn.length) return ln.length - rn.length;
      if (ln !== rn) return ln < rn ? -1 : 1;
    } else if (lNumeric) {
      return -1;
    } else if (rNumeric) {
      return 1;
    } else if (l !== r) {
      return l < r ? -1 : 1;
    }
  }
  return 0;
}

function cachedVersions(cache) {
  let entries;
  try {
    entries = readdirSync(join(cache, 'install'), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter(entry => entry.isDirectory() && entry.name.startsWith(SUPPORTED_MAJOR + '.') &&
      EXACT_VERSION_PATTERN.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => compareVersions(b, a));
}

async function latestVersion(manager) {
  const version = (await manager.fetchLatest())?.version;
  if (!version) throw Error('查询 MaaFW 最新版本失败');
  exactVersion(version);
  if (!version.startsWith(SUPPORTED_MAJOR + '.')) {
    throw Error('MaaFW 最新版本 ' + version + ' 不在当前支持的 6.x 范围内；请用 --maa-version 指定 6.x 版本');
  }
  return version;
}

// A fresh process proves the actual native binding can be loaded without the
// result depending on modules or state left in this process.
const LOAD_CHECK = [
  'const main = process.argv[1];',
  'try {',
  '  const maa = require(main);',
  '  const version = String((maa && maa.Global && maa.Global.version) || "").replace(/^v/, "");',
  '  process.stdout.write(JSON.stringify({ version }));',
  '} catch (error) {',
  '  process.stdout.write(JSON.stringify({ error: String((error && error.message) || error) }));',
  '  process.exitCode = 1;',
  '}',
].join('\n');

function loadBinding(main, version) {
  const result = spawnSync(process.execPath, ['-e', LOAD_CHECK, main], {
    encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  let parsed;
  try { parsed = JSON.parse(result.stdout); } catch {}
  if (parsed?.error) return { detail: parsed.error };
  if (result.error) return { detail: result.error.message };
  if (result.signal) return { detail: '子进程被信号终止: ' + result.signal };
  if (result.status !== 0) return { detail: (result.stderr || result.stdout || '').trim() || ('退出码 ' + result.status) };
  if (!parsed?.version) return { detail: '无法读取 MaaFW 版本' };
  if (parsed.version !== version) return { detail: '版本不一致，要求 ' + version + '，实际 ' + parsed.version };
  return { version: parsed.version };
}

function verifyRuntime(manager, version) {
  const folder = manager.versionFolder(version);
  const dir = join(manager.moduleFolder(version), '@maaxyz');
  const main = join(dir, 'maa-node', 'dist', 'index-client.js');
  const binary = 'maa-node-' + process.platform + '-' + process.arch;
  if (!existsSync(join(folder, 'timestamp')) || !existsSync(main)) {
    throw Error('未缓存完整的 MaaFW ' + version + '，请先运行 maafw-test setup --maa-version ' + version);
  }
  for (const name of ['maa-node', binary]) {
    let config;
    try {
      config = JSON.parse(readFileSync(join(dir, name, 'package.json'), 'utf8'));
    } catch (error) {
      throw Error('MaaFW ' + version + ' 缓存中的 ' + name + ' 缺少可读的 package.json：' + error.message);
    }
    if (config.name !== '@maaxyz/' + name || config.version !== version) {
      throw Error(name + ' 与指定版本 ' + version + ' 不一致');
    }
  }
  const loaded = loadBinding(main, version);
  if (loaded.detail) {
    throw Error('MaaFW ' + version + ' 的本地绑定无法加载（' + main + '）：' + loaded.detail);
  }
  return { version, main };
}

export async function prepareRuntime({
  version = 'auto', cache = runtimeRoot(), registry = 'npm', offline = false,
} = {}) {
  if (!['npm', 'cnpm'].includes(registry)) throw Error('registry 仅支持 npm 或 cnpm');
  const manager = new MaaVersionManager(resolve(cache), MaaVersionManager.registries[registry]);
  if (version === 'auto') {
    if (offline) {
      const cached = cachedVersions(cache);
      if (cached.length === 0) {
        throw Error('离线自动选择没有可用的 MaaFW 6.x 缓存；请先联网运行 maafw-test setup，或用 --maa-version 指定版本');
      }
      version = cached[0];
    } else {
      await manager.init();
      version = await latestVersion(manager);
    }
  }
  if (version === 'latest') {
    if (offline) throw Error('离线模式请指定明确版本或 auto');
    await manager.init();
    version = await latestVersion(manager);
  }
  exactVersion(version);
  const folder = manager.versionFolder(version);
  if (offline) {
    try {
      return verifyRuntime(manager, version);
    } catch (error) {
      throw Error(error.message + '。离线模式不会改动缓存；请删除 ' + folder + ' 后在联网时重新运行 ' +
        'maafw-test setup --maa-version ' + version + ' 重新准备。');
    }
  }
  await manager.init();
  if (!await manager.prepare(version, () => {})) {
    throw Error('准备 MaaFW ' + version + ' 失败，请检查版本、镜像、网络及缓存占用情况');
  }
  try {
    return verifyRuntime(manager, version);
  } catch (error) {
    // The version manager only checks that folders exist. Repair exactly the
    // requested version, never other cached versions, and only while online.
    rmSync(folder, { recursive: true, force: true });
    if (!await manager.prepare(version, () => {})) {
      throw Error('重新准备损坏的 MaaFW ' + version + ' 失败，请检查版本、镜像、网络及缓存占用情况');
    }
    try {
      return verifyRuntime(manager, version);
    } catch (retry) {
      throw Error(retry.message + '。已重新准备 ' + version + '，仍无法加载。');
    }
  }
}

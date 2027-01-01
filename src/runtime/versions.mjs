import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { MaaVersionManager } from '@nekosu/maa-version-manager';

// Keep the default runtime in sync with the binding exercised in CI.
export const recommendedVersion = '6.1.0-rc.1';

export function runtimeRoot() {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_CACHE_HOME;
  return join(base || join(homedir(), '.cache'), 'maafw', 'runtime');
}

export function exactVersion(version) {
  // The manager uses the requested version as a directory name. Never accept paths or ranges.
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version)) {
    throw Error('需要明确的 MaaFW 版本号，例如 ' + recommendedVersion);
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
  if (version === 'auto') version = recommendedVersion;
  if (version === 'latest') {
    if (offline) throw Error('离线模式请指定明确版本或 auto');
    await manager.init();
    version = (await manager.fetchLatest())?.version;
    if (!version) throw Error('查询 MaaFW 最新版本失败');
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

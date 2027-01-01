import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractReleaseNotes } from './release-notes.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const REPOSITORY_URL = 'https://github.com/Windsland52/maafw-test';
export const PACKAGE_PATHS = ['package.json', 'packages/frames/package.json'];
const PACKAGE_NAMES = ['@windsland52/maafw-test', '@windsland52/maafw-frames'];
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function normalizeRepositoryUrl(url) {
  return url.replace(/^git\+/, '').replace(/\.git$/, '').replace(/\/$/, '');
}

/**
 * 校验发布元数据本身，不读文件、不访问 registry。工作流把 tag 传给 expectedTag；
 * 本地不传时按 package.json 中的版本校验。
 */
export function validateRelease({ packages, changelog, expectedTag }) {
  const errors = [];
  if (packages.length !== PACKAGE_PATHS.length) {
    errors.push(`应提供 ${PACKAGE_PATHS.length} 个包的 package.json`);
  }
  const rootPackage = packages[0];
  const framesPackage = packages[1];
  if (rootPackage && framesPackage) {
    const packagesByName = new Map(packages.map(pkg => [pkg.name, pkg]));
    for (const name of PACKAGE_NAMES) {
      if (!packagesByName.has(name)) errors.push(`缺少包 ${name}`);
    }
    const version = rootPackage.version;
    if (!VERSION_PATTERN.test(version)) {
      errors.push(`根包版本不是有效 semver：${version}`);
    }
    if (framesPackage.version !== version) {
      errors.push(`两个包版本不一致：${rootPackage.name}@${version} / ${framesPackage.name}@${framesPackage.version}`);
    }
    for (const pkg of packages) {
      if (pkg.private === true) errors.push(`${pkg.name} 仍标记为 private`);
      if (pkg.publishConfig?.access !== 'public') {
        errors.push(`${pkg.name} 的 publishConfig.access 必须是 public`);
      }
      const repositoryUrl = typeof pkg.repository === 'string'
        ? pkg.repository
        : pkg.repository?.url;
      if (!repositoryUrl || normalizeRepositoryUrl(repositoryUrl) !== REPOSITORY_URL) {
        errors.push(`${pkg.name} 的 repository.url 必须是 ${REPOSITORY_URL}`);
      }
    }
    if (rootPackage.repository?.directory !== undefined) {
      errors.push(`${rootPackage.name} 的 repository.directory 应省略`);
    }
    if (framesPackage.repository?.directory !== 'packages/frames') {
      errors.push(`${framesPackage.name} 的 repository.directory 必须是 packages/frames`);
    }
    if (expectedTag !== undefined && expectedTag !== `v${version}`) {
      errors.push(`发布 tag ${expectedTag} 与 package.json 版本 v${version} 不一致`);
    }
    try {
      extractReleaseNotes(changelog, version);
    } catch (error) {
      errors.push(`CHANGELOG 校验失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (errors.length > 0) throw new Error(errors.join('\n'));
  return {
    version: rootPackage.version,
    tag: expectedTag ?? `v${rootPackage.version}`,
    packages: packages.map(pkg => `${pkg.name}@${pkg.version}`),
  };
}

function exportedTargets(value, targets = []) {
  if (typeof value === 'string') {
    if (value.startsWith('./')) targets.push(value);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) exportedTargets(child, targets);
  }
  return targets;
}

export function findMissingTargets(packageDir, pkg, root = repositoryRoot) {
  const targets = new Set();
  for (const target of exportedTargets(pkg.exports)) targets.add(target);
  for (const target of Object.values(pkg.bin ?? {})) targets.add(target);
  for (const target of pkg.files ?? []) targets.add(target);
  return [...targets].filter(target => !existsSync(path.resolve(root, packageDir, target)))
    .map(target => `${path.join(packageDir, target)}（来自 ${pkg.name}）`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error('用法：node scripts/check-release.mjs [v<version>]');
    process.exitCode = 1;
    return;
  }
  try {
    const packages = PACKAGE_PATHS.map(relativePath => ({
      relativePath,
      packageDir: path.dirname(relativePath),
      ...JSON.parse(readFileSync(path.join(repositoryRoot, relativePath), 'utf8')),
    }));
    const changelog = readFileSync(path.join(repositoryRoot, 'CHANGELOG.md'), 'utf8');
    const result = validateRelease({ packages, changelog, expectedTag: args[0] });
    const missing = packages.flatMap(pkg => findMissingTargets(pkg.packageDir, pkg, repositoryRoot));
    if (missing.length > 0) {
      throw new Error(`打包目标不存在：\n${missing.join('\n')}`);
    }
    console.log(`release metadata valid: ${result.packages.join(', ')} (${result.tag})`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main();

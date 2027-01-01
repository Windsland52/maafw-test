import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findMissingTargets, PACKAGE_PATHS, validateRelease } from '../scripts/check-release.mjs';
import { extractReleaseNotes } from '../scripts/release-notes.mjs';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const packages = PACKAGE_PATHS.map(relativePath =>
  JSON.parse(readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')));
const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const version = packages[0].version;

test('release notes extract one version and reject missing or empty sections', () => {
  const source = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    `## [${version}] - 2027-01-01`,
    '',
    '- first',
    '- second',
    '',
    '## [0.0.1] - 2026-12-31',
    '',
    '- older',
  ].join('\n');
  assert.equal(extractReleaseNotes(source, version), '- first\n- second');
  assert.throws(() => extractReleaseNotes(source, '9.9.9'), /没有/);
  assert.throws(() => extractReleaseNotes('# Changelog\n\n## [1.0.0] - 2027-01-01\n\n## [0.9.0] - 2026-12-31\n', '1.0.0'), /空的/);
});

test('current package manifests are publishable and aligned with the changelog', () => {
  assert.doesNotThrow(() => validateRelease({ packages, changelog, expectedTag: `v${version}` }));
});

test('release validation rejects a mismatched tag', () => {
  assert.throws(
    () => validateRelease({ packages, changelog, expectedTag: 'v9.9.9' }),
    /发布 tag v9\.9\.9 与 package\.json 版本 .* 不一致/,
  );
});

test('release validation rejects a mismatched or private package pair', () => {
  const privatePackages = structuredClone(packages);
  privatePackages[1].private = true;
  privatePackages[0].version = '0.2.0';
  assert.throws(
    () => validateRelease({ packages: privatePackages, changelog, expectedTag: `v${version}` }),
    /版本不一致.*\n.*仍标记为 private/,
  );
});

test('package contents referenced by files and exports exist', () => {
  const packageDirs = PACKAGE_PATHS.map(relativePath => relativePath.replace(/package\.json$/, '') || '.');
  for (const [index, pkg] of packages.entries()) {
    assert.deepEqual(findMissingTargets(packageDirs[index], pkg, repositoryRoot), []);
  }
});

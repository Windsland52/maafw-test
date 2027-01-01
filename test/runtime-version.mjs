import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Fixtures use whichever binding the lockfile actually installed. Product code and tests do not
// carry a second version constant that has to be edited whenever MaaFW publishes a new build.
export const installedMaaVersion = (() => {
  let dir = dirname(createRequire(import.meta.url).resolve('@maaxyz/maa-node'));
  for (;;) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (pkg.name === '@maaxyz/maa-node') return pkg.version;
    }
    const parent = dirname(dir);
    if (parent === dir) throw Error('Unable to locate installed @maaxyz/maa-node/package.json');
    dir = parent;
  }
})();

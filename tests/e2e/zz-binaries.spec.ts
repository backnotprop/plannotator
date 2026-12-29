import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(__dirname, '../..');

test('the binaries of this commit, for a hands-on try', () => {
  test.setTimeout(400_000);
  const out = join(repo, '.local/proof/binaries');
  mkdirSync(out, { recursive: true });
  copyFileSync(join(repo, '.local/plannotator'), join(out, 'plannotator-linux-x64'));
  const flags = ['--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', '--no-compile-autoload-tsconfig', '--no-compile-autoload-package-json', '--minify-syntax', '--minify-whitespace', '--target=bun-darwin-arm64', '--define', '__CLI_VERSION__="0.0.0-dev"', '--outfile', join(out, 'plannotator-darwin-arm64')];
  const built = spawnSync('bun', ['build', 'apps/hook/server/index.ts', ...flags], { cwd: repo, encoding: 'utf8' });
  expect(built.status, built.stderr).toBe(0);
});

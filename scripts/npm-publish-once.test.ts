/**
 * scripts/npm-publish-once.sh lets the release's npm-publish job be re-run:
 * it skips a version npm already has, retries a transparency log error once
 * (after checking the version did not land anyway), and fails on anything
 * else. npm is a stub that answers from a list and records its calls.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dir, 'npm-publish-once.sh');
const root = mkdtempSync(join(tmpdir(), 'npm-publish-once-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// Answers the nth `view` or `publish` call with line n of that file.
const STUB = `#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/calls"
n=$(grep -c "^$1 " "$STUB_DIR/calls")
case $(sed -n "\${n}p" "$STUB_DIR/$1") in
  have) echo 1.2.3 ;;
  none) echo "npm error code E404" >&2; exit 1 ;;
  ok) echo "+ @acme/thing@1.2.3" ;;
  tlog) echo "npm error code TLOG_CREATE_ENTRY_ERROR (500) unexpected result from transparency log" >&2; exit 1 ;;
  down) echo "npm error code E500 Internal Server Error" >&2; exit 1 ;;
  *) echo "unexpected call $n: $*" >&2; exit 9 ;;
esac
`;

let count = 0;
function run(view: string[], publish: string[]) {
  const dir = join(root, String(count++));
  mkdirSync(join(dir, 'package'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'package/package.json'), JSON.stringify({ name: '@acme/thing', version: '1.2.3' }));
  Bun.spawnSync(['tar', '-czf', 'thing.tgz', 'package'], { cwd: dir });
  writeFileSync(join(dir, 'view'), view.join('\n') + '\n');
  writeFileSync(join(dir, 'publish'), publish.join('\n') + '\n');
  writeFileSync(join(dir, 'calls'), '');
  writeFileSync(join(dir, 'bin/npm'), STUB);
  writeFileSync(join(dir, 'bin/sleep'), '#!/bin/sh\n');
  chmodSync(join(dir, 'bin/npm'), 0o755);
  chmodSync(join(dir, 'bin/sleep'), 0o755);
  const r = Bun.spawnSync(['bash', SCRIPT, join(dir, 'thing.tgz'), '--provenance'], {
    env: { ...process.env, NPM: join(dir, 'bin/npm'), STUB_DIR: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
  });
  const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean);
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString(), calls, dir };
}

const VIEW = 'view @acme/thing@1.2.3 version';

describe('npm-publish-once.sh', () => {
  test('a version npm already has is skipped', () => {
    const r = run(['have'], []);
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([VIEW]);
    expect(r.out).toContain('npm already has @acme/thing@1.2.3: skipping');
  });

  test('a new version is published once, with the flags it was given', () => {
    const r = run(['none'], ['ok']);
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([VIEW, `publish ${join(r.dir, 'thing.tgz')} --provenance`]);
  });

  test('a transparency log error after which the version landed is not published again', () => {
    const r = run(['none', 'have'], ['tlog']);
    expect(r.code).toBe(0);
    expect(r.calls.filter((c) => c.startsWith('publish'))).toHaveLength(1);
  });

  test('a transparency log error is retried once, and only once', () => {
    expect(run(['none', 'none'], ['tlog', 'ok']).code).toBe(0);
    const twice = run(['none', 'none'], ['tlog', 'tlog']);
    expect(twice.code).toBe(1);
    expect(twice.calls.filter((c) => c.startsWith('publish'))).toHaveLength(2);
  });

  test('any other publish error is not retried', () => {
    const r = run(['none'], ['down']);
    expect(r.code).toBe(1);
    expect(r.calls.filter((c) => c.startsWith('publish'))).toHaveLength(1);
  });

  test('a registry error on the check fails without publishing', () => {
    const r = run(['down'], []);
    expect(r.code).toBe(1);
    expect(r.calls).toEqual([VIEW]);
  });
});

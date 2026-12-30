/**
 * A fake `agy` for Antigravity's usage read (packages/server/inbox-antigravity-usage.ts): a shell script in a folder of
 * its own, which a test gives the Inbox as its launch PATH. It answers `agy --version` and `agy usage --json` only;
 * anything else (a prompt, `acp`, a sign-in) is logged and exits 9, so a test sees a read that asked for more. The real
 * `agy` is never run. Node-safe (the e2e specs run under node). POSIX only.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface FakeAgyBucket {
  name?: string;
  window?: string;
  remaining_fraction?: number;
  remaining_amount?: number | string;
  reset_time?: string;
  disabled?: boolean;
}

/** What `agy usage --json` (1.5.31) prints for these groups; made-up figures. */
export const agyUsage = (groups: { name: string; buckets: FakeAgyBucket[] }[]): string =>
  JSON.stringify({ status: 'SUCCESS', response: 'text for a person', command: { name: 'usage', data: { groups } } });

export const AGY_SIGNED_OUT = 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.';

const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

/** Write (or change) the fake in `bin`. `stdout`: its answer; `stderr` with `exit`: a failure. `delay`: seconds. */
export function writeFakeAgy(bin: string, answer: { version?: string; stdout?: string; stderr?: string; exit?: number; delay?: number }): string {
  mkdirSync(bin, { recursive: true });
  const { version = '1.5.31', stdout = '', stderr = '', exit = 0, delay = 0 } = answer;
  const file = join(bin, 'agy');
  writeFileSync(`${file}.part`, [
    '#!/bin/sh',
    `printf '%s|%s|%s\\n' "$*" "$AGY_CLI_DISABLE_AUTO_UPDATE" "$PWD" >> ${quoted(join(bin, 'agy.log'))}`,
    `[ "$*" = "--version" ] && { echo ${quoted(version)}; exit 0; }`,
    '[ "$*" = "usage --json" ] || exit 9',
    ...(delay ? [`/bin/sleep ${delay}`] : []),
    ...(stderr ? [`printf '%s\\n' ${quoted(stderr)} >&2`] : []),
    ...(stdout ? [`printf '%s\\n' ${quoted(stdout)}`] : []),
    `exit ${exit}`,
    '',
  ].join('\n'));
  chmodSync(`${file}.part`, 0o755);
  renameSync(`${file}.part`, file);
  return bin;
}

/** Each run's arguments, oldest first. */
export const fakeAgyCalls = (bin: string): string[] => fakeAgyRuns(bin).map(([args]) => args!);
/** Each run's arguments, its update switch and the folder it ran in. */
export const fakeAgyRuns = (bin: string): string[][] => (existsSync(join(bin, 'agy.log')) ? readFileSync(join(bin, 'agy.log'), 'utf8').trim().split('\n').map((line) => line.split('|')) : []);

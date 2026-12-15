/**
 * THROWAWAY proof for PR #5283, never to be merged: a serial spec that starts a
 * sandboxed Inbox as the real specs do, whose second test fails on its first
 * attempt only. With CI's one retry the group runs again from its first test in
 * a fresh worker; the third test then checks the first attempt's Inbox is gone.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { markTourDecided } from '../helpers/tour-decided';
import { expect, test } from './inbox-test';
import { inboxScratch, removeInboxScratch, scratchEnv } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = join(repo, '.local/plannotator');
const out = join(repo, '.local/retry-proof');
const ledger = join(out, 'inboxes.jsonl');
let url = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({}, info) => {
  mkdirSync(out, { recursive: true });
  const root = inboxScratch('plannotator-retry-proof-');
  const env = { ...scratchEnv(root), PATH: process.env.PATH ?? '/usr/bin:/bin' };
  markTourDecided(env.PLANNOTATOR_DATA_DIR);
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  const entry = JSON.parse(readFileSync(join(env.PLANNOTATOR_DATA_DIR, 'inbox', 'inbox.json'), 'utf8')) as { pid: number; port: number };
  const line = { pid: entry.pid, port: entry.port, root, retry: info.retry, workerPid: process.pid };
  console.log(`retry-proof: Inbox started ${JSON.stringify(line)}`);
  appendFileSync(ledger, `${JSON.stringify(line)}\n`);
});

test.afterAll(async () => {
  await removeInboxScratch();
});

test('the Inbox window opens', async ({ page }) => {
  await page.goto(url);
  await expect(page.locator('body')).toBeVisible();
});

test('the second test fails on its first attempt only', async ({ page }) => {
  const marker = join(out, 'first-attempt-failed');
  await page.goto(url);
  if (!existsSync(marker)) {
    writeFileSync(marker, 'yes');
    expect('first attempt', 'fails on purpose').toBe('passes');
  }
  expect((await fetch(url)).ok).toBe(true);
});

test('on the retry, the first attempt\'s Inbox and its folder are gone', async ({ page }, info) => {
  await page.goto(url);
  expect((await fetch(url)).ok).toBe(true);
  const inboxes = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; port: number; root: string; retry: number; workerPid: number });
  console.log(`retry-proof: retry ${info.retry}, Inboxes started: ${JSON.stringify(inboxes)}`);
  expect(info.retry, 'this test runs only after the group was retried').toBeGreaterThan(0);
  const first = inboxes.find((i) => i.retry === 0)!;
  const now = inboxes.find((i) => i.retry === info.retry)!;
  expect(first.workerPid, 'the retry runs in a fresh worker').not.toBe(now.workerPid);
  const alive = (() => {
    try {
      process.kill(first.pid, 0);
      return true;
    } catch {
      return false;
    }
  })();
  const state = existsSync(`/proc/${first.pid}/stat`) ? readFileSync(`/proc/${first.pid}/stat`, 'utf8').split(' ')[2] : 'gone';
  console.log(`retry-proof: first attempt's Inbox pid ${first.pid}: ${alive ? `alive (${state})` : 'gone'}; folder ${existsSync(first.root) ? 'still there' : 'removed'}`);
  expect(alive, `the first attempt's Inbox (pid ${first.pid}) is gone`).toBe(false);
  expect(existsSync(first.root), `the first attempt's folder ${first.root} is removed`).toBe(false);
  await expect(fetch(`http://localhost:${first.port}/`)).rejects.toThrow();
});

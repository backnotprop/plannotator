/**
 * New message's To picker offers "New Antigravity session" only when this Inbox's launch engine says it can start it:
 * the real engine (packages/server/inbox-launch.ts with its own hosts) against the fake `agy`
 * (tests/helpers/fake-agy-launch.ts), its compose block given to the real picker. `agy` on PATH is enough, unless the
 * server's off switch (PLANNOTATOR_ANTIGRAVITY_LAUNCH=0) is set. No Inbox server starts; nothing is spawned
 * (availability never runs agy).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { InboxStore } from '../shared/inbox/store';
import { createInboxLaunch } from '../server/inbox-launch';
import { installFakeAgyLaunch } from '../../tests/helpers/fake-agy-launch';
import { composeGroups } from './compose/model';
import { realProcessTimeout } from '../../tests/helpers/real-process-timeout';
realProcessTimeout();

const hasDom = typeof document !== 'undefined';
const { ToPicker } = (hasDom ? await import('./compose/ToPicker') : {}) as typeof import('./compose/ToPicker');

const cleanup: (() => void)[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (const undo of cleanup.splice(0).reverse()) undo();
});

/** The compose block the server sends with `agy` on PATH, the off switch set to `off` or unset. */
async function serverBlock(off?: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-topicker-agy-')));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const dataDir = join(dir, 'data');
  const folder = join(dir, 'harbor');
  for (const d of [home, dataDir, folder]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const saved = { PLANNOTATOR_DATA_DIR: process.env.PLANNOTATOR_DATA_DIR, PLANNOTATOR_ANTIGRAVITY_LAUNCH: process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH };
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  if (off !== undefined) process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH = off;
  else delete process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH;
  cleanup.push(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const fake = installFakeAgyLaunch(join(dir, 'fake'));
  const path = `${fake.bin}:/usr/bin:/bin`;
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: 'harbor', root: folder });
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: 'srv',
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path, PLANNOTATOR_TEST_SANDBOX: '1' }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ['/opt/plannotator'],
  });
  cleanup.push(() => void launch.stop());
  const block = (await launch.composeBlock())!;
  expect(fake.starts()).toHaveLength(0);
  return { block, project: { id: project.id, name: project.name, root: folder } };
}

function render(start: Awaited<ReturnType<typeof serverBlock>>) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ToPicker
        groups={composeGroups([{ project: start.project, sessions: [] }], null)}
        selected={null}
        home="/home/me"
        phone={false}
        start={{ launch: start.block, current: { id: start.project.id, root: start.project.root } }}
        onStart={() => {}}
        onPick={() => {}}
        onClose={() => {}}
      />,
    ),
  );
  return host;
}

const antigravityRow = (el: HTMLElement) => el.querySelector('[data-compose-start="antigravity"]');

test.skipIf(!hasDom)('With agy on PATH and the off switch set, To has no Antigravity row and the block names it nowhere', async () => {
  const start = await serverBlock('off');
  // As with no host: no row, no not_ready entry (a linked machine's window never gets the kind).
  expect(JSON.stringify(start.block)).not.toContain('antigravity');
  const el = render(start);
  expect(antigravityRow(el)).toBeNull();
  expect(el.textContent).not.toContain('Antigravity');
});

test.skipIf(!hasDom)('With agy on PATH and no switch set, To offers New Antigravity session by default, with its mark', async () => {
  const el = render(await serverBlock());
  expect(antigravityRow(el)?.getAttribute('aria-label')).toStartWith('New Antigravity session in harbor');
  expect(el.querySelector('[data-compose-start="antigravity"] img[src^="data:image"]')).not.toBeNull();
});

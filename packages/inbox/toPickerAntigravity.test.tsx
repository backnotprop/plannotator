/**
 * New message's To picker offers "Antigravity" under Start new only when this Inbox's launch says it can start it
 * (`agy` is there: packages/server/inbox-launch-antigravity.ts), with Antigravity's own mark; with no `agy`, the
 * server leaves it out of `launch.agents` and To has no such row.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { composeGroups } from './compose/model';

const hasDom = typeof document !== 'undefined';
const { ToPicker } = (hasDom ? await import('./compose/ToPicker') : {}) as typeof import('./compose/ToPicker');

const PROJECT = { id: 'prj_1', name: 'harbor', root: '/home/me/src/harbor' };

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function render(agents: InboxComposeLaunch['agents']) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const launch: InboxComposeLaunch = { agents, projects: [{ ...PROJECT, exists: true }] };
  act(() =>
    root!.render(
      <ToPicker
        groups={composeGroups([{ project: PROJECT, sessions: [] }], null)}
        selected={null}
        home="/home/me"
        phone={false}
        start={{ launch, current: { id: PROJECT.id, root: PROJECT.root } }}
        onStart={() => {}}
        onPick={() => {}}
        onClose={() => {}}
      />,
    ),
  );
  return host;
}

const startRows = (el: HTMLElement) => [...el.querySelectorAll('[data-compose-start]')].map((row) => row.getAttribute('aria-label') ?? '');

test.skipIf(!hasDom)('Antigravity is a Start new row, with its mark, only when launch offers it', () => {
  const offered = render([
    { agent: 'claude-code', name: 'Claude Code' },
    { agent: 'antigravity', name: 'Antigravity' },
  ]);
  expect(startRows(offered).some((label) => label.startsWith('New Antigravity session in harbor'))).toBe(true);
  expect(offered.querySelector('[data-compose-start="antigravity"] img[src^="data:image"]')).not.toBeNull();
  act(() => root?.unmount());
  host?.remove();

  const absent = render([{ agent: 'claude-code', name: 'Claude Code' }]);
  expect(startRows(absent).some((text) => text.includes('Claude Code'))).toBe(true);
  expect(startRows(absent).some((text) => text.includes('Antigravity'))).toBe(false);
});

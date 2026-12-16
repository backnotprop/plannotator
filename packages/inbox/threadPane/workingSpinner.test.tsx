/**
 * Work and decisions → Working on: the step in progress turns, as it does in the thread's checklist (approval
 * "inbox-checklist-spinners-2026-11-07"; inbox.css "Thread steps"). The turn hangs on the list's presence class
 * (`ib-st-working`, `ib-st-idle`, `ib-st-ended`) on a parent of the mark. What regresses: the pane's list drawn without
 * it, so its spinner sits still mid-turn while the agent works; or an ended session's spinner turning, or a todo or
 * waiting mark moving.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxStepsPresence } from '@plannotator/core/inbox-types';
import type { ThreadPaneChecklist } from '@plannotator/shared/inbox/thread-pane';
import { WorkingTab } from './PaneTabs';

const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;
let style: HTMLStyleElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  style?.remove();
  root = null;
  host = null;
  style = null;
});

function list(session: string, presence: InboxStepsPresence): ThreadPaneChecklist {
  return {
    id: `stp_${session}`,
    agent: { kind: 'agent', host: 'claude-code', session, name: null },
    presence,
    updatedAt: '2026-12-05T14:40:00.000Z',
    steps: [
      { step: 'Queue writes while offline', status: 'done', note: null, since: '2026-12-05T11:05:00.000Z' },
      { step: 'Conflict handling for edited notes', status: 'doing', note: null, since: '2026-12-05T14:20:00.000Z' },
      { step: 'Pick the retry window', status: 'waiting', note: null, since: '2026-12-05T14:30:00.000Z' },
      { step: 'Background sync on iOS', status: 'todo', note: null, since: '2026-12-05T09:12:00.000Z' },
    ],
    done: 1,
    total: 4,
    lastDoneAt: '2026-12-05T11:05:00.000Z',
    remaining: 3,
  };
}

test.skipIf(!hasDom)('Working on: the step in progress turns while its session works or idles, and rests once it ended', async () => {
  style = document.createElement('style');
  style.textContent = await Bun.file(new URL('../inbox.css', import.meta.url)).text();
  document.head.appendChild(style);
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const lists = [list('ses_work', 'working'), list('ses_idle', 'idle'), list('ses_end', 'ended')];
  act(() => root!.render(<WorkingTab lists={lists} />));

  const turn = (session: string, mark: string) => {
    const glyph = host!.querySelector(`[data-thread-pane-checklist="stp_${session}"] [data-step-mark="${mark}"]`);
    expect(glyph).not.toBeNull();
    return getComputedStyle(glyph!).animation;
  };
  expect(turn('ses_work', 'doing')).toContain('ib-st-turn');
  expect(turn('ses_idle', 'doing')).toContain('ib-st-turn');
  expect(['', 'none']).toContain(turn('ses_end', 'doing'));
  for (const session of ['ses_work', 'ses_idle']) {
    for (const mark of ['waiting', 'todo']) expect(['', 'none']).toContain(turn(session, mark));
  }
});

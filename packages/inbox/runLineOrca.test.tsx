/**
 * The run line of a start in Orca that went wrong. Orca did start the agent in two cases, so the line never opens with
 * "<agent> didn't start.": Orca ran it in a terminal, not a chat (the Inbox can't reach it there), or an Orca too old
 * to send the first prompt left the chat without it. And a start that fell back to the background says why: Orca not on
 * this computer (never asked) is not Orca refusing to start a chat.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_ORCA_IN_TERMINAL, INBOX_ORCA_MISSING, INBOX_ORCA_REFUSED, INBOX_ORCA_TOO_OLD, inboxOrcaInTerminalWords, inboxOrcaNotPassedWords } from '@plannotator/core/inbox-launch-choice';
import type { InboxRun } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { RunLine } = (hasDom ? await import('./components/RunLine') : {}) as typeof import('./components/RunLine');

function runOf(extra: Partial<InboxRun>): InboxRun {
  return { state: 'failed', launch_id: 'lch_1', agent: 'claude-code', project: 'harbor', folder: '/work/harbor', since: null, again: false, stopped_by_person: false, cause: null, attach_command: null, ...extra } as InboxRun;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function render(run: InboxRun): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<RunLine run={run} canOpen={false} onChanged={() => {}} />));
  return host;
}
const lineOf = (el: HTMLElement) => el.querySelector('.ib-run-text')!.textContent!;

test.skipIf(!hasDom)('Orca ran it in a terminal: the line says Orca opened the agent there, never that it didn’t start', () => {
  const line = lineOf(render(runOf({ cause: INBOX_ORCA_IN_TERMINAL, orca: {} })));
  expect(line.startsWith(`${inboxOrcaInTerminalWords('Claude Code')} ${INBOX_ORCA_IN_TERMINAL}`)).toBe(true);
  expect(line).not.toContain("didn't start");
});

test.skipIf(!hasDom)('an Orca too old to send the first prompt: the line says Orca didn’t pass the message on, never that the agent didn’t start', () => {
  const line = lineOf(render(runOf({ cause: INBOX_ORCA_TOO_OLD, orca: {} })));
  expect(line.startsWith(`${inboxOrcaNotPassedWords('Claude Code')} ${INBOX_ORCA_TOO_OLD}`)).toBe(true);
  expect(line).not.toContain("didn't start");
});

test.skipIf(!hasDom)('fell back to the background: Orca not on this computer is said as that, and a refusal as a refusal', () => {
  const away = (orca: InboxRun['orca']) => {
    const el = render(runOf({ state: 'starting', orca }));
    const text = el.querySelector('[data-run-orca-away]')?.textContent ?? null;
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    return text;
  };
  expect(away({ refused: true, missing: true })).toBe(INBOX_ORCA_MISSING);
  expect(away({ refused: true })).toBe(INBOX_ORCA_REFUSED);
});

/**
 * The run line of an agent the Inbox starts in Herdr, from the run the server gives (`inboxRunOf`, with the `herdr`
 * part inbox-launch.ts puts on it from the launch record). The failures it guards: a start in Herdr that reads as a
 * background start, or a Herdr that never answered read as "Started in Herdr"; a session that opened in Herdr and
 * never connected told "didn't start" (it did, in its tab) or offered Open in Terminal (a second copy); a fallback to
 * the background that doesn't say why (not open, not on this computer, said no); a Stop offered when the Inbox doesn't
 * know the terminal; a reply held while the old one may still run told it starts again now.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_HERDR_AWAY, INBOX_HERDR_MISSING, INBOX_HERDR_REFUSED, INBOX_HERDR_STARTED, inboxHerdrMayRunWords, inboxHerdrNotConnectedWords, inboxHerdrStartingWords } from '@plannotator/core/inbox-launch-choice';
import { INBOX_RUN_START_GRACE_MS, inboxRunOf, type InboxRunEvidence } from '@plannotator/core/inbox-run-line';
import type { InboxRun } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { RunLine } = (hasDom ? await import('./components/RunLine') : {}) as typeof import('./components/RunLine');

const T0 = Date.parse('2026-11-30T09:00:00.000Z');

/** The run as the server makes it: a Claude Code launch in harbor, `herdr` as inbox-launch.ts derives it from the record. */
function serverRun(herdr: InboxRun['herdr'], over: Partial<InboxRunEvidence> = {}): InboxRun {
  const run = inboxRunOf({
    launch: { id: 'lch_01JZ0000000000000000000000', agent: 'claude-code', session_ref: '4f1c9a2e', folder: '/work/harbor', scratch: false, started_at: new Date(T0).toISOString() },
    project: 'harbor',
    now: T0 + 5_000,
    startedAt: T0,
    again: false,
    cliAvailable: true,
    live: null,
    turnWaiting: true,
    seenLive: false,
    host: null,
    waitingSince: null,
    respawnFailed: null,
    stoppedByPersonAt: null,
    attachCommand: null,
    herdr,
    ...over,
  } as InboxRunEvidence);
  expect(run).not.toBeNull();
  return run!;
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
  act(() => root?.unmount());
  host?.remove();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<RunLine run={run} canOpen onChanged={() => {}} />));
  return host;
}
const lineOf = (el: HTMLElement) => el.querySelector('.ib-run-text')?.textContent ?? '';

test.skipIf(!hasDom)('while Herdr is asked the line says it starts in Herdr; once Herdr made the terminal, "Started in Herdr" with Stop', () => {
  // The record's `herdr: {}` (asked, no answer yet).
  const asking = render(serverRun({}));
  expect(lineOf(asking)).toContain(inboxHerdrStartingWords('Claude Code'));
  expect(asking.querySelector('[data-run-herdr]')).toBeNull();
  // The record's `herdr: { terminal }`: started.
  const started = render(serverRun({ started: true, stops: true }));
  expect(started.querySelector('[data-run-herdr]')?.textContent).toBe(INBOX_HERDR_STARTED);
  expect(lineOf(started)).not.toContain(inboxHerdrStartingWords('Claude Code'));
});

test.skipIf(!hasDom)('working in Herdr: Stop only while the Inbox knows its terminal (none when terminal.run never answered)', () => {
  const working = { live: { busy: true, busySince: T0 + 2_000 }, seenLive: true } as Partial<InboxRunEvidence>;
  const known = render(serverRun({ started: true, stops: true }, working));
  expect(known.querySelector('[data-run-stop]')).not.toBeNull();
  // The record's `herdr: {}` (the run never answered): the server gives no `started` and no `stops`.
  const unanswered = render(serverRun({}, working));
  expect(lineOf(unanswered)).toContain('is working');
  expect(unanswered.querySelector('[data-run-stop]')).toBeNull();
});

test.skipIf(!hasDom)('a run Herdr never answered and that never connected: never "opened in Herdr" (there may be no tab)', () => {
  const run = serverRun({}, { now: T0 + INBOX_RUN_START_GRACE_MS + 1_000 });
  expect(run.state).toBe('failed');
  const el = render(run);
  expect(lineOf(el)).not.toContain(inboxHerdrNotConnectedWords('Claude Code'));
  expect(el.querySelector('[data-run-herdr]')).toBeNull();
});

test.skipIf(!hasDom)('opened in Herdr and never connected: it says so, never "didn\'t start", and offers no Open in Terminal', () => {
  const run = serverRun({ started: true, stops: true }, { now: T0 + INBOX_RUN_START_GRACE_MS + 1_000 });
  expect(run.state).toBe('failed');
  const el = render(run);
  expect(lineOf(el).startsWith(inboxHerdrNotConnectedWords('Claude Code'))).toBe(true);
  expect(lineOf(el)).not.toContain("didn't start");
  expect(el.querySelector('[data-run-open]')).toBeNull();
});

test.skipIf(!hasDom)('fell back to the background: the line says why (not open, not on this computer, said no), never "in Herdr"', () => {
  for (const [herdr, words] of [
    [{ unavailable: true }, INBOX_HERDR_AWAY],
    [{ missing: true }, INBOX_HERDR_MISSING],
    [{ refused: true }, INBOX_HERDR_REFUSED],
  ] as const) {
    const el = render(serverRun(herdr));
    expect(el.querySelector('[data-run-herdr-away]')?.textContent).toBe(words);
    expect(lineOf(el)).not.toContain('in Herdr');
    expect(el.querySelector('[data-run-herdr]')).toBeNull();
  }
});

test.skipIf(!hasDom)('stopped while its old process may still run in Herdr: the reply waits, it is not told it starts again now', () => {
  const el = render(serverRun({ started: true, stops: true, held: 'may_run' }, { seenLive: true, turnWaiting: false, stoppedByPersonAt: T0 + 4_000, now: T0 + 60_000 }));
  expect(lineOf(el)).toContain(inboxHerdrMayRunWords('Claude Code'));
  expect(lineOf(el)).not.toContain('Your reply starts it again');
});

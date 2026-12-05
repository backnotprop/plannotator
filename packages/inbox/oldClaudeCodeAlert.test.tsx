/**
 * The one-time "Update Claude Code to use the Inbox" dialog in the window (oldClaudeCodeAlert.tsx), in the DOM.
 *
 * What regresses: the page claiming with no signal (an older Inbox, a Claude Code that is fine or unknown); the
 * dialog opening over another dialog instead of waiting for it to close, or never opening once it closed; a second
 * window or a reload showing it again (one claim, kept by the Inbox: here the shared rule over one stamp); Escape not
 * counting as seen; the words losing the version found, this Inbox's version or the floor; focus not moving in and
 * back; the other reveals not holding back once it drew. The moment of the claim: a background tab or a page under
 * 15 s old claiming (and spending the one chance unseen); a claim made while another dialog is over the page, or a
 * reload while a claimed alert waits behind one spending it; the page never looking again once the Inbox's start
 * grace ends.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CLAUDE_CODE_MOD_MIN_VERSION } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';
import { OLD_CLAUDE_CODE_GRACE_MS, oldClaudeCodeClaim, type OldClaudeCodeSaved } from '../shared/inbox/old-claude-code';

const hasDom = typeof document !== 'undefined';
const { OldClaudeCodeAlert, OLD_CLAUDE_CODE_RECHECK_MS, OLD_CLAUDE_CODE_REREAD_SLACK_MS } = (hasDom ? await import('./oldClaudeCodeAlert') : {}) as typeof import('./oldClaudeCodeAlert');
const { listIntroHeldBack } = (hasDom ? await import('./app/focus') : {}) as typeof import('./app/focus');
const { REVEAL_TIMES, oneTimeDialogShownThisLoad, resetOneTimeDialogShownForTests } = (hasDom ? await import('./reveal') : {}) as typeof import('./reveal');

const soonPageAge = REVEAL_TIMES?.soonPageAgeMs;
const roots: Root[] = [];
// Most cases are a page already past the 15 s "soon" gate; the cases about that wait set their own.
beforeEach(() => {
  if (hasDom) REVEAL_TIMES.soonPageAgeMs = 0;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  if (hasDom) {
    document.body.replaceChildren();
    window.sessionStorage.clear();
    REVEAL_TIMES.soonPageAgeMs = soonPageAge!;
  }
  resetOneTimeDialogShownForTests?.();
});

async function mount(node: React.ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { root, render: (next: React.ReactNode) => act(async () => root.render(next)) };
}
const settle = (ms = 20) => act(async () => new Promise((r) => setTimeout(r, ms)));
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[data-dialog="old-claude-code"]');

/** One Inbox's stamp (config.json `inboxReveals.old_claude_code`) and the signal now, shared by every window's claim. */
function oneInbox(tooOld: string | null = '2.1.280') {
  const inbox = { saved: undefined as OldClaudeCodeSaved | undefined, tooOld, claims: 0, keys: [] as string[] };
  const claim = async (key: string) => {
    inbox.claims++;
    inbox.keys.push(key);
    const answer = oldClaudeCodeClaim({ tooOld: inbox.tooOld, saved: inbox.saved, upMs: OLD_CLAUDE_CODE_GRACE_MS }, key, new Date().toISOString());
    if (answer.save) inbox.saved = answer.save;
    return answer.show;
  };
  return { inbox, claim };
}

const DUE = { version: '2.1.280' };
/** Another dialog over the page, as `listIntroHeldBack` sees one. */
function otherDialog() {
  const other = document.createElement('div');
  other.setAttribute('role', 'dialog');
  other.setAttribute('aria-modal', 'true');
  document.body.appendChild(other);
  return other;
}

test.skipIf(!hasDom)('due and ready: it opens once with the version found, this Inbox version and the floor; focus moves in and back', async () => {
  const { inbox, claim } = oneInbox();
  const opener = document.createElement('button');
  document.body.appendChild(opener);
  opener.focus();
  await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  const d = dialog();
  expect(d).not.toBeNull();
  expect(d!.getAttribute('aria-labelledby')).toBe('ib-occ-title');
  // The version found, this Inbox's version and the floor are in the words (not the words themselves).
  const desc = document.getElementById('ib-occ-desc')!.textContent!;
  for (const version of ['2.1.280', '0.29.9', CLAUDE_CODE_MOD_MIN_VERSION]) expect(desc).toContain(version);
  const close = d!.querySelector<HTMLButtonElement>('[data-old-claude-code-close]')!;
  expect(close.textContent).toBe('Got it');
  expectFocusOn(close, 'Got it');
  expect(oneTimeDialogShownThisLoad()).toBe(true);
  expect(inbox.claims).toBe(1);
  await act(async () => close.click());
  expect(dialog()).toBeNull();
  expectFocusOn(opener, 'the button focused before it opened');
});

test.skipIf(!hasDom)('no signal, or an Inbox too old to say: never claimed, never shown', async () => {
  const { inbox, claim } = oneInbox();
  const view = await mount(<OldClaudeCodeAlert due={null} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  await view.render(<OldClaudeCodeAlert due={undefined} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  expect(inbox.claims).toBe(0);
  expect(dialog()).toBeNull();
});

test.skipIf(!hasDom)('not ready (first-run screen, the tour, an update, another page): it waits, then opens', async () => {
  const { inbox, claim } = oneInbox();
  const view = await mount(<OldClaudeCodeAlert due={DUE} ready={false} heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  expect(inbox.claims).toBe(0);
  await view.render(<OldClaudeCodeAlert due={DUE} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  expect(dialog()).not.toBeNull();
});

test.skipIf(!hasDom)('another dialog is open: it waits for it to close, then opens (no re-render needed)', async () => {
  const { inbox, claim } = oneInbox();
  const other = otherDialog();
  await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={listIntroHeldBack} plannotatorVersion="0.29.9" claim={claim} />);
  await settle(OLD_CLAUDE_CODE_RECHECK_MS + 100);
  expect(inbox.claims).toBe(0);
  expect(dialog()).toBeNull();
  other.remove();
  await settle(OLD_CLAUDE_CODE_RECHECK_MS + 100);
  expect(inbox.claims).toBe(1);
  expect(dialog()).not.toBeNull();
}, 10_000);

test.skipIf(!hasDom)('Escape closes it and counts as seen: a reload and a second window never show it again', async () => {
  const { inbox, claim } = oneInbox();
  const first = await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  const d = dialog()!;
  await act(async () => d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(dialog()).toBeNull();
  await act(async () => first.root.unmount());
  roots.splice(roots.indexOf(first.root), 1);
  // The reload, and another window open meanwhile: each claims, the Inbox says no.
  await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  expect(inbox.claims).toBe(3);
  expect(dialog()).toBeNull();
});

test.skipIf(!hasDom)('a dev build names no Plannotator version', async () => {
  const { claim } = oneInbox();
  await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={() => false} plannotatorVersion="dev" claim={claim} />);
  await settle();
  expect(document.getElementById('ib-occ-desc')!.textContent).toStartWith('Claude Code 2.1.280 is too old for Plannotator, so');
});

test.skipIf(!hasDom)('inside the Inbox start grace: nothing claimed; the agents are read once more when it ends, then it opens', async () => {
  const { inbox, claim } = oneInbox();
  let reads = 0;
  const reread = () => void reads++;
  const view = await mount(<OldClaudeCodeAlert due={null} dueInMs={50} reread={reread} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle(20);
  expect(reads).toBe(0);
  await settle(50 + OLD_CLAUDE_CODE_REREAD_SLACK_MS);
  // Once, not a polling loop.
  expect(reads).toBe(1);
  await settle(OLD_CLAUDE_CODE_REREAD_SLACK_MS);
  expect(reads).toBe(1);
  expect(inbox.claims).toBe(0);
  // That read says due: claimed and shown.
  await view.render(<OldClaudeCodeAlert due={DUE} dueInMs={null} reread={reread} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  expect(inbox.claims).toBe(1);
  expect(dialog()).not.toBeNull();
}, 10_000);

test.skipIf(!hasDom)('a background tab never claims; shown, it claims and opens', async () => {
  const { inbox, claim } = oneInbox();
  const own = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  let state = 'hidden';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  try {
    await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={() => false} plannotatorVersion="0.29.9" claim={claim} />);
    await settle(OLD_CLAUDE_CODE_RECHECK_MS + 100);
    expect(inbox.claims).toBe(0);
    expect(dialog()).toBeNull();
    state = 'visible';
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(inbox.claims).toBe(1);
    expect(dialog()).not.toBeNull();
  } finally {
    if (own) Object.defineProperty(document, 'visibilityState', own);
    else delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  }
}, 10_000);

test.skipIf(!hasDom)('claimed only when it can open: the page waits out 15 s, and another dialog opening during that wait defers the claim until it closes', async () => {
  REVEAL_TIMES.soonPageAgeMs = 300;
  const { inbox, claim } = oneInbox();
  await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={listIntroHeldBack} plannotatorVersion="0.29.9" claim={claim} />);
  await settle(100);
  expect(inbox.claims).toBe(0);
  const other = otherDialog();
  await settle(300 + OLD_CLAUDE_CODE_RECHECK_MS);
  // The page is old enough now, but something is over it: still not claimed (the chance is not spent behind it).
  expect(inbox.claims).toBe(0);
  expect(dialog()).toBeNull();
  other.remove();
  await settle(OLD_CLAUDE_CODE_RECHECK_MS + 100);
  expect(inbox.claims).toBe(1);
  expect(dialog()).not.toBeNull();
}, 10_000);

test.skipIf(!hasDom)('claimed as another dialog opened: it waits behind it; a reload meanwhile asks again with the same key and is shown it, once', async () => {
  const { inbox, claim } = oneInbox();
  let other: HTMLElement | null = null;
  // The claim's answer arrives just after another dialog opened.
  const slowClaim = async (key: string) => {
    other = otherDialog();
    return claim(key);
  };
  const first = await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={listIntroHeldBack} plannotatorVersion="0.29.9" claim={slowClaim} />);
  await settle(OLD_CLAUDE_CODE_RECHECK_MS + 100);
  expect(inbox.claims).toBe(1);
  expect(dialog()).toBeNull();
  // The reload, while it waits: the Inbox has stamped it, so the next read says nothing is due.
  await act(async () => first.root.unmount());
  roots.splice(roots.indexOf(first.root), 1);
  await mount(<OldClaudeCodeAlert due={null} ready heldBack={listIntroHeldBack} plannotatorVersion="0.29.9" claim={claim} />);
  await settle(OLD_CLAUDE_CODE_RECHECK_MS + 100);
  expect(inbox.claims).toBe(1);
  other!.remove();
  await settle(OLD_CLAUDE_CODE_RECHECK_MS + 100);
  expect(inbox.keys).toHaveLength(2);
  expect(inbox.keys[1]).toBe(inbox.keys[0]);
  expect(dialog()).not.toBeNull();
  await act(async () => dialog()!.querySelector<HTMLButtonElement>('[data-old-claude-code-close]')!.click());
  // Shown: another reload never shows it again.
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  await mount(<OldClaudeCodeAlert due={DUE} ready heldBack={listIntroHeldBack} plannotatorVersion="0.29.9" claim={claim} />);
  await settle();
  expect(inbox.keys[2]).not.toBe(inbox.keys[0]);
  expect(dialog()).toBeNull();
}, 15_000);

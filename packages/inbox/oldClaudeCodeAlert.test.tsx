/**
 * The one-time "Update Claude Code to use the Inbox" dialog in the window (oldClaudeCodeAlert.tsx), in the DOM.
 *
 * What regresses: the page claiming with no signal (an older Inbox, a Claude Code that is fine or unknown); the
 * dialog opening over another dialog instead of waiting for it to close, or never opening once it closed; a second
 * window or a reload showing it again (one claim, kept by the Inbox: here the shared rule over one stamp); Escape not
 * counting as seen; the words losing the version found, this Inbox's version or the floor; focus not moving in and
 * back; the other reveals not holding back once it drew.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CLAUDE_CODE_MOD_MIN_VERSION } from '@plannotator/core/inbox-types';
import { oldClaudeCodeClaim, type OldClaudeCodeSaved } from '../shared/inbox/old-claude-code';

const hasDom = typeof document !== 'undefined';
const { OldClaudeCodeAlert, OLD_CLAUDE_CODE_RECHECK_MS } = (hasDom ? await import('./oldClaudeCodeAlert') : {}) as typeof import('./oldClaudeCodeAlert');
const { listIntroHeldBack } = (hasDom ? await import('./app/focus') : {}) as typeof import('./app/focus');
const { oneTimeDialogShownThisLoad, resetOneTimeDialogShownForTests } = (hasDom ? await import('./reveal') : {}) as typeof import('./reveal');

const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  if (hasDom) document.body.replaceChildren();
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
function oneInbox(tooOld: string | null = '2.1.300') {
  const inbox = { saved: undefined as OldClaudeCodeSaved | undefined, tooOld, claims: 0 };
  const claim = async (key: string) => {
    inbox.claims++;
    const answer = oldClaudeCodeClaim({ tooOld: inbox.tooOld, saved: inbox.saved }, key, new Date().toISOString());
    if (answer.save) inbox.saved = answer.save;
    return answer.show;
  };
  return { inbox, claim };
}

const DUE = { version: '2.1.300' };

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
  expect(document.getElementById('ib-occ-title')!.textContent).toBe('Update Claude Code to use the Inbox');
  expect(document.getElementById('ib-occ-desc')!.textContent).toBe(
    `Claude Code 2.1.300 is too old for Plannotator 0.29.9, so its sessions can't reach the Inbox. ${CLAUDE_CODE_MOD_MIN_VERSION} or newer works.`,
  );
  const close = d!.querySelector<HTMLButtonElement>('[data-old-claude-code-close]')!;
  expect(close.textContent).toBe('Got it');
  expect(document.activeElement).toBe(close);
  expect(oneTimeDialogShownThisLoad()).toBe(true);
  expect(inbox.claims).toBe(1);
  await act(async () => close.click());
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(opener);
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
  const other = document.createElement('div');
  other.setAttribute('role', 'dialog');
  other.setAttribute('aria-modal', 'true');
  document.body.appendChild(other);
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
  expect(document.getElementById('ib-occ-desc')!.textContent).toStartWith('Claude Code 2.1.300 is too old for Plannotator, so');
});

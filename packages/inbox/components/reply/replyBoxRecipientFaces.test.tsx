/**
 * The reply box's own recipient control (ReplyBoxRecipients.tsx, the path Thread → ReplyBox takes) draws each agent
 * with the face the person chose for it: the chip, its list (a portal) and the stack of several chosen agents. What
 * this catches: the Inbox's parts dropped from the wrapper, or the box importing ui's control directly, so the chip
 * falls back to ui's plain mark and the chosen faces go away there while the other face tests stay green.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ReplyBoxRecipients } from './replyBoxSeams';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  const query = (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
}

const { ReplyBoxRecipientControl } = (hasDom ? await import('./ReplyBoxRecipients') : {}) as typeof import('./ReplyBoxRecipients');
const faces = (hasDom ? await import('../../agents/agentFaces') : {}) as typeof import('../../agents/agentFaces');
const art = (hasDom ? await import('../../agents/faceArtLoad') : {}) as typeof import('../../agents/faceArtLoad');
const motion = (hasDom ? await import('../../agents/motion') : {}) as typeof import('../../agents/motion');

const SOURCES = Object.fromEntries((motion.AGENT_FACES ?? []).filter((f) => f !== 'agent').map((f) => [f, f === 'transparent' ? { light: `${f}-l.svg`, dark: `${f}-d.svg` } : `${f}.svg`])) as never;
const ART = Object.fromEntries((motion.AGENT_FACES ?? []).filter((f) => f !== 'agent').map((f) => [f, `<i data-art="${f}"></i>`])) as never;

let root: Root | null = null;
let realFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  // No Inbox: a read of the faces finds none, so only the face heard below is kept.
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'not here' }), { status: 404, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  window.localStorage.clear();
  faces.resetAgentFaces();
  art.setAgentFaceSourcesForTests(SOURCES);
  motion.setAgentFaceArt(ART);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
});

const row = (session: string, host: string, label: string) => ({ session, host, label, short: label, state: 'live' as const });
const CHARLIE = row('ses_charlie', 'claude-code', 'Claude Code');
const BOB = row('ses_bob', 'claude-code', 'Claude Code 2');
const PI = row('ses_pi', 'pi', 'Pi');

function draw(chosen: ReplyBoxRecipients['chosen'], open: boolean) {
  const recipients: ReplyBoxRecipients = { rows: [CHARLIE, BOB, PI], chosen, open, onOpen: () => {}, onChange: () => {}, onTagAnother: () => {} };
  const node = <ReplyBoxRecipientControl phone={false} recipients={recipients} />;
  if (root) {
    act(() => root!.render(node));
    return;
  }
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

const facesIn = (el: Element | null) => [...(el?.querySelectorAll('[data-agent-face]') ?? [])].map((n) => n.getAttribute('data-agent-face'));

test.if(hasDom)("the box's chip, its list and its stack draw the chosen agent's face", () => {
  act(() => void faces.hearAgentFacesEvent({ faces: { ses_charlie: { face: 'glass', sessions: [] } }, rev: 1 }));
  draw([CHARLIE], true);
  const chip = () => document.querySelector('[data-recipient-chip]');
  expect(chip()!.tagName).toBe('BUTTON');
  expect(facesIn(chip())).toEqual(['glass']);
  // The list is a portal: its rows still draw the face, and only on the agent that chose it.
  expect(facesIn(document.querySelector('[data-recipient-row="ses_charlie"]'))).toEqual(['glass']);
  expect(facesIn(document.querySelector('[data-recipient-row="ses_bob"]'))).not.toContain('glass');

  draw([CHARLIE, BOB, PI], false);
  const stack = chip()!.querySelector('.ib-tg-stack');
  expect(stack).not.toBeNull();
  expect(facesIn(stack).filter((face) => face === 'glass')).toHaveLength(1);
});

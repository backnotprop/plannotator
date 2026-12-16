/**
 * The thread's reply box (ReplyBox.tsx here, the Inbox's wrapper Thread.tsx renders: ui's box with the Inbox's parts)
 * draws each agent in its recipient chip with the face the person chose for it: the chip, its list (a portal) and the
 * stack of several chosen agents. The faces reach ui's chip only through the parts' `HostMark`
 * (replyBoxParts.ts). What this catches: `HostMark` dropped from those parts, or the wrapper drawing ui's box without
 * them, so the chip falls back to ui's plain mark and the chosen faces go away there while the other face tests stay
 * green.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ReplyBoxRecipients } from './replyBoxSeams';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  const query = (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
}

const { ReplyBox } = (hasDom ? await import('./ReplyBox') : {}) as typeof import('./ReplyBox');
const { useReplyTextStore } = (hasDom ? await import('../../replyText') : {}) as typeof import('../../replyText');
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

/** The thread's open box on a computer, as Thread.tsx renders it, with nothing in it but who gets the reply. */
function Box({ recipients }: { recipients: ReplyBoxRecipients }) {
  const replyText = useReplyTextStore();
  return (
    <ReplyBox
      phone={false}
      threadId="msg_harbor"
      offerShown={false}
      onRestoreDraft={() => {}}
      conflict={null}
      takeBack={null}
      onJump={() => {}}
      draftStamp={null}
      draftAboveRef={createRef<HTMLDivElement>()}
      draftNotSaved={false}
      dropOver={false}
      dropHandlers={{} as never}
      onPaste={() => {}}
      onClose={() => {}}
      quote={null}
      quotedMessage={undefined}
      onRemoveQuote={() => {}}
      scrollRef={createRef<HTMLDivElement>()}
      replyText={replyText}
      sendingWords={false}
      textRef={createRef<HTMLTextAreaElement>()}
      replyToNames="Claude Code"
      placeholder="Write a reply"
      askerNoteId={null}
      recipients={recipients}
      tags={undefined}
      onChange={(text) => replyText.set(text)}
      onFieldKeyDown={() => {}}
      files={[]}
      onRemoveFile={() => {}}
      onPutBackFile={() => {}}
      onShowFiles={() => {}}
      draftAnswers={[]}
      draftActions={[]}
      replySkip={{ count: 0, keepOpen: false, onToggle: () => {} }}
      dropped={0}
      comments={null}
      replySummaryShown={false}
      chips={null}
      fold={false}
      onFold={() => {}}
      fitKey=""
      routeChoiceOpen={false}
      routeChoice={null}
      sending={false}
      sendRef={createRef<HTMLButtonElement>()}
      sendAria={undefined}
      onSend={() => {}}
      onSendWhileUploading={() => {}}
      onDiscardDraft={() => {}}
      errorLine={null}
    />
  );
}

function draw(chosen: ReplyBoxRecipients['chosen'], open: boolean) {
  const recipients: ReplyBoxRecipients = { rows: [CHARLIE, BOB, PI], chosen, open, onOpen: () => {}, onChange: () => {}, onTagAnother: () => {} };
  const node = <Box recipients={recipients} />;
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
  // The chip the box itself draws, leading the words.
  expect(chip()!.closest('.ib-rbox .ib-rscroll') !== null).toBe(true);
  expect(facesIn(chip())).toEqual(['glass']);
  // The list is a portal: its rows still draw the face, and only on the agent that chose it.
  expect(facesIn(document.querySelector('[data-recipient-row="ses_charlie"]'))).toEqual(['glass']);
  expect(facesIn(document.querySelector('[data-recipient-row="ses_bob"]'))).not.toContain('glass');

  draw([CHARLIE, BOB, PI], false);
  const stack = chip()!.querySelector('.ib-tg-stack');
  expect(stack).not.toBeNull();
  expect(facesIn(stack).filter((face) => face === 'glass')).toHaveLength(1);
});

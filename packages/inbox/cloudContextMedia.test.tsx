/**
 * A paired cloud agent's context (decision mode's action card, an action item's why) that names a picture, sound or
 * video by a path it did not send: the window asks for nothing and shows the alt text as plain text (nothing when it
 * has none), as the thread's body does (`cloudMediaNotSent`, images.ts). What the agent sent, or a local agent's
 * media, draws as before.
 *
 * What regresses if this fails: decision mode's action card draws an `<img>` that asks the Inbox for a file it
 * always refuses (a broken picture), or a sound or film named by a path gets a player that asks for it before the
 * message's own rule is read.
 *
 * DOM-gated (DOM_TESTS=1, happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxDecision, InboxQuestion } from '@plannotator/core/inbox-types';
import { ImageResolverContext } from '@plannotator/ui/components/ImageResolverContext';
import { resetImageSrcResolver, setImageSrcResolver } from '@plannotator/ui/components/ImageThumbnail';
import { CLOUD_MEDIA_NOT_SENT, inboxImageSrcResolver } from './images';

const hasDom = typeof document !== 'undefined';
const { DecisionCard } = (hasDom ? await import('./decisions/DecisionCard') : {}) as typeof import('./decisions/DecisionCard');
const { ContextMarkdown } = (hasDom ? await import('./components/ContextMarkdown') : {}) as typeof import('./components/ContextMarkdown');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetImageSrcResolver();
});

const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
const CLOUD = { kind: 'agent', host: 'claude-code', session: 'cloud.0123456789ab', name: 'harbor' } as const;
const LOCAL = { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Claude Code' } as const;

async function mount(node: ReactNode): Promise<HTMLElement> {
  setImageSrcResolver(inboxImageSrcResolver);
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
  return host;
}

/** Every element that would load something, by the src it names. */
const loads = (el: HTMLElement) => [...el.querySelectorAll('img, audio, video, source')].map((media) => decodeURIComponent(media.getAttribute('src') ?? ''));

function actionDecision(author: object, context: string, inline: { ref: string }[] = []): InboxDecision {
  const q = {
    key: 'q-00000001',
    position: 0,
    kind: 'action',
    prompt: 'Rotate the staging key',
    context,
    choices: [],
    shows: null,
    recommendation: null,
    suggested_text: null,
    stopped: null,
    holds_up: [],
    state: 'open',
    answer: null,
    revision: 0,
    sent_revision: 0,
    message_id: ID,
    superseded_by: null,
  } as unknown as InboxQuestion;
  return {
    id: `${ID}/${q.key}`,
    question: q,
    message: { id: ID, created_at: '2026-11-30T10:00:00.000Z', author, excerpt: null },
    pictures: { inline: inline.map((image, i) => ({ attachment_id: `att_0${i}`, ref: image.ref, name: image.ref, media_type: 'image/png', width: 40, height: 30 })), attachments: [] },
    thread: { id: ID, subject: 'Staging key', thread_name: null, project: { id: 'prj_1', name: 'harbor' }, section: 'waiting' },
    session: { key: 's:claude-code\u0000ses_a', host: 'claude-code', session: 'ses_a', name: null, wakes: true },
  } as unknown as InboxDecision;
}

const card = (decision: InboxDecision) => (
  <DecisionCard
    decision={decision}
    body={null}
    stamp={null}
    onPick={() => {}}
    onAction={() => {}}
    onOpenThread={() => {}}
    onOpenMessage={() => {}}
    onOpenFileRef={() => {}}
    onImage={() => {}}
    onPicture={() => {}}
    onOptionSet={() => {}}
    onTryPrototype={() => {}}
    fieldOpenRef={{ current: null }}
  />
);

const PICTURES = 'Where it is set: ![The settings page](/tmp/fern-api/settings.png) and ![](/tmp/fern-api/blank.png) here.';

describe.skipIf(!hasDom)("decision mode's action card, a cloud agent's picture by a path it did not send", () => {
  test('no img and no placeholder: the alt text as plain text, nothing for no alt, never the path', async () => {
    const el = await mount(card(actionDecision(CLOUD, PICTURES)));
    const ctx = el.querySelector('[data-decision-context]')!;
    expect(loads(el)).toEqual([]);
    expect(ctx.querySelector('[data-image-unavailable]')).toBeNull();
    expect(ctx.textContent!.replace(/\s+/g, ' ')).toContain('Where it is set: The settings page and here.');
    expect(ctx.textContent).not.toContain('/tmp/fern-api');
  });

  test('a picture the cloud agent sent draws; a local agent\'s picture by path draws as before', async () => {
    const sent = await mount(card(actionDecision(CLOUD, 'See ![Sent along](sent.png).', [{ ref: 'sent.png' }])));
    expect(loads(sent).filter((src) => src.includes('sent.png'))).toHaveLength(1);
    act(() => root?.unmount());
    host?.remove();
    const local = await mount(card(actionDecision(LOCAL, PICTURES)));
    expect(loads(local).some((src) => src.includes('/tmp/fern-api/settings.png'))).toBe(true);
  });

  test('a sound by path, which the decision cannot judge (it lists sent pictures only), keeps its player', async () => {
    const el = await mount(card(actionDecision(CLOUD, 'Listen: ![The alarm](/tmp/fern-api/alarm.mp3)')));
    expect(loads(el).some((src) => src.includes('alarm.mp3'))).toBe(true);
  });
});

describe.skipIf(!hasDom)("ContextMarkdown, a cloud agent's sound or video by a path it did not send", () => {
  const MEDIA = 'Hear ![The alarm](/tmp/fern-api/alarm.mp3) and watch ![](/tmp/fern-api/run.mp4) now.';

  test('the sender rule: no player and no request, the alt text only', async () => {
    const el = await mount(<ContextMarkdown className="ib-body" markdown={MEDIA} messageId={ID} sender={{ author: CLOUD, inline_images: [] }} />);
    expect(loads(el)).toEqual([]);
    expect(el.textContent!.replace(/\s+/g, ' ')).toContain('Hear The alarm and watch now.');
    expect(el.textContent).not.toContain('/tmp/fern-api');
  });

  test("the message body's resolver says so (an action item's why in the thread): it is read before a player is drawn", async () => {
    const parent = (src: string) => (src.startsWith('/tmp/fern-api/') ? CLOUD_MEDIA_NOT_SENT : null);
    const el = await mount(
      <ImageResolverContext.Provider value={parent}>
        <ContextMarkdown className="ib-body" markdown={MEDIA} messageId={ID} />
      </ImageResolverContext.Provider>,
    );
    expect(loads(el)).toEqual([]);
    expect(el.textContent).toContain('The alarm');
  });

  test('a sound the cloud agent sent, or a local agent\'s, still plays', async () => {
    const sent = await mount(<ContextMarkdown className="ib-body" markdown={MEDIA} messageId={ID} sender={{ author: CLOUD, inline_images: [{ ref: '/tmp/fern-api/alarm.mp3' }] }} />);
    expect(loads(sent).filter((src) => src.includes('alarm.mp3'))).toHaveLength(1);
    expect(loads(sent).some((src) => src.includes('run.mp4'))).toBe(false);
    act(() => root?.unmount());
    host?.remove();
    const local = await mount(<ContextMarkdown className="ib-body" markdown={MEDIA} messageId={ID} sender={{ author: LOCAL, inline_images: [] }} />);
    expect(loads(local).filter((src) => /alarm\.mp3|run\.mp4/.test(src))).toHaveLength(2);
  });
});

/**
 * The Inbox's side of a question's things to look at (ui blocks/QuestionLooks.tsx): in a thread a row opens its file
 * over the whole window and the open one is marked; in Decision mode a row opens the viewer beside the question inside
 * the dialog (decisions/DecisionLook.tsx), which steps through the list and closes, while a file the question does not
 * list still opens as before (the dialog tucks away and the file opens beside the thread). The viewer's keys, focus and
 * what it shows for each kind of thing: questionLooksViewer.test.tsx.
 *
 * What regresses if this fails: a tap opens nothing, opens the wrong file, tucks the dialog away for a listed thing,
 * steps out of the list, loses its close, or a file outside the list stops opening as it did.
 *
 * DOM-gated (DOM_TESTS=1, happy-dom), from tests/dom-test-list.txt. Fixtures: questionLooks.fixtures.tsx.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { BODY, cleanup, decision, hasDom, message, mount, rerender, ROOT, rows } from './questionLooks.fixtures';

const { DecisionCard } = (hasDom ? await import('./decisions/DecisionCard') : {}) as typeof import('./decisions/DecisionCard');
const { MessageBody } = (hasDom ? await import('./parts/MessageBody/MessageBody') : {}) as typeof import('./parts/MessageBody/MessageBody');
const { listenVideoStart } = (hasDom ? await import('./components/videoStart') : {}) as typeof import('./components/videoStart');

afterEach(cleanup);

describe.skipIf(!hasDom)('things to look at in a thread', () => {
  test('a tap opens that file over the whole window, and the open file is the marked row', () => {
    const opened: string[] = [];
    const draw = (openFile: string | null) => (
      <MessageBody message={message} projectRoot={ROOT} onOpenAttachment={(a, _start, view) => opened.push(`${a.id}:${view ?? 'as chosen'}`)} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} openFile={openFile} />
    );
    const el = mount(draw(null));
    expect(rows(el).length).toBe(4);
    act(() => rows(el)[2]!.click());
    act(() => rows(el)[0]!.click());
    expect(opened).toEqual(['att_log:full', 'att_png:full']);
    expect(el.querySelector('[data-question-looks] [aria-current]')).toBeNull();
    rerender(draw('att_log'));
    expect(rows(el).map((row) => row.getAttribute('aria-current'))).toEqual([null, null, 'true', null]);
  });

  test('a recording written as a picture opens its kept file in the viewer, never the picture lightbox', () => {
    const body = BODY.replace('Shows: [Screen recording](shots/hotel-wifi.mp4)', 'Shows: ![clip](shots/clip.mp4)');
    const clip = { id: 'img_clip', ref: 'shots/clip.mp4', name: 'clip.mp4', kind: 'video', size: 100 };
    const opened: string[] = [];
    const el = mount(
      <MessageBody message={{ ...message, body, inline_images: [clip] } as unknown as InboxMessageWire} projectRoot={ROOT} onOpenAttachment={() => {}} onOpenInlineImage={(image) => opened.push(image.id)} onOpenUncapturedImage={() => opened.push('lightbox')} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} />,
    );
    expect(rows(el)[1]!.getAttribute('data-question-look')).toBe('recording');
    act(() => rows(el)[1]!.click());
    expect(opened).toEqual(['img_clip']);
  });

  test('a recording opens at the moment its reason names ("at 0:42"), as Decision mode opens it', () => {
    const body = BODY.replace('Shows: [Screen recording](shots/hotel-wifi.mp4)', 'Shows: ![clip](shots/clip.mp4)');
    const clip = { id: 'img_clip_at', ref: 'shots/clip.mp4', name: 'clip.mp4', kind: 'video', size: 100 };
    const seeks: number[] = [];
    const el = mount(
      <MessageBody message={{ ...message, body, inline_images: [clip] } as unknown as InboxMessageWire} projectRoot={ROOT} onOpenAttachment={() => {}} onOpenInlineImage={() => {}} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} />,
    );
    act(() => rows(el)[1]!.click());
    // The film's viewer mounts after the open: it starts there.
    const stop = listenVideoStart('img_clip_at', (time) => seeks.push(time));
    // Opened again while it is open: it goes there at once.
    act(() => rows(el)[1]!.click());
    stop();
    expect(seeks).toEqual([42, 42]);
  });
});

describe.skipIf(!hasDom)('things to look at in Decision mode', () => {
  function card() {
    const tucked: (string | undefined)[] = [];
    const el = mount(
      <DecisionCard
        decision={decision}
        body={{ message, projectRoot: ROOT, repo: null, answers: new Map(), footerFor: () => null }}
        stamp={null}
        onPick={() => {}}
        onAction={() => {}}
        onOpenThread={(fileId) => tucked.push(fileId)}
        onOpenMessage={() => {}}
        onOpenFileRef={() => {}}
        onImage={() => {}}
        onPicture={() => {}}
        onOptionSet={() => {}}
        onTryPrototype={() => {}}
        fieldOpenRef={{ current: null }}
      />,
    );
    return { el, tucked };
  }
  const viewer = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-decision-look]');
  const count = (el: HTMLElement) => viewer(el)?.querySelector('[data-decision-look-count]')?.textContent;

  test('a tap opens the viewer beside the question in the dialog, with the choices still there; nothing tucks away', () => {
    const { el, tucked } = card();
    expect(viewer(el)).toBeNull();
    act(() => rows(el)[1]!.click());
    expect(viewer(el)).not.toBeNull();
    expect(viewer(el)!.getAttribute('aria-label')).toBe('Screen recording');
    expect(count(el)).toBe('2 of 4');
    expect(viewer(el)!.querySelector('video')).not.toBeNull();
    expect(viewer(el)!.querySelector('[data-look-at]')!.getAttribute('data-look-at')).toBe('42');
    expect(rows(el)[1]!.getAttribute('aria-current')).toBe('true');
    expect(el.querySelectorAll('[data-question-option]').length).toBeGreaterThan(0);
    expect(tucked).toEqual([]);
  });

  test('next and previous step within the list, and stop at its ends', async () => {
    const { el } = card();
    act(() => rows(el)[1]!.click());
    const next = () => viewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-next]')!;
    const prev = () => viewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-prev]')!;
    await act(async () => next().click());
    expect(count(el)).toBe('3 of 4');
    // A log reads as text.
    expect(viewer(el)!.querySelector('pre')?.textContent).toContain('give-up');
    act(() => next().click());
    expect(count(el)).toBe('4 of 4');
    expect(next().disabled).toBe(true);
    // A pull request is its link, opening as links do.
    expect(viewer(el)!.querySelector('a')!.getAttribute('href')).toBe('https://github.com/acme/harbor/pull/418');
    act(() => prev().click());
    act(() => prev().click());
    act(() => prev().click());
    expect(count(el)).toBe('1 of 4');
    expect(prev().disabled).toBe(true);
    expect(rows(el)[0]!.getAttribute('aria-current')).toBe('true');
  });

  test('close takes the viewer away and leaves the question as it was', () => {
    const { el } = card();
    act(() => rows(el)[2]!.click());
    act(() => viewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-close]')!.click());
    expect(viewer(el)).toBeNull();
    expect(el.querySelector('[data-question-looks] [aria-current]')).toBeNull();
  });

  test('a file the question does not list still opens as before: the dialog tucks away and it opens beside the thread', () => {
    const { el, tucked } = card();
    const link = [...el.querySelectorAll<HTMLAnchorElement>('a')].find((a) => a.textContent === 'the notes')!;
    act(() => link.click());
    expect(tucked).toEqual(['att_notes']);
    expect(viewer(el)).toBeNull();
  });
});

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

afterEach(cleanup);

/** A thing's row under "Based on" by its name; pictures and recordings are drawn above the choices (QuestionSeen). */
const row = (el: HTMLElement, name: string) => rows(el).find((r) => r.textContent!.startsWith(name))!;
const caption = (el: HTMLElement, name: string) => [...el.querySelectorAll<HTMLElement>('[data-question-seen-pick]')].find((b) => b.textContent!.startsWith(name))!;

describe.skipIf(!hasDom)('things to look at in a thread', () => {
  test('a tap opens that file over the whole window, and the open file is the marked row', () => {
    const opened: string[] = [];
    const draw = (openFile: string | null) => (
      <MessageBody message={message} projectRoot={ROOT} onOpenAttachment={(a, _start, view) => opened.push(`${a.id}:${view ?? 'as chosen'}`)} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} openFile={openFile} />
    );
    const el = mount(draw(null));
    act(() => row(el, 'upload-errors.log').click());
    act(() => el.querySelector<HTMLElement>('[data-question-seen-open]')!.click());
    expect(opened).toEqual(['att_log:full', 'att_png:full']);
    expect(el.querySelector('[data-question-looks] [aria-current]')).toBeNull();
    rerender(draw('att_log'));
    expect(row(el, 'upload-errors.log').getAttribute('aria-current')).toBe('true');
    expect(row(el, 'PR #418').getAttribute('aria-current')).toBeNull();
  });

  test('a recording written as a picture plays in place above the choices, never the picture lightbox', () => {
    const body = BODY.replace('Shows: [Screen recording](shots/hotel-wifi.mp4)', 'Shows: ![clip](shots/clip.mp4)');
    const clip = { id: 'img_clip', ref: 'shots/clip.mp4', name: 'clip.mp4', kind: 'video', size: 100 };
    const opened: string[] = [];
    const el = mount(
      <MessageBody message={{ ...message, body, inline_images: [clip] } as unknown as InboxMessageWire} projectRoot={ROOT} onOpenAttachment={() => {}} onOpenInlineImage={(image) => opened.push(image.id)} onOpenUncapturedImage={() => opened.push('lightbox')} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} />,
    );
    act(() => caption(el, 'clip').click());
    const video = el.querySelector<HTMLVideoElement>('[data-question-seen-frame] video')!;
    expect(video).not.toBeNull();
    act(() => video.click());
    expect(opened).toEqual([]);
  });

  test('a recording starts at the moment its reason names ("at 0:42")', () => {
    const body = BODY.replace('Shows: [Screen recording](shots/hotel-wifi.mp4)', 'Shows: ![clip](shots/clip.mp4)');
    const clip = { id: 'img_clip_at', ref: 'shots/clip.mp4', name: 'clip.mp4', kind: 'video', size: 100 };
    const el = mount(
      <MessageBody message={{ ...message, body, inline_images: [clip] } as unknown as InboxMessageWire} projectRoot={ROOT} onOpenAttachment={() => {}} onOpenInlineImage={() => {}} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} />,
    );
    act(() => caption(el, 'clip').click());
    expect(el.querySelector('[data-question-seen-frame] video')!.getAttribute('src')).toEndWith('#t=42');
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
    act(() => row(el, 'upload-errors.log').click());
    expect(viewer(el)).not.toBeNull();
    expect(viewer(el)!.getAttribute('aria-label')).toBe('upload-errors.log');
    // Counted among every thing the card shows, the pictures above the choices included.
    expect(count(el)).toBe('3 of 4');
    expect(row(el, 'upload-errors.log').getAttribute('aria-current')).toBe('true');
    expect(el.querySelectorAll('[data-question-option]').length).toBeGreaterThan(0);
    expect(tucked).toEqual([]);
  });

  test('next and previous step within the list, and stop at its ends', async () => {
    const { el } = card();
    await act(async () => row(el, 'upload-errors.log').click());
    const next = () => viewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-next]')!;
    const prev = () => viewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-prev]')!;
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
    // The recording, at the moment its reason names.
    expect(count(el)).toBe('2 of 4');
    expect(viewer(el)!.querySelector('video')).not.toBeNull();
    expect(viewer(el)!.querySelector('[data-look-at]')!.getAttribute('data-look-at')).toBe('42');
    act(() => prev().click());
    expect(count(el)).toBe('1 of 4');
    expect(prev().disabled).toBe(true);
  });

  test('close takes the viewer away and leaves the question as it was', () => {
    const { el } = card();
    act(() => row(el, 'upload-errors.log').click());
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

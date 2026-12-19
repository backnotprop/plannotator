/**
 * A question card enlarged into a dialog (parts/QuestionEnlarge): the thread's own card drawn again, large.
 *
 * What regresses if this fails: a pick made in the dialog is not the card's pick, or is sent twice; a closed card
 * offers a choice once enlarged; a card of words alone grows a button that adds nothing; the dialog offers to enlarge
 * itself; focus is lost when it closes; a picture opened from it opens behind it.
 *
 * DOM-gated (DOM_TESTS=1, happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { cleanup, hasDom, message, mount, rerender, ROOT } from './questionLooks.fixtures';
import type { MessageBodyData } from './parts/MessageBodyView';

const { drawMessageBody } = (hasDom ? await import('./parts/MessageBodyView') : {}) as typeof import('./parts/MessageBodyView');
const { questionHasPictures } = (hasDom ? await import('./parts/QuestionEnlarge/QuestionEnlarge') : {}) as typeof import('./parts/QuestionEnlarge/QuestionEnlarge');

afterEach(cleanup);

const BODY = [':::question', 'Which header for the harbor dashboard?', '', 'Shows: ![Before](shots/before.png) today', 'Shows: ![After](shots/after.png) with the new header', '', '- [ ] Keep it', '- [ ] Ship the new one', ':::'].join('\n');
const WORDS = [':::question', 'Which retry policy?', '', '- [ ] Fixed', '- [ ] Back off', ':::'].join('\n');

function world(body: string, readOnly = false) {
  const picks: [string, string, QuestionAnswer | null][] = [];
  const left: string[] = [];
  const acts = { current: { pick: (id: string, key: string, answer: QuestionAnswer | null) => picks.push([id, key, answer]), openFromMessage: (file: { id: string }) => left.push(file.id), openOptionSet: null, noteChips: () => ({}) } };
  const data = (answers: ReadonlyMap<string, QuestionAnswer>): MessageBodyData =>
    ({ message: { ...message, body, inline_images: [{ id: 'img_before', ref: 'shots/before.png', name: 'before.png', kind: 'image', size: 10 }] } as unknown as InboxMessageWire, answers, footers: [], replaced: [], readOnly, live: !readOnly, sentAnswers: undefined, sentActions: undefined, files: null, personMessageIds: null, root: ROOT, threadAttachments: [], repo: null, codeReview: false, notes: null, refRepo: null, name: 'Claude', comments: null, openComment: null, revealedComment: null, side: false, fileRefs: false, acts }) as unknown as MessageBodyData;
  return { picks, left, data };
}
const enlarge = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('[data-question-enlarge]');
const dialog = () => document.querySelector<HTMLElement>('[data-question-enlarged] [role="dialog"]');
async function open(el: HTMLElement) {
  await act(async () => {
    enlarge(el)!.click();
    for (let i = 0; i < 5 && !dialog(); i++) await new Promise((done) => setTimeout(done, 10));
  });
  return dialog()!;
}

describe.skipIf(!hasDom)('a question card enlarged', () => {
  test('only a card with pictures to see has Enlarge', () => {
    expect(enlarge(mount(drawMessageBody(world(WORDS).data(new Map()))))).toBeNull();
    cleanup();
    expect(enlarge(mount(drawMessageBody(world(BODY).data(new Map()))))!.textContent).toBe('Enlarge');
    expect(questionHasPictures({ looks: [], choices: [{ label: 'A', image: { alt: 'A', src: 'a.png' } }] } as never)).toBe(true);
  });

  test('a pick in the dialog is the card\'s pick, sent once; Close brings focus back to Enlarge', async () => {
    const w = world(BODY);
    const el = mount(drawMessageBody(w.data(new Map())));
    const box = await open(el);
    expect(box.getAttribute('aria-label')).toBe('Which header for the harbor dashboard?');
    expect(box.getAttribute('aria-modal')).toBe('true');
    expect(box.contains(document.activeElement)).toBe(true);
    // The dialog's card has no Enlarge of its own, and its pictures stand in the stage, the captions with the card.
    expect(box.querySelector('[data-question-enlarge]')).toBeNull();
    expect(box.querySelector('.ib-qx-stage [data-question-seen-frame]')).not.toBeNull();
    expect(box.querySelectorAll('.ib-qx-side [data-question-seen-pick]').length).toBe(2);
    const radios = box.querySelectorAll<HTMLInputElement>('input[data-question-control]');
    act(() => radios[1]!.click());
    expect(w.picks.length).toBe(1);
    const [id, key, answer] = w.picks[0]!;
    expect(id).toBe(message.id);
    expect(answer?.selected).toEqual(['Ship the new one']);
    // The thread's answer comes back: both cards show it.
    rerender(drawMessageBody(w.data(new Map([[key, answer!]]))));
    expect(dialog()!.querySelectorAll<HTMLInputElement>('input[data-question-control]')[1]!.checked).toBe(true);
    expect(el.querySelectorAll<HTMLInputElement>('input[data-question-control]')[1]!.checked).toBe(true);
    act(() => dialog()!.querySelector<HTMLButtonElement>('[data-question-enlarged-close]')!.click());
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(enlarge(el));
    expect(w.picks.length).toBe(1);
  });

  test('a closed card enlarges to look at and offers nothing to pick', async () => {
    const el = mount(drawMessageBody(world(BODY, true).data(new Map())));
    const box = await open(el);
    expect(box.querySelector('.ib-qx-stage [data-question-seen-frame]')).not.toBeNull();
    expect([...box.querySelectorAll<HTMLInputElement>('input[data-question-control]')].every((input) => input.disabled)).toBe(true);
    expect(box.querySelector('[data-question-accept]')).toBeNull();
  });

  test('Escape closes it; a picture opened from it closes it first, so the viewer is never behind it', async () => {
    const w = world(BODY);
    const el = mount(drawMessageBody(w.data(new Map())));
    await open(el);
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(dialog()).toBeNull();
    const box = await open(el);
    const picture = box.querySelector<HTMLElement>('.ib-qx-stage [data-question-seen-open]');
    if (picture) {
      act(() => picture.click());
      expect(dialog()).toBeNull();
      expect(w.left).toEqual(['img_before']);
    }
  });
});

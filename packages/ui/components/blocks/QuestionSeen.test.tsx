/**
 * A question's `Shows:` pictures and recordings drawn above its choices (QuestionSeen.tsx; the owner's pick
 * "One large", 2026-12-18).
 *
 * What regresses if this fails: the pictures fall back under the choices (or files leave "Based on"); a caption stops
 * bringing its picture up, or the frame is rebuilt on a swap (a jump); the pick or the note is lost when a caption is
 * pressed; a picture that fails leaves a broken image instead of its caption; one picture grows a list.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks, type QuestionAnswer } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '../../utils/parser';
import { ImageResolverContext, type ImageResolver } from '../ImageResolverContext';
import { QuestionBlock } from './QuestionBlock';

const hasDom = typeof document !== 'undefined';

const card = (...shows: string[]) => [':::question', 'Should radio call recordings open in this player?', '',
  'Today a recording downloads and the dispatcher opens it in another app.', '',
  'I tried six calls on Studio; Bob Tully commented on two from Laptop.', '',
  'Stakes: every dispatcher gets it at the next reload.', '',
  '- [ ] Yes, as shown', '- [ ] Change it first', '', ...shows, ':::'].join('\n');
const OWNER = card(
  'Shows: ![Playing](shots/playing.png) a call playing',
  'Shows: ![Commenting](shots/comment.png) a comment on a stretch',
  'Shows: [player-tests.log](notes/player-tests.log) 14 tests',
  'Shows: ![A file that will not load](shots/error.png) the Download link',
);

const LOADS: ImageResolver = (src) => ({ kind: 'src', src: `data:image/gif;name=${encodeURIComponent(src)};base64,R0lGODlhAQABAAAAACw=` });

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function Card({ doc }: { doc: string }) {
  const indexed = indexQuestionBlocks(parseMarkdownToBlocks(doc))[0]!;
  const [answer, setAnswer] = useState<QuestionAnswer | undefined>();
  return (
    <ImageResolverContext.Provider value={LOADS}>
      <QuestionBlock blockId="b1" indexed={indexed} total={1} answer={answer} onAnswer={(_id, next) => setAnswer(next ?? undefined)} onImageClick={() => {}} />
    </ImageResolverContext.Provider>
  );
}

function mount(doc: string): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Card doc={doc} />);
  });
  return host;
}

const frame = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-question-seen-frame]')!;
const captions = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('[data-question-seen-pick]')];
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
async function settle(img: HTMLImageElement, how: 'load' | 'error') {
  await act(async () => {
    img.dispatchEvent(new Event(how));
    await new Promise((done) => setTimeout(done, 0));
  });
}
const shown = (el: HTMLElement) => [...frame(el).querySelectorAll<HTMLImageElement>('img')].filter((img) => img.parentElement!.style.opacity === '1').map((img) => img.alt);

describe.skipIf(!hasDom)("a question's pictures above its choices", () => {
  test('the pictures sit under the first paragraph, above the rest, Stakes and the choices; files stay under "Based on"', () => {
    const el = mount(OWNER);
    const seen = el.querySelector('[data-question-seen]')!;
    expect(seen).not.toBeNull();
    expect(before(el.querySelector('[id^="q-context-"]:not([id$="-rest"])')!, seen)).toBe(true);
    expect(before(seen, el.querySelector('[id$="-rest"]')!)).toBe(true);
    expect(before(seen, el.querySelector('[data-question-row]')!)).toBe(true);
    expect(before(seen, el.querySelector('[data-question-option]')!)).toBe(true);
    const basedOn = el.querySelector('[data-question-group="based-on"]')!;
    expect([...basedOn.querySelectorAll('[data-question-look]')].map((row) => row.getAttribute('data-question-look'))).toEqual(['log']);
    // Every caption is a button in the Tab order, the list named by the question; the picture's alt is its caption.
    expect(captions(el).map((b) => b.textContent)).toEqual(['Playinga call playing', 'Commentinga comment on a stretch', 'A file that will not loadthe Download link']);
    const list = el.querySelector('[data-question-seen-list]')!;
    expect(el.querySelector(`#${list.getAttribute('aria-labelledby')}`)!.textContent).toBe('Should radio call recordings open in this player?');
    expect(captions(el).map((b) => b.getAttribute('aria-current'))).toEqual(['true', null, null]);
    expect(frame(el).querySelector('img')!.alt).toBe('Playing');
    expect(seen.querySelector('[title]')).toBeNull();
  });

  test('a caption brings its picture up once it has loaded, in the same frame; the pick and the note are kept', async () => {
    const el = mount(OWNER);
    act(() => el.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
    act(() => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Add note')?.click());
    const note = el.querySelector('[data-question-note-label]')!.parentElement!.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, 'Charlie Dunn wants .ogg too');
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const box = frame(el);
    await settle(box.querySelector('img')!, 'load');
    expect(shown(el)).toEqual(['Playing']);
    act(() => captions(el)[1]!.click());
    expect(captions(el).map((b) => b.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    // The old picture stays until the new one has decoded: never a blank frame.
    expect(shown(el)).toEqual(['Playing']);
    await settle([...box.querySelectorAll('img')].find((img) => img.alt === 'Commenting')!, 'load');
    expect(shown(el)).toEqual(['Commenting']);
    expect(frame(el)).toBe(box);
    expect(box.className).toContain('aspect-[16/10]');
    expect(el.querySelector<HTMLInputElement>('input[type="radio"]')!.checked).toBe(true);
    expect(note.value).toBe('Charlie Dunn wants .ogg too');
  });

  test('a picture that fails leaves the frame for its row under "Based on", never a broken image', async () => {
    const el = mount(OWNER);
    act(() => captions(el)[2]!.click());
    await settle([...frame(el).querySelectorAll('img')].find((img) => img.alt === 'A file that will not load')!, 'error');
    expect([...el.querySelectorAll('img')].map((img) => img.alt)).not.toContain('A file that will not load');
    expect(captions(el).map((c) => c.textContent)).toEqual(['Playinga call playing', 'Commentinga comment on a stretch']);
    expect(el.querySelector('[aria-current="true"]')).not.toBeNull();
    const rows = [...el.querySelectorAll('[data-question-group="based-on"] [data-question-look]')].map((row) => row.textContent);
    expect(rows.some((row) => row?.includes('A file that will not load'))).toBe(true);
  });

  test('one picture: its caption under it, no list', () => {
    const el = mount(card('Shows: ![Playing](shots/playing.png) a call playing'));
    expect(el.querySelector('[data-question-seen-list]')).toBeNull();
    expect(captions(el)).toEqual([]);
    expect(el.querySelector('[data-question-seen]')!.textContent).toBe('Playinga call playing');
    expect(el.querySelector('[data-question-group="based-on"]')).toBeNull();
  });
});

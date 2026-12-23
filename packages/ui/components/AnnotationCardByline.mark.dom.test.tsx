/**
 * A host's mark before the author's name on a card's "author · time" line (DOM_TESTS=1):
 * `configurePlannotatorUI({ commentCard: { bylineMark } })` for the cards the package draws (first comments, replies
 * threaded under them, the code card), and `AnnotationCardByline`'s own `lead` for lines a host draws itself.
 *
 * What would regress: a wrapper element appearing for a host that passes nothing (Plannotator itself), the mark
 * landing after the name or outside its fixed 12 px box, a reply's line left without it, the line's own classes
 * changing (its height), or a host's throw taking the card down.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { AnnotationPanel } from './AnnotationPanel';
import { AnnotationCardByline } from './AnnotationCardParts';
import { AnnotationCard } from './AnnotationCard';
import { configurePlannotatorUI } from '../configure';
import { resetCommentCardPolicy, type BylineWho } from '../utils/commentCardPolicy';
import { AnnotationType, type Annotation, type CodeAnnotation } from '../types';

const hasDom = typeof document !== 'undefined';

const ann = (over: Partial<Annotation> & { id: string }): Annotation => ({
  blockId: 'b1',
  startOffset: 0,
  endOffset: 5,
  type: AnnotationType.COMMENT,
  originalText: 'hello world',
  text: 'a comment',
  createdA: 1700000000000,
  author: 'Ada Novak',
  ...over,
});

const FIRST = ann({ id: 'first' });
const REPLY = ann({ id: 'reply', text: 'a reply', author: 'Bob Tully', inReplyTo: 'first', createdA: 1700000001000 });
const CODE = { id: 'code', type: 'comment', filePath: 'a.ts', lineStart: 2, lineEnd: 2, side: 'new', text: 'Rename this.', createdAt: 1700000002000, author: 'Charlie Dunn' } as CodeAnnotation;

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount(ui: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(ui);
  });
  await act(async () => {});
  return host;
}

async function unmount(): Promise<void> {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
}

afterEach(async () => {
  await unmount();
  resetCommentCardPolicy();
  if (hasDom) document.body.replaceChildren();
});

const panel = () => (
  <AnnotationPanel
    isOpen
    blocks={[]}
    annotations={[FIRST, REPLY]}
    codeAnnotations={[CODE]}
    selectedId={null}
    onSelect={() => {}}
    onDelete={() => {}}
    onEdit={() => {}}
  />
);

/** The whole panel's markup with no option set: what Plannotator draws today. */
async function plainPanel(): Promise<string> {
  const html = (await mount(panel())).innerHTML;
  await unmount();
  return html;
}

const byline = (id: string) => document.querySelector<HTMLElement>(`[data-annotation-id="${id}"] [data-annotation-byline]`)!;

describe.if(hasDom)('a mark before the byline name', () => {
  test('no option: no box on a first comment, a reply or a code card; the name comes first', async () => {
    await mount(panel());
    for (const id of ['first', 'reply', 'code']) {
      const line = byline(id);
      expect(line).not.toBeNull();
      expect(line.querySelector('[data-annotation-byline-mark]')).toBeNull();
      const first = line.firstElementChild!;
      expect(first.matches('[data-annotation-author]') || first.querySelector('[data-annotation-author]') !== null).toBe(true);
    }
  });

  test('bylineMark draws before the name in a 12 px, hidden, non-shrinking box on a first comment, a reply and a code card', async () => {
    const before = await plainPanel();
    const plain = new DOMParser().parseFromString(`<div>${before}</div>`, 'text/html');
    const seen: BylineWho[] = [];
    configurePlannotatorUI({
      commentCard: {
        bylineMark: (who) => {
          seen.push(who);
          return <svg data-test-mark={who.author} />;
        },
      },
    });
    await mount(panel());
    for (const [id, author] of [['first', 'Ada Novak'], ['reply', 'Bob Tully'], ['code', 'Charlie Dunn']] as const) {
      const line = byline(id);
      const box = line.firstElementChild as HTMLElement;
      expect(box.getAttribute('data-annotation-byline-mark')).toBe('true');
      expect(box.getAttribute('aria-hidden')).toBe('true');
      // happy-dom lays nothing out, so no pixels here: the classes that fix the box at 12 px, keep it from shrinking,
      // give it 4 px to the name and (-my-1) keep it from making the 10 px line any taller.
      for (const cls of ['size-3', 'flex-none', 'items-center', 'mr-1', '-my-1']) expect(box.classList.contains(cls)).toBe(true);
      expect(box.querySelector(`[data-test-mark="${author}"]`)).not.toBeNull();
      const name = line.querySelector('[data-annotation-author]')!;
      expect(box.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The line's words and its own classes (its height) are as without the mark.
      const was = plain.querySelector<HTMLElement>(`[data-annotation-id="${id}"] [data-annotation-byline]`)!;
      expect(line.textContent).toBe(was.textContent);
      expect(line.className).toBe(was.className);
      expect(name.textContent).toBe(author);
    }
    const reply = seen.find((who) => who.annotation?.id === 'reply')!;
    expect(reply.annotation!.inReplyTo).toBe('first');
    expect(reply.isMe).toBe(false);
    expect(seen.find((who) => who.codeAnnotation?.id === 'code')).toBeDefined();
  });

  test('bylineMark returning null, undefined or false: the markup is the same as with no option', async () => {
    const before = await plainPanel();
    for (const nothing of [null, undefined, false]) {
      configurePlannotatorUI({ commentCard: { bylineMark: () => nothing } });
      expect((await mount(panel())).innerHTML).toBe(before);
      await unmount();
      resetCommentCardPolicy();
    }
  });

  test('bylineMark throwing: the cards draw, with the markup as with no option', async () => {
    const before = await plainPanel();
    configurePlannotatorUI({ commentCard: { bylineMark: () => { throw new Error('host broke'); } } });
    expect((await mount(panel())).innerHTML).toBe(before);
  });
});

describe.if(hasDom)('AnnotationCardByline lead', () => {
  const line = (props: Partial<React.ComponentProps<typeof AnnotationCardByline>> = {}) => (
    <AnnotationCardByline author="Bob Tully" isMe={false} timestamp={1700000001000} {...props} />
  );

  test('absent, null or false: the same markup as before', async () => {
    const before = (await mount(line())).innerHTML;
    await unmount();
    expect(before).not.toContain('data-annotation-byline-mark');
    for (const lead of [null, false, undefined]) {
      expect((await mount(line({ lead }))).innerHTML).toBe(before);
      await unmount();
    }
  });

  test('present: drawn before the name in the 12 px box', async () => {
    const el = await mount(line({ lead: <i data-test-lead="" /> }));
    const box = el.querySelector('[data-annotation-byline]')!.firstElementChild as HTMLElement;
    expect(box.getAttribute('data-annotation-byline-mark')).toBe('true');
    expect(box.getAttribute('aria-hidden')).toBe('true');
    expect(box.classList.contains('size-3')).toBe(true);
    expect(box.querySelector('[data-test-lead]')).not.toBeNull();
    expect(el.querySelector('[data-annotation-author]')!.textContent).toBe('Bob Tully');
  });

  test('no author (the time alone): no box for the lead or the option, the markup as before', async () => {
    const before = (await mount(line({ author: undefined }))).innerHTML;
    await unmount();
    const asked: BylineWho[] = [];
    configurePlannotatorUI({ commentCard: { bylineMark: (who) => { asked.push(who); return <b data-test-option="" />; } } });
    expect((await mount(line({ author: undefined, lead: <i data-test-lead="" /> }))).innerHTML).toBe(before);
    await unmount();
    expect((await mount(line({ author: undefined }))).innerHTML).toBe(before);
    expect(asked.length).toBe(0);
  });

  test('wins over bylineMark; without it the option draws', async () => {
    configurePlannotatorUI({ commentCard: { bylineMark: () => <b data-test-option="" /> } });
    const el = await mount(line({ lead: <i data-test-lead="" /> }));
    expect(el.querySelector('[data-test-lead]')).not.toBeNull();
    expect(el.querySelector('[data-test-option]')).toBeNull();
    expect(el.querySelectorAll('[data-annotation-byline-mark]').length).toBe(1);
    await unmount();
    const plain = await mount(line({ lead: null }));
    expect(plain.querySelector('[data-annotation-byline-mark] [data-test-option]')).not.toBeNull();
  });
});

describe.if(hasDom)('AnnotationCard bylineLead', () => {
  const card = (bylineLead?: React.ReactNode) => <AnnotationCard annotation={REPLY} onSelect={() => {}} bylineLead={bylineLead} />;

  test('absent or null: the same markup as before', async () => {
    const before = (await mount(card())).innerHTML;
    await unmount();
    expect(before).not.toContain('data-annotation-byline-mark');
    expect((await mount(card(null))).innerHTML).toBe(before);
  });

  test('present: drawn first in the header byline, before the name, and wins over bylineMark', async () => {
    configurePlannotatorUI({ commentCard: { bylineMark: () => <b data-test-option="" /> } });
    const el = await mount(card(<i data-test-lead="" />));
    const line = el.querySelector<HTMLElement>('[data-annotation-byline]')!;
    const box = line.firstElementChild as HTMLElement;
    expect(box.getAttribute('data-annotation-byline-mark')).toBe('true');
    expect(box.querySelector('[data-test-lead]')).not.toBeNull();
    expect(el.querySelector('[data-test-option]')).toBeNull();
    expect(line.querySelector('[data-annotation-author]')!.textContent).toBe('Bob Tully');
  });
});

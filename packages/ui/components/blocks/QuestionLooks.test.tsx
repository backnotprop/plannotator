/**
 * A question card's things to look at (QuestionLooks.tsx, the owner's pick "B · Quiet list", 2026-12-08).
 *
 * What regresses if this fails: a card with nothing to look at changes, a card with one loses today's Shows chip (or
 * its reason), the list loses a row, its order, a kind's mark or a reason, a row stops opening its thing the way its
 * link opens (or a host's viewer), or the open row is no longer marked.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '../../utils/parser';
import { LocalLinkContext } from '../LocalLinkContext';
import { QuestionBlock } from './QuestionBlock';
import { QuestionLooksHost, type QuestionLooksHostValue } from './QuestionLooks';

const hasDom = typeof document !== 'undefined';

const block = (...lines: string[]) => [':::question', 'Which retry policy for the uploader?', ...lines, '', '- [ ] A · Fixed 2 s, three tries', '- [ ] B · Back off up to 5 minutes', ':::'].join('\n');

const NONE = block('Stakes: Every mobile upload.');
const ONE = block('Shows: [upload-errors.log](logs/upload-errors.log) — 212 timeouts last week');
const FOUR = block(
  'Shows: ![Failed upload](shots/failed-upload.png) — Today: gives up after 6 s',
  'Shows: [Screen recording](shots/hotel-wifi.mp4) — The failing upload, at 0:42',
  'Shows: [upload-errors.log](logs/upload-errors.log) — 212 timeouts last week, none over 3 min',
  'Shows: [PR #418](https://github.com/acme/harbor/pull/418) — The resume code this builds on',
);

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function Card({ doc, onImageClick }: { doc: string; onImageClick?: (url: string, alt: string) => void }) {
  const indexed = indexQuestionBlocks(parseMarkdownToBlocks(doc))[0]!;
  return <QuestionBlock blockId="b1" indexed={indexed} total={1} onAnswer={() => {}} onImageClick={onImageClick} />;
}

function mount(node: React.ReactNode): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
  return host;
}

function markup(node: React.ReactNode): string {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const r = createRoot(el);
  act(() => r.render(node));
  const html = el.innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_');
  act(() => r.unmount());
  el.remove();
  return html;
}

const rows = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[data-question-look]')];

describe.skipIf(!hasDom)('things to look at on a question card', () => {
  test('nothing to look at: the card is the same with or without a host, and draws no list or Shows row', () => {
    const plain = markup(<Card doc={NONE} />);
    const hosted = markup(
      <QuestionLooksHost.Provider value={{ open: () => true, openIndex: () => 0 }}>
        <Card doc={NONE} />
      </QuestionLooksHost.Provider>,
    );
    expect(hosted).toBe(plain);
    expect(plain).not.toContain('data-question-looks');
    expect(plain).not.toContain('data-question-shows');
  });

  test("one thing: today's Shows chip, with its reason after it in grey; no list", () => {
    const el = mount(<Card doc={ONE} />);
    const shows = el.querySelector<HTMLElement>('[data-question-shows]')!;
    expect(shows).not.toBeNull();
    expect(shows.querySelector('a')?.textContent).toBe('upload-errors.log');
    const why = shows.querySelector<HTMLElement>('[data-question-shows-why]')!;
    expect(why.textContent).toBe('212 timeouts last week');
    expect(why.className).toContain('text-muted-foreground');
    expect(el.querySelector('[data-question-looks]')).toBeNull();
  });

  test('several: the "Look at" list in order, each row its kind, name and reason; no Shows chip', () => {
    const el = mount(<Card doc={FOUR} />);
    const list = el.querySelector<HTMLElement>('[data-question-looks]')!;
    expect(list.querySelector('p')?.textContent).toBe('Look at');
    expect(el.querySelector('[data-question-shows]')).toBeNull();
    expect(rows(el).map((row) => row.getAttribute('data-question-look'))).toEqual(['picture', 'recording', 'log', 'pr']);
    expect(rows(el).map((row) => row.textContent)).toEqual([
      'Failed uploadToday: gives up after 6 s',
      'Screen recordingThe failing upload, at 0:42',
      'upload-errors.log212 timeouts last week, none over 3 min',
      'PR #418The resume code this builds on',
    ]);
    // Each row has its kind's mark.
    expect(rows(el).every((row) => row.querySelector('svg') !== null)).toBe(true);
    // A pull request is its link, opening as links do.
    const pr = rows(el)[3]!;
    expect(pr.tagName).toBe('A');
    expect(pr.getAttribute('href')).toBe('https://github.com/acme/harbor/pull/418');
    expect(pr.getAttribute('target')).toBe('_blank');
    // Nothing is marked open without a host saying so; no native tooltips.
    expect(el.querySelector('[aria-current]')).toBeNull();
    expect(list.querySelector('[title]')).toBeNull();
  });

  test('a row opens its thing the way its link opens: a file through the host link resolver, a picture in the card viewer', () => {
    const opened: string[] = [];
    const pictures: string[] = [];
    const resolver = (href: string) => ({ kind: 'open' as const, open: () => opened.push(href) });
    const el = mount(
      <LocalLinkContext.Provider value={resolver}>
        <Card doc={FOUR} onImageClick={(_url, alt) => pictures.push(alt)} />
      </LocalLinkContext.Provider>,
    );
    act(() => rows(el)[2]!.click());
    act(() => rows(el)[1]!.click());
    act(() => rows(el)[0]!.click());
    expect(opened).toEqual(['logs/upload-errors.log', 'shots/hotel-wifi.mp4']);
    expect(pictures).toEqual(['Failed upload']);
  });

  test("a host's viewer opens a row instead, and the open row is marked as the open one", () => {
    const calls: number[] = [];
    let open: number | null = null;
    const value = (): QuestionLooksHostValue => ({
      open: (index) => {
        calls.push(index);
        open = index;
        return true;
      },
      openIndex: () => open,
    });
    const el = mount(
      <QuestionLooksHost.Provider value={value()}>
        <Card doc={FOUR} />
      </QuestionLooksHost.Provider>,
    );
    // With a host's viewer, the pull request opens there too (a button, not a new tab).
    expect(rows(el)[3]!.tagName).toBe('BUTTON');
    act(() => rows(el)[1]!.click());
    expect(calls).toEqual([1]);
    act(() =>
      root!.render(
        <QuestionLooksHost.Provider value={value()}>
          <Card doc={FOUR} />
        </QuestionLooksHost.Provider>,
      ),
    );
    expect(rows(el).map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true', null, null]);
    expect(rows(el)[1]!.className).toContain('--ib-sel');
  });
});

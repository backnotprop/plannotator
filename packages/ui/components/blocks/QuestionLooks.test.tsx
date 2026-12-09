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
import { ImageResolverContext, type ImageResolver } from '../ImageResolverContext';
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
      <QuestionLooksHost.Provider value={{ open: () => () => {}, openIndex: () => 0 }}>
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
      open: (index) => () => {
        calls.push(index);
        open = index;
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

  test('a thing nothing can open is plain words, never a button that does nothing', () => {
    // No link resolver and no picture viewer: the file rows have nothing to open; the picture and the web address do.
    const el = mount(<Card doc={FOUR} onImageClick={() => {}} />);
    expect(rows(el).map((row) => row.tagName)).toEqual(['BUTTON', 'SPAN', 'SPAN', 'A']);
    expect(rows(el).map((row) => row.hasAttribute('data-question-look-unavailable'))).toEqual([false, true, true, false]);
  });

  test('a thing the host cannot show opens the way its link does (a web address in a new tab, a file by its link)', () => {
    const opened: string[] = [];
    const resolver = (href: string) => ({ kind: 'open' as const, open: () => opened.push(href) });
    const el = mount(
      <LocalLinkContext.Provider value={resolver}>
        <QuestionLooksHost.Provider value={{ open: () => null, openIndex: () => null }}>
          <Card doc={FOUR} />
        </QuestionLooksHost.Provider>
      </LocalLinkContext.Provider>,
    );
    expect(rows(el)[3]!.tagName).toBe('A');
    act(() => rows(el)[2]!.click());
    expect(opened).toEqual(['logs/upload-errors.log']);
  });

  test('a reason is read in full: it wraps, never cut to one line, and a link in it is its plain words (no link inside the row)', () => {
    const long = 'The failing upload on hotel wifi, where the client gives up after six seconds and never resumes the part it already sent';
    const el = mount(<Card doc={block('Shows: [the log](logs/a.log) — see [the PR](https://github.com/acme/harbor/pull/418) and **this** one', `Shows: [Screen recording](shots/a.mp4) — ${long}`)} />);
    const whys = rows(el).map((row) => row.querySelector<HTMLElement>('[data-question-look-why]')!);
    expect(whys.map((why) => why.textContent)).toEqual(['see the PR and this one', long]);
    for (const why of whys) {
      expect(why.className).not.toContain('truncate');
      expect(why.className).not.toContain('line-clamp');
    }
    expect(rows(el)[0]!.querySelector('a')).toBeNull();
  });

  test('a recording written as a picture is a recording: never the picture viewer', () => {
    const opened: string[] = [];
    const pictures: string[] = [];
    const resolver = (href: string) => ({ kind: 'open' as const, open: () => opened.push(href) });
    const el = mount(
      <LocalLinkContext.Provider value={resolver}>
        <Card doc={block('Shows: ![clip](shots/a.mp4) at 0:42', 'Shows: ![shot](shots/b.png)')} onImageClick={(_url, alt) => pictures.push(alt)} />
      </LocalLinkContext.Provider>,
    );
    expect(rows(el).map((row) => row.getAttribute('data-question-look'))).toEqual(['recording', 'picture']);
    act(() => rows(el)[0]!.click());
    act(() => rows(el)[1]!.click());
    expect(opened).toEqual(['shots/a.mp4']);
    expect(pictures).toEqual(['shot']);
    // One alone is a row that plays it too, never a broken picture chip.
    const one = mount(<Card doc={block('Shows: ![clip](shots/one.mp4) at 0:42')} onImageClick={(_url, alt) => pictures.push(alt)} />);
    expect(one.querySelector('[data-question-shows]')).toBeNull();
    expect(rows(one).map((row) => row.getAttribute('data-question-look'))).toEqual(['recording']);
  });

  test("one `Shows:` picture with a reason and a Where: the picture opens from See it, and the reason still shows", () => {
    const doc = [':::question', 'Flag missing tests?', '', 'Where: The rules Claude follows.', 'Shows: ![The rules](review.png) — the line that says never', 'Before:', '> Never flag missing tests', '', '- [ ] Narrow it', '    After:', '    > Flag missing tests when behaviour changes', '- [ ] Leave it', ':::'].join('\n');
    const indexed = indexQuestionBlocks(parseMarkdownToBlocks(doc), { contractLines: true, optionLines: true, changeLines: true })[0]!;
    const loads: ImageResolver = (src) => ({ kind: 'src', src: `data:image/gif;name=${encodeURIComponent(src)};base64,R0lGODlhAQABAAAAACw=` });
    const el = mount(
      <ImageResolverContext.Provider value={loads}>
        <QuestionBlock blockId="b1" indexed={indexed} total={1} onAnswer={() => {}} onImageClick={() => {}} />
      </ImageResolverContext.Provider>,
    );
    // The Shows chip moved to See it…
    expect(el.querySelector('[data-question-shows]')).toBeNull();
    // …and the reason the agent wrote is still on the card.
    expect(el.querySelector('[data-question-shows-why]')?.textContent).toBe('the line that says never');
  });
});

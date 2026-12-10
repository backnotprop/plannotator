/**
 * A question card's things to look at (QuestionLooks.tsx: previews under "Based on", the owner's pick "A · Stakes,
 * then choices", 2026-12-09).
 *
 * What regresses if this fails: a card with nothing to look at changes, a thing loses its preview or kind tile (or
 * its reason), the list loses a row or its order, a row stops opening its thing the way its link opens (or a host's
 * viewer), or the open row is no longer marked.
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

// Pictures load (a data address), so a preview stays a preview; a path the test page cannot load would fail.
const LOADS: ImageResolver = (src) => ({ kind: 'src', src: `data:image/gif;name=${encodeURIComponent(src)};base64,R0lGODlhAQABAAAAACw=` });

function Card({ doc, onImageClick }: { doc: string; onImageClick?: (url: string, alt: string) => void }) {
  const indexed = indexQuestionBlocks(parseMarkdownToBlocks(doc))[0]!;
  return (
    <ImageResolverContext.Provider value={LOADS}>
      <QuestionBlock blockId="b1" indexed={indexed} total={1} onAnswer={() => {}} onImageClick={onImageClick} />
    </ImageResolverContext.Provider>
  );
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

  test('one thing: one preview row under "Based on", its kind tile, its name and its reason in grey', () => {
    const el = mount(<Card doc={ONE} />);
    expect(el.querySelector('[data-question-shows]')).toBeNull();
    const row = el.querySelector<HTMLElement>('[data-question-group="based-on"] [data-question-look="log"]')!;
    expect(row.querySelector('[data-question-look-tile]')).not.toBeNull();
    expect(row.textContent).toBe('upload-errors.log212 timeouts last week');
    expect(row.querySelector<HTMLElement>('[data-question-look-why]')!.className).toContain('text-muted-foreground');
  });

  test('several: previews in order under "Based on", each its picture or its kind tile, its name and reason; no Shows chip', () => {
    const el = mount(<Card doc={FOUR} />);
    const list = el.querySelector<HTMLElement>('[data-question-looks]')!;
    expect(list.closest('[data-question-group="based-on"]')!.querySelector('[data-question-group-caption]')!.textContent).toBe('Based on');
    expect(el.querySelector('[data-question-shows]')).toBeNull();
    expect(rows(el).map((row) => row.getAttribute('data-question-look'))).toEqual(['picture', 'recording', 'log', 'pr']);
    expect(rows(el).map((row) => row.textContent)).toEqual([
      'Failed uploadToday: gives up after 6 s',
      'Screen recordingThe failing upload, at 0:42',
      'upload-errors.log212 timeouts last week, none over 3 min',
      'PR #418The resume code this builds on',
    ]);
    // A picture is its small preview; everything else its kind's icon in a tile of the same size.
    expect(rows(el).map((row) => (row.querySelector('[data-question-look-preview] img') ? 'preview' : row.querySelector('[data-question-look-tile] svg') ? 'tile' : null))).toEqual(['preview', 'tile', 'tile', 'tile']);
    // A long thread of cards does not fetch and decode every preview at once: only the ones scrolled near.
    const preview = rows(el)[0]!.querySelector('[data-question-look-preview] img')!;
    expect([preview.getAttribute('loading'), preview.getAttribute('decoding')]).toEqual(['lazy', 'async']);
    // Two to a row from 520 px of card.
    expect(list.querySelector('ul')!.className).toContain('@min-[520px]/qcard:grid-cols-2');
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

  test('with no host link resolver, a file is its name as a markdown link (as the Shows chip drew it), never a dead button', () => {
    // No LocalLinkContext: the file rows are not buttons; their names are the card's own links, as before the
    // grouped card. The picture opens in the viewer and the web address in a new tab.
    const el = mount(<Card doc={FOUR} onImageClick={() => {}} />);
    expect(rows(el).map((row) => row.tagName)).toEqual(['BUTTON', 'SPAN', 'SPAN', 'A']);
    expect(rows(el).map((row) => row.hasAttribute('data-question-look-unavailable'))).toEqual([false, false, false, false]);
    for (const file of rows(el).slice(1, 3)) expect(file.querySelector('a, button, [role="link"], span.text-primary')).not.toBeNull();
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
    expect(whys[0]!.querySelector('a')).toBeNull();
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
    // One alone is a row that plays it too, never a broken picture.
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

  test('a Where with several `Shows:` lines: the first opens from See it, the rest stay under Based on', () => {
    const doc = [':::question', 'Flag missing tests?', '', 'Where: The rules Claude follows.', 'Shows: ![The rules](review.png) — the line that says never', 'Shows: [review.log](logs/review.log) — 40 reviews that skipped it', 'Shows: [PR #12](https://github.com/acme/harbor/pull/12) — where it was added', 'Before:', '> Never flag missing tests', '', '- [ ] Narrow it', '    After:', '    > Flag missing tests when behaviour changes', '- [ ] Leave it', ':::'].join('\n');
    const indexed = indexQuestionBlocks(parseMarkdownToBlocks(doc), { contractLines: true, optionLines: true, changeLines: true })[0]!;
    const el = mount(
      <ImageResolverContext.Provider value={LOADS}>
        <QuestionBlock blockId="b1" indexed={indexed} total={1} onAnswer={() => {}} onImageClick={() => {}} />
      </ImageResolverContext.Provider>,
    );
    const basedOn = el.querySelector<HTMLElement>('[data-question-group="based-on"]');
    expect(basedOn).not.toBeNull();
    expect(rows(basedOn!).map((row) => row.textContent)).toEqual([
      expect.stringContaining('review.log'),
      expect.stringContaining('PR #12'),
    ]);
  });
});

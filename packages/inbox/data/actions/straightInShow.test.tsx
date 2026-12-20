/**
 * A straight-in arrival does what Show does in the list (straightIn.ts `useStraightInShow`, InboxList's `showNew`):
 * what regresses is the list moving under a reader who has scrolled down when news comes straight in, or news landing
 * in a closed group, out of sight.
 *
 * happy-dom has no layout: a stand-in lays the rows out from their place in the content and the list's scrollTop (the
 * list shows 0 to 600 px from its top, each row is 50 px tall), as holdView.test.tsx does.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useLayoutEffect, useState, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListGroupId, InboxListSection } from '@plannotator/core/inbox-types';
import type { SettingsModel } from '../../api';
import type { GroupState } from '../../listGroups';

const hasDom = typeof document !== 'undefined';
const { setStraightInShower, straightInRead, useStraightInShow } = await import('./straightIn');

const BOX_TOP = 100;
const VIEW = 600;
let body: HTMLElement;
let scrollTop = 0;
/** Each row's top in the list's content. */
let at: Record<string, number> = {};
let root: Root | null = null;
let host: HTMLElement | null = null;

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON() {} }) as DOMRect;
const realRect = hasDom ? HTMLElement.prototype.getBoundingClientRect : undefined;
const realRects = hasDom ? HTMLElement.prototype.getClientRects : undefined;

beforeEach(() => {
  if (!hasDom) return;
  scrollTop = 0;
  body = document.createElement('div');
  Object.defineProperty(body, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => (scrollTop = Math.max(0, value)) });
  document.body.appendChild(body);
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const id = this.getAttribute('data-thread-id');
    return id ? rect(BOX_TOP + at[id]! - scrollTop, 50) : rect(BOX_TOP, VIEW);
  };
  HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
    return (this.isConnected ? [this.getBoundingClientRect()] : []) as unknown as DOMRectList;
  };
});
afterEach(() => {
  if (!hasDom) return;
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  body.remove();
  setStraightInShower(null);
  HTMLElement.prototype.getBoundingClientRect = realRect!;
  HTMLElement.prototype.getClientRects = realRects!;
});

const ON = { reveal: { next: null }, straight_in: { on: true } } as unknown as SettingsModel;
const ids = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const section = (id: string, threads: string[]): InboxListSection => ({ id: id as InboxListGroupId, label: id, threads: threads.map((thread_id) => ({ thread_id, last_at: '2026-12-01T10:00:00.000Z' })) }) as unknown as InboxListSection;
/** Where a row is on screen, from the list's top. */
const onScreen = (id: string) => at[id]! - scrollTop;
/** The first row on screen. */
const firstSeen = () => Object.keys(at).find((id) => onScreen(id) >= 0)!;

/** The rows as the list draws them: each open group's, in order, one after the other; a closed group's are not drawn. */
function Rows({ sections, closed }: { sections: readonly InboxListSection[]; closed: ReadonlySet<string> }) {
  useLayoutEffect(() => {
    at = {};
    const drawn = sections.filter((s) => !closed.has(s.id)).flatMap((s) => s.threads.map((row) => row.thread_id));
    drawn.forEach((id, n) => (at[id] = n * 50));
    body.replaceChildren(
      ...drawn.map((id) => {
        const el = document.createElement('div');
        el.setAttribute('data-thread-id', id);
        return el;
      }),
    );
  });
  return null;
}

let arrive: (next: InboxListSection[]) => void = () => {};

/** InboxList's part (its groups, the hook) under App's (the list read takes the news and sets the rows). */
function List({ first, closedAtStart }: { first: InboxListSection[]; closedAtStart: string[] }) {
  const [sections, setSections] = useState(first);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set(closedAtStart));
  const groups = {
    state: (id: InboxListGroupId) => (closed.has(id) ? { open: false, since: 0 } : { open: true }) as GroupState,
    open: (opened: readonly InboxListGroupId[]) => setClosed((now) => new Set([...now].filter((id) => !opened.includes(id as InboxListGroupId)))),
  };
  useStraightInShow({ current: body } as RefObject<HTMLElement | null>, sections, groups, () => {});
  arrive = (next) =>
    act(() => {
      // App's refreshList: the read is taken (straightInRead), then the rows are set, in one go.
      expect(straightInRead({ adopt: false, slide: false, refresh: undefined }, ON).adopt).toBe(true);
      setSections(next);
    });
  return <Rows sections={sections} closed={closed} />;
}

function draw(first: InboxListSection[], closedAtStart: string[] = []) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<List first={first} closedAtStart={closedAtStart} />));
}

test.skipIf(!hasDom)('a reader scrolled down: news coming straight in above them does not move the rows they are on', () => {
  draw([section('needs_you', ids(40, 'r'))]);
  scrollTop = 700;
  const seen = firstSeen();
  const was = onScreen(seen);
  // Three new threads land at the top of the group, above the view: unheld, the rows on screen would sit 150 px lower.
  arrive([section('needs_you', [...ids(3, 'n'), ...ids(40, 'r')])]);
  expect(onScreen(seen)).toBe(was);
  expect(scrollTop).toBe(850);
});

test.skipIf(!hasDom)('news landing in a closed group opens it, and the reader still does not move', () => {
  draw([section('quiet', ids(2, 'q')), section('needs_you', ids(40, 'r'))], ['quiet']);
  scrollTop = 700;
  const seen = firstSeen();
  const was = onScreen(seen);
  arrive([section('quiet', ['n0', ...ids(2, 'q')]), section('needs_you', ids(40, 'r'))]);
  // Open: its rows are drawn, the new one with them.
  expect(body.querySelector('[data-thread-id="n0"]')).not.toBeNull();
  expect(onScreen(seen)).toBe(was);
  expect(scrollTop).toBe(850);
});

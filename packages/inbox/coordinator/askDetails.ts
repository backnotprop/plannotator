/**
 * The asks' details (docs/agent-guides/inbox-coordinator.md, "Asks"). The record every window reads says only which asks
 * have them, and when they last changed (`details_at`): they may be long, and a coordinator may have a thousand asks.
 * Their text is read here for the rows in view, one request for all of them (`GET /coordinators/:id/asks?keys=`), and
 * again only once it changed, so a tooltip opens with it and a screen reader finds it there. A row that has none of its
 * text yet (a read that failed, a linked computer that was away) asks again under the pointer or focus.
 */
import { useCallback, useEffect, useSyncExternalStore, type RefObject } from 'react';
import type { InboxCoordinatorAsk, InboxCoordinatorAskDetails, InboxCoordinatorAskDetailsWire } from '../../shared/inbox/coordinator-types';
import { goalNoteWords } from '../../shared/inbox/coordinator-goal-links';
import { get } from '../api';
import { inboxUrl } from '../inboxUrl';

/** As the server takes them (shared coordinator-asks.ts `ASK_DETAILS_READ_KEYS`). */
const KEYS_A_READ = 50;

const nameOf = (coordinator: string, key: string) => `${coordinator}/${key}`;
const kept = new Map<string, InboxCoordinatorAskDetails>();
/** Asked for and not answered yet, by the `details_at` it was asked at. */
const asked = new Map<string, string>();
let waiting = new Map<string, Set<string>>();
const listeners = new Set<() => void>();

function want(coordinator: string, key: string, at: string): void {
  const name = nameOf(coordinator, key);
  if (kept.get(name)?.at === at || asked.get(name) === at) return;
  asked.set(name, at);
  if (waiting.size === 0) setTimeout(send, 0);
  const keys = waiting.get(coordinator);
  if (keys) keys.add(key);
  else waiting.set(coordinator, new Set([key]));
}

/** Everything asked for in one go (the rows that came into view together) goes in one request. */
function send(): void {
  const all = waiting;
  waiting = new Map();
  for (const [coordinator, set] of all) {
    const keys = [...set];
    for (let i = 0; i < keys.length; i += KEYS_A_READ) void readDetails(coordinator, keys.slice(i, i + KEYS_A_READ));
  }
}

async function readDetails(coordinator: string, keys: readonly string[]): Promise<void> {
  const at = new Map(keys.map((key) => [key, asked.get(nameOf(coordinator, key))]));
  let details: InboxCoordinatorAskDetailsWire['details'] = {};
  try {
    details = (await get<InboxCoordinatorAskDetailsWire>(inboxUrl(`/coordinators/${coordinator}/asks`, `keys=${keys.join(',')}`))).details;
  } catch {
    // What was read before stands; the next look at the row asks again.
  }
  for (const key of keys) {
    const name = nameOf(coordinator, key);
    // Asked again meanwhile, for a newer text: that read answers for it.
    if (asked.get(name) !== at.get(key)) continue;
    asked.delete(name);
    if (Object.hasOwn(details, key)) kept.set(name, details[key]!);
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/**
 * One observer per scrolling panel, for every row drawn in it: a little before a row comes into view its text is asked
 * for. The panel is the observer's root, since a margin around the window does not reach past a panel that scrolls.
 */
const panels = new Map<Element | null, { observer: IntersectionObserver; rows: Map<Element, () => void> }>();
function watch(el: Element, seen: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {};
  const root = el.closest('.ib-co-scroll');
  let panel = panels.get(root);
  if (!panel) {
    const rows = new Map<Element, () => void>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) rows.get(entry.target)?.();
    }, { root, rootMargin: '400px 0px' });
    panels.set(root, (panel = { observer, rows }));
  }
  const { observer, rows } = panel;
  rows.set(el, seen);
  observer.observe(el);
  return () => {
    rows.delete(el);
    observer.unobserve(el);
    if (rows.size > 0) return;
    observer.disconnect();
    if (panels.get(root)?.observer === observer) panels.delete(root);
  };
}

/** A goal's whole note, for its page: asked for as the page opens and again once it changed. */
export function useGoalNote(coordinator: string, { key, details_at }: InboxCoordinatorAsk): InboxCoordinatorAskDetails | null {
  const note = useSyncExternalStore(subscribe, () => kept.get(nameOf(coordinator, key)) ?? null, () => null);
  useEffect(() => { if (details_at) want(coordinator, key, details_at); }, [coordinator, key, details_at]);
  return details_at ? note : null;
}

/** The ask's details as last read (null: none, or not read yet), without its messages' ids, and `read`, to ask for them now when they are not here. */
export function useAskDetails(coordinator: string, ask: InboxCoordinatorAsk, row: RefObject<HTMLElement | null>): { text: string | null; read: () => void } {
  const { key, details_at } = ask;
  const whole = useSyncExternalStore(subscribe, () => kept.get(nameOf(coordinator, key))?.text ?? null, () => null);
  const text = whole && goalNoteWords(whole);
  const read = useCallback(() => {
    if (details_at) want(coordinator, key, details_at);
  }, [coordinator, key, details_at]);
  // Watched anew when they change: the observer says at once whether the row is in view now.
  useEffect(() => (details_at && row.current ? watch(row.current, read) : undefined), [details_at, read, row]);
  return { text: details_at ? text : null, read };
}

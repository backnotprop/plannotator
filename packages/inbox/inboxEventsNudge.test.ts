/**
 * The page's registry of live stream watches (sharedEvents.ts `nudgeInboxEvents`, `inboxEventsDown`,
 * `inboxEventsHeardSince`), through a window's own stream, on fake timers. What regresses: a subscription that never
 * joins the registry (a pull or the retry loop then reopens nothing); an ended one that stays in it (a nudge reopens a
 * stream the page closed); "Reconnecting…" not said at once when a read fails fast on a silent stream, or said while
 * the stream is heard; a forced reopen (a read landed after an outage) held back by an attempt made during the outage.
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import type { InboxEventFrame } from './api';
import { dispatchInboxFrame } from './api';
import { inboxEventsDown, inboxEventsHeardSince, inboxEventsWatched, nudgeInboxEvents, subscribeOwnInboxEvents } from './sharedEvents';
import { MISSED_BEAT_MS } from './liveStream';

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

function subscribe() {
  const opened: number[] = [];
  const streams: { push: (frame: InboxEventFrame) => void }[] = [];
  const events = { catchUps: 0, live: [] as boolean[] };
  const unsubscribe = subscribeOwnInboxEvents(
    0,
    { onRecord: () => {}, onStatus: () => {}, onCatchUp: () => (events.catchUps += 1), onLive: (live) => events.live.push(live) },
    { id: 'w-nudge', permission: 'granted', origin: 'http://localhost:1' },
    {
      open: (cursor, onFrame) => {
        opened.push(cursor);
        let open = true;
        streams.push({ push: (frame) => open && onFrame(frame) });
        return () => {
          open = false;
        };
      },
      dispatch: dispatchInboxFrame,
      lifecycle: null,
      isVisible: () => true,
    },
  );
  const beat = () => streams.at(-1)!.push({ name: 'heartbeat', data: '{}', id: null });
  return { opened, events, unsubscribe, beat };
}

test('a nudge reaches a live subscription past a missed heartbeat, and no ended one', () => {
  const s = subscribe();
  try {
    expect(inboxEventsWatched()).toBe(true);
    s.beat();
    jest.advanceTimersByTime(MISSED_BEAT_MS - 1000);
    nudgeInboxEvents();
    expect(s.opened).toEqual([0]);
    jest.advanceTimersByTime(1000);
    nudgeInboxEvents();
    expect(s.opened).toEqual([0, 0]);
    expect(s.events.catchUps).toBe(1);
  } finally {
    s.unsubscribe();
  }
  expect(inboxEventsWatched()).toBe(false);
  jest.advanceTimersByTime(60_000);
  const opened = s.opened.length;
  nudgeInboxEvents(true);
  expect(s.opened).toHaveLength(opened);
});

test('a forced nudge reopens at once even right after an attempt; a plain one waits', () => {
  const s = subscribe();
  try {
    jest.advanceTimersByTime(MISSED_BEAT_MS);
    nudgeInboxEvents();
    expect(s.opened).toEqual([0, 0]);
    nudgeInboxEvents();
    expect(s.opened).toEqual([0, 0]);
    nudgeInboxEvents(true);
    expect(s.opened).toEqual([0, 0, 0]);
  } finally {
    s.unsubscribe();
  }
});

test('a read that fails fast on a silent stream says "Reconnecting…" at once; on a heard one it waits; a frame ends it', () => {
  const s = subscribe();
  try {
    s.beat();
    jest.advanceTimersByTime(5000);
    inboxEventsDown();
    expect(s.events.live).toEqual([]);
    expect(inboxEventsHeardSince(Date.now() - 6000)).toBe(true);
    jest.advanceTimersByTime(MISSED_BEAT_MS - 5000);
    expect(inboxEventsHeardSince(Date.now() - 1000)).toBe(false);
    inboxEventsDown();
    expect(s.events.live).toEqual([false]);
    inboxEventsDown();
    expect(s.events.live).toEqual([false]);
    s.beat();
    expect(s.events.live).toEqual([false, true]);
  } finally {
    s.unsubscribe();
  }
});

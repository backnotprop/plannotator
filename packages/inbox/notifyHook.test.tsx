/**
 * useInboxNotifications against a recording Notification constructor and a
 * scripted "tab in front" (approval "inbox-notify-every-thread"): a new
 * thread (its root's first line) notifies in front or away, a question
 * notifies in front unless its thread is open and visible, plain news never
 * does, a later line of a root (an Unarchive of a thread archived before the
 * page loaded) is never a new thread, a burst collapses into one notice and
 * drops a thread the person opened, a notice is silent only when the bell
 * owns its sound, and two tabs raise each item once. The sound hears every
 * new agent message (a plain reply included, which still raises no notice),
 * never the person's own, a later line, a routine change line or a snoozed
 * thread's. A launched session's
 * failed turn (its note, `turn_error`) notifies once per note for Claude
 * Code, Codex and Pi, as "<project>: <agent> couldn't answer", under the
 * same rules as a question: not while its thread is open and visible, not
 * while it is snoozed, not with notifications off, and never again for a
 * later line of the same note (an Inbox restart writes no new one).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxDecision, InboxListRow, InboxMessage, InboxQuestion, InboxSectionId } from '@plannotator/core/inbox-types';
import type { InboxEvent, ListModel } from './api';
import type { InboxNotifications } from './notify';
import { DECISION_NOTIFICATION_TAG, FROZEN_NOTICE_MS, NOTICE_CLAIMS_KEY, TEST_NOTIFICATION_TAG } from './notify';
import { decideRing, QUIET_GATE, type RingGate } from './soundRing';

const hasDom = typeof document !== 'undefined';
const { useInboxNotifications } = (hasDom ? await import('./notify') : {}) as typeof import('./notify');

interface Raised {
  title: string;
  body: string;
  tag: string;
  silent: boolean;
}

let raised: Raised[] = [];
/** The notices raised, as the browser would hold them: a test clicks one with `onclick`. */
let notices: { onclick: (() => void) | null; closed: boolean }[] = [];
let front = { visible: true, focused: true };
const saved: { notification?: unknown; hasFocus?: () => boolean; visibility?: PropertyDescriptor } = {};

function installStubs() {
  raised = [];
  notices = [];
  class RecordingNotification {
    static permission: NotificationPermission = 'granted';
    static requestPermission = async () => 'granted' as NotificationPermission;
    onclick: (() => void) | null = null;
    constructor(title: string, options: NotificationOptions = {}) {
      raised.push({ title, body: options.body ?? '', tag: options.tag ?? '', silent: options.silent === true });
      notices.push(this);
    }
    closed = false;
    close() { this.closed = true; }
  }
  saved.notification = (window as unknown as { Notification?: unknown }).Notification;
  (window as unknown as { Notification: unknown }).Notification = RecordingNotification;
  (globalThis as unknown as { Notification: unknown }).Notification = RecordingNotification;
  saved.hasFocus = document.hasFocus;
  saved.visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (front.visible ? 'visible' : 'hidden') });
  document.hasFocus = () => front.focused;
}

function restoreStubs() {
  // Put back "none" as none: a property set to undefined reads as support (see tour.test.tsx).
  if (saved.notification === undefined) {
    delete (window as unknown as { Notification?: unknown }).Notification;
    delete (globalThis as unknown as { Notification?: unknown }).Notification;
  } else {
    (window as unknown as { Notification: unknown }).Notification = saved.notification;
    (globalThis as unknown as { Notification: unknown }).Notification = saved.notification;
  }
  document.hasFocus = saved.hasFocus!;
  if (saved.visibility) Object.defineProperty(document, 'visibilityState', saved.visibility);
  else delete (document as unknown as Record<string, unknown>).visibilityState;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
/** One hook per tab: tabs[0] is this tab; a second Probe stands for another tab (same storage). */
const tabs: InboxNotifications[] = [];
let onScreen: string | null = null;
/** What the sound heard, one entry per list read with agent news: whether a question was among it. */
let heard: boolean[] = [];
/** The bell on and armed: the probe's sound decides with the real rules (soundRing.ts) on `clock`. */
let bell = false;
/** Its choice is "for every agent message" (else "when an agent asks you"). */
let bellEvery = false;
let clock = 0;
let ringGate: RingGate = QUIET_GATE;
/** How many times the probe's bell rang. */
let bellRings = 0;
/** The tab had its first click (the browser lets the bell play). */
let armed = true;
let otherTabInFront = false;
/** Settings → General's notifications switch. */
let enabled = true;
/** The page has read its settings. */
let settingsRead = true;
/** What a click on a notice does to the route. */
let onOpenThread: (threadId: string) => void = () => {};
let onOpenList: () => void = () => {};
let failedTurns = 0;

function Probe({ index }: { index: number }) {
  tabs[index] = useInboxNotifications({
    settings: settingsRead ? { enabled, dismissed: false, allowed_origin: null } : null,
    onSettings: () => {},
    openThread: (threadId) => onOpenThread(threadId),
    openList: () => onOpenList(),
    onAgentNews: (news) => {
      heard.push(news.asks);
      const inFront = front.visible && front.focused;
      const decided = decideRing(ringGate, { now: clock, enabled: bell, armed, inFront, otherTabInFront, when: bellEvery ? 'messages' : 'asks', ...news });
      ringGate = decided.gate;
      if (decided.ring) bellRings++;
      return decided.rangFor;
    },
    otherTabInFront: () => otherTabInFront,
    threadOnScreen: (threadId) => threadId === onScreen,
    onFailedTurn: () => failedTurns++,
  });
  return null;
}

const claude: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
let seq = 0;

/** A message line; a root's is its first line unless `first: false` (a rewrite: a look, an archive, an Unarchive). */
function message(id: string, threadId: string, over: Partial<InboxMessage> = {}, first = true): InboxEvent {
  return {
    seq: ++seq,
    kind: 'message',
    id,
    first,
    message: {
      id,
      project_id: 'prj_1',
      thread_id: threadId,
      reply_to: id === threadId ? null : threadId,
      author: claude,
      subject: id === threadId ? `Subject ${threadId}` : null,
      body: 'Body',
      created_at: '2026-10-15T10:00:00.000Z',
      resolved_at: null,
      idempotency_key: null,
      ...over,
    } as InboxMessage,
  };
}

function question(messageId: string, key: string): InboxEvent {
  return {
    seq: ++seq,
    kind: 'question',
    id: `${messageId}/${key}`,
    question: { message_id: messageId, key, state: 'open', revision: 0 } as unknown as InboxQuestion,
  };
}

function list(threads: { id: string; section: InboxSectionId; project?: string; unseen?: number }[]): ListModel {
  const rows = threads.map(
    (t) =>
      ({
        thread_id: t.id,
        project: { id: 'prj_1', name: t.project ?? 'billing-svc' },
        subject: `Subject ${t.id}`,
        section: t.section,
        unseen: t.unseen ?? 1,
      }) as unknown as InboxListRow,
  );
  return { sections: [{ id: 'new', label: 'New', threads: rows }] } as unknown as ListModel;
}

/** One event-stream batch, then the list read that follows it, in every tab given (this one by default). */
async function batch(events: InboxEvent[], after: ListModel, which: InboxNotifications[] = [tabs[0]!]) {
  await act(async () => {
    for (const tab of which) {
      for (const event of events) tab.observe(event);
      tab.flush(after);
    }
    // The claim (claimNotices) settles on a microtask.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function away() {
  front = { visible: false, focused: false };
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

function back() {
  front = { visible: true, focused: true };
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
}

function mountTabs(count: number) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <>
        {Array.from({ length: count }, (_, index) => (
          <Probe key={index} index={index} />
        ))}
      </>,
    );
  });
}

describe.if(hasDom)('useInboxNotifications', () => {
  beforeEach(async () => {
    front = { visible: true, focused: true };
    onScreen = null;
    heard = [];
    bell = false;
    bellEvery = false;
    clock = 0;
    ringGate = QUIET_GATE;
    bellRings = 0;
    armed = true;
    otherTabInFront = false;
    enabled = true;
    settingsRead = true;
    onOpenThread = () => {};
    onOpenList = () => {};
    failedTurns = 0;
    tabs.length = 0;
    window.localStorage.clear();
    installStubs();
    mountTabs(1);
    // The page's first list read: these threads were already here.
    await batch([], list([{ id: 'old', section: 'waiting' }]));
  });
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    restoreStubs();
    window.localStorage.clear();
  });

  const decision = (id: string, thread: string, machine?: string) =>
    ({ id, thread: { id: thread }, machine } as InboxDecision);
  async function updateQueue(items: InboxDecision[]) {
    await act(async () => {
      for (const tab of tabs) tab.queueChanged({ count: items.length, items });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  test('a linked approval notice shows the summary of the card it opens', async () => {
    away();
    const older = { ...decision('m1/q1', 'other'), command_preview: 'echo unrelated' };
    const fresh = { ...decision('m4/q1', 'checkout', 'Laptop'), command_preview: 'echo check · +1 line · Pushes changes' };
    const third = decision('m2/q1', 'third');
    await updateQueue([older, third]);
    await updateQueue([older, fresh, third]);
    expect(raised[0]!.body).toBe(fresh.command_preview);
    await updateQueue([older, fresh]);
    expect(raised[1]!.body).toBe(fresh.command_preview);
    await updateQueue([older]);
    expect(raised[2]!.body).not.toContain('echo');
  });

  test('outside the queue a permission notice reads the request, with the first command line instead of a stale subject', async () => {
    away();
    const body = ['```', 'echo inside-the-script', 'git push origin main', '```', '', 'Purpose: Publish the build', '', ':::question', 'Codex wants to run a command', '', '- [ ] Allow once', '- [ ] Deny', ':::'].join('\n');
    await batch([message('m1', 'old', { body, author: { ...claude, session: 'perm:ses_a' } }), question('m1', 'q1')], list([{ id: 'old', section: 'waiting' }]));
    expect(raised[0]!.body).toStartWith('echo inside-the-script · +1 line');
    expect(raised[0]!.body).toMatch(/push/i);
    expect(raised[0]!.body).not.toContain('Publish the build');
  });

  test('a permission notice never shows a credential from the command', async () => {
    away();
    const body = ['```', 'GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789 gh api /user', '```', '', ':::question', 'Codex wants to run a command', '', '- [ ] Allow once', '- [ ] Deny', ':::'].join('\n');
    await batch([message('m1', 'old', { body, author: { ...claude, session: 'perm:ses_a' } }), question('m1', 'q1')], list([{ id: 'old', section: 'waiting' }]));
    expect(raised[0]!.body).toStartWith('[hidden]');
    expect(raised[0]!.body).not.toContain('ghp_');
  });

  test('only passed-up worker questions alert, alongside linked decisions, from one updating queue', async () => {
    away();
    const existing = decision('m1/q1', 'old');
    const worker = decision('m2/q1', 'worker');
    const far = decision('m3/q1', 'payments', 'Studio');
    await updateQueue([existing]);
    await batch([message('m2', 'worker'), question('m2', 'q1')], list([{ id: 'worker', section: 'waiting' }]));
    expect(raised).toHaveLength(0);
    expect(heard).toEqual([]);
    // Later passed up, with no new question record.
    await updateQueue([worker, existing]);
    expect(raised).toHaveLength(1);
    expect(raised[0]!.title).toMatch(/^2 /);
    expect(raised[0]!.silent).toBe(false);
    // A far decision arrives, one answered elsewhere leaves. A reorder changes no count.
    await updateQueue([far, worker, existing]);
    await updateQueue([worker, far, existing]);
    const opened: string[] = [];
    onOpenThread = id => opened.push(id);
    await updateQueue([existing, far]);
    expect(raised.map(n => n.tag)).toEqual(Array(3).fill(DECISION_NOTIFICATION_TAG));
    expect(raised.slice(1).every(n => n.silent)).toBe(true);
    expect(raised[1]!.title).toMatch(/^3 /);
    expect(raised[2]!.title).toMatch(/^2 /);
    act(() => notices.at(-1)!.onclick!());
    expect(opened).toEqual(['payments']);
    expect(notices.at(-1)!.closed).toBe(true);
    await updateQueue([existing]);
    expect(raised).toHaveLength(3);
  });

  test('two tabs, thirty questions on one thread, one alert, closed when answered', async () => {
    act(() => root?.unmount());
    host?.remove();
    tabs.length = 0;
    mountTabs(2);
    away();
    bell = true;
    await updateQueue([]);
    await updateQueue(Array.from({ length: 30 }, (_, i) => decision('m3/q' + i, 'checkout', 'Laptop')));
    expect(raised).toHaveLength(1);
    expect(raised[0]!.title).toMatch(/^30 /);
    expect(raised[0]!.silent).toBe(true);
    expect(bellRings).toBe(1);
    await updateQueue([]);
    expect(notices[0]!.closed).toBe(true);
  });

  test('an open thread and notifications turned off suppress queue alerts, a same-count replacement still alerts', async () => {
    await updateQueue([]);
    onScreen = 'old';
    await updateQueue([decision('m1/q', 'old')]);
    expect(raised).toHaveLength(0);
    await updateQueue([decision('m2/q', 'elsewhere')]);
    expect(raised).toHaveLength(1);
    enabled = false;
    act(() => root!.render(<Probe index={0} />));
    expect(notices[0]!.closed).toBe(true);
    await updateQueue([decision('m3/q', 'worker')]);
    expect(raised).toHaveLength(1);
    expect(window.localStorage.getItem(NOTICE_CLAIMS_KEY)).not.toContain('m3/q');
  });

  test('coming back to the tab closes the queue notice, and an answer after raises no new one', async () => {
    away();
    await updateQueue([]);
    await updateQueue([decision('m1/q', 'checkout'), decision('m2/q', 'payments')]);
    expect(raised).toHaveLength(1);
    back();
    expect(notices[0]!.closed).toBe(true);
    await updateQueue([decision('m2/q', 'payments')]);
    expect(raised).toHaveLength(1);
  });

  test('an answer with the tab in front closes the approval notice instead of raising a smaller count', async () => {
    await updateQueue([]);
    onScreen = 'old';
    const open = decision('m1/q', 'old');
    const approval = { ...decision('m2/q', 'checkout'), command_preview: 'git push origin main' };
    await updateQueue([open]);
    await updateQueue([open, approval]);
    expect(raised).toHaveLength(1);
    expect(raised[0]!.body).toBe(approval.command_preview);
    await updateQueue([open]);
    expect(raised).toHaveLength(1);
    expect(notices[0]!.closed).toBe(true);
  });

  test('another Inbox tab in front closes this tab\'s queue notice when an answer lowers the count', async () => {
    away();
    await updateQueue([]);
    await updateQueue([decision('m1/q', 'checkout'), decision('m2/q', 'payments')]);
    expect(raised).toHaveLength(1);
    otherTabInFront = true;
    await updateQueue([decision('m2/q', 'payments')]);
    expect(raised).toHaveLength(1);
    expect(notices[0]!.closed).toBe(true);
  });

  test('a new question while another Inbox tab is in front never closes the notice: that tab raises its own on the same tag', async () => {
    away();
    await updateQueue([]);
    await updateQueue([decision('m1/q', 'checkout')]);
    expect(raised).toHaveLength(1);
    otherTabInFront = true;
    await updateQueue([decision('m1/q', 'checkout'), decision('m2/q', 'payments')]);
    expect(notices[0]!.closed).toBe(false);
  });

  test('an answer in front closes the notice while two still wait; the next question away calls the person back with all of them', async () => {
    await updateQueue([]);
    const waiting = [decision('m1/q', 'checkout'), decision('m2/q', 'payments'), decision('m3/q', 'search')];
    await updateQueue(waiting);
    expect(raised).toHaveLength(1);
    await updateQueue(waiting.slice(1));
    expect(notices[0]!.closed).toBe(true);
    expect(raised).toHaveLength(1);
    away();
    await updateQueue([...waiting.slice(1), decision('m4/q', 'billing')]);
    expect(raised).toHaveLength(2);
    expect(raised[1]!.title).toMatch(/^3 /);
  });

  test('a new thread that asks nothing notifies with the tab in front, and the sound hears it as news that asks nothing', async () => {
    await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
    expect(raised).toHaveLength(1);
    expect(raised[0]!.title.startsWith('billing-svc: Claude Code')).toBe(true);
    expect(raised[0]!.body).toBe('Subject t1');
    expect(heard).toEqual([false]);
  });

  // What regresses: a message that came before the settings were read was dropped, with no notice and no sound.
  test('what arrives before the settings are read notifies and rings once they are, and only once', async () => {
    const remount = async (on: boolean) => {
      act(() => root!.unmount());
      host!.remove();
      settingsRead = false;
      enabled = on;
      heard = [];
      raised = [];
      mountTabs(1);
      await batch([], list([{ id: 'old', section: 'waiting' }]));
      await batch([message('early', 'early'), question('early', 'q-1')], list([{ id: 'early', section: 'waiting' }, { id: 'old', section: 'waiting' }]));
      await batch([], list([{ id: 'early', section: 'waiting' }, { id: 'old', section: 'waiting' }]));
      expect(raised).toHaveLength(0);
      expect(heard).toEqual([]);
      settingsRead = true;
      await act(async () => {
        root!.render(<Probe key={0} index={0} />);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    await remount(true);
    expect(raised).toHaveLength(1);
    expect(heard).toEqual([true]);
    await batch([], list([{ id: 'early', section: 'waiting' }, { id: 'old', section: 'waiting' }]));
    expect(raised).toHaveLength(1);
    // Turned off in Settings: the sound still hears it, and no notice is raised.
    await remount(false);
    expect(raised).toHaveLength(0);
    expect(heard).toEqual([true]);
  });

  test('a new thread that a list read brings before its event still notifies, once', async () => {
    const both = list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]);
    await batch([], both);
    expect(raised).toHaveLength(0);
    await batch([message('t1', 't1')], both);
    await batch([message('t1', 't1')], both);
    expect(raised).toHaveLength(1);
    // The threads the page opened with never do.
    await batch([message('old', 'old')], both);
    expect(raised).toHaveLength(1);
  });

  /** The page is loaded again, or another tab opens: a new hook, whose first list is `first`. */
  async function reopen(count: number, first: ListModel) {
    act(() => root?.unmount());
    host?.remove();
    tabs.length = 0;
    mountTabs(count);
    await batch([], first, tabs);
  }
  /** Every claim was made `ms` ago. */
  const claimsAged = (ms: number) => {
    const claims = JSON.parse(localStorage.getItem(NOTICE_CLAIMS_KEY) ?? '{}') as Record<string, number>;
    localStorage.setItem(NOTICE_CLAIMS_KEY, JSON.stringify(Object.fromEntries(Object.entries(claims).map(([key, at]) => [key, at - ms]))));
  };
  const HOURS = 60 * 60_000;

  test('a page that reloads announces none of the threads it opens with, even with every claim forgotten', async () => {
    const both = list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]);
    await batch([message('t1', 't1')], both);
    expect(raised).toHaveLength(1);
    localStorage.removeItem(NOTICE_CLAIMS_KEY);
    await reopen(1, both);
    await batch([message('old', 'old'), message('t1', 't1')], both);
    expect(raised).toHaveLength(1);
  });

  test('a second tab that slept for hours does not announce what the first one did', async () => {
    await reopen(2, list([]));
    const after = list([{ id: 't1', section: 'new' }]);
    await batch([message('t1', 't1')], after, [tabs[0]!]);
    expect(raised).toHaveLength(1);
    claimsAged(5 * HOURS);
    // Its catch-up: the list, then the events it missed.
    await batch([], after, [tabs[1]!]);
    await batch([message('t1', 't1')], after, [tabs[1]!]);
    expect(raised).toHaveLength(1);
  });

  test('a reconnect after sleep announces only what is new and unread: not what it told before, nor what was read elsewhere', async () => {
    await batch([message('t1', 't1')], list([{ id: 't1', section: 'new' }]));
    expect(raised).toHaveLength(1);
    claimsAged(5 * HOURS);
    const after = list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }, { id: 'read', section: 'quiet', unseen: 0 }]);
    await batch([], after);
    await batch([message('old', 'old'), message('t1', 't1'), message('read', 'read')], after);
    expect(raised).toHaveLength(1);
    await batch([message('t2', 't2')], list([{ id: 't2', section: 'new' }]));
    expect(raised).toHaveLength(2);
  });

  test('an Unarchive of a thread archived before the page loaded is not a new thread', async () => {
    // Unknown to the page (the window's list leaves archived threads out), created before load, open again, never looked at.
    const unarchived = message('arch', 'arch', { created_at: '2026-10-01T09:00:00.000Z', resolved_at: null }, false);
    await batch([unarchived], list([{ id: 'old', section: 'waiting' }, { id: 'arch', section: 'quiet' }]));
    expect(raised).toHaveLength(0);
  });

  test('a question in the thread open and visible raises nothing in front; away, or in another thread, it does', async () => {
    onScreen = 'old';
    await batch([message('m1', 'old'), question('m1', 'q-1')], list([{ id: 'old', section: 'waiting' }]));
    expect(raised).toHaveLength(0);
    // The sound still hears it (it decides for itself, and rings only with no Inbox tab in front).
    expect(heard).toEqual([true]);

    away();
    await batch([message('m2', 'old'), question('m2', 'q-2')], list([{ id: 'old', section: 'waiting' }]));
    expect(raised).toHaveLength(1);
    back();

    onScreen = 'elsewhere';
    await batch([message('m3', 'old'), question('m3', 'q-3')], list([{ id: 'old', section: 'waiting' }]));
    expect(raised).toHaveLength(2);
    expect(raised.every((r) => r.body === 'Subject old')).toBe(true);
  });

  test('plain news in a known thread never notifies, in front or away', async () => {
    await batch([message('m1', 'old')], list([{ id: 'old', section: 'new' }]));
    away();
    await batch([message('m2', 'old')], list([{ id: 'old', section: 'new' }]));
    expect(raised).toHaveLength(0);
  });

  test("the sound hears each new agent message once, a plain reply included; never the person's own, a later line, a routine change line or a snoozed thread's", async () => {
    away();
    const known = list([{ id: 'old', section: 'new' }]);
    // A plain reply: news that asks nothing (the sound rings for it under "for every agent message").
    await batch([message('m1', 'old')], known);
    // The same line again (a catch-up) and a later line of it (a look): not news.
    await batch([message('m1', 'old'), message('m1', 'old', {}, false)], known);
    // The person's own reply, from this window or another device.
    await batch([message('p1', 'old', { author: { kind: 'person' } })], known);
    // An agent's routine change line: a note of what it did, not words to the person.
    await batch([message('r1', 'old', { scheduled_change: { scheduled_id: 'sch_1', name: 'Nightly', op: 'paused' } as unknown as InboxMessage['scheduled_change'] })], known);
    // The Inbox's own launch note (a dialog answered Cancel, a session file gone): not the agent's words.
    await batch([message('l1', 'old', { launch_note: true, body: 'Codex was told No.' })], known);
    // A reply in a snoozed thread: nothing an agent writes rings it.
    await batch([message('m2', 'old')], { ...list([]), snoozed: [{ thread_id: 'old' } as unknown as InboxListRow] } as ListModel);
    expect(heard).toEqual([false]);
    // Still no notice for plain news.
    expect(raised).toHaveLength(0);
    // Five agents writing at once: one list read, one piece of news (the sound's burst makes it one ring).
    await batch(['a1', 'a2', 'a3', 'a4', 'a5'].map((id) => message(id, 'old', { author: { ...claude, session: `ses_${id}` } })), known);
    expect(heard).toEqual([false, false]);
  });

  test('a later line of a root the page already listed (a look) is never a new thread', async () => {
    await batch([message('old', 'old', {}, false)], list([{ id: 'old', section: 'quiet' }]));
    expect(raised).toHaveLength(0);
  });

  test('a burst collapses into one notice on the one tag; one with a thread that asks nothing is not counted as waiting', async () => {
    away();
    await batch([message('t1', 't1'), question('t1', 'q-1')], list([{ id: 't1', section: 'waiting' }]));
    await batch([message('t2', 't2'), question('t2', 'q-2')], list([{ id: 't1', section: 'waiting' }, { id: 't2', section: 'waiting', project: 'docs-site' }]));
    expect(raised.map((r) => r.tag)).toEqual([raised[0]!.tag, raised[0]!.tag]);
    const waitingBurst = raised.at(-1)!;
    expect(waitingBurst.title.startsWith('2 ')).toBe(true);
    expect(waitingBurst.body).toBe('billing-svc, docs-site');
    await batch(
      [message('t3', 't3')],
      list([
        { id: 't1', section: 'waiting' },
        { id: 't2', section: 'waiting', project: 'docs-site' },
        { id: 't3', section: 'new' },
      ]),
    );
    const mixed = raised.at(-1)!;
    expect(mixed.title.startsWith('3 ')).toBe(true);
    expect(mixed.title.replace('3', '2')).not.toBe(waitingBurst.title);
  });

  test('a notice raised in front does not join the next away burst', async () => {
    await batch([message('t1', 't1')], list([{ id: 't1', section: 'new' }]));
    away();
    await batch([message('t2', 't2'), question('t2', 'q-1')], list([{ id: 't1', section: 'new' }, { id: 't2', section: 'waiting' }]));
    expect(raised).toHaveLength(2);
    // One thread in this burst: its own banner, not "2 … in billing-svc".
    expect(raised[1]!.body).toBe('Subject t2');
  });

  test('in front, a thread the person opened leaves the burst', async () => {
    await batch([message('t1', 't1')], list([{ id: 't1', section: 'new' }]));
    // The person opens t1; the next new thread is a notice of its own, not "2 new".
    onScreen = 't1';
    await batch([message('t2', 't2')], list([{ id: 't1', section: 'new' }, { id: 't2', section: 'new' }]));
    expect(raised).toHaveLength(2);
    expect(raised[1]!.body).toBe('Subject t2');
  });

  test('silent only when the bell really rang for that news: this tab away, the bell on, and it rang', async () => {
    bell = true;
    // In front: the bell never rings here, so the notice keeps the system's sound.
    await batch([message('m1', 'old'), question('m1', 'q-1')], list([{ id: 'old', section: 'waiting' }]));
    away();
    // Away, a new thread that asks nothing: the bell rings for it under either choice.
    await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
    // Away, a question: the bell's.
    await batch([message('t2', 't2'), question('t2', 'q-2')], list([{ id: 't2', section: 'waiting' }]));
    // The bell off (or not armed): the system's sound again.
    bell = false;
    await batch([message('t3', 't3'), question('t3', 'q-3')], list([{ id: 't3', section: 'waiting' }]));
    // "For every agent message": the bell rings for a new thread that asks nothing too, so its notice is silent.
    bell = true;
    bellEvery = true;
    clock += 60_000;
    back();
    away();
    await batch([message('t4', 't4')], list([{ id: 't4', section: 'new' }]));
    expect(raised.map((r) => r.silent)).toEqual([false, true, true, false, true]);
  });

  test('three agents ask seconds apart (three list reads): one ring, and every notice of that burst is silent (one sound, as before)', async () => {
    bell = true;
    away();
    const rows: { id: string; section: InboxSectionId }[] = [];
    for (const [i, at] of [0, 4_000, 8_000].entries()) {
      clock = at;
      rows.push({ id: `q${i}`, section: 'waiting' });
      await batch([message(`q${i}`, `q${i}`, { author: { ...claude, session: `ses_q${i}` } }), question(`q${i}`, `q-${i}`)], list(rows));
    }
    expect(bellRings).toBe(1);
    expect(raised.length).toBeGreaterThanOrEqual(2);
    expect(raised.every((r) => r.silent)).toBe(true);
  });

  test('"every agent message": three new threads seconds apart, one ring, every notice silent', async () => {
    bell = true;
    bellEvery = true;
    away();
    const rows: { id: string; section: InboxSectionId }[] = [];
    for (const [i, at] of [0, 4_000, 8_000].entries()) {
      clock = at;
      rows.push({ id: `n${i}`, section: 'new' });
      await batch([message(`n${i}`, `n${i}`, { author: { ...claude, session: `ses_n${i}` } })], list(rows));
    }
    expect(bellRings).toBe(1);
    expect(raised.length).toBeGreaterThanOrEqual(2);
    expect(raised.every((r) => r.silent)).toBe(true);
  });

  test('a burst the bell never rang in (no click in the tab yet) keeps the system\'s sound on every notice', async () => {
    bell = true;
    bellEvery = true;
    armed = false;
    away();
    await batch([message('u1', 'u1'), question('u1', 'q-u1')], list([{ id: 'u1', section: 'waiting' }]));
    clock = 4_000;
    armed = true;
    await batch([message('u2', 'u2')], list([{ id: 'u1', section: 'waiting' }, { id: 'u2', section: 'new' }]));
    expect(bellRings).toBe(0);
    expect(raised.length).toBeGreaterThanOrEqual(1);
    expect(raised.some((r) => r.silent)).toBe(false);
  });

  for (const notificationsOn of [true, false]) {
    test(`agent chatter never swallows a question (notifications ${notificationsOn ? 'on' : 'off'}): A replies at 0 s and 20 s, B asks at 40 s and the bell rings`, async () => {
      bell = true;
      bellEvery = true;
      if (!notificationsOn) {
        enabled = false;
        act(() => root!.render(<Probe index={0} />));
      }
      away();
      const known = list([{ id: 'old', section: 'new' }]);
      await batch([message('a1', 'old')], known);
      clock = 20_000;
      await batch([message('a2', 'old')], known);
      expect(bellRings).toBe(1);
      clock = 40_000;
      await batch([message('b1', 'b1', { author: { ...claude, session: 'ses_b' } }), question('b1', 'q-1')], list([{ id: 'old', section: 'new' }, { id: 'b1', section: 'waiting' }]));
      expect(bellRings).toBe(2);
      // Its notice is the bell's (silent: one sound), or there is none with notifications off.
      expect(raised.map((r) => r.silent)).toEqual(notificationsOn ? [true] : []);
    });
  }

  test('two tabs raise each item once; a tab away defers to another tab in front', async () => {
    act(() => root?.unmount());
    host?.remove();
    tabs.length = 0;
    mountTabs(2);
    await batch([], list([]), tabs);
    away();
    await batch([message('t1', 't1'), question('t1', 'q-1')], list([{ id: 't1', section: 'waiting' }]), tabs);
    expect(raised).toHaveLength(1);
    await batch([message('t2', 't2')], list([{ id: 't1', section: 'waiting' }, { id: 't2', section: 'new' }]), [tabs[1]!, tabs[0]!]);
    expect(raised).toHaveLength(2);

    // Another Inbox tab is in front: this one, away, leaves it to that tab.
    otherTabInFront = true;
    await batch([message('t3', 't3')], list([{ id: 't3', section: 'new' }]), [tabs[0]!]);
    expect(raised).toHaveLength(2);
  });

  test('a tab that may not notify claims nothing, so it never swallows an item a tab that may would show', async () => {
    const Recording = (window as unknown as { Notification: { permission: NotificationPermission } }).Notification;
    Recording.permission = 'default';
    away();
    await batch([message('t1', 't1'), question('t1', 'q-1')], list([{ id: 't1', section: 'waiting' }]));
    expect(raised).toEqual([]);
    expect(window.localStorage.getItem(NOTICE_CLAIMS_KEY)).toBeNull();
    Recording.permission = 'denied';
    await batch([message('t2', 't2'), question('t2', 'q-2')], list([{ id: 't2', section: 'waiting' }]));
    expect(window.localStorage.getItem(NOTICE_CLAIMS_KEY)).toBeNull();
    // The same item, in a tab allowed to notify: it raises it.
    Recording.permission = 'granted';
    act(() => window.dispatchEvent(new Event('focus')));
    away();
    await batch([message('t3', 't3'), question('t3', 'q-3')], list([{ id: 't3', section: 'waiting' }]));
    expect(raised).toHaveLength(1);
    expect(window.localStorage.getItem(NOTICE_CLAIMS_KEY)).toContain('q-3');
  });

  test('the permission is read again when the tab comes back (a change made in site settings)', () => {
    const Recording = (window as unknown as { Notification: { permission: NotificationPermission } }).Notification;
    expect(tabs[0]!.permission).toBe('granted');
    Recording.permission = 'denied';
    back();
    expect(tabs[0]!.permission).toBe('denied');
    Recording.permission = 'granted';
  });

  test('the ask stays on every load until resolved: a list with threads is enough, no new question needed', async () => {
    const Recording = (window as unknown as { Notification: { permission: NotificationPermission } }).Notification;
    Recording.permission = 'default';
    act(() => root?.unmount());
    host?.remove();
    tabs.length = 0;
    mountTabs(1);
    expect(tabs[0]!.ask).toBeNull();
    await batch([], list([]));
    expect(tabs[0]!.ask).toBeNull();
    await batch([], list([{ id: 'old', section: 'quiet' }]));
    expect(tabs[0]!.ask).toBe('ask');
    Recording.permission = 'granted';
    back();
    expect(tabs[0]!.ask).toBeNull();
  });

  test('Send a test notification: raised on its own tag when allowed, refused when not', async () => {
    let result: string | undefined;
    await act(async () => {
      result = await tabs[0]!.sendTest();
    });
    expect(result).toBe('sent');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.tag).toBe(TEST_NOTIFICATION_TAG);
    expect(raised[0]!.title).toContain('test notification');
    const Recording = (window as unknown as { Notification: { permission: NotificationPermission } }).Notification;
    Recording.permission = 'default';
    await act(async () => {
      result = await tabs[0]!.sendTest();
    });
    expect(result).toBe('not-allowed');
    expect(raised).toHaveLength(1);
    Recording.permission = 'granted';
  });

  test('a tab the browser froze for a minute or more, or discarded, says so once', () => {
    expect(tabs[0]!.slept).toBeNull();
    const realNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      act(() => document.dispatchEvent(new Event('freeze')));
      now += 10_000;
      act(() => document.dispatchEvent(new Event('resume')));
      expect(tabs[0]!.slept).toBeNull();
      act(() => document.dispatchEvent(new Event('freeze')));
      now += FROZEN_NOTICE_MS + 1;
      act(() => document.dispatchEvent(new Event('resume')));
      expect(tabs[0]!.slept).toBe('frozen');
      act(() => tabs[0]!.dismissSlept());
      expect(tabs[0]!.slept).toBeNull();
    } finally {
      Date.now = realNow;
    }
    // A reload after Memory Saver discarded the tab.
    act(() => root?.unmount());
    host?.remove();
    tabs.length = 0;
    Object.defineProperty(document, 'wasDiscarded', { configurable: true, value: true });
    try {
      mountTabs(1);
      expect(tabs[0]!.slept).toBe('discarded');
    } finally {
      delete (document as unknown as Record<string, unknown>).wasDiscarded;
    }
  });

  test('every (re)connect of the event stream reports the permission as it is now, not as the stream URL says', async () => {
    const posted: { window: string; permission: string }[] = [];
    const realFetch = globalThis.fetch;
    const RealEventSource = (globalThis as Record<string, unknown>).EventSource;
    const sources: { url: string; listeners: Map<string, (event: Event) => void> }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/inbox/window') posted.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ notify_reach: { enabled: true, windows: 1, allowed: 1, allowed_origins: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    (globalThis as Record<string, unknown>).EventSource = class {
      listeners = new Map<string, (event: Event) => void>();
      constructor(public url: string) {
        sources.push(this);
      }
      addEventListener(name: string, listener: (event: Event) => void) {
        this.listeners.set(name, listener);
      }
      close() {}
    };
    const Recording = (window as unknown as { Notification: { permission: NotificationPermission } }).Notification;
    try {
      const { subscribeInboxEvents } = await import('./api');
      // Opened while the browser had not been asked.
      Recording.permission = 'default';
      back();
      const stop = subscribeInboxEvents(0, { onRecord: () => {}, onStatus: () => {}, onConnect: tabs[0]!.reportWindow }, tabs[0]!.windowReport());
      expect(sources[0]!.url).toContain('permission=default');
      // Allowed since; then the stream drops and reconnects (past the grace, or the Inbox restarted).
      Recording.permission = 'granted';
      back();
      posted.length = 0;
      await act(async () => {
        sources[0]!.listeners.get('hello')!(new Event('hello'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(posted.map((p) => p.permission)).toEqual(['granted']);
      expect(posted[0]!.window).toBe(tabs[0]!.windowReport().id);
      stop();
    } finally {
      globalThis.fetch = realFetch;
      (globalThis as Record<string, unknown>).EventSource = RealEventSource;
      Recording.permission = 'granted';
    }
  });

  /** Run a click with the address starting at `start`: every hash it passes through, and the one it ends on. */
  async function addressesDuring(start: string, click: () => void): Promise<{ steps: string[]; end: string }> {
    const real = window.history.replaceState;
    window.history.replaceState(null, '', start || window.location.pathname);
    const steps: string[] = [];
    window.history.replaceState = function (this: History, ...args: Parameters<History['replaceState']>) {
      real.apply(this, args);
      steps.push(window.location.hash);
    };
    try {
      act(click);
      return { steps, end: window.location.hash };
    } finally {
      window.history.replaceState = real;
      window.history.replaceState(null, '', window.location.pathname);
    }
  }

  test('a click on a notice about the thread already showing still changes the address, and leaves it as it was', async () => {
    await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
    const { steps, end } = await addressesDuring('#thread=t1', () => notices.at(-1)!.onclick!());
    expect(steps[0]).toMatch(/^#thread=t1&click=\d+$/);
    expect(end).toBe('#thread=t1');
  });

  test('a click that opens another thread signals on the address it opened, after opening it', async () => {
    await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
    onOpenThread = (threadId) => window.history.pushState(null, '', `#thread=${threadId}`);
    const { steps, end } = await addressesDuring('#thread=old', () => notices.at(-1)!.onclick!());
    expect(steps[0]).toMatch(/^#thread=t1&click=\d+$/);
    expect(end).toBe('#thread=t1');
  });

  test("a click on a thread's notice makes the open the person's (Recent activity); the thread opened with no click is not", async () => {
    const { personOpened, resetRecentActsForTests, routeChanged } = await import('./recentActs');
    resetRecentActsForTests();
    // Opened with no click here (an agent's open): not the person's.
    routeChanged(Date.now(), 'old');
    expect(personOpened('old')).toBe(false);
    await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
    onOpenThread = (threadId) => routeChanged(Date.now(), threadId);
    await act(async () => notices.at(-1)!.onclick!());
    expect(personOpened('t1')).toBe(true);
    resetRecentActsForTests();
  });

  test("a click on a burst's notice, the list already at rest: the address changes and ends with no hash", async () => {
    await batch([message('t1', 't1'), message('t2', 't2')], list([{ id: 't1', section: 'new' }, { id: 't2', section: 'new' }]));
    const { steps, end } = await addressesDuring('', () => notices.at(-1)!.onclick!());
    expect(steps[0]).toMatch(/^#click=\d+$/);
    expect(end).toBe('');
  });

  test('a click on the test notice, which routes nowhere, gives the sign too', async () => {
    await act(async () => {
      await tabs[0]!.sendTest();
    });
    const { steps, end } = await addressesDuring('#settings/general', () => notices.at(-1)!.onclick!());
    expect(steps[0]).toMatch(/^#settings\/general&click=\d+$/);
    expect(end).toBe('#settings/general');
  });

  describe('through the service worker (a phone: an installed app, or Chrome on Android)', () => {
    /** What the worker was asked to show. */
    let shown: { title: string; options: NotificationOptions }[] = [];
    let worker: EventTarget;
    let push: unknown;
    const savedNav: Record<string, PropertyDescriptor | undefined> = {};

    /** Mount again with a worker: `installed` is a home-screen app under it; `throws` is Chrome on Android's constructor. */
    async function remount(opts: { installed: boolean; throws: boolean }) {
      act(() => root?.unmount());
      host?.remove();
      tabs.length = 0;
      shown = [];
      worker = new EventTarget();
      const registration = {
        active: {},
        pushManager: push,
        showNotification: async (title: string, options: NotificationOptions) => void shown.push({ title, options }),
      };
      const container = Object.assign(worker, { controller: {}, ready: Promise.resolve(registration), getRegistration: async () => registration, startMessages: () => {} });
      for (const name of ['serviceWorker', 'standalone']) savedNav[name] = Object.getOwnPropertyDescriptor(navigator, name);
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: opts.installed });
      if (opts.throws) {
        const Recording = (window as unknown as { Notification: { new (title: string, options?: NotificationOptions): unknown } }).Notification;
        class Throwing extends (Recording as { new (title: string, options?: NotificationOptions): object }) {
          constructor(title: string, options?: NotificationOptions) {
            super(title, options);
            throw new TypeError('Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.');
          }
        }
        Object.assign(Throwing, { permission: 'granted', requestPermission: async () => 'granted' });
        (window as unknown as { Notification: unknown }).Notification = Throwing;
        (globalThis as unknown as { Notification: unknown }).Notification = Throwing;
      }
      mountTabs(1);
      await batch([], list([{ id: 'old', section: 'waiting' }]));
    }

    /** The worker's show settles after the claim: one more turn. */
    const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

    afterEach(() => {
      act(() => root?.unmount());
      root = null;
      for (const name of Object.keys(savedNav)) {
        const before = savedNav[name];
        if (before) Object.defineProperty(navigator, name, before);
        else delete (navigator as unknown as Record<string, unknown>)[name];
      }
    });

    test("an installed app shows a notice through the worker, carrying its thread, not through the page's constructor", async () => {
      await remount({ installed: true, throws: false });
      await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
      await settle();
      expect(raised).toHaveLength(0);
      expect(shown).toHaveLength(1);
      expect(shown[0]!.title.startsWith('billing-svc: Claude Code')).toBe(true);
      expect(shown[0]!.options.data).toEqual({ thread: 't1' });
      expect(shown[0]!.options.tag).toBe('plannotator-inbox');
    });

    test('a phone this Inbox pushes to raises no notice of its own: each comes once', async () => {
      const posts: unknown[] = [];
      const fetchWas = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).includes('/api/inbox/web-push')) return fetchWas(input, init);
        posts.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ key: 'BKEY', notify_reach: { enabled: true, windows: 1, allowed: 1, allowed_origins: [], phones: 1 } }), { headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;
      try {
        const subscription = { options: {}, toJSON: () => ({ endpoint: 'https://web.push.apple.com/one' }) };
        push = { getSubscription: async () => null, subscribe: async () => subscription };
        savedNav.userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
        Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)' });
        await remount({ installed: true, throws: false });
        await settle();
        expect(posts.at(-1)).toMatchObject({ subscription: { endpoint: 'https://web.push.apple.com/one' } });
        await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
        await settle();
        expect(shown).toHaveLength(0);
        expect(raised).toHaveLength(0);
      } finally {
        push = undefined;
        globalThis.fetch = fetchWas;
      }
    });

    test("a burst's notice names no thread (a tap opens the list)", async () => {
      await remount({ installed: true, throws: false });
      await batch([message('t1', 't1'), message('t2', 't2')], list([{ id: 't1', section: 'new' }, { id: 't2', section: 'new' }]));
      await settle();
      expect(shown.at(-1)!.options.data).toEqual({ thread: null });
    });

    test('a tab whose Notification constructor throws (Chrome on Android) shows the notice through the worker', async () => {
      await remount({ installed: false, throws: true });
      await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
      await settle();
      expect(shown).toHaveLength(1);
      expect(shown[0]!.options.data).toEqual({ thread: 't1' });
    });

    test('a notice that comes while the worker is still installing (a first visit) is shown once it runs, not lost', async () => {
      await remount({ installed: false, throws: true });
      const container = navigator.serviceWorker as unknown as { ready: Promise<unknown>; getRegistration: () => Promise<unknown> };
      const running = container.ready;
      let run = () => {};
      container.ready = new Promise((resolve) => (run = () => resolve(running)));
      container.getRegistration = async () => ({ active: null, installing: {} });
      await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
      await settle();
      expect(shown).toHaveLength(0);
      run();
      await settle();
      expect(shown).toHaveLength(1);
      expect(shown[0]!.options.data).toEqual({ thread: 't1' });
    });

    test('the test notice there goes through the worker too, and names no thread', async () => {
      await remount({ installed: false, throws: true });
      let result: string | undefined;
      await act(async () => {
        result = await tabs[0]!.sendTest();
      });
      expect(result).toBe('sent');
      expect(shown).toHaveLength(1);
      expect(shown[0]!.options.tag).toBe('plannotator-inbox-test');
      expect(shown[0]!.options.data).toBeUndefined();
    });

    test("the decision notice goes through the worker too, naming the question's thread", async () => {
      await remount({ installed: false, throws: true });
      away();
      await updateQueue([decision('m1/q1', 'old')]);
      await updateQueue([decision('m2/q1', 'worker'), decision('m1/q1', 'old')]);
      await settle();
      expect(shown).toHaveLength(1);
      expect(shown[0]!.title).toMatch(/^2 /);
      expect(shown[0]!.options.tag).toBe(DECISION_NOTIFICATION_TAG);
      expect(shown[0]!.options.data).toEqual({ thread: 'worker' });
    });

    test("the worker's word that a notice was tapped opens its thread, or the list for a burst's", async () => {
      await remount({ installed: true, throws: false });
      const opened: string[] = [];
      onOpenThread = (threadId) => opened.push(threadId);
      onOpenList = () => opened.push('(list)');
      act(() => {
        worker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-thread', thread: 't1' } }));
      });
      expect(opened).toEqual(['t1']);
      act(() => {
        worker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-thread', thread: null } }));
        worker.dispatchEvent(new MessageEvent('message', { data: { type: 'something-else' } }));
      });
      expect(opened).toEqual(['t1', '(list)']);
    });

    test('a browser whose navigator.serviceWorker throws (Firefox, storage blocked) mounts and notifies through the page', async () => {
      act(() => root?.unmount());
      host?.remove();
      tabs.length = 0;
      for (const name of ['serviceWorker', 'standalone']) savedNav[name] = Object.getOwnPropertyDescriptor(navigator, name);
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        get: () => {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      });
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
      mountTabs(1);
      await batch([], list([{ id: 'old', section: 'waiting' }]));
      await batch([message('t1', 't1')], list([{ id: 'old', section: 'waiting' }, { id: 't1', section: 'new' }]));
      await settle();
      expect(raised).toHaveLength(1);
      expect(raised[0]!.title.startsWith('billing-svc: Claude Code')).toBe(true);
    });
  });

  test('the window report carries this tab: one id per page, its permission and origin', () => {
    const report = tabs[0]!.windowReport();
    expect(report.id.length).toBeGreaterThanOrEqual(8);
    expect(report.permission).toBe('granted');
    expect(report.origin).toBe(window.location.origin);
    expect(tabs[0]!.windowReport().id).toBe(report.id);
  });

  describe('a launched session\'s turn that ended in an error', () => {
    const agents: InboxAuthor[] = [
      { kind: 'agent', host: 'claude-code', session: 'ses_c', name: null },
      { kind: 'agent', host: 'codex', session: 'ses_x', name: 'Codex' },
      { kind: 'agent', host: 'pi', session: 'ses_p', name: 'Pi' },
    ];
    // As the Inbox writes it: one of its launch notes, a failed turn's (which the sound does hear).
    const failedNote = (id: string, author: InboxAuthor, first = true) => message(id, 'old', { author, turn_error: true, launch_note: true, body: "Its turn ended with an error: 429" }, first);

    test('notifies once per failed turn for each agent, in the shape of a thread notice', async () => {
      for (const [i, author] of agents.entries()) {
        await batch([failedNote(`n${i}`, author)], list([{ id: 'old', section: 'new' }]));
        // The same note's later line (a look), or the same line again: nothing more.
        await batch([failedNote(`n${i}`, author, false), failedNote(`n${i}`, author)], list([{ id: 'old', section: 'new' }]));
      }
      expect(raised).toHaveLength(3);
      expect(raised.map((r) => r.body)).toEqual(['Subject old', 'Subject old', 'Subject old']);
      expect(raised[0]!.title).toMatch(/^billing-svc: Claude Code couldn't answer$/);
      expect(raised[1]!.title).toBe("billing-svc: Codex couldn't answer");
      expect(raised[2]!.title).toBe("billing-svc: Pi couldn't answer");
      // Not a question: news that asks nothing (the bell rings for it only under "for every agent message"), once per note.
      expect(heard).toEqual([false, false, false]);
    });

    test('an agent\'s own plain message never notifies, and only the note\'s first line does (a restart\'s catch-up writes no first line)', async () => {
      away();
      await batch([message('plain', 'old', { body: "Claude Code's turn ended with an error: 429" })], list([{ id: 'old', section: 'new' }]));
      await batch([failedNote('n1', agents[0]!, false)], list([{ id: 'old', section: 'new' }]));
      expect(raised).toHaveLength(0);
    });

    test('not while its thread is open and visible, nor snoozed, nor with notifications off', async () => {
      onScreen = 'old';
      await batch([failedNote('n1', agents[0]!)], list([{ id: 'old', section: 'new' }]));
      expect(raised).toHaveLength(0);
      onScreen = null;
      const snoozed = { ...list([]), snoozed: [{ thread_id: 'old' } as unknown as InboxListRow] } as ListModel;
      await batch([failedNote('n2', agents[1]!)], snoozed);
      expect(raised).toHaveLength(0);
      enabled = false;
      act(() => root!.render(<Probe index={0} />));
      await batch([failedNote('n3', agents[2]!)], list([{ id: 'old', section: 'new' }]));
      expect(raised).toHaveLength(0);
      // Away from the open thread, on: it does.
      enabled = true;
      act(() => root!.render(<Probe index={0} />));
      away();
      onScreen = 'old';
      await batch([failedNote('n4', agents[2]!)], list([{ id: 'old', section: 'new' }]));
      expect(raised).toHaveLength(1);
    });

    test('the accounts read again once per failed turn, a limit or not, whether or not it notifies', async () => {
      onScreen = 'old';
      enabled = false;
      act(() => root!.render(<Probe index={0} />));
      await batch([failedNote('n1', agents[0]!), failedNote('n1', agents[0]!, false), failedNote('n1', agents[0]!)], list([{ id: 'old', section: 'new' }]));
      await batch([message('plain', 'old', { body: "Claude Code's turn ended with an error: 429" })], list([{ id: 'old', section: 'new' }]));
      expect(raised).toHaveLength(0);
      expect(failedTurns).toBe(1);
      await batch([failedNote('n2', agents[1]!)], list([{ id: 'old', section: 'new' }]));
      expect(failedTurns).toBe(2);
    });
  });
});

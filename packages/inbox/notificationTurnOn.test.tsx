/**
 * "Turn on" on the notifications line never stands still. A browser that
 * shows no prompt (Edge's quiet notification requests, Chrome's quiet chip),
 * a prompt closed without an answer, a request that never settles, or a
 * browser that throws left the line exactly as it was: the button looked
 * dead. Now the line, driven by the real hook (useInboxNotifications) against
 * a fake Notification, always ends in a state the person can read:
 * - allowed: the line goes (unchanged);
 * - blocked (in the prompt, or at once with no prompt): the blocked line,
 *   with How to allow, on this page; Hide ends it;
 * - no answer (closed, none at once, or none after TURN_ON_WAIT_MS): it says
 *   so and where to allow, and Turn on works again;
 * - the ask throws: it says this browser cannot show notifications.
 * While it waits, the button says "Turning on…" and is busy.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { NotificationSettings } from './api';
import { TURN_ON_WAIT_MS } from './notify';

const hasDom = typeof document !== 'undefined';
const { useInboxNotifications } = (hasDom ? await import('./notify') : {}) as typeof import('./notify');
const { NotificationAsk } = (hasDom ? await import('./components/NotificationAsk') : {}) as typeof import('./components/NotificationAsk');

/** How the fake browser answers a request: a value now, a value later, never, or a throw. */
type Answer = { now: NotificationPermission } | { later: NotificationPermission } | 'never' | 'throws';

let answer: Answer = { now: 'granted' };
let asked = 0;
/** Settle a request left waiting (`later` / `never`). */
let settle: ((value: NotificationPermission) => void) | null = null;
const saved: { notification?: unknown; fetch?: typeof fetch } = {};
const posted: Partial<NotificationSettings>[] = [];

class FakeNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission(): Promise<NotificationPermission> {
    asked++;
    if (answer === 'throws') throw new TypeError('not allowed here');
    if (answer === 'never') return new Promise(() => {});
    const result = answer;
    return new Promise((resolve) => {
      settle = (value) => {
        FakeNotification.permission = value;
        resolve(value);
      };
      if ('now' in result) settle(result.now);
      else setTimeout(() => settle!(result.later), 20);
    });
  }
  onclick: (() => void) | null = null;
  close() {}
}

function install(Notification: unknown) {
  (window as unknown as { Notification?: unknown }).Notification = Notification;
  (globalThis as unknown as { Notification?: unknown }).Notification = Notification;
}

beforeEach(() => {
  if (!hasDom) return;
  answer = { now: 'granted' };
  asked = 0;
  settle = null;
  posted.length = 0;
  FakeNotification.permission = 'default';
  saved.notification = (window as unknown as { Notification?: unknown }).Notification;
  saved.fetch = globalThis.fetch;
  install(FakeNotification);
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.notifications) posted.push(body.notifications);
    return new Response(JSON.stringify({ notifications: { enabled: true, dismissed: false, allowed_origin: null, ...body.notifications }, notify_reach: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = saved.fetch!;
  // Put back "none" as none: a property set to undefined reads as support (see tour.test.tsx).
  if (saved.notification === undefined) {
    delete (window as unknown as { Notification?: unknown }).Notification;
    delete (globalThis as unknown as { Notification?: unknown }).Notification;
  } else install(saved.notification);
});

/** The first-run screen's line, as App draws it: the real hook, the real line. */
function FirstRunLine() {
  const [settings, setSettings] = useState<NotificationSettings>({ enabled: true, dismissed: false, allowed_origin: null });
  const notifications = useInboxNotifications({ settings, onSettings: setSettings, openThread: () => {}, openList: () => {} });
  if (!notifications.firstRunAsk) return <p data-no-line="">no line</p>;
  return <NotificationAsk kind={notifications.firstRunAsk} firstRun soundOn onTurnOn={notifications.turnOn} onNotNow={notifications.notNow} onSettings={() => {}} />;
}

function mount(): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<FirstRunLine />);
  });
  return host;
}

const line = (el: HTMLElement) => el.querySelector('[data-notification-ask]') as HTMLElement | null;
const turnOnButton = (el: HTMLElement) =>
  [...(line(el)?.querySelectorAll('button') ?? [])].find((b) => /Turn on|Turning on/.test(b.textContent ?? '')) as HTMLButtonElement | undefined;

async function click(button: HTMLButtonElement | undefined) {
  expect(button).toBeDefined();
  await act(async () => {
    button!.click();
  });
}

async function until(check: () => boolean, what: string, ms = TURN_ON_WAIT_MS + 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

const noAnswer = (el: HTMLElement) => line(el)?.getAttribute('data-notification-tried') === 'no-answer';

describe.if(hasDom)('Turn on always ends in a state the line says', () => {
  test('(a, h) the person allows: the line goes, and the Inbox is on for this address', async () => {
    answer = { later: 'granted' };
    const el = mount();
    await click(turnOnButton(el));
    await until(() => el.querySelector('[data-no-line]') !== null, 'the line to go');
    expect(posted).toContainEqual({ enabled: true, dismissed: false, allowed_origin: window.location.origin });
  });

  test('(b) the person blocks in the prompt: the blocked line, with How to allow, until Hide', async () => {
    answer = { later: 'denied' };
    const el = mount();
    await click(turnOnButton(el));
    await until(() => line(el)?.getAttribute('data-notification-ask') === 'blocked', 'the blocked line');
    expect(line(el)!.textContent).toContain(`blocks notifications for ${window.location.host}`);
    expect([...line(el)!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['How to allow', 'Hide']);
    // The block is still an answer: a later load does not ask again.
    expect(posted).toContainEqual({ dismissed: true });
    const hide = [...line(el)!.querySelectorAll('button')].find((b) => b.textContent === 'Hide') as HTMLButtonElement;
    await click(hide);
    await until(() => el.querySelector('[data-no-line]') !== null, 'the line to go after Hide');
  });

  test('(c) the prompt is closed with no answer: it says so and where to allow; Turn on asks again', async () => {
    answer = { later: 'default' };
    const el = mount();
    await click(turnOnButton(el));
    await until(() => noAnswer(el), 'the no-answer words', 2000);
    expect(line(el)!.textContent).toContain(`Allow notifications from the icon left of ${window.location.host} in the address bar.`);
    expect(turnOnButton(el)!.textContent).toBe('Turn on');
    expect(posted).toEqual([]);
    answer = { later: 'granted' };
    await click(turnOnButton(el));
    expect(asked).toBe(2);
    await until(() => el.querySelector('[data-no-line]') !== null, 'the line to go on the second try');
  });

  test('(d) no prompt, answered "default" at once (a quiet request): the no-answer words, not a dead button', async () => {
    answer = { now: 'default' };
    const el = mount();
    await click(turnOnButton(el));
    await until(() => noAnswer(el), 'the no-answer words', 2000);
    expect(line(el)!.getAttribute('data-notification-ask')).toBe('ask');
  });

  test('(d) no prompt, answered "denied" at once: the blocked line, not a line that vanishes', async () => {
    answer = { now: 'denied' };
    const el = mount();
    await click(turnOnButton(el));
    await until(() => line(el)?.getAttribute('data-notification-ask') === 'blocked', 'the blocked line');
  });

  test('(d, i) no prompt and no answer ever: busy while it waits, then the no-answer words; a later answer still counts', async () => {
    // A request the browser keeps waiting (the quiet bell in the address bar), settled by hand below.
    const original = FakeNotification.requestPermission;
    const pending: ((value: NotificationPermission) => void)[] = [];
    FakeNotification.requestPermission = (() => {
      asked++;
      return new Promise<NotificationPermission>((resolve) => pending.push(resolve));
    }) as typeof FakeNotification.requestPermission;
    try {
      const el = mount();
      await click(turnOnButton(el));
      const busy = turnOnButton(el)!;
      expect(busy.textContent).toBe('Turning on…');
      expect(busy.getAttribute('aria-busy')).toBe('true');
      expect(busy.getAttribute('aria-disabled')).toBe('true');
      // A second press while it waits asks nothing more.
      await click(busy);
      expect(asked).toBe(1);
      await until(() => noAnswer(el), 'the no-answer words after the wait');
      expect(line(el)!.textContent).toContain('No answer from');
      expect(turnOnButton(el)!.getAttribute('aria-busy')).toBeNull();
      // The person allows from the address bar's bell later: the line goes.
      FakeNotification.permission = 'granted';
      await act(async () => {
        pending[0]!('granted');
      });
      await until(() => el.querySelector('[data-no-line]') !== null, 'the line to go on the late answer', 2000);
    } finally {
      FakeNotification.requestPermission = original;
    }
  }, TURN_ON_WAIT_MS + 8000);

  test('(e, f) blocked before (or an address the browser will not allow, which Chromium reports as blocked): the blocked line, no Turn on', () => {
    FakeNotification.permission = 'denied';
    const el = mount();
    expect(line(el)!.getAttribute('data-notification-ask')).toBe('blocked');
    expect(turnOnButton(el)).toBeUndefined();
  });

  test('(f, g) the ask throws (an embedded browser, an address it will not ask for): says it cannot, no Turn on to press again', async () => {
    answer = 'throws';
    const el = mount();
    await click(turnOnButton(el));
    await until(() => line(el)?.getAttribute('data-notification-tried') === 'unavailable', 'the cannot words', 2000);
    expect(line(el)!.textContent).toContain('This browser cannot show notifications.');
    expect(turnOnButton(el)).toBeUndefined();
    expect([...line(el)!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Not now']);
  });

  test('(g) no Notification at all: no line, so no button to press', () => {
    delete (window as unknown as { Notification?: unknown }).Notification;
    delete (globalThis as unknown as { Notification?: unknown }).Notification;
    const el = mount();
    expect(el.querySelector('[data-no-line]')).not.toBeNull();
  });
});

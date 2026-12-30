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
 * The same holds for the other places that ask the browser (notify.ts
 * `setEnabled`): Settings → General's Allow and its switch, and the sound
 * dialog's Allow / Turn on. Blocked there is the place's own blocked text.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { NotificationSettings, SettingsModel } from './api';
import { TURN_ON_WAIT_MS, turnOnWait } from './notify';
import { turnOnForTour, turnOnTriedText } from './components/turnOnAsk';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { useInboxNotifications } = (hasDom ? await import('./notify') : {}) as typeof import('./notify');
const { NotificationAsk } = (hasDom ? await import('./components/NotificationAsk') : {}) as typeof import('./components/NotificationAsk');
const { SettingsPage } = (hasDom ? await import('./components/Settings') : {}) as typeof import('./components/Settings');
const { SoundIntroDialog, notificationLine } = (hasDom ? await import('./components/SoundIntro') : {}) as typeof import('./components/SoundIntro');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');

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
  // The product waits TURN_ON_WAIT_MS (5 s) for the browser; here a short wait does the same.
  turnOnWait.ms = 250;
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
  turnOnWait.ms = TURN_ON_WAIT_MS;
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

function mount(node: React.ReactNode = <FirstRunLine />): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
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

async function until(check: () => boolean, what: string, ms = turnOnWait.ms + 2000) {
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
    expect(line(el)!.textContent).toContain(`allow notifications from the icon left of ${window.location.host} in the address bar.`);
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
      expect(line(el)!.textContent).toContain('Waiting for');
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
  });

  test('(e, f) blocked before (or an address the browser will not allow, which Chromium reports as blocked): the blocked line, no Turn on', () => {
    FakeNotification.permission = 'denied';
    const el = mount();
    expect(line(el)!.getAttribute('data-notification-ask')).toBe('blocked');
    expect(turnOnButton(el)).toBeUndefined();
  });

  test('(f, g) the ask throws (an embedded browser, an address it will not ask for): says it cannot, no Turn on to press again', async () => {
    answer = 'throws';
    const el = mount();
    // Pressed from the keyboard: the button had focus, and it goes, so focus moves to Not now, not to the page.
    act(() => turnOnButton(el)!.focus());
    await click(turnOnButton(el));
    await until(() => line(el)?.getAttribute('data-notification-tried') === 'unavailable', 'the cannot words', 2000);
    expect(line(el)!.textContent).toContain('This browser cannot show notifications.');
    expect(turnOnButton(el)).toBeUndefined();
    expect([...line(el)!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Not now']);
    expectFocusOn(line(el)!.querySelector('button'), 'Not now');
  });

  test('the words go into a live region that was there, empty, before them (a screen reader announces it)', async () => {
    answer = { later: 'default' };
    const el = mount();
    const region = line(el)!.querySelector('[role="status"]');
    expect(region).not.toBeNull();
    expect(region!.textContent).toBe('');
    await click(turnOnButton(el));
    await until(() => noAnswer(el), 'the no-answer words', 2000);
    const said = line(el)!.querySelector('[role="status"]');
    expect(said === region).toBe(true);
    expect(said!.textContent).toContain('Waiting for');
  });

  test('an old Safari answers only through the callback (requestPermission returns nothing): its answer counts', async () => {
    class OldSafariNotification {
      static permission: NotificationPermission = 'default';
      static requestPermission(callback?: (value: NotificationPermission) => void): undefined {
        asked++;
        setTimeout(() => {
          OldSafariNotification.permission = 'granted';
          callback?.('granted');
        }, 20);
        return undefined;
      }
      onclick: (() => void) | null = null;
      close() {}
    }
    install(OldSafariNotification);
    const el = mount();
    await click(turnOnButton(el));
    await until(() => el.querySelector('[data-no-line]') !== null, 'the line to go on the callback answer', 2000);
    expect(asked).toBe(1);
    expect(posted).toContainEqual({ enabled: true, dismissed: false, allowed_origin: window.location.origin });
  });

  test('Safari, no answer: points at Safari\'s settings, which has no address-bar icon to press', () => {
    const safari = turnOnTriedText('no-answer', 'Safari', 'localhost:1');
    expect(safari).toContain("Safari's settings");
    expect(safari).not.toContain('address bar');
    expect(turnOnTriedText('no-answer', 'Chrome', 'localhost:1')).toContain('icon left of localhost:1 in the address bar');
  });

  test('(g) no Notification at all: no line, so no button to press', () => {
    delete (window as unknown as { Notification?: unknown }).Notification;
    delete (globalThis as unknown as { Notification?: unknown }).Notification;
    const el = mount();
    expect(el.querySelector('[data-no-line]')).not.toBeNull();
  });
});

/** The tour's "notify me again" line in a thread (thread/ThreadSlot.tsx): the real hook, the real line, `turnOnForTour`. */
function TourLine({ onEnd }: { onEnd: () => void }) {
  const [settings, setSettings] = useState<NotificationSettings>({ enabled: true, dismissed: false, allowed_origin: null });
  const notifications = useInboxNotifications({ settings, onSettings: setSettings, openThread: () => {}, openList: () => {} });
  return <NotificationAsk kind="ask" soundOn onTurnOn={() => turnOnForTour(notifications.turnOn, onEnd)} onNotNow={() => {}} />;
}

describe.if(hasDom)('the tour\'s notify-again line in a thread', () => {
  test('an Allow that comes after the wait still ends the tour\'s ask; no answer leaves it', async () => {
    await neverAnswered(async (answerLater) => {
      let ended = 0;
      const el = mount(<TourLine onEnd={() => ended++} />);
      await click(turnOnButton(el));
      await until(() => noAnswer(el), 'the no-answer words after the wait');
      expect(ended).toBe(0);
      await answerLater('granted');
      await until(() => ended === 1, 'the tour ask ended on the late answer', 2000);
    });
  });
});

/** A request the browser keeps waiting (the quiet bell in the address bar); `answer` settles it by hand later. */
async function neverAnswered(run: (answer: (value: NotificationPermission) => Promise<void>) => Promise<void>) {
  const original = FakeNotification.requestPermission;
  const pending: ((value: NotificationPermission) => void)[] = [];
  FakeNotification.requestPermission = (() => {
    asked++;
    return new Promise<NotificationPermission>((resolve) => pending.push(resolve));
  }) as typeof FakeNotification.requestPermission;
  try {
    await run(async (value) => {
      FakeNotification.permission = value;
      await act(async () => {
        pending[0]!(value);
      });
    });
  } finally {
    FakeNotification.requestPermission = original;
  }
}

/** Settings → General as App draws it: the real hook, the real page, Allow and the switch on `setEnabled`. */
function RealSettings({ enabled }: { enabled: boolean }) {
  const [notify, setNotify] = useState<NotificationSettings>({ enabled, dismissed: false, allowed_origin: null });
  const notifications = useInboxNotifications({ settings: notify, onSettings: setNotify, openThread: () => {}, openList: () => {} });
  const model = {
    serverSession: 's',
    version: '0.29.0',
    port: 1,
    url: 'http://localhost:1/',
    mcp_url: 'http://127.0.0.1:1/mcp',
    mcp_command: ['plannotator', 'inbox', 'mcp'],
    home: '/home/u',
    data_dir: '/home/u/.plannotator',
    inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
    notifications: notify,
    phones: false,
    store_dir: '/home/u/.plannotator/inbox',
  } as unknown as SettingsModel;
  return (
    <SidebarProvider>
      <SettingsPage
        settings={model}
        context={null}
        error={null}
        onToggleTool={() => {}}
        onToggleTailscale={() => {}}
        tailscaleBusy={false}
        permission={notifications.permission}
        onToggleNotifications={notifications.setEnabled}
        onDeleteThread={async () => {}}
        onDeleteProject={async () => {}}
      />
    </SidebarProvider>
  );
}

const statusOf = (el: HTMLElement) => el.querySelector('[data-notify-status]')?.getAttribute('data-notify-status');
const allowButton = (el: HTMLElement) => (el.querySelector('[data-notify-allow]') as HTMLButtonElement | null) ?? undefined;
const notifySwitch = (el: HTMLElement) => el.querySelector('[role="switch"][aria-labelledby="ib-notify-label"]') as HTMLButtonElement;
const settingsTried = (el: HTMLElement) => el.querySelector('[data-notify-tried]')?.getAttribute('data-notify-tried') ?? null;

describe.if(hasDom)('Settings → General: Allow and the switch always end in a state the row says', () => {
  test('the person allows: on for this address, nothing else said', async () => {
    answer = { later: 'granted' };
    const el = mount(<RealSettings enabled />);
    expect(statusOf(el)).toBe('not-allowed');
    await click(allowButton(el));
    await until(() => statusOf(el) === 'on', 'the status to read on');
    expect(settingsTried(el)).toBeNull();
    expect(posted).toContainEqual({ enabled: true, dismissed: false, allowed_origin: window.location.origin });
  });

  test('the person blocks in the prompt: the blocked callout with the browser steps, no Allow', async () => {
    answer = { later: 'denied' };
    const el = mount(<RealSettings enabled />);
    await click(allowButton(el));
    await until(() => el.querySelector('[data-notifications-blocked]') !== null, 'the blocked callout');
    expect(allowButton(el)).toBeUndefined();
    expect(settingsTried(el)).toBeNull();
  });

  test('the prompt is closed with no answer: it says so and where to allow; the status stays; Allow asks again', async () => {
    answer = { later: 'default' };
    const el = mount(<RealSettings enabled />);
    // The live region is there, empty, before the words go into it.
    const region = el.querySelector('[data-notify-said][role="status"]');
    expect(region).not.toBeNull();
    expect(region!.textContent).toBe('');
    await click(allowButton(el));
    await until(() => settingsTried(el) === 'no-answer', 'the no-answer words', 2000);
    expect(region!.contains(el.querySelector('[data-notify-tried]'))).toBe(true);
    expect(el.querySelector('[data-notify-tried]')!.textContent).toContain(`allow notifications from the icon left of ${window.location.host} in the address bar.`);
    expect(statusOf(el)).toBe('not-allowed');
    expect(allowButton(el)!.textContent).toBe('Allow');
    answer = { later: 'granted' };
    await click(allowButton(el));
    expect(asked).toBe(2);
    await until(() => statusOf(el) === 'on' && settingsTried(el) === null, 'on, and the words gone, on the second try');
  });

  test('no answer ever: Allow reads Turning on… and the switch is busy, then the words; a later answer still counts', async () => {
    await neverAnswered(async (answerLater) => {
      const el = mount(<RealSettings enabled />);
      await click(allowButton(el));
      expect(allowButton(el)!.textContent).toBe('Turning on…');
      expect(allowButton(el)!.getAttribute('aria-busy')).toBe('true');
      expect(notifySwitch(el).getAttribute('aria-busy')).toBe('true');
      // A press of the switch while it waits asks nothing more.
      await click(notifySwitch(el));
      expect(asked).toBe(1);
      await until(() => settingsTried(el) === 'no-answer', 'the no-answer words after the wait');
      expect(notifySwitch(el).getAttribute('aria-busy')).toBeNull();
      await answerLater('granted');
      await until(() => statusOf(el) === 'on' && settingsTried(el) === null, 'on after the late answer', 2000);
    });
  });

  test('the ask throws: says this browser cannot show notifications, no Allow to press again', async () => {
    answer = 'throws';
    const el = mount(<RealSettings enabled />);
    await click(allowButton(el));
    await until(() => settingsTried(el) === 'unavailable', 'the cannot words', 2000);
    expect(el.querySelector('[data-notify-tried]')!.textContent).toContain('This browser cannot show notifications.');
    expect(allowButton(el)).toBeUndefined();
  });

  test('the switch, off and never asked, answered "default" at once: the no-answer words, not a switch that sits off', async () => {
    answer = { now: 'default' };
    const el = mount(<RealSettings enabled={false} />);
    expect(allowButton(el)).toBeUndefined();
    await click(notifySwitch(el));
    await until(() => settingsTried(el) === 'no-answer', 'the no-answer words', 2000);
    expect(notifySwitch(el).getAttribute('aria-checked')).toBe('false');
  });
});

/** The sound dialog as App draws it: the real hook, the line from the real permission, Allow / Turn on on `setEnabled`. */
function RealSoundDialog({ enabled }: { enabled: boolean }) {
  const [notify, setNotify] = useState<NotificationSettings>({ enabled, dismissed: false, allowed_origin: null });
  const notifications = useInboxNotifications({ settings: notify, onSettings: setNotify, openThread: () => {}, openList: () => {} });
  return (
    <SoundIntroDialog
      line={notificationLine(notify.enabled, notifications.permission)}
      playing={false}
      onPlay={() => {}}
      onTurnOnNotifications={() => notifications.setEnabled(true)}
      onKeep={() => {}}
      onTurnOff={() => {}}
    />
  );
}

const nline = () => document.querySelector('[data-sound-nline]') as HTMLElement | null;
const soundTried = () => nline()?.getAttribute('data-sound-tried') ?? null;
const nlineButton = () => (nline()?.querySelector('button') as HTMLButtonElement | null) ?? undefined;

describe.if(hasDom)('the sound dialog: Allow / Turn on always end in a state the line says', () => {
  test('Allow, the person allows: the line goes', async () => {
    answer = { later: 'granted' };
    mount(<RealSoundDialog enabled />);
    expect(nline()!.getAttribute('data-sound-nline')).toBe('not-allowed');
    await click(nlineButton());
    await until(() => nline() === null, 'the line to go');
  });

  test('Allow, the person blocks: the blocked line', async () => {
    answer = { later: 'denied' };
    mount(<RealSoundDialog enabled />);
    await click(nlineButton());
    await until(() => nline()?.getAttribute('data-sound-nline') === 'blocked', 'the blocked line');
  });

  test('Allow, the prompt closed with no answer: it says so and where to allow; Allow asks again', async () => {
    answer = { later: 'default' };
    mount(<RealSoundDialog enabled />);
    await click(nlineButton());
    await until(() => soundTried() === 'no-answer', 'the no-answer words', 2000);
    expect(nline()!.textContent).toContain(`allow notifications from the icon left of ${window.location.host} in the address bar.`);
    expect(nline()!.getAttribute('data-sound-nline')).toBe('not-allowed');
    expect(nlineButton()!.textContent).toBe('Allow');
    answer = { later: 'granted' };
    await click(nlineButton());
    expect(asked).toBe(2);
    await until(() => nline() === null, 'the line to go on the second try');
  });

  test('Allow, no answer ever: Turning on… while it waits, then the words; a later answer still counts', async () => {
    await neverAnswered(async (answerLater) => {
      mount(<RealSoundDialog enabled />);
      await click(nlineButton());
      expect(nlineButton()!.textContent).toBe('Turning on…');
      expect(nlineButton()!.getAttribute('aria-busy')).toBe('true');
      await click(nlineButton());
      expect(asked).toBe(1);
      await until(() => soundTried() === 'no-answer', 'the no-answer words after the wait');
      expect(nlineButton()!.textContent).toBe('Allow');
      await answerLater('granted');
      await until(() => nline() === null, 'the line to go on the late answer', 2000);
    });
  });

  test('Allow, the ask throws: says this browser cannot show notifications, no link to press again', async () => {
    answer = 'throws';
    mount(<RealSoundDialog enabled />);
    await click(nlineButton());
    await until(() => soundTried() === 'unavailable', 'the cannot words', 2000);
    expect(nline()!.textContent).toContain('This browser cannot show notifications.');
    expect(nlineButton()).toBeUndefined();
  });

  test('Turn on (notifications off, never asked), answered "default" at once: the no-answer words', async () => {
    answer = { now: 'default' };
    mount(<RealSoundDialog enabled={false} />);
    expect(nline()!.getAttribute('data-sound-nline')).toBe('off');
    await click(nlineButton());
    await until(() => soundTried() === 'no-answer', 'the no-answer words', 2000);
    expect(nline()!.getAttribute('data-sound-nline')).toBe('off');
  });
});

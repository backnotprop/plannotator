/**
 * The Inbox's service worker (`/sw.js`, #4431) in a real Chromium against the compiled binary: a page that cannot
 * raise its own notice shows it through the worker, and a tap on it opens its thread.
 *
 * The phone stands in as Chrome on Android does in a tab: an init script makes `new Notification()` throw there, as
 * Android's Chrome does, so the page has to go through `registration.showNotification()`. The notification and the
 * worker are the browser's own; the person's tap, which a headless browser cannot make, is a `notificationclick`
 * dispatched in the worker on the real notification.
 *
 * What regresses: the worker not registering or not active, a notice that throws and shows nothing, a notice without
 * its thread, or a tap that leaves the window on the list.
 *
 * Then the phone's Inbox is closed: a push (the browser's own `push` event, delivered over its debugging protocol; no
 * push service is reached) shows its notice with no page open. And what Settings says of a phone that is told.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page, type Worker } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEMO_MESSAGES, SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

let context: BrowserContext;
let page: Page;
let claude: SimAgent;
let project: string;
let url: string;

/** Runs in the page before its own code: Chrome on Android's constructor, which throws in a page. */
function androidNotification(): void {
  const Real = window.Notification;
  function Throwing(): never {
    throw new TypeError("Failed to construct 'Notification': Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.");
  }
  Object.defineProperty(Throwing, 'permission', { get: () => Real.permission });
  (Throwing as unknown as { requestPermission: typeof Real.requestPermission }).requestPermission = Real.requestPermission.bind(Real);
  window.Notification = Throwing as unknown as typeof Notification;
}

test.describe.configure({ mode: 'serial' });
// Chromium's new headless mode: the headless shell answers every notification permission with "denied".
// This spec is about the worker: allow it (the config and inbox-test.ts block it everywhere else).
test.use({ channel: 'chromium', serviceWorkers: 'allow' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-notify-worker-');
  const dataDir = join(root, 'data');
  const home = join(root, 'home');
  mkdirSync(home);
  mkdirSync(dataDir, { recursive: true });
  // Notifications already on: this spec is about how a notice is shown, not the ask (notifications.spec.ts).
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxNotifications: { enabled: true, dismissed: false } }));
  markTourDecided(dataDir);
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: home,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
    NO_ANON_PING: '1',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  context = await browser.newContext({ viewport: { width: 412, height: 915 }, colorScheme: 'light', serviceWorkers: 'allow' });
  await context.grantPermissions(['notifications'], { origin: new URL(url).origin });
  await context.addInitScript(androidNotification);
  page = await context.newPage();
  project = scratchProject(join(root, 'src'), 'billing-svc');
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
});

test.afterAll(async () => {
  try {
    await claude?.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

/** The notices the worker shows, as the browser holds them. */
const shown = () =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (await registration.getNotifications()).map((n) => ({ title: n.title, tag: n.tag, data: n.data as unknown }));
  });

let worker: Worker;
let threadId: string;

test('the window registers its worker at /sw.js, and a notice the page cannot raise is shown through it with its thread', async () => {
  const registered = context.waitForEvent('serviceworker');
  await page.goto(url);
  worker = await registered;
  expect(new URL(worker.url()).pathname).toBe('/sw.js');
  expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL ?? null)).toBe(new URL('/sw.js', url).href);
  expect(await page.evaluate(() => Notification.permission)).toBe('granted');
  // The page's first list read is done, and empty: a thread that read already listed would be one the page knew, and
  // never new (notify.ts `isNewAgentThread`).
  await expect(page.getByRole('heading', { name: 'No agent has written yet', exact: true })).toBeVisible();

  // A browser just installed can answer that a notice is shown and hold none: wait until it holds one.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        await registration.showNotification('ready', { tag: 'ready' });
        const held = await registration.getNotifications({ tag: 'ready' });
        for (const notice of held) notice.close();
        return held.length;
      }),
    )
    .toBe(1);
  await expect.poll(shown).toEqual([]);

  // A new thread that asks nothing raises a thread notice (a question goes to the decision notice instead).
  const sent = await claude.send({ project_path: project, body: DEMO_MESSAGES.news });
  threadId = sent.thread_id;
  await expect(page.locator(`[data-thread-id="${threadId}"]`).first()).toBeVisible();
  await expect.poll(shown).toEqual([expect.objectContaining({ tag: 'plannotator-inbox', data: { thread: threadId } })]);
  expect((await shown())[0]!.title).toContain('billing-svc');
});

test("a tap on the worker's notice opens its thread in the open window", async () => {
  expect(new URL(page.url()).hash).not.toContain(threadId);
  // The person's tap: the worker's own notificationclick on the real notification it showed.
  await worker.evaluate(async () => {
    // Worker globals, which the DOM types do not name.
    const scope = self as unknown as { registration: ServiceWorkerRegistration; dispatchEvent: (event: Event) => boolean };
    const NotificationEvent = (self as unknown as { NotificationEvent: new (type: string, init: { notification: Notification }) => Event }).NotificationEvent;
    const [notification] = await scope.registration.getNotifications();
    scope.dispatchEvent(new NotificationEvent('notificationclick', { notification: notification! }));
  });
  await expect.poll(() => new URL(page.url()).hash).toContain(`thread=${threadId}`);
  await expect.poll(shown).toEqual([]);
});

test('with every Inbox page closed, a push shows its notice with its thread', async () => {
  // A blank page to speak to the browser through: no page of the Inbox stays open.
  const other = await context.newPage();
  const cdp = await context.newCDPSession(other);
  const registered = new Promise<string>((found) =>
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const own = registrations.find((r) => !r.isDeleted && r.scopeURL.startsWith(new URL(url).origin));
      if (own) found(own.registrationId);
    }),
  );
  await cdp.send('ServiceWorker.enable');
  const registrationId = await registered;
  await page.close();
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: new URL(url).origin,
    registrationId,
    data: JSON.stringify({ title: '2 waiting on you', body: 'Open the thread in Plannotator Inbox.', tag: 'plannotator-inbox-decisions', thread: threadId, badge: 2 }),
  });
  page = await context.newPage();
  await page.goto(url);
  await expect.poll(shown).toEqual([{ title: '2 waiting on you', tag: 'plannotator-inbox-decisions', data: { thread: threadId } }]);
  await other.close();
});

test('Settings says who is told with the Inbox closed, on the computer and on the phone, and what to do where a phone cannot be', async ({ browser }) => {
  // A made-up phone at an address that does not exist; nothing is written after it, so nothing is sent to it.
  const added = await page.request.post(new URL('/api/inbox/web-push', url).href, {
    data: { subscription: { endpoint: 'https://nowhere.push.apple.com/phone', keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } } },
  });
  expect(added.ok()).toBe(true);
  const shots = join(process.env.PLANNOTATOR_E2E_SHOTS_DIR ?? join(repo, '.local/proof'), 'phone-push');
  mkdirSync(shots, { recursive: true });
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
  const computer = { viewport: { width: 1900, height: 1100 }, deviceScaleFactor: 1 };
  const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: iphone };
  const looks = [
    { name: '1-computer', place: 'computer', as: computer, reads: 'Yes, while an Inbox tab is open. Your phone gets them either way.' },
    { name: '2-phone', place: 'app', as: phone, reads: 'Yes, also when the Inbox is closed.' },
    { name: '3-iphone-in-safari', place: 'tab', as: phone, reads: 'tap Share, then Add to Home Screen' },
    { name: '4-phone-http-address', place: 'http', as: phone, reads: 'only at an https:// address' },
  ] as const;
  for (const { name, place, as, reads } of looks) {
    const look = await browser.newContext({ ...as, colorScheme: 'dark', serviceWorkers: 'allow' });
    await look.grantPermissions(['notifications'], { origin: new URL(url).origin });
    await look.addInitScript((at) => {
      // The sidebar closed, as the person keeps it.
      document.cookie = 'plannotator-inbox-sidebar-open=false; path=/';
      try {
        localStorage.setItem('plannotator-inbox-sidebar-open', 'false');
      } catch {}
      if (at === 'computer') return;
      // What an iPhone's page finds: push in the home-screen app (the made-up phone above), no Notification in a tab.
      if (at === 'app') {
        Object.defineProperty(navigator, 'standalone', { value: true });
        PushManager.prototype.getSubscription = async () => null;
        PushManager.prototype.subscribe = async () =>
          ({ options: {}, toJSON: () => ({ endpoint: 'https://nowhere.push.apple.com/phone', keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } }) }) as unknown as PushSubscription;
        return;
      }
      Object.defineProperty(window, 'Notification', { value: undefined });
      if (at === 'http') Object.defineProperty(window, 'isSecureContext', { value: false });
    }, place);
    const at = await look.newPage();
    await at.goto(`${url}#settings/general`);
    const block = at.locator('[data-settings-notifications]');
    await expect(block).toContainText(reads);
    await expect(block.getByRole('switch', { name: place === 'computer' ? 'Desktop notifications' : 'Notifications', exact: true })).toBeVisible();
    await block.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    if (place !== 'computer') {
      await block.evaluate((el: HTMLElement) => {
        // Below the page's own header.
        el.style.scrollMarginTop = '72px';
        el.scrollIntoView({ block: 'start' });
      });
    }
    await at.waitForTimeout(400);
    await at.screenshot({ path: join(shots, `${name}.png`) });
    await look.close();
  }
});

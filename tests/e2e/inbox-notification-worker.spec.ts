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

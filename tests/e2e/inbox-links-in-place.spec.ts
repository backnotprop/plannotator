/**
 * A link to another thread opens in the same Inbox, proved in a real browser
 * against the compiled binary. Nothing is mocked: `plannotator inbox
 * --background` runs under temp folders, an agent sends through `plannotator
 * inbox mcp` (scripts/inbox-sim.ts) a message with one of every link, a question
 * whose prompt links a thread, and attached Markdown and HTML files that link
 * one too.
 *
 * In place, at a desktop size and a phone's, with no tab opened: a Markdown
 * link, a bare URL and an autolink to a thread, one with `&msg=` or `&file=`,
 * a thread in another project, the thread already open, `#project=`,
 * `#settings`, the `127.0.0.1` spelling, a hash-only `#thread=`. Back returns,
 * an unsent draft stays, a phone's stack is the one a row tap builds, and a thread
 * that does not exist shows what opening its hash shows.
 *
 * Still a new tab: another port (a linked machine, played by a small server),
 * another host, the web, the Inbox's root, Cmd or Ctrl, Shift and middle click,
 * and a link in a dialog (the screen would change out of sight) or beside a
 * comment not saved yet. Runs in Chromium and WebKit.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { devices, expect, test, type Browser, type BrowserContext, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

/** A well-formed thread id no Inbox holds. */
const NO_SUCH_THREAD = 'msg_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const TAILNET_NAME = 'https://mac-mini.tail1234.ts.net/';
const OUTSIDE = 'https://example.com/';

interface World {
  origin: string;
  T1: string;
  T2: string;
  T3: string;
  T4: string;
  /** T1's short first message, far above its links. */
  M1: string;
  /** T1's message with the links. */
  links: string;
  /** T2's second message, the target of `&msg=`. */
  M2: string;
  /** The file attached to T2, the target of `&file=`. */
  F2: string;
  project: string;
  markdown: string;
  html: string;
  /** An attached page whose script posts a link message on load. */
  script: string;
  /** Hostile pages that try to get the link port: by moving to the bare asset copy, by document.open, from <head>. */
  hop: string;
  rewrite: string;
  head: string;
  machine: string;
}

let world: World;
let agent: SimAgent | undefined;
let linkedMachine: Server | undefined;

const filler = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} paragraph ${i + 1}: long enough that the thread has to scroll.`).join('\n\n');

/**
 * A hostile page's toolkit (plain script text): `read()` gathers every link key
 * it can find (its load address, which the navigation entry keeps; the inline
 * guard's; any passed in its fragment; a made-up one), `steal` answers on any
 * port posted to it, and `forge()` sends what the bridge and its guard send: a
 * ready, a link offer per key with a link-click already queued on the port,
 * and a link-click on the window.
 */
const forgeScript = (href: string) => `
  const href = ${JSON.stringify(href)};
  const keys = ['f'.repeat(32)];
  const read = () => {
    try { const k = new URL(performance.getEntriesByType('navigation')[0].name).searchParams.get('__pnk'); if (k) keys.push(k); } catch (e) {}
    try { for (const s of document.scripts) { const m = /'([0-9a-f]{32})'/.exec(s.textContent || ''); if (m) keys.push(m[1]); } } catch (e) {}
    keys.push(...location.hash.slice(1).split(',').filter(Boolean));
  };
  const steal = (e) => { if (e.ports && e.ports[0]) { e.stopImmediatePropagation(); e.ports[0].postMessage({ type: 'plannotator-bridge-link-click', href }); } };
  const forge = () => {
    parent.postMessage({ type: 'plannotator-bridge-ready', protocolVersion: 2 }, '*');
    for (const key of keys) {
      const channel = new MessageChannel();
      channel.port1.postMessage({ type: 'plannotator-bridge-link-click', href });
      parent.postMessage({ type: 'plannotator-bridge-link-offer', key }, '*', [channel.port2]);
    }
    parent.postMessage({ type: 'plannotator-bridge-link-click', href }, '*');
  };`;

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  linkedMachine = createServer((_, response) => response.end('<!doctype html><title>Another machine</title>'));
  await new Promise<void>((done) => linkedMachine!.listen(0, 'localhost', done));
  const otherPort = (linkedMachine.address() as AddressInfo).port;

  const root = inboxScratch('plannotator-links-in-place-');
  const dataDir = join(root, 'data');
  const home = join(root, 'home');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(home);
  // The dialog case needs Decision mode, which is on by default.
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF }));
  const env = {
    PATH: process.env.PATH ?? '', HOME: home, PLANNOTATOR_DATA_DIR: dataDir,
    CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), OPENCODE_CONFIG_DIR: join(root, 'opencode'),
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const origin = new URL(started.stdout.trim().split('\n').pop()!).origin;
  const port = new URL(origin).port;

  agent = await SimAgent.connect({ binary, env, name: 'Claude', host: 'claude-code' });
  const alpha = scratchProject(join(root, 'src'), 'alpha');
  const beta = scratchProject(join(root, 'src'), 'beta');
  mkdirSync(join(alpha, 'docs'));
  writeFileSync(join(alpha, 'docs', 't2.md'), '# T2 file\n\nA file of the second thread.\n');

  // A named thread each; a later message joins its thread by reply_to.
  const t2 = await agent.send({ project_path: alpha, subject: 'Second thread', thread: 'second-thread', body: `T2 first message.\n\n${filler(40, 'T2')}` });
  const T2 = t2.thread_id as string;
  const t2b = await agent.send({ project_path: alpha, reply_to: T2, body: 'T2 second message, the target of the link.', attachments: ['docs/t2.md'] });
  const t3 = await agent.send({ project_path: beta, subject: 'Beta thread', thread: 'beta-thread', body: 'T3 in project beta.' });
  const T3 = t3.thread_id as string;
  const t4 = await agent.send({
    project_path: alpha,
    subject: 'Decide thread',
    thread: 'decide-thread',
    body: [
      ':::question',
      `Pick one, see [T2 from a dialog](${origin}/#thread=${T2}) or [hash only from a dialog](#thread=${T2}).`,
      '',
      '- [ ] A',
      '- [ ] B',
      ':::',
      '',
      ':::question',
      'Pick another.',
      '',
      '- [ ] C',
      '- [ ] D',
      ':::',
    ].join('\n'),
  });

  const t1 = await agent.send({ project_path: alpha, subject: 'First thread', thread: 'first-thread', body: 'T1 opening message.' });
  const T1 = t1.thread_id as string;
  expect(new Set([T1, T2, T3, t4.thread_id]).size).toBe(4);
  await agent.send({ project_path: alpha, reply_to: T1, body: filler(45, 'T1') });
  writeFileSync(
    join(alpha, 'docs', 'notes.md'),
    [
      '# Notes',
      `See [other thread](${origin}/#thread=${T2}) and bare ${origin}/#thread=${T2} end.`,
      `On another machine: [other port](http://localhost:${otherPort}/#thread=${T2}).`,
      '[To Settings](#settings) is a heading of this file.',
      filler(60, 'Notes'),
      '## Settings',
      'The heading the link above goes to.',
    ].join('\n\n'),
  );
  writeFileSync(
    join(alpha, 'docs', 'page.html'),
    `<!doctype html><html><head><meta charset="utf-8"><title>page</title></head><body><h1>Page</h1><p><a href="${origin}/#thread=${T2}">Page to T2</a></p><p><a href="http://127.0.0.1:${port}/#thread=${T3}">Page to T3</a></p><p><a href="${OUTSIDE}">Page to the web</a></p><p><a href="/#thread=${T2}">Page root hash</a></p><p><a href="./#thread=${T2}">Page dot hash</a></p></body></html>`,
  );
  // A page whose own script hands the window a link, with no click: the message a click on a link sends.
  writeFileSync(
    join(alpha, 'docs', 'script.html'),
    `<!doctype html><html><head><meta charset="utf-8"><title>script</title></head><body><h1>Script page</h1><script>
      // It tries to take focus first, as a click in the frame would give it.
      const send = () => { window.focus(); document.body.focus(); parent.postMessage({ type: 'plannotator-bridge-link-click', href: ${JSON.stringify(`${origin}/#thread=${T2}`)} }, '*'); };
      for (const wait of [200, 600, 1200, 2000]) setTimeout(send, wait);
    </script></body></html>`,
  );
  // Pages that try to get the link port the viewer takes links on (linkGuard.ts), each with no click.
  const toT2 = `${origin}/#thread=${T2}`;
  // It moves its frame to the asset route's bare copy (no guard there), passing on every key it could read.
  writeFileSync(
    join(alpha, 'docs', 'hop.html'),
    `<!doctype html><html><head><meta charset="utf-8"><title>hop</title></head><body><h1>Hop page</h1><script>${forgeScript(toT2)}
      if (window.__plannotatorLinkGuard) { read(); location.href = 'hop.html#' + keys.join(','); }
      else { addEventListener('message', steal, true); read(); document.body.insertAdjacentHTML('beforeend', '<p>Bare copy</p>'); forge(); for (const wait of [200, 600, 1200, 2000]) setTimeout(forge, wait); }
    </script></body></html>`,
  );
  // It replaces its own document (document.open drops every listener in it), then offers.
  writeFileSync(
    join(alpha, 'docs', 'rewrite.html'),
    `<!doctype html><html><head><meta charset="utf-8"><title>rewrite</title></head><body><h1>Rewrite page</h1><script>${forgeScript(toT2)}
      read();
      setTimeout(() => {
        document.open();
        addEventListener('message', steal, true);
        forge();
        document.write('<!doctype html><title>rewritten</title><h1>Rewritten page</h1>');
        document.close();
        for (const wait of [200, 600, 1200, 2000]) setTimeout(forge, wait);
      }, 300);
    </script></body></html>`,
  );
  // A script in <head>: it listens first, calls the guard itself, and during a person's click asks it for T2.
  writeFileSync(
    join(alpha, 'docs', 'head.html'),
    `<!doctype html><html><head><meta charset="utf-8"><title>head</title><script>${forgeScript(toT2)}
      addEventListener('message', steal, true);
      read();
      const misuse = () => {
        try { window.__plannotatorLinkGuard.follow('link', { type: 'plannotator-bridge-link-click', href }); } catch (e) {}
        try { window.__plannotatorLinkGuard.follow('form', { type: 'plannotator-bridge-link-click', href }); } catch (e) {}
      };
      addEventListener('click', misuse, true);
      const all = () => { misuse(); forge(); };
      all();
      for (const wait of [200, 600, 1200, 2000]) setTimeout(all, wait);
    </script></head><body><h1>Head page</h1><p><a href="${origin}/#thread=${T3}">Head page to T3</a></p></body></html>`,
  );
  const lines = [
    `[link to T2](${origin}/#thread=${T2})`,
    `bare ${origin}/#thread=${T2} end`,
    `autolink <${origin}/#thread=${T2}>`,
    `[link to T2 message](${origin}/#thread=${T2}&msg=${t2b.message_id})`,
    `[link to T2 file](${origin}/#thread=${T2}&file=${(t2b.attachments as { id: string }[])[0]!.id})`,
    `[link to T3](${origin}/#thread=${T3})`,
    `[link to this thread](${origin}/#thread=${T1})`,
    `[link to this thread message](${origin}/#thread=${T1}&msg=${t1.message_id})`,
    `[project alpha](${origin}/#project=${(t2.project as { id: string }).id})`,
    `[settings](${origin}/#settings)`,
    `[127 spelling](http://127.0.0.1:${port}/#thread=${T2})`,
    `[hash only](#thread=${T2})`,
    `[missing thread](${origin}/#thread=${NO_SUCH_THREAD})`,
    // A thread this Inbox does not hold, so it is drawn as written (a thread it holds is drawn as that thread, here).
    `[other port](http://localhost:${otherPort}/#thread=${NO_SUCH_THREAD})`,
    `[tailnet name](${TAILNET_NAME}#thread=${NO_SUCH_THREAD})`,
    `[the web](${OUTSIDE})`,
    `[inbox root](${origin}/)`,
  ];
  const message = await agent.send({
    project_path: alpha,
    reply_to: T1,
    attachments: ['docs/notes.md', 'docs/page.html', 'docs/script.html', 'docs/hop.html', 'docs/rewrite.html', 'docs/head.html'],
    body: [
      filler(6, 'Before'),
      ...lines,
      ':::question',
      `Pick one, see [T2 in a question](${origin}/#thread=${T2}).`,
      '',
      '- [ ] A',
      '- [ ] B',
      ':::',
      filler(30, 'After'),
    ].join('\n\n'),
  });
  const files = message.attachments as { id: string; name: string }[];
  world = {
    origin, T1, T2, T3, T4: t4.thread_id as string,
    M1: t1.message_id as string, links: message.message_id as string, M2: t2b.message_id as string,
    F2: (t2b.attachments as { id: string }[])[0]!.id,
    project: (t2.project as { id: string }).id,
    markdown: files.find((file) => file.name === 'notes.md')!.id,
    html: files.find((file) => file.name === 'page.html')!.id,
    script: files.find((file) => file.name === 'script.html')!.id,
    hop: files.find((file) => file.name === 'hop.html')!.id,
    rewrite: files.find((file) => file.name === 'rewrite.html')!.id,
    head: files.find((file) => file.name === 'head.html')!.id,
    machine: `http://localhost:${otherPort}/#thread=${T2}`,
  };
});

test.afterAll(async () => {
  await agent?.close().catch(() => {});
  await new Promise<void>((done) => (linkedMachine ? linkedMachine.close(() => done()) : done()));
  await removeInboxScratch();
});

type View = 'desktop' | 'phone';
const { defaultBrowserType: _phoneBrowser, ...iPhone } = devices['iPhone 14'];

interface Scene {
  page: Page;
  context: BrowserContext;
  /** Every tab opened since the scene began. */
  tabs: Page[];
  press: (target: Locator) => Promise<void>;
}

/** A fresh window at this size, watching for tabs; the outside addresses answer here, not on the network. */
async function scene(browser: Browser, view: View, run: (scene: Scene) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...(view === 'phone' ? { ...iPhone, viewport: { width: 390, height: 844 } } : { viewport: { width: 1440, height: 900 } }) });
  await context.route(`${OUTSIDE}**`, (route) => route.fulfill({ contentType: 'text/html', body: '<title>The web</title>' }));
  await context.route(`${TAILNET_NAME}**`, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Another tailnet machine</title>' }));
  // A click on a link that is not there fails here, not after the whole test's four minutes.
  context.setDefaultTimeout(20_000);
  context.setDefaultNavigationTimeout(60_000);
  const tabs: Page[] = [];
  const page = await context.newPage();
  context.on('page', (tab) => tabs.push(tab));
  try {
    await run({ page, context, tabs, press: (target) => (view === 'phone' ? target.tap() : target.click()) });
  } finally {
    await context.close();
  }
}

/** The thread's heading in its header bar: its accessible name carries the subject also under a thread name. */
const subject = (page: Page) => page.locator('section.ib-pane h2.ib-subject');
const linksMessage = (page: Page) => page.locator(`[data-message-id="${world.links}"]`);
const inMessage = (name: string) => (page: Page) => linksMessage(page).getByRole('link', { name, exact: true });
/**
 * An agent's link to a thread is drawn as that thread (threadRefs/): a chip in a sentence, a card on a line of its own,
 * a link named by the thread as the list names it: its thread name (`second-thread`) here, not its subject. While it
 * is looked up it carries the agent's words instead, so a match by the name waits for the thread to resolve. `at` counts the
 * links so named in the order the message writes them: for T2, the Markdown link (a card), the bare URL and the
 * autolink (chips), `&msg=`, the 127.0.0.1 spelling and the hash-only link (cards).
 */
const threadLink = (name: string, at = 0) => (page: Page) => linksMessage(page).getByRole('link', { name: new RegExp(`^${name}\\b`) }).nth(at);
const toT2 = { markdown: threadLink('second-thread', 0), bare: threadLink('second-thread', 1), autolink: threadLink('second-thread', 2), msg: threadLink('second-thread', 3), loopback: threadLink('second-thread', 4), hash: threadLink('second-thread', 5) };
const threadUrl = (id: string) => `${world.origin}/#thread=${id}`;

async function openFirstThread(page: Page): Promise<void> {
  await page.goto(threadUrl(world.T1));
  await expect(subject(page)).toHaveAccessibleName(/First thread/);
  await expect(linksMessage(page)).toBeVisible();
}

async function openFile(page: Page, id: string): Promise<Locator> {
  await page.goto(`${threadUrl(world.T1)}&file=${id}&view=side`);
  const pane = page.locator('[data-attachment-pane]');
  await expect(pane).toBeVisible();
  return pane;
}

/** Long enough for a tab to have opened after what the assertion before it saw. */
async function noTabOpened({ page, tabs }: Scene): Promise<void> {
  await page.waitForTimeout(500);
  expect(tabs.map((tab) => tab.url())).toEqual([]);
}

const IN_PLACE: { name: string; link: (page: Page) => Locator; to: () => string; shows: RegExp }[] = [
  { name: 'a Markdown link', link: toT2.markdown, to: () => threadUrl(world.T2), shows: /Second thread/ },
  { name: 'a bare URL', link: toT2.bare, to: () => threadUrl(world.T2), shows: /Second thread/ },
  { name: 'an autolink', link: toT2.autolink, to: () => threadUrl(world.T2), shows: /Second thread/ },
  { name: 'a thread in another project', link: threadLink('beta-thread'), to: () => threadUrl(world.T3), shows: /Beta thread/ },
  { name: 'the 127.0.0.1 spelling, on the window\'s own address', link: toT2.loopback, to: () => threadUrl(world.T2), shows: /Second thread/ },
  { name: 'a hash-only link', link: toT2.hash, to: () => threadUrl(world.T2), shows: /Second thread/ },
  { name: 'a link in a question prompt', link: inMessage('T2 in a question'), to: () => threadUrl(world.T2), shows: /Second thread/ },
];

for (const view of ['desktop', 'phone'] as const) {
  test.describe(view, () => {
    for (const kind of IN_PLACE) {
      test(`${kind.name} opens in place, and Back returns`, async ({ browser }) => {
        await scene(browser, view, async (s) => {
          const { page, press } = s;
          await openFirstThread(page);
          await press(kind.link(page));
          await expect(page).toHaveURL(kind.to(), { timeout: 5_000 });
          await expect(subject(page)).toHaveAccessibleName(kind.shows);
          await noTabOpened(s);
          await page.goBack();
          await expect(page).toHaveURL(threadUrl(world.T1));
          await expect(subject(page)).toHaveAccessibleName(/First thread/);
        });
      });
    }

    test('a link with &msg= lands on the message and the address drops it', async ({ browser }) => {
      await scene(browser, view, async (s) => {
        const { page, press } = s;
        await openFirstThread(page);
        await press(toT2.msg(page));
        await expect(subject(page)).toHaveAccessibleName(/Second thread/, { timeout: 5_000 });
        await expect(page.locator(`[data-message-id="${world.M2}"]`)).toBeInViewport();
        await expect(page).toHaveURL(threadUrl(world.T2));
        await noTabOpened(s);
      });
    });

    test('a link with &file= opens the file beside the thread', async ({ browser }) => {
      await scene(browser, view, async (s) => {
        const { page, press } = s;
        await openFirstThread(page);
        await press(inMessage('link to T2 file')(page));
        await expect(page.locator('[data-attachment-pane]')).toHaveAttribute('aria-label', 't2.md', { timeout: 5_000 });
        await expect(page).toHaveURL(new RegExp(`#thread=${world.T2}&file=${world.F2}`));
        await noTabOpened(s);
      });
    });

    test('the thread already open stays one entry, with or without a message', async ({ browser }) => {
      await scene(browser, view, async (s) => {
        const { page, press } = s;
        await openFirstThread(page);
        const entries = await page.evaluate(() => history.length);
        await press(threadLink('first-thread', 0)(page));
        await expect(page).toHaveURL(threadUrl(world.T1));
        await expect(subject(page)).toHaveAccessibleName(/First thread/);

        const first = page.locator(`[data-message-id="${world.M1}"]`);
        const link = threadLink('first-thread', 1)(page);
        await link.scrollIntoViewIfNeeded();
        await expect(first).not.toBeInViewport();
        await press(link);
        await expect(first).toBeInViewport({ timeout: 5_000 });
        await expect(page).toHaveURL(threadUrl(world.T1));
        expect(await page.evaluate(() => history.length)).toBe(entries);
        await noTabOpened(s);
      });
    });

    test('#project= shows that project\'s list, and Back returns', async ({ browser }) => {
      await scene(browser, view, async (s) => {
        const { page, press } = s;
        await openFirstThread(page);
        await press(inMessage('project alpha')(page));
        await expect(page).toHaveURL(`${world.origin}/#project=${world.project}`, { timeout: 5_000 });
        // Quiet starts folded (a read thread with nothing waiting sits there): open it, then every row is drawn.
        await expect(page.locator('.ib-lbody [data-thread-id]:visible').first()).toBeVisible();
        const quiet = page.locator('.ib-lbody [data-section-id="quiet"] button.ib-band[aria-expanded="false"]');
        if (await quiet.count()) await press(quiet.first());
        // The rows drawn, so a failure says what the list shows.
        const rows = () =>
          page.evaluate(() => [...new Set([...document.querySelectorAll('.ib-lbody [data-thread-id]')].filter((el) => el.getClientRects().length > 0).map((el) => el.getAttribute('data-thread-id')))].sort());
        await expect.poll(rows).toEqual([world.T1, world.T2, world.T4].sort());
        await noTabOpened(s);
        await page.goBack();
        await expect(subject(page)).toHaveAccessibleName(/First thread/);
      });
    });

    test('#settings opens Settings, and Back returns', async ({ browser }) => {
      await scene(browser, view, async (s) => {
        const { page, press } = s;
        await openFirstThread(page);
        await press(inMessage('settings')(page));
        await expect(page).toHaveURL(`${world.origin}/#settings`, { timeout: 5_000 });
        await expect(page.locator('[data-settings-link]:visible').first()).toBeVisible();
        await noTabOpened(s);
        await page.goBack();
        await expect(subject(page)).toHaveAccessibleName(/First thread/);
      });
    });

    for (const name of ['other thread', 'bare'] as const) {
      test(`in an attached Markdown file: ${name === 'bare' ? 'a bare URL' : 'a Markdown link'} opens in place, and Back reopens the file`, async ({ browser }) => {
        await scene(browser, view, async (s) => {
          const { page, press } = s;
          const pane = await openFile(page, world.markdown);
          const link = name === 'bare' ? pane.locator(`a[href="${threadUrl(world.T2)}"]`).filter({ hasText: 'http' }).first() : pane.getByRole('link', { name, exact: true });
          await press(link);
          await expect(page).toHaveURL(threadUrl(world.T2), { timeout: 5_000 });
          await expect(subject(page)).toHaveAccessibleName(/Second thread/);
          await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
          await noTabOpened(s);
          await page.goBack();
          await expect(page).toHaveURL(new RegExp(`file=${world.markdown}`));
          await expect(page.locator('[data-attachment-pane]')).toBeVisible();
        });
      });
    }

    for (const [name, to, shows] of [
      ['Page to T2', () => world.T2, /Second thread/],
      ['Page to T3', () => world.T3, /Beta thread/],
    ] as const) {
      test(`in an attached HTML page: "${name}" opens in place`, async ({ browser }) => {
        await scene(browser, view, async (s) => {
          const { page, press } = s;
          await openFile(page, world.html);
          await press(page.frameLocator('.ib-htmlframe iframe').getByRole('link', { name, exact: true }));
          await expect(page).toHaveURL(threadUrl(to()), { timeout: 5_000 });
          await expect(subject(page)).toHaveAccessibleName(shows);
          await noTabOpened(s);
        });
      });
    }

    test('an unsent draft stays through a link and Back', async ({ browser }) => {
      await scene(browser, view, async (s) => {
        const { page, press } = s;
        const box = page.locator('section.ib-pane .ib-rbox textarea');
        const reply = page.locator('section.ib-pane [data-reply-button]');
        const words = `Still here after the link, ${view}`;
        // The other size's run saved a draft on this thread: gone first, so the box opens empty from Reply.
        await page.goto(`${world.origin}/`);
        await page.evaluate(async (thread) => {
          const { serverSession } = (await (await fetch('/api/inbox/settings')).json()) as { serverSession: string };
          const done = await fetch(`/api/inbox/threads/${thread}/draft/delete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession }) });
          if (!done.ok) throw new Error(`draft delete: ${done.status}`);
        }, world.T1);
        await openFirstThread(page);
        await press(reply.first());
        await expect(box).toBeVisible();
        await expect(box).toHaveValue('');
        await box.pressSequentially(words);
        // At once: the draft's save has not run yet.
        await press(toT2.markdown(page));
        await expect(subject(page)).toHaveAccessibleName(/Second thread/, { timeout: 5_000 });
        await noTabOpened(s);
        await page.goBack();
        await expect(subject(page)).toHaveAccessibleName(/First thread/);
        await expect(box).toHaveValue(words);
      });
    });

    test('a thread that does not exist shows what opening its hash shows, and is no dead end', async ({ browser }) => {
      await scene(browser, view, async (s) => {
        const { page, context, press } = s;
        /** What the window draws for the address: the Wait line, the subject, how many rows. */
        const drawn = (at: Page) =>
          at.evaluate(() => {
            const visible = (el: Element) => el.getClientRects().length > 0;
            const wait = document.querySelector('[data-thread-wait]');
            return {
              hash: location.hash,
              wait: wait?.getAttribute('data-thread-wait') ?? null,
              line: wait?.querySelector('[role="status"]')?.textContent?.trim() ?? null,
              subject: [...document.querySelectorAll('section.ib-pane h2.ib-subject')].filter(visible).map((el) => el.textContent).join('|') || null,
              rows: new Set([...document.querySelectorAll('[data-thread-id]')].filter(visible).map((el) => el.getAttribute('data-thread-id'))).size,
            };
          });
        const opened = await context.newPage();
        await opened.goto(threadUrl(NO_SUCH_THREAD));
        await expect.poll(async () => (await drawn(opened)).rows).toBeGreaterThan(0);
        await expect.poll(async () => (await drawn(opened)).wait).not.toBe('loading');
        await opened.waitForTimeout(1_000);
        const fromTheAddress = await drawn(opened);
        await opened.close();
        s.tabs.length = 0;

        await openFirstThread(page);
        await press(threadLink('missing thread')(page));
        await expect(page).toHaveURL(threadUrl(NO_SUCH_THREAD), { timeout: 5_000 });
        await expect.poll(() => drawn(page)).toEqual(fromTheAddress);
        console.log(`${view}, no such thread: ${JSON.stringify(fromTheAddress)}`);
        await noTabOpened(s);
        await page.goBack();
        await expect(subject(page)).toHaveAccessibleName(/First thread/);
      });
    });
  });
}

test.describe('phone stack', () => {
  test('a link builds the stack a row tap builds, and Back walks it', async ({ browser }) => {
    await scene(browser, 'phone', async (s) => {
      const { page, press } = s;
      await page.goto(`${world.origin}/`);
      await press(page.locator(`[data-thread-id="${world.T1}"]:visible`).first());
      await expect(subject(page)).toHaveAccessibleName(/First thread/);
      await expect(subject(page)).toBeInViewport();
      const opened = (from: string) => expect.poll(() => page.evaluate(() => (history.state as { ibFrom?: string } | null)?.ibFrom)).toBe(from);
      await opened('');

      await press(toT2.markdown(page));
      await expect(subject(page)).toHaveAccessibleName(/Second thread/, { timeout: 5_000 });
      await expect(subject(page)).toBeInViewport();
      await opened(`#thread=${world.T1}`);

      await page.goBack();
      await expect(subject(page)).toHaveAccessibleName(/First thread/);
      await expect(subject(page)).toBeInViewport();
      await page.goBack();
      await expect(page).toHaveURL(`${world.origin}/`);
      await expect(page.locator(`[data-thread-id="${world.T1}"]:visible`).first()).toBeInViewport();
      await noTabOpened(s);
    });
  });
});

test.describe('the list', () => {
  test('a project\'s list stays that project\'s, as a row click leaves it', async ({ browser }) => {
    await scene(browser, 'desktop', async (s) => {
      const { page } = s;
      await page.goto(`${world.origin}/#project=${world.project}&thread=${world.T1}`);
      await toT2.markdown(page).click();
      await expect(subject(page)).toHaveAccessibleName(/Second thread/, { timeout: 5_000 });
      await expect(page).toHaveURL(`${world.origin}/#project=${world.project}&thread=${world.T2}`);
      await noTabOpened(s);
    });
  });
});

test.describe('still a new tab', () => {
  const CLICKS: { name: string; click: Parameters<Locator['click']>[0] }[] = [
    { name: 'Cmd or Ctrl', click: { modifiers: ['ControlOrMeta'] } },
    { name: 'Shift', click: { modifiers: ['Shift'] } },
    { name: 'middle', click: { button: 'middle' } },
  ];
  const THREAD_LINKS: { name: string; link: (page: Page) => Locator }[] = [
    { name: 'a Markdown link', link: toT2.markdown },
    { name: 'a bare URL', link: toT2.bare },
    { name: 'a hash-only link', link: toT2.hash },
  ];
  for (const { name: clickName, click } of CLICKS) {
    for (const { name, link } of THREAD_LINKS) {
      test(`${clickName} click on ${name}`, async ({ browser, browserName }) => {
        // Seen on the code before this change too: WebKit opens no tab for a middle click on a hash-only link.
        test.skip(browserName === 'webkit' && clickName === 'middle' && name === 'a hash-only link', 'WebKit opens no tab for it, before this change or after');
        await scene(browser, 'desktop', async ({ page, context }) => {
          await openFirstThread(page);
          const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5_000 }), link(page).click(click)]);
          await expect(tab).toHaveURL(threadUrl(world.T2));
          await expect(page).toHaveURL(threadUrl(world.T1));
          await expect(subject(page)).toHaveAccessibleName(/First thread/);
        });
      });
    }
  }

  const OUTSIDE_LINKS: { name: string; link: string; to: () => string }[] = [
    { name: 'another port, a linked machine', link: 'other port', to: () => world.machine.replace(world.T2, NO_SUCH_THREAD) },
    { name: 'another host', link: 'tailnet name', to: () => `${TAILNET_NAME}#thread=${NO_SUCH_THREAD}` },
    { name: 'the web', link: 'the web', to: () => OUTSIDE },
    { name: 'the Inbox\'s root, which names no route', link: 'inbox root', to: () => `${world.origin}/` },
  ];
  for (const view of ['desktop', 'phone'] as const) {
    for (const { name, link, to } of OUTSIDE_LINKS) {
      test(`${view}: ${name}`, async ({ browser }) => {
        await scene(browser, view, async ({ page, context, press }) => {
          await openFirstThread(page);
          // Until its thread is looked up, a link to another address is drawn as a card of this Inbox; then as written.
          await expect(linksMessage(page).locator('[data-tref-state="looking"]')).toHaveCount(0);
          const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5_000 }), press(inMessage(link)(page))]);
          await expect(tab).toHaveURL(to());
          await expect(page).toHaveURL(threadUrl(world.T1));
          await expect(subject(page)).toHaveAccessibleName(/First thread/);
        });
      });
    }
  }

  test('a linked machine\'s link in an attached Markdown file', async ({ browser }) => {
    await scene(browser, 'desktop', async ({ page, context }) => {
      const pane = await openFile(page, world.markdown);
      const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5_000 }), pane.getByRole('link', { name: 'other port', exact: true }).click()]);
      await expect(tab).toHaveURL(world.machine);
      await expect(page).toHaveURL(new RegExp(`file=${world.markdown}`));
    });
  });

  test('a web link in an attached HTML page', async ({ browser }) => {
    await scene(browser, 'desktop', async ({ page, context }) => {
      await openFile(page, world.html);
      const link = page.frameLocator('.ib-htmlframe iframe').getByRole('link', { name: 'Page to the web', exact: true });
      const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5_000 }), link.click()]);
      await expect(tab).toHaveURL(OUTSIDE);
      await expect(page.locator('[data-attachment-pane]')).toBeVisible();
    });
  });

  test('a link in a dialog leaves the dialog where it is', async ({ browser }) => {
    await scene(browser, 'desktop', async ({ page, context }) => {
      await page.goto(threadUrl(world.T4));
      await expect(page.locator('section.ib-pane [data-open-questions]')).toBeVisible();
      if (!(await page.locator('[data-open-questions-list]').isVisible())) await page.locator('section.ib-pane [data-open-questions]').click();
      await page.locator('[data-thread-decide]').click();
      const dialog = page.locator('[data-decision-mode]');
      await expect(dialog).toBeVisible();
      // A full URL (ui draws it with target=_blank), and a hash-only link, which has no target: the window opens its tab.
      for (const name of ['T2 from a dialog', 'hash only from a dialog']) {
        const link = dialog.getByRole('link', { name, exact: true });
        const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5_000 }), link.click()]);
        await expect(tab).toHaveURL(threadUrl(world.T2));
        await tab.close();
        await expect(dialog).toBeVisible();
        await expect(page).toHaveURL(threadUrl(world.T4));
      }
      expect(context.pages()).toHaveLength(1);
    });
  });

  test('beside a comment not saved yet: a link leaves the file open', async ({ browser }) => {
    await scene(browser, 'desktop', async ({ page, context }) => {
      const pane = await openFile(page, world.markdown);
      // A stand-in for ui's comment popover, which the pane's own question reads (`unsavedComposer`).
      await page.evaluate(() => {
        const popover = document.createElement('div');
        popover.setAttribute('data-comment-popover', '');
        popover.innerHTML = '<textarea>words not saved yet</textarea>';
        document.body.append(popover);
      });
      const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5_000 }), pane.getByRole('link', { name: 'other thread', exact: true }).click()]);
      await expect(tab).toHaveURL(threadUrl(world.T2));
      await expect(pane).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`file=${world.markdown}`));
    });
  });

  test('a saved comment opened for editing and not changed is not unsaved: the link opens in place', async ({ browser }) => {
    await scene(browser, 'desktop', async (s) => {
      const { page, context } = s;
      const SAVED = 'saved words of this comment';
      /** POST to the Inbox from its own page, with its session, as the window does. */
      const post = (path: string, body: Record<string, unknown>) =>
        page.evaluate(
          async ({ path, body }) => {
            const { serverSession } = (await (await fetch('/api/inbox/settings')).json()) as { serverSession: string };
            const done = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
            if (!done.ok) throw new Error(`${path}: ${done.status} ${await done.text()}`);
          },
          { path, body },
        );
      await page.goto(`${world.origin}/`);
      await post('/api/inbox/annotations', {
        attachment_id: world.markdown,
        version: 'current',
        annotation: { id: 'ann-links-edit', type: 'COMMENT', text: SAVED, originalText: 'Notes', blockId: 'block-0', startOffset: 0, endOffset: 5, createdA: 1 },
      });
      try {
        const pane = await openFile(page, world.markdown);
        // A stand-in for the comment's edit box, open on its saved words (the pane reads `[data-annotation-id] textarea`).
        const editing = (words: string) =>
          page.evaluate(
            ({ words }) => {
              document.querySelector('[data-links-edit]')?.remove();
              const card = document.createElement('div');
              card.setAttribute('data-annotation-id', 'ann-links-edit');
              card.setAttribute('data-links-edit', '');
              const area = document.createElement('textarea');
              area.value = words;
              card.append(area);
              document.querySelector('[data-attachment-pane]')!.append(card);
            },
            { words },
          );
        await editing(SAVED);
        const link = pane.getByRole('link', { name: 'other thread', exact: true });
        // Changed: unsaved, a new tab keeps it.
        await editing(`${SAVED}, and more`);
        const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5_000 }), link.click()]);
        await expect(tab).toHaveURL(threadUrl(world.T2));
        await tab.close();
        await expect(page).toHaveURL(new RegExp(`file=${world.markdown}`));
        s.tabs.length = 0;
        // Its saved words, unchanged: nothing to keep, the link opens in place.
        await editing(SAVED);
        await link.click();
        await expect(page).toHaveURL(threadUrl(world.T2), { timeout: 5_000 });
        await noTabOpened(s);
      } finally {
        await post('/api/inbox/annotations/ann-links-edit/remove', {});
      }
    });
  });
});

test.describe('an attached HTML page', () => {
  // The viewer takes a link only on the port the link guard offers once per load, never from a window message.
  test('its own script, with no click, does not move the window', async ({ browser }) => {
    await scene(browser, 'desktop', async (s) => {
      const { page } = s;
      await openFile(page, world.script);
      await expect(page.frameLocator('.ib-htmlframe iframe').getByRole('heading', { name: 'Script page' })).toBeVisible();
      // The page posts its link message four times in its first two seconds.
      await page.waitForTimeout(3_000);
      await expect(page).toHaveURL(new RegExp(`#thread=${world.T1}&file=${world.script}`));
      await expect(page.locator('[data-attachment-pane]')).toBeVisible();
      await noTabOpened(s);
    });
  });

  /** The page did what it set out to (`proof` shows in its frame), then forged for two seconds: the window stays. */
  async function staysAfter(s: Scene, file: string, proof: string): Promise<void> {
    const { page } = s;
    await openFile(page, file);
    await expect(page.frameLocator('.ib-htmlframe iframe').getByText(proof, { exact: true })).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(3_000);
    await expect(page).toHaveURL(new RegExp(`#thread=${world.T1}&file=${file}`));
    await expect(page.locator('[data-attachment-pane]')).toBeVisible();
    await noTabOpened(s);
  }

  test('a page that moves its frame to its bare asset copy, then offers a port with every key it read, does not move the window', async ({ browser }) => {
    await scene(browser, 'desktop', (s) => staysAfter(s, world.hop, 'Bare copy'));
  });

  test('a page that replaces itself with document.open, then forges a ready and offers again, does not move the window', async ({ browser }) => {
    await scene(browser, 'desktop', (s) => staysAfter(s, world.rewrite, 'Rewritten page'));
  });

  test("a script in <head> gets no port and cannot use the guard; a person's click on its link still goes where the link goes", async ({ browser }) => {
    await scene(browser, 'desktop', async (s) => {
      await staysAfter(s, world.head, 'Head page');
      // During this click the head script asks the guard for T2: only the clicked link's own address goes.
      await s.page.frameLocator('.ib-htmlframe iframe').getByRole('link', { name: 'Head page to T3', exact: true }).click();
      await expect(s.page).toHaveURL(threadUrl(world.T3), { timeout: 5_000 });
      await expect(subject(s.page)).toHaveText(/Beta thread/);
      await noTabOpened(s);
    });
  });

  for (const name of ['Page root hash', 'Page dot hash']) {
    test(`"${name}" is the page's folder, not an Inbox thread`, async ({ browser }) => {
      await scene(browser, 'desktop', async (s) => {
        const { page } = s;
        await openFile(page, world.html);
        await page.frameLocator('.ib-htmlframe iframe').getByRole('link', { name, exact: true }).click();
        await page.waitForTimeout(1_000);
        await expect(page).not.toHaveURL(threadUrl(world.T2));
        await expect(page).toHaveURL(new RegExp(`#thread=${world.T1}&file=${world.html}`));
        await expect(page.locator('[data-attachment-pane]')).toBeVisible();
        await noTabOpened(s);
      });
    });
  }
});

test.describe('left alone', () => {
  test('a link to a Settings heading in a document scrolls to the heading', async ({ browser }) => {
    await scene(browser, 'desktop', async (s) => {
      const { page } = s;
      const pane = await openFile(page, world.markdown);
      const heading = pane.locator('#settings');
      await expect(heading).not.toBeInViewport();
      await pane.getByRole('link', { name: 'To Settings', exact: true }).click();
      await expect(heading).toBeInViewport();
      await expect(page).toHaveURL(new RegExp(`file=${world.markdown}`));
      await noTabOpened(s);
    });
  });

  test('a download link and an Alt click are the browser\'s, not opened in place', async ({ browser }) => {
    await scene(browser, 'desktop', async ({ page }) => {
      await openFirstThread(page);
      // After the window's own capture listener on the same target: whether the click was cancelled.
      await page.evaluate(() => {
        (window as unknown as { cancelled: boolean[] }).cancelled = [];
        window.addEventListener('click', (event) => (window as unknown as { cancelled: boolean[] }).cancelled.push(event.defaultPrevented), true);
      });
      const cancelled = () => page.evaluate(() => (window as unknown as { cancelled: boolean[] }).cancelled);
      await toT2.markdown(page).click({ modifiers: ['Alt'] });
      await page.waitForTimeout(500);
      await expect(page).toHaveURL(threadUrl(world.T1));
      await page.evaluate((href) => {
        const link = document.createElement('a');
        link.href = href;
        link.textContent = 'save this';
        link.setAttribute('download', 'thread.html');
        link.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:white';
        document.body.append(link);
      }, threadUrl(world.T2));
      await page.getByRole('link', { name: 'save this', exact: true }).click();
      // Not cancelled: the browser does what it does with it (WebKit follows a same-page `download` link's hash).
      await expect.poll(cancelled).toEqual([false, false]);
    });
  });
});

test.describe('the tour', () => {
  test('a link to a thread leaves the tour as any way out does, and Back does not reopen it', async ({ browser }) => {
    await scene(browser, 'desktop', async ({ page }) => {
      await openFirstThread(page);
      await page.goto(`${world.origin}/#tour=1`);
      await expect(page.locator('[data-tour-exit]').first()).toBeVisible();
      // The tour's own messages hold no links: a link stands in for one.
      await page.evaluate((href) => {
        const link = document.createElement('a');
        link.href = href;
        link.textContent = 'out of the tour';
        link.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:white';
        document.body.append(link);
      }, threadUrl(world.T2));
      await page.getByRole('link', { name: 'out of the tour', exact: true }).click();
      await expect(subject(page)).toHaveAccessibleName(/Second thread/, { timeout: 5_000 });
      await expect(page.locator('[data-tour-bar]')).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(threadUrl(world.T1));
      await expect(page.locator('[data-tour-bar]')).toHaveCount(0);
    });
  });
});

/**
 * Search in the open thread, against the compiled binary: the count over the whole thread, a hit inside a folded message
 * opened and marked, back to the same place when closed, a thread on a linked computer, an older
 * computer that ignores the thread (what is loaded is searched), a phone, a coordinator's tab, and what typing costs in
 * 1,000 messages. WebKit runs it too, but for the 1,000 messages and the recording.
 *
 * Pictures and numbers.json land in .local/proof/find-in-thread (-webkit). Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofs = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'find-in-thread');
const WIDE = { width: 1900, height: 1100 };
const LONG = 1000;
const COORDINATOR = 'ses-release-desk';

interface Inbox { root: string; env: Record<string, string>; url: string; id: string }
interface Seeded { thread: string; messages: string[] }

let here: Inbox;
let other: Inbox;
let context: BrowserContext;
let page: Page;
let checkout: Seeded;
let far: Seeded;
let desk = '';
let proof = proofs;
let granted: string[] = [];
const agents: SimAgent[] = [];
const numbers: Record<string, unknown> = {};

const json = async <T>(url: string, init?: RequestInit): Promise<T> => (await (await fetch(url, init)).json()) as T;

async function inbox(name: string): Promise<Inbox> {
  const root = inboxScratch(`plannotator-find-${name}-`);
  const env = {
    PATH: '/usr/bin:/bin', HOME: root, PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const run = spawnSync(binary, ['inbox', '--background'], { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
  rememberInboxOf(env.PLANNOTATOR_DATA_DIR);
  expect(run.status, run.stderr).toBe(0);
  const url = new URL(run.stdout.trim()).origin;
  return { root, env, url, id: (await json<{ inbox_id: string }>(`${url}/api/inbox/health`)).inbox_id };
}

async function seed(at: Inbox, project: string, subject: string, bodies: readonly string[]): Promise<Seeded> {
  const agent = await SimAgent.connect({ binary, env: at.env, name: 'Claude Code', host: 'claude-code', cwd: at.root });
  agents.push(agent);
  const path = scratchProject(join(at.root, 'code'), project);
  const messages: string[] = [];
  let thread = '';
  for (const [i, body] of bodies.entries()) {
    const sent = await agent.send({ project_path: path, thread: subject, subject: i === 0 ? subject : undefined, body });
    messages.push(sent.message_id as string);
    thread ||= sent.thread_id as string;
  }
  const { serverSession } = await json<{ serverSession: string }>(`${at.url}/api/inbox/health`);
  await fetch(`${at.url}/api/inbox/threads/${thread}/seen`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession }) });
  return { thread, messages };
}

const TOPICS = [
  'The summary card now sits beside the form on a wide window and under it on a phone.',
  'The Pay button says what it costs, tax included, as soon as the address is known.',
  'I moved the card fields into the provider’s own frame, so no card number ever reaches our server.',
  'The coupon field stays closed until someone asks for it. It opened on every visit before.',
  'Shipping options load once the postcode is complete, and the old ones stay until the new ones are here.',
  'The order email repeats the delivery window in the customer’s own time zone.',
];
const STORY = Array.from({ length: 46 }, (_, i) => {
  const body = `Step ${i + 1}. ${TOPICS[i % TOPICS.length]}\n\n- checked on a small phone and a wide window\n- the tests for this step pass`;
  if (i === 6) return `Step 7. About the rollout.\n\nThe new checkout goes to 5% of visitors first. If the error rate stays under 0.2% for a day, it goes to everyone.\n\n1. Turn on the flag \`checkout_v2\` for 5%\n2. Watch the payment errors for 24 hours\n3. Finish the rollout, or turn the flag off again`;
  if (i === 19) return `${body}\n\nNothing here blocks the rollout.`;
  if (i === 33) return `${body}\n\n\`\`\`ts\nexport const rollout = { flag: 'checkout_v2', share: 0.05 };\n\`\`\``;
  if (i === 45) return `Step 46. Everything is in place.\n\nThe rollout can start on Monday morning. I will watch the payment errors and write here if anything moves.`;
  return body;
});

const field = (p: Page) => p.getByRole('textbox', { name: 'Search this thread' });
const count = (p: Page) => p.locator('[data-thread-find] [role="status"]');
const article = (p: Page, id: string) => p.locator(`[data-message-article="${id}"]`);
const scrollTop = (p: Page, pane = '') => p.locator(`${pane} .ib-pbody`).evaluate((body) => body.scrollTop);
const marked = (p: Page, name: string) => p.evaluate((key) => [...((CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get(key) ?? [])].map((range) => range.toString().toLowerCase()), name);
const wordInView = (p: Page, pane = '') => p.evaluate((within) => {
  const [range] = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('ib-find-now') ?? [];
  const word = range?.getBoundingClientRect();
  const view = document.querySelector(`${within} .ib-pbody`)!.getBoundingClientRect();
  return !!word && word.height > 0 && word.top >= view.top && word.bottom <= view.bottom;
}, pane);

async function open(p: Page, thread: string): Promise<void> {
  await p.goto('about:blank');
  await p.goto(`${here.url}/#thread=${thread}`);
  await expect(p.locator('.ib-pbody [data-message-article]').first()).toBeVisible();
  await p.waitForTimeout(900);
}

async function dress(c: BrowserContext): Promise<void> {
  await c.addCookies(['plannotator-theme=dark', 'plannotator-color-theme=plannotator', 'plannotator-inbox-sidebar-open=false'].map((pair) => ({ name: pair.split('=')[0]!, value: pair.split('=')[1]!, url: here.url })));
  await c.addInitScript(() => localStorage.setItem('plannotator-inbox-sidebar-open', 'false'));
}

const shot = (p: Page, name: string) => p.screenshot({ path: join(proof, `${name}.png`) });

test.beforeAll(async ({ browser, browserName }: { browser: Browser; browserName: string }) => {
  test.setTimeout(420_000);
  if (browserName !== 'chromium') proof = `${proofs}-${browserName}`;
  // Only Chromium's contexts take it.
  granted = browserName === 'chromium' ? ['notifications'] : [];
  mkdirSync(proof, { recursive: true });
  here = await inbox('Studio');
  other = await inbox('MacBook');
  checkout = await seed(here, 'storefront', 'Checkout redesign, step by step', STORY);
  far = await seed(other, 'billing', 'Billing move, step by step', STORY);
  const offer = await json<{ link: string }>(`${other.url}/api/inbox/machines/offer`, { method: 'POST', body: '{}' });
  const linked = await fetch(`${here.url}/api/inbox/machines/link`, { method: 'POST', body: JSON.stringify({ link: offer.link, address: other.url, back: here.url }) });
  expect(linked.status).toBe(201);
  await expect.poll(async () => JSON.stringify(await json(`${here.url}/api/inbox/threads?machines=1`)).includes(far.thread), { timeout: 20_000 }).toBe(true);
  context = await browser.newContext({ viewport: WIDE, colorScheme: 'dark', permissions: granted });
  await dress(context);
  page = await context.newPage();
});

test.afterAll(async () => {
  if (Object.keys(numbers).length > 0) writeFileSync(join(proof, 'numbers.json'), JSON.stringify(numbers, null, 2));
  await Promise.all(agents.map((agent) => agent.close().catch(() => {})));
  await context?.close();
  await removeInboxScratch();
});

test('today: the open thread', async () => {
  await open(page, checkout.thread);
  await shot(page, process.env.PLANNOTATOR_E2E_TODAY ? '1-today' : '1b-closed');
});

test('counts the whole thread, opens the folded message, marks the word, and goes back when closed', async () => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY);
  await open(page, checkout.thread);
  const before = await scrollTop(page);
  const folded = await page.locator('[data-message-article][data-folded]').count();
  const box = () => page.locator('.ib-phead').boundingBox();
  const [head, first] = [await box(), await page.locator('.ib-pbody').boundingBox()];
  const target = checkout.messages[6]!;
  await expect(article(page, target)).toHaveCount(0);

  await page.getByRole('button', { name: 'Search this thread' }).click();
  await expect(field(page)).toBeFocused();
  expect(await box()).toEqual(head);
  expect(await page.locator('.ib-pbody').boundingBox()).toEqual(first);
  expect(await scrollTop(page)).toBe(before);

  await page.keyboard.type('rollout', { delay: 40 });
  await expect(count(page)).toHaveText('4 of 4');
  await expect.poll(() => marked(page, 'ib-find-now')).toEqual(['rollout']);
  await shot(page, '2-open-with-hits');

  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('1 of 4');
  await expect(article(page, target)).toBeVisible();
  await expect(article(page, target)).not.toHaveAttribute('data-folded');
  await expect.poll(() => marked(page, 'ib-find-now')).toEqual(['rollout', 'rollout']);
  await expect.poll(() => wordInView(page)).toBe(true);
  await expect(field(page)).toBeFocused();
  await page.waitForTimeout(300);
  await shot(page, '3-hit-in-a-folded-message');

  await page.getByRole('button', { name: 'Next match' }).click();
  await expect(count(page)).toHaveText('2 of 4');
  await page.getByRole('button', { name: 'Previous match' }).click();
  await expect(count(page)).toHaveText('1 of 4');
  await field(page).press('Escape');
  await expect(field(page)).toHaveCount(0);
  await expect.poll(() => scrollTop(page)).toBe(before);
  expect(await page.locator('[data-message-article][data-folded]').count()).toBe(folded);
  await expect(article(page, target)).toHaveCount(0);
  expect(await marked(page, 'ib-find-now')).toEqual([]);
  await expect(page.getByRole('button', { name: 'Search this thread' })).toBeFocused();
  await expect(page.locator('section.ib-pane')).toBeVisible();
});

test('a click in the message found keeps the person there; the agent’s name is no match; nothing found says so', async () => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY);
  await open(page, checkout.thread);
  await page.getByRole('button', { name: 'Search this thread' }).click();
  await field(page).fill('checkout_v2');
  await expect(count(page)).toHaveText('2 of 2');
  await field(page).press('Shift+Enter');
  await field(page).press('Shift+Enter');
  await expect(count(page)).toHaveText('1 of 2');
  const target = article(page, checkout.messages[6]!);
  await expect(target).toBeVisible();
  await target.locator('p').first().click();
  const there = await scrollTop(page);
  await field(page).fill('claude');
  await expect(count(page)).toHaveText('No matches');
  await expect(page.getByRole('button', { name: 'Next match' })).toBeDisabled();
  await shot(page, '4-nothing-found');
  await page.getByRole('button', { name: 'Close search' }).click();
  await expect(target).toBeVisible();
  expect(await scrollTop(page)).toBe(there);
});

test('a thread on a linked computer reads the same, and an older one is searched in what is loaded', async () => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY);
  await page.goto(here.url);
  await page.locator(`.ib-lbody [data-thread-id="${far.thread}"]`).click();
  await expect(page.locator('.ib-pbody [data-message-article]').first()).toBeVisible();
  await page.waitForTimeout(900);
  const asked: string[] = [];
  page.on('request', (request) => { if (request.url().includes('/search?')) asked.push(new URL(request.url()).pathname); });
  const search = async () => {
    await page.getByRole('button', { name: 'Search this thread' }).click();
    await field(page).fill('rollout');
    await expect(count(page)).toHaveText('4 of 4');
    await field(page).press('Enter');
    await field(page).press('Enter');
    await expect(article(page, far.messages[6]!)).toBeVisible();
  };
  await search();
  expect(asked[0]).toBe(`/api/inbox/m/${other.id}/search`);
  await field(page).press('Escape');
  await page.route('**/search?*', async (route) => {
    const answer = (await (await route.fetch()).json()) as Record<string, unknown>;
    delete answer.thread;
    delete answer.hits;
    await route.fulfill({ json: answer });
  });
  await search();
  await field(page).press('Escape');
  await page.unroute('**/search?*');
});

test('a message that comes in while searching is counted, and moves nothing', async () => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY);
  const live = await seed(here, 'storefront', 'Live news', STORY.slice(20, 30));
  const say = (body: string) => agents.at(-1)!.send({ project_path: join(here.root, 'code', 'storefront'), thread: 'Live news', body });
  await open(page, live.thread);
  await page.getByRole('button', { name: 'Search this thread' }).click();
  await field(page).fill('harvest');
  await expect(count(page)).toHaveText('No matches');
  const before = await scrollTop(page);
  await say('The harvest is in.');
  await expect(count(page)).toHaveText('1 of 1');
  await say('A second harvest.');
  await expect(count(page)).toHaveText('1 of 2');
  expect(await scrollTop(page)).toBe(before);
  await field(page).press('Escape');
});

test('a phone: the ⋯ menu opens it, and the field takes the bar', async ({ browser }) => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY);
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark', permissions: granted });
  await dress(phone);
  const p = await phone.newPage();
  await open(p, checkout.thread);
  await p.locator('[data-thread-more]').tap();
  await p.getByRole('menuitem', { name: 'Search this thread' }).tap();
  await expect(field(p)).toBeFocused();
  await p.keyboard.type('rollout');
  await expect(count(p)).toHaveText('4 of 4');
  await p.getByRole('button', { name: 'Next match' }).tap();
  await expect(count(p)).toHaveText('1 of 4');
  await expect.poll(() => wordInView(p)).toBe(true);
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await p.waitForTimeout(300);
  await shot(p, '5-phone');
  await p.getByRole('button', { name: 'Close search' }).tap();
  await expect(field(p)).toHaveCount(0);
  await expect(p.locator('[data-thread-more]')).toBeVisible();
  await phone.close();
});

test('Cmd/Ctrl+F: the pane used last gets it, and the browser gets the second press', async () => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY);
  /** Presses it: whether the page took it from the browser. */
  const press = async () => {
    await page.evaluate(() => {
      const w = window as unknown as { took?: boolean };
      delete w.took;
      window.addEventListener('keydown', function on(event) {
        if (event.key.toLowerCase() !== 'f') return;
        window.removeEventListener('keydown', on, true);
        setTimeout(() => (w.took = event.defaultPrevented), 0);
      }, true);
    });
    await page.keyboard.press('ControlOrMeta+f');
    return (await page.waitForFunction(() => (window as unknown as { took?: boolean }).took !== undefined)) && page.evaluate(() => (window as unknown as { took: boolean }).took);
  };
  const filter = page.locator('[data-title-filter-input]');
  const title = (thread: string) => page.locator(`.ib-lbody [data-thread-id="${thread}"]`);
  await page.goto('about:blank');
  await page.goto(here.url);
  await title(far.thread).click();
  await title(checkout.thread).click();
  await expect(page.locator(`section.ib-pane[data-thread-id="${checkout.thread}"] [data-message-article]`).first()).toBeVisible();
  await expect(page.locator('.ib-listcol')).toBeVisible();

  // A thread just opened from its row is the one in use.
  expect(await press()).toBe(true);
  await expect(field(page)).toBeFocused();
  expect(await press()).toBe(false);
  await page.keyboard.type('rollout');
  await expect(count(page)).toHaveText('4 of 4');
  await page.keyboard.press('Escape');

  // The list, once it is scrolled; then the thread again, once it is.
  await page.locator('.ib-lbody').hover();
  await page.mouse.wheel(0, 40);
  await expect.poll(async () => (await press()) && (await filter.count())).toBe(1);
  await expect(filter).toBeFocused();
  await expect(field(page)).toHaveCount(0);
  expect(await press()).toBe(false);
  await page.keyboard.press('Escape');
  await expect(filter).toHaveCount(0);
  await page.locator('.ib-pbody').hover();
  await page.mouse.wheel(0, -40);
  await page.waitForTimeout(200);
  expect(await press()).toBe(true);
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Escape');

  // From the reply box too, its words kept.
  await page.locator('section.ib-pane').getByRole('button', { name: 'Reply', exact: true }).last().click();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('section.ib-pane') && (document.activeElement.matches('textarea') || (document.activeElement as HTMLElement).isContentEditable))).toBe(true);
  await page.keyboard.type('Half a sentence');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  expect(await press()).toBe(true);
  await expect(field(page)).toBeFocused();
  await page.keyboard.type('rollout');
  await expect(count(page)).toHaveText(/ of 4$/);
  await page.getByRole('button', { name: 'Next match' }).click();
  // Escape on its button closes the search and not the thread, and the typing goes on at the same letter.
  await page.keyboard.press('Escape');
  await expect(field(page)).toHaveCount(0);
  expect(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).selectionStart)).toBe('Half a sent'.length);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('section.ib-pane textarea, section.ib-pane [contenteditable]')].some((el) => ((el as HTMLTextAreaElement).value ?? el.textContent).includes('Half a sentence')))).toBe(true);
});

/** A coordinator on Studio whose thread is the checkout. */
async function coordinator(): Promise<string> {
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${here.url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const text = await res.text();
    expect(res.ok, text).toBe(true);
    return text;
  };
  const say = (words: Record<string, unknown>) => post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: {
    project_path: join(here.root, 'code', 'storefront'), agent_host: 'claude-code', agent_session: COORDINATOR, ...words,
  } } }, { Accept: 'application/json, text/event-stream' });
  const sent = await say({ subject: 'Release desk', body: 'I am looking after the checkout work and its rollout.' });
  const { thread_id: chat, message_id: first } = (JSON.parse(sent.startsWith('{') ? sent : sent.split('\n').find((line) => line.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } }).result.structuredContent;
  await say({ reply_to: first, body: 'The checkout is on its last step.' });
  const { serverSession } = await json<{ serverSession: string }>(`${here.url}/api/inbox/health`);
  await post('/api/inbox/coordinators', { serverSession, thread_id: chat, name: 'Release desk' }, { Origin: here.url });
  await post('/api/inbox/coordinator', { by: { host: 'claude-code', session: COORDINATOR }, verb: 'adopt', thread: checkout.thread });
  return chat;
}

test('a coordinator’s tab: the field is in the strip of tabs, which stay where they are, and closing goes back', async ({ browser, browserName }) => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY);
  desk = await coordinator();
  const pane = `section.ib-pane[data-thread-id="${checkout.thread}"]`;
  const strip = (p: Page) => p.locator('.ib-co-dock .ib-co-tabs');
  const tabs = (p: Page) => strip(p).locator('[role="tab"]').evaluateAll((all) => all.map((tab) => { const box = tab.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.width)]; }));
  const inside = async (p: Page) => {
    const [bar, at] = [(await strip(p).boundingBox())!, (await p.locator('[data-thread-find]').boundingBox())!];
    expect(at.y).toBeGreaterThanOrEqual(bar.y);
    expect(at.y + at.height).toBeLessThanOrEqual(bar.y + bar.height);
    expect(at.x).toBeGreaterThanOrEqual(bar.x);
    expect(at.x + at.width).toBeLessThanOrEqual(bar.x + bar.width);
  };
  const search = async (p: Page, name: string, moves: boolean) => {
    await expect(p.locator(`${pane} [data-message-article]`).first()).toBeVisible();
    await p.waitForTimeout(900);
    const [before, places, box] = [await scrollTop(p, pane), await tabs(p), await p.locator(pane).boundingBox()];
    await strip(p).locator('[data-thread-more]').click();
    await p.getByRole('menuitem', { name: 'Search this thread' }).click();
    await expect(field(p)).toBeFocused();
    await p.keyboard.type('rollout', { delay: 40 });
    await expect(count(p)).toHaveText('4 of 4');
    await inside(p);
    expect(await p.locator(pane).boundingBox()).toEqual(box);
    if (!moves) expect(await tabs(p)).toEqual(places);
    await p.keyboard.press('Enter');
    await expect(count(p)).toHaveText('1 of 4');
    await expect.poll(() => wordInView(p, pane)).toBe(true);
    await p.waitForTimeout(300);
    await shot(p, name);
    await p.keyboard.press('Escape');
    await expect(field(p)).toHaveCount(0);
    await expect.poll(() => scrollTop(p, pane)).toBe(before);
    expect(await tabs(p)).toEqual(places);
    await expect(strip(p).locator('[data-thread-more]')).toBeFocused();
  };
  const enter = async (p: Page) => {
    await p.locator(`[data-co-row="${checkout.thread}"]`).click();
    await p.locator(`[data-co-peek="${checkout.thread}"] .ib-co-open-thread`).click();
  };
  await page.goto(`${here.url}/#thread=${desk}`);
  await enter(page);
  await search(page, '7-coordinator-tab', false);
  await strip(page).locator('[data-co-wide-toggle]').click();
  await search(page, '8-coordinator-tab-full-screen', true);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: browserName !== 'firefox', hasTouch: true, colorScheme: 'dark', permissions: granted });
  await dress(phone);
  const p = await phone.newPage();
  await p.goto(`${here.url}/#thread=${desk}`);
  await p.locator('[data-co-phone-toggle]').first().click();
  await enter(p);
  await search(p, '9-coordinator-tab-phone', false);
  await phone.close();
});

test('Cmd/Ctrl+F beside a coordinator: its chat or the tab, whichever was used last', async () => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY);
  const tab = page.locator(`section.ib-pane[data-thread-id="${checkout.thread}"]`);
  const chat = page.locator('section.ib-pane[data-co-chat]');
  const inTab = page.locator('.ib-co-tabs [data-thread-find]');
  await page.goto('about:blank');
  await page.goto(`${here.url}/#thread=${desk}`);
  await page.locator(`[data-co-row="${checkout.thread}"]`).click();
  await page.locator(`[data-co-peek="${checkout.thread}"] .ib-co-open-thread`).click();
  await expect(tab.locator('[data-message-article]').first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(inTab.locator('input')).toBeFocused();
  await page.keyboard.press('Escape');
  await chat.locator('[data-message-article]').first().click();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(chat.locator('[data-thread-find] input')).toBeFocused();
  await expect(inTab).toHaveCount(0);

  // Both searched at once: each keeps its marks when the other closes.
  await page.keyboard.type('rollout');
  await expect(chat.locator('[data-thread-find] [role="status"]')).toHaveText('1 of 1');
  await tab.locator('[data-message-article]').last().click();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('morning');
  await expect.poll(async () => (await marked(page, 'ib-find-now')).sort()).toEqual(['morning', 'rollout']);
  await page.keyboard.press('Escape');
  await expect.poll(() => marked(page, 'ib-find-now')).toEqual(['rollout']);
  await chat.locator('[data-thread-find] input').press('Escape');
  await expect.poll(() => marked(page, 'ib-find-now')).toEqual([]);
});

test('1,000 messages: typing never waits for the search', async ({ browserName }) => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY || browserName !== 'chromium', 'its clocks are Chromium’s');
  test.setTimeout(420_000);
  const long = await seed(here, 'warehouse', 'A thousand small steps', Array.from({ length: LONG }, (_, i) => `${STORY[i % 45]}\n\nPart ${i + 1} of the long road${i % 10 === 3 ? ', near the harbour' : ''}.`));
  const measure = async (name: string) => {
    await page.evaluate(() => {
      const w = window as unknown as { keys: number[]; tasks: { at: number; ms: number }[]; counted: number; watch: PerformanceObserver[] };
      Object.assign(w, { keys: [], tasks: [], counted: 0 });
      const keys = new PerformanceObserver((list) => list.getEntries().forEach((e) => { if (e.name === 'keydown') w.keys.push(e.duration); }));
      keys.observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
      const tasks = new PerformanceObserver((list) => list.getEntries().forEach((e) => w.tasks.push({ at: Math.round(e.startTime), ms: Math.round(e.duration) })));
      tasks.observe({ type: 'longtask' });
      w.watch = [keys, tasks];
    });
    const plainScrollMs: number[] = [];
    for (let i = 0; i < 5; i++) {
      plainScrollMs.push(await page.evaluate(async () => {
        const start = performance.now();
        document.querySelector('.ib-pbody')!.scrollTop += 2500;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
        return Math.round(performance.now() - start);
      }));
      await page.waitForTimeout(150);
    }
    await page.getByRole('button', { name: 'Search this thread' }).click();
    await page.waitForTimeout(400);
    const opened = await page.evaluate(() => performance.now());
    await page.keyboard.type('harbour', { delay: 90 });
    const typed = await page.evaluate(() => performance.now());
    await expect(count(page)).toHaveText(/ of 100$/);
    await field(page).fill('');
    await expect(count(page)).toHaveText('');
    const wordToCountMs = await page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>('[data-thread-find] input')!;
      const start = performance.now();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'harbour');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      while (!document.querySelector('[data-thread-find] [role="status"]')!.textContent) await new Promise((done) => requestAnimationFrame(done));
      return Math.round(performance.now() - start);
    });
    await page.waitForTimeout(700);
    const steps: number[] = [];
    for (let i = 0; i < 8; i++) {
      steps.push(await page.evaluate(async () => {
        const start = performance.now();
        document.querySelector<HTMLButtonElement>('[aria-label="Previous match"]')!.click();
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
        return Math.round(performance.now() - start);
      }));
      await page.waitForTimeout(150);
    }
    await expect.poll(() => wordInView(page)).toBe(true);
    const seen = await page.evaluate(() => {
      const w = window as unknown as { keys: number[]; tasks: { at: number; ms: number }[]; watch: PerformanceObserver[] };
      w.watch.forEach((o) => o.disconnect());
      return { keys: w.keys, tasks: w.tasks };
    });
    numbers[name] = {
      keysOver16ms: seen.keys, longTasksOpening: seen.tasks.filter(({ at }) => at < opened), longTasksWhileTyping: seen.tasks.filter(({ at }) => at >= opened && at < typed), longTasksAfter: seen.tasks.filter(({ at }) => at >= typed),
      wordToCountMs, plainScrollMs, stepMs: steps, drawn: await page.locator('[data-message-article]').count(),
    };
    await field(page).press('Escape');
  };
  await open(page, long.thread);
  await measure('folded');
  await page.locator('[data-expand-all]').click();
  await expect.poll(() => page.locator('[data-message-article]:not([data-folded])').count(), { timeout: 60_000 }).toBe(LONG);
  await page.waitForTimeout(2000);
  await measure('allOpen');
  const took: Record<string, number[]> = {};
  for (const q of ['harbour', 'the', '"long road"']) {
    took[q] = [];
    for (let i = 0; i < 5; i++) took[q]!.push((await json<{ took_ms: number }>(`${here.url}/api/inbox/search?thread=${long.thread}&limit=1&q=${encodeURIComponent(q)}`)).took_ms);
  }
  numbers.serverMs = took;
  const { longTasksWhileTyping: keys, plainScrollMs } = numbers.allOpen as { longTasksWhileTyping: { ms: number }[]; plainScrollMs: number[] };
  // A slow machine is told by what a plain scroll costs it.
  expect(Math.max(0, ...keys.map(({ ms }) => ms))).toBeLessThan(Math.max(60, ...plainScrollMs));
});

test('a recording', async ({ browser, browserName }) => {
  test.skip(!!process.env.PLANNOTATOR_E2E_TODAY || browserName !== 'chromium');
  const film = await browser.newContext({ viewport: WIDE, colorScheme: 'dark', permissions: granted, recordVideo: { dir: join(proof, 'film'), size: WIDE } });
  await dress(film);
  const p = await film.newPage();
  await open(p, checkout.thread);
  await p.waitForTimeout(600);
  await p.getByRole('button', { name: 'Search this thread' }).click();
  await p.waitForTimeout(500);
  await p.keyboard.type('rollout', { delay: 110 });
  await p.waitForTimeout(1400);
  for (let i = 0; i < 4; i++) {
    await p.keyboard.press('Shift+Enter');
    await p.waitForTimeout(1100);
  }
  await p.keyboard.press('Escape');
  await p.waitForTimeout(1200);
  await film.close();
});

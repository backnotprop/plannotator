/**
 * Notices a person would miss or not want. What regresses: a question a linked computer was asked while it was cut
 * off arrives in silence; or a question the person reads in the front tab still raises a notice, from either tab;
 * or one asked in an Inbox the window is not showing arrives in silence.
 * The bell and the notices are counted, never played or shown.
 */
import type { Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxEntryOf, mustSignalInbox } from '../helpers/inbox-process';
import { expect, test } from './inbox-test';
import { base, binary, cli, computer, link, press, read, stateOf, stopComputers, type Computer } from './linked-computers';

let laptop: Computer;
let studio: Computer;
let far: SimAgent;
let near: SimAgent;

const ask = (words: string) => `One call.\n\n:::question\n${words}\n\n- [ ] Yes\n- [ ] No\n:::`;
type Counted = { rings: number; notices: string[] };

/** The bell is four oscillators. */
function count(): void {
  const seen = { oscillators: 0, notices: [] as string[], front: true };
  (window as any).__seen = seen;
  const param = () => ({ value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
  const node = () => ({ gain: param(), frequency: param(), detune: param(), type: '', connect: (to: unknown) => to, disconnect() {}, start() {}, stop() {} });
  class Sound {
    state = 'running';
    currentTime = 0;
    destination = {};
    resume = async () => {};
    suspend = async () => {};
    close = async () => {};
    createGain = node;
    createBiquadFilter = () => ({ ...node(), Q: param() });
    createOscillator = () => (seen.oscillators++, node());
    addEventListener() {}
    removeEventListener() {}
  }
  (window as any).AudioContext = Sound;
  (window as any).webkitAudioContext = Sound;
  (window as any).Notification = class extends EventTarget {
    static permission = 'granted';
    static requestPermission = async () => 'granted';
    constructor(title: string) {
      super();
      seen.notices.push(title);
      (window as any).__notice = this;
    }
    close() {}
  };
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (seen.front ? 'visible' : 'hidden') });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => !seen.front });
  Document.prototype.hasFocus = () => seen.front;
}

const seenBy = (page: Page): Promise<Counted> => page.evaluate(() => ({ rings: (window as any).__seen.oscillators / 4, notices: [...(window as any).__seen.notices] }));
const forget = (page: Page) => page.evaluate(() => Object.assign((window as any).__seen, { oscillators: 0, notices: [] }));
const inFront = (page: Page, front: boolean) =>
  page.evaluate((front) => {
    (window as any).__seen.front = front;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event(front ? 'focus' : 'blur'));
  }, front);

async function open(page: Page, hash = ''): Promise<void> {
  await page.goto(`${base(studio)}/${hash}`);
  await page.locator('[data-thread-id]').first().waitFor({ timeout: 30_000 });
  await page.mouse.move(900, 500);
  await page.mouse.down();
  await page.mouse.up();
}

/** More than one Inbox can be made, and nothing introduces them over the list. */
const several = ({ dataDir }: { dataDir: string }) => {
  const config = join(dataDir, 'config.json');
  const saved = JSON.parse(readFileSync(config, 'utf8'));
  writeFileSync(config, JSON.stringify({ ...saved, inboxMultipleInboxes: true, inboxReveals: { ...saved.inboxReveals, inboxes: { shownAt: '2026-12-01T10:00:00.000Z' } } }));
};

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' }, several);
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' }, several);
  await link(studio, laptop);
  far = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
  near = await SimAgent.connect({ binary, env: studio.env, name: 'Claude Code', host: 'claude-code' });
  await press(studio, '/api/inbox/settings', { notifications: { enabled: true, dismissed: false }, sound: { enabled: true, when: 'asks' } });
});

test.afterAll(async () => {
  await far?.close().catch(() => {});
  await near?.close().catch(() => {});
  await stopComputers();
});

test('questions asked on a linked computer while it was cut off ring once when it is back, but none seen or archived there, and none after a new link', async ({ page }) => {
  test.setTimeout(180_000);
  await press(studio, '/api/inbox/settings', { decision_mode: { on: false } });
  const project = scratchProject(join(laptop.root, 'code'), 'harbor');
  const old = (await far.send({ project_path: project, subject: 'An old one', body: ask('Asked before?') })) as unknown as { thread_id: string };
  const thread = (await far.send({ project_path: project, subject: 'The berth plan', body: 'Working on it.' })) as unknown as { thread_id: string };
  await page.addInitScript(count);
  await open(page);
  await expect(page.locator(`[data-thread-id="${old.thread_id}"]`).first()).toBeVisible({ timeout: 30_000 });
  await inFront(page, false);
  await page.waitForTimeout(3_000);
  await forget(page);
  await mustSignalInbox(inboxEntryOf(laptop.dataDir), laptop.root, 'SIGTERM');
  await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).not.toBe('online');
  // Its link asks again ever more rarely: the agents write before it does.
  await page.waitForTimeout(12_000);
  await far.send({ project_path: project, reply_to: thread.thread_id, body: ask('Move the ferry?') });
  await far.send({ project_path: project, subject: 'The crane', body: ask('Book it?') });
  const seenThere = (await far.send({ project_path: project, subject: 'Seen there', body: ask('Paint it?') })) as unknown as { thread_id: string };
  await press(laptop, `/api/inbox/threads/${seenThere.thread_id}/seen`, {});
  const archived = (await far.send({ project_path: project, subject: 'Archived there', body: ask('Sell it?') })) as unknown as { thread_id: string };
  await press(laptop, `/api/inbox/messages/${archived.thread_id}/resolve`, { resolved: true });
  expect(await stateOf(studio, laptop)).not.toBe('online');
  await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
  await expect.poll(async () => (await seenBy(page)).notices, { timeout: 15_000 }).toHaveLength(1);
  await page.waitForTimeout(4_000);
  const seen = await seenBy(page);
  expect(seen.rings).toBe(1);
  expect(seen.notices).toEqual(['2 waiting in harbor']);
  await forget(page);
  cli(studio, 'unlink', laptop.id);
  const unlinked = (await far.send({ project_path: project, subject: 'Asked with no link', body: ask('Rename it?') })) as unknown as { thread_id: string };
  await link(studio, laptop);
  await expect(page.locator(`[data-thread-id="${unlinked.thread_id}"]`).first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(4_000);
  expect(await seenBy(page)).toEqual({ rings: 0, notices: [] });
});

test('a question the person reads in the front tab raises no notice from either tab', async ({ context }) => {
  test.setTimeout(180_000);
  await press(studio, '/api/inbox/settings', { decision_mode: { on: true } });
  const project = scratchProject(join(studio.root, 'code'), 'quill');
  const read = (await near.send({ project_path: project, subject: 'The one being read', body: 'Working on it.' })) as unknown as { thread_id: string };
  const other = (await near.send({ project_path: project, subject: 'Another', body: 'Working on it.' })) as unknown as { thread_id: string };
  await context.addInitScript(count);
  const back = await context.newPage();
  await open(back);
  await back.waitForTimeout(2_000);
  await inFront(back, false);
  await near.send({ project_path: project, reply_to: other.thread_id, body: ask('While away?') });
  await expect.poll(async () => (await seenBy(back)).notices.length, { timeout: 15_000 }).toBe(1);
  const front = await context.newPage();
  await open(front, `#thread=${read.thread_id}`);
  await expect(front.locator('section.ib-pane')).toContainText('Working on it.');
  await front.waitForTimeout(3_000);
  await Promise.all([forget(back), forget(front)]);
  await front.mouse.move(1000, 520);
  await front.mouse.move(1010, 535);
  await near.send({ project_path: project, reply_to: read.thread_id, body: ask('Read as it comes?') });
  await expect(front.locator('section.ib-pane')).toContainText('Read as it comes?', { timeout: 15_000 });
  await front.waitForTimeout(4_000);
  expect([await seenBy(back), await seenBy(front)]).toEqual([{ rings: 0, notices: [] }, { rings: 0, notices: [] }]);
});

test('a question in an Inbox no tab is showing, here or on a linked computer, notifies once, and its click opens it there', async ({ context }) => {
  test.setTimeout(180_000);
  await press(studio, '/api/inbox/settings', { decision_mode: { on: true } });
  await press(studio, '/api/inbox/inboxes', { name: 'Home', colour: 'green' });
  const inboxes = async (c: Computer) => (await read<{ inboxes?: { id: string; name: string }[] }>(c, '/api/inbox/threads')).inboxes ?? [];
  const home = (await inboxes(studio)).find((one) => one.name === 'Home')!.id;
  await expect.poll(async () => (await inboxes(laptop)).some((one) => one.id === home), { timeout: 30_000 }).toBe(true);
  const atHome = async (c: Computer, agent: SimAgent, name: string, subject: string) => {
    const project = scratchProject(join(c.root, 'code'), name);
    const { thread_id } = (await agent.send({ project_path: project, subject, body: 'Working on it.' })) as unknown as { thread_id: string };
    await press(c, '/api/inbox/threads/inbox', { items: [{ id: thread_id, after: null }], inbox: home, move: crypto.randomUUID() });
    return (words: string) => agent.send({ project_path: project, reply_to: thread_id, body: ask(words) });
  };
  const nearAsks = await atHome(studio, near, 'quill', 'Near, at home');
  const farAsks = await atHome(laptop, far, 'harbor', 'Far, at home');
  type Rows = { sections: { threads: { subject: string; inbox?: string }[] }[] };
  await expect
    .poll(async () => (await read<Rows>(studio, '/api/inbox/threads?machines=1')).sections.flatMap((s) => s.threads).filter((row) => row.inbox === home).map((row) => row.subject).sort(), { timeout: 30_000 })
    .toEqual(['Far, at home', 'Near, at home']);
  await context.addInitScript(count);
  const tabs = [await context.newPage(), await context.newPage()];
  for (const tab of tabs) {
    await open(tab);
    await expect(tab.locator('.ib-ibx-head').first()).not.toContainText('Home');
    await tab.waitForTimeout(2_000);
    await inFront(tab, false);
  }
  const all = async () => (await Promise.all(tabs.map(seenBy))).reduce((sum, one) => ({ rings: sum.rings + one.rings, notices: [...sum.notices, ...one.notices] }));
  await Promise.all(tabs.map(forget));
  await nearAsks('Near one?');
  await expect.poll(async () => (await all()).notices.length, { timeout: 15_000 }).toBe(1);
  await tabs[0]!.waitForTimeout(3_000);
  expect(await all()).toMatchObject({ rings: 1, notices: { length: 1 } });
  await Promise.all(tabs.map(forget));
  await farAsks('Far one?');
  await expect.poll(async () => (await all()).notices.length, { timeout: 15_000 }).toBe(1);
  await tabs[0]!.waitForTimeout(3_000);
  expect((await all()).notices).toHaveLength(1);
  const told = (await seenBy(tabs[0]!)).notices.length ? tabs[0]! : tabs[1]!;
  await inFront(told, true);
  await told.evaluate(() => (window as any).__notice.onclick());
  await expect(told.locator('section.ib-pane')).toContainText('Far one?', { timeout: 15_000 });
  await expect(told.locator('.ib-ibx-head').first()).toContainText('Home');
});

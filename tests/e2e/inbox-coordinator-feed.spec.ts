/** The coordinator chat as a message feed (approval "coordinator-chat-feed"). FEED_SHOTS=<dir> also writes pictures. */
import { expect, test, devices, type Locator, type Page } from './inbox-test';
import { backThroughWall, backToCoordinator, coldCoordinator } from './coordinator-back';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { installFakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.FEED_SHOTS ? resolve(process.env.FEED_SHOTS) : null;

/** Whether a message's time row overlaps the first line of its words. */
const stripMeetsFirstLine = (article: Locator) =>
  article.evaluate((el) => {
    const strip = el.querySelector(':scope > .ib-fline')!.getBoundingClientRect();
    const walk = document.createTreeWalker(el.querySelector('.ib-msg .ib-body')!, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
    const range = document.createRange();
    range.selectNodeContents(walk.nextNode()!);
    const line = range.getClientRects()[0]!;
    const meets = strip.height > 0 && strip.bottom > line.top && strip.top < line.bottom && strip.right > line.left && strip.left < line.right;
    return { meets, strip: [strip.top, strip.bottom, strip.left, strip.right].map(Math.round), line: [line.top, line.bottom, line.left, line.right].map(Math.round) };
  });

/** FEED_SHOTS: the grouped message and what is just above it, in light and dark (hovered first where hover is). */
async function shootGrouped(page: Page, article: Locator, name: string, hover: boolean) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await article.scrollIntoViewIfNeeded();
    if (hover) await article.locator('.ib-body').first().hover();
    await page.waitForTimeout(300);
    const box = (await article.boundingBox())!;
    const pane = (await article.locator('xpath=ancestor::section[contains(@class,"ib-pane")]').boundingBox())!;
    const top = Math.max(pane.y, box.y - 70);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`), clip: { x: pane.x, y: top, width: pane.width, height: Math.min(box.y + box.height, top + 230) - top } });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

// Read rendered geometry, including visibility. A hidden face still has a box.
async function geometry(pane: Locator) {
  return pane.evaluate((el) => {
    const rect = (selector: string) => {
      const node = el.querySelector(selector)!;
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height, visible: getComputedStyle(node).visibility === 'visible' };
    };
    const edges = Array.from(el.querySelectorAll('article[data-author="agent"] .ib-msg .ib-body[data-message-id]'), (body) => body.getBoundingClientRect().left);
    return { bar: rect('.ib-phead'), face: rect('.ib-co-head .ib-co-face'), name: rect('.ib-co-head-name'), edges: [...new Set(edges)] };
  });
}

async function feedShape(pane: Locator) {
  return pane.evaluate((section) => {
    const body = section.querySelector<HTMLElement>('.ib-pbody')!;
    const articles = [...body.querySelectorAll<HTMLElement>('article.ib-message')];
    const box = (el: Element | null) => (el ? el.getBoundingClientRect() : null);
    const lastOf = (who: string) => [...articles].reverse().find((a) => a.dataset.author === who) ?? null;
    const person = box(lastOf('person')?.querySelector('.ib-body') ?? null);
    const agent = box(lastOf('agent')?.querySelector('.ib-body') ?? null);
    const foot = section.querySelector('.ib-pfoot [data-work-strip]');
    const reply = section.querySelector('.ib-pfoot .ib-rbox, .ib-pfoot .ib-footrow');
    const lastArticle = articles.at(-1) ?? null;
    return {
      folded: body.querySelectorAll('article.ib-folded').length,
      runsInMessages: body.querySelectorAll('article.ib-message .ib-run').length,
      footWorking: !!foot?.querySelector('.ib-work-current'),
      footAfterEveryMessage: !!foot && !!lastArticle && !!(lastArticle.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING),
      aboveReply: !!foot && !!reply && foot.getBoundingClientRect().bottom <= reply.getBoundingClientRect().top + 1,
      person: person && { left: person.left, right: person.right },
      agent: agent && { left: agent.left, right: agent.right },
    };
  });
}

test.afterAll(async () => removeInboxScratch());

/**
 * The reply box's parts, rounded, with or without focus: its row or box, every button in it but Stop, and Stop's own place. With
 * and without Stop they are the same, so nothing moves when it comes or goes.
 */
const boxParts = (pane: Locator) =>
  pane.evaluate((section) => {
    const at = (el: Element | null) => {
      if (!el) return null;
      const { left, top, width, height } = el.getBoundingClientRect();
      return [left, top, width, height].map(Math.round);
    };
    const foot = section.querySelector('.ib-pfoot')!;
    return {
      box: at(foot.querySelector('.ib-footrow, .ib-rbox')),
      buttons: [...foot.querySelectorAll('[data-reply-button], [data-reply-discard], [data-reply-close], .ib-rplus, [data-reply-skills]')].map(at),
      slot: at(foot.querySelector('[data-chat-action]')),
    };
  });
/** Stop fills its slot, inside the box at its right end, and covers none of its buttons. */
async function expectStopInBox(pane: Locator, phone = false) {
  await expect(pane.locator('[data-work-strip]')).toBeInViewport({ ratio: 1 });
  await expect(pane.locator('[data-work-strip] [data-run-stop]')).toHaveCount(0);
  await expect(pane.locator('.ib-pfoot [data-run-stop]')).toBeVisible();
  await expect(pane.locator('.ib-pfoot [data-reply-send]')).toBeHidden();
  // Compare in one layout read, even during the phone's slide into this pane.
  const { stop, slot } = await pane.locator('.ib-pfoot [data-run-stop-slot] [data-run-stop]').evaluate((button) => ({
    stop: button.getBoundingClientRect().toJSON(),
    slot: button.closest('[data-chat-action]')!.getBoundingClientRect().toJSON(),
  }));
  expect(stop).toEqual(slot);
  const { box, buttons } = await boxParts(pane);
  const [left, top, width, height] = box!;
  expect(stop.x).toBeGreaterThan(left! + width! * 0.5);
  expect(stop.x + stop.width).toBeLessThanOrEqual(left! + width!);
  expect(stop.y).toBeGreaterThanOrEqual(top!);
  expect(stop.y + stop.height).toBeLessThanOrEqual(top! + height!);
  // A thumb's 44 px: the button, or the button and the target drawn round it (a phone's open row).
  const reach = await pane.locator('.ib-pfoot [data-run-stop]').evaluate((b) => Math.max(0, -(parseFloat(getComputedStyle(b, '::after').top) || 0)));
  if (phone) expect(Math.min(stop.width, stop.height) + 2 * reach).toBeGreaterThanOrEqual(44);
  for (const b of buttons) {
    const [x, y, w, h] = b!;
    expect(stop.x >= x! + w! - 1 || stop.x + stop.width <= x! + 1 || stop.y >= y! + h! - 1 || stop.y + stop.height <= y! + 1, `Stop covers a button: ${JSON.stringify({ stop, b })}`).toBe(true);
  }
}
const focusBox = async (pane: Locator) => {
  const field = pane.locator('.ib-rbox textarea');
  await field.click();
  await expect(field).toBeFocused();
};
const blurBox = async (pane: Locator) => {
  const field = pane.locator('.ib-rbox textarea');
  await field.press('Escape');
  await expect(field).not.toBeFocused();
  await expect(field).toBeVisible();
};

async function replyIn(pane: Locator, words: string) {
  await pane.getByRole('textbox', { name: /^(Reply|Message)/ }).fill(words);
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
}

test('the coordinator chat aligns messages in one column with progress at the foot', async ({ browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-feed-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-coordinator-feed.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: "On it. I'll start a thread for each repo and tell you here when something needs you." } });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, CLAUDE_CONFIG_DIR: configDir, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: harbor, env: { PATH: '/usr/bin:/bin', HOME: home } });
  const picture = join(harbor, 'download-page.png');
  const art = await browser.newPage({ viewport: { width: 390, height: 640 } });
  await art.setContent('<body style="margin:0;display:grid;place-items:center;height:100vh;background:#f4f4f5;font:600 28px system-ui">Download Harbor 2.4</body>');
  await art.screenshot({ path: picture });
  await art.close();
  const mcp = async (args: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: harbor, ...args } } }),
    });
    const text = await res.text();
    return JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } };
  };
  const seeded = (await mcp({ body: 'harbor is ready.', agent_session: 'ses-harbor-seed', agent_host: 'claude-code' })).result.structuredContent;

  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(started.stdout.trim());
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos. Keep me posted here.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  await expect.poll(() => fake.wakes().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const first = fake.wakes()[0]!;
  const session = first.sessionId;
  const chatPane = page.locator('section.ib-pane[data-co-chat]').first();
  // Not its first message, the card: the Inbox draws that one (inbox-coordinator-first-message.spec.ts).
  await expect(chatPane.locator('article[data-author="agent"]:not([data-co-first])').first()).toBeVisible({ timeout: 30_000 });
  // Its chat opens in place and says itself that the agent starts: no "Starting …" toast over its reply box.
  await expect(page.getByText(/^Starting Claude Code/)).toHaveCount(0);
  const chat = (await chatPane.getAttribute('data-thread-id'))!;
  const as = (args: Record<string, unknown>) => mcp({ reply_to: first.id, agent_session: session, agent_host: 'claude-code', ...args });
  const settle = async (n: number) => expect(chatPane.locator('article.ib-message:not([data-co-first])')).toHaveCount(n, { timeout: 30_000 });

  const initial = await geometry(chatPane);
  expect(initial.edges).toHaveLength(1);
  expect(initial.face.visible).toBe(true);
  await as({
    body: "Here's the plan for 2.4. Three threads are going: the changelog, the download page and the signing fix.",
    steps: [
      { step: 'Changelog', status: 'done' },
      { step: 'Download page', status: 'doing' },
      { step: 'Signing fix', status: 'waiting', note: 'Waits on Apple notarization' },
      { step: 'Tag and publish', status: 'todo' },
    ],
  });
  await settle(3);

  const reply = (words: string) => replyIn(chatPane, words);
  fake.configure({ body: "The signing fix is waiting on Apple's notary service. I'll check it again within the hour." });
  await reply('How is the signing fix going?');
  await settle(5);
  await as({ body: `The download page is done. This is how it looks on a phone:\n\n![The new download page](${picture})`, attachments: [picture] });
  await as({
    body: [
      'Two of the three are ready: the changelog is merged and the download page is live on desktop and phone. One thing needs you before Friday.',
      '',
      ':::question',
      'Ship 2.4 on Friday, or wait for the signing fix?',
      '',
      'The changelog and download page are ready. Signing waits on Apple, usually a day.',
      '',
      '- [ ] Ship Friday without the signing fix',
      '- [ ] Wait for the signing fix',
      '',
      'Recommended: Wait for the signing fix',
      ':::',
    ].join('\n'),
  });
  await as({
    body: [
      "Downloads since 2.3 went out, by day:",
      '',
      '```html',
      '<div style="display:flex;gap:6px;align-items:flex-end;height:90px;font:12px system-ui;color:var(--foreground)">',
      ...[34, 52, 47, 61, 58, 73, 80].map((v, i) => `<div style="flex:1;text-align:center"><div style="height:${v}px;background:var(--chart-1);border-radius:4px 4px 0 0"></div>${['M', 'T', 'W', 'T', 'F', 'S', 'S'][i]}</div>`),
      '</div>',
      '```',
    ].join('\n'),
  });
  await settle(8);
  const feed = chatPane.locator('.ib-pbody');
  for (const end of [false, true]) {
    const at = await feed.evaluate((b, end) => {
      b.scrollTop = end ? b.scrollHeight : 0;
      return b.scrollTop;
    }, end);
    expect(at > 0).toBe(end);
    expect(await geometry(chatPane)).toEqual(initial);
  }
  await fetch(`http://127.0.0.1:${port}/api/inbox/coordinator`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ verb: 'summary', text: 'Done: changelog for 2.4\nDone: download page, on desktop and phone\nWaiting: signing fix, on Apple notarization', by: { host: 'claude-code', session, name: 'Claude Code' } }),
  });

  // Its turn keeps running and what the person writes meanwhile waits.
  fake.configure({ hold: true });
  await reply('Wait for the signing fix, then ship.');
  await expect(chatPane.locator('[data-run-stop]')).toBeVisible({ timeout: 30_000 });
  await reply('And post the release notes in the docs channel when it ships.');
  await expect(chatPane.getByText(/Undelivered/)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);

  const pane = chatPane;
  // Its agent is listed once, under Coordinators, not again under Agents.
  await expect(page.locator('[data-agents-section]').getByText('Release desk')).toHaveCount(0);
  // Its sidebar entry carries no count no other thread has (the owner, 2026-12-14).
  await expect(page.locator('[data-coordinator-nav] .ib-n')).toHaveCount(0);
  // The header offers nothing to fold.
  await expect(pane.locator('[data-expand-all]')).toHaveCount(0);
  const shape = await feedShape(pane);
  expect(shape.folded, 'no message folds to a one-line row').toBe(0);
  // A message that follows another of its messages: hovered, its time and buttons sit in their own row, never over its first line.
  const grouped = pane.locator('article[data-author="agent"] + article[data-author="agent"]').filter({ hasText: 'Two of the three are ready' });
  await grouped.locator('.ib-body').first().hover();
  await expect(grouped.locator(':scope > .ib-fline')).toHaveCSS('opacity', '1');
  const covered = await stripMeetsFirstLine(grouped);
  await shootGrouped(page, grouped, 'grouped-desktop', true);
  expect.soft(covered.meets, `the time row covers the first line: ${JSON.stringify(covered)}`).toBe(false);
  expect(shape.runsInMessages, 'the run line is never inside a message').toBe(0);
  expect(shape.footWorking).toBe(true);
  await expect(pane.locator('[data-co-head] [data-co-working]')).toBeVisible();
  await expect(pane.locator('article[data-author="agent"]:not([data-co-first])').first()).toHaveAccessibleName(/Release desk/);
  await expect(pane.locator('article[data-author="person"]').first()).toHaveAccessibleName('You');
  expect(shape.footAfterEveryMessage && shape.aboveReply, 'progress sits between the feed and Reply').toBe(true);
  expect(await geometry(pane)).toEqual(initial);
  await expect(pane.locator('[data-co-run-foot] .ib-co-face')).toHaveCount(0);
  const firstAnswer = pane.locator('article[data-co-reply]:not([data-co-first])').first();
  await expect(firstAnswer.locator('.ib-co-byline bdi')).toHaveText('Release desk');
  await expect(firstAnswer.locator('[data-full-when]')).toHaveCount(1);
  await expect(firstAnswer.locator('.ib-co-byline [data-full-when]')).toBeVisible();
  await expect(grouped.locator('.ib-co-byline')).toHaveCount(0);
  expect(shape.person).toEqual(shape.agent);
  // Undelivered starts under the message, with Take back.
  const waiting = pane.locator('article[data-author="person"]').last();
  await expect(waiting.getByText(/Undelivered/)).toBeVisible();
  await expect(waiting.getByRole('button', { name: 'Take back' })).toBeVisible();
  expect((await waiting.locator('.ib-delivered').boundingBox())!.x).toBe(shape.agent!.left);
  // The speaker and time remain visible. The actions use that same row on hover.
  const mine = pane.locator('article[data-author="person"]').first();
  await expect(mine.locator('.ib-fl-nm')).toBeVisible();
  await expect(mine.locator('.ib-fl-nm')).toHaveText('You');
  await expect(mine.locator('[data-full-when]')).toBeVisible();
  await page.mouse.move(1, 1);
  await expect(mine.locator('[data-message-reply]')).toHaveCSS('opacity', '0');
  await mine.locator('.ib-body').hover();
  await expect(mine.locator('[data-message-reply]')).toHaveCSS('opacity', '1');
  await expect(mine.locator('[data-message-reply]')).toBeVisible();
  await expect(mine.locator('[data-message-more]')).toBeVisible();

  const scrollTo = (p: Page, end: boolean) => p.evaluate((toEnd) => {
    const body = document.querySelector<HTMLElement>('section.ib-pane[data-co-chat] .ib-pbody');
    if (body) body.scrollTop = toEnd ? body.scrollHeight : 0;
  }, end);
  const shoot = async (p: Page, name: string) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await p.mouse.move(1, 1);
      await scrollTo(p, true);
      await p.waitForTimeout(400);
      await p.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
    }
  };
  const tall = async (p: Page, name: string, size: { width: number; height: number }) => {
    if (!shots) return;
    const was = p.viewportSize()!;
    await p.setViewportSize(size);
    await p.waitForTimeout(600);
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await scrollTo(p, false);
      await p.waitForTimeout(400);
      await p.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
    }
    await p.setViewportSize(was);
  };
  await shoot(page, 'desktop');
  // Stop has one place, the reply box's right end, with or without focus; the line above the box takes no room with nothing to say.
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await expectStopInBox(pane);
  const closedWorking = await boxParts(pane);
  await focusBox(pane);
  await expectStopInBox(pane);
  const openWorking = await boxParts(pane);
  const input = pane.getByRole('textbox', { name: /^(Reply|Message)/ });
  await input.fill('A draft while the agent works');
  await expect(pane.locator('.ib-pfoot [data-run-stop]')).toBeHidden();
  await expect(pane.locator('.ib-pfoot [data-reply-send]')).toBeVisible();
  expect((await boxParts(pane)).slot).toEqual(openWorking.slot);
  await input.fill('');
  await expectStopInBox(pane);
  expect((await boxParts(pane)).slot).toEqual(openWorking.slot);
  await shoot(page, 'desktop-box-open');
  await blurBox(pane);

  // A click on a file in a message that follows another of its messages leaves its time row hidden.
  const shotMessage = pane.locator('article.ib-message').filter({ has: page.getByAltText('The new download page') });
  await shotMessage.locator('button[data-attachment-id]').first().click();
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  await expect(shotMessage.locator(':scope > .ib-fline')).toHaveCSS('opacity', '0');

  await tall(page, 'desktop-whole', { width: 1440, height: 3000 });

  const { defaultBrowserType: _b, ...iphone } = devices['iPhone 15'];
  const phoneCtx = await browser.newContext({ ...iphone, colorScheme: 'light' });
  const phone = await phoneCtx.newPage();
  phone.on('pageerror', (error) => errors.push(`phone: ${error.message}`));
  await phone.goto(`${started.stdout.trim()}#thread=${chat}`);
  const phonePane = phone.locator('section.ib-pane[data-co-chat]').first();
  await expect(phonePane.locator('article.ib-message').first()).toBeVisible({ timeout: 30_000 });
  await expect(phonePane.locator('[data-run-stop]')).toBeVisible({ timeout: 30_000 });
  const onPhone = await feedShape(phonePane);
  expect(onPhone.folded).toBe(0);
  expect(onPhone.runsInMessages).toBe(0);
  expect(onPhone.footAfterEveryMessage && onPhone.aboveReply).toBe(true);
  expect(onPhone.person).toEqual(onPhone.agent);
  // On a phone only the actions wait for a tap.
  const phoneMine = phonePane.locator('article[data-author="person"]').filter({ hasText: 'Wait for the signing fix, then ship.' });
  await expect(phoneMine.locator('.ib-fl-nm')).toBeVisible();
  await expect(phoneMine.locator('[data-full-when]')).toBeVisible();
  await expect(phoneMine.locator('[data-message-more]')).toBeHidden();
  await phoneMine.getByText('Wait for the signing fix, then ship.', { exact: true }).tap({ timeout: 10_000 });
  await expect(phoneMine.locator('[data-message-more]')).toBeVisible();
  await phone.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(phoneMine.locator('[data-message-more]')).toBeHidden();
  await shoot(phone, 'phone');
  await expectStopInBox(phonePane, true);
  const phoneClosedWorking = await boxParts(phonePane);
  await focusBox(phonePane);
  await expectStopInBox(phonePane, true);
  const phoneOpenWorking = await boxParts(phonePane);
  await shoot(phone, 'phone-box-open');
  await blurBox(phonePane);
  // The phone opens with the older messages behind "Show 6 earlier".
  await phonePane.locator('[data-fold-step]').first().click();
  const phoneGrouped = phonePane.locator('article[data-author="agent"] + article[data-author="agent"]').filter({ hasText: 'Two of the three are ready' });
  await expect(phoneGrouped).toBeVisible({ timeout: 10_000 });
  await phoneGrouped.locator('.ib-body').first().tap({ position: { x: 4, y: 12 } });
  const phoneTime = phoneGrouped.locator('[data-full-when]').first();
  await expect(phoneTime).toBeVisible();
  const timeBox = (await phoneTime.boundingBox())!;
  expect(timeBox.x).toBeGreaterThan(0);
  expect(timeBox.x + timeBox.width).toBeLessThanOrEqual(phone.viewportSize()!.width);
  const phoneCovered = await stripMeetsFirstLine(phoneGrouped);
  await shootGrouped(phone, phoneGrouped, 'grouped-phone', false);
  expect.soft(phoneCovered.meets, `on a phone the time row covers the first line: ${JSON.stringify(phoneCovered)}`).toBe(false);
  await tall(phone, 'phone-whole', { width: 393, height: 3400 });

  // The header and text column stay put through completion.
  fake.configure({ hold: false });
  await expect(pane.locator('[data-work-strip]')).toHaveCount(0, { timeout: 60_000 });
  await expect(pane.locator('.ib-co-head > .ib-co-face')).toBeVisible();
  expect(await geometry(pane)).toEqual(initial);
  // Stop went, and the reply box is as it was: with and without focus, on a computer and a phone.
  for (const [p, closed, open, name] of [[pane, closedWorking, openWorking, 'desktop'], [phonePane, phoneClosedWorking, phoneOpenWorking, 'phone']] as const) {
    await expect(p.locator('[data-run-stop]')).toHaveCount(0, { timeout: 30_000 });
    await expect(p.locator('[data-co-head] [data-co-working]')).toHaveCount(0);
    await expect(p.locator('[data-chat-action="empty"] [data-reply-send]')).toBeDisabled();
    const now = await boxParts(p);
    if (name === 'desktop') expect(now, 'desktop, closed').toEqual(closed);
    else {
      // A phone fits its closed row on one line once the session has ended (thread/phoneFootFit.ts), so it may be
      // shorter: Stop's place, and the box's sides and bottom, are where they were.
      const held = ({ box, slot }: typeof now) => ({ left: box![0], width: box![2], bottom: box![1]! + box![3]!, slot });
      expect(held(now), 'phone, closed').toEqual(held(closed));
    }
    await shoot(p.page(), `${name}-done`);
    await focusBox(p);
    expect(await boxParts(p), `${name}, open`).toEqual(open);
    await blurBox(p);
  }

  // The next agent is a guest, even immediately after the coordinator.
  await mcp({ reply_to: first.id, body: 'I checked the installer.', agent_session: 'ses-checker', agent_host: 'codex' });
  const guest = pane.locator('article.ib-message').filter({ hasText: 'I checked the installer.' }).last();
  await expect(guest.locator('.ib-fl-nm')).toBeVisible();
  await expect(guest).toHaveAccessibleName(/Codex/);

  // An ordinary thread: two messages in a row from one agent, the second hovered.
  await mcp({ reply_to: seeded.message_id, body: 'The harbor build is green on every platform, and the installer opens on a clean machine without a warning. Nothing here needs you before Friday.', agent_session: 'ses-harbor-seed', agent_host: 'claude-code' });
  const plain = await desk.newPage();
  plain.on('pageerror', (error) => errors.push(`thread: ${error.message}`));
  await plain.goto(`${started.stdout.trim()}#thread=${seeded.thread_id}`);
  const second = plain.locator('section.ib-pane:not([data-co-chat]) article.ib-message').filter({ hasText: 'The harbor build is green' });
  await expect(second.locator('.ib-body').first()).toBeVisible({ timeout: 30_000 });
  await second.locator('.ib-body').first().hover();
  await expect(second.locator('.ib-fl-nm')).toBeVisible();
  const plainCovered = await stripMeetsFirstLine(second);
  await shootGrouped(plain, second, 'thread-desktop', true);
  expect.soft(plainCovered.meets, `in a thread the header covers the first line: ${JSON.stringify(plainCovered)}`).toBe(false);

  // The Recap, with a summary whose lines the agent wrote as a Markdown list (one long enough to wrap), on a desktop
  // and a phone: its pictures in .local/test-results/coordinator-recap/. Passes before and after the bullets were fixed,
  // so its pictures compare the two.
  const recapLines = [
    'Done: changelog for 2.4',
    'Waiting: signing fix, on Apple notarization. The notary service has been slow all week, so this may take until tomorrow morning before we can tag and publish',
    'Done: download page, on desktop and phone',
  ];
  await fetch(`http://127.0.0.1:${port}/api/inbox/coordinator`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ verb: 'summary', text: recapLines.map((line) => `- ${line}`).join('\n'), by: { host: 'claude-code', session, name: 'Claude Code' } }),
  });
  const recapShots = join(repo, '.local/test-results/coordinator-recap');
  mkdirSync(recapShots, { recursive: true });
  const recapIn = async (p: Page, name: string, whole: boolean) => {
    // A desktop's Recap button; a phone's header (its name) opens it.
    await p.locator('section.ib-pane[data-co-chat] :is(button.ib-co-recap, button[data-co-head])').first().click();
    const recap = p.locator('dialog[data-dialog="coordinator-recap"]');
    await expect(recap.locator('.ib-co-since-t')).toHaveCount(recapLines.length, { timeout: 30_000 });
    await expect(recap.locator('.ib-co-since-t').nth(1)).toContainText('until tomorrow morning');
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await p.mouse.move(1, 1);
      await p.waitForTimeout(400);
      await (whole ? p : recap).screenshot({ path: join(recapShots, `recap-${name}-${scheme}.png`) });
    }
    await recap.getByRole('button', { name: 'Close recap' }).click();
    await expect(recap).toHaveCount(0);
  };
  await recapIn(page, 'desktop', false);
  await recapIn(phone, 'phone', true);
  await backToCoordinator(page);
  await backToCoordinator(page, seeded.thread_id);
  await backToCoordinator(phone);
  await backThroughWall(page, seeded.thread_id);
  await coldCoordinator(page, chat, first.id);
  expect(errors).toEqual([]);
  fake.stopAll();
  await phoneCtx.close();
  await desk.close();
});

const tool = (id: string, toolName: string, args: Record<string, unknown>, waitMs = 900) => ({ waitMs, event: { type: 'tool_execution_start', toolCallId: id, toolName, args } });
const done = (id: string, waitMs = 700) => ({ waitMs, event: { type: 'tool_execution_end', toolCallId: id, result: { content: [] }, isError: false } });
const think = (delta: string, waitMs = 300) => ({ waitMs, event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } } });
const STEPS = [
  think('Check the three release threads first. '),
  tool('t1', 'read', { path: 'docs/CHANGELOG.md' }),
  done('t1'),
  tool('t2', 'grep', { pattern: 'notarization' }),
  done('t2'),
  tool('t3', 'bash', { command: 'gh pr checks 812' }, 1200),
  done('t3'),
  tool('t4', 'read', { path: 'site/download/index.html' }, 1200),
  done('t4'),
  { gate: 'more' },
  tool('t5', 'edit', { path: 'docs/release-notes-2.4.md' }, 1500),
  done('t5', 1500),
  think('The signing fix still waits on Apple.', 1500),
];

test('the coordinator stays in the header through streamed steps and completion', async ({ browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-feed-pi-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  fake.configure({ steps: STEPS, hold: true, answer: 'The changelog and download page are ready.' });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: 'harbor is ready.', project_path: harbor, agent_session: 'ses-seed', agent_host: 'pi' } } }),
  });

  const videoDir = shots ? join(shots, 'video') : undefined;
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', ...(videoDir ? { recordVideo: { dir: videoDir, size: { width: 1440, height: 900 } } } : {}) });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos. Keep me posted here.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);

  const pane = page.locator('section.ib-pane[data-co-chat]').first();
  const foot = pane.locator('[data-work-strip]');
  // The fourth tool follows the initial thinking step. Wait for the gate, not an intermediate frame.
  await expect(foot.locator('.ib-work-current')).toHaveText('Reading index.html', { timeout: 30_000 });
  const streaming = await geometry(pane);
  expect(streaming.face.visible).toBe(true);
  await expect(foot.locator('.ib-work-meta')).toHaveText(/^\d+ (s|min)$/);
  await expectStopInBox(pane);
  await expect(page.locator('[data-agents-section]').getByText('Release desk')).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, 'lines-desktop-light.png') });

  const phoneCtx = await browser.newContext({ ...devices['iPhone 15'], colorScheme: 'light' });
  const phone = await phoneCtx.newPage();
  phone.on('pageerror', (error) => errors.push(`phone: ${error.message}`));
  await phone.goto(`${url}#thread=${await pane.getAttribute('data-thread-id')}`);
  const phoneFoot = phone.locator('section.ib-pane[data-co-chat] [data-work-strip]').first();
  await expect(phoneFoot.locator('[data-run-steps-reel]')).toBeVisible({ timeout: 30_000 });
  await expect(phone.locator('[data-co-head] .ib-co-face')).toBeVisible();
  await expect(phoneFoot.locator('.ib-work-current')).toHaveText('Reading index.html');
  await expectStopInBox(phone.locator('section.ib-pane[data-co-chat]').first(), true);
  if (shots) {
    await phone.waitForTimeout(400);
    await phone.screenshot({ path: join(shots, 'lines-phone-light.png') });
  }

  fake.configure({ steps: STEPS, hold: true, open: ['more'], answer: 'The changelog and download page are ready.' });
  await expect(foot.locator('.ib-work-current')).toHaveText('Thinking', { timeout: 30_000 });
  await expect(foot.locator('.ib-work-meta')).toHaveText(/^\d+ (s|min)$/);
  expect(await geometry(pane)).toEqual(streaming);
  await page.waitForTimeout(shots ? 4000 : 0);
  fake.configure({ steps: STEPS, hold: false, open: ['more'], answer: 'The changelog and download page are ready.' });
  await expect(foot).toHaveCount(0, { timeout: 60_000 });
  await expect(pane.locator('.ib-co-head > .ib-co-face')).toBeVisible();
  const finished = await geometry(pane);
  expect(finished.edges).toHaveLength(1);
  expect({ ...finished, edges: [] }).toEqual(streaming);
  await page.waitForTimeout(shots ? 1500 : 0);

  // The chat just fits, and the person's send is what first makes it overflow: the view follows it to the
  // work controls, and the answer lands in view, with no "1 new".
  const room = await pane.locator('.ib-pbody').evaluate((b) => b.clientHeight - b.scrollHeight);
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: wide.width, height: wide.height - room + 20 });
  await expect.poll(() => pane.locator('.ib-pbody').evaluate((b) => b.scrollHeight <= b.clientHeight)).toBe(true);
  const beforeSend = await geometry(pane);
  fake.configure({ hold: true, steps: [think('Checking signing.')], answer: 'Signing still waits on Apple.' });
  await replyIn(pane, 'How is the signing fix going?');
  await expect(foot).toBeInViewport({ ratio: 1, timeout: 30_000 });
  await expect(foot.locator('[data-run-steps-reel]')).toBeVisible();
  expect(await geometry(pane)).toEqual(beforeSend);
  fake.configure({ hold: false, answer: 'Signing still waits on Apple.' });
  await expect(pane.getByText('Signing still waits on Apple.', { exact: false })).toBeInViewport({ timeout: 60_000 });
  await expect(pane.locator('.ib-npill-wrap').getByText(/1 new/)).toBeHidden();
  expect(await geometry(pane)).toEqual(beforeSend);
  await page.setViewportSize(wide);
  await expect(foot).toHaveCount(0, { timeout: 60_000 });
  await page.waitForTimeout(1500);

  // A reload whose coordinators arrive after the chat has drawn: nothing folds, and no message is an empty row.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const coordinators = /\/api\/inbox\/coordinators(\?|$)/;
  await page.route(coordinators, async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  const chat = page.locator('section.ib-pane').first();
  await expect(chat.locator('article.ib-message').first()).toBeVisible({ timeout: 30_000 });
  release();
  await expect(pane).toBeVisible({ timeout: 30_000 });
  await page.unroute(coordinators);
  const step = pane.locator('[data-fold-step]');
  while (await step.count()) await step.first().click();
  const foldedOrEmpty = () => pane.locator('article.ib-message').evaluateAll((all) => all.filter((a) => a.hasAttribute('data-folded') || a.getBoundingClientRect().height < 30 || !a.textContent?.trim()).length);
  expect(await foldedOrEmpty(), 'no folded or empty message after a reload').toBe(0);
  await expect(pane.getByText('How is the signing fix going?', { exact: true })).toBeVisible();
  // A coordinator reply offers no fold button. Its time does not fold it either.
  await expect(pane.locator('article[data-author="agent"] [data-fold-head]')).toHaveCount(0);
  await pane.locator('article[data-author="agent"] [data-full-when]').first().dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(await foldedOrEmpty(), 'a header click folds nothing').toBe(0);

  expect(errors).toEqual([]);
  fake.stopAll();
  await phoneCtx.close();
  const video = page.video();
  await desk.close();
  if (video && shots) renameSync(await video.path(), join(shots, 'face-and-lines.webm'));
});

/** The coordinator chat's shared reading column. FEED_SHOTS=<dir> also writes pictures. */
import { devices, expect, test, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.FEED_SHOTS ? resolve(process.env.FEED_SHOTS) : null;

test.afterAll(async () => removeInboxScratch());

/** Each message: whose it is, its visible body, spacing, and parts that stick out. */
const measureChat = (pane: Locator) =>
  pane.evaluate((section) => {
    const feed = section.querySelector<HTMLElement>('.ib-pbody')!;
    const articles = [...feed.querySelectorAll<HTMLElement>('article.ib-message:not([data-co-first])')];
    const rows = articles.map((article, i) => {
      const body = article.querySelector<HTMLElement>('.ib-co-person:not([open]) > summary, .ib-body')!;
      const box = article.getBoundingClientRect();
      const bounds = body.getBoundingClientRect();
      const card = body.querySelector('.question-block')?.getBoundingClientRect();
      const content = article.querySelector('.ib-msg')!.getBoundingClientRect();
      const previous = articles[i - 1];
      const out = [...body.querySelectorAll('p, li, pre, img, iframe, .question-block, [data-diagram-block]')].filter((part) => {
        const at = part.getBoundingClientRect();
        return at.width > 0 && (at.left < bounds.left - 1 || at.right > bounds.right + 1 || at.top < bounds.top - 1 || at.bottom > bounds.bottom + 1);
      });
      return {
        who: article.dataset.author === 'person' ? 'person' : article.hasAttribute('data-co-reply') ? 'coordinator' : 'guest',
        words: (body.textContent ?? '').trim().slice(0, 40),
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
        gap: previous?.nextElementSibling === article ? Math.round(box.top - previous.querySelector('.ib-msg')!.getBoundingClientRect().bottom) : null,
        out: out.map((part) => part.tagName + '.' + part.className),
        inset: Math.round(parseFloat(getComputedStyle(body).paddingLeft)),
        bottom: Math.round(box.bottom - content.bottom),
        card: card && { left: Math.round(card.left), right: Math.round(card.right) },
        filled: getComputedStyle(body).backgroundColor !== 'rgba(0, 0, 0, 0)',
      };
    });
    const style = getComputedStyle(feed);
    const at = feed.getBoundingClientRect();
    return { rows, feed: { left: Math.round(at.left + parseFloat(style.paddingLeft)), right: Math.round(at.left + feed.clientWidth - parseFloat(style.paddingRight)) }, sideways: feed.scrollWidth - feed.clientWidth };
  });

/** `touch`: the time row of the coordinator's last message in a row shows, and is part of the gap to the person's. */
async function expectColumn(pane: Locator, name: string, touch: boolean) {
  const { rows, feed, sideways } = await measureChat(pane);
  expect(sideways, `${name}: the chat scrolls sideways`).toBeLessThanOrEqual(0);
  rows.forEach((row, i) => {
    const said = `${name}: ${JSON.stringify(row)}`;
    expect.soft(row.filled, said).toBe(false);
    if (row.card) expect.soft(row.card, said).toEqual(feed);
    expect.soft(row.out, said).toEqual([]);
    expect.soft({ left: row.left, right: row.right }, said).toEqual(feed);
    expect.soft(row.inset, said).toBe(0);
    if (row.gap === null) return;
    const last = rows[i - 1]!;
    if (row.who === 'person' && last.who === 'person') {
      expect.soft(row.gap, said).toBeGreaterThan(0);
      expect.soft(row.gap, said).toBeLessThanOrEqual(16);
    } else if (last.who === 'coordinator') {
      // Enough room to separate plain answers, without a second gap after the action row.
      expect.soft(row.gap, said).toBeGreaterThanOrEqual(18);
      expect.soft(row.gap - last.bottom, said).toBeLessThanOrEqual(touch ? 20 : 12);
    }
  });
  // Nine answers in a row, then the coordinator speaks again after a guest.
  const answers = pane.locator('article[data-co-reply]:not([data-co-first])');
  await expect(answers.locator('.ib-co-byline:visible')).toHaveCount(2);
  for (const answer of [answers.first(), answers.last()]) {
    const line = (await answer.locator('.ib-co-byline').boundingBox())!;
    const body = (await answer.locator('.ib-msg').boundingBox())!;
    expect(line.x).toBe(body.x);
    expect(line.y + line.height).toBeLessThanOrEqual(body.y);
  }
  return rows;
}

test('both speakers use plain text aligned with cards, on a computer and a phone', async ({ browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-bubbles-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-coordinator-bubbles.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: 'On it.' } });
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
  const url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: harbor, env: { PATH: '/usr/bin:/bin', HOME: home } });
  const picture = join(harbor, 'download-page.png');
  const alternate = join(harbor, 'download-dark.png');
  const notes = join(harbor, 'release-notes-2.4.md');
  writeFileSync(notes, '# Harbor 2.4\n\nFaster installs.\n');
  const art = await browser.newPage({ viewport: { width: 800, height: 450 } });
  await art.setContent('<body style="margin:0;display:grid;place-items:center;height:100vh;background:#dfe7f5;font:600 34px system-ui">Download Harbor 2.4</body>');
  await art.screenshot({ path: picture });
  await art.evaluate(() => { document.body.style.background = '#1d2941'; document.body.style.color = 'white'; });
  await art.screenshot({ path: alternate });
  await art.close();
  const mcp = async (args: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: harbor, ...args } } }),
    });
    expect(res.ok).toBe(true);
  };
  await mcp({ body: 'harbor is ready.', agent_session: 'ses-harbor-seed', agent_host: 'claude-code' });

  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos. Keep me posted here.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  await expect.poll(() => fake.wakes().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const first = fake.wakes()[0]!;
  const pane = page.locator('section.ib-pane[data-co-chat]').first();
  // Its first message, the card, is the Inbox's and has a spec of its own (inbox-coordinator-first-message).
  const articles = pane.locator('article.ib-message:not([data-co-first])');
  await expect(articles).toHaveCount(2, { timeout: 30_000 });
  const chat = (await pane.getAttribute('data-thread-id'))!;
  const as = (body: string, more: Record<string, unknown> = {}) => mcp({ reply_to: first.id, agent_session: first.sessionId, agent_host: 'claude-code', body, ...more });

  await as('Three threads are going: the changelog, the download page and the signing fix. The changelog covers everything merged since 2.3, grouped by what a person would notice first, and the download page now offers the right build for the computer it is opened on.\n\nNext:\n\n- Merge the changelog once `docs/CHANGELOG.md` is read\n- Put the download page live\n- Tag **2.4** when Apple has signed the build');
  await as('Done.');
  await as('The check that failed:\n\n```ts\nexport async function notarize(build: string): Promise<{ status: "accepted" | "rejected"; log: string }> { return submit(build, { wait: true, timeout: 3600 }); }\n```');
  await as('| Repo | Branch | Checks | What is left before it ships |\n| --- | --- | --- | --- |\n| harbor | release/2.4 | green | Apple signs the build |\n| harbor-site | download-page | green | Nothing |\n| harbor-docs | changelog | running | One read by you |');
  await as(`This is how the page looks:\n\n![The new download page](${picture})`);
  await as('The release notes are ready to read.', { attachments: [notes] });
  await as('> [!NOTE]\n> Apple is slow today.\n\n```mermaid\nflowchart LR\n  A[Merge] --> B[Sign] --> C[Ship]\n```');
  await as(`Both layouts are ready.\n\n:::question\nWhich download page should ship?\n\n- [ ] Light — ![Light](${picture})\n- [ ] Dark — ![Dark](${alternate})\n:::`);
  await expect(articles).toHaveCount(10, { timeout: 30_000 });

  const send = async (words: string) => {
    await pane.getByRole('textbox', { name: /^(Reply|Message)/ }).fill(words);
    await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
    // Landed, not only on its way: what is written next comes after it.
    await expect(pane.locator('article[data-author="person"]:not([data-sending])').filter({ hasText: words })).toHaveCount(1, { timeout: 30_000 });
    await expect(pane.locator('article[data-sending]')).toHaveCount(0, { timeout: 30_000 });
  };
  // Two of the person's in a row: the first is being worked on, the second waits.
  fake.configure({ hold: true });
  await send('Wait for the signing fix, then ship. And tell the docs team before you tag, because they still want to change the install page and it takes them an hour.');
  await expect(articles).toHaveCount(11, { timeout: 30_000 });
  await send('Thanks');
  await expect(articles).toHaveCount(12, { timeout: 30_000 });
  await mcp({ reply_to: first.id, body: 'I checked the installer on a clean machine. It opens without a warning.', agent_session: 'ses-checker', agent_host: 'codex' });
  await expect(articles).toHaveCount(13, { timeout: 30_000 });
  await as('The installer is fine, so only the signing fix is left.');
  await expect(articles).toHaveCount(14, { timeout: 30_000 });

  const settled = async (p: Page) => {
    await expect(p.locator('section.ib-pane[data-co-chat] [data-diagram-block] svg').first()).toBeAttached({ timeout: 30_000 });
    // The left edge opens the collapsed sidebar over the toggle. Park on the header instead.
    await p.mouse.move(300, 12);
    await p.waitForTimeout(700);
  };
  const shoot = async (p: Page, name: string, size: { width: number; height: number }) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    const was = p.viewportSize()!;
    await p.setViewportSize(size);
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await p.waitForTimeout(700);
      await p.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
    }
    await p.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await p.setViewportSize(was);
  };

  await settled(page);
  const question = articles.filter({ has: page.locator('.question-block') });
  const tiles = question.locator('[data-question-tile]');
  await expect(tiles).toHaveCount(2);
  const rows = await expectColumn(pane, 'desktop', false);
  expect(rows.map((row) => row.who)).toEqual(['person', ...Array(9).fill('coordinator'), 'person', 'person', 'guest', 'coordinator']);
  // A pair of landscape options fits side by side with the threads pane open.
  expect((await tiles.first().boundingBox())!.y).toBe((await tiles.last().boundingBox())!.y);
  const card = question.locator('.question-block');
  await card.hover();
  const box = (await card.boundingBox())!;
  expect((await question.locator('[data-message-reply]').boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height);
  // Even short messages have the full column. Revealing actions never shifts the next message.
  for (const words of ['Done.', 'Three threads are going', 'The check that failed']) {
    const article = articles.filter({ hasText: words }).first();
    const before = (await article.boundingBox())!;
    const next = (await article.locator('xpath=following-sibling::article[1]').boundingBox())!;
    await article.locator('.ib-body').hover();
    await expect(article.locator(':scope > .ib-fline')).toHaveCSS('opacity', '1');
    const after = (await article.boundingBox())!;
    const nextAfter = (await article.locator('xpath=following-sibling::article[1]').boundingBox())!;
    expect(after.height, words).toBe(before.height);
    expect(nextAfter.y - after.y, words).toBe(next.y - before.y);
    const bounds = (await article.locator('.ib-body').boundingBox())!;
    const strip = (await article.locator('.ib-fl-tm').boundingBox())!;
    expect(strip.y, words).toBeGreaterThanOrEqual(bounds.y + bounds.height);
    await expect(article.locator('[data-message-reply]')).toBeVisible();
  }
  // The other agent's name is whole.
  const name = articles.filter({ hasText: 'I checked the installer' }).locator('.ib-who-btn');
  await expect(name).toHaveText('Codex');
  expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await shoot(page, 'chat-desktop', { width: 1440, height: 900 });
  await shoot(page, 'column-desktop', { width: 1440, height: 2900 });

  // A wide chat keeps prose readable while illustrations and decisions can use the space.
  await page.setViewportSize({ width: 1900, height: 1100 });
  await pane.locator('.ib-co-navtoggle').click({ timeout: 10_000 });
  await pane.getByRole('button', { name: 'Hide Threads' }).click();
  await expect(page.locator('.ib-co-dock')).toBeHidden();
  await settled(page);
  const prose = articles.filter({ hasText: 'Three threads are going' }).locator('.ib-body p').first();
  const paragraph = (await prose.boundingBox())!;
  const decision = (await card.boundingBox())!;
  expect(paragraph.x).toBe(decision.x);
  expect(paragraph.width).toBe(800);
  expect(decision.width).toBe(1080);
  await shoot(page, 'wide', { width: 1900, height: 1100 });
  await pane.getByRole('button', { name: 'Show Threads' }).click();
  await expect(page.locator('.ib-co-dock')).toBeVisible();
  await settled(page);
  expect((await prose.boundingBox())!.width).toBe(paragraph.width);
  await shoot(page, 'wide-threads', { width: 1900, height: 1100 });
  await pane.locator('.ib-co-navtoggle').click({ timeout: 10_000 });

  // A narrow window, then a phone.
  await page.setViewportSize({ width: 800, height: 900 });
  await settled(page);
  await expectColumn(pane, 'narrow', false);
  await shoot(page, 'column-narrow', { width: 800, height: 2900 });

  const { defaultBrowserType: _b, ...iphone } = devices['iPhone 15'];
  const phoneCtx = await browser.newContext({ ...iphone, colorScheme: 'light' });
  const phone = await phoneCtx.newPage();
  phone.on('pageerror', (error) => errors.push(`phone: ${error.message}`));
  await phone.goto(`${url}#thread=${chat}`);
  const phonePane = phone.locator('section.ib-pane[data-co-chat]').first();
  await expect(phonePane.locator('article.ib-message').first()).toBeVisible({ timeout: 30_000 });
  const step = phonePane.locator('[data-fold-step]');
  while (await step.count()) await step.first().click();
  await expect(phonePane.locator('article.ib-message:not([data-co-first])')).toHaveCount(14);
  await phone.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settled(phone);
  await expectColumn(phonePane, 'phone', true);
  // The last of its messages in a row shows its time and buttons; any other shows them on a tap.
  await expect(phonePane.locator('article[data-co-reply]').last().locator('[data-message-more]')).toBeVisible();
  const quiet = phonePane.locator('article[data-co-reply]').filter({ hasText: 'Done.' });
  await expect(quiet.locator('[data-message-more]')).toBeHidden();
  await quiet.locator('.ib-body').tap();
  await expect(quiet.locator('[data-message-more]')).toBeVisible();
  await phone.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await shoot(phone, 'chat-phone', { width: 393, height: 852 });
  await shoot(phone, 'column-phone', { width: 393, height: 3600 });

  // Plans and action items get the same width even without a picture.
  await as(':::action\nCheck the release notes\n\nWhere: [Release notes](https://example.org/notes)\n:::');
  await as(':::plan\nShip 2.4\n1. Sign the installer\n2. Publish the release\n:::');
  for (const selector of ['[data-action-group]', '[data-plan-card]']) {
    const block = pane.locator(selector).first();
    await expect(block).toBeVisible();
    const space = await block.evaluate(el => el.closest('article.ib-message')!.clientWidth - el.getBoundingClientRect().width);
    expect(Math.abs(space), selector).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
  fake.stopAll();
  await phoneCtx.close();
  await desk.close();
});

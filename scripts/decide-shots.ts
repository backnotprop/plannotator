/**
 * PROTOTYPE (design/decide-page): a throwaway Inbox with made-up work, photographed in the owner's look.
 * Run on a build machine after `build:review`, `build:hook` and the binary compile:
 *   bun run scripts/decide-shots.ts
 */
import { chromium, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from './inbox-sim';
import { inboxScratch, removeInboxScratch } from '../tests/e2e/inbox-scratch';
import { NO_BROWSER } from '../tests/helpers/no-browser';
import { writeAgentCliStubs } from '../tests/e2e/agent-cli-stubs';

const binary = resolve('.local/plannotator');
const out = resolve('.local/decide-shots');
mkdirSync(out, { recursive: true });

const page = (inner: string, bg = '#f6f3ee') => `<!doctype html><body style="margin:0;background:${bg};font:15px/1.45 -apple-system,Inter,Segoe UI,sans-serif;color:#1d1b18">${inner}</body>`;
const bar = (title: string) => `<div style="display:flex;justify-content:space-between;padding:16px 24px;border-bottom:1px solid #e4ded4;background:#fff"><b>Harbor</b><span style="color:#6d665c">${title}</span></div>`;
const button = (t: string) => `<span style="display:inline-block;background:#1f6f54;color:#fff;border-radius:8px;padding:10px 18px;font-weight:600">${t}</span>`;
const emptyA = page(bar('Your cart') + `<div style="padding:52px;text-align:center"><div style="font-size:22px;font-weight:650;margin-bottom:8px">Your cart is empty</div><div style="color:#6d665c;margin-bottom:22px">Items you add show up here.</div>${button('Browse the shop')}</div>`);
const emptyB = page(bar('Your cart') + `<div style="padding:28px"><div style="font-size:20px;font-weight:650;margin-bottom:14px">Nothing here yet. Picked for you:</div><div style="display:flex;gap:14px">${['Tide clock · $48', 'Rope basket · $32', 'Brass lamp · $90'].map((n, i) => `<div style="flex:1;background:#fff;border:1px solid #e4ded4;border-radius:10px;overflow:hidden"><div style="height:110px;background:${['#cfe0d8', '#ead9c0', '#d8d3ea'][i]}"></div><div style="padding:10px">${n}</div></div>`).join('')}</div></div>`);
const settings = (grouped: boolean) => page(bar('Settings') + `<div style="padding:28px;max-width:520px">${grouped
  ? `<div style="font-weight:650;margin-bottom:10px">Notifications</div><div style="background:#fff;border:1px solid #e4ded4;border-radius:12px">${['Order shipped', 'Price drops', 'Weekly summary'].map((n) => `<div style="display:flex;justify-content:space-between;padding:14px 16px;border-bottom:1px solid #eee8de">${n}<span style="width:36px;height:20px;border-radius:20px;background:#1f6f54"></span></div>`).join('')}</div>`
  : ['Order shipped', 'Theme', 'Price drops', 'Language', 'Weekly summary'].map((n) => `<div style="display:flex;justify-content:space-between;background:#fff;border:1px solid #e4ded4;border-radius:12px;padding:14px 16px;margin-bottom:14px">${n}<span style="width:36px;height:20px;border-radius:20px;background:#b9b2a6"></span></div>`).join('')}</div>`);

const q = (lines: string[]) => [':::question', ...lines, ':::'].join('\n');

async function main() {
  const root = inboxScratch('plannotator-decide-shots-');
  const dataDir = join(root, 'data');
  const stubs = writeAgentCliStubs(join(root, 'agent-clis'));
  const env = {
    PATH: `${stubs}:${process.env.PATH ?? ''}`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_TEST_SANDBOX: root,
  };
  // The owner's look.
  const config = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...config, theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  if (started.status !== 0) throw new Error(started.stderr);
  const url = started.stdout.trim();
  const port = new URL(url).port;

  const browser = await chromium.launch();
  const draw = await browser.newPage({ viewport: { width: 640, height: 360 }, deviceScaleFactor: 2 });
  const projects = Object.fromEntries(['harbor', 'fern-api', 'quill-docs'].map((n) => [n, scratchProject(join(root, 'src'), n)]));
  const picture = async (project: string, name: string, html: string) => {
    mkdirSync(join(projects[project]!, 'shots'), { recursive: true });
    await draw.setContent(html);
    await draw.screenshot({ path: join(projects[project]!, 'shots', name) });
  };
  await picture('harbor', 'cart-a.png', emptyA);
  await picture('harbor', 'cart-b.png', emptyB);
  await picture('harbor', 'settings-before.png', settings(false));
  await picture('harbor', 'settings-after.png', settings(true));

  const agent = (name: string, host: string) => SimAgent.connect({ binary, env, name, host });
  const claude = await agent('Claude Code', 'claude-code');
  const codex = await agent('Codex', 'codex');
  const claude2 = await agent('Claude Code', 'claude-code');
  const opencode = await agent('OpenCode', 'opencode');

  await claude2.send({ project_path: projects['quill-docs']!, thread: 'Docs search ranking', body: ['Search now ranks by section. One call is left before it goes out.', '', q([
    'Should guides rank above API pages in docs search?', '',
    'You asked for search that "finds the how-to first". Today API pages fill the top of the results.', '',
    '- [ ] Yes, guides first', '- [ ] No, keep the order by match score', '', 'Recommended: Yes, guides first',
  ])].join('\n') });
  await codex.send({ project_path: projects['fern-api']!, thread: 'Partner rate limits', body: ['The limiter is in and load tested.', '', q([
    'Raise the partner limit to 600 requests a minute?', '',
    'Partners get 300 a minute today and two of them hit it daily. 600 doubles the worst-case load on the orders database, which peaked at 40% in the test.', '',
    '- [ ] Raise to 600', '- [ ] Keep 300', '', 'Recommended: Raise to 600', 'Holds up: the partner launch email', 'Stakes: every partner integration',
  ])].join('\n') });
  const stopped = await claude.send({ project_path: projects['harbor']!, thread: 'Checkout redesign', body: ['The new checkout is built and passes its tests on desktop and phone. One screen is left: what a shopper sees with nothing in the cart. About one in six visits to the cart page land there, mostly from the header icon on a first visit.', '', 'I built both versions below on a branch. Each takes under an hour to finish; B also needs the recommendations service, which the product page already uses.', '', q([
    'Which empty cart should the new checkout show?', '',
    'You asked to "make the empty cart less of a dead end". Today it is one grey line with no way onward.', '',
    '- [ ] A · One button — ![One button](shots/cart-a.png) A short message and one way back to the shop.',
    '- [ ] B · Suggestions — ![Suggestions](shots/cart-b.png) Three products under the message.', '',
    'Recommended: B · Suggestions', 'Stopped: the checkout cannot ship without this screen',
  ])].join('\n') });
  await opencode.send({ project_path: projects['harbor']!, thread: 'Search logs', body: ['The log exporter is ready once the formats are picked.', '', ':::question-multi', 'Which formats should the search logs export?', '', '- [ ] CSV', '- [ ] Parquet', '- [ ] JSON lines', '', 'Recommended: CSV', ':::'].join('\n') });
  await claude.send({ project_path: projects['harbor']!, thread: 'Settings page tidy', body: 'The three notification switches now sit together.\n\n![Before](shots/settings-before.png)\n\n![After](shots/settings-after.png)' });
  await codex.send({ project_path: projects['fern-api']!, subject: 'Nightly import', body: 'The nightly import ran in 6 minutes. Nothing needs you.' });

  await codex.send({ project_path: projects['fern-api']!, thread: 'Log retention', body: ['The exporter now trims old logs on its own, and the nightly job is running.', '', 'Decided: search logs are kept for 30 days, then deleted. Change `export.retention_days` to keep them longer.'].join('\n') });
  await claude2.send({ project_path: projects['quill-docs']!, thread: 'Docs search ranking', body: 'Decided: the search box keeps the last five searches on this device only; I can remove that in one commit.' });
  await codex.send({ project_path: projects['fern-api']!, thread: 'Orders database cleanup', body: ['Orders moved to the new table two weeks ago and every read and write goes there now. The old table still holds 4.1 million rows and costs about $60 a month.', '', q([
    'Delete the old orders table?', '',
    'You asked me to "finish the orders move". This is its last step. Refunds older than two weeks were checked against the new table and match.', '',
    '- [ ] Delete it now', '- [ ] Keep it one more month', '', 'Recommended: Keep it one more month', 'Reversible: no — the backup is only kept for 7 days',
  ])].join('\n') });
  const prefs = () => fetch(`http://127.0.0.1:${port}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await prefs();

  const open = async (width: number, height: number, sidebar: boolean, phone = false) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 3 : 1, colorScheme: 'dark', isMobile: phone, hasTouch: phone });
    await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: sidebar ? 'true' : 'false', url }]);
    const p = await context.newPage();
    p.on('pageerror', (e) => console.log('pageerror', e.message));
    p.on('console', (m) => { if (m.type() === 'error') console.log('console', m.text()); });
    return p;
  };
  const card = (p: Page) => p.locator('.ib-decide [data-decision-card]');
  const settle = async (p: Page) => {
    await p.waitForTimeout(1500);
  };
  const shot = async (name: string, p: Page, ready: () => Promise<unknown>) => {
    try {
      await ready();
      if (!name.startsWith('phone-swipe')) await p.mouse.move((p.viewportSize()?.width ?? 800) / 2, 700);
      await settle(p);
    } catch (error) {
      console.log('NOT READY', name, String(error).slice(0, 300));
    }
    await p.screenshot({ path: join(out, name + '.png') });
    console.log('shot', name);
  };
  const go = async (p: Page, hash: string) => {
    await p.goto('about:blank');
    await p.goto(url.replace(/#.*$/, '') + '#' + hash);
  };

  const desk = await open(1900, 1100, false);
  // Today: the only way in is inside one thread.
  await go(desk, `thread=${stopped.thread_id}`);
  await shot('today-thread', desk, () => desk.locator('section.ib-pane [data-open-questions]').waitFor());
  await desk.locator('section.ib-pane [data-open-questions]').click();
  await desk.locator('[data-thread-decide]').click();
  await shot('today-decide', desk, () => desk.locator('dialog.ib-dm [data-decision-card]').waitFor());

  for (const name of ['Orders database cleanup', 'Log retention']) {
    await go(desk, '');
    await desk.locator('.ib-row, [data-thread-row], li', { hasText: name }).first().click();
    if (name === 'Log retention') { await shot('today-going', desk, () => desk.locator('section.ib-pane article').first().waitFor()); continue; }
    await desk.locator('section.ib-pane [data-open-questions]').click();
    await desk.locator('[data-thread-decide]').click();
    await shot('today-orders', desk, () => desk.locator('dialog.ib-dm [data-decision-card]').waitFor());
  }

  await go(desk, 'decide=a');
  await shot('a', desk, () => card(desk).waitFor());
  await desk.locator('[data-decide-sendto]').click();
  await shot('a-send-to', desk, () => desk.getByRole('menu').waitFor());
  await desk.keyboard.press('Escape');
  await desk.locator('[data-decide-snooze]').click();
  await shot('a-snooze', desk, () => desk.getByRole('menu').waitFor());
  await desk.keyboard.press('Escape');
  await go(desk, 'decide=a&item=going');
  await shot('a-going', desk, () => desk.locator('.ib-decide-went').waitFor());
  await go(desk, 'decide=a&item=finished');
  await shot('a-going-finished', desk, () => desk.locator('.ib-decide img').first().waitFor());
  await go(desk, 'decide=c&item=going');
  await shot('c-going', desk, () => desk.locator('.ib-decide-went').waitFor());
  for (const [name, choice] of [['a-undo-card', 'Delete the old orders table?']] as const) {
    await go(desk, 'decide=c');
    await desk.locator('.ib-decide-queue button', { hasText: choice }).click();
    await shot(name, desk, () => desk.locator('.ib-decide [data-decision-card]', { hasText: choice }).waitFor());
  }
  await go(desk, 'decide=b');
  await shot('b', desk, () => card(desk).waitFor());
  await go(desk, 'decide=c');
  await shot('c', desk, () => card(desk).waitFor());

  const side = await open(1900, 1100, true);
  await go(side, 'decide=a');
  await shot('a-sidebar', side, () => card(side).waitFor());

  // The cold reader's pictures: the same three situations in every look, then ten cards in a row.
  for (const look of ['a', 'b', 'c']) {
    const until = async (words: string) => {
      for (let i = 0; i < 9 && !(await card(desk).filter({ hasText: words }).count()); i++) {
        await desk.locator('.ib-decide').getByRole('button', { name: /^(Next|Later)/ }).first().click();
        await desk.waitForTimeout(700);
      }
    };
    for (const [name, words] of [['cart', 'Which empty cart'], ['orders', 'Delete the old orders table?']] as const) {
      await go(desk, `decide=${look}`);
      await shot(`cr-${look}-${name}`, desk, async () => { await card(desk).waitFor(); await until(words); await card(desk).filter({ hasText: words }).waitFor({ timeout: 5000 }); });
    }
    await go(desk, `decide=${look}`);
    await shot(`cr-${look}-going`, desk, async () => {
      await card(desk).waitFor();
      await desk.locator('.ib-decide .ib-flip button').last().click();
      const went = desk.locator('.ib-decide-went');
      await went.waitFor({ timeout: 8000 });
      for (let i = 0; i < 4 && !(await went.filter({ hasText: /search logs/i }).count()); i++) {
        await went.locator('[data-decision-send]').click();
        await desk.waitForTimeout(700);
      }
    });
    await go(desk, `decide=${look}`);
    for (let i = 1; i <= 5; i++) {
      await shot(`cr-${look}-seq-${i}`, desk, () => card(desk).waitFor());
      await desk.locator('.ib-decide').getByRole('button', { name: /^Later/ }).first().click({ timeout: 3000 }).catch(() => console.log('no Later', look, i));
    }
  }
  const phone = await open(390, 844, false, true);
  await go(phone, 'decide=a');
  await shot('phone-a', phone, () => card(phone).waitFor());
  // A swipe held mid-way, each direction.
  for (const [name, dx] of [['phone-swipe-right', 150], ['phone-swipe-left', -150]] as const) {
    const box = (await card(phone).boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + 60;
    await phone.mouse.move(x, y);
    await phone.mouse.down();
    await phone.mouse.move(x + dx, y, { steps: 8 });
    await shot(name, phone, async () => {});
    await phone.mouse.move(x, y, { steps: 8 });
    await phone.mouse.up();
  }
  await go(phone, 'decide=a&item=going');
  await shot('phone-a-going', phone, () => phone.locator('.ib-decide-went').waitFor());
  await go(phone, 'decide=b');
  await shot('phone-b', phone, () => phone.locator('.ib-pane').waitFor());

  for (const a of [claude, codex, claude2, opencode]) await a.close();
  await browser.close();
  await removeInboxScratch(root);
}

await main();
process.exit(0);

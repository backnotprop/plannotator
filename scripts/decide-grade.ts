/**
 * PROTOTYPE (design/decide-page): a throwaway Inbox with made-up work, photographed in the owner's look.
 * Run on a build machine after `build:review`, `build:hook` and the binary compile:
 *   bun run scripts/decide-shots.ts
 */
import { chromium, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from './inbox-sim';
import { inboxScratch, removeInboxScratch } from '../tests/e2e/inbox-scratch';
import { NO_BROWSER } from '../tests/helpers/no-browser';
import { writeAgentCliStubs } from '../tests/e2e/agent-cli-stubs';

const binary = resolve('.local/plannotator');
const [W, H] = (process.env.VIEW ?? '1900x1000').split('x').map(Number) as [number, number];
const out = resolve(process.env.OUT ?? '.local/grade-shots');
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

  await picture('harbor', 'cart-today.png', page(bar('Your cart') + `<div style="padding:52px;color:#9a9388">Your cart is empty.</div>`));
  mkdirSync(join(projects['harbor']!, 'notes'), { recursive: true });
  writeFileSync(join(projects['harbor']!, 'notes', 'checkout.md'), ['# Checkout notes', '', 'What the cart page saw last month:', '', '| Came from | Visits | Left without buying |', '| --- | --- | --- |', '| Header icon, first visit | 4,120 | 81% |', '| Product page | 9,870 | 38% |', '| Email link | 1,240 | 44% |', '', '## What both versions keep', '', '- The same header and total line', '- One press back to the shop'].join('\n'));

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
    'Shows: ![The empty cart today](shots/cart-today.png)', 'Shows: [Checkout notes](notes/checkout.md)',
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


  // Card evals' made-up look-alikes, one thread each, under neutral names (the name shows on screen).
  cpSync(resolve('scripts/lookalikes/pics'), '/tmp/card-evals-lookalikes/pics', { recursive: true });
  const names: Record<string, string> = { '01': 'Sidebar layout', '02': 'Projects list', '03': 'Thread header', '04': 'Shorter header', '05': 'Export formats', '06': 'Cloud agents', '07': 'Image tool strip', '08': 'Sending answers' };
  const cards = JSON.parse(readFileSync(resolve('scripts/lookalikes/lookalikes.json'), 'utf8')) as { id: string; markdown: string }[];
  const lookAgent = await agent('Claude Code', 'claude-code');
  for (const c of cards) await lookAgent.send({ project_path: projects['harbor']!, thread: names[c.id.slice(3, 5)]!, body: c.markdown });

  const targets = [
    ...cards.map((c) => ({ id: c.id, row: names[c.id.slice(3, 5)]! })),
    { id: 'cart', row: 'Which empty cart' }, { id: 'orders', row: 'Delete the old orders table' }, { id: 'going', row: 'Search logs are kept' },
  ];
  const context = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: 'dark' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url }]);
  const p = await context.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url.replace(/#.*$/, '') + '#decide=a');
  await p.locator('.ib-decide').waitFor({ timeout: 20000 });
  await p.waitForTimeout(4000);
  const page_ = p.locator('.ib-decide');
  const settle = () => p.waitForTimeout(2200);
  for (const { id, row } of targets) {
    const shot = async (state: string) => { await p.screenshot({ path: join(out, `${id}-${state}.png`) }); };
    try {
      if (!(await page_.count())) { await p.goto(url.replace(/#.*$/, '') + '#decide=a'); await page_.waitFor({ timeout: 20000 }); await p.waitForTimeout(3000); }
      await p.locator('.ib-decide-where').click({ timeout: 5000 });
      await p.locator('.ib-decide-row').filter({ has: p.locator(`small:text-is("${row}")`) }).or(p.locator('.ib-decide-row').filter({ has: p.locator(`b:text-matches("^${row}")`) })).first().click({ timeout: 5000 });
      await settle();
      await p.mouse.move(2, 500);
      await shot('card');
      // Does the card fit the window with nothing to scroll? (the page's own rule)
      const fit = await p.evaluate(() => { const m = document.querySelector<HTMLElement>('.ib-decide .ib-dm-main'); return m ? m.scrollHeight - m.clientHeight : null; });
      console.log(`FIT ${id} ${W}x${H} ${fit === null ? 'no-card' : fit <= 1 ? 'fits' : 'scrolls by ' + fit}`);
      await p.locator('.ib-decide-where').click({ timeout: 5000 });
      await p.waitForTimeout(800);
      await shot('list');
      await p.keyboard.press('Escape');
      await p.waitForTimeout(800);
      let look = page_.locator('[data-question-look-preview], [data-question-look-tile]');
      if (!(await look.count())) look = page_.locator('[data-question-zoom]');
      if (await look.count()) {
        await look.first().click({ timeout: 5000 });
        await settle();
        await shot('basedon');
        await p.keyboard.press('Escape');
        await p.waitForTimeout(2000);
      } else console.log(id, 'nothing under Based on');
      await page_.locator('.ib-decide-source .ib-decide-thread').first().click({ timeout: 5000 });
      await settle();
      await shot('thread');
      await p.getByRole('button', { name: 'Back to the decision' }).click({ timeout: 5000 });
      await settle();
      await shot('back');
      console.log(id, 'ok', await p.locator('.ib-decide-where').innerText().catch(() => 'no counter'));
    } catch (e) {
      console.log(id, 'FAILED', String(e).slice(0, 200));
      await shot('failed');
    }
  }
  console.log('errors', errors.slice(0, 5).join(' | '), 'still on Decide', await page_.count());
  for (const a of [claude, codex, claude2, opencode, lookAgent]) await a.close();
  await browser.close();
  await removeInboxScratch(root);
}

await main();
process.exit(0);

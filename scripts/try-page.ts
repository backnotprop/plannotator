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
const out = resolve('.local/try-shots');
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


  // Everything the page reads, and what the server says back to an answer, so a page with no server can replay it.
  const seen = new Map<string, { status: number; type: string; body: string }>();
  const record = (p: Page) => p.on('response', async (response) => {
    const at = new URL(response.url());
    if (!at.pathname.startsWith('/api/')) return;
    const method = response.request().method();
    if (at.pathname.endsWith('/events')) return;
    try {
      const body = await response.body();
      const entry = { status: response.status(), type: response.headers()['content-type'] ?? 'application/json', body: body.toString('base64') };
      const key = `${method} ${at.pathname}${at.search}`;
      if (!seen.has(key)) seen.set(key, entry);
      if (!seen.has(`${method} ${at.pathname}`)) seen.set(`${method} ${at.pathname}`, entry);
    } catch {}
  });
  const base = url.replace(/#.*$/, '');
  const visit = async (width: number, height: number, phone: boolean, hash: string, act?: (p: Page) => Promise<void>) => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', isMobile: phone, hasTouch: phone });
    await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url }]);
    const p = await context.newPage();
    record(p);
    await p.goto(base + '#' + hash);
    await p.locator('.ib-decide').waitFor({ timeout: 20000 });
    await p.waitForTimeout(3000);
    await act?.(p);
    await context.close();
  };
  const walk = async (p: Page) => {
    const page_ = p.locator('.ib-decide');
    const tap = async (l: ReturnType<typeof p.locator>) => { await l.first().click({ timeout: 2500 }).catch(() => {}); await p.waitForTimeout(1500); };
    // The thread in place, and each thing under "Based on", so their answers are recorded.
    await tap(page_.locator('.ib-decide-source .ib-decide-thread'));
    await tap(page_.getByRole('button', { name: 'Back to the decision' }));
    await tap(page_.getByText('Checkout notes').last());
    await tap(p.getByRole('button', { name: 'Close file' }));
    for (let i = 0; i < 12; i++) {
      await tap(page_.getByRole('button', { name: 'Next', exact: true }));
      await tap(page_.locator('.ib-decide-source .ib-decide-thread'));
      await tap(page_.getByRole('button', { name: 'Back to the decision' }));
    }
    for (let i = 0; i < 4; i++) await tap(page_.locator('.ib-decide-went [data-decision-send]'));
  };
  await visit(1900, 1000, false, 'decide=a', walk);
  await visit(390, 844, true, 'decide=a', walk);
  // Answers last: they change what the server holds.
  await visit(1900, 1000, false, 'decide=a', async (p) => {
    for (let i = 0; i < 8; i++) {
      const accept = p.locator('.ib-decide').getByRole('button', { name: /^Accept recommended/ });
      if (await accept.count()) await accept.first().click().catch(() => {});
      await p.locator('.ib-decide').getByRole('button', { name: /^Send$/ }).first().click({ timeout: 2500 }).catch(() => {});
      await p.waitForTimeout(2500);
    }
  });

  const answers = Object.fromEntries(seen);
  console.log('recorded', Object.keys(answers).length, Object.keys(answers).filter((k) => k.startsWith('POST')).join(' | '));
  const shim = readFileSync(resolve('scripts/try-shim.js'), 'utf8').replace('__RECORDED__', () => JSON.stringify(answers).replace(/</g, '\\u003c'));
  const built = readFileSync(resolve('.local/try-build/index.html'), 'utf8').replace(/<script[^>]*plannotator-themes\.js[^>]*><\/script>/, '');
  const html = built.replace('<head>', () => `<head><script>${shim}</script>`);
  writeFileSync(join(out, 'decide-try.html'), html);
  console.log('page bytes', html.length);

  // Try it the way a host serves it: no origin of its own, no server behind it.
  const server = Bun.serve({ port: 0, fetch: () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': 'sandbox allow-scripts allow-popups' } }) });
  for (const [name, width, height, phone] of [['try-desk', 1900, 1000, false], ['try-phone', 390, 844, true]] as const) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', isMobile: phone, hasTouch: phone });
    const p = await context.newPage();
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`http://127.0.0.1:${server.port}/`);
    await p.waitForTimeout(5000);
    await p.screenshot({ path: join(out, `${name}.png`) });
    const card = p.locator('.ib-decide [data-decision-card]');
    console.log(name, 'card', await card.count(), (await card.first().innerText().catch(() => '')).slice(0, 60).replace(/\n/g, ' '));
    const shot = async (label: string, open: () => Promise<void>, close: () => Promise<void>) => {
      await open().catch((e) => console.log(name, 'no', label, String(e).slice(0, 120)));
      await p.waitForTimeout(2500);
      await p.screenshot({ path: join(out, `${name}-${label}.png`) });
      await close().catch(() => {});
      await p.waitForTimeout(1200);
    };
    await shot('list', () => p.locator('.ib-decide-where').click({ timeout: 4000 }), () => p.keyboard.press('Escape'));
    await shot('file', () => p.locator('.ib-decide').getByText('Checkout notes').last().click({ timeout: 4000 }), () => p.getByRole('button', { name: 'Close file' }).click({ timeout: 4000 }));
    await shot('thread', () => p.locator('.ib-decide-source .ib-decide-thread').first().click({ timeout: 4000 }), () => p.getByRole('button', { name: 'Back to the decision' }).click({ timeout: 4000 }));
    await shot('next', () => p.locator('.ib-decide').getByRole('button', { name: 'Next', exact: true }).click({ timeout: 4000 }), () => p.locator('.ib-decide').getByRole('button', { name: 'Back', exact: true }).click({ timeout: 4000 }));
    console.log(name, 'where', await p.locator('.ib-decide-where').innerText().catch(() => 'none'));
    await p.locator('.ib-decide').getByRole('button', { name: /^Accept recommended/ }).first().click({ timeout: 4000 }).catch(() => console.log('no Accept'));
    await p.waitForTimeout(3000);
    await p.screenshot({ path: join(out, `${name}-answered.png`) });
    console.log(name, 'after answer', (await card.first().innerText().catch(() => '')).slice(0, 60).replace(/\n/g, ' '));
    await p.locator('.ib-decide').getByRole('button', { name: /^Send$/ }).first().click({ timeout: 4000 }).catch(() => console.log(name, 'no Send'));
    await p.waitForTimeout(3000);
    await p.screenshot({ path: join(out, `${name}-sent.png`) });
    console.log(name, 'after send still first card:', (await p.locator('.ib-decide [data-decision-card]').first().innerText().catch(() => '')).includes('Which empty cart'));
    if (!phone) {
      const before = (await card.first().innerText().catch(() => '')).slice(0, 200);
      await p.mouse.click(5, 500);
      await p.keyboard.press('2');
      await p.waitForTimeout(1200);
      console.log(name, 'key 2 picked:', await p.locator('.ib-decide .ib-dm-card [data-question-control]:checked').count());
      await p.keyboard.press('Enter');
      await p.waitForTimeout(3000);
      console.log(name, 'Enter moved on:', (await card.first().innerText().catch(() => '')).slice(0, 200) !== before);
    }
    console.log(name, 'errors', errors.slice(0, 5).join(' | '));
    await context.close();
  }
  server.stop(true);
  for (const a of [claude, codex, claude2, opencode]) await a.close();
  await browser.close();
  await removeInboxScratch(root);
}

await main();
process.exit(0);

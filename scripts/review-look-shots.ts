/** Temporary (not for the PR): a throwaway Inbox with a made-up coordinator, its Chat and Review photographed. */
import { chromium, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from './inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from '../tests/e2e/inbox-scratch';
import { NO_BROWSER } from '../tests/helpers/no-browser';
import { markTourDecided } from '../tests/helpers/tour-decided';
import { writeAgentCliStubs } from '../tests/e2e/agent-cli-stubs';

const tag = process.argv[2] ?? 'after';
const binary = resolve('.local/plannotator');
const out = resolve('.local/review-shots');
mkdirSync(out, { recursive: true });

const page = (inner: string) => `<!doctype html><body style="margin:0;background:#f6f3ee;font:15px/1.45 -apple-system,Inter,sans-serif;color:#1d1b18">${inner}</body>`;
const bar = (t: string) => `<div style="display:flex;justify-content:space-between;padding:16px 24px;border-bottom:1px solid #e4ded4;background:#fff"><b>Harbor</b><span style="color:#6d665c">${t}</span></div>`;
const cart = (rich: boolean) => page(bar('Your cart') + (rich
  ? `<div style="padding:28px"><div style="font-size:20px;font-weight:650;margin-bottom:14px">Picked for you</div><div style="display:flex;gap:14px">${['#cfe0d8', '#ead9c0', '#d8d3ea'].map((c) => `<div style="flex:1;height:150px;border-radius:10px;background:${c}"></div>`).join('')}</div></div>`
  : `<div style="padding:52px;text-align:center"><div style="font-size:22px;font-weight:650">Your cart is empty</div><div style="margin-top:16px"><span style="background:#1f6f54;color:#fff;border-radius:8px;padding:10px 18px">Browse the shop</span></div></div>`));

async function main() {
  const root = inboxScratch('plannotator-review-look-');
  const dataDir = join(root, 'data');
  const stubs = writeAgentCliStubs(join(root, 'agent-clis'));
  markTourDecided(dataDir);
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  const env = {
    PATH: `${stubs}:${process.env.PATH ?? ''}`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  rememberInboxOf(dataDir);
  if (started.status !== 0) throw new Error(started.stderr);
  const url = started.stdout.trim();
  const base = `http://127.0.0.1:${new URL(url).port}`;
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${path}: ${text}`);
    return text;
  };

  const project = scratchProject(join(root, 'src'), 'harbor');
  const browser = await chromium.launch();
  const draw = await browser.newPage({ viewport: { width: 640, height: 360 }, deviceScaleFactor: 2 });
  mkdirSync(join(project, 'shots'), { recursive: true });
  for (const [name, rich] of [['cart-a.png', false], ['cart-b.png', true]] as const) {
    await draw.setContent(cart(rich));
    await draw.screenshot({ path: join(project, 'shots', name) });
  }

  const say = async (session: string, args: Record<string, unknown>) => {
    const text = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: 'claude-code', agent_session: session, ...args } } });
    const sent = (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent?: { thread_id: string; message_id: string; questions?: { key: string }[] } } }).result.structuredContent;
    if (!sent) throw new Error(text);
    return sent;
  };
  const chat = await say('lead', { subject: 'Checkout launch', body: 'I am looking after the checkout launch. Two agents are working on it.' });
  const { serverSession } = (await (await fetch(base + '/api/inbox/health')).json()) as { serverSession: string };
  await post('/api/inbox/coordinators', { serverSession, thread_id: chat.thread_id, name: 'Checkout launch' }, { Origin: base });
  const verb = (body: Record<string, unknown>) => post('/api/inbox/coordinator', { by: { host: 'claude-code', session: 'lead' }, ...body });
  const worker = await say('cart', { subject: 'Empty cart', body: ['The new checkout is built and passes its tests on desktop and phone. One screen is left: what a shopper sees with nothing in the cart.', '', ':::question', 'Which empty cart should the new checkout show?', '', 'You asked to make the empty cart less of a dead end. Today it is one grey line with no way onward.', '', '- [ ] A · One button — ![One button](shots/cart-a.png) A short message and one way back to the shop.', '- [ ] B · Suggestions — ![Suggestions](shots/cart-b.png) Three products under the message.', '', 'Recommended: B · Suggestions', 'Holds up: the checkout launch', ':::'].join('\n') });
  await verb({ verb: 'adopt', thread: worker.thread_id });
  await verb({ verb: 'pass-up', item: `${worker.message_id}/${worker.questions![0]!.key}`, why: 'Shoppers see it.' });
  const done = await say('tidy', { subject: 'Cart page tidy', look: 'new', body: 'The empty cart now offers a way onward.\n\n![Before](shots/cart-a.png)\n\n![After](shots/cart-b.png)' });
  await verb({ verb: 'adopt', thread: done.thread_id });
  await say('lead', { reply_to: chat.message_id, body: 'One question came up from the cart work, and the cart page is ready to look at.' });
  await post('/api/inbox/settings', { notifications: { dismissed: true } });

  const open = async (width: number, height: number, phone: boolean) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 3 : 1, colorScheme: 'dark', isMobile: phone, hasTouch: phone });
    await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url }]);
    const p = await context.newPage();
    p.on('pageerror', (e) => console.log('pageerror', e.message));
    return p;
  };
  const shot = async (name: string, p: Page, ready: () => Promise<unknown>) => {
    try { await ready(); } catch (error) { console.log('NOT READY', name, String(error).slice(0, 300)); }
    if (name.startsWith('computer')) await p.mouse.move(950, 700);
    await p.waitForTimeout(1500);
    await p.screenshot({ path: join(out, `${tag}-${name}.png`) });
    console.log('shot', tag, name);
  };
  for (const [kind, width, height, phone] of [['computer', 1900, 1100, false], ['phone', 390, 844, true]] as const) {
    const p = await open(width, height, phone);
    await p.goto(url.replace(/#.*$/, '') + '#thread=' + chat.thread_id);
    await shot(`${kind}-chat`, p, () => p.getByRole('button', { name: /^Review/ }).first().waitFor());
    await p.getByRole('button', { name: /^Review/ }).first().click();
    await shot(`${kind}-review`, p, () => p.locator('.ib-review-window').waitFor());
    const one = p.getByRole('button', { name: 'One at a time', exact: true });
    const wall = p.getByRole('button', { name: 'Wall', exact: true });
    if (await p.locator('.ib-review-window [data-decision-card]').count() === 0) {
      await one.click().catch(() => {});
      await shot(`${kind}-question`, p, () => p.locator('.ib-review-window [data-decision-card]').waitFor({ timeout: 5000 }));
    }
    await wall.click().catch(() => console.log('no wall button'));
    await shot(`${kind}-wall`, p, () => p.locator('.ib-review-row').first().waitFor({ timeout: 5000 }));
    await p.locator('.ib-review-row button').first().click().catch(() => console.log('no finished item'));
    await shot(`${kind}-item`, p, () => p.locator('.ib-review-window .ib-look').waitFor({ timeout: 5000 }));
    await p.context().close();
  }
  await browser.close();
  spawnSync(binary, ['inbox', 'stop'], { env, timeout: 30_000 });
  await removeInboxScratch();
}

await main();
process.exit(0);

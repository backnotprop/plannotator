// node shoot.mjs <url> <sandbox> <outDir> <flow: today|a|b>
import { chromium } from '/tmp/worklog-proposal-wt/node_modules/@playwright/test/index.mjs';
import { realpathSync, writeFileSync } from 'node:fs';
const [url, sbx, out, flow] = process.argv.slice(2);
const port = new URL(url).port;
const origin = url.replace(/\/$/, '');
const project = realpathSync(`${sbx}/home/code/release`);
const mcp = async (name, args) => {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }) });
  return (await r.text()).slice(0, 300);
};
await mcp('send_message', { body: 'release is ready.', project_path: project, agent_session: 'ses-seed', agent_host: 'claude-code' });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1900, height: 1100 }, colorScheme: 'dark' });
const host = new URL(url).hostname;
await ctx.addCookies([['plannotator-theme', 'dark'], ['plannotator-color-theme', 'plannotator'], ['plannotator-inbox-text-size', '14']].map(([name, value]) => ({ name, value, domain: host, path: '/' })));
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('pageerror', e.message));
await p.addInitScript((look) => { if (look) localStorage.setItem('pn-worklog', look); }, flow === 'today' ? '' : flow);
const shot = async (name) => { await p.mouse.move(1890, 600); await p.waitForTimeout(350); await p.screenshot({ path: `${out}/${name}.png` }); console.log('shot', name); };
await p.goto(url); await p.waitForTimeout(1500);
await p.locator('[data-coordinator-new]').first().click();
const d = p.locator('dialog[data-compose]');
await d.locator('[data-compose-to]').click();
await d.locator('[data-compose-start="antigravity"]').first().click();
await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release. Signing and the download page are the open parts. Keep me posted here.');
await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk').catch(() => {});
await d.locator('[data-compose-send]').click();
await d.waitFor({ state: 'detached', timeout: 20000 }).catch(() => {});
await p.waitForTimeout(800);
await p.locator('[data-sidebar="trigger"]:visible').first().click().catch(() => {});
const chat = decodeURIComponent(/thread=([^&]+)/.exec(p.url())?.[1] ?? '');
console.log('chat', chat, p.url());
const pane = p.locator('section.ib-pane[data-co-chat]').first();
const line = pane.locator('[data-work-strip] [data-run-steps-reel]');
await line.waitFor({ timeout: 40000 });
const t = await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${chat}`, { headers: { Origin: origin } })).json();
const session = t.thread.messages[0].to?.session;
console.log('session', session);
const steps = (st) => mcp('steps', { thread_id: chat, agent_session: session, agent_host: 'antigravity', steps: [
  { step: 'See who is free and what is left', status: st[0] }, { step: 'Start agents on signing and the download page', status: st[1] },
  { step: 'Write the 2.4 changelog', status: st[2] }, { step: 'Cut the tag once signing lands', status: st[3] } ] });
console.log(await steps(['doing', 'todo', 'todo', 'todo']));
await p.waitForTimeout(9000);
console.log(await steps(['done', 'doing', 'todo', 'todo']));
await p.waitForTimeout(9500);
console.log(await steps(['done', 'done', 'doing', 'todo']));
await p.waitForTimeout(1500);
if (flow === 'today') {
  await shot('today-1-mid-turn');
  await line.click(); await p.waitForTimeout(1400);
  await shot('today-2-mid-turn-pressed');
  await p.keyboard.press('Escape');
} else if (flow === 'a') {
  await shot('a-0-mid-turn-line');
  await line.click(); await p.waitForTimeout(1600);
  await shot('a-1-mid-turn-opened');
} else {
  await shot('b-1-mid-turn');
}
// The turn ends; the coordinator's answer comes through the Inbox tool.
await pane.locator('[data-work-strip] [data-run-steps-reel]').waitFor({ state: 'detached', timeout: 90000 }).catch(() => console.log('line still there'));
console.log(await steps(['done', 'done', 'done', 'waiting']));
console.log(await mcp('send_message', { reply_to: chat, body: 'Two agents are on it: **Download page** on this Mac and **Signing** on boat. I wrote the 2.4 changelog entry and it passes the check. I\'ll cut the tag once Signing says notarization passed.', project_path: project, agent_session: session, agent_host: 'antigravity' }));
await p.waitForTimeout(2500);
const log = p.locator('[data-work-log]');
const head = log.locator('.ib-wl-head');
const row = (re) => log.locator('button.ib-wl-row').filter({ hasText: re }).first();
if (flow === 'today') { await shot('today-3-after-turn'); }
else if (flow === 'b') { await shot('b-2-after-turn'); }
else {
  if (await log.getAttribute('data-open') !== null) await head.click();
  await p.waitForTimeout(500);
  await shot('a-2-after-turn');
  await head.click(); await p.waitForTimeout(500);
  await shot('a-3-after-turn-open');
  await row(/^Check the changelog/).click(); await p.waitForTimeout(500);
  await shot('a-4-command-open');
  await row(/^Check the changelog/).click();
  await row(/Edited CHANGELOG/).click(); await p.waitForTimeout(500);
  await shot('a-5-diff-open');
  await p.reload(); await p.waitForTimeout(3500);
  const log2 = p.locator('[data-work-log]');
  if (await log2.getAttribute('data-open') === null) await log2.locator('.ib-wl-head').click();
  await p.waitForTimeout(400);
  await log2.locator('button.ib-wl-row').filter({ hasText: /Started 2 agents/ }).first().click();
  await p.waitForTimeout(400);
  await log2.locator('.ib-wl-sub button.ib-wl-row').filter({ hasText: /Signing/ }).first().click();
  await p.waitForTimeout(500);
  await shot('a-6-later-after-reload');
  // Break it: a 60-step turn with one 3000-line output.
  writeFileSync(`${sbx}/mode`, 'long');
  const box = pane.getByRole('textbox').last();
  await box.click(); await box.fill('Run every upload test and fix what fails.');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(2500);
  await pane.locator('[data-work-strip] [data-run-steps-reel]').waitFor({ state: 'detached', timeout: 120000 }).catch(() => console.log('long line still there'));
  await mcp('send_message', { reply_to: chat, body: 'Done: every upload test passes.', project_path: project, agent_session: session, agent_host: 'antigravity' });
  await p.waitForTimeout(2500);
  const log3 = p.locator('[data-work-log]');
  if (await log3.getAttribute('data-open') === null) await log3.locator('.ib-wl-head').click();
  await p.waitForTimeout(600);
  await log3.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(400);
  await shot('break-1-60-steps');
  const more = log3.locator('button.ib-wl-row').filter({ hasText: /before these/ }).first();
  if (await more.count()) await more.click();
  await p.waitForTimeout(300);
  await log3.locator('button.ib-wl-row').filter({ hasText: /Run every upload test/ }).first().click();
  await p.waitForTimeout(500);
  await log3.locator('[data-wl-out]').last().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(400);
  await shot('break-2-long-output');
}
await b.close();

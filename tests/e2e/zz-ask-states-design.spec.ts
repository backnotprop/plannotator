/** Design only (not for merge): the asks' real state, today beside A (mark) and B (mark and word), on the real panel. */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const out = resolve(process.env.ASK_STATES_OUT ?? join(repo, '.local/proof/ask-states'));
const stage = readFileSync(join(__dirname, 'design-ask-states/designStage.js'), 'utf8');
const css = readFileSync(join(__dirname, 'design-ask-states/look.css'), 'utf8');
const LOOKS = [['today', 'Today'], ['a', 'A · Mark only'], ['b', 'B · Mark and a word']] as const;

test.afterAll(async () => removeInboxScratch());

test('asks: where each one stands', async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(out, { recursive: true });
  const root = inboxScratch('plannotator-ask-states-');
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'home'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const project = join(home, 'code', 'harbor');
  mkdirSync(project, { recursive: true });
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: 'claude-code', agent_session: 'ses-chat', subject: 'Release desk', body: 'On it.' } } }) });
  const text = await res.text();
  const chat = (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
  const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as { serverSession: string };
  const made = await fetch(`${base}/api/inbox/coordinators`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, thread_id: chat, name: 'Release desk' }) });
  expect(made.status, await made.clone().text()).toBe(200);

  const shots: Record<string, string> = {};
  for (const kind of ['desktop', 'phone'] as const) for (const scheme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext(kind === 'desktop'
      ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: 'reduce' }
      : { viewport: { width: 390, height: 1120 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme, reducedMotion: 'reduce' });
    const page: Page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${url}#thread=${chat}`);
    if (kind === 'phone') await page.locator('[data-co-phone-toggle]').first().tap();
    await expect(page.locator('[data-coordinator-list]').first()).toBeVisible({ timeout: 30_000 });
    await page.addStyleTag({ content: css });
    await page.evaluate(stage);
    for (const [look] of LOOKS) {
      await page.evaluate((l) => (globalThis as unknown as { __stage: (l: string) => void }).__stage(l), look);
      await expect(page.locator(`[data-stage="${look}"] [data-co-ask]`)).toHaveCount(8);
      await page.mouse.move(1, 1);
      await page.waitForTimeout(900);
      const file = join(out, `${kind}-${scheme}-${look}.png`);
      const dock = await page.locator('.ib-co-dock').first().boundingBox();
      const last = await page.locator(`[data-stage="${look}"] [data-co-ask]`).last().boundingBox();
      await page.screenshot({ path: file, clip: { x: dock!.x, y: dock!.y, width: dock!.width, height: Math.min(last!.y + last!.height + 20, 1120) - dock!.y } });
      shots[`${kind}-${scheme}-${look}`] = `data:image/png;base64,${readFileSync(file).toString('base64')}`;
      if (look !== 'today') {
        const words = await page.locator(`[data-stage="${look}"] [data-co-ask]`).evaluateAll((all) => all.map((el) => `${el.getAttribute('title')} || ${el.querySelector('.ib-co-mark .ib-sr')?.textContent ?? '-'}`));
        writeFileSync(join(out, `words-${kind}-${look}.txt`), words.join('\n'));
      }
    }
    expect(errors).toEqual([]);
    await ctx.close();
  }

  // Side by side, each captioned: today with one option, and all three.
  const ctx = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1600, height: 1200 } });
  const page = await ctx.newPage();
  for (const kind of ['desktop', 'phone'] as const) for (const scheme of ['light', 'dark'] as const) for (const [name, looks] of [['a', ['today', 'a']], ['b', ['today', 'b']], ['all', ['today', 'a', 'b']]] as const) {
    const [bg, fg, line] = scheme === 'light' ? ['#fff', '#222', '#ddd'] : ['#111', '#ddd', '#333'];
    const width = kind === 'desktop' ? 480 : 390;
    await page.setContent(`<body style="margin:0;background:${bg}"><div id="s" style="display:inline-flex;gap:20px;padding:16px;background:${bg};color:${fg};font:600 15px system-ui,sans-serif">${looks.map((l) => `<div><div style="margin:0 0 10px">${LOOKS.find(([k]) => k === l)![1]}</div><img style="display:block;width:${width}px;border:1px solid ${line};border-radius:8px" src="${shots[`${kind}-${scheme}-${l}`]}"></div>`).join('')}</div></body>`);
    await page.locator('#s').screenshot({ path: join(out, `sheet-${kind}-${scheme}-${name}.png`) });
  }
  await ctx.close();
});

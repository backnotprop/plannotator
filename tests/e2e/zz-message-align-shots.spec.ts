// Design scratch (message-align, 2026-12-16): pictures and measurements of a message's line end, today and three
// drawn versions. Not a test of the repo; it runs on the scratch branch only.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = join(repo, '.local/plannotator');
const out = '/w/shots';
const VARIANTS = ['today', 'a', 'b', 'c'] as const;

test.afterAll(async () => {
  await removeInboxScratch();
});

test('message line ends', async ({ browser }) => {
  test.setTimeout(1_500_000);
  mkdirSync(out, { recursive: true });
  const root = realpathSync(inboxScratch('plannotator-align-shots-'));
  const env = {
    PATH: '/usr/bin:/bin',
    PLANNOTATOR_TEST_SANDBOX: root,
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_SPACES_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim().split('\n').at(-1)!.trim();
  const base = new URL(url).origin;
  await fetch(`${base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) }).catch(() => {});
  const post = async (path: string, body: unknown) => {
    const r = await fetch(new URL(path, base), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(r.ok, `${path} ${r.status} ${await r.clone().text()}`).toBe(true);
    return r.json();
  };
  const harbor = scratchProject(join(root, 'src'), 'harbor');
  for (const f of ['audio-drop.md', 'waveform.png', 'notes.txt']) {
    mkdirSync(join(harbor, 'out'), { recursive: true });
    writeFileSync(join(harbor, 'out', f), f.endsWith('.png') ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') : `# ${f}\n\nThe audio drop, measured on Studio and Laptop.\n`);
  }
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const id = (r: any) => (r.message?.id ?? r.message_id) as string;
  const health = await (await fetch(`${base}/api/inbox/health`)).json();
  let seeds = 0;
  const seed = async () => {
  seeds++;
  const m1 = await agent.send({ project_path: harbor, subject: 'harbor 0.29.3: the audio drop', body: 'Pulled the fern-api release notes into the changelog. The audio drop on Laptop is the last open item before 0.29.3.' });
  const thread = m1.thread_id as string;
  const opener = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const op = await opener.newPage();
  await op.goto(`${url}#thread=${thread}`);
  await op.locator('[data-message-article]').first().waitFor();
  await op.waitForTimeout(1200);
  const m2 = await post(`/api/inbox/messages/${id(m1)}/reply`, { serverSession: health.serverSession, idempotency_key: `r${seeds}`, words: 'Ship it after the audio fix lands. Bob Tully wants the notes by Friday, so keep them short.' });
  await op.waitForTimeout(600);
  const m3 = await agent.send({ project_path: harbor, reply_to: id(m1), body: 'Found it: the resampler drops the last buffer on Studio when the device switches. A fix is on the branch, waiting on the device test.' });
  await op.waitForTimeout(2000);
  await opener.close();
  const m4 = await agent.send({ project_path: harbor, reply_to: id(m1), body: 'The device test passed on Studio and Laptop. The traces of the audio drop before and after the fix are attached, with the notes.', attachments: ['out/audio-drop.md', 'out/waveform.png', 'out/notes.txt'] });
  const m5 = await agent.send({ project_path: harbor, reply_to: id(m1), body: 'The release notes are short now, three lines for Bob Tully. Ready to tag 0.29.3 when you say so.\n\nThe change keeps the old resampler behind a flag for one release, in case the drop comes back in motion.' });
  const order = [id(m1), id(m2), id(m3), id(m4), id(m5)];
  wantOpen = { [order[0]]: false, [order[1]]: true, [order[2]]: false, [order[3]]: false, [order[4]]: true };
  
  return thread;
  };
  let wantOpen: Record<string, boolean> = {};
  let current: string[] = [];
  // A second thread from an agent with a long name, for the measures only.
  const fern = scratchProject(join(root, 'src'), 'fern-api');
  const longAgent = await SimAgent.connect({ binary, env, name: 'Charlie Dunn release assistant for fern-api', host: 'codex' });
  const l1 = await longAgent.send({ project_path: fern, subject: 'fern-api schema bump', body: 'The schema bump is ready for review, two files changed.' });
  const l2 = await longAgent.send({ project_path: fern, reply_to: id(l1), body: 'One more change: the pagination cursor is now opaque.' });


  const openPage = async (b: Browser, o: { variant: string; width: number; height: number; dark?: boolean; phone?: boolean; dsf?: number; threadId?: string }) => {
    const context = await b.newContext({
      viewport: { width: o.width, height: o.height },
      colorScheme: o.dark ? 'dark' : 'light',
      deviceScaleFactor: o.dsf ?? 1,
      ...(o.phone ? { isMobile: true, hasTouch: true } : {}),
    });
    await context.addInitScript((v) => {
      document.cookie = 'plannotator-inbox-sidebar-open=false; path=/';
      try {
        localStorage.setItem('plannotator-inbox-sidebar-open', 'false');
      } catch {}
      if (v !== 'today') localStorage.setItem('pn-align-scratch', v);
    }, o.variant);
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(`${url}#thread=${o.threadId ?? (await seed())}`);
    await page.locator('[data-message-article]').first().waitFor();
    await page.waitForTimeout(1200);
    const earlier = page.locator('button:has-text("Show "):has-text("earlier")');
    if (await earlier.count()) { await earlier.first().click({ force: true }).catch(() => {}); await page.waitForTimeout(400); }
    const found = await page.evaluate(() => [...document.querySelectorAll('article.ib-message[data-message-article]')].map((a) => a.getAttribute('data-message-article')!));
    current = found;
    if (!o.threadId) wantOpen = Object.fromEntries(found.map((m, i) => [m, i === 1 || i === found.length - 1]));
    return { page, context };
  };
  const lineAt = (page: Page, i: number) => page.locator(`[data-message-article="${current[i]}"] .ib-fline`).first();
  const openAt = async (page: Page, i: number) => (await lineAt(page, i).getAttribute('class', { timeout: 3000 }).catch(() => ''))?.includes('ib-is-open') ?? false;
  const present = async (page: Page, i: number) => (await lineAt(page, i).count()) > 0;
  const toggleAt = async (page: Page, i: number) => {
    const b = await lineAt(page, i).boundingBox();
    if (!b) return;
    await page.mouse.click(b.x + b.width * 0.45, b.y + 20);
    await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
    await page.waitForTimeout(450);
  };
  const arrange = async (page: Page) => {
    // A folded run of earlier messages ("Show 1 earlier"): open it first.
    const earlier = page.locator('button:has-text("Show "):has-text("earlier")');
    if (await earlier.count()) { await earlier.first().click({ force: true }).catch(() => {}); await page.waitForTimeout(400); }
    for (let i = 0; i < current.length; i++) {
      if (!(await present(page, i))) continue;
      if ((await openAt(page, i)) !== wantOpen[current[i]]) await toggleAt(page, i);
    }
    await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
    await page.waitForTimeout(500);
  };
  const measure = (page: Page, i: number) =>
    lineAt(page, i).evaluate((line) => {
      const L = line.getBoundingClientRect();
      const box = (el: Element | null | undefined) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (!r.width) return null;
        return [Math.round(r.left - L.left), Math.round(r.right - L.left), Math.round(r.top - L.top)];
      };
      const tm = line.querySelector('.ib-fl-tm');
      let time: number[] | null = box(line.querySelector('[data-full-when]'));
      if (!time && tm) {
        const t = [...tm.childNodes].reverse().find((n) => n.nodeType === 3 && n.textContent!.trim());
        if (t) {
          const rg = document.createRange();
          rg.selectNodeContents(t);
          const r = rg.getBoundingClientRect();
          time = [Math.round(r.left - L.left), Math.round(r.right - L.left), Math.round(r.top - L.top)];
        }
      }
      const files = line.querySelector('.ib-hcount svg, [data-holding="files"] svg');
      return {
        open: line.classList.contains('ib-is-open'),
        lineW: Math.round(L.width),
        lineH: Math.round(L.height),
        mark: box(line.querySelector('.ib-mk')),
        name: box(line.querySelector('.ib-fl-nm')),
        inTo: box(line.querySelector('.ib-fl-in')) && [box(line.querySelector('.ib-fl-in'))![0], (box(line.querySelector('.ib-fl-to')) ?? box(line.querySelector('.ib-fl-in')))![1]],
        snippet: box(line.querySelector('.ib-fl-sn')),
        clip: box(files),
        filesBox: box(line.querySelector('.ib-hcount, [data-holding="files"]')),
        isNew: box(line.querySelector('.ib-newtag')),
        time,
        reply: box(line.querySelector('[data-message-reply]')),
        react: box(line.querySelector('.ib-rface-slot')),
        more: box(line.querySelector('.ib-mmore')),
        moreOpacity: (() => { const m = line.querySelector('.ib-mmore'); return m ? getComputedStyle(m).opacity : null; })(),
        replyOpacity: (() => { const m = line.querySelector('[data-message-reply]'); return m ? getComputedStyle(m).opacity : null; })(),
      };
    });
  /** Press a point of a closed line (the centre of its New, time or clip) and say what is under it once open. */
  const underAfter = async (page: Page, i: number, part: 'time' | 'isNew' | 'clip') => {
    const before = await measure(page, i);
    const b = before[part];
    if (!b || before.open) return null;
    const lb = await lineAt(page, i).boundingBox();
    const x = lb!.x + (b[0] + b[1]) / 2;
    const y = lb!.y + 22;
    await page.mouse.click(x, y);
    await page.waitForTimeout(450);
    const hit = await page.evaluate(([px, py]) => {
      const el = document.elementFromPoint(px, py);
      const btn = el?.closest('button');
      return { el: el ? `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}` : null, button: btn?.getAttribute('aria-label') ?? btn?.className ?? null, text: (el?.textContent ?? '').trim().slice(0, 30) };
    }, [x, y]);
    const after = await measure(page, i);
    await toggleAt(page, i);
    await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
    return { part, at: Math.round(x - lb!.x), hit, moved: after[part] ? after[part]![0] - b[0] : 'gone' };
  };

  const results: Record<string, unknown> = {};
  const sizes = [
    { key: '1900', width: 1900, height: 1000 },
    { key: '1440', width: 1440, height: 900 },
    { key: 'phone', width: 390, height: 844, phone: true },
  ];
  for (const variant of VARIANTS) {
   try {
    for (const s of sizes) {
      const { page, context } = await openPage(browser, { variant, ...s });
      await arrange(page);
      const n = current.length;
      const rows: unknown[] = [];
      for (let i = 0; i < n; i++) {
        if (!(await present(page, i))) continue;
        const first = await measure(page, i);
        await toggleAt(page, i);
        await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
        await page.waitForTimeout(250);
        const second = await measure(page, i);
        await toggleAt(page, i);
        await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
        rows.push({ msg: `m${i + 1}`, [first.open ? 'open' : 'closed']: first, [second.open ? 'open' : 'closed']: second });
      }
      const presses: unknown[] = [];
      if (!s.phone) for (const part of ['time', 'isNew', 'clip'] as const) presses.push(await underAfter(page, 3, part));
      results[`${variant}-${s.key}`] = { rows, presses };
      await arrange(page);
      if (s.key === '1900') {
        await page.screenshot({ path: `${out}/${variant}-1900-light.png` });
      }
      if (s.key === 'phone') await page.screenshot({ path: `${out}/${variant}-phone-light.png` });
      await context.close();
    }
    // Sharp crop of the line ends of m3, m4 and m5 (2x).
    {
      const { page, context } = await openPage(browser, { variant, width: 1900, height: 1000, dsf: 2 });
      await arrange(page);
      const a = await lineAt(page, 2).boundingBox();
      const c = await lineAt(page, 4).boundingBox();
      if (a && c) await page.screenshot({ path: `${out}/${variant}-crop.png`, clip: { x: a.x + a.width - 520, y: a.y - 6, width: 532, height: c.y + c.height - a.y + 12 } });
      // The same crop with the pointer on the open line (C's buttons drawn).
      await lineAt(page, 4).hover({ position: { x: 300, y: 20 } });
      await page.waitForTimeout(400);
      if (a && c) await page.screenshot({ path: `${out}/${variant}-crop-hover.png`, clip: { x: a.x + a.width - 520, y: a.y - 6, width: 532, height: c.y + c.height - a.y + 12 } });
      await context.close();
    }
    // Dark at 1900.
    {
      const { page, context } = await openPage(browser, { variant, width: 1900, height: 1000, dark: true });
      await arrange(page);
      await page.screenshot({ path: `${out}/${variant}-1900-dark.png` });
      await context.close();
    }
    // Beside an open file: open m4's attachments band, open its first file, fold m4 again.
    {
      const { page, context } = await openPage(browser, { variant, width: 1440, height: 900 });
      await arrange(page);
      try {
        await toggleAt(page, 3);
        await lineAt(page, 3).locator('.ib-hcount').click({ force: true });
        await page.waitForTimeout(400);
        await page.locator('.ib-hatts button').first().click({ force: true });
        await page.waitForTimeout(1500);
        await toggleAt(page, 3);
        await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
        await page.waitForTimeout(500);
        const n = current.length;
        const rows: unknown[] = [];
        for (let i = 0; i < n; i++) {
          if (!(await present(page, i))) continue;
          const first = await measure(page, i);
          await toggleAt(page, i);
          await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
          const second = await measure(page, i);
          await toggleAt(page, i);
          await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
          rows.push({ msg: `m${i + 1}`, [first.open ? 'open' : 'closed']: first, [second.open ? 'open' : 'closed']: second });
        }
        results[`${variant}-file`] = { rows };
        await page.screenshot({ path: `${out}/${variant}-file-light.png` });
      } catch (err) {
        results[`${variant}-file`] = { error: String(err).slice(0, 300) };
        await page.screenshot({ path: `${out}/${variant}-file-error.png` });
      }
      await context.close();
    }
    // Long name thread at 1440.
    {
      const { page, context } = await openPage(browser, { variant, width: 1440, height: 900, threadId: l1.thread_id as string });
      current = [id(l1), id(l2)];
      const n = current.length;
      const rows: unknown[] = [];
      for (let i = 0; i < n; i++) {
        if (!(await present(page, i))) continue;
        const first = await measure(page, i);
        await toggleAt(page, i);
        await page.mouse.move(page.viewportSize()!.width - 12, page.viewportSize()!.height - 160);
        const second = await measure(page, i);
        await toggleAt(page, i);
        rows.push({ msg: `l${i + 1}`, [first.open ? 'open' : 'closed']: first, [second.open ? 'open' : 'closed']: second });
      }
      results[`${variant}-long`] = { rows };
      
      await page.screenshot({ path: `${out}/${variant}-long-1440.png` });
      await context.close();
    }
    writeFileSync(`${out}/measures.json`, JSON.stringify(results, null, 1));
   } catch (err) {
    results[`${variant}-error`] = String(err).slice(0, 400);
    
   }
  }
  writeFileSync(`${out}/measures.json`, JSON.stringify(results, null, 1));
});

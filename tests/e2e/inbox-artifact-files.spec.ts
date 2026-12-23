/**
 * An agent's page draws the pictures attached to its own message by name (experimental `views`, core frame-guard.ts
 * files, ui artifactPort.ts `PageFiles`, Inbox data/actions/pageFiles.ts), proved in a real browser against the
 * compiled binary: 100 attached pictures in an html block's page, the person's real clicks, and what the agent got.
 *
 * What regresses if this fails:
 * - a page's `<img src="harbor-001.png">` does not show the attached picture, in Chromium or WebKit, in an html
 *   block or in an attached HTML page in the file pane;
 * - a picture attached to another message of the same thread, or a name attached nowhere, is served; or such a name
 *   does not break as an ordinary picture with its own error event the page hears;
 * - 100 pictures all load at once instead of as they come near the screen, or a picture's box moves when it arrives;
 * - a selection of all 100 does not reach the agent whole, in one row; the row cannot be opened to read every pick;
 * - a thread on a linked machine does not draw its page's pictures, or its picks do not reach that machine, either way;
 * - with the switch off, the page gets any of this.
 *
 * PNGs of the example land in .local/proof/inbox-artifact-files/ (or PLANNOTATOR_E2E_PROOF_DIR). Build the binary
 * first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type Frame, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-artifact-files');
const CLOSED = 'http://127.0.0.1:9';

const COUNT = 100;
const NAMES = Array.from({ length: COUNT }, (_, i) => `harbor-${String(i + 1).padStart(3, '0')}.png`);

// --- Pictures: a made-up harbor at dusk, one per index (sky, sun, sea, a hull), as plain PNGs. ---
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  let c = 0xffffffff;
  for (const b of Buffer.concat([head.subarray(4), data])) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([head, data, tail]);
}
function harborPng(index: number, width = 1600, height = 1067): Buffer {
  const hue = (index * 37) % 360;
  const rgb = (h: number, s: number, l: number): [number, number, number] => {
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min((n + h / 30) % 12 - 3, 9 - ((n + h / 30) % 12), 1));
    return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
  };
  const horizon = Math.round(height * (0.55 + ((index * 13) % 20) / 100));
  const sunX = Math.round(width * (0.15 + ((index * 29) % 70) / 100));
  const sunY = Math.round(horizon - height * 0.18);
  const hullX = Math.round(width * (0.1 + ((index * 17) % 60) / 100));
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    const sky = rgb(hue, 0.55, 0.78 - (0.4 * y) / horizon);
    const sea = rgb((hue + 180) % 360, 0.45, 0.22 + (0.12 * (y - horizon)) / (height - horizon));
    for (let x = 0; x < width; x++) {
      let px: [number, number, number] = y < horizon ? sky : sea;
      const dx = x - sunX;
      const dy = y - sunY;
      if (y < horizon && dx * dx + dy * dy < (height * 0.07) ** 2) px = [252, 236, 200];
      if (y >= horizon - height * 0.05 && y < horizon && x > hullX && x < hullX + width * 0.18) px = [34, 30, 38];
      if (y >= horizon && ((y - horizon) % 23 === 0) && (x + index * 7) % 90 < 40) px = [200, 210, 220];
      raw[row + 1 + x * 3] = px[0];
      raw[row + 2 + x * 3] = px[1];
      raw[row + 3 + x * 3] = px[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
function writePictures(dir: string, names: readonly string[], size?: { width: number; height: number }): string[] {
  mkdirSync(dir, { recursive: true });
  return names.map((name, i) => {
    const path = join(dir, name);
    writeFileSync(path, harborPng(i + 1, size?.width, size?.height));
    return path;
  });
}

/** The example: every picture a tick box, "Send picks" sends the ticked names; one missing and one foreign name. */
function galleryPage(names: readonly string[]): string {
  return [
    '<style>',
    ':root { color-scheme: light dark; font: 14px/1.4 system-ui, sans-serif; }',
    'body { margin: 0; padding: 12px; }',
    // The title takes its own line when the frame is narrow; the count and buttons never break inside.
    '.bar { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; padding: 8px 0 10px; background: Canvas; }',
    '.bar b { flex: 1 1 14em; }',
    '.bar span, .bar button { white-space: nowrap; }',
    'button { font: inherit; padding: 6px 12px; border-radius: 8px; border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); background: Canvas; color: CanvasText; }',
    'button.send { background: #2563eb; color: white; border-color: #2563eb; }',
    '.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }',
    'figure { margin: 0; position: relative; }',
    'figure img { display: block; width: 100%; height: auto; border-radius: 6px; background: color-mix(in srgb, CanvasText 8%, transparent); }',
    'figure input { position: absolute; top: 8px; left: 8px; width: 18px; height: 18px; }',
    'figure:has(input:checked) img { outline: 3px solid #2563eb; outline-offset: -3px; }',
    'figcaption { font-size: 12px; opacity: .7; padding: 2px 2px 0; }',
    '.gone { display: flex; gap: 8px; margin-top: 10px; font-size: 12px; }',
    '.gone img { width: 60px; height: 40px; }',
    '</style>',
    '<div class="bar"><b>Harbor shoot · Charlie Dunn and Bob Tully</b><span id="count">0 picked</span><button id="all">Pick all</button><button id="send" class="send">Send picks</button></div>',
    '<div class="grid">',
    ...names.map((name, i) => `<figure><label><input type="checkbox" value="${name}" aria-label="Pick ${i + 1}"><img src="${name}" alt="Harbor ${i + 1}"></label><figcaption>${String(i + 1).padStart(3, '0')}</figcaption></figure>`),
    '</div>',
    '<div class="gone"><img id="ghost" src="harbor-999.png" alt="not attached"><img id="foreign" src="other-001.png" alt="another message"></div>',
    '<p id="out">errors: </p>',
    '<script>',
    "var boxes = document.querySelectorAll('.grid input');",
    "function count() { document.getElementById('count').textContent = document.querySelectorAll('.grid input:checked').length + ' picked'; }",
    "document.querySelector('.grid').addEventListener('change', count);",
    "document.getElementById('all').addEventListener('click', function () { boxes.forEach(function (b) { b.checked = true; }); count(); });",
    "document.getElementById('send').addEventListener('click', function () { var picked = []; document.querySelectorAll('.grid input:checked').forEach(function (b) { picked.push(b.value); }); plannotator.send('picked', { picked: picked }); });",
    "document.addEventListener('error', function (e) { if (e.target.tagName === 'IMG') document.getElementById('out').textContent += e.target.id + ' '; }, true);",
    '</script>',
  ].join('\n');
}

interface World {
  url: string;
  agent: SimAgent;
  thread: string;
  gallery: string;
  close: () => Promise<void>;
}

/** One Inbox: a first message with `other-001.png`, then the gallery's message with the 100 pictures. */
async function startWorld(views: boolean, names: readonly string[] = NAMES, html: string = galleryPage(names)): Promise<World> {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const scratch = inboxScratch('plannotator-inbox-artifact-files-e2e-');
  const root = realpathSync(scratch);
  const env = {
    PATH: '/usr/bin:/bin',
    PLANNOTATOR_TEST_SANDBOX: root,
    HOME: root,
    PLANNOTATOR_RELAY_URL: CLOSED,
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    ...(views ? { PLANNOTATOR_EXPERIMENTAL: 'views' } : {}),
  };
  try {
    const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(started.status, started.stderr).toBe(0);
    const project = scratchProject(join(root, 'src'), 'harbor');
    const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
    const [other] = writePictures(join(project, 'earlier'), ['other-001.png']);
    const first = await agent.send({ project_path: project, subject: 'Harbor shoot', body: 'The first take.', attachments: [other!] });
    const paths = writePictures(join(project, 'shots'), names);
    const sent = await agent.send({ project_path: project, reply_to: first.message_id as string, body: ['Let me know if any of these look good.', '', '```html', html, '```'].join('\n'), attachments: paths });
    return { url: started.stdout.trim(), agent, thread: sent.thread_id as string, gallery: sent.message_id as string, close: async () => (await agent.close().catch(() => {}), await removeInboxScratch(scratch)) };
  } catch (error) {
    await removeInboxScratch(scratch);
    throw error;
  }
}

async function galleryFrame(page: Page, messageId: string): Promise<Frame> {
  const handle = await page.locator(`[data-message-id="${messageId}"] iframe[data-html-embed-frame="inline"]`).first().elementHandle();
  const frame = (await handle!.contentFrame())!;
  await expect(frame.locator('#count')).toHaveText('0 picked');
  return frame;
}

/** How many of the gallery's pictures are drawn from their bytes, and how many wait. */
const drawn = (frame: Frame) =>
  frame.evaluate(() => {
    const imgs = [...document.querySelectorAll<HTMLImageElement>('.grid img')];
    return { blob: imgs.filter((i) => i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0).length, waiting: imgs.filter((i) => i.src.startsWith('data:')).length };
  });

/** The picks the agent was handed, from every settled "Sent from the page" row. */
async function agentPicks(agent: SimAgent, thread: string): Promise<{ rows: number; picked: string[] }> {
  const read = (await agent.readThread(thread)) as { messages: { author: { kind: string }; body: string }[] };
  const rows = read.messages.filter((m) => m.author.kind === 'person' && m.body.startsWith('[The person clicked in your page'));
  const picked = rows.flatMap((m) => m.body.split('\n').filter((l) => l.startsWith('- "picked"')).flatMap((l) => (JSON.parse(l.slice(l.indexOf('{'))) as { picked: string[] }).picked));
  return { rows: rows.length, picked };
}

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(proofDir, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(proofDir, `${name}.png`) });
}

test('100 attached pictures draw by name as they come near, never another message’s; all 100 picks reach the agent whole', async ({ browser, browserName }) => {
  test.setTimeout(240_000);
  const world = await startWorld(true);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    const opened = Date.now();
    await page.goto(`${world.url}#thread=${world.thread}`);
    const frame = await galleryFrame(page, world.gallery);
    // The first pictures arrive from their bytes; most of the 100 wait (the block is clipped, the rest far).
    await expect.poll(async () => (await drawn(frame)).blob, { timeout: 30_000 }).toBeGreaterThan(0);
    const firstSeen = Date.now() - opened;
    await page.waitForTimeout(1500);
    const early = await drawn(frame);
    expect(early.waiting).toBeGreaterThan(COUNT / 2);
    // A name attached nowhere, and one attached to another message of the thread: ordinary broken pictures, and
    // the page heard their own error events.
    await expect(frame.locator('#out')).toHaveText(/ghost/);
    await expect(frame.locator('#out')).toHaveText(/foreign/);
    expect(await frame.evaluate(() => ['ghost', 'foreign'].map((id) => (document.getElementById(id) as HTMLImageElement).getAttribute('src')))).toEqual(['harbor-999.png', 'other-001.png']);
    // The pictures the page draws are not laid out again under it: the attachments line waits closed.
    const message = page.locator(`[data-message-article="${world.gallery}"]`);
    const filesLine = message.locator('[data-page-drawn-fold]');
    await expect(filesLine).toHaveAttribute('aria-expanded', 'false');
    await expect(filesLine).toContainText(`${COUNT} attachments`);
    expect(await message.locator('.ib-attachments .ib-att-t').count()).toBe(0);

    // Full screen: the page scrolls itself; every picture loads as it comes near.
    await page.locator(`[data-message-id="${world.gallery}"] [data-html-embed-full]`).first().click();
    const full = (await (await page.locator('[data-html-embed-popout] iframe').first().elementHandle())!.contentFrame())!;
    await expect(full.locator('#count')).toHaveText('0 picked');
    // A waiting picture's box is its picture's size already: nothing moves when it arrives.
    const boxes = () => full.locator('.grid img').evaluateAll((imgs) => imgs.map((i) => i.getBoundingClientRect().height));
    await expect.poll(async () => Math.min(...(await boxes())), { timeout: 10_000 }).toBeGreaterThan(50);
    const before = await boxes();
    for (let y = 0; y <= 40; y++) {
      await full.evaluate((step) => window.scrollTo(0, (document.documentElement.scrollHeight * step) / 40), y);
      await page.waitForTimeout(80);
    }
    await expect.poll(async () => (await drawn(full)).blob, { timeout: 60_000 }).toBe(COUNT).catch(async (error) => {
      console.log('MISSING', JSON.stringify(await full.locator('.grid img').evaluateAll((imgs) => imgs.filter((i) => !((i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0 && (i as HTMLImageElement).src.startsWith('blob:'))).map((i) => [i.getAttribute('alt'), i.getAttribute('src')!.slice(0, 30), (i as HTMLImageElement).complete, i.getBoundingClientRect().top]))));
      throw error;
    });
    const allSeen = Date.now() - opened;
    const fullBox = await full.locator('.grid img').last().evaluate((img) => [img.getBoundingClientRect().height, img.naturalWidth]);
    // Drawn from a scaled copy (tiles a few hundred pixels wide never need the 1600-wide original).
    expect(fullBox[1]).toBeLessThan(1600);
    const after = await boxes();
    expect(after.map((h, i) => Math.abs(h - before[i]!)).filter((d) => d >= 1)).toEqual([]);
    const heap = browserName === 'chromium' ? await page.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) : 0;
    console.log(`MEASURE ${browserName}: first picture ${firstSeen} ms; all ${COUNT} drawn ${allSeen} ms (scrolled through); waiting at first ${early.waiting}; window JS heap ${Math.round(heap / 1e6)} MB; copy width ${fullBox[1]}`);
    await page.keyboard.press('Escape');

    // The person picks all 100 and sends: one row, every name, in order.
    await frame.getByRole('button', { name: 'Pick all' }).click();
    await expect(frame.locator('#count')).toHaveText(`${COUNT} picked`);
    await frame.getByRole('button', { name: 'Send picks' }).click();
    await expect.poll(async () => (await agentPicks(world.agent, world.thread)).picked.length, { timeout: 15_000 }).toBe(COUNT);
    expect(await agentPicks(world.agent, world.thread)).toEqual({ rows: 1, picked: NAMES });

    // The row folds the list; Show all opens it to every name.
    const row = page.locator('[data-page-actions]').last();
    await expect(row).toContainText('and 97 more');
    await row.getByRole('button', { name: 'Show all' }).click();
    await expect(row).toContainText(NAMES[COUNT - 1]!);
    await expect(row).not.toContainText('and 97 more');
    // The reply sits right under the closed line, no cards between; one press lays all 100 out.
    expect((await row.boundingBox())!.y - (await filesLine.boundingBox())!.y).toBeLessThan(300);
    await filesLine.click();
    await expect(filesLine).toHaveAttribute('aria-expanded', 'true');
    await expect(message.locator('.ib-attachments .ib-att-t')).toHaveCount(COUNT);
  } finally {
    await context.close();
    await world.close();
  }
});

test('an attached HTML page in the file pane draws its message’s pictures and sends its picks', async ({ browser }) => {
  const scratch = inboxScratch('plannotator-inbox-artifact-files-pane-');
  const root = realpathSync(scratch);
  const env = { PATH: '/usr/bin:/bin', PLANNOTATOR_TEST_SANDBOX: root, HOME: root, PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_EXPERIMENTAL: 'views' };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(started.status, started.stderr).toBe(0);
    const project = scratchProject(join(root, 'src'), 'harbor');
    const names = NAMES.slice(0, 6);
    const pictures = writePictures(join(project, 'pictures'), names, { width: 800, height: 533 });
    // The page lives in another folder than the pictures: they come from the message, not from beside the page.
    mkdirSync(join(project, 'pages'), { recursive: true });
    writeFileSync(join(project, 'pages', 'picks.html'), `<!doctype html><html><body>${galleryPage(names)}</body></html>`);
    const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
    const sent = await agent.send({ project_path: project, subject: 'Harbor picks', body: 'Open the page.', attachments: [join(project, 'pages', 'picks.html'), ...pictures] });
    const html = (sent.attachments as { id: string; name: string }[]).find((a) => a.name === 'picks.html')!;
    const page = await context.newPage();
    await page.goto(`${started.stdout.trim()}#thread=${sent.thread_id}&file=${html.id}`);
    const frame = page.frameLocator('[data-attachment-pane] iframe').first();
    await expect(frame.locator('#count')).toHaveText('0 picked');
    await expect.poll(() => frame.locator('.grid img').evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).src.startsWith('blob:') && (i as HTMLImageElement).naturalWidth > 0).length), { timeout: 30_000 }).toBe(names.length);
    await frame.getByLabel('Pick 2', { exact: true }).click();
    await frame.getByLabel('Pick 5', { exact: true }).click();
    // The viewer's floating bar sits over the page's top right: the person sends with the keyboard.
    await frame.getByRole('button', { name: 'Send picks' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await agentPicks(agent, sent.thread_id as string)).picked, { timeout: 15_000 }).toEqual([names[1], names[4]]);
    await agent.close().catch(() => {});
  } finally {
    await context.close();
    await removeInboxScratch(scratch);
  }
});

test('with the switch off the page gets none of it: no guard, no pictures, nothing to send', async ({ browser }) => {
  const world = await startWorld(false, NAMES.slice(0, 4));
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.thread}`);
    const frame = await galleryFrame(page, world.gallery);
    await expect(frame.locator('#out')).toHaveText(/ghost/);
    await page.waitForTimeout(1000);
    expect(await frame.evaluate(() => typeof (window as unknown as { plannotator?: unknown }).plannotator)).toBe('undefined');
    expect(await frame.evaluate(() => [...document.querySelectorAll('img')].filter((i) => i.src.startsWith('blob:') || i.src.startsWith('data:')).length)).toBe(0);
    // Today's layout: every file laid out under the message, no fold.
    const message = page.locator(`[data-message-article="${world.gallery}"]`);
    await expect(message.locator('.ib-attachments .ib-att-t')).toHaveCount(4);
    expect(await message.locator('[data-page-drawn-fold]').count()).toBe(0);
  } finally {
    await context.close();
    await world.close();
  }
});

test('the example, for the owner: picks made, the row sent, the row opened, at 1280 and 390, light and dark', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'one engine draws the owner’s pictures');
  test.setTimeout(400_000);
  for (const [width, height] of [[1280, 900], [390, 844]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      // A fresh thread each time: every picture starts with the gallery unsent.
      const world = await startWorld(true);
      try {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 2 });
        const page = await context.newPage();
        await page.goto(`${world.url}#thread=${world.thread}`);
        // Earlier rows push the gallery up the thread: its page mounts once it is near the screen.
        await page.locator(`[data-message-id="${world.gallery}"]`).first().scrollIntoViewIfNeeded();
        const frame = await galleryFrame(page, world.gallery);
        await expect.poll(async () => (await drawn(frame)).blob, { timeout: 30_000 }).toBeGreaterThan(3);
        for (const n of [2, 5, 6]) await frame.getByLabel(`Pick ${n}`, { exact: true }).click();
        await page.locator(`[data-message-id="${world.gallery}"]`).scrollIntoViewIfNeeded();
        await page.waitForTimeout(800);
        await shot(page, `${width}-${scheme}-1-picks`);
        // Then all of them: the row folds the long list, and Show all opens it.
        await frame.getByRole('button', { name: 'Pick all' }).focus();
        await page.keyboard.press('Enter');
        await frame.getByRole('button', { name: 'Send picks' }).focus();
        await page.keyboard.press('Enter');
        const more = page.locator('[data-page-actions-more]').last();
        await expect(more).toBeVisible({ timeout: 15_000 });
        await more.scrollIntoViewIfNeeded();
        // The closed attachments line and the reply under it, together on screen.
        await expect(page.locator(`[data-message-article="${world.gallery}"] [data-page-drawn-fold]`)).toBeInViewport();
        await more.hover();
        await shot(page, `${width}-${scheme}-2-row`);
        await more.click();
        await expect(more).toHaveText(/Show less/);
        await page.locator('[data-page-actions]').last().scrollIntoViewIfNeeded();
        await shot(page, `${width}-${scheme}-3-opened`);
        if (width === 390 && scheme === 'light') {
          const filesLine = page.locator(`[data-message-article="${world.gallery}"] [data-page-drawn-fold]`);
          await filesLine.click();
          await expect(filesLine).toHaveAttribute('aria-expanded', 'true');
          await filesLine.scrollIntoViewIfNeeded();
          await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
          await shot(page, `${width}-${scheme}-4-files-opened`);
        }
        await context.close();
      } finally {
        await world.close();
      }
    }
  }
});

// --- What a page's script cannot do. ---

/** A page whose script tries to send as the person once they have pressed in it, three ways; and a real button. */
const ATTACK_PAGE = [
  '<button id="real" type="button">Send</button><div id="ready" style="padding:20px">Ready</div><p id="log">log:</p><div id="flood"></div>',
  '<script>',
  "function note(w) { document.getElementById('log').textContent += ' ' + w; }",
  "function forge(name, el) { el.addEventListener('change', function () { note(name + '=' + plannotator.send('forged', name)); }); }",
  "document.getElementById('real').addEventListener('click', function () { note('real=' + plannotator.send('real', 'pressed')); });",
  "document.getElementById('ready').addEventListener('click', function () { setTimeout(function () {",
  // 1. A type attribute in another namespace that getAttribute returns first; the input is a checkbox.
  "  var a = document.createElement('input'); a.setAttributeNS('urn:x', 'type', 'color'); a.setAttributeNS(null, 'type', 'checkbox'); document.body.appendChild(a); forge('namespaced', a);",
  "  setTimeout(function () { a.click();",
  // 2. Patched MutationRecord getters, and the type switched inside the click's dispatch.
  "    var no = { get: function () { return null; }, configurable: true }, none = { get: function () { return []; }, configurable: true };",
  "    Object.defineProperty(MutationRecord.prototype, 'target', no); Object.defineProperty(MutationRecord.prototype, 'addedNodes', none); Object.defineProperty(MutationRecord.prototype, 'removedNodes', none);",
  "    var b = document.createElement('input'); b.type = 'checkbox'; document.body.appendChild(b); forge('records', b);",
  "    setTimeout(function () { b.addEventListener('input', function () { b.type = 'color'; }); b.click();",
  // 3. A plain scripted checkbox click.
  "      var c = document.createElement('input'); c.type = 'checkbox'; document.body.appendChild(c); forge('checkbox', c);",
  "      setTimeout(function () { c.click(); note('done'); }, 50);",
  "    }, 50);",
  "  }, 50);",
  "}, 100); });",
  '</script>',
].join('\n');

test('after a real press, a page’s script cannot send as the person: a namespaced type, patched records, a scripted checkbox click', async ({ browser }) => {
  const world = await startWorld(true, NAMES.slice(0, 2), ATTACK_PAGE);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.thread}`);
    const handle = await page.locator(`[data-message-id="${world.gallery}"] iframe[data-html-embed-frame="inline"]`).first().elementHandle();
    const frame = (await handle!.contentFrame())!;
    await frame.locator('#ready').click();
    await expect(frame.locator('#log')).toContainText('done', { timeout: 15_000 });
    await page.waitForTimeout(1500);
    const log = await frame.locator('#log').textContent();
    expect(log).toContain('namespaced=false');
    expect(log).toContain('checkbox=false');
    expect(log).not.toMatch(/=true/);
    // The person's own press still sends: the page was live all along.
    await frame.locator('#real').click();
    await expect(frame.locator('#log')).toContainText('real=true');
    await expect.poll(async () => {
      const read = (await world.agent.readThread(world.thread)) as { messages: { author: { kind: string }; body: string }[] };
      return read.messages.filter((m) => m.author.kind === 'person').map((m) => m.body.match(/- "(real|forged)"/g)?.join(',') ?? '');
    }, { timeout: 15_000 }).toEqual(['- "real"']);
  } finally {
    await context.close();
    await world.close();
  }
});

/** A page that, with no person, asks for its pictures over and over: 40 new pictures every 30 ms, for 3 s. */
const FLOOD_PAGE = [
  '<div id="flood"></div><p id="n">0</p>',
  '<script>',
  "var names = ['harbor-001.png', 'harbor-002.png', 'harbor-003.png'], n = 0, box = document.getElementById('flood');",
  "var t = setInterval(function () { box.textContent = ''; for (var k = 0; k < 40; k++) { var im = new Image(); im.style.cssText = 'width:4px;height:4px'; im.src = names[k % 3] + '?' + Math.random(); box.appendChild(im); n++; } document.getElementById('n').textContent = n; }, 30);",
  "setTimeout(function () { clearInterval(t); document.getElementById('n').textContent += ' stopped'; }, 3000);",
  '</script>',
].join('\n');

test('a flood of asks for the page’s own pictures costs the window next to nothing: one load per picture and width', async ({ browser, browserName }) => {
  const world = await startWorld(true, NAMES.slice(0, 3), FLOOD_PAGE);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    const loads: string[] = [];
    page.on('request', (request) => { if (/\/api\/inbox\/attachments\/[^/]+\/image/.test(request.url())) loads.push(request.url()); });
    await page.goto(`${world.url}#thread=${world.thread}`);
    const handle = await page.locator(`[data-message-id="${world.gallery}"] iframe[data-html-embed-frame="inline"]`).first().elementHandle();
    const frame = (await handle!.contentFrame())!;
    // The window's own heartbeat while the page floods: the longest gap between 10 ms ticks, and a call of its own.
    await page.evaluate(() => {
      const w = window as unknown as { gap: number; last: number };
      w.gap = 0; w.last = performance.now();
      setInterval(() => { const now = performance.now(); w.gap = Math.max(w.gap, now - w.last); w.last = now; }, 10);
    });
    const call = await page.evaluate(async () => { const t = performance.now(); await fetch('/api/inbox/settings'); return Math.round(performance.now() - t); });
    await expect(frame.locator('#n')).toContainText('stopped', { timeout: 20_000 });
    const asked = Number((await frame.locator('#n').textContent())!.split(' ')[0]);
    const gap = Math.round(await page.evaluate(() => (window as unknown as { gap: number }).gap));
    // The same window, the same 3 s, with the page quiet: what the window stalls anyway.
    await page.evaluate(() => { (window as unknown as { gap: number }).gap = 0; });
    await page.waitForTimeout(3000);
    const quiet = Math.round(await page.evaluate(() => (window as unknown as { gap: number }).gap));
    console.log(`MEASURE ${browserName} flood: ${asked} pictures asked in 3 s; ${loads.length} picture loads by the window; longest window stall ${gap} ms (quiet: ${quiet} ms); a window call during it ${call} ms`);
    expect(asked).toBeGreaterThan(500);
    // One load per picture and width (3 pictures, one copy width each; the thread's own tiles add theirs).
    expect(loads.length).toBeLessThan(20);
  } finally {
    await context.close();
    await world.close();
  }
});

// --- Two linked Inboxes, both ways (AGENTS.md: one experience across a person's devices). ---

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  url: string;
}

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-artifact-files-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  return {
    name,
    root,
    dataDir,
    url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      PLANNOTATOR_EXPERIMENTAL: 'views',
      NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}
const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;

async function crossMachine(browser: Browser, owner: Machine, viewer: Machine): Promise<void> {
  const project = scratchProject(join(owner.root, 'code'), 'harbor');
  const names = NAMES.slice(0, 5);
  const pictures = writePictures(join(project, 'shots'), names, { width: 800, height: 533 });
  const agent = await SimAgent.connect({ binary, env: owner.env, name: 'Claude Code', host: 'claude-code', cwd: owner.root });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const sent = await agent.send({ project_path: project, subject: `Picks on the ${owner.name}`, body: ['Pick some.', '', '```html', galleryPage(names), '```'].join('\n'), attachments: pictures });
    const page = await context.newPage();
    await page.goto(viewer.url);
    await page.locator(`.ib-lbody [data-thread-id="${sent.thread_id}"]`).click({ timeout: 30_000 });
    const frame = await galleryFrame(page, sent.message_id as string);
    await expect.poll(async () => (await drawn(frame)).blob, { timeout: 30_000 }).toBe(names.length);
    await expect(frame.locator('#out')).toHaveText(/ghost/);
    // The other computer's message folds its drawn pictures the same way.
    await expect(page.locator(`[data-message-article="${sent.message_id}"] [data-page-drawn-fold]`)).toHaveAttribute('aria-expanded', 'false');
    await frame.getByLabel('Pick 3', { exact: true }).click();
    await frame.getByRole('button', { name: 'Send picks' }).click();
    await expect.poll(async () => (await agentPicks(agent, sent.thread_id as string)).picked, { timeout: 20_000 }).toEqual([names[2]]);
  } finally {
    await context.close();
    await agent.close().catch(() => {});
  }
}

test.describe('two linked Inboxes', () => {
  let studio: Machine;
  let macbook: Machine;
  test.beforeAll(async () => {
    expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
    studio = machine('Studio');
    macbook = machine('MacBook');
    for (const m of [studio, macbook]) {
      const run = cli(m, '--background');
      rememberInboxOf(m.dataDir);
      expect(run.status, run.err).toBe(0);
      m.url = run.out.trim();
    }
    const offered = cli(macbook, 'link', '--offer');
    expect(offered.status, offered.err).toBe(0);
    const linked = cli(studio, 'link', offered.out.trim(), '--address', base(macbook), '--back', base(studio));
    expect(linked.status, linked.err).toBe(0);
  });
  test.afterAll(async () => {
    await removeInboxScratch();
  });

  test("Studio's window draws a MacBook thread's page pictures, and its picks reach the MacBook", async ({ browser }) => {
    test.setTimeout(120_000);
    await crossMachine(browser, macbook, studio);
  });

  test("the other way: MacBook's window draws a Studio thread's page pictures, and its picks reach the Studio", async ({ browser }) => {
    test.setTimeout(120_000);
    await crossMachine(browser, studio, macbook);
  });
});

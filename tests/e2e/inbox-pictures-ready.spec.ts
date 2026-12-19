/**
 * Pictures ready at send, named by their bytes: compiled Inboxes on loopback, a real browser, linked through the real
 * CLI pairing. Studio is the window's; Laptop owns a thread of its own.
 *
 *  1. 8 pictures in a message's text and 8 attached: every copy is made at send; a new browser draws only copies, each
 *     kept for good, and the copies folder does not change while it does; a reload asks the Inbox for no picture.
 *  2. The agent overwrites a picture the window drew: after a reload only that picture is asked again, by a new
 *     address, and it draws the new bytes.
 *  3. Trashed: its address no longer names its bytes. Emptied: the answer clears this browser's cache, the window does
 *     not reload and keeps what it stores, and the old address reaches the Inbox and is refused.
 *  4. Laptop's thread through Studio: copies kept for good through the forward; a reload asks nothing.
 *  5. An older linked computer (PLANNOTATOR_E2E_OLDER_BINARY) ignores `h`: revalidated as before, and every picture draws.
 *  6. 16 large pictures arriving at once: the Inbox keeps answering while their copies are made.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const older = process.env.PLANNOTATOR_E2E_OLDER_BINARY ? resolve(process.env.PLANNOTATOR_E2E_OLDER_BINARY) : null;
const CLOSED = 'http://127.0.0.1:9';
const KEPT = 'private, max-age=31536000, immutable';
const PICTURE = /\/api\/inbox\/(?:machines\/[^/]+\/)?(?:messages|attachments)\/[A-Za-z0-9_%]+\/image(?:\?|$)/;

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; binary: string; url: string }

let studio: Machine;
let laptop: Machine;
let drawer: BrowserContext;
const agents: SimAgent[] = [];
const started: Machine[] = [];

function machine(name: string, bin = binary): Machine {
  const root = inboxScratch(`plannotator-pictures-ready-${name.toLowerCase()}-`);
  const path = join(root, 'bin');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(path, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  return {
    name, root, dataDir, binary: bin, url: '',
    env: {
      PATH: `${path}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}
const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(m.binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  started.push(m);
  await expect.poll(async () => (await fetch(`${base(m)}/api/inbox/health`).then((r) => r.ok, () => false)), { timeout: 15_000 }).toBe(true);
}
function link(from: Machine, to: Machine): void {
  const offered = cli(to, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
}

const copies = (m: Machine) => { try { return readdirSync(join(m.dataDir, 'inbox', 'blob-copies')).filter((f) => f.endsWith('.webp')).sort(); } catch { return []; } };
async function copiesQuiet(m: Machine, want: number): Promise<string[]> {
  await expect.poll(() => copies(m).length, { timeout: 120_000, intervals: [250] }).toBeGreaterThanOrEqual(want);
  let last = ''; let same = 0;
  while (same < 6) { const now = copies(m).join(); same = now === last ? same + 1 : 0; last = now; await new Promise((r) => setTimeout(r, 250)); }
  return copies(m);
}

/** A real PNG drawn by the browser; `tag` makes its bytes its own. */
async function picture(file: string, tag: string, width = 1900, height = 1200, noise = false): Promise<Buffer> {
  const page = await drawer.newPage();
  const b64 = await page.evaluate(async ({ width, height, tag, noise }) => {
    const c = document.createElement('canvas'); c.width = width; c.height = height; const g = c.getContext('2d')!;
    g.fillStyle = '#f6f5f2'; g.fillRect(0, 0, width, height);
    for (let i = 0; i < 24; i++) { g.fillStyle = `hsl(${(i * 47 + tag.length * 31) % 360} 55% 50%)`; g.fillRect((i * 173) % (width - 300), 60 + ((i * 97) % (height - 200)), 260, 64); }
    g.fillStyle = '#222'; g.font = '48px sans-serif'; g.fillText(`Harbor berth board ${tag}`, 40, 60);
    if (noise) { const d = g.getImageData(0, 0, width, height); let s = 12345 + tag.length; for (let i = 0; i < d.data.length; i++) { s = (s * 1664525 + 1013904223) >>> 0; d.data[i] = i % 4 === 3 ? 255 : (s >>> 8) & 255; } g.putImageData(d, 0, 0); }
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer()); let out = ''; for (let i = 0; i < buf.length; i += 0x8000) out += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(out);
  }, { width, height, tag, noise });
  await page.close();
  const bytes = Buffer.from(b64, 'base64');
  writeFileSync(file, bytes);
  return bytes;
}

interface Answer { url: string; method: string; status: number; cc: string; type: string }
function record(page: Page): Answer[] {
  const answers: Answer[] = [];
  page.on('response', (r) => {
    if (PICTURE.test(r.url())) answers.push({ url: r.url(), method: r.request().method(), status: r.status(), cc: r.headers()['cache-control'] ?? '', type: r.headers()['content-type'] ?? '' });
  });
  return answers;
}
/** Picture answers that crossed the network since the page loaded (a browser cache hit transfers nothing). */
const fetched = (page: Page) => page.evaluate((re) => (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((e) => new RegExp(re).test(e.name) && e.transferSize > 0).map((e) => e.name), PICTURE.source);
async function drawn(page: Page, count: number): Promise<void> {
  await page.waitForFunction((n) => {
    const imgs = [...document.querySelectorAll<HTMLImageElement>('section.ib-pane article img')].filter((i) => /\/image(\?|$)/.test(i.currentSrc || i.src));
    return imgs.length >= n && imgs.every((i) => i.complete && i.naturalWidth > 0);
  }, count, { timeout: 30_000 });
  await page.waitForTimeout(1_200);
}
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  drawer = await browser.newContext();
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  link(studio, laptop);
});

test.afterAll(async () => {
  try {
    for (const agent of agents) await agent.close().catch(() => {});
    await drawer?.close();
    for (const m of started) cli(m, 'stop');
  } finally {
    await removeInboxScratch();
  }
});

let local: { thread: string; project: string; attached: string[]; page: Page; context: BrowserContext; answers: Answer[] };

test('1. 8 in the text and 8 attached: copies made at send; a new browser draws copies kept for good; a reload asks nothing', async ({ browser }) => {
  test.setTimeout(240_000);
  const project = scratchProject(join(studio.root, 'code'), 'harbor');
  for (let i = 1; i <= 8; i++) await picture(join(project, `p${i}.png`), `text ${i}`);
  for (let i = 1; i <= 8; i++) await picture(join(project, `a${i}.png`), `attached ${i}`);
  const agent = await SimAgent.connect({ binary: studio.binary, env: studio.env, name: 'Claude Code', host: 'claude-code', cwd: studio.root });
  agents.push(agent);
  const body = ['Berth boards, before and after.', '', ...Array.from({ length: 8 }, (_, i) => `![p${i + 1}](p${i + 1}.png)\n`)].join('\n');
  const sent = await agent.send({ project_path: project, subject: 'Berth boards', body, attachments: Array.from({ length: 8 }, (_, i) => `a${i + 1}.png`) });
  const thread = sent.thread_id as string;
  const atSend = await copiesQuiet(studio, 64);
  expect(atSend.length).toBe(64);
  expect(new Set(atSend.map((f) => f.replace(/^.*\.(w\d+)\.webp$/, '$1')))).toEqual(new Set(['w1600', 'w800', 'w320', 'w128']));

  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
  const page = await context.newPage();
  const answers = record(page);
  await page.goto(`${studio.url}#thread=${thread}`);
  await drawn(page, 8);
  await expect.poll(() => page.locator('section.ib-pane [data-attachment-id] img').count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(8);
  await page.waitForTimeout(1_500);
  const gets = answers.filter((a) => a.method === 'GET' && a.status === 200);
  expect(gets.length).toBeGreaterThanOrEqual(16);
  for (const a of gets) {
    expect(a.url, a.url).toMatch(/[?&]h=[0-9a-f]{64}/);
    expect(a.cc, a.url).toBe(KEPT);
    expect(a.type, a.url).toBe('image/webp');
  }
  expect(copies(studio)).toEqual(atSend);
  console.log(`M| first open: ${gets.length} picture answers, all copies kept for good`);

  await page.reload();
  await drawn(page, 8);
  expect(await fetched(page)).toEqual([]);
  const attached = await page.locator('section.ib-pane [data-attachment-id]').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-attachment-id')!))]);
  local = { thread, project, attached, page, context, answers };
});

test('2. A picture the window drew is overwritten: after a reload only it is asked again, by a new address, and draws the new bytes', async () => {
  const { page, project } = local;
  const before = await page.locator('section.ib-pane article img[alt="p3"]').evaluate((i: HTMLImageElement) => i.naturalHeight);
  const now = await picture(join(project, 'p3.png'), 'text 3 again', 1900, 1500);
  await page.reload();
  await drawn(page, 8);
  const p3 = page.locator('section.ib-pane article img[alt="p3"]');
  await expect.poll(() => p3.getAttribute('src'), { timeout: 20_000 }).toContain(`h=${sha(now)}`);
  await expect.poll(() => p3.evaluate((i: HTMLImageElement) => (i.complete ? i.naturalHeight : 0))).not.toBe(before);
  await page.waitForTimeout(1_000);
  const asked = await fetched(page);
  expect(asked.length).toBeGreaterThanOrEqual(1);
  for (const url of asked) expect(url).toContain('path=p3.png');
  expect(asked.some((url) => url.includes(`h=${sha(now)}`))).toBe(true);
});

test('3. Trashed: its address no longer names its bytes; emptied: this browser drops its cache, the window stays, the old address is refused', async () => {
  const { page, thread } = local;
  const id = local.attached[0]!;
  const kept = local.answers.find((a) => a.url.includes(`/attachments/${id}/image`) && /[?&]h=/.test(a.url))!.url;
  await page.goto(`${studio.url}#artifacts`);
  const tile = page.locator(`[data-wall-artifact="${id}"]`);
  await expect(tile).toBeVisible({ timeout: 20_000 });
  await tile.hover();
  await tile.locator('[data-artifact-trash]').click();
  await page.goto(`${studio.url}#thread=${thread}`);
  await drawn(page, 7);
  const named = await page.evaluate((id) => [...document.querySelectorAll<HTMLImageElement>('img')].map((i) => i.currentSrc || i.src).filter((s) => s.includes(`/attachments/${id}/image`) && /[?&]h=/.test(s)), id);
  expect(named).toEqual([]);

  let navigations = 0;
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigations++; });
  await page.evaluate(() => localStorage.setItem('pictures-ready-probe', 'kept'));
  await page.goto(`${studio.url}#artifacts=trash`);
  navigations = 0;
  const emptied = page.waitForResponse((r) => /\/trash\/empty$/.test(r.url()));
  const t0 = Date.now();
  await page.locator('[data-trash-empty]').click();
  const answer = await emptied;
  console.log(`M| empty trash answered in ${Date.now() - t0} ms, clear-site-data=${answer.headers()['clear-site-data'] ?? 'none'}`);
  await page.waitForTimeout(1_500);
  expect(navigations).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('pictures-ready-probe'))).toBe('kept');
  expect(await page.evaluate((url) => fetch(url).then((r) => r.status), kept)).toBe(410);

  // What clearing costs: the next open of the thread fetches its pictures again.
  await page.goto(`${studio.url}#thread=${thread}`);
  await page.reload();
  await drawn(page, 7);
  console.log(`M| after Empty trash, reopening the thread fetched ${(await fetched(page)).length} pictures again`);
  await local.context.close();
});

test("4. Laptop's thread through Studio: copies kept for good through the forward; a reload asks nothing", async ({ browser }) => {
  test.setTimeout(180_000);
  const project = scratchProject(join(laptop.root, 'code'), 'quay');
  for (let i = 1; i <= 2; i++) await picture(join(project, `q${i}.png`), `quay ${i}`);
  for (let i = 1; i <= 2; i++) await picture(join(project, `b${i}.png`), `quay attached ${i}`);
  const agent = await SimAgent.connect({ binary: laptop.binary, env: laptop.env, name: 'Claude Code', host: 'claude-code', cwd: laptop.root });
  agents.push(agent);
  const sent = await agent.send({ project_path: project, subject: 'Quay boards', body: 'Quay.\n\n![q1](q1.png)\n\n![q2](q2.png)\n', attachments: ['b1.png', 'b2.png'] });
  await copiesQuiet(laptop, 16);
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
  const page = await context.newPage();
  const answers = record(page);
  await page.goto(`${studio.url}#thread=${sent.thread_id as string}`);
  await drawn(page, 2);
  await expect.poll(() => page.locator('section.ib-pane [data-attachment-id] img').count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(1_500);
  const gets = answers.filter((a) => a.method === 'GET' && a.status === 200);
  expect(gets.length).toBeGreaterThanOrEqual(4);
  for (const a of gets) {
    expect(a.cc, a.url).toBe(KEPT);
    expect(a.type, a.url).toBe('image/webp');
  }
  expect(copies(studio).length).toBe(64);
  await page.reload();
  await drawn(page, 2);
  expect(await fetched(page)).toEqual([]);
  await context.close();
});

test('5. An older linked computer ignores the hash: revalidated as before, and every picture draws', async ({ browser }) => {
  test.skip(older === null, 'needs PLANNOTATOR_E2E_OLDER_BINARY, an Inbox from before this change');
  test.setTimeout(180_000);
  const mini = machine('Mini', older!);
  await start(mini);
  link(studio, mini);
  const project = scratchProject(join(mini.root, 'code'), 'pier');
  await picture(join(project, 'r1.png'), 'pier 1');
  await picture(join(project, 'c1.png'), 'pier attached 1');
  const agent = await SimAgent.connect({ binary: mini.binary, env: mini.env, name: 'Claude Code', host: 'claude-code', cwd: mini.root });
  agents.push(agent);
  const sent = await agent.send({ project_path: project, subject: 'Pier boards', body: 'Pier.\n\n![r1](r1.png)\n', attachments: ['c1.png'] });
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const answers = record(page);
  await page.goto(`${studio.url}#thread=${sent.thread_id as string}`);
  await drawn(page, 1);
  await expect.poll(() => page.locator('section.ib-pane [data-attachment-id] img').evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
  const gets = answers.filter((a) => a.method === 'GET' && a.status === 200);
  expect(gets.length).toBeGreaterThanOrEqual(2);
  for (const a of gets) expect(a.cc, a.url).toBe('private, no-cache');
  expect(errors).toEqual([]);
  await context.close();
});

test('6. 16 large pictures arriving at once: the Inbox keeps answering while their copies are made', async () => {
  test.setTimeout(400_000);
  const project = scratchProject(join(studio.root, 'code'), 'cargo');
  const big = await picture(join(project, 'big0.png'), 'cargo', 3600, 2160, true);
  for (let i = 1; i <= 16; i++) writeFileSync(join(project, `big${i}.png`), Buffer.concat([big.subarray(0, big.length - 12), chunk(`cargo ${i}`), big.subarray(big.length - 12)]));
  const agent = await SimAgent.connect({ binary: studio.binary, env: studio.env, name: 'Claude Code', host: 'claude-code', cwd: studio.root });
  agents.push(agent);
  const idle = await probe(studio, 3_000);
  const before = copies(studio).length;
  let probing = true;
  const during: number[] = [];
  const watcher = (async () => { while (probing) during.push(...(await probe(studio, 500))); })();
  const t0 = Date.now();
  await agent.send({ project_path: project, subject: 'Cargo scans', body: 'Scans.', attachments: Array.from({ length: 16 }, (_, i) => `big${i + 1}.png`) });
  await expect.poll(() => copies(studio).length, { timeout: 300_000, intervals: [500] }).toBeGreaterThanOrEqual(before + 64);
  const made = Date.now() - t0;
  probing = false;
  await watcher;
  const stat = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return `p50=${s[Math.floor(s.length / 2)]!.toFixed(1)} p99=${s[Math.floor(s.length * 0.99)]!.toFixed(1)} max=${s.at(-1)!.toFixed(1)} n=${s.length}`; };
  console.log(`M| 16 pictures of ${(big.length / 1e6).toFixed(1)} MB: copies made in ${made} ms; health answer ms idle ${stat(idle)}; while copying ${stat(during)}`);
  expect(Math.max(...during)).toBeLessThan(1_000);
});

/** Health answer times (ms) over `ms`: a stalled event loop shows as a slow answer. */
async function probe(m: Machine, ms: number): Promise<number[]> {
  const out: number[] = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const t = performance.now();
    await fetch(`${base(m)}/api/inbox/health`).then((r) => r.arrayBuffer());
    out.push(performance.now() - t);
    await new Promise((r) => setTimeout(r, 10));
  }
  return out;
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
/** A PNG tEXt chunk: the same pixels, other bytes. */
function chunk(text: string): Buffer {
  const body = Buffer.concat([Buffer.from('tEXt'), Buffer.from(`Comment\0${text}`, 'latin1')]);
  let c = 0xffffffff; for (const x of body) c = CRC[(c ^ x) & 255]! ^ (c >>> 8);
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, body, crc]);
}

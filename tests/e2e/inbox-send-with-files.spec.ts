/**
 * A Send takes its files along, frame by frame in a real browser on a slowed computer (the compiled binary, two linked
 * Inboxes, each drawing the other's chat): in one step the words and the files leave the box and the message is in the
 * thread. The files stay out of the box while the upload is out, when the thread's own read brings the message, and
 * until the Send's answer, held back here past that read. The sent picture keeps its address and its size throughout.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';
import { expect, test, type Page } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const words = 'Look at the header in this picture.';
/** A folder for a film of each case and its frames; without it nothing is kept. */
const films = process.env.PN_FILM_OUT;

function start(name: string) {
  const root = inboxScratch('plannotator-send-picture-');
  const env = {
    ...scratchEnv(root, { home: root }),
    PATH: '/usr/bin:/bin',
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_EXPERIMENTAL: 'coordinator',
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
  };
  markTourDecided(env.PLANNOTATOR_DATA_DIR);
  function cli(...args: string[]) {
    const run = spawnSync(binary, ['inbox', ...args], { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
    expect(run.status, run.stderr).toBe(0);
    return run.stdout.trim();
  }
  const url = cli('--background');
  rememberInboxOf(env.PLANNOTATOR_DATA_DIR);
  const { port, token } = JSON.parse(readFileSync(join(env.PLANNOTATOR_DATA_DIR, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const base = `http://127.0.0.1:${port}`;
  async function read<T>(path: string): Promise<T> {
    const response = await fetch(base + path);
    expect(response.ok, path).toBe(true);
    return response.json() as Promise<T>;
  }
  async function post(path: string, data: object) {
    const { serverSession } = await read<{ serverSession: string }>('/api/inbox/health');
    const res = await fetch(base + path, {
      method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverSession, ...data }),
    });
    expect(res.ok, await res.text()).toBe(true);
  }
  return { root, url, cli, base, token, read, post };
}

type Machine = ReturnType<typeof start>;
let studio: Machine;
let laptop: Machine;

test.beforeAll(async () => {
  studio = start('Studio');
  laptop = start('Laptop');
  expect(studio.cli('link', laptop.cli('link', '--offer'), '--address', laptop.base, '--back', studio.base)).toContain('both ways');
  for (const m of [studio, laptop]) {
    await fetch(m.base + '/api/inbox/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
    await expect.poll(async () => {
      const { machines } = await m.read<{ machines: { marks?: string[] }[] }>('/api/inbox/machines');
      return machines.some(peer => peer.marks?.includes('coordinators'));
    }, { timeout: 30_000 }).toBe(true);
  }
});

test.afterAll(async () => {
  await removeInboxScratch();
});

async function seed(owner: Machine, name: string, chat: boolean) {
  const project = scratchProject(join(owner.root, 'src'), name);
  const response = await fetch(owner.base + '/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: {
      project_path: project, agent_session: 'ses-' + name, agent_host: 'claude-code', subject: 'Release desk', body: 'Both builds are ready. What should I look at next?' } } }),
  });
  const text = await response.text();
  const event = text.split('\n').find(line => line.startsWith('data:'));
  const id = JSON.parse(event ? event.slice(5) : text).result.structuredContent.thread_id as string;
  if (chat) await owner.post('/api/inbox/coordinators', { thread_id: id, name: 'Release desk ' + name });
  return id;
}

interface Frame { t: number; words: string; files: number; sent: boolean; sending: boolean; src: string; drawn: boolean; h: number; line: string }

/** What the pane shows at every frame from the press on. */
function record(page: Page) {
  return page.evaluateHandle((words) => {
    const pane = document.querySelector('section.ib-pane')!;
    const frames: Frame[] = [];
    let [raf, pressed] = [0, 0];
    pane.addEventListener('click', e => { if ((e.target as Element).closest('[data-reply-send]')) pressed ||= performance.now(); }, true);
    const shows = (n: Element | null | undefined) => !!n?.getClientRects().length;
    const read = () => {
      const field = pane.querySelector<HTMLTextAreaElement>('.ib-rbox textarea');
      const row = [...pane.querySelectorAll('article[data-author="person"]')].find(r => r.textContent?.includes(words));
      const img = row?.querySelector<HTMLImageElement>('[data-gallery-image] img');
      if (pressed) frames.push({
        t: Math.round(performance.now() - pressed), words: shows(field) ? field!.value : '',
        files: [...pane.querySelectorAll('.ib-rbox [data-compose-file]')].filter(shows).length,
        sent: shows(row), sending: !!pane.querySelector('[data-sending-reply]'), src: img?.getAttribute('src') ?? '',
        drawn: !!img?.complete && img.naturalWidth > 0, h: Math.round(img?.parentElement?.getBoundingClientRect().height ?? 0),
        line: pane.querySelector('.ib-pfoot .ib-error')?.textContent ?? '',
      });
      raf = requestAnimationFrame(read);
    };
    read();
    return () => { cancelAnimationFrame(raf); return frames; };
  }, words);
}

const CASES = [
  { name: 'chat', chat: true, on: 'studio', from: 'studio' },
  { name: 'chat-uploading', chat: true, on: 'studio', from: 'studio', uploading: true },
  { name: 'chat-on-the-laptop', chat: true, on: 'laptop', from: 'studio' },
  { name: 'chat-on-the-studio-uploading', chat: true, on: 'studio', from: 'laptop', uploading: true },
  { name: 'thread-two-files', on: 'studio', from: 'studio', two: true },
  { name: 'thread-on-the-laptop-uploading', on: 'laptop', from: 'studio', two: true, uploading: true },
  { name: 'phone-chat-uploading', chat: true, on: 'studio', from: 'studio', uploading: true, phone: true },
] as { name: string; on: 'studio' | 'laptop'; from: 'studio' | 'laptop'; chat?: boolean; uploading?: boolean; two?: boolean; phone?: boolean }[];

for (const c of CASES) {
  test(`files leave the box with the message: ${c.name}`, async ({ browser }) => {
    const machines = { studio, laptop };
    const [owner, viewer] = [machines[c.on], machines[c.from]];
    const id = await seed(owner, c.name, !!c.chat);
    const size = c.phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 };
    const context = await browser.newContext({ viewport: size, colorScheme: 'dark', ...(c.phone ? { hasTouch: true, isMobile: true } : {}), ...(films ? { recordVideo: { dir: films, size } } : {}) });
    const page = await context.newPage();
    if (films && !c.phone) {
      // A film shows the thread alone: the sidebar closed.
      await page.goto(viewer.url);
      await page.locator('[data-window-strip] .ib-sb-trigger').click();
      await page.waitForTimeout(500);
    }
    await page.goto(viewer.url + '#thread=' + id);
    const pane = page.locator(`section.ib-pane[data-thread-id="${id}"]`).first();
    if (!c.chat) await pane.locator('[data-reply-button]').first().click();
    const field = pane.locator('.ib-rbox textarea').first();
    await expect(field).toBeVisible();
    const picture = await page.screenshot();
    if (c.uploading) await page.route(/\/api\/inbox\/.*uploads\?/, async route => { await new Promise(r => setTimeout(r, 2500)); await route.continue(); });
    // The reply is in the Inbox, and in the thread's next read, well before the window hears its Send's answer.
    await page.route(/\/reply(\?|$)/, async route => {
      const response = await route.fetch();
      await new Promise(r => setTimeout(r, 1500));
      await route.fulfill({ response });
    });
    await field.evaluate((field, { b64, two }) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))], 'image.png', { type: 'image/png' }));
      if (two) data.items.add(new File(['a,b\n1,2\n'], 'totals.csv', { type: 'text/csv' }));
      (field as HTMLElement).focus();
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, { b64: picture.toString('base64'), two: !!c.two });
    const count = c.two ? 2 : 1;
    await expect(pane.locator('.ib-rbox [data-compose-file]')).toHaveCount(count);
    if (!c.uploading) await expect(pane.locator('.ib-rbox [data-compose-file="done"]')).toHaveCount(count);
    await field.fill(words);
    // The draft is saved with its files, as for anyone who writes a sentence.
    await page.waitForTimeout(900);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    const film = await record(page);
    await pane.locator('[data-reply-send]').first().click();
    await page.waitForTimeout(c.uploading ? 8000 : 5000);
    const frames = await film.evaluate(stop => stop()) as Frame[];
    const { thread } = await owner.read<{ thread: { messages: { author: { kind: string }; attachments?: { name: string }[] }[] } }>(`/api/inbox/threads/${id}`);
    const steps: Frame[] = [];
    for (const f of frames) if (JSON.stringify({ ...steps.at(-1), t: 0 }) !== JSON.stringify({ ...f, t: 0 })) steps.push(f);
    if (films) {
      mkdirSync(films, { recursive: true });
      writeFileSync(join(films, c.name + '.json'), JSON.stringify(steps, null, 1));
      for (const step of steps) console.log(c.name, JSON.stringify(step));
      await page.screenshot({ path: join(films, c.name + '-end.png') });
    }
    const video = page.video();
    await context.close();
    if (films) await video!.saveAs(join(films, c.name + '.webm'));

    // One step: never the message with its files still in the box, nor an empty box and no message.
    const before = { words, files: count, sent: false };
    const after = { words: '', files: 0, sent: true };
    const shown = steps.map(({ words, files, sent }) => ({ words, files, sent })).filter((s, i, all) => JSON.stringify(s) !== JSON.stringify(all[i - 1]));
    expect(shown.filter((s, i) => i > 0 || JSON.stringify(s) !== JSON.stringify(before))).toEqual([after]);
    expect([...new Set(frames.map(f => f.line))]).toEqual(['']);
    // One picture, there from the first frame, at one address and one size.
    if (!c.chat) {
      const pictures = frames.filter(f => f.sent).map(({ src, drawn, h }) => JSON.stringify({ local: src.startsWith('blob:'), src, drawn, h }));
      expect([...new Set(pictures)]).toHaveLength(1);
      expect(pictures[0]).toContain('"local":true');
      expect(pictures[0]).toContain('"drawn":true');
    }
    const replies = thread.messages.filter(m => m.author.kind === 'person');
    expect(replies.map(m => m.attachments?.length)).toEqual([count]);
  });
}

/**
 * A picture of a linked computer that failed while that computer was away. What regresses: it stays "could not be
 * shown" after the computer is back, until the thread is opened again.
 */
import { expect, test } from './inbox-test';
import { execFile } from 'node:child_process';
import { request, createServer, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, cli, computer, stateOf, stopComputers, type Computer } from './linked-computers';

let laptop: Computer;
let studio: Computer;
let claude: SimAgent;
let line: Server;
let away = false;
const streams = new Set<ServerResponse>();
const drop = () => {
  for (const one of streams) one.destroy();
};

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
  const to = new URL(laptop.url);
  line = createServer((req, res) => {
    if (away) return void res.destroy();
    const far = request({ host: to.hostname, port: to.port, path: req.url, method: req.method, headers: { ...req.headers, host: to.host } }, (answer) => {
      res.writeHead(answer.statusCode!, answer.headers);
      res.flushHeaders();
      answer.pipe(res);
    });
    far.on('error', () => res.destroy());
    if (req.url!.includes('/events')) streams.add(res);
    res.on('close', () => (streams.delete(res), far.destroy()));
    req.pipe(far);
  });
  await new Promise<void>((done) => line.listen(0, '127.0.0.1', done));
  // Not `cli`: it blocks this process, and the line with it.
  const offer = cli(laptop, 'link', '--offer');
  await promisify(execFile)(binary, ['inbox', 'link', offer, '--address', `http://127.0.0.1:${(line.address() as { port: number }).port}`, '--back', base(studio)], { env: studio.env, cwd: studio.root, timeout: 60_000 });
  await expect.poll(() => stateOf(studio, laptop), { timeout: 30_000 }).toBe('online');
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  drop();
  line?.closeAllConnections();
  line?.close();
  await stopComputers();
});

test('pictures that failed while their linked computer was away are shown once it is back: in the thread and on its Artifacts', async ({ browser }) => {
  test.setTimeout(120_000);
  const project = scratchProject(join(laptop.root, 'code'), 'harbor');
  const page = await browser.newPage({ viewport: { width: 1900, height: 1000 } });
  await page.setContent('<body style="background:#29415f">');
  await page.screenshot({ path: join(project, 'chart.png') });
  const sent = (await claude.send({ project_path: project, subject: 'A chart', body: 'One picture.', attachments: ['chart.png'] })) as unknown as { thread_id: string };
  const width = (at: string) => page.locator(at).first().evaluate((img: HTMLImageElement) => img.naturalWidth).catch(() => 0);
  for (const [hash, picture] of [[`#thread=${sent.thread_id}`, '.ib-gal-frame img'], [`#thread=${sent.thread_id}&artifacts`, '[data-face="image"] img, .ib-art-mini img']] as const) {
    let broken = 0;
    // Its connection breaks as the picture is asked for, whatever is held here.
    await page.route(/\/attachments\/[^/]+\/image/, async (route) => {
      if (!away) {
        away = true;
        drop();
      }
      broken += 1;
      await route.fulfill({ status: 503, json: { code: 'machine_offline', message: 'Laptop cannot be reached now.' } });
    });
    await page.goto('about:blank');
    await page.goto(`${studio.url.split('#')[0]}${hash}`);
    await expect.poll(() => broken, { message: hash, timeout: 20_000 }).toBeGreaterThan(0);
    await expect(page.locator(picture), hash).toHaveCount(0);
    await expect.poll(() => stateOf(studio, laptop), { timeout: 30_000 }).toBe('offline');
    await page.waitForTimeout(500);
    await page.unroute(/\/attachments\/[^/]+\/image/);
    away = false;
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
    await expect.poll(() => width(picture), { message: hash, timeout: 10_000 }).toBeGreaterThan(0);
  }
  await page.close();
});

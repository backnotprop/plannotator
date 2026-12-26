/**
 * A linked computer that is slow but alive, its event stream dropped again and again: what loads from it still loads.
 * What regresses: a read of it is ended because its line is marked offline, and a picture stays "could not be shown".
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
let wait = 0;
const streams = new Set<ServerResponse>();
const drop = () => {
  for (const one of streams) one.destroy();
};

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
  const to = new URL(laptop.url);
  line = createServer((req, res) => {
    const far = request({ host: to.hostname, port: to.port, path: req.url, method: req.method, headers: { ...req.headers, host: to.host } }, (answer) => {
      setTimeout(() => {
        res.writeHead(answer.statusCode!, answer.headers);
        res.flushHeaders();
        answer.pipe(res);
      }, wait);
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

test('a slow linked computer whose event stream drops: its pictures, files and thread still load', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const slow of [1_200, 2_300, 4_000]) {
    const project = scratchProject(join(laptop.root, 'code'), 'harbor');
    const page = await browser.newPage({ viewport: { width: 1900, height: 1000 } });
    for (const [name, color] of [['one', '#29415f'], ['two', '#5b8bd0']] as const) {
      await page.setContent(`<body style="background:${color}">`);
      await page.screenshot({ path: join(project, `${name}-${slow}.png`) });
    }
    const sent = (await claude.send({ project_path: project, subject: `Slow ${slow}`, body: 'Two pictures.', attachments: [`one-${slow}.png`, `two-${slow}.png`] })) as unknown as { thread_id: string };
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
    wait = slow;
    const refused: string[] = [];
    page.on('response', (answer) => answer.status() >= 500 && /\/(attachments(\/[^/]+\/(image|video|content))?|sessions)$/.test(new URL(answer.url()).pathname) && refused.push(new URL(answer.url()).pathname));
    page.on('request', (asked) => {
      if (/\/m\/[^/]+\/(threads|attachments)\//.test(asked.url())) setTimeout(drop, 300);
    });
    await page.goto(`${studio.url.split('#')[0]}#thread=${sent.thread_id}`);
    const pictures = page.locator('.ib-gal-frame img');
    await expect(pictures, `${slow} ms`).toHaveCount(2, { timeout: 40_000 });
    for (const picture of await pictures.all()) await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth), { message: `${slow} ms`, timeout: 40_000 }).toBeGreaterThan(0);
    await expect(page.getByText('This image could not be shown')).toHaveCount(0);
    expect(refused, `${slow} ms`).toEqual([]);
    wait = 0;
    await page.close();
  }
});

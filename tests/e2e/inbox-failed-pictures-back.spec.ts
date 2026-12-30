/**
 * A picture or a film of a linked computer that failed while that computer was away. What regresses: it stays failed
 * after the computer is back, until the thread is opened again; a film starts over or by itself; words lost.
 */
import { expect, test, type Browser } from './inbox-test';
import { execFile } from 'node:child_process';
import { request, createServer, type Server, type ServerResponse } from 'node:http';
import { copyFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, cli, computer, press, stateOf, stopComputers, type Computer } from './linked-computers';

let laptop: Computer;
let studio: Computer;
let claude: SimAgent;
let line: Server;
let away = false;
/** Bytes a second a film arrives at. */
let filmRate = 0;
const open = new Set<ServerResponse>();
const streams = new Set<ServerResponse>();
const drop = () => {
  for (const one of streams) one.destroy();
};

const withReview = ({ dataDir }: { dataDir: string }) => {
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, 'utf8')) as object), experimental: { coordinator: true } }));
};

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' }, withReview);
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' }, withReview);
  const to = new URL(laptop.url);
  line = createServer((req, res) => {
    if (away) return void res.destroy();
    const far = request({ host: to.hostname, port: to.port, path: req.url, method: req.method, headers: { ...req.headers, host: to.host } }, (answer) => {
      res.writeHead(answer.statusCode!, answer.headers);
      res.flushHeaders();
      if (!filmRate || !/^video\//.test(String(answer.headers['content-type']))) return void answer.pipe(res);
      open.add(res);
      void (async () => {
        for await (const chunk of answer as AsyncIterable<Buffer>) {
          for (let i = 0; i < chunk.length && !res.destroyed; i += filmRate / 10) {
            res.write(chunk.subarray(i, i + filmRate / 10));
            await new Promise((done) => setTimeout(done, 100));
          }
        }
        res.end();
      })().catch(() => res.destroy());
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

const say = async (session: string, project: string, subject: string, body: string, attachments?: string[]): Promise<string> => {
  const res = await fetch(`${base(laptop)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: 'claude-code', agent_session: session, agent_name: 'Claude Code', subject, body, ...(attachments ? { attachments } : {}) } } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
};

/** `clip.webm`, eight seconds of noise. */
const record = async (browser: Browser, project: string): Promise<void> => {
  const recording = await browser.newContext({ viewport: { width: 640, height: 360 }, recordVideo: { dir: join(project, 'rec'), size: { width: 640, height: 360 } } });
  const scene = await recording.newPage();
  await scene.setContent('<body style="margin:0"><canvas width="640" height="360"></canvas><script>const c=document.querySelector("canvas").getContext("2d");setInterval(()=>{for(let i=0;i<300;i++){c.fillStyle="hsl("+Math.random()*360+",60%,50%)";c.fillRect(Math.random()*640,Math.random()*360,40,40)}},60)</script>');
  await scene.waitForTimeout(8_000);
  const made = scene.video()!;
  await recording.close();
  copyFileSync(await made.path(), join(project, 'clip.webm'));
};

for (const place of ['viewer', 'side pane', 'Review'] as const) {
  test(`a film that failed as its linked computer went away is back at its moment, paused, once it is back: ${place}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const project = scratchProject(join(laptop.root, 'code'), 'harbor');
    await record(browser, project);
    // Never all here by the time the line breaks, however long the comment takes to write.
    filmRate = Math.ceil(statSync(join(project, 'clip.webm')).size / (place === 'viewer' && test.info().project.name === 'chromium' ? 40 : 10) / 10) * 10;

    const sent = (await claude.send({ project_path: project, subject: `A film, ${place}`, body: 'Look.\n\n![Clip](clip.webm)', attachments: ['clip.webm'] })) as unknown as { thread_id: string };
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
    const page = await browser.newPage({ viewport: { width: 1900, height: 1000 } });
    if (place === 'Review') {
      const root = await say('ses-review', project, 'Coordinator', 'The clip is new.');
      await press(laptop, '/api/inbox/coordinators', { thread_id: root, name: 'Coordinator' });
      await page.screenshot({ path: join(project, 'before.png') });
      copyFileSync(join(project, 'clip.webm'), join(project, 'after.webm'));
      const worker = await say('ses-review-clip', project, 'The clip', 'Moved.', ['before.png', 'after.webm']);
      cli(laptop, 'coordinator', 'adopt', worker, '--session', 'ses-review');
      cli(laptop, 'coordinator', 'review', 'add', worker, '--why', 'The clip changed.', '--session', 'ses-review');
      sent.thread_id = root;
    }
    await page.goto(`${studio.url.split('#')[0]}#thread=${sent.thread_id}`);
    if (place === 'Review') await page.locator('[data-co-chat] .ib-review-icon').click({ timeout: 40_000 });
    const inline = page.locator('video[data-inline-media]');
    if (place !== 'Review') await expect.poll(() => inline.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 40_000 }).toBeGreaterThan(0);
    const film = place === 'viewer' ? page.locator('[data-film-stage] video') : place === 'Review' ? page.locator('.ib-look-media video') : page.locator('[data-attachment-pane] video[data-video-player]');
    if (place === 'viewer') await page.locator('[data-ib-media-open] button').first().click();
    if (place === 'side pane') {
      const id = (await (await fetch(`${base(studio)}/api/inbox/m/${laptop.id}/threads/${sent.thread_id}/attachments`)).json() as { attachments: { id: string }[] }).attachments[0]!.id;
      await page.goto(`${studio.url.split('#')[0]}#thread=${sent.thread_id}&artifacts&file=${id}&view=side`);
    }
    await film.evaluate((v: HTMLVideoElement) => { v.muted = true; void v.play(); });
    const at = () => film.evaluate((v: HTMLVideoElement) => v.currentTime);
    await expect.poll(at, { timeout: 40_000 }).toBeGreaterThan(1.5);
    const words = page.locator('[data-comment-popover] textarea');
    if (place === 'viewer') {
      await film.evaluate((v: HTMLVideoElement) => v.pause());
      await page.locator('[data-image-lightbox]').getByRole('button', { name: 'Comment', exact: true }).click();
      const box = (await page.locator('[data-image-lightbox] [data-video-film]').boundingBox())!;
      await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
      await words.fill('Half a thought');
    }
    const moment = await at();
    away = true;
    for (const one of open) one.destroy();
    open.clear();
    drop();
    // Scrubbed to a part that is not here yet. WebKit may come back at the moment before that.
    if (place === 'viewer') await film.evaluate((v: HTMLVideoElement) => void (v.currentTime = 6));
    const failed = page.locator('[data-video-unplayable]');
    // Review's player says nothing of its own.
    const broken = () => film.evaluate((v: HTMLVideoElement) => v.error !== null);
    if (place === 'Review') await expect.poll(broken, { timeout: 60_000 }).toBe(true);
    else await expect(failed.first(), place).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('offline');
    away = false;
    filmRate = 0;
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
    if (place === 'Review') await expect.poll(broken, { timeout: 15_000 }).toBe(false);
    else await expect(failed, place).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => (v.seeking ? 0 : v.readyState)), { timeout: 20_000 }).toBeGreaterThan(1);
    const now = await film.evaluate((v: HTMLVideoElement) => ({ at: v.currentTime, paused: v.paused }));
    console.log('FILM', test.info().project.name, place, JSON.stringify({ moment, ...now }));
    expect(now.at).toBeGreaterThanOrEqual(moment - 0.6);
    expect(now.paused).toBe(true);
    if (place === 'viewer') await expect(words).toHaveValue('Half a thought');
    await page.close();
  });
}

test('a film that fails before it has loaded is back at the moment of the comment kept on it', async ({ browser }) => {
  test.setTimeout(180_000);
  const project = scratchProject(join(laptop.root, 'code'), 'harbor');
  await record(browser, project);
  filmRate = 0;
  const sent = (await claude.send({ project_path: project, subject: 'A film, a comment kept', body: 'Look.', attachments: ['clip.webm'] })) as unknown as { thread_id: string; attachments: { id: string }[] };
  await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
  const page = await browser.newPage({ viewport: { width: 1900, height: 1000 } });
  await page.route((url) => /\/m\/ibx_\w+\/attachments\/[^/]+\/video$/.test(url.pathname), (route) => (away ? route.abort() : route.continue()));
  const closed = `#thread=${sent.thread_id}`;
  const opened = `${closed}&artifacts&file=${sent.attachments[0]!.id}&view=side`;
  const go = (hash: string) => page.evaluate((to) => void (location.hash = to), hash);
  await page.goto(`${studio.url.split('#')[0]}${opened}`);
  const pane = page.locator('[data-attachment-pane]');
  const film = pane.locator('video[data-video-player]');
  const words = pane.locator('textarea').first();
  await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 40_000 }).toBeGreaterThan(1);
  await film.evaluate((v: HTMLVideoElement) => void (v.currentTime = 6));
  await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false);
  await words.fill('Half a thought');
  await go(closed);
  await expect(pane).toHaveCount(0);
  away = true;
  drop();
  await go(opened);
  await expect(pane.locator('[data-video-unplayable]')).toBeVisible({ timeout: 30_000 });
  await expect(words).toHaveValue('Half a thought');
  await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('offline');
  away = false;
  await expect(pane.locator('[data-video-unplayable]')).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(() => film.evaluate((v: HTMLVideoElement) => (v.seeking || v.readyState < 2 ? -1 : v.currentTime)), { timeout: 20_000 }).toBeGreaterThan(5.4);
  await expect(words).toHaveValue('Half a thought');
  await page.close();
});

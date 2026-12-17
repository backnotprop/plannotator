/**
 * The explanation above a decision card never moves the choices, on a slow line, proved in Chromium against the
 * compiled binary.
 *
 * What regresses if this fails: the choices jump after they appear (a picture, a diagram or a page of the message
 * arrives late), and a finger on its way to one lands on another.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-decide-prose.spec.ts`.
 */

import { expect, test, type Browser } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { png } from './test-png';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const card = [':::question', 'Keep the small menu?', '', '- [ ] Keep it', '- [ ] Go back', ':::'].join('\n');
const BODIES = {
  picture: `Today the menu looks like this.\n\n![Small](shots/small.png)\n\n${card}`,
  drawn: `How an upload travels now.\n\n![Today](shots/today.png)\n\n\`\`\`mermaid\nflowchart LR\n  A[Upload] --> B[Index] --> C[Search]\n\`\`\`\n\n| Step | Time |\n|---|---|\n| Upload | 2 s |\n| Index | 5 s |\n\n\`\`\`svg\n<svg xmlns="http://www.w3.org/2000/svg" width="400" height="90"><rect width="400" height="90" fill="#888"/></svg>\n\`\`\`\n\n${card}`,
  page: `The page as it stands.\n\n\`\`\`html\n<body style="margin:0;background:#eee;font:16px sans-serif"><h1 style="padding:20px">Checkout</h1>${'<p style="padding:0 20px">One line of the page.</p>'.repeat(14)}</body>\n\`\`\`\n\n${card}`,
  film: `What the upload looks like now.\n\n![A clip](shots/clip.webm)\n\n${card}`,
  sound: `What the alert sounds like now.\n\n![A tone](shots/tone.wav)\n\n${card}`,
  broken: `What the upload looks like now.\n\n![A broken clip](shots/broken.webm)\n\n${card}`,
  tall: `The steps in order.\n\n\`\`\`mermaid\nflowchart TD\n  A[Upload] --> B[Scan] --> C[Index] --> D[Rank] --> E[Search] --> F[Show] --> G[Log]\n\`\`\`\n\n${card}`,
};

/** A second of silence. */
function silence(): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + 16000, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(16000, 40);
  return Buffer.concat([header, Buffer.alloc(16000)]);
}

/** A short real film, recorded from a canvas. */
async function recordClip(browser: Browser): Promise<Buffer> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    document.body.append(canvas);
    const ctx = canvas.getContext('2d')!;
    const recorder = new MediaRecorder(canvas.captureStream(15), { mimeType: 'video/webm;codecs=vp8' });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((done) => (recorder.onstop = done));
    let frame = 0;
    const draw = () => {
      ctx.fillStyle = `hsl(${(frame++ * 24) % 360} 70% 50%)`;
      ctx.fillRect(0, 0, 640, 360);
    };
    draw();
    recorder.start(100);
    const timer = setInterval(draw, 66);
    await new Promise((done) => setTimeout(done, 1000));
    clearInterval(timer);
    recorder.stop();
    await stopped;
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  await context.close();
  return Buffer.from(bytes);
}

let url: string;
let claude: SimAgent;
const threads = {} as Record<keyof typeof BODIES, string>;

test.describe.configure({ mode: 'default' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-decide-prose-e2e-');
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'shop');
  mkdirSync(join(project, 'shots'), { recursive: true });
  writeFileSync(join(project, 'shots', 'small.png'), png(420, 160, [37, 99, 235]));
  writeFileSync(join(project, 'shots', 'today.png'), png(900, 420, [22, 163, 74]));
  writeFileSync(join(project, 'shots', 'clip.webm'), await recordClip(browser));
  writeFileSync(join(project, 'shots', 'broken.webm'), 'not a film');
  writeFileSync(join(project, 'shots', 'tone.wav'), silence());
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  for (const [name, body] of Object.entries(BODIES)) {
    const sent = await claude.send({ project_path: project, subject: `Card ${name}`, thread: `prose-${name}`, body });
    threads[name as keyof typeof BODIES] = sent.thread_id as string;
  }
});

test.afterAll(async () => {
  try {
    await claude?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

for (const [width, height] of [[1900, 1000], [390, 844]] as const) {
  for (const name of Object.keys(BODIES) as (keyof typeof BODIES)[]) {
    test(`the choices stay where they first appear: ${name}, ${width} wide`, async ({ browser }: { browser: Browser }) => {
      const context = await browser.newContext({ viewport: { width, height } });
      // Every place the first choice is drawn at, frame by frame, from the frame it appears. Layout positions, so the
      // card's own entrance does not count.
      await context.addInitScript(() => {
        const tops: number[] = [];
        (window as unknown as { __tops: number[] }).__tops = tops;
        const frame = () => {
          let el = document.querySelector<HTMLElement>('dialog.ib-dm [data-decision-card] [data-question-option]');
          if (el) {
            let top = 0;
            for (; el; el = el.offsetParent as HTMLElement | null) top += el.offsetTop;
            if (tops.at(-1) !== top) tops.push(top);
          }
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      const page = await context.newPage();
      // A slow line: everything waits, and the message's pictures wait longer.
      await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname;
        await new Promise((r) => setTimeout(r, path.includes('/attachments/') ? 2000 : 250));
        await route.continue().catch(() => {});
      });
      await page.goto(`${url.replace(/#.*$/, '')}#thread=${threads[name]}`);
      await page.locator('section.ib-pane [data-open-questions]').click();
      await page.locator('[data-thread-decide]').click();
      await expect(page.locator('dialog.ib-dm [data-decision-card] [data-question-option]').first()).toBeVisible();
      await page.waitForTimeout(5000);
      const tops = await page.evaluate(() => (window as unknown as { __tops: number[] }).__tops);
      expect(Math.max(...tops) - Math.min(...tops), `drawn at ${tops.join(', ')}`).toBeLessThanOrEqual(1);
      // A tall diagram shows its top at its own size, and all of it once asked.
      if (name === 'tall') {
        const box = page.locator('dialog.ib-dm .ib-dm-draw');
        const drawing = await box.locator('[data-diagram-inline]').boundingBox();
        expect(drawing!.height).toBeGreaterThan(400);
        await page.screenshot({ path: join(repo, '.local/card-shots', `tall-closed-${width}.png`) });
        await page.locator('dialog.ib-dm [data-decision-prose]').getByRole('button', { name: 'Show all' }).click({ timeout: 10_000 });
        await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(400);
      }
      // The "Open" that arrives under a film or sound once the Inbox keeps the file.
      if (name === 'film' || name === 'sound') await expect(page.locator('dialog.ib-dm [data-ib-media-open]')).toBeAttached();
      if (name === 'film') await expect.poll(() => page.locator('dialog.ib-dm video').evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(640);
      await page.screenshot({ path: join(repo, '.local/card-shots', `${name}-${width}.png`) });
      await context.close();
    });
  }
}

/**
 * A video in a pull request's Artifacts opens in the media viewer. What regresses: a comment made there before spots
 * existed lost, moved or reworded; a new one's spot lost by a reload; copy, cut, paste and select all dead in the
 * viewer's comment box inside VS Code, whose panel does them from its own listener on the window; one undo there taking
 * back a paste and the cut before it.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEY_BRIDGE_SOURCE } from '../../apps/vscode-extension/src/cookie-proxy';
import { reviewOf } from './review-scratch-session';
import { FIRST_RUN } from './review-live-world';

test.setTimeout(180_000);

const PR = 'https://github.com/acme/payments/pull/42';
const CLIP = 'https://github.com/acme/payments/raw/main/docs/checkout-retry.webm';

const FILM = `<body style="margin:0;background:#101418;font:15px system-ui;color:#e8ecf1">
<div style="display:flex;height:100vh"><nav style="width:210px;background:#161b21;padding:26px 22px;line-height:2.5;color:#8b96a5"><b style="color:#fff;font-size:17px">Payments</b><br>Overview<br><span style="color:#fff">Checkout</span><br>Refunds<br>Settings</nav>
<main style="flex:1;padding:44px 56px"><h1 style="margin:0 0 6px;font-size:26px">Order 2041</h1><p style="color:#8b96a5;margin:0 0 30px">3 items, ships Friday</p>
<div style="width:520px;background:#1a2028;border-radius:14px;padding:26px"><div style="display:flex;justify-content:space-between"><span>Total</span><b>$184.00</b></div>
<div style="height:8px;background:#28313c;border-radius:4px;margin:26px 0"><i id="bar" style="display:block;height:8px;width:4%;background:#5b9dff;border-radius:4px"></i></div>
<button id="pay" style="width:100%;height:46px;border:0;border-radius:10px;background:#5b9dff;color:#08111f;font:600 15px system-ui">Pay now</button><p id="say" style="color:#8b96a5;margin:18px 0 0">Card ending 4242</p></div></main></div></body>`;

async function film(browser: Browser): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'review-film-'));
  try {
    const size = { width: 1280, height: 720 };
    const context = await browser.newContext({ viewport: size, recordVideo: { dir, size } });
    const page = await context.newPage();
    await page.setContent(FILM);
    for (const [bar, pay, say] of [['12%', 'Paying…', 'Contacting the bank'], ['48%', 'Paying…', 'Contacting the bank'], ['48%', 'Try again', 'The bank did not answer'], ['82%', 'Trying again…', 'Contacting the bank'], ['100%', 'Paid', 'Receipt sent']] as const) {
      await page.evaluate(([b, p, s]) => {
        document.getElementById('bar')!.style.width = b!;
        document.getElementById('pay')!.textContent = p!;
        document.getElementById('say')!.textContent = s!;
      }, [bar, pay, say]);
      await page.waitForTimeout(1000);
    }
    const video = page.video()!;
    await context.close();
    return readFileSync(await video.path());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const viewer = (page: Page) => page.locator('[data-image-lightbox]');

test('a comment from before spots keeps its moment and words beside a new one on a spot, over a reload', async ({ browser }) => {
  const bytes = await film(browser);
  const session = await reviewOf('review-film-', { 'src/retry.ts': 'export const wait = 1;\n' }, { 'src/retry.ts': 'export const wait = 2;\n' });
  const shots = process.env.REVIEW_FILM_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1900, height: 1060 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    await context.addCookies(Object.entries({ ...FIRST_RUN, 'plannotator-theme': 'dark' }).map(([name, value]) => ({ name, value, url: session.url })));
    await context.route('**/api/diff', async (route) => {
      const real = await route.fetch();
      await route.fulfill({ response: real, json: { ...(await real.json()), prMetadata: { platform: 'github', host: 'github.com', owner: 'acme', repo: 'payments', number: 42, title: 'Retry a payment once', author: 'tomas', baseBranch: 'main', headBranch: 'fix/retry', baseSha: 'a', headSha: 'b', url: PR } } });
    });
    await context.route('**/api/pr-context/stream', (route) => route.fulfill({ status: 404, body: '' }));
    await context.route('**/api/pr-context', (route) =>
      route.fulfill({ json: { body: `The retry, filmed:\n\n[checkout-retry.webm](${CLIP})`, state: 'OPEN', isDraft: false, labels: [], reviewDecision: '', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', comments: [], checks: [], linkedIssues: [], reviews: [], reviewThreads: [] } }));
    await context.route('**/api/pr-artifact-content?**', (route) => {
      const asked = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? '');
      const from = asked ? Number(asked[1]) : 0;
      const to = asked?.[2] ? Math.min(Number(asked[2]), bytes.length - 1) : bytes.length - 1;
      return route.fulfill({
        status: asked ? 206 : 200,
        headers: { 'content-type': 'video/webm', 'accept-ranges': 'bytes', ...(asked ? { 'content-range': `bytes ${from}-${to}/${bytes.length}` } : {}) },
        body: bytes.subarray(from, to + 1),
      });
    });
    const page = await context.newPage();
    // As the VS Code panel installs it, first on the page; the editor's side answers a paste.
    await page.addInitScript(`window.asked = []; (${KEY_BRIDGE_SOURCE})(window, document, (message) => {
      window.asked.push(message);
      if (message.type === 'plannotator-clipboard-read') window.postMessage({ type: 'plannotator-clipboard-data', id: message.id, text: 'From VS Code.' }, '*');
    });`);
    const asked = () => page.evaluate(() => (window as unknown as { asked: { type: string; text?: string; event?: { key: string } }[] }).asked.splice(0));
    const shoot = async (name: string) => {
      if (!shots) return;
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(shots, `${name}.png`) });
    };
    const openArtifacts = () => page.getByRole('navigation', { name: 'Review views' }).getByRole('button', { name: /Artifacts/ }).click({ timeout: 30_000 });
    await page.goto(session.url);
    await openArtifacts();
    const row = page.locator('[data-artifact-row]');
    const artifactId = (await row.getAttribute('data-artifact-row'))!;

    const old = {
      id: 'before-spots', blockId: '', startOffset: 0, endOffset: 0, type: 'GLOBAL_COMMENT', text: 'The bar stops here.', originalText: '', createdA: Date.now() - 7_200_000, prUrl: PR,
      artifact: { artifactId, artifactName: 'checkout-retry.webm', artifactUrl: CLIP, artifactKind: 'video', sourceUrl: PR, anchor: { kind: 'video', timestamp: 3.4 } },
    };
    const kept = await context.request.post(new URL('/api/draft', session.url).href, { data: { codeAnnotations: [], descriptionAnnotations: [old], commentAnnotations: [], draftGeneration: 1, ts: Date.now() } });
    expect(kept.ok()).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Restore', exact: true }).click({ timeout: 30_000 });
    await openArtifacts();
    await row.click();

    const video = viewer(page).locator('video').first();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(1);
    const still = () => expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking)).toBe(true);
    const seek = async (to: number) => {
      await video.evaluate((v: HTMLVideoElement, t) => void (v.currentTime = t), to);
      await still();
    };
    await seek(0.6);
    await shoot('1-open');
    await seek(1.2);
    await viewer(page).getByRole('button', { name: 'Comment', exact: true }).click();
    const box = (await viewer(page).locator('[data-video-film]').boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.4);
    const words = page.locator('[data-comment-popover] textarea');
    await words.fill('Say how long the wait is.');
    await asked();
    await words.press('ControlOrMeta+a');
    await words.press('ControlOrMeta+c');
    expect(await asked()).toContainEqual({ type: 'plannotator-clipboard-write', text: 'Say how long the wait is.' });
    await words.press('ControlOrMeta+x');
    await expect(words).toHaveValue('');
    expect(await asked()).toContainEqual({ type: 'plannotator-clipboard-write', text: 'Say how long the wait is.' });
    await words.press('ControlOrMeta+v');
    await expect(words).toHaveValue('From VS Code.');
    await words.press('ControlOrMeta+z');
    await expect(words, 'one undo takes the paste back, not the cut').toHaveValue('');
    await words.press('ControlOrMeta+z');
    await expect(words).toHaveValue('Say how long the wait is.');
    await words.press('ControlOrMeta+b');
    await page.waitForTimeout(100);
    expect((await asked()).flatMap((message) => message.event?.key ?? []).filter((key) => key === 'b'), 'no other key reaches the page behind').toEqual([]);
    await words.fill('Say how long the wait is.');
    await shoot('2-comment');
    await words.press('ControlOrMeta+Enter');
    await expect(words).toHaveCount(0);

    const draft = async () => ((await (await context.request.get(new URL('/api/draft', session.url).href)).json()) as { descriptionAnnotations?: { id: string; text: string; artifact: { anchor: Record<string, unknown> } }[] }).descriptionAnnotations ?? [];
    await expect.poll(async () => (await draft()).length, { timeout: 15_000 }).toBe(2);
    const [first, second] = await draft();
    expect(first).toEqual(old);
    expect(second!.artifact.anchor).toMatchObject({ kind: 'video', mark: { shape: 'pin' } });
    expect(second!.artifact.anchor.timestamp).toBeCloseTo(1.2, 1);

    await page.reload();
    await page.getByRole('button', { name: 'Restore', exact: true }).click({ timeout: 30_000 });
    await openArtifacts();
    const card = page.getByText('The bar stops here.').first();
    if (!(await card.isVisible())) await page.keyboard.press('ControlOrMeta+.');
    await card.click();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 30_000 }).toBeCloseTo(3.4, 1);
    await still();
    const cards = viewer(page).locator('[data-region-drawer]');
    await expect(cards).toContainText('The bar stops here.');
    await expect(cards).toContainText('Say how long the wait is.');
    await shoot('3-comments');
    await page.keyboard.press('Escape');
    if (await viewer(page).count()) await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);
    await shoot('4-panel');
    await context.close();
  } finally {
    await session.close();
  }
});

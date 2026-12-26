/**
 * A file the agent asks the person to approve (send_message's `approval`), in a real browser against the compiled
 * binary: the tile reads "Needs your approval" and the thread waits under Waiting on you; the file opened beside the
 * thread has Approve in its header before ×; Approve sends the person's reply, which the agent reads; the header and
 * the tile then read Approved; a newer version sent the same way waits again, its send result names the earlier
 * approval, and the old tile reads "Approved an earlier version".
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const SPEC = '# Billing retry spec\n\nHow harbor retries a failed card charge, and when it stops.\n\n- Four tries over 14 days, then the subscription pauses.\n';

let root: string;
let context: BrowserContext;
let page: Page;
let claude: SimAgent;
let harbor: string;
let first: { message_id: string; thread_id: string; attachments: { id: string; name: string }[] };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  root = inboxScratch('plannotator-inbox-approval-e2e-');
  const trap = join(root, 'bin');
  mkdirSync(trap);
  writeFileSync(join(trap, 'tailscale'), "#!/bin/sh\necho 'inbox-attachment-approval.spec: tailscale must not run' >&2\nexit 97\n");
  chmodSync(join(trap, 'tailscale'), 0o755);
  const env = { PATH: `${trap}:${process.env.PATH ?? ''}`, HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  harbor = scratchProject(join(root, 'src'), 'harbor');
  writeFileSync(join(harbor, 'billing-retry-spec.md'), SPEC);
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  first = (await claude.send({ project_path: harbor, subject: 'Billing retry spec', body: "The billing retry spec is ready. I'll build the retry worker from it once you approve it.", approval: 'billing-retry-spec.md' })) as typeof first;
  await page.goto(started.stdout.trim());
});

test.afterAll(async () => {
  try {
    await claude?.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

const row = () => page.locator(`.ib-lbody [data-thread-id="${first.thread_id}"]`);
const tile = (id: string) => page.locator(`.ib-tiles [data-attachment-id="${id}"]`).first();
const head = () => page.locator('.ib-vhead');

test('the gated file waits like an open question; Approve in its header goes to the agent as the reply', async () => {
  await expect(row().locator('[data-open-count="1"]')).toContainText('1 file to approve');
  await expect(row()).toHaveAttribute('data-section', 'waiting');
  await row().click();
  const id = first.attachments[0]!.id;
  await expect(tile(id).locator('[data-approval="waiting"]')).toHaveText('Needs your approval');
  await tile(id).click();
  const primary = head().locator('[data-approval-decision] [data-decision-primary]');
  await expect(primary).toContainText('Approve');
  await expect(primary).not.toHaveAttribute('title', /.*/);
  // The decision stays visible just before Full screen and ×.
  const order = await head().evaluate((el) => [...el.children].map((child) => (child.matches('[data-approval-decision]') ? 'approve' : child.matches('[data-full-screen-toggle]') ? 'view' : child.querySelector('[aria-label^="Close"]') || child.matches('[aria-label^="Close"]') ? 'close' : '')).filter(Boolean));
  expect(order).toEqual(['approve', 'view', 'close']);
  await primary.click();
  const reply = await claude.nextReply(first.thread_id, 20);
  expect(String(reply.body)).toContain('I approved billing-retry-spec.md.');
  await expect(head().locator('[data-approval-done]')).toHaveText('Approved');
  await expect(tile(id).locator('[data-approval="approved"]')).toHaveText('Approved');
  // The file beside the thread takes the list's place: close it, so the row is drawn and its count can be read.
  await head().getByRole('button', { name: 'Close billing-retry-spec.md' }).click();
  await expect(row()).toBeVisible();
  await expect(row().locator('[data-open-count]')).toHaveCount(0);
});

test('a newer version waits again: its send names the earlier approval and the old tile reads Approved an earlier version', async () => {
  writeFileSync(join(harbor, 'billing-retry-spec.md'), `${SPEC}- Hard declines are never retried.\n`);
  const result = await claude.sendRead({ project_path: harbor, reply_to: first.message_id, body: 'I added the hard-decline rule.', approval: 'billing-retry-spec.md' });
  expect(result.text).toContain('The person approved an earlier version of billing-retry-spec.md; this one waits for their yes.');
  await expect(tile(first.attachments[0]!.id).locator('[data-approval]')).toHaveText('Approved an earlier version');
  const newer = (result.structured.attachments as { id: string }[])[0]!.id;
  await expect(tile(newer).locator('[data-approval="waiting"]')).toHaveText('Needs your approval');
  await expect(row().locator('[data-open-count="1"]')).toContainText('1 file to approve');
});

test('another thread sends the approved file changed: the open tile stops reading Approved', async () => {
  const newer = page.locator('.ib-tiles [data-approval="waiting"]');
  await newer.click();
  await head().locator('[data-approval-decision] [data-decision-primary]').click();
  await expect(head().locator('[data-approval-done]')).toHaveText('Approved');
  await head().getByRole('button', { name: 'Close billing-retry-spec.md' }).click();
  await expect(page.locator('.ib-tiles [data-approval="approved"]')).toHaveCount(1);
  writeFileSync(join(harbor, 'billing-retry-spec.md'), `${SPEC}- Retries stop on Sundays.\n`);
  await claude.send({ project_path: harbor, subject: 'Sunday retries', body: 'The spec now has the Sunday rule.', attachments: ['billing-retry-spec.md'] });
  await expect(page.locator('.ib-tiles [data-approval="approved"]')).toHaveCount(0);
  await expect(page.locator('.ib-tiles [data-approval="approved_earlier"]')).toHaveCount(2);
});

for (const phone of [false, true]) {
  test(`${phone ? 'a phone' : 'a computer'}: newer versions arrive while a picture is open: the viewer says so each time with no press, and opens them as the same screen`, async ({ browser }) => {
    const paint = async (color: string) => {
      const drawn = await browser.newPage({ viewport: { width: 800, height: 600 } });
      await drawn.setContent(`<body style="margin:0;background:${color}">`);
      await drawn.screenshot({ path: join(harbor, 'final.png') });
      await drawn.close();
    };
    await paint('#a33');
    const asked = (await claude.send({ project_path: harbor, subject: `Picture ${phone}`, thread: `picture-${phone}`, body: 'The final page.', approval: 'final.png' })) as typeof first;
    const own = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
    const at = await own.newPage();
    await at.goto(`${page.url().split('#')[0]}#thread=${asked.thread_id}`);
    await at.locator('section.ib-pane').getByText('final.png').last().click();
    const viewer = at.locator('[data-image-lightbox]');
    const verdict = viewer.getByRole('button', { name: /^Approve/ }).first();
    await expect(verdict).toBeVisible();
    if (!phone) {
      await viewer.getByRole('button', { name: 'Comment', exact: true }).click();
      await viewer.locator('[data-lightbox-image]').click();
      await at.locator('[data-comment-popover] textarea').fill('Half a thought');
    }
    // The one opened from the line is told of the next one too.
    for (const color of ['#3a3', '#33a']) {
      await paint(color);
      await claude.send({ project_path: harbor, reply_to: asked.message_id, body: `The final page in ${color}.`, approval: 'final.png' });
      await expect(viewer.getByRole('alert'), color).toContainText('A newer version arrived.');
      await expect(verdict).toHaveCount(0);
      await viewer.getByRole('button', { name: 'Open it' }).click();
      await expect(verdict).toBeVisible();
    }
    if (phone) {
      await at.goBack();
      await expect(viewer).toHaveCount(0);
      expect(await at.evaluate(() => (history.state as { ibPicture?: true } | null)?.ibPicture)).toBeUndefined();
    }
    await own.close();
  });
}

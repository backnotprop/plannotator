/**
 * "Sent from the page" (experimental `views`, #4904), proved in a real browser against the compiled binary: an
 * agent's html block with a button and a form, real clicks, and what reached the thread and the agent.
 *
 * What regresses if this fails:
 * - a person's real click on `data-pn-action`, or a real submit of `<form data-pn-action>`, no longer reaches the
 *   thread; two clicks on one message are not one row (the agent would wake per click); a password field is sent;
 * - something a script does gets out as the person: a timer's `plannotator.send`, a script's `.click()`, a
 *   `requestSubmit()` with no press, or an action posted on the window;
 * - with the switch off, an html block gets the guard or the page any way to send.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Frame, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const PAGE = [
  '<p id="out">waiting</p>',
  `<button data-pn-action="retry" data-pn-value='{"check":"e2e-webkit"}'>Retry</button>`,
  '<form data-pn-action="ship"><select name="channel"><option>stable</option><option selected>beta</option></select>',
  '<input name="note" value="after lunch"><input type="password" name="pw" value="hunter2"><button>Ship to channel</button></form>',
  '<script>',
  "setTimeout(function () {",
  "  var out = document.getElementById('out');",
  "  var sent = window.plannotator ? plannotator.send('ship', { channel: 'canary' }) : 'none';",
  "  document.querySelector('button').click();",
  "  document.querySelector('form').requestSubmit();",
  "  parent.postMessage({ type: 'plannotator-bridge-action', v: 1, id: 'act_' + '0'.repeat(32), action: 'forged', label: '', gesture: 'click' }, '*');",
  "  out.textContent = 'script tried: ' + sent;",
  '}, 300);',
  '</script>',
].join('\n');

async function startWorld(views: boolean) {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const scratch = inboxScratch('plannotator-inbox-artifact-actions-e2e-');
  const root = realpathSync(scratch);
  const env = {
    // A PATH of its own (no agent CLI on it) and the sandbox mark.
    PATH: '/usr/bin:/bin',
    PLANNOTATOR_TEST_SANDBOX: root,
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    ...(views ? { PLANNOTATOR_EXPERIMENTAL: 'views' } : {}),
  };
  try {
    const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(started.status, started.stderr).toBe(0);
    const url = started.stdout.trim();
    const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
    const sent = await agent.send({ project_path: scratchProject(join(root, 'src'), 'harbor'), subject: 'Release 0.29.3', body: ['Two checks failed. Retry one, or ship:', '', '```html', PAGE, '```'].join('\n') });
    return { url, agent, sent, close: async () => (await agent.close().catch(() => {}), await removeInboxScratch(scratch)) };
  } catch (error) {
    await removeInboxScratch(scratch);
    throw error;
  }
}

async function pageFrame(page: Page, messageId: string): Promise<Frame> {
  const handle = await page.locator(`[data-message-id="${messageId}"] iframe[data-html-embed-frame="inline"]`).first().elementHandle();
  const frame = (await handle!.contentFrame())!;
  await expect(frame.locator('#out')).toHaveText(/^script tried: /);
  return frame;
}

test('real clicks in an agent page reach its thread as one row; nothing a script does gets out', async ({ browser }) => {
  const world = await startWorld(true);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    // The script's tries: no send left the frame (its own send answered false).
    await expect(frame.locator('#out')).toHaveText('script tried: false');

    await frame.getByRole('button', { name: 'Retry' }).click();
    await frame.getByRole('button', { name: 'Ship to channel' }).click();
    // Still the same page: the form sent, it did not reload.
    await expect(frame.locator('#out')).toHaveText('script tried: false');

    // One row, both actions, in the order pressed; nothing the script tried, no password.
    const reply = await world.agent.nextReply(world.sent.thread_id as string);
    await expect.poll(async () => String((await world.agent.nextReply(world.sent.thread_id as string)).body)).toContain('ship "Ship to channel"');
    const body = String((await world.agent.nextReply(world.sent.thread_id as string)).body);
    expect(body).toContain('retry "Retry" {"check":"e2e-webkit"}');
    expect(body).toContain('{"channel":"beta","note":"after lunch"}');
    expect(body).not.toMatch(/canary|forged|hunter2/);
    const thread = (await world.agent.readThread(world.sent.thread_id as string)) as { messages: { author: { kind: string } }[] };
    expect(thread.messages.filter((m) => m.author.kind === 'person')).toHaveLength(1);
    expect(reply.id).toBeTruthy();

    // The person reads what they pressed under the message.
    const row = page.locator(`[data-message-id="${reply.id as string}"]`);
    await expect(row).toContainText('Sent from the page');
    await expect(row).toContainText('Ship to channel · channel: beta, note: after lunch');
  } finally {
    await context.close();
    await world.close();
  }
});

test('with the switch off the page gets no guard and no way to send', async ({ browser }) => {
  const world = await startWorld(false);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    await expect(frame.locator('#out')).toHaveText('script tried: none');
    expect(frame.url()).not.toContain('__pnk');
    const answer = await page.evaluate(async (id) => (await fetch(`/api/inbox/messages/${id}/action`, { method: 'POST', body: '{}' })).status, world.sent.message_id as string);
    expect(answer).toBe(404);
  } finally {
    await context.close();
    await world.close();
  }
});

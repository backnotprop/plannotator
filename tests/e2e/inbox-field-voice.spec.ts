import { test, expect } from './inbox-test';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { inboxScratch, scratchEnv, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { fakeSpeech, micOf } from './fake-speech';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? '.local/plannotator');
const shots = resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? '.local/proof', 'field-voice');

async function machine(name: string) {
  const root = inboxScratch('field-voice-');
  const env = { ...scratchEnv(root), PATH: '/usr/bin:/bin', PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_UPDATE_CHECK: '0' };
  const config = join(env.PLANNOTATOR_DATA_DIR, 'config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), experimental: { decisionMode: true, spaces: true }, inboxVoice: { on: true }, inboxTour: { version: 2, skipped_at: '2026-06-01T00:00:00Z' } }));
  const cli = (...args: string[]) => execFileSync(binary, ['inbox', ...args], { cwd: root, env, encoding: 'utf8' }).trim();
  const url = cli('--background');
  rememberInboxOf(env.PLANNOTATOR_DATA_DIR);
  const agent = await SimAgent.connect({ binary, env, name: 'Pi', host: 'pi', cwd: root });
  return { cli, url, agent, project_path: scratchProject(root, 'rollout') };
}

const ask = ':::question\nWho goes first?\n\n- [ ] Volunteers\n- [ ] Everyone\n:::\n\n:::question-multi\nWhere?\n\n- [ ] Email\n- [ ] Chat\n:::';
for (const phone of [false, true]) {
  test(`${phone ? 'phone' : 'desktop'}: Other and guide dictation stay with the remote owner`, async ({ browser }) => {
    test.setTimeout(120_000);
    const left = await machine('Left'), right = await machine('Right');
    const [viewer, owner] = phone ? [right, left] : [left, right];
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1200, height: 760 }, hasTouch: phone, colorScheme: 'light' });
    try {
      const loopback = (url: string) => url.replace('localhost', '127.0.0.1');
      left.cli('link', right.cli('link', '--offer'), '--address', loopback(right.url), '--back', loopback(left.url));
      const { thread_id } = await owner.agent.send({ project_path: owner.project_path, subject: 'Choose a rollout group', body: ask });
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      const speech = await fakeSpeech(page);
      await page.goto(`${viewer.url}#thread=${thread_id}`);
      const other = page.locator('[data-question-other]');
      const mics = page.locator('[data-field-voice-mic] [data-voice-mic]');
      const selected = page.getByText('Volunteers', { exact: true }).first();
      await expect(other).toHaveCount(2);
      // Use the same real settings door as the window; the field must remain editable without a mic.
      const configure = async (voice: { on: boolean; phones_only?: boolean }) => {
        const url = new URL('/api/inbox/settings', viewer.url);
        const { serverSession } = await (await fetch(url)).json();
        expect((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url.origin }, body: JSON.stringify({ serverSession, voice }) })).ok).toBe(true);
        await page.reload(); await expect(other).toHaveCount(2);
      };
      await configure({ on: false }); await other.first().focus(); await expect(mics).toHaveCount(0); await expect(other.first()).toBeEditable();
      await configure({ on: true, phones_only: true }); await other.first().focus(); await expect(mics).toHaveCount(phone ? 2 : 0);
      await page.route('**/voice/status*', r => r.fulfill({ json: { state: 'missing', plan: null } }));
      await configure({ on: true, phones_only: false }); await other.first().focus(); await expect(mics.first()).toHaveAttribute('aria-disabled', 'true');
      await page.unroute('**/voice/status*');
      await page.route('**/voice/status*', r => r.fulfill({ json: { state: 'ready', plan: 'plus' } }));
      await page.reload(); await expect(other).toHaveCount(2);
      // At rest each field has its mic, inside the field's box (the person, 2026-12-16: one that came with the focus read
      // as missing). Going in neither grows nor moves the field; a press keeps its focus (a phone's keyboard stays up).
      await expect(mics).toHaveCount(2);
      const first = other.first();
      const before = await first.boundingBox();
      await first.focus();
      const mic = micOf(first);
      await expect(mic).not.toHaveAttribute('aria-disabled', 'true');
      const box = (await first.boundingBox())!, at = (await mic.boundingBox())!;
      // Within a rounding (a phone's pane reads 285 then 284.99999).
      expect(Math.abs(box.width - before!.width)).toBeLessThanOrEqual(0.5); expect(Math.abs(box.height - before!.height)).toBeLessThanOrEqual(0.5);
      expect(at.x).toBeGreaterThanOrEqual(box.x); expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
      expect(at.y + at.height / 2).toBeGreaterThan(box.y); expect(at.y + at.height / 2).toBeLessThan(box.y + box.height);
      await (phone ? mic.tap() : mic.click());
      await expect(mic).toHaveAttribute('data-state', 'live');
      await expect(first).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(mic).toHaveAttribute('data-state', 'idle');
      await speech.take(first); await selected.click(); await speech.finish();
      await expect(other.first()).toHaveValue('');
      // Changing the selection by typing in Other is not abandoning the field.
      await speech.take(other.first());
      await other.first().fill('Ask'); await speech.finish();
      await expect(other.first()).toHaveValue('Ask the support team');
      await selected.click();
      const field = other.nth(1);
      await page.getByText('Email', { exact: true }).first().click();
      await field.fill('Ask later'); await field.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(4, 9));
      await speech.take(field);
      const send = page.locator('.ib-pfoot button.ib-pri:visible').last();
      await expect(send).toBeDisabled();
      await field.press('Control+Enter');
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${phone ? 'phone' : 'desktop'}-transcribing.png`) });
      await speech.finish();
      await expect(field).toHaveValue('Ask the support team');
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${phone ? 'phone' : 'desktop'}-other.png`) });
      await expect.poll(async () => (await owner.agent.readThread(thread_id)).messages[0].questions.map((q: { answer: unknown }) => q.answer)).toMatchObject([{ selected: ['Volunteers'] }, { selected: ['Email'], other: 'Ask the support team' }]);
      const submit = page.locator('button[data-reply-send]:visible, .ib-pfoot button.ib-pri:visible').last();
      await submit.click();
      expect((await owner.agent.nextReply(thread_id, 20)).body).toContain('Ask the support team');

      // Decision mode draws the thread's own card, so the same Other field and mic; its Send waits for the words.
      const local = await viewer.agent.send({ project_path: viewer.project_path, subject: 'Preview decisions', body: ask });
      await page.goto(`${viewer.url}#thread=${local.thread_id}`);
      await expect(page.locator('section.ib-pane [data-open-questions]')).toBeVisible();
      if (!(await page.locator('[data-open-questions-list]').isVisible())) await page.locator('section.ib-pane [data-open-questions]').click();
      await page.locator('[data-thread-decide]').click();
      const card = page.locator('[data-decision-mode] [data-decision-card]');
      const own = card.locator('[data-question-other]');
      await own.fill('Ask');
      const decisionSend = page.locator('[data-decision-mode] [data-decision-send]');
      await expect(decisionSend).toBeEnabled();
      await speech.take(own);
      await expect(decisionSend).toBeDisabled(); await speech.finish();
      await expect(own).toHaveValue('Ask the support team');
      await expect(decisionSend).toBeEnabled();
      await page.screenshot({ path: join(shots, `${phone ? 'phone' : 'desktop'}-decision.png`) });
      await decisionSend.click();
      const decisions = async () => (await viewer.agent.readThread(local.thread_id)).messages[0].questions;
      await expect.poll(async () => (await decisions()).some((q: { answer?: { other?: string } }) => q.answer?.other === 'Ask the support team')).toBe(true);

      await page.goto('about:blank'); // leave the Decision dialog before opening another thread
      const { example } = await owner.agent.guideBrief();
      const sent = await owner.agent.submitGuide({ project_path: owner.project_path, ...example });
      await page.goto(`${viewer.url}#thread=${sent.thread_id}&guide=${sent.message_id}`);
      await page.locator('[data-line-type="change-addition"][data-column-number]').first().click();
      const feedback = page.getByPlaceholder('Leave feedback...', { exact: true });
      // The code suggestion is a separate field; dictation never targets it.
      await page.getByRole('button', { name: phone ? 'Suggest code' : 'Add suggested code', exact: true }).click();
      // By class, not placeholder: over selected lines the placeholder reads "Remove these lines".
      await page.locator('textarea.suggested-code-input:visible').fill('retryOnce();');
      if (phone) await page.getByRole('button', { name: 'Done', exact: true }).click();
      await feedback.fill('Ask');
      const add = page.getByRole('button', { name: 'Add Comment', exact: true });
      await speech.take(feedback); await expect(add).toBeDisabled(); await speech.finish();
      await expect(feedback).toHaveValue('Ask the support team');
      await page.screenshot({ path: join(shots, `${phone ? 'phone' : 'desktop'}-guide.png`) });
      await add.click();
      await expect.poll(async () => {
        const { annotations } = await (await fetch(`${owner.url}api/inbox/threads/${sent.thread_id}/attachments`)).json();
        return annotations.length === 1 ? JSON.stringify(annotations[0]) : '';
      }).toMatch(/(?=[\s\S]*Ask the support team)(?=[\s\S]*retryOnce)/);
    } finally {
      await context.close(); await left.agent.close(); await right.agent.close(); await removeInboxScratch();
    }
  });
}

for (const phone of [false, true]) {
  test(`${phone ? 'phone' : 'desktop'}: a question in a space takes its answer by voice, and Answer waits for the words`, async ({ browser }) => {
    const one = await machine('Left');
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 }, hasTouch: phone, colorScheme: 'dark' });
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        const res = await fetch(new URL('/mcp', one.url), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { agent_host: 'claude-code', agent_session: 'ses-space', ...args } } }) });
        const text = await res.text();
        return JSON.parse((JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { content: { text: string }[] } }).result.content[0]!.text) as { id: string };
      };
      const { id } = await call('create_space', { title: 'Passkeys for sign-in', summary: 'Replace email codes with passkeys.' });
      await call('ask_question', { spaceId: id, prompt: 'Keep SMS codes as a fallback?', choices: [{ id: 'keep', label: 'Keep them' }, { id: 'drop', label: 'Drop them' }] });
      const page = await context.newPage();
      const speech = await fakeSpeech(page);
      await page.goto(`${one.url}#spaces=${id}`);
      const card = page.locator('fieldset[data-question-key]:visible').first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      await card.getByRole('button', { name: 'Add note' }).click();
      const fields = card.locator('textarea');
      await expect(fields).toHaveCount(2);
      for (const field of await fields.all()) await expect(micOf(field)).toBeVisible();
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${phone ? 'phone' : 'desktop'}-space.png`) });
      await fields.last().fill('Ask');
      const answer = card.getByRole('button', { name: 'Answer', exact: true });
      await expect(answer).toBeEnabled();
      await speech.take(fields.last());
      await expect(answer).toBeDisabled();
      await speech.finish();
      await expect(fields.last()).toHaveValue('Ask the support team');
      await expect(answer).toBeEnabled();
    } finally {
      await context.close(); await one.agent.close(); await removeInboxScratch();
    }
  });
}

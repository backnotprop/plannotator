/**
 * The person's sent feedback as the quiet list (the owner's pick "A · Quiet list"), in the real window over a real
 * Inbox: answers, comments on an agent's message and a comment on a picture are each one row, drawn from their
 * records; "What Claude Code got" shows the stored text word for word and "Show as drawn" brings the rows back; a
 * plain-words reply is drawn as before, with no link. The stored bodies (what the agent gets) are unchanged.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'sent-feedback');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

type Sent = { message_id: string; thread_id: string; questions: { key: string; prompt: string; kind: string }[]; attachments?: { id: string; name: string }[] };

interface World {
  url: string;
  claude: SimAgent;
  context: BrowserContext;
  page: Page;
  thread: string;
  plain: string;
  answers: string;
  comments: string;
  picture: string;
}
let world: World;

async function post(path: string, body: unknown): Promise<Record<string, any>> {
  const response = await fetch(`${world.url.replace(/\/$/, '')}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as Record<string, any>;
}
const answer = (q: Sent['questions'][number], a: { selected?: string[]; other?: string; note?: string }) => ({
  key: q.key,
  revision: 0,
  answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: a.selected ?? [], ...(a.other ? { other: a.other } : {}), ...(a.note ? { note: a.note } : {}) },
});
const comment = (id: string, originalText: string, text: string) => ({ id, type: 'COMMENT', blockId: 'block-0', startOffset: 0, endOffset: originalText.length, originalText, text, createdA: Date.now() });
const body = (page: Page, id: string) => page.locator(`.ib-body[data-message-id="${id}"]`);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-sent-feedback-e2e-');
  const trap = join(root, 'bin');
  mkdirSync(trap);
  writeFileSync(join(trap, 'tailscale'), "#!/bin/sh\necho 'inbox-sent-feedback.spec: tailscale must not run' >&2\nexit 97\n");
  chmodSync(join(trap, 'tailscale'), 0o755);
  const env = {
    PATH: `${trap}:${process.env.PATH ?? ''}`,
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const project = scratchProject(join(root, 'src'), 'harbor');
  writeFileSync(join(project, 'berth-board.png'), PNG);
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  world = { url, claude, context, page, thread: '', plain: '', answers: '', comments: '', picture: '' };

  const first = (await claude.send({ project_path: project, subject: 'Berth scheduler fix', body: 'I traced the double booking on berth 4.' })) as Sent;
  world.thread = first.thread_id;
  world.plain = (await post(`/api/inbox/messages/${first.message_id}/reply`, { idempotency_key: 'm1', words: 'Good find. Patch the overlap check.' })).reply.id;

  const asked = (await claude.send({
    project_path: project,
    reply_to: first.message_id,
    body: 'Two choices.\n\n:::question\nWhich window should the overlap check use?\n\n- [ ] Scheduled\n- [ ] Padded\n:::\n\n:::question\nHow should a conflict show?\n\n- [ ] Red\n- [ ] Waitlist\n:::',
  })) as Sent;
  world.answers = (await post(`/api/inbox/messages/${asked.message_id}/reply`, {
    idempotency_key: 'm2',
    words: 'Bob Tully wants this before Thursday.',
    questions: [answer(asked.questions[0]!, { selected: ['Padded'], note: 'Pilots board early.' }), answer(asked.questions[1]!, { other: 'Neither. Flag the later one in the tug list.' })],
  })).reply.id;

  const told = (await claude.send({ project_path: project, reply_to: first.message_id, body: 'The scheduler loads the tide table we load at startup. A conflict is flagged on the later booking.' })) as Sent;
  await post(`/api/inbox/messages/${told.message_id}/annotations`, { annotation: comment('ann-1', 'the tide table we load at startup', 'Which tide table version is that?') });
  await post(`/api/inbox/messages/${told.message_id}/annotations`, { annotation: comment('ann-2', 'A conflict is flagged', 'Not when the earlier vessel is late.') });
  world.comments = (await post(`/api/inbox/messages/${told.message_id}/reply`, { idempotency_key: 'm3', words: '', feedback: '# Feedback on your messages\n\nThe comments, as the window wrote them.', annotation_ids: ['ann-1', 'ann-2'] })).reply.id;

  const shown = (await claude.send({ project_path: project, reply_to: first.message_id, body: 'Here is the board.', attachments: ['berth-board.png'] })) as Sent;
  const png = shown.attachments!.find((a) => a.name === 'berth-board.png')!.id;
  await post('/api/inbox/annotations', { attachment_id: png, version: 'current', annotation: { id: 'ann-3', blockId: 'image', startOffset: 0, endOffset: 0, type: 'COMMENT', text: 'Halden Star has no flag here.', originalText: 'berth-board.png', createdA: Date.now() } });
  world.picture = (await post(`/api/inbox/messages/${shown.message_id}/reply`, { idempotency_key: 'm4', words: '', feedback: '# Feedback on the attached files\n\nThe comment, as the window wrote it.', annotation_ids: ['ann-3'] })).reply.id;
  await claude.readThread(first.thread_id);
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.claude.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test('answers, comments on a message and a comment on a picture are rows; the stored text swaps in and back; plain words are as before', async () => {
  const { page } = world;
  await page.goto(`${world.url}#thread=${world.thread}`);
  const expand = page.getByRole('button', { name: /expand all/i });
  await body(page, world.picture).waitFor({ timeout: 20_000 });
  if (await expand.count()) await expand.first().click();

  // Answers: the person's words, then one row per answer.
  const answers = body(page, world.answers);
  await expect(answers).toContainText('Bob Tully wants this before Thursday.');
  const answerRows = answers.locator('[data-sent-row]');
  await expect(answerRows).toHaveCount(2);
  await expect(answerRows.nth(0)).toContainText('Q1 Which window should the overlap check use?');
  await expect(answerRows.nth(0)).toContainText('Padded · Pilots board early.');
  await expect(answerRows.nth(1)).toContainText('Neither. Flag the later one in the tug list.');
  await expect(answers).not.toContainText('Answers to your questions');

  // Comments on the agent's message: their quoted words and their text, from the records, not the feedback text.
  const comments = body(page, world.comments);
  await expect(comments.locator('[data-sent-row]')).toHaveCount(2, { timeout: 20_000 });
  await expect(comments.locator('[data-sent-row]').first()).toContainText('“the tide table we load at startup”');
  await expect(comments.locator('[data-sent-row]').first()).toContainText('Which tide table version is that?');
  await expect(comments.locator('[data-reply-feedback]')).toHaveCount(0);
  await expect(comments).not.toContainText('as the window wrote them');

  // One comment on a picture: one row naming the file once, no heading over it.
  const picture = body(page, world.picture);
  await expect(picture.locator('.ib-sf-title')).toHaveCount(0);
  await expect(picture.locator('[data-sent-group]')).toHaveAttribute('aria-label', 'On berth-board.png');
  await expect(picture.locator('[data-sent-row]')).toContainText('berth-board.png');
  await expect(picture.locator('[data-sent-row]')).toContainText('Halden Star has no flag here.');
  await page.screenshot({ path: join(proofDir, 'rows.png') });

  // What Claude Code got: the stored body, word for word; and back.
  const link = comments.locator('[data-sent-as-sent]');
  await expect(link).toHaveText('What Claude Code got');
  await link.click();
  const stored = ((await (await fetch(`${world.url.replace(/\/$/, '')}/api/inbox/threads/${world.thread}`)).json()) as { thread: { messages: { id: string; body: string }[] } }).thread.messages.find((m) => m.id === world.comments)!.body;
  await expect(comments.locator('pre[data-sent-raw]')).toHaveText(stored);
  await expect(comments.locator('[data-sent-row]')).toHaveCount(0);
  await page.screenshot({ path: join(proofDir, 'raw.png') });
  await expect(link).toHaveText('Show as drawn');
  await link.click();
  await expect(comments.locator('[data-sent-row]')).toHaveCount(2);

  // A plain-words reply: its words only, no list, no link.
  const plain = body(page, world.plain);
  await expect(plain).toHaveText('Good find. Patch the overlap check.');
  await expect(plain.locator('[data-sent-feedback], [data-sent-as-sent]')).toHaveCount(0);
});

import { devices, expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.PASSED_UP_PLAN_SHOTS ? resolve(process.env.PASSED_UP_PLAN_SHOTS) : null;

let url = '';
let origin = '';
let folder = '';

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-passed-up-plan-');
  const env = {
    ...scratchEnv(root), PATH: '/usr/bin:/bin', PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const dataDir = env.PLANNOTATOR_DATA_DIR;
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({
    ...(existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : {}),
    theme: { mode: 'light', dark: 'plannotator' }, inboxReveals: { ...E2E_GROUP_TIP_SEEN },
  }));
  const started = spawnSync(binary, ['inbox', '--background'], { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
  rememberInboxOf(dataDir);
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().split('#')[0]!;
  origin = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  folder = scratchProject(join(root, 'src'), 'harbor');
});

test.afterAll(async () => removeInboxScratch());

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<string> {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  expect(res.ok, `${path}: ${text}`).toBe(true);
  return text;
}

async function say(session: string, subject: string, body: string): Promise<{ thread_id: string; message_id: string; questions?: { key: string }[] }> {
  const text = await post('/mcp', {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, subject, body } },
  });
  return JSON.parse(text.startsWith('{') ? text : text.split('\n').find((line) => line.startsWith('data: '))!.slice(6)).result.structuredContent;
}

async function seed(n: number) {
  const session = `ses-lead-${n}`;
  const chat = await say(session, 'Release desk', 'I look after the 2.4 release. What needs you comes up here.');
  const { serverSession } = await (await fetch(`${origin}/api/inbox/health`)).json() as { serverSession: string };
  await post('/api/inbox/coordinators', { serverSession, thread_id: chat.thread_id, name: 'Release desk' }, { Origin: origin });
  const verb = (body: Record<string, unknown>) => post('/api/inbox/coordinator', { by: { host: 'claude-code', session }, ...body });
  const question = await say(`ses-notes-${n}`, 'Release notes', ':::question\nWhich day should the 2.4 notes go out?\n\n- [ ] Tuesday\n- [ ] Thursday\n:::');
  await verb({ verb: 'adopt', thread: question.thread_id });
  await verb({ verb: 'pass-up', item: `${question.message_id}/${question.questions![0]!.key}`, why: 'Customers read these first.' });
  const plan = await say(`ses-uploads-${n}`, 'Resumable uploads', [
    'Here is the plan.', '', ':::plan', 'Resumable uploads for large files', '1. Split uploads into 8 MB chunks', '   Each chunk is checked as it lands.',
    '2. Resume after the network drops', '3. Show progress on the upload page', ':::',
  ].join('\n'));
  await verb({ verb: 'adopt', thread: plan.thread_id });
  await verb({ verb: 'pass-up', item: plan.message_id, why: 'It changes how every upload works.' });
  return { chat: chat.thread_id, plan: plan.message_id, question: question.message_id };
}

const sizes = {
  computer: { viewport: { width: 1900, height: 1100 }, deviceScaleFactor: 1 },
  phone: { ...devices['iPhone 15'], defaultBrowserType: undefined },
};

for (const [i, name] of (['computer', 'phone'] as const).entries()) {
  test(`a passed-up plan is as wide as the chat's other decisions, open and after Start, on a ${name}`, async ({ browser }) => {
    const at = await seed(i);
    const context = await browser.newContext({ ...sizes[name], colorScheme: 'light' } as never);
    const page: Page = await context.newPage();
    await page.goto(`${url}#thread=${at.chat}`);
    const pane = page.locator('section.ib-pane[data-co-chat]');
    const plan = pane.locator(`[data-co-passed-up="${at.plan}"]`);
    const card = plan.locator('[data-plan-card]');
    const question = pane.locator(`[data-co-passed-up^="${at.question}/"] .question-block`).first();
    await expect(plan.locator('[data-plan-start]')).toBeAttached({ timeout: 30_000 });
    await expect(question).toBeVisible();
    if (name === 'computer') {
      await page.locator('[data-sidebar="trigger"]:visible').first().click();
      await page.mouse.move(1200, 600);
      await page.waitForTimeout(800);
    }
    const shoot = async (state: string) => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await plan.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(shots, `${name}-${state}.png`) });
    };
    const edges = (el: Element) => {
      const box = el.getBoundingClientRect();
      return [Math.round(box.left), Math.round(box.right)];
    };
    await shoot('open');
    const column = await question.evaluate(edges);
    expect(column[1]! - column[0]!).toBeGreaterThan(300);
    await expect.poll(() => card.evaluate(edges)).toEqual(column);
    await plan.locator('[data-plan-start]').click();
    const started = plan.locator('[data-co-passed-up-fold]');
    await expect(started).toContainText('Started');
    await shoot('started');
    expect(await started.evaluate(edges)).toEqual(column);
    await context.close();
  });
}

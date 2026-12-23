/**
 * "Don't ask again" end to end: the person ticks it on an answered card, sends, the agent's reply asks it for a rule
 * by that reply's id, the agent saves one with add_rule, and the card says "Added to your rules" with the rule.
 * What regresses: the tick not reaching the reply, add_rule refused for the session that was asked, or the card not
 * showing the saved rule.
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

const ASK = [':::question', "May I deploy harbor's staging copy myself, once its tests are green?", '', '- [ ] Yes, deploy it', "- [ ] No, I'll do it", ':::'].join('\n');
const RULE = "Deploy harbor's staging copy yourself once its tests are green; don't ask.";

let root: string;
let context: BrowserContext;
let page: Page;
let claude: SimAgent;
let harbor: string;
let first: { message_id: string; thread_id: string; questions: { key: string }[] };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  root = inboxScratch('plannotator-inbox-dont-ask-e2e-');
  const trap = join(root, 'bin');
  mkdirSync(trap);
  writeFileSync(join(trap, 'tailscale'), "#!/bin/sh\necho 'inbox-dont-ask-again.spec: tailscale must not run' >&2\nexit 97\n");
  chmodSync(join(trap, 'tailscale'), 0o755);
  // Every agent's rules home in the scratch folder: the saved rule rewrites the agents' notes.
  const env = {
    PATH: `${trap}:${process.env.PATH ?? ''}`,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
    XDG_CONFIG_HOME: join(root, 'config'),
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  page = await context.newPage();
  harbor = scratchProject(join(root, 'src'), 'harbor');
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  first = (await claude.send({ project_path: harbor, body: ASK })) as typeof first;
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

const card = () => page.locator(`[data-message-id="${first.message_id}"] [data-question-key="${first.questions[0]!.key}"]`);

test('tick, send, the agent saves the rule, and the card says "Added to your rules"', async () => {
  await page.locator(`.ib-lbody [data-thread-id="${first.thread_id}"]`).click();
  // Unanswered: the card looks as it always did.
  await expect(card().locator('[data-dont-ask]')).toHaveCount(0);
  await card().getByRole('radio', { name: /Yes, deploy it/ }).check();
  const control = card().locator('[data-dont-ask]');
  await expect(control).toHaveText("Don't ask again");
  await control.click();
  await expect(control).toHaveAttribute('aria-pressed', 'true');
  await expect(control).toHaveText("✓ Don't ask again");

  await page.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  const reply = await claude.nextReply(first.thread_id, 20);
  expect(String(reply.body)).toContain(`add_rule { rule, reply_to: "${reply.id}" }`);
  // Before the agent saves one: still the tick, nothing else.
  await expect(control).toHaveAttribute('aria-pressed', 'true');

  const added = await claude.addRule(RULE, String(reply.id));
  expect(added.rule).toBe(RULE);
  await expect(card().locator('[data-dont-ask-added]')).toContainText('Added to your rules');
  await expect(card().locator('[data-dont-ask-rule]')).toHaveText(RULE);
  // A second rule from the person's words is saved at once and draws nothing in the thread; the card keeps its own.
  expect((await claude.addRule('Bring pictures before UI decisions.', String(reply.id))).rule).toBe('Bring pictures before UI decisions.');
  await expect(card().locator('[data-dont-ask-rule]')).toHaveText(RULE);
});

test('Settings lists every rule as its own line; remove takes one out at once', async () => {
  await page.goto(new URL('#settings/prompts', page.url()).href);
  const lines = page.locator('[data-rules-text="shared"] [data-rule]');
  await expect(lines).toHaveText([RULE, 'Bring pictures before UI decisions.']);
  await page.locator('[data-rules-section]').screenshot({ path: test.info().outputPath('rules-settings.png') });
  await lines.nth(1).locator('[data-rule-remove]').click();
  await expect(lines).toHaveText([RULE]);
  await page.reload();
  await expect(page.locator('[data-rules-text="shared"] [data-rule]')).toHaveText([RULE]);
});

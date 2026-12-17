/**
 * Scratch, pictures only (not for main): Claude Code subagents at 1, 5 and 20, in a normal thread and in a
 * coordinator, in a busy list with the owner's look. LOOK_SHOTS=<dir> writes the pictures.
 */
import { expect, test } from './inbox-test';
import type { Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
test.afterAll(async () => removeInboxScratch());
test.setTimeout(480_000);

const NAMES = [
  'Find where the download page loads its fonts', 'Write the changelog for 2.4', 'Check every link on the site', 'Reproduce the signing failure on a clean Mac',
  'Compare the two installers byte by byte', 'Read the crash reports from last week', 'Update the screenshots in the guide', 'Review the migration for the settings file',
  'Run the slow test suite on Linux', 'Measure the start time of the new build', 'Find every place that still uses the old API', 'Draft the upgrade notes for admins',
  'Check the Windows installer on ARM', 'Look for leaked keys in the history', 'Trace why the sync stalls at 99%', 'Rewrite the flaky upload test',
  'Compare memory use before and after', 'Check the translations for German', 'Audit the new permissions prompt', 'Summarise the open issues for 2.4',
];

test('subagents at 1, 5 and 20: normal thread and coordinator', async ({ browser }) => {
  const shots = resolve(process.env.LOOK_SHOTS ?? join(repo, 'shots'));
  mkdirSync(shots, { recursive: true });
  expect(existsSync(binary)).toBe(true);
  const root = inboxScratch('plannotator-subagents-look-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'zz-subagents-look.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: 'On it. I will hand the parts to subagents.' } });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    experimental: { coordinator: true, subagents: true }, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN },
    theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], favicon: 'glass',
  }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, CLAUDE_CONFIG_DIR: configDir, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const { port, token } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const base = `http://127.0.0.1:${port}`;
  await fetch(`${base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: ['smallNames'], text_size: 14, notifications: { dismissed: true } }) });
  const projects: Record<string, string> = {};
  for (const name of ['harbor', 'lighthouse', 'atlas-docs']) {
    const dir = join(home, 'code', name);
    mkdirSync(dir, { recursive: true });
    spawnSync('/usr/bin/git', ['init', '-q'], { cwd: dir, env: { PATH: process.env.PATH, HOME: home } });
    projects[name] = dir;
  }
  const harbor = projects.harbor!;

  const rawTool = async (name: string, args: Record<string, unknown>, subagent?: { id: string; name: string }) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...(subagent ? { _meta: { 'ai.plannotator/subagent': subagent } } : {}) } }),
    });
    return res.text();
  };
  const tool = async (name: string, args: Record<string, unknown>, subagent?: { id: string; name: string }) => {
    expect(await rawTool(name, args, subagent)).not.toContain('"isError":true');
  };
  const send = (args: Record<string, unknown>, subagent?: { id: string; name: string }) => tool('send_message', { project_path: harbor, agent_host: 'claude-code', ...args }, subagent);
  const bridge = (path: string, session: string, body: object) =>
    fetch(`${base}/api/inbox/bridge/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ session, host: 'claude-code', ...body }) }).then((res) => res.json() as Promise<Record<string, unknown>>);
  const live = (session: string, project = harbor) => bridge('poll', session, { waitMs: 0, project_path: project, started_at: Date.now(), busy: true });

  // A busy list like the owner's: three projects, many threads, long titles, pull requests on many.
  const BUSY: [string, string][] = [
    ['harbor', 'Move the installer signing to the new certificate before the old one expires on Friday'],
    ['harbor', 'Settings page: the theme picker forgets the dark palette after an update'],
    ['harbor', 'Crash on start when the cache folder is on a network drive'],
    ['harbor', 'Release 2.4: changelog, screenshots and the upgrade notes for admins'],
    ['harbor', 'Speed up the slow test suite on Linux runners'],
    ['harbor', 'Sync stalls at 99% for large folders'],
    ['lighthouse', 'Dashboard: the weekly chart double counts retried jobs'],
    ['lighthouse', 'Alerts arrive twice when two regions fail at once'],
    ['lighthouse', 'New onboarding: first-run checklist and empty states'],
    ['lighthouse', 'Billing export rounds cents the wrong way for some currencies'],
    ['lighthouse', 'Rate limits for the public API, with a clear error message'],
    ['atlas-docs', 'Rewrite the getting started guide for the new installer'],
    ['atlas-docs', 'Broken links after the docs move to the new domain'],
    ['atlas-docs', 'German and Japanese translations for the 2.4 pages'],
    ['atlas-docs', 'Search on the docs site misses words with accents'],
  ];
  for (const [i, [project, subject]] of BUSY.entries()) {
    const args = { body: `Working on it: ${subject.toLowerCase()}.`, agent_session: `ses-busy-${i}`, thread: subject, project_path: projects[project], agent_host: i % 3 === 1 ? 'codex' : 'claude-code' };
    const pulls = i % 2 === 0 ? [`acme/${project}#${120 + i}`, `acme/${project}#${140 + i}`] : undefined;
    // Pull requests cannot be read without GitHub here; send without them if refused.
    if (pulls && (await rawTool('send_message', { ...args, pulls })).includes('"isError":true')) await tool('send_message', args);
    else if (!pulls) await tool('send_message', args);
  }

  const crew = (working: number, total: number) => Array.from({ length: total }, (_, n) => ({ id: `a${n}`, name: NAMES[n]!, type: 'general-purpose', state: n < working ? 'working' : 'done' }));
  const step = (n: number, id: string, name: string, input: object) => ({ id: `a${n}`, events: [{ kind: 'tool', id, name, input }] });

  const desk = await browser.newContext({ viewport: { width: 1900, height: 1060 }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shoot = async (p: Page, name: string) => {
    await p.mouse.move(900, 12);
    await p.waitForTimeout(800);
    await p.screenshot({ path: join(shots, `${name}.png`) });
  };

  // ---- Normal Inbox: the person's own Claude Code session in a thread, its subagents 1, 5, 20.
  const SUBJECT = 'Get the 2.4 release ready: installers, changelog and docs';
  await send({ body: 'I split the release check into parts and gave each to a subagent.', agent_session: 'ses-own', thread: SUBJECT });
  expect(typeof (await live('ses-own')).subagents_wanted).toBe('string');
  await bridge('event', 'ses-own', { type: 'subagents', agents: crew(1, 1), steps: [step(0, 't1', 'Read', { file_path: '/w/fonts.css' })] });

  await page.goto(url);
  await page.waitForTimeout(1500);
  const trigger = page.locator('[data-sidebar="trigger"]').first();
  if (await trigger.isVisible()) await trigger.click();
  await shoot(page, '00-list-busy');
  const rows = page.locator('[data-row]');
  await rows.filter({ hasText: SUBJECT }).first().click();
  const pane = page.locator('section.ib-pane').first();
  const strip = pane.locator('[data-work-strip]');
  const count = strip.locator('.ib-sub-sum');
  await expect(strip.locator('.ib-work-who')).toBeVisible();
  await shoot(page, 'n01-thread-1');

  await bridge('event', 'ses-own', { type: 'subagents', agents: crew(5, 5), steps: [step(1, 't2', 'Bash', { command: 'git log v2.3..main' }), step(2, 't3', 'WebFetch', { url: 'https://example.com/docs' }), step(3, 't4', 'Bash', { command: 'codesign --verify Harbor.app' }), step(4, 't5', 'Bash', { command: 'cmp a.pkg b.pkg' })] });
  await expect(count).toHaveAccessibleName(/5 subagents working/);
  await shoot(page, 'n05-thread-5');

  await bridge('event', 'ses-own', { type: 'subagents', agents: crew(14, 20), steps: Array.from({ length: 9 }, (_, k) => step(k + 5, `u${k}`, 'Read', { file_path: `/w/src/part${k}.ts` })) });
  await expect(count).toHaveAccessibleName(/14 subagents working · 6 finished/);
  await shoot(page, 'n20-thread-20');
  // Two of them write in the thread: a file, and a question only the person can answer.
  writeFileSync(join(harbor, 'fonts.md'), '# Fonts\n\nBoth stylesheets load Inter.\n');
  await tool('steps', { agent_session: 'ses-own', agent_host: 'claude-code', steps: [{ step: 'Find every place that loads fonts', status: 'done' }, { step: 'Drop the old stylesheet', status: 'doing' }, { step: 'Check the page again', status: 'todo' }] }, { id: 'a0', name: NAMES[0]! });
  await send({ body: 'What loads what, in one file.', agent_session: 'ses-own', attachments: ['fonts.md'] }, { id: 'a0', name: NAMES[0]! });
  await send({ body: ':::question\nShould the changelog name the people who reported each bug?\n\nThe 2.4 changelog lists 31 fixes; 18 came from outside reports.\n\n- [ ] Yes, by name\n- [ ] No names\n\nRecommended: Yes, by name\n:::', agent_session: 'ses-own' }, { id: 'a1', name: NAMES[1]! });
  await expect(count).toHaveAccessibleName(/1 waiting on you/);
  await shoot(page, 'n20-thread-question');
  await count.click();
  const block = page.locator('.ib-sub.ib-rsl-pop');
  await expect(block).toBeVisible();
  await shoot(page, 'n20-workers-open');
  await block.getByRole('button', { name: 'Close subagents' }).click();
  // The list: still one row for that thread, waiting on the person.
  const listed = (await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections: { threads: { subject?: string }[] }[] };
  writeFileSync(join(shots, 'list-count.txt'), `${listed.sections.flatMap((s) => s.threads).length} rows in the list (15 busy + 1 release thread)\n`);
  await shoot(page, 'n20-list-and-thread');

  // ---- Coordinator: its own subagents in the Threads panel, 1, 5, 20.
  if (!(await page.locator('[data-coordinator-new]').first().isVisible())) await trigger.click();
  await page.locator('[data-coordinator-new]').first().click({ timeout: 30_000 });
  const compose = page.locator('dialog[data-compose]');
  await compose.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release.');
  await compose.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await compose.locator('[data-compose-send]').click();
  await expect.poll(() => fake.wakes().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const first = fake.wakes()[0]!;
  await expect(page.locator('section.ib-pane[data-co-chat] article.ib-message')).toHaveCount(2, { timeout: 30_000 });
  await live(first.sessionId);
  if (await page.locator('[data-coordinator-new]').first().isVisible()) await trigger.click();
  const held = async (subject: string, session: string, steps?: object[]) => {
    await live(session);
    await send({ body: `Started on ${subject.toLowerCase()}.`, agent_session: session, thread: subject, ...(steps ? { steps } : {}) });
    const list = (await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string }[] }[] };
    const id = list.sections.flatMap((section) => section.threads).find((row) => JSON.stringify(row).includes(subject))!.thread_id;
    const res = await fetch(`${base}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: first.sessionId }, verb: 'adopt', thread: id }) });
    expect(res.status, await res.text()).toBe(200);
  };
  await held('Windows signing for the 2.4 installers', 'ses-signing', [{ step: 'Find the certificate', status: 'done' }, { step: 'Sign the installer', status: 'doing' }, { step: 'Check it on Windows', status: 'todo' }]);
  await held('Release notes page on the website', 'ses-notes');
  const panel = page.locator('[data-coordinator-list]');
  await bridge('event', first.sessionId, { type: 'subagents', agents: crew(1, 1), steps: [step(0, 't1', 'Read', { file_path: '/w/fonts.css' })] });
  await expect(panel.locator('[data-subagent]')).toHaveCount(1);
  await shoot(page, 'c01-coordinator-1');
  await bridge('event', first.sessionId, { type: 'subagents', agents: crew(5, 5), steps: [step(3, 't4', 'Bash', { command: 'codesign --verify Harbor.app' })] });
  await expect(panel.locator('[data-subagent]')).toHaveCount(5);
  await shoot(page, 'c05-coordinator-5');
  const twenty = crew(14, 20).map((one) => (one.id === 'a6' ? { ...one, parent: 'a4' } : one.id === 'a19' ? { ...one, state: 'failed' } : one));
  await bridge('event', first.sessionId, { type: 'subagents', agents: twenty });
  await tool('steps', { agent_session: first.sessionId, agent_host: 'claude-code', steps: [{ step: 'Sign a build', status: 'done' }, { step: 'See it fail', status: 'doing' }] }, { id: 'a3', name: NAMES[3]! });
  await expect(panel.locator('[data-co-group-of="working"] h3')).toContainText('Working');
  await shoot(page, 'c20-coordinator-20');
  await panel.locator('[data-subagent="a3"] .ib-co-row').click();
  await shoot(page, 'c20-coordinator-opened');

  writeFileSync(join(shots, 'errors.txt'), errors.join('\n') || 'none\n');
});

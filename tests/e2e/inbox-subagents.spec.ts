/**
 * A Claude Code session's subagents in a real window (docs/agent-guides/inbox-subagents.md): a hundred told by the
 * session's connection share the strip above Reply and as workers beside the threads of a coordinator's panel, move live, add no
 * row to the list, read paused when nothing runs them, and their messages carry their name. SUBAGENT_SHOTS=<dir> also writes pictures.
 */
import { expect, test } from './inbox-test';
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

test('a hundred subagents stay under their session’s thread, live', async ({ browser, browserName }) => {
  const shots = process.env.SUBAGENT_SHOTS ? resolve(process.env.SUBAGENT_SHOTS, browserName) : null;
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  if (shots) mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-subagents-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-subagents.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: 'On it.' } });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true, subagents: true }, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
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
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: harbor, env: { PATH: process.env.PATH, HOME: home } });

  const send = (args: Record<string, unknown>, subagent?: { id: string; name: string }) => tool('send_message', { project_path: harbor, agent_host: 'claude-code', ...args }, subagent);
  const tool = async (name: string, args: Record<string, unknown>, subagent?: { id: string; name: string }) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...(subagent ? { _meta: { 'ai.plannotator/subagent': subagent } } : {}) } }),
    });
    expect(res.ok).toBe(true);
    expect(await res.text()).not.toContain('"isError":true');
  };
  const bridge = (path: string, session: string, body: object) =>
    fetch(`http://127.0.0.1:${port}/api/inbox/bridge/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ session, host: 'claude-code', ...body }) }).then((res) => res.json() as Promise<Record<string, unknown>>);
  const live = (session: string) => bridge('poll', session, { waitMs: 0, project_path: harbor, started_at: Date.now(), busy: true });
  const NAMES = ['Find where the download page loads its fonts', 'Write the changelog for 2.4', 'Check every link on the site', 'Reproduce the signing failure', 'Compare the two installers', 'Read the crash reports from last week', 'Update the screenshots in the guide'];
  const crew = (working: number, total: number) => Array.from({ length: total }, (_, n) => ({ id: `a${n}`, name: NAMES[n] ?? `Check page ${n + 1}`, type: 'general-purpose', state: n < working ? 'working' : 'done' }));
  const step = (n: number, id: string, name: string, input: object) => ({ id: `a${n}`, events: [{ kind: 'tool', id, name, input }] });

  // The person's own Claude Code session, which one of its subagents wrote from.
  await send({ body: 'I split the release check into parts and gave each to a subagent.', agent_session: 'ses-own', thread: 'Release check' });
  expect(typeof (await live('ses-own')).subagents_wanted).toBe('string');
  await send({ body: 'The fonts load twice: once from the old stylesheet.', agent_session: 'ses-own', thread: 'Release check' }, { id: 'a0', name: NAMES[0]! });
  await bridge('event', 'ses-own', { type: 'subagents', agents: crew(4, 100), steps: [step(0, 't1', 'Read', { file_path: '/w/fonts.css' }), step(1, 't2', 'Bash', { command: 'git log v2.3..main' })] });

  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  const rows = page.locator('[data-row]');
  await expect(rows).toHaveCount(1);
  // The thread's row, not its agent in the sidebar.
  await rows.filter({ hasText: 'Release check' }).first().click();
  const pane = page.locator('section.ib-pane').first();
  const strip = pane.locator('[data-work-strip]');
  const count = strip.locator('.ib-sub-sum');
  const block = page.locator('.ib-sub.ib-rsl-pop');
  await expect(strip.locator('.ib-work-who')).toBeVisible();
  await expect(strip).not.toContainText(/\d+ actions?\b/);
  await expect(pane.locator('.ib-sub-receipt').first()).toContainText('Started 100 subagents');
  await expect(count).toHaveAccessibleName('4 subagents working · 96 finished');
  // Named on its message, with room to read it (the head cuts a long name in the middle).
  const label = pane.locator('article.ib-message').last().locator('[data-author-label]');
  await expect(label).toHaveText(/^Find where .*its fonts$/);
  expect(await label.evaluate((el) => el.parentElement!.clientWidth)).toBeGreaterThan(120);
  if (shots) await page.screenshot({ path: join(shots, '1-thread.png') });
  await count.click();
  await expect(block.locator('[data-co-mark="working"]')).toHaveCount(4);
  // One line a row; what it does now is in the one opened.
  expect(await block.locator('.ib-co-li').first().evaluate((el) => el.clientHeight)).toBe(32);
  await block.locator('[data-subagent="a0"] .ib-co-row').click();
  await expect(block.locator('[data-subagent="a0"] .ib-sub-now')).toContainText('fonts.css');
  // Live: the next step lands with nothing pressed.
  await bridge('event', 'ses-own', { type: 'subagents', steps: [{ id: 'a0', events: [{ kind: 'tool_end', id: 't1' }, { kind: 'tool', id: 't3', name: 'Bash', input: { command: 'bun test fonts' } }] }] });
  await expect(block.locator('[data-subagent="a0"] .ib-sub-now')).toContainText('bun test fonts');
  await expect(block.locator('[data-subagent="a0"] .ib-rsl-list li')).toHaveCount(2);
  await expect(strip.locator('.ib-work-current')).toContainText('Running the tests');
  await expect(strip).not.toContainText('bun test fonts');
  await block.scrollIntoViewIfNeeded();
  if (shots) await page.screenshot({ path: join(shots, '2-thread-open.png') });
  // A phone can reach a worker beyond the first fifty, without scrolling the thread.
  const phone = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const small = await phone.newPage();
  await small.goto(page.url());
  const smallCount = small.locator('[data-work-strip] .ib-sub-sum');
  await expect(smallCount).toBeInViewport();
  await expect(small.locator('.ib-work-current .ib-work-who')).toBeVisible();
  const top = await small.locator('.ib-pbody').last().evaluate(el => el.scrollTop);
  if (shots) await small.screenshot({ path: join(shots, 'phone.png') });
  await smallCount.tap();
  const popup = small.locator('.ib-sub.ib-rsl-pop');
  const search = popup.getByRole('searchbox');
  await expect(search).toBeInViewport();
  await expect(popup.locator('[data-subagent="a0"]')).toBeInViewport();
  if (shots) await small.screenshot({ path: join(shots, 'phone-workers.png') });
  await search.fill('Check page 100');
  await expect(popup.locator('[data-subagent="a99"]')).toBeVisible();
  await expect(popup.locator('[data-subagent]')).toHaveCount(1);
  expect(await popup.evaluate(e => e.getBoundingClientRect().right)).toBeLessThanOrEqual(360);
  await popup.getByRole('button', { name: 'Close subagents' }).tap();
  expect(await small.locator('.ib-pbody').last().evaluate(el => el.scrollTop)).toBe(top);
  await phone.close();

  // Its own checklist, files and question: on its row, with nothing pressed, and still one thread in the list.
  writeFileSync(join(harbor, 'fonts.md'), '# Fonts\n\nBoth stylesheets load Inter.\n');
  await tool('steps', { agent_session: 'ses-own', agent_host: 'claude-code', steps: [{ step: 'Find every place that loads fonts', status: 'done' }, { step: 'Drop the old stylesheet', status: 'doing' }, { step: 'Check the page again', status: 'todo' }] }, { id: 'a0', name: NAMES[0]! });
  await send({ body: 'What loads what, in one file.', agent_session: 'ses-own', attachments: ['fonts.md'] }, { id: 'a0', name: NAMES[0]! });
  await send({ body: ':::question\nShould the changelog name the people who reported each bug?\n\n- [ ] Yes, by name\n- [ ] No names\n\nRecommended: Yes, by name\n:::', agent_session: 'ses-own' }, { id: 'a1', name: NAMES[1]! });
  await expect(count).toHaveAccessibleName('4 subagents working · 96 finished · 1 waiting on you');
  await expect(block.locator('[data-subagent="a0"] .ib-co-steps')).toHaveText('1/3');
  await expect(block.locator('[data-subagent="a0"] [data-step-status]')).toHaveCount(3);
  await expect(block.locator('[data-subagent="a0"] .ib-sub-sent').last()).toContainText('1 file');
  await block.locator('[data-subagent="a1"]').scrollIntoViewIfNeeded();
  if (shots) await page.screenshot({ path: join(shots, '5-own.png') });
  await block.locator('[data-subagent="a1"] .ib-co-row').click();
  await block.locator('[data-subagent="a1"] .ib-sub-asked').click();
  await expect(pane.getByText('Should the changelog name the people')).toBeInViewport();
  if (shots) await page.screenshot({ path: join(shots, '6-question.png') });
  const listed = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads`)).json()) as { sections: { threads: unknown[] }[] };
  expect(listed.sections.flatMap((section) => section.threads)).toHaveLength(1);
  // The session came back without them: unfinished, so paused, and never finished by guess.
  await bridge('event', 'ses-own', { type: 'subagents', agents: [] });
  await expect(count).toHaveAccessibleName('4 subagents paused · 96 finished · 1 waiting on you');
  await expect(strip.locator('.ib-work-window')).toHaveCount(0);
  await count.click();
  await expect(block.locator('[data-co-group-of="stuck"]')).toBeVisible();
  await expect(block.locator('[data-co-mark="working"]')).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, '3-paused.png') });

  await block.getByRole('button', { name: 'Close subagents' }).click();

  // The same marker now opens to the finished work, even after later messages arrived.
  await bridge('event', 'ses-own', { type: 'subagents', reports: [{ id: 'a0', text: 'One stylesheet now loads the font.' }], agents: crew(0, 100) });
  const receipt = pane.locator('.ib-sub-receipt').first();
  await expect(receipt).toContainText('100 subagents finished');
  await receipt.click();
  await block.getByRole('searchbox').fill('Find where');
  await block.locator('[data-subagent="a0"] .ib-co-row').click();
  await expect(block.locator('.ib-sub-report')).toContainText('One stylesheet now loads the font.');
  if (shots) await page.screenshot({ path: join(shots, 'finished.png') });
  await block.getByRole('button', { name: 'Close subagents' }).click();

  // A coordinator's own subagents: in its Threads panel.
  await page.locator('[data-coordinator-new]').first().click();
  const compose = page.locator('dialog[data-compose]');
  await compose.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release.');
  await compose.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await compose.locator('[data-compose-send]').click();
  await expect.poll(() => fake.wakes().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const first = fake.wakes()[0]!;
  await expect(page.locator('section.ib-pane[data-co-chat] article.ib-message')).toHaveCount(2, { timeout: 30_000 });
  await live(first.sessionId);
  // Two threads it holds, one of them failing, and a hundred subagents: seven at work, one of those started by another.
  const held = async (subject: string, session: string, steps?: object[]) => {
    await send({ body: `Started on ${subject.toLowerCase()}.`, agent_session: session, thread: subject, ...(steps ? { steps } : {}) });
    const list = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string; subject: string | null; thread?: string | null }[] }[] };
    const id = list.sections.flatMap((section) => section.threads).find((row) => JSON.stringify(row).includes(subject))!.thread_id;
    const res = await fetch(`http://127.0.0.1:${port}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: first.sessionId }, verb: 'adopt', thread: id }) });
    expect(res.status, await res.text()).toBe(200);
  };
  await live('ses-signing');
  await held('Windows signing', 'ses-signing', [{ step: 'Find the certificate', status: 'done' }, { step: 'Sign the installer', status: 'doing' }, { step: 'Check it on Windows', status: 'todo' }]);
  await live('ses-notes');
  await held('Release notes page', 'ses-notes');
  const agents = crew(7, 100).map((one) => (one.id === 'a6' ? { ...one, parent: 'a4' } : one.id === 'a99' ? { ...one, name: 'Upload the symbols', state: 'failed' } : one));
  await bridge('event', first.sessionId, { type: 'subagents', agents, steps: [step(0, 't1', 'Read', { file_path: '/w/fonts.css' }), step(3, 't4', 'Bash', { command: 'codesign --verify Harbor.app' })] });
  await tool('steps', { agent_session: first.sessionId, agent_host: 'claude-code', steps: [{ step: 'Sign a build', status: 'done' }, { step: 'See it fail', status: 'doing' }] }, { id: 'a3', name: NAMES[3]! });
  const panel = page.locator('[data-coordinator-list]');
  const group = (name: string) => panel.locator(`[data-co-group-of="${name}"]`);
  await expect(group('stuck').locator('h3')).toHaveText('Stuck 1');
  await expect(group('working').locator('h3')).toHaveText('Working 9');
  await expect(group('done').locator('h3')).toHaveText('Done 92');
  await expect(page.locator('.ib-co-tabs .ib-co-n').first()).toHaveText('102');
  // A thread's row and a subagent's are one row: same height, and the same columns.
  const columns = (row: string) => panel.locator(row).first().evaluate((el) => ['.ib-co-mark', '.ib-co-name', '.ib-co-agent', '.ib-co-steps'].map((part) => Math.round(el.querySelector(part)!.getBoundingClientRect().left)).concat(el.clientHeight));
  expect(await columns('[data-subagent="a3"] .ib-co-row')).toEqual(await columns('[data-co-row]'));
  if (shots) await page.screenshot({ path: join(shots, '4-coordinator.png') });
  await panel.locator('[data-subagent="a3"] .ib-co-row').click();
  await expect(panel.locator('[data-subagent="a3"] .ib-sub-now')).toContainText('codesign --verify');
  if (shots) await page.screenshot({ path: join(shots, '7-opened.png') });
  // Every finished one can be reached, and only the ones near the view are drawn.
  await group('done').locator('.ib-co-fold').click();
  await expect(group('done').locator('li').last()).toHaveAttribute('aria-setsize', '92');
  expect(await group('done').locator('[data-subagent]').count()).toBeLessThan(92);
  await page.locator('[data-co-chat] [data-work-strip] .ib-sub-sum').click();
  await expect(panel).toBeInViewport();
  await panel.getByRole('searchbox').fill('Upload the symbols');
  await expect(panel.locator('[data-subagent]')).toHaveCount(1);
  await expect(group('stuck')).toContainText('Upload the symbols');
  // A connection with worker delivery opens the same tab as a thread. No second header, or shared draft.
  fake.configure({ subagentsDo: true });
  await bridge('poll', first.sessionId, { waitMs: 0, project_path: harbor, started_at: Date.now(), busy: true, subagents_do: true });
  await panel.getByRole('searchbox').fill('Find where');
  const enter = panel.locator('[data-subagent="a0"] .ib-co-row');
  await expect(enter).toBeVisible();
  await expect(enter).not.toHaveAttribute('aria-expanded', /true|false/);
  await enter.click();
  const worker = page.locator('section[data-subagent-thread]');
  await expect(worker.locator('[data-run-stop]')).toBeVisible();
  await expect(page.locator('.ib-co-tabs [data-worker-tools]')).toBeVisible();
  await expect(worker.locator('.ib-worker-heading, .ib-phead')).toHaveCount(0);
  await worker.locator('[data-reply-button]').click();
  const draft = 'Keep the original weights too.';
  await worker.locator('.ib-pfoot textarea:visible').last().fill(draft);
  const chat = page.locator('[data-co-chat]');
  const threadId = await chat.getAttribute('data-thread-id');
  const base = `http://127.0.0.1:${port}/api/inbox/threads/${threadId}`;
  const rowsOf = await (await fetch(base + '/subagents')).json() as { subagents: { id: string; draft_id: string }[] };
  const draftId = rowsOf.subagents.find(row => row.id === 'a0')!.draft_id;
  await expect.poll(async () => (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${draftId}/draft`)).json()).draft?.body).toBe(draft);
  await expect(chat.locator('.ib-pfoot textarea:visible').last()).toHaveValue('');
  if (shots) await page.screenshot({ path: join(shots, '8-worker-tab.png') });
  expect(errors).toEqual([]);
});

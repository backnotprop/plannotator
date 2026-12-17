/**
 * A Claude Code session's subagents in a real window (docs/agent-guides/inbox-subagents.md). As installed (the switch
 * `subagents` off): a hundred told by the session's connection are drawn only in the thread their prompt names, as what
 * the newest does now in the foot (in place of the checklist, then inside it), add no row to the list or the conversation,
 * open to a searchable list, read paused when nothing runs them, and go from the foot when none works. With the switch
 * on, a coordinator's own show as workers in its Threads panel. SUBAGENT_SHOTS=<dir> also writes pictures.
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

const NAMES = ['Find where the download page loads its fonts', 'Write the changelog for 2.4', 'Check every link on the site', 'Reproduce the signing failure', 'Compare the two installers', 'Read the crash reports from last week', 'Update the screenshots in the guide'];
const crew = (working: number, total: number, threads?: string[]) => Array.from({ length: total }, (_, n) => ({ id: `a${n}`, name: NAMES[n] ?? `Check page ${n + 1}`, type: 'general-purpose', state: n < working ? 'working' : 'done', ...(threads ? { threads } : {}) }));
const step = (n: number, id: string, name: string, input: object) => ({ id: `a${n}`, events: [{ kind: 'tool', id, name, input }] });

function startInbox(prefix: string, experimental: Record<string, boolean>) {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch(prefix);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-subagents.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: 'On it.' } });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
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
  const tool = async (name: string, args: Record<string, unknown>, subagent?: { id: string; name: string }) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...(subagent ? { _meta: { 'ai.plannotator/subagent': subagent } } : {}) } }),
    });
    expect(res.ok).toBe(true);
    const text = await res.text();
    expect(text).not.toContain('"isError":true');
    return /"thread_id\\?":\\?"(msg_[0-9A-Z]{26})/.exec(text)?.[1] ?? '';
  };
  const send = (args: Record<string, unknown>, subagent?: { id: string; name: string }) => tool('send_message', { project_path: harbor, agent_host: 'claude-code', ...args }, subagent);
  const bridge = (path: string, session: string, body: object) =>
    fetch(`http://127.0.0.1:${port}/api/inbox/bridge/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ session, host: 'claude-code', ...body }) }).then((res) => res.json() as Promise<Record<string, unknown>>);
  const live = (session: string) => bridge('poll', session, { waitMs: 0, project_path: harbor, started_at: Date.now(), busy: true });
  return { url, port, fake, tool, send, bridge, live };
}

test('as installed, a hundred subagents show only in the thread they work for, in the foot', async ({ browser, browserName }) => {
  test.setTimeout(150_000);
  const shots = process.env.SUBAGENT_SHOTS ? resolve(process.env.SUBAGENT_SHOTS, browserName) : null;
  if (shots) mkdirSync(shots, { recursive: true });
  const { url, port, tool, send, bridge, live } = startInbox('plannotator-subagents-', {});

  // The person's own Claude Code session, with two open threads: the prompt of each subagent names the first.
  const release = await send({ body: 'I split the release check into parts and gave each to a subagent.', agent_session: 'ses-own', thread: 'Release check' });
  const other = await send({ body: 'The tide tables are next.', agent_session: 'ses-own', thread: 'Tide tables' });
  const asked = await live('ses-own');
  // Every session is asked for its list; only the switch would also tell each subagent of the Inbox.
  expect([typeof asked.subagents_seen, asked.subagents_wanted]).toEqual(['string', undefined]);
  await bridge('event', 'ses-own', { type: 'subagents', agents: crew(4, 100, [release]), steps: [step(0, 't1', 'Read', { file_path: '/w/fonts.css' }), step(1, 't2', 'Bash', { command: 'git log v2.3..main' }), step(2, 't3', 'Read', { file_path: '/w/links.md' }), step(3, 't4', 'Read', { file_path: '/w/sign.sh' })] });

  const desk = await browser.newContext({ viewport: { width: 1900, height: 1000 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}#thread=${release}`);
  const pane = page.locator('section.ib-pane').first();
  const foot = pane.locator('.ib-pfoot');
  const block = page.locator('.ib-sub.ib-rsl-pop');
  // No checklist yet: what the newest does stands where it would, and nothing else of theirs shows.
  const alone = foot.locator('[data-sub-words]');
  await expect(alone.locator('.ib-st-also')).toBeVisible();
  await expect(pane.locator('.ib-sub-marker, .ib-sub-receipt, [data-work-strip] .ib-sub-sum, .ib-work-dot')).toHaveCount(0);
  expect(await foot.innerText()).not.toMatch(/\d+ subagents?|\d+ s\b/i);
  if (shots) await page.screenshot({ path: join(shots, '1-thread.png') });
  // The thread their prompt does not name shows none.
  await page.goto(`${url}#thread=${other}`);
  await expect(page.locator('section.ib-pane').first().locator('[data-reply-button]')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.locator('section.ib-pane .ib-pfoot :is([data-sub-words], .ib-st-also)')).toHaveCount(0);
  await page.goto(`${url}#thread=${release}`);
  await alone.locator('button').click();
  await expect(block.locator('[data-co-mark="working"]')).toHaveCount(4);
  // The newest at work opens by itself. The four started in the same event, so which is newest is the server's clock.
  const opened = block.locator('[data-co-open]');
  await expect(opened).toHaveCount(1);
  const first = (await opened.getAttribute('data-subagent'))!;
  expect(['a0', 'a1', 'a2', 'a3']).toContain(first);
  const at = Number(first.slice(1));
  // Live: the next step lands with nothing pressed, in the opened one and in the foot.
  await bridge('event', 'ses-own', { type: 'subagents', steps: [{ id: first, events: [{ kind: 'tool_end', id: `t${at + 1}` }, { kind: 'tool', id: 't9', name: 'Bash', input: { command: 'bun test fonts' } }] }] });
  await expect(block.locator(`[data-subagent="${first}"] .ib-rsl-list li`)).toHaveCount(2);
  await expect(alone).toContainText('Running the tests');
  await expect(alone).not.toContainText('bun test fonts');
  // A closed one opens on a press, to its own steps; the one open before closes.
  const closed = `a${(at + 1) % 4}`;
  await block.locator(`[data-subagent="${closed}"] .ib-co-row`).click();
  await expect(block.locator(`[data-subagent="${closed}"] .ib-rsl-list li`)).toHaveCount(1);
  await expect(block.locator(`[data-subagent="${first}"] .ib-rsl-list`)).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, '2-thread-open.png') });
  await block.getByRole('searchbox').fill('Check page 100');
  await expect(block.locator('[data-subagent="a99"]')).toBeVisible();
  await expect(block.locator('[data-subagent]')).toHaveCount(1);
  await block.getByRole('button', { name: 'Close subagents' }).click();

  // The session's checklist: the words go inside it, after the step; it opens with the subagents under its steps.
  await tool('steps', { agent_session: 'ses-own', agent_host: 'claude-code', thread_id: release, steps: [{ step: 'Run the release checks', status: 'doing' }, { step: 'Write the notes', status: 'todo' }] });
  const button = foot.locator('[data-steps-button]');
  await expect(button.locator('.ib-st-also')).toContainText('Running the tests');
  await expect(alone).toHaveCount(0);
  await button.click();
  const panel = page.locator('[data-steps-panel]');
  await expect(panel.locator('.ib-stp-subs')).toContainText('Subagents');
  await expect(panel.locator('.ib-stp-subs [data-co-mark="working"]')).toHaveCount(4);
  if (shots) await page.screenshot({ path: join(shots, '3-checklist.png') });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // A phone reaches a worker beyond the first fifty, and the panel stays on the screen.
  const phone = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const small = await phone.newPage();
  await small.goto(`${url}#thread=${release}`);
  const smallButton = small.locator('section.ib-pane .ib-pfoot [data-steps-button]');
  // At 360 the words are cut first, to nothing when the step takes the room: there, never in a line of their own.
  await expect(smallButton.locator('.ib-st-also')).toContainText('Running the tests');
  for (const el of [smallButton, small.locator('section.ib-pane [data-reply-button]')]) expect(await el.evaluate((e) => e.getBoundingClientRect().right)).toBeLessThanOrEqual(360);
  if (shots) await small.screenshot({ path: join(shots, 'phone.png') });
  await smallButton.tap();
  const smallPanel = small.locator('[data-steps-panel]');
  await smallPanel.getByRole('searchbox').fill('Check page 100');
  await expect(smallPanel.locator('[data-subagent="a99"]')).toBeVisible();
  expect(await smallPanel.evaluate((e) => e.getBoundingClientRect().right)).toBeLessThanOrEqual(360);
  await phone.close();

  // The session came back without them: unfinished, so paused, never finished by guess; none works, so the words go.
  await bridge('event', 'ses-own', { type: 'subagents', agents: [] });
  await expect(foot.locator('.ib-st-also')).toHaveCount(0);
  await button.click();
  await expect(panel.locator('[data-co-group-of="stuck"]')).toBeVisible();
  await expect(panel.locator('[data-co-mark="working"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  // Finished with a report: still in the checklist's panel, and never a row in the list or the conversation.
  await bridge('event', 'ses-own', { type: 'subagents', reports: [{ id: 'a0', text: 'One stylesheet now loads the font.' }], agents: crew(0, 100, [release]) });
  await button.click();
  await panel.getByRole('searchbox').fill('Find where');
  await panel.locator('[data-subagent="a0"] .ib-co-row').click();
  await expect(panel.locator('.ib-sub-report')).toContainText('One stylesheet now loads the font.');
  await expect(pane.locator('.ib-sub-marker, .ib-sub-receipt')).toHaveCount(0);
  const listed = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads`)).json()) as { sections: { threads: unknown[] }[] };
  expect(listed.sections.flatMap((section) => section.threads)).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('with the switch on, a coordinator’s own subagents are workers in its Threads panel', async ({ browser }) => {
  test.setTimeout(150_000);
  const shots = process.env.SUBAGENT_SHOTS ? resolve(process.env.SUBAGENT_SHOTS, 'coordinator') : null;
  if (shots) mkdirSync(shots, { recursive: true });
  const { url, port, fake, tool, send, bridge, live } = startInbox('plannotator-subagents-co-', { coordinator: true, subagents: true });
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  // A coordinator's own subagents: in its Threads panel.
  await page.locator('[data-coordinator-new]').first().click();
  const compose = page.locator('dialog[data-compose]');
  await compose.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release.');
  await compose.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await compose.locator('[data-compose-send]').click();
  await expect.poll(() => fake.wakes().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const first = fake.wakes()[0]!;
  // The person's goal and the coordinator's reply, under the welcome card that is every coordinator chat's first message (#5564).
  await expect(page.locator('section.ib-pane[data-co-chat] article.ib-message:not([data-co-first])')).toHaveCount(2, { timeout: 30_000 });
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
  await expect(panel.locator('[data-subagent="a3"] .ib-sub-now')).toContainText('Subagent');
  if (shots) await page.screenshot({ path: join(shots, '7-opened.png') });
  // Every finished one can be reached, and only the ones near the view are drawn.
  await group('done').locator('.ib-co-fold').click();
  await expect(group('done').locator('li').last()).toHaveAttribute('aria-setsize', '92');
  expect(await group('done').locator('[data-subagent]').count()).toBeLessThan(92);
  await page.locator('[data-co-chat] [data-work-strip] .ib-sub-sum').click();
  await expect(panel).toBeInViewport();
  await expect(group('stuck')).toContainText('Upload the symbols');
  expect(errors).toEqual([]);
});

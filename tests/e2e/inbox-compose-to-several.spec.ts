/**
 * New message to several agents on a computer: To is one slim line however many agents it holds (the owner, on the
 * first fix's wrapped row: "Looks really bad, just stack the icons staggered like on top of each other slightly").
 * The owner's first report: with four agents in To the names were cut and each next agent was drawn over the one
 * before. Now, with more than one agent, To is one button (packages/inbox/swarm/useSwarmPicks.tsx `deskTo`): the
 * agents' marks stacked, each a little over the one before (five at most), "N agents", its Tip naming each; it opens
 * the same list, each picked agent checked. Its rows lead with the session's name, then the agent and project muted
 * (name first, the owner's pick, packages/inbox/compose/sessionNames.tsx).
 *
 * Proved in Chromium against the compiled binary, Swarm on (`PLANNOTATOR_EXPERIMENTAL=swarm`), with eight live
 * sessions (the bridge's real long-poll), each with its own label: four Claude Code sessions in one project, a Codex
 * session in another, and three more elsewhere. At 1440 × 900 and 1024 × 768 (the dialog is 680 px wide at both),
 * with four agents and with eight, the badge at rest and pressed: what each item of the To row paints meets no other
 * item's, the row is one line tall, and the Swarm badge sits on that line. With a new session in To, another agent and the model, more than one line holds: the row wraps, nothing
 * cut or drawn over anything.
 *
 * Nothing is mocked: `plannotator inbox --background` under a temp HOME and PLANNOTATOR_DATA_DIR. Build the binary
 * first (see inbox.spec.ts).
 */

import { expect, test, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_BRIDGE_POLL_PATH, INBOX_TAGS_POLL_FIELD } from '../../packages/shared/inbox/connection';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { NO_BROWSER } from '../helpers/no-browser';
import { timesShown } from './picker-time-shown';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

interface World {
  url: string;
  agent: SimAgent;
  polls: Poll[];
  fake?: FakeClaude;
  /** The data dir and the folder holding the scratch projects (harbor, fern-api, quill-docs, ledger). */
  dataDir: string;
  code: string;
}
let world: World | undefined;
const live = () => world!;

/** One live session: the bridge's long-poll, as a current connection sends it, with its label. */
class Poll {
  private stopped = false;
  private readonly loop: Promise<void>;
  constructor(
    private readonly dataDir: string,
    readonly session: string,
    readonly host: string,
    private readonly projectPath: string,
    readonly label: string,
    private readonly startedAt: number,
  ) {
    this.loop = this.run();
  }
  private async run(): Promise<void> {
    while (!this.stopped) {
      const { port, token } = JSON.parse(readFileSync(join(this.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
      const response = await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ session: this.session, host: this.host, waitMs: 1_000, [INBOX_TAGS_POLL_FIELD]: true, project_path: this.projectPath, label: this.label, started_at: this.startedAt, busy: false, idle_since: this.startedAt }),
      }).catch(() => null);
      await response?.text().catch(() => '');
    }
  }
  async stop(): Promise<void> {
    this.stopped = true;
    await this.loop;
  }
}

/** To's first, then the others in the order they are added. */
const SESSIONS = ['ses-harbor-1', 'ses-harbor-2', 'ses-fern', 'ses-harbor-3', 'ses-harbor-4', 'ses-quill', 'ses-ledger-1', 'ses-ledger-2'];

/** The live sessions: host, project, label, and how many minutes ago each started. */
const LIVE: Record<string, { host: string; project: string; label: string; ago: number }> = {
  'ses-harbor-1': { host: 'claude-code', project: 'harbor', label: 'Berth scheduler fix', ago: 80 },
  'ses-harbor-2': { host: 'claude-code', project: 'harbor', label: 'Tide window tests', ago: 70 },
  'ses-harbor-3': { host: 'claude-code', project: 'harbor', label: 'Docs sidebar', ago: 60 },
  'ses-harbor-4': { host: 'claude-code', project: 'harbor', label: 'Harbor lights', ago: 55 },
  'ses-fern': { host: 'codex', project: 'fern-api', label: 'Retry queue backoff', ago: 50 },
  'ses-quill': { host: 'claude-code', project: 'quill-docs', label: 'Glossary links', ago: 40 },
  'ses-ledger-1': { host: 'claude-code', project: 'ledger', label: 'Nightly sync retries', ago: 30 },
  'ses-ledger-2': { host: 'codex', project: 'ledger', label: 'Invoice rounding', ago: 20 },
};

/**
 * A world: the Inbox, a message from Claude Code in each of `messages`' projects, and `sessions` live.
 * `starting`: a fake `claude` on the sandbox's launch PATH and Plannotator's plugin on in its agent home, launching
 * on, so New message offers "New Claude Code session". To's list then comes in parts (Agents, Start new), every
 * running session listed (packages/inbox/compose/toMachines.ts): the four-and-eight tests pick from the plain list of
 * every session, in a world without it.
 */
async function openWorld(options: { starting: boolean; messages: readonly string[]; sessions: readonly string[] }): Promise<World> {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-compose-to-several-e2e-');
  const dataDir = join(root, 'data');
  const bin = join(root, 'bin');
  let fake: FakeClaude | undefined;
  if (options.starting) {
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(dataDir, 'agents-home', '.claude'), { recursive: true });
    writeFileSync(join(dataDir, 'agents-home', '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
    // Kept: what inboxScratch wrote (the one-time tips already seen); launching on.
    const config = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...config, inboxLaunch: { enabled: true } }));
    fake = installFakeClaude({ bin, state: join(root, 'fake-claude') });
  }
  const env = {
    PATH: fake ? `${bin}:${process.env.PATH ?? ''}` : (process.env.PATH ?? ''),
    ...(fake ? { SHELL: fake.shell, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin` } : {}),
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, '.claude'),
    CODEX_HOME: join(root, '.codex'),
    XDG_CONFIG_HOME: join(root, '.config'),
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_EXPERIMENTAL: 'swarm',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const code = join(root, 'code');
  const opened: World = { url: started.stdout.trim(), agent, polls: [], fake, dataDir, code };
  const projects = new Map(['harbor', 'fern-api', 'quill-docs', 'ledger'].map((name) => [name, scratchProject(code, name)]));
  for (const name of options.messages) await agent.send({ project_path: projects.get(name)!, subject: 'Run finished', body: 'The export streams rows now.' });
  const now = Date.now();
  for (const session of options.sessions) {
    const { host, project, label, ago } = LIVE[session]!;
    opened.polls.push(new Poll(dataDir, session, host, projects.get(project)!, label, now - ago * 60_000));
  }
  return opened;
}

/** Stops the world's sessions, its agent and any fake session started, then its Inbox and folders go. */
async function closeWorld(): Promise<void> {
  try {
    if (!world) return;
    await Promise.all(world.polls.map((poll) => poll.stop()));
    await world.agent.close().catch(() => {});
    world.fake?.stopAll();
  } finally {
    world = undefined;
    await removeInboxScratch();
  }
}

const labelOf = (session: string) => LIVE[session]!.label;

interface RowRead {
  /** Pairs of the row's items whose painted boxes meet. */
  overlaps: string[];
  /** The row's box, the dialog's, and each item's top and bottom. */
  row: { left: number; right: number; top: number; bottom: number; height: number };
  dialog: { left: number; right: number; width: number };
  lines: { name: string; top: number; bottom: number; middle: number }[];
  /** The stacked button's box: To's line. */
  stack: { top: number; bottom: number; middle: number };
  /** To's own buttons in the row (one, whatever the count), and the stacked button's marks and words. */
  toButtons: number;
  marks: number;
  words: string;
  chips: number;
  /** Add an agent's `+` in the row, pressable (the owner, 2026-12-08: it must stay however many agents are in To). */
  adds: number;
}

/** What the To row paints, item by item. */
function readRow(page: Page): Promise<RowRead> {
  return page.locator('dialog[data-compose]').evaluate((dialog) => {
    const row = dialog.querySelector('.ib-cp-to')!;
    const floats = (el: Element, top: Element) => {
      for (let up: Element | null = el; up && up !== top; up = up.parentElement) if (['absolute', 'fixed'].includes(getComputedStyle(up).position)) return true;
      return false;
    };
    // Inside a box that clips (overflow hidden), nothing paints past that box: its own box stands for it.
    const clipped = (el: Element, top: Element) => {
      for (let up = el.parentElement; up && up !== top; up = up.parentElement) if (getComputedStyle(up).overflow !== 'visible') return true;
      return false;
    };
    const items = [...row.children].filter((el) => !floats(el, row) && (el as HTMLElement).offsetWidth > 0);
    const painted = items.map((el) => {
      const own = el.getBoundingClientRect();
      if (getComputedStyle(el).overflow !== 'visible') return { el, box: { left: own.left, right: own.right, top: own.top, bottom: own.bottom } };
      const box = { left: own.left, right: own.right, top: own.top, bottom: own.bottom };
      for (const d of el.querySelectorAll('*')) {
        if (floats(d, el) || clipped(d, el)) continue;
        const r = d.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        box.left = Math.min(box.left, r.left);
        box.right = Math.max(box.right, r.right);
        box.top = Math.min(box.top, r.top);
        box.bottom = Math.max(box.bottom, r.bottom);
      }
      return { el, box };
    });
    const name = (el: Element) => (el.getAttribute('data-compose-to') ?? el.className) || el.tagName;
    const overlaps: string[] = [];
    for (let i = 0; i < painted.length; i++) {
      for (let j = i + 1; j < painted.length; j++) {
        const a = painted[i]!.box;
        const b = painted[j]!.box;
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlaps.push(`${name(painted[i]!.el)} / ${name(painted[j]!.el)}`);
      }
    }
    const stack = row.querySelector('[data-compose-to-several]');
    const sr = stack!.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    const dr = dialog.getBoundingClientRect();
    return {
      overlaps,
      row: { left: rr.left, right: rr.right, top: rr.top, bottom: rr.bottom, height: rr.height },
      dialog: { left: dr.left, right: dr.right, width: dr.width },
      stack: { top: sr.top, bottom: sr.bottom, middle: (sr.top + sr.bottom) / 2 },
      lines: painted.map(({ el, box }) => ({ name: name(el), top: box.top, bottom: box.bottom, middle: (box.top + box.bottom) / 2 })),
      toButtons: row.querySelectorAll('[data-compose-to]').length,
      marks: stack ? stack.querySelectorAll('.ib-atile').length : 0,
      words: stack?.querySelector('[data-swarm-to-count]')?.textContent ?? '',
      // An agent's mark anywhere in the row but the stack (a chip per agent).
      chips: [...row.querySelectorAll('.ib-mk')].filter((mark) => !stack?.contains(mark)).length,
      adds: [...row.querySelectorAll<HTMLButtonElement>('[data-compose-add-agent]')].filter((add) => add.getAttribute('aria-disabled') !== 'true' && !add.disabled && add.offsetWidth > 0).length,
    };
  });
}

/**
 * One line: To is the row's only line (as tall as with one agent), and every item sits on it, centred alike. The row's
 * items are compared with each other (the stack, the Swarm badge, "in <project>"); the marks inside the
 * stack are one item, each meant to sit a little over the one before.
 */
function expectOneLine(read: RowRead, what: string): void {
  expect(read.overlaps, what).toEqual([]);
  expect(read.row.height, `${what}: one line tall`).toBeLessThanOrEqual(50);
  for (const line of read.lines) {
    expect(line.top, `${what}: ${line.name} inside the row`).toBeGreaterThanOrEqual(read.row.top - 0.5);
    expect(line.bottom, `${what}: ${line.name} inside the row`).toBeLessThanOrEqual(read.row.bottom + 0.5);
  }
  const badge = read.lines.find((l) => l.name.split(' ').includes('ib-swarm-end'));
  expect(badge, `${what}: the Swarm badge in the row`).toBeTruthy();
  expect(Math.abs(badge!.middle - read.stack.middle), `${what}: the Swarm badge on To's line`).toBeLessThanOrEqual(4);
  expect(read.row.left).toBeGreaterThanOrEqual(read.dialog.left - 0.5);
  expect(read.row.right).toBeLessThanOrEqual(read.dialog.right + 0.5);
}

/** Opens To's list from the stacked button: each row leads with its session's name, the picked ones checked. */
async function expectListNamesFirst(page: Page, dialog: Locator, picked: readonly string[]): Promise<void> {
  await dialog.locator('[data-compose-to-several]').click();
  await expect(dialog.locator('[data-compose-picker]')).toBeVisible();
  const rows = await dialog.evaluate((el, sessions) => {
    // Under what To's line paints (the list has always opened over the row's bottom padding and hairline: 46 px down
    // the dialog, a row 49 px tall with To's 34 px buttons).
    const row = el.querySelector('.ib-cp-to')!;
    const line = Math.max(...[...row.children].filter((item) => !['absolute', 'fixed'].includes(getComputedStyle(item).position) && (item as HTMLElement).offsetWidth > 0).map((item) => item.getBoundingClientRect().bottom));
    const list = el.querySelector('[data-compose-picker]')!.getBoundingClientRect();
    return {
      under: list.top >= line - 0.5,
      rows: sessions.map((session) => {
        const option = el.querySelector(`[role="option"][data-compose-session="${session}"]`)!;
        // Whole: nothing of it is hidden past its box (a cut one's scrollWidth is wider than its clientWidth).
        const whole = (part: HTMLElement | null) => !!part && part.scrollWidth <= part.clientWidth;
        return {
          session,
          lead: option.querySelector('.ib-cp-oa')?.textContent ?? '',
          after: option.querySelector('.ib-cp-om')?.textContent ?? '',
          checked: !!option.querySelector('.ib-cp-check svg'),
          cut: (['.ib-cp-oa', '.ib-cp-om', '.ib-cp-os'] as const).filter((part) => !whole(option.querySelector<HTMLElement>(part))),
        };
      }),
    };
  }, SESSIONS);
  // The time shows whole or not at all (it wraps out of its one-line box), never clipped mid-glyph ("7:").
  const times = await timesShown(dialog.locator('[role="option"][data-compose-session]'));
  expect(rows.under, "the list opens under To's line").toBe(true);
  for (const row of rows.rows) {
    expect(row.lead, `${row.session} leads with its name`).toBe(labelOf(row.session));
    expect(row.after, `${row.session}: its agent and project after`).toMatch(/^(Claude Code|Codex) · (harbor|fern-api|quill-docs|ledger)$/);
    expect(row.checked, `${row.session} checked`).toBe(picked.includes(row.session));
    // Names to 20 characters ("Nightly sync retries"), so nothing is cut: the name's column is its longest name (the
    // owner, 2026-12-08: "I can't see the full names"), and "Claude Code · harbor" has the room up to the time.
    expect(row.cut, `${row.session}: its name, agent and project, and time are whole`).toEqual([]);
    expect(times[row.session], `${row.session}: its time whole`).toBe('whole');
  }
  await page.keyboard.press('Escape');
  await expect(dialog.locator('[data-compose-picker]')).toBeHidden();
}

// Every session live, two projects with a message, starting agents off: To's list is the plain list of every session.
test.describe('four agents, then eight', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async () => {
    world = await openWorld({ starting: false, messages: ['harbor', 'fern-api'], sessions: SESSIONS });
  });
  test.afterAll(closeWorld);
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
  ] as const)
    fourThenEight(width, height);

  // The owner, 2026-12-25: "I don't like where the draft saved shows up". In the To row it pushed the Swarm badge aside, or
  // made the row taller.
  test('the first save landing moves nothing in New message, and the trash beside it still has its Undo', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.goto(live().url);
    const drafted = () => page.evaluate(async () => ((await (await fetch('/api/inbox/drafts')).json()) as { drafts: { body: string }[] }).drafts.map((draft) => draft.body));
    const words = 'Write down which berths the scheduler skips.';
    await page.locator('[data-window-strip] [data-open-compose]').first().click();
    const dialog = page.locator('dialog[data-compose]');
    const to = dialog.locator('.ib-cp-to [data-compose-to]').first();
    await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
    await to.click();
    await dialog.locator(`[data-compose-session="${SESSIONS[0]}"]`).click();
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    await page.route('**/api/inbox/drafts/*', async (route) => {
      await held;
      await route.continue();
    });
    const saving = page.waitForRequest((request) => request.method() === 'POST' && request.url().includes('/api/inbox/drafts/'));
    await dialog.getByRole('textbox', { name: 'Message' }).fill(words);
    await saving;
    await expect(dialog.locator('.ib-cp-tname-in')).not.toHaveValue('');
    const places = () =>
      dialog.evaluate((el) =>
        ['.ib-cp-to', '.ib-cp-tobtn', '[data-swarm-badge]', '.ib-cp-thread', '.ib-cp-tname', '[data-compose-text]', '.ib-cp-foot', '.ib-cp-clip', '[data-compose-send]'].map((selector) => {
          const { x, y, width, height } = el.querySelector(selector)!.getBoundingClientRect();
          return [selector, x, y, width, height];
        }),
      );
    const before = await places();
    await expect(dialog.locator('.ib-cp-dsaved')).toHaveCount(0);
    answer();
    await expect(dialog.locator('.ib-cp-dsaved')).toBeVisible();
    expect(await places()).toEqual(before);

    await dialog.getByRole('button', { name: 'Delete draft' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(drafted).not.toContain(words);
    await page.locator('[data-toast-undo]').click();
    await expect.poll(drafted).toContain(words);
  });
});

function fourThenEight(width: number, height: number): void {
  test(`${width} × ${height}: four agents, then eight, in To: one line, their marks stacked, nothing drawn over anything`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(live().url);
    await page.locator('[data-window-strip] [data-open-compose]').first().click();
    const dialog = page.locator('dialog[data-compose]');
    const to = dialog.locator('.ib-cp-tobtn').first();
    await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
    await to.click();
    await dialog.locator(`[data-compose-session="${SESSIONS[0]}"]`).click();
    await expect(to).toHaveAttribute('data-compose-to', SESSIONS[0]!);
    // One agent: To's own button, its name first, and Add an agent.
    await expect(to.locator('b')).toHaveText(labelOf(SESSIONS[0]!));
    await dialog.locator('[data-compose-add-agent]').click();
    await dialog.locator(`[data-compose-session="${SESSIONS[1]}"]`).click();
    const stack = dialog.locator('.ib-cp-to [data-compose-to-several]');
    await expect(stack.locator('[data-swarm-to-count]')).toHaveText('2 agents');
    for (const session of SESSIONS.slice(2, 4)) {
      await stack.click();
      await dialog.locator(`[data-compose-session="${session}"]`).click();
    }
    await expect(stack.locator('[data-swarm-to-count]')).toHaveText('4 agents');
    const field = dialog.getByRole('textbox', { name: 'Message' });
    await field.fill('Split the berth scheduler work between you.');
    await field.blur();
    expect((await readRow(page)).dialog.width).toBeLessThanOrEqual(680.5);

    const badge = dialog.locator('[data-swarm-badge]');
    for (const pressed of [false, true]) {
      if (pressed) {
        await badge.click();
        await expect(badge).toHaveAttribute('aria-pressed', 'true');
      }
      const read = await readRow(page);
      expectOneLine(read, `four, badge ${pressed ? 'pressed' : 'at rest'}`);
      expect([read.toButtons, read.marks, read.words, read.chips, read.adds]).toEqual([1, 4, '4 agents', 0, 1]);
    }
    // Hovering the stack names every agent in a Tip.
    await stack.hover();
    const tip = page.locator('[data-pn-tooltip]');
    for (const session of SESSIONS.slice(0, 4)) await expect(tip).toContainText(labelOf(session));
    await page.mouse.move(0, 0);
    await expectListNamesFirst(page, dialog, SESSIONS.slice(0, 4));

    // Eight (Swarm on): the fifth from the stack's own list, the rest with the `+`, which stays pressable while another
    // agent is running. Still one line, five marks, the count says the rest.
    await stack.click();
    await dialog.locator(`[data-compose-session="${SESSIONS[4]}"]`).click();
    await expect(stack.locator('[data-swarm-to-count]')).toHaveText('5 agents');
    for (const session of SESSIONS.slice(5)) {
      expect((await readRow(page)).adds, `the + pressable before ${session}`).toBe(1);
      await dialog.locator('[data-compose-add-agent]').click();
      await dialog.locator(`[data-compose-session="${session}"]`).click();
    }
    await expect(stack.locator('[data-swarm-to-count]')).toHaveText('8 agents');
    const eight = await readRow(page);
    expectOneLine(eight, 'eight');
    // Every running agent is in To: the `+` stays beside it, disabled (focusable, `aria-disabled`), and says why.
    expect([eight.toButtons, eight.marks, eight.words, eight.chips, eight.adds]).toEqual([1, 5, '8 agents', 0, 0]);
    const add = dialog.locator('[data-compose-add-agent]');
    await expect(add).toBeVisible();
    await expect(add).toHaveAttribute('aria-disabled', 'true');
    await expect(add).toHaveAccessibleName('Add an agent. No other agent is running.');
    await expectListNamesFirst(page, dialog, SESSIONS);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
}

// A new session in To with another agent, Swarm on, the owner's case (2026-12-17: "Creating a swarm is completely
// busted"): the name field, the stack, its `+`, the badge, "in harbor" and the model are more than the dialog's 680 px
// hold. They were crushed onto one line: the name cut to "Ne…", the stack's marks clipped under its edge, the `+`
// pressed against it. Now the row wraps: "in harbor" and the model go to the next line, To and its `+` stay together,
// and nothing is cut; "in" starts under the agent's icon. Its own world: starting agents on, harbor the one project with a message, two sessions there.
test.describe('a new session in To', () => {
  test.beforeAll(async () => {
    world = await openWorld({ starting: true, messages: ['harbor'], sessions: SESSIONS.slice(0, 2) });
  });
  test.afterAll(closeWorld);

  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
  ] as const)
    test(`${width} × ${height}: a new session and another agent in To, Swarm on: nothing crushed, the row wraps instead`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await page.goto(live().url);
      await page.locator('[data-window-strip] [data-open-compose]').first().click();
      const dialog = page.locator('dialog[data-compose]');
      const to = dialog.locator('.ib-cp-to [data-compose-to]').first();
      await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
      await to.click();
      const start = dialog.locator('[data-compose-start="claude-code"]').first();
      await expect(start).toBeVisible({ timeout: 20_000 });
      await start.click();
      await expect(dialog.locator('.ib-cp-to [data-compose-to="start"]')).toBeVisible();
      await dialog.locator('[data-compose-add-agent]').click();
      await dialog.locator(`[data-compose-session="${SESSIONS[1]}"]`).click();
      const stack = dialog.locator('.ib-cp-to [data-compose-to-several]');
      await expect(stack.locator('[data-swarm-to-count]')).toHaveText('2 agents');
      const badge = dialog.locator('[data-swarm-badge]');
      for (const pressed of [false, true]) {
        if (pressed) {
          await badge.click();
          await expect(badge).toHaveAttribute('aria-pressed', 'true');
        }
        const what = `badge ${pressed ? 'pressed' : 'at rest'}`;
        const read = await readCrowd(page);
        // The unnamed field shows its placeholder whole ("New Claude Code session"), never "Ne…".
        expect(read.name.shown, `${what}: the name's width`).toBeGreaterThanOrEqual(read.name.needs - 1);
        expect(read.overlaps, `${what}: nothing drawn over anything`).toEqual([]);
        expect(read.clippedMarks, `${what}: every mark in the stack whole`).toBe(0);
        expect(read.stackWords, `${what}: the stack's words whole`).toBe(true);
        expect(Math.min(read.add.width, read.add.height), `${what}: the + a real target`).toBeGreaterThanOrEqual(28);
        expect(Math.abs(read.add.middle - read.stack.middle), `${what}: the + beside the stack`).toBeLessThanOrEqual(2);
        expect(read.startin.top, `${what}: "in harbor" on the next line`).toBeGreaterThanOrEqual(read.stack.bottom - 0.5);
        // The owner, on two lines: "Sure but align it". Line 2's first word starts under line 1's agent's icon.
        expect(Math.abs(read.lineTwo - read.lineOne), `${what}: "in" under the agent's icon`).toBeLessThanOrEqual(0.5);
        expect(read.inside, `${what}: everything inside the dialog`).toBe(true);
      }
      // The `+` opens its list under the row's last line, inside the window.
      await dialog.locator('[data-compose-add-agent]').click();
      const list = dialog.locator('[data-compose-picker]');
      await expect(list).toBeVisible();
      const placed = await dialog.evaluate((el) => {
        const row = el.querySelector('.ib-cp-to')!.getBoundingClientRect();
        const box = el.querySelector('[data-compose-picker]')!.getBoundingClientRect();
        const d = el.getBoundingClientRect();
        return { under: box.top >= row.bottom - 4, inside: box.left >= d.left && box.right <= d.right && box.bottom <= window.innerHeight };
      });
      expect(placed).toEqual({ under: true, inside: true });
      await page.keyboard.press('Escape');
      await expect(list).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });
});

/** The To row's pieces as painted: the name field, the stack and its marks, the `+`, the badge, "in <project>". */
function readCrowd(page: Page) {
  return page.locator('dialog[data-compose]').evaluate((dialog) => {
    const row = dialog.querySelector('.ib-cp-to')!;
    const one = (selector: string) => row.querySelector<HTMLElement>(selector)!;
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, middle: (r.top + r.bottom) / 2 };
    };
    const input = one('input[data-compose-start-name]');
    const font = getComputedStyle(input);
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
    const pad = parseFloat(font.paddingLeft) + parseFloat(font.paddingRight);
    const parts = { name: one('.ib-cp-namebox'), stack: one('[data-compose-to-several]'), add: one('[data-compose-add-agent]'), badge: one('[data-swarm-badge]'), startin: one('.ib-cp-startin') };
    const boxes = Object.entries(parts).map(([name, el]) => ({ name, b: box(el) }));
    const overlaps: string[] = [];
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!.b;
        const c = boxes[j]!.b;
        if (a.left < c.right - 0.5 && c.left < a.right - 0.5 && a.top < c.bottom - 0.5 && c.top < a.bottom - 0.5) overlaps.push(`${boxes[i]!.name} / ${boxes[j]!.name}`);
      }
    const stack = box(parts.stack);
    const clippedMarks = [...parts.stack.querySelectorAll('.ib-atile')].filter((t) => {
      const m = box(t);
      return m.left < stack.left - 0.5 || m.right > stack.right + 0.5;
    }).length;
    const words = parts.stack.querySelector<HTMLElement>('[data-swarm-to-count]')!;
    const d = box(dialog);
    return {
      name: { shown: box(input).width, needs: Math.min(ctx.measureText(input.placeholder).width + pad, parseFloat(getComputedStyle(parts.name).maxWidth)) },
      overlaps,
      clippedMarks,
      stackWords: words.scrollWidth <= words.clientWidth + 0.5,
      add: box(parts.add),
      stack,
      startin: box(parts.startin),
      lineOne: box(one('.ib-cp-tomark')).left,
      lineTwo: box(one('.ib-cp-in')).left,
      inside: boxes.every(({ b }) => b.left >= d.left - 0.5 && b.right <= d.right + 0.5),
    };
  });
}

// Three sessions with one name, one agent and one project, each in its own linked git worktree of harbor: the Inbox
// files all three under harbor, so only the worktree's folder name tells them apart (packages/inbox/compose/
// sessionApart.ts). Its own world: starting agents off (the plain list), no session but these three.
const TWIN_NAME = 'Crane telemetry backfill review';
const LONG_TREE = 'crane-telemetry-backfill-for-berths';
const TWIN_TREES: Record<string, string> = { 'ses-twin-a': 'fix-a', 'ses-twin-b': 'fix-b', 'ses-twin-long': LONG_TREE };

test.describe('twins in two worktrees', () => {
  test.beforeAll(async () => {
    world = await openWorld({ starting: false, messages: ['harbor'], sessions: [] });
    const harbor = join(world.code, 'harbor');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Charlie Dunn', GIT_AUTHOR_EMAIL: 'charlie@example.com', GIT_COMMITTER_NAME: 'Charlie Dunn', GIT_COMMITTER_EMAIL: 'charlie@example.com' };
    const git = (...args: string[]) => {
      const run = spawnSync('git', args, { cwd: harbor, env, encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
    };
    git('commit', '--allow-empty', '-qm', 'init');
    const now = Date.now();
    for (const [i, [session, tree]] of Object.entries(TWIN_TREES).entries()) {
      git('worktree', 'add', '-q', join(world.code, 'harbor-trees', tree), '-b', tree);
      world.polls.push(new Poll(world.dataDir, session, 'claude-code', join(world.code, 'harbor-trees', tree), TWIN_NAME, now - (80 - i * 10) * 60_000));
    }
  });
  test.afterAll(closeWorld);

  test("1024 × 768: twins in To's list each end with their worktree's name, whole when it fits, else cut with its own …, nothing over the time or the check", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(live().url);
    await page.locator('[data-window-strip] [data-open-compose]').first().click();
    const dialog = page.locator('dialog[data-compose]');
    const to = dialog.locator('.ib-cp-tobtn').first();
    await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
    await to.click();
    for (const session of Object.keys(TWIN_TREES)) await expect(dialog.locator(`[role="option"][data-compose-session="${session}"] [data-compose-apart]`)).toBeVisible({ timeout: 20_000 });
    const rows = await dialog.evaluate(
      (el, sessions) =>
        sessions.map((session) => {
          const option = el.querySelector(`[role="option"][data-compose-session="${session}"]`)!;
          const part = (selector: string) => option.querySelector<HTMLElement>(selector)!;
          const [muted, tail, time, check] = ['.ib-cp-om', '.ib-cp-omt', '.ib-cp-os', '.ib-cp-check'].map(part) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
          const box = (e: HTMLElement) => e.getBoundingClientRect();
          return {
            session,
            muted: muted.textContent ?? '',
            tail: tail.textContent ?? '',
            // Whole: nothing of the worktree's name is hidden past its own box.
            whole: tail.scrollWidth <= tail.clientWidth,
            ellipsis: getComputedStyle(tail).textOverflow === 'ellipsis' && getComputedStyle(tail).overflow === 'hidden',
            // Its own box inside the muted part's: its "…" is painted, never clipped by the box around it.
            inside: box(tail).left >= box(muted).left - 0.5 && box(tail).right <= box(muted).right + 0.5,
            clearOfTime: box(muted).right <= box(time).left + 0.5,
            clearOfCheck: box(time).right <= box(check).left + 0.5,
          };
        }),
      Object.keys(TWIN_TREES),
    );
    expect(new Set(rows.map((row) => row.muted)).size, 'the twins read apart').toBe(rows.length);
    for (const row of rows) {
      const tree = TWIN_TREES[row.session]!;
      expect(row.muted, `${row.session}: its agent and project, then its worktree`).toBe(`Claude Code · harbor · ${tree}`);
      expect(row.tail, `${row.session}: the worktree's name in its own part`).toBe(` · ${tree}`);
      expect(row.inside, `${row.session}: the worktree's name inside the muted part`).toBe(true);
      expect(row.clearOfTime, `${row.session}: nothing drawn over the time`).toBe(true);
      expect(row.clearOfCheck, `${row.session}: nothing drawn over the check`).toBe(true);
      // A short one fits whole ("Claude Code · harbor" has room); the long one is cut with its own "…" (it was clipped hard).
      if (tree === LONG_TREE) expect([row.whole, row.ellipsis], `${row.session}: cut with "…"`).toEqual([false, true]);
      else expect(row.whole, `${row.session}: its worktree's name whole`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog.locator('[data-compose-picker]')).toBeHidden();
  });
});

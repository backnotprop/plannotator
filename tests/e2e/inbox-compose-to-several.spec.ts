/**
 * New message to several agents on a computer: no agent in To is drawn over another (the owner's report: with four
 * agents in To, three of them Claude Code sessions, the names were cut, "Claude Cod", "Grok Bo", and each next agent's
 * mark and name sat on the end of the one before; the last two "Claude Code" lay on top of each other).
 *
 * The cause was a one-line To row: every agent's button could shrink to nothing while its mark and name could not,
 * so they spilled out of it over the next button. The row now wraps when it holds more than one agent
 * (packages/inbox/swarm/swarm.css), as it does for a new session's name.
 *
 * Proved in Chromium against the compiled binary, Swarm on (`PLANNOTATOR_EXPERIMENTAL=swarm`), with four live
 * sessions (the bridge's real long-poll): three Claude Code sessions in one project, each with its own label, and a
 * Codex session in another. At 1440 × 900 and 1024 × 768, with the badge at rest and pressed, and the draft's saved
 * line showing: what each item of the To row paints (its own box, its marks and words; the badge's sparkles float
 * and are not counted) meets no other item's, every agent's name is whole, and the row stays inside the dialog.
 *
 * Nothing is mocked: `plannotator inbox --background` under a temp HOME and PLANNOTATOR_DATA_DIR. Build the binary
 * first (see inbox.spec.ts).
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_BRIDGE_POLL_PATH, INBOX_TAGS_POLL_FIELD } from '../../packages/shared/inbox/connection';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

interface World {
  root: string;
  dataDir: string;
  url: string;
  agent: SimAgent;
  polls: Poll[];
}
let world: World;

/** One live session: the bridge's long-poll, as a current connection sends it, with its label. */
class Poll {
  private stopped = false;
  private readonly loop: Promise<void>;
  constructor(
    readonly session: string,
    readonly host: string,
    private readonly projectPath: string,
    private readonly label: string,
    private readonly startedAt: number,
  ) {
    this.loop = this.run();
  }
  private async run(): Promise<void> {
    while (!this.stopped) {
      const { port, token } = JSON.parse(readFileSync(join(world.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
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

/** To's first, then the three others in the order they are added. */
const SESSIONS = ['ses-harbor-1', 'ses-harbor-2', 'ses-fern', 'ses-harbor-3'];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-compose-to-several-e2e-');
  const dataDir = join(root, 'data');
  const env = {
    PATH: process.env.PATH ?? '',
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
  world = { root, dataDir, url: started.stdout.trim(), agent, polls: [] };
  const harbor = scratchProject(join(root, 'code'), 'harbor');
  const fern = scratchProject(join(root, 'code'), 'fern-api');
  for (const project of [harbor, fern]) await agent.send({ project_path: project, subject: 'Run finished', body: 'The export streams rows now.' });
  const now = Date.now();
  world.polls.push(
    new Poll('ses-harbor-1', 'claude-code', harbor, 'Berth scheduler fix', now - 50 * 60_000),
    new Poll('ses-harbor-2', 'claude-code', harbor, 'Tide window tests', now - 40 * 60_000),
    new Poll('ses-harbor-3', 'claude-code', harbor, 'Docs sidebar', now - 30 * 60_000),
    new Poll('ses-fern', 'codex', fern, 'Retry queue backoff', now - 20 * 60_000),
  );
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await Promise.all(world.polls.map((poll) => poll.stop()));
    await world.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

interface RowRead {
  /** Pairs of the row's items whose painted boxes meet. */
  overlaps: string[];
  /** Agents whose name is cut or spills out of its button. */
  cutNames: string[];
  /** The row's left and right against the dialog's. */
  row: { left: number; right: number };
  dialog: { left: number; right: number };
  agents: number;
}

/** What the To row paints, item by item. */
function readRow(page: Page): Promise<RowRead> {
  return page.locator('dialog[data-compose]').evaluate((dialog) => {
    const row = dialog.querySelector('.ib-cp-to')!;
    const floats = (el: Element, top: Element) => {
      for (let up: Element | null = el; up && up !== top; up = up.parentElement) if (['absolute', 'fixed'].includes(getComputedStyle(up).position)) return true;
      return false;
    };
    const items = [...row.children].filter((el) => !floats(el, row));
    const painted = items.map((el) => {
      const own = el.getBoundingClientRect();
      if (getComputedStyle(el).overflow !== 'visible') return { el, box: { left: own.left, right: own.right, top: own.top, bottom: own.bottom } };
      const box = { left: own.left, right: own.right, top: own.top, bottom: own.bottom };
      for (const d of el.querySelectorAll('*')) {
        if (floats(d, el)) continue;
        const r = d.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        box.left = Math.min(box.left, r.left);
        box.right = Math.max(box.right, r.right);
        box.top = Math.min(box.top, r.top);
        box.bottom = Math.max(box.bottom, r.bottom);
      }
      return { el, box };
    });
    const name = (el: Element) => (el.getAttribute('data-compose-also') ?? el.getAttribute('data-compose-to') ?? el.className) || el.tagName;
    const overlaps: string[] = [];
    for (let i = 0; i < painted.length; i++) {
      for (let j = i + 1; j < painted.length; j++) {
        const a = painted[i]!.box;
        const b = painted[j]!.box;
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlaps.push(`${name(painted[i]!.el)} / ${name(painted[j]!.el)}`);
      }
    }
    const buttons = [...row.querySelectorAll('[data-compose-to], [data-compose-also]')];
    const cutNames = buttons.flatMap((button) => {
      const b = button.querySelector('b') as HTMLElement | null;
      if (!b) return [name(button)];
      const own = button.getBoundingClientRect();
      const r = b.getBoundingClientRect();
      return b.scrollWidth > b.clientWidth + 0.5 || r.right > own.right + 0.5 || r.left < own.left - 0.5 ? [name(button)] : [];
    });
    const rr = row.getBoundingClientRect();
    const dr = dialog.getBoundingClientRect();
    return { overlaps, cutNames, row: { left: rr.left, right: rr.right }, dialog: { left: dr.left, right: dr.right }, agents: buttons.length };
  });
}

for (const [width, height] of [
  [1440, 900],
  [1024, 768],
] as const) {
  test(`${width} × ${height}: four agents in To, three of them Claude Code, none drawn over another`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(world.url);
    await page.locator('.ib-side [data-open-compose]').first().click();
    const dialog = page.locator('dialog[data-compose]');
    const to = dialog.locator('.ib-cp-tobtn').first();
    await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
    await to.click();
    await dialog.locator(`[data-compose-session="${SESSIONS[0]}"]`).click();
    await expect(to).toHaveAttribute('data-compose-to', SESSIONS[0]!);
    for (const session of SESSIONS.slice(1)) {
      await dialog.locator('[data-compose-add-agent]').click();
      await dialog.locator(`[data-compose-session="${session}"]`).click();
      await expect(dialog.locator(`[data-compose-also="${session}"]`)).toBeVisible();
    }
    const field = dialog.getByRole('textbox', { name: 'Message' });
    await field.fill('Split the berth scheduler work between you.');
    // The quiet save's line is in the row too, at its end.
    await expect(dialog.locator('.ib-cp-dsaved')).toBeVisible({ timeout: 10_000 });
    await field.blur();

    const badge = dialog.locator('[data-swarm-badge]');
    for (const pressed of [false, true]) {
      if (pressed) {
        await badge.click();
        await expect(badge).toHaveAttribute('aria-pressed', 'true');
      }
      const read = await readRow(page);
      expect(read.agents, 'To and its three others').toBe(4);
      expect(read.overlaps, `badge ${pressed ? 'pressed' : 'at rest'}`).toEqual([]);
      expect(read.cutNames, `badge ${pressed ? 'pressed' : 'at rest'}`).toEqual([]);
      expect(read.row.left).toBeGreaterThanOrEqual(read.dialog.left - 0.5);
      expect(read.row.right).toBeLessThanOrEqual(read.dialog.right + 0.5);
    }
    // Add an agent's list opens under the row's last line: it covers neither the agents nor the `+` that opened it.
    await dialog.locator('[data-compose-add-agent]').click();
    await expect(dialog.locator('[data-compose-picker]')).toBeVisible();
    const covered = await dialog.evaluate((el) => {
      const list = el.querySelector('[data-compose-picker]')!.getBoundingClientRect();
      return [...el.querySelectorAll('.ib-cp-to [data-compose-to], .ib-cp-to [data-compose-also], .ib-cp-to [data-compose-add-agent]')]
        .filter((item) => item.getBoundingClientRect().bottom > list.top + 0.5)
        .map((item) => item.getAttribute('data-compose-also') ?? item.getAttribute('data-compose-to') ?? 'Add an agent');
    });
    expect(covered).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog.locator('[data-compose-picker]')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
}

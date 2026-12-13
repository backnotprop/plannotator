/**
 * Session labels in the To picker (approval `.product/approved/inbox-session-label/`,
 * issue #2450), on the compiled binary. Ten live sessions of one project, the
 * approved pictures' fixture: most labelled, a 60-character Latin label, a CJK
 * label on Pi, two with none. Nothing is mocked: `plannotator inbox --background`
 * under a temp HOME and PLANNOTATOR_DATA_DIR, and each session is the bridge's
 * real long-poll with a `label`. No real agent runs.
 *
 * At 1440 px (and in the Board's New card at 390 px, which keeps this picker):
 *  - name first (the owner's pick, 2026-12-07): a labelled row leads with its
 *    label, its agent and project muted after it in one column; every row keeps
 *    its mark right against its name, on one line (an agent's name whole, a long
 *    label cut with "…", whole in its tooltip);
 *  - a row with no label keeps its words and its folder;
 *  - To is one line, label then project, and a label never wraps it.
 * At 390 and 320 px New message's To is a pill in the foot's row and its list a
 * bottom sheet (approval "inbox-phone-composer-picker"):
 *  - a row leads with the session's label (one line, cut with "…") and names
 *    its agent and project under it, never cut (that line wraps); a row with no label
 *    leads with its agent;
 *  - the pill says the label on one line, cut with "…", clear of Send, and its
 *    accessible name says the label and the project whole.
 * Then: the filter finds a label, Latin or CJK; a label that changes or clears
 * reaches an open picker and To; the Board's New card, which shares the picker,
 * still opens and picks.
 *
 * Build the binary first (see inbox.spec.ts). SESSION_LABEL_SHOTS_DIR: where to
 * write the full-window PNGs (none when unset).
 */

import { expect, test, type Browser, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_BRIDGE_POLL_PATH } from '../../packages/shared/inbox/connection';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { E2E_LAUNCH_OFF, inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { timesShown } from './picker-time-shown';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = process.env.SESSION_LABEL_SHOTS_DIR ? resolve(process.env.SESSION_LABEL_SHOTS_DIR) : null;

/** Exactly 60 characters: the cap. */
const LONG = 'Rework billing export so very large CSV files stream to disk';
const CJK = '冲突筛查圆桌 · kelu';
/** 60 CJK characters: twice the width of LONG, with no space to break at. */
const LONG_CJK = '冲突筛查圆桌会议纪要与下一步行动清单汇总整理并同步给所有参与方确认后归档到项目知识库供后续查阅和复盘使用的完整版本草稿版';

const SESSIONS: { session: string; host: string; label?: string }[] = [
  { session: 'ses-stripe', host: 'claude-code', label: 'Stripe webhook retries' },
  { session: 'ses-plain-1', host: 'claude-code' },
  { session: 'ses-long', host: 'claude-code', label: LONG },
  { session: 'ses-plain-2', host: 'claude-code' },
  { session: 'ses-cjk', host: 'pi', label: CJK },
  { session: 'ses-flaky', host: 'claude-code', label: 'Flaky checkout e2e' },
  { session: 'ses-release', host: 'claude-code', label: 'Release notes' },
  { session: 'ses-login', host: 'claude-code', label: 'Fix login redirect' },
  { session: 'ses-docs', host: 'pi', label: 'Docs pass' },
  { session: 'ses-auth', host: 'claude-code', label: 'Migrate auth tokens' },
];

interface World {
  root: string;
  dataDir: string;
  url: string;
  agent: SimAgent;
  polls: Map<string, Poll>;
}

let world: World;

/** One live session: the bridge's long-poll. `label` is read for every poll, as a connection does. */
class Poll {
  private stopped = false;
  private readonly loop: Promise<void>;
  constructor(
    readonly session: string,
    readonly host: string,
    public label: string | undefined,
    private readonly projectPath: string,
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
        body: JSON.stringify({ session: this.session, host: this.host, waitMs: 500, project_path: this.projectPath, started_at: this.startedAt, busy: false, idle_since: this.startedAt, ...(this.label === undefined ? {} : { label: this.label }) }),
      }).catch(() => null);
      await response?.text().catch(() => '');
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.loop;
  }
}

async function shot(page: Page, name: string): Promise<void> {
  if (!shotsDir) return;
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shotsDir, `${name}.png`) });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });
  const root = inboxScratch('plannotator-session-label-e2e-');
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxBoard: true, inboxBoardIntro: { shownAt: new Date().toISOString() } }));
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  world = { root, dataDir, url: started.stdout.trim(), agent, polls: new Map() };
  const project = scratchProject(join(root, 'src'), 'ai-collab');
  await agent.send({ project_path: project, subject: 'Run finished', body: 'The export streams rows now.' });
  const now = Date.now();
  SESSIONS.forEach(({ session, host, label }, i) => world.polls.set(session, new Poll(session, host, label, project, now - i * 60_000)));
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await Promise.all([...world.polls.values()].map((poll) => poll.stop()));
    await world.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const options = (dialog: Locator) => dialog.locator('[role="listbox"] > [role="option"]');

/** Opens New message with the picker open, all ten sessions in it. */
async function openPicker(page: Page, phone: boolean): Promise<Locator> {
  await page.locator(phone ? '.ib-lhead [data-open-compose]' : '.ib-side [data-open-compose]').first().click();
  const dialog = page.locator('dialog[data-compose]');
  // A phone's To is the pill in the foot's row, and its list a bottom sheet.
  const to = dialog.locator(phone ? '.ib-cp-foot [data-compose-to]' : '.ib-cp-tobtn');
  await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
  await to.click();
  await expect(options(dialog)).toHaveCount(SESSIONS.length, { timeout: 20_000 });
  return dialog;
}

interface RowFacts {
  session: string;
  height: number;
  markGap: number;
  nameOneLine: boolean;
  nameWhole: boolean;
  /** A computer's row led by the session's name (name first, the owner 2026-12-07): its name is the label. */
  named: boolean;
  nameText: string;
  nameWhiteSpace: string;
  nameOverflow: string;
  labelLeft: number;
  labelText: string;
  labelCut: boolean;
  labelWhiteSpace: string;
  labelHeight: number;
  lineHeight: number;
  rowRight: number;
  folderWidth: number;
}

/** Every number the checks below need, one row at a time. */
function rowFacts(dialog: Locator): Promise<RowFacts[]> {
  return options(dialog).evaluateAll((rows) =>
    rows.map((row) => {
      const mark = row.querySelector('.ib-mk')!.getBoundingClientRect();
      const name = row.querySelector<HTMLElement>('.ib-cp-oa')!;
      const label = row.querySelector<HTMLElement>('.ib-cp-op')!;
      const inner = row.querySelector<HTMLElement>('.ib-cp-ol') ?? label;
      const folder = row.querySelector<HTMLElement>('.ib-cp-of');
      const style = getComputedStyle(label);
      return {
        session: row.getAttribute('data-compose-session')!,
        height: row.getBoundingClientRect().height,
        markGap: name.getBoundingClientRect().left - mark.right,
        nameOneLine: name.getBoundingClientRect().height < parseFloat(getComputedStyle(name).fontSize) * 2,
        nameWhole: name.scrollWidth <= name.clientWidth,
        named: row.hasAttribute('data-compose-named'),
        nameText: name.textContent ?? '',
        nameWhiteSpace: getComputedStyle(name).whiteSpace,
        nameOverflow: getComputedStyle(name).textOverflow,
        labelLeft: label.getBoundingClientRect().left,
        labelText: label.textContent ?? '',
        labelCut: inner.scrollWidth > inner.clientWidth,
        labelWhiteSpace: getComputedStyle(inner).whiteSpace,
        labelHeight: label.getBoundingClientRect().height,
        lineHeight: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
        rowRight: row.getBoundingClientRect().right,
        folderWidth: folder ? folder.getBoundingClientRect().width : 0,
      };
    }),
  );
}

/** What holds for every row at every width: the mark against the name, the name on one line and whole, the label on one line. */
function expectCleanRows(rows: RowFacts[], width: number): void {
  expect(rows).toHaveLength(SESSIONS.length);
  for (const row of rows) {
    expect(row.markGap, `${row.session}: the mark sits against the name`).toBeLessThanOrEqual(10.5);
    expect(row.markGap, `${row.session}: the mark and the name do not touch`).toBeGreaterThanOrEqual(4);
    expect(row.nameOneLine, `${row.session}: the name is on one line`).toBe(true);
    // An agent's name is whole; a session's name that leads its row is cut with "…" when it is long, never wrapped.
    if (row.named) expect([row.nameWhiteSpace, row.nameOverflow], row.session).toEqual(['nowrap', 'ellipsis']);
    else expect(row.nameWhole, `${row.session}: the name is whole`).toBe(true);
    expect(row.rowRight, row.session).toBeLessThanOrEqual(width);
  }
  for (const row of rows.filter((candidate) => SESSIONS.find((session) => session.session === candidate.session)?.label)) {
    expect(row.labelWhiteSpace, `${row.session}: a label never wraps`).toBe('nowrap');
    expect(row.labelHeight, `${row.session}: a label is one line`).toBeLessThan(row.lineHeight * 1.5);
  }
}

const toLine = (dialog: Locator) =>
  dialog.evaluate((el) => {
    const row = el.querySelector('.ib-cp-to')!;
    const button = row.querySelector('.ib-cp-tobtn')!;
    const detail = button.querySelector<HTMLElement>('.ib-cp-tod')!;
    const chevron = button.querySelector(':scope > svg.ib-ic:last-child')!;
    const lineHeight = parseFloat(getComputedStyle(detail).lineHeight);
    return {
      agent: button.querySelector('b')!.textContent,
      detail: detail.textContent,
      name: button.getAttribute('aria-label'),
      detailHeight: detail.getBoundingClientRect().height,
      lineHeight,
      rowBottom: row.getBoundingClientRect().bottom,
      rowRight: row.getBoundingClientRect().right,
      detailBottom: detail.getBoundingClientRect().bottom,
      chevronRight: chevron.getBoundingClientRect().right,
      detailRight: detail.getBoundingClientRect().right,
      chevronLeft: chevron.getBoundingClientRect().left,
      labelCut: [detail, ...detail.querySelectorAll<HTMLElement>('[data-cut]')].some((part) => part.scrollWidth > part.clientWidth + 0.5),
    };
  });

function expectOneLineTo(line: Awaited<ReturnType<typeof toLine>>): void {
  expect(line.detailHeight).toBeLessThan(line.lineHeight * 1.5);
  expect(line.detailBottom).toBeLessThanOrEqual(line.rowBottom);
  expect(line.detailRight).toBeLessThanOrEqual(line.chevronLeft + 0.5);
  expect(line.chevronRight).toBeLessThanOrEqual(line.rowRight);
}

async function pick(dialog: Locator, session: string, to = '.ib-cp-tobtn'): Promise<void> {
  await dialog.locator(`[data-compose-session="${session}"]`).click();
  await expect(dialog.locator(to)).toHaveAttribute('data-compose-to', session);
}

/** A phone's To: the pill in the foot's row. */
const PILL = '.ib-cp-foot [data-compose-to]';

interface SheetRowFacts {
  session: string;
  labelled: boolean;
  markGap: number;
  titleLeft: number;
  title: string;
  titleCut: boolean;
  titleOneLine: boolean;
  titleWhiteSpace: string;
  titleOverflow: string;
  detail: string;
  detailCut: boolean;
  projectWhole: boolean;
  rowLeft: number;
  rowRight: number;
}

/** A phone's sheet, one row at a time: the title (the label, else the agent) and the line under it. */
function sheetRowFacts(dialog: Locator): Promise<SheetRowFacts[]> {
  return dialog.locator('[data-compose-to-sheet] [role="listbox"] > [role="option"]').evaluateAll((rows) =>
    rows.map((row) => {
      const mark = row.querySelector('.ib-sheet-mark')!.getBoundingClientRect();
      const title = row.querySelector<HTMLElement>('.ib-sheet-t')!;
      const detail = row.querySelector<HTMLElement>('.ib-sheet-d')!;
      const oneLine = (el: HTMLElement) => el.getBoundingClientRect().height < (parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3) * 1.5;
      // Where the project's own letters end, against the end of the line that holds them.
      const text = detail.firstChild as Text;
      const at = (text.data ?? '').indexOf('ai-collab');
      const range = document.createRange();
      if (at >= 0) {
        range.setStart(text, at);
        range.setEnd(text, at + 'ai-collab'.length);
      }
      return {
        session: row.getAttribute('data-compose-session')!,
        labelled: row.hasAttribute('data-session-label'),
        markGap: title.getBoundingClientRect().left - mark.right,
        titleLeft: title.getBoundingClientRect().left,
        title: title.textContent ?? '',
        titleCut: title.scrollWidth > title.clientWidth,
        titleOneLine: oneLine(title),
        titleWhiteSpace: getComputedStyle(title).whiteSpace,
        titleOverflow: getComputedStyle(title).textOverflow,
        detail: detail.textContent ?? '',
        detailCut: detail.scrollWidth > detail.clientWidth + 0.5,
        projectWhole: at >= 0 && range.getBoundingClientRect().right <= detail.getBoundingClientRect().right + 0.5,
        rowLeft: row.getBoundingClientRect().left,
        rowRight: row.getBoundingClientRect().right,
      };
    }),
  );
}

/** A phone's pill: what it says, on one line, in the foot's row and clear of Send. */
const pillFacts = (dialog: Locator) =>
  dialog.evaluate((el) => {
    const foot = el.querySelector('.ib-cp-foot')!.getBoundingClientRect();
    const pill = el.querySelector('.ib-cp-foot [data-compose-to]')!;
    const words = pill.querySelector<HTMLElement>('.ib-apill-n')!;
    const chevron = pill.querySelector(':scope > svg.ib-apill-c')!.getBoundingClientRect();
    const send = el.querySelector('.ib-cp-foot [data-compose-send]')!.getBoundingClientRect();
    const box = pill.getBoundingClientRect();
    return {
      words: words.textContent,
      name: pill.getAttribute('aria-label'),
      wordsCut: words.scrollWidth > words.clientWidth,
      whiteSpace: getComputedStyle(words).whiteSpace,
      overflow: getComputedStyle(words).textOverflow,
      height: box.height,
      footHeight: foot.height,
      inFoot: box.top >= foot.top - 0.5 && box.bottom <= foot.bottom + 0.5 && box.left >= foot.left - 0.5,
      wordsRight: words.getBoundingClientRect().right,
      chevronLeft: chevron.left,
      chevronRight: chevron.right,
      right: box.right,
      sendLeft: send.left,
      sendRight: send.right,
      windowWidth: document.documentElement.clientWidth,
    };
  });

function expectOneLinePill(pill: Awaited<ReturnType<typeof pillFacts>>): void {
  // One line: the pill is its 36 px, and so the foot is one row.
  expect(pill.height).toBeCloseTo(36, 0);
  expect(pill.footHeight).toBeLessThanOrEqual(56);
  expect(pill.whiteSpace).toBe('nowrap');
  expect(pill.overflow).toBe('ellipsis');
  expect(pill.inFoot).toBe(true);
  expect(pill.wordsRight).toBeLessThanOrEqual(pill.chevronLeft + 0.5);
  expect(pill.chevronRight).toBeLessThanOrEqual(pill.right + 0.5);
  expect(pill.right).toBeLessThanOrEqual(pill.sendLeft + 0.5);
  expect(pill.sendRight).toBeLessThanOrEqual(pill.windowWidth);
}

test('a desktop window: labels in one column, the folder kept, To one line, the filter', async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(world.url);
    const dialog = await openPicker(page, false);
    const rows = await rowFacts(dialog);
    expectCleanRows(rows, 1440);
    const by = (session: string) => rows.find((row) => row.session === session)!;

    // One column: what follows the name (a named row's agent and project, a plain row's project) starts at one x.
    expect(new Set(rows.map((row) => Math.round(row.labelLeft))).size).toBe(1);
    for (const row of rows) expect(row.height).toBeLessThan(40);

    // Name first (the owner, 2026-12-07): a labelled row leads with its label, its agent and project muted after; the
    // long label is cut. The unlabelled rows keep their words and their folder.
    expect(by('ses-login').named).toBe(true);
    expect(by('ses-login').nameText).toBe('Fix login redirect');
    expect(by('ses-login').labelText).toBe('Claude Code · ai-collab');
    expect(by('ses-cjk').nameText).toBe(CJK);
    expect(by('ses-cjk').labelText).toBe('Pi · ai-collab');
    expect(by('ses-long').nameText).toBe(LONG);
    expect(by('ses-long').nameWhole).toBe(false);
    // The name wins (the owner, 2026-12-08: "I can't see the full names"): the names' column is no longer capped at 28ch;
    // a name longer than the row is cut at the row, and every row keeps its check inside it (the labels' grid, later in
    // inbox.css at the same weight, once won and pushed the checks out).
    const grid = await dialog.locator('[role="listbox"]').evaluate((list) => {
      const probe = list.ownerDocument.createElement('span');
      probe.style.cssText = 'position: absolute; width: 28ch; visibility: hidden';
      list.append(probe);
      const cap = probe.getBoundingClientRect().width;
      probe.remove();
      const rows = [...list.querySelectorAll('[role="option"]')];
      return {
        both: list.hasAttribute('data-session-names') && list.hasAttribute('data-session-labels'),
        nameTrack: parseFloat(getComputedStyle(list).gridTemplateColumns.split(' ')[1]!),
        cap,
        // The list's content width: the names' column stops at 60% of it, so one long name leaves the rest their room.
        inner: list.clientWidth - parseFloat(getComputedStyle(list).paddingLeft) - parseFloat(getComputedStyle(list).paddingRight),
        // 8ch in the list's font: with 18% of the content width, the folder column's floor (inbox.css, min(8ch, 18%)).
        ch8: (() => {
          const probe = list.ownerDocument.createElement('span');
          probe.style.cssText = 'position: absolute; width: 8ch; visibility: hidden';
          list.append(probe);
          const width = probe.getBoundingClientRect().width;
          probe.remove();
          return width;
        })(),
        checksIn: rows.every((row) => row.querySelector('.ib-cp-check')!.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5),
      };
    });
    expect(grid.both).toBe(true);
    expect(grid.nameTrack).toBeGreaterThan(grid.cap + 0.5);
    expect(grid.nameTrack).toBeLessThanOrEqual(grid.inner * 0.6 + 0.5);
    expect(grid.checksIn).toBe(true);
    // The time is never what gives way to a long name: every row's time whole in its box (one wrapped out of its
    // one-line box is hidden, which a scrollWidth check never sees).
    const times = await timesShown(options(dialog));
    for (const [session, time] of Object.entries(times)) expect(time, `${session}: its time whole`).toBe('whole');
    expect(by('ses-plain-1').named).toBe(false);
    expect(by('ses-plain-1').nameText).toBe('Claude Code');
    expect(by('ses-plain-1').labelText).toBe('ai-collab');
    expect(by('ses-plain-2').labelText).toBe('ai-collab');
    // A plain row keeps its folder beside the long name: never under the column's floor, min(8ch, 18%) of the list's
    // content width (at 1440 px, 8ch of the list's font: it is the smaller of the two in this 680 px dialog).
    const folderFloor = Math.min(grid.ch8, grid.inner * 0.18);
    expect(folderFloor).toBeGreaterThan(40);
    for (const plain of ['ses-plain-1', 'ses-plain-2']) expect(by(plain).folderWidth, `${plain}: its folder kept`).toBeGreaterThanOrEqual(folderFloor - 0.5);

    // The cut name's whole text is a tooltip; one that fits has none.
    await dialog.locator('[data-compose-session="ses-long"] .ib-cp-oa').hover();
    await expect(page.locator('[data-pn-tooltip]')).toHaveText(LONG);
    await page.mouse.move(0, 0);
    await expect(page.locator('[data-pn-tooltip]')).toHaveCount(0);
    await dialog.locator('[data-compose-session="ses-login"] .ib-cp-oa').hover();
    await page.waitForTimeout(700);
    await expect(page.locator('[data-pn-tooltip]')).toHaveCount(0);
    await page.mouse.move(0, 0);

    // The filter finds a label, in either script.
    const filter = dialog.getByRole('combobox', { name: 'Find an agent or project' });
    await filter.fill('stripe');
    await expect(options(dialog)).toHaveCount(1);
    await expect(options(dialog).first()).toHaveAttribute('data-compose-session', 'ses-stripe');
    await filter.fill('圆桌');
    await expect(options(dialog)).toHaveCount(1);
    await expect(options(dialog).first()).toHaveAttribute('data-compose-session', 'ses-cjk');
    await filter.fill('');
    await expect(options(dialog)).toHaveCount(SESSIONS.length);

    // To: the label first, then the agent and the project, on one line.
    await pick(dialog, 'ses-login');
    const line = await toLine(dialog);
    expect(line.agent).toBe('Fix login redirect');
    expect(line.detail).toBe('· Claude Code in ai-collab');
    // What To says is what it shows: the name first.
    expect(line.name).toBe('To: Fix login redirect, Claude Code in ai-collab. Change');
    expectOneLineTo(line);
    await dialog.locator('.ib-cp-tobtn').click();
    await expect(options(dialog)).toHaveCount(SESSIONS.length);
    await shot(page, 'to-after');

    // The longest label in To is cut, on one line, whichever script.
    await pick(dialog, 'ses-long');
    expectOneLineTo(await toLine(dialog));
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

for (const width of [390, 320]) {
  test(`a phone ${width} px wide: the sheet's rows lead with the label, cut before the project under it, and To is one line in the foot's row`, async ({ browser }: { browser: Browser }) => {
    const context = await browser.newContext({ viewport: { width, height: width === 320 ? 640 : 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.goto(world.url);
      const dialog = await openPicker(page, true);
      // The sheet, not the full-screen list a phone had before.
      await expect(dialog.locator('[data-compose-to-sheet]')).toBeVisible();
      await expect(dialog.locator('[data-compose-picker]')).toHaveCount(0);
      const rows = await sheetRowFacts(dialog);
      expect(rows).toHaveLength(SESSIONS.length);
      // Every row: the mark against the words (the row's 12 px gap), the words in one column, the title one line, inside the window.
      expect(new Set(rows.map((row) => Math.round(row.titleLeft))).size).toBe(1);
      for (const row of rows) {
        expect(row.markGap, `${row.session}: the mark sits against the words`).toBeLessThanOrEqual(12.5);
        expect(row.markGap, `${row.session}: the mark and the words do not touch`).toBeGreaterThanOrEqual(4);
        expect(row.titleOneLine, `${row.session}: the title is one line`).toBe(true);
        expect(row.titleWhiteSpace, `${row.session}: a title never wraps`).toBe('nowrap');
        expect(row.detailCut, `${row.session}: the line under it is never cut (it wraps)`).toBe(false);
        expect(row.projectWhole, `${row.session}: the project is whole`).toBe(true);
        expect(row.rowLeft, row.session).toBeGreaterThanOrEqual(0);
        expect(row.rowRight, row.session).toBeLessThanOrEqual(width);
        expect(row.labelled, row.session).toBe(!!SESSIONS.find((session) => session.session === row.session)!.label);
        // Only the 60-character label is cut; an agent's name and a short label are whole.
        expect(row.titleCut, `${row.session}: the title is whole`).toBe(row.session === 'ses-long');
      }
      const by = (session: string) => rows.find((row) => row.session === session)!;
      // A label leads its row, with the agent and the project under it; a row with no label leads with its agent.
      expect(by('ses-login').title).toBe('Fix login redirect');
      expect(by('ses-login').detail).toMatch(/^Claude Code · ai-collab( · |$)/);
      expect(by('ses-cjk').title).toBe(CJK);
      expect(by('ses-cjk').detail).toMatch(/^Pi · ai-collab( · |$)/);
      expect(by('ses-plain-1').title).toBe('Claude Code');
      expect(by('ses-plain-1').detail).toMatch(/^ai-collab( · |$)/);
      // The long label is cut with an ellipsis; the project under it is still there, whole.
      expect(by('ses-long').title).toBe(LONG);
      expect(by('ses-long').titleOverflow).toBe('ellipsis');
      expect(by('ses-long').detail).toMatch(/^Claude Code · ai-collab( · |$)/);
      await shot(page, `phone-${width}-to-after`);

      await pick(dialog, 'ses-long', PILL);
      await shot(page, `phone-${width}-to-long`);
      // To says the label, cut on one line; the whole of it, and the project, are in its name.
      const line = await pillFacts(dialog);
      expectOneLinePill(line);
      expect(line.words).toBe(LONG);
      expect(line.wordsCut).toBe(true);
      expect(line.name).toBe(`To: Claude Code, ${LONG}, in ai-collab. Change`);
      await dialog.locator(PILL).click();
      await pick(dialog, 'ses-cjk', PILL);
      const cjk = await pillFacts(dialog);
      expectOneLinePill(cjk);
      expect(cjk.words).toBe(CJK);
      await dialog.locator(PILL).click();
      await pick(dialog, 'ses-plain-1', PILL);
      const plain = await pillFacts(dialog);
      expectOneLinePill(plain);
      // No label: the agent alone (the project is in the pill's name, and in the sheet).
      expect(plain.words).toBe('Claude Code');
      // At 320 px the row leaves the name about its own width: it may end in an ellipsis there.
      if (width >= 360) expect(plain.wordsCut).toBe(false);
      expect(plain.name).toBe('To: Claude Code in ai-collab. Change');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('a label that changes or clears reaches an open picker and To; 60 CJK characters hold the layout; a list with none looks as before', async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await context.newPage();
  const login = world.polls.get('ses-login')!;
  try {
    await page.goto(world.url);
    const dialog = await openPicker(page, false);
    await pick(dialog, 'ses-login');
    await dialog.locator('.ib-cp-tobtn').click();

    login.label = LONG_CJK;
    // Name first: the label leads the row, cut on one line; what follows it stays in its column.
    const row = dialog.locator('[data-compose-session="ses-login"] .ib-cp-oa');
    await expect(row).toHaveText(LONG_CJK, { timeout: 12_000 });
    const rows = await rowFacts(dialog);
    expectCleanRows(rows, 1440);
    expect(new Set(rows.map((entry) => Math.round(entry.labelLeft))).size).toBe(1);
    expect(rows.find((entry) => entry.session === 'ses-login')!.nameWhole).toBe(false);
    await shot(page, 'to-long-cjk');
    await page.keyboard.press('Escape');
    expectOneLineTo(await toLine(dialog));

    // Cleared: the same session, under the same id, and To falls back to the agent and the project.
    login.label = '';
    await expect(dialog.locator('.ib-cp-tod')).toHaveText('· ai-collab', { timeout: 12_000 });
    await expect(dialog.locator('.ib-cp-tobtn b')).toHaveText('Claude Code');
    await dialog.locator('.ib-cp-tobtn').click();
    await expect(row).toHaveText('Claude Code');
    await expect(dialog.locator('[data-compose-session="ses-login"] .ib-cp-op')).toHaveText('ai-collab');

    // No label anywhere: the columns are the ones the approved "before" picture has.
    for (const poll of world.polls.values()) poll.label = '';
    await expect(dialog.locator('[role="listbox"]')).not.toHaveAttribute('data-session-labels', /.*/, { timeout: 12_000 });
    await shot(page, 'to-before');
  } finally {
    for (const { session, label } of SESSIONS) world.polls.get(session)!.label = label;
    await context.close();
  }
});

test("the Board's New card shares the picker: its rows show labels, a pick works, and nothing overflows", async ({ browser }: { browser: Browser }) => {
  for (const width of [1440, 390]) {
    const phone = width < 768;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, ...(phone ? { isMobile: true, hasTouch: true } : {}), colorScheme: 'dark' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.goto(`${world.url}#board`);
      await page.locator('[data-board-new]').first().click();
      const dialog = page.locator('dialog:has([data-new-card-title])');
      await expect(dialog).toBeVisible();
      await dialog.locator('[data-new-card-mode="send"]').click();
      const to = dialog.locator('[data-compose-to]');
      await expect(to).toHaveAttribute('data-compose-to', /.+/, { timeout: 20_000 });
      await expect(to).toHaveAttribute('aria-label', 'To: choose an agent', { timeout: 20_000 });
      // Choosing Send opens the picker once the live sessions are known; before that it stays shut.
      if ((await to.getAttribute('aria-expanded')) !== 'true') await to.click();
      await expect(options(dialog)).toHaveCount(SESSIONS.length, { timeout: 20_000 });
      await expect(dialog.locator('[data-compose-session="ses-login"]')).toContainText('Fix login redirect', { timeout: 12_000 });
      expectCleanRows(await rowFacts(dialog), width);
      await shot(page, `board-new-card-${width}`);
      await dialog.locator('[data-compose-session="ses-long"]').click();
      await expect(dialog.locator('[data-compose-picker]')).toHaveCount(0);
      await expect(to).toHaveAttribute('data-compose-to', 'ses-long');
      await expect(to).toContainText('ai-collab');
      if (phone) {
        await expect(to).toContainText('Claude Code');
        await expect(to).toHaveAttribute('aria-label', `To: Claude Code, ${LONG}, in ai-collab. Change`);
        await expect(to.locator('[data-compose-detail]')).toContainText(LONG);
      } else {
        // A computer's New card names it first, as its own list does and as New message's To does.
        await expect(to.locator('[data-compose-to-name]')).toHaveText(LONG);
        await expect(to.locator('[data-compose-detail]')).toHaveText('· Claude Code in ai-collab');
        await expect(to).toHaveAttribute('aria-label', `To: ${LONG}, Claude Code in ai-collab. Change`);
      }
      await shot(page, `board-new-card-to-${width}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

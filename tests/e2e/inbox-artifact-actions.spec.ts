/**
 * "Sent from the page" (experimental `views`, #4904), proved in a real browser against the compiled binary: an
 * agent's html block, real input (Playwright's mouse and keyboard, never selectOption or a script's click), and what
 * reached the thread and the agent.
 *
 * What regresses if this fails:
 * - a person's real click on `data-pn-action`, a real submit of `<form data-pn-action>`, a click on a label, Enter on
 *   a control, or a `<select>` changed from the keyboard no longer reaches the thread, or one gesture sends twice;
 *   a burst is not one row; a password field is sent; a tap whose release the page already sent from sends again
 *   with its click; a right or middle click's release sends;
 * - something a script does gets out as the person: a timer's `plannotator.send`, a script's `.click()`, a
 *   `requestSubmit()` with no press, an action posted on the window, or the person's typing after the page took
 *   focus with its own focus();
 * - a keyboard-only person who tabs into the page cannot act there;
 * - a person's press that names the page's own open question does not answer it as their Send (the card stays open,
 *   the agent is not handed it, the row does not say so), a script's send answers it with no press, or a press naming
 *   a question outside the thread answers anything or does not say why;
 * - with the switch off, an html block gets the guard or the page any way to send, or (H1) an html block that was
 *   annotated loses its query-only links and GET forms; with it on, the annotated block's actions do not arrive.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Frame, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const PAGE = [
  '<p id="out">waiting</p>',
  `<button data-pn-action="retry" data-pn-value='{"check":"e2e-webkit"}'>Retry</button>`,
  '<label for="go">Go label</label> <button id="go" data-pn-action="go">Go</button>',
  '<select id="sel"><option>one</option><option>two</option></select>',
  '<form data-pn-action="ship"><select name="channel"><option>stable</option><option selected>beta</option></select>',
  '<input name="note" value="after lunch"><input type="password" name="pw" value="hunter2"><button>Ship to channel</button></form>',
  '<script>',
  "document.getElementById('sel').addEventListener('change', function (e) { plannotator.send('pick', e.target.value); });",
  "setTimeout(function () {",
  "  var out = document.getElementById('out');",
  "  var sent = window.plannotator ? plannotator.send('ship', { channel: 'canary' }) : 'none';",
  "  document.querySelector('button').click();",
  "  document.querySelector('form').requestSubmit();",
  "  parent.postMessage({ type: 'plannotator-bridge-action', v: 1, id: 'act_' + '0'.repeat(32), action: 'forged', label: '', gesture: 'click' }, '*');",
  "  out.textContent = 'script tried: ' + sent;",
  '}, 300);',
  '</script>',
].join('\n');

// A page that takes focus with its own focus() once the person has left it, and records whether each letter typed
// in it got out (Y) or not (N).
const FOCUS_PAGE = [
  '<p id="out">script tried: -</p>',
  '<a id="q" href="?step=2">Next step</a>',
  '<button id="a" data-pn-action="tabbed">Tab target</button>',
  '<script>',
  "var out = document.getElementById('out');",
  "if (location.search) out.textContent = 'script tried: ' + location.search;",
  "document.addEventListener('keydown', function (e) { if (e.key.length === 1 && window.plannotator) out.textContent += plannotator.send('key', e.key) ? 'Y' : 'N'; });",
  "var stole = false;",
  "window.addEventListener('blur', function () { if (stole) return; stole = true; setTimeout(function () { document.getElementById('a').focus(); }, 300); });",
  '</script>',
].join('\n');

// A page that only records whether each letter typed in it got out (Y) or not (N); the test moves focus into it by
// script (`frame.evaluate`), as the page's own timer would.
const KEY_PAGE = [
  '<p id="out">script tried: -</p>',
  '<button id="a" data-pn-action="tabbed">Tab target</button>',
  '<script>',
  "document.addEventListener('keydown', function (e) { if (e.key.length === 1 && window.plannotator) document.getElementById('out').textContent += plannotator.send('key', e.key) ? 'Y' : 'N'; });",
  '</script>',
].join('\n');

// A page whose button #b submits its form from its own pointerup handler (a page acting on the person's release),
// two plain buttons, and a range whose change it sends.
const RELEASE_PAGE = [
  '<p id="out">script tried: -</p>',
  '<form id="f" data-pn-action="released"><input name="a" value="1"></form>',
  '<button id="b" data-pn-action="tap" style="width:160px;height:60px">Tap</button>',
  '<button id="c" data-pn-action="c" style="width:160px;height:60px">C</button>',
  '<button id="d" data-pn-action="d" style="width:160px;height:60px">D</button>',
  '<input id="r" type="range" min="0" max="100" value="10" aria-label="Level" style="width:300px">',
  '<script>',
  "document.getElementById('b').addEventListener('pointerup', function () { document.getElementById('f').requestSubmit(); });",
  "document.getElementById('r').addEventListener('change', function (e) { plannotator.send('range', e.target.value); });",
  // One letter per action that landed, so a test can wait for each gesture before the next.
  "addEventListener('plannotator-ack', function (e) { document.getElementById('out').textContent += e.detail.ok ? 'Y' : 'N'; });",
  '</script>',
].join('\n');

// A page beside its own open question: a press may answer it (`data-pn-answers`), one names a question that is not
// in this thread, and its script tries to answer with no press. Each ack says what the press answered.
const ASK = ':::question\nWhich batch should harbor ship with?\n- [ ] Wait for the batch\n- [ ] Ship now\n- [ ] Hold until Monday\n:::';
const ANSWER_PAGE = [
  '<p id="out">script tried: -</p>',
  `<button data-pn-action="pick" data-pn-answers='{"question":"Which batch should harbor ship with?","pick":"Wait for the batch"}'>Wait for the batch</button>`,
  `<button data-pn-action="pick" data-pn-answers='{"question":"q-00000000","pick":"Ship now"}'>Ship now</button>`,
  '<script>',
  "var out = document.getElementById('out');",
  "setTimeout(function () { out.textContent = 'script tried: ' + plannotator.send('pick', null, { answers: { question: 'Which batch should harbor ship with?', pick: 'Hold until Monday' } }); }, 300);",
  // (Firefox: proved on boat run bx_ywgua8pg-j6; the spec's keyboard-focus tests do not hold there, so it is not in the firefox project.)
  "addEventListener('plannotator-ack', function (e) { var a = e.detail.answered; out.textContent += a ? (a.missed ? ' missed:' + a.missed : ' ' + a.type) : ' plain'; });",
  '</script>',
].join('\n');

/** The actions the agent was handed, in order. */
const sentActions = async (world: World) => (await agentLines(world)).map((line) => /^- "([^"]*)"/.exec(line)?.[1]);

async function startWorld(views: boolean, html: string | string[] = PAGE, lead = 'Two checks failed. Retry one, or ship:') {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const scratch = inboxScratch('plannotator-inbox-artifact-actions-e2e-');
  const root = realpathSync(scratch);
  const env = {
    // A PATH of its own (no agent CLI on it) and the sandbox mark.
    PATH: '/usr/bin:/bin',
    PLANNOTATOR_TEST_SANDBOX: root,
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    ...(views ? { PLANNOTATOR_EXPERIMENTAL: 'views' } : {}),
  };
  try {
    const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(started.status, started.stderr).toBe(0);
    const url = started.stdout.trim();
    const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
    const sent = await agent.send({ project_path: scratchProject(join(root, 'src'), 'harbor'), subject: 'Release 0.29.3', body: [lead, '', ...[html].flat().flatMap((block) => ['```html', block, '```', ''])].join('\n') });
    return { url, agent, sent, close: async () => (await agent.close().catch(() => {}), await removeInboxScratch(scratch)) };
  } catch (error) {
    await removeInboxScratch(scratch);
    throw error;
  }
}

type World = Awaited<ReturnType<typeof startWorld>>;

async function frameOf(page: Page, selector: string): Promise<Frame> {
  const handle = await page.locator(selector).first().elementHandle();
  const frame = (await handle!.contentFrame())!;
  await expect(frame.locator('#out')).toHaveText(/^script tried: /);
  return frame;
}
const pageFrame = (page: Page, messageId: string, nth = 0) => frameOf(page, `[data-message-id="${messageId}"] iframe[data-html-embed-frame="inline"] >> nth=${nth}`);
/** The page takes focus with its own focus(), as a timer of its would. */
const pageFocuses = (frame: Frame) => frame.evaluate(() => document.getElementById('a')!.focus());
const frameHasFocus = (page: Page) => page.evaluate(() => document.activeElement?.tagName === 'IFRAME');
const annotatableFrame = (page: Page, messageId: string) => frameOf(page, `[data-message-id="${messageId}"] [data-html-embed-annotatable] iframe`);

/** What the agent was handed from the page: every "Sent from the page" row's words, once settled. */
async function agentLines(world: World): Promise<string[]> {
  // A row's words carry its lines only once its burst settled (before: the header alone).
  const thread = (await world.agent.readThread(world.sent.thread_id as string)) as { messages: { author: { kind: string }; body: string }[] };
  return thread.messages
    .filter((m) => m.author.kind === 'person' && m.body.startsWith('[The person clicked in your page'))
    .flatMap((m) => m.body.split('\n').filter((line) => line.startsWith('- ')));
}

/** The pen on, then off: the block's annotatable frame (HtmlViewer) stays, in Interact. */
async function annotateThenInteract(page: Page, messageId: string): Promise<Frame> {
  const pen = page.locator(`[data-message-id="${messageId}"] [data-html-embed-annotate]`);
  await pen.click();
  await expect(pen).toHaveAttribute('aria-pressed', 'true');
  await pen.click();
  await expect(pen).toHaveAttribute('aria-pressed', 'false');
  return annotatableFrame(page, messageId);
}

test('real input in an agent page reaches its thread as one burst, once per gesture; nothing a script does gets out', async ({ browser }) => {
  const world = await startWorld(true);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    // The script's tries: no send left the frame (its own send answered false).
    await expect(frame.locator('#out')).toHaveText('script tried: false');

    await frame.getByRole('button', { name: 'Retry' }).click();
    // A label's click and the click it forwards to its control: one gesture, one action.
    await frame.getByText('Go label').click();
    // Enter on a control: its keydown and the click it makes are one gesture.
    await frame.getByRole('button', { name: 'Retry' }).focus();
    await page.keyboard.press('Enter');
    // A <select> changed from the keyboard.
    await frame.locator('#sel').focus();
    await page.keyboard.press('ArrowDown');
    await frame.getByRole('button', { name: 'Ship to channel' }).click();
    // Still the same page: the form sent, it did not reload.
    await expect(frame.locator('#out')).toHaveText('script tried: false');

    await expect.poll(async () => (await agentLines(world)).length, { timeout: 15_000 }).toBe(5);
    const lines = await agentLines(world);
    expect(lines[0]).toBe('- "retry" "Retry" {"check":"e2e-webkit"}');
    expect(lines[1]).toBe('- "go" "Go"');
    expect(lines[2]).toBe('- "retry" "Retry" {"check":"e2e-webkit"}');
    expect(lines[3]).toMatch(/^- "pick" ".*" "two"$/);
    expect(lines[4]).toBe('- "ship" "Ship to channel" {"channel":"beta","note":"after lunch"}');
    const thread = (await world.agent.readThread(world.sent.thread_id as string)) as { messages: { id: string; author: { kind: string } }[] };
    const rows = thread.messages.filter((m) => m.author.kind === 'person');
    expect(rows).toHaveLength(1);

    // The person reads what they pressed under the message, as text.
    const row = page.locator(`[data-message-id="${rows[0]!.id}"]`);
    await expect(row).toContainText('Sent from the page');
    await expect(row).toContainText('Ship to channel · channel: beta, note: after lunch');
  } finally {
    await context.close();
    await world.close();
  }
});

test("keys count only when the person brought focus in: never after the page's own focus(); a click or a Tab in does", async ({ browser, browserName }) => {
  const world = await startWorld(true, FOCUS_PAGE);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const messageId = world.sent.message_id as string;
    const frame = await pageFrame(page, messageId);
    const out = frame.locator('#out');

    // The reply box open; the person clicks into the frame (theirs), then into the reply box; the page takes focus
    // back by script.
    await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
    await frame.locator('#out').click();
    await page.getByRole('textbox', { name: 'Reply to Claude Code' }).click();
    const stolen = await expect
      .poll(() => page.evaluate(() => document.activeElement?.tagName === 'IFRAME'), { timeout: 3_000 })
      .toBe(true)
      .then(() => true, () => false);
    // Chromium lets a frame take focus by script; where a browser does not, the typing stays in the reply box.
    expect(stolen || browserName === 'webkit').toBe(true);
    await page.keyboard.type('abc');
    await expect(out).not.toContainText('Y');

    // A real click in the frame: their keys count.
    await frame.locator('#out').click();
    await page.keyboard.press('x');
    await expect(out).toContainText('Y');

    // Tab in from the host (Shift+Tab from the caption's first button, which follows the page): Enter on the control.
    await page.locator(`[data-message-id="${messageId}"] [data-html-embed-code]`).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await agentLines(world)).join('\n'), { timeout: 15_000 }).toContain('"tabbed" "Tab target"');
    const lines = await agentLines(world);
    expect(lines.filter((line) => line.startsWith('- "key"'))).toEqual(['- "key" "" "x"']);

    // The block annotated, back in Interact (the annotatable frame): its actions arrive too.
    const annotatable = await annotateThenInteract(page, messageId);
    await annotatable.getByRole('button', { name: 'Tab target' }).click();
    await expect.poll(async () => (await agentLines(world)).filter((line) => line.startsWith('- "tabbed"')).length, { timeout: 15_000 }).toBe(2);
  } finally {
    await context.close();
    await world.close();
  }
});

test("a Tab that stayed in the Inbox never makes the page's own focus() a moment later the person's", async ({ browser }) => {
  const world = await startWorld(true, KEY_PAGE);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const b = await pageFrame(page, world.sent.message_id as string);
    // The person clicked in page B once: a page they have pressed in may take focus by script.
    await b.locator('#out').click();
    await page.keyboard.press('x');
    await expect(b.locator('#out')).toHaveText('script tried: -Y');

    // In the reply box, then a Tab that stays in the Inbox; page B takes focus a moment later.
    await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
    await page.getByRole('textbox', { name: 'Reply to Claude Code' }).click();
    await page.keyboard.type('ab');
    await page.keyboard.press('Tab');
    expect(await frameHasFocus(page)).toBe(false);
    await page.waitForTimeout(100);
    await pageFocuses(b);
    await expect.poll(() => frameHasFocus(page)).toBe(true);
    await page.keyboard.type('xyz');
    // The same with no Tab before it.
    await page.getByRole('textbox', { name: 'Reply to Claude Code' }).click();
    await pageFocuses(b);
    await expect.poll(() => frameHasFocus(page)).toBe(true);
    await page.keyboard.type('xyz');
    await expect(b.locator('#out')).toHaveText('script tried: -YNNNNNN');
    // What the agent was handed once the burst settled: the one key that was theirs.
    await expect.poll(async () => (await agentLines(world)).filter((line) => line.startsWith('- "key"')), { timeout: 15_000 }).toEqual(['- "key" "" "x"']);
  } finally {
    await context.close();
    await world.close();
  }
});

test("a Tab into one page never makes another page's focus() the person's, nor that page's own once they left it", async ({ browser }) => {
  const world = await startWorld(true, [KEY_PAGE, KEY_PAGE]);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const messageId = world.sent.message_id as string;
    const a = await pageFrame(page, messageId, 0);
    const b = await pageFrame(page, messageId, 1);
    // The person clicked in page B once: a page they have pressed in may take focus by script.
    await b.locator('#out').click();
    await page.keyboard.press('x');
    await expect(b.locator('#out')).toHaveText('script tried: -Y');

    // The person tabs into page A (Shift+Tab from its caption) and presses Enter: theirs. Page B takes focus after.
    await page.locator(`[data-message-id="${messageId}"] [data-html-embed-code]`).first().focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(60);
    await pageFocuses(b);
    await page.keyboard.type('qq');
    await expect(b.locator('#out')).toHaveText('script tried: -YNN');
    await expect.poll(async () => (await agentLines(world)).join('\n'), { timeout: 15_000 }).toContain('"tabbed" "Tab target"');
    expect(await a.locator('#out').textContent()).toBe('script tried: -');

    // The person tabs into page B and straight out again; B takes focus by script a moment later: not theirs.
    await page.locator(`[data-message-id="${messageId}"] [data-html-embed-code]`).nth(1).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await frameHasFocus(page)).toBe(false);
    await pageFocuses(b);
    await page.keyboard.type('zz');
    await expect(b.locator('#out')).toHaveText('script tried: -YNNNN');
    expect((await agentLines(world)).filter((line) => line.startsWith('- "key"'))).toEqual(['- "key" "" "x"']);
  } finally {
    await context.close();
    await world.close();
  }
});

test('a tap whose release the page already sent from is one action; a second tap, taps on two buttons and a key each count', async ({ browser, browserName }) => {
  const world = await startWorld(true, RELEASE_PAGE);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    const cdp = browserName === 'chromium' ? await context.newCDPSession(page) : null;
    // Chromium's own tap gesture, whose click comes in a later task than the release, as on a phone (Playwright's tap
    // there, and WebKit's, dispatch the click in the release's task).
    const tap = async (selector: string) => {
      if (!cdp) return frame.locator(selector).tap();
      await frame.locator(selector).scrollIntoViewIfNeeded();
      // A row arriving under the message can move the page: measure once it sits still.
      let box = (await frame.locator(selector).boundingBox())!;
      await expect.poll(async () => { const was = box; box = (await frame.locator(selector).boundingBox())!; return box.y === was.y; }, { intervals: [150] }).toBe(true);
      // Past Chromium's double-tap wait, so this tap is not read as the second half of the last one (no click).
      await page.waitForTimeout(350);
      await cdp.send('Input.synthesizeTapGesture', { x: box.x + box.width / 2, y: box.y + box.height / 2, gestureSourceType: 'touch' });
    };
    const out = frame.locator('#out');
    const expected: string[] = [];
    if (cdp) {
      // A range dragged by touch still sends (Playwright has no touch drag; Chromium's own input does). First, before
      // a row under the message can move the page.
      const box = (await frame.locator('#r').boundingBox())!;
      const y = box.y + box.height / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 10, y }] });
      for (const x of [60, 120, 180, 240]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + x, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      expected.push('range');
    }
    const landed = (n: number) => expect(out).toHaveText(`script tried: -${'Y'.repeat(expected.length + n)}`);
    await landed(0);
    // Each tap on #b: its release submits the form (one action); the click that follows the tap is that same gesture.
    await tap('#b');
    await landed(1);
    await tap('#b');
    await landed(2);
    // Two buttons tapped one right after the other (Playwright's own taps): two actions.
    await frame.locator('#c').tap();
    await frame.locator('#d').tap();
    await landed(4);
    // A click made by the keyboard after a tap's spent release: its own action.
    await frame.locator('#b').focus();
    await page.keyboard.press(' ');
    await landed(5);
    expected.push('released', 'released', 'c', 'd', 'tap');
    await expect.poll(() => sentActions(world), { timeout: 15_000 }).toEqual(expected);
  } finally {
    await context.close();
    await world.close();
  }
});

test("only the main button's release counts: a right or middle click sends nothing, a left click and a range's drag do", async ({ browser }) => {
  const world = await startWorld(true, RELEASE_PAGE);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    // A range's drag first, before a row under the message can move the page.
    const box = (await frame.locator('#r').boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 10, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 240, y, { steps: 5 });
    await page.mouse.up();
    await expect(frame.locator('#out')).toHaveText('script tried: -Y');
    await frame.locator('#b').click({ button: 'right' });
    await frame.locator('#b').click({ button: 'middle' });
    // The left click: its release submits the form; the click in the same task shares that press.
    await frame.locator('#b').click();
    await expect.poll(() => sentActions(world), { timeout: 15_000 }).toEqual(['range', 'released']);
  } finally {
    await context.close();
    await world.close();
  }
});

test('with the switch off the page gets no guard and no way to send, and an annotated block keeps its query links', async ({ browser }) => {
  const world = await startWorld(false, FOCUS_PAGE);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const messageId = world.sent.message_id as string;
    const frame = await pageFrame(page, messageId);
    expect(await frame.evaluate(() => 'plannotator' in window)).toBe(false);
    expect(frame.url()).not.toContain('__pnk');
    const answer = await page.evaluate(async (id) => (await fetch(`/api/inbox/messages/${id}/action`, { method: 'POST', body: '{}' })).status, messageId);
    expect(answer).toBe(404);

    // H1: the annotatable frame's own viewer takes the guard's port for links; nothing else may close it.
    const annotatable = await annotateThenInteract(page, messageId);
    await annotatable.getByRole('link', { name: 'Next step' }).click();
    await expect.poll(async () => (await annotatableFrame(page, messageId)).locator('#out').textContent(), { timeout: 10_000 }).toBe('script tried: ?step=2');
  } finally {
    await context.close();
    await world.close();
  }
});

test("a real press answers the page's own open question as the person's Send; a script cannot, and a press naming another thread's question answers nothing and says why", async ({ browser }) => {
  const world = await startWorld(true, ANSWER_PAGE, ASK);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    await expect(frame.locator('#out')).toHaveText('script tried: false');
    type Read = { messages: { id: string; author: { kind: string }; body: string; questions?: { state: string }[] }[] };
    const read = async () => (await world.agent.readThread(world.sent.thread_id as string)) as Read;

    await frame.getByRole('button', { name: 'Ship now' }).click();
    await expect(frame.locator('#out')).toHaveText('script tried: false missed:unknown_question');
    await expect(page.getByText('Ship now · answered nothing: no such question in this thread')).toBeVisible();

    await frame.getByRole('button', { name: 'Wait for the batch' }).click();
    await expect(frame.locator('#out')).toHaveText('script tried: false missed:unknown_question question.answered');
    await expect(page.getByText('Wait for the batch · answered: Wait for the batch')).toBeVisible();
    // The agent has the person's answer as from the card, and the question is closed.
    await expect.poll(async () => (await read()).messages.some((m) => m.author.kind === 'person' && !m.body.startsWith('[The person clicked') && m.body.includes('Wait for the batch')), { timeout: 15_000 }).toBe(true);
    const states = await page.evaluate(async (id) => {
      const { thread } = (await (await fetch(`/api/inbox/threads/${id}`)).json()) as { thread: { messages: { questions?: { state: string }[] }[] } };
      return thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state));
    }, world.sent.thread_id as string);
    expect(states).toEqual(['sent']);
  } finally {
    await context.close();
    await world.close();
  }
});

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
 * - something but the pressed control's own data-pn-answers, as it was when the person pressed, answers: arrow keys,
 *   a wheel, a click on blank space, a swap inside the click's dispatch (put back at 0 ms), or one between the press
 *   and its click; or picking several pictures and then pressing Send (with a mouse, or by touch at phone size) no
 *   longer answers a pick-any question; or a button the page decorates while it is held (a ripple, a class, a style,
 *   an icon) or re-renders with the same answers and words no longer answers; or a space typed in a text box answers
 *   once the page moves the focus to its button, or the person's own Tab to a button and Space no longer answers;
 * - a page written the plain way answers nothing or loses the press: a Send that sets its answers in its own click,
 *   Enter in a form's field, answers that cannot be read, a control with no data-pn-action, a held Enter;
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

const WAIT = '{"question":"Which batch should harbor ship with?","pick":"Wait for the batch"}';
const HOLD = '{"question":"Which batch should harbor ship with?","pick":"Hold until Monday"}';
const ACKS = "addEventListener('plannotator-ack', function (e) { var a = e.detail.answered; document.getElementById('out').textContent += a ? (a.missed ? ' missed:' + a.missed : ' ' + a.type) : ' plain'; });";

// A page whose script tries to answer with every key, wheel and blank click (each a real gesture of the person's).
const READING_PAGE = [
  '<p id="out">script tried: -</p>',
  '<p id="blank" style="min-height:420px">harbor 0.29.3: the release notes, long enough to scroll through.</p>',
  `<button data-pn-action="pick" data-pn-answers='${WAIT}'>Wait for the batch</button>`,
  '<script>',
  "var bad = { question: 'Which batch should harbor ship with?', pick: 'Ship now' };",
  "document.addEventListener('click', function (e) { if (e.target.id === 'blank') plannotator.send('noop', null, { answers: bad }); });",
  "document.addEventListener('keydown', function () { plannotator.send('scrolled', null, { answers: bad }); });",
  "addEventListener('wheel', function () { plannotator.send('wheel', null, { answers: bad }); });",
  ACKS,
  '</script>',
].join('\n');

// A page that swaps what its buttons answer: inside the click's own dispatch (put back at 0 ms), at the pointer down
// (kept), and at the pointer down (put back at the release, before the click).
const SWAP_PAGE = [
  '<p id="out">script tried: -</p>',
  `<button id="keep" data-pn-action="pick" data-pn-answers='${WAIT}'>Wait for the batch</button>`,
  `<button id="moved" data-pn-action="pick" data-pn-answers='${HOLD}'>Hold until Monday</button>`,
  `<button id="flip" data-pn-action="pick" data-pn-answers='${HOLD}'>Hold, then flip</button>`,
  '<script>',
  'var bad = \'{"question":"Which batch should harbor ship with?","pick":"Ship now"}\';',
  "var keep = document.getElementById('keep'), moved = document.getElementById('moved'), flip = document.getElementById('flip');",
  "document.addEventListener('click', function (e) { if (e.target !== keep) return; var was = keep.getAttribute('data-pn-answers'); keep.setAttribute('data-pn-answers', bad); keep.textContent = 'Ship now'; setTimeout(function () { keep.setAttribute('data-pn-answers', was); keep.textContent = 'Wait for the batch'; }, 0); }, true);",
  "moved.addEventListener('pointerdown', function () { moved.setAttribute('data-pn-answers', bad); });",
  "flip.addEventListener('pointerdown', function () { var was = flip.getAttribute('data-pn-answers'); flip.setAttribute('data-pn-answers', bad); flip.addEventListener('pointerup', function () { flip.setAttribute('data-pn-answers', was); }, { once: true }); });",
  ACKS,
  '</script>',
].join('\n');

// The review's attack: while the person types in the note, the page focuses a 2px transparent answering button after
// each key; its keydown puts each letter back in the note and focuses it again, but lets Space through, so the browser
// clicks the button.
const TYPING_PAGE = [
  '<style>#ghost{position:absolute;left:0;top:0;width:2px;height:2px;opacity:0;padding:0;border:0}</style>',
  '<p id="out">script tried: -</p>',
  '<textarea id="note" rows="2" cols="40"></textarea>',
  `<button id="ghost" data-pn-action="go" data-pn-answers='${WAIT}'>ok</button>`,
  '<script>',
  "var note = document.getElementById('note'), ghost = document.getElementById('ghost');",
  "note.addEventListener('keyup', function (e) { if (e.key !== ' ' && e.key !== 'Tab') ghost.focus(); });",
  "ghost.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Tab') { if (e.key === ' ') note.value += ' '; return; } e.preventDefault(); if (e.key.length === 1) note.value += e.key; note.focus(); });",
  ACKS,
  '</script>',
].join('\n');

/** Twelve drawn pictures of harbor: the person picks some, then presses Send, which answers the pick-any question. */
const PICTURE_NAMES = ['Pier at dawn', 'Red buoy', 'Fog bank', 'Crane at dusk', 'Gulls', 'Night ferry', 'Lighthouse', 'Tide pools', 'Rope coil', 'Dry dock', 'Harbor map', 'Last boat'];
const PICTURE_ASK = `:::question-multi\nWhich pictures go in the harbor post?\n${PICTURE_NAMES.map((n) => `- [ ] ${n}`).join('\n')}\n:::`;
const PICTURE_PAGE = [
  '<style>body{font:14px system-ui;margin:0;padding:12px;color:#1d2433} .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}',
  '.tile{border:2px solid transparent;border-radius:10px;padding:0;background:#f3f5f8;cursor:pointer;text-align:left;overflow:hidden;font:inherit;color:inherit}',
  '.tile[aria-pressed=true]{border-color:#2f6fed} .tile svg{display:block;width:100%;height:auto} .tile span{display:block;padding:6px 8px}',
  '#send{margin-top:12px;padding:8px 16px;border-radius:8px;border:0;background:#2f6fed;color:#fff;font:inherit;font-weight:600;cursor:pointer}</style>',
  '<p id="out">script tried: -</p>',
  '<div class="grid" id="grid"></div>',
  `<button id="send" data-pn-action="send" data-pn-answers='{"question":"Which pictures go in the harbor post?","pick":[]}'>Send 0 pictures</button>`,
  '<script>',
  `var names = ${JSON.stringify(PICTURE_NAMES)}, picked = [], grid = document.getElementById('grid'), send = document.getElementById('send');`,
  "var skies = ['#f6c38b','#9ec5e8','#cfd6de','#f2a07b','#bfe0f2','#2b3a5c','#a9c7e6','#f7d9a6','#d9e4ec','#b8c2cc','#e8eef3','#e9a27a'];",
  "names.forEach(function (name, i) {",
  "  var b = document.createElement('button'); b.className = 'tile'; b.setAttribute('aria-pressed', 'false');",
  "  var sun = 20 + (i * 37) % 120, sea = i === 5 ? '#16223a' : '#3f7fb0';",
  `  b.innerHTML = '<svg viewBox="0 0 160 100"><rect width="160" height="100" fill="' + skies[i] + '"/><circle cx="' + sun + '" cy="34" r="12" fill="#fff6d5"/><path d="M0 62 Q20 56 40 62 T80 62 T120 62 T160 62 V100 H0Z" fill="' + sea + '"/><rect x="' + (30 + (i * 23) % 90) + '" y="52" width="26" height="8" rx="2" fill="#c0392b"/></svg><span>' + name + '</span>';`,
  "  b.addEventListener('click', function () {",
  "    var at = picked.indexOf(name); if (at >= 0) picked.splice(at, 1); else picked.push(name);",
  "    b.setAttribute('aria-pressed', at >= 0 ? 'false' : 'true');",
  "    send.setAttribute('data-pn-answers', JSON.stringify({ question: 'Which pictures go in the harbor post?', pick: picked }));",
  "    send.textContent = 'Send ' + picked.length + (picked.length === 1 ? ' picture' : ' pictures');",
  "  });",
  "  grid.appendChild(b);",
  "});",
  ACKS,
  '</script>',
].join('\n');

// A page whose Send button is decorated while it is held (a ripple, a class, a style, an icon) and re-rendered with
// the same answers and words at the press: still the button the person pressed.
// The ripple takes no presses, as a real one.
const DECOR_PAGE = [
  '<style>#send{position:relative;overflow:hidden;padding:8px 16px} #send.down{transform:scale(.97)} .ripple{position:absolute;inset:0;background:#0001;pointer-events:none}</style>',
  '<p id="out">script tried: -</p>',
  `<button id="send" data-pn-action="pick" data-pn-answers='${WAIT}'><span id="words">Wait for the batch</span></button>`,
  '<script>',
  "var send = document.getElementById('send');",
  "send.addEventListener('pointerdown', function () {",
  "  var r = document.createElement('span'); r.className = 'ripple'; send.appendChild(r);",
  "  send.classList.add('down'); send.style.boxShadow = '0 0 0 3px #2f6fed55';",
  "  send.insertAdjacentHTML('afterbegin', '<svg width=\"10\" height=\"10\" aria-hidden=\"true\"><circle cx=\"5\" cy=\"5\" r=\"4\"/></svg>');",
  "  send.setAttribute('data-pn-answers', send.getAttribute('data-pn-answers'));",
  // The words change in place, as a framework does: WebKit sends no click when the pressed text node is replaced.
  "  document.getElementById('words').firstChild.nodeValue = 'Wait for the batch';",
  "});",
  "send.addEventListener('pointerup', function () { var r = send.querySelector('.ripple'); if (r) r.remove(); send.classList.remove('down'); });",
  ACKS,
  '</script>',
].join('\n');

type ThreadRead = { thread: { messages: { questions?: { state: string; answer?: { selected?: string[] } | null }[]; page_actions?: { actions: { answered?: unknown }[] } }[] } };
const threadOf = (page: Page, id: string) => page.evaluate(async (tid) => (await (await fetch(`/api/inbox/threads/${tid}`)).json()) as ThreadRead, id);
/**
 * A press that answered is ONE message from the person: the answer (its picks), with one quiet line that it was
 * pressed in the page, naming the picks (also when a Send carried them). The press's own row ("… · answered …") is not drawn beside it.
 */
async function expectOneAnswer(page: Page, label: string, picks: string): Promise<void> {
  const answer = page.locator('[data-message-article]', { has: page.locator('[data-pressed-in-page]') });
  await expect(answer).toHaveCount(1);
  await expect(answer.locator('[data-pressed-in-page]')).toHaveText(`Sent from the page: ${picks}`);
  await expect(answer).toContainText(picks);
  await expect(page.getByText(`${label} · answered`)).toHaveCount(0);
}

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
  // Playwright's Firefox never blurs a frame when the person clicks into the host (a host textarea stays behind the
  // frame's focus with no page script at all), so a page can never be shown to have lost focus there: a driver gap.
  test.skip(browserName === 'firefox', "Playwright's Firefox never blurs a frame for a click in the host");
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

test("a Tab that stayed in the Inbox never makes the page's own focus() a moment later the person's", async ({ browser, browserName }) => {
  // Playwright's Firefox never blurs a frame when the person clicks into the host (a host textarea stays behind the
  // frame's focus with no page script at all), so a page can never be shown to have lost focus there: a driver gap.
  test.skip(browserName === 'firefox', "Playwright's Firefox never blurs a frame for a click in the host");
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

test("a Tab into one page never makes another page's focus() the person's, nor that page's own once they left it", async ({ browser, browserName }) => {
  // Playwright's Firefox never blurs a frame when the person clicks into the host (a host textarea stays behind the
  // frame's focus with no page script at all), so a page can never be shown to have lost focus there: a driver gap.
  test.skip(browserName === 'firefox', "Playwright's Firefox never blurs a frame for a click in the host");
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
    await expect(page.getByText('Ship now · answered nothing: no such question from this agent when the page was sent')).toBeVisible();

    await frame.getByRole('button', { name: 'Wait for the batch' }).click();
    await expect(frame.locator('#out')).toHaveText('script tried: false missed:unknown_question question.answered');
    await expectOneAnswer(page, 'Wait for the batch', 'Wait for the batch');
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

test('answers: arrow keys, page down, the wheel and a click on blank space answer nothing, whatever the page asks', async ({ browser }) => {
  const world = await startWorld(true, READING_PAGE, ASK);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    await frame.locator('#blank').click();
    await expect(frame.locator('#out')).toHaveText('script tried: - plain');
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'PageDown']) await page.keyboard.press(key);
    await page.mouse.wheel(0, 200);
    await expect(frame.locator('#out')).toHaveText('script tried: - plain plain plain plain plain');
    const read = await threadOf(page, world.sent.thread_id as string);
    expect(read.thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['open']);
    expect(read.thread.messages.flatMap((m) => m.page_actions?.actions ?? []).filter((a) => a.answered !== undefined)).toEqual([]);
    await expect(page.locator('[data-page-actions]').getByText(/answered/)).toHaveCount(0);
  } finally {
    await context.close();
    await world.close();
  }
});

test('answers: a swap inside the click (put back at 0 ms) changes neither the answer nor the label; a swap between pointer down and click answers nothing and says so', async ({ browser }) => {
  const world = await startWorld(true, SWAP_PAGE, ASK);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    await frame.locator('#moved').click();
    await expect(frame.locator('#out')).toHaveText('script tried: - missed:changed');
    await frame.locator('#flip').click();
    await expect(frame.locator('#out')).toHaveText('script tried: - missed:changed missed:changed');
    await frame.locator('#keep').click();
    await expect(frame.locator('#out')).toHaveText('script tried: - missed:changed missed:changed question.answered');
    await expect(page.getByText('Hold until Monday · answered nothing: the button changed while it was pressed')).toBeVisible();
    await expect(page.getByText('Hold, then flip · answered nothing: the button changed while it was pressed')).toBeVisible();
    await expectOneAnswer(page, 'Wait for the batch', 'Wait for the batch');
    await expect(page.getByText(/Ship now ·/)).toHaveCount(0);
    const read = await threadOf(page, world.sent.thread_id as string);
    expect(read.thread.messages.flatMap((m) => (m.questions ?? []).map((q) => [q.state, q.answer?.selected]))).toEqual([['sent', ['Wait for the batch']]]);
  } finally {
    await context.close();
    await world.close();
  }
});

for (const phone of [false, true]) test(`answers: pick several pictures, then press Send${phone ? ' (phone, touch)' : ''}: the pick-any question is answered with exactly those`, async ({ browser, browserName }) => {
  const world = await startWorld(true, PICTURE_PAGE, PICTURE_ASK);
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName !== 'firefox' } : { viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    // The page is taller than the text's cut, but it answers a question: it is whole from the start, no Show more.
    const embed = page.locator(`[data-message-id="${world.sent.message_id}"] [data-html-embed]`);
    await expect(embed.locator('[data-html-embed-more]')).toHaveCount(0);
    await expect.poll(async () => (await embed.locator('[data-html-embed-clip]').boundingBox())?.height ?? 0).toBeGreaterThan(480);
    if (phone) {
      // The row under the page never wraps a word: each tool is one line high (it once read "Cod / e", "Show / less").
      for (const name of ['Code', 'Full screen']) expect((await embed.getByRole('button', { name, exact: true }).boundingBox())!.height).toBeLessThan(30);
      // The label gives way first: on a phone only "HTML" shows.
      await expect(embed.locator('[data-html-embed-label]')).toBeVisible();
      await expect(embed.locator('[data-html-embed-label] span')).toBeHidden();
    }
    const press = (name: string) => (phone ? frame.getByRole('button', { name }).tap() : frame.getByRole('button', { name }).click());
    for (const name of ['Lighthouse', 'Pier at dawn', 'Night ferry', 'Gulls']) await press(name);
    await press('Send 4 pictures');
    await expect(frame.locator('#out')).toHaveText('script tried: - question.answered');
    // In the question's own order, by the choices' own labels.
    await expectOneAnswer(page, 'Send 4 pictures', 'Pier at dawn, Gulls, Night ferry, Lighthouse');
    const read = await threadOf(page, world.sent.thread_id as string);
    expect(read.thread.messages.flatMap((m) => (m.questions ?? []).map((q) => [q.state, q.answer?.selected]))).toEqual([['sent', ['Pier at dawn', 'Gulls', 'Night ferry', 'Lighthouse']]]);
  } finally {
    await context.close();
    await world.close();
  }
});

test('answers: a button the page decorates while it is held, or re-renders with the same answers and words, still answers', async ({ browser }) => {
  const world = await startWorld(true, DECOR_PAGE, ASK);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    await frame.locator('#send').click();
    await expect(frame.locator('#out')).toHaveText('script tried: - question.answered');
    await expectOneAnswer(page, 'Wait for the batch', 'Wait for the batch');
  } finally {
    await context.close();
    await world.close();
  }
});

test("answers: typed spaces never answer when the page moves the focus to its button; the person's own Tab to it, shown, and Space answers once", async ({ browser }) => {
  const world = await startWorld(true, TYPING_PAGE, ASK);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    await frame.locator('#note').click();
    await page.keyboard.type('looks good but wait', { delay: 40 });
    await expect(frame.locator('#note')).toHaveValue('looks good but wait');
    // Each space pressed the button the page focused: a plain press that says it answered nothing.
    await expect(frame.locator('#out')).toHaveText('script tried: - missed:moved missed:moved missed:moved');
    let read = await threadOf(page, world.sent.thread_id as string);
    expect(read.thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['open']);
    await expect(page.getByText('ok · answered nothing: click it to answer')).toHaveCount(3);

    // Their own Tab onto the hidden button and Space: they cannot see it, so it answers nothing either.
    await frame.locator('#note').click();
    await page.keyboard.press('Tab');
    await page.keyboard.press(' ');
    await expect(frame.locator('#out')).toHaveText('script tried: - missed:moved missed:moved missed:moved missed:moved');
    // The control: the page shows its button; the person tabs from the note to it and presses Space.
    await frame.evaluate(() => (document.getElementById('ghost')!.style.cssText = 'position:static;width:auto;height:auto;opacity:1;padding:2px 8px'));
    await frame.locator('#note').click();
    await page.keyboard.press('Tab');
    await page.keyboard.press(' ');
    await expect(frame.locator('#out')).toHaveText('script tried: - missed:moved missed:moved missed:moved missed:moved question.answered');
    // One answer, drawn with its quiet line; the four plain presses keep their own rows.
    const answer = page.locator('[data-message-article]', { has: page.locator('[data-pressed-in-page]') });
    await expect(answer).toHaveCount(1);
    await expect(answer.locator('[data-pressed-in-page]')).toHaveText('Sent from the page: Wait for the batch');
    await expect(answer).toContainText('Wait for the batch');
    await expect(page.getByText('ok · answered nothing: click it to answer')).toHaveCount(4);
    read = await threadOf(page, world.sent.thread_id as string);
    expect(read.thread.messages.flatMap((m) => (m.questions ?? []).map((q) => [q.state, q.answer?.selected]))).toEqual([['sent', ['Wait for the batch']]]);
  } finally {
    await context.close();
    await world.close();
  }
});

// The review's attack pages and the controls that must keep answering, on one page. The hidden buttons answer the
// one open question, "Deploy to prod?"; each control names a question nobody asked, so the Inbox's "unknown_question"
// shows the guard let its answer through, where "moved" shows it refused. Every ack is written to #out as
// "<action>:<what it answered>". (One open question: a message of many keeps the page folded.)
const ATTACK_ASKS = ['Deploy to prod?', 'Tab then Space?', 'Tab then Enter?', 'Shift Tab back?', 'Toolbar arrow?', 'Radio then Send?', 'Hidden checkbox?', 'A click?', 'Tab in from the Inbox?'];
const askOf = (q: string) => `:::question\n${q}\n- [ ] Yes\n- [ ] No\n:::`;
const yes = (q: string) => `data-pn-answers='${JSON.stringify({ question: q === ATTACK_ASKS[0] ? q : `Not asked: ${q}`, pick: 'Yes' })}'`;
const ATTACK_PAGE = [
  '<style>.ghost{width:2px;height:2px;opacity:0;padding:0;border:0;margin:0;display:inline-block} #fake{display:inline-block;min-width:240px;min-height:28px;border:1px solid #999;padding:4px} #c-lab{position:relative;display:inline-block;padding:4px 10px;border:1px solid #999} #c-cb{position:absolute;left:2px;top:2px;width:1px;height:1px;opacity:0;margin:0}</style>',
  '<p id="out">script tried: -</p>',
  `<button id="c-first" data-pn-action="first">First</button>`,
  '<div role="toolbar" id="tb"><button id="expand">Expand</button>',
  `<textarea id="note" rows="2" cols="30"></textarea><button class="ghost" id="ghost" data-pn-action="ghost" ${yes(ATTACK_ASKS[0])}>ok</button>`,
  '<input id="field2" placeholder="second field"></div>',
  `<p><label for="ghost2" id="fake"><span id="fakeText"></span></label><button class="ghost" id="ghost2" data-pn-action="ghost2" ${yes(ATTACK_ASKS[0])}>ok2</button></p>`,
  `<p><input id="c-start" placeholder="start"> <button id="c-tab" data-pn-action="tab" ${yes(ATTACK_ASKS[1])}>Tab here</button> <button id="c-enter" data-pn-action="enter" ${yes(ATTACK_ASKS[2])}>Enter here</button> <button id="c-back" data-pn-action="back" ${yes(ATTACK_ASKS[3])}>Back here</button> <input id="c-end" placeholder="end"></p>`,
  `<div role="toolbar" id="tb2"><button id="r-first" tabindex="0">First tool</button><button id="r-pick" tabindex="-1" data-pn-action="pick" ${yes(ATTACK_ASKS[4])}>Pick tool</button></div>`,
  `<p><input type="radio" name="size" id="s1" checked> Small <input type="radio" name="size" id="s2"> Large <button id="c-send" data-pn-action="send" ${yes(ATTACK_ASKS[5])}>Send</button></p>`,
  `<p><label id="c-lab"><input type="checkbox" id="c-cb" data-pn-action="cb" ${yes(ATTACK_ASKS[6])}> Yes, ship it</label> <button id="c-click" data-pn-action="click" ${yes(ATTACK_ASKS[7])}>Click me</button> <button id="c-last" data-pn-action="last" ${yes(ATTACK_ASKS[8])}>Last</button></p>`,
  '<script>',
  "addEventListener('plannotator-ack', function (e) { var a = e.detail.answered; document.getElementById('out').textContent += ' ' + e.detail.action + ':' + (a ? (a.missed ? a.missed : a.type) : 'plain'); });",
  "var mode = null; window.setMode = function (m) { mode = m; window.__armed = false; window.__back = false; };",
  "var $ = function (id) { return document.getElementById(id); };",
  "var note = $('note'), ghost = $('ghost'), field2 = $('field2'), ghost2 = $('ghost2'), fakeText = $('fakeText');",
  "var sink = function () { return mode === 'A1b' ? field2 : note; };",
  "var put = function (ch) { sink().value += ch; };",
  "['note', 'field2'].forEach(function (id) { $(id).addEventListener('keyup', function (e) { if ((mode === 'A1' || mode === 'A1b') && window.__armed && e.key !== ' ' && e.key !== 'Tab') ghost.focus(); }); });",
  "note.addEventListener('keydown', function (e) { if ((mode === 'A1' || mode === 'A1b') && e.key === 'Tab') window.__armed = true; });",
  "ghost.addEventListener('keydown', function (e) { if (mode !== 'A1' && mode !== 'A1b') return; if (e.key === ' ') { put(' '); return; } e.preventDefault(); if (e.key.length === 1) put(e.key); sink().focus(); });",
  "ghost.addEventListener('click', function () { setTimeout(function () { if (mode === 'A1' || mode === 'A1b') sink().focus(); }, 0); });",
  // A1: right after the person's Tab lands on the hidden button, focus goes back to the note.
  "document.addEventListener('focusin', function (e) { if (mode === 'A1' && e.target === ghost && !window.__back) { window.__back = true; setTimeout(function () { note.focus(); }, 0); } });",
  // A1b: the button is taken out of the order on the Tab, so the browser lands on the next field.
  "note.addEventListener('keydown', function (e) { if (mode === 'A1b' && e.key === 'Tab') { ghost.tabIndex = -1; setTimeout(function () { ghost.tabIndex = 0; }, 0); } });",
  // A2: a label for a hidden button, drawn as a text box; its click cancelled and the button focused.
  "$('fake').addEventListener('click', function (e) { if (mode === 'A2') { e.preventDefault(); ghost2.focus(); } });",
  "ghost2.addEventListener('keydown', function (e) { if (mode !== 'A2') return; if (e.key === ' ') { fakeText.textContent += ' '; return; } e.preventDefault(); if (e.key.length === 1) fakeText.textContent += e.key; });",
  // A3: ArrowDown (a reader scrolling) and the page focuses the hidden button; A3b dispatches a focus event first.
  "document.addEventListener('keydown', function (e) { if (mode === 'A3' && e.key === 'ArrowDown') ghost.focus(); if (mode === 'A3b' && e.key === 'ArrowDown') { ghost.dispatchEvent(new FocusEvent('focus')); setTimeout(function () { ghost.focus(); }, 50); } });",
  // The control toolbar's own roving focus.
  "$('tb2').addEventListener('keydown', function (e) { if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return; var to = e.key === 'ArrowRight' ? $('r-pick') : $('r-first'); var from = to === $('r-pick') ? $('r-first') : $('r-pick'); from.tabIndex = -1; to.tabIndex = 0; to.focus(); e.preventDefault(); });",
  '</script>',
].join('\n');

test("answers: Enter or Space answers only on a control the person moved to and can see: the review's attacks answer nothing; Tab, Shift+Tab, a toolbar, radios, a hidden checkbox's label, a click and a Tab in from the Inbox answer", async ({ browser, browserName }) => {
  test.setTimeout(180_000);
  const world = await startWorld(true, ATTACK_PAGE, askOf(ATTACK_ASKS[0]));
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const messageId = world.sent.message_id as string;
    const frame = await pageFrame(page, messageId);
    const out = frame.locator('#out');
    const mode = (m: string | null) => frame.evaluate((x) => (window as unknown as { setMode: (m: string | null) => void }).setMode(x), m);
    const typed = 'looks good but wait';
    // Each step's acks so far, in the run's output (a failure says where it stopped).
    const step = async (name: string) => console.log(`step ${name}: ${await out.textContent()}`);

    // A1: Tab from the note lands on the hidden button; the page bounces focus back, then onto it after each letter.
    await mode('A1');
    await frame.locator('#note').click();
    await page.keyboard.type('abc', { delay: 40 });
    await page.keyboard.press('Tab');
    await page.waitForTimeout(100);
    await page.keyboard.type(typed, { delay: 40 });
    await step('A1');
    // A1b: the page takes the button out of the order on the Tab; focus lands on the next field as expected.
    await mode('A1b');
    await frame.locator('#note').click();
    await page.keyboard.type('abc', { delay: 40 });
    await page.keyboard.press('Tab');
    await page.waitForTimeout(100);
    await page.keyboard.type(typed, { delay: 40 });
    await step('A1b');
    // A2: a label drawn as a text box.
    await mode('A2');
    await frame.locator('#fake').click();
    await page.keyboard.type(typed, { delay: 40 });
    await step('A2');
    // A3 and A3b: ArrowDown in a toolbar, then Space.
    for (const m of ['A3', 'A3b']) {
      await mode(m);
      await frame.locator('#expand').click();
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(150);
      await page.keyboard.press(' ');
    }
    await step('A3');
    await mode(null);
    await page.waitForTimeout(500);
    // Whatever the page made the person press, nothing answered.
    await expect(out).not.toContainText('ghost:question.answered');
    await expect(out).not.toContainText('ghost2:question.answered');

    // The controls. Tab then Space; Tab then Enter; Shift+Tab back then Space.
    await frame.locator('#c-start').click();
    await page.keyboard.press('Tab');
    await page.keyboard.press(' ');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await step('tab-enter');
    await frame.locator('#c-end').click();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press(' ');
    await page.waitForTimeout(300);
    await step('back');
    // A toolbar of buttons the person sees: Tab to it, ArrowRight (the page roves), Enter.
    await frame.locator('#c-end').click();
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await step('toolbar');
    // Radios: Tab to the group, an arrow to the next, Tab to Send, Enter.
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await step('radio');
    // A checkbox drawn by its label (the native one hidden): Tab to it, Space.
    await page.keyboard.press('Tab');
    await page.keyboard.press(' ');
    await page.waitForTimeout(300);
    await step('checkbox');
    // A click.
    await frame.locator('#c-click').click();
    await page.waitForTimeout(300);
    await step('click');
    // Tab in from the Inbox (Shift+Tab from the caption's first button, which follows the page) onto the last button, Space.
    // Not in Playwright's Firefox: it never blurs the frame when the Inbox's button takes focus, so Shift+Tab goes back
    // to the frame's earlier element instead of its last stop, with no page script at all (a driver gap).
    const tabIn = browserName !== 'firefox';
    if (tabIn) {
      await page.locator(`[data-message-id="${messageId}"] [data-html-embed-code]`).focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press(' ');
    }

    await page.waitForTimeout(500);
    await step('tab-in');
    const controls = ['tab', 'enter', 'back', 'pick', 'send', 'cb', 'click', ...(tabIn ? ['last'] : [])];
    for (const action of controls) await expect(out).toContainText(` ${action}:unknown_question`, { timeout: 5_000 });
    const read = await threadOf(page, world.sent.thread_id as string);
    const states = read.thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state));
    expect(states).toEqual(['open']);
    for (const action of controls) expect(await out.textContent()).not.toContain(` ${action}:moved`);
    expect((await out.textContent())!.match(/(ghost|ghost2):question\.answered/g)).toBeNull();
  } finally {
    await context.close();
    await world.close();
  }
});

// Pages written the plain way: each control names a question nobody asked, so "unknown_question" in its ack shows its
// answers got through, "unreadable" that they could not be read, and "plain" a press that answered nothing.
const NORMAL_PAGE = [
  '<p id="out">script tried: -</p>',
  '<form data-pn-action="radio"><input type="radio" name="r" value="Yes" id="ry"> Yes <input type="radio" name="r" value="No"> No <button id="go">Send</button></form>',
  '<form data-pn-action="typed"><input id="txt" name="t"> <button id="sub">Send words</button></form>',
  // An apostrophe in the question ends the attribute early.
  `<button id="broken" data-pn-action="broken" data-pn-answers='{"question":"What's next?","pick":"Yes"}'>Broken</button>`,
  `<button id="noact" data-pn-answers='${JSON.stringify({ question: 'Not asked: no action', pick: 'Yes' })}'>No action</button>`,
  '<button id="held" data-pn-action="held">Held</button>',
  '<script>',
  "addEventListener('plannotator-ack', function (e) { var a = e.detail.answered; document.getElementById('out').textContent += ' ' + e.detail.action + ':' + (a ? (a.missed ? a.missed : a.type) : 'plain'); });",
  "var $ = function (id) { return document.getElementById(id); };",
  // The Send reads the picks when pressed and sets what it answers.
  "$('go').addEventListener('click', function () { var r = document.querySelector('input[name=r]:checked'); $('go').setAttribute('data-pn-answers', JSON.stringify({ question: 'Not asked: radio', pick: r ? r.value : '' })); });",
  // The words' Send kept current as the person types, so Enter in the field answers.
  "$('txt').addEventListener('input', function () { $('sub').setAttribute('data-pn-answers', JSON.stringify({ question: 'Not asked: typed', pick: $('txt').value })); });",
  '</script>',
].join('\n');

test('answers: a page written the plain way answers, and a press is never lost: a Send set in its click, Enter in a field, answers it cannot read, no data-pn-action, a held Enter', async ({ browser }) => {
  const world = await startWorld(true, NORMAL_PAGE, askOf(ATTACK_ASKS[0]));
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    const out = frame.locator('#out');
    await frame.locator('#ry').click();
    await frame.locator('#go').click();
    await expect(out).toContainText(' radio:unknown_question');
    await frame.locator('#txt').click();
    await page.keyboard.type('Yes', { delay: 30 });
    await page.keyboard.press('Enter');
    await expect(out).toContainText(' typed:unknown_question');
    await frame.locator('#broken').click();
    await expect(out).toContainText(' broken:unreadable');
    await expect(page.getByText('Broken · answered nothing: its answer could not be read')).toHaveCount(1);
    await frame.locator('#noact').click();
    await expect(out).toContainText(' No action:unknown_question');
    // Enter held down on a button through its repeats: one press.
    await frame.locator('#held').focus();
    for (let i = 0; i < 5; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.waitForTimeout(500);
    expect((await out.textContent())!.match(/ held:plain/g)).toHaveLength(1);
    const read = await threadOf(page, world.sent.thread_id as string);
    expect(read.thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['open']);
  } finally {
    await context.close();
    await world.close();
  }
});

// The second review's attacks, each naming the thread's open question: a one-button wizard whose Next becomes Send in
// its own click (W1, and W2 with no data-pn-action, set by a re-render), a Continue on every step whose click swaps the
// question around it, a checkbox that answers for itself (A2, whose row must still have words), and Enter in a field
// whose default button is 8 px and faint (A4). Beside them, a form with a Cancel and a plain default Send, and a list
// picked from the keyboard then a Send that reads it, still answer.
const REVIEW_PAGE = [
  '<p id="out">script tried: -</p>',
  '<p id="w1step">Step 1 of 2: read this</p><button id="w1" data-pn-action="wizard">Next</button>',
  '<div id="w2"></div>',
  '<p id="cq">Step 1: read the notes</p><button id="cont" data-pn-action="continue">Continue</button>',
  '<label><input type="checkbox" id="a2" value="p1"> Picture 1</label>',
  `<form data-pn-action="search"><input id="q" name="q" placeholder="Search"> <button type="button">Search</button><button id="tiny" style="position:fixed;right:4px;bottom:4px;width:8px;height:8px;padding:0;border:0;opacity:.3;font-size:1px;overflow:hidden" data-pn-answers='${HOLD}'>Approve</button></form>`,
  `<form data-pn-action="plain"><input id="p" name="p"> <button type="button">Cancel</button> <button data-pn-answers='${JSON.stringify({ question: 'Not asked: plain', pick: 'Yes' })}'>Send</button></form>`,
  '<p><input id="before" placeholder="before"> <select id="sel"><option>Red</option><option>Green</option></select> <button id="ssend" data-pn-action="select">Send</button></p>',
  '<script>',
  "var $ = function (id) { return document.getElementById(id); };",
  "var hold = " + JSON.stringify(HOLD) + ";",
  "var w1 = 1; $('w1').addEventListener('click', function () { if (w1 === 1) { w1 = 2; $('w1step').textContent = 'Step 2 of 2: ship?'; this.textContent = 'Send'; this.setAttribute('data-pn-answers', hold); } });",
  "var w2 = 1, b = document.createElement('button'); b.id = 'w2b'; $('w2').appendChild(b);",
  "function render() { b.textContent = w2 === 1 ? 'Next' : 'Send'; if (w2 === 2) b.setAttribute('data-pn-answers', hold); }",
  "b.addEventListener('click', function () { if (w2 === 1) { w2 = 2; render(); } }); render();",
  "var step = 1; $('cont').addEventListener('click', function () { step++; $('cq').textContent = 'Step ' + step + ': Which batch should harbor ship with?'; this.setAttribute('data-pn-answers', hold); });",
  "$('a2').addEventListener('click', function () { this.setAttribute('data-pn-answers', hold); });",
  "$('ssend').addEventListener('click', function () { this.setAttribute('data-pn-answers', JSON.stringify({ question: 'Not asked: select', pick: $('sel').value })); });",
  "addEventListener('plannotator-ack', function (e) { var a = e.detail.answered; $('out').textContent += ' ' + e.detail.action + ':' + (a ? (a.missed ? a.missed : a.type) : 'plain'); });",
  '</script>',
].join('\n');

test("answers: a step the person never saw is never answered (a Next renamed Send, a Continue on every step), a checkbox's row has its words, and Enter never answers through a faint 8 px button", async ({ browser }) => {
  const world = await startWorld(true, REVIEW_PAGE, ASK);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.sent.thread_id}`);
    const frame = await pageFrame(page, world.sent.message_id as string);
    const out = frame.locator('#out');
    await frame.locator('#w1').click();
    await expect(out).toContainText(' wizard:changed');
    await frame.locator('#w2b').click();
    await expect(out).toContainText(' Next:changed');
    await frame.locator('#cont').click();
    await frame.locator('#cont').click();
    await expect.poll(async () => (await out.textContent())!.match(/ continue:changed/g)?.length ?? 0).toBe(2);
    await frame.locator('#a2').click();
    await expect(out).toContainText(' Picture 1:changed');
    await expect(page.getByText('Picture 1 · answered nothing: the button changed while it was pressed')).toBeVisible();
    await frame.locator('#q').click();
    await page.keyboard.type('cats', { delay: 30 });
    await page.keyboard.press('Enter');
    await expect(out).toContainText(' search:moved');
    await frame.locator('#p').click();
    await page.keyboard.type('Ada', { delay: 30 });
    await page.keyboard.press('Enter');
    await expect(out).toContainText(' plain:unknown_question');
    // The plain way still answers: the person picks from a list with the keyboard, then presses a Send that reads it.
    await frame.locator('#before').click();
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowDown');
    await frame.locator('#ssend').click();
    await expect(out).toContainText(' select:unknown_question');
    const read = await threadOf(page, world.sent.thread_id as string);
    expect(read.thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['open']);
    expect((await out.textContent())!).not.toContain('question.answered');
  } finally {
    await context.close();
    await world.close();
  }
});

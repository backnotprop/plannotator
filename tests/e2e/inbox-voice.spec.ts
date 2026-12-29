/**
 * Voice dictation (approval "inbox-voice", 2026-10-31) in a real Chromium, recording from Chromium's fake capture
 * device through the real AudioWorklet (served from the Inbox's own origin, under the real CSP), against a real Inbox
 * with a fake `codex` and a fake of both OpenAI endpoints (tests/e2e/voice-inbox.ts). No real Codex, no OpenAI.
 *
 *  - Off: no mic anywhere, no Codex started. Settings turns it on, and it lands between Machines and Capabilities.
 *  - Hold and tap: words land at the cursor, in one piece, with the wash; Send is off meanwhile; nothing ever sends by
 *    itself, not even Mod+Enter while it runs.
 *  - Cancel, and Esc while running: nothing posted, the box stays open. Esc at rest still closes the box.
 *  - Failures: a 403 and a challenge page post once and stop; Retry is a press, and resends the same clip; a network
 *    failure keeps the clip; an expired login says so; not signed in dims the mic with a line and a link.
 *  - Long dictation on a linked thread in both directions, with a fast stand-in for the worklet: only the window's
 *    Inbox receives audio. Pause, continuous speech and a failed part lead to one ordered insertion on manual Retry.
 *  - Phones only uses the touch query: no mic on a narrow desktop window, a mic on a touch screen.
 *  - A hold ends where the pointer comes up, on the button or off it, with one transcription. Cancel stays on screen,
 *    and a touch the system takes away ends the take with nothing sent.
 *  - Reply box, compose, and full screen's composer.
 *  - Typing while dictation shows keeps every key, and undo under the highlight takes the words back.
 *  - New message dictates as the reply box does, in Chromium and in WebKit (WebKit has no fake capture device, so a tone
 *    through a real MediaStream stands in for the microphone), at 320 to 430 px, the keyboard a stand-in: the mic at the
 *    row's right end and still when it starts, the level drawn and moving, nothing over the clock, "Listening" whole or
 *    not there. Words land where they
 *    did; compose's Cancel mid-take leaves no microphone open; To ends a take and keeps its words; a save waits for
 *    a take on its way. On a desktop Save draft stays put when listening starts.
 *  - The announcement: once, on a computer with a ChatGPT login only, its Phones only option saved by Turn on voice. It
 *    waits for its moment (approval "inbox-one-time-dialogs"): a reply of 40 or more words just sent.
 *  - A file or the artifacts opening over the box closes the microphone.
 *  - The own server (`engine: "server"`, `inboxVoice.serverUrl`): Settings and the mic's errors name that server (host
 *    and port, and "on this computer" for a loopback address) where they named OpenAI; the OpenAI key never goes there.
 *  - A take full screen's card is transcribing outlives the card: Write the reply (with a comment being written too),
 *    the Comment tab and browser Back; its words reach the thread it was said in, never the thread now open. A
 *    microphone still listening closes all the same.
 *
 * Build the apps first (bun run --cwd apps/review build && bun run build:hook), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-voice.spec.ts`. PNGs land in
 * PLANNOTATOR_E2E_SHOTS_DIR, or .local/proof/inbox-voice.
 */
import { chromium, devices, expect, test, webkit, type Browser, type BrowserContext, type CDPSession, type Locator, type Page } from './inbox-test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { NO_BROWSER } from '../helpers/no-browser';
import { savedConfig } from '../helpers/saved-config';
import { E2E_GROUP_TIP_SEEN, E2E_LAUNCH_OFF, inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const shotsDir = resolve(process.env.PLANNOTATOR_E2E_SHOTS_DIR ?? join(repo, '.local/proof/inbox-voice'));
const html = join(repo, 'apps/hook/dist/inbox.html');
const CHATGPT_LOGIN = { account: { type: 'chatgpt', email: 'someone@example.com', planType: 'pro' }, authMethod: 'chatgpt', token: 'fake-token', refreshedToken: 'fake-token-2' };

interface World {
  root: string;
  dataDir: string;
  url: string;
  /** The fake upstream's port: the own server's address points at it. */
  upstream: number;
  threads: string[];
  filed: { thread: string; attachment: string | null };
  filedToo: { thread: string; attachment: string | null };
  send(command: Record<string, unknown>): void;
  upstreamCalls(): { path: string; bytes: number; riff: string; rate: number; model: string | null; userAgent: string }[];
  codexStarts(): number;
  stop(): Promise<void>;
}

const worlds: World[] = [];
let scratch = '';

/** Bursts of a voiced tone at the level of speech: the gate's business, and Chromium's noise suppression leaves it. */
function speechWav(path: string, seconds: number, loud: boolean) {
  const rate = 48_000;
  const samples = new Int16Array(rate * seconds);
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    if (!loud) {
      samples[i] = (Math.random() - 0.5) * 6;
      continue;
    }
    const envelope = Math.max(0, Math.sin(2 * Math.PI * 2.5 * t)) ** 0.5;
    const voice = Math.sin(2 * Math.PI * 170 * t) + 0.6 * Math.sin(2 * Math.PI * 340 * t) + 0.4 * Math.sin(2 * Math.PI * 720 * t) + 0.2 * Math.sin(2 * Math.PI * 1500 * t);
    samples[i] = Math.max(-1, Math.min(1, envelope * voice * 0.35)) * 32767;
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(path, Buffer.concat([header, Buffer.from(samples.buffer)]));
}

async function startWorld(options: { version?: string; config?: Record<string, unknown>; used?: boolean; fresh?: boolean; codex?: Record<string, unknown> | null } = {}): Promise<World> {
  const root = join(scratch, `world-${worlds.length}`);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  if (options.used) writeFileSync(join(dataDir, 'update-state.json'), JSON.stringify({ inboxVersion: '0.29.0' }));
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      // A world's data dir is not inboxScratch's own `<root>/data`, and this writes config.json whole: launch off here,
      // or New message runs `claude --version` on the runner's PATH (tests/e2e/agent-cli-stubs.ts).
      ...E2E_LAUNCH_OFF,
      inboxTour: { version: 2, seen_at: '2026-10-01T10:00:00.000Z', skipped_at: '2026-10-01T10:00:00.000Z' },
      // A notification setting means someone used an Inbox here (inboxUsedBefore).
      ...(options.fresh ? {} : { inboxNotifications: { dismissed: true } }),
      inboxAgentNotes: { offered: true },
      inboxSound: { dialogShownFor: '0.29.0' },
      inboxListIntro: { shownAt: '2026-10-01T10:00:00.000Z', version: 2 },
      // The "themes" dialog (after the tab icon dialog, ahead of the offers): settled, as for someone on another theme.
      inboxThemeChooser: { notNeededAt: '2026-10-01T10:00:00.000Z' },
      // "Which view do you prefer?" (five threads, armed ahead of voice on a release build): settled.
      inboxReveals: { ...E2E_GROUP_TIP_SEEN, view_choice: { shownAt: '2026-10-01T10:00:00.000Z' } },
      ...options.config,
    }),
  );
  const child: ChildProcessWithoutNullStreams = spawn('bun', [join(repo, 'tests/e2e/voice-inbox.ts'), root, JSON.stringify({ html, version: options.version, codex: options.codex })], {
    cwd: repo,
    env: {
      PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', HOME: join(root, 'home'),
      PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_TEST_SAME_COMPUTER: '1', PLANNOTATOR_MACHINE_NAME: `Voice ${worlds.length}`,
    },
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += String(chunk)));
  const first = await new Promise<string>((done, fail) => {
    createInterface({ input: child.stdout }).once('line', done);
    child.once('exit', () => fail(new Error(`voice-inbox.ts exited: ${stderr}`)));
  });
  const started = JSON.parse(first) as { url: string; upstream: number; threads: string[]; filed: World['filed']; filedToo: World['filedToo'] };
  const read = (name: string) => {
    const path = join(root, name);
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  };
  const world: World = {
    root,
    dataDir,
    ...started,
    send: (command) => child.stdin.write(`${JSON.stringify(command)}\n`),
    upstreamCalls: () => read('upstream.jsonl'),
    codexStarts: () => read('bin/calls.jsonl').filter((call: { event: string }) => call.event === 'start').length,
    stop: () =>
      new Promise((done) => {
        child.once('exit', () => done());
        child.stdin.write('{"stop":true}\n');
      }),
  };
  worlds.push(world);
  return world;
}

let main: World | null = null;
/** The world most tests share, voice on. */
async function mainWorld(): Promise<World> {
  if (!main) {
    main = await startWorld();
    await turnOn(main);
  }
  return main;
}

const saved = (w: World) => savedConfig(w.dataDir) as { inboxVoice?: { on?: boolean; phonesOnly?: boolean }; inboxVoiceIntro?: { shownAt?: string } };

let speech: Browser;
let silence: Browser;

async function open(browser: Browser, w: World, options: { phone?: boolean; grant?: boolean; viewport?: { width: number; height: number } } = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: options.viewport ?? (options.phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }),
    ...(options.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  if (options.grant !== false) await context.grantPermissions(['microphone'], { origin: new URL(w.url).origin });
  return { context, page: await context.newPage() };
}

async function setupPost(w: World, route: string, body: Record<string, unknown>) {
  const settings = (await (await fetch(new URL('/api/inbox/settings', w.url))).json()) as { serverSession: string };
  const answer = await fetch(new URL(`/api/inbox/${route}`, w.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(w.url).origin },
    body: JSON.stringify({ serverSession: settings.serverSession, ...body }),
  });
  expect(answer.ok, route).toBe(true);
  return answer;
}

async function turnOn(w: World, change: Record<string, unknown> = {}) {
  const answer = await setupPost(w, 'settings', { voice: { on: true, ...change } });
  expect(answer.status).toBe(200);
}

const pane = (page: Page) => page.locator('section.ib-pane');
const mic = (scope: Page | Locator) => scope.locator('[data-voice-mic]');
const line = (scope: Page | Locator, state: string) => scope.locator(`[data-voice-line="${state}"]`);
const note = (scope: Page | Locator, trouble: string) => scope.locator(`[data-voice-note="${trouble}"]`);
const sendButton = (page: Page) => pane(page).locator('.ib-rbox [data-reply-send]');

async function openReply(page: Page, w: World, thread: string): Promise<Locator> {
  await page.goto(`${w.url}#thread=${thread}`);
  const box = pane(page).locator('.ib-rbox textarea');
  const button = page.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ });
  for (let attempt = 0; attempt < 20 && !(await box.isVisible()); attempt += 1) await button.click({ timeout: 1_000 }).catch(() => {});
  await expect(box).toBeVisible();
  await box.focus();
  return box;
}

async function press(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

/** Hold the button through some speech. */
async function hold(page: Page, ms = 1500) {
  await press(page, mic(pane(page)));
  await expect(line(pane(page), 'hold')).toBeVisible();
  await page.waitForTimeout(ms);
}

/** WebKit has no fake capture device: a tone that comes and goes, through a real MediaStream. Nothing is heard. */
const toneForAMicrophone = () => {
  const Real = window.AudioContext;
  let last: AudioContext | null = null;
  window.AudioContext = class extends Real {
    constructor(...args: ConstructorParameters<typeof AudioContext>) {
      super(...args);
      last = this;
    }
  };
  Object.defineProperty(MediaDevices.prototype, 'getUserMedia', {
    configurable: true,
    writable: true,
    value: async () => {
      const context = last!;
      const tone = context.createOscillator();
      tone.frequency.value = 220;
      const gain = context.createGain();
      gain.gain.value = 0.3;
      const swell = context.createOscillator();
      swell.frequency.value = 2.5;
      const depth = context.createGain();
      depth.gain.value = 0.3;
      swell.connect(depth).connect(gain.gain);
      const out = context.createMediaStreamDestination();
      tone.connect(gain).connect(out);
      tone.start();
      swell.start();
      return out.stream;
    },
  });
};

const consoleErrors = (page: Page) => {
  const seen: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy|worklet/i.test(message.text())) seen.push(message.text());
  });
  return seen;
};

const shot = async (page: Page, name: string) => {
  mkdirSync(shotsDir, { recursive: true });
  // Past the button's color fade, so a screen shows the state and not the way into it.
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shotsDir, `${name}.png`) });
};

test.beforeAll(async () => {
  expect(existsSync(html), 'build the apps first').toBe(true);
  scratch = inboxScratch('plannotator-inbox-voice-');
  speechWav(join(scratch, 'speech.wav'), 40, true);
  speechWav(join(scratch, 'silence.wav'), 40, false);
  const launch = (file: string) =>
    chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(scratch, file)}`] });
  speech = await launch('speech.wav');
  silence = await launch('silence.wav');
});

test.afterAll(async () => {
  try {
    await speech?.close();
    await silence?.close();
    await Promise.all(worlds.map((w) => w.stop()));
  } finally {
    await removeInboxScratch();
  }
});

test('off: no mic in any composer and no Codex started; Settings turns it on between Machines and Capabilities', async () => {
  const w = await startWorld();
  const { context, page } = await open(speech, w);
  await openReply(page, w, w.threads[0]!);
  await expect(page.locator('[data-voice-foot]')).toHaveCount(0);
  await page.locator('[data-window-strip] [data-open-compose]').click();
  await expect(page.locator('dialog[data-compose] textarea')).toBeVisible();
  await expect(page.locator('[data-voice-mic]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.goto(`${w.url}#settings/voice`);
  const section = page.locator('[data-settings-voice]');
  await expect(section).toBeVisible();
  await expect(section).toContainText('Nothing runs while this is off.');
  expect(w.codexStarts()).toBe(0);
  await shot(page, 'settings-off');

  await section.getByRole('switch', { name: 'Voice' }).click();
  await expect(page.locator('[data-voice-status="ready"]')).toContainText('Signed in with ChatGPT');
  await expect(page.locator('[data-voice-status="ready"]')).toContainText('Pro plan');
  await expect(page.locator('main.ib-main')).toContainText('OpenAI’s terms for your ChatGPT account apply.');
  expect(saved(w).inboxVoice?.on).toBe(true);
  await shot(page, 'settings');

  // A reload keeps it, and the mic is there.
  await openReply(page, w, w.threads[0]!);
  await expect(mic(pane(page))).toBeVisible();
  await context.close();
});

test('a hold: words land at the cursor, Send waits, nothing sends itself', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  const errors = consoleErrors(page);
  const box = await openReply(page, w, w.threads[1]!);
  await box.fill('Cards. and more');
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, 6));
  await expect(sendButton(page)).toBeEnabled();

  w.send({ upstream: [{ text: 'Keep the totals.', hold: true }] });
  await hold(page);
  await expect(sendButton(page)).toBeDisabled();
  await expect(line(pane(page), 'hold')).toContainText('Esc cancels');
  await shot(page, 'listening');
  // Mod+Enter is a send everywhere else.
  await box.press('Meta+Enter');
  await box.press('Control+Enter');
  await page.mouse.up();

  await expect(line(pane(page), 'sending')).toBeVisible();
  await expect(sendButton(page)).toBeDisabled();
  await expect(pane(page).locator('.ib-vcaret.ib-vstill')).toBeVisible();
  await expect(box).toHaveValue('Cards. and more');
  await shot(page, 'transcribing');
  w.send({ release: true });

  await expect(box).toHaveValue('Cards. Keep the totals. and more');
  await expect(pane(page).locator('mark.ib-vmark')).toHaveText(/Keep the totals\./);
  await expect(sendButton(page)).toBeEnabled();
  await shot(page, 'landed');
  await expect(pane(page).locator('mark.ib-vmark')).toHaveCount(0, { timeout: 5_000 });

  // One undo step, as if typed.
  await box.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect(box).toHaveValue('Cards. and more');

  const calls = w.upstreamCalls();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ path: '/backend-api/transcribe', riff: 'RIFF', rate: 24_000 });
  expect(calls[0]!.bytes).toBeGreaterThan(24_000);
  expect(calls[0]!.userAgent).toMatch(/^Plannotator\//);
  // Nothing went: the thread still has no reply from the person.
  await expect(pane(page).locator('.ib-rbox')).toBeVisible();
  const { thread } = (await (await fetch(new URL(`/api/inbox/threads/${w.threads[1]}`, w.url))).json()) as { thread: { messages: { author: { kind: string } }[] } };
  expect(thread.messages.filter((message) => message.author.kind !== 'agent')).toEqual([]);
  expect(errors).toEqual([]);
  await context.close();
});

test('a tap: runs with no finger on it, Cancel is there, a second tap stops it', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  const box = await openReply(page, w, w.threads[2]!);
  const before = w.upstreamCalls().length;
  await box.fill('Start: ');
  await mic(pane(page)).click();
  await expect(line(pane(page), 'tap')).toBeVisible();
  await expect(mic(pane(page))).toHaveAttribute('aria-label', 'Stop dictating');

  await page.locator('[data-voice-cancel]').click();
  await expect(line(pane(page), 'tap')).toHaveCount(0);
  await expect(mic(pane(page))).toHaveAttribute('data-state', 'idle');
  await expect(box).toHaveValue('Start: ');
  expect(w.upstreamCalls()).toHaveLength(before);

  w.send({ upstream: [{ text: 'Second take.' }] });
  await mic(pane(page)).click();
  await expect(line(pane(page), 'tap')).toBeVisible();
  await page.waitForTimeout(1500);
  await mic(pane(page)).click();
  await expect(box).toHaveValue('Start: Second take.');
  await context.close();
});

/** Same Float32Array / flush protocol as the worklet served by the pre-chunking Inbox. Deliver 2:08
 * without waiting for it. The meter still uses Chromium's fake capture device. */
function longTake() {
  class FastTap extends GainNode {
    readonly port: MessagePort;
    constructor(context: AudioContext) {
      super(context, { gain: 0 });
      const { port1, port2 } = new MessageChannel();
      this.port = port1;
      port2.onmessage = () => port2.postMessage('flushed');
      const tone = Float32Array.from({ length: context.sampleRate }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 200 * i) / context.sampleRate));
      const silence = new Float32Array(context.sampleRate);
      // Two cuts in pauses (one longer than the old quiet stop), then a forced cut in uninterrupted speech.
      for (const seconds of [31, -18, 16, -1, 62]) {
        for (let i = 0; i < Math.abs(seconds); i++) port2.postMessage(seconds > 0 ? tone : silence);
      }
    }
  }
  Object.defineProperty(window, 'AudioWorkletNode', { configurable: true, value: FastTap });
}

test('long dictation in both directions on linked Inboxes: only unfinished parts go on Retry', async () => {
  const codex = await startWorld();
  const api = await startWorld({ config: { inboxVoice: { on: true, engine: 'api' } } });
  await turnOn(codex);
  await setupPost(api, 'voice/key', { key: 'sk-test-voice-fixture' });
  const { code } = (await (await setupPost(api, 'machines/offer', {})).json()) as { code: string };
  const paired = await setupPost(codex, 'machines/link', { code, address: `127.0.0.1:${new URL(api.url).port}` });
  expect(await paired.json()).toMatchObject({ machine: { both_ways: true } });

  for (const [here, there] of [[codex, api], [api, codex]] as const) {
    const phone = here === api;
    const { context, page } = await open(speech, here, { phone });
    await page.addInitScript(longTake);
    const remoteCalls = there.upstreamCalls().length;
    const box = await openReply(page, here, there.threads[0]!);
    await box.fill('Before.');
    here.send({ upstream: [
      { text: 'Yes.' }, { status: 503 }, { text: 'Yes. After the pause.' },
      { text: 'Please keep the totals on this page' }, { text: 'the totals on this page and the next.' },
    ] });
    await mic(pane(page)).click();
    await expect.poll(() => here.upstreamCalls().length).toBe(2);
    // Advance only the recording's elapsed clock. Network deadlines and the fake upstream stay on real time.
    await page.evaluate(() => {
      const now = performance.now.bind(performance);
      performance.now = () => now() + 128_000;
    });
    await expect(pane(page).locator('.ib-dttime')).toContainText(/^2:/);
    await expect(pane(page).locator('.ib-vprogress')).toContainText('0:31');
    await expect(mic(pane(page))).toHaveAttribute('aria-label', 'Stop dictating');
    await expect(sendButton(page)).toBeDisabled();
    await expect(box).toHaveValue('Before.');
    await shot(page, phone ? 'long-dictation-phone' : 'long-dictation');
    await mic(pane(page)).click();
    const retry = note(pane(page), 'offline').locator('[data-voice-retry]');
    await expect(retry).toBeVisible();
    expect(here.upstreamCalls()).toHaveLength(2);
    await retry.click();
    await expect(box).toHaveValue('Before. Yes. Yes. After the pause. Please keep the totals on this page and the next.');
    const calls = here.upstreamCalls();
    expect(calls).toHaveLength(5);
    expect(calls[1]!.bytes).toBe(calls[2]!.bytes);
    expect(calls[1]!.bytes).not.toBe(calls[0]!.bytes);
    for (const call of calls) {
      expect(call).toMatchObject({ path: here === codex ? '/backend-api/transcribe' : '/v1/audio/transcriptions', rate: 24_000, riff: 'RIFF' });
      expect(call.bytes).toBeLessThan(6 * 1024 * 1024);
    }
    // No missing audio, and just one 3 s overlap. Count the failed request only on its successful retry.
    const samples = calls.filter((_, index) => index !== 1).reduce((sum, call) => sum + (call.bytes - 44) / 2, 0);
    expect(samples).toBe((128 + 3) * 24_000);
    expect(there.upstreamCalls()).toHaveLength(remoteCalls);
    await context.close();
  }
});

/** Read counts only. No audio, keys or transcript text in test output. */
function pendingVoice(page: Page) {
  return page.evaluate(() => new Promise<{ takes: number; audio: number; completed: number; tail: number }>((resolve, reject) => {
    const open = indexedDB.open('plannotator-inbox-voice');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['takes', 'parts', 'tail']);
      const takes = tx.objectStore('takes').count();
      const parts = tx.objectStore('parts').getAll();
      const tail = tx.objectStore('tail').count();
      tx.oncomplete = () => {
        db.close();
        resolve({
          takes: takes.result,
          audio: parts.result.filter(p => p.clip).length,
          completed: parts.result.filter(p => p.text).length,
          tail: tail.result,
        });
      };
    };
  }));
}

test('unfinished dictation after a reload: the original thread waits for Retry and only posts missing audio', async () => {
  const w = await startWorld();
  await turnOn(w, { engine: 'api' });
  await setupPost(w, 'voice/key', { key: 'sk-test-recovery' });
  const { context, page } = await open(speech, w);
  await page.addInitScript(longTake);
  await openReply(page, w, w.threads[0]!);
  w.send({ upstream: [
    { text: 'One.' }, { status: 503 }, { text: 'Two.' }, { text: 'Three two one' }, { text: 'Three two one four.' },
  ] });
  await mic(pane(page)).click();
  await expect.poll(() => w.upstreamCalls().length).toBe(2);
  await expect.poll(() => pendingVoice(page)).toMatchObject({ takes: 1, audio: 2, completed: 1 });
  await expect.poll(async () => (await pendingVoice(page)).tail).toBeGreaterThan(1);
  await page.reload();
  const box = await openReply(page, w, w.threads[0]!);
  const retry = pane(page).locator('[data-voice-retry]');
  await expect(retry).toBeVisible();
  await shot(page, 'unfinished-dictation');
  expect(w.upstreamCalls()).toHaveLength(2);
  await retry.click();
  await expect(box).toHaveValue('One. Two. Three two one four.');
  expect(w.upstreamCalls()).toHaveLength(5);
  await expect.poll(() => pendingVoice(page)).toEqual({ takes: 0, audio: 0, completed: 0, tail: 0 });
  await context.close();
});

test('unfinished dictation is cleared by Cancel, Discard and turning voice off', async () => {
  const w = await startWorld();
  await turnOn(w);
  const { context, page } = await open(speech, w);
  await page.addInitScript(longTake);
  await openReply(page, w, w.threads[0]!);
  w.send({ upstream: [{ status: 503 }] });
  for (const action of ['cancel', 'discard', 'off']) {
    await mic(pane(page)).click();
    await expect.poll(async () => (await pendingVoice(page)).audio).toBe(3);
    if (action === 'cancel') await page.keyboard.press('Escape');
    else {
      await mic(pane(page)).click();
      const discard = pane(page).locator('[data-voice-discard]');
      await expect(discard).toBeVisible();
      if (action === 'discard') await discard.click();
      else {
        await page.goto(w.url + '#settings/voice');
        await page.locator('[data-settings-voice]').getByRole('switch', { name: 'Voice' }).click();
      }
    }
    await expect.poll(() => pendingVoice(page)).toEqual({ takes: 0, audio: 0, completed: 0, tail: 0 });
  }
  await context.close();
});

test('unfinished dictation still works if this browser refuses storage', async () => {
  const w = await startWorld();
  await turnOn(w);
  const { context, page } = await open(speech, w);
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('Disabled', 'SecurityError'); };
  });
  const box = await openReply(page, w, w.threads[0]!);
  await mic(pane(page)).click();
  await expect(pane(page).locator('.ib-vnote')).toContainText('tab');
  await mic(pane(page)).click();
  await expect(box).toHaveValue('Rename the build step.');
  await context.close();
});

test('the keyboard: Space on the focused button toggles, with no new shortcut', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  const box = await openReply(page, w, w.threads[2]!);
  await box.fill('');
  await mic(pane(page)).focus();
  await page.keyboard.press('Space');
  await expect(line(pane(page), 'tap')).toBeVisible();
  await expect(mic(pane(page))).toBeFocused();
  await page.waitForTimeout(1200);
  await page.keyboard.press('Space');
  await expect(box).toHaveValue('Second take.');
  await context.close();
});

test('Esc: cancels only what runs, in the reply box and in compose; at rest it is the box’s as ever', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  const box = await openReply(page, w, w.threads[3]!);
  await box.fill('Kept words');
  const before = w.upstreamCalls().length;

  await hold(page, 600);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(box).toBeVisible();
  await expect(box).toHaveValue('Kept words');
  await expect(mic(pane(page))).toHaveAttribute('data-state', 'idle');
  expect(w.upstreamCalls()).toHaveLength(before);

  w.send({ upstream: [{ text: 'Never lands.', hold: true }] });
  await hold(page, 800);
  await page.mouse.up();
  await expect(line(pane(page), 'sending')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(line(pane(page), 'sending')).toHaveCount(0);
  w.send({ release: true });
  await page.waitForTimeout(300);
  await expect(box).toHaveValue('Kept words');
  await expect(box).toBeVisible();

  // Compose: the press only cancels the take; the dialog stays.
  await page.locator('[data-window-strip] [data-open-compose]').click();
  const dialog = page.locator('dialog[data-compose]');
  await expect(mic(dialog)).toBeVisible();
  await mic(dialog).click();
  await expect(line(dialog, 'tap')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(line(dialog, 'tap')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await context.close();
});

test('compose: the words land, and Send waits', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  await page.goto(w.url);
  await page.locator('[data-window-strip] [data-open-compose]').click();
  const dialog = page.locator('dialog[data-compose]');
  w.send({ upstream: [{ text: 'A new idea.', hold: true }] });
  await mic(dialog).click();
  await expect(line(dialog, 'tap')).toBeVisible();
  await expect(dialog.locator('[data-compose-send]')).toBeDisabled();
  await page.waitForTimeout(1200);
  await mic(dialog).click();
  await expect(line(dialog, 'sending')).toBeVisible();
  await shot(page, 'compose-transcribing');
  w.send({ release: true });
  await expect(dialog.locator('textarea')).toHaveValue('A new idea.');
  // The real `disabled` is voice's. This world has no agent to send to, so the button stays aria-disabled for that.
  await expect(dialog.locator('[data-compose-send]')).toHaveJSProperty('disabled', false);
  await context.close();
});

test.describe('typing while dictation shows', () => {
  /** The reply box, its take held at the answer, and focus in the box. */
  const landing = async (page: Page, w: World, thread: string, words: string) => {
    const box = await openReply(page, w, thread);
    await box.fill('Cards.');
    w.send({ upstream: [{ text: words, hold: true }] });
    await hold(page);
    await page.mouse.up();
    await expect(line(pane(page), 'sending')).toBeVisible();
    await box.focus();
    return box;
  };
  const highlight = (page: Page) => pane(page).locator('mark.ib-vmark');

  test('under the highlight: the first key is kept', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w);
    const box = await landing(page, w, w.threads[2]!, 'Under the wash.');
    w.send({ release: true });
    await expect(box).toHaveValue('Cards. Under the wash.');
    await expect(highlight(page)).toBeVisible();
    await page.keyboard.type('abc');
    await expect(box).toHaveValue('Cards. Under the wash.abc');
    await expect(highlight(page)).toHaveCount(0);
    await context.close();
  });

  test('under the highlight: undo takes the words back', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w);
    const box = await landing(page, w, w.threads[3]!, 'Taken back.');
    w.send({ release: true });
    await expect(box).toHaveValue('Cards. Taken back.');
    await expect(highlight(page)).toBeVisible();
    await box.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect(box).toHaveValue('Cards.');
    await expect(highlight(page)).toHaveCount(0);
    await context.close();
  });

  test('while the words are on their way: every key is kept, and they land at the caret', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w);
    const box = await landing(page, w, w.threads[4]!, 'Then these.');
    await page.keyboard.type('xyz');
    await expect(box).toHaveValue('Cards.xyz');
    w.send({ release: true });
    await expect(box).toHaveValue('Cards.xyz Then these.');
    await context.close();
  });

  test('a line with nothing to retry: the key that clears it is kept', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w);
    const box = await openReply(page, w, w.threads[5]!);
    await box.fill('Cards.');
    await box.focus();
    w.send({ upstream: [{ text: '   ', hold: false }] });
    await hold(page);
    await page.mouse.up();
    await expect(pane(page).locator('[data-voice-note]')).toBeVisible();
    await box.focus();
    await page.keyboard.type('abc');
    await expect(box).toHaveValue('Cards.abc');
    await expect(pane(page).locator('[data-voice-note]')).toHaveCount(0);
    await context.close();
  });
});

test('full screen’s composer: the words land in the reply', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  await page.goto(`${w.url}#thread=${w.filed.thread}&file=${w.filed.attachment}&view=full`);
  const card = page.locator('[data-fcomp]');
  await expect(card).toBeVisible();
  await card.getByRole('radio', { name: 'Reply to Claude Code' }).click();
  const field = card.locator('[data-fcomp-field] textarea');
  await expect(field).toBeFocused();
  w.send({ upstream: [{ text: 'Looks right.' }] });
  await mic(card).click();
  await expect(line(card, 'tap')).toBeVisible();
  await expect(card.locator('[data-fcomp-send]')).toBeDisabled();
  // The card is narrow: the clock, the button and Open in thread each keep their own room.
  const [clock, button, link] = await Promise.all(['.ib-dttime', '[data-voice-mic]', '[data-fcomp-open-thread]'].map((part) => card.locator(part).boundingBox()));
  expect(clock!.x + clock!.width).toBeLessThanOrEqual(button!.x);
  expect(button!.x + button!.width).toBeLessThanOrEqual(link!.x);
  await page.waitForTimeout(1200);
  await shot(page, 'fullscreen-listening');
  await mic(card).click();
  await expect(field).toHaveValue('Looks right.');
  await context.close();
});

test('full screen’s composer on a phone at 320: dictating, the status has the row, with Cancel, the clock and the mic inside the box', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w, { phone: true, viewport: { width: 320, height: 568 } });
  await page.goto(`${w.url}#thread=${w.filed.thread}&file=${w.filed.attachment}&view=full`);
  const card = page.locator('[data-fcomp]');
  await expect(card).toBeVisible();
  await card.getByRole('radio', { name: 'Reply' }).tap();
  w.send({ upstream: [{ text: 'Looks right.' }] });
  await mic(card).click();
  await expect(line(card, 'tap')).toBeVisible();
  await expect(card.locator('[data-fcomp-open-thread]')).toBeHidden();
  await expect(card.locator('[data-fcomp-comments]')).toBeHidden();
  const [box, clip, cancel, clock, button] = await Promise.all(['', '.ib-fcomp-clip', '[data-voice-cancel]', '.ib-dttime', '[data-voice-mic]'].map(async (part) => (await (part ? card.locator(part) : card).boundingBox())!));
  expect(clip!.x + clip!.width).toBeLessThanOrEqual(cancel!.x);
  expect(cancel!.x + cancel!.width).toBeLessThanOrEqual(clock!.x);
  expect(clock!.x + clock!.width).toBeLessThanOrEqual(button!.x);
  expect(button!.x + button!.width).toBeLessThanOrEqual(box!.x + box!.width);
  // Cancel reaches 44 px to press, and its overlay stays clear of its neighbours.
  const cancelMiddle = { x: cancel!.x + cancel!.width / 2, y: cancel!.y + cancel!.height / 2 };
  for (const dy of [-21.5, 21.5]) {
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-voice-cancel]') !== null, [cancelMiddle.x, cancelMiddle.y + dy])).toBe(true);
  }
  // Long enough for the fake device's speech to be heard, or the stop ends the take with nothing sent.
  await page.waitForTimeout(1200);
  await mic(card).click();
  await expect(card.locator('[data-fcomp-field] textarea')).toHaveValue('Looks right.');
  await context.close();
});

test('full screen’s composer on a phone at 320: the mic within “Sent to …”, the status has the row and stays in the box', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w, { phone: true, viewport: { width: 320, height: 568 } });
  await page.goto(`${w.url}#thread=${w.filed.thread}&file=${w.filed.attachment}&view=full`);
  const card = page.locator('[data-fcomp]');
  await expect(card).toBeVisible();
  await card.getByRole('radio', { name: 'Reply' }).tap();
  await card.locator('[data-fcomp-field] textarea').fill('Going left.');
  await card.locator('[data-fcomp-send]').tap();
  await expect(card.locator('[data-fcomp-sent]')).toBeVisible();
  w.send({ upstream: [{ text: 'Looks right.' }] });
  await mic(card).click();
  await expect(line(card, 'tap')).toBeVisible();
  await expect(card.locator('[data-fcomp-sent]')).toBeHidden({ timeout: 500 });
  const [box, cancel, clock, button] = await Promise.all(['', '[data-voice-cancel]', '.ib-dttime', '[data-voice-mic]'].map(async (part) => (await (part ? card.locator(part) : card).boundingBox())!));
  expect(cancel!.x + cancel!.width).toBeLessThanOrEqual(clock!.x);
  expect(clock!.x + clock!.width).toBeLessThanOrEqual(button!.x);
  expect(button!.x + button!.width).toBeLessThanOrEqual(box!.x + box!.width);
  await page.waitForTimeout(800);
  // Long enough for the fake device's speech to be heard, or the stop ends the take with nothing sent.
  await page.waitForTimeout(1200);
  await mic(card).click();
  await expect(card.locator('[data-fcomp-field] textarea')).toHaveValue('Looks right.');
  await context.close();
});

test('full screen’s composer on a phone: the comments sheet ends a dictation, no mic stays open under it, and the words land', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w, { phone: true, viewport: { width: 390, height: 844 } });
  const open_ = await watchMic(page);
  await page.goto(`${w.url}#thread=${w.filed.thread}&file=${w.filed.attachment}&view=full`);
  const card = page.locator('[data-fcomp]');
  await expect(card).toBeVisible();
  await card.getByRole('radio', { name: 'Reply' }).tap();
  const field = card.locator('[data-fcomp-field] textarea');
  await field.fill('');
  w.send({ upstream: [{ text: 'Under the sheet.' }] });
  await mic(card).click();
  await expect(line(card, 'tap')).toBeVisible();
  await expect.poll(open_).toBe(1);
  await page.waitForTimeout(1200);
  await page.locator('[data-full-view-bar] .ib-fvcount').tap();
  await expect.poll(open_).toBe(0);
  await page.locator('.ib-sheet-h button').last().tap();
  await expect(card).toBeVisible();
  await expect(field).toHaveValue('Under the sheet.');
  await context.close();
});

test('a narrow desktop window: Esc closes the comments sheet while a take is on its way, and the words still land', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w, { viewport: { width: 500, height: 800 } });
  await page.goto(`${w.url}#thread=${w.filed.thread}&file=${w.filed.attachment}&view=full`);
  const card = page.locator('[data-fcomp]');
  await expect(card).toBeVisible();
  await card.getByRole('radio', { name: 'Reply' }).click();
  const field = card.locator('[data-fcomp-field] textarea');
  await field.fill('');
  w.send({ upstream: [{ text: 'Esc kept it.', hold: true }] });
  await mic(card).click();
  await expect(line(card, 'tap')).toBeVisible();
  await page.waitForTimeout(1200);
  const foot = page.locator('[data-full-view-foot]');
  await page.locator('[data-full-view-bar] .ib-fvcount').click();
  await expect(foot).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(foot).toBeHidden();
  w.send({ release: true });
  await expect(field).toHaveValue('Esc kept it.');
  await context.close();
});

/** The microphone itself, not the window's idea of it: answers how many of its tracks are open. */
async function watchMic(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const media = navigator.mediaDevices;
    const real = media.getUserMedia.bind(media);
    const streams: MediaStream[] = [];
    (window as unknown as { micStreams: MediaStream[] }).micStreams = streams;
    media.getUserMedia = async (constraints) => {
      const stream = await real(constraints);
      streams.push(stream);
      return stream;
    };
  });
  return () => page.evaluate(() => (window as unknown as { micStreams: MediaStream[] }).micStreams.flatMap((stream) => stream.getTracks()).filter((track) => track.readyState === 'live').length);
}

test('a file or the artifacts over the box: the mic closes and nothing is posted', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  const open_ = await watchMic(page);
  const posts = w.upstreamCalls().length;
  for (const cover of [`#thread=${w.filed.thread}&file=${w.filed.attachment}&view=full`, `#thread=${w.filed.thread}&artifacts`]) {
    await openReply(page, w, w.filed.thread);
    await mic(pane(page)).click();
    await expect(line(pane(page), 'tap')).toBeVisible();
    await expect.poll(open_).toBe(1);
    await page.evaluate((hash) => {
      window.location.hash = hash;
    }, cover);
    await expect.poll(open_).toBe(0);
  }
  await openReply(page, w, w.filed.thread);
  await expect(line(pane(page), 'tap')).toHaveCount(0);
  expect(w.upstreamCalls()).toHaveLength(posts);
  await context.close();
});

test('a 403 and a challenge page: posted once, the drawn line, and only a press retries the same clip', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  const box = await openReply(page, w, w.threads[4]!);
  await box.fill('');
  const before = w.upstreamCalls().length;
  w.send({ upstream: [{ status: 403 }, { html: true }, { text: 'Third time.' }] });
  await hold(page, 900);
  await page.mouse.up();
  const refused = note(pane(page), 'refused');
  await expect(refused).toContainText('ChatGPT turned this clip down');
  await shot(page, 'failure-refused');
  await page.waitForTimeout(1200);
  expect(w.upstreamCalls()).toHaveLength(before + 1);
  await expect(sendButton(page)).toBeEnabled();

  await refused.locator('[data-voice-retry]').click();
  await expect(note(pane(page), 'refused')).toBeVisible();
  await expect.poll(() => w.upstreamCalls().length).toBe(before + 2);
  await note(pane(page), 'refused').locator('[data-voice-retry]').click();
  await expect(box).toHaveValue('Third time.');
  const calls = w.upstreamCalls();
  expect(calls).toHaveLength(before + 3);
  expect(new Set(calls.slice(before).map((call) => call.bytes)).size).toBe(1);
  await context.close();
});

test('the network: the clip is kept, Discard drops it; an expired login says what to run', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  const box = await openReply(page, w, w.threads[4]!);
  await box.fill('');
  w.send({ upstream: [{ status: 503 }] });
  await hold(page, 900);
  await page.mouse.up();
  const offline = note(pane(page), 'offline');
  await expect(offline.locator('[data-voice-retry]')).toBeVisible();
  await offline.locator('[data-voice-discard]').click();
  await expect(note(pane(page), 'offline')).toHaveCount(0);

  w.send({ upstream: [{ status: 401 }] });
  await hold(page, 900);
  await page.mouse.up();
  await expect(note(pane(page), 'expired')).toContainText('codex login');
  await context.close();
});

test('no voice heard: says so, then posts nothing', async () => {
  const w = await mainWorld();
  const { context, page } = await open(silence, w);
  const box = await openReply(page, w, w.threads[5]!);
  await box.fill('');
  const before = w.upstreamCalls().length;
  await press(page, mic(pane(page)));
  await expect(line(pane(page), 'quiet')).toBeVisible();
  await shot(page, 'no-voice-yet');
  await page.mouse.up();
  await expect(note(pane(page), 'notheard')).toBeVisible();
  expect(w.upstreamCalls()).toHaveLength(before);
  await context.close();
});

test('the browser’s prompt: says so, and the press becomes a tap; a block says how to allow it', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w, { grant: false });
  await page.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    (window as unknown as { answerPrompt: (allow: boolean) => void }).answerPrompt = () => {};
    navigator.mediaDevices.getUserMedia = (constraints) =>
      new Promise((resolve, reject) => {
        (window as unknown as { answerPrompt: (allow: boolean) => void }).answerPrompt = (allow) => (allow ? resolve(real(constraints)) : reject(new DOMException('no', 'NotAllowedError')));
      });
    navigator.permissions.query = (async () => ({ state: 'prompt' })) as unknown as typeof navigator.permissions.query;
  });
  await openReply(page, w, w.threads[5]!);
  await mic(pane(page)).click();
  await expect(line(pane(page), 'asking')).toBeVisible();
  await expect(line(pane(page), 'asking').locator('[data-voice-cancel]')).toBeVisible();
  await shot(page, 'asking');
  await page.evaluate(() => (window as unknown as { answerPrompt: (allow: boolean) => void }).answerPrompt(false));
  await expect(note(pane(page), 'blocked')).toBeVisible();
  await mic(pane(page)).click();
  await page.evaluate(() => (window as unknown as { answerPrompt: (allow: boolean) => void }).answerPrompt(true));
  await expect(line(pane(page), 'tap')).toBeVisible();
  await page.locator('[data-voice-cancel]').click();
  await context.close();
});

test('not signed in: the mic stays, dimmed, with a line and a way to Settings; Check again brings it back', async () => {
  const w = await startWorld({ config: { inboxVoice: { on: true } }, codex: { account: null } });
  const { context, page } = await open(speech, w);
  await openReply(page, w, w.threads[0]!);
  await expect(mic(pane(page))).toHaveAttribute('aria-disabled', 'true');
  const line2 = note(pane(page), 'notready');
  await expect(line2).toContainText('Voice needs Codex signed in with ChatGPT on this computer.');
  await shot(page, 'not-ready');
  const starts = w.codexStarts();
  await mic(pane(page)).click({ force: true });
  await expect(line(pane(page), 'tap')).toHaveCount(0);
  expect(w.codexStarts()).toBe(starts);

  await line2.locator('[data-voice-settings]').click();
  const status = page.locator('[data-voice-status="signedout"]');
  await expect(status).toContainText('Codex isn’t signed in');
  w.send({ codex: CHATGPT_LOGIN });
  await page.locator('[data-voice-check]').click();
  await expect(page.locator('[data-voice-status="ready"]')).toBeVisible();
  await context.close();
});

test('the API key: pasted once, last 4 after that, used in place of Codex', async () => {
  const w = await startWorld({ config: { inboxVoice: { on: true, engine: 'api' } } });
  const { context, page } = await open(speech, w);
  await page.goto(`${w.url}#settings/voice`);
  const input = page.locator('#ib-vkey');
  await expect(input).toBeVisible();
  await input.fill('sk-test-key-never-shown-4f2a');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('[data-voice-key="saved"]')).toContainText('Key saved, ending in 4f2a');
  await shot(page, 'settings-key-saved');
  await page.reload();
  await expect(page.locator('[data-voice-key="saved"]')).toBeVisible();
  expect(await page.content()).not.toContain('sk-test-key-never-shown');

  w.send({ upstream: [{ text: 'By key.' }] });
  const box = await openReply(page, w, w.threads[0]!);
  await hold(page, 900);
  await page.mouse.up();
  await expect(box).toHaveValue('By key.');
  expect(w.upstreamCalls().at(-1)).toMatchObject({ path: '/v1/audio/transcriptions', model: 'gpt-transcribe' });
  expect(w.codexStarts()).toBe(0);
  await context.close();
});

test('Phones only is the touch query: a narrow desktop window has no mic, a touch screen does', async () => {
  const w = await startWorld();
  await turnOn(w, { phones_only: true });
  const desktop = await open(speech, w);
  await openReply(desktop.page, w, w.threads[0]!);
  await expect(desktop.page.locator('[data-settings-link], .ib-rbox').first()).toBeVisible();
  await expect(desktop.page.locator('[data-voice-mic]')).toHaveCount(0);
  await desktop.context.close();

  const narrow = await open(speech, w, { viewport: { width: 390, height: 800 } });
  await openReply(narrow.page, w, w.threads[0]!);
  await expect(narrow.page.locator('[data-voice-mic]')).toHaveCount(0);
  await narrow.context.close();

  const phone = await open(speech, w, { phone: true });
  await openReply(phone.page, w, w.threads[0]!);
  await expect(mic(pane(phone.page))).toBeVisible();
  await phone.context.close();
});

test('a hold let go off the button transcribes once, as one let go on it does', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w);
  const box = await openReply(page, w, w.threads[6]!);
  const before = w.upstreamCalls().length;
  w.send({ upstream: [{ text: 'Let go elsewhere.' }] });
  await hold(page, 1000);
  await page.mouse.move(200, 200, { steps: 5 });
  await expect(line(pane(page), 'hold').locator('[data-voice-cancel]')).toBeVisible();
  await page.mouse.up();
  await expect(box).toHaveValue('Let go elsewhere.');
  expect(w.upstreamCalls()).toHaveLength(before + 1);
  await context.close();
});

test('a phone: hold to talk, the keyboard stays down, Cancel on screen, and a take ends however the finger does', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w, { phone: true });
  const cdp: CDPSession = await context.newCDPSession(page);
  const box = await openReply(page, w, w.threads[7]!);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const target = (await mic(pane(page)).boundingBox())!;
  const x = target.x + target.width / 2;
  const y = target.y + target.height / 2;
  expect(target.width).toBeGreaterThanOrEqual(36);
  const touch = (type: string, at?: [number, number]) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });

  w.send({ upstream: [{ text: 'From the phone.', hold: true }] });
  await touch('touchStart', [x, y]);
  await expect(line(pane(page), 'hold').locator('[data-voice-cancel]')).toBeVisible();
  await page.waitForTimeout(1000);
  await shot(page, 'phone-listening');
  expect(await box.evaluate((el) => el === document.activeElement)).toBe(false);
  // Nothing runs past the box, and the row never wraps.
  const row = await pane(page).locator('.ib-rbox [data-reply-row]').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, height: el.clientHeight }));
  expect(row.scroll).toBeLessThanOrEqual(row.client);
  await touch('touchEnd');
  await expect(line(pane(page), 'sending')).toBeVisible();
  await shot(page, 'phone-transcribing');
  w.send({ release: true });
  await expect(box).toHaveValue('From the phone.');
  await shot(page, 'phone-landed');

  // The finger comes up well off the button: the words land, once.
  const before = w.upstreamCalls().length;
  w.send({ upstream: [{ text: 'Off the button.' }] });
  await touch('touchStart', [x, y]);
  await expect(line(pane(page), 'hold')).toBeVisible();
  await page.waitForTimeout(1000);
  await touch('touchMove', [x - 120, y - 120]);
  await expect(line(pane(page), 'hold')).toBeVisible();
  await touch('touchEnd');
  await expect(box).toHaveValue('From the phone. Off the button.');
  expect(w.upstreamCalls()).toHaveLength(before + 1);

  // Cancel with the finger still down: nothing goes, and the finger coming up after it changes nothing.
  await touch('touchStart', [x, y]);
  await expect(line(pane(page), 'hold')).toBeVisible();
  await page.waitForTimeout(600);
  await line(pane(page), 'hold').locator('[data-voice-cancel]').click();
  await expect(mic(pane(page))).toHaveAttribute('data-state', 'idle');
  await touch('touchEnd');
  await page.waitForTimeout(400);
  expect(w.upstreamCalls()).toHaveLength(before + 1);

  // The system takes the touch (pointercancel): no take is left running, nothing goes, and the mic works again.
  await touch('touchStart', [x, y]);
  await expect(line(pane(page), 'hold')).toBeVisible();
  await page.waitForTimeout(600);
  await touch('touchCancel');
  await expect(mic(pane(page))).toHaveAttribute('data-state', 'idle');
  await expect(line(pane(page), 'hold')).toHaveCount(0);
  await page.waitForTimeout(400);
  expect(w.upstreamCalls()).toHaveLength(before + 1);
  await expect(box).toHaveValue('From the phone. Off the button.');

  w.send({ upstream: [{ text: 'Still free.' }] });
  await touch('touchStart', [x, y]);
  await expect(line(pane(page), 'hold')).toBeVisible();
  await page.waitForTimeout(1000);
  await touch('touchEnd');
  await expect(box).toHaveValue('From the phone. Off the button. Still free.');
  expect(w.upstreamCalls()).toHaveLength(before + 2);
  await context.close();
});

test('a phone: "Transcribing…" after words that nearly fill the line goes to the next line, inside the box and clear of its ⌄', async () => {
  const w = await mainWorld();
  const { context, page } = await open(speech, w, { phone: true });
  const box = await openReply(page, w, w.threads[6]!);
  // Words up to a few pixels short of the line's end, in whatever font the runner has.
  const words = await box.evaluate((el: HTMLTextAreaElement) => {
    const style = getComputedStyle(el);
    const measure = document.createElement('canvas').getContext('2d')!;
    measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 4;
    let text = '';
    for (const word of 'Cards for now but keep the totals column from the table design and show the overdue ones first'.split(' ')) {
      if (measure.measureText(text ? `${text} ${word}` : word).width > room) break;
      text = text ? `${text} ${word}` : word;
    }
    return text;
  });
  await box.fill(words);
  await box.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(el.value.length, el.value.length);
    el.blur();
  });
  w.send({ upstream: [{ text: 'Keep the totals.', hold: true }] });
  await mic(pane(page)).tap();
  await expect(line(pane(page), 'tap')).toBeVisible();
  // Long enough for the fake device's speech to be heard, or the stop ends the take with nothing sent.
  await page.waitForTimeout(1200);
  await mic(pane(page)).tap();
  await expect(line(pane(page), 'sending')).toBeVisible();
  const marker = pane(page).locator('.ib-rbox .ib-vph i');
  await expect(marker).toBeVisible();
  const at = await page.evaluate(() => {
    const rbox = document.querySelector('section.ib-pane .ib-rbox')!;
    const mirror = rbox.querySelector('[data-pn-mobile-editable-mirror]')!;
    const style = getComputedStyle(mirror);
    const outer = mirror.getBoundingClientRect();
    const word = rbox.querySelector('.ib-vph i')!.getBoundingClientRect();
    const close = rbox.querySelector('[data-reply-close]')!.getBoundingClientRect();
    return {
      text: { left: outer.left + parseFloat(style.paddingLeft), right: outer.right - parseFloat(style.paddingRight), top: outer.top + parseFloat(style.paddingTop), bottom: outer.bottom, line: parseFloat(style.lineHeight) },
      word: { left: word.left, right: word.right, top: word.top, bottom: word.bottom },
      close: { left: close.left, right: close.right, top: close.top, bottom: close.bottom },
    };
  });
  expect(at.word.left).toBeGreaterThanOrEqual(at.text.left - 0.5);
  expect(at.word.right).toBeLessThanOrEqual(at.text.right + 0.5);
  expect(at.word.bottom).toBeLessThanOrEqual(at.text.bottom + 0.5);
  expect(at.word.top, 'on the line under the words').toBeGreaterThanOrEqual(at.text.top + at.text.line - 4);
  const overlaps = at.word.left < at.close.right && at.close.left < at.word.right && at.word.top < at.close.bottom && at.close.top < at.word.bottom;
  expect(overlaps, 'clear of the ⌄').toBe(false);
  await shot(page, 'phone-transcribing-next-line');
  w.send({ release: true });
  await expect(box).toHaveValue(`${words} Keep the totals.`);
  await context.close();
});

test.describe('a take being transcribed outlives full screen’s card', () => {
  const engines = [
    { name: 'Chromium', ios: false },
    { name: 'WebKit', ios: true },
  ] as const;
  const box = (page: Page) => page.locator('section.ib-pane textarea.ib-rtext');
  const finish = async (page: Page, context: BrowserContext) => {
    await expect(page.getByText('Tell your agents', { exact: false })).toHaveCount(0);
    await context.close();
  };
  const fileHash = (w: World) => `#thread=${w.filed.thread}&file=${w.filed.attachment}&view=full`;
  const draftOf = async (w: World, thread: string) => {
    const answer = await fetch(new URL(`/api/inbox/threads/${thread}/draft`, w.url));
    return ((await answer.json()) as { draft?: { body?: string } | null }).draft?.body ?? null;
  };
  /** Seed a comment on the file, so the sheet has a row to edit. */
  const seedComment = async (w: World) => {
    const answer = await fetch(new URL('/api/inbox/annotations', w.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', Origin: new URL(w.url).origin },
      body: JSON.stringify({ attachment_id: w.filed.attachment, version: 'current', annotation: { id: 'c-1', type: 'COMMENT', text: 'A thought', originalText: '', blockId: 'img', offset: 0, startMeta: { parentTagName: 'img', parentIndex: 0, textOffset: 0 }, endMeta: { parentTagName: 'img', parentIndex: 0, textOffset: 0 }, createdA: Date.now() } }),
    });
    expect(answer.status).toBe(200);
  };

  for (const engine of engines) {
    test.describe(engine.name, () => {
      let browser: Browser;
      test.beforeAll(async () => {
        browser = engine.ios ? await webkit.launch({ args: [] }) : speech;
      });
      test.afterAll(async () => {
        if (engine.ios) await browser.close();
      });

      const start = async (options: { phone?: boolean; width?: number; height?: number } = {}) => {
        const w = await startWorld();
        await turnOn(w);
        const phone = options.phone ?? true;
        const context = await browser.newContext({ viewport: { width: options.width ?? 390, height: options.height ?? 844 }, ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
        if (!engine.ios) await context.grantPermissions(['microphone'], { origin: new URL(w.url).origin });
        const page = await context.newPage();
        if (engine.ios) await page.addInitScript(toneForAMicrophone);
        return { w, context, page };
      };
      /** On the card's Reply tab with words and a take listening, its answer held. */
      const listening = async (page: Page, w: World, upstream: Record<string, unknown> = { text: 'Landed.', hold: true }) => {
        const card = page.locator('[data-fcomp]');
        await expect(card).toBeVisible();
        await page.locator('[data-fcomp-mode="reply"]').click();
        const field = card.locator('[data-fcomp-field] textarea');
        await field.fill('Before.');
        w.send({ upstream: [upstream] });
        await mic(card).click();
        await expect(line(card, 'tap')).toBeVisible();
        await page.waitForTimeout(1200);
        return { card, field };
      };
      /** The same, the mic stopped: the take is being transcribed. */
      const transcribing = async (page: Page, w: World, upstream?: Record<string, unknown>) => {
        const taken = await listening(page, w, upstream);
        await mic(taken.card).click();
        await expect(line(taken.card, 'sending')).toBeVisible();
        return taken;
      };
      const writeTheReply = (page: Page) => page.locator('[data-full-view-foot]').getByRole('button', { name: 'Write the reply' }).click();
      const openTheSheet = (page: Page) => page.locator('[data-full-view-bar] .ib-fvcount').click();

      test('Write the reply: the words reach the thread’s box, and its draft', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        const { card } = await listening(page, w);
        await openTheSheet(page);
        await writeTheReply(page);
        await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
        await expect(card).toHaveCount(0);
        await expect(box(page)).toHaveValue('Before.');
        w.send({ release: true });
        await expect(box(page)).toHaveValue('Before. Landed.');
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before. Landed.');
        await finish(page, context);
      });

      test('a comment being written never stops Write the reply: the file closes on that press and the words still reach the reply', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        const { card } = await transcribing(page, w);
        await page.locator('[data-fcomp-mode="comment"]').click();
        await card.locator('[data-image-composer] textarea').fill('A thought');
        await openTheSheet(page);
        await writeTheReply(page);
        await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
        await expect(page.locator('[data-step-guard]')).toHaveCount(0);
        await expect(box(page)).toHaveValue('Before.');
        w.send({ release: true });
        await expect(box(page)).toHaveValue('Before. Landed.');
        await finish(page, context);
      });

      test('the Comment tab: the words wait in the reply, Esc there leaves the take alone, and Reply’s Send is on again', async () => {
        const { w, context, page } = await start({ phone: false, width: 1440, height: 900 });
        await page.goto(`${w.url}${fileHash(w)}`);
        const { card, field } = await transcribing(page, w);
        await page.locator('[data-fcomp-mode="comment"]').click();
        // An empty comment field's Escape leaves full screen (f1fca8422b); with words it leaves only the field.
        await card.locator('[data-image-composer] textarea').fill('A thought');
        await page.keyboard.press('Escape');
        await expect(card).toBeVisible();
        w.send({ release: true });
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before. Landed.');
        await page.locator('[data-fcomp-mode="reply"]').click();
        await expect(field).toHaveValue('Before. Landed.');
        await expect(card.locator('[data-fcomp-send]')).toBeEnabled();
        await finish(page, context);
      });

      test('back on the Reply tab before the answer: the take shows, Send waits, and the words land in the field', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        const { card, field } = await transcribing(page, w);
        await page.locator('[data-fcomp-mode="comment"]').click();
        await page.locator('[data-fcomp-mode="reply"]').click();
        await expect(line(card, 'sending')).toBeVisible();
        await expect(card.locator('[data-fcomp-send]')).toBeDisabled();
        w.send({ release: true });
        await expect(field).toHaveValue('Before. Landed.');
        await expect(line(card, 'sending')).toBeHidden();
        await expect(card.locator('[data-fcomp-send]')).toBeEnabled();
        await finish(page, context);
      });

      test('browser Back: the words reach the thread’s box', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}#thread=${w.filed.thread}`);
        await expect(pane(page)).toBeVisible();
        await page.evaluate((hash) => (location.hash = hash), fileHash(w));
        const { card } = await transcribing(page, w);
        await page.goBack();
        await expect(card).toHaveCount(0);
        w.send({ release: true });
        await expect(box(page)).toHaveValue('Before. Landed.');
        await finish(page, context);
      });

      for (const moved of ['another thread', 'the list'] as const) {
        test(`moved on to ${moved}: the words go to the first thread’s draft, never the open one`, async () => {
          const { w, context, page } = await start();
          await page.goto(`${w.url}${fileHash(w)}`);
          const { card } = await transcribing(page, w);
          // A draft that saved "Before." only: what a landing adds to.
          await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before.');
          const other = w.threads[0]!;
          await page.evaluate((hash) => (location.hash = hash), moved === 'the list' ? '' : `#thread=${other}`);
          await expect(card).toHaveCount(0);
          if (moved === 'another thread') await expect(pane(page)).toContainText('Voice thread 0');
          w.send({ release: true });
          await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before. Landed.');
          expect(await draftOf(w, other)).toBeNull();
          if (moved === 'another thread') await expect(box(page)).toHaveCount(0);
          await page.evaluate((hash) => (location.hash = hash), `#thread=${w.filed.thread}`);
          await expect(box(page)).toHaveValue('Before. Landed.');
          await finish(page, context);
        });
      }

      test('moved on to a file in another thread: its card stays empty and the words go to the first thread’s draft', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        const { card, field } = await transcribing(page, w);
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before.');
        await page.evaluate((hash) => (location.hash = hash), `#thread=${w.filedToo.thread}&file=${w.filedToo.attachment}&view=full`);
        await expect.poll(() => page.evaluate(() => location.hash)).toContain(w.filedToo.thread);
        await expect(card).toBeVisible();
        await page.locator('[data-fcomp-mode="reply"]').click();
        await expect(field).toHaveValue('');
        w.send({ release: true });
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before. Landed.');
        await expect(field).toHaveValue('');
        expect(await draftOf(w, w.filedToo.thread)).toBeNull();
        await finish(page, context);
      });

      /** Replies held until `go`; `answer` what the Send then meets. */
      const holdSend = async (page: Page, answer: 'goes' | 'refused' = 'goes') => {
        let go = () => {};
        const held = new Promise<void>((done) => (go = done));
        await page.route('**/reply**', async (route) => {
          await held;
          if (answer === 'goes') await route.continue();
          else await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"refused","code":"validation_error"}' });
        });
        return go;
      };
      /** Back on the thread's foot: the words kept as its draft. */
      const editDraft = async (page: Page) => {
        await page.locator('.ib-pfoot').getByRole('button', { name: 'Edit draft' }).click();
        return box(page);
      };

      test('a Send from the box while the take is on its way: the words wait for it, and are the next draft', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        await listening(page, w);
        await openTheSheet(page);
        await writeTheReply(page);
        await expect(box(page)).toHaveValue('Before.');
        const go = await holdSend(page);
        await sendButton(page).click();
        w.send({ release: true });
        await expect.poll(() => w.upstreamCalls().length).toBeGreaterThan(0);
        await page.waitForTimeout(300);
        go();
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Landed.');
        await expect(await editDraft(page)).toHaveValue('Landed.');
        await finish(page, context);
      });

      for (const order of ['the words wait for the Send, then the person leaves', 'the person leaves, then the words come'] as const) {
        test(`a Send on its way, ${order}: only the new words stay, so a later Send cannot repeat the first`, async () => {
          const { w, context, page } = await start();
          await page.goto(`${w.url}${fileHash(w)}`);
          await listening(page, w);
          await openTheSheet(page);
          await writeTheReply(page);
          await expect(box(page)).toHaveValue('Before.');
          await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before.');
          const go = await holdSend(page);
          await sendButton(page).click();
          const leave = () => page.evaluate(() => (location.hash = ''));
          const answered = async () => {
            w.send({ release: true });
            await expect.poll(() => w.upstreamCalls().length).toBeGreaterThan(0);
            await page.waitForTimeout(300);
          };
          if (order.startsWith('the words')) {
            await answered();
            await leave();
          } else {
            await leave();
            await answered();
          }
          await expect(pane(page)).toHaveCount(0);
          expect(await draftOf(w, w.filed.thread)).toBe('Before.');
          go();
          await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Landed.');
          await finish(page, context);
        });
      }

      test('a Send refused after the person left: its words stay, with the new ones after them', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        await listening(page, w);
        await openTheSheet(page);
        await writeTheReply(page);
        await expect(box(page)).toHaveValue('Before.');
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before.');
        const go = await holdSend(page, 'refused');
        await sendButton(page).click();
        await page.evaluate(() => (location.hash = ''));
        w.send({ release: true });
        await expect.poll(() => w.upstreamCalls().length).toBeGreaterThan(0);
        await page.waitForTimeout(300);
        go();
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before. Landed.');
        await finish(page, context);
      });

      test('Cancel with its save still on the way when the words come: both stay, the typed words first', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        await listening(page, w);
        await openTheSheet(page);
        await writeTheReply(page);
        await expect(box(page)).toHaveValue('Before.');
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before.');
        // Saves reach the Inbox one at a time, as they went out, and the first waits to be let go.
        let go = () => {};
        const first = new Promise<void>((done) => (go = done));
        let turn: Promise<unknown> = first;
        await page.route('**/draft', async (route) => {
          if (route.request().method() === 'GET') return route.continue();
          const mine = turn;
          let done = () => {};
          turn = new Promise<void>((next) => (done = next));
          await mine;
          await route.fulfill({ response: await route.fetch() });
          done();
        });
        await box(page).focus();
        await page.keyboard.type(' Typed.');
        await pane(page).locator('.ib-rbox [data-reply-close]').click();
        await expect(box(page)).toHaveCount(0);
        w.send({ release: true });
        await expect.poll(() => w.upstreamCalls().length).toBeGreaterThan(0);
        await page.waitForTimeout(300);
        go();
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before. Typed. Landed.');
        await expect(await editDraft(page)).toHaveValue('Before. Typed. Landed.');
        await finish(page, context);
      });

      test('someone typing in the box when the words come: they go at the end, and the caret stays', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        await listening(page, w);
        await openTheSheet(page);
        await writeTheReply(page);
        await expect(box(page)).toHaveValue('Before.');
        await box(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
        await page.keyboard.type('X');
        await expect(box(page)).toHaveValue('BefXore.');
        w.send({ release: true });
        await expect(box(page)).toHaveValue('BefXore. Landed.');
        await page.keyboard.type('Y');
        await expect(box(page)).toHaveValue('BefXYore. Landed.');
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('BefXYore. Landed.');
        await finish(page, context);
      });

      for (const focus of ['the mic', 'nowhere'] as const) {
        test(`words landing with focus on ${focus} go in as one undo step`, async () => {
          const { w, context, page } = await start({ phone: false, width: 1440, height: 900 });
          const field = await openReply(page, w, w.threads[1]!);
          await field.fill('Cards.');
          w.send({ upstream: [{ text: 'One step.', hold: true }] });
          await mic(pane(page)).focus();
          await page.keyboard.press('Enter');
          await expect(line(pane(page), 'tap')).toBeVisible();
          await page.waitForTimeout(1200);
          await page.keyboard.press('Enter');
          await expect(line(pane(page), 'sending')).toBeVisible();
          if (focus === 'nowhere') await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          w.send({ release: true });
          await expect(field).toHaveValue('Cards. One step.');
          // Where focus went stays where it went.
          if (focus === 'the mic') await expect(mic(pane(page))).toBeFocused();
          await expect(pane(page).locator('mark.ib-vmark')).toHaveCount(0, { timeout: 5_000 });
          await field.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
          // WebKit's step takes the filled words too; what counts is that the dictated ones go.
          await expect(field).not.toHaveValue(/One step/);
          await finish(page, context);
        });
      }

      const missed = (page: Page) => pane(page).locator('.ib-error').filter({ hasText: 'Dictation failed' });

      test('the answer fails with nothing left to show it: the thread says so, and Retry sends it again', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        await listening(page, w, { status: 403, html: '<html>blocked</html>', hold: true });
        await openTheSheet(page);
        await writeTheReply(page);
        await expect(box(page)).toHaveValue('Before.');
        w.send({ release: true });
        await expect(missed(page)).toBeVisible();
        await expect(box(page)).toHaveValue('Before.');
        w.send({ upstream: [{ text: 'Second try.' }] });
        await missed(page).locator('[data-late-voice-retry]').click();
        await expect(box(page)).toHaveValue('Before. Second try.');
        await expect(missed(page)).toHaveCount(0);
        await finish(page, context);
      });

      test('the answer fails after the person moved on: coming back, the thread says so, and Discard ends it', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        await transcribing(page, w, { status: 403, html: '<html>blocked</html>', hold: true });
        await page.evaluate((hash) => (location.hash = hash), `#thread=${w.threads[0]}`);
        await expect(pane(page)).toContainText('Voice thread 0');
        w.send({ release: true });
        await expect.poll(() => w.upstreamCalls().length).toBeGreaterThan(0);
        await page.waitForTimeout(300);
        await expect(missed(page)).toHaveCount(0);
        await page.evaluate((hash) => (location.hash = hash), `#thread=${w.filed.thread}`);
        await expect(missed(page)).toBeVisible();
        await missed(page).locator('[data-late-voice-discard]').click();
        await expect(missed(page)).toHaveCount(0);
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before.');
        await finish(page, context);
      });

      test('the draft will not take the words after the person moved on: coming back, Retry lands them', async () => {
        const { w, context, page } = await start();
        await page.goto(`${w.url}${fileHash(w)}`);
        await transcribing(page, w);
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before.');
        await page.evaluate(() => (location.hash = ''));
        await expect(pane(page)).toHaveCount(0);
        await page.route('**/draft', (route) => (route.request().method() === 'GET' ? route.continue() : route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' })));
        w.send({ release: true });
        await expect.poll(() => w.upstreamCalls().length).toBeGreaterThan(0);
        await page.waitForTimeout(500);
        await page.unroute('**/draft');
        expect(await draftOf(w, w.filed.thread)).toBe('Before.');
        await page.evaluate((hash) => (location.hash = hash), `#thread=${w.filed.thread}`);
        await expect(missed(page)).toBeVisible();
        await missed(page).locator('[data-late-voice-retry]').click();
        await expect(missed(page)).toHaveCount(0);
        await expect.poll(() => draftOf(w, w.filed.thread)).toBe('Before. Landed.');
        await finish(page, context);
      });

      test('a mic still listening stops when the field goes, and nothing is sent', async () => {
        const { w, context, page } = await start();
        const open_ = engine.ios ? null : await watchMic(page);
        await page.goto(`${w.url}${fileHash(w)}`);
        const { card, field } = await listening(page, w, { text: 'Never sent.' });
        if (open_) await expect.poll(open_).toBe(1);
        await page.locator('[data-fcomp-mode="comment"]').click();
        if (open_) await expect.poll(open_).toBe(0);
        await page.waitForTimeout(400);
        expect(w.upstreamCalls()).toHaveLength(0);
        await page.locator('[data-fcomp-mode="reply"]').click();
        await expect(line(card, 'tap')).toBeHidden();
        await expect(field).toHaveValue('Before.');
        await finish(page, context);
      });

      test('a narrow desktop window: a late transcript goes to the reply, not the comment being edited in the sheet', async () => {
        const { w, context, page } = await start({ phone: false, width: 500, height: 800 });
        await seedComment(w);
        await page.goto(`${w.url}${fileHash(w)}`);
        const { field } = await listening(page, w);
        await openTheSheet(page);
        await page.locator('[data-full-view-foot]').waitFor();
        const edit = page.locator('.ib-apanel').getByRole('button', { name: 'Edit annotation', exact: true });
        await edit.hover();
        await edit.click();
        const editing = page.locator(':focus');
        await page.keyboard.type(' typed');
        const typed = await editing.inputValue();
        w.send({ release: true });
        await expect(field).toHaveValue('Before. Landed.');
        await expect(editing).toHaveValue(typed);
        expect(typed).not.toContain('Landed');
        await finish(page, context);
      });

      test('Mod+Enter from the card’s tabs waits for the take, as the Send button does', async () => {
        const { w, context, page } = await start({ phone: false, width: 1440, height: 900 });
        await page.goto(`${w.url}${fileHash(w)}`);
        const { card, field } = await transcribing(page, w);
        await page.locator('[data-fcomp-mode="reply"]').focus();
        await page.keyboard.press('ControlOrMeta+Enter');
        await page.waitForTimeout(300);
        await expect(card.locator('[data-fcomp-sent]')).toHaveCount(0);
        await expect(field).toHaveValue('Before.');
        w.send({ release: true });
        await expect(field).toHaveValue('Before. Landed.');
        await finish(page, context);
      });
    });
  }
});

test.describe('New message dictates as the reply box does', () => {
  const SESSION = 'ses-voice-compose';
  /** One live agent, told to the page: this world's sessions never poll. Sending is answered by the page too. */
  const liveAgent = {
    serverSession: 'voice',
    home: '/tmp',
    projects: [{ project: { id: 'prj_voice', name: 'billing', root: '/tmp/billing' }, sessions: [{ host: 'claude-code', session: SESSION, root: '/tmp/billing', started_at: '2026-11-01T10:00:00.000Z', last_seen_at: '2026-11-01T10:00:00.000Z' }] }],
  };
  const sheet = (page: Page) => page.locator('dialog[data-compose]');
  const field = (page: Page) => sheet(page).locator('[data-compose-text] textarea');

  async function openCompose(page: Page, w: World, options: { pick?: boolean; agent?: boolean } = {}) {
    if (options.agent !== false) await page.route('**/api/inbox/sessions*', (route) => route.fulfill({ json: liveAgent }));
    await page.goto(w.url);
    await page.locator('.ib-lhead [data-open-compose], [data-window-strip] [data-open-compose]').filter({ visible: true }).first().click();
    // To: a computer's line at the top, a phone's pill in the foot's row ("No agent is running" is a span in either).
    await expect(sheet(page).locator('[data-compose-to]').first()).toBeVisible();
    await expect(sheet(page).locator('[data-loading]')).toHaveCount(0);
    if (options.pick) {
      await sheet(page).locator('[data-compose-to]').click();
      await sheet(page).locator(`[data-compose-session="${SESSION}"]`).click();
      await expect(sheet(page).locator('[data-compose-to]')).toHaveAttribute('data-compose-to', SESSION);
    }
  }

  interface Row {
    mic: { left: number; right: number };
    row: { left: number; right: number; height: number };
    /** Where the row's end is for the mic: Send's left edge, or the row's right edge with no Send on it. */
    end: number;
    bars: number;
    level: string;
  }

  /** The row as drawn. `bars`: the level's strokes with room to show. */
  const readRow = (scope: Locator) =>
    scope.evaluate((box) => {
      const row = box.querySelector('[data-reply-row], .ib-cp-foot')!.getBoundingClientRect();
      const mic = box.querySelector('[data-voice-mic]')!.getBoundingClientRect();
      // A phone's reply box has Send right after the mic too (approval "inbox-reply-box", T6).
      const send = box.querySelector('.ib-cp-foot [data-compose-send], [data-reply-row][data-phone] [data-reply-send]')?.getBoundingClientRect();
      const strip = box.querySelector('.ib-vbars');
      const room = strip?.getBoundingClientRect();
      const strokes = strip ? [...strip.children] : [];
      const shown = strokes.filter((stroke) => {
        const at = stroke.getBoundingClientRect();
        return room !== undefined && at.left >= room.left - 0.5 && at.right <= room.right + 0.5;
      });
      return {
        mic: { left: mic.left, right: mic.right },
        row: { left: row.left, right: row.right, height: row.height },
        end: send?.left ?? row.right,
        bars: shown.length,
        level: shown.map((stroke) => (stroke as HTMLElement).style.transform).join(' '),
      };
    }) as Promise<Row>;

  /** Listening, the level on screen and moving, the mic where it was, nothing drawn over the words. */
  async function listensWell(page: Page, scope: Locator, row: Row, name: string, wordFits: boolean) {
    await expect.poll(async () => (await readRow(scope)).mic.left, { message: `${name}: the mic stays under the finger` }).toBeCloseTo(row.mic.left, 0);
    const first = await readRow(scope);
    // All ten of a phone's strokes: Send shares this row, and the word gives them its room.
    expect(first.bars, `${name}: the level is drawn`).toBe(10);
    const word = await scope.locator('[data-voice-line] b').evaluate((el) => ({ shown: el.checkVisibility(), clipped: el.scrollWidth > el.clientWidth }));
    expect(word.shown, `${name}: "Listening" is there only where it fits`).toBe(wordFits);
    if (word.shown) expect(word.clipped, `${name}: the word is whole`).toBe(false);
    await expect.poll(async () => (await readRow(scope)).level, { message: `${name}: the level moves` }).not.toBe(first.level);
    const parts = await scope.evaluate((box) => ['[data-voice-line] b', '[data-voice-cancel]', '.ib-vbars', '.ib-dttime', '[data-voice-mic]', '.ib-cp-status'].flatMap((selector) => {
      const el = box.querySelector(selector);
      const at = el?.getBoundingClientRect();
      return at && at.width > 0 && el!.checkVisibility() ? [{ selector, left: at.left, right: at.right }] : [];
    }));
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.left, `${name}: ${parts[i]!.selector} clear of ${parts[i - 1]!.selector}`).toBeGreaterThanOrEqual(parts[i - 1]!.right - 0.5);
    expect(parts.map((part) => part.selector), `${name}: in the reply box's order, and nothing else`).toEqual([...(wordFits ? ['[data-voice-line] b'] : []), '[data-voice-cancel]', '.ib-vbars', '.ib-dttime', '[data-voice-mic]']);
  }

  const onTheRight = (row: Row, name: string) => {
    // Soft: the side and the level are two faults, and the run should show both.
    expect.soft(row.end - row.mic.right, `${name}: the mic is at the row's right end`).toBeLessThanOrEqual(24);
    expect.soft(row.end - row.mic.right, `${name}: and clear of what comes after it`).toBeGreaterThanOrEqual(0);
  };

  const keyboardUp = (page: Page, ios: boolean, height: number) =>
    page.evaluate(
      ({ ios, height }) => {
        const vv = window.visualViewport!;
        const full = window.innerHeight;
        Object.defineProperty(vv, 'height', { configurable: true, get: () => full - height });
        if (ios) Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => full - height });
        vv.dispatchEvent(new Event('resize'));
        if (ios) {
          window.scrollTo(0, height);
          window.dispatchEvent(new Event('scroll'));
        }
      },
      { ios, height },
    );

  const ENGINES = [
    { name: 'Chromium', device: devices['Pixel 7'], ios: false },
    { name: 'WebKit', device: devices['iPhone 15'], ios: true },
  ] as const;
  const SIZES = [
    { width: 390, height: 660, keyboard: 403 },
    { width: 320, height: 568, keyboard: 353 },
    // Between the narrowest and the owner's phone (New message's Send is the round arrow at every phone width now).
    { width: 360, height: 640, keyboard: 383 },
    { width: 375, height: 667, keyboard: 410 },
    { width: 389, height: 660, keyboard: 403 },
    // Where "Listening" fits whole.
    { width: 430, height: 740, keyboard: 483 },
  ] as const;

  for (const engine of ENGINES) {
    test(`${engine.name} as a phone: keys typed while the words are on their way are kept, and the one that clears the highlight`, async () => {
      const w = await mainWorld();
      const browser = engine.ios ? await webkit.launch({ args: [] }) : speech;
      try {
        const context = await browser.newContext({ userAgent: engine.device.userAgent, isMobile: true, hasTouch: true, deviceScaleFactor: 2, viewport: { width: 390, height: 660 } });
        if (!engine.ios) await context.grantPermissions(['microphone'], { origin: new URL(w.url).origin });
        const page = await context.newPage();
        if (engine.ios) await page.addInitScript(toneForAMicrophone);
        await openCompose(page, w, { pick: false });
        await field(page).fill('Cards.');
        w.send({ upstream: [{ text: 'Then these.', hold: true }] });
        await mic(sheet(page)).tap();
        await expect(line(sheet(page), 'tap')).toBeVisible();
        await page.waitForTimeout(1200);
        await mic(sheet(page)).tap();
        await expect(line(sheet(page), 'sending')).toBeVisible();
        await field(page).focus();
        await page.keyboard.type('xyz');
        await expect(field(page)).toHaveValue('Cards.xyz');
        w.send({ release: true });
        await expect(field(page)).toHaveValue('Cards.xyz Then these.');
        await expect(sheet(page).locator('mark.ib-vmark')).toBeVisible();
        await page.keyboard.type('abc');
        await expect(field(page)).toHaveValue('Cards.xyz Then these.abc');
        await context.close();
      } finally {
        if (engine.ios) await browser.close();
      }
    });

    test(`${engine.name} as a phone: the mic on the same side, the level drawn and moving, keyboard down and up`, async () => {
      const w = await mainWorld();
      const browser = engine.ios ? await webkit.launch({ args: [] }) : speech;
      try {
        for (const size of SIZES) {
          for (const keyboard of [false, true]) {
            const start = async () => {
              const context = await browser.newContext({ userAgent: engine.device.userAgent, isMobile: true, hasTouch: true, deviceScaleFactor: 2, viewport: { width: size.width, height: size.height } });
              if (!engine.ios) await context.grantPermissions(['microphone'], { origin: new URL(w.url).origin });
              const page = await context.newPage();
              if (engine.ios) await page.addInitScript(toneForAMicrophone);
              return { context, page };
            };
            const where = `${size.width} px, keyboard ${keyboard ? 'up' : 'down'}`;

            const reply = await start();
            const box = await openReply(reply.page, w, w.threads[0]!);
            await box.focus();
            await expect(mic(pane(reply.page))).toBeVisible();
            if (keyboard) await keyboardUp(reply.page, engine.ios, size.keyboard);
            onTheRight(await readRow(pane(reply.page)), `reply, ${where}`);
            await mic(pane(reply.page)).tap();
            await expect(line(pane(reply.page), 'tap')).toBeVisible();
            expect((await readRow(pane(reply.page))).bars, `reply, ${where}: the level is drawn`).toBeGreaterThanOrEqual(4);
            await reply.context.close();

            for (const pick of [false, true]) {
              const name = `New message, ${pick ? 'an agent chosen' : 'none chosen'}, ${where}`;
              const { context, page } = await start();
              await openCompose(page, w, { pick });
              await field(page).focus();
              await expect(mic(sheet(page))).toBeVisible();
              if (keyboard) {
                await keyboardUp(page, engine.ios, size.keyboard);
                await expect(page.locator('html')).toHaveAttribute('data-ib-keyboard', '');
              }
              const rest = await readRow(sheet(page));
              onTheRight(rest, name);
              await mic(sheet(page)).tap();
              await expect(line(sheet(page), 'tap')).toBeVisible();
              await listensWell(page, sheet(page), rest, name, size.width >= 430);
              const seen = await sheet(page).locator('.ib-cp-foot').boundingBox();
              expect(seen!.height, `${name}: still one row`).toBeLessThanOrEqual(rest.row.height + 0.5);
              expect(seen!.y + seen!.height, `${name}: the row is above the keyboard`).toBeLessThanOrEqual(size.height - (keyboard ? size.keyboard : 0) + 0.5);
              await expect(sheet(page).locator('[data-compose-send]')).toBeDisabled();
              await context.close();
            }
          }
        }
      } finally {
        if (engine.ios) await browser.close();
      }
    });
  }

  test('a desktop: the mic at the right, with room for the level, and Send still last', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w);
    await openReply(page, w, w.threads[0]!);
    // The reply box on a computer has the mic at the left, after Send, the paperclip and Skills (approval
    // "inbox-reply-box", T6; inbox-reply-foot-phone.spec.ts checks the order). New message keeps it at the right, by Send.
    const reply = await readRow(pane(page));
    expect(reply.mic.right, 'reply: the mic is in the row’s left half').toBeLessThan((reply.row.left + reply.row.right) / 2);
    await openCompose(page, w);
    await field(page).fill('Words already here');
    // Past the dialog's opening scale, so the place read is where it stays.
    await page.waitForTimeout(250);
    const rest = await readRow(sheet(page));
    onTheRight(rest, 'New message');
    const save = sheet(page).locator('[data-compose-save]');
    const saveAtRest = (await save.boundingBox())!;
    await mic(sheet(page)).click();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await expect.poll(async () => (await readRow(sheet(page))).mic.left).toBeCloseTo(rest.mic.left, 0);
    expect((await save.boundingBox())!.x, 'starting to listen moves Save draft nowhere').toBeCloseTo(saveAtRest.x, 0);
    await page.waitForTimeout(1200);
    const live = await readRow(sheet(page));
    expect(live.bars, 'the level has its room').toBeGreaterThanOrEqual(20);
    const send = (await sheet(page).locator('[data-compose-send]').boundingBox())!;
    expect(send.x, 'Send is after the mic').toBeGreaterThanOrEqual(live.mic.right);
    const bars = (await sheet(page).locator('.ib-vbars').boundingBox())!;
    expect(bars.x + bars.width, 'the status stops short of Save draft').toBeLessThanOrEqual(saveAtRest.x + 0.5);
    await page.locator('[data-voice-cancel]').click();
    await expect(line(sheet(page), 'tap')).toHaveCount(0);
    expect((await save.boundingBox())!.x, 'nor does stopping').toBeCloseTo(saveAtRest.x, 0);
    await context.close();
  });

  test('a desktop: a failed microphone’s note sits on the dialog, with no band of its own', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w);
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
    });
    await openCompose(page, w);
    await mic(sheet(page)).click();
    await expect(note(sheet(page), 'blocked')).toBeVisible();
    await expect(note(sheet(page), 'blocked')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await context.close();
  });

  test('a phone: no tap does nothing. A mic that throws as it opens goes back to rest; one still opening shows it, and waits', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w, { phone: true });
    await page.addInitScript(() => {
      const faults = window as unknown as { throwAudio?: number; slowMic?: boolean };
      const Real = window.AudioContext;
      window.AudioContext = class extends Real {
        constructor(...args: ConstructorParameters<typeof AudioContext>) {
          if (faults.throwAudio) {
            faults.throwAudio -= 1;
            throw new DOMException('refused', 'InvalidStateError');
          }
          super(...args);
        }
      };
      // A slow mic answers when the test says so (`openMic`); until then it is a mic that hasn't opened.
      const media = navigator.mediaDevices;
      const real = media.getUserMedia.bind(media);
      const w = window as unknown as { openMic?: () => void };
      media.getUserMedia = (constraints) => {
        if (!faults.slowMic) return real(constraints);
        return new Promise((resolve, reject) => (w.openMic = () => real(constraints).then(resolve, reject)));
      };
    });
    await openCompose(page, w, { pick: true });
    const send = sheet(page).locator('[data-compose-send]');
    await field(page).fill('Words');

    // The AudioContext refused: a line, Send free, and the next tap records.
    await page.evaluate(() => ((window as unknown as { throwAudio: number }).throwAudio = 1));
    await mic(sheet(page)).tap();
    await expect(note(sheet(page), 'micfailed')).toBeVisible();
    await expect(mic(sheet(page))).toHaveAttribute('data-state', 'idle');
    await expect(send).toBeEnabled();
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await page.locator('[data-voice-cancel]').click();
    await expect(mic(sheet(page))).toHaveAttribute('data-state', 'idle');

    // A slow mic: the tap shows at once (lit, spinning, then "Opening the mic…" with Cancel). A second tap cancels
    // nothing and keeps that look, and the take listens once the mic opens.
    await page.evaluate(() => ((window as unknown as { slowMic: boolean }).slowMic = true));
    await mic(sheet(page)).tap();
    await expect(mic(sheet(page))).toHaveAttribute('data-state', 'live');
    await expect(mic(sheet(page)).locator('.ib-spin')).toBeVisible();
    await expect(line(sheet(page), 'opening')).toBeVisible();
    await mic(sheet(page)).tap();
    await page.waitForTimeout(300);
    await expect(mic(sheet(page)).locator('.ib-spin')).toBeVisible();
    await expect(line(sheet(page), 'opening')).toBeVisible();
    await page.evaluate(() => (window as unknown as { openMic: () => void }).openMic());
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await expect(mic(sheet(page)).locator('.ib-spin')).toHaveCount(0);
    await page.locator('[data-voice-cancel]').click();
    await expect(mic(sheet(page))).toHaveAttribute('data-state', 'idle');

    // One that never opens: Cancel on the bar is the way out (and on its own it gives up after 10 s: voiceSession.test.ts).
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'opening')).toBeVisible();
    await expect(send).toBeDisabled();
    await page.locator('[data-voice-cancel]').click();
    await expect(mic(sheet(page))).toHaveAttribute('data-state', 'idle');
    await expect(send).toBeEnabled();
    await page.evaluate(() => ((window as unknown as { slowMic: boolean }).slowMic = false));
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await page.locator('[data-voice-cancel]').click();
    await expect(field(page)).toHaveValue('Words');
    await context.close();
  });

  test('a phone: words land at the cursor with the keyboard down, Send waits, then sends them', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w, { phone: true });
    let sent: { body?: string } | null = null;
    await page.route('**/api/inbox/messages', async (route) => {
      sent = route.request().postDataJSON() as { body?: string };
      await route.fulfill({ json: { thread_id: w.threads[0], message: {}, replayed: false } });
    });
    await openCompose(page, w, { pick: true });
    const text = field(page);
    await text.fill('Cards. and more');
    await text.evaluate((el: HTMLTextAreaElement) => {
      el.setSelectionRange(6, 6);
      el.blur();
    });
    const send = sheet(page).locator('[data-compose-send]');
    await expect(send).toBeEnabled();

    w.send({ upstream: [{ text: 'Keep the totals.', hold: true }] });
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await expect(send).toBeDisabled();
    await page.waitForTimeout(1200);
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'sending')).toBeVisible();
    await expect(sheet(page).locator('.ib-vcaret.ib-vstill')).toBeVisible();
    await expect(send).toBeDisabled();
    await expect(text).toHaveValue('Cards. and more');
    w.send({ release: true });
    await expect(text).toHaveValue('Cards. Keep the totals. and more');
    await expect(sheet(page).locator('mark.ib-vmark')).toHaveText(/Keep the totals\./);
    expect(await text.evaluate((el) => el === document.activeElement), 'the keyboard stays down').toBe(false);
    await expect(send).toBeEnabled();
    await send.click();
    await expect.poll(() => sent?.body).toBe('Cards. Keep the totals. and more');
    await context.close();
  });

  test('a phone: the take\'s Cancel keeps the words; compose\'s Cancel mid-take lets the microphone go and keeps them as a draft', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w, { phone: true });
    const mics = await watchMic(page);
    await openCompose(page, w);
    const text = field(page);
    await text.fill('Kept words');
    await text.blur();
    const posts = w.upstreamCalls().length;

    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await sheet(page).locator('[data-voice-cancel]').tap();
    await expect(line(sheet(page), 'tap')).toHaveCount(0);
    await expect.poll(mics).toBe(0);
    await expect(sheet(page)).toBeVisible();
    await expect(text).toHaveValue('Kept words');

    // Compose's Cancel while the mic listens: the take is let go (nothing sent), and the words are kept as a draft.
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await sheet(page).locator('[data-compose-cancel]').tap();
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(mics, { message: 'closing compose leaves no microphone open' }).toBe(0);
    await expect.poll(() => savedDrafts(w)).toContain('Kept words');
    expect(w.upstreamCalls()).toHaveLength(posts);
    await context.close();
  });

  test('a phone: To steps aside for a take with the rest of the row; the take over, its sheet opens with no microphone left open and the words kept', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w, { phone: true });
    const mics = await watchMic(page);
    await openCompose(page, w);
    await field(page).fill('Before.');
    await field(page).blur();
    // A phone's To is the pill in the foot's row, and the row is the status while a take runs (only the clip, the mic
    // and Send stay): To cannot be pressed in the middle of a take, as it could from the head's To line.
    const to = sheet(page).locator('.ib-cp-foot [data-compose-to]');
    await expect(to).toBeVisible();
    w.send({ upstream: [{ text: 'After.', hold: true }] });
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await expect(to).toBeHidden();
    await page.waitForTimeout(1200);
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'sending')).toBeVisible();
    w.send({ release: true });
    await expect(field(page)).toHaveValue('Before. After.');
    // The take is over: To is back, and its sheet opens over a row with no microphone open behind it.
    await to.tap();
    const row = sheet(page).locator(`[data-compose-to-sheet] [data-compose-session="${SESSION}"]`);
    await expect(row).toBeVisible();
    await expect.poll(mics, { message: 'no microphone stays open behind the To sheet' }).toBe(0);
    await row.tap();
    await expect(to).toHaveAttribute('data-compose-to', SESSION);
    await expect(field(page)).toHaveValue('Before. After.');
    await expect(sheet(page).locator('[data-compose-send]')).toBeEnabled();
    await context.close();
  });

  const savedDrafts = async (w: World) => ((await (await fetch(new URL('/api/inbox/drafts', w.url))).json()) as { drafts: { body: string }[] }).drafts.map((draft) => draft.body);

  /** Stopped, the answer held: the take is on its way and its words are not in. */
  async function takeOnItsWay(page: Page, w: World) {
    await openCompose(page, w, { agent: false });
    await field(page).fill('Before.');
    await field(page).blur();
    w.send({ upstream: [{ text: 'After.', hold: true }] });
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await page.waitForTimeout(1200);
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'sending')).toBeVisible();
  }

  test('a phone: Cancel pressed before the answer waits for the words, then closes keeping them', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w, { phone: true });
    await takeOnItsWay(page, w);
    await sheet(page).locator('[data-compose-cancel]').tap();
    await page.waitForTimeout(300);
    await expect(sheet(page), 'the press before the answer did not leave yet').toBeVisible();
    w.send({ release: true });
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedDrafts(w)).toContain('Before. After.');
    await context.close();
  });

  test('a phone: the bar’s Save draft waits for the words too', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w, { phone: true });
    await takeOnItsWay(page, w);
    const save = sheet(page).locator('[data-compose-save]');
    await expect(save, 'Save draft waits, as Send does').toBeDisabled();
    await save.evaluate((button: HTMLButtonElement) => button.click());
    await page.waitForTimeout(300);
    await expect(sheet(page), 'the press before the answer did not leave').toBeVisible();
    w.send({ release: true });
    await expect(field(page)).toHaveValue('Before. After.');
    await save.tap();
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedDrafts(w)).toContain('Before. After.');
    await context.close();
  });

  test('a phone with the keyboard up: a refused clip and a blocked microphone say so where they can be read', async () => {
    const w = await mainWorld();
    const { context, page } = await open(speech, w, { phone: true, viewport: { width: 390, height: 660 } });
    await page.addInitScript(() => {
      const media = navigator.mediaDevices;
      const real = media.getUserMedia.bind(media);
      media.getUserMedia = (constraints) => ((window as unknown as { blockMic?: boolean }).blockMic ? Promise.reject(new DOMException('no', 'NotAllowedError')) : real(constraints));
    });
    await openCompose(page, w, { pick: true });
    await field(page).focus();
    await keyboardUp(page, false, 403);
    await expect(page.locator('html')).toHaveAttribute('data-ib-keyboard', '');
    const inSight = async (name: string) => {
      const foot = (await sheet(page).locator('.ib-cp-foot').boundingBox())!;
      const shown = await sheet(page).locator('[data-voice-note]').evaluate((el) => {
        const at = el.getBoundingClientRect();
        const body = el.closest('.ib-cp-body')!.getBoundingClientRect();
        return { top: at.top, bodyBottom: body.bottom };
      });
      expect(shown.top, `${name}: the first line is above the row`).toBeLessThan(Math.min(foot.y, shown.bodyBottom) - 12);
    };

    w.send({ upstream: [{ status: 403 }, { text: 'Second try.' }] });
    await mic(sheet(page)).tap();
    await expect(line(sheet(page), 'tap')).toBeVisible();
    await page.waitForTimeout(1200);
    await mic(sheet(page)).tap();
    await expect(note(sheet(page), 'refused')).toBeVisible();
    await inSight('refused');
    await note(sheet(page), 'refused').locator('[data-voice-retry]').click();
    await expect(field(page)).toHaveValue('Second try.');

    await page.evaluate(() => {
      (window as unknown as { blockMic?: boolean }).blockMic = true;
    });
    await mic(sheet(page)).tap();
    await expect(note(sheet(page), 'blocked')).toBeVisible();
    await inSight('blocked');
    await context.close();
  });
});

test.describe('the announcement', () => {
  const dialog = (page: Page) => page.locator('[data-dialog="voice-intro"]');
  const SETTLE = 6_000;
  /** Over 40 words: a reply long enough that talking would have been quicker, the announcement's moment. */
  const LONG = Array.from({ length: 45 }, (_, i) => `word${i}`).join(' ');
  /** Sends what the box holds, and waits for it to go. */
  const send = async (page: Page) => {
    const sent = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/inbox\/.*\/reply$/.test(r.url()) && r.ok());
    await sendButton(page).click();
    await sent;
  };
  /** Sends a long reply into `thread`. */
  const sendLong = async (page: Page, w: World, thread: string) => {
    const box = await openReply(page, w, thread);
    await box.fill(LONG);
    await send(page);
  };

  test('on a computer with a ChatGPT login: once; Phones only is saved by Turn on voice, which asks for no microphone', async () => {
    const w = await startWorld({ version: '0.30.0', used: true });
    const { context, page } = await open(speech, w, { grant: false });
    await page.addInitScript(() => {
      (window as unknown as { micAsked: number }).micAsked = 0;
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (constraints) => {
        (window as unknown as { micAsked: number }).micAsked += 1;
        return real(constraints);
      };
    });
    await page.goto(w.url);
    await page.waitForTimeout(SETTLE);
    await expect(dialog(page), 'no long reply sent yet: not its moment').toHaveCount(0);
    await sendLong(page, w, w.threads[0]!);
    await expect(dialog(page)).toBeVisible({ timeout: 15_000 });
    await expect(dialog(page).getByRole('switch', { name: 'Phones only' })).toHaveAttribute('aria-checked', 'false');
    await shot(page, 'dialog');
    await dialog(page).getByRole('switch', { name: 'Phones only' }).click();
    await shot(page, 'dialog-phones-only');
    await dialog(page).locator('[data-voice-intro-on]').click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => saved(w).inboxVoice).toEqual({ on: true, phonesOnly: true, engine: 'codex' });
    expect(await page.evaluate(() => (window as unknown as { micAsked: number }).micAsked)).toBe(0);
    await page.reload();
    await page.waitForTimeout(SETTLE);
    await expect(dialog(page)).toHaveCount(0);
    await context.close();
  });

  test('a Turn on voice that was not saved says so and points to Settings: the dialog won’t come back', async () => {
    const w = await startWorld({ version: '0.30.0', used: true });
    const { context, page } = await open(speech, w);
    await page.route('**/api/inbox/settings', (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, json: { error: 'Not saved.', code: 'config_not_saved' } }) : route.continue()));
    await sendLong(page, w, w.threads[0]!);
    await expect(dialog(page)).toBeVisible({ timeout: 15_000 });
    await dialog(page).locator('[data-voice-intro-on]').click();
    const toast = page.locator('[data-inbox-toast]');
    await expect(toast).toContainText('Voice isn’t on');
    await toast.getByRole('button', { name: 'Voice settings' }).click();
    await expect(page).toHaveURL(/#settings\/voice$/);
    await context.close();
  });

  test('Not now changes nothing and retires it; a short reply, or a long one still being written, is not its moment', async () => {
    const w = await startWorld({ version: '0.30.0', used: true });
    const { context, page } = await open(speech, w);
    const box = await openReply(page, w, w.threads[0]!);
    await box.fill('Short words.');
    await send(page);
    await page.waitForTimeout(SETTLE);
    await expect(dialog(page), 'a short reply').toHaveCount(0);
    const again = await openReply(page, w, w.threads[1]!);
    await again.fill(LONG);
    await page.waitForTimeout(SETTLE);
    await expect(dialog(page), 'a long reply still in the box').toHaveCount(0);
    expect(saved(w).inboxVoiceIntro?.shownAt).toBeUndefined();
    await send(page);
    await expect(dialog(page)).toBeVisible({ timeout: 15_000 });
    await dialog(page).locator('[data-voice-intro-keep]').click();
    await expect(dialog(page)).toHaveCount(0);
    expect(saved(w).inboxVoice).toBeUndefined();
    expect(saved(w).inboxVoiceIntro?.shownAt).toBeTruthy();
    await context.close();
  });

  test('no ChatGPT login: never shown, and not spent', async () => {
    const w = await startWorld({ version: '0.30.0', used: true, codex: { account: { type: 'apiKey' } } });
    const { context, page } = await open(speech, w);
    await sendLong(page, w, w.threads[0]!);
    await page.waitForTimeout(SETTLE);
    await expect(dialog(page)).toHaveCount(0);
    expect(saved(w).inboxVoiceIntro?.shownAt).toBeUndefined();
    await context.close();
  });

  test('a fresh install, and a day the list options dialog showed: not shown, and not spent', async () => {
    const fresh = await startWorld({ version: '0.30.0', fresh: true });
    const first = await open(speech, fresh);
    await first.page.goto(fresh.url);
    await first.page.waitForTimeout(SETTLE);
    await expect(dialog(first.page)).toHaveCount(0);
    expect(saved(fresh).inboxVoiceIntro?.shownAt).toBeTruthy();
    expect(fresh.codexStarts()).toBe(0);
    await first.context.close();

    const queued = await startWorld({ version: '0.30.0', used: true, config: { inboxListIntro: { dueAt: '2026-10-30T10:00:00.000Z' } } });
    const second = await open(speech, queued);
    await second.page.goto(queued.url);
    await expect(second.page.locator('[data-dialog="list-look-intro"]')).toBeVisible({ timeout: 15_000 });
    await second.page.keyboard.press('Escape');
    // Inside the gap: a long reply on this load, and on the next, finds the moment but not its turn.
    await sendLong(second.page, queued, queued.threads[0]!);
    await second.page.waitForTimeout(SETTLE);
    await expect(dialog(second.page)).toHaveCount(0);
    await second.page.reload();
    await sendLong(second.page, queued, queued.threads[1]!);
    await second.page.waitForTimeout(SETTLE);
    await expect(dialog(second.page)).toHaveCount(0);
    expect(saved(queued).inboxVoiceIntro?.shownAt).toBeUndefined();
    await second.context.close();
  });
});

test('the own server: a key typed under an address not saved yet saves both, in one press', async () => {
  const w = await startWorld({ config: { inboxVoice: { on: true, engine: 'server' } } });
  const context = await speech.newContext({ viewport: { width: 1900, height: 1000 } });
  const page = await context.newPage();
  await page.goto(`${w.url}#settings/voice`);
  const transcription = page.locator('section[aria-labelledby="ib-g-voice-engine"]');
  await expect(transcription).toBeVisible();
  await page.locator('#ib-vaddr').fill(`http://127.0.0.1:${w.upstream}`);
  await page.locator('#ib-vkey').fill('own-made-up-key-5e6f');
  await page.locator('[data-voice-key="empty"] button[type="submit"]').click();
  await expect(transcription).toContainText('Key saved, ending in 5e6f');
  await expect(transcription).toContainText(`Your recordings go to 127.0.0.1:${w.upstream} on this computer.`);
  expect(JSON.parse(readFileSync(join(w.dataDir, 'config.json'), 'utf8')).inboxVoice.serverUrl).toBe(`http://127.0.0.1:${w.upstream}`);
  await context.close();
});

test('the own server: Settings and the mic error name that server, an invalid address says voice is off; the OpenAI key picked names OpenAI', async () => {
  const w = await startWorld({ config: { inboxVoice: { on: true, engine: 'api' } } });
  await setupPost(w, 'voice/key', { key: 'sk-test-made-up-9a1b' });
  const context = await speech.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  await context.grantPermissions(['microphone'], { origin: new URL(w.url).origin });
  await context.addInitScript(() => {
    document.cookie = 'plannotator-inbox-sidebar-open=false; path=/';
    try { localStorage.setItem('plannotator-inbox-sidebar-open', 'false'); } catch {}
  });
  const page = await context.newPage();
  const config = () => JSON.parse(readFileSync(join(w.dataDir, 'config.json'), 'utf8'));
  const setUrl = (serverUrl: string) => writeFileSync(join(w.dataDir, 'config.json'), JSON.stringify({ ...config(), inboxVoice: { on: true, engine: 'server', serverUrl } }));
  const transcription = page.locator('section[aria-labelledby="ib-g-voice-engine"]');
  const pictures = async (name: string, clip: { x: number; y: number; width: number; height: number }) => {
    mkdirSync(shotsDir, { recursive: true });
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shotsDir, `${name}-window.png`) });
    await page.screenshot({ path: join(shotsDir, `${name}.png`), clip });
  };
  const settingsShot = async (name: string, words: string[]) => {
    await page.goto(`${w.url}#settings/voice`);
    await page.reload();
    await expect(transcription).toBeVisible();
    for (const said of words) await expect(transcription).toContainText(said);
    const box = (await transcription.boundingBox())!;
    await pictures(name, { x: box.x - 12, y: box.y - 12, width: box.width + 24, height: box.height + 24 });
  };
  const micNote = async (name: string, trouble: string, said: string) => {
    const box = await openReply(page, w, w.threads[6]!);
    await box.fill('');
    await hold(page, 900);
    await page.mouse.up();
    const shown = note(pane(page), trouble);
    await expect(shown).toContainText(said);
    const a = (await shown.boundingBox())!;
    const b = (await pane(page).locator('.ib-rbox').boundingBox())!;
    const top = Math.min(a.y, b.y) - 12, bottom = Math.max(a.y + a.height, b.y + b.height) + 12;
    const left = Math.min(a.x, b.x) - 12, right = Math.max(a.x + a.width, b.x + b.width) + 12;
    await pictures(name, { x: left, y: top, width: right - left, height: bottom - top });
  };

  await settingsShot('voice-address-settings-none', ['Your audio goes to OpenAI’s public speech-to-text API under your own key. OpenAI bills your API account for each minute of audio.', 'OpenAI API key', 'Key saved, ending in 9a1b']);
  w.send({ upstream: [{ status: 401 }] });
  await micNote('voice-address-mic-none', 'keyrefused', 'OpenAI refused this API key.');

  setUrl('https://speech.example.com/v1');
  await settingsShot('voice-address-settings-host', ['Your recordings go to speech.example.com.', 'Codex login', 'OpenAI API key', 'Own server', 'Address', 'Key']);
  await expect(transcription.locator('[data-voice-route]')).not.toContainText('OpenAI');
  await expect(transcription.locator('[data-voice-route]')).not.toContainText('bills');

  setUrl(`http://127.0.0.1:${w.upstream}/v1`);
  await settingsShot('voice-address-settings-local', [`Your recordings go to 127.0.0.1:${w.upstream} on this computer.`, 'Own server']);
  await expect(transcription.locator('[data-voice-route]')).not.toContainText('OpenAI');
  await expect(transcription.locator('[data-voice-route]')).not.toContainText('bills');
  // The key saved above is OpenAI's: none goes here, so a 401 asks for one.
  w.send({ upstream: [{ status: 401 }] });
  await micNote('voice-address-mic-local', 'notready', `127.0.0.1:${w.upstream} on this computer asks for an API key.`);
  expect(w.upstreamCalls().at(-1)).toMatchObject({ path: '/v1/audio/transcriptions' });

  // A server that's down: named, never OpenAI. The clip above is let go first: its not-ready note dims the mic.
  await note(pane(page), 'notready').getByRole('button', { name: 'Discard' }).click();
  setUrl('http://127.0.0.1:9/v1');
  await page.reload();
  await micNote('voice-address-mic-down', 'offline', 'Could not reach 127.0.0.1:9 on this computer. Retry to finish this recording.');

  // An address voice can't use: Settings says so where the server is named, and a press sends nothing anywhere.
  setUrl('https://speech.example.com/v1?key=made-up');
  const invalid = 'Your server’s address isn’t valid, so voice is off until it’s fixed.';
  await settingsShot('voice-address-settings-invalid', [invalid]);
  await expect(transcription.locator('[data-voice-route]')).not.toContainText('OpenAI');
  const posted = w.upstreamCalls().length;
  await micNote('voice-address-mic-invalid', 'notready', invalid);
  expect(w.upstreamCalls()).toHaveLength(posted);
  await context.close();
});

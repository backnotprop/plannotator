/**
 * Run on a command inside an action item, in a DOM, against a fake computer. What regresses: a shell command in an
 * action item's why with no Run beside its Copy (the owner: "all day I've been getting messages to run bash
 * commands… Did we ever implement where you can just hit the play button?"); a `json` block offered as a command;
 * Run sending another command, key or folder than the block shows; the run's output and how it ended not shown under
 * the block; a run that ends well marking the action item Done (the person decides); the item's `Run:` line left
 * without Run.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { parseInboxActionBlocks } from '@plannotator/core/inbox-actions';
import { parseInboxActionRuns } from '@plannotator/core/inbox-action-runs';
import type { RunBlockView, RunStateWire, RunView } from './data/runApi';

const hasDom = typeof document !== 'undefined';
const { runApi } = (hasDom ? await import('./data/runApi') : {}) as typeof import('./data/runApi');
const store = (hasDom ? await import('./data/runStore') : {}) as typeof import('./data/runStore');
const { ActionChecklist } = (hasDom ? await import('./components/ActionChecklist') : {}) as typeof import('./components/ActionChecklist');

const MESSAGE_ID = 'msg_01M5F3B7KD2WQ9XN4C8VJTR6YE';
const BODY = [
  ':::action',
  'Publish the harbor packages',
  'The 0.9.0 build passed every check. Run these from the repo:',
  '',
  '```bash',
  './scripts/publish.sh',
  '```',
  '',
  '```',
  'npm view harbor version',
  '```',
  '',
  '```json',
  '{ "version": "0.9.0" }',
  '```',
  ':::',
].join('\n');
const RUNS = parseInboxActionRuns(BODY);
const [PUBLISH, VIEW] = RUNS.map((r) => r.key) as [string, string];

function record(body = BODY): InboxQuestion {
  const p = parseInboxActionBlocks(body)[0]!;
  return {
    key: p.key, position: 0, kind: 'action', prompt: p.prompt, context: p.why, choices: [], recommendation: null, suggested_text: null,
    stopped: p.stopped, holds_up: p.holds_up, asked_by_agent_id: 'ses_a', orphaned: false, state: 'open', answer: null, revision: 0,
    sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, message_id: MESSAGE_ID, superseded_by: null, set_aside_at: null,
    action: p.action, action_result: null,
  };
}

const blockView = (): RunBlockView => ({ folder: '~/harbor', folder_missing: false, hidden: null, uses: [], needs: [], fields: [], lookalike: null, shell_note: null });
const runView = (key: string, run: Partial<RunView>): RunView => ({ key, run_id: 'run_1', state: 'running', exit_code: null, signal: null, started_at: '', ended_at: null, duration_ms: 0, lines: [], total_lines: 0, partial: '', waiting_for_input: false, needs_terminal: false, error: null, interrupted: null, left_running: null, ...run });
const wire = (keys: readonly string[], runs: Record<string, RunView> = {}): RunStateWire => ({
  computer: 'your Mac', store: 'in your Keychain', kept: "Saved to your Mac's Keychain.", shell: 'zsh', blocks: Object.fromEntries(keys.map((k) => [k, blockView()])), runs, secrets: [],
});

/** Every card is on screen when observed. */
class FakeIntersectionObserver {
  constructor(private readonly callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
  observe(target: Element) {
    const callback = this.callback;
    queueMicrotask(() => callback([{ target, isIntersecting: true }]));
  }
  unobserve() {}
  disconnect() {}
}
const realObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
if (hasDom) (globalThis as Record<string, unknown>).IntersectionObserver = FakeIntersectionObserver;
afterAll(() => {
  if (realObserver) Object.defineProperty(globalThis, 'IntersectionObserver', realObserver);
  else delete (globalThis as Record<string, unknown>).IntersectionObserver;
});

const real = hasDom ? { ...runApi } : null;
let root: Root | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  if (hasDom) store.resetRunStateForTests({ poll: 30, idle: 120 });
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  Object.assign(runApi, real);
  store.resetRunStateForTests();
});

const marks: unknown[] = [];
function mount(action = record(), readOnly = false) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<ActionChecklist actions={[action]} agent="Claude Code" readOnly={readOnly} onMark={async (_a, mark) => (marks.push(mark), true)} />));
}
const settle = (ms = 0) => act(async () => void (await Bun.sleep(ms)));
async function until(check: () => boolean, ms = 5_000) {
  const stop = Date.now() + ms;
  while (!check()) {
    if (Date.now() > stop) throw new Error(`timed out; panel: ${host?.textContent}`);
    await settle(30);
  }
}
/** The code block (its `data-block-id` box) whose code reads `text`. */
const blockOf = (text: string) => [...host!.querySelectorAll<HTMLElement>('[data-action-why] [data-block-id]')].find((b) => b.querySelector('code')?.textContent === text)!;
const runIn = (text: string) => blockOf(text).querySelector<HTMLButtonElement>('[data-code-tools] [data-action-run-start], [data-code-tools] [data-action-run-stop]');

test.if(hasDom)('a shell command in an action item has Run beside its Copy; a json block has Copy only', async () => {
  runApi.state = async () => wire([PUBLISH, VIEW]);
  mount();
  await until(() => !!runIn('npm view harbor version') && !runIn('npm view harbor version')!.disabled);
  expect(runIn('./scripts/publish.sh')).not.toBeNull();
  expect(runIn('{ "version": "0.9.0" }')).toBeNull();
  // Copy stays where it was on every block, the json one too.
  for (const text of ['./scripts/publish.sh', 'npm view harbor version', '{ "version": "0.9.0" }']) expect(blockOf(text).querySelector('[data-code-copy]')).not.toBeNull();
  // Where it runs, before the press, in the card's own words.
  expect(host!.querySelector(`[data-action-command="${VIEW}"] [data-run-where]`)!.textContent).toBe('On your Mac · in ~/harbor');
});

test.if(hasDom)('Run sends that command and its key; the output and the exit code show under the block; the item is not marked Done', async () => {
  const sent: { key: string; command: string }[] = [];
  let reads = 0;
  runApi.state = async () => {
    if (sent.length === 0) return wire([PUBLISH, VIEW]);
    reads += 1;
    return reads < 2
      ? wire([PUBLISH, VIEW], { [VIEW]: runView(VIEW, { lines: ['npm view harbor version'], total_lines: 1, duration_ms: 400 }) })
      : wire([PUBLISH, VIEW], { [VIEW]: runView(VIEW, { state: 'done', exit_code: 0, lines: ['0.9.0'], total_lines: 1, duration_ms: 900 }) });
  };
  runApi.start = async (_id, key, command) => {
    sent.push({ key, command });
    return { ok: true };
  };
  mount();
  await until(() => !!runIn('npm view harbor version') && !runIn('npm view harbor version')!.disabled);
  await act(async () => runIn('npm view harbor version')!.click());
  expect(sent).toEqual([{ key: VIEW, command: 'npm view harbor version' }]);
  const under = () => host!.querySelector<HTMLElement>(`[data-action-command="${VIEW}"]`)!;
  await until(() => under().dataset.runState === 'done');
  expect(under().querySelector('[data-run-output]')!.textContent).toContain('0.9.0');
  expect(under().querySelector('[data-run-status]')!.textContent).toContain('exit code 0');
  // Nothing went to the agent yet: the item's Done carries the run, so no line says it did.
  expect(under().querySelector('[data-run-hint]')).toBeNull();
  // The other command did not run, and nothing marked the item.
  expect(host!.querySelector(`[data-action-command="${PUBLISH}"]`)!.getAttribute('data-run-state')).toBe('idle');
  expect(marks).toEqual([]);
  expect(host!.querySelector('[data-action-card]')!.getAttribute('data-action-state')).toBe('open');
});

test.if(hasDom)("the item's one `Run:` line gets Run beside its Copy too", async () => {
  const body = [':::action', 'Log in to npm', 'Run: `npm whoami`', ':::'].join('\n');
  const key = parseInboxActionRuns(body)[0]!.key;
  const sent: string[] = [];
  runApi.state = async () => wire([key]);
  runApi.start = async (_id, k, command) => (sent.push(`${k} ${command}`), { ok: true });
  mount(record(body));
  const run = () => host!.querySelector<HTMLButtonElement>('[data-action-run] .ib-chk-run-top [data-action-run-start]');
  await until(() => !!run() && !run()!.disabled);
  await act(async () => run()!.click());
  expect(sent).toEqual([`${key} npm whoami`]);
});

test.if(hasDom)("a `Run:` line that repeats a fence of the why sends the key the server has for it", async () => {
  const body = [':::action', 'Log in to npm', 'Run: `npm whoami`', '', 'Check it first:', '', '```sh', 'npm whoami', '```', ':::'].join('\n');
  const keys = parseInboxActionRuns(body).map((r) => r.key);
  const sent: string[] = [];
  runApi.state = async () => wire(keys);
  runApi.start = async (_id, k) => (sent.push(k), { ok: true });
  mount(record(body));
  const run = () => host!.querySelector<HTMLButtonElement>('[data-action-run] .ib-chk-run-top [data-action-run-start]');
  await until(() => !!run());
  await act(async () => run()!.click());
  expect(sent).toEqual([keys[1]!]);
});

const DONE = { outcome: 'done', note: null, at: '2026-12-08T10:00:00.000Z', by: 'person', staged: true } as const;

test.if(hasDom)('a done item, or one in a read-only message, has Copy only on its commands', async () => {
  runApi.state = async () => wire([PUBLISH, VIEW]);
  mount({ ...record(), state: 'picked', revision: 1, action_result: DONE });
  // Its why is drawn (folded), the computer's answer comes, and still no Run.
  await until(() => !!blockOf('npm view harbor version'));
  await settle(60);
  expect(host!.querySelector('[data-action-run-start]')).toBeNull();
  expect(blockOf('npm view harbor version').querySelector('[data-code-copy]')).not.toBeNull();
  act(() => root?.unmount());
  host?.remove();
  mount(record(), true);
  await until(() => !!blockOf('npm view harbor version'));
  await settle(60);
  expect(runIn('npm view harbor version')).toBeNull();
  expect(blockOf('npm view harbor version').querySelector('[data-code-copy]')).not.toBeNull();
});

test.if(hasDom)('no Run before the computer answers, and none when it does not know the command (an older Inbox)', async () => {
  let answer: (wire: RunStateWire) => void = () => {};
  runApi.state = () => new Promise<RunStateWire>((resolve) => (answer = resolve));
  mount();
  await settle(60);
  // Not a disabled button: none at all, so a read that never comes leaves Copy as it was.
  expect(runIn('npm view harbor version')).toBeNull();
  await act(async () => answer(wire([PUBLISH])));
  await until(() => !!runIn('./scripts/publish.sh'));
  expect(runIn('npm view harbor version')).toBeNull();
});

test.if(hasDom)('a command with a placeholder has Copy only', async () => {
  const body = [':::action', 'Set the project', '', '```sh', 'gcloud config set project <project-id>', '```', '', '```sh', 'gcloud auth list', '```', ':::'].join('\n');
  runApi.state = async () => wire(parseInboxActionRuns(body).map((r) => r.key));
  mount(record(body));
  await until(() => !!runIn('gcloud auth list'));
  expect(runIn('gcloud config set project <project-id>')).toBeNull();
});

test.if(hasDom)("a command with a hidden character keeps Copy and shows the Run card's warning, with no Run", async () => {
  const command = 'npm view harbor​ version';
  const body = [':::action', 'Check the version', '', '```sh', command, '```', ':::'].join('\n');
  runApi.state = async () => wire(parseInboxActionRuns(body).map((r) => r.key));
  mount(record(body));
  await until(() => !!host!.querySelector('[data-run-refused]'));
  expect(runIn(command)).toBeNull();
  expect(blockOf(command).querySelector('[data-code-copy]')).not.toBeNull();
  expect(host!.querySelector('[data-run-refused] .ib-rb-cmd')!.textContent).toContain('⟨U+200B⟩');
  expect(host!.querySelector('[data-run-refused] [role="note"]')!.textContent).toContain('Ask Claude Code to send it again without it.');
});

test.if(hasDom)('a run stalled on typing offers the Run card\'s Open in terminal, and says where it opened', async () => {
  const opened: string[] = [];
  runApi.state = async () => wire([PUBLISH, VIEW], { [VIEW]: runView(VIEW, { waiting_for_input: true, lines: ['Password:'], total_lines: 1 }) });
  runApi.terminal = async (_id, key, command) => (opened.push(`${key} ${command}`), { ok: true, terminal: 'Terminal', copied: true });
  mount();
  const under = () => host!.querySelector<HTMLElement>(`[data-action-command="${VIEW}"]`);
  await until(() => !!under()?.querySelector('[data-run-terminal]'));
  const button = under()!.querySelector<HTMLButtonElement>('[data-run-terminal]')!;
  expect(button.textContent).toBe('Open in terminal');
  expect(button.classList.contains('ib-pri')).toBe(true);
  // The other command, not stalled, has none.
  expect(host!.querySelector(`[data-action-command="${PUBLISH}"] [data-run-terminal]`)).toBeNull();
  await act(async () => button.click());
  expect(opened).toEqual([`${VIEW} npm view harbor version`]);
  await until(() => !!under()!.querySelector('[data-run-note]')!.textContent);
  expect(under()!.querySelector('[data-run-note]')!.textContent).toBe('Opened Terminal on your Mac in ~/harbor. The command is on its clipboard: paste it there.');
});

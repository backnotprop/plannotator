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
function mount(action = record()) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<ActionChecklist actions={[action]} agent="Claude Code" onMark={async (_a, mark) => (marks.push(mark), true)} />));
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
  for (const text of ['./scripts/publish.sh', 'npm view harbor version', '{ "version": "0.9.0" }']) expect(blockOf(text).querySelector('button[title="Copy code"]')).not.toBeNull();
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
  expect(under().querySelector('[data-run-hint]')!.textContent).toBe('Claude Code got the exit code and the last lines of output.');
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

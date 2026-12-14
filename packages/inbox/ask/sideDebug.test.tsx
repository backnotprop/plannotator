/**
 * Debug in the off Side's hover card (sideDebug.ts, useSideDebug.ts, ui SideOffCard): while the thread's owner can't
 * be asked and this computer can start that agent in the thread's folder, the dimmed Side opens a card with the
 * reason and Debug, reachable by pointer and by keyboard; Debug starts ONE new session of the same agent in the same
 * folder through New message's Send, and opens it. Where that agent can't be started, Side stays as before: no card.
 *
 * Failures to catch: the card closing as the pointer moves into it; Debug out of reach from the keyboard; Escape
 * closing the whole bar or losing focus; a double press starting two sessions; Debug starting another agent, another
 * folder, or a dead Debug where nothing can start.
 *
 * The real useInboxAsk, MessageBody, ui Viewer and AnnotationToolbar, with fetch answering for the Inbox; no Inbox
 * server. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxComposeLaunch, InboxMessageWire, InboxProject } from '@plannotator/core/inbox-types';
import { resetComponentTooltips, setComponentTooltips } from '@plannotator/ui/components/HostTitle';
import type { Annotation } from '@plannotator/ui/types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { MessageBody } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { useInboxAsk } = (hasDom ? await import('./useInboxAsk') : {}) as typeof import('./useInboxAsk');
const { SideButtonContext } = (hasDom ? await import('./sideButton') : {}) as typeof import('./sideButton');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-14T09:00:00.000Z' };
const ROOT = 'msg_01K7SIDEDEBUGSIDEDEBUGSI1';
const NEW_THREAD = 'msg_01K7SIDEDEBUGNEWTHREADN1';
const WORDS = 'the nightly runs on the ARM runner';
const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };

const message = {
  id: ROOT,
  project_id: PROJECT.id,
  thread_id: ROOT,
  reply_to: null,
  author: CLAUDE,
  subject: 'Runner',
  subject_question: null,
  body: `I moved the job: ${WORDS} from tonight.`,
  created_at: '2026-12-14T10:00:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  attachments: [],
  questions: [],
} as unknown as InboxMessageWire;

const launchWith = (agents: InboxComposeLaunch['agents']): InboxComposeLaunch =>
  ({ agents, projects: [{ id: PROJECT.id, name: PROJECT.name, root: PROJECT.root, exists: true }] }) as unknown as InboxComposeLaunch;
const CLAUDE_STARTS = launchWith([
  { agent: 'codex', name: 'Codex' },
  { agent: 'claude-code', name: 'Claude Code', choices: { last: { model: 'opus', effort: 'high' } } } as InboxComposeLaunch['agents'][number],
]);

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
let sends: Record<string, unknown>[] = [];
let opened: string[] = [];

beforeAll(() => {
  if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  resetComponentTooltips();
  sends = [];
  opened = [];
  current = ROOT;
  if (hasDom) {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
    window.sessionStorage.clear();
  }
});

/** The thread whose Ask is read (useSideDebug keeps each thread's Send for the page: a test that must Send anew uses another). */
let current = ROOT;

/**
 * The Inbox: the thread's Ask read (off; not connected unless `ask` says otherwise), New message's launch block, and
 * its Send, refused as `thread_name_taken` by `taken` when given.
 */
function serve(launch: InboxComposeLaunch | undefined, ask: Record<string, unknown> = {}, taken?: string) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const at = new URL(url, 'http://localhost:4000').pathname;
    if (method === 'GET' && url.endsWith(`/threads/${current}/ask`)) {
      return Response.json({ subject: 'Runner', project: PROJECT.name, conversation: null, running: null, can_ask: false, ask_reason: 'not_connected', ask_possible: true, agent: { host: 'claude-code', name: 'Claude Code' }, ...ask });
    }
    if (method === 'GET' && at === '/api/inbox/sessions') return Response.json({ serverSession: 's', home: '/home', projects: [], ...(launch ? { launch } : {}) });
    if (method === 'POST' && at === '/api/inbox/messages') {
      sends.push(JSON.parse(String(init?.body)));
      if (taken) return Response.json({ error: 'Another open thread in this project is already named that.', code: 'thread_name_taken', field: 'thread_name', thread_id: taken }, { status: 409 });
      return Response.json({ thread_id: NEW_THREAD, message: {}, replayed: sends.length > 1, launch: { id: 'lch_1', state: 'starting' } });
    }
    return Response.json({});
  }) as typeof fetch;
}

function MessageWithAsk() {
  const ask = useInboxAsk({
    on: true,
    codeReview: false,
    threadId: current,
    phone: false,
    openThread: (id) => opened.push(id),
    replyInThread: () => {},
    debug: { project: { id: PROJECT.id, root: PROJECT.root }, version: '0.42.0', showToast: () => {} },
  });
  return (
    <SideButtonContext.Provider value={ask.sideButton}>
      <div className="pn-inbox">
        <MessageBody
          message={message}
          projectRoot={PROJECT.root}
          onOpenAttachment={() => {}}
          readOnly={false}
          answers={new Map()}
          onPick={() => {}}
          footerFor={() => null}
          comments={{ annotations: [] as Annotation[], onSave: async () => true, onSide: ask.side }}
        />
      </div>
    </SideButtonContext.Provider>
  );
}

const wait = async (ms = 10, times = 4) => {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};

async function mountAndSelect() {
  setComponentTooltips(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<MessageWithAsk />);
  });
  await wait();
  const walker = document.createTreeWalker(host!, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(WORDS)) node = n as Text;
  const at = node!.textContent!.indexOf(WORDS);
  const range = document.createRange();
  range.setStart(node!, at);
  range.setEnd(node!, at + WORDS.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => {
    node!.parentElement!.closest('article')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  });
  await wait();
}

const side = () => document.querySelector<HTMLButtonElement>('.annotation-toolbar [data-annotation-side]');
const card = () => document.querySelector<HTMLElement>('[data-side-off-card]');
const debug = () => document.querySelector<HTMLButtonElement>('[data-side-off-action]');
const pointer = (el: Element, type: string) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
const mouse = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true }));
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

test.skipIf(!hasDom)('pointing at the dimmed Side shows why and Debug; the card stays as the pointer moves onto Debug', async () => {
  serve(CLAUDE_STARTS);
  await mountAndSelect();
  expect(side()!.getAttribute('aria-label')).toBe("Claude isn't connected to this Inbox");
  await act(async () => {
    pointer(side()!, 'pointerenter');
    mouse(side()!, 'mouseenter');
    mouse(side()!, 'mousemove');
  });
  await wait(100, 4);
  expect(card()!.textContent).toContain("Claude isn't connected to this Inbox");
  expect(debug()!.textContent).toBe('Debug');
  // The card is inside the bar: a press there is not a press outside it.
  expect(card()!.closest('.annotation-toolbar')).not.toBeNull();
  await act(async () => {
    pointer(side()!, 'pointerleave');
    mouse(side()!, 'mouseleave');
    pointer(card()!, 'pointerenter');
    mouse(card()!, 'mouseenter');
    mouse(debug()!, 'mousemove');
  });
  await wait(100, 5);
  expect(debug()).not.toBeNull();
  // Escape with the pointer on the card closes the card alone: the bar and its selection stay.
  await act(async () => key(document.body, 'Escape'));
  await wait(50);
  expect(card()).toBeNull();
  expect(document.querySelector('.annotation-toolbar')).not.toBeNull();
});

test.skipIf(!hasDom)('keyboard: Enter on Side moves focus to Debug; Escape closes the card, keeps the bar and hands focus back to Side', async () => {
  serve(CLAUDE_STARTS);
  await mountAndSelect();
  await act(async () => side()!.focus());
  await act(async () => {
    key(side()!, 'Enter');
    side()!.click();
  });
  await wait();
  expectFocusOn(debug(), 'Debug');
  await act(async () => key(debug()!, 'Escape'));
  await wait(50);
  expect(card()).toBeNull();
  expect(document.querySelector('.annotation-toolbar')).not.toBeNull();
  expectFocusOn(side(), 'Side');
});

test.skipIf(!hasDom)('Debug starts one session of the same agent in the thread folder, with the default model, and opens it; a second press starts nothing more', async () => {
  serve(CLAUDE_STARTS);
  await mountAndSelect();
  await act(async () => side()!.click());
  await wait();
  await act(async () => {
    debug()!.click();
  });
  await wait();
  expect(sends).toHaveLength(1);
  const send = sends[0] as { to: unknown; body: string; idempotency_key: string; thread_name?: string; thread_name_auto?: boolean };
  expect(send.to).toEqual({ launch: { agent: 'claude-code', project_id: PROJECT.id, model: 'opus', effort: 'high' } });
  // Named for the thread it is about, as a name the agent never replaces (no compose suggestion).
  expect(send.thread_name).toBe('Debug side chat: Runner');
  expect(send.thread_name_auto).toBeUndefined();
  expect(send.body).toContain(ROOT);
  expect(send.body).toContain('not_connected');
  expect(send.body).toContain('0.42.0');
  expect(send.body).not.toContain(WORDS);
  expect(opened).toEqual([NEW_THREAD]);

  await act(async () => side()!.click());
  await wait();
  await act(async () => debug()!.click());
  await wait();
  expect(sends).toHaveLength(1);
  expect(opened).toEqual([NEW_THREAD, NEW_THREAD]);
});

test.skipIf(!hasDom)('another open thread already has the debug name: Debug opens that thread', async () => {
  current = 'msg_01K7SIDEDEBUGTAKENNAMEZZ1';
  serve(CLAUDE_STARTS, {}, 'msg_01K7SIDEDEBUGEARLIERDBG1');
  await mountAndSelect();
  await act(async () => side()!.click());
  await wait();
  await act(async () => debug()!.click());
  await wait();
  expect(sends).toHaveLength(1);
  expect(opened).toEqual(['msg_01K7SIDEDEBUGEARLIERDBG1']);
});

// Debug only where a debug can find something (the owner, 2026-12-14); the launch block can start both agents throughout.
for (const [what, ask, card_] of [
  ['an agent of a kind that can answer, connected but unable to here', { ask_reason: 'agent_cannot_answer', ask_possible: true }, true],
  ['a kind of agent that can never answer Ask (Codex)', { ask_reason: 'agent_cannot_answer', ask_possible: false, agent: { host: 'codex', name: 'Codex' } }, false],
  ['a kind of agent that can never answer Ask, not connected (Pi)', { ask_reason: 'not_connected', ask_possible: false, agent: { host: 'pi', name: 'Pi' } }, false],
  ['an Inbox that does not say whether the kind can answer', { ask_reason: 'agent_cannot_answer', ask_possible: undefined }, false],
  ['an ended session', { ask_reason: 'session_ended' }, false],
] as const) {
  test.skipIf(!hasDom)(`${what}: ${card_ ? 'the card with Debug' : 'Side dimmed with its plain tooltip, no Debug'}`, async () => {
    serve(CLAUDE_STARTS, ask);
    await mountAndSelect();
    await act(async () => side()!.click());
    await wait();
    expect(side()!.getAttribute('aria-disabled')).toBe(card_ ? null : 'true');
    expect(card() !== null).toBe(card_);
    expect(debug() !== null).toBe(card_);
  });
}

for (const [what, launch] of [
  ['starting agents is off', undefined],
  ['only another agent can start here', launchWith([{ agent: 'codex', name: 'Codex' }])],
] as const) {
  test.skipIf(!hasDom)(`${what}: Side stays dimmed with its tooltip, no card and no Debug`, async () => {
    serve(launch);
    await mountAndSelect();
    expect(side()!.getAttribute('aria-disabled')).toBe('true');
    await act(async () => side()!.click());
    await wait();
    expect(card()).toBeNull();
    expect(debug()).toBeNull();
    expect(sends).toHaveLength(0);
  });
}

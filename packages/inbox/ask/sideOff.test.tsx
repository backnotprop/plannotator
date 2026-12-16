/**
 * Side when the thread's owner can't be asked now, and the Inbox says why (`ask_reason` on the thread's Ask read):
 * the selection bar keeps Side in its place, disabled, with the reason as its tooltip (the app's own, never a native
 * title) and its accessible name; a press opens nothing. On a phone the bar has no Side, as before, and a thread that
 * can ask keeps today's Side.
 *
 * Failures to catch: Side vanishing (the bar's width jumping between threads) or moving; a disabled Side that opens
 * the chat; the reason missing from the name, or on a native title; another agent's name in "isn't connected"; Side
 * back on a phone.
 *
 * The real useInboxAsk, MessageBody, ui Viewer and AnnotationToolbar, with fetch answering for the Inbox; no Inbox
 * server. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxMessageWire, InboxProject } from '@plannotator/core/inbox-types';
import { resetComponentTooltips, setComponentTooltips } from '@plannotator/ui/components/HostTitle';
import type { Annotation } from '@plannotator/ui/types';

const hasDom = typeof document !== 'undefined';
const { MessageBody } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { useInboxAsk } = (hasDom ? await import('./useInboxAsk') : {}) as typeof import('./useInboxAsk');
const { SideButtonContext } = (hasDom ? await import('./sideButton') : {}) as typeof import('./sideButton');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-14T09:00:00.000Z' };
const ROOT = 'msg_01K7SIDEOFFSIDEOFFSIDEOF1';
const WORDS = 'the nightly runs on the ARM runner';

const messageBy = (author: InboxAuthor) =>
  ({
    id: ROOT,
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: null,
    author,
    subject: 'Runner',
    subject_question: null,
    body: `I moved the job: ${WORDS} from tonight.`,
    created_at: '2026-12-14T10:00:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    attachments: [],
    questions: [],
  }) as unknown as InboxMessageWire;

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;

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
  if (hasDom) {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
    window.sessionStorage.clear();
  }
});

/** The thread's Ask read as the Inbox answers it. */
function serve(read: { can_ask: boolean; ask_reason?: string }, agentHost = 'claude-code') {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? 'GET') === 'GET' && url.endsWith(`/threads/${ROOT}/ask`)) {
      return Response.json({ subject: 'Runner', project: PROJECT.name, conversation: null, running: null, ...read, agent: { host: agentHost, name: 'Agent' } });
    }
    return Response.json({});
  }) as typeof fetch;
}

function MessageWithAsk({ author, phone = false }: { author: InboxAuthor; phone?: boolean }) {
  const ask = useInboxAsk({ on: true, codeReview: false, threadId: ROOT, phone, openThread: () => {}, replyInThread: () => {} });
  return (
    <SideButtonContext.Provider value={ask.sideButton}>
      <div className="pn-inbox">
        <MessageBody
          message={messageBy(author)}
          projectRoot={PROJECT.root}
          onOpenAttachment={() => {}}
          readOnly={false}
          answers={new Map()}
          onPick={() => {}}
          footerFor={() => null}
          comments={{ annotations: [] as Annotation[], onSave: async () => true, onSide: ask.side }}
        />
        {ask.layer}
      </div>
    </SideButtonContext.Provider>
  );
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};

async function mount(node: React.ReactNode) {
  // As the Inbox configures ui: its own tooltips, never a native title.
  setComponentTooltips(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
  await settle();
}

async function select(phrase: string) {
  const walker = document.createTreeWalker(host!, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(phrase)) node = n as Text;
  if (!node) throw new Error(`no text "${phrase}"`);
  const at = node.textContent!.indexOf(phrase);
  const range = document.createRange();
  range.setStart(node, at);
  range.setEnd(node, at + phrase.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => {
    (node!.parentElement!.closest('article') ?? host!).dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  });
  await settle();
}

const side = () => document.querySelector<HTMLButtonElement>('.annotation-toolbar [data-annotation-side]');
/** The selection bar left to right: each button's name, "|" for a divider. */
const barOrder = () =>
  [...document.querySelector('.annotation-toolbar [data-pn-annotation-toolbar-row]')!.children].map((el) => {
    const button = el.tagName === 'BUTTON' ? (el as HTMLButtonElement) : el.querySelector('button');
    return button ? button.getAttribute('aria-label') || button.textContent?.trim() || '' : '|';
  });

const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const OPENCODE: InboxAuthor = { kind: 'agent', host: 'opencode', session: 'ses_b', name: 'OpenCode' };
const CODEX: InboxAuthor = { kind: 'agent', host: 'codex', session: 'ses_c', name: 'Codex' };

for (const [reason, author, words] of [
  ['not_connected', CLAUDE, "Claude isn't connected to this Inbox"],
  ['not_connected', OPENCODE, "OpenCode isn't connected to this Inbox"],
  ['session_ended', CLAUDE, 'This session has ended'],
  ['agent_cannot_answer', CODEX, "This agent can't be asked from here"],
] as const) {
  test.skipIf(!hasDom)(`${reason} (${author.host}): Side stays in its place, disabled, named "${words}"; a press opens nothing`, async () => {
    serve({ can_ask: false, ask_reason: reason }, author.host!);
    await mount(<MessageWithAsk author={author} />);
    await select(WORDS);
    expect(barOrder()).toEqual(['Delete', 'Comment', 'Looks good', '|', words, '|', 'Cancel']);
    expect(side()!.getAttribute('aria-disabled')).toBe('true');
    expect(side()!.hasAttribute('title')).toBe(false);
    expect(side()!.disabled).toBe(false);

    await act(async () => side()!.click());
    await settle();
    expect(document.querySelectorAll('[data-chat-window]')).toHaveLength(0);
    expect(side()).not.toBeNull();
  });
}

test.skipIf(!hasDom)('a thread that can ask: Side as today, enabled, "Side chat with Claude", and it opens the chat', async () => {
  serve({ can_ask: true });
  await mount(<MessageWithAsk author={CLAUDE} />);
  await select(WORDS);
  expect(barOrder()).toEqual(['Delete', 'Comment', 'Looks good', '|', 'Side chat with Claude', '|', 'Cancel']);
  expect(side()!.hasAttribute('aria-disabled')).toBe(false);
  await act(async () => side()!.click());
  await settle();
  expect(document.querySelectorAll('[data-chat-window]')).toHaveLength(1);
});

// One field missing must never take the whole window down (full run 49466608221: a phone opening a guided review).
test.skipIf(!hasDom)('an Ask answer that does not say whose agent it is: the window stays, with Side', async () => {
  globalThis.fetch = (async () => Response.json({ conversation: null, running: null, can_ask: true })) as unknown as typeof fetch;
  await mount(<MessageWithAsk author={CLAUDE} />);
  await select(WORDS);
  expect(document.body.textContent).toContain(WORDS);
  expect(side()).not.toBeNull();
});

test.skipIf(!hasDom)('a phone: no Side, with a reason or without', async () => {
  serve({ can_ask: false, ask_reason: 'session_ended' });
  await mount(<MessageWithAsk author={CLAUDE} phone />);
  await select(WORDS);
  expect(barOrder()).toEqual(['Delete', 'Comment', 'Looks good', '|', 'Cancel']);
});

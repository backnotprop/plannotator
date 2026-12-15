/**
 * The message's other files on a Decision mode card (the owner, 2026-11-29: "Almost on every decision mode card,
 * there's all these … attachments, they're just bombarded"; 2026-12-01, "One quiet line": no file chips, one line
 * such as "51 files in this message" that opens the thread at that message).
 *
 * What regresses if this fails: the card draws the message's files as chips again, counts a file once per time it was
 * attached or counts the file its question draws in place (`Shows:`), draws a line for no files, or the line opens
 * the thread somewhere other than the asking message.
 *
 * DOM-gated (DOM_TESTS=1, happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxDecision, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { DecisionCardFile } from './decisions/cardFiles';

const hasDom = typeof document !== 'undefined';
const { DecisionCard } = (hasDom ? await import('./decisions/DecisionCard') : {}) as typeof import('./decisions/DecisionCard');
const { tuckDecide } = (hasDom ? await import('./app/decideTuck') : {}) as typeof import('./app/decideTuck');
const { readRoute } = (hasDom ? await import('./app/route') : {}) as typeof import('./app/route');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
const ROOT = '/work/harbor';
const BODY = [
  'The refund drawer is ready apart from one call.',
  '',
  ':::question',
  'Keep the total next to the Refund button?',
  '',
  'Shows: [The drawer](drawer.html)',
  '',
  '- [ ] Yes, pin it',
  '- [ ] No, leave it',
  ':::',
].join('\n');
const [PARSED] = parseInboxQuestionBlocks(BODY);

function file(id: string, path: string, kind = 'html'): DecisionCardFile {
  return { attachment_id: id, name: path.split('/').pop()!, kind, size: 100, media_type: null, paths: [path] };
}

const message = {
  id: ID,
  project_id: 'prj_01K7PPPPPPPPPPPPPPPPPPPPPP',
  thread_id: ID,
  reply_to: null,
  author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude' },
  subject: 'Refund drawer',
  body: BODY,
  created_at: '2026-11-24T10:00:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  questions: [],
} as unknown as InboxMessageWire;

function decisionWith(attachments: DecisionCardFile[]): InboxDecision {
  const q = {
    key: PARSED!.key,
    position: 0,
    kind: 'single',
    prompt: PARSED!.prompt,
    context: null,
    choices: PARSED!.parsed.choices,
    shows: { kind: 'link', label: 'The drawer', src: 'drawer.html' },
    recommendation: null,
    suggested_text: null,
    stopped: null,
    holds_up: [],
    asked_by_agent_id: null,
    orphaned: false,
    state: 'open',
    answer: null,
    revision: 0,
    sent_revision: 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: null,
    message_id: ID,
    superseded_by: null,
  } as unknown as InboxQuestion;
  return {
    id: `${ID}/${q.key}`,
    question: q,
    message: { id: ID, created_at: message.created_at, author: message.author, excerpt: null },
    pictures: { inline: [], attachments },
    thread: { id: ID, subject: 'Refund drawer', thread_name: null, project: { id: 'prj_1', name: 'harbor' }, section: 'waiting' },
    session: { key: 's:claude-code\u0000ses_a', host: 'claude-code', session: 'ses_a', name: null, wakes: true },
  } as unknown as InboxDecision;
}

/** What the card asked of the dialog: "Open the thread" (with a file id or none) and the files line. */
const heard: { threads: (string | undefined)[]; messages: number } = { threads: [], messages: 0 };

async function mount(decision: InboxDecision): Promise<void> {
  heard.threads = [];
  heard.messages = 0;
  const attachments = decision.pictures.attachments.map((f) => ({ id: f.attachment_id, name: f.name, kind: f.kind, path: f.paths![0], named_path: null, size: f.size, sent_sha256: 'a'.repeat(64), sent_at: '', sent_mtime: '' }));
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <DecisionCard
        decision={decision}
        body={{ message: { ...message, attachments } as InboxMessageWire, projectRoot: ROOT, repo: null, answers: new Map(), footerFor: () => null }}
        stamp={null}
        onPick={() => {}}
        onAction={() => {}}
        onOpenThread={(fileId) => heard.threads.push(fileId)}
        onOpenMessage={() => heard.messages++}
        onOpenFileRef={() => {}}
        onImage={() => {}}
        onOptionSet={() => {}}
        onTryPrototype={() => {}}
        fieldOpenRef={{ current: null }}
      />,
    );
  });
}

/** The row under the question: its controls' words, in order. No file is ever a control of its own. */
function row(): string[] {
  return [...host!.querySelector('.ib-dm-refs')!.querySelectorAll('button, a')].map((b) => b.textContent!.trim());
}

const line = () => host!.querySelector<HTMLButtonElement>('[data-decision-files]');
const many = (n: number) => Array.from({ length: n }, (_, i) => file(`att_${i + 100}`, `${ROOT}/pages/step-${i + 1}.html`));

describe.skipIf(!hasDom)("a decision card counts its message's other files in one quiet line", () => {
  test('no other file: no line, only "Open the thread" (no files at all, or only the one its Shows: draws)', async () => {
    await mount(decisionWith([]));
    expect(row()).toEqual(['Open the thread']);
    act(() => root?.unmount());
    host?.remove();
    await mount(decisionWith([file('att_1', `${ROOT}/drawer.html`), file('att_2', `${ROOT}/drawer.html`)]));
    expect(row()).toEqual(['Open the thread']);
    expect(line()).toBeNull();
  });

  test('one other file: "1 file in this message", and no chip', async () => {
    await mount(decisionWith([file('att_1', `${ROOT}/notes.md`, 'markdown')]));
    expect(row()).toEqual(['Open the thread', '1 file in this message']);
    expect(host!.textContent).not.toContain('notes.md');
  });

  test('51 files: one line "51 files in this message", no file names and no "Show N more"', async () => {
    await mount(decisionWith(many(51)));
    expect(row()).toEqual(['Open the thread', '51 files in this message']);
    expect(host!.textContent).not.toContain('step-1.html');
    expect(host!.textContent).not.toMatch(/Show \d+ more/);
  });

  test('a file attached again counts once, and the Shows: file the question draws in place is not counted', async () => {
    await mount(
      decisionWith([
        file('att_1', `${ROOT}/drawer.html`),
        file('att_2', `${ROOT}/shots/drawer.png`, 'image'),
        file('att_3', `${ROOT}/notes.md`, 'markdown'),
        file('att_4', `${ROOT}/notes.md`, 'markdown'),
        file('att_5', `${ROOT}/shots/drawer.png`, 'image'),
        file('att_6', `${ROOT}/drawer.html`),
      ]),
    );
    expect(line()?.textContent).toBe('2 files in this message');
    // The question still draws its Shows: file in place.
    expect(host!.querySelector('[data-decision-question]')!.textContent).toContain('The drawer');
  });

  test('the line is a button that opens the thread on the message, not on a file', async () => {
    await mount(decisionWith(many(3)));
    const button = line()!;
    expect(button.tagName).toBe('BUTTON');
    expect(button.type).toBe('button');
    await act(async () => button.click());
    expect(heard).toEqual({ threads: [], messages: 1 });
  });
});

describe.skipIf(!hasDom)('the files line lands the thread on the asking message', () => {
  test('a tuck with a message and no question key: the address names the thread and the message, no question landing left', () => {
    const before = window.location.href;
    try {
      window.history.replaceState(null, '', '#inbox');
      const thread = 'msg_01K7TTTTTTTTTTTTTTTTTTTTTT';
      const asking = 'msg_01K7MMMMMMMMMMMMMMMMMMMMMM';
      let sitting: unknown = { tucked: false, file: false };
      // A question landing left by an earlier "Open the thread" must not turn this into a question landing.
      const decideLanding = { current: { messageId: asking, questionKey: 'q_old' } as { messageId: string; questionKey: string } | null };
      const searchLanding = { current: { messageId: asking } as unknown };
      tuckDecide(
        { setDecide: ((update: (s: unknown) => unknown) => (sitting = update(sitting))) as never, routeRef: { current: readRoute() }, decideLanding, searchLanding },
        thread,
        undefined,
        { messageId: asking },
      );
      const route = readRoute();
      expect({ page: route.page, thread: route.thread, msg: route.msg, file: route.file ?? null }).toEqual({ page: 'inbox', thread, msg: asking, file: null });
      expect(decideLanding.current).toBeNull();
      expect(searchLanding.current).toBeNull();
      expect(sitting).toEqual({ tucked: true, file: false });

      // A global sitting can have advanced past its first thread. Resume must follow this card.
      sitting = { globalQueue: true, thread: 'msg_01K7AAAAAAAAAAAAAAAAAAAAAA', tucked: false };
      tuckDecide(
        { setDecide: ((update: (s: unknown) => unknown) => (sitting = update(sitting))) as never, routeRef: { current: readRoute() }, decideLanding, searchLanding },
        thread,
        undefined,
        { messageId: asking },
      );
      expect(sitting).toEqual({ globalQueue: true, thread, tucked: true, file: false });
    } finally {
      window.history.replaceState(null, '', before);
    }
  });
});

/**
 * The files under a Decision mode card's question (the owner, 2026-11-29: "Almost on every decision mode card, there's
 * all these … attachments, they're just bombarded"; a card showed about 100 file chips, one name four times).
 *
 * What regresses if this fails: the card lists a file once per time it was attached, or lists again the file its
 * question already draws in place (`Shows:`), so the chips under the question grow into a wall.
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

async function mount(decision: InboxDecision): Promise<void> {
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
        onOpenThread={() => {}}
        onOpenFileRef={() => {}}
        onImage={() => {}}
        onOptionSet={() => {}}
        onTryPrototype={() => {}}
        fieldOpenRef={{ current: null }}
      />,
    );
  });
}

/** The chips under the question, by name, in order, then the last control of the row. */
function chips(): { names: string[]; last: string } {
  const row = host!.querySelector('.ib-dm-refs')!;
  return { names: [...row.querySelectorAll('.ib-dm-file')].map((b) => b.textContent!.trim()), last: row.lastElementChild!.textContent!.trim() };
}

describe.skipIf(!hasDom)("a decision card lists its own message's files, each once", () => {
  test('a file attached again is one chip, and the Shows: file the card draws in place is no chip', async () => {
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
    expect(chips()).toEqual({ names: ['drawer.png', 'notes.md'], last: 'Open the thread' });
    // The question still draws its Shows: file in place.
    expect(host!.querySelector('[data-decision-question]')!.textContent).toContain('The drawer');
  });

  test('a message with many files shows the first few and "Show N more", which shows the rest', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => file(`att_${i + 10}`, `${ROOT}/pages/step-${i + 1}.html`));
    await mount(decisionWith(twelve));
    expect(chips()).toEqual({ names: ['step-1.html', 'step-2.html', 'step-3.html', 'step-4.html'], last: 'Open the thread' });
    const more = host!.querySelector<HTMLButtonElement>('[data-decision-files-more]')!;
    expect(more.textContent).toBe('Show 8 more');
    await act(async () => {
      more.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(chips().names).toEqual(twelve.map((f) => f.name));
    expect(host!.querySelector('[data-decision-files-more]')).toBeNull();
    // The focus is on the first file it showed, not lost with the button.
    expect(document.activeElement?.textContent?.trim()).toBe('step-5.html');
  });

  test('a few files are all shown, with no "Show N more"', async () => {
    await mount(decisionWith(Array.from({ length: 6 }, (_, i) => file(`att_${i + 30}`, `${ROOT}/pages/step-${i + 1}.html`))));
    expect(chips().names).toHaveLength(6);
    expect(host!.querySelector('[data-decision-files-more]')).toBeNull();
  });
});

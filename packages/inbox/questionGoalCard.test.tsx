/**
 * The Inbox's side of a question card's Goal and "Not true?" (ui blocks/QuestionGoal.tsx): decision mode's card, which
 * draws the thread's own card.
 *
 * What regresses if this fails: decision mode's card draws a row the agent did not write (only a Goal gets a row, the
 * owner, 2026-12-09) or loses the assumptions, or "Not true?" in decision mode does not reach the question's draft note.
 *
 * DOM-gated (DOM_TESTS=1, happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxDecision, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { QuestionAnswer } from '@plannotator/core/question-block';

const hasDom = typeof document !== 'undefined';
const { DecisionCard } = (hasDom ? await import('./decisions/DecisionCard') : {}) as typeof import('./decisions/DecisionCard');

const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
const BODY = [
  'The uploader now resumes from the last chunk. One choice is left before I write the retry code.',
  '',
  ':::question',
  'Which retry policy for the uploader?',
  'Stakes: Every mobile upload. A wrong pick means a week of support tickets.',
  'Holds up: the 0.9 release',
  '',
  '- [ ] A · Fixed 2 s, three tries',
  '- [ ] B · Back off up to 5 minutes',
  '',
  'Recommended: B · Back off up to 5 minutes',
  'Why: It fixes the hotel case with two days of work and nothing new to store.',
  'Assumes: Files are under 50 MB; The app stays open while uploading',
  ':::',
].join('\n');
const KEY = parseInboxQuestionBlocks(BODY)[0]!.key;

const message = {
  id: ID,
  project_id: 'prj_01K7PPPPPPPPPPPPPPPPPPPPPP',
  thread_id: ID,
  reply_to: null,
  author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude' },
  subject: 'Uploader retries',
  body: BODY,
  created_at: '2026-12-08T10:00:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  questions: [],
} as unknown as InboxMessageWire;

const decision = {
  id: `${ID}/${KEY}`,
  question: { key: KEY, position: 0, kind: 'single', prompt: 'Which retry policy for the uploader?', context: null, choices: [], recommendation: null, suggested_text: null, stopped: null, holds_up: ['the 0.9 release'], state: 'open', answer: null, revision: 0, sent_revision: 0, message_id: ID, superseded_by: null } as unknown as InboxQuestion,
  message: { id: ID, created_at: message.created_at, author: message.author, excerpt: null },
  pictures: { inline: [], attachments: [] },
  thread: { id: ID, subject: 'Uploader retries', thread_name: null, project: { id: 'prj_1', name: 'harbor' }, section: 'holding' },
  session: { key: 's:claude-code\u0000ses_a', host: 'claude-code', session: 'ses_a', name: null, wakes: true },
} as unknown as InboxDecision;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(answers = new Map<string, QuestionAnswer>()): [string, QuestionAnswer | null][] {
  const picks: [string, QuestionAnswer | null][] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <DecisionCard
        decision={decision}
        body={{ message, projectRoot: '/work/harbor', repo: null, answers, footerFor: () => null }}
        stamp={null}
        onPick={(key, answer) => picks.push([key, answer])}
        onAction={() => {}}
        onOpenThread={() => {}}
        onOpenMessage={() => {}}
        onOpenFileRef={() => {}}
        onImage={() => {}}
        onPicture={() => {}}
        onOptionSet={() => {}}
        onTryPrototype={() => {}}
        fieldOpenRef={{ current: null }}
      />,
    );
  });
  return picks;
}

describe.skipIf(!hasDom)("decision mode's card", () => {
  test('with no Goal, no You asked row (the owner, 2026-12-09); Stakes leads, the assumptions sit under Why', () => {
    mount();
    const card = host!.querySelector('fieldset[data-question-key]')!;
    expect(card.textContent).not.toContain('You asked');
    expect(card.querySelector('[data-question-part="you-asked"]')).toBeNull();
    expect([...card.querySelectorAll('[data-question-row]')].map((r) => r.getAttribute('data-question-row'))).toEqual(['stakes', 'holds-up']);
    expect(card.querySelectorAll('[data-question-reasoning] [data-question-assumption]').length).toBe(2);
  });

  test('"Not true?" writes its line into the draft note with the real key', () => {
    const picks = mount();
    const button = host!.querySelectorAll<HTMLButtonElement>('button[data-question-not-true]')[1]!;
    act(() => button.click());
    const [key, answer] = picks.at(-1)!;
    expect(key).toBe(KEY);
    expect(answer?.note).toBe('Not true: The app stays open while uploading');
  });
});

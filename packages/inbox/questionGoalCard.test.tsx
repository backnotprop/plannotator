/**
 * The Inbox's side of a question card's Goal, "You asked" and "Not true?" (ui blocks/QuestionGoal.tsx): what the
 * thread passes as "You asked" (thread/youAsked.ts) and decision mode's card, which draws the thread's own card.
 *
 * What regresses if this fails: "You asked" quotes an agent's opening message or the sections a Send appends, decision
 * mode loses the line or the assumptions, or "Not true?" in decision mode does not reach the question's draft note.
 *
 * DOM-gated (DOM_TESTS=1, happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxDecision, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { personWords } from '../shared/inbox/person-words';
import { youAskedOf } from './thread/youAsked';
import { youAskedLine } from '@plannotator/ui/components/blocks/QuestionGoal';

const hasDom = typeof document !== 'undefined';
const { DecisionCard } = (hasDom ? await import('./decisions/DecisionCard') : {}) as typeof import('./decisions/DecisionCard');

const ASKED = 'Uploads keep failing on hotel Wi-Fi. Make them finish without me pressing Retry.';

describe('youAskedOf', () => {
  const person = (body: string) => ({ author: { kind: 'person' }, body }) as Pick<InboxMessageWire, 'author' | 'body'>;
  const agent = (body: string) => ({ author: { kind: 'agent', host: 'claude-code', name: 'Claude' }, body }) as unknown as Pick<InboxMessageWire, 'author' | 'body'>;

  test("the person's first message, as their words", () => {
    expect(youAskedOf([person(ASKED), agent('On it.')])).toBe(ASKED);
  });

  test("reads the person's words as shared personWords does (no skills block, no sections a Send appends)", () => {
    const body = `${ASKED}\n\n## Action items\n\n- [x] Deploy — done`;
    expect(youAskedOf([person(body)])).toBe(personWords(body).trim());
  });

  test('agrees with shared personWords over a skills block, a reply\'s answers section and a picture-only message', () => {
    const bodies = [
      `${ASKED}\n\n**Skills referenced** (the person is asking you to invoke these skills when acting on this message):\n- \`grill-me\``,
      'Answered 1 question.\n\nGo ahead and **ship** it.\n\n## Answers to your questions\n\n1 of 1 question answered.\n\n### Q1. Ship?\nAnswer: Yes',
      '![](/Users/someone/Desktop/shot.png)',
      `See [the log](https://x.test/log) and \`retry.ts\`:\n\n\`\`\`\nconst secret = 1;\n\`\`\`\n\n![the failing screen](/abs/fail.png)`,
    ];
    for (const body of bodies) expect(youAskedOf([person(body)])).toBe(personWords(body).trim() || null);
    // What the card then shows: plain words, never markup or a picture's path; nothing when no words are left.
    const shown = bodies.map((body) => youAskedLine(youAskedOf([person(body)]) ?? ''));
    expect(shown[0]).toBe(ASKED);
    expect(shown[1]).toBe('Go ahead and ship it.');
    expect(shown[2]).toBeNull();
    expect(shown[3]).toBe('See the log and retry.ts: the failing screen');
  });

  test('nothing when an agent started the thread, or the thread is empty, or the message has no words', () => {
    expect(youAskedOf([agent('I found a flaky upload.'), person('Fix it')])).toBeNull();
    expect(youAskedOf([])).toBeNull();
    expect(youAskedOf([person('   ')])).toBeNull();
  });
});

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

function mount(youAsked: string | null, answers = new Map<string, QuestionAnswer>()): [string, QuestionAnswer | null][] {
  const picks: [string, QuestionAnswer | null][] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <DecisionCard
        decision={decision}
        body={{ message, projectRoot: '/work/harbor', repo: null, answers, footerFor: () => null, youAsked }}
        stamp={null}
        onPick={(key, answer) => picks.push([key, answer])}
        onAction={() => {}}
        onOpenThread={() => {}}
        onOpenMessage={() => {}}
        onOpenFileRef={() => {}}
        onImage={() => {}}
        onOptionSet={() => {}}
        onTryPrototype={() => {}}
        fieldOpenRef={{ current: null }}
      />,
    );
  });
  return picks;
}

describe.skipIf(!hasDom)("decision mode's card", () => {
  test('shows You asked on a weighty question with no Goal, and the assumptions under Why', () => {
    mount(ASKED);
    const card = host!.querySelector('fieldset[data-question-key]')!;
    // The "You asked" badge names the row; the part is the person's words.
    expect(card.querySelector('[data-question-part="you-asked"]')!.textContent).toBe(`“${ASKED}”`);
    expect(card.querySelector('[data-question-row="you-asked"] [data-question-badge]')!.textContent).toBe('You asked');
    expect(card.querySelectorAll('[data-question-assumption]').length).toBe(2);
  });

  test('without the thread\'s words (an agent started it) there is no You asked line', () => {
    mount(null);
    expect(host!.querySelector('[data-question-part="you-asked"]')).toBeNull();
  });

  test('"Not true?" writes its line into the draft note with the real key', () => {
    const picks = mount(ASKED);
    const button = host!.querySelectorAll<HTMLButtonElement>('button[data-question-not-true]')[1]!;
    act(() => button.click());
    const [key, answer] = picks.at(-1)!;
    expect(key).toBe(KEY);
    expect(answer?.note).toBe('Not true: The app stays open while uploading');
  });
});

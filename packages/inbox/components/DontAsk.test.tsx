/**
 * "Don't ask again" on a question card (DontAsk.tsx through ui's QuestionFoot seam).
 *
 * What regresses: the control showing on an unanswered card (which must look as it does today); a tap that does not
 * tick, or ticks without the checkmark; "Write it yourself" missing beside a tick, or opening an empty field instead
 * of the card's own draft; Add rule not sending the field's words; the card not saying "Added to your rules" with
 * Undo and the rule once a rule is in (by the person, or by the agent on a sent card); Undo not taking it back; a tick
 * left showing over a draft turned Skip; the control on a linked computer's thread (its press would fail); a keyboard
 * toggle that drops focus to the page; a phone ⋯ under 44 px; an Undo offered for a line the rules already held.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxDontAsk, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { indexQuestionBlocks, type QuestionAnswer } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { BlockRenderer } from '@plannotator/ui/components/BlockRenderer';
import { QuestionFootProvider } from '@plannotator/ui/components/QuestionFoot';
import { rememberMachine, resetMachineRoutes } from '../inboxUrl';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { tooltipOf } from '../testing/tooltip';
import { parseSheet } from '../../ui/scripts/build-inbox-thread-css';
import { DontAskCards, useDontAsk } from './DontAsk';

const hasDom = typeof document !== 'undefined';
const PROMPT = 'May I deploy the staging copy myself?';
const DOC = `:::question\n${PROMPT}\n\n- [ ] Yes, deploy it\n- [ ] No, I'll do it\n:::\n`;
const blocks = parseMarkdownToBlocks(DOC);
const index = indexQuestionBlocks(blocks);
const KEY = index[0]!.question.key;
const PICKED: QuestionAnswer = { v: 1, key: KEY, kind: 'single', prompt: PROMPT, selected: ['Yes, deploy it'] } as QuestionAnswer;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const realFetch = globalThis.fetch;
let presses: Record<string, unknown>[] = [];

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  presses = [];
});

function question(state: InboxQuestion['state'], answer: QuestionAnswer | null, dontAsk: InboxDontAsk | null): InboxQuestion {
  return { key: KEY, kind: 'single', prompt: PROMPT, state, answer, message_id: 'msg_a', ...(dontAsk ? { dont_ask: dontAsk } : {}) } as InboxQuestion;
}

/** The Inbox's answer to a press, as the route gives it. */
function serve(state: InboxQuestion['state'], answer: QuestionAnswer | null) {
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    presses.push(body);
    const at = '2026-12-09T09:00:00Z';
    const next: InboxDontAsk | null =
      body.undo === true || body.on === false
        ? null
        : typeof body.rule === 'string'
          ? { at, reply_id: null, rule: { text: body.rule, by: 'person', at, slots: ['shared'] } }
          : { at, reply_id: null, rule: null };
    return new Response(JSON.stringify({ question: question(state, answer, next) }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

function Card({ state, answer, dontAsk }: { state: InboxQuestion['state']; answer: QuestionAnswer | null; dontAsk: InboxDontAsk | null }) {
  const [message] = useState(() => ({ id: 'msg_a', thread_id: 'msg_a', author: { kind: 'agent', host: 'claude-code', session: 's1', name: null }, questions: [question(state, answer, dontAsk)] }) as unknown as InboxMessageWire);
  const { tools, footerEnd } = useDontAsk(message, true);
  const live = state === 'open' || state === 'picked';
  return (
    <QuestionFootProvider value={tools}>
      <BlockRenderer
        block={blocks[0]!}
        question={index[0]}
        questionTotal={1}
        questionAnswer={answer ?? undefined}
        onAnswerQuestion={live ? () => {} : undefined}
        renderQuestionFooter={(q) => footerEnd(q.question.key)}
      />
    </QuestionFootProvider>
  );
}

async function mount(props: Parameters<typeof Card>[0]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Card {...props} />));
  return host;
}

/** A button by its words, or by its accessible name when it shows none (the ticked badge's ⋯). */
const button = (words: string) => [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim() === words || b.getAttribute('aria-label') === words) ?? null;
const click = async (target: Element | null) => {
  expect(target).not.toBeNull();
  await act(async () => (target as HTMLElement).click());
};

test.skipIf(!hasDom)('an unanswered card has no "Don\'t ask again"', async () => {
  await mount({ state: 'open', answer: null, dontAsk: null });
  expect(host!.querySelector('[data-dont-ask]')).toBeNull();
  expect(button('Skip')).not.toBeNull();
});

test.skipIf(!hasDom)('one tap ticks it with a checkmark and offers "Write it yourself"; a second tap unticks it', async () => {
  serve('picked', PICKED);
  await mount({ state: 'picked', answer: PICKED, dontAsk: null });
  const control = host!.querySelector('[data-dont-ask]')!;
  expect(control.textContent).toBe("Don't ask again");
  expect(control.getAttribute('aria-pressed')).toBe('false');
  expect(button('Write it yourself')).toBeNull();
  await click(control);
  expect(presses).toEqual([{ on: true }]);
  expect(host!.querySelector('[data-dont-ask]')!.textContent).toBe("✓ Don't ask again");
  expect(host!.querySelector('[data-dont-ask]')!.getAttribute('aria-pressed')).toBe('true');
  // One badge: the tick, and its ⋯ named "Write it yourself" with no words of its own in the row.
  const badge = host!.querySelector('[data-dont-ask-badge]')!;
  expect(badge.contains(host!.querySelector('[data-dont-ask]'))).toBe(true);
  expect(badge.contains(button('Write it yourself'))).toBe(true);
  expect(button('Write it yourself')!.textContent).toBe('');
  expect(host!.textContent).not.toContain('Write it yourself');
  expect(button('Write it yourself')!.hasAttribute('title')).toBe(false);
  expect(await tooltipOf(button('Write it yourself')!)).toBe('Write it yourself');
  // Nothing else opened.
  expect(host!.querySelector('textarea[aria-label="Rule for your agents"]')).toBeNull();
  await click(host!.querySelector('[data-dont-ask]'));
  expect(presses.at(-1)).toEqual({ on: false });
  expect(host!.querySelector('[data-dont-ask]')!.getAttribute('aria-pressed')).toBe('false');
});

test.skipIf(!hasDom)('a keyboard toggle keeps focus on the control, ticking and unticking', async () => {
  serve('picked', PICKED);
  await mount({ state: 'picked', answer: PICKED, dontAsk: null });
  // Space on a focused button is its click: the control must be the same element after the press redraws it.
  const press = async () => {
    const control = host!.querySelector<HTMLButtonElement>('[data-dont-ask]')!;
    control.focus();
    expectFocusOn(control, '"Don\'t ask again"');
    await act(async () => control.click());
  };
  await press();
  expect(host!.querySelector('[data-dont-ask]')!.getAttribute('aria-pressed')).toBe('true');
  expectFocusOn(host!.querySelector('[data-dont-ask]'), 'the ticked "Don\'t ask again"');
  await press();
  expect(host!.querySelector('[data-dont-ask]')!.getAttribute('aria-pressed')).toBe('false');
  expectFocusOn(host!.querySelector('[data-dont-ask]'), 'the unticked "Don\'t ask again"');
});

test('on a phone the ticked badge\'s ⋯ is a 44 px target, and the unticked wrapper draws no box of its own', () => {
  const sheet = parseSheet(readFileSync(resolve(import.meta.dir, 'dontAsk.css'), 'utf8'));
  const phone: Record<string, string> = {};
  let plain = '';
  sheet.walkRules((rule) => {
    if (rule.selectors.includes('.ib-da-plain')) rule.walkDecls('display', (decl) => void (plain = decl.value));
    if (rule.parent?.type === 'atrule' && rule.selectors.includes('.pn-inbox .ib-da-more')) rule.walkDecls((decl) => void (phone[decl.prop] = decl.value));
  });
  expect(plain).toBe('contents');
  expect(Number.parseFloat(phone['min-width'] ?? '0')).toBeGreaterThanOrEqual(44);
});

test.skipIf(!hasDom)('a line the rules already held says "Already in your rules", with no Undo that would take out nothing', async () => {
  const held: InboxDontAsk = { at: '2026-12-09T09:00:00Z', reply_id: null, rule: { text: 'Deploy staging yourself.', by: 'agent', at: '2026-12-09T09:01:00Z', slots: [] } };
  await mount({ state: 'sent', answer: PICKED, dontAsk: held });
  expect(host!.querySelector('[data-dont-ask-added]')!.textContent).toBe('Already in your rules');
  expect(button('Undo')).toBeNull();
  expect(host!.querySelector('[data-dont-ask-rule]')!.textContent).toBe('Deploy staging yourself.');
});

test.skipIf(!hasDom)('"Write it yourself" opens the card\'s draft rule; Add rule saves those words, then "Added to your rules · Undo" and the rule', async () => {
  serve('picked', PICKED);
  const ticked: InboxDontAsk = { at: '2026-12-09T09:00:00Z', reply_id: null, rule: null };
  await mount({ state: 'picked', answer: PICKED, dontAsk: ticked });
  await click(button('Write it yourself'));
  const field = host!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rule for your agents"]')!;
  expect(field.value).toBe(`${PROMPT} Yes, deploy it. Don't ask again.`);
  expect(button('Cancel')).not.toBeNull();
  await click(button('Add rule'));
  expect(presses).toEqual([{ rule: field.value }]);
  expect(host!.querySelector('textarea[aria-label="Rule for your agents"]')).toBeNull();
  expect(host!.querySelector('[data-dont-ask-added]')!.textContent).toBe('Added to your rules ·Undo');
  expect(host!.querySelector('[data-dont-ask-rule]')!.textContent).toBe(`${PROMPT} Yes, deploy it. Don't ask again.`);
  await click(button('Undo'));
  expect(presses.at(-1)).toEqual({ undo: true });
  expect(host!.querySelector('[data-dont-ask-added]')).toBeNull();
  expect(host!.querySelector('[data-dont-ask]')!.getAttribute('aria-pressed')).toBe('false');
});

test.skipIf(!hasDom)('Cancel closes the field, keeps the tick, and gives focus back to the ⋯', async () => {
  serve('picked', PICKED);
  await mount({ state: 'picked', answer: PICKED, dontAsk: { at: '2026-12-09T09:00:00Z', reply_id: null, rule: null } });
  await click(button('Write it yourself'));
  expect(button('Write it yourself')!.getAttribute('aria-expanded')).toBe('true');
  await click(button('Cancel'));
  expect(presses).toEqual([]);
  expect(host!.querySelector('textarea[aria-label="Rule for your agents"]')).toBeNull();
  expect(host!.querySelector('[data-dont-ask]')!.getAttribute('aria-pressed')).toBe('true');
  expectFocusOn(button('Write it yourself'), 'the ⋯');
});

test.skipIf(!hasDom)('a tick over a draft answer turned Skip shows nothing ticked', async () => {
  const skipped = { v: 1, key: KEY, kind: 'single', prompt: PROMPT, selected: [], skipped: true } as unknown as QuestionAnswer;
  await mount({ state: 'picked', answer: skipped, dontAsk: { at: '2026-12-09T09:00:00Z', reply_id: null, rule: null } });
  expect(host!.querySelector('[data-dont-ask]')).toBeNull();
  expect(button('Write it yourself')).toBeNull();
});

test.skipIf(!hasDom)("a linked computer's thread has no control: its press would go to this Inbox", async () => {
  const machine = `ibx_${'A'.repeat(26)}`;
  rememberMachine(['msg_far'], machine);
  try {
    const far = { id: 'msg_far', thread_id: 'msg_far', author: { kind: 'agent', host: 'claude-code', session: 's1', name: null }, questions: [{ ...question('picked', PICKED, null), message_id: 'msg_far' }] } as unknown as InboxMessageWire;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <DontAskCards message={far} on>
          <BlockRenderer block={blocks[0]!} question={index[0]} questionTotal={1} questionAnswer={PICKED} onAnswerQuestion={() => {}} />
        </DontAskCards>,
      ),
    );
    expect(button('Skip')).not.toBeNull();
    expect(host.querySelector('[data-dont-ask]')).toBeNull();
  } finally {
    resetMachineRoutes();
  }
});

test.skipIf(!hasDom)('a sent card shows the control, and the agent\'s saved rule with Undo; the rule shows whole on a tap', async () => {
  serve('sent', PICKED);
  await mount({ state: 'sent', answer: PICKED, dontAsk: { at: '2026-12-09T09:00:00Z', reply_id: 'msg_r', rule: { text: 'Deploy staging yourself.', by: 'agent', at: '2026-12-09T09:01:00Z', slots: ['shared'] } } });
  expect(button('Undo')).not.toBeNull();
  const rule = host!.querySelector('[data-dont-ask-rule]')!;
  expect(rule.getAttribute('aria-expanded')).toBe('false');
  await click(rule);
  expect(host!.querySelector('[data-dont-ask-rule]')!.getAttribute('aria-expanded')).toBe('true');
});

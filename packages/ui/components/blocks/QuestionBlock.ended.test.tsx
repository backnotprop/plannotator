/**
 * A question card that ended without an answer (the host's `statusLabel` gives `ended`): it says why under its
 * prompt, offers nothing to press, keeps a pick or words saved on it readable, and opens again when the host does.
 *
 * What regresses if this fails: a closed card looks like one still waiting (the owner tried to answer one), a
 * screen reader hears no reason, or a draft answer vanishes when the card closes under the person.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks, type QuestionAnswer } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '../../utils/parser';
import { BlockRenderer } from '../BlockRenderer';

const hasDom = typeof document !== 'undefined';
const WHY = 'Closed by Claude Code · 2:06 PM';
const PICK = `:::question
Which harbor berth?

- [ ] North quay
- [ ] South quay

Recommended: North quay
:::
`;
const TEXT = `:::question
What should the fern-api banner say?
:::
`;

let picks: Array<QuestionAnswer | null> = [];

function Card({ doc, closed, answer }: { doc: string; closed: boolean; answer?: QuestionAnswer }) {
  const blocks = parseMarkdownToBlocks(doc);
  const index = indexQuestionBlocks(blocks);
  const block = blocks.find((b) => index.some((q) => q.blockId === b.id))!;
  return (
    <BlockRenderer
      block={block}
      question={index[0]}
      questionTotal={1}
      questionAnswer={answer}
      onAnswerQuestion={closed ? undefined : (_id, next) => picks.push(next)}
      questionStatusLabel={() => (closed ? { label: 'Closed', tone: 'skip', ended: WHY } : undefined)}
    />
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function mount(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  picks = [];
});

const enabled = (el: HTMLElement) => [...el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>('input, textarea, button')].filter((x) => !x.disabled);

test.skipIf(!hasDom)('a closed card says why, is described by it, and offers nothing to press', async () => {
  const el = await mount(<Card doc={PICK} closed />);
  const card = el.querySelector<HTMLElement>('.question-block')!;
  const why = card.querySelector<HTMLElement>('[data-question-ended-reason]')!;
  expect(why.textContent).toBe(WHY);
  expect(card.hasAttribute('data-question-ended')).toBe(true);
  expect(card.getAttribute('aria-describedby')!.split(' ')).toContain(why.id);
  expect(enabled(card)).toEqual([]);
  expect(card.textContent).not.toContain('Recommended');
  expect(card.textContent).not.toContain('Skip');
  await act(async () => {
    card.querySelector<HTMLElement>('[data-question-option]')!.click();
    card.querySelector<HTMLElement>('[data-question-option]')!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  });
  expect(picks).toEqual([]);
  expect(card.querySelectorAll('input:checked').length).toBe(0);
});

test.skipIf(!hasDom)('a pick saved before the card closed stays marked, and the card opens again when the host does', async () => {
  const answer: QuestionAnswer = { v: 1, key: 'q1', kind: 'single', selected: ['South quay'] } as QuestionAnswer;
  const el = await mount(<Card doc={PICK} closed answer={answer} />);
  const checked = [...el.querySelectorAll<HTMLInputElement>('input:checked')];
  expect(checked.length).toBe(1);
  expect(checked[0]!.disabled).toBe(true);
  expect(checked[0]!.closest('label')!.textContent).toContain('South quay');

  await act(async () => root!.render(<Card doc={PICK} closed={false} answer={answer} />));
  const card = el.querySelector<HTMLElement>('.question-block')!;
  expect(card.hasAttribute('data-question-ended')).toBe(false);
  expect(card.querySelector('[data-question-ended-reason]')).toBeNull();
  expect([...card.querySelectorAll<HTMLInputElement>('input[type="radio"]')].every((x) => !x.disabled)).toBe(true);
  expect(card.textContent).toContain('Recommended');
});

test.skipIf(!hasDom)('words typed before a text question closed stay on the card; an empty one draws no field', async () => {
  const words = 'Docks reopen Monday, half-typed';
  const el = await mount(<Card doc={TEXT} closed answer={{ v: 1, key: 'q1', kind: 'text', selected: [], text: words } as QuestionAnswer} />);
  // Text to select and copy, not a disabled field (a disabled field's words cannot be selected in every browser).
  expect(el.querySelector('textarea')).toBeNull();
  const kept = el.querySelector<HTMLElement>('[data-question-kept-words]')!;
  expect(kept.textContent).toBe(words);
  expect(kept.className).toContain('select-text');

  await act(async () => root!.render(<Card doc={TEXT} closed />));
  expect(el.querySelector('textarea, [data-question-kept-words]')).toBeNull();
});

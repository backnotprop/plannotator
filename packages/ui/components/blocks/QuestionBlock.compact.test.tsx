/**
 * The compact question card (`compact`, opt-in): the prompt and two buttons, the recommended choice and "Answer
 * differently". What regresses if this fails: the choices show in compact form, the first button answers
 * differently from Accept recommended, or "Answer differently" does not open the full card with focus on its first
 * choice.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks, type QuestionAnswer } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '../../utils/parser';
import { expectFocusOn } from '../../../../tests/helpers/focus';
import { QuestionBlock, type QuestionCompact } from './QuestionBlock';

const hasDom = typeof document !== 'undefined';

const DOC = ':::question\nLog retries to the console or to a file?\n\n- [ ] File\n- [ ] Console\n\nRecommended: Console\n:::\n';
const COMPACT: QuestionCompact = { eyebrow: 'Question for you', accept: (pick) => <>Go with {pick}</>, expand: 'Answer differently' };

let answers: (QuestionAnswer | null)[] = [];

function Card({ compact, doc = DOC }: { compact?: QuestionCompact; doc?: string }) {
  const blocks = parseMarkdownToBlocks(doc);
  const indexed = indexQuestionBlocks(blocks)[0]!;
  const [answer, setAnswer] = useState<QuestionAnswer | undefined>();
  return (
    <QuestionBlock
      blockId={indexed.blockId}
      indexed={indexed}
      total={1}
      answer={answer}
      onAnswer={(_id, next) => { answers.push(next); setAnswer(next ?? undefined); }}
      compact={compact}
    />
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function mount(compact?: QuestionCompact, doc?: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Card compact={compact} doc={doc} />));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  answers = [];
});

const button = (label: string) => Array.from(host!.querySelectorAll('button')).find((b) => b.textContent === label);
const click = (el: Element) => act(async () => (el as HTMLElement).click());

describe('QuestionBlock compact', () => {
  test.skipIf(!hasDom)('draws the two buttons, the pick first, and no choices', async () => {
    await mount(COMPACT);
    const buttons = Array.from(host!.querySelectorAll('button')).map((b) => b.textContent);
    expect(buttons).toEqual(['Go with Console', 'Answer differently']);
    expect(host!.querySelectorAll('input, textarea').length).toBe(0);

    // A question that cannot be undone keeps its warning: the full card, never one tap.
    await act(async () => root!.render(<Card compact={COMPACT} doc={DOC.replace(':::\n', 'Reversible: no — it deletes the old logs\n:::\n')} />));
    expect(host!.querySelector('[data-question-compact]')).toBeNull();
    expect(host!.querySelector('[data-question-irreversible]')).not.toBeNull();
  });

  test.skipIf(!hasDom)('what the agent wrote to decide by opens the full card: context, Shows, a choice description, a Why', async () => {
    const written = [
      DOC.replace('\n\n- [ ] File', '\n\nThe file grows by 2 MB a day.\n\n- [ ] File'),
      DOC.replace(':::\n', 'Shows: ![The log today](log.png)\n:::\n'),
      DOC.replace('- [ ] File', '- [ ] File — kept across runs'),
      DOC.replace(':::\n', 'Why: The console is enough while we test.\n:::\n'),
    ];
    await mount(COMPACT);
    expect(host!.querySelector('[data-question-compact]')).not.toBeNull();
    for (const doc of written) {
      await act(async () => root!.render(<Card compact={COMPACT} doc={doc} />));
      expect(host!.querySelector('[data-question-compact]')).toBeNull();
      expect(button('Accept recommended')).toBeDefined();
    }
  });

  test.skipIf(!hasDom)('a full card takes the host eyebrow with no one-tap form', async () => {
    const indexed = indexQuestionBlocks(parseMarkdownToBlocks(DOC))[0]!;
    await mount();
    await act(async () => root!.render(<QuestionBlock blockId={indexed.blockId} indexed={indexed} total={3} eyebrow="Logging" />));
    expect(host!.textContent).toContain('Logging');
    expect(host!.textContent).not.toContain('of 3');
  });

  test.skipIf(!hasDom)('Go with saves the answer Accept recommended saves', async () => {
    await mount();
    await click(button('Accept recommended')!);
    const viaAccept = answers.at(-1);
    await act(async () => root!.unmount());
    host!.remove();
    answers = [];

    await mount(COMPACT);
    await click(button('Go with Console')!);
    expect(answers.at(-1)).toEqual(viaAccept);
    expect(viaAccept?.selected).toEqual(['Console']);
    expect(host!.querySelector('fieldset')!.getAttribute('data-question-status')).toBe('answered');
  });

  test.skipIf(!hasDom)('Answer differently opens the full card with focus on the first choice', async () => {
    await mount(COMPACT);
    await click(button('Answer differently')!);
    expect(host!.querySelector('[data-question-compact]')).toBeNull();
    expect(button('Accept recommended')).toBeDefined();
    const first = host!.querySelector<HTMLInputElement>('input[data-question-control]')!;
    expect(first.closest('label')!.textContent).toContain('File');
    expectFocusOn(first, 'the first choice');
    expect(answers.length).toBe(0);
  });
});

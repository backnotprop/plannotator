/**
 * The question card's labels in the Inbox (ui's QuestionBlock, painted by inbox.css's Soft rules): ui draws its
 * labels in spaced capitals, and the Inbox turns each one to sentence case with the eyebrow's switch tokens
 * (`--ib-qc-eye-case-s`, `--ib-qc-eye-track-s`). What regresses if this fails: a label in the card (the eyebrow,
 * the note's label under an answered question) left in spaced capitals in the Inbox, the look the Inbox does not use.
 * The real card and the real inbox.css, matched by selector; happy-dom computes no styles.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { collectQuestionAnswers, upsertQuestionAnswerAnnotation } from '@plannotator/ui/utils/questionAnswers';
import { BlockRenderer } from '@plannotator/ui/components/BlockRenderer';
import { INBOX_CSS_PATH, parseSheet } from '@plannotator/ui/scripts/build-inbox-thread-css';

const hasDom = typeof document !== 'undefined';

const DOC = `:::question
Keep 1,000 accounts a page, or try 5,000?

- [ ] 1,000
- [ ] 5,000

Recommended: 1,000
:::
`;

/** Every selector inbox.css gives the eyebrow's case (`--ib-qc-eye-case-s`). */
function sentenceCaseSelectors(): string[] {
  const out: string[] = [];
  parseSheet(readFileSync(INBOX_CSS_PATH, 'utf8')).walkRules((rule) => {
    const decls = rule.nodes.flatMap((node) => (node.type === 'decl' ? [node] : []));
    const cased = decls.some((d) => d.prop === 'text-transform' && d.value.includes('--ib-qc-eye-case-s'));
    const tracked = decls.some((d) => d.prop === 'letter-spacing' && d.value.includes('--ib-qc-eye-track-s'));
    if (cased && tracked) out.push(...rule.selectors);
  });
  return out;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

test.skipIf(!hasDom)('an answered card with a note: every capitals label in it is turned to sentence case in the Inbox', async () => {
  const blocks = parseMarkdownToBlocks(DOC);
  const [q] = indexQuestionBlocks(blocks);
  const stored = upsertQuestionAnswerAnnotation([], q!.blockId, { v: 1, key: q!.question.key, kind: 'single', prompt: q!.question.prompt, selected: ['1,000'], note: 'Keep 1,000 for now; Bob Tully will test 5,000 next week.' }, q!.question.key);
  const answers = collectQuestionAnswers(stored);
  host = document.createElement('div');
  host.className = 'pn-inbox';
  const body = document.createElement('div');
  body.className = 'ib-body';
  host.appendChild(body);
  document.body.appendChild(host);
  root = createRoot(body);
  await act(async () =>
    root!.render(
      <div>
        {blocks.map((block) => {
          const question = q && q.blockId === block.id ? q : undefined;
          return <BlockRenderer key={block.id} block={block} question={question} questionTotal={1} questionAnswer={question ? answers.get(question.question.key) : undefined} />;
        })}
      </div>,
    ),
  );
  const card = host.querySelector<HTMLFieldSetElement>('fieldset[data-question-key]')!;
  expect(card.querySelector('textarea')?.value).toContain('Bob Tully');
  const capitals = [...card.querySelectorAll<HTMLElement>('.uppercase')];
  // The eyebrow ("Question 1 of 1") and the note's label ("Note").
  expect(capitals.map((el) => el.textContent?.trim())).toEqual(['Question 1 of 1', 'Note']);
  const selectors = sentenceCaseSelectors();
  const uncovered = capitals.filter((el) => !selectors.some((selector) => el.matches(selector))).map((el) => el.textContent?.trim());
  expect(uncovered).toEqual([]);
});

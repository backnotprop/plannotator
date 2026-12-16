/**
 * Code review's Ask AI tab follows a streaming answer only while the reader is
 * at its end (#4969). DOM_TESTS=1.
 *
 * What regresses if this fails: every streamed word pulls a reader who
 * scrolled up back to the bottom; or the tab stops following once they are
 * back at the end, or when they send a new question.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AIChatEntry } from '../hooks/useAIChat';

const hasDom = typeof document !== 'undefined';
const tabModule = hasDom ? await import('./AITab') : null;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let follows = 0;
const realScrollIntoView = hasDom ? HTMLElement.prototype.scrollIntoView : undefined;

beforeEach(() => {
  if (!hasDom) return;
  follows = 0;
  HTMLElement.prototype.scrollIntoView = function () { follows++; };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  HTMLElement.prototype.scrollIntoView = realScrollIntoView!;
});

const entry = (id: string, text: string): AIChatEntry => ({
  question: { id, prompt: `question ${id}`, createdAt: 1 },
  response: { questionId: id, text, isStreaming: true, createdAt: 1 },
});

function render(messages: AIChatEntry[]): void {
  const { AITab } = tabModule!;
  act(() => root!.render(
    <AITab messages={messages} isCreatingSession={false} isStreaming onScrollToLines={() => {}} onAskGeneral={() => {}} />,
  ));
}

/** Put the pane at `scrollTop` (of 1000 px, 300 tall) and the latest answer's end at 1000, then scroll. */
function scrollTo(scrollTop: number): void {
  const block = [...host!.querySelectorAll<HTMLElement>('[data-question-id]')].at(-1)!;
  const pane = host!.querySelector<HTMLElement>('[data-question-id]')!.closest<HTMLElement>('[style*="overflow"]')!;
  for (const [key, value] of Object.entries({ scrollHeight: 1000, clientHeight: 300, scrollTop })) {
    Object.defineProperty(pane, key, { value, configurable: true });
  }
  pane.getBoundingClientRect = () => ({ top: 0, bottom: 300 }) as DOMRect;
  block.getBoundingClientRect = () => ({ top: 900 - scrollTop, bottom: 1000 - scrollTop }) as DOMRect;
  act(() => { pane.dispatchEvent(new Event('scroll')); });
}

test.skipIf(!hasDom)('a reader who scrolled up stays put while the answer streams, and is followed again at its end or on a new question', () => {
  render([entry('q1', 'The')]);
  scrollTo(700);
  follows = 0;
  render([entry('q1', 'The answer')]);
  expect(follows).toBe(1);

  scrollTo(200);
  follows = 0;
  render([entry('q1', 'The answer grows')]);
  render([entry('q1', 'The answer grows longer')]);
  expect(follows).toBe(0);

  scrollTo(690);
  render([entry('q1', 'The answer grows longer still')]);
  expect(follows).toBe(1);

  scrollTo(200);
  follows = 0;
  render([entry('q1', 'The answer grows longer still'), entry('q2', '')]);
  expect(follows).toBe(1);
});

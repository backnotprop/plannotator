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

// The pane is 300 px tall; the latest answer ends `end` px down its content,
// which grows with every streamed word; the reader has scrolled `top` px.
let end = 1000;
let top = 0;

function scrollTo(scrollTop: number): void {
  top = scrollTop;
  const block = [...host!.querySelectorAll<HTMLElement>('[data-question-id]')].at(-1)!;
  const pane = block.closest<HTMLElement>('[style*="overflow"]')!;
  Object.defineProperty(pane, 'scrollTop', { value: top, configurable: true });
  pane.getBoundingClientRect = () => ({ top: 0, bottom: 300 }) as DOMRect;
  block.getBoundingClientRect = () => ({ top: 0, bottom: end - top }) as DOMRect;
  act(() => { pane.dispatchEvent(new Event('scroll')); });
}

function stream(messages: AIChatEntry[]): void {
  end += 40;
  render(messages);
}

test.skipIf(!hasDom)('a reader who scrolled up stays put while the answer streams, and is followed again at its end or on a new question', () => {
  end = 1000;
  render([entry('q1', 'The')]);
  scrollTo(700);
  follows = 0;
  stream([entry('q1', 'The answer')]);
  expect(follows).toBe(1);

  scrollTo(200);
  follows = 0;
  stream([entry('q1', 'The answer grows')]);
  stream([entry('q1', 'The answer grows longer')]);
  expect(follows).toBe(0);

  // Scrolled back down to the end, landing a little short of it as an
  // animated scroll does while the answer grows.
  scrollTo(end - 300 - 40);
  stream([entry('q1', 'The answer grows longer still')]);
  expect(follows).toBe(1);

  scrollTo(200);
  follows = 0;
  render([entry('q1', 'The answer grows longer still'), entry('q2', '')]);
  expect(follows).toBe(1);
});

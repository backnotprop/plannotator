/** When the window's toast comes, waits and goes (useWindowToast.ts), and that the live region says every one of two at once. */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { createLiveWords } from './liveWords';
import { createWindowToast } from './useWindowToast';

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const start = () => createWindowToast(() => {});
const up = (toasts: ReturnType<typeof start>) => toasts.get()?.toast.lead ?? null;

test('it leaves by itself, never while held, and never the moment it is let go', () => {
  const toasts = start();
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {} });
  jest.advanceTimersByTime(6_900);
  toasts.hold('pointer', true);
  toasts.hold('focus', true);
  jest.advanceTimersByTime(60_000);
  toasts.hold('pointer', false);
  jest.advanceTimersByTime(60_000);
  expect(up(toasts)).toBe('Archived');
  toasts.hold('focus', false);
  jest.advanceTimersByTime(1_400);
  expect(up(toasts)).toBe('Archived');
  jest.advanceTimersByTime(200);
  expect(up(toasts)).toBeNull();
});

test('a problem stays until it is closed', () => {
  const toasts = start();
  toasts.show({ icon: 'warn', lead: 'The thread did not change.' });
  jest.advanceTimersByTime(600_000);
  expect(up(toasts)).toBe('The thread did not change.');
  toasts.dismiss();
  expect(up(toasts)).toBeNull();
});

test('an Undo comes back after news that took its place, and not after the next thing done', () => {
  const toasts = start();
  let undone = '';
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => void (undone += 'a') });
  toasts.show({ icon: 'check', lead: 'Link copied' }, 2_000);
  expect(up(toasts)).toBe('Link copied');
  jest.advanceTimersByTime(2_100);
  expect(up(toasts)).toBe('Archived');
  toasts.show({ icon: 'check', lead: 'Marked read', onUndo: () => void (undone += 'r') });
  toasts.undo();
  expect(undone).toBe('r');
  expect(up(toasts)).toBeNull();
});

test('an Undo runs once however often it is pressed, and says it is on its way', async () => {
  const toasts = start();
  let runs = 0;
  let end = (_: unknown) => {};
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => (runs++, new Promise((resolve) => (end = resolve))) });
  toasts.undo();
  toasts.undo();
  expect([runs, toasts.get()?.busy]).toEqual([1, true]);
  // Longer than the toast's own time: it waits for the answer.
  jest.advanceTimersByTime(9_000);
  expect(up(toasts)).toBe('Archived');
  end(undefined);
  await settle();
  expect(up(toasts)).toBeNull();
});

test('an Undo that did not go offers Try again on what it said, which runs the Undo again', async () => {
  const toasts = start();
  let tries = 0;
  toasts.show({
    icon: 'archive',
    lead: 'Archived',
    onUndo: async () => {
      if (++tries > 2) return;
      toasts.show({ icon: 'warn', lead: 'The Inbox did not answer.' });
      return false;
    },
  });
  toasts.undo();
  await settle();
  for (const at of [1, 2]) {
    expect([tries, up(toasts), toasts.get()?.toast.action?.label]).toEqual([at, 'The Inbox did not answer.', 'Try again']);
    toasts.get()!.toast.action!.onPress();
    await settle();
  }
  expect([tries, up(toasts)]).toEqual([3, null]);
});

test('two things said at once are both said', () => {
  const words = createLiveWords();
  const said: string[] = [];
  words.subscribe(() => words.get() && said.push(words.get()));
  words.say('Archived.');
  words.say('Marked read.');
  jest.advanceTimersByTime(3_000);
  expect(said).toEqual(['Archived.', 'Marked read.']);
});

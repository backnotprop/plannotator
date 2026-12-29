/** How an Undo of the window's toasts runs and ends (useWindowToast.ts): once, with Try again when it did not go, and by the server's own end. */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { InboxApiError, InboxHeldError } from '../api';
import { errorToast } from '../toastError';
import { createWindowToast } from './useWindowToast';

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const start = () => createWindowToast(() => {});
type Toasts = ReturnType<typeof start>;
/** The words on top in each place, as they stand from the top: a problem, news, what can be undone. */
const tops = (toasts: Toasts) => [toasts.get().error, toasts.get().news, toasts.get().undo].flatMap(([top]) => (top ? [top.toast.lead] : []));
const up = (toasts: Toasts) => tops(toasts).at(-1) ?? null;

test('a button that closes its own toast closes no other', () => {
  const toasts = start();
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {} });
  toasts.show({ icon: 'warn', lead: 'Voice isn’t on' });
  const id = toasts.show({ icon: 'check', lead: 'Sent to Pi', action: { label: 'Open', onPress: () => toasts.dismiss() } }) as number;
  toasts.press(id);
  expect(tops(toasts)).toEqual(['Voice isn’t on', 'Archived']);
  toasts.dismiss();
  expect(tops(toasts)).toEqual(['Voice isn’t on', 'Archived']);
});

test('an Undo runs once however often it is pressed, and says it is on its way', async () => {
  const toasts = start();
  let runs = 0;
  let end = (_: unknown) => {};
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => (runs++, new Promise((resolve) => (end = resolve))) });
  toasts.undo();
  toasts.undo();
  expect([runs, toasts.get().undo[0]?.busy]).toEqual([1, true]);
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
      return toasts.show({ icon: 'warn', lead: 'The Inbox did not answer.' });
    },
  });
  toasts.undo();
  await settle();
  for (const at of [1, 2]) {
    expect([tries, tops(toasts), toasts.get().error[0]?.toast.action?.label]).toEqual([at, ['The Inbox did not answer.'], 'Try again']);
    jest.advanceTimersByTime(400);
    toasts.press(toasts.get().error[0]!.toast.id);
    await settle();
  }
  expect([tries, up(toasts)]).toEqual([3, null]);
});

test('two Undos that did not go each offer Try again, and `Z` presses neither', async () => {
  const toasts = start();
  const tried: string[] = [];
  const archive = (name: string) => toasts.show({ icon: 'archive', lead: 'Archived', name, onUndo: async () => {
    tried.push(name);
    await new Promise((answer) => setTimeout(answer, 3_000));
    return toasts.show({ icon: 'warn', lead: 'The Inbox did not answer.' });
  } });
  archive('a');
  archive('b');
  toasts.undo();
  toasts.undo();
  // The second one's problem comes when the first has been read.
  for (const _ of 'ba') {
    await settle();
    jest.advanceTimersByTime(3_000);
    await settle();
  }
  expect(toasts.get().error.map(({ toast }) => [toast.action?.label, toast.noKey])).toEqual([['Try again', true], ['Try again', true]]);
  toasts.undo();
  jest.advanceTimersByTime(400);
  toasts.press(toasts.get().error[1]!.toast.id);
  await settle();
  expect(tried).toEqual(['b', 'a', 'b']);
});

test('an Undo that waits for a computer that sleeps is not sent again', async () => {
  const toasts = start();
  let sent = 0;
  const held = new InboxHeldError({ id: 'out_1', state: 'queued' } as never, { name: 'Studio', state: 'asleep' } as never);
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: async () => (sent++, toasts.show(errorToast(held, ''))) });
  toasts.undo();
  await settle();
  const [waits] = toasts.get().news;
  expect(waits?.toast.icon).toBe('clock');
  toasts.press(waits!.toast.id);
  await settle();
  expect(sent).toBe(1);
});

test('a reaction made while a problem is up is undone by Z, and one Z cannot reach is not said to be', () => {
  const said: [string, boolean][] = [];
  const toasts = createWindowToast((toast) => void said.push([toast.lead, !!toast.onUndo]));
  let undone = '';
  toasts.show({ icon: 'warn', lead: 'The Inbox did not answer.' });
  toasts.show({ hidden: true, icon: 'thumb', lead: 'Looks good', onUndo: () => void (undone += 'g') });
  expect([up(toasts), toasts.canUndo()]).toEqual(['The Inbox did not answer.', true]);
  toasts.undo();
  expect([undone, up(toasts), toasts.canUndo()]).toEqual(['g', 'The Inbox did not answer.', false]);
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => void (undone += 'a') });
  toasts.show({ hidden: true, icon: 'thumb', lead: 'Heart', onUndo: () => void (undone += 'h') });
  toasts.undo();
  expect(undone).toBe('ga');
  expect(said.slice(1)).toEqual([['Looks good', true], ['Archived', true], ['Heart', false]]);
});

test('an Undo with the server’s end goes by it, held or under a problem, and a refusal that stands offers no Try again', async () => {
  const toasts = start();
  let undone = 0;
  const sent = () => toasts.show({ icon: 'thumb', lead: 'Looks good', until: Date.now() + 9_500, onUndo: () => void undone++ });
  sent();
  toasts.hold('pointer', true);
  jest.advanceTimersByTime(9_600);
  expect(up(toasts)).toBeNull();
  toasts.hold('pointer', false);
  sent();
  toasts.show({ icon: 'warn', lead: 'The Inbox did not answer.' });
  jest.advanceTimersByTime(9_600);
  expect([tops(toasts), undone]).toEqual([['The Inbox did not answer.'], 0]);
  toasts.clear();
  toasts.show({ icon: 'thumb', lead: 'Looks good', onUndo: async () => toasts.show(errorToast(new InboxApiError(409, 'ack_sent', 'This reaction was sent already; it can’t be taken back.'), '')) });
  toasts.undo();
  await settle();
  expect(up(toasts)).toBe('This reaction was sent already; it can’t be taken back.');
  expect(toasts.get().error[0]?.toast.action).toBeUndefined();
});

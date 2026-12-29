/** When a toast of the window comes and goes, and in which place (useWindowToast.ts), and that the live region says every one of two at once. How an Undo runs and ends: windowToastUndo.test.ts. */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { createLiveWords } from './liveWords';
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
/** Every toast of the place, the newest first. */
const all = (toasts: Toasts, place: 'error' | 'news' | 'undo') => toasts.get()[place].map(({ toast }) => toast.name ?? toast.lead);

test('it leaves by itself, never while held, and never the moment it is let go', () => {
  const toasts = start();
  let gone = 0;
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {}, onGone: () => void gone++ });
  jest.advanceTimersByTime(6_900);
  toasts.hold('pointer', true);
  toasts.hold('focus', true);
  jest.advanceTimersByTime(60_000);
  toasts.hold('pointer', false);
  jest.advanceTimersByTime(60_000);
  expect(up(toasts)).toBe('Archived');
  toasts.hold('focus', false);
  jest.advanceTimersByTime(1_400);
  expect([up(toasts), gone]).toEqual(['Archived', 0]);
  jest.advanceTimersByTime(200);
  expect([up(toasts), gone]).toEqual([null, 1]);
});

test('a problem stays until it is closed', () => {
  const toasts = start();
  toasts.show({ icon: 'warn', lead: 'The thread did not change.' });
  jest.advanceTimersByTime(600_000);
  expect(up(toasts)).toBe('The thread did not change.');
  toasts.close(toasts.get().error[0]!.toast.id);
  expect(up(toasts)).toBeNull();
});

test('an Undo, news and a problem each have their place, and none takes another away', () => {
  const toasts = start();
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {} });
  toasts.show({ icon: 'warn', lead: 'The Inbox did not answer.' });
  toasts.show({ icon: 'check', lead: 'Link copied' });
  expect(tops(toasts)).toEqual(['The Inbox did not answer.', 'Link copied', 'Archived']);
  // The person goes on: the Undo from before stays, and so does a problem that was up too short to be read.
  toasts.show({ icon: 'check', lead: 'Marked read', onUndo: () => {} });
  expect(tops(toasts)).toEqual(['The Inbox did not answer.', 'Link copied', 'Marked read']);
  expect(all(toasts, 'undo')).toEqual(['Marked read', 'Archived']);
});

test('news lies on the news before it, each for its own time, and the same news twice is one', () => {
  const toasts = start();
  const copy = (name: string) => toasts.show({ icon: 'check', lead: 'Link copied', name });
  copy('a');
  jest.advanceTimersByTime(3_000);
  copy('b');
  copy('b');
  expect(all(toasts, 'news')).toEqual(['b', 'a']);
  jest.advanceTimersByTime(4_100);
  expect(all(toasts, 'news')).toEqual(['b']);
});

test('time takes the oldest Undo, the person the newest', () => {
  const toasts = start();
  const undone: string[] = [];
  const archive = (name: string) => toasts.show({ icon: 'archive', lead: 'Archived', name, onUndo: () => void undone.push(name) });
  archive('a');
  jest.advanceTimersByTime(3_000);
  archive('b');
  archive('c');
  jest.advanceTimersByTime(4_100);
  expect(all(toasts, 'undo')).toEqual(['c', 'b']);
  toasts.undo();
  expect([undone, all(toasts, 'undo')]).toEqual([['c'], ['b']]);
  toasts.undo();
  expect([undone, toasts.canUndo()]).toEqual([['c', 'b'], false]);
  // One that comes up with its time nearly over can still be seen.
  archive('d');
  jest.advanceTimersByTime(6_900);
  archive('e');
  toasts.undo();
  jest.advanceTimersByTime(1_400);
  expect(all(toasts, 'undo')).toEqual(['d']);
  jest.advanceTimersByTime(200);
  expect(all(toasts, 'undo')).toEqual([]);
});

test('Z pressed again undoes the next, each once the one before has landed', async () => {
  const toasts = start();
  const said: string[] = [];
  const lands: (() => void)[] = [];
  for (const name of ['a', 'b', 'c']) toasts.show({ icon: 'archive', lead: 'Archived', name, onUndo: () => (said.push(name), new Promise<void>((resolve) => void lands.push(resolve))) });
  toasts.undo();
  toasts.undo();
  toasts.undo();
  await settle();
  jest.advanceTimersByTime(6_000);
  expect(said).toEqual(['c']);
  lands[0]!();
  await settle();
  expect(said).toEqual(['c', 'b']);
  // However long the presses were ago: each Undo has its own time to answer.
  jest.advanceTimersByTime(6_000);
  await settle();
  expect(said).toEqual(['c', 'b']);
  lands[1]!();
  await settle();
  expect(said).toEqual(['c', 'b', 'a']);
  lands[2]!();
  await settle();
  expect(up(toasts)).toBeNull();
});

test('an Undo that gets no answer can be closed, and does not keep the next one from running', async () => {
  const toasts = start();
  let undone = 0;
  toasts.show({ icon: 'check', lead: 'Marked read', onUndo: () => void undone++ });
  const stuck = toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => new Promise(() => {}) }) as number;
  toasts.undo();
  toasts.close(stuck);
  expect(up(toasts)).toBe('Marked read');
  jest.advanceTimersByTime(500);
  toasts.undo();
  await settle();
  expect(undone).toBe(0);
  jest.advanceTimersByTime(10_000);
  await settle();
  expect([undone, up(toasts)]).toEqual([1, null]);
});

test('the second click of a double click never undoes the toast that came up under it', () => {
  const toasts = start();
  const undone: string[] = [];
  const first = toasts.show({ icon: 'archive', lead: 'Archived', name: 'a', onUndo: () => void undone.push('a') }) as number;
  const second = toasts.show({ icon: 'archive', lead: 'Archived', name: 'b', onUndo: () => void undone.push('b') }) as number;
  toasts.undo(second);
  toasts.undo(first);
  toasts.close(first);
  expect([undone, all(toasts, 'undo')]).toEqual([['b'], ['a']]);
  jest.advanceTimersByTime(500);
  toasts.undo(first);
  expect(undone).toEqual(['b', 'a']);
});

test('nor when the Undo closes its own toast before it has landed', async () => {
  const toasts = start();
  const undone: string[] = [];
  const archive = (name: string) =>
    toasts.show({
      icon: 'archive',
      lead: 'Archived',
      name,
      about: name,
      onUndo: async () => {
        undone.push(name);
        await Promise.resolve();
        toasts.dismissWhere(({ about }) => about === name);
      },
    }) as number;
  const [first, second] = [archive('a'), archive('b')];
  toasts.undo(second);
  await settle();
  expect(all(toasts, 'undo')).toEqual(['a']);
  toasts.undo(first);
  await settle();
  expect(undone).toEqual(['b']);
});

test('any one of a stack can be undone, and a double click on it does not undo the older one that comes to its place', () => {
  const toasts = start();
  const undone: string[] = [];
  const [a, b, c] = ['a', 'b', 'c'].map((name) => toasts.show({ icon: 'archive', lead: 'Archived', name, onUndo: () => void undone.push(name) }) as number);
  toasts.undo(b);
  toasts.undo(a);
  expect(undone).toEqual(['b']);
  toasts.undo(c);
  jest.advanceTimersByTime(400);
  toasts.undo(a);
  expect(undone).toEqual(['b', 'c', 'a']);
});

test('a double click on × closes no problem that comes down from above; one swipe after the other closes each', () => {
  const toasts = start();
  const show = (icon: 'warn' | 'check', lead: string) => toasts.show({ icon, lead }) as number;
  const problem = show('warn', 'The Inbox did not answer.');
  toasts.close(show('check', 'Link copied'));
  toasts.close(problem);
  expect(tops(toasts)).toEqual(['The Inbox did not answer.']);
  const [a, b] = [show('check', 'a'), show('check', 'b')];
  toasts.close(b, true);
  toasts.close(a, true);
  toasts.close(problem, true);
  expect(tops(toasts)).toEqual([]);
});

test('news takes a press as an Undo under it runs out', () => {
  const toasts = start();
  let opened = 0;
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {} });
  const news = toasts.show({ icon: 'check', lead: 'Sent', action: { label: 'Open', onPress: () => void opened++ } }, 9_000) as number;
  jest.advanceTimersByTime(7_100);
  expect(tops(toasts)).toEqual(['Sent']);
  toasts.press(news);
  expect(opened).toBe(1);
});

test('a problem that was read goes with the next thing done; several wait for each other, and the same one is not told twice', () => {
  const toasts = start();
  const fail = (lead: string) => toasts.show({ icon: 'warn', lead });
  fail('The pin did not change.');
  fail('The Inbox did not answer.');
  fail('The Inbox did not answer.');
  expect(all(toasts, 'error')).toEqual(['The Inbox did not answer.', 'The pin did not change.']);
  jest.advanceTimersByTime(3_000);
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {} });
  // The covered one was not seen yet.
  expect(all(toasts, 'error')).toEqual(['The pin did not change.']);
  jest.advanceTimersByTime(3_000);
  toasts.show({ icon: 'check', lead: 'Link copied' });
  expect(all(toasts, 'error')).toEqual([]);
  // The next thing done may fail too. While a toast is held none goes.
  fail('The pin did not change.');
  jest.advanceTimersByTime(3_000);
  toasts.hold('pointer', true);
  toasts.show({ icon: 'check', lead: 'Marked read', onUndo: () => {} });
  expect(all(toasts, 'error')).toEqual(['The pin did not change.']);
  toasts.hold('pointer', false);
  fail('The Inbox did not answer.');
  expect(all(toasts, 'error')).toEqual(['The Inbox did not answer.']);
});

test('what gives its own button to take it back lies with the Undos, and is on its way until it ends', async () => {
  const toasts = start();
  let end = () => {};
  toasts.show({ icon: 'check', lead: 'Link copied' });
  const id = toasts.show({ icon: 'check', lead: 'Sent to Pi', action: { label: 'Take back', back: true, onPress: () => new Promise<void>((resolve) => (end = resolve)) } }) as number;
  expect(tops(toasts)).toEqual(['Link copied', 'Sent to Pi']);
  toasts.press(id);
  expect(toasts.get().undo[0]?.busy).toBe(true);
  end();
  await settle();
  expect(tops(toasts)).toEqual(['Link copied']);
});

test('`Z` presses the button that takes a toast back, in its turn, and never another button', () => {
  const toasts = start();
  const did: string[] = [];
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => void did.push('undo') });
  toasts.show({ icon: 'clock', lead: 'Sending to Studio…', action: { label: 'Cancel', back: true, onPress: () => (toasts.dismiss(), void did.push('cancel')) } });
  toasts.show({ icon: 'check', lead: 'Draft saved', action: { label: 'Reopen', onPress: () => void did.push('reopen') } });
  toasts.undo();
  toasts.undo();
  toasts.undo();
  expect(did).toEqual(['cancel', 'undo']);
  expect(tops(toasts)).toEqual(['Draft saved']);
});

test('`Z` leaves an Undo that is by its button only alone, and does not reach past it', () => {
  const toasts = start();
  const undone: string[] = [];
  toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => void undone.push('archive') });
  const id = toasts.show({ icon: 'check', lead: 'Closed 2', noKey: true, onUndo: () => void undone.push('close') }) as number;
  expect(toasts.canUndo()).toBe(false);
  toasts.undo();
  expect(undone).toEqual([]);
  toasts.undo(id);
  toasts.undo();
  expect(undone).toEqual(['close', 'archive']);
});

test('an Undo leaves when something newer is about the same thing', () => {
  const toasts = start();
  toasts.show({ icon: 'check', lead: 'Moved', name: 'a card', about: 'card a', onUndo: () => {} });
  toasts.show({ icon: 'check', lead: 'Moved', name: 'another card', about: 'card b', onUndo: () => {} });
  toasts.show({ icon: 'check', lead: 'Moved again', about: 'card a', onUndo: () => {} });
  expect(all(toasts, 'undo')).toEqual(['Moved again', 'another card']);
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

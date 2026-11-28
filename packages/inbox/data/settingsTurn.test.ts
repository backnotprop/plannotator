/**
 * settingsTurn.ts: a settings read overlapped by a settings save, or by a frame carrying a switch, is set aside and
 * read again; the read again waits for the saves on their way to answer. What regresses if this fails: a switch the
 * person just flipped goes back to where it was while the Inbox holds the new position (settingsReadKeepsFlip.test.tsx
 * shows it in the window). Here, the timing cases the window test does not reach.
 */
import { expect, test } from 'bun:test';
import { settingsHeard, settingsRead, settingsSave } from './settingsTurn';

function later<T>() {
  let settle!: (value: T) => void;
  let fail!: (cause: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  return { promise, settle, fail };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('a read nothing overlapped is taken with one request', async () => {
  let asks = 0;
  expect(await settingsRead(async () => ++asks)).toBe(1);
  expect(asks).toBe(1);
});

test('a read asked while a save is on its way is read again only once the save has answered', async () => {
  const save = later<string>();
  const saved = settingsSave('/api/inbox/settings', () => save.promise);
  const answers = [later<string>(), later<string>()];
  let asks = 0;
  const read = settingsRead(() => answers[asks++]!.promise);
  answers[0]!.settle('before the save');
  await tick();
  expect(asks).toBe(1);
  save.settle('saved');
  expect(await saved).toBe('saved');
  await tick();
  expect(asks).toBe(2);
  answers[1]!.settle('after the save');
  expect(await read).toBe('after the save');
});

test('a save that fails still lets the read waiting on it go on', async () => {
  const save = later<string>();
  const saved = settingsSave('/api/inbox/settings', () => save.promise);
  let asks = 0;
  const read = settingsRead(async () => `read ${++asks}`);
  await tick();
  save.fail(new Error('offline'));
  await expect(saved).rejects.toThrow('offline');
  expect(await read).toBe('read 2');
});

test('a save that throws before it is sent leaves no read waiting', async () => {
  expect(() =>
    settingsSave('/api/inbox/settings', () => {
      throw new Error('refused here');
    }),
  ).toThrow('refused here');
  let asks = 0;
  expect(await settingsRead(async () => ++asks)).toBe(1);
});

test('a frame heard while a read is out has the settings read again at once', async () => {
  const first = later<string>();
  let asks = 0;
  const read = settingsRead(() => (++asks === 1 ? first.promise : Promise.resolve('after the frame')));
  settingsHeard();
  first.settle('before the frame');
  expect(await read).toBe('after the frame');
  expect(asks).toBe(2);
});

test('a write to another route does not hold a settings read back', async () => {
  const other = later<string>();
  void settingsSave('/api/inbox/threads/t1/seen', () => other.promise);
  let asks = 0;
  expect(await settingsRead(async () => ++asks)).toBe(1);
  other.settle('seen');
});

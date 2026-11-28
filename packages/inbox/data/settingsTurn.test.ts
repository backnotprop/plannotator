/**
 * settingsTurn.ts: a settings read overlapped by a settings save, or by a frame carrying a switch, is set aside and
 * read again; the read again waits for the saves on their way to answer, but never for long, and never more than
 * MOST_READS times. What regresses if this fails: a switch the person just flipped goes back to where it was while the
 * Inbox holds the new position (settingsReadKeepsFlip.test.tsx shows it in the window), or a hung save holds every
 * settings read back, the restart catch-up with them. Here, the timing cases the window test does not reach. The wait
 * is shortened with `setSettingsWaitForTests`: no test waits for the real one.
 */
import { afterEach, expect, test } from 'bun:test';
import { dispatchInboxFrame } from '../eventFrames';
import { MOST_READS, setSettingsWaitForTests, settingsHeard, settingsHolds, settingsKept, settingsRead, settingsSave } from './settingsTurn';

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

/** Saves a test left on their way are answered after it, so none holds the next test's reads. */
const unanswered: (() => void)[] = [];
afterEach(() => {
  for (const settle of unanswered.splice(0)) settle();
  setSettingsWaitForTests(null);
});

/** A settings save that answers only when the test ends: a connection that died without a word. */
function hungSave(body: Record<string, unknown>) {
  const save = later<string>();
  unanswered.push(() => save.settle('late'));
  void settingsSave('/api/inbox/settings', () => save.promise, body);
}

interface Model {
  steps: { on: boolean };
  board: { on: boolean };
  sound?: { enabled: boolean };
}

test('a read nothing overlapped is taken with one request', async () => {
  let asks = 0;
  expect(await settingsRead(async () => ({ asks: ++asks }))).toEqual({ asks: 1 });
  expect(asks).toBe(1);
});

test('a read asked while a save is on its way is read again only once the save has answered', async () => {
  const save = later<string>();
  const saved = settingsSave('/api/inbox/settings', () => save.promise, { steps: { on: false } });
  const answers = [later<{ read: string }>(), later<{ read: string }>()];
  let asks = 0;
  const read = settingsRead(() => answers[asks++]!.promise);
  answers[0]!.settle({ read: 'before the save' });
  await tick();
  expect(asks).toBe(1);
  save.settle('saved');
  expect(await saved).toBe('saved');
  await tick();
  expect(asks).toBe(2);
  answers[1]!.settle({ read: 'after the save' });
  const answer = await read;
  expect(answer).toEqual({ read: 'after the save' });
  expect(settingsHolds(answer, 'steps')).toBe(false);
});

test('a save that fails still lets the read waiting on it go on', async () => {
  const save = later<string>();
  const saved = settingsSave('/api/inbox/settings', () => save.promise, { steps: { on: false } });
  let asks = 0;
  const read = settingsRead(async () => ({ read: ++asks }));
  await tick();
  save.fail(new Error('offline'));
  await expect(saved).rejects.toThrow('offline');
  expect(await read).toEqual({ read: 2 });
});

test('a save that throws before it is sent leaves no read waiting', async () => {
  expect(() =>
    settingsSave('/api/inbox/settings', () => {
      throw new Error('refused here');
    }),
  ).toThrow('refused here');
  let asks = 0;
  expect(await settingsRead(async () => ({ read: ++asks }))).toEqual({ read: 1 });
});

test('a frame heard while a read is out has the settings read again at once', async () => {
  const first = later<{ read: string }>();
  let asks = 0;
  const read = settingsRead(() => (++asks === 1 ? first.promise : Promise.resolve({ read: 'after the frame' })));
  settingsHeard(['steps']);
  first.settle({ read: 'before the frame' });
  expect(await read).toEqual({ read: 'after the frame' });
  expect(asks).toBe(2);
});

test('a write to another route does not hold a settings read back', async () => {
  const other = later<string>();
  void settingsSave('/api/inbox/threads/t1/seen', () => other.promise, { steps: { on: false } });
  let asks = 0;
  expect(await settingsRead(async () => ({ read: ++asks }))).toEqual({ read: 1 });
  other.settle('seen');
});

test('a save that never answers holds a read back only for the wait, and its switch keeps the person’s choice', async () => {
  setSettingsWaitForTests(40);
  // The person turned the Checklist off; the save's connection died. The Inbox still holds it on.
  hungSave({ steps: { on: false } });
  const current: Model = { steps: { on: false }, board: { on: false } };
  let asks = 0;
  const started = Date.now();
  const answer = await settingsRead(async (): Promise<Model> => {
    asks++;
    // Another computer turned the Board on: this read is the only way the window learns it.
    return { steps: { on: true }, board: { on: true } };
  });
  expect(Date.now() - started).toBeLessThan(1_000);
  // Read once: a read asked again behind a save still out would be as stale for its keys.
  expect(asks).toBe(1);
  expect(settingsHolds(answer, 'steps')).toBe(true);
  expect(settingsKept(current, answer)).toEqual({ steps: { on: false }, board: { on: true } });
});

test('a save sent while a read waits on a hung one is held too', async () => {
  setSettingsWaitForTests(40);
  hungSave({ steps: { on: false } });
  const read = settingsRead(async (): Promise<Model> => ({ steps: { on: true }, board: { on: false } }));
  await tick();
  // The person flips the Board while the read waits; that save hangs as well.
  hungSave({ board: { on: true } });
  const answer = await read;
  expect(settingsKept({ steps: { on: false }, board: { on: true } }, answer)).toEqual({ steps: { on: false }, board: { on: true } });
});

test('a save that never answers holds its switch only until the write limit; then a read takes the answer whole at once', async () => {
  setSettingsWaitForTests(30, 120);
  hungSave({ steps: { on: false } });
  const current: Model = { steps: { on: false }, board: { on: false } };
  let asks = 0;
  const theInbox = async (): Promise<Model> => {
    asks++;
    return { steps: { on: true }, board: { on: true } };
  };
  // Within the limit (the real one is WRITE_IDLE_MS, 20 s): the person's flip is kept.
  const within = await settingsRead(theInbox);
  expect(settingsKept(current, within)).toEqual({ steps: { on: false }, board: { on: true } });
  await new Promise((r) => setTimeout(r, 150));
  // Past it, a read waits for nothing (a wait longer than the test's own time limit) and takes the Inbox's answer whole.
  setSettingsWaitForTests(60_000);
  asks = 0;
  const started = Date.now();
  const past = await settingsRead(theInbox);
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(asks).toBe(1);
  expect(settingsHolds(past, 'steps')).toBe(false);
  expect(settingsKept(current, past)).toEqual({ steps: { on: true }, board: { on: true } });
});

test('a save answering after the write limit is answered as ever and frees no other save', async () => {
  setSettingsWaitForTests(30, 40);
  const late = later<string>();
  const saved = settingsSave('/api/inbox/settings', () => late.promise, { steps: { on: false } });
  await new Promise((r) => setTimeout(r, 60));
  setSettingsWaitForTests(30, 5_000);
  hungSave({ board: { on: true } });
  late.settle('saved late');
  expect(await saved).toBe('saved late');
  // The Board's save is still on its way: a read now still holds its switch, and only its.
  const answer = await settingsRead(async (): Promise<Model> => ({ steps: { on: true }, board: { on: false } }));
  expect(settingsHolds(answer, 'board')).toBe(true);
  expect(settingsHolds(answer, 'steps')).toBe(false);
});

test('a held switch whose save then fails: the read the failure asks takes the Inbox’s answer whole', async () => {
  setSettingsWaitForTests(30);
  const save = later<string>();
  const current: Model = { steps: { on: false }, board: { on: false } };
  const theInbox = async (): Promise<Model> => ({ steps: { on: true }, board: { on: false } });
  // As settingsSaver does: a save that fails reads the settings again from its catch.
  const reread = settingsSave('/api/inbox/settings', () => save.promise, { steps: { on: false } }).catch(() => settingsRead(theInbox));
  const held = await settingsRead(theInbox);
  expect(settingsKept(current, held)).toEqual(current);
  save.fail(new Error('offline'));
  const after = await reread;
  expect(settingsHolds(after, 'steps')).toBe(false);
  expect(settingsKept(current, after)).toEqual({ steps: { on: true }, board: { on: false } });
});

test('a save whose body names a setting differently holds every key the settings answer carries it under', async () => {
  setSettingsWaitForTests(20);
  for (const sent of [
    { body: { full_inbox: { on: true } }, keys: ['full_inbox', 'code_review'] },
    { body: { diff_options: { diff_style: 'split' } }, keys: ['diff_options', 'diff_style'] },
    { body: { update_check: { on: false } }, keys: ['updates'] },
  ]) {
    const save = later<string>();
    void settingsSave('/api/inbox/settings', () => save.promise, sent.body);
    const answer = await settingsRead(async () => ({ read: true }));
    save.settle('saved');
    await tick();
    expect({ body: Object.keys(sent.body), held: sent.keys.filter((key) => settingsHolds(answer, key)) }).toEqual({ body: Object.keys(sent.body), held: sent.keys });
  }
});

test('a frame during every read: the third answer is taken, with the frame’s switch as the window holds it', async () => {
  const current: Model = { steps: { on: true }, board: { on: false } };
  let asks = 0;
  const answer = await settingsRead(async (): Promise<Model> => {
    asks++;
    // A read's round trip: without a cap, the test times out instead of spinning.
    await tick();
    // Each read was answered before the frame that lands while it is out.
    const asRead = { steps: { on: false }, board: { on: asks === MOST_READS } };
    settingsHeard(['steps']);
    return asRead;
  });
  expect(asks).toBe(MOST_READS);
  expect(MOST_READS).toBeLessThanOrEqual(3);
  expect(settingsKept(current, answer)).toEqual({ steps: { on: true }, board: { on: true } });
});

test('a read set aside whose read again fails falls back to it, the overlapped switch held', async () => {
  let asks = 0;
  const answer = await settingsRead(async (): Promise<Model> => {
    if (++asks === 2) throw new Error('The Inbox is restarting.');
    settingsHeard(['steps']);
    return { steps: { on: false }, board: { on: true } };
  });
  expect(asks).toBe(2);
  expect(settingsKept({ steps: { on: true }, board: { on: false } }, answer)).toEqual({ steps: { on: true }, board: { on: true } });
});

test('a first read that fails still fails', async () => {
  await expect(settingsRead(async () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
});

test('the sound and tailscale frames, and the capabilities frame, have a read out read again', async () => {
  for (const frame of [
    { name: 'sound' as const, data: JSON.stringify({ sound: { enabled: true }, rev: 2 }), held: 'sound' },
    { name: 'tailscale' as const, data: JSON.stringify({ tailscale: { on: true } }), held: 'tailscale' },
    { name: 'capabilities' as const, data: JSON.stringify({ steps: { on: true } }), held: 'steps' },
  ]) {
    let asks = 0;
    const answer = await settingsRead(async () => {
      await tick();
      // The last read is overlapped too, so the answer taken says which key the frame held.
      if (++asks <= MOST_READS) dispatchInboxFrame({ name: frame.name, data: frame.data, id: null }, { onRecord: () => {}, onStatus: () => {} });
      return { read: asks };
    });
    expect({ frame: frame.name, asks }).toEqual({ frame: frame.name, asks: MOST_READS });
    expect({ frame: frame.name, held: settingsHolds(answer, frame.held) }).toEqual({ frame: frame.name, held: true });
  }
});

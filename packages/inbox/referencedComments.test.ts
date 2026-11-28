import { describe, expect, test } from 'bun:test';
import { referencedCommentQueue, type ReferencedCommentSteps } from './referencedComments';

/** Steps whose answers the test settles by hand. */
function steps(overrides: Partial<ReferencedCommentSteps> = {}) {
  const log: string[] = [];
  const failures: { cause: unknown; unsaved: object[] }[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let saves = 0;
  const base: ReferencedCommentSteps = {
    attach: async () => {
      log.push('attach');
      await gate;
      return 'att_1';
    },
    save: async (id, annotation) => {
      log.push(`save ${id} ${(annotation as { text: string }).text}`);
      return `rec_${++saves}`;
    },
    done: (id, first) => void log.push(`done ${id} ${first}`),
    failed: (cause, unsaved) => void failures.push({ cause, unsaved }),
  };
  return { log, failures, release, steps: { ...base, ...overrides } };
}

describe('comments on a file a message names, before it is attached', () => {
  test('a second comment made while the first attaches waits its turn: both are kept, in order, and the file is attached once', async () => {
    const t = steps();
    const queue = referencedCommentQueue(t.steps);
    const one = queue.add({ text: 'first' });
    const two = queue.add({ text: 'second' });
    t.release();
    expect(await Promise.all([one, two])).toEqual([true, true]);
    expect(t.log).toEqual(['attach', 'save att_1 first', 'save att_1 second', 'done att_1 rec_1']);
  });

  test("a failed save keeps the comment's words, and Try again keeps it without attaching again", async () => {
    let fail = true;
    const t = steps({
      attach: async () => 'att_1',
      save: async (_id, annotation) => {
        if (fail) throw new Error('session changed');
        return `rec_${(annotation as { text: string }).text}`;
      },
    });
    const queue = referencedCommentQueue(t.steps);
    expect(await queue.add({ text: 'Why 409?' })).toBe(false);
    expect(t.failures).toEqual([{ cause: new Error('session changed'), unsaved: [{ text: 'Why 409?' }] }]);
    fail = false;
    let attaches = 0;
    t.steps.attach = async () => `att_${++attaches}`;
    expect(await queue.retry()).toBe(true);
    expect(attaches).toBe(0);
  });

  test('a failed attach keeps every comment, and nothing is saved', async () => {
    const saved: string[] = [];
    const t = steps({
      attach: async () => {
        throw new Error('gone');
      },
      save: async (_id, annotation) => {
        saved.push((annotation as { text: string }).text);
        return 'rec';
      },
    });
    const queue = referencedCommentQueue(t.steps);
    expect(await queue.add({ text: 'a' })).toBe(false);
    expect(t.failures.at(-1)!.unsaved).toEqual([{ text: 'a' }]);
    expect(saved).toEqual([]);
  });

  test('a comment made while the attachment opens (done) is kept too, and the attachment opens again with it', async () => {
    const saved: string[] = [];
    let opened: () => void = () => {};
    const opening = new Promise<void>((resolve) => (opened = resolve));
    let dones = 0;
    const t = steps({
      attach: async () => 'att_1',
      save: async (_id, annotation) => {
        saved.push((annotation as { text: string }).text);
        return `rec_${saved.length}`;
      },
      done: async (id, first) => {
        t.log.push(`done ${id} ${first}`);
        if (++dones === 1) await opening;
      },
    });
    const queue = referencedCommentQueue(t.steps);
    const one = queue.add({ text: 'one' });
    while (dones === 0) await Promise.resolve();
    const two = queue.add({ text: 'two' });
    opened();
    expect(await Promise.all([one, two])).toEqual([true, true]);
    expect(saved).toEqual(['one', 'two']);
    expect(t.log).toEqual(['done att_1 rec_1', 'done att_1 rec_1']);
  });

  test('a comment already kept still reads as kept when a later one fails, so its composer does not keep it twice', async () => {
    const t = steps({
      attach: async () => 'att_1',
      save: async (_id, annotation) => {
        if ((annotation as { text: string }).text === 'bad') throw new Error('session changed');
        return 'rec_1';
      },
    });
    const queue = referencedCommentQueue(t.steps);
    const one = queue.add({ text: 'good' });
    const two = queue.add({ text: 'bad' });
    expect(await Promise.all([one, two])).toEqual([true, false]);
    expect(t.failures.at(-1)!.unsaved).toEqual([{ text: 'bad' }]);
  });

  // A save held for the thread's linked computer (202) is on its way, not failed: sent again, it would land twice.
  const HELD = new Error('held');
  test('a held save: nothing more goes while it waits (a comment made meanwhile waits too); once it landed it is never sent again and the rest go on', async () => {
    let holds = true;
    const t = steps({
      save: async (id, annotation) => {
        t.log.push(`save ${id} ${(annotation as { text: string }).text}`);
        if (holds) {
          holds = false;
          throw HELD;
        }
        return 'rec_9';
      },
      held: (cause) => cause === HELD,
    });
    const queue = referencedCommentQueue(t.steps);
    const one = queue.add({ text: 'first' });
    t.release();
    await one;
    expect(t.log).toEqual(['attach', 'save att_1 first']);
    await queue.add({ text: 'second' });
    expect(await queue.retry()).toBe(false);
    expect(t.log).toEqual(['attach', 'save att_1 first']);
    expect(await queue.landed({ attachment: null, annotation: 'rec_1' })).toBe(true);
    expect(t.log).toEqual(['attach', 'save att_1 first', 'save att_1 second', 'done att_1 rec_1']);
  });

  test('a held save refused there: Try again sends it again', async () => {
    let holds = true;
    const t = steps({
      save: async (id, annotation) => {
        t.log.push(`save ${id} ${(annotation as { text: string }).text}`);
        if (holds) {
          holds = false;
          throw HELD;
        }
        return 'rec_2';
      },
      held: (cause) => cause === HELD,
    });
    const queue = referencedCommentQueue(t.steps);
    const one = queue.add({ text: 'first' });
    t.release();
    await one;
    queue.resume();
    expect(await queue.retry()).toBe(true);
    expect(t.log).toEqual(['attach', 'save att_1 first', 'save att_1 first', 'done att_1 rec_2']);
  });

  test('a held attach: once it landed, its attachment is used, never attached again', async () => {
    let holds = true;
    const t = steps({
      attach: async () => {
        t.log.push('attach');
        if (holds) {
          holds = false;
          throw HELD;
        }
        return 'att_2';
      },
      held: (cause) => cause === HELD,
    });
    const queue = referencedCommentQueue(t.steps);
    await queue.add({ text: 'first' });
    expect(await queue.landed({ attachment: 'att_7', annotation: null })).toBe(true);
    expect(t.log).toEqual(['attach', 'save att_7 first', 'done att_7 rec_1']);
  });
});

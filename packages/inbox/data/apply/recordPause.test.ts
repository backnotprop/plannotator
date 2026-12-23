import { expect, jest, test } from 'bun:test';
import { createRecordPause } from './recordPause';

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('records close together share one read; a look takes the read waiting, or the next one, at once', async () => {
  let reads = 0;
  const pause = createRecordPause(async () => ++reads, 40);
  pause.ask(false);
  pause.ask(false);
  await tick(60);
  expect(reads).toBe(1);

  pause.ask(false);
  expect(await pause.afterLook(200)).toBe(2);
  await tick(60);
  expect(reads).toBe(2);

  const look = pause.afterLook(200);
  await tick(5);
  pause.ask(false);
  expect(await look).toBe(3);
  await tick(60);
  expect(reads).toBe(3);
  pause.stop();
});

test('no record within the wait: the look hears none and reads the list itself', async () => {
  let reads = 0;
  const pause = createRecordPause(async () => ++reads, 40);
  expect(await pause.afterLook(30)).toBeUndefined();
  expect(reads).toBe(0);
  pause.stop();
});

test('steady arrivals show progress during the burst and include its last record', async () => {
  jest.useFakeTimers();
  let latest = 0;
  const seen: number[] = [];
  const pause = createRecordPause(async () => seen.push(latest), 80);
  try {
    for (let i = 1; i <= 50; i++) {
      latest = i;
      pause.ask(false);
      jest.advanceTimersByTime(20);
      await Promise.resolve();
    }
    expect(seen[0]).toBe(4);
    expect(seen.at(-1)).toBe(48);
    jest.advanceTimersByTime(100);
    expect(seen.at(-1)).toBe(50);
    expect(seen).toHaveLength(13);
  } finally {
    pause.stop();
    jest.useRealTimers();
  }
});

test('a slow read collects one follow-up, even on failure, and stop cancels it', async () => {
  jest.useFakeTimers();
  const reads: ((value: number) => void)[] = [];
  const pause = createRecordPause(() => new Promise<number>((resolve, reject) => {
    reads.push(value => value ? resolve(value) : reject(new Error('offline')));
  }), 80);
  const record = () => { pause.ask(false); jest.advanceTimersByTime(80); };
  try {
    record();
    record();
    record();
    expect(reads).toHaveLength(1);
    reads[0]!(0);
    await Promise.resolve();
    expect(reads).toHaveLength(2);
    record();
    pause.stop();
    reads[1]!(2);
    await Promise.resolve();
    expect(reads).toHaveLength(2);
  } finally {
    pause.stop();
    jest.useRealTimers();
  }
});

test('a look and a forced save each get a fresh read even while earlier reads are out', async () => {
  jest.useFakeTimers();
  const reads: ((value: number) => void)[] = [];
  const pause = createRecordPause(() => new Promise<number>(resolve => reads.push(resolve)), 80);
  try {
    pause.ask(false);
    jest.advanceTimersByTime(80);
    pause.ask(false);
    jest.advanceTimersByTime(80);
    const look = pause.afterLook(250);
    expect(reads).toHaveLength(2);
    pause.ask(true);
    expect(reads).toHaveLength(3);
    pause.ask(false);
    jest.advanceTimersByTime(80);
    reads[1]!(2);
    expect(await look).toBe(2);
    reads[0]!(1);
    await Promise.resolve();
    expect(reads).toHaveLength(3);
    reads[2]!(3);
    await Promise.resolve();
    expect(reads).toHaveLength(4);
    reads[3]!(4);
    jest.advanceTimersByTime(500);
    expect(reads).toHaveLength(4);
  } finally {
    pause.stop();
    jest.useRealTimers();
  }
});

for (const [list, delay] of [['local', 80], ['linked', 60]] as const) {
  test(`${list} arrivals keep reaching the list during a ten-second stall`, async () => {
    jest.useFakeTimers();
    const held = Promise.withResolvers<void>();
    let latest = 0;
    const seen: number[] = [];
    const pause = createRecordPause(async () => {
      if (!latest) return held.promise;
      seen.push(latest);
    }, delay);
    try {
      pause.ask(false);
      jest.advanceTimersByTime(delay);
      for (let i = 1; i <= 500; i++) {
        latest = i;
        pause.ask(false);
        jest.advanceTimersByTime(20);
        await Promise.resolve();
        if (i === 50) expect(seen).toEqual([50]);
      }
      expect(seen.at(-1)).toBeGreaterThanOrEqual(497);
      const count = seen.length;
      held.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(1000);
      expect(seen.at(-1)).toBe(500);
      expect(seen.length).toBeLessThanOrEqual(count + 1);
    } finally {
      pause.stop();
      jest.useRealTimers();
    }
  });
}

const LONE = { quietMs: 500, gatherMs: 16 };

test('a record that comes alone is read at once, with the ones of the same write', async () => {
  jest.useFakeTimers();
  let latest = 0;
  const seen: number[] = [];
  const pause = createRecordPause(async () => seen.push(latest), 80, LONE);
  try {
    for (const i of [1, 2, 3]) {
      latest = i;
      pause.ask(false);
    }
    jest.advanceTimersByTime(16);
    expect(seen).toEqual([3]);
    await Promise.resolve();
    jest.advanceTimersByTime(1000);
    expect(seen).toHaveLength(1);
  } finally {
    pause.stop();
    jest.useRealTimers();
  }
});

for (const every of [20, 150]) {
  test(`records ${every} ms apart cost one more read than the pause alone, and the last is read`, async () => {
    jest.useFakeTimers();
    const count = async (lone?: typeof LONE) => {
      let latest = 0;
      const seen: number[] = [];
      const pause = createRecordPause(async () => seen.push(latest), 80, lone);
      jest.advanceTimersByTime(1000);
      for (let i = 1; i <= 60; i++) {
        latest = i;
        pause.ask(false);
        jest.advanceTimersByTime(every);
        await Promise.resolve();
      }
      jest.advanceTimersByTime(1000);
      pause.stop();
      expect(seen.at(-1)).toBe(60);
      return seen.length;
    };
    try {
      expect(await count(LONE)).toBeLessThanOrEqual((await count()) + 1);
    } finally {
      jest.useRealTimers();
    }
  });
}

test('a record alone while a read is stalled starts no second one until its head start is over, and is read then', async () => {
  jest.useFakeTimers();
  let reads = 0;
  const pause = createRecordPause(() => new Promise<void>(() => void reads++), 80, LONE);
  try {
    pause.ask(false);
    jest.advanceTimersByTime(16);
    jest.advanceTimersByTime(600);
    pause.ask(false);
    jest.advanceTimersByTime(80);
    expect(reads).toBe(1);
    jest.advanceTimersByTime(400);
    expect(reads).toBe(2);
  } finally {
    pause.stop();
    jest.useRealTimers();
  }
});

test("a look on its way: its record waits for it, and one read answers both", async () => {
  jest.useFakeTimers();
  let reads = 0;
  let looking = true;
  const pause = createRecordPause(async () => ++reads, 80, { ...LONE, held: () => looking });
  try {
    pause.ask(false);
    jest.advanceTimersByTime(40);
    expect(reads).toBe(0);
    const look = pause.afterLook(250);
    looking = false;
    expect(await look).toBe(1);
    jest.advanceTimersByTime(1000);
    expect(reads).toBe(1);
  } finally {
    pause.stop();
    jest.useRealTimers();
  }
});

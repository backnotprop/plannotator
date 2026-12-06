/**
 * The window's first list read, tried again while it fails (firstListRead.ts).
 * Before it, one failed first read left the page without its live stream until
 * a reload. Failures to catch: giving up after a failed read; reading again
 * after the page left or after the Inbox refused the page; reading once more
 * when another read already brought the list; a refusal read as a failure
 * worth retrying, or a dropped connection read as a refusal; a read with no
 * answer on a slow link shown as a failure before the reads have failed for
 * LIST_QUIET_FAIL_MS, or a refusal kept quiet; the quiet time counted from the
 * latest failure instead of the first, or not started again after a read landed.
 */
import { expect, test } from 'bun:test';
import { FIRST_LIST_RETRY_MS, listFailureShows, listReadFailures, listReadRefused, readFirstList } from './firstListRead';
import { LIST_QUIET_FAIL_MS } from './listRead';

function world(answers: (string | null)[]) {
  const waits: number[] = [];
  const state = { reads: 0, cancelled: false, refused: false, landed: null as string | null, late: 0 };
  const deps = {
    read: async () => answers[state.reads++] ?? null,
    landed: () => state.landed,
    refused: () => state.refused,
    cancelled: () => state.cancelled,
    wait: async (ms: number) => {
      waits.push(ms);
    },
    onLateLanding: () => {
      state.late += 1;
    },
  };
  return { waits, state, deps };
}

test('a first read that lands is read once, with no wait', async () => {
  const { waits, state, deps } = world(['list']);
  expect(await readFirstList(deps)).toBe('list');
  expect(state.reads).toBe(1);
  expect(waits).toEqual([]);
  expect(state.late).toBe(0);
});

test('a first read that fails is read again until it lands, on the waits, the last one repeating', async () => {
  const fails = FIRST_LIST_RETRY_MS.length + 2;
  const { waits, state, deps } = world([...Array<null>(fails).fill(null), 'list']);
  expect(await readFirstList(deps)).toBe('list');
  expect(state.reads).toBe(fails + 1);
  const last = FIRST_LIST_RETRY_MS[FIRST_LIST_RETRY_MS.length - 1]!;
  expect(waits).toEqual([...FIRST_LIST_RETRY_MS, last, last]);
  // What failed with the first read (the settings) is read again, once.
  expect(state.late).toBe(1);
});

test('the page left while it waited: nothing more is read', async () => {
  const { state, deps } = world([null, 'list']);
  const first = readFirstList({
    ...deps,
    wait: async () => {
      state.cancelled = true;
    },
  });
  expect(await first).toBeNull();
  expect(state.reads).toBe(1);
});

test('the Inbox refused the page: not read again', async () => {
  const { waits, state, deps } = world([null, 'list']);
  state.refused = true;
  expect(await readFirstList(deps)).toBeNull();
  expect(state.reads).toBe(1);
  expect(waits).toEqual([]);
});

test('another read brought the list meanwhile: it is taken, and the list is not read again', async () => {
  const { state, deps } = world([null, 'second read']);
  const first = readFirstList({
    ...deps,
    wait: async () => {
      state.landed = 'the look\'s read';
    },
  });
  expect(await first).toBe('the look\'s read');
  expect(state.reads).toBe(1);
});

test('only the Inbox\'s own refusal stops the retries', () => {
  expect(listReadRefused({ status: 403 })).toBe(true);
  expect(listReadRefused({ status: 404 })).toBe(true);
  // A dropped connection, a server error, "too many", and a timeout are tried again.
  expect(listReadRefused(new TypeError('Failed to fetch'))).toBe(false);
  expect(listReadRefused({ status: 500 })).toBe(false);
  expect(listReadRefused({ status: 503 })).toBe(false);
  expect(listReadRefused({ status: 429 })).toBe(false);
  expect(listReadRefused({ status: 408 })).toBe(false);
  expect(listReadRefused(null)).toBe(false);
});

test('a failed list read shows at once only when refused; otherwise once the reads have failed for LIST_QUIET_FAIL_MS', () => {
  const since = 1_000_000;
  const dropped = new TypeError('Failed to fetch');
  // A slow link: no answer, or a server error, stays quiet while the reads go on.
  expect(listFailureShows(dropped, since, since)).toBe(false);
  expect(listFailureShows({ status: 503 }, since, since + LIST_QUIET_FAIL_MS - 1)).toBe(false);
  // Failing that long: shown.
  expect(listFailureShows(dropped, since, since + LIST_QUIET_FAIL_MS)).toBe(true);
  // The Inbox refused the page: shown at once, no retry changes it.
  expect(listFailureShows({ status: 403 }, since, since)).toBe(true);
});

test('the quiet time counts from the first failure in a row, and starts again once a read lands', () => {
  const failures = listReadFailures();
  const dropped = new TypeError('Failed to fetch');
  expect(failures.landed()).toBe(false);
  expect(failures.failed(dropped, 0)).toBe(false);
  expect(failures.cause()).toBe(dropped);
  expect(failures.failed(dropped, LIST_QUIET_FAIL_MS - 1)).toBe(false);
  // Still failing LIST_QUIET_FAIL_MS after the first one: shown, though the latest failed only now.
  expect(failures.failed(dropped, LIST_QUIET_FAIL_MS)).toBe(true);
  // A read landed: the cause clears, the landing says one failed before it, and the clock starts again.
  expect(failures.landed()).toBe(true);
  expect(failures.cause()).toBe(null);
  expect(failures.failed(dropped, 2 * LIST_QUIET_FAIL_MS)).toBe(false);
  expect(failures.failed({ status: 403 }, 2 * LIST_QUIET_FAIL_MS + 1)).toBe(true);
});

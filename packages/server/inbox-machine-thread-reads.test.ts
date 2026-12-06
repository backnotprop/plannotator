/**
 * A linked machine's thread read through the forward (inbox-machine-thread-reads.ts), without an Inbox: which routes
 * it covers; that a read of a machine marked away is answered at once and dials the link again (a computer that just
 * woke must not wait out the link's backoff, as it did not when the read went to the network); and the silence limit
 * on its body, on a clock the test moves, so a loaded runner cannot change what it sees.
 *
 * What regresses: a stall mid-body holding a thread read for good; the window's own slow reading counted as that
 * machine's silence; a long thread that is still arriving cut off; an away answer that leaves the link asleep.
 * Two Inboxes, one away behind a link that swallows packets: inbox-machine-thread-reads-away.test.ts (CI runs it).
 */
import { describe, expect, test } from "bun:test";
import { answersAwayAtOnce, isMachineThreadRead, silenceLimited, type SilenceTimers } from "./inbox-machine-thread-reads";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Lets pending reads and pulls run: a turn of the event loop, never a wait that a timing margin hangs on. */
const settle = () => new Promise<void>((done) => setImmediate(done));

/** A clock the test moves: `advance` fires the timers that fall due. */
function testClock() {
  let now = 0;
  let next = 0;
  const due = new Map<number, { at: number; fire: () => void }>();
  const timers: SilenceTimers = {
    set: (fire, ms) => {
      const id = ++next;
      due.set(id, { at: now + ms, fire });
      return id;
    },
    clear: (timer) => void due.delete(timer as number),
  };
  return {
    timers,
    pending: () => due.size,
    async advance(ms: number) {
      await settle();
      now += ms;
      for (const [id, timer] of [...due]) {
        if (timer.at > now) continue;
        due.delete(id);
        timer.fire();
      }
      await settle();
    },
  };
}

/** A far answer whose body the test feeds by hand. */
function farAnswer() {
  let feed!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      feed = controller;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }),
    send: (text: string) => feed.enqueue(encoder.encode(text)),
    end: () => feed.close(),
    cancelled: () => cancelled,
  };
}

describe("the routes a thread read covers", () => {
  test("a thread; not the list, the archived list or a thread's other reads", () => {
    expect(isMachineThreadRead("threads/msg_01K")).toBe(true);
    expect(isMachineThreadRead("threads/archived")).toBe(false);
    expect(isMachineThreadRead("threads/msg_01K/steps")).toBe(false);
    expect(isMachineThreadRead("threads/msg_01K/draft")).toBe(false);
    expect(isMachineThreadRead("threads")).toBe(false);
  });
});

describe("a read of a machine marked away", () => {
  const LINKED_READS = [/^threads\/[^/]+\/steps$/];
  const peer = (state: string) => {
    const link = { state, pokes: 0, poke: () => void (link.pokes += 1) };
    return link;
  };

  test("a thread read is answered at once and dials the link again now, as a write to it does", () => {
    const away = peer("offline");
    expect(answersAwayAtOnce(away, "GET", "threads/msg_01K", LINKED_READS)).toBe(true);
    expect(away.pokes).toBe(1);
    expect(answersAwayAtOnce(away, "GET", "threads/msg_01K/steps", LINKED_READS)).toBe(true);
    expect(away.pokes).toBe(2);
  });

  test("goes to that machine (no early answer, no poke) while it is online or connecting, or for another route or a write", () => {
    for (const state of ["online", "connecting", "needs_update"]) {
      const link = peer(state);
      expect(answersAwayAtOnce(link, "GET", "threads/msg_01K", LINKED_READS)).toBe(false);
      expect(link.pokes).toBe(0);
    }
    const away = peer("offline");
    expect(answersAwayAtOnce(away, "GET", "threads/archived", LINKED_READS)).toBe(false);
    expect(answersAwayAtOnce(away, "GET", "attachments/att_1/view", LINKED_READS)).toBe(false);
    expect(answersAwayAtOnce(away, "POST", "threads/msg_01K", LINKED_READS)).toBe(false);
    expect(away.pokes).toBe(0);
  });
});

describe("the silence limit on a thread read's body", () => {
  test("bytes that keep arriving are never cut, though the whole read is far longer than the limit", async () => {
    const clock = testClock();
    const far = farAnswer();
    let aborted = false;
    const text = silenceLimited(far.response, 500, () => (aborted = true), clock.timers).text();
    for (let i = 1; i <= 8; i++) {
      await clock.advance(400);
      far.send(`chunk ${i};`);
    }
    await clock.advance(400);
    far.end();
    expect(await text).toBe(Array.from({ length: 8 }, (_, i) => `chunk ${i + 1};`).join(""));
    expect(aborted).toBe(false);
  });

  test("silence past the limit gives the read up: the body fails, the far body is cancelled and the far request aborted", async () => {
    const clock = testClock();
    const far = farAnswer();
    let aborted = false;
    const read = silenceLimited(far.response, 500, () => (aborted = true), clock.timers)
      .text()
      .then(
        () => "read",
        () => "failed",
      );
    far.send("chunk 1;");
    await clock.advance(400);
    expect(aborted).toBe(false);
    await clock.advance(100);
    expect(await read).toBe("failed");
    expect(aborted).toBe(true);
    expect(far.cancelled()).toBe(true);
  });

  test("a reader slower than the limit (the window on its own slow link) never counts as that machine's silence", async () => {
    const clock = testClock();
    const far = farAnswer();
    let aborted = false;
    far.send("chunk 1;");
    far.send("chunk 2;");
    far.send("chunk 3;");
    far.end();
    const reader = silenceLimited(far.response, 500, () => (aborted = true), clock.timers).body!.getReader();
    const got: string[] = [];
    for (;;) {
      // Long past the limit between this side's reads: nothing is waited for from that machine, so nothing is due.
      await clock.advance(5_000);
      expect(clock.pending()).toBe(0);
      const { done, value } = await reader.read();
      if (done) break;
      got.push(decoder.decode(value));
    }
    expect(got).toEqual(["chunk 1;", "chunk 2;", "chunk 3;"]);
    expect(aborted).toBe(false);
  });

  test("the reader giving up cancels the far body and leaves no timer", async () => {
    const clock = testClock();
    const far = farAnswer();
    let aborted = false;
    const reader = silenceLimited(far.response, 500, () => (aborted = true), clock.timers).body!.getReader();
    const first = reader.read();
    await settle();
    await reader.cancel("moved on");
    await first;
    await clock.advance(1_000);
    expect(far.cancelled()).toBe(true);
    expect(aborted).toBe(false);
  });

  test("an answer with no body is passed as it is", () => {
    const empty = new Response(null, { status: 204 });
    expect(silenceLimited(empty, 100, () => {})).toBe(empty);
  });
});

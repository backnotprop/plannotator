/**
 * A linked machine's thread read through the forward (inbox-machine-thread-reads.ts), without an Inbox, on a clock the
 * test moves so a loaded runner cannot change what it sees: which routes it covers; that a thread read of a machine
 * marked away still goes there (one that just woke opens at once) with a short wait inside the window's own, and pokes
 * the link; that online it keeps the forward's 15 s; that a linked-reads read of one away is answered at once and pokes;
 * and the silence limit on its body.
 *
 * What regresses: a thread read of a machine marked away waiting past the window's waits, or never reaching one that
 * just woke; an away answer that leaves the link asleep; a stall mid-body holding a thread read for good; the window's
 * own slow reading counted as that machine's silence; a long thread that is still arriving cut off.
 * Two Inboxes, one away behind a link that swallows packets: inbox-machine-thread-reads-away.test.ts (CI runs it).
 */
import { describe, expect, test } from "bun:test";
import { THREAD_READ_TIMEOUT_MS } from "../inbox/app/constants";
import { SEND_READ_MS } from "../inbox/apiWrite";
import { answersAwayAtOnce, forwardThreadRead, isMachineThreadRead, MACHINE_AWAY_READ_WAIT_MS, MACHINE_AWAY_THREAD_WAIT_MS, MACHINE_LEFT_GRACE_MS, silenceLimited, type SilenceTimers, untilAway } from "./inbox-machine-thread-reads";
import { PEER_LINK_TIMINGS } from "./inbox-peer-link";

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

describe("a linked-reads read of a machine marked away", () => {
  const LINKED_READS = [/^threads\/[^/]+\/steps$/];
  const peer = (state: string) => {
    const link = { state, pokes: 0, poke: () => void (link.pokes += 1) };
    return link;
  };

  test("is answered at once and dials the link again now, as a write to it does", () => {
    const away = peer("offline");
    expect(answersAwayAtOnce(away, "GET", "threads/msg_01K/steps", LINKED_READS)).toBe(true);
    expect(away.pokes).toBe(1);
  });

  test("goes to that machine (no early answer, no poke) while it is online or connecting, for a thread read, another route or a write", () => {
    for (const state of ["online", "connecting", "needs_update"]) {
      const link = peer(state);
      expect(answersAwayAtOnce(link, "GET", "threads/msg_01K/steps", LINKED_READS)).toBe(false);
      expect(link.pokes).toBe(0);
    }
    const away = peer("offline");
    // A thread read goes to that machine even while it is marked away (forwardThreadRead), so one that just woke opens.
    expect(answersAwayAtOnce(away, "GET", "threads/msg_01K", LINKED_READS)).toBe(false);
    expect(answersAwayAtOnce(away, "GET", "attachments/att_1/view", LINKED_READS)).toBe(false);
    expect(answersAwayAtOnce(away, "POST", "threads/msg_01K/steps", LINKED_READS)).toBe(false);
    expect(away.pokes).toBe(0);
  });
});

describe("a forwarded thread read", () => {
  /**
   * A link whose request waits on the test's clock as PeerLink.request waits on the real one: `timeoutMs`, else the
   * forward's limit, for the answer to start, then it throws. `answer` is that machine answering.
   */
  function testPeer(state: string, clock: ReturnType<typeof testClock>) {
    const link = {
      state,
      pokes: 0,
      waits: [] as number[],
      answer: (_response: Response) => {},
      poke: () => void (link.pokes += 1),
      request: (_route: string, _search: string, init: { timeoutMs?: number; signal?: AbortSignal }) =>
        new Promise<Response>((resolve, reject) => {
          const wait = init.timeoutMs ?? PEER_LINK_TIMINGS.requestMs;
          link.waits.push(wait);
          const timer = clock.timers.set(() => reject(new Error("no answer")), wait);
          init.signal?.addEventListener("abort", () => {
            clock.timers.clear(timer);
            reject(new Error("aborted"));
          });
          link.answer = (response) => {
            clock.timers.clear(timer);
            resolve(response);
          };
        }),
    };
    return link;
  }
  const read = (peer: ReturnType<typeof testPeer>, clock: ReturnType<typeof testClock>) =>
    forwardThreadRead(peer, "threads/msg_01K", "", {}, new AbortController().signal, clock.timers).then((answer) => (answer ? answer.text() : "machine_offline"));

  test("marked away, a machine that just woke and answers within the short wait: its answer passes through, and the link is poked once", async () => {
    const clock = testClock();
    const peer = testPeer("offline", clock);
    const got = read(peer, clock);
    await clock.advance(MACHINE_AWAY_THREAD_WAIT_MS - 1_000);
    peer.answer(new Response('{"thread":"here"}'));
    expect(await got).toBe('{"thread":"here"}');
    expect(peer.waits).toEqual([PEER_LINK_TIMINGS.requestMs]);
    expect(peer.pokes).toBe(1);
  });

  test("marked away, then back online at 3 s (the poke's redial), answering at 9 s: its answer passes through, as before", async () => {
    const clock = testClock();
    const peer = testPeer("offline", clock);
    const got = read(peer, clock);
    await clock.advance(3_000);
    peer.state = "online";
    await clock.advance(6_000);
    peer.answer(new Response('{"thread":"here"}'));
    expect(await got).toBe('{"thread":"here"}');
  });

  test("marked away, then back online at 3 s and never answering: given up at the forward's 15 s, not before", async () => {
    const clock = testClock();
    const peer = testPeer("offline", clock);
    let settled = false;
    const got = read(peer, clock).finally(() => (settled = true));
    await clock.advance(3_000);
    peer.state = "online";
    await clock.advance(PEER_LINK_TIMINGS.requestMs - 3_000 - 1);
    expect(settled).toBe(false);
    await clock.advance(1);
    expect(await got).toBe("machine_offline");
  });

  test("marked away and still away at the short wait: machine_offline then, not before, and the link poked once", async () => {
    const clock = testClock();
    const peer = testPeer("offline", clock);
    let settled = false;
    const got = read(peer, clock).finally(() => (settled = true));
    await clock.advance(MACHINE_AWAY_THREAD_WAIT_MS - 1);
    expect(settled).toBe(false);
    await clock.advance(1);
    expect(await got).toBe("machine_offline");
    expect(peer.pokes).toBe(1);
  });

  test("the short wait is within the window's waits (the pane's first read, a Send's fresh read), so they get the asleep answer", () => {
    expect(MACHINE_AWAY_THREAD_WAIT_MS).toBeLessThan(THREAD_READ_TIMEOUT_MS);
    expect(MACHINE_AWAY_THREAD_WAIT_MS).toBeLessThan(SEND_READ_MS);
  });

  test("online: the forward's 15 s for the answer to start, as before, and no poke", async () => {
    const clock = testClock();
    const peer = testPeer("online", clock);
    let settled = false;
    const got = read(peer, clock).finally(() => (settled = true));
    await clock.advance(MACHINE_AWAY_THREAD_WAIT_MS + 5_000);
    expect(settled).toBe(false);
    await clock.advance(PEER_LINK_TIMINGS.requestMs - MACHINE_AWAY_THREAD_WAIT_MS - 5_000);
    expect(await got).toBe("machine_offline");
    expect(peer.waits).toEqual([PEER_LINK_TIMINGS.requestMs]);
    expect(peer.pokes).toBe(0);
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

describe("how long a forwarded read holds one of the window's connections", () => {
  function line(state: string) {
    const told = new Set<() => void>();
    return {
      state,
      pokes: 0,
      poke() {
        this.pokes += 1;
      },
      whenAway: (listener: () => void) => (told.add(listener), () => void told.delete(listener)),
      leaves() {
        this.state = "offline";
        for (const listener of [...told]) listener();
      },
      waiting: () => told.size,
    };
  }
  const open = (link: ReturnType<typeof line>, clock: ReturnType<typeof testClock>, route = "threads/msg_01K/sessions") => untilAway(link, route, new AbortController().signal, clock.timers);

  test("open as the machine is marked away: it ends, a thread read too; not when the line is straight back", async () => {
    for (const route of ["threads/msg_01K", "attachments/att_1/view"]) {
      const clock = testClock();
      const link = line("online");
      const read = open(link, clock, route);
      link.leaves();
      await clock.advance(MACHINE_LEFT_GRACE_MS);
      expect(read.signal.aborted).toBe(true);
    }
    const clock = testClock();
    const link = line("online");
    const read = open(link, clock);
    link.leaves();
    link.state = "connecting";
    await clock.advance(MACHINE_LEFT_GRACE_MS * 5);
    expect(read.signal.aborted).toBe(false);
  });

  test("sent to a machine marked away: the line is dialed again, and one that just woke answers; one still away ends it soon", async () => {
    const clock = testClock();
    const woke = line("offline");
    const answered = open(woke, clock);
    expect(woke.pokes).toBe(1);
    woke.state = "online";
    await clock.advance(MACHINE_AWAY_READ_WAIT_MS * 3);
    expect(answered.signal.aborted).toBe(false);
    const away = open(line("offline"), clock);
    await clock.advance(MACHINE_AWAY_READ_WAIT_MS - 1);
    expect(away.signal.aborted).toBe(false);
    await clock.advance(1);
    expect(away.signal.aborted).toBe(true);
  });

  test("a thread read keeps its own longer wait, so a machine that just woke opens at once; an answer that began is never cut", async () => {
    const clock = testClock();
    const thread = open(line("offline"), clock, "threads/msg_01K");
    await clock.advance(MACHINE_AWAY_THREAD_WAIT_MS);
    expect(thread.signal.aborted).toBe(false);
    const link = line("online");
    const film = open(link, clock, "attachments/att_1/video");
    film.started();
    expect(link.waiting()).toBe(0);
    link.leaves();
    await clock.advance(MACHINE_LEFT_GRACE_MS * 5);
    expect(film.signal.aborted).toBe(false);
  });
});

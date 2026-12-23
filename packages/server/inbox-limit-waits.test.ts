import { expect, test } from "bun:test";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { limitEndOf } from "./inbox-launch-claude-boat";
import { claudeLimitClock } from "./inbox-limit-clock";
import { createLimitWaits } from "./inbox-limit-waits";

const START = Date.parse("2026-12-01T12:00:00Z");

/** One Claude Code thread whose turn was refused, on this computer or on boat, and a computer whose own login has room. */
function world(boat: boolean) {
  let now = START;
  const root = { id: "msg_1", thread_id: "msg_1", author: { kind: "person" }, to: { host: "claude-code", session: "s" }, delivery: { session: "s", at: new Date(START - 1_000).toISOString() }, launch: { id: "l", agent: "claude-code", ...(boat ? { boat: true } : {}) } } as unknown as InboxMessage;
  let sent = 0;
  let reads = 0;
  const store = {
    message: () => root,
    threadMessageIds: () => ["msg_1"],
    settleLaunch: (_: string, { limit_pause, resumed }: { limit_pause: never; resumed?: never }) => void ((root.launch!.limit_pause = limit_pause ?? undefined), resumed && (root.launch!.limit_resumed = resumed)),
    sendAgain: () => void (sent++, (root.delivery = undefined)),
  } as unknown as InboxStore;
  const limits = createLimitWaits({
    store,
    now: () => now,
    read: async () => (reads++, { at: now, windows: [{ used: 3, end: null, window: "five_hour" }] }),
    changed: () => {},
    wake: () => {},
    blocked: () => false,
  });
  return {
    root, limits,
    refuse: (key: string, resets_at: string | null) => limits.pause(root, "s", { key, text: "You've hit your session limit", at: now, limit: true, item: "msg_1", resets_at }),
    deliverAgain: () => void ((root.delivery = { session: "s", at: new Date(now).toISOString() }), limits.sweep([root], [root])),
    async at(ms: number) {
      now = START + ms;
      for (let i = 0; i < 3; i++) (limits.sweep([root], [root]), await Promise.resolve(), await Promise.resolve());
      return { sent, reads };
    },
    pass: (ms: number) => void (now += ms),
  };
}

test("room on this computer's login says nothing of the one on boat: an agent there waits for its own time", async () => {
  const here = world(false);
  here.refuse("a", null);
  expect((await here.at(60_000)).sent).toBe(1);
  const there = world(true);
  there.refuse("a", new Date(START + 3_600_000).toISOString());
  expect(await there.at(60_000)).toEqual({ sent: 0, reads: 0 });
  expect((await there.at(3_640_000)).sent).toBe(1);
});

test("Try again pressed twice before the login on boat has room: it still goes on by itself at the reset", async () => {
  const w = world(true);
  const back = new Date(START + 3_600_000).toISOString();
  for (const key of ["a", "b", "c"]) {
    w.refuse(key, back);
    expect(w.root.launch!.limit_pause!.phase).toBe("waiting");
    if (key === "c") break;
    w.limits.retry(w.root);
    w.pass(1_000);
    w.deliverAgain();
    w.pass(1_000);
  }
  expect((await w.at(3_640_000)).sent).toBe(3);
});

test("a time with no zone is another machine's clock: none is read from it", () => {
  expect(claudeLimitClock("You've hit your session limit · resets 3pm", START, true)).toBeNull();
  expect(claudeLimitClock("You've hit your session limit · resets 3pm (America/New_York)", START, true)).toBe("2026-12-01T20:00:00.000Z");
});

test("refused just after the time it was to have room again: that time, never the next day's", () => {
  const words = "You've hit your session limit · resets 12pm (UTC)";
  const today = "2026-12-01T12:00:00.000Z";
  expect(limitEndOf(START, words, START + 5_000)).toBe(today);
  expect(limitEndOf(null, words, START + 5_000)).toBe(today);
  // The stream gave a time that is over: its words are not read for another.
  expect(limitEndOf(START - 3_600_000, words, START + 5_000)).toBeNull();
});

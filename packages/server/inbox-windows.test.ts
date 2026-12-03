/**
 * Which window `plannotator inbox --open <thread>` moves (inbox-windows.ts `showTarget`), with threads in their own
 * tabs (packages/inbox/threadTab.ts).
 *
 * What regresses: an open moving a tab that shows another thread alone, an open of a thread with its own tab
 * moving the Inbox tab instead, a page (Plans) going to an own tab, a tab that went back to the full Inbox not
 * counting as an Inbox tab again, and another device's window (over the tailnet) being moved from here.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createInboxWindows, pickShowWindow, type InboxWindows } from "./inbox-windows";

let windows: InboxWindows | null = null;
afterEach(() => {
  windows?.stop();
  windows = null;
});

function world() {
  let clock = 1_000;
  const w = createInboxWindows({ now: () => clock });
  windows = w;
  const open = (id: string, threadTab: string | null = null, via: "local" | "tailnet" = "local") => {
    w.connect(id, { permission: "granted", origin: "http://localhost:4321", via });
    w.report(id, { permission: "granted", origin: "http://localhost:4321", via, threadTab });
  };
  const use = (id: string, threadTab: string | null = null) => {
    clock += 1_000;
    w.report(id, { permission: "granted", origin: "http://localhost:4321", via: "local", used: true, threadTab });
  };
  return { w, open, use };
}

describe("--open picks a window", () => {
  test("never another thread's own tab, even the one used last: the Inbox tab", () => {
    const { w, open, use } = world();
    open("inbox-tab-1");
    open("own-tab-a1", "msg_a");
    use("inbox-tab-1");
    use("own-tab-a1", "msg_a");
    expect(w.showTarget("msg_b")).toBe("inbox-tab-1");
    expect(w.showTarget(null)).toBe("inbox-tab-1");
  });

  test("the thread's own tab when one is open, before the Inbox tab used last", () => {
    const { w, open, use } = world();
    open("own-tab-b1", "msg_b");
    open("inbox-tab-1");
    use("inbox-tab-1");
    expect(w.showTarget("msg_b")).toBe("own-tab-b1");
  });

  test("only own tabs of other threads: nothing moves, and the caller opens a window", () => {
    const { w, open } = world();
    open("own-tab-a1", "msg_a");
    expect(w.showTarget("msg_b")).toBeNull();
  });

  test("a tab that went back to the full Inbox is an Inbox tab again", () => {
    const { w, open, use } = world();
    open("own-tab-a1", "msg_a");
    expect(w.showTarget("msg_b")).toBeNull();
    use("own-tab-a1", null);
    expect(w.showTarget("msg_b")).toBe("own-tab-a1");
  });

  test("another device's window is never moved from here", () => {
    const { w, open } = world();
    open("phone-1", null, "tailnet");
    expect(w.showTarget("msg_b")).toBeNull();
  });
});

describe("pickShowWindow", () => {
  test("a tie goes to the window listed later (opened later), as lastUsed", () => {
    const at0 = { usedAt: 0, threadTab: null };
    expect(pickShowWindow([["w1", at0], ["w2", at0]], "msg_a")).toBe("w2");
    expect(pickShowWindow([["w1", { usedAt: 0, threadTab: "msg_a" }], ["w2", { usedAt: 0, threadTab: "msg_a" }], ["w3", { usedAt: 9, threadTab: null }]], "msg_a")).toBe("w2");
  });
});

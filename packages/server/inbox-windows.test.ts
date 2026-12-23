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
  test("the thread's own tab, when it is the window used last", () => {
    const { w, open, use } = world();
    open("inbox-tab-1");
    open("own-tab-b1", "msg_b");
    use("inbox-tab-1");
    use("own-tab-b1", "msg_b");
    expect(w.showTarget("msg_b")).toBe("own-tab-b1");
  });

  test("B's own tab in the background while the person is in the Inbox tab: B shows in the Inbox tab, in front", () => {
    const { w, open, use } = world();
    open("own-tab-b1", "msg_b");
    open("inbox-tab-1");
    use("own-tab-b1", "msg_b");
    use("inbox-tab-1");
    expect(w.showTarget("msg_b")).toBe("inbox-tab-1");
  });

  test("the window used last is another thread's own tab: nothing moves, not even the Inbox tab behind it, so the caller opens a tab", () => {
    const { w, open, use } = world();
    open("inbox-tab-1");
    open("own-tab-a1", "msg_a");
    open("own-tab-b1", "msg_b");
    use("inbox-tab-1");
    use("own-tab-b1", "msg_b");
    use("own-tab-a1", "msg_a");
    expect(w.showTarget("msg_b")).toBeNull();
    // A page (Plans) is never shown in an own tab either.
    expect(w.showTarget(null)).toBeNull();
    use("inbox-tab-1");
    expect(w.showTarget(null)).toBe("inbox-tab-1");
  });

  test("a new tab that has not reported yet is not picked: it may be another thread's own tab", () => {
    const { w, open } = world();
    // Neither has had focus: a tie, which goes to the one opened later.
    open("inbox-tab-1");
    // Its stream connected; its first report (which says it is msg_a's own tab) has not landed yet.
    w.connect("own-tab-a1", { permission: "default", origin: "http://localhost:4321", via: "local" });
    expect(w.showTarget("msg_b")).toBe("inbox-tab-1");
    expect(w.showTarget("msg_a")).toBe("inbox-tab-1");
    // Once it says, it is the later of the two, and msg_a's own tab.
    w.report("own-tab-a1", { permission: "default", origin: "http://localhost:4321", via: "local", threadTab: "msg_a" });
    expect(w.showTarget("msg_a")).toBe("own-tab-a1");
    expect(w.showTarget("msg_b")).toBeNull();
    // Nothing reported at all: nothing to pick, and the caller opens a tab.
    w.stop();
    const { w: fresh } = world();
    fresh.connect("inbox-tab-2", { permission: "default", origin: "http://localhost:4321", via: "local" });
    expect(fresh.showTarget("msg_b")).toBeNull();
  });

  test("the window that reported `used` last; a tie goes to the one opened later; a focused follower tab counts; a closed one does not", () => {
    const { w, open, use } = world();
    expect(w.showTarget("msg_b")).toBeNull();
    open("w-window-a01");
    open("w-window-b01");
    expect(w.showTarget("msg_b")).toBe("w-window-b01");
    use("w-window-a01");
    expect(w.showTarget("msg_b")).toBe("w-window-a01");
    // A report without focus changes nothing.
    w.report("w-window-b01", { permission: "default", origin: null, via: "local", used: false });
    expect(w.showTarget("msg_b")).toBe("w-window-a01");
    w.report("w-follow-c01", { permission: "default", origin: null, via: "local", servedBy: "w-window-a01", used: true });
    expect(w.showTarget("msg_b")).toBe("w-follow-c01");
    w.leave("w-follow-c01");
    expect(w.showTarget("msg_b")).toBe("w-window-a01");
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

  test("another device's window is never moved from here, even used later", () => {
    const { w, open, use } = world();
    open("phone-1", null, "tailnet");
    expect(w.showTarget("msg_b")).toBeNull();
    open("inbox-tab-1");
    use("inbox-tab-1");
    w.report("phone-1", { permission: "granted", origin: "http://localhost:4321", via: "tailnet", used: true });
    expect(w.showTarget("msg_b")).toBe("inbox-tab-1");
  });
});

describe("pickShowWindow", () => {
  test("a tie goes to the window listed later (opened later)", () => {
    const at0 = { usedAt: 0, threadTab: null };
    expect(pickShowWindow([["w1", at0], ["w2", at0]], "msg_a")).toBe("w2");
    expect(pickShowWindow([["w1", { usedAt: 9, threadTab: null }], ["w2", { usedAt: 9, threadTab: "msg_a" }]], "msg_a")).toBe("w2");
    expect(pickShowWindow([["w1", { usedAt: 9, threadTab: "msg_a" }], ["w2", { usedAt: 9, threadTab: null }]], "msg_a")).toBe("w2");
  });
});

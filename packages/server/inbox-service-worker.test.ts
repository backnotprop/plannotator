/**
 * The Inbox's service worker (`/sw.js`), run against a `self` of our own: what a tapped notice does, and that it
 * handles nothing else (no fetch, no cache: #4431). What regresses: a tap that opens the list instead of its thread,
 * a tap with no window open that opens nothing, or a fetch handler creeping in.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_SERVICE_WORKER, inboxServiceWorkerResponse } from "./inbox-service-worker";

const ORIGIN = "https://inbox.example";

interface FakeWindow {
  frameType: "top-level" | "nested" | "auxiliary" | "none";
  focus: () => Promise<FakeWindow | null>;
  postMessage: (message: unknown) => void;
}

/** The worker's script run with its own `self`: the listeners it adds, and what it asked of `clients`. */
function worker(windows: FakeWindow[] = []) {
  const listeners: Record<string, (event: any) => void> = {};
  const clientCalls: unknown[] = [];
  const shown: { title: string; options: any }[] = [];
  const badges: number[] = [];
  const self = {
    location: { origin: ORIGIN },
    registration: { showNotification: async (title: string, options: unknown) => void shown.push({ title, options }) },
    navigator: { setAppBadge: async (count: number) => void badges.push(count), clearAppBadge: async () => void badges.push(0) },
    skipWaiting: () => {},
    clients: {
      claim: async () => {},
      matchAll: async (options: unknown) => {
        clientCalls.push({ matchAll: options });
        return windows;
      },
      openWindow: async (url: string) => {
        clientCalls.push({ openWindow: url });
        return null;
      },
    },
    addEventListener: (type: string, fn: (event: any) => void) => void (listeners[type] = fn),
  };
  new Function("self", INBOX_SERVICE_WORKER)(self);
  /** A tap on a notice carrying `data`: whether the notice was closed, once the worker is done. */
  const tap = async (data: unknown) => {
    let closed = false;
    let done: Promise<unknown> = Promise.resolve();
    listeners.notificationclick!({ notification: { data, close: () => void (closed = true) }, waitUntil: (p: Promise<unknown>) => void (done = p) });
    await done;
    return closed;
  };
  /** A push whose text is `data` (null: none could be read). */
  const push = async (data: unknown) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.push!({ data: data === null ? null : { json: () => data }, waitUntil: (p: Promise<unknown>) => void (done = p) });
    await done;
  };
  return { listeners, clientCalls, tap, push, shown, badges };
}

/** A running Inbox window: what it was told, in order. */
function runningWindow(focusReturns: "self" | "null" = "self", frameType: FakeWindow["frameType"] = "top-level") {
  const log: unknown[] = [];
  const win: FakeWindow = {
    frameType,
    focus: async () => {
      log.push("focus");
      return focusReturns === "self" ? win : null;
    },
    postMessage: (message) => void log.push(message),
  };
  return { win, log };
}

describe("the Inbox service worker", () => {
  test("handles notifications only: no fetch handler, so every request goes to the network", () => {
    expect(Object.keys(worker().listeners).sort()).toEqual(["activate", "install", "notificationclick", "push"]);
  });

  test("a push always shows a notice (Safari takes the permission back otherwise), with its thread and the icon's count", async () => {
    const w = worker();
    await w.push({ title: "2 waiting on you", body: "Open it", tag: "plannotator-inbox-decisions", thread: "msg_1", badge: 3 });
    await w.push(null);
    expect(w.shown.map((n) => [n.title, n.options.tag, n.options.data])).toEqual([
      ["2 waiting on you", "plannotator-inbox-decisions", { thread: "msg_1" }],
      ["Plannotator Inbox", "plannotator-inbox", { thread: null }],
    ]);
    expect(w.badges).toEqual([3]);
  });

  test("a tapped notice with a window open: the window comes forward and opens the thread", async () => {
    const { win, log } = runningWindow();
    const w = worker([win]);
    expect(await w.tap({ thread: "msg_abc123" })).toBe(true);
    expect(log).toEqual(["focus", { type: "open-thread", thread: "msg_abc123" }]);
    expect(w.clientCalls).toEqual([{ matchAll: { type: "window", includeUncontrolled: true } }]);
  });

  test("a tapped burst notice opens the list, told to the window even when focus returns nothing", async () => {
    const { win, log } = runningWindow("null");
    await worker([win]).tap({ thread: null });
    expect(log).toEqual(["focus", { type: "open-thread", thread: null }]);
  });

  test("a tapped test notice (no thread named) only brings the window forward", async () => {
    const { win, log } = runningWindow();
    await worker([win]).tap(undefined);
    expect(log).toEqual(["focus"]);
  });

  test("a tapped notice with no window open opens the app at the thread", async () => {
    const w = worker();
    await w.tap({ thread: "msg_abc123" });
    expect(w.clientCalls.at(-1)).toEqual({ openWindow: "https://inbox.example/#thread=msg_abc123" });
  });

  test("a same-origin iframe listed first is passed over: the top-level window comes forward", async () => {
    const frame = runningWindow("self", "nested");
    const top = runningWindow();
    await worker([frame.win, top.win]).tap({ thread: "msg_abc123" });
    expect(frame.log).toEqual([]);
    expect(top.log).toEqual(["focus", { type: "open-thread", thread: "msg_abc123" }]);
  });

  test("only iframes open: the app opens in a new window at the thread", async () => {
    const frame = runningWindow("self", "nested");
    const w = worker([frame.win]);
    await w.tap({ thread: "msg_abc123" });
    expect(frame.log).toEqual([]);
    expect(w.clientCalls.at(-1)).toEqual({ openWindow: "https://inbox.example/#thread=msg_abc123" });
  });

  test("a tapped notice with no thread and no window opens the app at the list", async () => {
    const w = worker();
    await w.tap({ thread: null });
    expect(w.clientCalls.at(-1)).toEqual({ openWindow: "https://inbox.example/" });
  });

  test("GET /sw.js: a script the browser checks again on every load", () => {
    const res = inboxServiceWorkerResponse();
    expect(res.headers.get("Content-Type")).toContain("text/javascript");
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
  });
});

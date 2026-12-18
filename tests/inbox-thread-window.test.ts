import { expect, test } from "bun:test";
import type { ThreadModel } from "../packages/core/inbox-wire-models";
import { firstThreadWindow } from "../packages/server/inbox-thread-window";
import { createThreadReader } from "../packages/inbox/threadUpdates";
import { applyRecord } from "../packages/inbox/data/apply/record";

function caughtUp(total = 1000): ThreadModel {
  return {
    serverSession: "here", cursor: total, row: { unread: false },
    thread: {
      thread_id: "m0",
      messages: Array.from({ length: total }, (_, i) => ({
        id: "m" + i, thread_id: "m0", seq: i + 1, reply_to: i ? "m0" : null,
        author: { kind: "agent", session: "writer", host: "codex" },
        body: "Report " + i + " " + "x".repeat(2300), created_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
        ...(i === 0 ? { person_seen_seq: total } : {}),
      })),
    },
  } as ThreadModel;
}

test("a caught-up chat keeps its true root, newest 24 and the full gap count", () => {
  const read = caughtUp();
  const part = firstThreadWindow(read)!;
  expect(part.message_window).toMatchObject({ start: 976, total: 1000 });
  expect(part.messages[0]).toBe(read.thread.messages[0]!);
  expect(part.messages.slice(1)).toEqual(read.thread.messages.slice(-24));
  expect(JSON.stringify(part).length).toBeLessThan(JSON.stringify(read.thread).length / 20);
  expect(firstThreadWindow(caughtUp(25))).toBeNull();
});

test("keep a complete read when the gap would hide context or change what is new", () => {
  for (const change of [
    { questions: [{ state: "picked" }] }, { questions: [{ state: "open" }] },
    { launch: { session: "resumed" } }, { coordinator_note: { kind: "switch" } },
    { body: ":::secret\nEXAMPLE_KEY\n:::" }, { scheduled_run: {} }, { handoff: {} },
  ]) {
    const read = caughtUp(80);
    Object.assign(read.thread.messages[7]!, change);
    expect(firstThreadWindow(read), JSON.stringify(change)).toBeNull();
  }
  const read = caughtUp(80);
  // A card just inside the kept suffix shortens its first hidden run.
  const inside = caughtUp(80);
  inside.thread.messages[64]!.body = ":::secret\nEXAMPLE_KEY\n:::";
  expect(firstThreadWindow(inside)).toBeNull();
  const last = read.thread.messages.at(-1)!;
  last.reply_to = "m3";
  expect(firstThreadWindow(read)).toBeNull();
  last.reply_to = "m0";
  read.thread.messages[0]!.person_seen_seq = 79;
  expect(firstThreadWindow(read)).toBeNull();
  read.thread.messages[0]!.person_seen_seq = 80;
  read.row!.unsent = { picks: 0, comments: 1, reply_at: null };
  expect(firstThreadWindow(read)).toBeNull();
});

test("a coordinator's first card never loses the message it follows", () => {
  const read = caughtUp(80);
  const at = (i: number) => read.thread.messages[i]!.created_at;
  expect(firstThreadWindow(read, null, at(0))).not.toBeNull();
  expect(firstThreadWindow(read, null, at(79))).not.toBeNull();
  expect(firstThreadWindow(read, null, at(3))).toBeNull();
  expect(firstThreadWindow(read, null, at(55))).toBeNull();
});

test("an update to an omitted message cannot appear at the end as a new arrival", () => {
  const read = caughtUp(80);
  const held = { ...read, thread: firstThreadWindow(read)! };
  const message = read.thread.messages[5]!;
  expect(applyRecord(held, { kind: "message", seq: 82, id: message.id, message, first: false }).kind).toBe("reread");
});

test("the first linked read learns its owner, then history uses a full read and only that read seeds patches", async () => {
  const full = caughtUp(80);
  const read = createThreadReader();
  const cold = "/threads/m0?machines=1";
  const path = "/m/owner/threads/m0";
  const urls: string[] = [];
  const get = async (url: string) => {
    urls.push(url);
    if (url.includes("newest=")) return { ...full, thread: firstThreadWindow(full)!, message_stamp: "partial" };
    return { ...full, message_stamp: "all" };
  };
  const first = await read(cold, get, () => path, { newest: 24 });
  expect(first.thread.message_window?.total).toBe(80);
  expect((await read(path, get)).thread.messages).toHaveLength(80);
  await read(path, get, () => path, { newest: 24 });
  expect(urls).toEqual([cold + "&newest=24", path, path + "?known_messages=all"]);
});

test("a background read keeps the same gap, even if delivery changed, or supplies complete history", () => {
  const read = caughtUp(80);
  const gap = firstThreadWindow(read)!.message_window!.gap!;
  expect(gap).toBeTruthy();
  const latest = read.thread.messages.at(-1)!;
  latest.body = "Updated status";
  const refreshed = firstThreadWindow(read, gap)!;
  expect(refreshed.messages.at(-1)?.body).toBe("Updated status");
  expect(refreshed.message_window?.gap).toBe(gap);

  // Same size and same edge IDs, but a different message in the middle.
  read.thread.messages[12]!.id = "replacement";
  expect(firstThreadWindow(read, gap)).toBeNull();
  expect(firstThreadWindow(caughtUp(81), gap)).toBeNull();
  expect(firstThreadWindow({ ...caughtUp(80), serverSession: "restarted" }, gap)).toBeNull();
  expect(firstThreadWindow(caughtUp(80), "")).toBeNull();
  const action = caughtUp(80);
  action.thread.messages[11]!.body = ":::secret\nEXAMPLE_KEY\n:::";
  expect(firstThreadWindow(action, gap)).toBeNull();
});

test("a refresh asks for the previous gap only, never a new window or a partial patch base", async () => {
  const full = caughtUp(80);
  const part = firstThreadWindow(full)!;
  const read = createThreadReader();
  const path = "/m/owner/threads/m0";
  const urls: string[] = [];
  const get = async (url: string) => {
    urls.push(url);
    return url.includes("known_gap") ? { ...full, thread: part } : full;
  };
  const refreshed = await read(path, get, undefined, { refresh: part.message_window! });
  expect(refreshed.thread.messages).toHaveLength(25);
  const history = await read(path, get);
  expect(history.thread.messages).toHaveLength(80);
  await read(path, get, undefined, { refresh: { start: 56, total: 80 } });
  expect(urls).toEqual([path + "?known_gap=" + part.message_window!.gap, path, path]);
});

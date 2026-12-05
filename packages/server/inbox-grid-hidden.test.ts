/**
 * Grid's Hide kept with the threads (inbox-grid-hidden.ts) and carried on a list row for Grid (inbox-grid-row.ts),
 * against a scratch folder. What regresses if these fail: a hide or an Unhide held in an outbox lands over a later
 * choice, a hide is lost on restart, a broken file is written over, or a row does not carry the hide (so it shows on
 * another device) or a read that did not ask for Grid gets it.
 */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";
import { createInboxGridHidden, gridHiddenAnswer, gridHiddenOf, INBOX_GRID_HIDDEN_FILE } from "./inbox-grid-hidden";
import { gridRowDecorator, gridRowStripped } from "./inbox-grid-row";

const scratch = () => mkdtempSync(join(tmpdir(), "inbox-grid-hidden-"));

test("the later choice wins, so a held Hide or Unhide never lands over a newer one; kept across a restart", () => {
  const dir = scratch();
  const store = createInboxGridHidden(dir);
  expect(store.set("msg_a", true, 500)).toEqual({ hidden: true, changed: true });
  // An Unhide made before the Hide, held in an outbox: it stays hidden.
  expect(store.set("msg_a", false, 300)).toEqual({ hidden: true, changed: false });
  expect(store.set("msg_a", false, 900)).toEqual({ hidden: false, changed: true });
  expect(store.set("msg_a", true, 1_000)).toEqual({ hidden: true, changed: true });
  expect(createInboxGridHidden(dir).hidden("msg_a")).toBe(true);
  expect(createInboxGridHidden(dir).hidden("msg_b")).toBe(false);
});

test("a time ahead of this machine's clock is now; a bad body is refused", () => {
  expect(gridHiddenOf({ thread: "msg_a", hidden: true, at: 9_000 }, 4_000)).toEqual({ thread: "msg_a", hidden: true, at: 4_000 });
  expect(() => gridHiddenOf({ thread: "../x", hidden: true, at: 1 }, 1)).toThrow();
  expect(() => gridHiddenOf({ thread: "msg_a", hidden: "yes", at: 1 }, 1)).toThrow();
  expect(() => gridHiddenOf({ thread: "msg_a", hidden: true }, 1)).toThrow();
});

test("the route: 404 for a thread this Inbox does not hold, 422 for a bad body, the kept choice, and the event only on a change", () => {
  const store = createInboxGridHidden(scratch());
  let events = 0;
  const deps = { store, holds: (thread: string) => thread === "msg_a", changed: () => events++, now: 10_000 };
  expect(gridHiddenAnswer({ thread: "msg_gone", hidden: true, at: 1_000 }, deps)).toEqual({ status: 404, body: { error: "No such thread.", code: "thread_not_found" } });
  expect(events).toBe(0);
  let refused: unknown = null;
  try {
    gridHiddenAnswer({ thread: "msg_a", hidden: "yes", at: 1_000 }, deps);
  } catch (error) {
    refused = error;
  }
  expect(refused).toBeInstanceOf(InboxError);
  // The server answers a `validation_error` with 422 (inbox.ts ERROR_STATUS).
  expect((refused as InboxError).code).toBe("validation_error");
  // A hide: kept and told to the windows once; the same again changes nothing and tells nobody.
  expect(gridHiddenAnswer({ thread: "msg_a", hidden: true, at: 2_000 }, deps)).toEqual({ status: 200, body: { thread: "msg_a", hidden: true } });
  expect(events).toBe(1);
  gridHiddenAnswer({ thread: "msg_a", hidden: true, at: 1_500 }, deps);
  expect(events).toBe(1);
  // An Unhide from a clock that runs behind (earlier than the hide): the hide stays, and the answer says so.
  expect(gridHiddenAnswer({ thread: "msg_a", hidden: false, at: 1_800 }, deps)).toEqual({ status: 200, body: { thread: "msg_a", hidden: true } });
  expect(events).toBe(1);
});

test("nothing is written until a hide comes; a file that cannot be read is moved aside, never written over", () => {
  const dir = scratch();
  const store = createInboxGridHidden(dir);
  expect(store.hidden("msg_a")).toBe(false);
  expect(existsSync(join(inboxDir(dir), INBOX_GRID_HIDDEN_FILE))).toBe(false);
  const broken = scratch();
  mkdirSync(inboxDir(broken), { recursive: true });
  writeFileSync(join(inboxDir(broken), INBOX_GRID_HIDDEN_FILE), "{ not json");
  createInboxGridHidden(broken).set("msg_a", true, 10);
  expect(readdirSync(inboxDir(broken)).some((name) => name.startsWith(`${INBOX_GRID_HIDDEN_FILE}.unreadable-`))).toBe(true);
  expect(createInboxGridHidden(broken).hidden("msg_a")).toBe(true);
});

test("a thread this Inbox no longer holds is forgotten at the next write", () => {
  const dir = scratch();
  const held = new Set(["msg_a", "msg_b"]);
  const store = createInboxGridHidden(dir, (thread) => held.has(thread));
  store.set("msg_a", true, 10);
  held.delete("msg_a");
  store.set("msg_b", true, 20);
  expect(createInboxGridHidden(dir).hidden("msg_a")).toBe(false);
  expect(createInboxGridHidden(dir).hidden("msg_b")).toBe(true);
});

test("a row carries the hide for Grid's read, and a read that did not ask gets the row without it", () => {
  const row = { thread_id: "msg_a" } as InboxListRow;
  const decorate = gridRowDecorator({ get: () => undefined }, null, { hidden: (thread) => thread === "msg_a" });
  const carried = decorate(row);
  expect(carried.grid_hidden).toBe(true);
  expect(decorate({ thread_id: "msg_b" } as InboxListRow)).toEqual({ thread_id: "msg_b" } as InboxListRow);
  expect("grid_hidden" in gridRowStripped(carried)).toBe(false);
});

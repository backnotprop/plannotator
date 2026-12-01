/**
 * Multiple Inboxes: where an agent's send_message writes (inbox-mcp-send-store.ts), no Inbox running. What can
 * regress: after the person moves a thread, an agent that sends by thread name (no reply_to) opens a second thread of
 * that name in the first Inbox instead of reaching it; a send whose thread moved while it awaited writes to the Inbox
 * the thread left; with one Inbox, any store but the one the send already had.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { sendStoreNow } from "./inbox-mcp-send-store";
import type { InboxRoutedContext } from "./inbox-mcp-route";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRQ${"6".repeat(20)}`;
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_named", name: null };

function seeded() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-send-store-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const tls = first.sendMessage({ project_id: fern.id, author: agent, body: "Charlie Dunn: the renewal is due.", thread: "TLS renewal" }).message;
  const context = { store: first, stores } as unknown as InboxRoutedContext;
  return { stores, first, project: fern.id, tls: tls.id, context };
}

test("with one Inbox the send keeps the store it had", () => {
  const w = seeded();
  const one = { store: w.first } as unknown as InboxRoutedContext;
  expect(sendStoreNow(one, { thread: "TLS renewal" }, w.project, w.first)).toBe(w.first);
  expect(sendStoreNow(w.context, { thread: "TLS renewal" }, w.project, w.first)).toBe(w.first);
  expect(sendStoreNow(w.context, { reply_to: w.tls }, w.project, w.first)).toBe(w.first);
});

test("after a move a thread name and a reply_to reach the thread in its new Inbox; a new name stays in the first", () => {
  const w = seeded();
  w.stores.moveThread(w.tls, WORK);
  const work = w.stores.opened(WORK)!;
  expect(sendStoreNow(w.context, { thread: "TLS renewal" }, w.project, w.first)).toBe(work);
  expect(sendStoreNow(w.context, { thread: "  TLS renewal  " }, w.project, w.first)).toBe(work);
  // The send's store read before the move (the first) is read again: the thread's Inbox now.
  expect(sendStoreNow(w.context, { reply_to: w.tls }, w.project, w.first)).toBe(work);
  expect(sendStoreNow(w.context, { thread: "Key rotation" }, w.project, w.first)).toBe(w.first);
  expect(sendStoreNow(w.context, {}, w.project, w.first)).toBe(w.first);
  // Written there, the name's next send lands in the same thread (no second thread anywhere).
  const sent = work.sendMessage({ project_id: w.project, author: agent, body: "Renewed.", thread: "TLS renewal" }).message;
  expect(sent.thread_id).toBe(w.tls);
  expect(w.first.threadRoutedBy(w.project, "TLS renewal")).toBeNull();
});

test("a send with no name retried under its idempotency key after the person moved its thread answers the first send, with no second thread", () => {
  const w = seeded();
  const input = { project_id: w.project, author: agent, subject: "Deploy window", body: "Friday or Monday?", idempotency_key: "k-deploy" };
  const first = w.first.sendMessage(input).message;
  w.stores.moveThread(first.thread_id, WORK);
  const work = w.stores.opened(WORK)!;
  const store = sendStoreNow(w.context, { idempotency_key: "k-deploy" }, w.project, w.first);
  expect(store).toBe(work);
  const retry = store.sendMessage(input);
  expect([retry.replayed, retry.message.id]).toEqual([true, first.id]);
  expect(w.first.listRows({}).map((row) => row.thread_id)).toEqual([w.tls]);
});

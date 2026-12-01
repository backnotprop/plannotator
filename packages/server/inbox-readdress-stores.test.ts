/**
 * Multiple Inboxes: "Send to another session" (inbox-compose.ts `readdress`) on a message in an Inbox other than the
 * first. What can regress: the move answering `message_not_found` because the first Inbox does not hold the message,
 * and, once that is fixed alone, `takesOver` reading the thread's owner in the first Inbox (none there), so the thread
 * is never handed over.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { readdressStoresOf } from "./inbox-launch-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01KWRD2222222222222222222Z";
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_owner", name: null };

test("a message in another Inbox is read and moved there, and its thread's owner is read where the thread is", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-readdress-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = box.sendMessage({ project_id: project.id, author: agent, body: "Which export order?", subject: "Export" }).message;
  const { own, owners } = readdressStoresOf(stores, stores.first, asked.id);
  expect(own).toBe(box);
  expect(own.message(asked.id)?.id).toBe(asked.id);
  expect(stores.first.threadOwner(asked.thread_id)).toBe(null);
  expect(owners.threadOwner(asked.thread_id)?.session).toBe("ses_owner");
});

test("one Inbox: the store itself, for the message and the owner", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-readdress-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  const project = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = stores.first.sendMessage({ project_id: project.id, author: agent, body: "Which?", subject: "Export" }).message;
  const { own, owners } = readdressStoresOf(stores, stores.first, asked.id);
  expect(own).toBe(stores.first);
  expect(owners).toBe(stores.first);
});

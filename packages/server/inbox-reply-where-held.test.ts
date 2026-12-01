/**
 * Multiple Inboxes: the person's reply whose thread is moved while the reply route awaits (a far tag's read, a new
 * session's start, the files' copy), no Inbox running. What can regress: the reply is written in the Inbox the thread
 * left, which no longer holds its message, so the Send answers message_not_found; or the reply names files left in the
 * old Inbox's folder. With one Inbox nothing changes: no second read, nothing awaited.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAttachment, InboxAuthor } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { oneInbox, openInboxStores } from "@plannotator/shared/inbox/stores";
import { inboxUploadAttachments, receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { replyMovedSince } from "./inbox-reply-where-held";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRR${"6".repeat(20)}`;
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_reply_moved", name: null };

function seeded(withWork = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-reply-moved-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  if (withWork) stores.of(WORK);
  const first = stores.first;
  const ledger = first.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = first.sendMessage({ project_id: ledger.id, author: agent, body: "Charlie Dunn asked which quarter to close.", subject: "Quarter close" }).message;
  return { stores, first, asked };
}

/** The sent files' folders (`att_…`) in a store's folder; the person's pending uploads are kept apart. */
const uploadsIn = (store: InboxStore): string[] => (existsSync(join(store.dir, "uploads")) ? readdirSync(join(store.dir, "uploads")).filter((name) => name.startsWith("att_")) : []);

test("a reply whose thread moved during its file copy is written in the new Inbox, its file there, none left behind", async () => {
  const w = seeded();
  const at = new Date().toISOString();
  const upload = await receiveInboxUpload(w.first.dir, "close.csv", new Blob(["q3,closed"]).stream(), { at });
  const copy = (into: InboxStore): Promise<InboxAttachment[]> => inboxUploadAttachments(w.first.dir, [upload.upload_id], at, into.dir);
  // The route read the holder, then copied the pasted file into it; the person moved the thread meanwhile.
  const own = w.stores.forMessage(w.asked.id);
  const attachments = await copy(own);
  w.stores.moveThread(w.asked.id, WORK);
  const moved = replyMovedSince(w.stores, w.asked.id, own, attachments, copy);
  expect(moved).not.toBeNull();
  const now = await moved!;
  const work = w.stores.opened(WORK)!;
  expect(now.own).toBe(work);
  const sent = now.own.sendReply(w.asked.id, { words: "Q3, as Bob Tully said.", attachments: now.attachments, idempotency_key: "reply-1" });
  expect(work.message(sent.reply.id)?.body).toContain("Q3");
  expect(sent.reply.attachments?.[0]?.path.startsWith(work.dir)).toBe(true);
  expect(existsSync(sent.reply.attachments![0]!.path)).toBe(true);
  // The copy made in the first Inbox's folder names no message there: it is gone.
  expect(uploadsIn(w.first)).toEqual([]);
});

test("a reply with no files whose thread moved during an earlier await is written in the new Inbox, not refused", async () => {
  const w = seeded();
  const own = w.stores.forMessage(w.asked.id);
  w.stores.moveThread(w.asked.id, WORK);
  const now = await replyMovedSince(w.stores, w.asked.id, own, [], async () => [])!;
  const sent = now.own.sendReply(w.asked.id, { words: "Close Q3.", idempotency_key: "reply-2" });
  expect(w.stores.opened(WORK)!.message(sent.reply.id)?.thread_id).toBe(w.asked.id);
});

test("one Inbox: nothing read again and nothing awaited, the route writes where it read", () => {
  const w = seeded(false);
  expect(replyMovedSince(w.stores, w.asked.id, w.first, [], async () => [])).toBeNull();
  expect(replyMovedSince(oneInbox(w.first), w.asked.id, w.first, [], async () => [])).toBeNull();
});

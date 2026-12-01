/**
 * A send's files kept from the store's sweeps until its message is stored (sent-files-held.ts). What can regress: a
 * move (or a delete) re-reads the store while an agent's send or the person's reply awaits between copying its files
 * and writing its message, and the sweep removes the blob or the upload folder the message then names.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxBlobPath, recordInboxAttachments } from "./attachments";
import { holdInboxSentFiles } from "./sent-files-held";
import { openInboxStores } from "./stores";
import { inboxUploadAttachments, receiveInboxUpload } from "./uploads";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRK${"7".repeat(20)}`;
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_sender", name: null };

test("a move into the Inbox a send is writing to keeps the send's blob and upload folder; once it lets go they are swept like any", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-sent-held-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const work = stores.of(WORK);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const other = first.sendMessage({ project_id: fern.id, author: agent, body: "Bob Tully's notes", subject: "Notes" }).message;
  const file = join(root, "report.txt");
  writeFileSync(file, "the quarterly report");
  const at = new Date().toISOString();
  const upload = await receiveInboxUpload(first.dir, "harbor.txt", new Blob(["harbor plan"]).stream(), { at });

  // The agent's send and the person's reply have copied their files into Work, and not written their message yet.
  const held = holdInboxSentFiles();
  const [sent] = await recordInboxAttachments(work.dir, [file], { base: root, at, held });
  const [pasted] = await inboxUploadAttachments(first.dir, [upload.upload_id], at, work.dir, held);
  // The person moves another thread into Work meanwhile: Work is re-read and swept.
  stores.moveThread(other.id, WORK);
  expect(existsSync(inboxBlobPath(work.dir, sent!.sent_sha256))).toBe(true);
  expect(existsSync(inboxBlobPath(work.dir, pasted!.sent_sha256))).toBe(true);
  expect(existsSync(pasted!.path)).toBe(true);

  // The message lands, naming them; the hold goes; the next sweep keeps what the message names.
  work.sendMessage({ project_id: fern.id, author: agent, body: "attached", subject: "Report", attachments: [sent!, pasted!] });
  held.release();
  stores.moveThread(other.id, first.inboxes.list()[0]!.id);
  expect(existsSync(inboxBlobPath(work.dir, sent!.sent_sha256))).toBe(true);
  expect(existsSync(pasted!.path)).toBe(true);

  // A send that failed lets go too: what it copied goes with the next sweep, nothing is kept for ever.
  const failed = holdInboxSentFiles();
  writeFileSync(file, "a draft never sent");
  const [orphan] = await recordInboxAttachments(work.dir, [file], { base: root, at, held: failed });
  failed.release();
  stores.moveThread(other.id, WORK);
  expect(existsSync(inboxBlobPath(work.dir, orphan!.sent_sha256))).toBe(false);
});

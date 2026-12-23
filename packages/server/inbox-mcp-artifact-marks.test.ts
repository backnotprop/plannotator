/**
 * send_message's once-a-day reminder to curate key files. What can regress: it repeating on every send, showing on a
 * send without files, or nagging a thread that already has a key file.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId } from "@plannotator/core/inbox-types";
import { InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { applySendArtifactMarks, INBOX_KEY_REMINDER_FILES, inboxKeyReminderText } from "./inbox-mcp-artifact-marks";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-key-reminder-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const at = new Date().toISOString();
  const files = (n: number) => Array.from({ length: n }, (_, i) => ({ id: inboxId("att"), path: `/work/harbor/f${i}-${Math.random()}.md`, named_path: null, name: `f${i}.md`, kind: "markdown" as const, sent_sha256: "b".repeat(64), size: 1, sent_at: at, sent_mtime: at }));
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: "Claude Code" };
  const book = new InboxArtifactMarkBook(store);
  const send = (n: number, reply_to?: string) => store.sendMessage({ project_id: project.id, author, body: "Files", attachments: files(n), ...(reply_to ? { reply_to } : {}) }).message;
  const reply = (m: { thread_id: string; attachments?: { id: string }[] | null }, input = {}, now = Date.now()) =>
    applySendArtifactMarks(book, { thread_id: m.thread_id, session: "ses_a", files: (m.attachments ?? []).map((a) => a.id) }, input, null, now).line;
  return { send, reply };
}

test("the reminder comes once a day on the send with files that crosses the line, never once a file is key", () => {
  const w = world();
  const first = w.send(INBOX_KEY_REMINDER_FILES - 1);
  expect(w.reply(first)).toBe("");
  const second = w.send(1, first.id);
  const day = Date.now();
  expect(w.reply(second, {}, day)).toBe(`\n${inboxKeyReminderText(INBOX_KEY_REMINDER_FILES)}`);
  expect(w.reply(w.send(1, first.id), {}, day + 60_000)).toBe("");
  expect(w.reply(w.send(0, first.id), {}, day + 2 * 86_400_000)).toBe("");
  const keyed = w.send(1, first.id);
  expect(w.reply(keyed, { key: [keyed.attachments![0]!.id] }, day + 3 * 86_400_000)).toBe("");
  const other = w.send(INBOX_KEY_REMINDER_FILES);
  expect(w.reply(other, {}, day)).toContain("none is marked key");
});

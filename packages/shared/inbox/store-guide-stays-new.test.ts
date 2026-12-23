/**
 * A guided review the person has not answered keeps its thread in New (the owner's pick: the thread "stays in 'New
 * since you looked', not bold, and doesn't add to any count"). What can regress: the thread sinking to folded Quiet
 * once the person glanced at it (the reported bug), the row turning bold or counting as waiting on the person, the
 * floor outliving the person's reply, Mark read or the archive, or a Mark read's Undo losing it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxRowWaitsOnPerson } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function open() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-guide-new-"));
  roots.push(dir);
  let t = Date.parse("2026-11-30T10:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((t += 1000)) });
  const project = store.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  return { store, project };
}

const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_fern", name: "Claude Code" };
const guide = (review = false) => ({
  sha256: "a".repeat(64),
  input_sha256: "b".repeat(64),
  bytes: 10,
  title: "Retry change",
  sections: 2,
  files: 2,
  additions: 4,
  deletions: 1,
  ...(review ? { review: true as const } : {}),
});

describe("a guided review not answered stays in New", () => {
  test("after the person looked: New, not bold, waiting on no one; without a guide the same thread is Quiet", () => {
    const { store, project } = open();
    const plain = store.sendMessage({ project_id: project.id, author: AGENT, body: "Here is the guide.", guide: guide() }).message;
    const review = store.sendMessage({ project_id: project.id, author: AGENT, body: "Please review.", guide: guide(true) }).message;
    const none = store.sendMessage({ project_id: project.id, author: AGENT, body: "Done, nothing to review." }).message;
    // Before the look it is news, as any agent message is.
    expect(store.listRow(plain.thread_id)).toMatchObject({ section: "new", unread: true });
    for (const message of [plain, review, none]) store.markSeen(message.thread_id);
    for (const message of [plain, review]) {
      const row = store.listRow(message.thread_id)!;
      expect(row).toMatchObject({ section: "new", unread: false, unseen: 0, guide_unanswered: true });
      expect(inboxRowWaitsOnPerson(row)).toBe(false);
    }
    expect(store.listRow(none.thread_id)).toMatchObject({ section: "quiet", unread: false });
    expect(store.listRow(none.thread_id)!.guide_unanswered).toBeUndefined();
  });

  test("the person's reply after the guide ends it; a newer guide starts it again", () => {
    const { store, project } = open();
    const root = store.sendMessage({ project_id: project.id, author: AGENT, body: "Here is the guide.", guide: guide(true) }).message;
    store.markSeen(root.thread_id);
    store.sendReply(root.id, { idempotency_key: "r1", words: "Looks good, one nit." });
    expect(store.listRow(root.thread_id)!.guide_unanswered).toBeUndefined();
    // The agent answers in plain words: once looked at, the thread rests in Quiet.
    store.sendMessage({ project_id: project.id, author: AGENT, body: "Fixed the nit.", reply_to: root.id });
    store.markSeen(root.thread_id);
    expect(store.listRow(root.thread_id)).toMatchObject({ section: "quiet", unread: false });
    // A second round of review is unanswered again.
    store.sendMessage({ project_id: project.id, author: AGENT, body: "Round two.", reply_to: root.id, guide: guide(true) });
    store.markSeen(root.thread_id);
    expect(store.listRow(root.thread_id)).toMatchObject({ section: "new", unread: false, guide_unanswered: true });
  });

  test("Mark read sends it to Quiet and closes the guide (a later agent message does not bring it back); Undo restores it", () => {
    const { store, project } = open();
    const root = store.sendMessage({ project_id: project.id, author: AGENT, body: "Here is the guide.", guide: guide() }).message;
    store.markSeen(root.thread_id);
    expect(store.markRead(root.thread_id, true).section).toBe("quiet");
    expect(store.markRead(root.thread_id, false)).toMatchObject({ section: "new", unread: false, guide_unanswered: true });
    store.markRead(root.thread_id, true);
    store.sendMessage({ project_id: project.id, author: AGENT, body: "Merged.", reply_to: root.id });
    expect(store.listRow(root.thread_id)).toMatchObject({ section: "new", unread: true });
    store.markSeen(root.thread_id);
    expect(store.listRow(root.thread_id)).toMatchObject({ section: "quiet", unread: false });
    expect(store.listRow(root.thread_id)!.guide_unanswered).toBeUndefined();
  });

  test("archived: Quiet, as any archived thread", () => {
    const { store, project } = open();
    const root = store.sendMessage({ project_id: project.id, author: AGENT, body: "Here is the guide.", guide: guide() }).message;
    store.markSeen(root.thread_id);
    store.resolveThread(root.id, true, "person");
    expect(store.listRow(root.thread_id)).toMatchObject({ section: "quiet", unread: false });
  });
});

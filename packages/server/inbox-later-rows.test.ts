/**
 * Send later's New message rows (inbox-later-rows.ts): a waiting one is a list row in its project with the agent it
 * goes to; once sent it leaves the list (the thread it became takes its place); a reply never makes a row.
 */
import { describe, expect, test } from "bun:test";
import type { InboxLater } from "@plannotator/core/inbox-later";
import { inboxThreadMentionWords } from "@plannotator/core/inbox-thread-mention";
import { inboxLaterFacts, inboxLaterListRows } from "./inbox-later-rows";

const at = "2026-12-17T21:00:00.000Z";
const record = (patch: Partial<InboxLater>): InboxLater => ({
  id: "ltr_a1",
  kind: "new",
  request: { to: { launch: { agent: "claude-code", project_id: "prj_harbor" } }, body: "Add a retry budget to the webhook worker.\nThen tell Bob Tully." },
  send_at: "2026-12-18T13:00:00.000Z",
  created_at: at,
  updated_at: at,
  state: "waiting",
  by: { kind: "person" },
  ...patch,
});
const deps = {
  project: (id: string) => (id === "prj_harbor" ? { id, name: "harbor" } : null),
  projectOfSession: (session: string) => (session === "ses-1" ? { id: "prj_fern", name: "fern-api" } : null),
};

describe("Send later's New message rows", () => {
  test("a waiting one is a row in its project, to its agent, titled by its first line, with its time", () => {
    const [row] = inboxLaterListRows([record({})], deps, new Date(at));
    expect(row).toMatchObject({ thread_id: "ltr_a1", project: { id: "prj_harbor", name: "harbor" }, subject: "Add a retry budget to the webhook worker.", author: { kind: "agent", host: "claude-code", session: null }, message_count: 0, later: { id: "ltr_a1", state: "waiting" } });
    // Not sent yet: in New as a thread's Draft stands, never under "Sent", and nothing new to announce.
    expect(row).toMatchObject({ section: "new", unseen: 0, unread: false, answered_not_sent: false });
    // A running agent's: that session's project.
    const [toSession] = inboxLaterListRows([record({ request: { to: { host: "codex", session: "ses-1" }, body: "Rename the flag." } })], deps, new Date(at));
    expect(toSession).toMatchObject({ project: { name: "fern-api" }, author: { host: "codex", session: "ses-1" } });
  });

  test("one that only mentions a thread is titled by that thread's title, not by the agent's reference", () => {
    const body = inboxThreadMentionWords("Retry worker ", [{ thread_id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "Retry worker", label: "Retry worker", at: 0 }]);
    const [row] = inboxLaterListRows([record({ request: { to: { host: "codex", session: "ses-1" }, body } })], deps, new Date(at));
    expect(row!.subject).toBe("Retry worker");
  });

  test("a sent one and a reply make no row; a failed one stays, with its reason", () => {
    const sent = record({ id: "ltr_b2", state: "sent", sent: { message_id: "msg_1", thread_id: "thr_1", at } });
    const reply = record({ id: "ltr_c3", kind: "reply", message_id: "msg_2", thread_id: "thr_2" });
    const failed = record({ id: "ltr_d4", state: "failed", failed: { reason: "That folder is gone.", code: "folder_missing", at } });
    expect(inboxLaterListRows([sent, reply, failed], deps, new Date(at)).map((row) => [row.thread_id, row.later?.state, row.later?.failed?.reason])).toEqual([["ltr_d4", "failed", "That folder is gone."]]);
  });

  test("its page's facts: To as New message showed it and each file it carries", () => {
    const upload = { upload_id: "upl_a1", name: "queue.png", size: 2048, kind: "image" as const, sha256: "a".repeat(64), created_at: at };
    const facts = inboxLaterFacts(record({ request: { to: { launch: { agent: "claude-code", project_id: "prj_harbor", model: "opus" } }, body: "Look.", uploads: ["upl_a1", "upl_gone"] } }), deps, (id) => (id === "upl_a1" ? upload : null));
    expect(facts).toEqual({ uploads: [upload], to: { host: "claude-code", project: "harbor", model: "opus" } });
  });
});

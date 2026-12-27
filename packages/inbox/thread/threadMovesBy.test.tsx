/**
 * A removal or a Priority add an agent made by command reads as that agent's in the thread, never "You …". What can
 * regress: the `by` lost between the root's removal (or the read's `priority_by`) and the line the thread draws.
 */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { InboxThread } from "@plannotator/core/inbox-types";
import { ThreadMoveLine } from "../parts/ThreadMoveLine";
import { threadMovesOf, type ThreadMove } from "./threadMoves";

const BY: { host?: string; session?: string; name?: string; computer: string; terminal?: true } = { host: "codex", session: "ses_codex", name: "Codex", computer: "Mini" };
const message = (id: string, at: string, extra: object = {}) => ({ id, thread_id: "msg_root", created_at: at, author: { kind: "agent", host: "claude-code", session: "ses_api" }, ...extra });

function thread(by: typeof BY | undefined, priority = false): InboxThread {
  const removal = { host: "codex", session: "ses_hooks", at: "2026-12-16T10:00:05.000Z", after: "msg_root", ...(by ? { by } : {}) };
  return {
    thread_id: "msg_root",
    messages: [message("msg_root", "2026-12-16T10:00:00.000Z", { removed: [removal] })],
    ...(priority && by ? { priority_by: { at: "2026-12-16T10:00:09.000Z", by } } : {}),
  } as unknown as InboxThread;
}

const drawn = (t: InboxThread) => threadMovesOf(t, (_s, fallback) => fallback).end.map((line) => renderToStaticMarkup(<ThreadMoveLine move={line as ThreadMove} time="10:00 AM" quiet={false} />).replace(/<[^>]+>/g, ""));

// A reply that failed keeps its place above the one that landed after it (replyQueue.ts `replyFeed`).
test("a line at the thread's end stands above the first reply on its way, never above an older one that failed", () => {
  const at = (...sends: { message: { id: string }; before?: string }[]) => threadMovesOf(thread(BY), (_s, fallback) => fallback, sends);
  const failed = { message: { id: "send_1" }, before: "msg_reply" };
  expect(at(failed).end).toHaveLength(1);
  expect([...at(failed, { message: { id: "send_2" } }).byMessage.keys()]).toEqual(["send_2"]);
});

describe("an agent's command reads as the agent's in the thread", () => {
  test("a removal by command names the agent; the person's says You", () => {
    expect(drawn(thread(BY))[0]).toStartWith("Codex · Mini removed ");
    expect(drawn(thread(undefined))[0]).toStartWith("You removed ");
  });

  test("an agent's Priority add is a line naming it", () => {
    expect(drawn(thread(BY, true))).toContain("Codex · Mini added this thread to Priority · 10:00 AM");
  });

  test("a shell no one can be told from is said as the command line, never as the person", () => {
    const lines = drawn(thread({ terminal: true, computer: "Mini" }, true));
    expect(lines[0]).toStartWith("From the command line · Mini: removed ");
    expect(lines).toContain("From the command line · Mini: added this thread to Priority · 10:00 AM");
  });
});

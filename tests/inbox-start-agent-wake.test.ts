/**
 * The wake of a session the person started into a live thread from the reply's "to" list ("Start a new one"): the
 * owner approved exactly the launched line (and, in a project folder, the line under it for its agent), then the added
 * line, then the added wake's line naming the thread's owner. What regresses: a sentence of the launched wake that is
 * false here ("has ended": the session the reply answers still runs) creeping in, the order changing, the mod's copy
 * drifting from the shared one, or the plain added and launched wakes changing.
 *
 * Nothing here starts an Inbox, reads the real home or opens a browser.
 */
import { describe, expect, test } from "bun:test";
import {
  INBOX_ADDED_INSTRUCTION,
  INBOX_LAUNCHED_LINE,
  INBOX_LAUNCHED_PROJECT_LINE_CLAUDE,
  INBOX_WAKE_CLOSING_LINE,
  inboxWakeText,
} from "../packages/shared/inbox/connection";
import { inboxWakeText as modWakeText } from "../apps/hook/hooks/mod/inbox-contract";

const ID = "msg_reply1";
const THREAD = "msg_root1";
const BODY = "Take the dead-letter page; the queue is mine.";
const ADDED_LINE = `The thread's owner is Claude Code. If you have not read the thread yet, read it first with read_thread (message_id ${ID}). Answer your part in the same thread: plannotator_inbox send_message with reply_to ${ID}.`;

const command = (launched?: { agent: "claude-code" | "codex"; project: boolean }) => ({
  type: "reply" as const,
  id: ID,
  thread_id: THREAD,
  subject: "Retry queue for webhook deliveries",
  body: BODY,
  tagged: { owner: "Claude Code" },
  added: true,
  ...(launched ? { launched } : {}),
});

describe("the wake of a session started into a live thread", () => {
  test("Claude Code in the thread's project: launched line, its project line, the added line, the owner line", () => {
    const expected = [
      `Plannotator Inbox: Retry queue for webhook deliveries (${ID})`,
      INBOX_LAUNCHED_LINE,
      INBOX_LAUNCHED_PROJECT_LINE_CLAUDE,
      INBOX_ADDED_INSTRUCTION,
      ADDED_LINE,
      `[Thread ${THREAD}]`,
      "",
      BODY,
      "",
      INBOX_WAKE_CLOSING_LINE,
    ].join("\n");
    for (const wake of [inboxWakeText(command({ agent: "claude-code", project: true })), modWakeText(command({ agent: "claude-code", project: true }))]) {
      expect(wake).toBe(expected);
      expect(wake).not.toContain("has ended");
    }
  });

  test("an agent with no project line: the launched line straight before the added line", () => {
    const lines = inboxWakeText(command({ agent: "codex", project: true })).split("\n");
    expect(lines.slice(1, 4)).toEqual([INBOX_LAUNCHED_LINE, INBOX_ADDED_INSTRUCTION, ADDED_LINE]);
  });

  test("the plain added wake is unchanged: no launched line", () => {
    const lines = inboxWakeText(command()).split("\n");
    expect(lines.slice(1, 3)).toEqual([INBOX_ADDED_INSTRUCTION, ADDED_LINE]);
    expect(lines).not.toContain(INBOX_LAUNCHED_LINE);
  });
});

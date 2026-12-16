/**
 * A hand-off picked from the "to" list with nothing typed: the new owner's wake says there is no note and to read the
 * thread, instead of promising words that never come. With words it keeps them. The former owner's notice is the same
 * either way and never carries the person's words.
 */
import { expect, test } from "bun:test";
import {
  INBOX_HANDOFF_INSTRUCTION,
  INBOX_HANDOFF_NO_NOTE_INSTRUCTION,
  INBOX_WAKE_CLOSING_LINE,
  inboxHandedAwayLine,
  inboxHandoffLine,
  inboxWakeText,
} from "./connection";

const base = { type: "reply" as const, id: "msg_R", thread_id: "msg_T", reply_to: "msg_A", subject: "Gateway timeouts", url: "http://x" };

test("handed a thread with no words: no promise of a reply, read the thread and carry on", () => {
  for (const body of ["", "  \n"]) {
    expect(inboxWakeText({ ...base, body, handoff: { from: "Claude Code" } })).toBe(
      ["Plannotator Inbox: Gateway timeouts (msg_R)", INBOX_HANDOFF_NO_NOTE_INSTRUCTION, inboxHandoffLine("Claude Code", "msg_R"), "[Thread msg_T]", "", INBOX_WAKE_CLOSING_LINE].join("\n"),
    );
  }
});

test("handed a thread with only the Inbox's still-open line: still no note, and the line stays", () => {
  const line = "Still open: the retry question. Do not ask it again.";
  const text = inboxWakeText({ ...base, body: line, context: { still_open_line: line, still_open_at: 0 }, handoff: { from: "Claude Code" } });
  expect(text.split("\n")[1]).toBe(INBOX_HANDOFF_NO_NOTE_INSTRUCTION);
  expect(text).toContain(`\n\n${line}\n\n`);
});

test("handed a thread with only the Inbox's side-thread hint after no words: no note, and the hint stays", () => {
  const hint = "Another agent works in this thread too.";
  const text = inboxWakeText({ ...base, body: `\n\n${hint}`, handoff: { from: "Claude Code" } });
  expect(text.split("\n")[1]).toBe(INBOX_HANDOFF_NO_NOTE_INSTRUCTION);
  expect(text).toContain(`]\n\n${hint}\n\n`);
  expect(inboxWakeText({ ...base, body: `Yours now.\n\n${hint}`, handoff: { from: "Claude Code" } }).split("\n")[1]).toBe(INBOX_HANDOFF_INSTRUCTION);
});

test("handed a thread with words: the reply follows, verbatim", () => {
  const text = inboxWakeText({ ...base, body: "Take the gateway side this week.", handoff: { from: "Claude Code" } });
  expect(text.split("\n")[1]).toBe(INBOX_HANDOFF_INSTRUCTION);
  expect(text).toContain("\n\nTake the gateway side this week.\n\n");
  expect(text).not.toContain(INBOX_HANDOFF_NO_NOTE_INSTRUCTION);
});

test("the former owner's notice is the stop line alone, words or none", () => {
  const notice = { ...base, body: inboxHandedAwayLine("Pi"), handed_away: { to: "Pi" } };
  const text = inboxWakeText(notice);
  expect(text.split("\n").slice(0, 3)).toEqual(["Plannotator Inbox: Gateway timeouts (msg_R)", inboxHandedAwayLine("Pi"), "[Thread msg_T]"]);
  expect(text).not.toContain("follows");
});

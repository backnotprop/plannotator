import { describe, expect, test } from "bun:test";
import { INBOX_TOGETHER_MAX, INBOX_WAKE_CLOSING_LINE, inboxTogether, inboxWakeText, inboxWakeTogetherText, type InboxReplyCommand } from "./connection";

const reply = (id: string, extra: Partial<InboxReplyCommand> = {}): InboxReplyCommand => ({
  type: "reply", id: `msg_${id}`, thread_id: "msg_T1", reply_to: "msg_T1", subject: "export", body: `words of ${id}`, url: "http://127.0.0.1/", ...extra,
});
const ids = (commands: InboxReplyCommand[]) => commands.map((command) => command.id);

describe("which waiting messages share a turn", () => {
  test("another thread's message never does, and does not hold back the ones after it", () => {
    const waiting = [reply("A"), reply("X", { thread_id: "msg_T2" }), reply("B")];
    expect(ids(inboxTogether(waiting, waiting[0]!))).toEqual(["msg_A", "msg_B"]);
  });

  test("a message that needs a wake of its own goes alone, and nothing after it overtakes it", () => {
    for (const own of [{ ack_of: "msg_Q" }, { moved: true as const }, { handoff: { from: "Pi" } }, { handed_away: { to: "Pi" } }, { tagged: { owner: "Pi" } }, { reask: true }, { tidy: true }, { note: true }]) {
      const waiting = [reply("A"), reply("B", own), reply("C")];
      expect(ids(inboxTogether(waiting, waiting[0]!))).toEqual(["msg_A"]);
      expect(ids(inboxTogether(waiting, waiting[1]!))).toEqual(["msg_B"]);
    }
  });

  test("Send now takes the older ones along, and leaves what was written after the press", () => {
    const waiting = [reply("A"), reply("B", { now: true }), reply("C")];
    expect(ids(inboxTogether(waiting, waiting[0]!, true))).toEqual(["msg_A", "msg_B"]);
  });

  test("Send now past a note that goes in alone: the ones before the note still share one turn", () => {
    const waiting = [reply("A"), reply("B"), reply("N", { moved: true }), reply("C"), reply("D", { now: true }), reply("E")];
    expect(ids(inboxTogether(waiting, waiting[0]!, true))).toEqual(["msg_A", "msg_B"]);
    expect(ids(inboxTogether(waiting.slice(2), waiting[2]!, true))).toEqual(["msg_N"]);
    expect(ids(inboxTogether(waiting.slice(3), waiting[3]!, true))).toEqual(["msg_C", "msg_D"]);
  });

  // Catches: a host's "needs a turn of its own" message (the Claude Code mod's slash command, which runs when its own
  // turn ends) folded into the turn of the plain words before it, or taking the plain ones after it along.
  test("a message the host says goes alone ends the group before it, and is alone when it leads", () => {
    const waiting = [reply("A"), reply("B"), reply("S", { body: "/grill-me" }), reply("C")];
    const alone = (command: InboxReplyCommand) => command.body.startsWith("/");
    expect(ids(inboxTogether(waiting, waiting[0]!, false, alone))).toEqual(["msg_A", "msg_B"]);
    expect(ids(inboxTogether(waiting, waiting[2]!, false, alone))).toEqual(["msg_S"]);
    expect(ids(inboxTogether(waiting, waiting[3]!, false, alone))).toEqual(["msg_C"]);
    expect(ids(inboxTogether(waiting, waiting[0]!))).toEqual(["msg_A", "msg_B", "msg_S", "msg_C"]);
  });

  test("a turn has a bound, so a flood or huge pastes go in over several", () => {
    const many = Array.from({ length: INBOX_TOGETHER_MAX + 5 }, (_, n) => reply(String(n)));
    expect(inboxTogether(many, many[0]!)).toHaveLength(INBOX_TOGETHER_MAX);
    const big = [reply("A", { body: "x".repeat(90_000) }), reply("B", { body: "x".repeat(90_000) })];
    expect(ids(inboxTogether(big, big[0]!))).toEqual(["msg_A"]);
  });
});

test("one message is worded exactly as before; several keep every id and say the closing line once", () => {
  const now = Date.now();
  expect(inboxWakeTogetherText([reply("A")], now)).toBe(inboxWakeText(reply("A"), now));
  const text = inboxWakeTogetherText([reply("A"), reply("B"), reply("C")], now);
  for (const id of ["A", "B", "C"]) expect(text).toContain(`(msg_${id})\n`);
  expect(text.split(INBOX_WAKE_CLOSING_LINE)).toHaveLength(2);
  expect(text.endsWith(INBOX_WAKE_CLOSING_LINE)).toBe(true);
});

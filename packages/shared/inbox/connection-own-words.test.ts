import { describe, expect, test } from "bun:test";
import { INBOX_OWN_WORDS_SLOT, inboxOwnWordsParts, inboxWakeTogetherText, type InboxReplyCommand } from "./connection";

const command = (id: string, body: string, own?: InboxReplyCommand["own"]): InboxReplyCommand => ({ type: "reply", id, thread_id: "msg_t", reply_to: "msg_q", subject: "Totals", body, url: "u", now: true, ...(own ? { own } : {}) });
const parts = (...commands: InboxReplyCommand[]) => inboxOwnWordsParts(commands, (rest) => inboxWakeTogetherText(rest));

describe("a person's words apart from the note that goes with them", () => {
  test("an agent's words in the reply stay in the note; the person's are not in it", () => {
    const out = parts(command("msg_1", "Q1. Which region?\n- picked: Delete the old one first\n\nUse the March file.", { words: "Use the March file.", answers: ["Q1: I pick option 2."] }))!;
    expect(out.words).toBe("Q1: I pick option 2.\n\nUse the March file.");
    expect(out.note).toContain("Delete the old one first");
    expect(out.note).toContain(INBOX_OWN_WORDS_SLOT);
    expect(out.note).not.toContain("Use the March file.");
  });

  test("words that can't be told apart, or one message in the group with none marked: the wake goes in whole", () => {
    expect(parts(command("msg_1", "Stop.\n\nThe agent asked: Stop.", { words: "Stop." }))).toBeNull();
    expect(parts(command("msg_1", "Edited on the way.", { words: "Stop." }))).toBeNull();
    expect(parts(command("msg_1", "One.", { words: "One." }), command("msg_2", "Two."))).toBeNull();
    expect(parts(command("msg_1", "", { words: "" }))).toBeNull();
  });
});

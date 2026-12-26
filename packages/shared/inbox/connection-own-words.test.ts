import { describe, expect, test } from "bun:test";
import { INBOX_OWN_WORDS_SLOT, inboxOwnWordsParts, type InboxReplyCommand } from "./connection";

const command = (id: string, body: string, own?: string, more: Partial<InboxReplyCommand> = {}): InboxReplyCommand => ({ type: "reply", id, thread_id: "msg_t", reply_to: "msg_q", subject: "Totals", body, url: "u", now: true, ...(own ? { own } : {}), ...more });

describe("a person's words apart from the note that goes with them", () => {
  test("only what they typed goes in as theirs: a pick and the agent's words stay in the note, which says where the words belong and not that they follow", () => {
    const out = inboxOwnWordsParts([command("msg_1", "Q1. Which region?\n- picked: Delete the old one first\n- note: Use the March file.", "Use the March file.")])!;
    expect(out.words).toBe("Use the March file.");
    expect(out.note).toContain(`- picked: Delete the old one first\n- note: ${INBOX_OWN_WORDS_SLOT}`);
    expect(out.note).not.toContain("Use the March file.");
    expect(out.note).toContain("This is a user reply from Plannotator Inbox. It is their answer to you.");
    for (const more of [{ type: "message" }, { type: "message", new_thread: true }, { tagged: { owner: "Codex" } }, { tagged: { owner: "Codex" }, added: true }, { handoff: { from: "Codex" } }] as Partial<InboxReplyCommand>[])
      expect(inboxOwnWordsParts([command("msg_1", "Use tea.", "Use tea.", more)])!.note).not.toContain("as they wrote it");
  });

  test("words that can't be told apart, or one message in the group with none marked: the wake goes in whole", () => {
    expect(inboxOwnWordsParts([command("msg_1", "Stop.\n\nThe agent asked: Stop.", "Stop.")])).toBeNull();
    expect(inboxOwnWordsParts([command("msg_1", "Edited on the way.", "Stop.")])).toBeNull();
    expect(inboxOwnWordsParts([command("msg_1", "One.", "One."), command("msg_2", "Two.")])).toBeNull();
  });
});

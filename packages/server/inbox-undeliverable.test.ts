/**
 * The Inbox's log line for a reply a connection keeps failing to claim (inbox-undeliverable.ts). The failure this
 * catches: a line on every poll (the field rides each one while it lasts), or none when the reason changes or the
 * same failure comes back after it cleared.
 */
import { describe, expect, test } from "bun:test";
import { inboxUndeliverableNotes } from "./inbox-undeliverable";

describe("a connection's undeliverable word", () => {
  test("one line when it starts, none while it repeats, one when the reason changes or it comes back", () => {
    const lines: string[] = [];
    const { note } = inboxUndeliverableNotes((line) => lines.push(line));
    const word = (reason: string) => ({ id: "msg_1", reason, since: 1_000 });
    note("s1", word("claim_failed"));
    note("s1", word("claim_failed"));
    note("s1", word("claim_failed"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("msg_1");
    expect(lines[0]).toContain("claim_failed");
    note("s1", word("fresh_null"));
    expect(lines).toHaveLength(2);
    note("s1", undefined);
    note("s1", word("fresh_null"));
    expect(lines).toHaveLength(3);
    // Malformed words say nothing.
    note("s2", { id: "msg_2", reason: "Not A Reason", since: 1 });
    note("s2", "claim_failed");
    expect(lines).toHaveLength(3);
  });
});

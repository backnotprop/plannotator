import { describe, expect, test } from "bun:test";
import { INBOX_UNKNOWN_AUTHOR_FOR_AGENT, type InboxMessageWire } from "@plannotator/core/inbox-types";
import type { InboxSearchMessageRow } from "@plannotator/core/inbox-search";
import { agentAuthor } from "./inbox-mcp-read";
import { rowOf } from "./inbox-mcp-search";

const author = (a: Record<string, unknown>) => a as unknown as InboxMessageWire["author"];

describe("who wrote it, as an agent reads it", () => {
  test("the person and an agent read as before", () => {
    expect(agentAuthor(author({ kind: "person" }))).toEqual({ kind: "person" });
    expect(agentAuthor(author({ kind: "agent", host: "claude-code", session: "ses_a", name: null }))).toEqual({ kind: "agent", name: "Claude Code" });
    expect(agentAuthor(author({ kind: "agent", host: "codex", session: "ses_b", name: "Release desk" }), "ses_b")).toEqual({ kind: "agent", name: "Release desk", you: true });
  });

  test("an unknown kind is never the person and never named as an agent it is not", () => {
    expect(agentAuthor(author({ kind: "kind-from-a-newer-build", name: "Night build" }), "ses_a")).toEqual({ kind: "agent", name: INBOX_UNKNOWN_AUTHOR_FOR_AGENT });
  });

  test("search tells an agent `person` only for the index's own `me`", () => {
    const row = (a: InboxSearchMessageRow["author"]) => ({ thread_id: "msg_t", id: "msg_m", author: a, at: "2026-12-19T10:00:00.000Z", title: "T", snippet: { text: "x", marks: [] }, question: null, project: { id: "prj", name: "harbor" } }) as unknown as InboxSearchMessageRow;
    expect(rowOf(row({ kind: "me", name: "You", host: null }), false).author).toBe("person");
    expect(rowOf(row({ kind: "agent", name: "Night build", host: null }), false).author).toBe("Night build");
  });

  test("search names an unknown kind to an agent by the unknown line, never by its record's name", () => {
    const row = (a: InboxSearchMessageRow["author"]) => ({ thread_id: "msg_t", id: "msg_m", author: a, at: "2026-12-19T10:00:00.000Z", title: "T", snippet: { text: "x", marks: [] }, question: null, project: { id: "prj", name: "harbor" } }) as unknown as InboxSearchMessageRow;
    expect(rowOf(row({ kind: "agent", name: "the person", host: null, unknown: true }), false).author).toBe(INBOX_UNKNOWN_AUTHOR_FOR_AGENT);
  });
});

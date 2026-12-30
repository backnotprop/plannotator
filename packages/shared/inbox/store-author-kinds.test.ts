/**
 * An author kind this build does not know (a record written by a newer build on another linked computer) is never the
 * person: its words are not delivered to an agent as the person's reply, its questions are not counted as waiting on
 * the person, and search does not report them as the person's. The person and an agent behave as before. Proved on a
 * real store in a temp dir, the record rewritten on disk and the store opened again (the load edge).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadOpenQuestions } from "@plannotator/core/inbox-open-questions";
import type { InboxAuthor, InboxMessageWire } from "@plannotator/core/inbox-types";
import { ownApprovals } from "./approvals";
import { InboxError } from "./schema";
import { InboxSearchIndex } from "./search";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const UNKNOWN = { kind: "kind-from-a-newer-build", name: "Night build" };
const block = (prompt: string) => [":::question", prompt, "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");

/** The agent asks; the person replies; then that reply's record is given `author` on disk and the store reopened. */
function world(author: Record<string, unknown> | null, words = "Refunds are one cent off", extra: Record<string, unknown> = {}, delivered = false) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-author-kinds-"));
  roots.push(dir);
  const first = InboxStore.open(dir);
  const project = first.ensureProject({ name: "harbor", root: "/work/harbor" });
  const root = first.sendMessage({ project_id: project.id, author: AGENT, wakes: true, body: `Ready to ship.\n\n${block("Ship harbor today?")}` }).message;
  const reply = first.sendReply(root.id, { words, idempotency_key: "k1" }).reply;
  if (delivered) first.recordDelivery(reply.id, { host: "claude-code", session: "ses_a" });
  if (author || Object.keys(extra).length > 0) {
    const projects = join(dir, "inbox", "projects");
    const file = join(projects, readdirSync(projects)[0]!, "messages.jsonl");
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((text) => {
      const line = JSON.parse(text) as { record: { id?: string; author?: unknown } };
      if (line.record.id === reply.id) Object.assign(line.record, author ? { author } : {}, extra);
      return JSON.stringify(line);
    });
    writeFileSync(file, `${lines.join("\n")}\n`);
  }
  return { store: InboxStore.open(dir), root, reply };
}

describe("an author kind this build does not know", () => {
  test("the person's reply is delivered to the asking agent; the same record with an unknown kind is not", () => {
    const mine = world(null);
    expect(mine.store.pendingReplies("ses_a").map((m) => m.id)).toContain(mine.reply.id);
    const theirs = world(UNKNOWN);
    expect(theirs.store.pendingReplies("ses_a").map((m) => m.id)).not.toContain(theirs.reply.id);
  });

  test("the record keeps the kind it arrived with", () => {
    const { store, reply } = world(UNKNOWN);
    expect(store.message(reply.id)!.author).toEqual(UNKNOWN as unknown as InboxAuthor);
  });

  test("its questions are never counted as waiting on the person; the agent's still are", () => {
    const { store, root } = world(UNKNOWN, `Also:\n\n${block("Move refunds now?")}`);
    const messages = store.thread(root.thread_id)!.messages as unknown as InboxMessageWire[];
    const listed = threadOpenQuestions(messages).questions;
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((q) => q.messageId === root.id)).toBe(true);
  });

  test("search names the person's words You, and an unknown kind's by its own name marked unknown, never as the person's", async () => {
    const rowOf = async (author: Record<string, unknown> | null) => {
      const { store, reply } = world(author);
      const index = new InboxSearchIndex(store);
      await index.ensureBuilt();
      return (index.search({ q: "refunds" }).groups?.messages ?? []).find((r) => r.id === reply.id)!;
    };
    expect((await rowOf(null)).author).toMatchObject({ kind: "me", name: "You" });
    const row = await rowOf(UNKNOWN);
    expect(row.author.kind).not.toBe("me");
    expect(row.author.name).toBe("Night build");
    expect(row.author.unknown).toBe(true);
    const agent = (await rowOf(AGENT)).author;
    expect(agent).toMatchObject({ kind: "agent", host: "claude-code", session: "ses_a" });
    expect(agent.unknown).toBeUndefined();
  });

  test("its words never answer the agent's question in reply; the person's do", () => {
    const mark = (author: Record<string, unknown> | null) => {
      const { store, root, reply } = world(author, "Yes, ship harbor today.", {}, true);
      const ref = `${root.id}/${store.questionsOf(root.id)[0]!.key}`;
      try {
        store.sendMessage({ project_id: root.project_id, author: AGENT, reply_to: reply.id, body: "Noted.", answered_in_reply: [{ question: ref, quote: "ship harbor today" }] });
      } catch (error) {
        if (!(error instanceof InboxError)) throw error;
      }
      return store.questionsOf(root.id)[0]!.state;
    };
    expect(mark(null)).toBe("answered_in_reply");
    expect(mark(UNKNOWN)).toBe("open");
  });

  test("a yes told on its record is listed as passed on, never as the person's own words", () => {
    const told = { approvals: { "": { told: { at: "2026-12-19T10:00:00.000Z" } } } };
    const entry = (author: Record<string, unknown> | null) => {
      const { store, reply } = world(author, "Yes, ship harbor today.", told);
      return ownApprovals(store, "all").find((a) => a.subject === reply.id)!;
    };
    expect(entry(null)).toMatchObject({ how: "told", relayed: false, words: "Yes, ship harbor today." });
    expect(entry(UNKNOWN)).toMatchObject({ how: "told", relayed: true, words: null });
  });
});

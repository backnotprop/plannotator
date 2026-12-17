/**
 * A session's pending items are read from its own candidates, not by walking every message the person ever wrote that
 * no delivery settled. The launch sweep, the auto-send sweep and every poll read them each second: a store with
 * thousands of such messages kept an idle Inbox busy. Proved on a real store in a temp dir, after a replay from disk.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = (session: string): Extract<InboxAuthor, { kind: "agent" }> => ({ kind: "agent", host: "claude-code", session, name: null });

test("a session's pending replies are found without reading every other session's", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-pending-by-session-"));
  roots.push(dir);
  const clock = { now: Date.parse("2026-12-17T10:00:00.000Z") };
  const written = InboxStore.open(dir, { now: () => new Date((clock.now += 1_000)) });
  const project = written.ensureProject({ name: "harbor", root: "/work/harbor" });
  for (let i = 0; i < 2000; i++) {
    const asked = written.sendMessage({ project_id: project.id, author: agent(`ses_gone_${i}`), body: `Done with step ${i}.` }).message;
    written.sendReply(asked.id, { words: "Go on.", idempotency_key: `gone-${i}` });
  }
  const mine = written.sendMessage({ project_id: project.id, author: agent("ses_live"), body: "Shall I merge?" }).message;
  const reply = written.sendReply(mine.id, { words: "Yes, merge it.", idempotency_key: "live-1" }).reply;

  const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
  const isOwner = store.isOwner.bind(store);
  let read = 0;
  store.isOwner = (message, session) => {
    read++;
    return isOwner(message, session);
  };
  expect(store.pendingReplies("ses_live").map((m) => m.id)).toEqual([reply.id]);
  expect(store.pendingRepliesFor(new Set(["ses_live"])).get("ses_live")?.map((m) => m.id)).toEqual([reply.id]);
  expect(read).toBeLessThan(10);
});

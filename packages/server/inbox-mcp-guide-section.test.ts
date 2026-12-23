/**
 * The person's list keeps a thread whose guided review they have not answered in New (shared/inbox/list.ts
 * `inboxSectionOf`); agents' thread lists do not see that floor, as they never see the unsent-work one. What can
 * regress: an agent reading "new" for a thread it would read as "quiet" (its own words and choices change with it).
 * No Inbox is started: the store and the row function only.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { agentThreadRow } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("an agent's thread row reads Quiet where the person's list keeps the guide in New", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-mcp-guide-"));
  roots.push(dir);
  let t = Date.parse("2026-11-30T10:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((t += 1000)) });
  const project = store.ensureProject({ name: "quill-docs", root: "/work/quill-docs" });
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_quill", name: "Claude Code" };
  const guide = { sha256: "a".repeat(64), input_sha256: "b".repeat(64), bytes: 10, title: "Docs build", sections: 1, files: 1, additions: 2, deletions: 0 };
  const sent = store.sendMessage({ project_id: project.id, author, body: "Here is the guide.", guide }).message;
  store.markSeen(sent.thread_id);
  const row = store.listRow(sent.thread_id)!;
  expect(row.section).toBe("new");
  expect(agentThreadRow(store, row, "ses_quill").section).toBe("quiet");
});

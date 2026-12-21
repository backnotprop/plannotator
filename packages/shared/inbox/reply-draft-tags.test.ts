/** A kept reply draft keeps the agents its words tag, across a reload of the Inbox, while each `@label` stands. */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a draft's @ tags come back after a reload; one whose @label left the words goes; a save that names none keeps those still standing", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-draft-tags-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "billing", root: "/work/billing" });
  const root = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_cc", name: null }, body: "The plan is ready." }).message;

  const first = store.saveReplyDraft(root.id, { body: "@Pi please check, @Codex too", base: null, tags: [{ session: "ses_pi", label: "Pi" }, { session: "ses_cx", label: "Codex" }, { session: "ses_gone", label: "Gone" }] });
  expect(first?.tags).toEqual([{ session: "ses_pi", label: "Pi" }, { session: "ses_cx", label: "Codex" }]);

  const again = InboxStore.open(dir);
  expect(again.replyDraft(root.id)?.tags).toEqual([{ session: "ses_pi", label: "Pi" }, { session: "ses_cx", label: "Codex" }]);

  const edited = again.saveReplyDraft(root.id, { body: "@Pi please check", base: first!.updated_at });
  expect(edited?.tags).toEqual([{ session: "ses_pi", label: "Pi" }]);
});

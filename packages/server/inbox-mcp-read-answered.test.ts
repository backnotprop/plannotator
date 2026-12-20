import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { agentQuestions, questionWords } from "./inbox-mcp-read";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("read_thread names a question the person closed with Skip on its card skipped, as a sent skip reads", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-read-skip-now-"));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: ":::question\nDeploy harbor now?\n\n- [ ] Yes\n- [ ] No\n:::" }).message;
  const q = store.questionsOf(asked.id)[0]!;
  store.savePicks(asked.id, [{ key: q.key, revision: 0, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [], skipped: true } }], { skipNow: true });
  expect(questionWords(agentQuestions(store.questionsOf(asked.id))[0]!)).toBe(`Q1 ${q.key} sent: skipped`);
});

test("read_thread names a question answered in the person's reply with the reply and the quote", () => {
  const line = questionWords({ q: 2, key: "q-1", state: "answered_in_reply", answer: null, answered_in_reply: { reply: "msg_r", quote: "keep Jenkins for a week" } } as never);
  expect(line).toBe('Q2 q-1 answered in the person\'s reply msg_r: "keep Jenkins for a week"');
});

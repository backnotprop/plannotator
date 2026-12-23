/**
 * An agent's command that removes an agent from a thread or adds the thread to Priority keeps who did it (`by`), so
 * the window never says the person did. What can regress: the `by` dropped on the removal or on the Priority add (also
 * across a restart, priority.json), or a person's own add left reading as the agent's.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BY = { host: "codex", session: "ses_codex", name: "Codex", computer: "Mini" };
const agent = (host: string, session: string) => ({ kind: "agent" as const, host, session, name: null });

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-agent-by-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "billing-svc", root: "/work/billing-svc" });
  const asked = store.sendMessage({ project_id: project.id, author: agent("claude-code", "ses_api"), subject: "Stripe 409s", body: "Refunds answer 409.", wakes: true }).message;
  const add = store.sendReply(asked.id, { idempotency_key: "add", words: "@Codex look too.", tags: [{ host: "codex", session: "ses_hooks", label: "Codex", wakes: true, joined: true }] }).reply;
  store.sendMessage({ project_id: project.id, author: agent("codex", "ses_hooks"), reply_to: add.id, body: "Retries reuse the key.", wakes: true });
  return { dir, store, thread: asked.thread_id };
}

describe("an agent's command keeps who did it", () => {
  test("a removal by command names the agent; the person's names no one", () => {
    const { store, thread } = world();
    expect(store.removeFromThread(thread, "ses_hooks", BY).removal.by).toEqual(BY);
    store.undoRemoveFromThread(thread, "ses_hooks");
    expect(store.removeFromThread(thread, "ses_hooks").removal.by).toBeUndefined();
  });

  test("a Priority add by command names the agent, across a restart; the person's own add makes it theirs", () => {
    const { dir, store, thread } = world();
    store.setPriority(thread, true, BY);
    expect(InboxStore.open(dir).priorities().threads.find((e) => e.thread_id === thread)?.by).toEqual(BY);
    store.setPriority(thread, true);
    expect(store.priorities().threads.find((e) => e.thread_id === thread)?.by).toBeUndefined();
    // An agent adding a thread the person already added leaves it the person's.
    store.setPriority(thread, true, BY);
    expect(store.priorities().threads.find((e) => e.thread_id === thread)?.by).toBeUndefined();
  });
});

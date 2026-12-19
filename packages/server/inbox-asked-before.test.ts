/**
 * The send-time check on a real store: a question asked again in its thread, and a merge after the person approved
 * how it looks, are answered from the thread instead of posted; anything it cannot be sure of is asked.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRef, type InboxThreadPullRef } from "@plannotator/core/inbox-thread-pulls";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { askedBefore } from "./inbox-asked-before";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-asked-before-"));
  dirs.push(dir);
  const store = InboxStore.open(join(dir, "store"));
  const project = store.ensureProject({ name: "harbor", root: dir });
  const agent = { kind: "agent" as const, host: "codex", session: "ses_a", name: null };
  const send = (body: string, reply_to?: string) => store.sendMessage({ project_id: project.id, author: agent, body, ...(reply_to ? { reply_to } : { subject: "Header" }) }).message;
  const answer = (messageId: string, selected: string) => {
    const q = store.questionsOf(messageId)[0]!;
    const saved = store.savePicks(messageId, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [selected] } }], { unsentOnly: true });
    store.sendReply(messageId, { idempotency_key: `answer-${messageId}`, questions: [{ key: q.key, revision: saved[0]!.revision }] });
  };
  return { dir, store, send, answer };
}

const ask = (prompt: string, ...choices: string[]) => [":::question", prompt, "", ...choices.map((c) => `- [ ] ${c}`), ":::"].join("\n");

describe("the send-time check", () => {
  test("the same question again in its thread: where it is open, then its answer; another question is posted", async () => {
    const { dir, store, send, answer } = world();
    const first = send(ask("Which cache size?", "1 GB", "4 GB"));
    const again = ask("which cache size", "4 GB", "1 GB");
    const open = await askedBefore({ store }, first.thread_id, again, dir);
    expect(open).toMatchObject({ kind: "repeat", questions: [`${first.id}/${store.questionsOf(first.id)[0]!.key}`] });
    expect(open!.text).toContain("still open");
    answer(first.id, "4 GB");
    expect((await askedBefore({ store }, first.thread_id, again, dir))!.text).toContain("was answered");
    expect((await askedBefore({ store }, first.thread_id, again, dir))!.text).toContain("4 GB");
    expect(await askedBefore({ store }, first.thread_id, ask("Which region?", "us", "eu"), dir)).toBeNull();
    // A message with more to say than its question is posted.
    expect(await askedBefore({ store }, first.thread_id, `${"The run finished; here is what changed. ".repeat(12)}\n\n${again}`, dir)).toBeNull();
  });

  test("a merge after the person approved the look: carried when only tests, docs or CI changed, asked when the screen did", async () => {
    const { dir, store, send, answer } = world();
    writeFileSync(join(dir, "compact.png"), "compact-bytes");
    writeFileSync(join(dir, "tall.png"), "tall-bytes");
    const look = send(ask("Which header?", "A · Compact — ![Compact](compact.png) first product shows", "B · Tall — ![Tall](tall.png) more room"));
    answer(look.id, "A · Compact — first product shows".split(" — ")[0]!);
    const merge = ask("Merge the compact header?", "Yes, merge it", "Not yet");
    // No PR on the thread: it can't tell, so it is asked.
    expect(await askedBefore({ store, changedSince: async () => [] }, look.thread_id, merge, dir)).toBeNull();
    store.changeThreadPulls({ thread_id: look.thread_id, add: [parseInboxThreadPullRef("acme/harbor#12") as InboxThreadPullRef], by: { kind: "person" } });
    store.setThreadPullState(look.thread_id, store.threadPulls(look.thread_id)[0]!.pull, { state: "open", title: "Compact header", base: "main", head: "compact" });
    const since: string[] = [];
    const changed = (files: string[] | null) => async (_pull: unknown, at: string) => (since.push(at), files);
    const carried = await askedBefore({ store, changedSince: changed(["packages/inbox/header.test.tsx", "docs/header.md"]) }, look.thread_id, merge, dir);
    expect(carried).toMatchObject({ kind: "look" });
    expect(carried!.text).toContain("go ahead without asking");
    expect(since[0]).toBe(store.questionsOf(look.id)[0]!.picked_at!);
    expect(await askedBefore({ store, changedSince: changed(["packages/inbox/Header.tsx"]) }, look.thread_id, merge, dir)).toBeNull();
    expect(await askedBefore({ store, changedSince: changed(null) }, look.thread_id, merge, dir)).toBeNull();
    // A picture it shows must be one they approved, byte for byte.
    expect(await askedBefore({ store, changedSince: changed([]) }, look.thread_id, `${merge}\n\n![Compact](compact.png)`, dir)).toMatchObject({ kind: "look" });
    writeFileSync(join(dir, "compact-v2.png"), "changed-bytes");
    expect(await askedBefore({ store, changedSince: changed([]) }, look.thread_id, `${merge}\n\n![Compact](compact-v2.png)`, dir)).toBeNull();
  });

  test("a look the person turned down carries nothing", async () => {
    const { dir, store, send, answer } = world();
    writeFileSync(join(dir, "a.png"), "a");
    const look = send(ask("Is this the toolbar?", "Yes, like this — ![Toolbar](a.png) as built", "Change something"));
    answer(look.id, "Change something");
    store.changeThreadPulls({ thread_id: look.thread_id, add: [parseInboxThreadPullRef("acme/harbor#13") as InboxThreadPullRef], by: { kind: "person" } });
    store.setThreadPullState(look.thread_id, store.threadPulls(look.thread_id)[0]!.pull, { state: "open", title: null, base: null, head: null });
    expect(await askedBefore({ store, changedSince: async () => [] }, look.thread_id, ask("Merge the toolbar?", "Yes", "Not yet"), dir)).toBeNull();
  });
});

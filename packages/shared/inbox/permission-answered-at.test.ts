/**
 * `permissionAnsweredAt` is kept with the thread's summary and every launch's line reads it each second: over made-up
 * changes, thread evictions included, it always says what reading the whole thread says. Stale, a launch the person
 * just answered would show their own prompt as "waiting in Terminal".
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function random(seed: number) {
  let s = seed;
  return (n: number) => (s = (s * 48_271) % 2_147_483_647) % n;
}

test("the kept answer time is the one a whole read of the thread finds", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-permission-answered-"));
  dirs.push(dir);
  let clock = Date.parse("2026-11-20T15:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date(clock) });
  const project = store.ensureProject({ name: "repo", root: dir });
  const threads = [0, 1, 2].map((i) => store.startPersonThread({ project_id: project.id, body: "Go.", to: { host: "claude-code", session: `s${i}` }, idempotency_key: `t${i}`, thread_name: `t${i}` }).message.id);
  const whole = (threadId: string) => {
    let latest: number | null = null;
    for (const id of store.threadMessageIds(threadId)) {
      if (!store.message(id)!.author.session?.startsWith("perm:")) continue;
      for (const q of store.questionsOf(id)) if (q.state === "sent" && q.sent_reply_id) latest = Math.max(latest ?? 0, Date.parse(store.message(q.sent_reply_id)!.created_at));
    }
    return latest;
  };
  const next = random(7);
  let answered = 0;
  for (let step = 0; step < 400; step++) {
    clock += 1_000;
    const i = next(3);
    const threadId = threads[i]!;
    const open = store.threadMessageIds(threadId).filter((id) => store.questionsOf(id).some((q) => q.state === "open" || q.state === "picked"));
    const op = next(6);
    if (op === 0) store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `perm:s${i}`, name: null }, permission: true, body: ":::question\nAllow?\n\n- [ ] Allow once\n- [ ] Deny\n:::", reply_to: threadId, idempotency_key: `k${step}` });
    else if (op === 1) store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `s${i}`, name: null }, body: "Step.", reply_to: threadId, idempotency_key: `k${step}` });
    else if (op === 2) store.resolveThread(threadId, next(2) === 0, "person");
    else if (op === 3) store.sweepThreads({ pressure: true });
    else if (open.length > 0) {
      const id = open[next(open.length)]!;
      const q = store.questionsOf(id)[0]!;
      const [saved] = store.savePicks(id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Deny"] } }]);
      if (op === 4) {
        store.sendReply(id, { idempotency_key: `k${step}`, questions: [{ key: q.key, revision: saved!.revision }] });
        answered++;
      }
    }
    for (const one of threads) expect(store.permissionAnsweredAt(one)).toBe(whole(one));
  }
  expect(answered).toBeGreaterThan(20);
});

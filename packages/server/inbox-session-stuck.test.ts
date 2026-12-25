/**
 * "Delivered, but it hasn't answered" (core inbox-session-stuck.ts): the owner's report (2026-12-11) was a reply that
 * read "Delivered to Claude Code" for minutes while the session sat idle after a safety classifier stopped its turn,
 * and never answered. The thread's row now says so (`session_stuck`), from the `refused_at` its connection sends.
 * The failures these guard: a refused session not said (the stop before or after the reply went in), a session that
 * is working or that finished normally said stuck (a false alarm), the windows not reading the list again when time
 * alone makes it so (the presence signature, `sessions` on `event: deliveries`), an answer in the thread not clearing
 * it, and an agent's read_thread not carrying it. A real store in a temp folder, the sessions with an injected clock.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_STUCK_REFUSED_MS } from "@plannotator/core/inbox-session-stuck";
import { INBOX_REFUSED_AT_FIELD, INBOX_SESSION_LIVE_MS } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_ASKER_GRACE_MS, INBOX_ASKER_RESTART_GRACE_MS, createInboxLiveSessions } from "./inbox-sessions";
import { agentThreadRow } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSION = "ses_1";

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-stuck-"));
  roots.push(dir);
  let now = Date.parse("2026-12-11T15:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const live = createInboxLiveSessions({ store, serverSession: "s", resolveRoot: async (path: string) => path, now: () => now });
  store.setDeliveryPresence({ connection: live.deliveryConnectionOf, askerLive: live.askerLive, sessionStuck: live.sessionStuck });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: SESSION, name: null }, body: "Which region?", wakes: true }).message;
  const poll = async (body: Record<string, unknown>) => (await live.pollStarted(SESSION, "claude-code", { project_path: "/work/harbor", ...body }))();
  const state = (body: Record<string, unknown>) => live.stateChanged(SESSION, "claude-code", { type: "state", ...body });
  /** The person replies and the session's connection takes it as a turn, as the bridge's `delivered` does. */
  const deliver = () => {
    const reply = store.sendReply(asked.id, { words: "eu-west.", idempotency_key: `k${now}` }).reply!;
    live.tookItem(SESSION, reply.id);
    store.recordDelivery(reply.id, { host: "claude-code", session: SESSION });
    return reply;
  };
  /** Time passes while the session's connection polls as it does (every 20 s here), each poll saying `body`. */
  const polling = async (ms: number, body: () => Record<string, unknown>) => {
    for (let left = ms; left > 0; left -= 20_000) {
      now += Math.min(20_000, left);
      await poll(body());
    }
  };
  const row = () => store.listRow(asked.thread_id);
  const stuck = () => row()?.session_stuck?.kind ?? null;
  return { store, live, asked, poll, state, deliver, polling, row, stuck, at: () => now, pass: (ms: number) => void (now += ms) };
}

test("the owner's case: a safety check stopped the last turn, the reply goes in, no turn starts: refused, with plain words", async () => {
  const w = world();
  await w.poll({ busy: true });
  w.pass(60_000);
  // The classifier stops the turn: the session rests, and says so on every poll after.
  const stoppedAt = w.at();
  const resting = () => ({ busy: false, idle_since: stoppedAt, [INBOX_REFUSED_AT_FIELD]: stoppedAt });
  w.state(resting());
  await w.polling(9 * 60_000, resting);
  // Not before a reply waits on it.
  expect(w.stuck()).toBeNull();
  const reply = w.deliver();
  await w.polling(INBOX_STUCK_REFUSED_MS - 5_000, resting);
  expect(w.stuck()).toBeNull();
  const before = w.live.presenceSignature();
  await w.polling(10_000, resting);
  expect(w.row()?.session_stuck).toMatchObject({ kind: "refused", message_id: reply.id, session: SESSION, host: "claude-code", since: new Date(stoppedAt).toISOString() });
  // Time alone made it so: the windows are told to read the list again (`sessions`).
  expect(w.live.presenceSignature()).not.toBe(before);
  // An agent (a coordinator's script) reads it with the words the person reads.
  const agentRow = agentThreadRow(w.store, w.row()!, null);
  expect(agentRow.stuck?.kind).toBe("refused");
  expect(agentRow.stuck?.text).toContain("a safety check stopped its last turn");
  // The person types in its terminal and it goes on: no longer stuck.
  w.state({ busy: true });
  expect(w.stuck()).toBeNull();
});

test("the turn that took the reply was stopped by a safety check: refused, once it rested a moment", async () => {
  const w = world();
  await w.poll({ busy: false, idle_since: w.at() });
  w.deliver();
  w.pass(1_500);
  w.state({ busy: true });
  w.pass(20_000);
  w.state({ busy: false, idle_since: w.at(), [INBOX_REFUSED_AT_FIELD]: w.at() });
  expect(w.stuck()).toBeNull();
  w.pass(INBOX_STUCK_REFUSED_MS);
  expect(w.stuck()).toBe("refused");
});

test("no false alarm: a session that is working, ended its turn normally, or rests without a refusal is never stuck", async () => {
  const w = world();
  await w.poll({ busy: false, idle_since: w.at() });
  w.pass(60_000);
  w.deliver();
  // Resting with no refusal said (an older connection, or a reply it chose to leave): nothing, however long.
  await w.polling(10 * 60_000, () => ({ busy: false, idle_since: w.at() - 60_000 }));
  expect(w.stuck()).toBeNull();
  // A long turn: nothing.
  w.state({ busy: true });
  await w.polling(60 * 60_000, () => ({ busy: true }));
  expect(w.stuck()).toBeNull();
  // It ends normally and chose not to answer in the thread: nothing.
  w.state({ busy: false, idle_since: w.at() });
  await w.polling(10 * 60_000, () => ({ busy: false, idle_since: w.at() }));
  expect(w.stuck()).toBeNull();
});

test("a refused session that stops polling: left to \"Session ended\"", async () => {
  const w = world();
  w.pass(INBOX_ASKER_RESTART_GRACE_MS);
  const stoppedAt = w.at();
  await w.poll({ busy: false, idle_since: stoppedAt, [INBOX_REFUSED_AT_FIELD]: stoppedAt });
  w.deliver();
  w.pass(INBOX_SESSION_LIVE_MS + INBOX_ASKER_GRACE_MS);
  expect(w.stuck()).toBeNull();
});

test("the session answers in the thread: nothing; an archived thread: nothing", async () => {
  const w = world();
  const stoppedAt = w.at();
  const resting = () => ({ busy: false, idle_since: stoppedAt, [INBOX_REFUSED_AT_FIELD]: stoppedAt });
  await w.poll(resting());
  const reply = w.deliver();
  await w.polling(INBOX_STUCK_REFUSED_MS + 5_000, resting);
  expect(w.stuck()).toBe("refused");
  w.store.resolveThread(w.asked.thread_id, true, "person");
  expect(w.stuck()).toBeNull();
  w.store.resolveThread(w.asked.thread_id, false, "person");
  w.store.sendMessage({ project_id: w.asked.project_id, author: { kind: "agent", host: "claude-code", session: SESSION, name: null }, body: "Done.", reply_to: reply.id, wakes: true });
  expect(w.stuck()).toBeNull();
});

/**
 * "Delivered, but it hasn't answered" (core inbox-session-stuck.ts): the owner's report (2026-12-11) was a reply that
 * read "Delivered to Claude Code" for minutes while the session sat idle after a safety classifier stopped its turn,
 * and never answered. The thread's row now says why (`session_stuck`), from what the session's connection says.
 * The failures these guard: a stuck session not said (each way it gets stuck), a session that is working or that
 * finished normally said stuck (a false alarm), the windows not reading the list again when time alone makes it so
 * (the presence signature, `sessions` on `event: deliveries`), an answer in the thread not clearing it, and an agent's read_thread not carrying it.
 * A real store in a temp folder, the sessions with an injected clock: no server.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_STUCK_BUSY_MS, INBOX_STUCK_NO_TURN_MS, INBOX_STUCK_PROMPT_MS, INBOX_STUCK_TURN_END_MS } from "@plannotator/core/inbox-session-stuck";
import { INBOX_BLOCKED_FIELD, INBOX_SESSION_LIVE_MS, INBOX_TURN_END_FIELD } from "@plannotator/shared/inbox/connection";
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
  // The classifier stops the turn: the session rests, and says why on every poll after.
  const stoppedAt = w.at();
  const resting = () => ({ busy: false, idle_since: stoppedAt, [INBOX_TURN_END_FIELD]: { reason: "refusal", at: stoppedAt } });
  w.state(resting());
  await w.polling(9 * 60_000, resting);
  const reply = w.deliver();
  await w.polling(INBOX_STUCK_NO_TURN_MS - 5_000, resting);
  expect(w.stuck()).toBeNull();
  const before = w.live.presenceSignature();
  await w.polling(10_000, resting);
  expect(w.row()?.session_stuck).toMatchObject({ kind: "refused", message_id: reply.id, session: SESSION, host: "claude-code" });
  // Time alone made it so: the windows are told to read the list again (`sessions`).
  expect(w.live.presenceSignature()).not.toBe(before);
  // An agent (a coordinator's script) reads it with the words the person reads.
  const agentRow = agentThreadRow(w.store, w.row()!, null);
  expect(agentRow.stuck?.kind).toBe("refused");
  expect(agentRow.stuck?.text).toContain("a safety check stopped its last turn");
});

test("an older connection (no turn_end): a reply delivered to a resting session that starts no turn reads no_turn", async () => {
  const w = world();
  await w.poll({ busy: false, idle_since: w.at() });
  w.pass(5 * 60_000);
  w.deliver();
  w.pass(INBOX_STUCK_NO_TURN_MS + 1_000);
  await w.poll({ busy: false, idle_since: w.at() - 5 * 60_000 - INBOX_STUCK_NO_TURN_MS - 1_000 });
  expect(w.stuck()).toBe("no_turn");
});

test("working normally is never stuck: a turn that took the reply runs, then ends without answering here", async () => {
  const w = world();
  await w.poll({ busy: false, idle_since: w.at() });
  w.pass(60_000);
  w.deliver();
  w.pass(2_000);
  w.state({ busy: true, idle_since: w.at() - 62_000 });
  w.pass(INBOX_STUCK_BUSY_MS - 60_000);
  await w.poll({ busy: true });
  expect(w.stuck()).toBeNull();
  // A long turn: said quietly as working, never marked on the list.
  w.pass(2 * 60_000);
  await w.poll({ busy: true });
  expect(w.stuck()).toBe("busy");
  // It ends normally and chose not to answer in the thread: nothing, however long.
  w.state({ busy: false, idle_since: w.at() });
  w.pass(60 * 60_000);
  await w.poll({ busy: false, idle_since: w.at() - 60 * 60_000 });
  expect(w.stuck()).toBeNull();
});

test("the turn that took the reply was interrupted: stopped, once it rested a moment", async () => {
  const w = world();
  await w.poll({ busy: false, idle_since: w.at() });
  w.deliver();
  w.pass(1_500);
  w.state({ busy: true });
  w.pass(20_000);
  w.state({ busy: false, idle_since: w.at(), [INBOX_TURN_END_FIELD]: { reason: "aborted", at: w.at() } });
  expect(w.stuck()).toBeNull();
  w.pass(INBOX_STUCK_TURN_END_MS);
  expect(w.stuck()).toBe("stopped");
  // It goes on (the person typed in its terminal): no longer stuck.
  w.state({ busy: true });
  expect(w.stuck()).toBeNull();
});

test("a prompt up in its terminal after the reply went in: permission, after a while", async () => {
  const w = world();
  await w.poll({ busy: false, idle_since: w.at() });
  w.deliver();
  w.pass(2_000);
  w.state({ busy: true, [INBOX_BLOCKED_FIELD]: { kind: "permission" } });
  for (let i = 0; i < INBOX_STUCK_PROMPT_MS / 20_000; i += 1) {
    expect(w.stuck()).toBeNull();
    w.pass(20_000);
    await w.poll({ busy: true, [INBOX_BLOCKED_FIELD]: { kind: "permission" } });
  }
  expect(w.stuck()).toBe("permission");
  // Answered: the turn goes on.
  await w.poll({ busy: true });
  expect(w.stuck()).toBeNull();
});

test("the session stops polling (it ended, or its process is gone): ended, after the grace", async () => {
  const w = world();
  // Past the grace an Inbox that just started gives every session.
  w.pass(INBOX_ASKER_RESTART_GRACE_MS);
  await w.poll({ busy: false, idle_since: w.at() });
  w.deliver();
  w.pass(INBOX_SESSION_LIVE_MS + 1_000);
  expect(w.stuck()).toBeNull();
  w.pass(INBOX_ASKER_GRACE_MS);
  expect(w.stuck()).toBe("ended");
});

test("the session answers in the thread: nothing; an archived thread: nothing", async () => {
  const w = world();
  await w.poll({ busy: false, idle_since: w.at() });
  const reply = w.deliver();
  w.pass(INBOX_STUCK_NO_TURN_MS + 1_000);
  await w.poll({ busy: false, idle_since: w.at() - INBOX_STUCK_NO_TURN_MS - 1_000 });
  expect(w.stuck()).toBe("no_turn");
  w.store.resolveThread(w.asked.thread_id, true, "person");
  expect(w.stuck()).toBeNull();
  w.store.resolveThread(w.asked.thread_id, false, "person");
  w.store.sendMessage({ project_id: w.asked.project_id, author: { kind: "agent", host: "claude-code", session: SESSION, name: null }, body: "Done.", reply_to: reply.id, wakes: true });
  expect(w.stuck()).toBeNull();
});

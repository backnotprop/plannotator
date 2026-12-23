/**
 * The owner's report (2026-12-10): a reply to an idle Claude Code session was not taken for 36 minutes, and the line
 * under it said "Sending to Claude Code…" the whole time. The server's wait clock (`connection.waits`, the
 * "Undelivered N min") ran only while the session was busy, so an idle session's reply had no clock and its line no
 * time limit. Now a reply's clock starts the first time its session is seen live, busy or idle, while it waits; going
 * in by itself (`auto_since`) still starts only on a busy session that can take it mid-turn.
 * A real store in a temp folder, the sessions with an injected clock: no server.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliveryLine, waitInputs } from "@plannotator/core/inbox-delivery-line";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxLiveSessions } from "./inbox-sessions";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-idle-wait-"));
  roots.push(dir);
  let now = Date.parse("2026-12-10T16:42:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const live = createInboxLiveSessions({ store, serverSession: "s", resolveRoot: async (path: string) => path, now: () => now });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_1", name: null }, body: "Which region?", wakes: true }).message;
  const poll = async (body: Record<string, unknown>) => (await live.pollStarted("ses_1", "claude-code", { project_path: "/work/harbor", ...body }))();
  return { store, live, asked, poll, at: () => now, pass: (ms: number) => void (now += ms) };
}

test("a reply waiting on an idle session gets a clock; going in by itself does not start", async () => {
  const { store, live, asked, poll, at, pass } = world();
  await poll({ busy: false, send_now: true });
  const reply = store.sendReply(asked.id, { words: "eu-west.", idempotency_key: "k1" }).reply!;
  live.trackWaits();
  const started = new Date(at()).toISOString();
  const fresh = live.deliverySignature();
  // Its first minute moves nothing; past it, the windows are told (the row turns from Sending to Undelivered).
  pass(30_000);
  expect(live.deliverySignature()).toBe(fresh);
  pass(30_000);
  expect(live.deliverySignature()).not.toBe(fresh);
  pass(9 * 60_000);
  await poll({ busy: false, send_now: true });
  live.trackWaits();
  expect(live.connectionOf("ses_1")?.waits[reply.id]).toEqual({ since: started, auto_since: null, sending_since: started });
  expect(live.waitClockOf("ses_1", reply.id)?.autoSince ?? null).toBeNull();
});

test("the same clock goes on when the session turns busy, and going in by itself starts then", async () => {
  const { store, live, asked, poll, at, pass } = world();
  await poll({ busy: false, send_now: true });
  const reply = store.sendReply(asked.id, { words: "eu-west.", idempotency_key: "k1" }).reply!;
  live.trackWaits();
  const started = new Date(at()).toISOString();
  pass(2 * 60_000);
  await poll({ busy: true, send_now: true });
  live.trackWaits();
  expect(live.connectionOf("ses_1")?.waits[reply.id]).toEqual({ since: started, auto_since: new Date(at()).toISOString(), sending_since: null });
});

test("a reply that waited on a busy turn reads Sending for a minute after the turn ends, then Undelivered for the whole wait", async () => {
  const { store, live, asked, poll, at, pass } = world();
  store.setDeliveryPresence({ connection: live.deliveryConnectionOf, askerLive: () => true, autoSendAfterMs: live.autoSendAfterMs, waitOf: live.waitOf });
  await poll({ busy: true, send_now: false });
  const reply = store.sendReply(asked.id, { words: "eu-west.", idempotency_key: "k1" }).reply!;
  live.trackWaits();
  const started = at();
  // The thread's line and the list row, both read the way the window and the server read them.
  const line = () => {
    const connection = live.connectionOf("ses_1");
    return deliveryLine({ name: "Claude Code", deliveredAt: null, askerEnded: false, wakes: true, sendingNow: false, connection, ...waitInputs(connection, reply.id, reply), now: at() });
  };
  const row = () => store.listRow(asked.id)!.delivery!;
  pass(3 * 60_000);
  expect(line().state).toBe("queued");
  // The turn ends: its session should take it now. It reads Sending, not "has not taken it yet", for the next minute.
  await poll({ busy: false, send_now: false });
  expect(line()).toMatchObject({ state: "sending", text: "Sending to Claude Code…" });
  expect(row()).toMatchObject({ state: "sending", reason: "idle", waiting_since: new Date(started).toISOString() });
  const turned = live.deliverySignature();
  // Its connection keeps polling, idle.
  pass(59_000);
  await poll({ busy: false, send_now: false });
  expect(line()).toMatchObject({ state: "sending", text: "Sending to Claude Code…" });
  expect(row().state).toBe("sending");
  expect(live.deliverySignature()).toBe(turned);
  // A minute after the turn ended, not taken: queued, and the minutes count the whole wait.
  pass(1_000);
  await poll({ busy: false, send_now: false });
  expect(line()).toMatchObject({ state: "queued", text: "Undelivered 4 min · Claude Code has not taken it yet" });
  expect(row()).toMatchObject({ state: "queued", reason: "idle", waiting_since: new Date(started).toISOString() });
  expect(live.deliverySignature()).not.toBe(turned);
});

test("trackWaits batches many sessions in one pendingRepliesFor pass, never drops a due auto-send (including continued and tagged sessions), and never sends twice", async () => {
  const { store, live, poll, at, pass } = world();
  const project = store.listProjects()[0]!;
  // 40 live sessions: mix of busy/idle, tags true/false, plus a continued session pair (ses_old -> ses_new).
  const msgBySession = new Map<string, string>();
  for (let i = 0; i < 40; i++) {
    const session = `ses_many_${i}`;
    const m = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: null }, body: `Q ${i}?`, wakes: true }).message;
    msgBySession.set(session, m.id);
    await (await live.pollStarted(session, "claude-code", { project_path: "/work/harbor", busy: i % 2 === 0, send_now: true, tags: i % 4 !== 0 }))();
  }
  const oldMsg = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_old", name: null }, body: "Old q?", wakes: true }).message;
  await (await live.pollStarted("ses_new", "claude-code", { project_path: "/work/harbor", busy: true, send_now: true, tags: true, continues: ["ses_old"] }))();

  // Direct reply to busy steerable session, direct reply to idle session, direct reply to continued old session,
  // and a tagged reply to a busy tags-capable session vs a busy tags-incapable session.
  const rBusy = store.sendReply(msgBySession.get("ses_many_2")!, { words: "Go.", idempotency_key: "r-busy" }).reply!;
  const rIdle = store.sendReply(msgBySession.get("ses_many_3")!, { words: "Idle.", idempotency_key: "r-idle" }).reply!;
  const rInherited = store.sendReply(oldMsg.id, { words: "Carry on.", idempotency_key: "r-inh" }).reply!;
  const rTagged = store.sendReply(msgBySession.get("ses_many_5")!, { words: "FYI", idempotency_key: "r-tag", tags: [{ host: "claude-code", session: "ses_many_6", name: null, wakes: true }, { host: "claude-code", session: "ses_many_4", name: null, wakes: true }] }).reply!;

  // Spy on pendingReplies vs pendingRepliesFor during trackWaits().
  let singleCalls = 0;
  let batchCalls = 0;
  const origSingle = store.pendingReplies.bind(store);
  const origBatch = store.pendingRepliesFor.bind(store);
  store.pendingReplies = ((...args: Parameters<typeof store.pendingReplies>) => {
    singleCalls += 1;
    return origSingle(...args);
  }) as typeof store.pendingReplies;
  store.pendingRepliesFor = ((...args: Parameters<typeof store.pendingRepliesFor>) => {
    batchCalls += 1;
    return origBatch(...args);
  }) as typeof store.pendingRepliesFor;
  try {
    live.trackWaits();
  } finally {
    store.pendingReplies = origSingle;
    store.pendingRepliesFor = origBatch;
  }

  expect(singleCalls).toBe(0);
  expect(batchCalls).toBeLessThanOrEqual(2);
  expect(live.hasAutoWait("ses_many_2")).toBe(true);
  expect(live.hasAutoWait("ses_many_3")).toBe(false); // idle
  expect(live.hasAutoWait("ses_new")).toBe(true); // inherited from ses_old
  expect(live.hasAutoWait("ses_many_6")).toBe(true); // tags: true
  expect(live.hasAutoWait("ses_many_4")).toBe(false); // tags: false
  expect(live.hasAutoWait("ses_many_10")).toBe(false); // busy, nothing pending

  // Run the exact server auto-send loop before due, when due, and repeatedly after: never drops, never sends twice.
  const runAutoSend = () => {
    live.trackWaits();
    const marked: string[] = [];
    for (const { session, tags } of live.steerableSessions()) {
      if (!live.hasAutoWait(session)) continue;
      for (const owed of [session, ...live.inheritedBy(session)]) {
        for (const m of store.autoSendDue(owed, { afterMs: live.autoSendAfterMs, tags, clockOf: (id) => live.waitClockOf(session, id) })) marked.push(m.id);
      }
    }
    return marked;
  };

  const keepAlive = async () => {
    for (const s of ["ses_many_2", "ses_many_3", "ses_many_4", "ses_many_6", "ses_new"]) {
      await (await live.pollStarted(s, "claude-code", {
        project_path: "/work/harbor",
        busy: s !== "ses_many_3",
        send_now: true,
        tags: s !== "ses_many_4",
        ...(s === "ses_new" ? { continues: ["ses_old"] } : {}),
      }))();
    }
  };

  // Advance to 1 ms before due in 60 s heartbeats so sessions stay live throughout.
  for (let elapsed = 0; elapsed + 60_000 < live.autoSendAfterMs; elapsed += 60_000) {
    pass(60_000);
    await keepAlive();
    expect(runAutoSend()).toEqual([]);
  }
  const rem = live.autoSendAfterMs - (Math.floor((live.autoSendAfterMs - 1) / 60_000) * 60_000) - 1;
  pass(rem);
  await keepAlive();
  expect(runAutoSend()).toEqual([]);

  // Cross the due threshold by 1 ms.
  pass(1);
  await keepAlive();
  const cursorBefore = store.cursor();
  const first = runAutoSend();
  expect(new Set(first)).toEqual(new Set([rBusy.id, rInherited.id, rTagged.id]));
  expect(first).toHaveLength(3);
  expect(store.message(rIdle.id)?.deliver_now_by ?? null).toBeNull();
  expect(store.message(rBusy.id)?.deliver_now_by).toBe("auto");
  expect(store.message(rInherited.id)?.deliver_now_by).toBe("auto");
  expect(store.message(rTagged.id)?.tags?.find((t) => t.session === "ses_many_6")?.deliver_now_by).toBe("auto");
  expect(store.message(rTagged.id)?.tags?.find((t) => t.session === "ses_many_4")?.deliver_now_by ?? null).toBeNull();
  expect(store.cursor()).toBe(cursorBefore + 3);

  // Repeated sweeps later must never mark any message a second time.
  pass(60_000);
  await keepAlive();
  expect(runAutoSend()).toEqual([]);
  expect(store.cursor()).toBe(cursorBefore + 3);
  expect(at()).toBeGreaterThan(0);
  void poll;
});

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

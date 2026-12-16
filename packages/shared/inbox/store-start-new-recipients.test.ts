/**
 * A reply's "Start a new one" session before it started (still starting, or its start failed): its joined tag holds
 * the launch's placeholder (`launch:<id>`, core's `inboxUnstartedJoin`) and is no recipient and no thread session.
 * What this catches: the Sent row's tick never settling while that reply is the thread's last ("1 of 2 delivered ·
 * Claude Code queued" for a session that may never start), and the row's sessions counting it; and, once it started,
 * the new session not awaited or not counted. Proved on a real store in a temp dir.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor, InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const OWNER: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_owner", name: null };
const LAUNCH: InboxLaunchRecord = { id: "lch_1", agent: "claude-code", session_ref: null, folder: "/work/billing-api", scratch: false, started_at: "2026-11-23T09:00:00.000Z" };

/** The owner asked; the person's reply to it ticked "Start a new one"; the owner took the reply. */
function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-start-new-recipients-"));
  roots.push(dir);
  let tick = Date.parse("2026-11-23T09:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((tick += 1000)) });
  const project = store.ensureProject({ name: "billing-api", root: "/work/billing-api" });
  const asked = store.sendMessage({ project_id: project.id, author: OWNER, body: "Should the retry queue keep its order?", wakes: true }).message;
  const { reply } = store.sendReply(asked.id, { idempotency_key: "k1", words: "Keep it.", add_launch: { launch: LAUNCH, to: { host: "claude-code", session: `launch:${LAUNCH.id}` }, label: "Claude Code" } });
  store.recordDelivery(reply.id, { host: OWNER.host!, session: OWNER.session! });
  return { store, thread: asked.thread_id, reply };
}

for (const failed of [false, true]) {
  test(`${failed ? "its start failed" : "still starting"}: the Sent row goes to the owner alone and settles once the owner has it; one session`, () => {
    const { store, thread, reply } = world();
    if (failed) store.settleLaunch(reply.id, { error: { code: "failed", text: "It did not start.", at: "2026-11-23T09:01:00.000Z" } });
    const row = store.listRow(thread)!;
    expect(row.sent!.recipients?.map((r) => r.session)).toEqual(["ses_owner"]);
    expect(row.sent!.checked_at).toBeString();
    expect(row.participants ?? []).toEqual([]);
  });
}

test("once it started, its session is a recipient the tick waits for, and the thread's second session", () => {
  const { store, thread, reply } = world();
  store.settleLaunch(reply.id, { to: { host: "claude-code", session: "ses_new" }, session_ref: "ref" });
  const row = store.listRow(thread)!;
  expect(row.sent!.recipients?.map((r) => [r.session, r.owner, r.delivered_at !== null])).toEqual([
    ["ses_owner", true, true],
    ["ses_new", false, false],
  ]);
  expect(row.sent!.checked_at).toBeNull();
  expect(row.participants?.map((p) => p.session)).toEqual(["ses_owner", "ses_new"]);
});

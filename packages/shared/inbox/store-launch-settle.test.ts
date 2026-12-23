/**
 * What is written to an agent while it starts is addressed to its launch's placeholder (`launch:<id>`), which no
 * session ever polls. What regresses if this fails: those words never reach the agent, or reach it twice.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const LAUNCH = "lch_01JZ0000000000000000000000";
const PLACEHOLDER = { host: "claude-code", session: `launch:${LAUNCH}` };
const SESSION = { host: "claude-code", session: "ses_real" };
const NOTE = { coordinator: "coo_1", name: "Release week", host: "claude-code", kind: "tell" as const };

function starting() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-launch-settle-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "app", root: "/work/app" });
  const root = store.startPersonThread({
    project_id: project.id,
    body: "Fix the login test.",
    to: PLACEHOLDER,
    idempotency_key: "first",
    launch: { id: LAUNCH, agent: "claude-code", session_ref: null, session: null, folder: "/work/app", scratch: false, started_at: new Date().toISOString() },
  }).message;
  const reply = (words: string) => store.sendReply(root.id, { words, idempotency_key: words }).reply;
  const tell = (body: string) => store.tellAsCoordinator(root.id, { body, to: PLACEHOLDER, coordinator_note: NOTE })!;
  const waiting = () => store.pendingReplies(SESSION.session).map((m) => m.id);
  return { dir, store, root, reply, tell, waiting };
}

test("what the person and a coordinator wrote while it started waits for the session, in order, once each, a restart included", () => {
  const { dir, store, root, reply, tell, waiting } = starting();
  const ids = [root.id, reply("Also the logout test.").id, tell("Use the new fixture.").id];
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  expect(waiting()).toEqual(ids);
  expect(store.pendingReplies(PLACEHOLDER.session)).toEqual([]);
  expect(InboxStore.open(dir).pendingReplies(SESSION.session).map((m) => m.id)).toEqual(ids);

  for (const id of ids) store.recordDelivery(id, SESSION);
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref", not_full: true });
  expect(waiting()).toEqual([]);
  expect(ids.map((id) => store.message(id)!.delivery?.state)).toEqual(["delivered", "delivered", "delivered"]);
});

test("a start that failed keeps them for its Try again", () => {
  const { store, root, tell, waiting } = starting();
  const before = tell("Use the new fixture.");
  store.settleLaunch(root.id, { error: { code: "failed", text: "It stopped.", at: new Date().toISOString() } });
  const after = tell("And the old one goes.");
  expect(waiting()).toEqual([]);
  store.settleLaunch(root.id, { error: null });
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  expect(waiting()).toEqual([root.id, before.id, after.id]);
});

test("one taken back while it started never goes; one written for another session stays that session's", () => {
  const { store, root, reply, waiting } = starting();
  const taken = reply("Never mind this.");
  store.takeBack(taken.id);
  const other = store.tellAsCoordinator(root.id, { body: "For the reviewer.", to: { host: "codex", session: "ses_other" }, coordinator_note: NOTE })!;
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  expect(waiting()).toEqual([root.id]);
  expect(store.pendingReplies("ses_other").map((m) => m.id)).toEqual([other.id]);
});

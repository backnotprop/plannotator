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

test("a new session in place of one whose conversation was lost: what waits moves to it in order, a coordinator's words too, and the old id is kept", () => {
  const { dir, store, root } = starting();
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  store.recordDelivery(root.id, SESSION);
  const NEW = { host: "claude-code", session: "ses_new" };
  const wrote = store.sendMessage({ author: { kind: "agent", host: "claude-code", name: "Claude Code", session: SESSION.session }, body: "Done.", reply_to: root.id, idempotency_key: "done", wakes: true } as never).message;
  const plain = store.sendReply(wrote.id, { words: "And the logout test.", idempotency_key: "plain" }).reply;
  const told = store.tellAsCoordinator(root.id, { body: "Use the new fixture.", to: SESSION, coordinator_note: NOTE })!;
  const last = store.sendReply(wrote.id, { words: "Then stop.", idempotency_key: "last" }).reply;
  // One on its way to the old one holds all after it.
  store.handover.hand(told, SESSION.session, "test");
  store.settleLaunch(root.id, { to: NEW, session_ref: "new", lost: true });
  expect(store.pendingReplies(NEW.session).map((m) => m.id)).toEqual([plain.id]);
  store.handover.giveBack(told.id, SESSION.session);
  store.moveFromLost(root.id);
  const again = InboxStore.open(dir);
  expect(again.pendingReplies(NEW.session).map((m) => m.id)).toEqual([plain.id, told.id, last.id]);
  expect(again.pendingReplies(SESSION.session)).toEqual([]);
  expect(again.message(root.id)!.launch!.lost_sessions).toEqual([SESSION.session]);
  expect(again.startedOverFor(again.message(told.id)!)?.id).toBe(root.id);
  expect(again.threadOwner(root.id)?.session).toBe(NEW.session);
});

test("the person gave the thread to another agent since: an answer to what the lost one wrote reaches the new one, and the thread stays with the other", () => {
  const { store, root } = starting();
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  store.recordDelivery(root.id, SESSION);
  const wrote = store.sendMessage({ author: { kind: "agent", host: "claude-code", name: "Claude Code", session: SESSION.session }, body: "Done.", reply_to: root.id, idempotency_key: "done", wakes: true } as never).message;
  store.settleLaunch(root.id, { to: { host: "claude-code", session: "ses_new" }, session_ref: "new", lost: true });
  const OTHER = { host: "codex", session: "ses_other" };
  store.sendReply(wrote.id, { words: "Take this over.", idempotency_key: "over", to: OTHER, took_over: true } as never);
  expect(store.threadOwner(root.id)?.session).toBe(OTHER.session);
  const late = store.sendReply(wrote.id, { words: "And one more thing.", idempotency_key: "late" }).reply;
  store.moveFromLost(root.id);
  expect(store.pendingReplies("ses_new").map((m) => m.id)).toEqual([late.id]);
  expect(store.threadOwner(root.id)?.session).toBe(OTHER.session);
});

test("the lost session was tagged in a thread of another agent and had not read it: the tag goes to the new one, once, and that thread keeps its agent", () => {
  const { dir, store, root } = starting();
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  store.recordDelivery(root.id, SESSION);
  const OTHER = { host: "codex", session: "ses_other" };
  const elsewhere = store.sendMessage({ author: { kind: "agent", host: "codex", name: "Codex", session: OTHER.session }, project_id: store.message(root.id)!.project_id, subject: "Review", body: "Reviewed.", idempotency_key: "review", wakes: true } as never).message;
  const tagged = store.sendReply(elsewhere.id, { words: "Look at this too.", idempotency_key: "tag", tags: [{ ...SESSION, label: "Claude Code", wakes: true }] } as never).reply;
  expect(store.pendingReplies(SESSION.session).map((m) => m.id)).toEqual([tagged.id]);
  const NEW = { host: "claude-code", session: "ses_new" };
  store.settleLaunch(root.id, { to: NEW, session_ref: "new", lost: true });
  const again = InboxStore.open(dir);
  expect(again.pendingReplies(SESSION.session)).toEqual([]);
  expect(again.pendingReplies(NEW.session).map((m) => m.id)).toEqual([tagged.id]);
  expect(again.message(tagged.id)!.tags!.map((t) => [t.session, t.label])).toEqual([[NEW.session, "Claude Code"]]);
  expect(again.pendingReplies(OTHER.session).map((m) => m.id)).toEqual([tagged.id]);
  expect(again.threadOwner(elsewhere.thread_id)?.session).toBe(OTHER.session);
  again.recordDelivery(tagged.id, NEW);
  expect(again.pendingReplies(NEW.session)).toEqual([]);
});

test("the lost session is tagged in its own thread, now another agent's: the tag goes to the new one, a later tag of the old id too, and the thread keeps its agent", () => {
  const { store, root } = starting();
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  store.recordDelivery(root.id, SESSION);
  const OTHER = { host: "codex", session: "ses_other" };
  store.sendReply(root.id, { words: "Take this over.", idempotency_key: "over", to: OTHER, took_over: true } as never);
  const ask = (words: string) => store.sendReply(root.id, { words, idempotency_key: words, to: OTHER, tags: [{ ...SESSION, wakes: true }] } as never).reply;
  const tagged = ask("Both of you, look at this.");
  expect(store.pendingReplies(SESSION.session).map((m) => m.id)).toEqual([tagged.id]);
  const NEW = { host: "claude-code", session: "ses_new" };
  store.settleLaunch(root.id, { to: NEW, session_ref: "new", lost: true });
  const later = ask("And at this.");
  store.moveFromLost(root.id);
  store.moveFromLost(root.id);
  expect(store.pendingReplies(SESSION.session)).toEqual([]);
  expect(store.pendingReplies(NEW.session).map((m) => m.id)).toEqual([tagged.id, later.id]);
  expect(store.message(later.id)!.tags!.map((t) => t.session)).toEqual([NEW.session]);
  expect(store.threadOwner(root.id)?.session).toBe(OTHER.session);
});

test("a message its limit refused waits for the new session as any other, which is told that the thread began before it", () => {
  const { store, root } = starting();
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  store.recordDelivery(root.id, SESSION);
  const next = store.sendReply(root.id, { words: "And the lint.", idempotency_key: "lint" }).reply;
  const at = store.recordDelivery(next.id, SESSION)!.delivery!.at;
  const pause = { id: "wait", host: "claude-code" as const, session: SESSION.session, items: [{ id: next.id, at }], phase: "sending" as const, since: at, resets_at: null };
  store.settleLaunch(root.id, { limit_pause: pause });
  store.sendAgain(next.id, SESSION.session, "wait");
  store.settleLaunch(root.id, { to: { host: "claude-code", session: "ses_new" }, session_ref: "new", lost: true });
  expect(store.pendingReplies("ses_new").map((m) => m.id)).toEqual([next.id]);
  expect(store.message(root.id)!.launch!.limit_pause).toBeUndefined();
  expect(store.continuesThread(store.message(next.id)!)).toBe(true);
});

test("an answer in another thread the lost session wrote in: the new one is told that it has not seen that thread, until it writes there", () => {
  const { store, root } = starting();
  store.settleLaunch(root.id, { to: SESSION, session_ref: "ref" });
  store.recordDelivery(root.id, SESSION);
  const project_id = store.message(root.id)!.project_id;
  const write = (session: string, over: object) => store.sendMessage({ author: { kind: "agent", host: "claude-code", name: "Claude Code", session }, body: "Which one?", wakes: true, ...over } as never).message;
  const asked = write(SESSION.session, { project_id, subject: "Side question", idempotency_key: "side" });
  const answer = store.sendReply(asked.id, { words: "The first.", idempotency_key: "first" }).reply;
  store.settleLaunch(root.id, { to: { host: "claude-code", session: "ses_new" }, session_ref: "new", lost: true });
  const moved = store.message(answer.id)!;
  expect(moved.to?.session).toBe("ses_new");
  expect(store.startedOverFor(moved)?.id).toBe(root.id);
  write("ses_new", { reply_to: asked.id, idempotency_key: "read" });
  expect(store.startedOverFor(moved)).toBeNull();
});

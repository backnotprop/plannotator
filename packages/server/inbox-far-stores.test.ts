/**
 * Multiple Inboxes, linked computers: a thread held in an Inbox other than the first is read through the door
 * (`agent-read`), its far-tagged agent is sent its wake, and that agent's delivery is recorded there (no Inbox
 * running, the linked computer a stand-in). What can regress: a far read that answers "No thread" for a second Inbox's
 * thread; a person's reply there that never wakes the agent tagged on the other computer; a delivery refused.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { writeInboxMarkup } from "@plannotator/shared/inbox/markups";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxFarTags, FAR_WAKE_ROUTE, TAG_ACROSS_MARK } from "./inbox-far-tags";
import { agentFileDoorAnswer, agentReadDoorAnswer } from "./inbox-far-read";
import { agentThreadsDoorAnswer } from "./inbox-far-find";
import type { PeerLink } from "./inbox-peer-link";

// A 1x1 PNG: a drawing must be an image by its bytes.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01KWRP5555555555555555555Z";
const STUDIO = `ibx_01JZ${"0".repeat(20)}S1`;
const LAPTOP = `ibx_01JZ${"0".repeat(20)}A1`;
const FAR = "ses_far_agent";
const OWNER: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_owner", name: null };
const laptopAgent = { session: FAR, host: "claude-code", kind: "live", name: null, project: null, started_at: "2026-11-30T09:00:00.000Z", last_at: "2026-11-30T09:10:00.000Z", busy: false, idle_since: null, taggable: true };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "api", root: "/work/api" });
  const asked = box.sendMessage({ project_id: project.id, author: OWNER, subject: "Retry queue", body: "Should the retry queue keep its order?", wakes: true }).message;
  return { stores, box, asked };
}

test("a person's reply in a second Inbox's thread wakes the agent tagged on a linked computer, and its delivery is recorded there", async () => {
  const w = world();
  const laptop = { id: LAPTOP, state: "online", list: { marks: [TAG_ACROSS_MARK] }, request: async () => Response.json({ sessions: [laptopAgent] }) } as unknown as PeerLink;
  const held: { machine: string; route: string; body: Record<string, unknown> }[] = [];
  const keys = new Set<string>();
  const far = createInboxFarTags({
    store: w.stores.first,
    stores: w.stores,
    selfId: () => STUDIO,
    selfName: () => "Studio",
    peers: () => [laptop],
    nameOf: () => "Laptop",
    holdWrite: (machine, route, body) => {
      held.push({ machine, route, body });
      keys.add(String(body.idempotency_key));
      return Promise.resolve(null);
    },
    heldWrite: (key) => (keys.has(key) ? ({ key } as never) : null),
    commandFor: (reply) => ({ type: "reply", id: reply.id, thread_id: reply.thread_id, reply_to: reply.reply_to, subject: "Retry queue", body: reply.body, url: "http://studio/#thread" }),
    sendAs: async () => ({ text: "", structured: {} }),
    ownSession: () => false,
  });
  await far.rows(w.asked.thread_id, null, new Set());
  const tag = far.targets([{ session: FAR, machine: LAPTOP }], () => [])[0]!;
  const reply = w.box.sendReply(w.asked.id, { idempotency_key: "k1", words: "Laptop agent: check the order.", tags: [tag] }).reply;
  far.onPersonMessage(reply);
  const wakes = held.filter((h) => h.route === FAR_WAKE_ROUTE);
  expect(wakes.map((h) => [h.machine, h.body.reply_id, h.body.session])).toEqual([[LAPTOP, reply.id, FAR]]);
  expect(far.delivered(LAPTOP, { reply_id: reply.id, session: FAR })).toEqual({ ok: true, delivered: true, reply_id: reply.id });
  expect(w.stores.first.changesSince(0)).toEqual([]);
});

test("mid-move, what a far-tagged agent is owed is its holder's: a reply delivered there is not woken again from the stale copy", async () => {
  const w = world();
  const laptop = { id: LAPTOP, state: "online", list: { marks: [TAG_ACROSS_MARK] }, request: async () => Response.json({ sessions: [laptopAgent] }) } as unknown as PeerLink;
  const held: Record<string, unknown>[] = [];
  const keys = new Set<string>();
  const far = createInboxFarTags({
    store: w.stores.first,
    stores: w.stores,
    selfId: () => STUDIO,
    selfName: () => "Studio",
    peers: () => [laptop],
    nameOf: () => "Laptop",
    holdWrite: (_machine, route, body) => {
      if (route === FAR_WAKE_ROUTE) held.push(body);
      keys.add(String(body.idempotency_key));
      return Promise.resolve(null);
    },
    heldWrite: (key) => (keys.has(key) ? ({ key } as never) : null),
    commandFor: (reply) => ({ type: "reply", id: reply.id, thread_id: reply.thread_id, reply_to: reply.reply_to, subject: "Retry queue", body: reply.body, url: "http://studio/#thread" }),
    sendAs: async () => ({ text: "", structured: {} }),
    ownSession: () => false,
  });
  await far.rows(w.asked.thread_id, null, new Set());
  const tag = far.targets([{ session: FAR, machine: LAPTOP }], () => [])[0]!;
  // The thread moved to the first Inbox, then back to the second with a crash right after the copy: in both stores, held by the second.
  w.stores.moveThread(w.asked.thread_id, INBOX_FIRST_ID);
  const first = w.stores.first.sendReply(w.asked.id, { idempotency_key: "k1", words: "Laptop agent: check the order.", tags: [tag] }).reply;
  expect(() => w.stores.moveThread(w.asked.thread_id, BOX, { fault: (stage) => { if (stage === "copied") throw new Error("crash"); } })).toThrow("crash");
  expect(w.stores.forThread(w.asked.thread_id)).toBe(w.box);
  // The agent took the first reply where it is held now; the first Inbox's stale copy still reads it owed.
  expect(far.delivered(LAPTOP, { reply_id: first.id, session: FAR })).toEqual({ ok: true, delivered: true, reply_id: first.id });
  expect(w.stores.first.pendingReplies(FAR, { tags: true }).map((m) => m.id)).toEqual([first.id]);
  const next = w.box.sendReply(w.asked.id, { idempotency_key: "k2", words: "And keep the log.", tags: [tag] }).reply;
  far.onPersonMessage(next);
  // The new reply's wake goes out once; the delivered one is neither woken again nor said twice.
  expect(held.map((body) => body.reply_id)).toEqual([next.id]);
});

test("a linked computer's read of a second Inbox's thread answers that thread", async () => {
  const w = world();
  const url = new URL(`http://studio/agent-read?thread_id=${w.asked.thread_id}`);
  const response = agentReadDoorAnswer({ store: w.stores.first, stores: w.stores, stepsOn: () => false } as never, url);
  expect(response.status).toBe(200);
  expect(((await response.json()) as { thread_id: string }).thread_id).toBe(w.asked.thread_id);
});

test("a person's drawing in a second Inbox's thread is listed by a linked computer's read and its bytes fetched", async () => {
  const w = world();
  // A drawing is written in the first Inbox's folder whichever Inbox holds the thread (/api/inbox/markups).
  const drawing = writeInboxMarkup(w.stores.first.dir, PNG);
  const reply = w.box.sendReply(w.asked.id, { idempotency_key: "d1", words: "See my drawing.", feedback: `**Attached images:**\n- [demo-markup] \`${drawing.path}\`\n` }).reply;
  const host = { store: w.stores.first, stores: w.stores, stepsOn: () => false } as never;
  const read = await agentReadDoorAnswer(host, new URL(`http://studio/agent-read?thread_id=${w.asked.thread_id}`)).json();
  const message = read.result.thread.messages.find((m: { id: string }) => m.id === reply.id);
  expect((message.files ?? []).map((f: { name: string; path: string }) => [f.name, f.path])).toEqual([[drawing.name, drawing.path]]);
  const file = await agentFileDoorAnswer(w.stores.first, new URL(`http://studio/agent-file?message_id=${reply.id}&file=${drawing.name}`), host);
  expect(file.status).toBe(200);
  expect(Buffer.from(await file.arrayBuffer()).equals(PNG)).toBe(true);
});

test("a linked computer's thread list names a second Inbox's thread, by a project only that Inbox keeps and with every project", async () => {
  const w = world();
  const host = { store: w.stores.first, stores: w.stores, remoteOf: async () => null };
  const scoped = new URL(`http://studio/agent-threads?limit=10&scope=${encodeURIComponent(JSON.stringify([{ name: "api", remote: null }]))}`);
  const every = new URL("http://studio/agent-threads?limit=10&all=1");
  for (const url of [scoped, every]) {
    const answer = (await (await agentThreadsDoorAnswer(host, url)).json()) as { total: number; threads: { thread_id: string }[] };
    expect([answer.total, answer.threads.map((thread) => thread.thread_id)]).toEqual([1, [w.asked.thread_id]]);
  }
});

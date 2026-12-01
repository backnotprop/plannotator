/**
 * Multiple Inboxes: `plannotator inbox --open`'s thread, the Reviews page's owner row and an agent's capability note,
 * for a thread held in another Inbox than the first (inbox-thread-lookups.ts), with no Inbox running. What can
 * regress: "No thread" for a thread the person can see, a PR's owner thread dropped from the Reviews page, and a
 * capability note written as a new thread in the first Inbox instead of the thread the agent named.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createCapabilityTell, listRowWhereHeld, threadOfRef } from "./inbox-thread-lookups";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG7E";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-thread-lookups-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const mine = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  stores.first.sendMessage({ project_id: mine.id, author: AGENT, body: "A thread in the first Inbox." });
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = box.sendMessage({ project_id: project.id, author: AGENT, body: "Retry a 409?" }).message;
  const reply = box.sendReply(asked.id, { words: "Yes, once.", idempotency_key: "r1" }).reply;
  return { stores, box, mine, asked, reply };
}

test("a thread in a second Inbox is found by its id or a message's, and its row read there", () => {
  const w = world();
  expect(threadOfRef(w.stores, w.reply.id)).toBe(w.asked.thread_id);
  expect(threadOfRef(w.stores, "msg_nothing")).toBeNull();
  expect(listRowWhereHeld(w.stores, w.asked.thread_id)?.thread_id).toBe(w.asked.thread_id);
});

test("a capability note goes into the thread the agent named, in the Inbox holding it; with none, a new thread in the first", async () => {
  const w = world();
  const tell = createCapabilityTell(w.stores);
  const by = { host: "claude-code", session: "ses_a", name: "Claude Code" };
  expect(await tell(by, w.asked.thread_id, async () => null, "Turned on Code review.")).toBe(w.asked.thread_id);
  const last = w.box.threadMessageIds(w.asked.thread_id).at(-1)!;
  expect(w.box.message(last)).toMatchObject({ body: "Turned on Code review.", reply_to: w.reply.id, launch_note: true });
  const started = await tell(by, null, async () => w.mine.id, "Turned off Board.");
  expect(w.stores.first.message(started!)?.thread_id).toBe(started!);
});

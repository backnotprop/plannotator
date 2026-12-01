/**
 * Multiple Inboxes: a reply to a thread in another Inbox than the first, sent to another live session or to a new
 * one, reads that thread in its own Inbox (inbox-sessions.ts `replyTarget`, inbox-reply-launch.ts `prepare`). With no
 * Inbox running. What can regress: "No thread" for a reply picked to another session, "No message" for a reply that
 * starts a new session.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_CONTINUES_POLL_FIELD } from "@plannotator/shared/inbox/connection";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxReplyLaunch } from "./inbox-reply-launch";
import { launchStoreOf, ownerReadsEverywhere } from "./inbox-launch-stores";
import { createInboxLiveSessions, takesOver } from "./inbox-sessions";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG2W";

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-reply-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = box.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: "Retry a 409?" }).message;
  return { stores, box, asked };
}

test("a reply picked to another live session of the thread's project finds it, the thread being in a second Inbox", async () => {
  const w = world();
  const live = createInboxLiveSessions({ store: w.stores.first, stores: w.stores, serverSession: "srv", resolveRoot: async (path) => path });
  (await live.pollStarted("ses_b", "claude-code", { project_path: "/work/ledger" }))();
  expect(live.replyTarget(w.asked.thread_id, { session: "ses_b" })).toEqual({ host: "claude-code", session: "ses_b" });
});

test("a session's connection is handed its replies waiting in a second Inbox, and an agent that only wrote there is listed", () => {
  const w = world();
  const live = createInboxLiveSessions({ store: w.stores.first, stores: w.stores, serverSession: "srv", resolveRoot: async (path) => path });
  const reply = w.box.sendReply(w.asked.id, { words: "Yes, once.", idempotency_key: "r1" }).reply;
  expect(live.pendingOf("ses_a").map((item) => item.message.id)).toEqual([reply.id]);
  // ses_a reads the Inbox through MCP only (its message does not wake it): listed for tagging from that Inbox's message.
  expect(live.mcpAgents().map((agent) => agent.session)).toContain("ses_a");
});

test("a session continuing an ended one acts for it on a reply that waits in a second Inbox", async () => {
  const w = world();
  const live = createInboxLiveSessions({ store: w.stores.first, stores: w.stores, serverSession: "srv", resolveRoot: async (path) => path });
  const reply = w.box.sendReply(w.asked.id, { words: "Yes, once.", idempotency_key: "r1" }).reply;
  // ses_a never polls (it ended); ses_c's conversation continues it.
  (await live.pollStarted("ses_c", "claude-code", { [INBOX_CONTINUES_POLL_FIELD]: "ses_a" }))();
  expect(live.actingFor("ses_c", reply.id)).toBe("ses_a");
});

test("an owner woken only by a message in another Inbox is known to have ended: a reply away from it takes the thread", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-owner-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const author = { kind: "agent", host: "claude-code", session: "ses_a", name: null } as const;
  // In the first Inbox ses_a wrote through MCP only; in the second its connection wakes it.
  const first = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = stores.first.sendMessage({ project_id: first.id, author, body: "Retry a 409?" }).message;
  const other = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  box.sendMessage({ project_id: other.id, author, body: "Ship it?", wakes: true });
  expect(stores.first.ownerCanEnd(asked.thread_id, "ses_a")).toBe(false);
  const gone = { askerLive: () => false };
  // The reply route's reads and the launch engine's store.
  expect(takesOver(ownerReadsEverywhere(stores), asked.thread_id, asked, "ses_a", gone)).toBe(true);
  expect(takesOver(launchStoreOf(stores), asked.thread_id, asked, "ses_a", gone)).toBe(true);
});

test("a reply starting a new session reads the message it answers in its own Inbox", async () => {
  const w = world();
  const replyLaunch = createInboxReplyLaunch({
    store: w.stores.first,
    stores: w.stores,
    launch: { enabled: () => true, resumes: () => false, gone: () => false } as never,
    // The session that asked is still there: refused as such, which only a found message reaches.
    live: { askerLive: () => true },
    resolveProject: async () => {
      throw new Error("not reached");
    },
  });
  const refused = await replyLaunch.prepare(w.asked.id, { to: { launch: {} } }, null).then(
    () => null,
    (error: { code?: string }) => error.code,
  );
  expect(refused).toBe("session_still_live");
});

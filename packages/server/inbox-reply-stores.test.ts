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
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxReplyLaunch } from "./inbox-reply-launch";
import { createInboxLiveSessions } from "./inbox-sessions";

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

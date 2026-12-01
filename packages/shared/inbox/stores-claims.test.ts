/**
 * Multiple Inboxes: the agent connections write their claims under the first Inbox's folder (`claims/`, and the
 * Claude Code mod's own folder beside it), whichever Inbox holds the reply. What can regress: a second Inbox's store
 * looking for them under its own folder, so a reply a connection claimed reads as nobody's (handed again), and a
 * Send again leaves the old claim standing (that session reports the reply instead of delivering it).
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxClaimName } from "./connection";
import { openInboxStores } from "./stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG5C";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-stores-claims-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = box.sendMessage({ project_id: project.id, author: AGENT, body: "Retry a 409?" }).message;
  const reply = box.sendReply(asked.id, { words: "Yes, once.", idempotency_key: "r1" }).reply;
  // Where a connection claims it: the first Inbox's folder.
  const claim = join(stores.first.dir, "claims", inboxClaimName(reply.id, "ses_a"));
  return { stores, box, reply, claim };
}

test("a reply in a second Inbox that a connection claimed reads as handed to that session", () => {
  const w = world();
  expect(w.box.handover.holder(w.reply)).toBeNull();
  mkdirSync(w.claim, { recursive: true });
  expect(w.box.handover.holder(w.reply)).toMatchObject({ by: "handed", session: "ses_a" });
});

test("Send again on a reply in a second Inbox clears the connection's claim", () => {
  const w = world();
  w.box.recordDelivery(w.reply.id, { host: "claude-code", session: "ses_a" });
  mkdirSync(w.claim, { recursive: true });
  w.box.sendAgain(w.reply.id, "ses_a");
  expect(existsSync(w.claim)).toBe(false);
});

import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

test("agent polls skip delivered history and still find each pending recipient after replay", () => {
  const dir = mkdtempSync(join(tmpdir(), "inbox-delivery-history-"));
  try {
    let store = InboxStore.open(dir);
    const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const owner = { host: "claude-code", session: "ses_one" };
    const other = { host: "claude-code", session: "ses_two" };
    const ask = store.sendMessage({ project_id: project.id, author: { kind: "agent", ...owner, name: null }, body: "Review?", wakes: true }).message;
    const reply = (key: string, tag = false) =>
      store.sendReply(ask.id, { idempotency_key: key, words: key, ...(tag ? { tags: [{ ...other, wakes: true }] } : {}) }).reply!;
    for (let i = 0; i < 100; i++) store.recordDelivery(reply("sent-" + i).id, owner);
    const left = reply("for the tagged session", true);
    const right = reply("for the owner", true);
    store.recordDelivery(left.id, owner);
    store.recordDelivery(right.id, other);
    store = InboxStore.open(dir);
    const sessions = new Set([owner.session, other.session]);
    const checks = spyOn(store, "isOwner");
    try {
      expect(store.pendingReplies(owner.session).map((m) => m.id)).toEqual([right.id]);
      expect(store.pendingReplies(other.session, { tags: false })).toEqual([]);
      const both = store.pendingRepliesFor(sessions);
      expect(both.get(owner.session)?.map((m) => m.id)).toEqual([right.id]);
      expect(both.get(other.session)?.map((m) => m.id)).toEqual([left.id]);
      // Two individual polls and a batch should check only the two outstanding items.
      expect(checks.mock.calls.length).toBeLessThanOrEqual(8);
      store.recordDelivery(left.id, other);
      store.recordDelivery(right.id, owner);
      checks.mockClear();
      expect(store.pendingRepliesFor(sessions).size).toBe(0);
      expect(store.pendingReplies(owner.session)).toEqual([]);
      expect(checks).not.toHaveBeenCalled();
    } finally {
      checks.mockRestore();
    }
    // Reopened in reverse order, they still arrive oldest first. The delivered tag stays settled.
    store.sendAgain(right.id, owner.session);
    store.sendAgain(left.id, owner.session);
    expect(store.pendingReplies(owner.session).map((m) => m.id)).toEqual([left.id, right.id]);
    expect(store.pendingReplies(other.session)).toEqual([]);
    store.deleteThreads([ask.thread_id]);
    expect(store.pendingRepliesFor(sessions).size).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The Undo window's sends with multiple Inboxes (inbox-undo-settles.ts): a 👍 Looks good and a Mark read in another
 * Inbox reach the agent once the window passes, written in that Inbox, including after a stop (`recover`). What can
 * regress: a settle that reads only the first Inbox, so the agent of a thread in another Inbox never hears.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxUndoSettles } from "./inbox-undo-settles";

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const QUESTION = "Which branch?\n\n:::question\nShip harbor today?\n\n- [ ] Yes\n- [ ] No\n:::";
const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG2W";

function world() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-undo-settles-"));
  roots.push(dataDir);
  const clock = { now: Date.parse("2026-11-24T15:00:00.000Z") };
  const stores = openInboxStores(dataDir, { now: () => new Date(clock.now) });
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "harbor", root: "/work/harbor" });
  const settles = createInboxUndoSettles({ stores, delayMs: 10_000, log: () => {} });
  stops.push(() => settles.stop());
  return { stores, box, project, clock, settles };
}

describe("the Undo window's sends in another Inbox", () => {
  test("a 👍 Looks good on a thread in a second Inbox is settled there", () => {
    const w = world();
    const sent = w.box.sendMessage({ project_id: w.project.id, author: AGENT, body: "Merged the fix. CI is green." }).message;
    w.box.ackMessage(sent.id, true);
    w.clock.now += 10_000;
    w.settles.settleAcks();
    expect(w.box.message(sent.id)!.ack!.settled_seq).not.toBeNull();
    expect(w.stores.first.threadIds()).toEqual([]);
  });

  test("after a stop: a Mark read's note and an ack in a second Inbox go out, written there", () => {
    const w = world();
    const asked = w.box.sendMessage({ project_id: w.project.id, author: AGENT, body: QUESTION }).message;
    w.box.markRead(asked.thread_id, true);
    const acked = w.box.sendMessage({ project_id: w.project.id, author: AGENT, body: "Tagged quill-docs 0.4." }).message;
    w.box.ackMessage(acked.id, true);
    const before = w.box.threadMessageIds(asked.thread_id).length;
    w.clock.now += 10_000;
    w.settles.recover();
    expect(w.box.threadMessageIds(asked.thread_id).length).toBe(before + 1);
    expect(w.box.message(acked.id)!.ack!.settled_seq).not.toBeNull();
    expect(w.stores.first.threadIds()).toEqual([]);
  });
});

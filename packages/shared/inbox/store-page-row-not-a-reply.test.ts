/**
 * What a page sent ("Sent from the page") is written as the person's row, but it is never the person's reply. What
 * can regress: a page's click marking the agent's later messages seen, clearing a guided review's unanswered state
 * (a page can never answer), stopping a 👍 from making its Mark read, or a pending 👍 settling as "replied" and never
 * reaching the agent. Proved on a real store in a temp dir.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT = { kind: "agent" as const, host: "claude-code" as const, session: "ses_fern", name: null };
const GUIDE = { sha256: "a".repeat(64), input_sha256: "b".repeat(64), bytes: 10, title: "Retry change", sections: 2, files: 2, additions: 4, deletions: 1 };

function open() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-page-row-"));
  roots.push(dir);
  let t = Date.parse("2026-12-15T10:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((t += 1000)) });
  const project = store.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const click = (messageId: string, n: number) =>
    store.recordPageAction(messageId, { v: 1, id: `act_${String(n).padStart(32, "0")}`, action: "retry", label: "Retry", gesture: "click" });
  return { store, project, click };
}

describe("a page's row is not the person's reply", () => {
  test("it leaves the agent's messages unseen and a guided review unanswered", () => {
    const { store, project, click } = open();
    const root = store.sendMessage({ project_id: project.id, author: AGENT, body: "Here is the guide.", guide: GUIDE }).message;
    store.sendMessage({ project_id: project.id, author: AGENT, body: "And a page.", reply_to: root.id });
    const page = store.threadMessages(root.thread_id).at(-1)!;
    click(page.id, 1);
    store.settlePageActions(0);
    expect(store.listRow(root.thread_id)).toMatchObject({ unseen: 2, guide_unanswered: true });
  });

  test("a 👍 still makes its Mark read, and a pending one still reaches the agent", () => {
    const { store, project, click } = open();
    const root = store.sendMessage({ project_id: project.id, author: AGENT, body: "Merged the fern-api fix." }).message;
    click(root.id, 1);
    store.ackMessage(root.id, true);
    expect(store.message(root.id)!.ack).toMatchObject({ made_read: true });
    click(root.id, 2);
    store.settleAcks(0);
    const ack = store.message(root.id)!.ack!;
    expect(ack.not_sent).toBeUndefined();
    expect(ack.note_id).toBeTruthy();
  });
});

test("a selection of 100 pictures reaches the agent whole, in one row handed to it once", () => {
  const { store, project } = open();
  const page = store.sendMessage({ project_id: project.id, author: AGENT, body: "Pick the ones that look good." }).message;
  const picked = Array.from({ length: 100 }, (_, i) => `harbor-${String(i + 1).padStart(3, "0")}.png`);
  store.recordPageAction(page.id, { v: 1, id: `act_${"9".repeat(32)}`, action: "picked", label: "Send 100 picks", value: { picked }, gesture: "click" });
  store.settlePageActions(0);
  const handed = store.pendingReplies(AGENT.session);
  expect(handed).toHaveLength(1);
  expect(handed[0]!.body).toContain(JSON.stringify({ picked }));
});

/**
 * Multiple Inboxes: Ship and the PR page's hand-offs in a thread held in another Inbox than the first
 * (inbox-ship-stores.ts), with no Inbox running. What can regress: the PR coupling, Ship's note to the shipping agent
 * and the person's instruction written to (or refused by) the first Inbox, which does not hold the thread, so the
 * hand-off shows no PR, the agent is never told, and Ship answers "That thread isn't in this Inbox."
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { couplePullsWhereHeld, createShipInstruction, lastReviewAgentWhereHeld, shipThreadReads, tellShipWhereHeld } from "./inbox-ship-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG6D";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-ship-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const mine = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  stores.first.sendMessage({ project_id: mine.id, author: AGENT, body: "A thread in the first Inbox." });
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = box.sendMessage({ project_id: project.id, author: AGENT, body: "The retry PR is up." }).message;
  return { stores, box, asked };
}

test("a hand-off couples its PR to the thread, and Ship's note is written, in the Inbox holding the thread", () => {
  const w = world();
  couplePullsWhereHeld(w.stores, ["github.com/acme/ledger#12"], w.asked.thread_id);
  expect(w.box.threadPulls(w.asked.thread_id)).toHaveLength(1);
  tellShipWhereHeld(w.stores, w.asked.thread_id, { body: "Merge it once checks pass.", to: { host: "claude-code", session: "ses_a" }, ship_note: { ship: "shp_1", kind: "watching" } as never });
  const reads = shipThreadReads(w.stores);
  const ids = reads.threadMessageIds(w.asked.thread_id);
  expect(ids.map((id) => reads.message(id)?.ship_note?.ship ?? null)).toEqual([null, "shp_1"]);
});

test("the PR risk auto-start picks the agent of the review the person started last, its thread in a second Inbox", () => {
  const w = world();
  const project = w.box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const at = "2026-11-30T09:00:00.000Z";
  const review = w.box.startPersonThread({ project_id: project.id, body: "Review #12", to: { host: "codex", session: "launch:k1" }, idempotency_key: "k1", launch: { id: "k1", agent: "codex", session_ref: null, folder: "/work/ledger", scratch: false, started_at: at } }).message;
  expect(lastReviewAgentWhereHeld(w.stores, [w.asked.thread_id, review.thread_id])).toBe("codex");
});

test("Ship's instruction to a live agent goes into the thread in the Inbox holding it", async () => {
  const w = world();
  const send = createShipInstruction({
    stores: w.stores,
    launch: {} as never,
    replyTarget: (_threadId, to) => to,
    resolveProject: async () => {
      throw new Error("not reached");
    },
    agentOf: () => ({ session: "ses_a", name: "Claude Code" }),
  });
  const sent = await send({ threadId: w.asked.thread_id, to: { host: "claude-code", session: "ses_a" }, words: "Ship it.", idempotencyKey: "k1", req: new Request("http://127.0.0.1/") });
  expect(w.box.message(sent.message_id)?.reply_to).toBe(w.asked.id);
  expect(sent.agent).toEqual({ host: "claude-code", session: "ses_a", name: "Claude Code" });
});

test("Ship's instruction to a new session goes into the thread where it is after the launch was prepared (moved meanwhile)", async () => {
  const w = world();
  const OTHER = "box_01M8PV5Z31XYPWTBAVWNMJYG7E";
  const begun: string[] = [];
  const send = createShipInstruction({
    stores: w.stores,
    launch: {
      enabled: () => true,
      target: () => ({ agent: "codex", scratch: true }) as never,
      // The person moves the thread while the new session's launch is being prepared.
      prepare: async () => {
        w.stores.moveThread(w.asked.thread_id, OTHER);
        return { to: { host: "codex", session: "launch:k1" }, launch: { id: "k1", agent: "codex", session_ref: null, folder: "/work/ledger", scratch: false, started_at: "2026-11-30T09:00:00.000Z" }, project: w.box.projectByRoot("/work/ledger")! } as never;
      },
      abandon: () => {
        throw new Error("not abandoned");
      },
      begin: (message) => begun.push(message.id),
    },
    replyTarget: () => null,
    resolveProject: async () => {
      throw new Error("not reached");
    },
    agentOf: () => null,
  });
  const sent = await send({ threadId: w.asked.thread_id, to: { launch: { agent: "codex" } } as never, words: "Ship it.", idempotencyKey: "k1", req: new Request("http://127.0.0.1/") });
  const moved = w.stores.of(OTHER);
  expect(moved.message(sent.message_id)?.reply_to).toBe(w.asked.id);
  expect(w.box.message(sent.message_id)).toBeNull();
  expect(begun).toEqual([sent.message_id]);
});

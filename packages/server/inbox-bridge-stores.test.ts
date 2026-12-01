/**
 * Multiple Inboxes: what the agent connections' routes read and write for an item held in another Inbox than the
 * first (inbox-bridge-stores.ts), with no Inbox running. What can regress: a delivery, a Send now's undo or an auto
 * send written to (or refused by) the first Inbox, which does not hold the item; a T3 hand or a poll's ask held
 * nowhere; a steps-only Tidy wake in that Inbox never withdrawn; its launches and routines unseen by the tips and the
 * Codex wake.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_TIDY_HOW, INBOX_TIDY_INSTRUCTION, inboxId } from "@plannotator/core/inbox-types";
import { inboxStopNoticeId } from "@plannotator/shared/inbox/connection";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { INBOX_TIDY_WITHDRAWN_HOST } from "@plannotator/shared/inbox/tidy";
import {
  askedWhereHeld,
  autoSendDueEverywhere,
  bridgeClearDeliverNow,
  bridgeHeldMessage,
  bridgeRecordDelivery,
  createInboxTidyWithdraw,
  deliveryIdWhereHeld,
  handedToAnywhere,
  launchedRootsEverywhere,
  scheduledEverMadeAnywhere,
  scheduledRunLaunchesEverywhere,
} from "./inbox-bridge-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG4B";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-bridge-stores-")));
  roots.push(root);
  const clock = { now: Date.parse("2026-11-30T10:00:00.000Z") };
  const stores = openInboxStores(join(root, "data"), { now: () => new Date(clock.now) });
  const mine = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  stores.first.sendMessage({ project_id: mine.id, author: AGENT, body: "A thread in the first Inbox." });
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = box.sendMessage({ project_id: project.id, author: AGENT, body: "Retry a 409?" }).message;
  const reply = box.sendReply(asked.id, { words: "Yes, once.", idempotency_key: "r1" }).reply;
  return { stores, box, project, asked, reply, clock };
}

test("a delivery, and a Send now that did not go in, are recorded in the Inbox holding the reply", () => {
  const w = world();
  expect(bridgeHeldMessage(w.stores, w.reply.id)?.id).toBe(w.reply.id);
  // A busy session's reply that waited long enough is marked to go in by itself, there.
  const marked = autoSendDueEverywhere(w.stores, "ses_a", { afterMs: 1000, clockOf: () => ({ autoSince: w.clock.now - 60_000, since: w.clock.now - 60_000 }) });
  expect(marked.map((m) => m.id)).toEqual([w.reply.id]);
  expect(w.box.message(w.reply.id)!.deliver_now_by).toBe("auto");
  bridgeClearDeliverNow(w.stores, w.reply.id, "ses_a");
  expect(w.box.message(w.reply.id)!.deliver_now_at ?? null).toBeNull();
  bridgeRecordDelivery(w.stores, w.reply.id, { host: "claude-code", session: "ses_a" });
  expect(w.box.message(w.reply.id)!.delivery?.session).toBe("ses_a");
  expect(w.stores.first.message(w.reply.id)).toBeNull();
});

test("a hand-off notice's delivery id is read and recorded in the Inbox holding its reply", () => {
  const w = world();
  const tag = { host: "codex", session: "ses_t", label: null, wakes: true };
  const tagged = w.box.sendReply(w.asked.id, { words: "Codex: check it.", idempotency_key: "r2", tags: [tag] } as never).reply;
  // A tag that was handed away is delivered under its stop notice's id.
  const away = { ...tagged, tags: tagged.tags!.map((t) => ({ ...t, handed_away: true })) };
  expect(deliveryIdWhereHeld(w.stores, away, "ses_t")).toBe(inboxStopNoticeId(tagged.id));
  // The notice's delivery is the reply's Inbox's to record.
  expect(bridgeRecordDelivery(w.stores, inboxStopNoticeId(tagged.id), { host: "codex", session: "ses_t" }).id).toBe(tagged.id);
});

test("a T3 hand and a poll's ask are kept by the Inbox holding the item", () => {
  const w = world();
  expect(w.box.handover.hand(w.reply, "ses_a", "t3")).toBe(true);
  expect(handedToAnywhere(w.stores, "ses_a")).toEqual([w.reply.id]);
  const other = w.box.sendReply(w.asked.id, { words: "And log it.", idempotency_key: "r3" }).reply;
  askedWhereHeld(w.stores, [other], "ses_a");
  expect(w.box.handover.holder(other)?.by).toBe("handing");
});

test("a steps-only Tidy wake in another Inbox is withdrawn when steps are off", () => {
  const w = world();
  const body = [INBOX_TIDY_INSTRUCTION, INBOX_TIDY_HOW, `1. Retry a 409? · ledger (reply_to ${w.asked.id})\n   - Your steps here: 0 of 2 done; doing: X, unchanged for 3 h. Update them if that changed (the steps action, thread_id ${w.asked.id}).`].join("\n\n");
  const [note] = w.box.sendTidy({ run: inboxId("tdy"), to: { host: "claude-code", session: "ses_a" }, threadIds: [w.asked.id], body, idempotency_key: "t1" }).notes;
  const { withdrawStepsOnlyTidies, withdrawnTidy } = createInboxTidyWithdraw({ stores: w.stores, stepsOn: () => false });
  withdrawStepsOnlyTidies();
  expect(w.box.message(note!.id)!.delivery?.host).toBe(INBOX_TIDY_WITHDRAWN_HOST);
  // One at a time, as a poll is about to hand it.
  const [again] = w.box.sendTidy({ run: inboxId("tdy"), to: { host: "claude-code", session: "ses_a" }, threadIds: [w.asked.id], body, idempotency_key: "t2" }).notes;
  expect(withdrawnTidy(again!)).toBe(true);
  expect(w.box.message(again!.id)!.delivery?.host).toBe(INBOX_TIDY_WITHDRAWN_HOST);
});

test("another Inbox's launched roots and routines count", () => {
  const w = world();
  expect(scheduledEverMadeAnywhere(w.stores)).toBe(false);
  const launch = { id: "lch_01KAAAAAAAAAAAAAAAAAAAAAAA", agent: "codex", session_ref: null, folder: "/work/ledger", scratch: false, started_at: "2026-11-30T09:00:00.000Z" };
  const started = w.box.startPersonThread({ project_id: w.project.id, body: "Start on the rounding.", to: { host: "codex", session: `launch:${launch.id}` }, idempotency_key: "k1", launch } as never).message;
  expect(launchedRootsEverywhere(w.stores).map((m) => m.id)).toEqual([started.id]);
  expect(scheduledRunLaunchesEverywhere(w.stores)).toEqual([]);
  const at = new Date(w.clock.now).toISOString();
  w.box.putScheduledThread({
    id: inboxId("sch"),
    name: "Morning triage",
    enabled: true,
    approved_at: at,
    prompt: "Triage the new issues.",
    schedule: { cron: "0 14 * * *", tz: "UTC" },
    if_missed: "run_once",
    runs_on: "this_computer",
    folder: { project_id: w.project.id },
    agent: "codex",
    attachments: [],
    thread_id: null,
    handled_through: at,
    created_at: at,
    updated_at: at,
  } as never);
  expect(scheduledEverMadeAnywhere(w.stores)).toBe(true);
});

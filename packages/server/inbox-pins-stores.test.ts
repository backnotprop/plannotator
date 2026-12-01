/**
 * Multiple Inboxes: the sidebar's stars across Inboxes (inbox-pins.ts, inbox-pins-stores.ts), with no Inbox running.
 * What can regress: the person's drag order lost when the stars are in two Inboxes (the list sorted by when each was
 * starred), a pin write answering another order than the list, or Unpin's Undo putting a star back somewhere else.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { pinsEverywhere } from "./inbox-list-stores";
import { createInboxPins } from "./inbox-pins";
import { INBOX_PINS_ORDER_FILE } from "./inbox-pins-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world(second = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-pins-stores-")));
  roots.push(root);
  let at = Date.parse("2026-12-01T09:00:00.000Z");
  const stores = openInboxStores(join(root, "data"), { now: () => new Date((at += 1000)) });
  const first = stores.first;
  const ledger = first.ensureProject({ name: "ledger", root: "/work/ledger" });
  const a = first.sendMessage({ project_id: ledger.id, author: agent, subject: "Rates", body: "a" }).message.thread_id;
  const b = first.sendMessage({ project_id: ledger.id, author: agent, subject: "Export", body: "b" }).message.thread_id;
  let c: string | null = null;
  if (second) {
    const work = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
    const harbor = work.ensureProject({ name: "harbor", root: "/work/harbor" });
    c = work.sendMessage({ project_id: harbor.id, author: agent, subject: "Deploy", body: "c" }).message.thread_id;
  }
  const pins = createInboxPins({ store: first, stores, serverSession: "srv", readBody: (req) => req.json() as Promise<Record<string, unknown>>, json: (body, status = 200) => Response.json(body, { status }) });
  const post = async (path: string, body: unknown) => {
    const res = await pins.route(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) }), new URL(`http://127.0.0.1${path}`));
    return ((await res!.json()) as { pins: { thread_id: string }[] }).pins.map((pin) => pin.thread_id);
  };
  return { stores, a, b, c: c!, post, listed: () => pinsEverywhere(stores).map((pin) => pin.thread_id) };
}

test("the person's drag order across two Inboxes is the list's order and every pin write's answer; Unpin's Undo puts a star back in its place", async () => {
  const w = world();
  for (const id of [w.a, w.c, w.b]) await w.post(`/api/inbox/threads/${id}/pin`, { pinned: true });
  expect(w.listed()).toEqual([w.a, w.c, w.b]);
  expect(await w.post("/api/inbox/pins", { order: [w.c, w.b, w.a] })).toEqual([w.c, w.b, w.a]);
  expect(w.listed()).toEqual([w.c, w.b, w.a]);
  // Unpin the top star, then its Undo: back on top, in the answer and the list alike.
  expect(await w.post(`/api/inbox/threads/${w.c}/pin`, { pinned: false })).toEqual([w.b, w.a]);
  expect(await w.post("/api/inbox/pins", { restore: { thread_id: w.c, index: 0, pinned_at: "2026-12-01T09:00:05.000Z" } })).toEqual([w.c, w.b, w.a]);
  expect(w.listed()).toEqual([w.c, w.b, w.a]);
  // Unstarred and starred again: at the bottom.
  await w.post(`/api/inbox/threads/${w.b}/pin`, { pinned: false });
  expect(await w.post(`/api/inbox/threads/${w.b}/pin`, { pinned: true })).toEqual([w.c, w.a, w.b]);
});

test("with one Inbox the order is the store's own and no order file is written", async () => {
  const w = world(false);
  for (const id of [w.a, w.b]) await w.post(`/api/inbox/threads/${id}/pin`, { pinned: true });
  expect(await w.post("/api/inbox/pins", { order: [w.b, w.a] })).toEqual([w.b, w.a]);
  expect(w.listed()).toEqual([w.b, w.a]);
  expect(existsSync(join(w.stores.first.dir, INBOX_PINS_ORDER_FILE))).toBe(false);
});

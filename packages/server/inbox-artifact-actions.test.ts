/**
 * "Sent from the page" (inbox-artifact-actions.ts): the route over a real store in a temp folder, no Inbox started.
 * What regresses: a route that answers while the `views` switch is off; a burst of clicks that wakes the agent per
 * click or before it is quiet; a retried click recorded twice; an id reused for another action or another message
 * taken as a replay; a retry bringing back a row the person took back; a page row on a person's message or a
 * permission prompt; an agent's read during a burst swallowing the clicks after it; a burst a restart interrupted
 * never reaching its agent; a burst that writes its earlier clicks again with every click.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createInboxArtifactActions, PAGE_ACTIONS_QUIET_MS } from "./inbox-artifact-actions";

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-14T10:00:00.000Z");
const json = (body: unknown, status = 200) => Response.json(body, { status });
const agent = (session = "ses_a") => ({ kind: "agent" as const, host: "claude-code" as const, session, name: null });

function world(on = true) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-artifact-actions-"));
  roots.push(dir);
  let now = T0;
  const clock = { now: () => new Date(now) };
  let store = InboxStore.open(dir, clock);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const { message } = store.sendMessage({ project_id: project.id, author: agent(), body: "Pick a channel.", thread: "Release" });
  const route = () => {
    const actions = createInboxArtifactActions({ on: () => on, store, serverSession: "s1", json, readBody: async (req) => (await req.json()) as Record<string, unknown>, personsPress: () => true });
    stops.push(actions.stop);
    return actions;
  };
  let actions = route();
  const press = (body: Record<string, unknown>, id = message.id) =>
    actions.route(new Request(`http://127.0.0.1/api/inbox/messages/${id}/action`, { method: "POST", body: JSON.stringify(body) }), `/api/inbox/messages/${id}/action`);
  const row = async (body: Record<string, unknown>, id = message.id) => ((await (await press(body, id))!.json()) as { message: { id: string; page_actions: { actions: { id: string; block?: number }[] } }; replayed: boolean });
  // A restart: the store read again from its folder, and a new route.
  const restart = () => {
    actions.stop();
    store = InboxStore.open(dir, clock);
    actions = route();
  };
  return { dir, project, message, press, row, restart, store: () => store, at: (ms: number) => void (now = ms) };
}

const act = (n: number, extra: Record<string, unknown> = {}) => ({ v: 1, id: `act_${String(n).padStart(32, "0")}`, action: "retry", label: "Retry", gesture: "click", ...extra });
const settleAt = (w: ReturnType<typeof world>, ms: number) => {
  w.at(ms);
  w.store().settlePageActions(PAGE_ACTIONS_QUIET_MS);
};

describe("POST /api/inbox/messages/:id/action", () => {
  test("off: the route is unknown, and nothing is written", async () => {
    const w = world(false);
    expect(await w.press(act(1))).toBeNull();
    expect(w.store().thread(w.message.thread_id)!.messages).toHaveLength(1);
  });

  test("a burst is one row and one wake, once quiet; a retry is a replay; a later click is a new row", async () => {
    const w = world();
    const first = await w.row(act(1, { value: { check: "e2e-webkit" }, block: 2 }));
    expect(first.message.page_actions.actions[0]!.block).toBe(2);
    w.at(T0 + 400);
    const second = await w.row(act(2, { action: "ship", label: "Ship to channel", gesture: "submit", value: { channel: "beta", note: "" } }));
    expect(second.message.id).toBe(first.message.id);
    expect(second.message.page_actions.actions).toHaveLength(2);
    expect((await w.row(act(1, { value: { check: "e2e-webkit" } }))).replayed).toBe(true);
    // Still in the burst: nobody is handed it.
    expect(w.store().pendingReplies("ses_a")).toHaveLength(0);
    settleAt(w, T0 + 400 + PAGE_ACTIONS_QUIET_MS);
    const pending = w.store().pendingReplies("ses_a");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.body).toContain('"retry" "Retry" {"check":"e2e-webkit"}');
    expect(pending[0]!.body).toContain('"ship" "Ship to channel"');
    w.at(T0 + 10_000);
    expect((await w.row(act(3))).message.id).not.toBe(first.message.id);
  });

  test("an id is used once: another action, another message, or after Take back, never a new click", async () => {
    const w = world();
    await w.press(act(1));
    await expect(w.press(act(1, { action: "hold", label: "Hold" }))).rejects.toThrow(InboxError);
    const other = w.store().sendMessage({ project_id: w.project.id, author: agent(), body: "Or this.", reply_to: w.message.id }).message;
    await expect(w.press(act(1), other.id)).rejects.toThrow(InboxError);
    // Taken back: a late retry of its click answers the taken-back row, and brings nothing back.
    const taken = (await w.row(act(2))).message.id;
    w.store().takeBack(taken);
    const retry = await w.row(act(2));
    expect(retry.replayed).toBe(true);
    expect(w.store().thread(w.message.thread_id)!.messages.some((m) => m.id === taken)).toBe(false);
  });

  test("only an agent's page takes actions: not a person's message, not a permission prompt", async () => {
    const w = world();
    const mine = w.store().sendMessage({ project_id: w.project.id, author: { kind: "person" }, body: "My note.", reply_to: w.message.id }).message;
    await expect(w.press(act(1), mine.id)).rejects.toThrow(InboxError);
    const prompt = w.store().sendMessage({ project_id: w.project.id, author: agent("perm:ses_a"), permission: true, body: "Claude Code wants to run `ls`", thread: "Permission" }).message;
    await expect(w.press(act(2), prompt.id)).rejects.toThrow(InboxError);
  });

  test("an agent's read during a burst does not swallow the clicks after it", async () => {
    const w = world();
    await w.press(act(1));
    w.store().markAgentChecked(w.message.thread_id, Number.POSITIVE_INFINITY, undefined, "ses_a");
    w.at(T0 + 300);
    await w.press(act(2, { action: "ship", label: "Ship" }));
    settleAt(w, T0 + 300 + PAGE_ACTIONS_QUIET_MS);
    const pending = w.store().pendingReplies("ses_a");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.body).toContain('"retry" "Retry"');
    expect(pending[0]!.body).toContain('"ship" "Ship"');
  });

  test("a burst writes each click once, and a restart reads the whole row back and still settles it", async () => {
    const w = world();
    for (let n = 1; n <= 6; n++) {
      w.at(T0 + n * 100);
      await w.press(act(n, { value: { pick: `photo-${n}.png` } }));
    }
    // A restart inside the burst (its last click 1.4 s ago): nothing is settled yet, and the boot keeps a timer.
    w.at(T0 + 600 + PAGE_ACTIONS_QUIET_MS - 100);
    w.restart();
    expect(w.store().pendingReplies("ses_a")).toHaveLength(0);
    w.at(T0 + 600 + PAGE_ACTIONS_QUIET_MS + 1);
    await Bun.sleep(400);
    const pending = w.store().pendingReplies("ses_a");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.page_actions!.actions.map((a) => a.id)).toEqual([1, 2, 3, 4, 5, 6].map((n) => act(n).id));
    expect(pending[0]!.body.split("\n")).toHaveLength(7);
    // On disk each click's value is written at its click and in the settled row (its actions and the agent's words):
    // never again for each later click.
    const folder = join(w.dir, "inbox", "projects", readdirSync(join(w.dir, "inbox", "projects"))[0]!);
    const log = readFileSync(join(folder, "messages.jsonl"), "utf8");
    for (let n = 1; n <= 6; n++) expect(log.split(`photo-${n}.png`).length - 1).toBe(3);
  });
});

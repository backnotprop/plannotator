/**
 * "Sent from the page" (inbox-artifact-actions.ts): the route over a real store in a temp folder, no Inbox started.
 * What regresses: a route that answers while the `views` switch is off; a burst of clicks that wakes the agent per
 * click or before it is quiet; a retried click recorded twice; an id reused for another action taken as a replay;
 * a click after the agent woke folded into the row it already read.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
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

function world(on = true) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-artifact-actions-"));
  roots.push(dir);
  let now = T0;
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const { message } = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: "Pick a channel.", thread: "Release" });
  const actions = createInboxArtifactActions({ on: () => on, store, serverSession: "s1", json, readBody: async (req) => (await req.json()) as Record<string, unknown>, personsPress: () => true });
  stops.push(actions.stop);
  const press = (body: Record<string, unknown>, id = message.id) =>
    actions.route(new Request(`http://127.0.0.1/api/inbox/messages/${id}/action`, { method: "POST", body: JSON.stringify(body) }), `/api/inbox/messages/${id}/action`);
  return { store, message, press, at: (ms: number) => void (now = ms) };
}

const act = (n: number, extra: Record<string, unknown> = {}) => ({ v: 1, id: `act_${String(n).padStart(32, "0")}`, action: "retry", label: "Retry", gesture: "click", ...extra });

describe("POST /api/inbox/messages/:id/action", () => {
  test("off: the route is unknown, and nothing is written", async () => {
    const { store, message, press } = world(false);
    expect(await press(act(1))).toBeNull();
    expect(store.thread(message.thread_id)!.messages).toHaveLength(1);
  });

  test("a burst is one row and one wake, once quiet; a retry is a replay; a later click is a new row", async () => {
    const { store, press, at } = world();
    const first = (await (await press(act(1, { value: { check: "e2e-webkit" } })))!.json()) as { message: { id: string }; replayed: boolean };
    at(T0 + 400);
    const second = (await (await press(act(2, { action: "ship", label: "Ship to channel", gesture: "submit", value: { channel: "beta", note: "" } })))!.json()) as { message: { id: string; page_actions: { actions: unknown[] } } };
    expect(second.message.id).toBe(first.message.id);
    expect(second.message.page_actions.actions).toHaveLength(2);
    const again = (await (await press(act(1, { value: { check: "e2e-webkit" } })))!.json()) as { replayed: boolean };
    expect(again.replayed).toBe(true);
    // Still in the burst: nobody is handed it.
    expect(store.pendingReplies("ses_a")).toHaveLength(0);
    at(T0 + 400 + PAGE_ACTIONS_QUIET_MS);
    store.settlePageActions(PAGE_ACTIONS_QUIET_MS);
    const pending = store.pendingReplies("ses_a");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.body).toContain('retry "Retry" {"check":"e2e-webkit"}');
    expect(pending[0]!.body).toContain('ship "Ship to channel"');
    at(T0 + 10_000);
    const later = (await (await press(act(3)))!.json()) as { message: { id: string } };
    expect(later.message.id).not.toBe(first.message.id);
  });

  test("the same id with another action is refused, not replayed", async () => {
    const { press } = world();
    await press(act(1));
    await expect(press(act(1, { action: "hold", label: "Hold" }))).rejects.toThrow(InboxError);
  });
});

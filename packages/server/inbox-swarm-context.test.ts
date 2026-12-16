/**
 * The live state the Inbox hands `swarmWire` (inbox-swarm-context.ts). The failure this guards: a member called
 * "waiting on you" because its plain reply was the thread's last word and the person had not read it (the list row's
 * `waiting_on_person`), with nothing to answer. The connection says working or idle; only an open ask says waiting.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { joinSwarm, startSwarm, swarmWire } from "@plannotator/shared/inbox/swarm";
import { inboxSwarmContext } from "./inbox-swarm-context";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const OPS: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_ops", name: "harbor-ops" };

test("a member whose unread plain reply is the thread's last word shows its connection's state, not waiting", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-swarm-context-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date() });
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const thread = store.sendMessage({ project_id: project.id, author: OPS, body: "Split the ledger work.", subject: "Ledger" }).message.id;
  startSwarm(store, thread);
  joinSwarm(store, thread, { session: "ses_ops", host: "claude-code", name: "harbor-ops" });
  store.sendMessage({ project_id: project.id, author: OPS, body: "My swarm proposal: I take the migration.", reply_to: thread, idempotency_key: "k1" });
  expect(store.listRow(thread)?.waiting_on_person).toBe(true);

  let busy: boolean | null = true;
  const ctx = inboxSwarmContext({ store, on: () => true, connectionOf: () => ({ busy }), machines: () => null, farWakes: { placeOf: () => null }, ownSession: () => true });
  const state = () => swarmWire(store, thread, ctx.live)!.members[0]!.state;
  expect(state()).toBe("working");
  busy = false;
  expect(state()).toBe("idle");

  store.sendMessage({ project_id: project.id, author: OPS, body: ":::question\nShip tonight?\n\n- [ ] Yes\n- [ ] No\n:::", reply_to: thread, idempotency_key: "k2" });
  expect(state()).toBe("waiting");
});

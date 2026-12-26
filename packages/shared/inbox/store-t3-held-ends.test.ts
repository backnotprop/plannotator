/**
 * What T3 Code holds of a reply (`t3_wait`, `t3_queued`, `t3_removed`) is one session's. What regresses: a reply that
 * was moved, taken back or tried again still says "Waiting in T3 Code" or "Saved for...", or can't be taken back.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxT3HeldOf, type InboxT3Held } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const FAR = "ibx_01J00000000000000000000009";
const HELD: InboxT3Held[] = ["closed", "queued", "removed"];
const world = (machine?: string) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-held-")));
  roots.push(root);
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "harbor", root });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "t3", session: "ses_t3", name: "Codex", ...(machine ? { machine } : {}) }, body: "Which target?", wakes: true }).message;
  let n = 0;
  const reply = (held: InboxT3Held, tags?: { host: string; session: string; machine?: string }[]) => {
    const { id } = store.sendReply(asked.id, { words: "ARM.", idempotency_key: `k${n++}`, ...(tags ? { tags: tags.map((tag) => ({ ...tag, wakes: true })) } : {}) }).reply!;
    expect(inboxT3HeldOf(store.recordT3Wait(id, held, "ses_t3")!)).toBe(held);
    return id;
  };
  return { root, store, reply, held: (id: string) => inboxT3HeldOf(store.message(id)!) };
};

test("sent to another session: that one owes T3 nothing, and it can be taken back; an earlier one sent along with it too", () => {
  for (const was of HELD) {
    const { store, reply, held } = world();
    const earlier = reply(was);
    const id = reply(was);
    store.readdressMessage(id, { host: "pi", session: "ses_b" }, { askerEnded: true });
    expect(held(id)).toBeNull();
    if (store.message(earlier)!.to?.session === "ses_b") expect(held(earlier)).toBeNull();
    expect(store.takeBack(id).taken_back_at).toBeString();
  }
});

test("taken back: nothing of T3 stays on it, and a late word from the wake writes nothing", () => {
  for (const was of ["closed", "removed"] as const) {
    const { store, reply, held } = world();
    const id = reply(was);
    store.takeBack(id);
    expect(held(id)).toBeNull();
    expect(store.recordT3Wait(id, "queued", "ses_t3")).toBeNull();
    expect(held(id)).toBeNull();
  }
});

test("tried again after it never ran: it goes in as a new one", () => {
  const { store, reply, held } = world();
  const id = reply("removed");
  store.sendNotRun(id, "ses_t3", ["ses_t3"]);
  expect(held(id)).toBeNull();
});

test("delivered to its own session: a tag another computer's T3 holds keeps saying so", () => {
  const { store, reply, held } = world();
  const id = reply("queued", [{ host: "t3", session: "ses_far", machine: FAR }]);
  store.recordT3Wait(id, "queued", "ses_far");
  store.recordDelivery(id, { host: "t3", session: "ses_t3" });
  expect(held(id)).toBeNull();
  expect(store.message(id)!.tags![0]!.t3_queued).toBe(true);
});

test("its computer is not linked any more, read again after a restart too: gone there, kept for one still linked", () => {
  const { root, store, reply, held } = world(FAR);
  const id = reply("queued");
  store.dropT3HeldAway(new Set([FAR]));
  expect(held(id)).toBe("queued");
  expect(() => store.takeBack(id)).toThrow("already has");
  const again = InboxStore.open(join(root, "data"));
  expect(inboxT3HeldOf(again.message(id)!)).toBe("queued");
  again.dropT3HeldAway(new Set());
  expect(inboxT3HeldOf(again.message(id)!)).toBeNull();
  expect(again.takeBack(id).taken_back_at).toBeString();
});

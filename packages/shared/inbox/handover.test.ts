import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxClaimName } from "./connection";
import { INBOX_ASK_HOLD_MS } from "./handover";
import { InboxStore } from "./store";
import { joinSwarm, saySwarm, startSwarm } from "./swarm";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "pi", session: "ses_a", name: null };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-handover-"));
  roots.push(dir);
  const clock = { now: Date.parse("2026-11-12T09:00:00.000Z") };
  const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: "CSV or Parquet?", wakes: true }).message;
  const reply = (words: string, key: string) => store.sendReply(asked.id, { words, idempotency_key: key }).reply!;
  const refusal = (id: string) => {
    try {
      store.takeBack(id);
      return null;
    } catch (error) {
      return { code: (error as { code: string }).code, by: (error as { details: { by?: string } }).details.by ?? null };
    }
  };
  return { store, clock, project, asked, reply, refusal };
}

describe("take back and the one hand-over step", () => {
  test("a waiting reply leaves the queue, Send now is refused, another agent's read passes it, and a second press changes nothing", () => {
    const { store, asked, reply, refusal } = setup();
    const first = reply("Parquet.", "k1");
    expect(store.pendingReplies("ses_a").map((m) => m.id)).toEqual([first.id]);
    expect(refusal(first.id)).toBeNull();
    expect(store.pendingReplies("ses_a")).toEqual([]);
    expect(() => store.requestDeliverNow(first.id)).toThrow("taken back");
    store.markAgentChecked(asked.thread_id, Number.POSITIVE_INFINITY, undefined, "ses_b");
    expect(store.message(asked.thread_id)!.agent_checked_seq).toBe(store.messageCursor(first.id));
    const lines = store.cursor();
    expect(store.takeBack(first.id).taken_back_at).toBeTruthy();
    expect(store.cursor()).toBe(lines);
  });

  test("once delivered, or read by an agent, it is refused and stays as it is", () => {
    const { store, reply, refusal } = setup();
    const delivered = reply("Parquet.", "k1");
    store.recordDelivery(delivered.id, { host: "pi", session: "ses_a" });
    expect(refusal(delivered.id)).toEqual({ code: "agent_has_it", by: "delivered" });
    const read = reply("And gzip.", "k2");
    store.recordAgentRead([read.id], "ses_b");
    expect(refusal(read.id)).toEqual({ code: "agent_has_it", by: "read" });
    expect(store.message(read.id)!.taken_back_at ?? null).toBeNull();
  });

  test("a tagged agent's reply is no longer listed as handed to it once that agent took it", () => {
    const { store, asked } = setup();
    store.sendMessage({ project_id: store.message(asked.id)!.project_id, reply_to: asked.id, author: { ...AGENT, session: "ses_b" }, body: "Here too.", wakes: true });
    const tagged = store.sendReply(asked.id, { words: "Both of you.", idempotency_key: "k1", tags: [{ host: "pi", session: "ses_b", wakes: true }] }).reply!;
    store.handover.hand(tagged, "ses_b", "pi");
    expect(store.handover.handedTo("ses_b")).toEqual([tagged.id]);
    store.recordDelivery(tagged.id, { host: "pi", session: "ses_b" });
    expect(store.message(tagged.id)!.delivery ?? null).toBeNull();
    expect(store.handover.handedTo("ses_b")).toEqual([]);
  });

  test("a message sent to its agent again is listed as handed again, in the order first handed", () => {
    const { store, reply } = setup();
    const a = reply("Parquet.", "k1");
    const b = reply("And gzip.", "k2");
    store.handover.hand(a, "ses_a", "pi");
    store.handover.hand(b, "ses_a", "pi");
    store.recordDelivery(a.id, { host: "pi", session: "ses_a" });
    expect(store.handover.handedTo("ses_a")).toEqual([b.id]);
    store.sendAgain(a.id, "ses_a");
    expect(store.handover.handedTo("ses_a")).toEqual([a.id, b.id]);
  });

  test("what a session has is read from what it has not taken: a long swarm already delivered costs the list nothing", () => {
    const { store, asked } = setup();
    startSwarm(store, asked.id);
    for (const session of ["ses_a", "ses_b"]) joinSwarm(store, asked.id, { session, host: "pi", name: null });
    const said = Array.from({ length: 40 }, (_, i) => saySwarm(store, asked.id, { session: "ses_a", host: "pi", name: null }, `Part ${i}`).message);
    for (const message of said) store.handover.hand(message, "ses_b", "pi");
    for (const message of said.slice(1)) store.recordDelivery(message.id, { host: "pi", session: "ses_b" });
    const read = spyOn(store, "message");
    expect(store.handover.handedTo("ses_b")).toEqual([said[0]!.id]);
    expect(store.handover.handedTo("ses_a")).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
  });

  test("a connection's last ask holds what it listed until it claims one of them, and at most 10 s", () => {
    const { store, clock, reply, refusal } = setup();
    const a = reply("Parquet.", "k1");
    const b = reply("And gzip.", "k2");
    store.handover.asked([a, b], "ses_a");
    expect(refusal(b.id)).toEqual({ code: "agent_has_it", by: "handing" });
    mkdirSync(join(store.dir, "claims", inboxClaimName(a.id, "ses_a")), { recursive: true });
    expect(refusal(a.id)).toEqual({ code: "agent_has_it", by: "handed" });
    expect(refusal(b.id)).toBeNull();
    const c = reply("Snappy, sorry.", "k3");
    store.handover.asked([c], "ses_a");
    clock.now += INBOX_ASK_HOLD_MS - 1;
    expect(refusal(c.id)?.by).toBe("handing");
    clock.now += 1;
    expect(refusal(c.id)).toBeNull();
    const d = reply("Zstd.", "k4");
    store.handover.asked([d], "ses_a");
    store.handover.letGo("ses_b");
    expect(refusal(d.id)?.by).toBe("handing");
    store.handover.letGo("ses_a");
    expect(refusal(d.id)).toBeNull();
  });

  test("two connections of one session: giving back ends only the hold of the one that gave back", () => {
    const { store, reply, refusal } = setup();
    const a = reply("Parquet.", "k1");
    store.handover.asked([a], "ses_a", "one");
    store.handover.asked([a], "ses_a", "two");
    store.handover.letGo("ses_a", "one");
    expect(refusal(a.id)?.by).toBe("handing");
    store.handover.letGo("ses_a", "two");
    expect(refusal(a.id)).toBeNull();
    // Two asks while one has it claimed: one gives it back, and two still goes for it.
    const b = reply("And gzip.", "k2");
    const claim = join(store.dir, "claims", inboxClaimName(b.id, "ses_a"));
    mkdirSync(claim, { recursive: true });
    store.handover.asked([b], "ses_a", "two");
    rmdirSync(claim);
    store.handover.letGo("ses_a", "one");
    expect(refusal(b.id)?.by).toBe("handing");
  });

  test("a wake's hand holds it until it gives it back, and never hands what was taken back", () => {
    const { store, reply, refusal } = setup();
    const a = reply("Parquet.", "k1");
    expect(store.handover.hand(a, "ses_a", "codex")).toBe(true);
    expect(refusal(a.id)).toEqual({ code: "agent_has_it", by: "handed" });
    store.handover.giveBack(a.id, "ses_a");
    expect(refusal(a.id)).toBeNull();
    expect(store.handover.hand(a, "ses_a", "codex")).toBe(false);
  });

  test("the person's own words, files and answers: not a launch, not a thread's first message while more follow", () => {
    const { store, project, asked, refusal } = setup();
    const question = store.sendMessage({ project_id: project.id, author: AGENT, body: ":::question\nWhich?\n\n- [ ] A\n- [ ] B\n:::", wakes: true, reply_to: asked.id }).message;
    const q = store.questionsOf(question.id)[0]!;
    store.savePicks(question.id, [{ key: q.key, revision: 0, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["A"] } }]);
    const answered = store.sendReply(question.id, { idempotency_key: "k9", questions: [{ key: q.key, revision: 1 }] }).reply!;
    // Taken back, its answer is the person's unsent pick again.
    expect(refusal(answered.id)).toBeNull();
    expect(store.questionsOf(question.id)[0]).toMatchObject({ state: "picked", sent_reply_id: null });
    const started = store.startPersonThread({ project_id: project.id, body: "Rename the ledger.", to: { host: "pi", session: "ses_b" }, idempotency_key: "k10" }).message;
    const more = store.sendNewMessage(started.thread_id, { body: "And the CLI.", to: { host: "pi", session: "ses_b" }, idempotency_key: "k11" }).message;
    expect(refusal(started.id)?.code).toBe("cannot_take_back");
    expect(refusal(more.id)).toBeNull();
    expect(refusal(started.id)).toBeNull();
  });
});

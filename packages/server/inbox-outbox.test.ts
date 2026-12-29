/**
 * The outbox's rules (PLAN.md section 12), each against the module alone:
 * a temp data dir, a scripted owner standing in for the other machine's door.
 * The end-to-end runs with real Inboxes are in inbox-machines.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { doorRouteNames, doorRouteOf, doorWriteRoutes } from "./inbox-devices";
import { outboxView, startsAgentThere } from "./inbox-machines";
import { classifyAnswer, DOOR_WRITE_POLICY, DOOR_WRITES, doorRefusesBare, doorWriteKind, forwardsNow, InboxOutbox, OUTBOX_KEEP_SETTLED_MS, OUTBOX_MAX_SERVER_ERRORS, replyIsStale, type OutboxAnswer, type OutboxEntry } from "./inbox-outbox";

const B = "ibx_01K00000000000000000000000";
const C = "ibx_01K00000000000000000000001";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function dataDir(): string {
  const root = mkdtempSync(join(tmpdir(), "plannotator-outbox-"));
  roots.push(root);
  return join(root, "data");
}
const reply = (key: string, words = "yes") => ({ idempotency_key: key, words });
const ok: OutboxAnswer = { status: 200, body: { reply: { id: "msg_x" } } };

/** A scripted owner: answers in turn, and records what it was sent. */
function owner(...answers: OutboxAnswer[]) {
  const sent: string[] = [];
  return {
    sent,
    send: async (entry: OutboxEntry) => {
      sent.push(entry.key);
      return answers.length > 1 ? answers.shift()! : answers[0]!;
    },
  };
}

describe("rule 1: one key from end to end", () => {
  test("a retried Send under the window's key answers the first entry and queues nothing", () => {
    const outbox = InboxOutbox.open(dataDir());
    const first = outbox.submit(B, "messages/m1/reply", reply("k1"));
    const again = outbox.submit(B, "messages/m1/reply", reply("k1", "typed twice"));
    expect(first.fresh).toBe(true);
    expect(again.fresh).toBe(false);
    expect(again.entry.body.words).toBe("yes");
    expect(outbox.list(B)).toHaveLength(1);
    expect(outbox.list(B)[0]!.body.idempotency_key).toBe("k1");
  });

  test("the outcome is kept under the key, a refusal included, and answered again", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    await outbox.drain(B, owner({ status: 409, body: { code: "thread_resolved" } }).send);
    const again = outbox.submit(B, "messages/m1/reply", reply("k1"));
    expect(again.fresh).toBe(false);
    expect(again.entry.state).toBe("refused");
    expect(again.entry.status).toBe(409);
  });

  test("the same key on another route is refused, as the door refuses it", () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    expect(() => outbox.submit(B, "messages/m1/picks", reply("k1"))).toThrow(/another route/);
    expect(() => outbox.submit(C, "messages/m1/reply", reply("k1"))).toThrow(/another route/);
  });

  test("a write with no key is refused before anything is held", () => {
    const outbox = InboxOutbox.open(dataDir());
    expect(() => outbox.submit(B, "messages/m1/reply", { words: "x" })).toThrow(/idempotency_key/);
    expect(outbox.list(B)).toHaveLength(0);
  });
});

describe("the window's view of a held write", () => {
  test("it carries the words (a long reply cut, and said so) and the thread the window named, kept across a restart and never sent on", async () => {
    const dir = dataDir();
    const outbox = InboxOutbox.open(dir);
    outbox.submit(B, "messages/m1/reply", reply("k1", "x".repeat(2_500)), "thr_01K00000000000000000000001");
    outbox.submit(B, "threads/t1/read", { idempotency_key: "k2" });
    const [long, read] = InboxOutbox.open(dir).list(B).map(outboxView);
    expect(long!.words).toBe(`${"x".repeat(2_000)}…`);
    expect(long!.thread).toBe("thr_01K00000000000000000000001");
    expect(read!.words).toBeNull();
    expect(read!.thread).toBeNull();
    const sent: OutboxEntry[] = [];
    await outbox.drain(B, async (entry) => {
      sent.push(entry);
      return ok;
    });
    expect(sent.map((entry) => JSON.stringify(entry.body)).join("")).not.toContain("thr_01K00000000000000000000001");
  });
});

describe("an unlink keeps what was not sent", () => {
  test("the dropped entries keep their words and the machine's name, as notices until dismissed", () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1", "Ship it Thursday"), "thr_01K00000000000000000000001");
    outbox.dropMachine(B, "MacBook");
    const [notice] = outbox.notices().map(outboxView);
    expect(notice).toMatchObject({ state: "dropped", words: "Ship it Thursday", machine_name: "MacBook", notice: { kind: "not_delivered" } });
  });

  test("a drain that meets the other side's Unlink drops first; forgetting the link then names those entries", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1", "Ship it Thursday"));
    outbox.submit(B, "messages/m1/reply", reply("k2", "And the notes"));
    expect(await outbox.drain(B, owner({ status: 401, body: { code: "device_revoked" } }).send)).toBe("revoked");
    expect(outbox.notices().map((entry) => entry.machine_name ?? null)).toEqual([null, null]);
    // The link is forgotten with its name (inbox-machines.ts `forget`).
    outbox.dropMachine(B, "MacBook");
    expect(outbox.notices().map(outboxView).map((view) => [view.words, view.machine_name])).toEqual([
      ["Ship it Thursday", "MacBook"],
      ["And the notes", "MacBook"],
    ]);
  });

  test("what was not sent because the link went stays past the notice keep, until dismissed", () => {
    const dir = dataDir();
    let clock = new Date("2026-10-01T00:00:00Z");
    const outbox = InboxOutbox.open(dir, () => clock);
    outbox.submit(B, "messages/m1/reply", reply("k1", "Ship it Thursday"));
    outbox.dropMachine(B, "MacBook");
    clock = new Date(clock.getTime() + 90 * 24 * 3600_000);
    const reopened = InboxOutbox.open(dir, () => clock);
    expect(reopened.notices().map((entry) => entry.key)).toEqual(["k1"]);
    reopened.dismiss("k1");
    expect(InboxOutbox.open(dir, () => clock).list(B)).toEqual([]);
  });
});

describe("amend: a write folded into one that waits (a canvas save)", () => {
  test("only a set write is amended: an append (a reply) throws and keeps its words, a canvas save takes the new body", () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    expect(() => outbox.amend("k1", reply("k1", "other words"))).toThrow(/only a set write/);
    expect(outbox.get("k1")!.body.words).toBe("yes");
    outbox.submit(B, "threads/t1/canvas", { idempotency_key: "c1", partial: true, scene: { elements: [] } });
    expect(outbox.amend("c1", { partial: true, scene: { elements: [{ id: "a" }] } })!.body).toEqual({ partial: true, scene: { elements: [{ id: "a" }] }, idempotency_key: "c1" });
  });

  test("the forward's route policy names only door writes, and folds only a set", () => {
    expect(Object.keys(DOOR_WRITE_POLICY).filter((name) => !(name in DOOR_WRITES))).toEqual([]);
    expect(Object.entries(DOOR_WRITE_POLICY).filter(([name, policy]) => policy.fold && DOOR_WRITES[name] !== "set")).toEqual([]);
  });
});

describe("Cancel: a write still waiting that never left (a launch held for a machine that is asleep)", () => {
  const launch = (key: string) => ({ idempotency_key: key, body: "Fix the refund retries", to: { launch: { agent: "claude-code", project_id: "prj_1" } } });

  test("cancelled before it left: never sent, not waiting, no notice, and still so after a restart", async () => {
    const dir = dataDir();
    const outbox = InboxOutbox.open(dir);
    outbox.submit(B, "messages", launch("k1"));
    outbox.submit(B, "messages/m1/reply", reply("k2"));
    expect(outbox.cancel("k1")!.state).toBe("cancelled");
    const o = owner(ok);
    await outbox.drain(B, o.send);
    expect(o.sent).toEqual(["k2"]);
    const again = InboxOutbox.open(dir);
    expect(again.get("k1")!.state).toBe("cancelled");
    expect(again.list(B, "pending")).toHaveLength(0);
    expect(again.notices()).toHaveLength(0);
    // A retried Send under the same key answers the cancelled entry: nothing is queued again.
    expect(again.submit(B, "messages", launch("k1")).entry.state).toBe("cancelled");
  });

  test("one that left may have landed (rule 10): Cancel leaves it as it is, and it is sent again", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages", launch("k1"));
    await outbox.drain(B, owner(null).send);
    expect(outbox.cancel("k1")!.state).toBe("sending");
    const o = owner(ok);
    await outbox.drain(B, o.send);
    expect(o.sent).toEqual(["k1"]);
    expect(outbox.get("k1")!.state).toBe("delivered");
    expect(outbox.cancel("nope")).toBeNull();
  });

  test("whether a press in a window made it is kept with the entry, across a restart", () => {
    const dir = dataDir();
    const outbox = InboxOutbox.open(dir);
    outbox.submit(B, "messages", launch("k1"), null, true);
    outbox.submit(B, "messages/m1/reply", reply("k2"));
    const again = InboxOutbox.open(dir);
    expect(again.get("k1")!.window).toBe(true);
    expect(again.get("k2")!.window).toBeUndefined();
  });
});

describe("remote launch: which forwarded writes start, stop or trust an agent", () => {
  test("a new message or a reply that starts an agent, and a launch's Stop, Try again, Trust folder and Delete, and full permissions; nothing else", () => {
    expect(startsAgentThere("messages", { to: { launch: { agent: "claude-code", project_id: "prj_1" } } })).toBe(true);
    expect(startsAgentThere("messages", { to: { launch: { agent: "claude-code", scratch: true } } })).toBe(true);
    for (const action of ["stop", "retry", "trust", "delete"]) expect(startsAgentThere(`launch/lch_1/${action}`, {})).toBe(true);
    expect(startsAgentThere("launch/settings", { full_permissions: true })).toBe(true);
    expect(startsAgentThere("messages", { to: { host: "claude-code", session: "ses_1" } })).toBe(false);
    // A reply sent to a new session in place of one that ended starts an agent there; a reply to a session does not.
    expect(startsAgentThere("messages/m1/reply", { to: { launch: { agent: "claude-code", project_id: "prj_1" } } })).toBe(true);
    expect(startsAgentThere("messages/m1/reply", { to: { host: "claude-code", session: "ses_1" } })).toBe(false);
    expect(startsAgentThere("messages/m1/reply", { words: "Go", starts: [{ label: "New Codex", launch: { agent: "codex", project_id: "prj_1" } }] })).toBe(true);
    expect(startsAgentThere("messages/m1/reply/extra", { to: { launch: {} } })).toBe(false);
    expect(startsAgentThere("launch/lch_1/open", {})).toBe(false);
  });
});

describe("rule 2: one queue per machine, one request at a time", () => {
  test("oldest first; each waits for the one before it to have a definite answer", async () => {
    const outbox = InboxOutbox.open(dataDir());
    for (const key of ["k1", "k2", "k3"]) outbox.submit(B, "messages/m1/reply", reply(key));
    let inFlight = 0;
    let most = 0;
    const order: string[] = [];
    await outbox.drain(B, async (entry) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await Bun.sleep(5);
      order.push(entry.key);
      inFlight -= 1;
      return ok;
    });
    expect(order).toEqual(["k1", "k2", "k3"]);
    expect(most).toBe(1);
  });

  test("an online Send goes through the same queue: it never overtakes a held one (F2)", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("held"));
    // The machine wakes: the first try is in flight when the person sends again.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const order: string[] = [];
    const send = async (entry: OutboxEntry) => {
      if (entry.key === "held") await gate;
      order.push(entry.key);
      return ok;
    };
    const first = outbox.drain(B, send);
    outbox.submit(B, "messages/m1/reply", reply("online"));
    const second = outbox.drain(B, send);
    expect(second).toBe(first);
    release();
    await first;
    expect(order).toEqual(["held", "online"]);
  });

  test("a machine that cannot be reached stops its own queue, not another machine's", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("b1"));
    outbox.submit(B, "messages/m1/reply", reply("b2"));
    outbox.submit(C, "messages/m2/reply", reply("c1"));
    const down = owner(null);
    expect(await outbox.drain(B, down.send)).toBe("unreachable");
    expect(down.sent).toEqual(["b1"]);
    expect(await outbox.drain(C, owner(ok).send)).toBe("empty");
    expect(outbox.get("c1")!.state).toBe("delivered");
    expect(outbox.list(B, "pending").map((e) => e.key)).toEqual(["b1", "b2"]);
  });
});

describe("rule 3: refused answers leave the outbox", () => {
  test("a 4xx ends the entry with a notice and it is never sent again (F3)", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    outbox.submit(B, "messages/m1/reply", reply("k2"));
    const answers = owner({ status: 409, body: { code: "thread_resolved" } }, ok);
    await outbox.drain(B, answers.send);
    await outbox.drain(B, answers.send);
    expect(answers.sent).toEqual(["k1", "k2"]);
    expect(outbox.get("k1")!.state).toBe("refused");
    expect(outbox.notices().map((e) => [e.key, e.notice!.kind])).toEqual([["k1", "refused"]]);
    outbox.dismiss("k1");
    expect(outbox.notices()).toHaveLength(0);
  });
});

describe("a held reply goes only on top of the held picks, marks and comments it carries", () => {
  const pick = (key: string, question: string, revision: number) => ({ idempotency_key: key, questions: [{ key: question, revision, answer: { selected: ["A"] } }] });
  const answered = (key: string, questions: { key: string; revision: number; message_id?: string }[], actions: { key: string }[] = []) => ({ idempotency_key: key, words: "", questions, ...(actions.length > 0 ? { actions } : {}) });
  const conflict: OutboxAnswer = { status: 409, body: { code: "question_revision_conflict", error: "This question changed on Laptop." } };

  test("a held pick refused there takes the reply that names its question with it, never sent; later writes still go, in order", async () => {
    const dir = dataDir();
    let outbox = InboxOutbox.open(dir);
    // While Laptop is away: A picked here on q (revision 3), then Send names q at the revision that pick makes there.
    outbox.submit(B, "messages/m1/picks", pick("k-pick", "q", 3));
    outbox.submit(B, "messages/m1/reply", answered("k-reply", [{ key: "q", revision: 4 }]));
    outbox.submit(B, "threads/t1/read", { idempotency_key: "k-read" });
    // Another question's answer, and another message's: they do not rely on that pick.
    outbox.submit(B, "messages/m1/reply", answered("k-other", [{ key: "q2", revision: 1 }]));
    outbox.submit(B, "messages/m2/reply", answered("k-m2", [{ key: "q", revision: 4 }]));
    // A restart in between: what it relies on is kept with it.
    outbox = InboxOutbox.open(dir);
    // Laptop is back: B was picked there meanwhile (q at 4 there), so the pick is refused.
    const answers = owner(conflict, ok);
    expect(await outbox.drain(B, answers.send)).toBe("empty");
    expect(answers.sent).toEqual(["k-pick", "k-read", "k-other", "k-m2"]);
    const held = outbox.get("k-reply")!;
    expect(held.state).toBe("refused");
    expect(held.left).toBe(false);
    // Refused with the pick's own answer, so the person is told why, as for the pick.
    expect([held.status, held.answer]).toEqual([409, conflict!.body]);
    expect(outbox.notices().map((e) => e.key)).toEqual(["k-pick", "k-reply"]);
    // Try again goes under a new key, from the thread as it is now: nothing waits, so nothing takes it with it.
    outbox.submit(B, "messages/m1/reply", answered("k-again", [{ key: "q", revision: 4 }]));
    await outbox.drain(B, owner(ok).send);
    expect(outbox.get("k-again")!.state).toBe("delivered");
  });

  test("a held pick delivered there: the reply goes after it", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/picks", pick("k-pick", "q", 3));
    // A pick on an earlier message of the same session, named with its message.
    outbox.submit(B, "messages/m0/picks", pick("k-pick0", "q0", 0));
    outbox.submit(B, "messages/m1/reply", answered("k-reply", [{ key: "q", revision: 4 }, { key: "q0", revision: 1, message_id: "m0" }]));
    const answers = owner(ok);
    await outbox.drain(B, answers.send);
    expect(answers.sent).toEqual(["k-pick", "k-pick0", "k-reply"]);
    expect(outbox.get("k-reply")!.state).toBe("delivered");
  });

  test("a held pick on another message's question, refused, takes the reply that names it there", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m0/picks", pick("k-pick0", "q0", 0));
    outbox.submit(B, "messages/m1/reply", answered("k-reply", [{ key: "q0", revision: 1, message_id: "m0" }]));
    const answers = owner(conflict, ok);
    await outbox.drain(B, answers.send);
    expect(answers.sent).toEqual(["k-pick0"]);
    expect(outbox.get("k-reply")!.state).toBe("refused");
  });

  test("an action item's held mark taken back before it left takes the reply carrying that item with it", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/actions/a-0123abcd", { idempotency_key: "k-mark", outcome: "done" });
    outbox.submit(B, "messages/m1/reply", answered("k-reply", [], [{ key: "a-0123abcd" }]));
    outbox.cancel("k-mark");
    const answers = owner(ok);
    await outbox.drain(B, answers.send);
    expect(answers.sent).toEqual([]);
    const held = outbox.get("k-reply")!;
    expect([held.state, held.notice?.kind]).toEqual(["refused", "refused"]);
  });

  test("a verdict goes after the held comment it names; that comment refused there, the verdict is never sent and says why", async () => {
    const comment = (key: string, id: string) => ({ idempotency_key: key, attachment_id: "att_1", version: "current", annotation: { id, type: "COMMENT", text: "Make it five" } });
    const verdict = (key: string, id: string) => ({ ...reply(key), annotation_ids: [id] });
    const gone: OutboxAnswer = { status: 404, body: { code: "attachment_not_found", error: "That file is gone." } };
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "annotations", comment("k-lands", "ann_a"));
    outbox.submit(B, "messages/m1/reply", verdict("k-goes", "ann_a"));
    outbox.submit(B, "annotations", comment("k-refused", "ann_b"));
    outbox.submit(B, "messages/m2/reply", verdict("k-stays", "ann_b"));
    const answers = owner(ok, ok, gone, ok);
    await outbox.drain(B, answers.send);
    expect(answers.sent).toEqual(["k-lands", "k-goes", "k-refused"]);
    const stays = outbox.get("k-stays")!;
    expect([stays.state, stays.left, stays.answer]).toEqual(["refused", false, gone!.body]);
    expect(outbox.notices().map((e) => e.key)).toEqual(["k-refused", "k-stays"]);
  });
});

describe("rule 4: Unlink and revoke empty the machine's outbox", () => {
  test("never left: not delivered; left: may have been delivered (F4)", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("left"));
    outbox.submit(B, "messages/m1/reply", reply("never"));
    await outbox.drain(B, owner(null).send);
    const dropped = outbox.dropMachine(B);
    expect(dropped.map((e) => [e.key, e.notice!.kind])).toEqual([
      ["left", "may_have_been_delivered"],
      ["never", "not_delivered"],
    ]);
    expect(outbox.list(B, "pending")).toHaveLength(0);
  });

  test("a 401 device_revoked stops the queue and drops every waiting entry", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    outbox.submit(B, "messages/m1/reply", reply("k2"));
    const revoked = owner({ status: 401, body: { code: "device_revoked" } });
    expect(await outbox.drain(B, revoked.send)).toBe("revoked");
    expect(revoked.sent).toEqual(["k1"]);
    expect(outbox.get("k1")!.notice!.kind).toBe("may_have_been_delivered");
    expect(outbox.get("k2")!.notice!.kind).toBe("not_delivered");
  });
});

describe("rule 7: the outbox is written atomically and survives a crash", () => {
  test("a held answer is on disk before submit returns, and reads back after a restart (F7)", () => {
    const dir = dataDir();
    InboxOutbox.open(dir).submit(B, "messages/m1/reply", reply("k1"));
    const reopened = InboxOutbox.open(dir);
    expect(reopened.list(B, "pending").map((e) => e.key)).toEqual(["k1"]);
  });

  test("a torn last line (a crash mid-append) loses only that line", () => {
    const dir = dataDir();
    const outbox = InboxOutbox.open(dir);
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    appendFileSync(join(dir, "inbox", "outbox", `${B}.jsonl`), '{"v":1,"key":"k2","machi');
    const reopened = InboxOutbox.open(dir);
    expect(reopened.list(B).map((e) => e.key)).toEqual(["k1"]);
    reopened.submit(B, "messages/m1/reply", reply("k3"));
    expect(InboxOutbox.open(dir).list(B).map((e) => e.key)).toEqual(["k1", "k3"]);
  });

  test("compaction writes a temp file and renames it; settled entries past their keep go", async () => {
    const dir = dataDir();
    let clock = new Date("2026-10-01T00:00:00Z");
    const outbox = InboxOutbox.open(dir, () => clock);
    outbox.submit(B, "messages/m1/reply", reply("old"));
    await outbox.drain(B, owner(ok).send);
    outbox.submit(B, "messages/m1/reply", reply("waiting"));
    clock = new Date(clock.getTime() + OUTBOX_KEEP_SETTLED_MS + 1000);
    const reopened = InboxOutbox.open(dir, () => clock);
    expect(reopened.list(B).map((e) => e.key)).toEqual(["waiting"]);
    const folder = join(dir, "inbox", "outbox");
    expect(readdirSync(folder)).toEqual([`${B}.jsonl`]);
    expect(readFileSync(join(folder, `${B}.jsonl`), "utf8").trim().split("\n")).toHaveLength(1);
  });
});

describe("rule 10: a request that has left is never reported not sent", () => {
  test("left is on disk before the request goes; an unreachable try stays sending", async () => {
    const dir = dataDir();
    const outbox = InboxOutbox.open(dir);
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    let onDisk: OutboxEntry | null = null;
    await outbox.drain(B, async () => {
      onDisk = InboxOutbox.open(dir).get("k1");
      return null;
    });
    expect(onDisk!.left).toBe(true);
    expect(outbox.get("k1")!.state).toBe("sending");
  });
});

describe("rule 12: Sending until the owner answers", () => {
  test("queued, then sending, then delivered only on the owner's 2xx", async () => {
    const outbox = InboxOutbox.open(dataDir());
    const states: string[] = [];
    outbox.onChange(({ entry }) => states.push(entry.state));
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    await outbox.drain(B, owner({ status: 500, body: {} }).send);
    await outbox.drain(B, owner(ok).send);
    expect(states).toEqual(["queued", "sending", "sending", "delivered"]);
  });

  test("waitSettled answers at once when the owner does, and gives up after its time otherwise", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    const quick = outbox.waitSettled("k1", 1000);
    void outbox.drain(B, owner(ok).send);
    expect((await quick)!.state).toBe("delivered");
    outbox.submit(B, "messages/m1/reply", reply("k2"));
    expect((await outbox.waitSettled("k2", 20))!.state).toBe("queued");
  });
});

describe("rule 17 and the 5xx bound", () => {
  test("only a revoked or unknown token stops a link; everything else is a refusal or a retry", () => {
    expect(classifyAnswer(ok)).toBe("delivered");
    expect(classifyAnswer({ status: 201, body: {} })).toBe("delivered");
    expect(classifyAnswer({ status: 401, body: { code: "device_revoked" } })).toBe("revoked");
    expect(classifyAnswer({ status: 401, body: { code: "device_token_invalid" } })).toBe("revoked");
    expect(classifyAnswer({ status: 401, body: { code: "something_else" } })).toBe("retry");
    expect(classifyAnswer({ status: 409, body: { code: "question_revision_conflict" } })).toBe("refused");
    expect(classifyAnswer({ status: 404, body: { code: "message_not_found" } })).toBe("refused");
    expect(classifyAnswer({ status: 422, body: { code: "validation_error" } })).toBe("refused");
    expect(classifyAnswer({ status: 408, body: {} })).toBe("retry");
    expect(classifyAnswer({ status: 429, body: {} })).toBe("retry");
    expect(classifyAnswer({ status: 500, body: {} })).toBe("retry");
    expect(classifyAnswer(null)).toBe("retry");
  });

  test("a write the owner keeps failing with 5xx is parked, and the queue moves on", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("poison"));
    outbox.submit(B, "messages/m1/reply", reply("next"));
    const broken = owner({ status: 500, body: { code: "internal_error" } });
    for (let i = 1; i < OUTBOX_MAX_SERVER_ERRORS; i++) expect(await outbox.drain(B, broken.send)).toBe("server_error");
    expect(outbox.get("next")!.state).toBe("queued");
    const answers = owner({ status: 500, body: {} }, ok);
    expect(await outbox.drain(B, answers.send)).toBe("empty");
    expect(outbox.get("poison")!.state).toBe("parked");
    expect(outbox.get("poison")!.notice!.kind).toBe("may_have_been_delivered");
    expect(outbox.get("next")!.state).toBe("delivered");
  });

  test("a proxy's 502, 503 or 504 (the owner never got it) is not counted: such a write is never parked as maybe delivered", async () => {
    const outbox = InboxOutbox.open(dataDir());
    outbox.submit(B, "messages/m1/reply", reply("k1"));
    for (const status of [502, 503, 504, 502, 503, 504, 502]) {
      expect(await outbox.drain(B, owner({ status, body: {} }).send)).toBe("unreachable");
    }
    expect(outbox.get("k1")).toMatchObject({ state: "sending", errors: 0, notice: null });
    expect(await outbox.drain(B, owner(ok).send)).toBe("empty");
    expect(outbox.get("k1")!.state).toBe("delivered");
  });
});

describe("rule 11: late words are refused by what the person saw", () => {
  const message = (id: string, kind: "agent" | "person") =>
    ({ id, author: kind === "agent" ? { kind, host: null, session: null, name: null } : { kind } }) as InboxMessage;
  const seq: Record<string, number> = { m1: 3, m2: 5, r1: 7 };
  test("an agent message after the seen seq makes the reply stale; the person's own do not", () => {
    const thread = [message("m1", "agent"), message("m2", "agent"), message("r1", "person")];
    expect(replyIsStale(thread, 5, (id) => seq[id] ?? null)).toBe(false);
    expect(replyIsStale(thread, 4, (id) => seq[id] ?? null)).toBe(true);
  });
});

describe("Re-ask all is this Inbox's own: the door does not take it", () => {
  test("a phone or a linked machine asking POST threads/:id/reask finds no route; the per-message Re-ask is still there", () => {
    for (const machine of [false, true]) {
      expect(doorRouteOf("POST", "threads/msg_01K7000000000000000000ABCD/reask", machine)).toBeNull();
      expect(doorRouteOf("POST", "messages/msg_01K7000000000000000000ABCD/reask", machine)?.windowPath).toBe("/api/inbox/messages/msg_01K7000000000000000000ABCD/reask");
    }
  });
});

describe("rule 8: every door write is classified, and only small JSON is held", () => {
  /** The door's POST routes in words, each `(a|b|c)` of plain words split into one name per word. */
  const doorWrites = () =>
    doorRouteNames()
      .filter((name) => name.startsWith("POST "))
      .flatMap((name) => {
        const words = /\(([a-z-]+(?:\|[a-z-]+)+)\)/.exec(name);
        return words ? words[1]!.split("|").map((word) => name.replace(words[0]!, word)) : [name];
      });

  test("each door write says why a second copy is safe: the store's key, or a state; a new route fails here", () => {
    expect(doorWrites().filter((name) => !(name in DOOR_WRITES))).toEqual([]);
    expect(Object.keys(DOOR_WRITES).filter((name) => !doorWrites().includes(name))).toEqual([]);
  });

  test("the door's file routes are exactly the ones never held", () => {
    const files = Object.entries(DOOR_WRITES)
      .filter(([, kind]) => kind === "file")
      .map(([name]) => name);
    // A route's pattern in the table's words: `threads\/([^/]+)\/canvas\/files` is `threads/:id/canvas/files`.
    const raw = doorWriteRoutes()
      .filter((route) => route.raw)
      .map((route) => `POST ${route.route.replace(/^\^|\$$/g, "").replaceAll("([^/]+)", ":id").replaceAll("\\/", "/")}`);
    expect(files.sort()).toEqual(raw.sort());
  });

  test("the forward holds or passes a write by its route in this table, never by its Content-Type; an unclassified route has no kind", () => {
    expect(doorWriteKind("messages/msg_1/reply")).toBe("append");
    expect(doorWriteKind("messages")).toBe("append");
    expect(doorWriteKind("threads/msg_1/read")).toBe("set");
    expect(doorWriteKind("messages/msg_1/actions/a-0123abcd-2")).toBe("set");
    expect(doorWriteKind("messages/msg_1/guide/annotations")).toBe("set");
    expect(doorWriteKind("uploads")).toBe("file");
    expect(doorWriteKind("markups")).toBe("file");
    expect(doorWriteKind("messages/msg_1/reply/extra")).toBeNull();
    expect(doorWriteKind("messages/msg_1/actions/not-an-action")).toBeNull();
    expect(doorWriteKind("settings")).toBeNull();
    // On the door for a phone, in the table, and still never forwarded: a held one would answer no upload id.
    expect(DOOR_WRITES["POST uploads/reuse"]).toBe("local");
    expect(doorWriteKind("uploads/reuse")).toBeNull();
    // A star and the person's Priority live on the thread's own machine (inbox-linked-marks): held and sent there like a snooze.
    expect(doorWriteKind("threads/msg_1/pin")).toBe("set");
    expect(doorWriteKind("pins")).toBe("set");
    expect(doorWriteKind("threads/msg_1/priority")).toBe("set");
    // An agent's face and given name live on the agent's own machine: held and sent there too.
    expect(doorWriteKind("agent-faces")).toBe("set");
    // A thread's tag lives on the thread's own machine, and a tag's rename, delete and Undo on each machine holding it.
    expect(doorWriteKind("threads/msg_1/tags")).toBe("set");
    expect(doorWriteKind("initiatives/ini_1")).toBe("set");
    // A Board card lives on its project's machine: its writes are held and sent there. The lane marks run gh, and stay here.
    expect(doorWriteKind("cards/crd_1")).toBe("set");
    expect(doorWriteKind("cards/move")).toBe("set");
    expect(doorWriteKind("cards/seen")).toBe("set");
    expect(doorWriteKind("cards/dropped/seen")).toBe("set");
    expect(doorWriteKind("cards/marks")).toBeNull();
    // A New card for an agent there is made now or not at all: never one card later with no message sent for it.
    expect(doorWriteKind("cards")).toBe("now");
    // A linked machine's PR: closed, reopened or merged by that machine's gh / glab, never held. A thread's PRs are held.
    // A review thread started there keeps its PRs there, never held either.
    for (const verb of ["close", "reopen", "merge", "owner"]) expect(doorWriteKind(`pulls/${verb}`)).toBe("forge");
    expect(doorWriteKind("pulls/review")).toBeNull();
    expect(doorWriteKind("pulls/risk")).toBeNull();
    expect(doorWriteKind("threads/msg_1/pulls")).toBe("set");
    // A Combine, and a Tidy with the person's words, go now from the window or not at all: one held for days would
    // archive or change threads nobody is looking at. A Tidy without words, a Combine's Stop and Undo are held.
    expect(doorWriteKind("combine")).toBe("now");
    expect(forwardsNow("combine", {})).toBe(true);
    expect(forwardsNow("tidy", { words: "Close what shipped" })).toBe(true);
    expect(forwardsNow("tidy", { words: "   " })).toBe(false);
    expect(forwardsNow("tidy", {})).toBe(false);
    expect(doorWriteKind("tidy")).toBe("append");
    expect(forwardsNow("combine/cmb_01M7EQBR93W3RGJF4AA831AJ12/undo", {})).toBe(false);
    expect(doorWriteKind("combine/cmb_01M7EQBR93W3RGJF4AA831AJ12/cancel")).toBe("set");
    expect(forwardsNow("open-in/file/attach", {})).toBe(true);
    // A press on a linked computer's coordinator goes now from the window or not at all (its answer is drawn at once; a
    // Switch or Restart starts an agent there). Making one there is not forwarded.
    for (const action of ["end", "instructions", "settings", "clear", "restart", "switch"]) expect(doorWriteKind(`coordinators/coo_01KBZ0000000000000000000AB/${action}`)).toBe("now");
    expect(doorWriteKind("coordinators")).toBeNull();
    expect(doorWriteKind("coordinators/coo_01KBZ0000000000000000000AB/flags")).toBeNull();
  });

  test("the receiving door refuses a Combine or a worded Tidy without the window's mark, and nothing else", () => {
    const bare = { window: false };
    const pressed = { window: true };
    expect(doorRefusesBare(bare, "combine", {})).toBe(true);
    expect(doorRefusesBare(bare, "tidy", { words: "Close what shipped" })).toBe(true);
    // A press in the other machine's window passes; so does any call not through the door (this Inbox's own window).
    expect(doorRefusesBare(pressed, "combine", {})).toBe(false);
    expect(doorRefusesBare(pressed, "tidy", { words: "Close what shipped" })).toBe(false);
    expect(doorRefusesBare(null, "combine", {})).toBe(false);
    // A Tidy without words is held and replayed without the mark: never refused.
    expect(doorRefusesBare(bare, "tidy", { words: "   " })).toBe(false);
    expect(doorRefusesBare(bare, "tidy", {})).toBe(false);
    // A Combine's Stop and Undo are held too; the file attach has its own check (inbox-open-in.ts).
    expect(doorRefusesBare(bare, "combine/cmb_01M7EQBR93W3RGJF4AA831AJ12/undo", {})).toBe(false);
    expect(doorRefusesBare(bare, "open-in/file/attach", {})).toBe(false);
  });

  test("an Inbox that never holds a write keeps no outbox folder", () => {
    const dir = dataDir();
    InboxOutbox.open(dir);
    expect(existsSync(join(dir, "inbox", "outbox"))).toBe(false);
  });

  test("a body too large to hold is refused before anything is written", () => {
    const outbox = InboxOutbox.open(dataDir());
    expect(() => outbox.submit(B, "messages/m1/reply", { idempotency_key: "big", words: "x".repeat(300 * 1024) })).toThrow(/at most/);
    expect(outbox.list(B)).toHaveLength(0);
  });
});

describe("a file's comment held for another machine (the window's comment row relies on both)", () => {
  const comment = (key: string, text: string) => ({ idempotency_key: key, attachment_id: "att_1", version: "current", annotation: { id: "ann_a", type: "COMMENT", text } });

  test("the same key while queued answers its entry and queues nothing; the same id under a new key is sent after it, in order", async () => {
    const outbox = InboxOutbox.open(dataDir());
    const first = outbox.submit(B, "annotations", comment("k1", "The legend is cut off."));
    const again = outbox.submit(B, "annotations", comment("k1", "The legend is cut off."));
    expect([first.fresh, again.fresh, again.entry.key, again.entry.state]).toEqual([true, false, "k1", "queued"]);
    expect(outbox.list(B)).toHaveLength(1);
    outbox.submit(B, "annotations", comment("k2", "The legend and the scale are cut off."));
    const laptop = owner(ok);
    await outbox.drain(B, laptop.send);
    expect(laptop.sent).toEqual(["k1", "k2"]);
    expect(outbox.list(B).map((entry) => [entry.key, entry.state, (entry.body.annotation as { text: string }).text])).toEqual([
      ["k1", "delivered", "The legend is cut off."],
      ["k2", "delivered", "The legend and the scale are cut off."],
    ]);
  });
});

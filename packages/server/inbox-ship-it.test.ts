/**
 * Ship it on a thread, with a real Inbox store (no server) and a fake clock. What regresses here:
 *  - a press that sends the instruction twice, or sets nothing;
 *  - reminders that never come, pile up while one waits, or go on after shipped, stuck or Stop, or stop at a restart;
 *  - a shipped thread left open, or a stuck one left in Quiet;
 *  - New message's Ship it starting a thread that does not ship.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { SHIP_IT_INSTRUCTION, SHIP_IT_REMINDER, SHIP_IT_STOP_LINE, shipItAnswers } from "@plannotator/core/inbox-pull-handoff";
import { isShipItReaction, SHIP_IT_REMIND_MS } from "@plannotator/core/inbox-ship-it";
import type { InboxAuthor, InboxListRow } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxCompose } from "./inbox-compose";
import { registerInboxThreadPullsTool } from "./inbox-mcp-pulls";
import { createInboxShipIt, SHIP_IT_NO_AGENT_TEXT } from "./inbox-ship-it";

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_harbor", name: "Claude Code" };
const MIN = 60_000;

function world() {
  const dir = mkdtempSync(join(tmpdir(), "ship-it-"));
  // One fake clock for the store's times and the reminders'.
  let now = Date.parse("2026-12-13T09:00:00Z");
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const live = new Set(["ses_harbor"]);
  const control = createInboxShipIt({ store, agents: { message: (id) => store.message(id), threadMessageIds: (id) => store.threadMessageIds(id), sessionLive: (s) => live.has(s) }, now: () => now });
  const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "The retry fix is ready.", subject: "Retry fix", wakes: true }).message.id;
  const all = () => store.threadMessageIds(thread).map((id) => store.message(id)!);
  const reminders = () => all().filter((m) => m.ship_note?.kind === "remind");
  const row = (): InboxListRow => control.row(store.listRows().find((r) => r.thread_id === thread)!);
  const deliver = (id: string) => store.recordDelivery(store.deliveryIdOf(store.message(id)!, "ses_harbor"), { host: "claude-code", session: "ses_harbor" });
  const later = (ms: number) => {
    now += ms;
    control.tick();
  };
  let handler: ((input: Record<string, unknown>) => Promise<{ content: { text: string }[] }>) | null = null;
  registerInboxThreadPullsTool({ registerTool: (_n: string, _c: unknown, run: typeof handler) => (handler = run) } as unknown as McpServer, { store, shipItReport: control.report });
  const ship = async (kind: string, text: string, session: string | null = "ses_harbor", threadId = thread) => (await handler!({ thread_id: threadId, ship: { kind, text }, ...(session ? { agent_session: session } : {}) })).content[0]!.text;
  return { dir, store, project, control, thread, all, reminders, row, deliver, later, ship, live, now: () => now };
}

/** A restart at `at`: a new store and control on the same folder, the clock picked up from what the store holds. */
function restartAt(dir: string, at: number) {
  const store = InboxStore.open(dir, { now: () => new Date(at) });
  const control = createInboxShipIt({ store, agents: { message: (id) => store.message(id), threadMessageIds: (id) => store.threadMessageIds(id), sessionLive: () => true }, now: () => at });
  control.resume();
  control.tick();
  control.close();
  return { store, reminders: (thread: string) => store.threadMessageIds(thread).map((id) => store.message(id)!).filter((m) => m.ship_note?.kind === "remind") };
}

describe("Ship it on a thread", () => {
  test("a press sends the instruction once and the thread ships in Quiet; another press sends nothing", () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.control.press(w.thread, "press-2");
    const sent = w.all().filter((m) => m.author.kind === "person" && m.body === SHIP_IT_INSTRUCTION);
    expect(sent).toHaveLength(1);
    expect(w.store.recipientOf(sent[0]!)?.session).toBe("ses_harbor");
    expect(w.store.message(w.thread)!.ship_it).toMatchObject({ instruction_id: sent[0]!.id, agent: { session: "ses_harbor" } });
    expect(w.row().section).toBe("quiet");
  });

  test("reminders come on the clock, one at a time, and stop when it ships; a restart keeps the clock", async () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.deliver(w.all().at(-1)!.id);
    w.later(SHIP_IT_REMIND_MS - MIN);
    expect(w.reminders()).toHaveLength(0);
    w.later(2 * MIN);
    expect(w.reminders()).toHaveLength(1);
    expect(w.reminders()[0]!.body).toBe(SHIP_IT_REMINDER);
    expect(w.reminders()[0]!.to?.session).toBe("ses_harbor");
    // Not delivered yet: no second one, however long it waits.
    w.later(3 * SHIP_IT_REMIND_MS);
    expect(w.reminders()).toHaveLength(1);
    w.deliver(w.reminders()[0]!.id);
    w.later(SHIP_IT_REMIND_MS);
    expect(w.reminders()).toHaveLength(2);
    w.deliver(w.reminders()[1]!.id);

    w.control.close();
    expect(restartAt(w.dir, w.now() + SHIP_IT_REMIND_MS + MIN).reminders(w.thread)).toHaveLength(3);
  });

  test("through thread_pulls, stuck comes back to the person as the agent's question (bold, Waiting on you); answered, it ships again; merged archives it", async () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.deliver(w.all().at(-1)!.id);
    expect(await w.ship("stuck", "Needs the deploy key for harbor")).toContain(shipItAnswers.stuck);
    const asked = w.all().at(-1)!;
    expect(asked.author).toMatchObject({ kind: "agent", session: "ses_harbor" });
    const q = w.store.questionsOf(asked.id)[0]!;
    expect(q.state).toBe("open");
    expect(w.row()).toMatchObject({ section: "waiting", unread: true });
    expect(w.row().ship_it?.stuck?.text).toBe("Needs the deploy key for harbor");
    w.later(2 * SHIP_IT_REMIND_MS);
    expect(w.reminders()).toHaveLength(0);
    // The person answers: it ships again, in Quiet, no longer stuck, and the clock starts from their words.
    w.later(MIN);
    w.store.sendReply(asked.id, { questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "text", prompt: q.prompt, selected: [], text: "Added the key." } }], idempotency_key: "r-1" });
    expect(w.row().section).toBe("quiet");
    expect(w.row().ship_it?.stuck).toBeNull();

    expect(await w.ship("merged", "Merged harbor#12")).toContain(shipItAnswers.shipped);
    expect(w.store.message(w.thread)!.resolved_at).not.toBeNull();
    expect(w.row().ship_it?.shipped?.text).toBe("Merged harbor#12");
    w.later(3 * SHIP_IT_REMIND_MS);
    expect(w.reminders()).toHaveLength(0);
  });

  test("a question from the shipping agent brings the thread back to the person, bold, in its own group", () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    expect(w.row().section).toBe("quiet");
    w.store.sendMessage({ project_id: w.project.id, author: AGENT, body: ":::question\nMerge to main or to release?\n:::", reply_to: w.all().at(-1)!.id });
    expect(w.row()).toMatchObject({ section: "waiting", unread: true });
  });

  test("while the shipping agent's own question waits on the person, no reminders; they resume once the person writes", () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.deliver(w.all().at(-1)!.id);
    const asked = w.store.sendMessage({ project_id: w.project.id, author: AGENT, body: ":::question\nMerge to main or to release?\n:::", reply_to: w.all().at(-1)!.id }).message;
    w.later(3 * SHIP_IT_REMIND_MS);
    expect(w.reminders()).toHaveLength(0);
    w.store.sendReply(asked.id, { words: "Give me a minute.", questions: [], idempotency_key: "r-1" });
    w.later(SHIP_IT_REMIND_MS + MIN);
    expect(w.reminders()).toHaveLength(1);
  });

  test("stuck again while its question is open writes no second question; the thread stays stuck", async () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    const asked = () => w.all().filter((m) => m.author.kind === "agent" && m.body.startsWith(":::question"));
    expect(await w.ship("stuck", "Needs the deploy key")).toContain(shipItAnswers.stuck);
    expect(await w.ship("stuck", "Needs the deploy key")).toContain(shipItAnswers.stuck);
    expect(asked()).toHaveLength(1);
    expect(w.row().ship_it?.stuck?.text).toBe("Needs the deploy key");
  });

  test("archived while shipping, the agent's message without reply_to lands in this thread; a report from another thread still ships this one", async () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.deliver(w.all().at(-1)!.id);
    // Open, its message without reply_to starts a thread of its own, as any; a report from there still ships this one.
    const other = w.store.sendMessage({ project_id: w.project.id, author: AGENT, body: "Opened harbor#15." }).message.thread_id;
    expect(other).not.toBe(w.thread);
    w.store.resolveThread(w.thread, true, "person");
    expect(w.store.sendMessage({ project_id: w.project.id, author: AGENT, body: "CI is green on harbor#15." }).message.thread_id).toBe(w.thread);
    expect(await w.ship("merged", "Merged harbor#15", "ses_harbor", other)).toContain(shipItAnswers.shipped);
    expect(w.store.message(w.thread)!.ship_it?.shipped?.text).toBe("Merged harbor#15");
    w.later(3 * SHIP_IT_REMIND_MS);
    expect(w.reminders()).toHaveLength(0);
    // Shipped, the archived thread is no one's: the next message starts a new thread.
    expect(w.store.sendMessage({ project_id: w.project.id, author: AGENT, body: "Anything else?" }).message.thread_id).not.toBe(w.thread);
  });

  test("archived by hand, it ships on: reminders keep coming, after a restart too; merged marks it shipped", async () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.deliver(w.all().at(-1)!.id);
    w.store.resolveThread(w.thread, true, "person");
    w.later(SHIP_IT_REMIND_MS + MIN);
    expect(w.reminders()).toHaveLength(1);
    w.deliver(w.reminders()[0]!.id);
    w.control.close();
    expect(restartAt(w.dir, w.now() + SHIP_IT_REMIND_MS + MIN).reminders(w.thread)).toHaveLength(2);
    expect(await w.ship("merged", "Merged harbor#14")).toContain(shipItAnswers.shipped);
    expect(w.row().ship_it?.shipped?.text).toBe("Merged harbor#14");
  });

  test("only a session in the thread reports on it: none, or another thread's, is refused and changes nothing", async () => {
    const w = world();
    w.store.sendMessage({ project_id: w.project.id, author: { ...AGENT, session: "ses_fern" }, body: "Docs build is green.", subject: "fern-api docs" });
    w.control.press(w.thread, "press-1");
    for (const session of [null, "ses_fern"]) expect(await w.ship("merged", "Merged harbor#12", session)).toContain(shipItAnswers.notMember);
    expect(w.store.message(w.thread)!.resolved_at).toBeNull();
    expect(w.store.message(w.thread)!.ship_it?.shipped).toBeFalsy();
  });

  test("no agent to remind (nobody addressed): stuck at once with the reason, not Shipping forever", () => {
    const w = world();
    w.control.started({ ...w.store.message(w.thread)!, to: null });
    w.later(MIN);
    expect(w.store.message(w.thread)!.ship_it?.stuck?.text).toBe(SHIP_IT_NO_AGENT_TEXT);
    expect(w.row().section).toBe("waiting");
    expect(w.reminders()).toHaveLength(0);
  });

  test("Stop ends the reminders and tells the agent once", () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.control.stop(w.thread);
    expect(w.store.message(w.thread)!.ship_it).toBeNull();
    expect(w.all().filter((m) => m.body === SHIP_IT_STOP_LINE)).toHaveLength(1);
    w.later(3 * SHIP_IT_REMIND_MS);
    expect(w.reminders()).toHaveLength(0);
  });

  test("a session gone for good: one reminder waits, then the thread is stuck with the person", () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.deliver(w.all().at(-1)!.id);
    w.live.delete("ses_harbor");
    w.later(SHIP_IT_REMIND_MS + MIN);
    expect(w.reminders()).toHaveLength(1);
    w.later(SHIP_IT_REMIND_MS);
    expect(w.store.message(w.thread)!.ship_it?.stuck).toBeTruthy();
    expect(w.row().section).toBe("waiting");
  });

  test("the Ship it reaction ships as the press does, its own words never go; taking it back does not stop", () => {
    const w = world();
    const instructions = () => w.all().filter((m) => m.author.kind === "person" && m.body === SHIP_IT_INSTRUCTION);
    w.control.react(w.thread, { emoji: "🎉" });
    expect(w.store.message(w.thread)!.ship_it ?? null).toBeNull();
    w.control.react(w.thread, { emoji: "🚢", label: "Ship it" });
    expect(instructions()).toHaveLength(1);
    expect(w.store.message(w.thread)!.ship_it?.instruction_id).toBe(instructions()[0]!.id);
    w.store.ackMessage(w.thread, false);
    w.deliver(instructions()[0]!.id);
    w.later(SHIP_IT_REMIND_MS + MIN);
    expect(w.reminders()).toHaveLength(1);
    w.control.react(w.thread, { emoji: "🚢" });
    w.later(MIN);
    w.store.settleAcks(10_000);
    expect(instructions()).toHaveLength(1);
    expect(w.store.message(w.thread)!.ack?.not_sent).toBe("shipping");
    expect(w.all().filter((m) => m.ack_of)).toHaveLength(0);
  });

  test("already shipping, the Ship it reaction on the agent's next message sends nothing", () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    const next = w.store.sendMessage({ project_id: w.project.id, author: AGENT, body: "Rebased; checks are running.", reply_to: w.all().at(-1)!.id }).message.id;
    w.control.react(next, { emoji: "🚀", label: "ship it!" });
    w.later(MIN);
    w.store.settleAcks(10_000);
    expect(w.all().filter((m) => m.author.kind === "person" && m.body === SHIP_IT_INSTRUCTION)).toHaveLength(1);
    expect(w.store.message(next)!.ack).toMatchObject({ reaction: { emoji: "🚀" }, not_sent: "shipping" });
    expect(w.all().filter((m) => m.ack_of)).toHaveLength(0);
  });

  test("Stop inside the Ship it reaction's window: the stop line goes, the reaction's own words never do", () => {
    const w = world();
    w.control.react(w.thread, { emoji: "🚢", label: "Ship it" });
    w.control.stop(w.thread);
    w.later(MIN);
    w.store.settleAcks(10_000);
    expect(w.store.message(w.thread)!.ack?.not_sent).toBe("shipping");
    expect(w.all().filter((m) => m.ack_of)).toHaveLength(0);
    expect(w.all().at(-1)!.body).toBe(SHIP_IT_STOP_LINE);
  });

  test("a Ship it reaction whose press fails is not kept: the reaction before it stays, nothing ships", () => {
    const w = world();
    w.control.react(w.thread, { emoji: "🎉" });
    w.store.sendReply = () => {
      throw new Error("disk full");
    };
    expect(() => w.control.react(w.thread, { emoji: "🚢", label: "Ship it" })).toThrow("disk full");
    expect(w.store.message(w.thread)!.ack?.reaction).toEqual({ emoji: "🎉" });
    expect(w.store.message(w.thread)!.ship_it ?? null).toBeNull();
  });

  test("New message's Ship it: the first message carries the instruction and the thread ships", async () => {
    const w = world();
    const compose = createInboxCompose({
      store: w.store,
      serverSession: "srv",
      live: { composeTarget: () => ({ host: "claude-code", session: "ses_harbor", root: "/work/harbor" }), allLive: () => [] } as never,
      resolveProject: async () => w.project,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status) => Response.json(body, { status: status ?? 200 }),
      shipIt: { started: (first) => w.control.started(first) },
    });
    const url = new URL("http://127.0.0.1/api/inbox/messages");
    const req = new Request(url, { method: "POST", body: JSON.stringify({ to: { host: "claude-code", session: "ses_harbor" }, body: "Bump the ledger timeout.", idempotency_key: "new-1", ship_it: true }) });
    const answer = (await (await compose.route(req, url))!.json()) as { thread_id: string };
    const root = w.store.message(answer.thread_id)!;
    expect(root.body).toBe(`Bump the ledger timeout.\n\n${SHIP_IT_INSTRUCTION}`);
    expect(root.ship_it?.instruction_id).toBe(root.id);
    expect(w.control.row(w.store.listRows().find((r) => r.thread_id === answer.thread_id)!).section).toBe("quiet");
  });
});

describe("isShipItReaction", () => {
  test("by its name, whatever the emoji, case or spaces; 🚢 alone; never with a skill (it stays a skill)", () => {
    expect(isShipItReaction({ emoji: "🎉", label: "  SHIP IT!  " })).toBe(true);
    expect(isShipItReaction({ emoji: "🚀", label: "Ship  it" })).toBe(true);
    expect(isShipItReaction({ emoji: "🚢" })).toBe(true);
    expect(isShipItReaction({ emoji: "🚢", label: "Ferry" })).toBe(false);
    expect(isShipItReaction({ emoji: "🚢", label: "Ship it", skill: "release" })).toBe(false);
    expect(isShipItReaction({ emoji: "🚢", label: "Shipit" })).toBe(false);
  });
});

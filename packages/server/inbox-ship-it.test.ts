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
import { SHIP_IT_INSTRUCTION, SHIP_IT_REMINDER, SHIP_IT_STOP_LINE } from "@plannotator/core/inbox-pull-handoff";
import { SHIP_IT_REMIND_MS } from "@plannotator/core/inbox-ship-it";
import type { InboxAuthor, InboxListRow } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxCompose } from "./inbox-compose";
import { registerInboxThreadPullsTool } from "./inbox-mcp-pulls";
import { createInboxShipIt } from "./inbox-ship-it";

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
  const ship = async (kind: string, text: string) => (await handler!({ thread_id: thread, ship: { kind, text }, agent_session: "ses_harbor" })).content[0]!.text;
  return { dir, store, project, control, thread, all, reminders, row, deliver, later, ship, live, now: () => now };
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

    // A restart: a new store and control on the same folder pick the clock up from what the store holds.
    w.control.close();
    const at = w.now() + SHIP_IT_REMIND_MS + MIN;
    const again = InboxStore.open(w.dir, { now: () => new Date(at) });
    const control = createInboxShipIt({ store: again, agents: { message: (id) => again.message(id), threadMessageIds: (id) => again.threadMessageIds(id), sessionLive: () => true }, now: () => at });
    control.resume();
    control.tick();
    control.close();
    const after = again.threadMessageIds(w.thread).map((id) => again.message(id)!).filter((m) => m.ship_note?.kind === "remind");
    expect(after).toHaveLength(3);
  });

  test("stuck gives it back to the person and pauses reminders; merged archives it, the trace kept, and reminders end", async () => {
    const w = world();
    w.control.press(w.thread, "press-1");
    w.deliver(w.all().at(-1)!.id);
    await w.ship("stuck", "Needs the deploy key for harbor");
    expect(w.row().section).toBe("waiting");
    expect(w.row().ship_it?.stuck?.text).toBe("Needs the deploy key for harbor");
    w.later(2 * SHIP_IT_REMIND_MS);
    expect(w.reminders()).toHaveLength(0);
    // The person answers: it ships again, in Quiet, and the clock starts from their words.
    w.later(MIN);
    const agentMessage = w.all().filter((m) => m.author.kind === "agent").at(-1)!;
    w.store.sendReply(agentMessage.id, { words: "Added the key.", questions: [], idempotency_key: "r-1" } as never);
    expect(w.row().section).toBe("quiet");

    expect(await w.ship("merged", "Merged harbor#12")).toContain("archived");
    expect(w.store.message(w.thread)!.resolved_at).not.toBeNull();
    expect(w.row().ship_it?.shipped?.text).toBe("Merged harbor#12");
    w.later(3 * SHIP_IT_REMIND_MS);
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

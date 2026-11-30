/**
 * Take back says the agent never got the reply. A reply that sent answers can be taken back, so no agent may learn
 * those answers as sent while it still can: the thread's read that shows "sent: <answer>" (with the reply itself
 * outside its window) marks the reply read, as a read of the reply does, and so does a linked computer's read; an
 * agent's decision export reads an answer that can still be taken back as the take-back would leave it (a draft).
 * Failures to catch: a windowed or far read that shows a sent answer and leaves Take back offered; an agent's export
 * that lists it decided; the person's export changed; the answer missing from the agent's export after delivery; a
 * plain reply (no answers) marked read by a read that did not show it. On real stores in temp dirs, in process (no
 * Inbox): the MCP tool's handler, the far read's door answer, the export route, the agent door and the commands' fetch
 * against a stand-in on 127.0.0.1.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor, InboxQuestion } from "@plannotator/core/inbox-types";
import type { DecisionExportV1 } from "@plannotator/core/inbox-decisions";
import { InboxSearchIndex } from "@plannotator/shared/inbox/search";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { localRouteFetch } from "../../apps/hook/server/inbox-route-fetch";
import { inboxAgentRouteAction } from "./inbox-agent-routes";
import { inboxAgentReads, inboxDecisionExportRoute, threadDecisionExport } from "./inbox-decision-export";
import { agentSearchDoorAnswer } from "./inbox-far-find";
import { agentReadDoorAnswer } from "./inbox-far-read";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const roots: string[] = [];
let savedDataDir: string | undefined;
let dataDir = "";
beforeAll(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-take-back-agents-data-")));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterAll(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const QUESTION = ["The ledger export is ready.", "", ":::question", "Which format?", "", "- [ ] CSV", "- [ ] Parquet", ":::"].join("\n");

/** An agent's question, the person's pick on it, and their reply that sent it (not delivered: it can be taken back). */
function answered(options: { body?: string } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-take-back-agents-")));
  roots.push(root);
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "ledger", root: join(root, "ledger") });
  const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: options.body ?? QUESTION, wakes: true }).message;
  const q = store.questionsOf(asked.id)[0];
  if (q) {
    store.savePicks(asked.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Parquet"] } }]);
  }
  const questions = q ? [{ key: q.key, revision: now(store, asked.id, q.key).revision }] : [];
  const { reply } = store.sendReply(asked.id, { idempotency_key: "k1", words: "Ship it Friday.", questions });
  const context = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project } as unknown as InboxMcpContext;
  const tools = () => (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  return { store, asked, key: q?.key ?? "", reply, tools, context };
}

const now = (store: InboxStore, messageId: string, key: string): InboxQuestion => store.questionsOf(messageId).find((q) => q.key === key)!;

const takeBackRefusal = (store: InboxStore, id: string): string | null => {
  try {
    store.takeBack(id);
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "error";
  }
};

describe("a read that shows a sent answer ends its reply's take-back", () => {
  test("read_thread before the reply: shows 'sent: Parquet', and the reply is then the agent's (Take back refused)", async () => {
    const { store, asked, reply, tools } = answered();
    expect(store.takeBackable(reply.id)).toBe(true);
    const read = await tools().read_thread!.handler({ thread_id: asked.thread_id, before: reply.id, agent_session: "ses_a" }, {});
    expect(read.isError).toBeUndefined();
    // The reply is outside the window; its answer is not.
    expect(read.structuredContent!.thread.messages.map((m: { id: string }) => m.id)).toEqual([asked.id]);
    expect(read.content[0]!.text).toContain('sent: "Parquet"');
    expect(store.takeBackable(reply.id)).toBe(false);
    expect(takeBackRefusal(store, reply.id)).toBe("agent_has_it");
    expect(store.message(reply.id)?.read_by_agent?.session).toBe("ses_a");
  });

  test("a plain reply (no answers) outside the window stays the person's to take back, as before", async () => {
    const { store, asked, reply, tools } = answered({ body: "The ledger export is ready." });
    await tools().read_thread!.handler({ thread_id: asked.thread_id, before: reply.id, agent_session: "ses_a" }, {});
    expect(store.takeBackable(reply.id)).toBe(true);
  });

  test("a linked computer's read of the thread marks the reply read (no session); a plain reply too when it shows it, not when it does not", async () => {
    const door = (store: InboxStore, search: string) => agentReadDoorAnswer({ store, stepsOn: () => false }, new URL(`http://door.local/api/inbox/device/agent-read${search}`));
    const held = answered();
    const answer = (await (await door(held.store, `?thread_id=${held.asked.thread_id}&before=${held.reply.id}`)).json()) as { result: { thread: { messages: { id: string }[] } } };
    expect(answer.result.thread.messages.map((m) => m.id)).toEqual([held.asked.id]);
    expect(held.store.takeBackable(held.reply.id)).toBe(false);
    expect(held.store.message(held.reply.id)?.read_by_agent?.session).toBeNull();

    const full = answered();
    await door(full.store, `?thread_id=${full.asked.thread_id}&format=full`);
    expect(full.store.takeBackable(full.reply.id)).toBe(false);

    // A plain reply the far read shows in full, windowed or whole, is the agent's, as after a local read.
    const plain = answered({ body: "The ledger export is ready." });
    const shown = (await (await door(plain.store, `?thread_id=${plain.asked.thread_id}`)).json()) as { result: { thread: { messages: { id: string; body?: string }[] } } };
    expect(shown.result.thread.messages.map((m) => m.id)).toContain(plain.reply.id);
    expect(plain.store.takeBackable(plain.reply.id)).toBe(false);
    expect(plain.store.message(plain.reply.id)?.read_by_agent?.session).toBeNull();
    const whole = answered({ body: "The ledger export is ready." });
    await door(whole.store, `?thread_id=${whole.asked.thread_id}&format=full`);
    expect(whole.store.takeBackable(whole.reply.id)).toBe(false);
    // Outside the window, it is not shown: still the person's to take back.
    const before = answered({ body: "The ledger export is ready." });
    await door(before.store, `?thread_id=${before.asked.thread_id}&before=${before.reply.id}`);
    expect(before.store.takeBackable(before.reply.id)).toBe(true);
  });
});

describe("an agent's search returns the person's replies, and each it returns is then the agent's", () => {
  /** An agent's search through the tool: the message ids it returned. */
  const agentSearch = async (setup: ReturnType<typeof answered>, query: string, limit?: number) => {
    const index = new InboxSearchIndex(setup.store);
    try {
      await index.ensureBuilt();
      setup.context.searchIndex = index;
      const found = await setup.tools().search!.handler({ query, all_projects: true, ...(limit ? { limit } : {}) }, {});
      return (found.structuredContent!.results as { message_id: string }[]).map((r) => r.message_id);
    } finally {
      index.dispose();
    }
  };
  /** The person's own search (the window's ⌘K index). */
  const personSearch = async (setup: ReturnType<typeof answered>, query: string) => {
    const index = new InboxSearchIndex(setup.store);
    try {
      await index.ensureBuilt();
      return (index.search({ q: query, group: "messages" }).groups?.messages ?? []).map((r) => r.id);
    } finally {
      index.dispose();
    }
  };

  test("a reply no agent ever got: the person's search finds it and marks nothing; an agent's finds it, and Take back is then refused", async () => {
    const held = answered({ body: "The ledger export is ready." });
    expect(await personSearch(held, "Friday")).toEqual([held.reply.id]);
    expect(held.store.takeBackable(held.reply.id)).toBe(true);
    expect(held.store.message(held.reply.id)?.read_by_agent).toBeUndefined();

    expect(await agentSearch(held, "Friday")).toEqual([held.reply.id]);
    expect(held.store.message(held.reply.id)?.read_by_agent?.session).toBeNull();
    expect(takeBackRefusal(held.store, held.reply.id)).toBe("agent_has_it");
  });

  test("a match past the limit is not returned and not marked", async () => {
    const setup = answered({ body: "The ledger export is ready." });
    const more = [1, 2, 3].map((n) => setup.store.sendReply(setup.asked.id, { idempotency_key: `more${n}`, words: `Friday works, take ${n}.` }).reply.id);
    const returned = await agentSearch(setup, "Friday", 1);
    expect(returned).toHaveLength(1);
    for (const id of [setup.reply.id, ...more]) expect(setup.store.takeBackable(id)).toBe(!returned.includes(id));
  });

  test("an action items' report and its note: the person finds it; an agent that finds it has it", async () => {
    const asked = answered({ body: `${QUESTION}\n\n:::action\nApprove the deploy on Vercel\n:::` });
    const item = asked.store.questionsOf(asked.asked.id).find((q) => q.kind === "action")!;
    asked.store.markAction(asked.asked.id, item.key, { outcome: "done", note: "Promoted the zephyr build." });
    const [report] = asked.store.settleActions(0);
    expect(await personSearch(asked, "zephyr")).toEqual([report!.id]);
    expect(asked.store.takeBackable(report!.id)).toBe(true);
    expect(await agentSearch(asked, "zephyr")).toEqual([report!.id]);
    expect(takeBackRefusal(asked.store, report!.id)).toBe("agent_has_it");
  });

  test("a linked computer's search marks the person's replies it returns there (no session)", async () => {
    const held = answered({ body: "The ledger export is ready." });
    const index = new InboxSearchIndex(held.store);
    try {
      await index.ensureBuilt();
      const res = await agentSearchDoorAnswer({ store: held.store, searchIndex: index }, new URL("http://door.local/api/inbox/device/agent-search?q=Friday&all=1"));
      expect(((await res.json()) as { results: { message_id: string }[] }).results.map((r) => r.message_id)).toEqual([held.reply.id]);
    } finally {
      index.dispose();
    }
    expect(held.store.message(held.reply.id)?.read_by_agent?.session).toBeNull();
    expect(held.store.takeBackable(held.reply.id)).toBe(false);
  });
});

describe("an agent's decision export reads an answer that can still be taken back as taken back", () => {
  const exportOf = (store: InboxStore, threadId: string, agent: boolean) =>
    threadDecisionExport(store, threadId, { tz: "UTC", version: "test", now: () => new Date("2026-11-30T12:00:00Z"), agent })!.doc;
  const fates = (doc: DecisionExportV1) => ({
    decided: doc.decisions.map((d) => ({ id: d.id, answer: d.answer?.selected, sent: d.answer?.sent })),
    others: doc.others.map((d) => ({ id: d.id, state: d.state, answer: d.answer?.selected, sent: d.answer?.sent })),
  });

  test("held: a draft for the agent, decided for the person; delivered: decided for both; taken back: the agent's view stands", () => {
    const { store, asked, key, reply } = answered();
    const id = `${asked.id}/${key}`;
    const forAgent = fates(exportOf(store, asked.thread_id, true));
    expect(forAgent).toEqual({ decided: [], others: [{ id, state: "picked_unsent", answer: ["Parquet"], sent: false }] });
    expect(fates(exportOf(store, asked.thread_id, false))).toEqual({ decided: [{ id, answer: ["Parquet"], sent: true }], others: [] });
    // Nothing was written: the reply can still be taken back.
    expect(store.takeBackable(reply.id)).toBe(true);

    // Taken back, every export reads as the agent's did.
    const taken = answered();
    const takenId = `${taken.asked.id}/${taken.key}`;
    const held = fates(exportOf(taken.store, taken.asked.thread_id, true));
    taken.store.takeBack(taken.reply.id);
    expect(fates(exportOf(taken.store, taken.asked.thread_id, true))).toEqual(held);
    expect(fates(exportOf(taken.store, taken.asked.thread_id, false))).toEqual({ decided: [], others: [{ id: takenId, state: "picked_unsent", answer: ["Parquet"], sent: false }] });

    // Delivered, the agent's export has it decided.
    store.recordDelivery(reply.id, { host: "claude-code", session: "ses_a" });
    expect(fates(exportOf(store, asked.thread_id, true))).toEqual({ decided: [{ id, answer: ["Parquet"], sent: true }], others: [] });
  });

  test("the agents' requests say they are an agent's: through the agent door and from the command on this computer; the window's do not", async () => {
    const { store, asked } = answered();
    const handle = async (req: Request) => (await inboxDecisionExportRoute(new URL(req.url), store, { version: "test", agent: inboxAgentReads(req) }))!;
    const states = (text: string) => (JSON.parse(text) as DecisionExportV1).others.map((d) => d.state);
    const path = `/api/inbox/threads/${asked.thread_id}/decisions?format=json`;

    const door = await inboxAgentRouteAction(handle, { host: "claude-code", session: "ses_cloud" }, "route", { method: "GET", path });
    expect(states(String(door!.structuredContent!.body))).toEqual(["picked_unsent"]);

    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
    try {
      const local = await localRouteFetch(server.port!, 5000)(path);
      expect(states(await local.text())).toEqual(["picked_unsent"]);
    } finally {
      server.stop(true);
    }

    // The window's own request (the browser's same-origin mark) and the device door's (a phone, a linked computer's
    // window) get the person's view.
    const sent = (text: string) => (JSON.parse(text) as DecisionExportV1).decisions.map((d) => d.answer?.sent);
    const window = await handle(new Request(`http://127.0.0.1${path}`, { headers: { "sec-fetch-site": "same-origin" } }));
    expect(sent(await window.text())).toEqual([true]);
    const viaDoor = new Request(`http://127.0.0.1${path}`);
    expect(sent(await (await inboxDecisionExportRoute(new URL(viaDoor.url), store, { version: "test", agent: inboxAgentReads(viaDoor, true) }))!.text())).toEqual([true]);
    // Any other caller without the header (an older command, curl): the agent's view, never the person's.
    expect(states(await (await handle(new Request(`http://127.0.0.1${path}`))).text())).toEqual(["picked_unsent"]);
    // The header still says agent through the device door.
    expect(inboxAgentReads(new Request(`http://127.0.0.1${path}`, { headers: { "x-plannotator-reader": "agent", "sec-fetch-site": "same-origin" } }), true)).toBe(true);
  });
});

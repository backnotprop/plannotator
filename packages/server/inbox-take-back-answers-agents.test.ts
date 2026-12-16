/**
 * Take back says the agent never got the reply. A reply that sent answers can be taken back, so no agent may learn
 * those answers as sent while it still can: the thread's read that shows "sent: <answer>" (with the reply itself
 * outside its window) marks the reply read, as a read of the reply does; an agent's decision export reads an answer
 * that can still be taken back as the take-back would leave it (a draft). A linked computer's read and any agent search
 * write nothing on either computer (main's guarantee), so they leave Take back offered, and read such an answer as
 * not sent yet (the reply as its words alone, a mark's note not found) until the reply reaches its agent here.
 * Failures to catch: a windowed read that shows a sent answer and leaves Take back offered; a far read or a search that
 * writes a store line or a read mark; an agent's export that lists it decided; the person's export changed; the answer
 * missing from the agent's export after delivery; a plain reply (no answers) marked read by a read that did not show
 * it. On real stores in temp dirs, in process (no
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
import { windowedThreadText, type ThreadWindowResult } from "./inbox-mcp-read";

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

  test("a linked computer's read writes nothing on the owner, though it shows a sent answer or the reply itself: Take back stays offered", async () => {
    const door = (store: InboxStore, search: string) => agentReadDoorAnswer({ store, stepsOn: () => false }, new URL(`http://door.local/api/inbox/device/agent-read${search}`));
    /** The far read, then: nothing written on the owner (no store line, no read mark), and the reply still the person's. */
    const readsNothing = async (setup: ReturnType<typeof answered>, search: string) => {
      const cursor = setup.store.cursor();
      const res = await door(setup.store, search);
      expect(res.status).toBe(200);
      expect(setup.store.cursor()).toBe(cursor);
      expect(setup.store.message(setup.reply.id)?.read_by_agent).toBeUndefined();
      expect(setup.store.takeBackable(setup.reply.id)).toBe(true);
      return (await res.json()) as { result?: { thread: { messages: { id: string }[] } }; full?: { messages: { id: string }[] } };
    };
    // The reply outside the window, its sent answer shown on the question.
    const held = answered();
    const answer = await readsNothing(held, `?thread_id=${held.asked.thread_id}&before=${held.reply.id}`);
    expect(answer.result!.thread.messages.map((m) => m.id)).toEqual([held.asked.id]);
    const full = answered();
    expect((await readsNothing(full, `?thread_id=${full.asked.thread_id}&format=full`)).full!.messages.map((m) => m.id)).toContain(full.reply.id);
    // A plain reply shown in full, windowed or whole.
    const plain = answered({ body: "The ledger export is ready." });
    expect((await readsNothing(plain, `?thread_id=${plain.asked.thread_id}`)).result!.thread.messages.map((m) => m.id)).toContain(plain.reply.id);
    const whole = answered({ body: "The ledger export is ready." });
    await readsNothing(whole, `?thread_id=${whole.asked.thread_id}&format=full`);
    // The same reply's local read does mark it: the far read's silence is the far read's, not the reply's.
    await whole.tools().read_thread!.handler({ thread_id: whole.asked.thread_id, agent_session: "ses_a" }, {});
    expect(whole.store.takeBackable(whole.reply.id)).toBe(false);
  });

});

/** A question answered by a reply, and an action item marked Done with a note by a timed report: both can be taken back. */
function answeredAndDone() {
  const setup = answered({ body: `${QUESTION}\n\n:::action\nApprove the deploy on Vercel\n:::` });
  const item = setup.store.questionsOf(setup.asked.id).find((q) => q.kind === "action")!;
  setup.store.markAction(setup.asked.id, item.key, { outcome: "done", note: "Promoted the zephyr build." });
  const [report] = setup.store.settleActions(0);
  return { ...setup, item: item.key, report: report! };
}

/** The reply and the report reach their agent on this computer: its own read (Take back is over for both). */
async function reachedHere(setup: ReturnType<typeof answeredAndDone>) {
  await setup.tools().read_thread!.handler({ thread_id: setup.asked.thread_id, agent_session: "ses_a" }, {});
  expect(setup.store.takeBackable(setup.reply.id)).toBe(false);
  expect(setup.store.takeBackable(setup.report.id)).toBe(false);
}

describe("a reader that marks nothing sees an answer the person can still take back as not sent yet", () => {
  const door = (store: InboxStore, search: string) => agentReadDoorAnswer({ store, stepsOn: () => false }, new URL(`http://door.local/api/inbox/device/agent-read${search}`));
  /** A far read's answer, checking it wrote nothing on the owner. */
  const farRead = async (setup: ReturnType<typeof answeredAndDone>, search: string) => {
    const cursor = setup.store.cursor();
    const res = await door(setup.store, search);
    expect(res.status).toBe(200);
    expect(setup.store.cursor()).toBe(cursor);
    return (await res.json()) as { result?: ThreadWindowResult; order?: string[]; full?: { messages: { id: string; body: string; questions?: { key: string; state: string }[] }[] } };
  };

  test("a linked computer's windowed read: picked, not sent, and the reply's words alone; once the agent here has them, sent", async () => {
    const setup = answeredAndDone();
    const { key, item } = setup;
    const text = async () => {
      const answer = await farRead(setup, `?thread_id=${setup.asked.thread_id}`);
      return windowedThreadText(answer.result!, answer.order!);
    };
    const held = await text();
    expect(held).toContain(`Q1 ${key} picked, not sent: "Parquet"`);
    expect(held).toContain(`A1 ${item} done, note: "Promoted the zephyr build." (in the person's reply draft, not sent yet)`);
    expect(held).toContain("Ship it Friday.");
    for (const sent of ["Answer: Parquet", "Answered 1 question.", "Did 1 action item.", "Note: Promoted the zephyr build."]) expect(held).not.toContain(sent);
    expect(setup.store.takeBackable(setup.reply.id)).toBe(true);
    expect(setup.store.takeBackable(setup.report.id)).toBe(true);

    await reachedHere(setup);
    const sent = await text();
    expect(sent).toContain(`Q1 ${key} sent: "Parquet"`);
    expect(sent).not.toContain("not sent");
    for (const line of ["Answer: Parquet", "Did 1 action item.", "Note: Promoted the zephyr build."]) expect(sent).toContain(line);
  });

  test("a linked computer's full read: the records read picked and the replies their words alone; once the agent here has them, sent", async () => {
    const setup = answeredAndDone();
    const read = async () => (await farRead(setup, `?thread_id=${setup.asked.thread_id}&format=full`)).full!.messages;
    const states = (messages: Awaited<ReturnType<typeof read>>) => messages.find((m) => m.id === setup.asked.id)!.questions!.map((q) => q.state);
    const body = (messages: Awaited<ReturnType<typeof read>>, id: string) => messages.find((m) => m.id === id)!.body;
    const held = await read();
    expect(states(held)).toEqual(["picked", "picked"]);
    expect(body(held, setup.reply.id)).toBe("Ship it Friday.");
    expect(body(held, setup.report.id)).toBe("");

    await reachedHere(setup);
    const sent = await read();
    expect(states(sent)).toEqual(["sent", "sent"]);
    expect(body(sent, setup.reply.id)).toContain("Answer: Parquet");
    expect(body(sent, setup.report.id)).toContain("Note: Promoted the zephyr build.");
  });

  /** An agent's search through the tool (this computer) or a linked computer's door: the rows, checking it wrote nothing. */
  const searchOf = async (setup: ReturnType<typeof answeredAndDone>, query: string, far: boolean) => {
    const index = new InboxSearchIndex(setup.store);
    const cursor = setup.store.cursor();
    try {
      await index.ensureBuilt();
      let rows: { message_id: string; snippet: string }[];
      if (far) {
        const res = await agentSearchDoorAnswer({ store: setup.store, searchIndex: index }, new URL(`http://door.local/api/inbox/device/agent-search?q=${query}&all=1`));
        rows = ((await res.json()) as { results: { message_id: string; snippet: string }[] }).results;
      } else {
        setup.context.searchIndex = index;
        rows = (await setup.tools().search!.handler({ query, all_projects: true }, {})).structuredContent!.results;
      }
      expect(setup.store.cursor()).toBe(cursor);
      // The person's own search, whatever the reply's state.
      const person = (index.search({ q: query, group: "messages" }).groups?.messages ?? []).map((r) => r.id);
      return { rows, person };
    } finally {
      index.dispose();
    }
  };

  for (const far of [false, true]) {
    test(`${far ? "a linked computer's" : "this computer's"} agent search: a mark's note the person can still take back is not found; once the agent here has it, it is`, async () => {
      const setup = answeredAndDone();
      const held = await searchOf(setup, "zephyr", far);
      expect(held.rows).toEqual([]);
      expect(held.person).toEqual([setup.report.id]);
      expect(setup.store.takeBackable(setup.report.id)).toBe(true);
      // The answered reply's own words are found as main finds them.
      const words = await searchOf(setup, "Friday", far);
      expect(words.rows.map((r) => r.message_id)).toEqual([setup.reply.id]);
      expect(words.rows[0]!.snippet).toContain("Ship it Friday.");
      expect(setup.store.takeBackable(setup.reply.id)).toBe(true);

      await reachedHere(setup);
      const found = await searchOf(setup, "zephyr", far);
      expect(found.rows.map((r) => r.message_id)).toEqual([setup.report.id]);
      expect(found.rows[0]!.snippet).toContain("zephyr");
    });
  }
});

describe("an agent's search returns the person's replies and writes nothing: Take back stays offered", () => {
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

  test("a reply no agent ever got: the person's search and an agent's both find it, neither writes, and Take back still takes it back", async () => {
    const held = answered({ body: "The ledger export is ready." });
    const cursor = held.store.cursor();
    expect(await personSearch(held, "Friday")).toEqual([held.reply.id]);
    expect(await agentSearch(held, "Friday")).toEqual([held.reply.id]);
    expect(held.store.cursor()).toBe(cursor);
    expect(held.store.message(held.reply.id)?.read_by_agent).toBeUndefined();
    expect(takeBackRefusal(held.store, held.reply.id)).toBeNull();
  });

  test("a linked computer's search writes nothing on the owner, and the reply it returned can still be taken back", async () => {
    const held = answered({ body: "The ledger export is ready." });
    const cursor = held.store.cursor();
    const index = new InboxSearchIndex(held.store);
    try {
      await index.ensureBuilt();
      const res = await agentSearchDoorAnswer({ store: held.store, searchIndex: index }, new URL("http://door.local/api/inbox/device/agent-search?q=Friday&all=1"));
      expect(((await res.json()) as { results: { message_id: string }[] }).results.map((r) => r.message_id)).toEqual([held.reply.id]);
    } finally {
      index.dispose();
    }
    expect(held.store.cursor()).toBe(cursor);
    expect(held.store.message(held.reply.id)?.read_by_agent).toBeUndefined();
    expect(held.store.takeBackable(held.reply.id)).toBe(true);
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

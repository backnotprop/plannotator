/**
 * The slips agents make in an Inbox tool call, mended instead of refused (inbox-mcp-mend.ts), through the real MCP
 * server and client in-process (the SDK's own schema check runs): `id` for `thread_id` on each thread tool, while two
 * different ids are still refused and the listed schemas never name `id`; `supersedes` as one string; and a key alone
 * in `supersedes` naming the caller's own open question when other agents' open questions share its key.
 * Failures to catch: an agent refused for `id` (counted well over a hundred times in 3 days), a call that picks one of
 * two different ids silently, a routine's own `id` read as a thread, a key alone that names another agent's question.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { mendInboxToolInput } from "./inbox-mcp-mend";

const roots: string[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Result = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };

const QUESTION = [
  "The worker is built.",
  "",
  ":::question",
  "Which way should the worker go on a Stripe 409?",
  "",
  "- [ ] Retry with the same key",
  "- [ ] Give up and alert",
  ":::",
].join("\n");

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-mcp-mend-")));
  roots.push(root);
  const projectRoot = join(root, "billing");
  mkdirSync(projectRoot, { recursive: true });
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "billing", root: projectRoot });
  const context = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project, stepsOn: () => true } as unknown as InboxMcpContext;
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createInboxMcpServer(context).connect(serverSide);
  const client = new Client({ name: "inbox-mcp-mend-test", version: "1.0.0" });
  await client.connect(clientSide);
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as unknown as Result;
  const send = async (session: string, args: Record<string, unknown>) => {
    const sent = await call("send_message", { project_path: projectRoot, agent_session: session, agent_host: "claude-code", ...args });
    if (sent.isError) throw new Error(sent.content[0]!.text);
    return sent.structuredContent as { thread_id: string; message_id: string };
  };
  return { store, client, call, send };
}

const text = (result: Result) => result.content.map((part) => part.text).join("\n");

describe("`id` is read as thread_id on the thread tools", () => {
  test("read_thread, steps, snooze_thread, rename_thread and thread_pulls each act on the thread `id` names", async () => {
    const w = await world();
    // Two threads alike: each tool acts on one through `id` and on the other through thread_id, and says the same.
    const { thread_id } = await w.send("ses_a", { subject: "Retry worker", body: "The worker is built." });
    const twin = (await w.send("ses_a", { subject: "Retry worker", body: "The worker is built.", thread: "twin" })).thread_id;
    const asked: Record<string, Record<string, unknown>> = {
      read_thread: {},
      steps: { steps: [{ step: "Ship the worker", status: "doing" }], agent_session: "ses_a" },
      snooze_thread: { until: null },
      rename_thread: { subject: "The retry worker on a Stripe 409" },
      thread_pulls: {},
    };
    for (const [tool, args] of Object.entries(asked)) {
      const byId = await w.call(tool, { ...args, id: thread_id });
      const byThread = await w.call(tool, { ...args, thread_id: twin });
      const of = (result: Result) => ({ tool, error: result.isError ?? false, mine: text(result).includes(thread_id), twin: text(result).includes(twin) });
      expect([of(byId), of(byThread)]).toEqual([
        { tool, error: false, mine: true, twin: false },
        { tool, error: false, mine: false, twin: true },
      ]);
    }
    expect(w.store.thread(thread_id)!.subject).toBe("The retry worker on a Stripe 409");
  });

  test("the same id in both fields is one; two different ids are refused and nothing changes", async () => {
    const w = await world();
    const one = await w.send("ses_a", { subject: "One", body: "First." });
    const two = await w.send("ses_a", { subject: "Two", body: "Second." });
    expect((await w.call("read_thread", { id: one.thread_id, thread_id: one.thread_id })).isError).toBeFalsy();
    for (const tool of ["read_thread", "rename_thread"]) {
      const refused = await w.call(tool, { id: one.thread_id, thread_id: two.thread_id, name: "renamed" });
      expect(refused.isError).toBe(true);
      expect(text(refused)).toContain('"id"');
    }
    expect(w.store.message(one.thread_id)!.thread_name ?? null).not.toBe("renamed");
    expect(w.store.message(two.thread_id)!.thread_name ?? null).not.toBe("renamed");
  });

  test("the listed tools name no `id` on any thread tool, and a routine's own `id` is never read as a thread", async () => {
    const w = await world();
    const { tools } = await w.client.listTools();
    for (const name of ["read_thread", "steps", "snooze_thread", "rename_thread", "thread_pulls"]) {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect({ name, id: "id" in (tool.inputSchema.properties ?? {}), thread_id: "thread_id" in (tool.inputSchema.properties ?? {}) }).toEqual({ name, id: false, thread_id: true });
    }
    expect(mendInboxToolInput("routine", { op: "get", id: "sch_1", thread_id: "msg_2" })).toEqual({ op: "get", id: "sch_1", thread_id: "msg_2" });
    expect(mendInboxToolInput("routine", { op: "get", id: "sch_1" })).toEqual({ op: "get", id: "sch_1" });
    expect(mendInboxToolInput("card", { op: "get", id: "crd_1" })).toEqual({ op: "get", id: "crd_1" });
  });
});

describe("supersedes", () => {
  test("one string is a list of one", async () => {
    const w = await world();
    const first = await w.send("ses_a", { subject: "Retry worker", body: QUESTION });
    const key = w.store.questionsOf(first.message_id)[0]!.key;
    await w.send("ses_a", { reply_to: first.message_id, body: "Not needed any more.", supersedes: `${first.message_id}/${key}` });
    expect(w.store.questionsOf(first.message_id)[0]!.state).toBe("superseded");
  });

  test("a key alone names the caller's own open question when another agent's open question has the same key", async () => {
    const w = await world();
    const mine = await w.send("ses_a", { subject: "Retry worker", body: QUESTION });
    const theirs = await w.send("ses_b", { reply_to: mine.message_id, body: QUESTION });
    const key = w.store.questionsOf(mine.message_id)[0]!.key;
    expect(w.store.questionsOf(theirs.message_id)[0]!.key).toBe(key);
    await w.send("ses_a", { reply_to: theirs.message_id, body: "I settled it myself.", supersedes: [key] });
    expect(w.store.questionsOf(mine.message_id)[0]!.state).toBe("superseded");
    expect(w.store.questionsOf(theirs.message_id)[0]!.state).toBe("open");
  });

  test("a key alone is still refused, and nothing sent, when the caller asked it twice, when no caller asked it, or when no question has it", async () => {
    const w = await world();
    const first = await w.send("ses_a", { subject: "Retry worker", body: QUESTION });
    await w.send("ses_a", { reply_to: first.message_id, body: QUESTION });
    const key = w.store.questionsOf(first.message_id)[0]!.key;
    for (const [session, ref] of [["ses_a", key], ["ses_c", key], ["ses_a", "q-00000000"]] as const) {
      const before = w.store.thread(first.thread_id)!.messages.length;
      const refused = await w.call("send_message", { agent_session: session, agent_host: "claude-code", reply_to: first.message_id, body: "Withdrawn.", supersedes: [ref] });
      expect({ session, ref, error: refused.isError, code: text(refused).includes("invalid_supersedes") }).toEqual({ session, ref, error: true, code: true });
      expect(w.store.thread(first.thread_id)!.messages.length).toBe(before);
    }
    expect(w.store.questionsOf(first.message_id)[0]!.state).toBe("open");
  });
});

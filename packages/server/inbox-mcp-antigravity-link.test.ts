/**
 * An agy CLI conversation nothing wakes yet is told how to link it, first, on every Inbox tool result until it is
 * linked (inbox-mcp-antigravity-link.ts), and the person's line under a reply to it says the same with the command
 * (reason `link`). The tools' own handlers (no server) against the real Antigravity wake and a fake agent API
 * (tests/helpers/fake-agy.ts). The real agy and App are never run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INBOX_ANTIGRAVITY_LINK_COMMAND, INBOX_ANTIGRAVITY_PRINT_META_KEY, type InboxAuthor } from "@plannotator/core/inbox-types";
import { deliveryLine, deliveryLinePlainText, deliveryText, inboxAntigravityLinkText, type RecipientConnection } from "@plannotator/core/inbox-delivery-line";
import { InboxSearchIndex } from "@plannotator/shared/inbox/search";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxAntigravityWake, type InboxAntigravityWake } from "./inbox-antigravity-wake";
import { createInboxMcpServer, INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT, INBOX_REPLY_READ_LATER_TEXT, type InboxMcpContext } from "./inbox-mcp";
import { INBOX_ANTIGRAVITY_HANDOVER_PROPOSED_TEXT } from "./inbox-mcp-antigravity-link";
import { createInboxLiveSessions } from "./inbox-sessions";
import { createFakeAgy, type FakeAgy } from "../../tests/helpers/fake-agy";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const CLI = "2cb0b3d5-163d-4a94-a19b-5b564a906739";
const APP = "6640fa39-c263-49df-b314-312ed85b242f";
const CLI_TOKEN = "cli-token-0123456789abcdef";

const fakes: FakeAgy[] = [];
const wakes: InboxAntigravityWake[] = [];
afterEach(() => {
  for (const wake of wakes.splice(0)) wake.stop();
  for (const fake of fakes.splice(0)) fake.remove();
});

type Result = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const metaOf = (conversation: string, product: "antigravity-cli" | "antigravity", extra: Record<string, unknown> = {}) => ({
  "antigravity.google/artifacts_dir": `/home/x/.gemini/${product}/brain/${conversation}`,
  "antigravity.google/conversation_id": conversation,
  "antigravity.google/root_conversation_id": conversation,
  ...extra,
});

/**
 * `noClient`: a home with no agent API client and none on PATH (an Inbox that cannot run agentapi at all).
 * `timeoutMs`: the wake's lookup and send time (1: no agentapi answers in time).
 */
function world(conversation: string, product: "antigravity-cli" | "antigravity", options: { noClient?: boolean; timeoutMs?: number } = {}) {
  const fake = createFakeAgy();
  fakes.push(fake);
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "antigravity", session: conversation, name: "Antigravity" };
  const asked = store.sendMessage({ project_id: project.id, author, body: "Ship the worker today?" }).message;
  const home = options.noClient ? join(fake.root, "bare-home") : fake.home;
  mkdirSync(home, { recursive: true });
  const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { PATH: "/usr/bin:/bin", HOME: home } });
  const wake = createInboxAntigravityWake({
    store,
    environment,
    commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" }),
    log: () => {},
    appClients: [],
    waitCheckMs: 50,
    ...(options.timeoutMs ? { lookupTimeoutMs: options.timeoutMs, sendTimeoutMs: options.timeoutMs } : {}),
  });
  wakes.push(wake);
  const context = {
    store,
    searchIndex: new InboxSearchIndex(store),
    baseUrl: () => "http://localhost:1/",
    resolveProject: async () => project,
    sessionWakes: (host: unknown, session: unknown, meta: unknown) => wake.wakes(host, session, meta),
    // As the server wires it (inbox.ts): the rule the person's line reads.
    antigravityLinkNeeded: (session: string, meta: unknown) => wake.linkNeeded(session, meta),
  } as unknown as InboxMcpContext;
  const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  const meta = (extra: Record<string, unknown> = {}) => metaOf(conversation, product, extra);
  // As the stdio shim fills a call from that conversation: its session, and its host on a tool that records an author.
  const result = (tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    tools[tool]!.handler({ agent_session: conversation, ...input }, { mcpReq: { _meta: meta(extra) } });
  const call = async (tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const done = await result(tool, input, extra);
    const text = done.content.map((c) => c.text).join("\n");
    expect(done.isError ? `${tool}: ${text}` : "").toBe("");
    return text;
  };
  const reads = (extra: Record<string, unknown> = {}) =>
    Promise.all([
      call("read_thread", { thread_id: asked.thread_id }, extra),
      call("read_thread", { project_path: project.root }, extra),
      call("search", { query: "worker", all_projects: true }, extra),
    ]);
  const link = () => {
    const dir = join(store.dir, "antigravity", "links");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${conversation}.json`), JSON.stringify({ conversation, address: "localhost:56548", token: CLI_TOKEN, at: new Date().toISOString(), pid: process.pid }), { mode: 0o600 });
  };
  const reply = () => store.sendReply(asked.id, { words: "Yes.", idempotency_key: "k1" }).reply!;
  // The sessions route and the list rows, as the server wires them (inbox.ts `linkCommandOf`, `setDeliveryPresence`).
  const live = createInboxLiveSessions({
    store,
    serverSession: "s",
    resolveRoot: async (path) => path,
    wakeOnlyStatus: (session) => wake.status(session),
    linkCommandOf: (session) => (wake.linkNeeded(session) ? INBOX_ANTIGRAVITY_LINK_COMMAND : null),
  });
  store.setDeliveryPresence({ connection: live.deliveryConnectionOf, askerLive: live.askerLive, hostOf: live.hostOf });
  const connection = async () => {
    const response = await live.route(new Request(`http://127.0.0.1/api/inbox/threads/${asked.thread_id}/sessions?asker=${conversation}`), `/api/inbox/threads/${asked.thread_id}/sessions`);
    return ((await response!.json()) as { asker: { connection: RecipientConnection | null } }).asker.connection;
  };
  return { fake, store, wake, result, call, reads, link, reply, asked, project, connection };
}

const mentions = (text: string) => text.includes(INBOX_ANTIGRAVITY_LINK_COMMAND);

describe("what an agy CLI conversation is told on each tool result", () => {
  test("not linked: the sentence comes first (the approved one with a thread, the proposed one without); linked: never again", async () => {
    const w = world(CLI, "antigravity-cli");
    w.fake.server("localhost:56548", { up: true, token: CLI_TOKEN, product: "cli", conversations: [CLI] });
    const [thread, list, search] = await w.reads();
    expect(thread.startsWith(`${INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT}\n\n`)).toBe(true);
    expect(list.startsWith(`${INBOX_ANTIGRAVITY_HANDOVER_PROPOSED_TEXT}\n\n`)).toBe(true);
    expect(search.startsWith(`${INBOX_ANTIGRAVITY_HANDOVER_PROPOSED_TEXT}\n\n`)).toBe(true);
    // send_message keeps its own last sentence, said once.
    const sent = await w.call("send_message", { agent_host: "antigravity", body: "Also the docs?", reply_to: w.asked.id });
    expect(sent.split(INBOX_ANTIGRAVITY_LINK_COMMAND)).toHaveLength(2);
    expect(sent.endsWith(INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT)).toBe(true);

    w.link();
    for (const text of await w.reads()) expect(mentions(text)).toBe(false);
  });

  test("a result with structured content carries the sentence there too (hint), for a client that hands the model that", async () => {
    const w = world(CLI, "antigravity-cli");
    const thread = await w.result("read_thread", { thread_id: w.asked.thread_id });
    expect(thread.structuredContent?.hint).toBe(INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT);
    const search = await w.result("search", { query: "worker", all_projects: true });
    expect(search.structuredContent?.hint).toBe(INBOX_ANTIGRAVITY_HANDOVER_PROPOSED_TEXT);
    // An error is left as it is.
    const failed = await w.result("read_thread", { thread_id: "msg_00000000000000000000000000" });
    expect(failed.isError).toBe(true);
    expect(failed.content.map((c) => c.text).join("\n")).not.toContain(INBOX_ANTIGRAVITY_LINK_COMMAND);
    expect(failed.structuredContent?.hint).toBeUndefined();
    w.link();
    expect((await w.result("read_thread", { thread_id: w.asked.thread_id })).structuredContent?.hint).toBeUndefined();
  });

  // The one rule for both sides: told exactly when the window says `link`. A hand-over that is there but cannot
  // be reached now (its server does not answer; no agent API client at all) is neither: the agent is not told to
  // run the command again (it ran it), and the person's line is the plain saved one.
  for (const why of ["its server does not answer in time", "this Inbox has no agent API client"] as const) {
    test(`handed over, but the lookup fails (${why}): the agent is not told and the window does not say link`, async () => {
      const noClient = why === "this Inbox has no agent API client";
      const w = world(CLI, "antigravity-cli", noClient ? { noClient } : { timeoutMs: 1 });
      if (!noClient) w.fake.server("localhost:56548", { up: true, token: CLI_TOKEN, product: "cli", conversations: [CLI] });
      // Before: both sides say it.
      expect((await w.reads()).every(mentions)).toBe(true);
      expect((await w.connection())?.link_command).toBe(INBOX_ANTIGRAVITY_LINK_COMMAND);
      w.link();
      w.reply();
      for (let round = 0; round < 2; round++) {
        for (const text of await w.reads()) expect(mentions(text)).toBe(false);
        const sent = await w.call("send_message", { agent_host: "antigravity", body: `Still on it (${round}).`, reply_to: w.asked.id });
        expect(mentions(sent)).toBe(false);
        expect(sent.endsWith(INBOX_REPLY_READ_LATER_TEXT)).toBe(true);
        expect(w.wake.linkNeeded(CLI)).toBe(false);
        expect((await w.connection())?.link_command).toBeUndefined();
        expect(w.store.listRow(w.asked.id)!.delivery?.reason).not.toBe("link");
      }
    });
  }

  test("a call filed as another session is not told", async () => {
    const w = world(CLI, "antigravity-cli");
    const text = await w.call("read_thread", { thread_id: w.asked.thread_id, agent_session: "ses_other" });
    expect(mentions(text)).toBe(false);
  });

  test("an agy print run (agy -p) is never told, and send_message tells it to read the thread later", async () => {
    const w = world(CLI, "antigravity-cli");
    const print = { [INBOX_ANTIGRAVITY_PRINT_META_KEY]: true };
    for (const text of await w.reads(print)) expect(mentions(text)).toBe(false);
    const sent = await w.call("send_message", { agent_host: "antigravity", body: "Done.", reply_to: w.asked.id }, print);
    expect(mentions(sent)).toBe(false);
    expect(sent.endsWith(INBOX_REPLY_READ_LATER_TEXT)).toBe(true);
  });

  test("an App conversation is never told, even while the App is closed", async () => {
    const w = world(APP, "antigravity");
    for (const text of await w.reads()) expect(mentions(text)).toBe(false);
  });
});

describe("the person's line under a reply to it", () => {
  test("not linked: the link line with the command; linked: delivered as for any woken conversation", async () => {
    const w = world(CLI, "antigravity-cli");
    w.fake.server("localhost:56548", { up: true, token: CLI_TOKEN, product: "cli", conversations: [CLI] });
    await w.reads();
    expect(w.wake.linkNeeded(CLI)).toBe(true);
    const reply = w.reply();
    const line = (link_command: string | undefined) =>
      deliveryLine({
        name: "Antigravity",
        deliveredAt: w.store.message(reply.id)!.delivery?.at ?? null,
        time: () => "5:12 PM",
        wakes: false,
        sendingNow: false,
        connection: link_command ? { busy: null, idle_since: null, send_now: false, link_command } : null,
      });
    const before = line(w.wake.linkNeeded(CLI) ? INBOX_ANTIGRAVITY_LINK_COMMAND : undefined);
    expect(before).toMatchObject({ state: "saved", text: inboxAntigravityLinkText("Antigravity"), command: INBOX_ANTIGRAVITY_LINK_COMMAND });

    // The hand-over sweeps the waiting reply in by itself; the line is the ordinary delivered one.
    w.link();
    const until = Date.now() + 3000;
    while (!w.store.message(reply.id)!.delivery && Date.now() < until) await Bun.sleep(20);
    expect(w.wake.linkNeeded(CLI)).toBe(false);
    const after = line(w.wake.linkNeeded(CLI) ? INBOX_ANTIGRAVITY_LINK_COMMAND : undefined);
    expect(after.state).toBe("delivered");
    expect(after.command).toBeUndefined();
  });

  test("the sessions route carries the command on that conversation's connection until it is linked", async () => {
    const w = world(CLI, "antigravity-cli");
    w.fake.server("localhost:56548", { up: true, token: CLI_TOKEN, product: "cli", conversations: [CLI] });
    await w.reads();
    const live = createInboxLiveSessions({
      store: w.store,
      serverSession: "s",
      resolveRoot: async (path) => path,
      wakeOnlyStatus: (session) => w.wake.status(session),
      linkCommandOf: (session) => (w.wake.linkNeeded(session) ? INBOX_ANTIGRAVITY_LINK_COMMAND : null),
    });
    const connection = async () => {
      const response = await live.route(new Request(`http://127.0.0.1/api/inbox/threads/${w.asked.thread_id}/sessions?asker=${CLI}`), `/api/inbox/threads/${w.asked.thread_id}/sessions`);
      return ((await response!.json()) as { asker: { connection: { link_command?: string } | null } }).asker.connection;
    };
    expect((await connection())?.link_command).toBe(INBOX_ANTIGRAVITY_LINK_COMMAND);
    w.link();
    const reply = w.reply();
    const until = Date.now() + 3000;
    while (!w.store.message(reply.id)!.delivery && Date.now() < until) await Bun.sleep(20);
    expect((await connection())?.link_command).toBeUndefined();
  });

  test("the list row's tooltip is the thread's link line word for word, command included, until it is linked", async () => {
    const w = world(CLI, "antigravity-cli");
    await w.reads();
    const reply = w.reply();
    const thread = async () =>
      deliveryLinePlainText(deliveryLine({ name: "Antigravity", deliveredAt: w.store.message(reply.id)!.delivery?.at ?? null, time: () => "5:12 PM", wakes: false, sendingNow: false, connection: await w.connection() }));
    const row = () => {
      const d = w.store.listRow(w.asked.id)!.delivery!;
      return { reason: d.reason, text: deliveryText(d.reason, { name: "Antigravity", at: d.at, time: () => "5:12 PM", undeliveredHost: "Antigravity", endedName: "Antigravity" }) };
    };
    expect(row().reason).toBe("link");
    expect(row().text).toBe(await thread());
    expect(row().text).toEndWith(`ask the agent to run: ${INBOX_ANTIGRAVITY_LINK_COMMAND}`);
  });

  test("never for a print run or an App conversation: their line stays as it was", async () => {
    const cli = world(CLI, "antigravity-cli");
    await cli.reads({ [INBOX_ANTIGRAVITY_PRINT_META_KEY]: true });
    expect(cli.wake.linkNeeded(CLI)).toBe(false);
    const app = world(APP, "antigravity");
    await app.reads();
    expect(app.wake.linkNeeded(APP)).toBe(false);
    // With no link command the line is the plain "saved" one, with nothing to copy.
    const plain = deliveryLine({ name: "Antigravity", deliveredAt: null, time: () => "", wakes: false, sendingNow: false, connection: null });
    expect(plain.state).toBe("saved");
    expect(plain.command).toBeUndefined();
    expect(mentions(plain.text)).toBe(false);
  });
});

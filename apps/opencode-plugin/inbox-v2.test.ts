/**
 * The OpenCode 2 connection to the Plannotator Inbox, proved on the REAL
 * OpenCode 2: the installed `opencode2` serving with this plugin installed
 * from its packed tarball (the installed-package path of
 * `fixtures/v2-installed-smoke.ts`, through a throwaway registry), against a
 * real Inbox (`plannotator inbox --background` under a temp data dir; the
 * compiled binary when PLANNOTATOR_INBOX_TEST_BINARY names one). The model is
 * a scripted OpenAI-compatible endpoint (tests/helpers/scripted-model.ts)
 * configured as an OpenCode provider: OpenCode sends it exactly what it would
 * send a provider, so the proofs read the tool list and the wake turn from
 * those requests, and OpenCode's own event stream shows how the wake was
 * admitted. The person's Send goes through the window's route. No mocks.
 *
 * Runs where OPENCODE2_BIN and OPENCODE_PLUGIN_TARBALL name the host and the
 * packed plugin (the "OpenCode 2 installed package" CI job); skipped otherwise.
 * INBOX_PROOF_DIR=<dir> keeps a transcript per proof under <dir>/opencode2/.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { INBOX_NAME_THREAD_LINE, INBOX_NEW_THREAD_INSTRUCTION, INBOX_REMINDER_TEXT, INBOX_WAKE_CLOSING_LINE, INBOX_WAKE_INSTRUCTION, inboxWakeText } from "@plannotator/shared/inbox/connection";
import {
  createInboxWorld,
  destroyInboxWorld,
  gate,
  listedThreads,
  personComposes,
  personSends,
  QUESTION,
  registry,
  startInbox,
  stopInbox,
  removeStubbedHtml,
  stubBuiltHtml,
  SUBJECT,
  thread,
  waitFor,
  worldEnv,
  type InboxWorld,
} from "../../tests/helpers/inbox-world";
import { expectMeasuredCost } from "../../tests/helpers/inbox-tool-cost";
import { openCode2PlanReminder } from "./plan-reminder";
import { OPENCODE_LAUNCH_WATCH_ENV, parseOpenCodeWatchList } from "@plannotator/shared/inbox/opencode-launch";

const shellWord = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
const parseOpenCodeWatchListFile = (file: string) => parseOpenCodeWatchList(readFileSync(file, "utf8"));
import { lastMessage, messageText, startScriptedModel, type ScriptedModel, type ScriptedRequest, type ScriptedTurn } from "../../tests/helpers/scripted-model";
import { aiSession, postAsk, readAsk, runQuery, type AskAnswer } from "../../tests/helpers/inbox-ask-window";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const opencodeBin = process.env.OPENCODE2_BIN;
const tarball = process.env.OPENCODE_PLUGIN_TARBALL;
const packageJson = JSON.parse(readFileSync(path.join(import.meta.dir, "package.json"), "utf8")) as { name: string; version: string };
const AUTH = { Authorization: `Basic ${Buffer.from("opencode:plannotator-proof").toString("base64")}` };
/** A cold runner installs the plugin in about 47 s (the smoke's measurement). */
const PLUGIN_TIMEOUT_MS = 300_000;

let stubs: string[] = [];
const worlds: InboxWorld[] = [];
const models: ScriptedModel[] = [];
const hosts: OpenCodeHost[] = [];

beforeAll(() => {
  stubs = stubBuiltHtml();
});
afterAll(() => {
  removeStubbedHtml(stubs);
});
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  for (const model of models.splice(0)) model.stop();
  for (const w of worlds.splice(0)) await destroyInboxWorld(w);
});

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

interface OpenCodeEvent {
  type: string;
  data?: Record<string, unknown>;
}

interface OpenCodeHost {
  url: string;
  events: OpenCodeEvent[];
  api<T = unknown>(method: string, route: string, body?: unknown): Promise<T>;
  stop(): Promise<void>;
}

/** `opencode2 serve` in the world, with the packed plugin installed through a throwaway registry and the scripted model as its provider. */
function openCodeConfig(m: ScriptedModel, pluginOptions?: Record<string, unknown>): string {
  return JSON.stringify({
    plugins: [{ package: `${packageJson.name}@${packageJson.version}`, options: pluginOptions ?? { workflow: "manual" } }],
    providers: {
      scripted: {
        package: "@opencode/ai/providers/openai-compatible",
        settings: { apiKey: "scripted", baseURL: m.baseUrl },
        models: { scripted: { name: "Scripted" } },
      },
    },
    model: "scripted/scripted",
  });
}

async function openOpenCode(
  w: InboxWorld,
  m: ScriptedModel,
  setup: { pluginOptions?: Record<string, unknown>; env?: Record<string, string> } = {},
): Promise<OpenCodeHost> {
  const npmRegistry = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (decodeURIComponent(pathname.slice(1)) === packageJson.name) {
        return Response.json({
          name: packageJson.name,
          "dist-tags": { latest: packageJson.version },
          versions: { [packageJson.version]: { ...packageJson, dist: { tarball: `${registryUrl}/plugin.tgz` } } },
        });
      }
      if (pathname === "/plugin.tgz") return new Response(Bun.file(path.resolve(tarball!)));
      // The plugin has no runtime dependencies: nothing else is served.
      return new Response("not found", { status: 404 });
    },
  });
  const registryUrl = `http://127.0.0.1:${npmRegistry.port}`;
  const port = await freePort();
  // One OpenCode home per world, so the second server reuses the installed plugin.
  const xdg = path.join(w.root, "opencode");
  for (const dir of ["config", "data", "cache"]) mkdirSync(path.join(xdg, dir), { recursive: true });
  const server = Bun.spawn([opencodeBin!, "serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: w.project,
    env: {
      ...process.env,
      ...worldEnv(w),
      ...setup.env,
      XDG_CONFIG_HOME: path.join(xdg, "config"),
      XDG_DATA_HOME: path.join(xdg, "data"),
      XDG_CACHE_HOME: path.join(xdg, "cache"),
      OPENCODE_DB: path.join(xdg, "opencode.db"),
      OPENCODE_SERVER_PASSWORD: "plannotator-proof",
      OPENCODE_PASSWORD: "plannotator-proof",
      NPM_CONFIG_REGISTRY: registryUrl,
      npm_config_registry: registryUrl,
      OPENCODE_CONFIG_CONTENT: openCodeConfig(m, setup.pluginOptions),
    },
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = new Response(server.stderr).text().catch(() => "");
  const url = `http://127.0.0.1:${port}`;
  const directory = encodeURIComponent(w.project);
  const api = async <T,>(method: string, route: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${url}${route}`, {
      method,
      headers: { ...AUTH, "x-opencode-directory": directory, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} answered ${response.status}: ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  };
  const events: OpenCodeEvent[] = [];
  const stopEvents = new AbortController();
  const stop = async () => {
    stopEvents.abort();
    server.kill();
    await Promise.race([server.exited, Bun.sleep(10_000)]);
    if (server.exitCode === null) server.kill("SIGKILL");
    npmRegistry.stop(true);
  };
  const host: OpenCodeHost = { url, events, api, stop };
  hosts.push(host);
  try {
    await waitFor("OpenCode 2 to answer", async () => (await fetch(`${url}/api/info`, { headers: AUTH }).catch(() => null))?.ok, 120_000);
    await waitFor(
      "the plugin to activate",
      async () => {
        const listed = await api<{ data?: ({ id?: string; status?: string; error?: string } | string)[] }>("GET", "/api/plugin").catch(() => null);
        const entry = listed?.data?.find((plugin) => (typeof plugin === "string" ? plugin === "plannotator" : plugin.id === "plannotator"));
        if (entry && typeof entry !== "string" && entry.status === "failed") throw new Error(`plugin failed: ${entry.error}`);
        return !!entry;
      },
      PLUGIN_TIMEOUT_MS,
    );
  } catch (error) {
    await stop();
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n--- opencode2 stderr ---\n${await stderr}`);
  }
  // OpenCode's own event stream, kept for the proofs.
  void (async () => {
    try {
      const response = await fetch(`${url}/api/event`, { headers: { ...AUTH, "x-opencode-directory": directory }, signal: stopEvents.signal });
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const data = block
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .join("\n");
          if (!data) continue;
          try {
            events.push(JSON.parse(data) as OpenCodeEvent);
          } catch {
            // Not an event.
          }
        }
      }
    } catch {
      // Stopped.
    }
  })();
  return host;
}

function knob(w: InboxWorld, on: boolean): void {
  mkdirSync(w.dataDir, { recursive: true });
  writeFileSync(path.join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { opencode: on } }));
}

async function newSession(host: OpenCodeHost): Promise<string> {
  return (await host.api<{ data: { id: string } }>("POST", "/api/session", {})).data.id;
}

/** The person types into the session (OpenCode's default admission). */
async function type(host: OpenCodeHost, sessionID: string, text: string): Promise<void> {
  await host.api("POST", `/api/session/${sessionID}/prompt`, { text });
}

async function idle(host: OpenCodeHost, sessionID: string): Promise<void> {
  await host.api("POST", `/api/experimental/session/${sessionID}/wait`, {});
}

/** Every model request whose last message is an Inbox wake, by its first line. */
function wakeRequests(m: ScriptedModel): string[] {
  return m.requests.map((request) => lastMessage(request)).filter((last) => last.role === "user" && last.text.startsWith("Plannotator Inbox: ")).map((last) => last.text);
}

/** Rows OpenCode admitted into the session carrying the Inbox's source. */
function wakeRows(host: OpenCodeHost, sessionID: string): Record<string, unknown>[] {
  return host.events
    .filter((event) => event.type === "session.inbox.enqueued" && event.data?.sessionID === sessionID)
    .map((event) => (event.data?.item ?? {}) as Record<string, unknown>)
    .filter((item) => JSON.stringify(item).includes("Plannotator Inbox: "));
}

function model(script: (request: ScriptedRequest) => ScriptedTurn | null): ScriptedModel {
  const m = startScriptedModel((request) => {
    if (request.tools.length === 0) return { text: "Refund webhook 409" }; // the title request
    const own = script(request);
    if (own) return own;
    const last = lastMessage(request);
    if (last.role === "tool") return { text: "Done." };
    if (last.text.includes("Ask the person")) return { toolCall: { name: "plannotator_inbox", arguments: { action: "send_message", body: QUESTION } } };
    return { text: "OK." };
  });
  models.push(m);
  return m;
}

function sentFrom(m: ScriptedModel): { message_id: string; thread_id: string } {
  const result = m.requests.map((request) => lastMessage(request)).find((last) => last.role === "tool" && last.text.includes('"message_id"'));
  if (!result) throw new Error("no send_message result reached the model");
  return JSON.parse(result.text.slice(result.text.indexOf("{")));
}

function toolsOfLastTurn(m: ScriptedModel): string[] {
  return m.requests.filter((request) => request.tools.length > 0).at(-1)?.tools ?? [];
}

describe.skipIf(!opencodeBin || !tarball)("OpenCode 2 ↔ Plannotator Inbox (the installed package on the real OpenCode 2, a real Inbox)", () => {
  test("silent without a registry; no tool with the switch off; with both, the tool carries what the Inbox's /mcp offers", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "01-registry-switch-and-tool-list", "opencode2");
    worlds.push(w);
    const m = model(() => null);

    knob(w, true);
    let host = await openOpenCode(w, m);
    let session = await newSession(host);
    await type(host, session, "hello");
    await waitFor("the model turn", () => toolsOfLastTurn(m).length > 0, 60_000);
    await idle(host, session);
    expect(toolsOfLastTurn(m)).not.toContain("plannotator_inbox");
    expect(existsSync(path.join(w.dataDir, "inbox"))).toBe(false);
    w.proof(`switch on, no inbox/inbox.json: tools sent to the model = ${JSON.stringify(toolsOfLastTurn(m))}; no inbox folder`);
    await host.stop();

    startInbox(w);
    knob(w, false);
    const before = m.requests.length;
    host = await openOpenCode(w, m);
    session = await newSession(host);
    await type(host, session, "hello");
    await waitFor("the model turn", () => m.requests.slice(before).some((request) => request.tools.length > 0), 60_000);
    await idle(host, session);
    expect(toolsOfLastTurn(m)).not.toContain("plannotator_inbox");
    w.proof(`Inbox running, switch off for opencode: tools sent = ${JSON.stringify(toolsOfLastTurn(m))}`);
    await host.stop();

    knob(w, true);
    const again = m.requests.length;
    host = await openOpenCode(w, m);
    session = await newSession(host);
    await type(host, session, "hello");
    await waitFor("the model turn", () => m.requests.slice(again).some((request) => request.tools.length > 0), 60_000);
    await idle(host, session);
    const sent = m.requests.filter((request) => request.tools.length > 0).at(-1)!;
    expect(sent.tools).toContain("plannotator_inbox");
    const tool = sent.toolDefinitions.find((definition) => definition.name === "plannotator_inbox")!;
    const actions = (tool.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum;
    expect(actions).toContain("send_message");
    expect(tool.description).toContain("Plannotator Inbox: <title> (<reply id>)");
    w.proof(`Inbox running (port ${registry(w).port}), switch on for opencode: plannotator_inbox sent with actions ${JSON.stringify(actions)}`);

    // The reminder: one fixed system line from the first request, the same bytes on the next one.
    const systemOf = (request: (typeof m.requests)[number]) => request.messages.filter((message) => message.role === "system" || message.role === "developer").map((message) => messageText(message.content)).join("\n");
    expect(systemOf(sent).split(INBOX_REMINDER_TEXT)).toHaveLength(2);
    const second = m.requests.length;
    await type(host, session, "and again");
    await waitFor("the second model turn", () => m.requests.slice(second).some((request) => request.tools.length > 0), 60_000);
    await idle(host, session);
    expect(systemOf(m.requests.filter((request) => request.tools.length > 0).at(-1)!)).toBe(systemOf(sent));
    w.proof("the reminder rides the system prompt once, identical on the session's next request");
  }, 900_000);

  test("the tool's cost per request, measured on what OpenCode 2 sends: the same prompt with the tool off and on (no reminder) differs by the tool alone, and that is the number the window shows", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "01a-tool-cost", "opencode2");
    worlds.push(w);
    const m = model(() => null);
    startInbox(w);
    const turn = async (): Promise<ScriptedRequest> => {
      const from = m.requests.length;
      const host = await openOpenCode(w, m);
      const session = await newSession(host);
      await type(host, session, "hello");
      await waitFor("the model turn", () => m.requests.slice(from).some((request) => request.tools.length > 0), 60_000);
      await idle(host, session);
      await host.stop();
      return m.requests.slice(from).filter((request) => request.tools.length > 0).at(-1)!;
    };
    knob(w, false);
    const without = await turn();
    writeFileSync(path.join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { opencode: true }, inboxReminder: { opencode: false } }));
    const withTool = await turn();
    expect(withTool.tools).toContain("plannotator_inbox");
    const entry = withTool.toolBytes.plannotator_inbox!;
    // The request grows by the tool's entry and the comma before it, nothing else.
    expect(withTool.bodyBytes - without.bodyBytes).toBe(entry + 1);
    expectMeasuredCost("opencode", withTool.toolJson.plannotator_inbox!);
    w.proof(`OpenCode 2 request without the tool: ${without.bodyBytes} bytes; with it: ${withTool.bodyBytes} bytes; the plannotator_inbox entry: ${entry} bytes`);
  }, 900_000);

  test("a long thread read through the tool reaches the model as a windowed transcript, text alone (no JSON after it); search answers one line per message", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "01c-long-thread", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    // Seed 20 rounds as another agent would, over the Inbox's /mcp; the person answers each through the window's route.
    const mcp = async (name: string, args: Record<string, unknown>) => {
      const response = await fetch(`http://127.0.0.1:${registry(w).port}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      const text = await response.text();
      return (JSON.parse(text.includes("data:") ? text.split("data:")[1]!.split("\n")[0]! : text) as { result: { structuredContent: { message_id: string; thread_id: string } } }).result.structuredContent;
    };
    let threadId = "";
    let last = "";
    for (let round = 1; round <= 20; round++) {
      const reply = last ? await personSends(w, last, `Round ${round - 1}: go ahead.`) : null;
      const sent = await mcp("send_message", {
        project_path: w.project,
        agent_session: "seeder",
        body: `Round ${round}: the queue drains in order.${round === 13 ? " The flamingo budget is set." : ""}`,
        ...(reply ? { reply_to: reply } : {}),
      });
      threadId = sent.thread_id;
      last = sent.message_id;
    }
    const m = model((request) => {
      const lastTurn = lastMessage(request);
      if (lastTurn.role === "user" && lastTurn.text === "Read the long thread.") return { toolCall: { name: "plannotator_inbox", arguments: { action: "read_thread", thread_id: threadId } } };
      if (lastTurn.role === "user" && lastTurn.text === "Search for flamingo.") return { toolCall: { name: "plannotator_inbox", arguments: { action: "search", query: "flamingo" } } };
      return null;
    });
    const host = await openOpenCode(w, m);
    const session = await newSession(host);
    const toolResult = (starts: (text: string) => boolean) =>
      m.requests.map((request) => lastMessage(request)).find((message) => message.role === "tool" && starts(message.text));
    await type(host, session, "Read the long thread.");
    const read = await waitFor("the transcript", () => toolResult((text) => text.startsWith(`Thread ${threadId}`)), 60_000);
    await idle(host, session);
    expect(read.text.split("\n")[0]).toBe(`Thread ${threadId} (Round 1: the queue drains in order.): 39 messages, 19 from the person.`);
    expect(read.text).not.toContain('{"thread"');
    expect(read.text).toMatch(/\nCursor \d+: read_thread after: \d+ returns only what is new since this read\.$/);
    expect(Buffer.byteLength(read.text)).toBeLessThan(12_000);
    await type(host, session, "Search for flamingo.");
    const found = await waitFor("the search", () => toolResult((text) => text.includes('"flamingo"')), 60_000);
    await idle(host, session);
    await host.stop();
    expect(found.text.split("\n")[0]).toMatch(/^1 message matches "flamingo" in /);
    expect(found.text).not.toContain('{"query"');
    w.proof(`read_thread as the model got it:\n${read.text}\n\nsearch:\n${found.text}`);
  }, 900_000);

  test("send_message lands a thread; the person's Send is queued into the idle session once (never steer), Delivered to OpenCode; a typed prompt goes first and takes the wake's turn over", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "02-wake-queue-and-take-over", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    const personTurn = gate();
    const wakeTurn = gate();
    const m = model((request) => {
      const last = lastMessage(request);
      if (last.role === "user" && last.text === "Refactor the webhook handler.") return { text: "Refactoring.", hold: personTurn.promise };
      const wake = /^Plannotator Inbox: .* \((msg_[^)]+)\)$/.exec(last.text.split("\n", 1)[0] ?? "");
      if (last.role === "user" && wake) {
        return { toolCall: { name: "plannotator_inbox", arguments: { action: "send_message", body: "Done: retries reuse the key.", reply_to: wake[1] } }, hold: wakeTurn.promise };
      }
      return null;
    });
    const host = await openOpenCode(w, m);
    const session = await newSession(host);
    await type(host, session, "Ask the person what to do on a 409.");
    await waitFor("the send_message result", () => m.requests.some((request) => lastMessage(request).role === "tool"), 60_000);
    await idle(host, session);
    const asked = sentFrom(m);
    const t = await thread(w, asked.thread_id);
    expect(t.project.root).toBe(w.project);
    expect(t.messages[0]?.author).toMatchObject({ kind: "agent", host: "opencode", name: "OpenCode", session });
    w.proof(`> plannotator_inbox send_message from OpenCode session ${session}\nthread ${asked.thread_id}: author ${JSON.stringify(t.messages[0]?.author)}\n`);

    // The person works in the session; the reply waits.
    await type(host, session, "Refactor the webhook handler.");
    await waitFor("the person's turn at the model", () => m.requests.some((request) => lastMessage(request).text === "Refactor the webhook handler."), 60_000);
    const words = "Retry with the same key.\n\nAnd log the 409 body.";
    const replyId = await personSends(w, asked.message_id, words);
    await Bun.sleep(4_000);
    expect(wakeRequests(m)).toEqual([]);
    expect(wakeRows(host, session)).toEqual([]);
    w.proof("the person's turn runs (model held): the reply waits in the plugin, 0 wake rows after 4 s");
    personTurn.release();

    const wake = await waitFor("the wake turn at the model", () => wakeRequests(m)[0], 60_000);
    const lines = wake.split("\n");
    // A plain reply in a thread with no short name: the subject stays out of the wake (#2464).
    expect(lines[0]).toBe(`Plannotator Inbox: a reply (${replyId})`);
    expect(wake).not.toContain(SUBJECT);
    expect(lines[1]).toBe(INBOX_WAKE_INSTRUCTION);
    const reply = (await thread(w, asked.thread_id)).messages.find((message) => message.id === replyId)!;
    expect(wake).toContain(`\n[Thread ${asked.thread_id}: 2 messages, `);
    expect(wake).toContain(words);
    // The stored body keeps the still-open sentence; the wake's details line says it instead.
    expect(reply.body).toContain("still open");
    expect(wake).not.toContain("still open");
    expect(lines.at(-1)).toBe(INBOX_WAKE_CLOSING_LINE);
    const rows = wakeRows(host, session);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.delivery).toBe("queue");
    w.proof(`OpenCode admitted the wake as ONE row: type ${rows[0]!.type}, delivery ${rows[0]!.delivery}; the model received it:\n${wake}\n`);

    const delivered = await waitFor("the delivery record", async () => (await thread(w, asked.thread_id)).messages.find((message) => message.id === replyId)?.delivery);
    expect(delivered).toMatchObject({ state: "delivered", host: "opencode", session });
    const row = (await listedThreads(w)).find((r) => r.thread_id === asked.thread_id);
    expect(row?.sent?.checked_at).toBe(delivered.at);
    w.proof(`thread shows: Delivered to OpenCode, ${delivered.at} (reply.delivery ${JSON.stringify(delivered)})`);

    // The person types into the wake's own turn: theirs from here; nothing is interrupted or sent again.
    await type(host, session, "Actually, hold off on that.");
    await Bun.sleep(1_000);
    wakeTurn.release();
    await waitFor("the typed prompt at the model", () => m.requests.some((request) => request.messages.some((message) => message.role === "user" && JSON.stringify(message.content).includes("Actually, hold off on that."))), 60_000);
    await idle(host, session);
    await Bun.sleep(3_000);
    expect(wakeRows(host, session)).toHaveLength(1);
    expect(host.events.filter((event) => event.type === "session.execution.interrupted" && event.data?.sessionID === session)).toEqual([]);
    const answered = (await thread(w, asked.thread_id)).messages.at(-1);
    expect(answered?.author).toMatchObject({ kind: "agent", session });
    w.proof(`a prompt typed into the wake's turn took it over: 1 wake row, 0 interrupts; the wake's answer (reply_to ${replyId}) landed in the thread: Replied`);
  }, 900_000);

  test("OpenCode's own question waits on the person in its terminal: the Inbox shows the session waiting on a question until it is answered", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "07-own-question-blocked", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    // The model's step after the answer is held, so "no longer waiting" is the answer's doing, not the turn's end.
    const after = gate();
    const m = model((request) => {
      const last = lastMessage(request);
      if (last.role === "user" && last.text === "hello") return { text: "Hi." };
      if (last.role === "user" && last.text === "Pick a colour with me.") {
        return { toolCall: { name: "question", arguments: { questions: [{ question: "Red or blue?", header: "Colour", options: [{ label: "Red", description: "r" }, { label: "Blue", description: "b" }] }] } } };
      }
      if (last.role === "tool") return { text: "Noted.", hold: after.promise };
      return null;
    });
    const host = await openOpenCode(w, m);
    const session = await newSession(host);
    await type(host, session, "hello");
    await idle(host, session);
    const { port } = registry(w);
    // The agent's status mark in the Agents list: waiting on the person in its terminal, and on what.
    const blocked = async () => {
      const found: { id?: string; status_mark?: { state: string; kind?: string; where?: string } }[] = [];
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === "object") {
          if ((value as { id?: unknown }).id === session && "status_mark" in value) found.push(value as (typeof found)[number]);
          Object.values(value).forEach(walk);
        }
      };
      walk(await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads`)).json());
      const mark = found[0]?.status_mark;
      return mark?.state === "blocked" && mark.where === "terminal" ? (mark.kind ?? null) : null;
    };
    await type(host, session, "Pick a colour with me.");
    // OpenCode 2.3 sends this event nested (`{ form: { id, sessionID, ... } }`): read flat, it was dropped.
    const created = await waitFor("OpenCode's form", () => host.events.find((event) => event.type === "form.created"), 60_000);
    const form = (created.data as { form: { id: string } }).form;
    await waitFor("the session waiting on a question", async () => ((await blocked()) === "question" ? true : null), 30_000);
    await host.api("POST", `/api/session/${session}/form/${form.id}/reply`, { answer: { q0: "Red" } });
    await waitFor("the model's next step, held", () => (m.requests.some((request) => lastMessage(request).role === "tool") ? true : null), 30_000);
    await waitFor("no longer waiting, while the turn still runs", async () => ((await blocked()) === null ? true : null), 30_000);
    expect(host.events.some((event) => event.type === "session.execution.succeeded" && event.data?.sessionID === session && host.events.indexOf(event) > host.events.indexOf(created))).toBe(false);
    after.release();
    await idle(host, session);
    w.proof(`form ${form.id}: the Inbox showed session ${session} waiting on a question until it was answered`);
  }, 300_000);

  test("a `plannotator inbox` command the agent runs in its shell is its own session's (shell-session.ts): a coordinator's commands need that", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "08-shell-names-the-session", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    const command = `plannotator inbox call send_message '{"body":"Sent from the shell."}'`;
    const m = model((request) => {
      const last = lastMessage(request);
      if (last.role !== "user" || last.text !== "Run it.") return null;
      // OpenCode's shell tool, by what it takes rather than by name.
      const shell = request.toolDefinitions.find(({ parameters }) => !!(parameters as { properties?: { command?: unknown } } | undefined)?.properties?.command)!;
      const { properties } = shell.parameters as { properties: Record<string, unknown> };
      return { toolCall: { name: shell.name, arguments: { command, ...(properties.description ? { description: "Send a message" } : {}) } } };
    });
    const host = await openOpenCode(w, m);
    const other = await newSession(host);
    const session = await newSession(host);
    await type(host, session, "Run it.");
    const listed = await waitFor("the message", async () => (await listedThreads(w))[0], 60_000);
    await idle(host, session);
    const { author } = (await thread(w, listed.thread_id)).messages[0]!;
    expect([author.host, author.session]).toEqual(["opencode", session]);
    w.proof(`sessions ${other} and ${session} on one server; the command ${session} ran was filed as ${author.host}:${author.session}`);
  }, 300_000);

  test("the Inbox's shared server: sessions in two folders on one OpenCode, each listed, each reply delivered once; one taken off the list is let go", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "05-shared-server", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    const watchFile = path.join(w.dataDir, "inbox", "opencode-sessions.json");
    const seenFile = `${watchFile}.seen`;
    mkdirSync(path.dirname(watchFile), { recursive: true });
    writeFileSync(watchFile, JSON.stringify({ sessions: [] }));
    const other = path.join(w.root, "second-project");
    mkdirSync(other, { recursive: true });
    const m = model((request) => {
      const last = lastMessage(request);
      const wake = /^Plannotator Inbox: .* \((msg_[^)]+)\)$/.exec(last.text.split("\n", 1)[0] ?? "");
      return last.role === "user" && wake ? { text: "Noted." } : null;
    });
    const host = await openOpenCode(w, m, { env: { PLANNOTATOR_INBOX_LAUNCHED: "1", [OPENCODE_LAUNCH_WATCH_ENV]: watchFile } });
    // A session in each folder, as the Inbox makes them on its one server.
    const inFolder = async <T,>(folder: string, method: string, route: string, body?: unknown): Promise<T> => {
      const response = await fetch(`${host.url}${route}`, { method, headers: { ...AUTH, "x-opencode-directory": encodeURIComponent(folder), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      if (!response.ok) throw new Error(`${method} ${route} answered ${response.status}: ${text}`);
      return (text ? JSON.parse(text) : null) as T;
    };
    const sessions: string[] = [];
    for (const folder of [w.project, other]) {
      const session = (await inFolder<{ data: { id: string } }>(folder, "POST", "/api/session", { location: { directory: folder } })).data.id;
      sessions.push(session);
      writeFileSync(watchFile, JSON.stringify({ sessions }));
      await waitFor("the plugin to say it watches the session", () => existsSync(seenFile) && (JSON.parse(readFileSync(seenFile, "utf8")).sessions as string[]).includes(session), 30_000);
      await inFolder(folder, "POST", `/api/session/${session}/prompt`, { text: "Ask the person what to do on a 409." });
      await waitFor("the send_message result", () => m.requests.filter((request) => lastMessage(request).role === "tool").length === sessions.length, 60_000);
      await inFolder(folder, "POST", `/api/experimental/session/${session}/wait`, {});
    }
    const sent = m.requests.map((request) => lastMessage(request)).filter((last) => last.role === "tool" && last.text.includes('"message_id"')).map((last) => JSON.parse(last.text.slice(last.text.indexOf("{"))) as { message_id: string; thread_id: string });
    expect(sent).toHaveLength(2);
    // Each thread is its session's own, in its own folder.
    expect((await thread(w, sent[0]!.thread_id)).project.root).toBe(w.project);
    expect((await thread(w, sent[1]!.thread_id)).project.root).toBe(other);

    // A reply to each: one wake turn in each session, never two.
    const replies = [await personSends(w, sent[0]!.message_id, "Retry with the same key."), await personSends(w, sent[1]!.message_id, "Log the body.")];
    await waitFor("both wakes at the model", () => wakeRequests(m).length >= 2, 60_000);
    await Bun.sleep(4_000);
    expect(wakeRequests(m).map((text) => /\((msg_[^)]+)\)$/.exec(text.split("\n", 1)[0]!)?.[1]).sort()).toEqual([...replies].sort());
    for (const session of sessions) expect(wakeRows(host, session)).toHaveLength(1);
    w.proof(`one server, sessions ${sessions.join(" and ")} in two folders: each reply woke its own session once`);

    // Taken off the list: the plugin says it let go, and a reply to it waits for the Inbox.
    writeFileSync(watchFile, JSON.stringify({ sessions: [sessions[1]] }));
    await waitFor("the plugin to say it let go", () => !(JSON.parse(readFileSync(seenFile, "utf8")).sessions as string[]).includes(sessions[0]!), 10_000);
    // A turn of it still runs on this server (Rex's tab, a steer promoted after Stop): the plugin does not take it back.
    await inFolder(w.project, "POST", `/api/session/${sessions[0]}/prompt`, { text: "Tidy the imports." });
    await waitFor("that turn at the model", () => m.requests.some((request) => lastMessage(request).text === "Tidy the imports."), 60_000);
    await inFolder(w.project, "POST", `/api/experimental/session/${sessions[0]}/wait`, {});
    await personSends(w, sent[0]!.message_id, "One more thing.");
    await Bun.sleep(5_000);
    expect(wakeRows(host, sessions[0]!)).toHaveLength(1);
    w.proof(`${sessions[0]} taken off the list: no wake after 5 s`);

    // Listed again (the Inbox continues it here): the waiting reply goes in, once.
    writeFileSync(watchFile, JSON.stringify({ sessions }));
    await waitFor("the waiting reply to go in", () => wakeRows(host, sessions[0]!).length === 2, 60_000);
    await Bun.sleep(3_000);
    expect(wakeRows(host, sessions[0]!)).toHaveLength(2);
    w.proof(`${sessions[0]} listed again: the waiting reply went in once`);
  }, 900_000);

  test("the Inbox's shared server outlives the Inbox: a session one Inbox process started gets the person's reply, once, after the Inbox restarts", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "05b-server-outlives-inbox", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    const m = model((request) => {
      const last = lastMessage(request);
      return last.role === "user" && /^Plannotator Inbox: /.test(last.text) ? { text: "Noted." } : null;
    });
    // The plugin in OpenCode's cache, as the person has it once OpenCode installed it.
    await (await openOpenCode(w, m)).stop();
    const xdg = path.join(w.root, "opencode");
    const env: Record<string, string> = {
      ...worldEnv(w),
      PATH: `${path.dirname(opencodeBin!)}:/usr/bin:/bin`,
      XDG_CONFIG_HOME: path.join(xdg, "config"),
      XDG_DATA_HOME: path.join(xdg, "data"),
      XDG_CACHE_HOME: path.join(xdg, "cache"),
      OPENCODE_DB: path.join(xdg, "opencode.db"),
      OPENCODE_CONFIG_CONTENT: openCodeConfig(m),
    };
    // Where the Inbox keeps its launches: the one that adopts the server keeps the sessions of launches it has.
    const launches = path.join(w.dataDir, "inbox", "launch");
    mkdirSync(path.join(launches, "lch_one"), { recursive: true });
    const context = { dataDir: w.dataDir, home: w.home, launches, env };

    // One Inbox process starts the session, then quits.
    const repo = path.resolve(import.meta.dir, "../..");
    const script = path.join(w.root, "first-inbox.ts");
    writeFileSync(script, [
      `import { createOpenCodeLaunchHost } from ${JSON.stringify(path.join(repo, "packages/server/inbox-launch-opencode.ts"))};`,
      `import { openCodeLaunchContext } from ${JSON.stringify(path.join(repo, "tests/helpers/opencode-launch-context.ts"))};`,
      `const context = ${JSON.stringify(context)};`,
      `const host = createOpenCodeLaunchHost(openCodeLaunchContext(context));`,
      `const made = await host.start({ id: "lch_one", agent: "opencode", folder: ${JSON.stringify(w.project)} }, { name: "Refund webhook", login: context.env });`,
      `console.log(JSON.stringify(made));`,
      `host.close();`,
      `process.exit(0);`,
    ].join("\n"));
    const first = Bun.spawnSync([process.execPath, script], { cwd: w.root, env: { ...process.env, ...worldEnv(w) }, stdout: "pipe", stderr: "pipe" });
    const recordFile = path.join(w.dataDir, "inbox", "opencode-server.json");
    const recorded = () => (existsSync(recordFile) ? (JSON.parse(readFileSync(recordFile, "utf8")).servers as { pid: number; url: string; password: string }[]) : []);
    const pids = recorded().map((server) => server.pid);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0); // inbox-guard: own child (OpenCode's shared server)
        return true;
      } catch {
        return false;
      }
    };
    try {
      const made = JSON.parse(first.stdout.toString().trim().split("\n").at(-1) ?? "{}") as { ok?: boolean; session?: string; text?: string };
      if (!made.ok || !made.session) throw new Error(`the first Inbox could not start OpenCode: ${made.text ?? first.stderr.toString()}`);
      const record = recorded()[0]!;
      expect(alive(record.pid)).toBe(true);
      w.proof(`the first Inbox process started ${made.session} on opencode serve pid ${record.pid} and exited; the server runs on`);

      // The session asks the person something, so it has a thread.
      const headers = { Authorization: `Basic ${Buffer.from(`opencode:${record.password}`).toString("base64")}`, "x-opencode-directory": encodeURIComponent(w.project), "content-type": "application/json" };
      await fetch(`${record.url}/api/session/${made.session}/prompt`, { method: "POST", headers, body: JSON.stringify({ text: "Ask the person what to do on a 409." }) });
      await waitFor("the send_message result", () => m.requests.some((request) => lastMessage(request).role === "tool"), 60_000);
      await fetch(`${record.url}/api/experimental/session/${made.session}/wait`, { method: "POST", headers, body: "{}" });
      const sent = sentFrom(m);

      // The Inbox restarts and adopts the server: the person's reply reaches the session there, once.
      await stopInbox(w);
      startInbox(w);
      await personSends(w, sent.message_id, "Retry with the same key.");
      await waitFor("the reply at the model", () => wakeRequests(m).length === 1, 60_000);
      await Bun.sleep(3_000);
      expect(wakeRequests(m)).toHaveLength(1);
      expect(recorded().map((server) => server.pid)).toEqual([record.pid]);
      w.proof(`after the restart, the person's reply woke ${made.session} once, on the same server (pid ${record.pid})`);
    } finally {
      for (const pid of pids) if (alive(pid)) process.kill(pid, "SIGKILL"); // inbox-guard: own child (OpenCode's shared server)
    }
  }, 900_000);

  test("Open in Terminal on the shared server: OpenCode's own screen joins the session and shows the reply the Inbox delivers there, and the Inbox keeps the session", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "05c-terminal-watches", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    const m = model((request) => {
      const last = lastMessage(request);
      return last.role === "user" && /^Plannotator Inbox: /.test(last.text) ? { text: "Retrying with the same idempotency key." } : null;
    });
    await (await openOpenCode(w, m)).stop();
    const xdg = path.join(w.root, "opencode");
    const env: Record<string, string> = {
      ...worldEnv(w),
      PATH: `${path.dirname(opencodeBin!)}:/usr/bin:/bin`,
      XDG_CONFIG_HOME: path.join(xdg, "config"),
      XDG_DATA_HOME: path.join(xdg, "data"),
      XDG_CACHE_HOME: path.join(xdg, "cache"),
      OPENCODE_DB: path.join(xdg, "opencode.db"),
      OPENCODE_CONFIG_CONTENT: openCodeConfig(m),
    };
    const launches = path.join(w.dataDir, "inbox", "launch");
    mkdirSync(path.join(launches, "lch_one"), { recursive: true });
    const { createOpenCodeLaunchHost } = await import("../../packages/server/inbox-launch-opencode");
    const { openCodeLaunchContext } = await import("../../tests/helpers/opencode-launch-context");
    const host = createOpenCodeLaunchHost(openCodeLaunchContext({ dataDir: w.dataDir, home: w.home, launches, env }));
    const recordFile = path.join(w.dataDir, "inbox", "opencode-server.json");
    const pids = () => (existsSync(recordFile) ? (JSON.parse(readFileSync(recordFile, "utf8")).servers as { pid: number }[]).map((server) => server.pid) : []);
    const started = new Set<number>();
    let terminal: ReturnType<typeof Bun.spawn> | null = null;
    try {
      const launch = { id: "lch_one", agent: "opencode", folder: w.project } as unknown as import("@plannotator/core/inbox-types").InboxLaunchRecord;
      const made = await host.start(launch, { name: "Refund webhook", login: env });
      if (!made.ok) throw new Error(made.text);
      for (const pid of pids()) started.add(pid);
      const record = JSON.parse(readFileSync(recordFile, "utf8")).servers[0] as { url: string; password: string; watchFile: string };
      const headers = { Authorization: `Basic ${Buffer.from(`opencode:${record.password}`).toString("base64")}`, "x-opencode-directory": encodeURIComponent(w.project), "content-type": "application/json" };
      await fetch(`${record.url}/api/session/${made.session}/prompt`, { method: "POST", headers, body: JSON.stringify({ text: "Ask the person what to do on a 409." }) });
      await waitFor("the send_message result", () => m.requests.some((request) => lastMessage(request).role === "tool"), 60_000);
      await fetch(`${record.url}/api/experimental/session/${made.session}/wait`, { method: "POST", headers, body: "{}" });
      const sent = sentFrom(m);

      // The person opens it in Terminal: OpenCode's screen, in a terminal of its own.
      const command = host.terminal({ ...launch, session_ref: made.session });
      const screen = path.join(w.root, "terminal.txt");
      const inTerminal = `stty cols 140 rows 45; ${command}`;
      // `script` gives it a terminal; its input a pipe that never writes (a socket fails `script`, nothing sends it EOF).
      const run = process.platform === "darwin" ? `/usr/bin/script -q ${shellWord(screen)} /bin/sh -c ${shellWord(inTerminal)}` : `/usr/bin/script -qfc ${shellWord(inTerminal)} ${shellWord(screen)}`;
      terminal = Bun.spawn(["/bin/sh", "-c", `sleep 900 | ${run}`], { cwd: w.project, env: { ...env, TERM: "xterm-256color" }, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      const text = () => (existsSync(screen) ? readFileSync(screen, "utf8").replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]|[\x00-\x08\x0b-\x1f]/g, "") : "");
      await waitFor("OpenCode's screen on the session", () => text().includes("409"), 60_000);
      // The Terminal says it is there: its file names a pid whose command line is OpenCode's screen on this server.
      const watcher = readdirSync(path.dirname(record.watchFile)).find((name) => name.startsWith(`${path.basename(record.watchFile)}.watch.${made.session}.`) && !name.endsWith(".tmp"));
      expect(watcher).toBeDefined();
      const ps = Bun.spawnSync(["/bin/ps", "-o", "command=", "-p", watcher!.split(".").at(-1)!], { env: { PATH: "/usr/bin:/bin" } }).stdout.toString();
      expect(ps).toMatch(new RegExp(`--server ${record.url.replaceAll(".", "\\.")}(\\s|$)`));

      // The person answers in the Inbox: it reaches the session, and the Terminal shows it.
      await personSends(w, sent.message_id, "Retry with the same key.");
      await waitFor("the reply at the model", () => wakeRequests(m).length === 1, 60_000);
      await waitFor("the answer on the Terminal's screen", () => text().replace(/\s+/g, " ").includes("idempotency key"), 30_000);
      expect(parseOpenCodeWatchListFile(record.watchFile)).toEqual([made.session]);
      w.proof(`Open in Terminal on ${made.session}: OpenCode's screen joined the shared server; the person's reply went in once and showed there; the Inbox still watches the session`);
    } finally {
      if (terminal) Bun.spawnSync(["/usr/bin/pkill", "-KILL", "-P", String(terminal.pid)], { env: { PATH: "/usr/bin:/bin" } }); // inbox-guard: own child (this test's terminal: sleep and script)
      terminal?.kill("SIGKILL");
      const inbox = path.join(w.dataDir, "inbox");
      for (const name of existsSync(inbox) ? readdirSync(inbox).filter((n) => n.includes(".watch.")) : []) {
        try {
          process.kill(Number(readFileSync(path.join(inbox, name), "utf8").trim()), "SIGKILL"); // inbox-guard: own child (OpenCode's screen this test opened)
        } catch {}
      }
      host.close();
      for (const pid of new Set([...started, ...pids()])) {
        try {
          process.kill(pid, "SIGKILL"); // inbox-guard: own child (OpenCode's shared server)
        } catch {}
      }
    }
  }, 900_000);

  test("Ask AI on the thread: the question runs as a turn of the session that owns it, and its answer streams to the window and is saved", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "02b-ask-ai", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    const QUESTION_ASKED = "Which key does a retry reuse?";
    const ANSWER = "A retry reuses the same idempotency key.";
    const m = model((request) => {
      const last = lastMessage(request);
      return last.role === "user" && last.text.includes(QUESTION_ASKED) ? { text: ANSWER } : null;
    });
    const host = await openOpenCode(w, m);
    const session = await newSession(host);
    await type(host, session, "Ask the person what to do on a 409.");
    await waitFor("the send_message result", () => m.requests.some((request) => lastMessage(request).role === "tool"), 60_000);
    await idle(host, session);
    const asked = sentFrom(m);
    const inbox = JSON.parse(readFileSync(path.join(w.dataDir, "inbox", "inbox.json"), "utf8")) as { port: number; serverSession: string };

    // The session's polls said it can answer: the window offers Ask on its thread.
    await waitFor("the thread to offer Ask", async () => ((await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/threads/${asked.thread_id}/ask`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as { can_ask?: boolean }).can_ask === true, 30_000);
    const posted = await postAsk(inbox, asked.thread_id, "turn-0001", QUESTION_ASKED);
    expect(posted.status).toBe(200);
    const providerId = ((await posted.json()) as AskAnswer).provider_id!;
    const query = runQuery(inbox, await aiSession(inbox, providerId, asked.thread_id), QUESTION_ASKED);
    await waitFor("the answer to stream to the window", () => query.messages.some((message) => message.type === "result" || message.type === "done") || query.messages.map((message) => message.delta ?? "").join("").includes(ANSWER), 90_000);
    expect(query.messages.map((message) => message.delta ?? "").join("")).toContain(ANSWER);
    // The question was a turn of the owning session (the model saw it there), and the answer is saved with the thread.
    expect(m.requests.some((request) => lastMessage(request).text.includes(QUESTION_ASKED))).toBe(true);
    const saved = await waitFor("the saved answer", async () => (await readAsk(inbox, asked.thread_id)).conversation?.turns.find((turn) => turn.id === "turn-0001")?.answer);
    expect(saved).toContain(ANSWER);
    w.proof(`Ask AI on thread ${asked.thread_id}: the question ran in OpenCode session ${session}; the window streamed and saved: ${saved}`);
  }, 900_000);

  test("two OpenCode 2 servers on one session: the reply goes to the one the person works in, once", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "03-two-servers-follow-the-person", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    const personTurn = gate();
    // In B the agent lists its threads through the tool (read_thread's "N threads in <project>."), then its turn is held.
    const listed = (text: string) => /\b\d+ threads? in /.test(text);
    const m = model((request) => {
      const last = lastMessage(request);
      if (last.role === "user" && last.text === "Refactor the webhook handler.") return { toolCall: { name: "plannotator_inbox", arguments: { action: "read_thread" } } };
      if (last.role === "tool" && listed(last.text)) return { text: "Refactoring.", hold: personTurn.promise };
      return null;
    });
    // A and B share one OpenCode home and database: one session, two processes.
    const a = await openOpenCode(w, m);
    const session = await newSession(a);
    await type(a, session, "Ask the person what to do on a 409.");
    await waitFor("the send_message result", () => m.requests.some((request) => lastMessage(request).role === "tool"), 60_000);
    await idle(a, session);
    const asked = sentFrom(m);
    const b = await openOpenCode(w, m);

    // The person works in B (its turn held at the model); A sits idle.
    await type(b, session, "Refactor the webhook handler.");
    await waitFor("B's held turn at the model", () => m.requests.some((request) => lastMessage(request).role === "tool" && listed(lastMessage(request).text)), 60_000);
    const replyId = await personSends(w, asked.message_id, "Retry with the same key.");
    await Bun.sleep(8_000);
    expect(wakeRequests(m)).toEqual([]);
    expect(wakeRows(a, session)).toEqual([]);
    w.proof(`session ${session} open in servers A and B; the person works in B (its agent called plannotator_inbox, then its turn held), A idle: 8 s after Send, 0 wake rows in A, 0 wake requests at the model`);
    personTurn.release();

    await waitFor("the wake turn at the model", () => wakeRequests(m)[0], 60_000);
    await idle(b, session);
    await Bun.sleep(5_000);
    expect(wakeRequests(m)).toHaveLength(1);
    expect(wakeRows(b, session)).toHaveLength(1);
    expect(wakeRows(a, session)).toEqual([]);
    const delivered = (await thread(w, asked.thread_id)).messages.find((message) => message.id === replyId)?.delivery;
    expect(delivered).toMatchObject({ state: "delivered", host: "opencode", session });
    w.proof(`B's turn ended: the reply was queued in B, once (wake rows A 0, B 1; delivered at ${delivered?.at})`);
  }, 900_000);

  test("a thread the person starts: the wake asks the session to name it, and the name its reply passes becomes the thread's chip", async () => {
    const w = createInboxWorld("plannotator-inbox-oc2-", "04-compose-name-the-thread", "opencode2");
    worlds.push(w);
    knob(w, true);
    startInbox(w);
    // The scripted model does what the wake asks: when it says to name the thread, its reply passes `thread`.
    const m = model((request) => {
      const last = lastMessage(request);
      const wake = /^Plannotator Inbox: .* \((msg_[^)]+)\)$/.exec(last.text.split("\n", 1)[0] ?? "");
      if (last.role !== "user" || !wake) return null;
      const name = last.text.includes(INBOX_NAME_THREAD_LINE) ? { thread: "Relay retry budget" } : {};
      return { toolCall: { name: "plannotator_inbox", arguments: { action: "send_message", body: "On it.", reply_to: wake[1], ...name } } };
    });
    const host = await openOpenCode(w, m);
    const session = await newSession(host);
    // A run makes the session's wake (and its poll) start.
    await type(host, session, "hello");
    await waitFor("the first model turn", () => m.requests.some((request) => request.tools.length > 0), 60_000);
    await idle(host, session);
    const { port } = registry(w);
    await waitFor("the session live in the Inbox", async () => {
      const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/sessions`)).json()) as { projects: { sessions: { session: string }[] }[] };
      return model.projects.some((group) => group.sessions.some((s) => s.session === session));
    }, 60_000);

    const rootId = await personComposes(w, { host: "opencode", session }, "Idea: a retry budget for the relay. Five a minute should do.");
    const wake = await waitFor("the new-thread wake at the model", () => wakeRequests(m)[0], 60_000);
    expect(wake.split("\n").slice(1, 3)).toEqual([INBOX_NEW_THREAD_INSTRUCTION, INBOX_NAME_THREAD_LINE]);
    const named = await waitFor("the thread named", async () => (await thread(w, rootId)).thread_name ?? null, 60_000);
    expect(named).toBe("Relay retry budget");
    expect((await thread(w, rootId)).subject).toBe("Idea: a retry budget for the relay");
    w.proof(`the wake:\n${wake}\n\nthe agent's reply named the thread "${named}"`);
  }, 900_000);
  test("the plan agent under workflow plan-agent: OpenCode 2's Plan mode reminder reaches the model rewritten to ask for submit_plan, and the model's submit_plan opens a review whose approval comes back (#2101)", async () => {
    const w = createInboxWorld("plannotator-plan-oc2-", "08-plan-mode-reminder", "opencode2");
    worlds.push(w);
    const planPort = await freePort();
    const m = model((request) => {
      const last = lastMessage(request);
      if (last.role === "user" && last.text === "Create an execution plan for the refund retries." && request.tools.includes("submit_plan")) {
        return { toolCall: { name: "submit_plan", arguments: { edits: [{ start: 1, content: "# Refund retries\n\n1. Reuse the idempotency key." }] } } };
      }
      return null;
    });
    const host = await openOpenCode(w, m, {
      pluginOptions: { workflow: "plan-agent" },
      env: { PLANNOTATOR_PORT: String(planPort), PLANNOTATOR_PLAN_TIMEOUT_SECONDS: "600" },
    });
    const session = (await host.api<{ data: { id: string } }>("POST", "/api/session", { agent: "plan" })).data.id;
    await type(host, session, "Create an execution plan for the refund retries.");
    const asked = await waitFor(
      "the plan agent's request",
      () => m.requests.find((request) => request.tools.includes("submit_plan") && lastMessage(request).text === "Create an execution plan for the refund retries."),
      60_000,
    );
    const userTexts = asked.messages.filter((message) => message.role === "user").map((message) => messageText(message.content));
    const reminder = openCode2PlanReminder(path.join(w.home, ".opencode", "plan"));
    expect(userTexts).toContain(reminder);
    expect(userTexts.join("\n")).not.toContain("Discuss the plan with the user directly");
    expect(userTexts.join("\n")).not.toContain("Do not create or update plan files");
    w.proof(`the plan agent's request carried, before the prompt:\n${reminder}`);

    await waitFor("the plan review server", async () => (await fetch(`http://127.0.0.1:${planPort}/api/plan`).catch(() => null))?.ok, 60_000);
    const approved = await fetch(`http://127.0.0.1:${planPort}/api/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(approved.ok).toBe(true);
    const result = await waitFor(
      "the submit_plan result at the model",
      () => m.requests.map((request) => lastMessage(request)).find((message) => message.role === "tool" && /approved/i.test(message.text)),
      60_000,
    );
    await idle(host, session);
    w.proof(`submit_plan opened the review on port ${planPort}; after Approve the model got:\n${result.text}`);

    // Prompt caching: every later plan-agent request carries the same reminder bytes.
    const later = m.requests.filter((request) => request.tools.includes("submit_plan")).map((request) => request.messages.filter((message) => message.role === "user").map((message) => messageText(message.content)).filter((text) => text.includes("Plan Mode - System Reminder")));
    for (const reminders of later) expect(reminders).toEqual([reminder]);
  }, 900_000);
});

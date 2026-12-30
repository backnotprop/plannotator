/**
 * Two real Inboxes in process, linked both ways, a Codex thread on each. The person writes from one computer to the
 * agent on the other: in the agent's own thread, and by tagging it in a thread here. The first message fails and a later
 * one follows: the agent gets both, in order, once each; and one that never goes holds the later one 15 minutes at most.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import type { AgentEnvironment, AgentRunResult } from "./inbox-agents";
import { codexRolloutDayFolders } from "./inbox-codex-wake";
import { WAKE_HOLD_MS } from "./inbox-wake-order";
import "../../tests/helpers/real-process-timeout";

type Json = Record<string, any>;
const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

interface Machine {
  name: string;
  server: InboxServer;
  id: string;
  session: string;
  thread: string;
  folder: string;
  /** What `codex queue` was handed and took, in order. */
  took: string[];
  tried: string[];
  fails: (text: string) => boolean;
  clock: { ahead: number };
}

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
const post = (m: Machine, path: string, body: object) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(m) }, body: JSON.stringify({ serverSession: m.server.serverSession, ...body }) });
const says = async (m: Machine, args: Json) => {
  const client = new Client({ name: "earlier-reply-linked", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${at(m)}/mcp`)));
  const sent = (await client.callTool({ name: "send_message", arguments: { project_path: m.folder, ...args } })) as { structuredContent: Json };
  await client.close();
  return sent.structuredContent;
};

async function machine(root: string, name: string): Promise<Machine> {
  const dataDir = join(root, name, "data");
  const folder = join(root, name, "harbor");
  const cli = join(root, name, "codex");
  mkdirSync(folder, { recursive: true });
  await Bun.write(cli, "#!/bin/sh\nexit 1\n");
  const m = { name, folder, session: Bun.randomUUIDv7(), took: [], tried: [], fails: () => false, clock: { ahead: 0 } } as unknown as Machine;
  const environment: AgentEnvironment = {
    platform: "linux",
    homeDir: join(root, name),
    env: { PLANNOTATOR_TEST_SANDBOX: "1", CODEX_HOME: join(root, name, ".codex"), PATH: "/usr/bin:/bin" },
    which: (command) => (command === "codex" ? cli : null),
    run: async (argv): Promise<AgentRunResult> => {
      const ok = (stdout: string) => ({ exitCode: 0, timedOut: false, stdout, stderr: "" });
      if (argv[1] === "--version") return ok("codex-cli 0.178.0\n");
      if (argv[1] !== "queue") return ok("");
      const text = argv.join(" ");
      m.tried.push(text);
      if (m.fails(text)) return { exitCode: 1, timedOut: false, stdout: "", stderr: "Error: database is locked\n" };
      m.took.push(text);
      return ok(`Queued message fq-${m.took.length} for thread ${m.session}.\n`);
    },
  };
  // The thread's own record, as Codex writes it: one open in the TUI takes `codex queue`.
  const day = codexRolloutDayFolders(m.session)[0]!;
  await Bun.write(join(root, name, ".codex", "sessions", day, `rollout-2026-12-22T09-00-00-${m.session}.jsonl`), `${JSON.stringify({ timestamp: new Date().toISOString(), type: "session_meta", payload: { id: m.session, cwd: folder, originator: "codex_cli_rs", cli_version: "0.178.0", source: "cli" } })}\n`);
  m.server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones: false,
    tailscale: () => ({ status: 1, stdout: "", stderr: "tailscale: not here" }),
    agentEnvironment: environment,
    codexWake: { extraClis: [], now: () => Date.now() + m.clock.ahead },
  });
  undo.push(() => m.server.stop());
  m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
  m.thread = (await says(m, { subject: "Upload retries", body: "Which queue first?", agent_session: m.session, agent_host: "codex" })).thread_id as string;
  return m;
}

test("a message to an agent on the other computer that fails first, and a later one: both, in order, once, both ways", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-earlier-linked-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const studio = await machine(root, "studio");
  const laptop = await machine(root, "laptop");
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    await waitFor(`${here.name} sees ${there.name}`, async () => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id)?.state === "online");
  }

  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    const own = await says(here, { subject: `Retry order on ${here.name}`, body: "A thread of this computer's.", agent_session: `ses_claude_${here.name}`, agent_host: "claude-code" });
    const toFar = async (words: string) => {
      const path = `/api/inbox/m/${there.id}/threads/${there.thread}`;
      const read = await getJson(here, path);
      const asked = (read.thread.messages as Json[]).find((x) => x.author.kind === "agent")!;
      const sent = await post(here, `/api/inbox/m/${there.id}/messages/${asked.id}/reply`, { idempotency_key: words, words, questions: [], seen_through_seq: read.cursor });
      expect([sent.status, sent.status === 200 ? "" : await sent.text()]).toEqual([200, ""]);
    };
    const tagged = async (words: string) => {
      const sent = await post(here, `/api/inbox/messages/${own.message_id}/reply`, { idempotency_key: words, words, questions: [], tags: [{ host: "codex", session: there.session, machine: there.id }] });
      expect([sent.status, sent.status === 200 ? "" : await sent.text()]).toEqual([200, ""]);
    };
    for (const [way, send] of [["reply", toFar], ["tag", tagged]] as const) {
      const words = (n: string) => `${way} ${n} from ${here.name}`;
      const inOrder = (texts: string[]) => texts.flatMap((text) => ["one", "two", "three", "never", "after"].filter((n) => text.includes(words(n))));

      there.fails = (text) => text.includes(words("one"));
      await send(words("one"));
      await waitFor(`${words("one")} was tried`, () => inOrder(there.tried).includes("one"));
      await send(words("two"));
      await Bun.sleep(400);
      expect(inOrder(there.took)).toEqual([]);
      there.fails = () => false;
      await send(words("three"));
      await waitFor(`all three of ${way}`, () => inOrder(there.took).length === 3);
      expect(inOrder(there.took)).toEqual(["one", "two", "three"]);

      there.fails = (text) => text.includes(words("never"));
      await send(words("never"));
      await waitFor(`${words("never")} was tried`, () => inOrder(there.tried).includes("never"));
      await send(words("after"));
      await Bun.sleep(400);
      expect(inOrder(there.took)).toEqual(["one", "two", "three"]);
      there.clock.ahead += WAKE_HOLD_MS + 1_000;
      // Any look of that computer's wake: a call of its agent starts one.
      await says(there, { subject: `A look on ${there.name} (${way})`, body: "Another thread.", agent_session: there.session, agent_host: "codex" });
      await waitFor(`${words("after")} went`, () => inOrder(there.took).length === 4);
      there.fails = () => false;
      there.clock.ahead += WAKE_HOLD_MS;
      await says(there, { subject: `A second look on ${there.name} (${way})`, body: "Another thread.", agent_session: there.session, agent_host: "codex" });
      await waitFor(`${words("never")} went at last`, () => inOrder(there.took).length === 5);
      expect(inOrder(there.took)).toEqual(["one", "two", "three", "after", "never"]);
      // The next words are written by the real clock.
      there.clock.ahead = 0;
    }
  }
}, 120_000);

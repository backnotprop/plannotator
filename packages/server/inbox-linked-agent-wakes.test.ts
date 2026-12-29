/**
 * A Codex agent that writes in a thread on another linked computer: two real Inboxes, a stand-in `codex` on each. What
 * regresses: a reply that nothing queued reading "Queued", or one that its computer does queue no longer going there.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
realProcessTimeout();

type Json = Record<string, any>;
type Codex = "queues" | "too old" | "slow" | "slow and too old" | "none";
interface Machine {
  server: InboxServer;
  restart: () => Promise<void>;
  id: string;
  folder: string;
  codex: (state: Codex) => void;
  queued: (words: string) => number;
}
const THREAD = "019a7c00-0000-7000-8000-0000000000e1";
const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string) => (await (await fetch(`${at(m)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as Json;
const post = (m: Machine, path: string, body: object) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${m.server.token}` }, body: JSON.stringify(body) });

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

/** The thread on one computer, the Codex on the other; `offers`: which of the two the link was made from. */
async function linked(offers: "agent" | "thread", ran: { source: string; originator: string } = { source: "cli", originator: "codex_cli_rs" }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-linked-agent-wakes-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  let clock = 0;
  const made: Machine[] = [];
  for (const name of ["thread", "agent"] as const) {
    const home = join(root, name, "home");
    const folder = join(root, name, "harbor");
    const bin = join(root, name, "bin");
    const day = join(home, ".codex", "sessions", "2026", "12", "26");
    for (const dir of [folder, bin, day]) mkdirSync(dir, { recursive: true });
    if (name === "agent") writeFileSync(join(day, `rollout-2026-12-26T10-00-00-${THREAD}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id: THREAD, ...ran, cwd: folder } })}\n`);
    const log = join(root, name, "queue.log");
    const cli = join(bin, "codex");
    const start = () => startInboxServer({
      dataDir: join(root, name, "data"), binaryPath: null, phones: false, windowGraceMs: 200,
      codexWake: { extraClis: [], now: () => Date.now() + clock },
      tailscale: (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" }),
      agentEnvironment: createAgentEnvironmentFor({ homeDir: home, env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, CODEX_HOME: join(home, ".codex"), PLANNOTATOR_TEST_SANDBOX: "1" } }),
    });
    const server = await start();
    undo.push(() => m.server.stop());
    const m: Machine = {
      restart: async () => {
        await m.server.stop();
        m.server = await start();
      },
      server, folder, id: (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/health`)).json() as Json).inbox_id,
      codex: (state) => {
        rmSync(cli, { force: true });
        if (state !== "none") {
          writeFileSync(cli, `#!/bin/sh\ncase "$1" in\n  --version) ${state.startsWith("slow") ? "sleep 6; " : ""}echo "codex-cli ${state === "queues" || state === "slow" ? "0.178.0" : "0.140.0"}" ;;\n  queue) printf '%s\\036' "$*" >> "${log}"; echo "Queued message fq-$$ for thread ${THREAD}." ;;\n  *) exit 1 ;;\nesac\n`);
          chmodSync(cli, 0o755);
        }
        clock += 10 * 60_000;
      },
      queued: (words) => (existsSync(log) ? readFileSync(log, "utf8").split("\x1e").filter((one) => one.includes(words)).length : 0),
    };
    made.push(m);
  }
  const [home, away] = made as [Machine, Machine];
  const [offering, taking] = offers === "agent" ? [away, home] : [home, away];
  const offered = (await (await post(offering, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(taking, "/api/inbox/machines/link", { link: offered.link, address: at(offering), back: at(taking) })).status).toBe(201);
  for (const [a, b] of [[home, away], [away, home]] as const)
    await waitFor("the other computer is online", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === b.id)?.state === "online");
  const project = home.server.store.ensureProject({ name: "harbor", root: home.folder });
  const thread = home.server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses-desk", name: "Claude Code" }, subject: "Desk", body: "Who can check this?", wakes: true }).message.thread_id;
  const client = new Client({ name: "codex-mcp-client", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${at(away)}/mcp`)));
  undo.push(() => client.close());

  /** The Codex writes in the thread; `trigger`: `exec` for a `codex exec` run. */
  const writes = async (body: string, trigger = "user"): Promise<{ id: string; text: string }> => {
    const said = (await client.callTool({
      name: "send_message",
      arguments: { body, reply_to: thread, agent_session: THREAD, agent_host: "codex", project_path: away.folder },
      _meta: { threadId: THREAD, "x-codex-turn-metadata": { thread_id: THREAD, turn_started_at_unix_ms: Date.now(), turn_trigger: trigger, codex_version: "0.178.0" } },
    })) as { content: { text: string }[]; structuredContent?: Json; isError?: boolean };
    expect(said.isError, said.content[0]?.text).toBeFalsy();
    return { id: said.structuredContent!.message_id as string, text: said.content.map((part) => part.text).join("\n") };
  };
  const reply = async (to: string, words: string): Promise<string> => {
    const sent = await fetch(`${at(home)}/api/inbox/messages/${to}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: at(home), "Sec-Fetch-Site": "same-origin" },
      body: JSON.stringify({ serverSession: home.server.serverSession, idempotency_key: words, words, seen_through_seq: (await getJson(home, `/api/inbox/threads/${thread}`)).cursor }),
    });
    expect(sent.status, await sent.clone().text()).toBe(200);
    return ((await sent.json()) as Json).reply.id as string;
  };
  /** The thread's row on each computer's list. */
  const rows = async () =>
    Promise.all([home, away].map(async (m) => ((await getJson(m, "/api/inbox/threads?machines=1")).sections as Json[]).flatMap((s) => s.threads as Json[]).find((row) => row.thread_id === thread)?.delivery as Json | undefined));
  const bothSay = (id: string, state: string) => waitFor(`both rows say ${state}`, async () => (await rows()).every((d) => d?.message_id === id && d.state === state), 20_000);
  /** What the open thread's line reads its words from. */
  const savedInThread = async (id: string) => {
    const { asker } = await getJson(home, `/api/inbox/threads/${thread}/sessions?asker=${THREAD}`);
    const wakes = home.server.store.message(home.server.store.message(id)!.reply_to!)!.wakes === true || asker.connection != null;
    return !wakes || asker.connection?.uncertain?.includes(id) === true;
  };
  /** Another agent, new to the thread, reads it on its own computer. */
  const readByAnother = async () => {
    const other = new Client({ name: "cursor", version: "1.0.0" });
    await other.connect(new StreamableHTTPClientTransport(new URL(`${at(home)}/mcp`)));
    undo.push(() => other.close());
    const said = (await other.callTool({ name: "read_thread", arguments: { thread_id: thread, agent_session: "ses-new" } })) as { content: { text: string }[]; isError?: boolean };
    expect(said.isError, said.content[0]?.text).toBeFalsy();
    return said.content.map((part) => part.text).join("\n");
  };
  const takeBack = (id: string) =>
    fetch(`${at(home)}/api/inbox/messages/${id}/take-back`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(home), "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: home.server.serverSession }) });
  const saidToWake = (id: string) => home.server.store.message(id)!.wakes === true;
  return { away, takeBack, readByAnother, saidToWake, restartHome: home.restart, writes, reply, bothSay, savedInThread };
}

for (const offers of ["agent", "thread"] as const) {
  test(`linked from the ${offers}'s computer: a reply to a Codex its computer cannot wake is saved, and once it can, the next one is queued there`, async () => {
    const w = await linked(offers);
    w.away.codex("none");
    const first = await w.writes("Shall I start?");
    const saved = await w.reply(first.id, "Yes, start.");
    await w.bothSay(saved, "saved");
    expect(await w.savedInThread(saved)).toBe(true);
    expect(w.away.queued("Yes, start.")).toBe(0);

    // Installed after it wrote: the next reply to the same message goes in, and says so.
    w.away.codex("queues");
    const queued = await w.reply(first.id, "And the tests too.");
    await waitFor("queued on its computer", () => w.away.queued("And the tests too.") === 1);
    await w.bothSay(queued, "queued");
    expect(await w.savedInThread(queued)).toBe(false);
  }, 90_000);
}

test("a Codex that queued when it wrote and no longer does: too old, or gone, the reply is saved", async () => {
  const w = await linked("agent");
  w.away.codex("queues");
  const asked = await w.writes("Shall I start?");
  const first = await w.reply(asked.id, "Yes, start.");
  await waitFor("queued on its computer", () => w.away.queued("Yes, start.") === 1);
  await w.bothSay(first, "queued");
  for (const [state, words] of [["too old", "Then the docs."], ["none", "Then the notes."]] as const) {
    w.away.codex(state);
    const id = await w.reply(asked.id, words);
    await w.bothSay(id, "saved");
    expect(await w.savedInThread(id)).toBe(true);
    expect(w.away.queued(words)).toBe(0);
  }
}, 90_000);

test("a `codex exec` run: a reply to it is saved, though the Codex there queues", async () => {
  const w = await linked("agent", { source: "exec", originator: "codex_exec" });
  w.away.codex("queues");
  const asked = await w.writes("The run is done.", "exec");
  const id = await w.reply(asked.id, "Good, thanks.");
  await w.bothSay(id, "saved");
  expect(await w.savedInThread(id)).toBe(true);
}, 90_000);

test("an Inbox that starts again with such a reply waiting still lists its thread, and as saved", async () => {
  const w = await linked("agent");
  w.away.codex("none");
  const id = await w.reply((await w.writes("Shall I start?")).id, "Yes, start.");
  await w.bothSay(id, "saved");
  await w.restartHome();
  await w.bothSay(id, "saved");
}, 90_000);

test("a send never waits for a slow `codex --version`: it goes as an older computer's, and the next one has the answer", async () => {
  const w = await linked("agent");
  w.away.codex("slow and too old");
  const started = Date.now();
  const first = await w.writes("Shall I start?");
  expect(Date.now() - started).toBeLessThan(3_000);
  expect(w.saidToWake(first.id)).toBe(true);
  await Bun.sleep(7_000);
  expect(w.saidToWake((await w.writes("Or wait?")).id)).toBe(false);
}, 90_000);

test("another agent's read of a reply its computer cannot hand over yet does not make it delivered: that Codex still gets it", async () => {
  const w = await linked("agent");
  w.away.codex("none");
  const asked = await w.writes("Shall I start?");
  const id = await w.reply(asked.id, "Yes, start.");
  await w.bothSay(id, "saved");
  expect(await w.readByAnother()).toContain("Yes, start.");
  await Bun.sleep(1_500);
  await w.bothSay(id, "saved");
  w.away.codex("queues");
  await w.reply(asked.id, "And the tests too.");
  await waitFor("both queued on its computer", () => w.away.queued("Yes, start.") === 1 && w.away.queued("And the tests too.") === 1);
}, 90_000);

test("five replies at once while `codex --version` is slow: the first is taken back at once and never sent, the others are", async () => {
  const w = await linked("agent");
  w.away.codex("queues");
  const asked = await w.writes("Shall I start?");
  w.away.codex("slow");
  const ids: string[] = [];
  for (const n of [1, 2, 3, 4, 5]) ids.push(await w.reply(asked.id, `Reply ${n}.`));
  const started = Date.now();
  const back = await w.takeBack(ids[0]!);
  expect(back.status, await back.clone().text()).toBe(200);
  expect(Date.now() - started).toBeLessThan(3_000);
  await waitFor("the others are queued", () => [2, 3, 4, 5].every((n) => w.away.queued(`Reply ${n}.`) === 1), 40_000);
  expect(w.away.queued("Reply 1.")).toBe(0);
}, 90_000);

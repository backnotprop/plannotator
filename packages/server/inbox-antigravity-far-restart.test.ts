/**
 * An agy conversation known here only through a linked computer's thread (it wrote there, or was tagged there and
 * took the wake) is still listed as open after this Inbox restarts, with nothing said by the agent, and a reply on
 * the thread's computer reaches it once. The same as one that wrote in a thread here.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxFarWakes, farWakeCommand } from "./inbox-far-wakes";
import { createFakeAgy } from "../../tests/helpers/fake-agy";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const WROTE = "2cb0b3d5-163d-4a94-a19b-5b564a906739";
const WOKEN = "6640fa39-c263-49df-b314-312ed85b242f";
const LOCAL = "5a0c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";
const TOKEN = "cli-token-41001-0123456789";

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
const getJson = async (server: InboxServer, path: string): Promise<Json> => (await (await fetch(`${at(server)}${path}`)).json()) as Json;
const post = (server: InboxServer, path: string, body: object) =>
  fetch(`${at(server)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });

async function send(server: InboxServer, conversation: string, args: object): Promise<string> {
  const _meta = { "antigravity.google/conversation_id": conversation, "antigravity.google/root_conversation_id": conversation };
  const answer = await post(server, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", _meta, arguments: { body: "Starting.", agent_session: conversation, agent_host: "antigravity", ...args } } });
  const text = await answer.text();
  const id = /"thread_id\\?"\s*:\s*\\?"(msg_[0-9A-Z]+)/.exec(text)?.[1];
  if (!id) throw new Error(`send_message: ${text.slice(0, 400)}`);
  return id;
}

test("known only from a linked computer's thread: open again after a restart, and answered there once", async () => {
  const fake = createFakeAgy();
  undo.push(() => fake.remove());
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", fake.root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const folder = join(fake.root, "harbor");
  mkdirSync(folder, { recursive: true });
  const homes = { laptop: fake.home, studio: join(fake.root, "studio-home") };
  mkdirSync(homes.studio, { recursive: true });
  const open = async (name: "laptop" | "studio") =>
    startInboxServer({
      dataDir: join(fake.root, name),
      binaryPath: null,
      phones: false,
      windowGraceMs: 200,
      tailscale,
      antigravityWake: { appClients: [] },
      agentEnvironment: createAgentEnvironmentFor({ platform: process.platform, homeDir: homes[name], env: { PATH: "/usr/bin:/bin", HOME: homes[name] } }),
    });

  let laptop = await open("laptop");
  undo.push(() => laptop.stop());
  const studio = await open("studio");
  undo.push(() => studio.stop());
  const laptopId = (await getJson(laptop, "/api/inbox/health")).inbox_id as string;
  const studioId = (await getJson(studio, "/api/inbox/health")).inbox_id as string;
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  const linked = async (here: InboxServer, there: string) =>
    waitFor("the linked computer's list is read", async () => {
      const view = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((one) => one.id === there);
      return view?.state === "online" && (view.marks as string[]).includes("tag-across");
    });
  await linked(laptop, studioId);
  await linked(studio, laptopId);

  // The thread is Studio's, started by a session there; the laptop's agy writes in it. LOCAL writes in a thread here.
  const thread = await send(studio, "7c2e3f40-5162-4c7d-8e8f-9a0b1c2d3e4f", { project_path: folder, subject: "Harbor berths" });
  await waitFor("the laptop lists Studio's thread", async () => JSON.stringify(await getJson(laptop, "/api/inbox/threads?machines=1")).includes(thread));
  await send(laptop, WROTE, { project_path: folder, reply_to: thread });
  await send(laptop, LOCAL, { project_path: folder, subject: "Piers" });
  await laptop.stop();

  // WOKEN took a tag from Studio before the restart; nothing else about it is on this disk.
  const wakes = createInboxFarWakes({ dataDir: join(fake.root, "laptop") });
  const reply_id = "msg_01J00000000000000000000009";
  const command = farWakeCommand({ type: "reply", id: reply_id, thread_id: thread, reply_to: thread, subject: "Harbor berths", body: "Look at this.", tagged: true }, { reply_id, thread_id: thread }, "http://127.0.0.1/");
  expect(wakes.receive(studioId, { reply_id, thread_id: thread, session: WOKEN, host: "antigravity", command }, () => "http://127.0.0.1/").kept).toBe(true);
  wakes.delivered(WOKEN, reply_id);

  // Three agys, each with one of them on its screen.
  for (const [i, id] of [WROTE, WOKEN, LOCAL].entries()) {
    const agy = fake.startCli([id]);
    undo.push(() => agy.kill("SIGKILL"));
    await new Promise((resolve) => agy.once("spawn", resolve));
    const port = 41001 + i;
    fake.server(`localhost:${port}`, { up: true, token: TOKEN, product: "cli", conversations: [WROTE, WOKEN, LOCAL] });
    fake.cliServer(port, TOKEN, agy.pid!);
  }
  laptop = await open("laptop");
  // As the Agents list shows them, on either computer.
  const live = async (session: string) => {
    const lists = (await getJson(laptop, "/api/inbox/threads?machines=1")).agents as { machine: string; agents: Json[] }[];
    return lists.find((one) => one.machine === laptopId)!.agents.some((agent) => agent.session === session && agent.live === true);
  };
  await waitFor("the one that wrote here is open", () => live(LOCAL));
  await waitFor("the one that wrote there is open", () => live(WROTE));
  await waitFor("the one woken from there is open", () => live(WOKEN));

  await linked(studio, laptopId);
  const read = await getJson(studio, `/api/inbox/threads/${thread}`);
  const its = (read.thread.messages as Json[]).find((one) => one.author?.session === WROTE)!;
  const said = await post(studio, `/api/inbox/messages/${its.id}/reply`, { words: "Ship it.", idempotency_key: "reply-1", seen_through_seq: read.cursor });
  if (!said.ok) throw new Error(await said.text());
  await waitFor("the reply reaches the agy that has it open", async () => fake.sends().length > 0);
  await Bun.sleep(500);
  expect(fake.sends().map((call) => [call.address, call.args[1]])).toEqual([["localhost:41001", WROTE]]);
});

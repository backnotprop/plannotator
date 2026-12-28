/**
 * A tag for an agent the Inbox started that can't go in at once, and Add and Hand off to one, from a thread of its own
 * computer and from one of a linked computer: two real Inboxes linked on loopback, the fake Vibe
 * (tests/helpers/fake-vibe-launch.ts). What regresses if this fails: words that go in twice, never or to the agent that
 * gave the thread away, or a line that promises a turn that won't come.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { INBOX_ADDED_INSTRUCTION, INBOX_HANDOFF_INSTRUCTION, inboxHandedAwayLine } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { fakeProgramPath, removeOnceFree } from "../../tests/helpers/fake-program";
import { installFakeVibeLaunch, type FakeVibeLaunch } from "../../tests/helpers/fake-vibe-launch";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { tagDeliveryLine } from "../inbox/tags";
import { startInboxServer, type InboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const servers: InboxServer[] = [];
const was = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, path: process.env.PLANNOTATOR_TEST_LAUNCH_PATH };
let root = "";
let vibe: FakeVibeLaunch;
let a: InboxServer;
let b: InboxServer;
let B = "";

const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const getJson = async (server: InboxServer, path: string) => (await (await fetch(url(server, path))).json()) as Json;
const post = (server: InboxServer, path: string, body: Json) =>
  fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(server, "") }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
const call = async (server: InboxServer, args: Json) => {
  const client = new Client({ name: "tag-busy-gone", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url(server, "/mcp"))));
  const said = (await client.callTool({ name: "send_message", arguments: args })) as Json;
  await client.close();
  return said.structuredContent.message_id as string;
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-tag-busy-gone-")));
  vibe = installFakeVibeLaunch(join(root, "fake"));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.PLANNOTATOR_TEST_LAUNCH_PATH = fakeProgramPath(vibe.bin);
  for (const name of ["project", "linked", "own"]) mkdirSync(join(root, name), { recursive: true });
  const start = async (name: string) => {
    const dataDir = join(root, name);
    mkdirSync(dataDir, { recursive: true });
    await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale, setAsideDelayMs: 300 });
    servers.push(server);
    return server;
  };
  a = await start("a");
  b = await start("b");
  const offered = (await (await fetch(url(b, "/api/inbox/machines/offer"), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
  expect((await fetch(url(a, "/api/inbox/machines/link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: url(b, ""), back: url(a, "") }) })).status).toBe(201);
  B = offered.machine.id;
  await waitFor("A sees B online", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state === "online");
});
afterAll(async () => {
  for (const server of servers) server.stop();
  for (const start of vibe.starts()) if (vibe.alive(start.pid)) {
    try {
      process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agent)
    } catch {} // It ended by itself in between.
  }
  for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", was.sandbox], ["PLANNOTATOR_TEST_LAUNCH_PATH", was.path]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await removeOnceFree(root);
});

/** A Vibe started on B that called B's Inbox once, at rest. */
async function agentOnB(name: string) {
  const project = b.store.ensureProject({ name: "project", root: join(root, "project") });
  const sent = (await (await post(b, "/api/inbox/messages", { to: { launch: { agent: "mistral-vibe", project_id: project.id } }, body: `First job, ${name}.`, thread_name: name, idempotency_key: `start-${name}` })).json()) as Json;
  const first = async () => (await getJson(b, `/api/inbox/threads/${sent.thread_id}`)).thread.messages[0] as InboxMessage;
  await waitFor(`${name}: started`, async () => !!(await first()).delivery, 20_000);
  const { to, launch } = await first();
  const agent = { host: to!.host, session: to!.session, launch: launch!.id, ref: launch!.session_ref!, thread: sent.thread_id as string };
  await call(b, { project_path: join(root, "project"), reply_to: agent.thread, body: "Done.", agent_session: agent.session, agent_host: agent.host });
  return agent;
}
type Agent = Awaited<ReturnType<typeof agentOnB>>;
const PLACES = ["own", "linked"] as const;
type Place = (typeof PLACES)[number];
const at = (place: Place) => (place === "own" ? b : a);
const askIn = (place: Place, subject: string, by: { session: string; host: string } = { session: `ses-owner-${place}`, host: "opencode" }) => call(at(place), { project_path: join(root, place), subject, body: "Which colours?", agent_session: by.session, agent_host: by.host });
const offered = (place: Place, thread: string, agent: Agent) =>
  waitFor(`${place}: offered`, async () => ((await getJson(at(place), `/api/inbox/threads/${thread}/taggable`)).sessions as Json[]).filter((row) => row.session === agent.session && row.kind === "live" && row.project?.name === "project").length === 1, 20_000);
const tagIn = async (place: Place, thread: string, agent: Agent, words: string, mode?: "add" | "handoff") =>
  expect((await post(at(place), `/api/inbox/messages/${thread}/reply`, { idempotency_key: `${thread}-${words}`, words, questions: [], seen_through_seq: (await getJson(at(place), `/api/inbox/threads/${thread}`)).cursor, tags: [{ host: agent.host, session: agent.session, label: "Vibe", ...(mode ? { mode } : {}), ...(place === "linked" ? { machine: B } : {}) }] })).status).toBe(200);
/** A plain reply to the thread's newest message, or to `to`. */
const replyIn = async (place: Place, thread: string, words: string, to?: string) => {
  const read = await getJson(at(place), `/api/inbox/threads/${thread}`);
  expect((await post(at(place), `/api/inbox/messages/${to ?? read.thread.messages.at(-1).id}/reply`, { idempotency_key: `${thread}-${words}`, words, questions: [], seen_through_seq: read.cursor })).status).toBe(200);
};
const ownerIn = async (place: Place, thread: string) => (await getJson(at(place), `/api/inbox/threads/${thread}/taggable`)).owner?.session;
/** The turns `agent` got that hold `words`. */
const turnsOf = (agent: Agent, words: string) =>
  vibe.rpc("session/prompt").filter((call) => call.params.sessionId === agent.ref).map((call) => ((call.params.prompt ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("")).filter((text) => text.includes(words));
/** The line under the tag, as the window writes it. */
const lineOf = async (place: Place, thread: string, agent: Agent) => {
  const reply = ((await getJson(at(place), `/api/inbox/threads/${thread}`)).thread.messages as InboxMessage[]).findLast((m) => m.author.kind === "person")!;
  const { recipients } = await getJson(at(place), `/api/inbox/threads/${thread}/sessions?recipients=${agent.session}`);
  return tagDeliveryLine(reply.tags!.find((tag) => tag.session === agent.session)!, "Vibe", recipients?.[agent.session], () => "now", reply.id).text;
};
const saysSoon = async (place: Place, thread: string, agent: Agent, line: string) => {
  let last = "";
  await waitFor(`${place}: "${line}"`, async () => (last = await lineOf(place, thread, agent)).startsWith(line), 20_000).catch((error) => {
    throw new Error(`${error.message}; it says "${last}"`);
  });
};
const runsOf = (words: string) => vibe.promptTexts().filter((text) => text.includes(words)).length;
const NOT_BACK = "Queued for Vibe; it gets this when its session is back.";
const ENDED = "Vibe was not woken. That session has ended; it gets this only if it's resumed.";

/** Stopped, and refused at each restart, with a tag of each computer waiting. */
async function refusedWithTags(name: string) {
  const agent = await agentOnB(name);
  const threads = { own: await askIn("own", `${name} own`), linked: await askIn("linked", `${name} linked`) };
  for (const place of PLACES) await offered(place, threads[place], agent);
  expect((await post(b, `/api/inbox/launch/${agent.launch}/stop`, { idempotency_key: `${name}-stop` })).status).toBe(200);
  vibe.set({ heldElsewhere: true });
  const words = (place: Place) => `${name}: come back, ${place}.`;
  for (const place of PLACES) await tagIn(place, threads[place], agent, words(place));
  for (const place of PLACES) await saysSoon(place, threads[place], agent, NOT_BACK);
  return { agent, threads, words };
}

test("its turn is running: the tag goes in after it, once", async () => {
  const agent = await agentOnB("Busy");
  for (const place of PLACES) {
    const thread = await askIn(place, `Busy ${place}`);
    await offered(place, thread, agent);
    vibe.set({ turnMs: 6_000 });
    const long = `Long job, ${place}.`;
    const words = `Use these after it, ${place}.`;
    await post(b, `/api/inbox/messages/${agent.thread}/reply`, { idempotency_key: long, words: long, questions: [], seen_through_seq: (await getJson(b, `/api/inbox/threads/${agent.thread}`)).cursor });
    await waitFor(`${place}: the long turn runs`, () => runsOf(long) === 1, 20_000);
    await tagIn(place, thread, agent, words);
    await Bun.sleep(3_000);
    expect([place, runsOf(words)]).toEqual([place, 0]);
    vibe.set({});
    await saysSoon(place, thread, agent, "Delivered to Vibe");
    await Bun.sleep(1_500);
    expect([place, runsOf(words)]).toEqual([place, 1]);
  }
}, 180_000);

test("stopped: a tag starts it again and goes in once", async () => {
  const agent = await agentOnB("Stopped");
  for (const place of PLACES) {
    const thread = await askIn(place, `Stopped ${place}`);
    await offered(place, thread, agent);
    expect((await post(b, `/api/inbox/launch/${agent.launch}/stop`, { idempotency_key: `stopped-${place}` })).status).toBe(200);
    const words = `Start again for these, ${place}.`;
    await tagIn(place, thread, agent, words);
    // A second restart waits out the minute the first one had.
    await waitFor(`${place}: its turn`, () => runsOf(words) > 0, 90_000);
    await saysSoon(place, thread, agent, "Delivered to Vibe");
    await Bun.sleep(1_500);
    expect([place, runsOf(words)]).toEqual([place, 1]);
  }
}, 240_000);

test("added: it works in the thread beside its owner, and a later reply to the owner alone does not wake it", async () => {
  const agent = await agentOnB("Added");
  for (const place of PLACES) {
    const thread = await askIn(place, `Added ${place}`);
    await offered(place, thread, agent);
    const words = `Help with these, ${place}.`;
    await tagIn(place, thread, agent, words, "add");
    await waitFor(`${place}: its turn`, () => turnsOf(agent, words).length > 0, 20_000);
    expect(turnsOf(agent, words)[0]).toContain(INBOX_ADDED_INSTRUCTION);
    expect(await ownerIn(place, thread)).toBe(`ses-owner-${place}`);
    const later = `Only for the owner, ${place}.`;
    await replyIn(place, thread, later, thread);
    await Bun.sleep(2_000);
    expect([place, turnsOf(agent, words).length, runsOf(later)]).toEqual([place, 1, 0]);
  }
}, 180_000);

test("handed a thread: later replies go to it, stopped or not, and the agent before it is told to stop and gets none", async () => {
  const [giver, taker] = [await agentOnB("Giver"), await agentOnB("Taker")];
  for (const place of PLACES) {
    const thread = await askIn(place, `Handed ${place}`, place === "own" ? giver : undefined);
    await offered(place, thread, taker);
    const words = `This is yours now, ${place}.`;
    await tagIn(place, thread, taker, words, "handoff");
    await waitFor(`${place}: the hand-off's turn`, () => turnsOf(taker, words).length > 0, 20_000);
    expect(turnsOf(taker, words)[0]).toContain(INBOX_HANDOFF_INSTRUCTION);
    expect(await ownerIn(place, thread)).toBe(taker.session);
    const next = `And these too, ${place}.`;
    await replyIn(place, thread, next);
    await waitFor(`${place}: the next reply's turn`, () => turnsOf(taker, next).length > 0, 20_000);
    expect((await post(b, `/api/inbox/launch/${taker.launch}/stop`, { idempotency_key: `taker-${place}` })).status).toBe(200);
    const back = `Go on with it, ${place}.`;
    await replyIn(place, thread, back);
    await waitFor(`${place}: started again for the next one`, () => turnsOf(taker, back).length > 0, 90_000);
    await Bun.sleep(1_500);
    expect([place, ...[words, next, back].map((said) => [turnsOf(taker, said).length, runsOf(said)])]).toEqual([place, [1, 1], [1, 1], [1, 1]]);
  }
  expect(turnsOf(giver, inboxHandedAwayLine("Vibe")).length).toBe(1);
  // Stopped, it is not started again to be told so.
  const other = await askIn("own", "Handed later", giver);
  expect((await post(b, `/api/inbox/launch/${giver.launch}/stop`, { idempotency_key: "giver" })).status).toBe(200);
  const before = turnsOf(giver, "").length;
  await tagIn("own", other, taker, "Yours as well.", "handoff");
  await waitFor("the second hand-off's turn", () => turnsOf(taker, "Yours as well.").length > 0, 20_000);
  await Bun.sleep(3_000);
  expect(turnsOf(giver, "").length).toBe(before);
}, 300_000);

test("Ship's note, a coordinator's words and the assistant's note reach it while it runs and start it once stopped, but the assistant's does not after the person's Stop", async () => {
  for (const place of PLACES) {
    // One agent each: a restart soon after another waits, and would hide a wrong one.
    const agent = await agentOnB(`Notes ${place}`);
    const stop = async (key: string) => expect((await post(b, `/api/inbox/launch/${agent.launch}/stop`, { idempotency_key: key })).status).toBe(200);
    const thread = await askIn(place, `Notes ${place}`);
    await offered(place, thread, agent);
    await tagIn(place, thread, agent, `Yours, ${place}.`, "handoff");
    await waitFor(`${place}: the hand-off's turn`, () => turnsOf(agent, `Yours, ${place}.`).length > 0, 20_000);
    const to = { host: agent.host, session: agent.session, ...(place === "linked" ? { machine: B } : {}) };
    const ship = (body: string) => at(place).store.tellShip(thread, { body, to, ship_note: { ship: "shp_1", kind: "watch" } });
    const note = (kind: "tell" | "assistant", body: string) => at(place).store.tellAsCoordinator(thread, { body, to, coordinator_note: { coordinator: "coo_1", name: "Harbor desk", host: "codex", kind } });
    const arrives = (what: string, ms: number) => waitFor(`${place}: ${what}`, () => turnsOf(agent, `${what}, ${place}.`).length > 0, ms);

    ship(`Checks failed, ${place}.`);
    note("tell", `Take the docs, ${place}.`);
    note("assistant", `They want it short, ${place}.`);
    for (const what of ["Checks failed", "Take the docs", "They want it short"]) await arrives(what, 20_000);

    await stop(`notes-1-${place}`);
    note("assistant", `They are waiting, ${place}.`);
    await Bun.sleep(5_000);
    expect([place, turnsOf(agent, `They are waiting, ${place}.`).length]).toEqual([place, 0]);
    ship(`Checks failed again, ${place}.`);
    await arrives("Checks failed again", 90_000);
    await arrives("They are waiting", 20_000);

    await stop(`notes-2-${place}`);
    note("tell", `Go on with the docs, ${place}.`);
    await arrives("Go on with the docs", 90_000);
    await Bun.sleep(1_500);
    const said = ["Checks failed", "Take the docs", "They want it short", "They are waiting", "Checks failed again", "Go on with the docs"];
    expect([place, ...said.map((what) => turnsOf(agent, `${what}, ${place}.`).length)]).toEqual([place, 1, 1, 1, 1, 1, 1]);
  }
}, 480_000);

test("its restart is refused: the line says it waits for the session, and Try again brings the tags in, each once", async () => {
  const { agent, threads, words } = await refusedWithTags("Refused");
  expect(PLACES.map((place) => runsOf(words(place)))).toEqual([0, 0]);
  vibe.set({});
  expect((await post(b, `/api/inbox/launch/${agent.launch}/retry`, {})).status).toBe(200);
  for (const place of PLACES) await saysSoon(place, threads[place], agent, "Delivered to Vibe");
  await Bun.sleep(1_500);
  expect(PLACES.map((place) => runsOf(words(place)))).toEqual([1, 1]);
}, 180_000);

test("deleted: a tag that waits says it waits for the session, a new one that the session has ended, and none goes in", async () => {
  const { agent, threads, words } = await refusedWithTags("Deleted");
  expect((await post(b, `/api/inbox/launch/${agent.launch}/delete`, { idempotency_key: "deleted-delete" })).status).toBe(200);
  vibe.set({});
  await Bun.sleep(6_000);
  for (const place of PLACES) {
    await saysSoon(place, threads[place], agent, NOT_BACK);
    const later = await askIn(place, `Later ${place}`);
    await tagIn(place, later, agent, `Are you there, ${place}?`);
    await saysSoon(place, later, agent, ENDED);
  }
  await Bun.sleep(1_500);
  expect(PLACES.flatMap((place) => [runsOf(words(place)), runsOf(`Are you there, ${place}?`)])).toEqual([0, 0, 0, 0]);
}, 180_000);

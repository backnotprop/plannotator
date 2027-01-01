/**
 * New message to agents the Inbox started that are not connected: two real Inboxes linked on loopback, the fake
 * `agy` and `claude` (tests/helpers), Swarm on. What regresses if this fails: an Antigravity the person started is
 * missing from To or has no name there, not woken by Add an agent or Make this a swarm, a message to it is refused, never goes in, goes in twice or lands in its old
 * thread, a swarm's member gets no join line, or a deleted agent is offered.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { INBOX_BUILTIN_SKILL_ROOT } from "@plannotator/core/inbox-review";
import { composeInboxSkillsBlock, inboxBuiltinSkillContent } from "@plannotator/core/inbox-skills-compose";
import { INBOX_MESSAGE_SKILL_AUDIENCE } from "@plannotator/core/skill-reference-block";
import type { SkillCatalogEntry } from "@plannotator/core/skill-references-render";
import { SWARM_SKILL, swarmJoinLine } from "@plannotator/core/swarm-skill";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { installFakeAgyLaunch } from "../../tests/helpers/fake-agy-launch";
import { installFakeClaude, type FakeClaude } from "../../tests/helpers/fake-claude";
import { fakeProgramPath, removeOnceFree } from "../../tests/helpers/fake-program";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const SWARM_REF = { name: SWARM_SKILL.name, root: INBOX_BUILTIN_SKILL_ROOT, humanOnly: true } as SkillCatalogEntry;
const SWARM_BLOCK = composeInboxSkillsBlock([SWARM_REF], new Map([[SWARM_SKILL.name, inboxBuiltinSkillContent(SWARM_REF, false)!]]), INBOX_MESSAGE_SKILL_AUDIENCE);
const ENV = ["PLANNOTATOR_TEST_SANDBOX", "PLANNOTATOR_TEST_LAUNCH_PATH", "PLANNOTATOR_EXPERIMENTAL", "HOME"] as const;
const was = ENV.map((name) => [name, process.env[name]] as const);
const servers: InboxServer[] = [];
let startServer: (name: string) => Promise<InboxServer>;
let root = "";
let agy: ReturnType<typeof installFakeAgyLaunch>;
let claude: FakeClaude;
let a: InboxServer;
let b: InboxServer;
let A = "";
let B = "";

const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const getJson = async (server: InboxServer, path: string) => (await (await fetch(url(server, path))).json()) as Json;
const post = (server: InboxServer, path: string, body: Json) =>
  fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(server, "") }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
const say = async (server: InboxServer, args: Json) => {
  const client = new Client({ name: "started-agents", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url(server, "/mcp"))));
  await client.callTool({ name: "send_message", arguments: args });
  await client.close();
};
const thread = async (server: InboxServer, id: string) => (await getJson(server, `/api/inbox/threads/${id}`)).thread as Json;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-started-to-")));
  agy = installFakeAgyLaunch(join(root, "agy"), { title: null });
  claude = installFakeClaude({ bin: join(root, "claude-bin"), state: join(root, "claude-state"), config: { workMs: 200 } });
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.PLANNOTATOR_TEST_LAUNCH_PATH = fakeProgramPath(agy.bin, join(root, "claude-bin"));
  process.env.PLANNOTATOR_EXPERIMENTAL = "swarm";
  process.env.HOME = join(root, "home");
  for (const name of ["home", "harbor", "tidepool"]) mkdirSync(join(root, name), { recursive: true });
  const start = async (name: string) => {
    const dataDir = join(root, name);
    mkdirSync(dataDir, { recursive: true });
    await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    // Plannotator's Claude Code plugin on in the sandbox's own agent home (launch needs its mod).
    await Bun.write(join(dataDir, "agents-home", ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } }));
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale, setAsideDelayMs: 300 });
    servers.push(server);
    return server;
  };
  startServer = start;
  a = await start("a");
  b = await start("b");
  const offer = (await (await post(b, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(a, "/api/inbox/machines/link", { link: offer.link, address: url(b, ""), back: url(a, "") })).status).toBe(201);
  B = offer.machine.id;
  A = (await getJson(a, "/api/inbox/sessions")).machine;
  const online = async (server: InboxServer, id: string) => ((await getJson(server, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === id)?.state === "online";
  await waitFor("both see each other online", async () => (await online(a, B)) && (await online(b, A)), 30_000);
});
afterAll(async () => {
  for (const server of servers) server.stop();
  for (const start of agy.starts()) if (agy.alive(start.pid)) {
    try {
      process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agy)
    } catch {} // It ended by itself in between.
  }
  claude.stopAll();
  for (const [name, value] of was) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await removeOnceFree(root);
});

interface Agent { server: InboxServer; host: string; session: string; launch: string; ref: string; thread: string; name: string }

/** An agent started from New message on `server`, in harbor, that answered once (unless told not to) and is at rest. */
async function started(server: InboxServer, name: string, host = "antigravity", answers = true): Promise<Agent> {
  const project = server.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const sent = (await (await post(server, "/api/inbox/messages", { to: { launch: { agent: host, project_id: project.id } }, body: `First job, ${name}.`, thread_name: name, idempotency_key: `start-${name}` })).json()) as Json;
  if (!sent.thread_id) throw new Error(`${name} did not start: ${JSON.stringify(sent)}`);
  const first = async () => (await thread(server, sent.thread_id)).messages[0] as InboxMessage;
  await waitFor(`${name}: started`, async () => !!(await first()).delivery, 30_000);
  const { to, launch } = await first();
  const agent = { server, host, session: to!.session, launch: launch!.id, ref: launch!.session_ref!, thread: sent.thread_id as string, name };
  if (!answers) return agent;
  if (host === "antigravity") await say(server, { project_path: join(root, "harbor"), reply_to: agent.thread, body: "Done.", agent_session: agent.session, agent_host: host });
  else await waitFor(`${name}: answered`, async () => (await thread(server, agent.thread)).messages.length > 1, 30_000);
  return agent;
}
const PLACES = ["own", "linked"] as const;
/** The window's requests: this agent's own computer's, or the other one's through its forward. */
const from = (agent: Agent, place: (typeof PLACES)[number]) =>
  place === "own" ? { server: agent.server, at: "/api/inbox" } : { server: agent.server === b ? a : b, at: `/api/inbox/m/${agent.server === b ? B : A}` };
const inTo = async (agent: Agent, place: (typeof PLACES)[number]) => {
  const { server, at } = from(agent, place);
  const rows = ((await getJson(server, `${at}/sessions`)).projects as Json[]).flatMap((group) => (group.sessions as Json[]).map((s) => ({ ...s, project: group.project.name })));
  return rows.filter((s) => s.session === agent.session);
};
const turnsOf = (agent: Agent, words: string) =>
  agy.rpc("session/prompt").filter((call) => call.params.sessionId === agent.ref).map((call) => ((call.params.prompt ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("")).filter((text) => text.includes(words));

test("an Antigravity the Inbox started is in To by its thread's name, at rest or stopped, and a message wakes it once in the new thread, here and from a linked computer", async () => {
  for (const place of PLACES) for (const state of ["at rest", "stopped"] as const) {
    const agent = await started(b, `Tide tables ${place} ${state}`);
    // It wrote last in another project's thread: it still works where it was started.
    await say(b, { project_path: join(root, "tidepool"), body: "Seen this too.", agent_session: agent.session, agent_host: agent.host });
    if (state === "stopped") expect((await post(b, `/api/inbox/launch/${agent.launch}/stop`, {})).status).toBe(200);
    await waitFor(`${place} ${state}: at rest`, async () => (await inTo(agent, place))[0]?.busy !== true, 20_000);
    expect(await inTo(agent, place)).toMatchObject([{ host: "antigravity", label: agent.name, project: "harbor", busy: false, started: true }]);
    const before = (await thread(b, agent.thread)).messages.length;

    const words = `Chart the harbor, ${place} ${state}.`;
    const { server, at } = from(agent, place);
    const sent = await post(server, `${at}/messages`, { to: { host: agent.host, session: agent.session }, body: words, idempotency_key: words });
    expect([place, state, sent.status]).toEqual([place, state, 200]);
    const { thread_id, project } = (await sent.json()) as Json;
    expect(project.name).toBe("harbor");
    await waitFor(`${place} ${state}: its turn`, () => turnsOf(agent, words).length > 0, 90_000);
    expect(turnsOf(agent, words)[0]).toContain(thread_id);
    await say(b, { project_path: join(root, "harbor"), reply_to: thread_id, body: "Charted.", agent_session: agent.session, agent_host: agent.host });
    await waitFor(`${place} ${state}: told as delivered`, async () => !!(await thread(b, thread_id)).messages[0].delivery, 20_000);
    await Bun.sleep(1_500);
    expect(turnsOf(agent, words).length).toBe(1);
    expect((await thread(b, thread_id)).messages.map((m: Json) => m.body)).toEqual([words, "Charted."]);
    expect((await thread(b, agent.thread)).messages.length).toBe(before);
  }
}, 400_000);

test("several with Swarm on: each is woken once in the one thread with the join line, stopped or on a linked computer too", async () => {
  const [lead, near, far] = [await started(b, "Swarm lead"), await started(b, "Swarm near"), await started(a, "Swarm far")];
  expect((await post(b, `/api/inbox/launch/${near.launch}/stop`, {})).status).toBe(200);
  const words = "Split the harbor between you.";
  const sent = await post(b, "/api/inbox/messages", {
    to: { host: lead.host, session: lead.session },
    tags: [{ host: near.host, session: near.session }, { host: far.host, session: far.session, machine: A }],
    body: `${words}\n\n${SWARM_BLOCK}`,
    idempotency_key: "swarm-1",
  });
  expect([sent.status, sent.status === 200 ? null : await sent.text()]).toEqual([200, null]);
  const { thread_id } = (await sent.json()) as Json;
  for (const agent of [lead, near, far]) {
    await waitFor(`${agent.name}: its turn`, () => turnsOf(agent, words).length > 0, 90_000);
    expect(turnsOf(agent, words)[0]).toContain(swarmJoinLine(thread_id));
    const joined = await fetch(url(agent.server, "/api/inbox/swarm"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "join", thread: thread_id, as: agent.name, by: { host: agent.host, session: agent.session } }) });
    expect([agent.name, joined.status, joined.status === 200 ? null : await joined.text()]).toEqual([agent.name, 200, null]);
  }
  await Bun.sleep(1_500);
  expect([lead, near, far].map((agent) => turnsOf(agent, words).length)).toEqual([1, 1, 1]);
  const { swarm } = await getJson(b, `/api/inbox/threads/${thread_id}/swarm`);
  expect((swarm.members as Json[]).map((m) => [m.session, m.joined]).sort()).toEqual([lead, near, far].map((agent) => [agent.session, true]).sort());
}, 300_000);

test("Add an agent and Make this a swarm wake the ones the Inbox started, stopped or on a linked computer too, each once", async () => {
  const asked = (agent: Agent, id: string) => turnsOf(agent, swarmJoinLine(id)).length;
  const send = async (body: Json) => {
    const res = await post(b, "/api/inbox/messages", body);
    expect([res.status, res.status === 200 ? null : await res.text()]).toEqual([200, null]);
    return ((await res.json()) as Json).thread_id as string;
  };
  const [lead, near, far] = [await started(b, "Team lead"), await started(b, "Team near"), await started(a, "Team far")];
  expect((await post(b, `/api/inbox/launch/${near.launch}/stop`, {})).status).toBe(200);
  const team = await send({ to: { host: lead.host, session: lead.session }, body: `Sound the channel.\n\n${SWARM_BLOCK}`, idempotency_key: "team" });
  // Pressed in the other computer's window, then in this one's.
  for (const [server, at, item] of [[a, `/api/inbox/m/${B}`, { session: near.session }], [b, "/api/inbox", { session: far.session, machine: A }]] as const) {
    const added = await post(server, `${at}/threads/${team}/swarm/add`, { ...item, host: "antigravity", idempotency_key: `add-${item.session}` });
    expect([added.status, added.status === 200 ? null : await added.text()]).toEqual([200, null]);
  }
  for (const agent of [lead, near, far]) await waitFor(`${agent.name}: asked to join`, () => asked(agent, team) > 0, 90_000);

  const [one, two] = [await started(b, "Pair one"), await started(b, "Pair two")];
  const pair = await send({ to: { host: one.host, session: one.session }, tags: [{ host: two.host, session: two.session }], body: "Mark the shoals.", idempotency_key: "pair" });
  for (const agent of [one, two]) {
    await waitFor(`${agent.name}: its turn`, () => turnsOf(agent, "Mark the shoals.").length > 0, 90_000);
    await say(b, { project_path: join(root, "harbor"), reply_to: pair, body: "Marked.", agent_session: agent.session, agent_host: agent.host });
  }
  expect((await post(b, `/api/inbox/launch/${two.launch}/stop`, {})).status).toBe(200);
  const made = await post(b, `/api/inbox/threads/${pair}/swarm/start`, { idempotency_key: "made" });
  expect([made.status, made.status === 200 ? null : await made.text()]).toEqual([200, null]);
  for (const agent of [one, two]) await waitFor(`${agent.name}: asked to join`, () => asked(agent, pair) > 0, 90_000);
  await Bun.sleep(1_500);
  expect([...[lead, near, far].map((agent) => asked(agent, team)), ...[one, two].map((agent) => asked(agent, pair))]).toEqual([1, 1, 1, 1, 1]);
}, 400_000);

test("a Claude Code the Inbox started that stopped polling is offered and started again by the message; the @ list stays as it was; a deleted one is neither", async () => {
  const agent = await started(b, "Resting Claude", "claude-code");
  expect((await post(b, `/api/inbox/launch/${agent.launch}/stop`, {})).status).toBe(200);
  await waitFor("no longer connected", async () => (await inTo(agent, "own"))[0]?.started === true, 60_000);
  for (const place of PLACES) expect(await inTo(agent, place)).toMatchObject([{ host: "claude-code", label: agent.name, project: "harbor", busy: false, started: true }]);
  const other = await started(b, "Another one");
  for (const [server, id] of [[b, other.thread], [a, (await started(a, "Over there")).thread]] as const) {
    const rows = (await getJson(server, `/api/inbox/threads/${id}/taggable`)).sessions as Json[];
    expect(rows.filter((row) => row.session === agent.session && row.kind === "live")).toEqual([]);
  }
  const sent = (await (await post(b, "/api/inbox/messages", { to: { host: agent.host, session: agent.session }, body: "Back to work.", idempotency_key: "resting-1" })).json()) as Json;
  await waitFor("it answers in the new thread", async () => ((await thread(b, sent.thread_id)).messages as InboxMessage[]).some((m) => m.author.kind === "agent" && m.author.session === agent.session), 90_000);

  expect((await post(b, `/api/inbox/launch/${other.launch}/delete`, {})).status).toBe(200);
  expect(await inTo(other, "own")).toEqual([]);
  expect((await post(b, "/api/inbox/messages", { to: { host: other.host, session: other.session }, body: "Still there?", idempotency_key: "deleted-1" })).status).toBe(409);
}, 300_000);

test("an agent the Inbox started that has written nothing yet is in the @ list, and a tag wakes it once, here and from a linked computer", async () => {
  for (const place of PLACES) {
    const other = await started(place === "own" ? b : a, `Asks ${place}`);
    const agent = await started(b, `Silent ${place}`, "antigravity", false);
    const { server } = other;
    const rows = async () => ((await getJson(server, `/api/inbox/threads/${other.thread}/taggable`)).sessions as Json[]).filter((row) => row.session === agent.session);
    await waitFor(`${place}: listed`, async () => (await rows()).length > 0, 60_000);
    expect(await rows()).toMatchObject([{ kind: "live", host: "antigravity", label: agent.name, started: true, taggable: true, ...(place === "own" ? {} : { machine: B }) }]);
    const words = `Look at this too, ${place}.`;
    const last = (await thread(server, other.thread)).messages.at(-1) as InboxMessage;
    const sent = await post(server, `/api/inbox/messages/${last.id}/reply`, { words, tags: [{ host: agent.host, session: agent.session, ...(place === "own" ? {} : { machine: B }) }], idempotency_key: words });
    expect([place, sent.status, sent.status === 200 ? null : await sent.text()]).toEqual([place, 200, null]);
    await waitFor(`${place}: its turn`, () => turnsOf(agent, words).length > 0, 90_000);
    await Bun.sleep(1_500);
    expect(turnsOf(agent, words).length).toBe(1);
  }
}, 400_000);

test("a reply that starts two agents starts each once with its files when the Send is repeated, and one refused start sends nothing, here and from a linked computer", async () => {
  for (const place of PLACES) {
    const asker = await started(b, `Starts ${place}`);
    const { server, at } = from(asker, place);
    const project = b.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
    const last = (await thread(b, asker.thread)).messages.at(-1) as InboxMessage;
    const { upload } = (await (await fetch(url(server, `${at}/uploads?name=chart.txt&idempotency_key=${crypto.randomUUID()}&serverSession=${server.serverSession}`), { method: "POST", headers: { Origin: url(server, "") }, body: "Depths in metres." })).json()) as Json;
    const start = (label: string, project_id = project.id) => ({ label, launch: { agent: "antigravity", project_id } });
    const send = (key: string, starts: Json[]) =>
      post(server, `${at}/messages/${last.id}/reply`, { words: `Two more, ${place}.`, uploads: [upload.upload_id], starts, idempotency_key: key, seen_through_seq: Number.MAX_SAFE_INTEGER });
    const made = () => agy.rpc("session/new").length;
    const [messages, sessions] = [(await thread(b, asker.thread)).messages.length, made()];

    const refused = await send(`refused-${place}`, [start("New Antigravity"), start("New Antigravity (gone)", "prj_gone")]);
    expect([place, ((await refused.json()) as Json).code]).toEqual([place, "project_not_found"]);
    await Bun.sleep(1_000);
    expect([(await thread(b, asker.thread)).messages.length, made()]).toEqual([messages, sessions]);

    const both = [start("New Antigravity"), start("New Antigravity 2")];
    const sent = await send(`two-${place}`, both);
    expect([place, sent.status, sent.status === 200 ? null : await sent.text()]).toEqual([place, 200, null]);
    const own = async () => ((await thread(b, asker.thread)).messages as InboxMessage[]).filter((m) => m.started_with);
    await waitFor(`${place}: both started`, async () => (await own()).filter((m) => m.delivery).length === 2, 90_000);
    expect((await send(`two-${place}`, both)).status).toBe(200);
    await Bun.sleep(1_500);
    expect([(await own()).length, made()]).toEqual([2, sessions + 2]);
    for (const message of await own()) {
      const turns = turnsOf({ ...asker, ref: message.launch!.session_ref! }, `Two more, ${place}.`);
      expect(turns.length).toBe(1);
      expect(turns[0]).toContain("Attached: chart.txt");
    }
  }
}, 400_000);

const joins = (session: string, id: string) => turnsOf({ ref: session } as Agent, swarmJoinLine(id));
const startOf = (agent: string, project_id: string, label = "New Antigravity") => ({ label, launch: { agent, project_id } });
const harborOf = (server: InboxServer) => server.store.ensureProject({ name: "harbor", root: join(root, "harbor") }).id;
const startedIn = async (server: InboxServer, id: string) => ((await thread(server, id)).messages as (InboxMessage & { start_run?: Json })[]).filter((m) => m.started_with);

test("a new thread that starts several agents as a swarm starts each once with its files when the Send is repeated, and one refused start writes nothing, here and from a linked computer", async () => {
  for (const place of PLACES) {
    const { server, at } = from({ server: b } as Agent, place);
    const project = harborOf(b);
    const { upload } = (await (await fetch(url(server, `${at}/uploads?name=chart.txt&idempotency_key=${crypto.randomUUID()}&serverSession=${server.serverSession}`), { method: "POST", headers: { Origin: url(server, "") }, body: "Depths in metres." })).json()) as Json;
    const words = `Survey the harbor, ${place}.`;
    const send = (key: string, starts: Json[]) =>
      post(server, `${at}/messages`, { to: { launch: { agent: "antigravity", project_id: project } }, starts, uploads: [upload.upload_id], body: `${words}\n\n${SWARM_BLOCK}`, idempotency_key: key });
    const made = () => agy.rpc("session/new").length;
    const [sessions, threads] = [made(), b.store.threadIds().length];

    expect((await send(`none-${place}`, [startOf("antigravity", project), startOf("antigravity", "prj_gone", "New Antigravity 2")])).ok).toBe(false);
    await Bun.sleep(1_000);
    expect([made(), b.store.threadIds().length]).toEqual([sessions, threads]);

    const starts = [startOf("antigravity", project), startOf("antigravity", project, "New Antigravity 2")];
    const sent = await send(`several-${place}`, starts);
    expect([place, sent.status, sent.status === 200 ? null : await sent.text()]).toEqual([place, 200, null]);
    const { thread_id } = (await sent.json()) as Json;
    await waitFor(`${place}: all started`, async () => ((await thread(b, thread_id)).messages as InboxMessage[]).filter((m) => m.launch && m.delivery).length === 3, 90_000);
    expect(((await (await send(`several-${place}`, starts)).json()) as Json).thread_id).toBe(thread_id);
    await Bun.sleep(1_500);
    expect(made()).toBe(sessions + 3);
    const launched = ((await thread(b, thread_id)).messages as InboxMessage[]).filter((m) => m.launch);
    expect(launched.length).toBe(3);
    for (const message of launched) {
      const turns = joins(message.launch!.session_ref!, thread_id);
      expect([place, turns.length]).toEqual([place, 1]);
      expect(turns[0]).toContain(words);
      expect(turns[0]).toContain("Attached: chart.txt");
    }
  }
}, 400_000);

test("Add an agent starts a new one in the swarm once per press, here and from a linked computer; one that fails later says so under its own message", async () => {
  const lead = await started(b, "Dredge lead");
  const sent = await post(b, "/api/inbox/messages", { to: { host: lead.host, session: lead.session }, body: `Dredge the channel.\n\n${SWARM_BLOCK}`, idempotency_key: "dredge" });
  const { thread_id: id } = (await sent.json()) as Json;
  const made = () => agy.rpc("session/new").length;
  for (const place of PLACES) {
    const { server, at } = from(lead, place);
    const add = (key: string, project = harborOf(b)) => post(server, `${at}/threads/${id}/swarm/add`, { ...startOf("antigravity", project), idempotency_key: key });
    const [sessions, own] = [made(), (await startedIn(b, id)).length];
    expect((await add(`gone-${place}`, "prj_gone")).ok).toBe(false);
    expect((await startedIn(b, id)).length).toBe(own);
    const both = await Promise.all([add(`new-${place}`), add(`new-${place}`)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    await waitFor(`${place}: started`, async () => !!(await startedIn(b, id))[own]?.delivery, 90_000);
    await Bun.sleep(1_500);
    expect([(await startedIn(b, id)).length, made()]).toEqual([own + 1, sessions + 1]);
    const message = (await startedIn(b, id))[own]!;
    expect(message.started_with).toMatchObject({ own: true });
    expect(joins(message.launch!.session_ref!, id).length).toBe(1);
  }
  const own = (await startedIn(b, id)).length;
  agy.set({ title: null, failNew: { code: -32603, message: "The map server would not start." } });
  try {
    expect((await post(b, `/api/inbox/threads/${id}/swarm/add`, { ...startOf("antigravity", harborOf(b)), idempotency_key: "fails" })).status).toBe(200);
    await waitFor("the failed start is told", async () => (await startedIn(b, id))[own]?.start_run?.state === "failed", 60_000);
    const failed = (await startedIn(b, id))[own]!;
    expect(failed.delivery ?? null).toBeNull();
    const row = async (session: string) => ((await thread(b, id)).swarm.members as Json[]).find((m) => m.session === session);
    expect(await row(failed.to!.session)).toMatchObject({ joined: false, not_started: true });
  } finally {
    agy.set({ title: null });
  }
}, 400_000);

test("Remove on a new swarm agent that has not started yet calls its start off: it never gets the words and is not listed again, here and from a linked computer", async () => {
  const lead = await started(b, "Pilot lead");
  for (const place of PLACES) {
    const { server, at } = from(lead, place);
    const words = `Pilot the ferry, ${place}.`;
    agy.set({ title: null, holdNew: true });
    const sent = await post(b, "/api/inbox/messages", { to: { host: lead.host, session: lead.session }, starts: [startOf("antigravity", harborOf(b))], body: `${words}\n\n${SWARM_BLOCK}`, idempotency_key: words });
    const { thread_id: id } = (await sent.json()) as Json;
    const own = (await startedIn(b, id))[0]!;
    const placeholder = `launch:${own.launch!.id}`;
    const remove = () => post(server, `${at}/threads/${id}/remove-agent`, { session: placeholder, idempotency_key: crypto.randomUUID() });
    const removing = remove();
    await waitFor(`${place}: Remove has arrived`, () => !!b.store.message(own.id)!.launch!.ending_at, 30_000).finally(() => agy.set({ title: null }));
    const removed = await removing;
    expect([place, removed.status, await removed.json()]).toMatchObject([place, 200, { called_off: true }]);
    expect((await remove()).status).toBe(200);
    await Bun.sleep(4_000);
    expect(agy.alive(agy.rpc("session/new").at(-1)!.pid)).toBe(false);
    expect((await startedIn(b, id))[0]!.delivery ?? null).toBeNull();
    expect(agy.rpc("session/prompt").filter((call) => JSON.stringify(call.params).includes(words) && call.params.sessionId !== lead.ref)).toEqual([]);
    expect(((await thread(b, id)).swarm.members as Json[]).map((m) => m.session)).toEqual([lead.session]);
  }
}, 200_000);

test("a reply's new agent and Make this a swarm: both agents are asked to join once; with nobody else running the reply and its agent still go, marked as not made a swarm", async () => {
  for (const place of PLACES) {
    const asker = await started(b, `Buoys ${place}`);
    const { server, at } = from(asker, place);
    const reply = async (threadId: string, words: string) => {
      const last = (await thread(b, threadId)).messages.at(-1) as InboxMessage;
      const res = await post(server, `${at}/messages/${last.id}/reply`, { words, starts: [startOf("antigravity", harborOf(b))], swarm: true, idempotency_key: words, seen_through_seq: Number.MAX_SAFE_INTEGER });
      expect([place, res.status, res.status === 200 ? null : await res.text()]).toEqual([place, 200, null]);
      await waitFor(`${words} started`, async () => !!(await startedIn(b, threadId))[0]?.delivery, 90_000);
      return (await startedIn(b, threadId))[0]!;
    };
    const joined = await reply(asker.thread, `Count the buoys, ${place}.`);
    await waitFor(`${place}: the asker is asked to join`, () => joins(asker.ref, asker.thread).length > 0, 90_000);
    await Bun.sleep(1_500);
    expect([joins(asker.ref, asker.thread).length, joins(joined.launch!.session_ref!, asker.thread).length]).toEqual([1, 1]);
    expect(joined.started_with!.no_swarm).toBeUndefined();
    expect((await thread(b, asker.thread)).swarm?.on).toBe(true);

    await say(b, { project_path: join(root, "harbor"), body: `Nobody here ${place}.`, agent_session: `ses-away-${place}`, agent_host: "claude-code" });
    const away = b.store.threadIds().find((id) => b.store.message(id)?.body === `Nobody here ${place}.`)!;
    const alone = await reply(away, `Light the lamps, ${place}.`);
    expect(alone.started_with!.no_swarm).toBe("too_few_agents");
    expect((await thread(b, away)).swarm ?? null).toBeNull();
    expect(turnsOf({ ref: alone.launch!.session_ref! } as Agent, `Light the lamps, ${place}.`).length).toBe(1);
  }
}, 400_000);

test("Remove on a new agent, the thread's first one too, ends with it stopped or still listed, whenever it is pressed; one that began before the press is not removed, also when its computer was away", async () => {
  const start = async (key: string, first: Json) => {
    const sent = await post(b, "/api/inbox/messages", { to: first, starts: [startOf("antigravity", harborOf(b))], body: `Ring the bell, ${key}.\n\n${SWARM_BLOCK}`, idempotency_key: key });
    return ((await sent.json()) as Json).thread_id as string;
  };
  const launchedIn = async (id: string) => ((await thread(b, id)).messages as InboxMessage[]).filter((m) => m.launch);
  const listed = async (id: string) => ((await thread(b, id)).swarm.members as Json[]).map((m) => m.session as string);
  const asFirst = () => ({ launch: { agent: "antigravity", project_id: harborOf(b) } });
  const lead = await started(b, "Bell lead");
  for (const which of ["first", "other"] as const) for (const wait of [0, 150, 400, 900]) {
    const key = `${which} ${wait}`;
    const id = await start(key, which === "first" ? asFirst() : { host: lead.host, session: lead.session });
    const at = which === "first" ? 0 : (await launchedIn(id)).length - 1;
    const { launch } = (await launchedIn(id))[at]!;
    await Bun.sleep(wait);
    const answer = await post(b, `/api/inbox/threads/${id}/remove-agent`, { session: `launch:${launch!.id}` });
    const said = (await answer.json()) as Json;
    await Bun.sleep(3_000);
    const now = (await launchedIn(id))[at]!;
    if (said.called_off) {
      expect([key, now.delivery ?? null, await listed(id)]).toEqual([key, null, expect.not.arrayContaining([now.to!.session])]);
      expect([key, agy.rpc("session/prompt").filter((call) => call.params.sessionId === now.launch!.session_ref && now.launch!.session_ref).length]).toEqual([key, 0]);
    } else {
      expect([key, answer.status, said.code]).toEqual([key, 409, "agent_has_it"]);
      expect([key, await listed(id)]).toEqual([key, expect.arrayContaining([now.to!.session])]);
    }
  }

  const id = await start("away", asFirst());
  const placeholders = (await launchedIn(id)).map((m) => `launch:${m.launch!.id}`);
  await waitFor("both began", async () => (await launchedIn(id)).filter((m) => m.delivery).length === 2, 60_000);
  b.stop();
  const online = async (is: boolean) => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state === (is ? "online" : "offline");
  await waitFor("the other computer away", () => online(false), 30_000);
  for (const session of placeholders) expect((await post(a, `/api/inbox/m/${B}/threads/${id}/remove-agent`, { session, idempotency_key: `away-${session}` })).status).toBe(202);
  b = await startServer("b");
  await waitFor("it is back", () => online(true), 60_000);
  await waitFor("the held presses answered", async () => (await getJson(a, "/api/inbox/outbox")).waiting.length === 0, 60_000);
  expect((await listed(id)).sort()).toEqual((await launchedIn(id)).map((m) => m.to!.session).sort());
}, 400_000);

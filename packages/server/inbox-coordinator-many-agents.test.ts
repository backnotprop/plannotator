/**
 * A coordinator and its workers on an Inbox with more agents than the window lists (`INBOX_AGENTS_LISTED_MAX`), over a
 * temp data dir. The list leaves out the oldest running agents, often the coordinator itself: what wakes it and what
 * says how a worker is doing must still find them. What regresses if this fails: a coordinator is taken for not
 * running and never told that a worker asks something, and a running worker reads as not known, to the coordinator and
 * on its screen.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_AGENTS_LISTED_MAX, type InboxAgentsGroup } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_PLACE_POLL_FIELD } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startFakeRex } from "../../tests/helpers/fake-rex";
import { startInboxServer } from "./inbox";
import { COORDINATOR_WATCH_SETTLE_MS } from "./inbox-coordinator-watch";
import { createInboxRex } from "./inbox-rex";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});
function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

const COORDINATOR = "ses-coordinator";
const WORKER = "ses-worker";
type Command = { id: string; body: string };

/** A running coordinator holding one running worker, both older than `others` more running agents. */
async function world(others: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-many-")));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "ledger");
  for (const dir of [dataDir, folder]) mkdirSync(dir);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, startIn: "rex" } }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
  setEnv("PLANNOTATOR_EXPERIMENTAL", "coordinator");
  setEnv("HOME", join(root, "home"));
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  // The watch looks this long after a change; here, at once.
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: []) => realTimeout(fn, ms === COORDINATOR_WATCH_SETTLE_MS ? 20 : ms, ...args)) as typeof setTimeout;
  restore.push(() => void (globalThis.setTimeout = realTimeout));
  const clock = { ahead: 0 };
  // The worker runs in a Rex pane.
  const rex = startFakeRex({ remote: false });
  restore.push(() => rex.stop());
  const pane = rex.addSession("ledger", "Claude Code");
  const server = await startInboxServer({ rex: createInboxRex({ socketPath: rex.socketPath, readTimeoutMs: 1_000 }), dataDir, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null, sessionsNow: () => Date.now() + clock.ahead, launchHosts: () => [] });
  restore.push(() => server.stop());
  const { store } = server;
  const project = store.ensureProject({ name: "ledger", root: folder });
  const base = `http://127.0.0.1:${server.port}`;
  const own = { Origin: base, "Sec-Fetch-Site": "same-origin" };
  const post = async (path: string, headers: Record<string, string>, body: Record<string, unknown>) => {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  };
  const bridge = { Authorization: `Bearer ${server.token}` };
  const poll = async (session: string) => (await post(INBOX_BRIDGE_POLL_PATH, bridge, { session, host: "claude-code", project_path: folder, waitMs: 0, tags: true, ...(session === WORKER ? { [INBOX_PLACE_POLL_FIELD]: { kind: "rex", ...pane } } : {}) })).commands as Command[];
  /** What waits for `session`, taken as its connection takes it. */
  const take = async (session: string) => {
    const commands = await poll(session);
    for (const { id } of commands) await post(INBOX_BRIDGE_EVENT_PATH, bridge, { session, host: "claude-code", type: "delivered", id });
    return commands;
  };
  const start = async (session: string, body: string) => {
    await poll(session);
    const { message } = store.startPersonThread({ project_id: project.id, body, to: { host: "claude-code", session }, idempotency_key: session });
    await take(session);
    return message;
  };
  const say = (session: string, body: string, to: string) => store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, body, reply_to: to, wakes: true });
  const command = (body: Record<string, unknown>) => post("/api/inbox/coordinator", {}, { by: { host: "claude-code", session: COORDINATOR }, ...body });

  const chat = await start(COORDINATOR, "Keep the release moving.");
  clock.ahead += 10;
  const worker = await start(WORKER, "Fix the rounding.");
  for (let i = 0; i < others; i++) {
    clock.ahead += 10;
    await poll(`ses-other-${i}`);
  }
  await post("/api/inbox/coordinators", own, { serverSession: server.serverSession, thread_id: chat.id, name: "Release week" });
  await command({ verb: "adopt", thread: worker.id });
  // The first look at a thread it took over is silent, and a message there brings it: what happens after is news.
  say(WORKER, "On it.", worker.id);
  const looked = () => readFileSync(join(dataDir, "inbox", "coordinators.json"), "utf8").includes('"told"');
  for (let i = 0; i < 200 && !looked(); i++) await Bun.sleep(10);
  expect(looked()).toBe(true);
  // What it is told at the make, so what waits afterwards is the watch's.
  await take(COORDINATOR);
  const listed = async () => ((await (await fetch(`${base}/api/inbox/threads`, { headers: own })).json()) as { agents: InboxAgentsGroup[] }).agents[0]!;
  return { worker, take, say, command, listed, rex, pane };
}

test("past the list's cap, a coordinator is still woken when its worker asks the person something", async () => {
  const w = await world(INBOX_AGENTS_LISTED_MAX + 5);
  // The window's list keeps its cap, and the coordinator is not on it.
  const group = await w.listed();
  expect(group.agents).toHaveLength(INBOX_AGENTS_LISTED_MAX);
  expect(group.total).toBe(INBOX_AGENTS_LISTED_MAX + 7);
  expect(group.agents.some((agent) => agent.session === COORDINATOR)).toBe(false);

  w.say(WORKER, "Two ways.\n\n:::question\nRound half up?\n\n- [ ] Yes\n- [ ] No\n\nStopped: nothing else is left to do\n:::", w.worker.id);
  let told: Command[] = [];
  for (let i = 0; i < 200 && told.length === 0; i++) {
    told = await w.take(COORDINATOR);
    if (told.length === 0) await Bun.sleep(10);
  }
  expect(told).toHaveLength(1);
  expect(told[0]!.body).toContain('asks "Round half up?" Waits on you.');
});

test("past the list's cap, a running worker reads as it does below it", async () => {
  const below = await world(1);
  const want = (await below.command({ verb: "agent", thread: below.worker.id })).text as string;
  const above = await world(INBOX_AGENTS_LISTED_MAX + 5);
  expect((await above.listed()).agents.some((agent) => agent.session === WORKER)).toBe(false);
  const got = (await above.command({ verb: "agent", thread: above.worker.id })).text as string;
  expect(got.replaceAll(above.worker.id, below.worker.id)).toBe(want);
});

test("past the list's cap, the window's read for the coordinator's screen has the coordinator and its worker apart; the list keeps its cap", async () => {
  const w = await world(INBOX_AGENTS_LISTED_MAX + 5);
  const group = await w.listed();
  expect(group.agents).toHaveLength(INBOX_AGENTS_LISTED_MAX);
  expect(group.past_cap?.map((agent) => [agent.session, agent.state]).sort()).toEqual([[COORDINATOR, "idle"], [WORKER, "idle"]]);
  // What it runs in, for the Threads panel's tooltip: this computer's own window has it too, past the cap as well.
  expect(group.past_cap?.find((agent) => agent.session === WORKER)?.runs_in).toEqual({ in: "rex" });
  // Its worker's pane waits on a prompt: it reads so past the cap too.
  w.rex.setStatus(w.pane.block, [{ state: "blocked", kind: "permission", app: "claude" }]);
  const worker = async () => (await w.listed()).past_cap?.find((agent) => agent.session === WORKER);
  for (let i = 0; i < 250 && !(await worker())?.rex_mark; i++) await Bun.sleep(20);
  expect(await worker()).toMatchObject({ state: "waiting", rex_mark: { state: "blocked", kind: "permission" } });
  // The switch off: as before.
  process.env.PLANNOTATOR_EXPERIMENTAL = "";
  const off = await w.listed();
  expect(off.past_cap).toBeUndefined();
  expect(off.agents.some((agent) => agent.runs_in)).toBe(false);
});

/**
 * Every agent a coordinator may start, on a running Inbox with its own launch hosts and each agent's stand-in CLI
 * (tests/helpers), never a real one. What it guards, for each of them: a coordinator's `start` runs it, a `tell`
 * while it rests reaches it, `stop` ends it and `restart` brings it back with the words; and as the coordinator
 * itself: it is told it is one, its commands are taken, and a running chat can be given to it. Antigravity asked for
 * a model is refused in words that name the cause, with no thread left behind.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { COORDINATOR_MADE_NOTE } from "@plannotator/shared/inbox/coordinator-watch-words";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { installFakeAgyLaunch } from "../../tests/helpers/fake-agy-launch";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { installFakeOpenCodeLaunch } from "../../tests/helpers/fake-opencode-launch";
import { installFakePi } from "../../tests/helpers/fake-pi";
import { startInboxServer } from "./inbox";

const restore: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of restore.splice(0).reverse()) await undo();
});
function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}
async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(25);
  }
}
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

const AGENTS = ["codex", "opencode", "pi", "antigravity"] as const;
type Agent = (typeof AGENTS)[number];
const COORDINATOR = "ses-coordinator";

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-harnesses-")));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(dataDir, "agents-home");
  const folder = join(root, "ledger");
  for (const dir of [folder, join(home, ".codex"), join(home, ".config", "opencode")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ plugins: ["@plannotator/opencode"] }));
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const codex = installFakeCodexLaunch(join(root, "codex"));
  const opencode = installFakeOpenCodeLaunch(join(root, "opencode"));
  const agy = installFakeAgyLaunch(join(root, "agy"));
  const pi = installFakePi({ bin: join(root, "pi-bin"), state: join(root, "pi"), home, config: {} });
  restore.push(() => {
    void pi.stopAll();
    for (const fake of [codex, opencode, agy]) for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (a fake agent)
  });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", root);
  setEnv("PLANNOTATOR_TEST_LAUNCH_PATH", [codex.bin, opencode.bin, agy.bin, join(root, "pi-bin"), "/usr/bin", "/bin"].join(":"));
  setEnv("PLANNOTATOR_EXPERIMENTAL", "coordinator");
  setEnv("HOME", home);
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null });
  restore.push(() => server.stop());
  const project = server.store.ensureProject({ name: "ledger", root: folder });
  const base = `http://127.0.0.1:${server.port}`;
  const window = (path: string, body: Record<string, unknown>) =>
    fetch(`${base}${path}`, { method: "POST", headers: { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const command = async (by: { host: string; session: string }, body: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by, ...body }) });
    return { status: res.status, ...((await res.json()) as { code?: string; text?: string; error?: string; json?: any }) };
  };
  const poll = (session: string) =>
    fetch(`${base}/api/inbox/bridge/poll`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ session, host: "claude-code", project_path: folder, waitMs: 0, tags: true }) });
  /** Every text `agent`'s stand-in was given as a turn, or (Pi, which logs ids) the body of each message it took. */
  const heard: Record<Agent, () => string[]> = {
    codex: () => codex.calls().flatMap((c: any) => (c.event === "call" && (c.method === "turn/start" || c.method === "turn/steer") ? [JSON.stringify(c.params.input)] : [])),
    opencode: () => opencode.turns().map((t) => t.text),
    pi: () => pi.delivered().map((id) => server.store.message(id)?.body ?? ""),
    antigravity: () => agy.promptTexts(),
  };
  const runOf = async (thread: string) => ((await (await fetch(`${base}/api/inbox/threads/${thread}`)).json()) as { run?: { state: string } | null }).run ?? null;
  const record = async () => ((await (await fetch(`${base}/api/inbox/coordinators`, { headers: { Origin: base, "Sec-Fetch-Site": "same-origin" } })).json()) as { coordinators: InboxCoordinator[] }).coordinators[0]!;
  return { store: server.store, project, folder, window, command, poll, heard, runOf, record };
}
type World = Awaited<ReturnType<typeof world>>;

const told = (w: World, agent: Agent, words: string) => until(`${agent} to be told "${words}"`, () => w.heard[agent]().some((text) => text.includes(words)));
const resting = (w: World, agent: Agent, thread: string) => until(`${agent} to rest`, async () => !["starting", "working"].includes((await w.runOf(thread))?.state ?? "none"));

/** A coordinator whose chat is a running Claude Code session's. */
async function coordinator(w: World) {
  await w.poll(COORDINATOR);
  const chat = w.store.startPersonThread({ project_id: w.project.id, body: "Keep the release moving.", to: { host: "claude-code", session: COORDINATOR }, idempotency_key: "chat" }).message;
  w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: COORDINATOR, name: "Claude Code" }, body: "On it.", reply_to: chat.id });
  expect((await w.window("/api/inbox/coordinators", { thread_id: chat.id, name: "Release week" })).status).toBe(200);
  return { chat: chat.id, by: { host: "claude-code", session: COORDINATOR } };
}

describe.each([...AGENTS])("%s", (agent) => {
  test("as a worker: start, tell, stop, restart", async () => {
    const w = await world();
    const { by } = await coordinator(w);
    const started = await w.command(by, { verb: "start", agent, name: "Rounding", body: "Fix the rounding.", project: w.project.id });
    expect([started.status, started.error ?? null]).toEqual([200, null]);
    await told(w, agent, "Fix the rounding.");
    const thread = w.store.threadIds().find((id) => w.store.message(id)!.launch?.agent === agent)!;
    await resting(w, agent, thread);
    const tell = await w.command(by, { verb: "tell", thread, text: "Also add a test." });
    expect([tell.status, tell.error ?? null]).toEqual([200, null]);
    await told(w, agent, "Also add a test.");
    await resting(w, agent, thread);
    const stopped = await w.command(by, { verb: "stop", thread });
    expect([stopped.status, stopped.error ?? null]).toEqual([200, null]);
    await until("stopped", async () => (await w.runOf(thread))?.state === "stopped");
    const restarted = await w.command(by, { verb: "restart", thread, text: "Go on with the last case." });
    expect([restarted.status, restarted.error ?? null]).toEqual([200, null]);
    await told(w, agent, "Go on with the last case.");
  }, 60_000);

  test("as the coordinator: told it is one, its commands taken", async () => {
    const w = await world();
    const sent = await w.window("/api/inbox/messages", { idempotency_key: "chat", body: "Keep the release moving.", to: { launch: { agent, project_id: w.project.id } } });
    expect(sent.status).toBe(200);
    const chat = ((await sent.json()) as { thread_id: string }).thread_id;
    await told(w, agent, "Keep the release moving.");
    await resting(w, agent, chat);
    expect((await w.window("/api/inbox/coordinators", { thread_id: chat, name: "Release week" })).status).toBe(200);
    await told(w, agent, COORDINATOR_MADE_NOTE.split("\n")[0]!.slice(0, 40));
    const owner = w.store.threadOwner(chat)!;
    expect(owner.host).toBe(agent);
    expect((await w.command({ host: agent, session: owner.session }, { verb: "list" })).status).toBe(200);
  }, 60_000);

  test("a coordinator's chat given to it", async () => {
    const w = await world();
    const { chat, by } = await coordinator(w);
    const pressed = await w.window(`/api/inbox/coordinators/${(await w.record()).id}/switch`, { launch: { agent }, idempotency_key: "press-1" });
    expect(pressed.status).toBe(200);
    await until(`${agent} to have the chat`, () => w.store.threadOwner(chat)?.host === agent);
    expect((await w.command({ host: agent, session: w.store.threadOwner(chat)!.session }, { verb: "list" })).status).toBe(200);
    expect((await w.command(by, { verb: "list" })).code).toBe("not_a_coordinator");
  }, 60_000);
});

test("Antigravity with a model: refused in plain words, nothing started and no thread left", async () => {
  const w = await world();
  const { by } = await coordinator(w);
  const before = w.store.threadIds().length;
  const refused = await w.command(by, { verb: "start", agent: "antigravity", model: "gemini-3-pro", name: "Rounding", body: "Fix the rounding.", project: w.project.id });
  expect(refused.error).toContain("Antigravity takes no model or effort");
  expect([w.store.threadIds().length, w.heard.antigravity()]).toEqual([before, []]);
}, 30_000);

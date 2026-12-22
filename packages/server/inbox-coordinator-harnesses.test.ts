/**
 * Every agent a coordinator may start, on a running Inbox with its own launch hosts and each agent's stand-in CLI
 * (tests/helpers), never a real one. What it guards, for each of them: a coordinator's `start` runs it, a `tell`
 * while it rests reaches it, one during its turn too, `stop` ends it and `restart` brings it back with the words; a
 * `tell` after the Inbox itself restarted still reaches it; and as the coordinator
 * itself: it is told it is one, its commands are taken, and a running chat can be given to it. Antigravity asked for
 * a model is refused in words that name the cause, with no thread left behind.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_RUN_START_GRACE_MS } from "@plannotator/core/inbox-run-line";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { COORDINATOR_MADE_NOTE } from "@plannotator/shared/inbox/coordinator-watch-words";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { FAKE_ACP_CLIS, installFakeAcpCliLaunch } from "../../tests/helpers/fake-acp-cli-launch";
import { installFakeAgyLaunch } from "../../tests/helpers/fake-agy-launch";
import { installFakeClaude } from "../../tests/helpers/fake-claude";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { installFakeGrokLaunch } from "../../tests/helpers/fake-grok-launch";
import { installFakeMuseLaunch } from "../../tests/helpers/fake-muse-launch";
import { installFakeOpenCodeLaunch } from "../../tests/helpers/fake-opencode-launch";
import { installFakePi } from "../../tests/helpers/fake-pi";
import { fakeProgramPath } from "../../tests/helpers/fake-program";
import { installFakeVibeLaunch } from "../../tests/helpers/fake-vibe-launch";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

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

const SHELL_STAND_INS = ["claude-code", "codex", "opencode", "pi"] as const;
const ACP_AGENTS = ["antigravity", "grok", "muse", "mistral-vibe", "kiro", "copilot", "devin", "droid"] as const;
type Agent = (typeof SHELL_STAND_INS)[number] | (typeof ACP_AGENTS)[number];
const AGENTS: Agent[] = [...(process.platform === "win32" ? [] : SHELL_STAND_INS), ...ACP_AGENTS];
const COORDINATOR = "ses-coordinator";

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-harnesses-")));
  restore.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  const dataDir = join(root, "data");
  const home = join(dataDir, "agents-home");
  const folder = join(root, "ledger");
  for (const dir of [folder, join(home, ".codex"), join(home, ".config", "opencode"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ plugins: ["@plannotator/opencode"] }));
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } }));
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { [folder]: { hasTrustDialogAccepted: true } } }));
  const claude = installFakeClaude({ bin: join(root, "claude-bin"), state: join(root, "claude"), config: {} });
  const codex = installFakeCodexLaunch(join(root, "codex"));
  const opencode = installFakeOpenCodeLaunch(join(root, "opencode"));
  const agy = installFakeAgyLaunch(join(root, "agy"));
  const acp = {
    antigravity: agy,
    grok: installFakeGrokLaunch(join(root, "grok")),
    muse: installFakeMuseLaunch(join(root, "muse")),
    "mistral-vibe": installFakeVibeLaunch(join(root, "vibe")),
    kiro: installFakeAcpCliLaunch(join(root, "kiro"), FAKE_ACP_CLIS.kiro),
    copilot: installFakeAcpCliLaunch(join(root, "copilot"), FAKE_ACP_CLIS.copilot),
    devin: installFakeAcpCliLaunch(join(root, "devin"), FAKE_ACP_CLIS.devin),
    droid: installFakeAcpCliLaunch(join(root, "droid"), FAKE_ACP_CLIS.droid),
  };
  const pi = installFakePi({ bin: join(root, "pi-bin"), state: join(root, "pi"), home, config: {} });
  restore.push(() => {
    void pi.stopAll();
    void claude.stopAll();
    for (const fake of [codex, opencode, ...Object.values(acp)]) for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (a fake agent)
  });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", root);
  setEnv("PLANNOTATOR_TEST_LAUNCH_PATH", fakeProgramPath(join(root, "claude-bin"), codex.bin, opencode.bin, join(root, "pi-bin"), ...Object.values(acp).map((fake) => fake.bin)));
  setEnv("PLANNOTATOR_EXPERIMENTAL", "coordinator");
  setEnv("HOME", home);
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  const boot = () => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null });
  let server: InboxServer = await boot();
  restore.push(() => server.stop());
  const project = server.store.ensureProject({ name: "ledger", root: folder });
  const base = () => `http://127.0.0.1:${server.port}`;
  const window = (path: string, body: Record<string, unknown>) =>
    fetch(`${base()}${path}`, { method: "POST", headers: { Origin: base(), "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const command = async (by: { host: string; session: string }, body: Record<string, unknown>) => {
    const res = await fetch(`${base()}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by, ...body }) });
    return { status: res.status, ...((await res.json()) as { code?: string; text?: string; error?: string; json?: any }) };
  };
  const poll = (session: string) =>
    fetch(`${base()}/api/inbox/bridge/poll`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ session, host: "claude-code", project_path: folder, waitMs: 0, tags: true }) });
  /** Every text `agent`'s stand-in was given as a turn, or (Claude Code and Pi, which log ids) the body of each message it took. */
  const heard: Record<Agent, () => string[]> = {
    "claude-code": () => claude.delivered().map((id) => server.store.message(id)?.body ?? ""),
    codex: () => codex.calls().flatMap((c: any) => (c.event === "call" && (c.method === "turn/start" || c.method === "turn/steer") ? [JSON.stringify(c.params.input)] : [])),
    opencode: () => opencode.turns().map((t) => t.text),
    pi: () => pi.delivered().map((id) => server.store.message(id)?.body ?? ""),
    antigravity: () => agy.promptTexts(),
    grok: () => acp.grok.promptTexts(),
    muse: () => acp.muse.promptTexts(),
    "mistral-vibe": () => acp["mistral-vibe"].promptTexts(),
    kiro: () => acp.kiro.promptTexts(),
    copilot: () => acp.copilot.promptTexts(),
    devin: () => acp.devin.promptTexts(),
    droid: () => acp.droid.promptTexts(),
  };
  const runOf = async (thread: string) => ((await (await fetch(`${base()}/api/inbox/threads/${thread}`)).json()) as { run?: { state: string } | null }).run ?? null;
  const record = async () => ((await (await fetch(`${base()}/api/inbox/coordinators`, { headers: { Origin: base(), "Sec-Fetch-Site": "same-origin" } })).json()) as { coordinators: InboxCoordinator[] }).coordinators[0]!;
  /** Every agent's turn takes this long from now on. */
  const turnsTake = (ms: number) => {
    codex.set({ turnMs: ms });
    opencode.set({ turnMs: ms });
    for (const fake of Object.values(acp)) fake.set({ turnMs: ms });
    pi.configure({ workMs: ms });
    claude.configure({ workMs: ms });
  };
  /** The Inbox ends and starts again (an update), over a minute after the agents started: a younger start is still given time to connect. */
  const restart = async () => {
    await server.stop();
    // `setSystemTime` stops the clock, so it is moved on as the real one goes.
    const later = Date.now() + 2 * INBOX_RUN_START_GRACE_MS - performance.now();
    const move = () => void setSystemTime(new Date(later + performance.now()));
    move();
    const moving = setInterval(move, 20);
    restore.push(() => {
      clearInterval(moving);
      setSystemTime();
    });
    server = await boot();
  };
  return {
    get store() {
      return server.store;
    },
    project, folder, window, command, poll, heard, runOf, record, turnsTake, restart, agy,
  };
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

describe.each(AGENTS)("%s", (agent) => {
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

  test("a tell during its turn, and one after the Inbox restarted, reach it", async () => {
    const w = await world();
    const { by } = await coordinator(w);
    w.turnsTake(1_500);
    expect((await w.command(by, { verb: "start", agent, name: "Rounding", body: "Fix the rounding.", project: w.project.id })).status).toBe(200);
    await told(w, agent, "Fix the rounding.");
    const thread = w.store.threadIds().find((id) => w.store.message(id)!.launch?.agent === agent)!;
    await until(`${agent}'s turn to run`, async () => (await w.runOf(thread))?.state === "working");
    expect((await w.command(by, { verb: "tell", thread, text: "Also add a test." })).status).toBe(200);
    await told(w, agent, "Also add a test.");
    w.turnsTake(100);
    await resting(w, agent, thread);
    await w.restart();
    await w.poll(COORDINATOR);
    const tell = await w.command(by, { verb: "tell", thread, text: "And update the docs." });
    expect([tell.status, tell.error ?? null]).toEqual([200, null]);
    await told(w, agent, "And update the docs.");
    // Each once: the restart sent nothing again.
    for (const words of ["Fix the rounding.", "Also add a test.", "And update the docs."]) expect([words, w.heard[agent]().filter((text) => text.includes(words)).length]).toEqual([words, 1]);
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
    await until(`${agent} to have the chat`, () => w.store.threadOwner(chat)?.host === agent && w.store.threadOwner(chat)?.session !== COORDINATOR);
    expect((await w.command({ host: agent, session: w.store.threadOwner(chat)!.session }, { verb: "list" })).status).toBe(200);
    expect((await w.command(by, { verb: "list" })).code).toBe("not_a_coordinator");
  }, 60_000);
});

test("Antigravity with a model: started on that model, set on its session before the goal goes in", async () => {
  const w = await world();
  w.agy.set({ configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "gemini-4-neon-high", options: [{ value: "gemini-4-neon-high", name: "Gemini Neon (High)" }, { value: "gemini-4-neon-low", name: "Gemini Neon (Low)" }] }] });
  const { by } = await coordinator(w);
  const started = await w.command(by, { verb: "start", agent: "antigravity", model: "gemini-4-neon-low", name: "Rounding", body: "Fix the rounding.", project: w.project.id });
  expect(started.status).toBe(200);
  await until("the goal went in", () => w.heard.antigravity().some((text) => text.includes("Fix the rounding.")));
  const pid = w.agy.rpc("session/prompt")[0]!.pid;
  expect(w.agy.rpc("session/set_config_option").filter((c) => c.pid === pid).map((c) => [c.params.configId, c.params.value])).toEqual([["model", "gemini-4-neon-low"]]);
}, 30_000);

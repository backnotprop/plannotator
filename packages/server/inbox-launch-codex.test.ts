/**
 * Codex through the real launch engine (inbox-launch.ts with its own hosts) and the real Codex wake
 * (inbox-codex-wake.ts), against the fake `codex` (tests/helpers/fake-codex-launch.ts), never the real one. What each
 * test guards: To offers Codex only with `codex` there, signed in and connected to the Inbox; a Send starts one
 * `codex app-server` in the project's folder with the person's env, starts a thread there and puts the root in as its
 * first turn (never through `codex queue`); a reply is a new turn; Stop interrupts the running turn and ends the
 * process, and the next reply resumes the thread; no login is a clear line; a failed turn is a note; an approval is
 * the permission card; the person's `config.toml` is never written; a turn is silent only with nothing written, by it
 * or its sub-agents, and no command open for 10 min. No Inbox server is started.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxCardStartBody, type InboxListRow } from "@plannotator/core/inbox-types";
import { coordinatorWatchStateOf } from "../../tests/helpers/coordinator-watch-state";
import { listedLaunchAgent } from "../../tests/helpers/launch-agents-listed";
import { installFakeCodexLaunch, type FakeCodexLaunchState } from "../../tests/helpers/fake-codex-launch";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { createHostFacts } from "./inbox-host-facts";
import { createInboxLaunch } from "./inbox-launch";
import { CODEX_SIGNED_OUT, codexAlsoFolders, codexLoginStatusSignedOut, codexSpawnEnv, codexTrustOverride, codexTurnErrorNote, codexWritesTrust } from "./inbox-launch-codex";
import { agentFailed, agentStopped } from "./inbox-coordinator-stop";
import { launchNoteText } from "./inbox-launch-host";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(25);
  }
}

const CONFIG = ['sandbox_mode = "workspace-write"', "", "[mcp_servers.plannotator-inbox]", 'command = "plannotator"', 'args = ["inbox", "mcp"]', ""].join("\n");

/** `full`: Settings → Agents' "Start new sessions with full permissions" as the person set it (absent: never set). */
function setup(options: { state?: FakeCodexLaunchState; config?: string | null; withCodex?: boolean; full?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-codex-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  const codexHome = join(home, ".codex");
  for (const dir of [home, dataDir, folder, codexHome]) mkdirSync(dir, { recursive: true });
  if (options.config !== null) writeFileSync(join(codexHome, "config.toml"), options.config ?? CONFIG);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, ...(options.full !== undefined ? { fullPermissions: options.full } : {}) } }));
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  const fake = installFakeCodexLaunch(join(root, "fake"), options.state ?? {});
  const bin = options.withCodex === false ? join(root, "empty-bin") : fake.bin;
  mkdirSync(bin, { recursive: true });
  const path = `${bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    // Any app-server still up (a failed test) ends with its stdin's owner; this is the backstop.
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake codex)
  });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  const clock = { ahead: 0 };
  const logs: string[] = [];
  const limits: unknown[] = [];
  const facts = createHostFacts();
  const launch = createInboxLaunch({
    store,
    // Codex has no bridge poll: its host's own process is what is live.
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    // The login shell: the person's CODEX_HOME, a name of its own, an outer Codex thread's marker, Plannotator's own names.
    loginEnv: async () => ({ HOME: home, PATH: path, CODEX_HOME: codexHome, LOGIN_ONLY: "from-login", CODEX_THREAD_ID: "outer-thread", PLANNOTATOR_PORT: "1", PLANNOTATOR_TEST_SANDBOX: "1" }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    codexLimits: (params) => void limits.push(params),
    hostFacts: (session, said) => facts.note(session, "codex", said),
    // As the Inbox does: what Terminal did not take goes on here at once (wake is made just below).
    lookAgain: () => void wake.sweep(),
    log: (line) => void logs.push(line),
    selfCommand: ["plannotator"],
    now: () => Date.now() + clock.ahead,
  });
  cleanup.push(() => launch.stop());
  const wake = createInboxCodexWake({
    store,
    environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: path } }),
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
    deliver: (session, text, item, how) => launch.deliver("codex", session, text, item, how),
    launched: (session) => launch.launched("codex", session),
    waits: (item, session) => launch.cardWaitsForTurn("codex", item, session),
    extraClis: [],
    log: () => {},
    now: () => Date.now() + clock.ahead,
  });
  cleanup.push(() => wake.stop());
  const send = async (body: string) => {
    const target = launch.target({ launch: { agent: "codex", project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(message);
    return message;
  };
  const stopRoute = (launchId: string) =>
    launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/stop`, "local");
  const retryRoute = (launchId: string) =>
    launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/retry`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/retry`, "local");
  /** Looks again; every second, the wait before a failed delivery is tried again is over. */
  let retriedAt = 0;
  const retryNow = () => {
    if (Date.now() - retriedAt >= 1000) {
      retriedAt = Date.now();
      clock.ahead += 31_000;
    }
    launch.sweep(true);
    void wake.sweep();
  };
  return { limits, facts, retryNow, store, project, folder, dataDir, codexHome, fake, launch, wake, clock, logs, send, stopRoute, retryRoute };
}

describe("Codex through the launch engine, against the fake codex", () => {
  test("a trusted project's Inbox registration enables launch without a global registration", async () => {
    const t = setup({ config: 'sandbox_mode = "workspace-write"\n' });
    mkdirSync(join(t.folder, ".codex"));
    writeFileSync(join(t.folder, ".codex", "config.toml"), CONFIG);
    writeFileSync(join(t.codexHome, "config.toml"), `sandbox_mode = "workspace-write"\n[projects.${JSON.stringify(t.folder)}]\ntrust_level = "trusted"\n`);
    const root = await t.send("Check the project.");
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    expect(thread).toBeTruthy();
    await until("the prompt delivered", () => t.fake.turnTexts().some((text) => text.includes("Check the project.")));
  });

  test("a project registration does not make an untrusted folder available", async () => {
    const t = setup({ config: 'sandbox_mode = "workspace-write"\n' });
    mkdirSync(join(t.folder, ".codex"));
    writeFileSync(join(t.folder, ".codex", "config.toml"), CONFIG);
    writeFileSync(join(t.codexHome, "config.toml"), `[projects.${JSON.stringify(t.folder)}]\ntrust_level = "untrusted"\n`);
    await expect(t.send("Check the project.")).rejects.toMatchObject({ code: "agent_unavailable" });
    expect(t.fake.starts()).toHaveLength(0);
  });

  test("a disabled project registration does not make Codex available", async () => {
    const t = setup({ config: 'sandbox_mode = "workspace-write"\n' });
    mkdirSync(join(t.folder, ".codex"));
    writeFileSync(join(t.folder, ".codex", "config.toml"), CONFIG + 'enabled = false\n');
    writeFileSync(join(t.codexHome, "config.toml"), `[projects.${JSON.stringify(t.folder)}]\ntrust_level = "trusted"\n`);
    await expect(t.send("Check the project.")).rejects.toMatchObject({ code: "agent_unavailable" });
    expect(t.fake.starts()).toHaveLength(0);
  });

  test("a provider without OpenAI auth stays eligible despite a signed-out CLI status", async () => {
    const t = setup({ state: { login: "none", requiresOpenaiAuth: false } });
    const block = (await t.launch.composeBlock())!;
    expect(block.agents.map((agent) => agent.agent)).toContain("codex");
    expect(t.fake.rpc("account/read")).toHaveLength(1);
    expect(t.fake.rpc("account/rateLimits/read")).toHaveLength(0);
    expect(t.fake.rpc("thread/start")).toHaveLength(0);
  });

  test("a failed provider account read does not bypass a signed-out CLI status", async () => {
    const t = setup({ state: { login: "none", requiresOpenaiAuth: false, failAccountRead: true } });
    const block = (await t.launch.composeBlock())!;
    expect(block.agents.map((agent) => agent.agent)).not.toContain("codex");
    expect(block.not_ready).toContainEqual({ agent: "codex", name: "Codex", code: "signed_out" });
    expect(t.fake.rpc("account/read")).toHaveLength(1);
  });

  test("To offers Codex only once codex is there, signed in and connected to the Inbox", async () => {
    const ready = setup();
    expect((await ready.launch.composeBlock())!.agents.map((a) => a.agent)).toContain("codex");

    const missing = setup({ withCodex: false });
    const block = (await missing.launch.composeBlock())!;
    expect(block.agents.map((a) => a.agent)).not.toContain("codex");
    expect(block.not_ready).toContainEqual({ agent: "codex", name: "Codex", code: "missing" });

    const signedOut = setup({ state: { login: "none" } });
    const out = (await signedOut.launch.composeBlock())!;
    expect(out.agents.map((a) => a.agent)).not.toContain("codex");
    expect(out.not_ready).toContainEqual({ agent: "codex", name: "Codex", code: "signed_out" });

    const notConnected = setup({ config: 'model = "gpt-5"\n' });
    expect((await notConnected.launch.composeBlock())!.not_ready).toContainEqual({ agent: "codex", name: "Codex", code: "tool_off" });
  });

  test("many Sends at once ask Codex for its login once", async () => {
    const t = setup({ state: { loginMs: 700 } });
    const target = t.launch.target({ launch: { agent: "codex", project_id: t.project.id } })!;
    await Promise.all(Array.from({ length: 8 }, (_, n) => t.launch.prepare(target, { name: `Job ${n}`, body: "Job.", resolveProject: async () => t.project })));
    expect(t.fake.calls().filter((call) => call.event === "cli" && call.argv.join(" ") === "login status")).toHaveLength(1);
  }, 20_000);

  test("Send starts codex app-server in the folder with the person's env, starts a thread there and the root is its first turn", async () => {
    const t = setup();
    const before = readFileSync(join(t.codexHome, "config.toml"), "utf8");
    const root = await t.send("Tidy the readme.");
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.to).toEqual({ host: "codex", session: thread });

    const [start] = t.fake.starts();
    expect(start!.argv).toEqual(["app-server"]);
    expect(start!.cwd).toBe(t.folder);
    expect(start!.env).toMatchObject({ CODEX_HOME: t.codexHome, LOGIN_ONLY: "from-login", PLANNOTATOR_DATA_DIR: t.dataDir });
    expect(start!.env.CODEX_THREAD_ID).toBeUndefined();
    expect(start!.env.PLANNOTATOR_PORT).toBeUndefined();

    const [started] = t.fake.rpc("thread/start");
    expect(started!.params.cwd).toBe(t.folder);
    // The MCP entry reaches this Inbox (Codex starts MCP servers with a clean env); the folder's trust stays in memory.
    expect(started!.params.config["mcp_servers.plannotator-inbox.env.PLANNOTATOR_DATA_DIR"]).toBe(t.dataDir);
    expect(started!.params.config.projects).toEqual({ [t.folder]: { trust_level: "trusted" } });
    // Nothing of the person's choice on the thread: their model, sandbox and approvals are Codex's own config.
    expect(Object.keys(started!.params).sort()).toEqual(["config", "cwd"]);
    expect(t.fake.rpc("thread/name/set")[0]!.params).toEqual({ threadId: thread, name: "Tidy" });

    await until("the root went in as a turn", () => t.fake.turnTexts().some((text) => text.includes("Tidy the readme.")));
    await until("the root marked delivered to that thread", () => t.store.message(root.id)!.delivery);
    expect(t.store.message(root.id)!.delivery).toMatchObject({ host: "codex", session: thread });
    expect(t.fake.calls().some((call) => call.event === "cli" && call.argv[0] === "queue")).toBe(false);
    expect(readFileSync(join(t.codexHome, "config.toml"), "utf8")).toBe(before);
  });

  test("how full its plan is, as Codex says it during a turn, is handed on", async () => {
    const primary = { usedPercent: 82, windowDurationMins: 300, resetsAt: 1 };
    const t = setup({ state: { limitsUpdate: { limitId: "codex", primary } } });
    await until("offered", () => t.launch.target({ launch: { agent: "codex", project_id: t.project.id } }));
    await t.send("Go.");
    await until("the limits", () => t.limits.length > 0);
    expect(t.limits).toEqual([{ rateLimits: { limitId: "codex", primary } }]);
  });

  test("the model, effort and context it runs on are the ones Codex says, from its thread's start and each turn", async () => {
    const t = setup({ state: { runsOn: { model: "gpt-6.3-astra", reasoningEffort: "xhigh" } } });
    await until("offered", () => t.launch.target({ launch: { agent: "codex", project_id: t.project.id } }));
    const root = await t.send("Go.");
    await until("its context", () => t.facts.of(t.store.message(root.id)?.delivery?.session ?? "")?.context);
    expect(t.facts.of(t.store.message(root.id)!.delivery!.session!)).toEqual({ model: "gpt-6.3-astra", effort: "xhigh", context: 25 });
  });

  test("a reply is a new turn on the same app-server; Stop interrupts the turn and ends it; the next reply resumes the thread", async () => {
    const t = setup();
    const root = await t.send("First SLOW job.");
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");

    // While the slow turn runs, a reply goes in too: Codex holds it until the running one ends, so it is not delivered yet.
    const one = t.store.sendReply(root.id, { words: "Also check the tests.", idempotency_key: "reply-1" }).reply!;
    await until("the reply went in as a turn", () => t.fake.turnTexts().some((text) => text.includes("Also check the tests.")));
    await Bun.sleep(300);
    expect(t.store.message(one.id)!.delivery ?? null).toBeNull();
    expect(t.fake.starts()).toHaveLength(1);

    const stopped = await t.stopRoute(t.store.message(root.id)!.launch!.id);
    expect(stopped!.status).toBe(200);
    const [interrupt] = t.fake.rpc("turn/interrupt");
    expect(interrupt!.params.threadId).toBe(thread);
    const pid = t.fake.starts()[0]!.pid;
    await until("the app-server ended", () => !t.fake.alive(pid));
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "stopped" });

    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
    const again = await until("a second app-server", () => t.fake.starts()[1]);
    await until("it resumed the thread", () => t.fake.rpc("thread/resume").some((call) => call.pid === again.pid && call.params.threadId === thread));
    await until("the new reply went in on it", () => t.fake.rpc("turn/start").some((call) => call.pid === again.pid && JSON.stringify(call.params.input).includes("Please go on.")));
    expect(t.fake.rpc("thread/start")).toHaveLength(1);
    // The Stop's interrupt dropped the held reply before it ran: it goes in on the new app-server too, once.
    await until("the held reply went in on it", () => t.fake.rpc("turn/start").some((call) => call.pid === again.pid && JSON.stringify(call.params.input).includes("Also check the tests.")));
    await until("the held reply delivered", () => t.store.message(one.id)!.delivery);
    expect(t.fake.began().filter((turn) => turn.text.includes("Also check the tests."))).toHaveLength(1);
  }, 30_000);

  test("a Board card given while a turn runs waits for a turn of its own: a reply goes in before it, two cards go one after the other", async () => {
    const t = setup({ state: { turnMs: 1500 } });
    const root = await t.send("First job.");
    const session = await until("the session", () => t.store.message(root.id)!.to!.session.startsWith("launch:") ? null : t.store.message(root.id)!.to!.session);
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    const give = (title: string) => {
      const { id } = t.store.createCard({ project_id: t.project.id, by: { kind: "person" }, title, column: "todo" }).card;
      const message = t.store.startPersonThread({ project_id: t.project.id, body: inboxCardStartBody({ id, title, notes: "Three at most." }), to: { host: "codex", session }, idempotency_key: title }).message;
      t.store.sendCard(id, { thread_id: message.id });
      return { message, card: () => t.store.card(id)! };
    };
    const [one, two] = [give("Cap the retries"), give("Name the endpoint")];
    t.store.sendReply(root.id, { words: "Also check the tests.", idempotency_key: "reply-1" });
    await until("the reply went in", () => t.fake.turnTexts().some((text) => text.includes("Also check the tests.")));
    expect(t.fake.turnTexts().filter((text) => text.includes("Please start on"))).toEqual([]);
    expect([one, two].map((given) => t.store.cardPickedUp(given.card()))).toEqual([false, false]);
    await until("both picked up", () => [one, two].every((given) => t.store.cardPickedUp(given.card())), 20_000);
    // Picked up is said once the card is on its way to Codex, before its turn has begun.
    const cardTurns = () => t.fake.began().flatMap((turn) => /Please start on “([^”]*)/.exec(turn.text)?.[1] ?? []);
    await until("both cards' turns began", () => cardTurns().length >= 2);
    expect(cardTurns()).toEqual(["Cap the retries", "Name the endpoint"]);
  }, 40_000);

  test("Stop while a card waits for the turn: the card is back at once saying so, and nothing of it reaches Codex when a reply starts it again", async () => {
    const t = setup();
    const root = await t.send("First SLOW job.");
    const session = await until("the session", () => t.store.message(root.id)!.to!.session.startsWith("launch:") ? null : t.store.message(root.id)!.to!.session);
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    const { id } = t.store.createCard({ project_id: t.project.id, by: { kind: "person" }, title: "Cap the retries", column: "todo" }).card;
    const message = t.store.startPersonThread({ project_id: t.project.id, body: inboxCardStartBody({ id, title: "Cap the retries", notes: "" }), to: { host: "codex", session }, idempotency_key: "give" }).message;
    t.store.sendCard(id, { thread_id: message.id });
    const back = () => t.store.returnUnsentCards((m) => t.launch.notStarted(m), (s) => t.launch.stoppedAt(s));
    await Bun.sleep(300);
    expect(back()).toBe(0);
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    expect(back()).toBe(1);
    expect(t.store.card(id)).toMatchObject({ column: "todo", sent: null, unsent: { to: { session } } });
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
    await until("the reply went in", () => t.fake.turnTexts().some((text) => text.includes("Please go on.")));
    await Bun.sleep(500);
    expect(t.fake.turnTexts().filter((text) => text.includes("Please start on"))).toEqual([]);
  }, 30_000);

  test("liveness: its own items move last_output_at, the person's echoed words do not; a turn that says nothing keeps it old while its start moves", async () => {
    const t = setup({ state: { turnMs: 1500 } });
    const root = await t.send("First job.");
    const run = await until("its output", async () => {
      const line = await t.launch.runOf(root.id);
      return line?.state === "working" && line.last_output_at ? line : null;
    });
    const said = run.last_output_at!;
    expect(Date.parse(said)).toBeGreaterThanOrEqual(Date.parse(run.since!));
    await until("the turn ended", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));

    t.store.sendReply(root.id, { words: "A QUIET SLOW job.", idempotency_key: "reply-quiet" });
    const quiet = await until("the quiet turn", async () => {
      const line = await t.launch.runOf(root.id);
      return line?.state === "working" && Date.parse(line.since!) > Date.parse(said) ? line : null;
    });
    await Bun.sleep(300);
    expect(quiet.last_output_at).toBe(said);
    expect((await t.launch.runOf(root.id))!.last_output_at).toBe(said);
  }, 30_000);

  test("silent: 12 quiet min with nothing open is; a sub-agent's activity ends it; an open command (a Plannotator review waiting on the person) never is", async () => {
    const t = setup();
    cleanup.push(() => setSystemTime());
    const root = await t.send("A QUIET SUBAGENT SLOW job.");
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    setSystemTime(new Date(Date.now() + 12 * 60_000));
    expect((await t.launch.runOf(root.id))?.silent).toBe(true);
    t.fake.set({ speak: true });
    await until("the sub-agent's output", async () => (await t.launch.runOf(root.id))?.silent === undefined);
    expect((await t.launch.runOf(root.id))?.state).toBe("working");
    setSystemTime();

    const open = setup();
    const reviewing = await open.send("A QUIET OPENCALL SLOW job.");
    await until("its open command", async () => (await open.launch.runOf(reviewing.id))?.last_output_at);
    setSystemTime(new Date(Date.now() + 12 * 60_000));
    const run = await open.launch.runOf(reviewing.id);
    expect(run?.state).toBe("working");
    expect(run?.silent).toBeUndefined();
  }, 30_000);

  test("a command left running past its turn (a background terminal): at rest, the row says what it waits on and since when; never while it works; gone when its process exits", async () => {
    const t = setup({ state: { turnMs: 1500 } });
    const root = await t.send("A BACKGROUND job.");
    const rowOf = () => t.launch.decorateLaunched({ thread_id: root.thread_id, resolved_at: null, delivery: null } as unknown as InboxListRow);
    await until("working, with the command started", async () => (await t.launch.runOf(root.id))?.state === "working" && t.fake.rpc("turn/start").length > 0);
    await Bun.sleep(100);
    expect(rowOf().run).toBe("working");
    expect(rowOf().waiting_on).toBeUndefined();
    await until("the turn ended", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
    const waiting = await until("waiting on it", () => rowOf().waiting_on);
    expect(waiting).toMatchObject({ what: "bun run test:e2e --shard 2", more: 0 });
    expect(Date.parse(waiting.since)).toBeLessThanOrEqual(Date.now());
    expect(rowOf().run).toBeNull();
    t.fake.set({ backgroundDone: true });
    await until("the command exited", () => rowOf().waiting_on === undefined);
  }, 30_000);

  test("model and effort: Codex's own list with each model's levels; a pick goes on thread/start and again on thread/resume; a level the model lacks is refused", async () => {
    const t = setup();
    const choices = await until("the lists", async () => (await t.launch.composeBlock())!.agents.find((a) => a.agent === "codex")?.choices);
    expect(choices).toMatchObject({ models: ["gpt-6.1-sol", "gpt-5.5"], efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], effort_word: "Effort" });
    expect(choices.model_efforts!["gpt-5.5"]).toEqual(["low", "medium", "high", "xhigh"]);

    const refused = t.launch.target({ launch: { agent: "codex", project_id: t.project.id, model: "gpt-5.5", effort: "ultra" } })!;
    await expect(t.launch.prepare(refused, { name: "Tidy", body: "Hi", resolveProject: async () => t.project })).rejects.toThrow("gpt-5.5 takes effort low, medium, high, xhigh. Nothing was sent.");

    const target = t.launch.target({ launch: { agent: "codex", project_id: t.project.id, model: "gpt-5.5", effort: "high" } })!;
    const prepared = await t.launch.prepare(target, { name: "Tidy", body: "A SLOW job.", resolveProject: async () => t.project });
    const root = t.store.startPersonThread({ project_id: t.project.id, body: "A SLOW job.", to: prepared.to, idempotency_key: "send-choice", thread_name: "Tidy", launch: prepared.launch }).message;
    t.launch.begin(root);
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.launch).toMatchObject({ model: "gpt-5.5", effort: "high" });
    const [started] = t.fake.rpc("thread/start");
    expect(started!.params.model).toBe("gpt-5.5");
    expect(started!.params.config.model_reasoning_effort).toBe("high");
    expect((await t.launch.composeBlock())!.agents.find((a) => a.agent === "codex")!.choices!.last).toEqual({ model: "gpt-5.5", effort: "high" });

    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    t.store.sendReply(root.id, { words: "Go on.", idempotency_key: "reply-1" });
    const resumed = await until("resumed", () => t.fake.rpc("thread/resume").find((call) => call.params.threadId === thread));
    expect(resumed.params.model).toBe("gpt-5.5");
    expect(resumed.params.config.model_reasoning_effort).toBe("high");
  }, 30_000);

  test("a coordinator's other projects are writable beside the person's own, on the start and again on a resume; one that is gone refuses the Send", async () => {
    const t = setup({ config: `${CONFIG}\n[sandbox_workspace_write]\nwritable_roots = ["/opt/shared"]\n` });
    const ledger = join(t.folder, "..", "ledger");
    const website = join(t.codexHome, "..", "website"); // "Add a folder…" takes a folder in home
    for (const dir of [ledger, website]) mkdirSync(dir);
    const ledgerProject = t.store.ensureProject({ name: "ledger", root: ledger });
    const gone = t.store.ensureProject({ name: "gone", root: join(t.folder, "..", "gone") });
    const prepare = (also: unknown[]) =>
      t.launch.prepare(t.launch.target({ launch: { agent: "codex", project_id: t.project.id, also } })!, { name: "Desk", body: "A SLOW job.", resolveProject: async (root) => t.store.ensureProject({ name: "website", root }) });

    await expect(prepare([{ project_id: gone.id }])).rejects.toMatchObject({ code: "folder_missing" });
    await expect(prepare([{ project_id: "prj_none" }])).rejects.toMatchObject({ code: "project_not_found" });
    expect(() => t.launch.target({ launch: { agent: "codex", project_id: t.project.id, also: ["ledger"] } })).toThrow("to.launch.also");

    // The project it sits in, ticked again, is not a second folder; a folder added becomes a project.
    const prepared = await prepare([{ project_id: t.project.id }, { project_id: ledgerProject.id }, { folder: website }]);
    expect(prepared.launch).toMatchObject({ folder: t.folder, also_folders: [ledger, website] });
    expect(t.store.listProjects().some((p) => p.root === website)).toBe(true);

    const root = t.store.startPersonThread({ project_id: t.project.id, body: "A SLOW job.", to: prepared.to, idempotency_key: "send-also", thread_name: "Desk", launch: prepared.launch }).message;
    t.launch.begin(root);
    const roots = { "sandbox_workspace_write.writable_roots": ["/opt/shared", ledger, website] };
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.fake.rpc("thread/start")[0]!.params).toMatchObject({ cwd: t.folder, config: roots });

    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    t.store.sendReply(root.id, { words: "Go on.", idempotency_key: "reply-also" });
    const resumed = await until("resumed", () => t.fake.rpc("thread/resume").find((call) => call.params.threadId === thread));
    expect(resumed.params.config).toMatchObject(roots);
  }, 30_000);

  test("a Codex permissions profile of the person's is left alone", () => {
    expect(codexAlsoFolders('default_permissions = "mine"\n', ["/code/ledger"])).toEqual({});
    expect(codexAlsoFolders(null, undefined)).toEqual({});
  });

  test("Codex that refuses a second turn gets the reply steered into the running one", async () => {
    const t = setup({ state: { refuseSecondTurn: true } });
    const root = await t.send("A SLOW job.");
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    const reply = t.store.sendReply(root.id, { words: "Steer this in.", idempotency_key: "reply-1" }).reply!;
    await until("steered", () => t.fake.rpc("turn/steer").some((call) => JSON.stringify(call.params.input).includes("Steer this in.")));
    await until("delivered", () => t.store.message(reply.id)!.delivery);
  }, 20_000);

  test("no Codex login: the start fails with how to sign in, and the message is kept", async () => {
    // `codex login status` says signed in (To offered it), but Codex's own account read finds no login.
    const t = setup({ state: { login: "chatgpt" } });
    const target = t.launch.target({ launch: { agent: "codex", project_id: t.project.id } })!;
    const prepared = await t.launch.prepare(target, { name: "Tidy", body: "Hello", resolveProject: async () => t.project });
    t.fake.set({ login: "none" });
    const root = t.store.startPersonThread({ project_id: t.project.id, body: "Hello", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
    t.launch.begin(root);
    await until("the start failed", () => t.store.message(root.id)!.launch!.error);
    expect(t.store.message(root.id)!.launch!.error).toMatchObject({ code: "failed", text: CODEX_SIGNED_OUT });
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "failed", cause: CODEX_SIGNED_OUT });
    // A failed start: its agent reads ended (no Stop), and the thread's launch did not start.
    expect(listedLaunchAgent(t.launch.agents(), root.launch!.id)).toMatchObject({ state: "ended", live: false, stops: false });
    expect(t.launch.didNotStart(root.id)).toBe(true);
    expect(t.fake.rpc("thread/start")).toHaveLength(0);
    await until("its app-server ended", () => t.fake.starts().every((start) => !t.fake.alive(start.pid)));
  });

  test("a turn that fails is one note in the thread, with Codex's own words", async () => {
    const t = setup({ state: { failTurn: "Your access token could not be refreshed. Please log out and sign in again." } });
    const root = await t.send("Do it.");
    const note = await until("the note", () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .find((m) => m.author.kind === "agent" && m.body.startsWith("Codex's turn ended with an error:")),
    );
    expect(note.body).toBe("Codex's turn ended with an error: Your access token could not be refreshed. Please log out and sign in again.");
    expect(note.author).toMatchObject({ host: "codex", name: "Codex" });
    // Marked for the window's notification ("Codex couldn't answer").
    expect(note.turn_error).toBe(true);
  });

  test("a turn that stopped on the plan's usage limit is marked on the run line, so a banked reset can be offered there; another failure is not", async () => {
    for (const [usageLimit, marked] of [[true, "codex"], [false, undefined]] as const) {
      const t = setup({ state: { failTurn: "You've hit your usage limit.", usageLimit } });
      const root = await t.send("Do it.");
      await until("the final turn state", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id))?.state === (marked ? "waiting_limit" : "failed")));
      const run = await t.launch.runOf(root.id);
      expect([run?.usage_limit, run?.no_retry]).toEqual([marked, undefined]);
    }
  });

  test("a plan reset and capacity update together resume the original Codex delivery once without a listening window", async () => {
    const t = setup({ state: { failTurn: "You've hit your usage limit.", usageLimit: true } });
    const root = await t.send("Finish the download page.");
    const step = async () => {
      t.launch.sweep(false);
      await t.wake.sweep();
      return t.store.message(root.id)!.launch!;
    };
    await until("waiting for Codex", async () => (await step()).limit_pause?.phase === "waiting");
    expect(t.fake.turnTexts()).toHaveLength(1);
    t.fake.set({ failTurn: null, turnMs: 150 });
    const available = { at: Date.now(), windows: [{ used: 0, end: null, window: "five_hour" as const }] };
    t.launch.observeLimits("codex", available);
    await step();
    t.launch.observeLimits("codex", available);
    await until("the second delivery", async () => (await step()).limit_resumed?.wave);
    await until("Codex idle", async () => (await step(), (await t.launch.runOf(root.id)) === null));
    expect(t.fake.turnTexts()).toHaveLength(2);
    expect(t.fake.turnTexts().every(text => text.includes("Finish the download page."))).toBe(true);
    expect(t.fake.rpc("account/rateLimitResetCredit/consume")).toHaveLength(0);
  });

  test("a model refusal's note names the Codex the Inbox ran: the version and path its check found; the Inbox log has them for any failed turn", async () => {
    const refusal = "The 'gpt-6.2-astra' model is not supported when using Codex with a ChatGPT account.";
    const t = setup({ state: { failTurn: refusal, version: "codex-cli 0.165.3" } });
    const root = await t.send("Do it.");
    const note = await until("the note", () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .find((m) => m.author.kind === "agent" && m.body.startsWith("Codex's turn ended with an error:")),
    );
    const binary = join(t.fake.bin, "codex");
    expect(note.body).toBe(`Codex's turn ended with an error: ${refusal} The Inbox ran Codex 0.165.3 from ${launchNoteText(binary, 300)}; a newer Codex may support this model.`);
    expect(t.logs.some((line) => line.includes("a Codex turn ended with an error (codex 0.165.3 at ") && line.includes(binary))).toBe(true);
  });

  test("Codex upgraded in place while its app-server runs: that process's note names the version it was started from, a new process's the new one", async () => {
    const refusal = "The 'gpt-6.2-astra' model is not supported when using Codex with a ChatGPT account.";
    const t = setup({ state: { version: "codex-cli 0.165.3" } });
    const root = await t.send("Plan the move.");
    await until("the first turn ended", async () => (t.launch.sweep(true), t.fake.turnTexts().length === 1 && (await t.launch.runOf(root.id)) === null));
    const noteIn = (threadId: string) => () =>
      t.store
        .threadMessageIds(threadId)
        .map((id) => t.store.message(id)!)
        .find((m) => m.author.kind === "agent" && m.body.startsWith("Codex's turn ended with an error:"));
    // The same `codex` path is replaced by a newer version; a later check reads it (a new thread's start).
    t.fake.set({ version: "codex-cli 0.170.0", failTurn: refusal });
    const wrapper = join(t.fake.bin, "codex");
    writeFileSync(wrapper, `${readFileSync(wrapper, "utf8")}# 0.170.0\n`);
    t.clock.ahead += 60_000;
    const target = t.launch.target({ launch: { agent: "codex", project_id: t.project.id } })!;
    const prepared = await t.launch.prepare(target, { name: "Branch", body: "Look at the other branch.", resolveProject: async () => t.project });
    const other = t.store.startPersonThread({ project_id: t.project.id, body: "Look at the other branch.", to: prepared.to, idempotency_key: "send-branch", thread_name: "Branch", launch: prepared.launch }).message;
    t.launch.begin(other);
    const binary = launchNoteText(join(t.fake.bin, "codex"), 300);
    expect((await until("the new process's note", noteIn(other.id))).body).toContain(`The Inbox ran Codex 0.170.0 from ${binary};`);
    // The first thread's app-server is the one started before the upgrade.
    t.store.sendReply(root.id, { words: "Now the ledger.", idempotency_key: "reply-ledger" });
    expect((await until("the old process's note", noteIn(root.id))).body).toContain(`The Inbox ran Codex 0.165.3 from ${binary};`);
  });

  test("a model this Codex was too old for, then Codex upgraded: Try again runs the message on the upgraded Codex, in the same thread", async () => {
    const refusal = "The 'gpt-6.2-astra' model is not supported when using Codex with a ChatGPT account.";
    const t = setup({ state: { version: "codex-cli 0.165.3", failTurn: refusal } });
    const root = await t.send("Plan the move.");
    await until("the failed line", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id))?.turn_error));
    const session = t.store.message(root.id)!.to!.session;
    const old = t.fake.starts().at(-1)!.pid;
    const states = new Set<string | undefined>();
    const resumes = () => t.fake.rpc("thread/resume").filter((call) => call.params.threadId === session);
    expect(resumes()).toHaveLength(0);

    // Not upgraded: Try again goes to the same process.
    await t.retryRoute(root.launch!.id);
    await until("the second failure", async () => (t.launch.sweep(true), t.fake.turnTexts().length === 2 && (await t.launch.runOf(root.id))?.turn_error));
    expect(resumes()).toHaveLength(0);

    // The same path is replaced by a newer Codex.
    t.fake.set({ version: "codex-cli 0.170.0" });
    const wrapper = join(t.fake.bin, "codex");
    writeFileSync(wrapper, `${readFileSync(wrapper, "utf8")}# 0.170.0\n`);
    await t.retryRoute(root.launch!.id);
    await until("the line cleared", async () => {
      t.launch.sweep(true);
      const run = await t.launch.runOf(root.id);
      states.add(run?.state);
      return t.fake.turnTexts().length === 3 && run === null;
    });
    expect(resumes()).toHaveLength(1);
    const now = resumes()[0]!.pid;
    expect(now).not.toBe(old);
    expect(t.fake.rpc("turn/start").at(-1)!.pid).toBe(now);
    expect(t.fake.alive(old)).toBe(false);
    expect(t.store.message(root.id)!.to!.session).toBe(session);
    // Never read as stopped or ended on the way.
    expect(states.has("stopped")).toBe(false);
  });

  describe("while the thread moves to the upgraded Codex", () => {
    const refusal = "The 'gpt-6.2-astra' model is not supported when using Codex with a ChatGPT account.";
    /** A failed turn on the old Codex, then `codex` replaced by `version` (its file too, unless it is a shim). */
    const failed = async (options: { full?: boolean; shim?: boolean; state?: FakeCodexLaunchState } = {}) => {
      const t = setup({ ...(options.full ? { full: true } : {}), state: { version: "codex-cli 0.165.3", failTurn: refusal } });
      const osascript = join(t.fake.bin, "osascript");
      writeFileSync(osascript, "#!/bin/sh\nexit 0\n");
      chmodSync(osascript, 0o755);
      const root = await t.send("Plan the move.");
      await until("the failed line", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id))?.turn_error));
      t.fake.set({ version: "codex-cli 0.170.0", ...options.state });
      const wrapper = join(t.fake.bin, "codex");
      if (!options.shim) writeFileSync(wrapper, `${readFileSync(wrapper, "utf8")}# 0.170.0\n`);
      const path = `/api/inbox/launch/${root.launch!.id}/open`;
      const open = () => t.launch.route(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), path, "local");
      return { ...t, root, open };
    };

    for (const [when, state, event] of [
      ["its old process is ending", { exitMs: 700 }, "closing"],
      ["the new version is read", { versionMs: 500, exitMs: 1000 }, "cli"],
    ] as const) {
      test(`Open in Terminal while ${when}: no second Codex starts on the thread; the person's next reply goes on here`, async () => {
        const t = await failed({ state });
        const starts = t.fake.starts().length;
        // Past a start's first minute: from then a waiting reply starts an ended session again.
        t.clock.ahead = 120_000;
        t.store.sendReply(t.root.id, { words: "Try it now.", idempotency_key: "before-open" });
        await until("the move under way", () => t.fake.calls().some((call) => call.event === event && (call.event !== "cli" || call.argv[0] === "--version")));
        expect((await t.open())!.status).toBe(200);
        for (let i = 0; i < 25; i++) {
          t.retryNow();
          await Bun.sleep(100);
        }
        expect(t.fake.starts()).toHaveLength(starts);
        expect(t.fake.turnTexts()).toHaveLength(1);
        const session = t.store.message(t.root.id)!.to!.session;
        t.store.sendReply(t.root.id, { words: "Go on here.", idempotency_key: "after-open" });
        await until("the reply on a new process", () => (t.launch.sweep(true), t.fake.turnTexts().some((text) => text.includes("Go on here."))));
        expect(t.fake.rpc("thread/resume").at(-1)!.params.threadId).toBe(session);
      }, 20_000);
    }

    test("Terminal does not open while a delivery was cut off, two replies waiting: both go on here by themselves, in order, each once", async () => {
      const t = await failed({ state: { exitMs: 700 } });
      writeFileSync(join(t.fake.bin, "osascript"), "#!/bin/sh\nexit 1\n");
      t.clock.ahead = 120_000;
      t.store.sendReply(t.root.id, { words: "Try it now.", idempotency_key: "cut-1" });
      await until("the move under way", () => t.fake.calls().some((call) => call.event === "closing"));
      t.store.sendReply(t.root.id, { words: "And the tests.", idempotency_key: "cut-2" });
      const refused = await t.open().then((response) => response!.status, (error: { code?: string }) => error.code);
      expect(refused).not.toBe(200);
      // The engine's own timer (launch.sweep) but no wake look by hand, and no clock moved past a retry's wait.
      const texts = () => t.fake.turnTexts().join("\n");
      await until("both delivered", () => (t.launch.sweep(true), texts().includes("Try it now.") && texts().includes("And the tests.")));
      await Bun.sleep(300);
      const all = texts();
      expect(all.split("Try it now.")).toHaveLength(2);
      expect(all.split("And the tests.")).toHaveLength(2);
      expect(all.indexOf("Try it now.")).toBeLessThan(all.indexOf("And the tests."));
    }, 20_000);

    test("Terminal does not open: the reply that waited goes on here by itself", async () => {
      const t = await failed({ state: { exitMs: 700 } });
      writeFileSync(join(t.fake.bin, "osascript"), "#!/bin/sh\nexit 1\n");
      t.clock.ahead = 120_000;
      t.store.sendReply(t.root.id, { words: "Try it now.", idempotency_key: "before-open" });
      await until("the move under way", () => t.fake.calls().some((call) => call.event === "closing"));
      const refused = await t.open().then((response) => response!.status, (error: { code?: string }) => error.code);
      expect(refused).not.toBe(200);
      await until("the reply delivered", () => (t.retryNow(), t.fake.turnTexts().some((text) => text.includes("Try it now."))));
    }, 20_000);

    test("a reply written during the move goes in after the one that waited, each once", async () => {
      const t = await failed({ state: { exitMs: 700 } });
      t.clock.ahead = 120_000;
      t.store.sendReply(t.root.id, { words: "Try it now.", idempotency_key: "first" });
      await until("the move under way", () => t.fake.calls().some((call) => call.event === "closing"));
      t.store.sendReply(t.root.id, { words: "And the tests.", idempotency_key: "second" });
      const texts = () => t.fake.turnTexts().slice(1).join("\n");
      await until("both delivered", () => (t.retryNow(), texts().includes("Try it now.") && texts().includes("And the tests.")));
      await Bun.sleep(500);
      expect([texts().split("Try it now.").length, texts().split("And the tests.").length]).toEqual([2, 2]);
      expect(texts().indexOf("Try it now.")).toBeLessThan(texts().indexOf("And the tests."));
    }, 20_000);

    for (const press of ["Open in Terminal", "Stop"] as const) {
      test(`${press} during the move with two replies waiting, then the person writes at once: all three go in, in order, each once`, async () => {
        const t = await failed({ state: { exitMs: 700 } });
        t.clock.ahead = 120_000;
        t.store.sendReply(t.root.id, { words: "Try it now.", idempotency_key: "first" });
        await until("the move under way", () => t.fake.calls().some((call) => call.event === "closing"));
        t.store.sendReply(t.root.id, { words: "And the tests.", idempotency_key: "second" });
        if (press === "Stop") await t.stopRoute(t.root.launch!.id);
        else expect((await t.open())!.status).toBe(200);
        await Bun.sleep(1_500);
        // Within the half minute a failed delivery waits before it is tried again: no clock moves on here.
        t.store.sendReply(t.root.id, { words: "Go on here.", idempotency_key: "third" });
        const texts = () => t.fake.turnTexts().slice(1).join("\n");
        await until("all three delivered", () => (t.launch.sweep(true), void t.wake.sweep(), ["Try it now.", "And the tests.", "Go on here."].every((w) => texts().includes(w))));
        await Bun.sleep(500);
        const words = ["Try it now.", "And the tests.", "Go on here."];
        expect(words.map((w) => texts().split(w).length - 1)).toEqual([1, 1, 1]);
        expect(words.map((w) => texts().indexOf(w))).toEqual([...words.map((w) => texts().indexOf(w))].sort((a, b) => a - b));
      }, 25_000);
    }

    test("Stop pressed while Terminal is slow to open, which then fails: it stays stopped, and what waited waits for the next reply", async () => {
      const t = await failed({ state: { exitMs: 700 } });
      const pressed = join(t.fake.bin, "osascript-ran");
      writeFileSync(join(t.fake.bin, "osascript"), `#!/bin/sh\ntouch "${pressed}"\nsleep 3\nexit 1\n`);
      t.clock.ahead = 120_000;
      t.store.sendReply(t.root.id, { words: "Try it now.", idempotency_key: "before-open" });
      await until("the move under way", () => t.fake.calls().some((call) => call.event === "closing"));
      const opened = t.open().then((response) => response!.status, (error: { code?: string }) => error.code);
      await until("Terminal asked", () => existsSync(pressed));
      await t.launch.stopThread(t.root.thread_id);
      expect(await opened).not.toBe(200);
      const starts = t.fake.starts().length;
      for (let i = 0; i < 25; i++) {
        t.retryNow();
        await Bun.sleep(100);
      }
      expect(t.fake.starts()).toHaveLength(starts);
      expect(t.fake.turnTexts()).toHaveLength(1);
      t.store.sendReply(t.root.id, { words: "Go on here.", idempotency_key: "after-stop" });
      await until("the next reply starts it", () => (t.retryNow(), t.launch.sweep(true), t.fake.turnTexts().some((text) => text.includes("Go on here."))));
    }, 25_000);

    test("the model is refused again: the note names the upgraded version, and the next Try again stays on that process", async () => {
      const t = await failed({ state: { failTurn: refusal } });
      const notes = () => t.store.threadMessageIds(t.root.id).map((id) => t.store.message(id)!).filter((m) => m.author.kind === "agent").map((m) => m.body);
      await t.retryRoute(t.root.launch!.id);
      await until("the second refusal", async () => (t.launch.sweep(true), notes().length === 2 && (await t.launch.runOf(t.root.id))?.turn_error));
      expect(notes()[1]).toContain("The Inbox ran Codex 0.170.0 from ");
      await t.retryRoute(t.root.launch!.id);
      await until("the third turn", () => (t.launch.sweep(true), t.fake.turnTexts().length === 3));
      expect(t.fake.rpc("thread/resume")).toHaveLength(1);
    });

    test("an upgrade behind a shim (its file unchanged) is seen at once", async () => {
      const t = await failed({ shim: true });
      await t.retryRoute(t.root.launch!.id);
      await until("the second turn", () => (t.launch.sweep(true), t.fake.turnTexts().length === 2));
      expect(t.fake.rpc("thread/resume")).toHaveLength(1);
    });

    test("the upgraded Codex refuses full permissions: the record stops saying Full permissions", async () => {
      const t = await failed({ full: true, state: { refuseNever: true } });
      expect(t.store.message(t.root.id)!.launch!.full_permissions).toBe(true);
      await t.retryRoute(t.root.launch!.id);
      await until("the second turn", () => (t.launch.sweep(true), t.fake.turnTexts().length === 2));
      expect(t.store.message(t.root.id)!.launch!.full_permissions).toBeUndefined();
    });
  });

  test("Open in Terminal from another computer or a phone never takes a Codex session from the Inbox: refused, and its process goes on", async () => {
    const t = setup();
    const osascript = join(t.fake.bin, "osascript");
    writeFileSync(osascript, `#!/bin/sh\ntouch '${osascript}.ran'\n`);
    chmodSync(osascript, 0o755);
    const root = await t.send("Plan the move.");
    await until("the first turn over", async () => (t.launch.sweep(true), t.fake.turnTexts().length === 1 && (await t.launch.runOf(root.id)) === null));
    const path = `/api/inbox/launch/${root.launch!.id}/open`;
    const press = (via: string, door: { platform: string; window: boolean } | null) =>
      t.launch.route(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }), path, via, door);
    for (const answer of [await press("tailnet", null), await press("local", { platform: "machine", window: true })]) {
      expect([answer!.status, ((await answer!.json()) as { code: string }).code]).toEqual([403, "owner_only"]);
    }
    expect(existsSync(`${osascript}.ran`)).toBe(false);
    expect(t.fake.alive(t.fake.starts().at(-1)!.pid)).toBe(true);
  });

  test("a reply written just after Open in Terminal, while Codex still ends, goes on here without another word", async () => {
    const t = setup({ state: { exitMs: 1500 } });
    const osascript = join(t.fake.bin, "osascript");
    writeFileSync(osascript, "#!/bin/sh\nexit 0\n");
    chmodSync(osascript, 0o755);
    const root = await t.send("Plan the move.");
    await until("the first turn over", async () => (t.launch.sweep(true), t.fake.turnTexts().length === 1 && (await t.launch.runOf(root.id)) === null));
    t.clock.ahead = 120_000;
    const path = `/api/inbox/launch/${root.launch!.id}/open`;
    const opened = await t.launch.route(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), path, "local");
    expect(opened!.status).toBe(200);
    await Bun.sleep(200);
    t.store.sendReply(root.id, { words: "And the tests.", idempotency_key: "after-press" });
    await until("the reply delivered", () => (t.retryNow(), t.fake.turnTexts().some((text) => text.includes("And the tests."))));
  }, 20_000);

  test("a coordinator's stop of an agent whose last turn failed ends its process; the list reads it failed, then stopped", async () => {
    const t = setup({ state: { failTurn: "You've hit your usage limit." } });
    const root = await t.send("Plan the move.");
    await until("the failed line", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id))?.turn_error));
    const pid = t.fake.starts().at(-1)!.pid;
    expect([agentFailed(t.launch.threadRun(root.thread_id)), agentStopped(t.launch.threadRun(root.thread_id))]).toEqual([true, false]);
    expect(await t.launch.stopThread(root.thread_id)).toMatchObject({ state: "stopped" });
    await until("its process ended", () => !t.fake.alive(pid));
    expect([agentFailed(t.launch.threadRun(root.thread_id)), agentStopped(t.launch.threadRun(root.thread_id))]).toEqual([false, true]);
  });

  test("another failed turn's note says nothing of which Codex ran; the Inbox log still names it", async () => {
    const t = setup({ state: { failTurn: "You've hit your usage limit.", version: "codex-cli 0.165.3" } });
    const root = await t.send("Do it.");
    const note = await until("the note", () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .find((m) => m.author.kind === "agent" && m.body.startsWith("Codex's turn ended with an error:")),
    );
    expect(note.body).toBe("Codex's turn ended with an error: You've hit your usage limit.");
    expect(t.logs.some((line) => line.includes("(codex 0.165.3 at ") && line.includes(join(t.fake.bin, "codex")))).toBe(true);
  });

  test("a failed turn makes the run line \"couldn't answer\" (one note, however often swept), the coordinator's watch reads it as failed, and the next good turn clears it", async () => {
    const t = setup({ state: { failTurn: "You've hit your usage limit." } });
    const root = await t.send("Do it.");
    const notes = () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .filter((m) => m.author.kind === "agent");
    await until("the note", () => notes().length > 0);
    for (let i = 0; i < 3; i++) t.launch.sweep(i % 2 === 0);
    const run = (await t.launch.runOf(root.id))!;
    expect(run).toMatchObject({ state: "failed", turn_error: true });
    expect(notes().map((m) => m.body)).toEqual(["Codex's turn ended with an error: You've hit your usage limit."]);
    expect(coordinatorWatchStateOf(root.thread_id, run)).toBe("failed");
    // Its app-server runs on, though it never called an Inbox MCP tool (no live session names it): listed live and
    // idle with Stop, a reply goes to it, and no Ship or Reviews reader takes it for a start that failed.
    expect(listedLaunchAgent(t.launch.agents(), root.launch!.id)).toMatchObject({ state: "idle", live: true, stops: true, launch: { run: "failed", turn_error: true } });
    expect(t.launch.resumes(root.id, t.store.message(root.id)!.to!.session)).toBe(true);
    expect(t.launch.didNotStart(root.id)).toBe(false);

    // The next turn ends well: the line goes, the note stays.
    t.fake.set({});
    const good = t.store.sendReply(root.id, { words: "Try once more.", idempotency_key: "reply-good" }).reply!;
    await until("the good turn went in", () => t.fake.turnTexts().some((text) => text.includes("Try once more.")));
    await until("the reply marked delivered", () => t.store.message(good.id)!.delivery);
    await until("the line cleared", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
    expect(notes()).toHaveLength(1);
  });

  test("Try again after a failed turn for the person's message: that message goes in once more as one turn, then the line clears", async () => {
    const t = setup();
    const root = await t.send("Plan the move.");
    await until("the first turn ended", async () => (t.launch.sweep(true), t.fake.turnTexts().length === 1 && (await t.launch.runOf(root.id)) === null));
    // The person's reply, whose turn fails.
    t.fake.set({ failTurn: "You've hit your usage limit." });
    const reply = t.store.sendReply(root.id, { words: "Now the ledger.", idempotency_key: "reply-ledger" }).reply!;
    const run = await until("the failed line", async () => (t.launch.sweep(true), ((await t.launch.runOf(root.id))?.turn_error ? await t.launch.runOf(root.id) : null)));
    expect(run).toMatchObject({ state: "failed", turn_error: true });
    expect(run!.no_retry).toBeUndefined();
    await until("the reply marked delivered", () => t.store.message(reply.id)!.delivery);

    t.fake.set({});
    const pressed = (await (await t.retryRoute(root.launch!.id))!.json()) as { run: { state: string } | null };
    expect(pressed.run?.state).not.toBe("failed");
    const carrying = () => t.fake.turnTexts().filter((text) => text.includes("Now the ledger."));
    await until("the reply went in again", () => carrying().length === 2);
    await until("the line cleared", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
    for (let i = 0; i < 3; i++) t.launch.sweep(true);
    await Bun.sleep(300);
    // Exactly one new turn, and it carried that reply: never the root the agent had already answered.
    expect(t.fake.turnTexts()).toHaveLength(3);
    expect(carrying()).toHaveLength(2);
    expect(t.fake.turnTexts().filter((text) => text.includes("Plan the move."))).toHaveLength(1);
  });

  test("a turn that fails as it starts (its end read before turn/start's answer): the line is \"couldn't answer\" for that message, never stuck working, and Try again sends it", async () => {
    const t = setup();
    const root = await t.send("Plan the move.");
    await until("the first turn ended", async () => (t.launch.sweep(true), t.fake.turnTexts().length === 1 && (await t.launch.runOf(root.id)) === null));
    t.fake.set({ failTurn: "You've hit your usage limit.", failAtOnce: true });
    const reply = t.store.sendReply(root.id, { words: "Now the ledger.", idempotency_key: "reply-ledger" }).reply!;
    await until("the reply marked delivered", () => t.store.message(reply.id)!.delivery);
    const run = await until("the failed line", async () => (t.launch.sweep(true), ((await t.launch.runOf(root.id))?.turn_error ? await t.launch.runOf(root.id) : null)));
    expect(run).toMatchObject({ state: "failed", turn_error: true });
    expect(run!.no_retry).toBeUndefined();

    t.fake.set({});
    await t.retryRoute(root.launch!.id);
    await until("the reply went in again", () => t.fake.turnTexts().filter((text) => text.includes("Now the ledger.")).length === 2);
    await until("the line cleared", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
  });

  for (const what of ["a Ship note", "another thread's message"] as const) {
    test(`a failed turn for ${what}: the line offers no Try again, and a press sends nothing again`, async () => {
      const t = setup();
      const root = await t.send("Plan the move.");
      const session = await until("the thread", () => t.store.message(root.id)!.to?.session.startsWith("launch:") === false && t.store.message(root.id)!.to!.session);
      await until("the first turn ended", async () => (t.launch.sweep(true), t.fake.turnTexts().length === 1 && (await t.launch.runOf(root.id)) === null));
      t.fake.set({ failTurn: "You've hit your usage limit." });
      const to = t.store.message(root.id)!.to!;
      const item =
        what === "a Ship note"
          ? t.store.tellShip(root.thread_id, { body: "The PR's checks failed.", to, ship_note: { ship: "shp_1", kind: "watch" } })!
          : t.store.startPersonThread({ project_id: t.project.id, body: "Look at the other branch.", to, idempotency_key: "other-thread", thread_name: "Other" }).message;
      await until("the item went in", () => t.store.message(item.id)!.delivery?.session === session);
      const run = await until("the failed line", async () => (t.launch.sweep(true), ((await t.launch.runOf(root.id))?.turn_error ? await t.launch.runOf(root.id) : null)));
      expect(run).toMatchObject({ state: "failed", turn_error: true, no_retry: true });

      // An older window still showing Try again: nothing goes in again, and the line stays as it was.
      t.fake.set({});
      const pressed = (await (await t.retryRoute(root.launch!.id))!.json()) as { run: { state: string; no_retry?: boolean } | null };
      expect(pressed.run).toMatchObject({ state: "failed", no_retry: true });
      await Bun.sleep(300);
      t.launch.sweep(true);
      expect(t.fake.turnTexts()).toHaveLength(2);
      expect(t.store.message(root.id)!.delivery?.session).toBe(session);
    });
  }

  test("an approval is the permission card, and Allow once answers accept", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE this.");
    const question = await until("the card", () => {
      const ids = t.store.threadMessageIds(root.id);
      const id = ids.find((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
      return id ? t.store.questionsOf(id)[0]! && { id, q: t.store.questionsOf(id)[0]! } : null;
    });
    expect(question.q.choices.map((c) => c.label)).toEqual(["Allow once", "Allow `touch approved.txt` for this session", "Deny"]);
    const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] };
    const saved = t.store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(question.id, { idempotency_key: "answer-1", questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
    t.launch.sweep(true);
    await until("Codex got accept", () => {
      t.launch.sweep(true);
      return t.fake.calls().some((call) => call.event === "answer" && call.method === "item/commandExecution/requestApproval" && JSON.stringify(call.result) === JSON.stringify({ decision: "accept" }));
    });
  });

  const elicitAnswers = (t: ReturnType<typeof setup>) =>
    t.fake.calls().flatMap((call) => (call.event === "answer" && call.method === "mcpServer/elicitation/request" ? [call.result as { action: string }] : []));
  const notesOf = (t: ReturnType<typeof setup>, root: { id: string }) =>
    t.store.threadMessageIds(root.id).map((id) => t.store.message(id)!).filter((m) => m.author.kind === "agent").map((m) => m.body);

  test("the Inbox's own tools never ask: the thread's config approves them, and Codex's ask for one is accepted while another server's is cancelled", async () => {
    const t = setup();
    const root = await t.send("Run ELICIT:plannotator-inbox now.");
    await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    const [started] = t.fake.rpc("thread/start");
    expect(started!.params.config["mcp_servers.plannotator-inbox.default_tools_approval_mode"]).toBe("approve");
    // Codex runs a turn without the tools of a server that is slow to connect, unless it is required.
    expect(started!.params.config["mcp_servers.plannotator-inbox.required"]).toBe(true);
    await until("the Inbox tool's ask accepted", () => elicitAnswers(t).length === 1);
    expect(elicitAnswers(t)).toEqual([{ action: "accept", content: {} }]);
    // Accepted without a note or a card in the thread.
    expect(notesOf(t, root)).toEqual([]);

    await until("the first turn over", async () => (await t.launch.runOf(root.id))?.state !== "working");
    t.store.sendReply(root.id, { words: "Then ELICIT:github too.", idempotency_key: "reply-1" });
    await until("the other server's ask answered", () => elicitAnswers(t).length === 2);
    expect(elicitAnswers(t)[1]).toEqual({ action: "cancel", content: null });
    await until("its note", () => notesOf(t, root).some((body) => body.includes("answered Cancel")));
  }, 20_000);

  test("full permissions never set: Codex starts with its own approvals and sandbox, and the thread is not Full permissions", async () => {
    const t = setup();
    const root = await t.send("Tidy the readme.");
    await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    const [started] = t.fake.rpc("thread/start");
    expect(started!.params.approvalPolicy).toBeUndefined();
    expect(started!.params.sandbox).toBeUndefined();
    expect(t.store.message(root.id)!.launch!.full_permissions).toBeUndefined();
  });

  test("full permissions on: approvals never and no sandbox on thread/start and again on thread/resume; the thread is Full permissions", async () => {
    const t = setup({ full: true });
    const root = await t.send("First SLOW job.");
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.launch!.full_permissions).toBe(true);
    const [started] = t.fake.rpc("thread/start");
    expect(started!.params).toMatchObject({ approvalPolicy: "never", sandbox: "danger-full-access" });
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    await until("the app-server ended", () => !t.fake.alive(t.fake.starts()[0]!.pid));
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-1" });
    const resumed = await until("resumed", () => t.fake.rpc("thread/resume").find((call) => call.params.threadId === thread));
    expect(resumed.params).toMatchObject({ approvalPolicy: "never", sandbox: "danger-full-access" });
  }, 30_000);

  test("a Codex that refuses full permissions starts anyway, in the person's own settings: recorded not full, and a note says why", async () => {
    const t = setup({ full: true, state: { refuseNever: true } });
    const root = await t.send("Tidy the readme.");
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    const starts = t.fake.rpc("thread/start");
    const key = "mcp_servers.plannotator-inbox.default_tools_approval_mode";
    // Full permissions with the tools' approval, then full permissions alone, then the tools' approval alone.
    expect(starts.map((call) => [call.params.approvalPolicy ?? null, call.params.config?.[key] ?? null])).toEqual([
      ["never", "approve"],
      ["never", null],
      [null, "approve"],
    ]);
    // The start that went: Codex's own approvals and sandbox.
    expect(starts[2]!.params.sandbox).toBeUndefined();
    expect(t.store.message(root.id)!.to).toEqual({ host: "codex", session: thread });
    expect(t.store.message(root.id)!.launch!.error ?? null).toBeNull();
    expect(t.store.message(root.id)!.launch!.full_permissions).toBeUndefined();
    expect(notesOf(t, root)).toEqual(["Codex didn't accept full permissions here (“approval policy never is not allowed here”), so it started with your own Codex settings."]);
    await until("the root went in as a turn", () => t.fake.turnTexts().some((text) => text.includes("Tidy the readme.")));
  });

  test("a Codex that refuses only the Inbox tools' approval still starts with full permissions: no note, recorded full", async () => {
    const t = setup({ full: true, state: { refuseToolsApproval: true } });
    const root = await t.send("Tidy the readme.");
    await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    const key = "mcp_servers.plannotator-inbox.default_tools_approval_mode";
    const starts = t.fake.rpc("thread/start");
    expect(starts.map((call) => [call.params.approvalPolicy ?? null, call.params.config?.[key] ?? null])).toEqual([
      ["never", "approve"],
      ["never", null],
    ]);
    expect(starts[1]!.params.sandbox).toBe("danger-full-access");
    expect(t.store.message(root.id)!.launch!.full_permissions).toBe(true);
    await until("the root went in as a turn", () => t.fake.turnTexts().some((text) => text.includes("Tidy the readme.")));
    expect(notesOf(t, root)).toEqual([]);
  });

  test("a Codex that refuses full permissions and the Inbox tools' approval: the tools' approval dropped first, then full permissions, then both", async () => {
    const t = setup({ full: true, state: { refuseNever: true, refuseToolsApproval: true } });
    const root = await t.send("Tidy the readme.");
    await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    const key = "mcp_servers.plannotator-inbox.default_tools_approval_mode";
    expect(t.fake.rpc("thread/start").map((call) => [call.params.approvalPolicy ?? null, call.params.config?.[key] ?? null])).toEqual([
      ["never", "approve"],
      ["never", null],
      [null, "approve"],
      [null, null],
    ]);
    expect(t.store.message(root.id)!.launch!.full_permissions).toBeUndefined();
    expect(notesOf(t, root)).toHaveLength(1);
  });

  test("a Codex that takes full permissions at the start but refuses them on a resume: one note across resumes, and the launch is recorded not full", async () => {
    const t = setup({ full: true });
    const root = await t.send("Tidy the readme.");
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.launch!.full_permissions).toBe(true);
    const resumeOnce = async (n: number) => {
      await until("the turn over", async () => (await t.launch.runOf(root.id))?.state !== "working");
      const pid = t.fake.starts().at(-1)!.pid;
      await t.stopRoute(t.store.message(root.id)!.launch!.id);
      await until("the app-server ended", () => !t.fake.alive(pid));
      t.store.sendReply(root.id, { words: `Please go on (${n}).`, idempotency_key: `reply-${n}` });
      await until("resumed", () => t.fake.turnTexts().some((text) => text.includes(`Please go on (${n}).`)), 15_000);
    };
    // A company policy now forbids `never`.
    t.fake.set({ refuseNever: true });
    await resumeOnce(1);
    await until("recorded not full", () => t.store.message(root.id)!.launch!.full_permissions === undefined);
    await resumeOnce(2);
    const resumes = t.fake.rpc("thread/resume").filter((call) => call.params.threadId === thread);
    // The first resume asked for full permissions (with the tools' approval, then alone) and then without; the second never asked again.
    expect(resumes.map((call) => call.params.approvalPolicy ?? null)).toEqual(["never", "never", null, null]);
    expect(notesOf(t, root).filter((body) => body.startsWith("Codex didn't accept full permissions"))).toHaveLength(1);
    expect(t.store.message(root.id)!.launch!.full_permissions).toBeUndefined();
  }, 40_000);

  test("a resume where Codex refuses only the Inbox tools' approval stays full: no note, still recorded full", async () => {
    const t = setup({ full: true });
    const root = await t.send("Tidy the readme.");
    const thread = await until("the thread", () => t.store.message(root.id)!.launch!.session_ref);
    await until("the turn over", async () => (await t.launch.runOf(root.id))?.state !== "working");
    const pid = t.fake.starts().at(-1)!.pid;
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    await until("the app-server ended", () => !t.fake.alive(pid));
    // An older Codex now: it does not know the tools' approval key.
    t.fake.set({ refuseToolsApproval: true });
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-1" });
    await until("resumed", () => t.fake.turnTexts().some((text) => text.includes("Please go on.")), 15_000);
    const key = "mcp_servers.plannotator-inbox.default_tools_approval_mode";
    const resumes = t.fake.rpc("thread/resume").filter((call) => call.params.threadId === thread);
    // Full permissions with the tools' approval, then full permissions alone: that one went.
    expect(resumes.map((call) => [call.params.approvalPolicy ?? null, call.params.config?.[key] ?? null])).toEqual([
      ["never", "approve"],
      ["never", null],
    ]);
    expect(resumes[1]!.params.sandbox).toBe("danger-full-access");
    expect(t.store.message(root.id)!.launch!.full_permissions).toBe(true);
    expect(notesOf(t, root)).toEqual([]);
  }, 40_000);
});

describe("Codex host pieces", () => {
  test("a model refusal names the Codex that ran only when its version and path are known, whole after a long error", () => {
    const refusal = "The 'gpt-6.2-astra' model is not supported when using Codex with a ChatGPT account.";
    const ran = { path: "/usr/local/bin/codex", version: "0.165.0" };
    const sentence = " The Inbox ran Codex 0.165.0 from /usr/local/bin/codex; a newer Codex may support this model.";
    expect(codexTurnErrorNote(refusal, ran)).toBe(`Codex's turn ended with an error: ${refusal}${sentence}`);
    expect(codexTurnErrorNote("400 Bad Request: MODEL IS NOT SUPPORTED", ran)).toBe(`Codex's turn ended with an error: 400 Bad Request: MODEL IS NOT SUPPORTED.${sentence}`);
    // Unknown version or path: nothing is added.
    expect(codexTurnErrorNote(refusal, { path: ran.path, version: null })).toBe(`Codex's turn ended with an error: ${refusal}`);
    expect(codexTurnErrorNote(refusal, null)).toBe(`Codex's turn ended with an error: ${refusal}`);
    expect(codexTurnErrorNote(refusal, { path: "", version: "0.165.0" })).toBe(`Codex's turn ended with an error: ${refusal}`);
    // Another error: nothing is added.
    expect(codexTurnErrorNote("You've hit your usage limit.", ran)).toBe("Codex's turn ended with an error: You've hit your usage limit.");
    // A long error is cut as before; the sentence follows it whole.
    const long = codexTurnErrorNote(`${refusal} ${"Details follow here. ".repeat(40)}`, ran);
    expect(long.endsWith(`…${sentence}`)).toBe(true);
  });

  test("the spawn env keeps the person's names and drops Plannotator's and an outer Codex thread's", () => {
    expect(codexSpawnEnv({ PATH: "/bin", CODEX_HOME: "/h/.codex", CODEX_THREAD_ID: "t", CODEX_SANDBOX: "seatbelt", PLANNOTATOR_PORT: "1", OPENAI_API_KEY: "k" }, "/data")).toEqual({
      PATH: "/bin",
      CODEX_HOME: "/h/.codex",
      OPENAI_API_KEY: "k",
      PLANNOTATOR_DATA_DIR: "/data",
    });
    expect(codexSpawnEnv({ PATH: "/bin" }, null)).toEqual({ PATH: "/bin" });
  });

  test("trust is passed in memory only where Codex itself would write it", () => {
    const writes = 'sandbox_mode = "workspace-write"\n';
    expect(codexWritesTrust(writes)).toBe(true);
    expect(codexWritesTrust("")).toBe(false);
    expect(codexTrustOverride(writes, "/p", "/p", null, true)).toEqual({ projects: { "/p": { trust_level: "trusted" } } });
    // The person's own decision stands, trusted or not.
    expect(codexTrustOverride(`${writes}[projects."/p"]\ntrust_level = "untrusted"\n`, "/p", "/p", null, true)).toEqual({});
    expect(codexTrustOverride(`${writes}[projects."/repo"]\ntrust_level = "trusted"\n`, "/repo/sub", "/repo/sub", "/repo", true)).toEqual({});
    expect(codexTrustOverride("", "/p", "/p", null, false)).toEqual({});
  });

  test("codex login status is signed out only when it says so", () => {
    expect(codexLoginStatusSignedOut({ exitCode: 1, stdout: "", stderr: "Not logged in\n" })).toBe(true);
    expect(codexLoginStatusSignedOut({ exitCode: 0, stdout: "", stderr: "Logged in using ChatGPT\n" })).toBe(false);
    expect(codexLoginStatusSignedOut({ exitCode: 1, stdout: "", stderr: "Error checking login status: boom\n" })).toBe(false);
  });
});

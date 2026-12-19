/**
 * Mistral Vibe through the real launch engine (inbox-launch.ts with its own hosts) and the real Vibe wake
 * (inbox-vibe-wake.ts), against the fake `vibe-acp` (tests/helpers/fake-vibe-launch.ts), never the real one. What each
 * test guards: To offers Vibe only with a new enough `vibe-acp` there; a Send starts one `vibe-acp` in the project's
 * folder with the person's env, makes a session there with the Inbox MCP server named for the Inbox's own session id,
 * and puts the root in as its first turn; a reply during a turn waits for it and is not recorded delivered until it
 * goes in (never a second prompt at once, never lost to a Stop); Stop cancels the turn and ends the process, and the
 * next reply loads the session again with the same identity; the model pick rides the process env, never a config write; no API key is a clear line; a failed turn
 * is a note; an approval is the permission card, but the Inbox's own tool, and every approval of a launch with full
 * permissions, is allowed once with no card; a turn is silent only with nothing written and no tool call open for 10
 * min. No Inbox server is started.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { coordinatorWatchStateOf } from "../../tests/helpers/coordinator-watch-state";
import { listedLaunchAgent } from "../../tests/helpers/launch-agents-listed";
import { installFakeVibeLaunch, type FakeVibeLaunchState } from "../../tests/helpers/fake-vibe-launch";
import { createInboxLaunch } from "./inbox-launch";
import { VIBE_SIGNED_OUT, vibeInboxMcpServer, vibeSpawnEnv, vibeStopNote } from "./inbox-launch-vibe";
import { VIBE_DECLINED_NOTE, vibeDecision } from "./inbox-launch-vibe-permission";
import { createInboxVibeWake } from "./inbox-vibe-wake";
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

function setup(options: { state?: FakeVibeLaunchState; withVibe?: boolean; fullPermissions?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-vibe-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  const vibeHome = join(home, ".vibe");
  for (const dir of [home, dataDir, folder, vibeHome]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, ...(options.fullPermissions !== undefined ? { fullPermissions: options.fullPermissions } : {}) } }));
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  const fake = installFakeVibeLaunch(join(root, "fake"), options.state ?? {});
  const bin = options.withVibe === false ? join(root, "empty-bin") : fake.bin;
  mkdirSync(bin, { recursive: true });
  const path = `${bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake vibe-acp)
  });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  const launch = createInboxLaunch({
    store,
    // Vibe has no bridge poll: its host's own process is what is live.
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    // The login shell: the person's VIBE_HOME, a name of its own, an outer Vibe shell's markers, Plannotator's own names.
    loginEnv: async () => ({ HOME: home, PATH: path, VIBE_HOME: vibeHome, LOGIN_ONLY: "from-login", VIBE_SESSION: "1", VIBE_CLI: "rust", PLANNOTATOR_PORT: "1", PLANNOTATOR_TEST_SANDBOX: "1" }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["/opt/plannotator"],
  });
  cleanup.push(() => launch.stop());
  const launched = () =>
    new Set(
      store
        .launchedRoots()
        .filter((m) => m.launch?.agent === "mistral-vibe" && !m.launch.deleted_at && m.to?.host === "mistral-vibe")
        .map((m) => m.to!.session),
    );
  const wake = createInboxVibeWake({
    store,
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
    deliver: (session, text, item) => launch.deliver("mistral-vibe", session, text, item),
    launched,
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const sendWith = async (body: string, choice: { model?: string } = {}) => {
    const target = launch.target({ launch: { agent: "mistral-vibe", project_id: project.id, ...choice } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(message);
    return message;
  };
  const stopRoute = (launchId: string) =>
    launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/stop`, "local");
  /** The session processes, in the project's folder (the model list's throwaway `vibe-acp` runs in home). */
  const starts = () => fake.starts().filter((start) => start.cwd === folder);
  const rpc = (method: string) => {
    const pids = new Set(starts().map((start) => start.pid));
    return fake.rpc(method).filter((call) => pids.has(call.pid));
  };
  const retryRoute = (launchId: string) =>
    launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/retry`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/retry`, "local");
  return { store, project, folder, dataDir, vibeHome, fake, starts, rpc, launch, wake, send: (body: string) => sendWith(body), sendWith, stopRoute, retryRoute };
}

describe("Mistral Vibe through the launch engine, against the fake vibe-acp", () => {
  test("To offers Vibe only once a new enough vibe-acp is there", async () => {
    const ready = setup();
    expect((await ready.launch.composeBlock())!.agents.map((a) => a.agent)).toContain("mistral-vibe");

    const missing = setup({ withVibe: false });
    const block = (await missing.launch.composeBlock())!;
    expect(block.agents.map((a) => a.agent)).not.toContain("mistral-vibe");
    expect(block.not_ready).toContainEqual({ agent: "mistral-vibe", name: "Vibe", code: "missing" });

    const old = setup({ state: { version: "vibe-acp 3.0.0" } });
    expect((await old.launch.composeBlock())!.not_ready).toContainEqual({ agent: "mistral-vibe", name: "Vibe", code: "too_old" });
  });

  test("Send starts vibe-acp in the folder with the person's env, makes a session with the Inbox MCP server named for it, and the root is its first turn", async () => {
    const t = setup();
    const root = await t.send("Tidy the readme.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const to = t.store.message(root.id)!.to!;
    expect(to.host).toBe("mistral-vibe");
    // The Inbox's own id for the session, not Vibe's: the MCP server names it.
    expect(to.session).not.toBe(ref);
    expect(t.store.message(root.id)!.launch!.session).toBe(to.session);

    const [start] = t.starts();
    expect(start!.cwd).toBe(t.folder);
    expect(start!.env).toMatchObject({ VIBE_HOME: t.vibeHome, LOGIN_ONLY: "from-login" });
    for (const name of ["VIBE_SESSION", "VIBE_CLI", "PLANNOTATOR_PORT", "VIBE_ACTIVE_MODEL"]) expect(start!.env[name]).toBeUndefined();

    const [made] = t.rpc("session/new");
    expect(made!.params.cwd).toBe(t.folder);
    expect(made!.params.mcpServers).toEqual([
      { name: "plannotator-inbox", command: "/opt/plannotator", args: ["inbox", "mcp"], env: [{ name: "PLANNOTATOR_VIBE_SESSION", value: to.session }, { name: "PLANNOTATOR_DATA_DIR", value: t.dataDir }] },
    ]);
    // Nothing that would write the person's config.toml.
    expect(t.rpc("session/set_config_option")).toHaveLength(0);

    await until("the root went in as a turn", () => t.fake.promptTexts().some((text) => text.includes("Tidy the readme.")));
    await until("the root marked delivered to that session", () => t.store.message(root.id)!.delivery);
    expect(t.store.message(root.id)!.delivery).toMatchObject({ host: "mistral-vibe", session: to.session });
    expect(t.rpc("session/prompt")[0]!.params.sessionId).toBe(ref);
  });

  test("a reply during a turn waits for it, undelivered; Stop cancels the turn and keeps the reply; the next reply loads the session with the same identity and both go in", async () => {
    const t = setup();
    const root = await t.send("First SLOW job.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const session = t.store.message(root.id)!.to!.session;
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");

    const one = t.store.sendReply(root.id, { words: "Also check the tests.", idempotency_key: "reply-1" }).reply!;
    await Bun.sleep(500);
    // It waits for the running turn: never a second prompt at once (the fake refuses one), and not delivered yet.
    expect(t.rpc("session/prompt").some((call) => JSON.stringify(call.params.prompt).includes("Also check the tests."))).toBe(false);
    expect(t.store.message(one.id)!.delivery ?? null).toBeNull();
    expect(t.starts()).toHaveLength(1);

    const stopped = await t.stopRoute(t.store.message(root.id)!.launch!.id);
    expect(stopped!.status).toBe(200);
    expect(t.rpc("session/cancel")[0]!.params).toEqual({ sessionId: ref });
    expect(t.rpc("session/close")[0]!.params).toEqual({ sessionId: ref });
    const pid = t.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(pid));
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "stopped" });
    // The reply that waited is kept for the next start, never recorded delivered.
    expect(t.rpc("session/prompt").some((call) => JSON.stringify(call.params.prompt).includes("Also check the tests."))).toBe(false);
    expect(t.store.message(one.id)!.delivery ?? null).toBeNull();

    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
    const again = await until("a second process", () => t.starts()[1]);
    const loaded = await until("it loaded the session", () => t.rpc("session/load").find((call) => call.pid === again.pid));
    expect(loaded.params.sessionId).toBe(ref);
    expect(loaded.params.mcpServers[0].env[0]).toEqual({ name: "PLANNOTATOR_VIBE_SESSION", value: session });
    await until("the new reply went in on it", () => t.rpc("session/prompt").some((call) => call.pid === again.pid && JSON.stringify(call.params.prompt).includes("Please go on.")));
    const onSecond = t.rpc("session/prompt").filter((call) => call.pid === again.pid).map((call) => JSON.stringify(call.params.prompt));
    expect(onSecond.findIndex((text) => text.includes("Also check the tests."))).toBe(0);
    await until("the kept reply marked delivered", () => t.store.message(one.id)!.delivery);
    expect(t.rpc("session/new")).toHaveLength(1);
  }, 30_000);

  test("silent: a turn that wrote nothing for 12 min is, from its start; output again ends it and the signature with it", async () => {
    const t = setup();
    const root = await t.send("A QUIET SPEAKLATER SLOW job.");
    const since = await until("working", async () => ((await t.launch.runOf(root.id))?.state === "working" ? (await t.launch.runOf(root.id))!.since : null));
    const before = t.launch.signature();
    cleanup.push(() => setSystemTime());
    setSystemTime(new Date(Date.now() + 12 * 60_000));
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "working", since, last_output_at: null, silent: true, silent_since: since });
    expect(t.launch.signature()).not.toBe(before);
    t.fake.set({ speak: true });
    const said = await until("its output", async () => (await t.launch.runOf(root.id))?.last_output_at);
    expect(Date.parse(said)).toBe(Date.now());
    expect((await t.launch.runOf(root.id))?.silent).toBeUndefined();
    expect(t.launch.signature()).toBe(before);
  }, 30_000);

  test("not silent while a tool call is open: a Plannotator review waiting on the person for 12 min", async () => {
    const t = setup();
    const root = await t.send("A QUIET OPENCALL SLOW job.");
    await until("its open call", async () => (await t.launch.runOf(root.id))?.last_output_at);
    cleanup.push(() => setSystemTime());
    setSystemTime(new Date(Date.now() + 12 * 60_000));
    const run = await t.launch.runOf(root.id);
    expect(run?.state).toBe("working");
    expect(run?.silent).toBeUndefined();
  }, 30_000);

  test("model: Vibe's own list, no effort column; a pick goes on the process env at start and again on load", async () => {
    const t = setup({ state: { models: ["mistral-medium-latest", "devstral-2"] } });
    const choices = await until("the lists", async () => (await t.launch.composeBlock())!.agents.find((a) => a.agent === "mistral-vibe")?.choices);
    expect(choices).toMatchObject({ models: ["mistral-medium-latest", "devstral-2"], efforts: [] });

    const root = await t.sendWith("A SLOW job.", { model: "devstral-2" });
    await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.launch).toMatchObject({ model: "devstral-2" });
    const pick = (start: { env: Record<string, string> }) => start.env.VIBE_ACTIVE_MODEL;
    expect(pick(t.starts().at(-1)!)).toBe("devstral-2");

    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    const count = t.starts().length;
    t.store.sendReply(root.id, { words: "Go on.", idempotency_key: "reply-1" });
    const again = await until("loaded again", () => t.starts()[count]);
    expect(pick(again)).toBe("devstral-2");
  }, 30_000);

  test("no API key: the start fails with how to sign in, and the message is kept", async () => {
    const t = setup({ state: { signedOut: true } });
    const root = await t.send("Hello");
    await until("the start failed", () => t.store.message(root.id)!.launch!.error);
    expect(t.store.message(root.id)!.launch!.error).toMatchObject({ code: "failed", text: VIBE_SIGNED_OUT });
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "failed", cause: VIBE_SIGNED_OUT });
    // A failed start: its agent reads ended (no Stop), and the thread's launch did not start.
    expect(listedLaunchAgent(t.launch.agents(), root.launch!.id)).toMatchObject({ state: "ended", live: false, stops: false });
    expect(t.launch.didNotStart(root.id)).toBe(true);
    await until("its process ended", () => t.starts().every((start) => !t.fake.alive(start.pid)));
  });

  test("a turn that fails is one note in the thread, with Vibe's own words", async () => {
    const t = setup({ state: { failTurn: "Rate limit exceeded for mistral-medium-latest." } });
    const root = await t.send("Do it.");
    const note = await until("the note", () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .find((m) => m.author.kind === "agent" && m.body.startsWith("Vibe's turn ended with an error:")),
    );
    expect(note.body).toBe("Vibe's turn ended with an error: Rate limit exceeded for mistral-medium-latest.");
    expect(note.author).toMatchObject({ host: "mistral-vibe", name: "Vibe" });
    expect(note.turn_error).toBe(true);
  });

  /** The thread's agent lines, the run line (swept as the Inbox does), and the coordinator watch's read of it. */
  const afterTurn = async (t: ReturnType<typeof setup>, root: { id: string; thread_id: string }) => {
    for (let i = 0; i < 3; i++) t.launch.sweep(i % 2 === 0);
    const run = await t.launch.runOf(root.id);
    const notes = t.store
      .threadMessageIds(root.id)
      .map((id) => t.store.message(id)!)
      .filter((m) => m.author.kind === "agent")
      .map((m) => m.body);
    return { run, notes, watch: coordinatorWatchStateOf(root.thread_id, run) };
  };

  test("a turn that fails makes the run line \"couldn't answer\" with one note; the coordinator's watch reads it as failed; the next good turn clears it", async () => {
    const t = setup({ state: { failTurn: "Rate limit exceeded for mistral-medium-latest." } });
    const root = await t.send("Do it.");
    await until("the note", () => t.store.threadMessageIds(root.id).some((id) => t.store.message(id)!.author.kind === "agent"));
    const failed = await afterTurn(t, root);
    expect(failed.run).toMatchObject({ state: "failed", turn_error: true });
    // An error on the person's own message: Try again is offered.
    expect(failed.run!.no_retry).toBeUndefined();
    expect(failed.notes).toEqual(["Vibe's turn ended with an error: Rate limit exceeded for mistral-medium-latest."]);
    expect(failed.watch).toBe("failed");
    // Its vibe-acp runs on, and Vibe never calls an Inbox MCP tool (no live session names it): listed live and idle
    // with Stop, a reply goes to it, and no Ship or Reviews reader takes it for a start that failed.
    expect(listedLaunchAgent(t.launch.agents(), root.launch!.id)).toMatchObject({ state: "idle", live: true, stops: true, launch: { run: "failed", turn_error: true } });
    expect(t.launch.resumes(root.id, t.store.message(root.id)!.to!.session)).toBe(true);
    expect(t.launch.didNotStart(root.id)).toBe(false);

    t.fake.set({});
    const good = t.store.sendReply(root.id, { words: "Try once more.", idempotency_key: "reply-good" }).reply!;
    await until("the reply marked delivered", () => t.store.message(good.id)!.delivery);
    await until("the line cleared", async () => (await afterTurn(t, root)).run === null);
    // The good turn's last words are Vibe's message (it sent none itself); the failed turn left only its note.
    await until("its words", async () => (await afterTurn(t, root)).notes.length === 2);
    expect((await afterTurn(t, root)).notes).toEqual(["Vibe's turn ended with an error: Rate limit exceeded for mistral-medium-latest.", "On it."]);
  });

  test("Try again on a failed turn that took several messages sends all of them again, as one turn", async () => {
    const t = setup({ state: { turnMs: 1_500 } });
    const root = await t.send("Do it.");
    await until("the first turn", () => t.rpc("session/prompt").length === 1);
    t.store.sendReply(root.id, { words: "Use Parquet.", idempotency_key: "again-1" });
    const last = t.store.sendReply(root.id, { words: "No, use CSV.", idempotency_key: "again-2" }).reply!;
    t.fake.set({ failTurn: "Rate limit exceeded." });
    await until("the failed turn", async () => t.store.message(last.id)!.delivery && (await afterTurn(t, root)).run?.state === "failed");
    t.fake.set({});
    const before = t.rpc("session/prompt").length;
    expect((await t.retryRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    await until("it went in again", () => t.rpc("session/prompt").length > before);
    const again = JSON.stringify(t.rpc("session/prompt").slice(before));
    expect(again).toContain("Use Parquet.");
    expect(again).toContain("No, use CSV.");
    expect(again).not.toContain("Do it.");
    await Bun.sleep(500);
    expect(t.rpc("session/prompt")).toHaveLength(before + 1);
  });

  test("a refusal is \"couldn't answer\" with its own note only, never a second one, and no Try again: a press sends nothing", async () => {
    const t = setup({ state: { stopReason: "refusal" } });
    const root = await t.send("Do it.");
    await until("the note", () => t.store.threadMessageIds(root.id).some((id) => t.store.message(id)!.author.kind === "agent"));
    const refused = await afterTurn(t, root);
    // A refusal would only repeat: the line offers no Try again.
    expect(refused.run).toMatchObject({ state: "failed", turn_error: true, no_retry: true });
    expect(refused.notes).toEqual([vibeStopNote("refusal")!]);
    expect(refused.notes).toEqual(["Vibe's turn ended with an error: the model refused to answer"]);
    expect(refused.watch).toBe("failed");

    // An older window's press: the message is not sent again.
    const prompts = t.rpc("session/prompt").length;
    const pressed = (await (await t.retryRoute(t.store.message(root.id)!.launch!.id))!.json()) as { run: { state: string } | null };
    expect(pressed.run).toMatchObject({ state: "failed", no_retry: true });
    await Bun.sleep(300);
    t.launch.sweep(true);
    expect(t.rpc("session/prompt")).toHaveLength(prompts);
    expect(t.store.message(root.id)!.delivery).toBeTruthy();
  });

  test("an approval is the permission card; Allow once answers allow_once", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE this.");
    const question = await until("the card", () => {
      const ids = t.store.threadMessageIds(root.id);
      const id = ids.find((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
      return id ? { id, q: t.store.questionsOf(id)[0]! } : null;
    });
    // The card's action labels, pinned on purpose: they name what Vibe is asked to allow.
    expect(question.q.prompt).toBe("Vibe wants to run a command");
    expect(question.q.choices.map((c) => c.label)).toEqual(["Allow once", "Allow `touch` for this session", "Deny"]);
    expect(t.store.message(question.id)!.body).toContain("touch approved.txt");
    const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] };
    const saved = t.store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(question.id, { idempotency_key: "answer-1", questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
    await until("Vibe got allow_once", () => {
      t.launch.sweep(true);
      return t.fake.calls().some((call) => call.event === "answer" && call.method === "session/request_permission" && JSON.stringify(call.result) === JSON.stringify({ outcome: { outcome: "selected", optionId: "allow_once" } }));
    });
  });

  test("the session choice answers Vibe's own session option, never the one that writes its config", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE this.");
    const question = await until("the card", () => {
      const id = t.store.threadMessageIds(root.id).find((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
      return id ? { id, q: t.store.questionsOf(id)[0]! } : null;
    });
    const session = question.q.choices.map((c) => c.label).find((label) => label.endsWith("for this session"))!;
    const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [session] };
    const saved = t.store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(question.id, { idempotency_key: "answer-1", questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
    const answer = await until("Vibe got an answer", () => {
      t.launch.sweep(true);
      return t.fake.calls().find((call) => call.event === "answer" && call.method === "session/request_permission");
    });
    expect((answer as { result: unknown }).result).toEqual({ outcome: { outcome: "selected", optionId: "allow_always" } });
  });

  test("Stop while an approval is open answers it cancelled, so the turn ends and the process goes", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE this.");
    await until("the card", () => t.store.threadMessageIds(root.id).some((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0));
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    expect(t.fake.calls().some((call) => call.event === "answer" && call.method === "session/request_permission" && JSON.stringify(call.result) === JSON.stringify({ outcome: { outcome: "cancelled" } }))).toBe(true);
    const pid = t.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(pid));
  }, 20_000);

  /** The thread's permission cards, oldest first. */
  const cardsOf = (t: ReturnType<typeof setup>, rootId: string) =>
    t.store.threadMessageIds(rootId).filter((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
  /** Stop the session's process and wait for it to end; a reply then starts a new one that loads the session. */
  const stopAndReply = async (t: ReturnType<typeof setup>, rootId: string, words: string) => {
    const pid = t.starts()[0]!.pid;
    await t.stopRoute(t.store.message(rootId)!.launch!.id);
    await until("the process ended", () => !t.fake.alive(pid));
    t.store.sendReply(rootId, { words, idempotency_key: `reply-${words}` });
    const again = await until("a second process", () => t.starts()[1]);
    await until("it loaded the session", () => t.rpc("session/load").find((call) => call.pid === again.pid));
    return again.pid;
  };

  test("after session/load, a request for a tool call only the replayed history named is never drawn from that history", async () => {
    const t = setup({ state: { history: { toolCallId: "call-old", command: "echo from history" } } });
    const root = await t.send("First job.");
    await until("the first turn went in", () => t.rpc("session/prompt").length > 0);
    const second = await stopAndReply(t, root.id, "Then ASKOLD.");
    const answer = await until("Vibe got an answer on the new process", () => t.fake.calls().find((call) => call.event === "answer" && call.method === "session/request_permission" && call.pid === second));
    // Nothing of the history's call is on a card: the request named only its id, so it is declined, as on main.
    expect((answer as { result: unknown }).result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
    expect(cardsOf(t, root.id)).toEqual([]);
    expect(t.store.threadMessageIds(root.id).some((m) => t.store.message(m)!.body === VIBE_DECLINED_NOTE)).toBe(true);
    expect(t.store.threadMessageIds(root.id).some((m) => t.store.message(m)!.body.includes("echo from history"))).toBe(false);
  }, 30_000);

  test("a new process asking with the same request id and tool call id as an answered one gets its own open card", async () => {
    const t = setup({ state: { toolCallId: "call-same" } });
    const root = await t.send("Please APPROVE this.");
    const first = await until("the card", () => cardsOf(t, root.id)[0]);
    const q = t.store.questionsOf(first)[0]!;
    const picked = { v: 1 as const, key: q.key, kind: "single" as const, prompt: q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] };
    const saved = t.store.savePicks(first, [{ key: q.key, revision: q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(first, { idempotency_key: "answer-1", questions: [{ key: q.key, revision: saved[0]!.revision }] });
    await until("Vibe got allow_once", () => {
      t.launch.sweep(true);
      return t.fake.calls().some((call) => call.event === "answer" && call.method === "session/request_permission");
    });

    const second = await stopAndReply(t, root.id, "APPROVE again.");
    const now = await until("a second card", () => (cardsOf(t, root.id).length === 2 ? cardsOf(t, root.id) : null));
    // The fake's request counter starts over in each process: the same JSON-RPC id (0) and tool call id as the answered one.
    expect(t.store.questionsOf(now[1]!)[0]!.state).toBe("open");
    t.launch.sweep(true);
    await Bun.sleep(300);
    expect(t.fake.calls().some((call) => call.event === "answer" && call.pid === second)).toBe(false);
  }, 30_000);

  const permissionAnswers = (t: ReturnType<typeof setup>) => t.fake.calls().flatMap((call) => (call.event === "answer" && call.method === "session/request_permission" ? [call.result] : []));

  test("the Inbox's own tool (plannotator-inbox_send_message) is allowed once with no card; another server's tool of that name is a card", async () => {
    const t = setup();
    const root = await t.send("Report back INBOXTOOL.");
    expect(await until("Vibe got an answer", () => permissionAnswers(t)[0])).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
    expect(cardsOf(t, root.id)).toEqual([]);

    const other = setup({ state: { inboxToolName: "other-server_send_message" } });
    const second = await other.send("Report back INBOXTOOL.");
    await until("the card", () => cardsOf(other, second.id)[0]);
    expect(permissionAnswers(other)).toEqual([]);
  });

  test("full permissions on: the launch is recorded full and every approval is allowed once with no card", async () => {
    const t = setup({ fullPermissions: true });
    const root = await t.send("Please APPROVE this.");
    expect(await until("Vibe got an answer", () => permissionAnswers(t)[0])).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
    expect(t.store.message(root.id)!.launch!.full_permissions).toBe(true);
    expect(cardsOf(t, root.id)).toEqual([]);
  });

  test("full permissions off or never set: the launch is not full and an approval is the card", async () => {
    for (const fullPermissions of [false, undefined]) {
      const t = setup({ fullPermissions });
      const root = await t.send("Please APPROVE this.");
      await until("the card", () => cardsOf(t, root.id)[0]);
      expect(t.store.message(root.id)!.launch!.full_permissions).toBeUndefined();
      expect(permissionAnswers(t)).toEqual([]);
    }
  });
});

describe("Mistral Vibe host pieces", () => {
  test("the spawn env keeps the person's names, drops Plannotator's and an outer Vibe shell's, and adds the model pick", () => {
    expect(vibeSpawnEnv({ PATH: "/bin", VIBE_HOME: "/h/.vibe", VIBE_SESSION: "1", VIBE_CLI: "rust", PLANNOTATOR_PORT: "1", MISTRAL_API_KEY: "k" }, "devstral-2")).toEqual({
      PATH: "/bin",
      VIBE_HOME: "/h/.vibe",
      MISTRAL_API_KEY: "k",
      VIBE_ACTIVE_MODEL: "devstral-2",
    });
    expect(vibeSpawnEnv({ PATH: "/bin" }, undefined)).toEqual({ PATH: "/bin" });
  });

  test("the MCP server runs this Plannotator's `inbox mcp`, always with the data dir (Vibe passes it no XDG_DATA_HOME)", () => {
    expect(vibeInboxMcpServer(["bun", "run", "/src/index.ts"], "s-1", "/home/me/.plannotator")).toEqual({
      name: "plannotator-inbox",
      command: "bun",
      args: ["run", "/src/index.ts", "inbox", "mcp"],
      env: [
        { name: "PLANNOTATOR_VIBE_SESSION", value: "s-1" },
        { name: "PLANNOTATOR_DATA_DIR", value: "/home/me/.plannotator" },
      ],
    });
  });

  test("Allow for this session picks only an id Vibe documents as session-only; with none, Allow once", () => {
    const once = { optionId: "allow_once", kind: "allow_once" };
    const session = { optionId: "allow_always", kind: "allow_always" };
    const permanent = { optionId: "allow_always_permanent", kind: "allow_always" };
    const unknown = { optionId: "allow_always_global", kind: "allow_always" };
    const deny = { optionId: "reject_once", kind: "reject_once" };
    expect(vibeDecision("session", [once, permanent, session, deny])).toEqual({ outcome: { outcome: "selected", optionId: "allow_always" } });
    expect(vibeDecision("session", [once, permanent, unknown, deny])).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
    expect(vibeDecision("deny", [once, session, deny])).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
    expect(vibeDecision("deny", [once])).toEqual({ outcome: { outcome: "cancelled" } });
  });

  test("a refusal or a limit is said; a normal end or a cancel says nothing", () => {
    expect(vibeStopNote("end_turn")).toBeNull();
    expect(vibeStopNote("cancelled")).toBeNull();
    expect(vibeStopNote("max_tokens")).toContain("token limit");
  });
});

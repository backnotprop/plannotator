/**
 * Oh My Pi's launch host (inbox-launch-omp.ts: the Pi launcher with Oh My Pi's flavor) against the fake `omp`
 * (tests/helpers/fake-omp/), never the real one. What each test guards: a start lets Oh My Pi pick the session id and
 * takes it from `get_state`, names the session for its thread over RPC, and runs in the picked folder (home too); Stop
 * then a reply continues that session with `--resume <id>` on the same file; a session Oh My Pi never saved is said
 * plainly instead of started under another id; its extension dialog is answered Cancel under Oh My Pi's name; the row
 * is offered only with `omp` new enough and the extension in Oh My Pi's plugin record (or its settings), and the
 * not-ready line names the one command; the stopped line; the scratch purge in Oh My Pi's own sessions folder.
 * Its own ids: a new start that Auto Resume put in an earlier session asks for a new one (or refuses, nothing sent);
 * a resume answered as a newer copy that leads back is taken, one that does not is refused once and not started
 * again; an id that is not one is never taken; a session never saved gets no "your reply continues it"; the article.
 * A small bridge in the test's data dir stands in for the Inbox's.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLaunchRecord, InboxMessage } from "@plannotator/core/inbox-types";
import { isInboxPermissionSession, readInboxPermissionBody } from "@plannotator/core/inbox-permission";
import { inboxLaunchNotReadyWords } from "@plannotator/core/inbox-launch-ready";
import { resolveInboxLaunch } from "@plannotator/shared/config";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeOmp } from "../../tests/helpers/fake-omp";
import type { FakePi } from "../../tests/helpers/fake-pi";
import { createAgentEnvironmentFor } from "./inbox-agents";
import type { LaunchHostContext, LaunchLive } from "./inbox-launch-host";
import type { LaunchEnv } from "./inbox-launch-env";
import { createOhMyPiLaunchHost, ompAgentDir, ompApprovalAnswer, ompPluginInstalled, ompPluginsDirs, ompSessionDirOf, ompSessionsRoot, OMP_STOPPED_NOTE } from "./inbox-launch-omp";
import { ompApprovalPrompt, ompPermissionEvent } from "./inbox-launch-omp-permission";
import { piSessionContinues, piSessionProcesses } from "./inbox-launch-pi";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(25);
  }
}

/** The extension's bridge poll, counted per session (the fake polls as host `pi`). */
function testBridge(dataDir: string) {
  const seen = new Map<string, { polls: number; last: number; plugin: unknown }>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (new URL(req.url).pathname !== "/api/inbox/bridge/poll") return Response.json({});
      const body = (await req.json()) as { session: string; plugin?: unknown };
      const entry = seen.get(body.session) ?? { polls: 0, last: 0, plugin: null };
      seen.set(body.session, entry);
      entry.polls += 1;
      entry.plugin = body.plugin ?? null;
      await Bun.sleep(100);
      entry.last = Date.now();
      return Response.json({ commands: [] });
    },
  });
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ port: server.port, token: "test" }));
  return {
    seen,
    runStateOf(session: string): LaunchLive | null {
      const entry = seen.get(session);
      return entry && Date.now() - entry.last < 600 ? { busy: false, busySince: null, polls: entry.polls } : null;
    },
    stop: () => server.stop(true),
  };
}

function setup(config: Parameters<typeof installFakeOmp>[0]["config"] = { noConnect: true }, options: { folderIsHome?: boolean; listsRunMs?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-omp-")));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const dataDir = join(root, "data");
  const folder = options.folderIsHome ? home : join(root, "harbor");
  for (const dir of [home, bin, dataDir, folder]) mkdirSync(dir, { recursive: true });
  const fake: FakePi = installFakeOmp({ bin, state: join(root, "fake-omp"), home, config });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin` };
  const bridge = testBridge(dataDir);
  const ctx: LaunchHostContext = {
    dataDir,
    homeDir: home,
    platform: "darwin",
    selfCommand: ["plannotator"],
    ownEnv: () => env,
    environment: async () => createAgentEnvironmentFor({ platform: "darwin", homeDir: home, env }),
    shell: () => null,
    loginEnv: async (): Promise<LaunchEnv> => ({ ...env }),
    config: () => resolveInboxLaunch({}),
    launchDir: (id) => join(dataDir, "inbox", "launch", id),
    startLog: () => {},
    displayFolder: (path) => path,
    bridge,
    log: () => {},
  };
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const roots = new Map<string, InboxMessage>();
  const host = createOhMyPiLaunchHost(ctx, { listsRunMs: options.listsRunMs });
  const perms = host.permissions({
    store,
    launchDir: ctx.launchDir,
    rootOf: (id) => roots.get(id) ?? null,
    roots: () => [...roots.values()],
    displayFolder: (path) => path,
    host: { stateOf: () => null, readAt: () => 0 },
    onChange: () => {},
  });
  cleanup.push(async () => {
    host.close?.();
    await until("every fake omp to end", () => fake.starts().every((call) => !fake.alive(call.pid)), 4_000).catch(() => fake.stopAll());
    bridge.stop();
    rmSync(root, { recursive: true, force: true });
  });
  let n = 0;
  /** `full`: the launch recorded with full permissions; `choice`: the model and thinking picked in New message. */
  const started = async (full = false, choice: Pick<InboxLaunchRecord, "model" | "effort"> = {}) => {
    n += 1;
    const launch: InboxLaunchRecord = { id: `lch_01J0000000000000000000000${n}`, agent: "oh-my-pi", session_ref: null, folder, scratch: false, started_at: new Date().toISOString(), ...choice, ...(full ? { full_permissions: true as const } : {}) };
    mkdirSync(ctx.launchDir(launch.id), { recursive: true });
    const message = store.startPersonThread({ project_id: project.id, body: "Tidy the readme.", to: { host: "oh-my-pi", session: `launch:${launch.id}` }, idempotency_key: `send-${n}`, thread_name: n === 1 ? "Tidy the readme" : `Tidy the readme ${n}`, launch }).message;
    roots.set(launch.id, message);
    const result = await host.start(launch, { name: "Tidy the readme", login: env });
    if (!result.ok) throw new Error(result.text);
    const settled: InboxLaunchRecord = { ...launch, session: result.session, session_ref: result.ref };
    roots.set(launch.id, { ...message, launch: settled });
    return { launch: settled, session: result.session, root: message };
  };
  const agentNotes = (message: InboxMessage) =>
    store
      .threadMessageIds(message.thread_id)
      .map((id) => store.message(id)!)
      .filter((m) => m.author.kind === "agent");
  const names = () => (existsSync(join(fake.state, "names.jsonl")) ? readFileSync(join(fake.state, "names.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { sessionId: string; name: string }) : []);
  const rpc = () => (existsSync(join(fake.state, "rpc.jsonl")) ? readFileSync(join(fake.state, "rpc.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { type: string; from: string }) : []);
  /** The Inbox started again: a new host over the same data dir and launches. */
  const restarted = () => {
    const again = createOhMyPiLaunchHost(ctx);
    again.permissions({ store, launchDir: ctx.launchDir, rootOf: (id) => roots.get(id) ?? null, roots: () => [...roots.values()], displayFolder: (path) => path, host: { stateOf: () => null, readAt: () => 0 }, onChange: () => {} });
    cleanup.push(() => again.close?.());
    return again;
  };
  /** The Inbox started again: a new host's permissions over the same data dir and launches. */
  const restartedPerms = () => {
    const again = createOhMyPiLaunchHost(ctx);
    cleanup.push(() => again.close?.());
    return again.permissions({ store, launchDir: ctx.launchDir, rootOf: (id) => roots.get(id) ?? null, roots: () => [...roots.values()], displayFolder: (path) => path, host: { stateOf: () => null, readAt: () => 0 }, onChange: () => {} });
  };
  /** A session Oh My Pi saved (its first turn answered), then stopped. */
  const saved = async (choice: Pick<InboxLaunchRecord, "model" | "effort"> = {}) => {
    const made = await started(false, choice);
    await until("the session file", () => fake.sessionFiles().length >= 1 && fake.sessionFiles().some((file) => file.endsWith(`_${made.session}.jsonl`)));
    await host.stop(made.session);
    fake.configure({ turnOnStart: false });
    return made;
  };
  /** The launch's config overlay (`--config`), as every start and resume passes it. */
  const overlay = (launch: InboxLaunchRecord) => ["--config", join(ctx.launchDir(launch.id), "omp.yml")];
  return { root, home, folder, fake, host, perms, store, env, bridge, started, agentNotes, names, rpc, restarted, restartedPerms, saved, overlay };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("Oh My Pi's own session ids, against the fake omp", () => {
  test("Auto Resume on: a new start never lands in the earlier conversation; the Inbox asks for a new session and takes that one", async () => {
    const { fake, host, started, saved, names, rpc } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const first = await saved();
    const [firstFile] = fake.sessionFiles();
    const before = readFileSync(firstFile!, "utf8");
    fake.configure({ autoResume: true });
    const second = await started();
    expect(second.session).toMatch(UUID);
    expect(second.session).not.toBe(first.session);
    // It opened the first session, so the Inbox asked for a new one, named that one, and left the first alone.
    expect(rpc()).toEqual([{ type: "new_session", from: first.session }]);
    expect(names().at(-1)).toEqual({ sessionId: second.session, name: "Tidy the readme" });
    expect(readFileSync(firstFile!, "utf8")).toBe(before);
    expect((await host.sessions())(second.session)).toMatchObject({ state: "running" });
  }, 15_000);

  test("Auto Resume on and the new session refused: nothing starts, nothing is sent, and the line says what to do", async () => {
    const { fake, host, saved, env } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const first = await saved();
    fake.configure({ autoResume: true, newSessionCancelled: true });
    const launch: InboxLaunchRecord = { id: "lch_01J00000000000000000000099", agent: "oh-my-pi", session_ref: null, folder: first.launch.folder, scratch: false, started_at: new Date().toISOString() };
    const result = await host.start(launch, { name: "Second", login: env });
    expect(result).toEqual({ ok: false, code: "failed", text: "Oh My Pi reopened an earlier session instead of starting a new one, so nothing was sent. Turn off Auto Resume in Oh My Pi's settings, then try again." });
    await until("that omp ended", () => fake.starts().every((call) => !fake.alive(call.pid)));
  }, 15_000);

  test("a resume that answers as a newer copy of the conversation (its header leads back): the thread takes that id", async () => {
    for (const kind of ["continuation", "fork"] as const) {
      const { fake, host, saved, overlay } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
      const { launch, session } = await saved();
      fake.configure({ resumeAs: kind });
      const resumed = await host.resume(launch);
      expect(resumed.failure).toBeNull();
      expect(fake.starts().at(-1)!.argv).toEqual(["--mode", "rpc", "--allow-home", "--resume", session, ...overlay(launch)]);
      expect(resumed.session).toMatch(UUID);
      expect(resumed.session).not.toBe(session);
      expect((await host.sessions())(resumed.session!)).toMatchObject({ state: "running" });
      // Stop reaches it under its new id.
      await host.stop(resumed.session!);
      expect(fake.starts().every((call) => !fake.alive(call.pid))).toBe(true);
    }
  }, 30_000);

  test("a resume that answers as a session that does not lead back: refused once, and a later reply starts nothing", async () => {
    const { fake, host, saved } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const { launch } = await saved();
    fake.configure({ resumeAs: "stranger" });
    const words = "Oh My Pi opened another session in place of this one, so it can't continue it here. Start a new Oh My Pi session.";
    expect((await host.resume(launch)).failure).toEqual({ code: "failed", text: words });
    expect(fake.starts()).toHaveLength(2);
    await until("that omp ended", () => fake.starts().every((call) => !fake.alive(call.pid)));
    expect((await host.resume(launch)).failure).toEqual({ code: "failed", text: words });
    expect(fake.starts()).toHaveLength(2);
  }, 15_000);

  test("after a resume answered as another session, the stopped line says so, here and after an Inbox restart: never that a reply continues it", async () => {
    const { fake, host, saved, restarted } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const { launch } = await saved();
    fake.configure({ resumeAs: "stranger" });
    const words = "Oh My Pi opened another session in place of this one, so it can't continue it here. Start a new Oh My Pi session.";
    expect((await host.resume(launch)).failure?.text).toBe(words);
    await until("that omp ended", () => fake.starts().every((call) => !fake.alive(call.pid)));
    expect(host.stoppedNote(launch)).toBe(words);
    expect(restarted().stoppedNote(launch)).toBe(words);
  }, 15_000);

  test("a resume that answers as the session another thread here has: refused, and that thread keeps its running session", async () => {
    const { fake, host, saved, started } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const first = await saved();
    const other = await started();
    fake.configure({ resumeAs: "continuation", resumeId: other.session });
    const resumed = await host.resume(first.launch);
    expect(resumed.failure?.text).toBe("Oh My Pi opened another session in place of this one, so it can't continue it here. Start a new Oh My Pi session.");
    expect(resumed.session).toBeUndefined();
    expect((await host.sessions())(other.session)).toMatchObject({ state: "running" });
  }, 15_000);

  test("an id that is not a session id is never taken", async () => {
    const { fake, host, started } = setup({ noConnect: true, stateId: "../../etc --resume x" });
    await expect(started()).rejects.toThrow("It answered something else.");
    await until("that omp ended", () => fake.starts().every((call) => !fake.alive(call.pid)));
  });

  test("a session Oh My Pi never saved: neither stopped line promises a reply continues it", async () => {
    const { fake, host, started, restarted, saved } = setup({ noConnect: true });
    const { launch, session } = await started();
    const pid = fake.starts()[0]!.pid;
    process.kill(pid, "SIGKILL"); // inbox-guard: own child (the test's fake omp, not an Inbox)
    await until("it ended", () => !fake.alive(pid));
    await Bun.sleep(100);
    const unsaved = "Oh My Pi had not saved this session yet, so there is nothing to continue. Start a new Oh My Pi session.";
    expect(host.stoppedNote(launch)).toBe(unsaved);
    expect(restarted().stoppedNote(launch)).toBe(unsaved);
    // One it saved still says a reply continues it.
    fake.configure({ turnOnStart: true, turnError: "401 expired" });
    const kept = await saved();
    expect(restarted().stoppedNote(kept.launch)).toBe(OMP_STOPPED_NOTE);
  }, 15_000);

  test("an Oh My Pi from an earlier Inbox still on the session: the line reads “An Oh My Pi process”", async () => {
    const { started, restarted } = setup({ noConnect: true });
    const { launch } = await started();
    const result = await restarted().resume(launch);
    expect(result.failure?.text).toMatch(/^An Oh My Pi process from before \(pid \d+\) still runs this session, so it did not start again\.$/);
  });
});

describe("Oh My Pi's session lineage", () => {
  test("a copy leads back through continuationOf or parentSession, copy after copy; a session of no lineage never does", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-omp-lineage-")));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const ids = { a: "0190a000-0000-7000-8000-00000000000a", b: "0190a000-0000-7000-8000-00000000000b", c: "0190a000-0000-7000-8000-00000000000c", d: "0190a000-0000-7000-8000-00000000000d" };
    const file = (id: string, header: Record<string, unknown>) => {
      const path = join(dir, `2026-11-25T00-00-00-000Z_${id}.jsonl`);
      writeFileSync(path, `${JSON.stringify({ type: "session", id, cwd: "/srv/harbor", ...header })}\n`);
      return path;
    };
    file(ids.a, {});
    file(ids.b, { continuationOf: ids.a, parentSession: ids.a });
    const c = file(ids.c, { parentSession: ids.b });
    const d = file(ids.d, { parentSession: "/not/an/id.jsonl" });
    expect(piSessionContinues(c, ids.c, ids.a, [dir])).toBe(true);
    expect(piSessionContinues(c, ids.c, ids.b, [dir])).toBe(true);
    expect(piSessionContinues(d, ids.d, ids.a, [dir])).toBe(false);
    // The file must be the session get_state named.
    expect(piSessionContinues(c, ids.d, ids.a, [dir])).toBe(false);
  });

  test("a session id with pattern characters names only itself on a command line", () => {
    const listing = "  4100 1 omp --mode rpc --resume 0190a000X0000-7000-8000-00000000000a\n";
    expect(piSessionProcesses(listing, "0190a000.0000-7000-8000-00000000000a", [], [], "--resume")).toEqual([]);
  });
});

describe("Oh My Pi's launch host, against the fake omp", () => {
  test("start: Oh My Pi picks the session id, the Inbox reads it from get_state and names the session for its thread", async () => {
    const { fake, host, folder, started, names, overlay } = setup();
    const { session, launch } = await started();
    expect(session).toMatch(/^[0-9a-f-]{36}$/);
    expect(launch.session_ref).toBe(session);
    const [call] = fake.starts();
    // No session id or name on argv (it takes neither); in the folder picked, home included. Never set, the full
    // permissions switch is off: only the overlay that lets its own Inbox tool run without asking.
    expect(call!.argv).toEqual(["--mode", "rpc", "--allow-home", ...overlay(launch)]);
    expect(call!.cwd).toBe(folder);
    expect(call!.inboxTool).toBe("1");
    expect(names()).toEqual([{ sessionId: session, name: "Tidy the readme" }]);
    expect((await host.sessions())(session)).toEqual({ status: "idle", state: "running", waitingFor: null });
    // Starting in Rex is Pi's only, for now.
    expect(host.rexCommand).toBeUndefined();
    expect(host.choices).toBeDefined();
    expect(host.sessionHost).toBe("pi");
  });

  test("the model and thinking menus: `omp --help`'s levels and `omp models --json`, each model by its selector with its own levels", async () => {
    const lists = async (config: Parameters<typeof setup>[0]) => {
      const { host } = setup(config);
      expect((await host.available()).ok).toBe(true);
      return host.choices!();
    };
    const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"];
    expect(await lists({ noConnect: true })).toEqual({
      models: ["openai-codex/gpt-5.5", "openrouter/meta/llama-4"],
      efforts: levels,
      effort_word: "Thinking",
      model_efforts: { "openai-codex/gpt-5.5": ["off", "low", "medium", "high", "xhigh", "auto"], "openrouter/meta/llama-4": [] },
    });
    // Help with no `--thinking`: no menus. A models list that fails: the levels only.
    expect(await lists({ noConnect: true, helpNoThinking: true })).toBeNull();
    expect(await lists({ noConnect: true, models: null })).toEqual({ models: [], efforts: levels, effort_word: "Thinking" });
  });

  test("a catalog past the 64 Ki default output cap: every model is still listed", async () => {
    // Many signed-in providers' models with all of `toModelJson`'s fields, as `omp models --json` lists them.
    const models = Array.from({ length: 600 }, (_, i) => ({
      provider: `provider-${i % 12}`,
      kind: "chat",
      id: `model-${i}`,
      selector: `provider-${i % 12}/model-${i}`,
      name: `Model ${i}`,
      contextWindow: 200000,
      maxTokens: 64000,
      reasoning: true,
      thinking: ["low", "medium", "high"],
      input: ["text", "image"],
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      pricingStatus: "known",
      compat: null,
    }));
    expect(JSON.stringify({ models }).length).toBeGreaterThan(64 * 1024);
    const { host } = setup({ noConnect: true, models });
    expect((await host.available()).ok).toBe(true);
    const lists = await host.choices!();
    expect(lists!.models).toHaveLength(600);
    expect(lists!.models.at(-1)).toBe("provider-11/model-599");
  });

  test("a reply resumes on the launch's model and thinking level: --model and --thinking after --resume", async () => {
    const { fake, host, saved, overlay } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const { launch, session } = await saved({ model: "openai-codex/gpt-5.5", effort: "high" });
    const resumed = await host.resume(launch);
    expect(resumed.failure).toBeNull();
    expect(fake.starts().at(-1)!.argv).toEqual(["--mode", "rpc", "--allow-home", "--resume", session, "--model", "openai-codex/gpt-5.5", "--thinking", "high", ...overlay(launch)]);
  }, 15_000);

  test("a models list slower than its limit is no lists, read again later, never a menu with Default only", async () => {
    const { fake, host, home } = setup({ noConnect: true, modelsMs: 2_000 }, { listsRunMs: 300 });
    expect((await host.available()).ok).toBe(true);
    expect(await host.choices!()).toBeNull();
    // Both reads run in the home folder, never where the Inbox runs.
    const reads = fake.calls().filter((call) => call.argv[0] === "--help" || call.argv[0] === "models");
    expect(reads.map((call) => call.argv[0])).toEqual(["--help", "models"]);
    expect(reads.every((call) => call.cwd === home)).toBe(true);
  });

  test("Stop before Oh My Pi ever answered: it saved no session file, so a reply says there is nothing to continue and starts nothing", async () => {
    const { fake, host, started } = setup({ noConnect: false });
    const { launch, session } = await started();
    await host.stop(session);
    expect(fake.exits()).toMatchObject([{ sessionId: session, why: "stdin", aborted: true }]);
    expect(fake.sessionFiles()).toEqual([]);
    const early = await host.resume(launch);
    expect(early.failure).toEqual({ code: "failed", text: "Oh My Pi had not saved this session yet, so there is nothing to continue. Start a new Oh My Pi session." });
    expect(fake.starts()).toHaveLength(1);
  });

  test("a session Oh My Pi saved: Stop, then a reply resumes that id and file", async () => {
    const { fake, host, started, overlay } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const { launch, session } = await started();
    // Its first turn ended (as an answer, it writes the session file).
    await until("the session file", () => fake.sessionFiles().length === 1);
    await host.stop(session);
    const resumed = await host.resume(launch);
    expect(resumed.failure).toBeNull();
    expect(fake.starts()).toHaveLength(2);
    expect(fake.starts()[1]!.argv).toEqual(["--mode", "rpc", "--allow-home", "--resume", session, ...overlay(launch)]);
    expect(fake.sessionFiles()).toHaveLength(1);
    expect((await host.sessions())(session)).toMatchObject({ state: "running" });
  }, 15_000);

  test("a run that ends in an error: its one note as Oh My Pi, and the host says so for the run line until a reply starts it again", async () => {
    const { fake, host, started, agentNotes } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const { launch, session, root } = await started();
    const note = await until("the note in the thread", () => agentNotes(root)[0]);
    expect(note.body).toBe("Oh My Pi's turn ended with an error: 401 expired");
    expect(note.author).toMatchObject({ kind: "agent", host: "pi", session, name: "Oh My Pi" });
    // The engine's run line reads this ("couldn't answer"); `noted`: the note above is the only one.
    expect(host.turnError!(launch, session)).toMatchObject({ text: "401 expired", noted: true });
    // A reply that starts it again: the new process's run ends well, and the line has nothing to say.
    fake.configure({ turnError: null });
    await host.stop(session);
    expect((await host.resume(launch)).failure).toBeNull();
    expect(host.turnError!(launch, session)).toBeNull();
    expect(agentNotes(root)).toHaveLength(1);
  }, 15_000);

  test("an extension dialog (an approval Oh My Pi asks before an action) is answered Cancel, and the thread says so as Oh My Pi", async () => {
    const { fake, started, agentNotes } = setup({ noConnect: true, dialogOnStart: true, dialog: { method: "select", title: "Allow bash: rm -rf build?", options: ["Approve", "Deny"] } });
    const { root, session } = await started();
    expect((await until("the dialog answered", () => fake.dialogs()[0])).response).toMatchObject({ cancelled: true });
    const note = await until("the note in the thread", () => agentNotes(root)[0]);
    expect(note.author).toMatchObject({ kind: "agent", host: "pi", session, name: "Oh My Pi" });
    expect(note.body).toBe("Oh My Pi asked something the Inbox can't show yet (“Allow bash: rm -rf build?”); answered Cancel.");
  });

  // Oh My Pi's approval prompt in RPC mode (tools/approval.ts requestApproval): a select titled "Allow tool: <name>",
  // the call's details below, its approve-once choice, any session choice, and Deny last.
  const approval = (tool: string, options: string[]) => ({ method: "select" as const, title: `Allow tool: ${tool}\nCommand: rm -rf build`, options });
  const WITH_GRANTS = ["Approve Directory: harbor", "Approve", "Always Approve Directory: harbor", "Always Approve", "Approve Once", "Deny"];

  test("its approval for the Inbox's own tool is approved for that call, on a launch without full permissions: no Cancel, no note", async () => {
    const { fake, started, agentNotes } = setup({ noConnect: true, dialogOnStart: true, dialog: approval("plannotator_inbox", ["Approve", "Approve plannotator_inbox for this session", "Deny"]) });
    const { root } = await started();
    expect((await until("the dialog answered", () => fake.dialogs()[0])).response).toMatchObject({ type: "extension_ui_response", value: "Approve" });
    await Bun.sleep(300);
    expect(agentNotes(root)).toEqual([]);
  });

  test("another tool's approval while Oh My Pi is still coming up (it would hold the start) is answered Cancel, with the note", async () => {
    const { fake, started, agentNotes } = setup({ noConnect: true, dialogOnStart: true, dialog: approval("bash", WITH_GRANTS) });
    const { root } = await started();
    expect((await until("the dialog answered", () => fake.dialogs()[0])).response).toMatchObject({ cancelled: true });
    expect((await until("the note in the thread", () => agentNotes(root)[0])).body).toContain("answered Cancel");
  });

  /** The permission card in the thread: its message and its one question. */
  const cardOf = (store: InboxStore, root: InboxMessage) => {
    for (const id of store.threadMessageIds(root.thread_id)) {
      const message = store.message(id)!;
      const q = store.questionsOf(id)[0];
      if (message.author.kind === "agent" && isInboxPermissionSession(message.author.session) && q) return { id, message, q };
    }
    return null;
  };
  /** Every permission card in the thread, oldest first. */
  const cardsOf = (store: InboxStore, root: InboxMessage) =>
    store.threadMessageIds(root.thread_id).flatMap((id) => {
      const message = store.message(id)!;
      const q = store.questionsOf(id)[0];
      return message.author.kind === "agent" && isInboxPermissionSession(message.author.session) && q ? [{ id, message, q }] : [];
    });
  /** The person's answer on the card, the way the window sends it (a Deny's reason as `other`). */
  const answerCard = (store: InboxStore, card: NonNullable<ReturnType<typeof cardOf>>, label: string, reason?: string) => {
    const picked = { v: 1 as const, key: card.q.key, kind: "single" as const, prompt: card.q.prompt, selected: [label], ...(reason ? { other: reason } : {}) };
    const saved = store.savePicks(card.id, [{ key: card.q.key, revision: card.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    store.sendReply(card.id, { idempotency_key: `answer-${card.id}`, questions: [{ key: card.q.key, revision: saved[0]!.revision }] });
  };
  /** A turn once the session is up (after the fake answered `get_state`), whose first step is this dialog (Oh My Pi asking mid-turn). */
  const midTurn = (dialog: Record<string, unknown> | Record<string, unknown>[]) => ({ noConnect: true, turnOnStart: true, turnAfterState: true, turnOnStartMs: 300, dialog: dialog as never });
  /** The steers the session got over RPC. */
  const steers = (rpc: () => { type: string }[]) => rpc().filter((call) => call.type === "steer") as { type: string; message: string }[];

  test("another tool's approval mid-turn on a launch without full permissions is a card: Allow once answers its approve-this-call-only choice", async () => {
    const { fake, started, store, perms } = setup(midTurn(approval("bash", WITH_GRANTS)));
    const { root } = await started();
    const card = await until("the card", () => cardOf(store, root));
    // The command card, with the command Oh My Pi showed; Allow once and Deny, nothing that remembers.
    expect(card.q.prompt).toBe("Oh My Pi wants to run a command");
    expect(card.message.body).toContain("rm -rf build");
    expect(card.q.choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
    // No folder line: Oh My Pi's bash may run in a `cwd` of its own that the prompt does not show.
    expect(readInboxPermissionBody(card.message.body).folder).toBeNull();
    expect(card.message.body.split("\n").some((line) => line.startsWith("in `"))).toBe(false);
    expect(fake.dialogs()).toEqual([]);
    answerCard(store, card, "Allow once");
    // "Approve Once", never "Approve" (with grants offered, that is the target grant).
    expect((await until("the dialog answered", () => (perms.sweep(), fake.dialogs()[0]))).response).toMatchObject({ type: "extension_ui_response", value: "Approve Once" });
  }, 20_000);

  test("an approval the command card can't show whole is the tool's card with every line of Oh My Pi's prompt; Deny answers Deny", async () => {
    const title = "Allow tool: write\nPath: /harbor/notes.md\nReason: outside the project";
    const { fake, started, store, perms, rpc } = setup(midTurn({ method: "select", title, options: ["Approve", "Approve write for this session", "Deny"] }));
    const { root } = await started();
    const card = await until("the card", () => cardOf(store, root));
    expect(card.q.prompt).toBe("Oh My Pi wants to use `write`");
    for (const line of title.split("\n")) expect(card.message.body).toContain(line);
    expect(card.q.choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
    expect(readInboxPermissionBody(card.message.body).folder).toBeNull();
    answerCard(store, card, "Deny");
    expect((await until("the dialog answered", () => (perms.sweep(), fake.dialogs()[0]))).response).toMatchObject({ type: "extension_ui_response", value: "Deny" });
    // No reason given: nothing follows the Deny.
    await Bun.sleep(300);
    expect(steers(rpc)).toEqual([]);
  }, 20_000);

  test("Deny with a reason: Oh My Pi gets Deny, then the reason as a steer for the turn's next step", async () => {
    const { fake, started, store, perms, rpc } = setup(midTurn(approval("bash", ["Approve", "Deny"])));
    const { root, session } = await started();
    const card = await until("the card", () => cardOf(store, root));
    answerCard(store, card, "Deny", "Keep the build folder, I need it.");
    expect((await until("the dialog answered", () => (perms.sweep(), fake.dialogs()[0]))).response).toMatchObject({ type: "extension_ui_response", value: "Deny" });
    const [steer] = await until("the reason steered", () => (steers(rpc).length > 0 ? steers(rpc) : null));
    expect(steer).toMatchObject({ type: "steer", from: session, message: "The person denied that in the Inbox: Keep the build folder, I need it." });
    expect(steers(rpc)).toHaveLength(1);
  }, 20_000);

  test("two approval dialogs at once: two cards, each answered on its own", async () => {
    const one = { method: "select", title: "Allow tool: bash\nCommand: rm -rf build", options: ["Approve", "Deny"] };
    const two = { method: "select", title: "Allow tool: write\nPath: /harbor/notes.md", options: ["Approve", "Deny"] };
    const { fake, started, store, perms } = setup(midTurn([one, two]));
    const { root } = await started();
    const cards = await until("both cards", () => (cardsOf(store, root).length === 2 ? cardsOf(store, root) : null));
    const bash = cards.find((c) => c.message.body.includes("rm -rf build"))!;
    const write = cards.find((c) => c.message.body.includes("/harbor/notes.md"))!;
    expect(bash.id).not.toBe(write.id);
    // The second answered first; the first still waits on its card.
    answerCard(store, write, "Deny");
    const first = await until("one dialog answered", () => (perms.sweep(), fake.dialogs()[0]));
    expect(first).toMatchObject({ title: two.title, response: { value: "Deny" } });
    expect(store.questionsOf(bash.id)[0]!.state).not.toBe("superseded");
    answerCard(store, bash, "Allow once");
    const second = await until("the other answered", () => (perms.sweep(), fake.dialogs()[1]));
    expect(second).toMatchObject({ title: one.title, response: { value: "Approve" } });
  }, 20_000);

  test("a prompt Oh My Pi already cut (its `[…Nch elided…]`) is never a card: Cancel, with the note", async () => {
    // Oh My Pi's own shape (tools/approval.ts truncateForPrompt): the first 2,000 characters, then the marker.
    const cut = `Allow tool: write\nPath: /harbor/big.txt\nContent:\n${"x".repeat(2_000)}[…4000ch elided…]`;
    const { fake, started, store, agentNotes } = setup(midTurn({ method: "select", title: cut, options: ["Approve", "Deny"] }));
    const { root } = await started();
    expect((await until("the dialog answered", () => fake.dialogs()[0])).response).toMatchObject({ cancelled: true });
    expect((await until("the note", () => agentNotes(root)[0])).body).toContain("answered Cancel");
    expect(cardOf(store, root)).toBeNull();
  }, 20_000);

  test("a card no dialog waits on any more (the Inbox started again) is withdrawn by the next sweep", async () => {
    const { started, store, restartedPerms } = setup(midTurn({ ...approval("bash", ["Approve", "Deny"]), waitMs: 30_000 }));
    const { root } = await started();
    const card = await until("the card", () => cardOf(store, root));
    // A new Inbox over the same data: it holds no dialog behind the card.
    restartedPerms().sweep();
    expect(store.questionsOf(card.id)[0]!.state).toBe("superseded");
    expect(store.message(store.threadMessageIds(root.thread_id).at(-1)!)!.body).toBe("No longer waiting.");
  }, 20_000);

  test("the command card only for one command line; a compound or annotated prompt is shown whole as the tool's card", () => {
    const event = (title: string) => ompPermissionEvent({ tool: "bash", title }, "s1", "/harbor");
    expect(event("Allow tool: bash\nCommand: ls -la")).toMatchObject({ tool_name: "Bash", tool_input: { command: "ls -la" } });
    for (const title of ["Allow tool: bash\nCommand:\n  ? rm -rf a (requires approval)", "Allow tool: bash\nReason: x\nCommand: ls", "Allow tool: bash\nCommand: ls\nFolder: /harbor"]) {
      expect(event(title)).toMatchObject({ tool_name: "bash", tool_input: { prompt: title.split("\n") } });
    }
    // A tool name the card would draw in a built-in way (from a title) never is one.
    expect(ompPermissionEvent({ tool: "Bash", title: "Allow tool: Bash\nCommand: ls" }, "s1", null).tool_name).toBe("tool: Bash");
  });

  test("a prompt carrying Oh My Pi's elision marker on any line is not one to card", () => {
    const prompt = (title: string) => ompApprovalPrompt({ method: "select", id: "d1", title, options: ["Approve", "Deny"] });
    const long = "y".repeat(2_000);
    expect(prompt("Allow tool: bash\nCommand: ls")).not.toBeNull();
    for (const title of [
      // bash.ts formatApprovalDetails: one long command.
      `Allow tool: bash\nCommand: ${long}[…512ch elided…]`,
      // bash.ts compound rows: a long segment, then its reason.
      `Allow tool: bash\nCommand:\n  ✓ cd /harbor (allowed: cd *)\n  ? ${long}[…77ch elided…] (requires approval)`,
      // write.ts: the content, cut, on its own lines.
      `Allow tool: write\nPath: /harbor/a.txt\nContent:\n${long}[…9ch elided…]`,
      // approval.ts formatApprovalArguments: an MCP tool's arguments.
      `Allow tool: mcp__github_create_issue\nArguments:\n{"body":"${long}[…3001ch elided…]`,
    ]) expect(prompt(title)).toBeNull();
  });

  test("Oh My Pi closing the dialog itself withdraws the card", async () => {
    const { fake, started, store, perms } = setup(midTurn({ ...approval("bash", ["Approve", "Deny"]), cancelAfterMs: 1_000 }));
    const { root } = await started();
    const card = await until("the card", () => cardOf(store, root));
    expect((await until("the agent closed it", () => fake.dialogs()[0])).response).toEqual({ closedByAgent: true });
    await until("the card withdrawn", () => store.questionsOf(card.id)[0]!.state === "superseded");
    expect(store.message(store.threadMessageIds(root.thread_id).at(-1)!)!.body).toBe("No longer waiting.");
  }, 20_000);

  test("the process ending withdraws the card; Stop or Delete (withdrawAll) withdraws it too", async () => {
    const one = setup(midTurn({ ...approval("bash", ["Approve", "Deny"]), waitMs: 30_000 }));
    const first = await one.started();
    const card = await until("the card", () => cardOf(one.store, first.root));
    await one.host.stop(first.session);
    await until("the card withdrawn", () => one.store.questionsOf(card.id)[0]!.state === "superseded");

    const two = setup(midTurn({ ...approval("bash", ["Approve", "Deny"]), waitMs: 30_000 }));
    const second = await two.started();
    const open = await until("the card", () => cardOf(two.store, second.root));
    two.perms.withdrawAll(two.store.message(second.root.id)!);
    expect(two.store.questionsOf(open.id)[0]!.state).toBe("superseded");
  }, 30_000);

  test("a select that only looks like an approval is never carded: Cancel and the note, as before", async () => {
    for (const options of [["Yes", "No"], ["Approve", "Deny", "Maybe"], ["Approve Once", "Deny"]]) {
      const { fake, started, store, agentNotes } = setup(midTurn(approval("bash", options)));
      const { root } = await started();
      expect((await until("the dialog answered", () => fake.dialogs()[0])).response).toMatchObject({ cancelled: true });
      expect((await until("the note", () => agentNotes(root)[0])).body).toContain("answered Cancel");
      expect(cardOf(store, root)).toBeNull();
    }
  }, 30_000);

  test("on a launch recorded with full permissions every approval is approved once (never a choice that remembers)", async () => {
    const { fake, started, agentNotes } = setup({ noConnect: true, dialogOnStart: true, dialog: approval("bash", WITH_GRANTS) });
    const { root } = await started(true);
    expect((await until("the dialog answered", () => fake.dialogs()[0])).response).toMatchObject({ type: "extension_ui_response", value: "Approve Once" });
    await Bun.sleep(300);
    expect(agentNotes(root)).toEqual([]);
  });

  test("on a launch recorded with full permissions a dialog that is not an approval is still answered Cancel", async () => {
    const { fake, started, agentNotes } = setup({ noConnect: true, dialogOnStart: true, dialog: { method: "select", title: "Which branch should I use?", options: ["Approve", "Deny"] } });
    const { root } = await started(true);
    expect((await until("the dialog answered", () => fake.dialogs()[0])).response).toMatchObject({ cancelled: true });
    expect((await until("the note in the thread", () => agentNotes(root)[0])).body).toContain("answered Cancel");
  });

  test("which approvals are answered, and with which choice", () => {
    const of = (tool: string, options: string[]) => approval(tool, options);
    // The Inbox MCP server's tools as Oh My Pi names them count as its own: exactly those names.
    expect(ompApprovalAnswer(of("mcp__plannotator_inbox_send_message", ["Approve", "Deny"]), false)).toBe("Approve");
    expect(ompApprovalAnswer(of("mcp__plannotator_inbox_inbox_help", ["Approve", "Deny"]), false)).toBe("Approve");
    // With grants offered, its approve-this-call-only choice ("Approve" is then a grant that remembers).
    expect(ompApprovalAnswer(of("mcp__plannotator_inbox_read_thread", WITH_GRANTS), false)).toBe("Approve Once");
    expect(ompApprovalAnswer(of("plannotator_inbox", WITH_GRANTS), false)).toBe("Approve Once");
    // Another server whose name only starts the same (`Plannotator Inbox Extras`, or `plannotator` with a tool
    // `inbox_x`): not the Inbox's, never approved on a launch without full permissions.
    expect(ompApprovalAnswer(of("mcp__plannotator_inbox_extras_send_message", ["Approve", "Deny"]), false)).toBeNull();
    expect(ompApprovalAnswer(of("mcp__plannotator_inbox_x", ["Approve", "Deny"]), false)).toBeNull();
    expect(ompApprovalAnswer(of("mcp__other_tool", ["Approve", "Deny"]), false)).toBeNull();
    // No approve-once choice offered: nothing is picked for the person.
    expect(ompApprovalAnswer(of("bash", ["Always Approve", "Deny"]), true)).toBeNull();
    // Not a select, or a title that only mentions the words further down: not an approval.
    expect(ompApprovalAnswer({ method: "confirm", title: "Allow tool: bash" }, true)).toBeNull();
    expect(ompApprovalAnswer({ method: "select", title: "Note\nAllow tool: bash", options: ["Approve", "Deny"] }, true)).toBeNull();
  });

  test("Oh My Pi's form (how its ask tool asks in RPC mode) is answered Cancel as well, and the thread says so: the session never waits on it", async () => {
    const { fake, started, agentNotes } = setup({ noConnect: true, turnOnStart: true, dialog: { method: "form", title: "Which branch should I use?" } });
    const { root, session } = await started();
    const asked = await until("the form answered", () => fake.dialogs()[0], 5_000);
    expect(asked.response).toMatchObject({ cancelled: true });
    const note = await until("the note in the thread", () => agentNotes(root)[0]);
    expect(note.author).toMatchObject({ kind: "agent", host: "pi", session, name: "Oh My Pi" });
    // A form has no title: the note without one.
    expect(note.body).toBe("Oh My Pi asked something the Inbox can't show yet; answered Cancel.");
  });

  test("the stopped line after an Inbox restart", () => {
    expect(OMP_STOPPED_NOTE).toBe("An Oh My Pi session runs only while the Inbox runs. Your reply continues it.");
  });

  test("offered only with omp new enough and the extension in Oh My Pi's plugin record; the line names the one command", async () => {
    const { fake, host, home } = setup();
    expect(await host.available()).toEqual({ ok: true, version: "19.2.1" });
    fake.setExtension(false);
    const off = await host.available();
    expect(off).toMatchObject({ ok: false, missing: false, code: "plugin_off" });
    // This computer's refusal reads "Oh My Pi can't be started here: <reason>. Nothing was sent."
    expect(off.ok ? "" : `${off.reason}.`).toContain("Run `omp plugin install @plannotator/pi-extension` on this computer, then try again.");
    expect(inboxLaunchNotReadyWords({ agent: "Oh My Pi", code: "plugin_off", machine: null }).fix).toBe("Run `omp plugin install @plannotator/pi-extension` on this computer, then try again.");
    expect(inboxLaunchNotReadyWords({ agent: "Oh My Pi", code: "plugin_off", machine: "fern-api" })).toEqual({
      line: "Oh My Pi isn't ready on fern-api: Plannotator's Pi extension isn't installed there",
      fix: "Run `omp plugin install @plannotator/pi-extension` on fern-api, then try again.",
      command: "omp plugin install @plannotator/pi-extension",
    });
    // Turned off in the lock (`omp plugin disable`): not offered.
    fake.setExtension(true);
    const lock = join(home, ".omp", "plugins", "omp-plugins.lock.json");
    writeFileSync(lock, JSON.stringify({ plugins: { "@plannotator/pi-extension": { version: "0.28.70", enabledFeatures: null, enabled: false } }, settings: {} }));
    expect(await host.available()).toMatchObject({ ok: false, code: "plugin_off" });
    // Listed in its agent dir's settings instead: offered.
    writeFileSync(join(home, ".omp", "agent", "settings.json"), JSON.stringify({ extensions: ["npm:@plannotator/pi-extension"] }));
    expect(await host.available()).toMatchObject({ ok: true });
    fake.configure({ version: "19.1.0" });
    expect(await host.available()).toMatchObject({ ok: false, reason: "Oh My Pi 19.1.0 is older than 19.2.1", code: "too_old" });
    fake.setInstalled(false);
    expect(await host.available()).toMatchObject({ ok: false, missing: true, code: "missing" });
  });

  test("with the extension missing, no omp runs at all, not even --version", async () => {
    const { fake, host } = setup();
    fake.setExtension(false);
    expect(await host.available()).toMatchObject({ ok: false });
    expect(fake.calls().filter((call) => call.argv.includes("--version"))).toEqual([]);
  });

  test("purge of a scratch folder: the session files in Oh My Pi's own folder for it whose header names it", async () => {
    const { fake, host, folder, home, started } = setup({ noConnect: true, turnOnStart: true, turnError: "401 expired" });
    const { session } = await started();
    await until("the session file", () => fake.sessionFiles().length === 1);
    await host.stop(session);
    // The process got no TMPDIR, so its temp root is /tmp and the folder is named from its absolute path.
    expect(fake.sessionFiles()[0]!.startsWith(ompSessionDirOf(join(home, ".omp", "agent"), folder, home, "/tmp"))).toBe(true);
    expect((await host.purge(folder)).skipped).toBeUndefined();
    expect(fake.sessionFiles()).toEqual([]);
  }, 15_000);
});

describe("Oh My Pi's plugin record, as its loader reads it", () => {
  /** A plugins folder holding `pi-subagents` by `omp plugin install`, and Plannotator's extension as `link` says. */
  function plugins(input: { lock?: boolean; enabled?: boolean; entry: "link" | "dangling" | "folder" | "none" }) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-omp-link-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const dir = join(root, "plugins");
    const checkout = join(root, "checkout", "pi-extension");
    mkdirSync(join(dir, "node_modules", "@plannotator"), { recursive: true });
    mkdirSync(checkout, { recursive: true });
    writeFileSync(join(checkout, "package.json"), JSON.stringify({ name: "@plannotator/pi-extension", version: "0.29.6", pi: {} }));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "omp-plugins", private: true, dependencies: { "pi-subagents": "^1.0.0" } }));
    const entries: Record<string, unknown> = { "pi-subagents": { version: "1.0.0", enabledFeatures: null, enabled: true } };
    if (input.lock !== false) entries["@plannotator/pi-extension"] = { version: "0.29.6", enabledFeatures: null, enabled: input.enabled !== false };
    writeFileSync(join(dir, "omp-plugins.lock.json"), JSON.stringify({ plugins: entries, settings: {} }));
    const at = join(dir, "node_modules", "@plannotator", "pi-extension");
    if (input.entry === "link") symlinkSync(checkout, at, "dir");
    if (input.entry === "dangling") symlinkSync(join(root, "gone"), at, "dir");
    if (input.entry === "folder") cpSync(checkout, at, { recursive: true });
    return dir;
  }

  test("a checkout `omp plugin link` linked (a lock entry, no dependency) is installed; a link to nothing, a disabled one, a stray folder or a link the lock does not name is not", () => {
    expect(ompPluginInstalled(plugins({ entry: "link" }))).toBe(true);
    expect(ompPluginInstalled(plugins({ entry: "dangling" }))).toBe(false);
    expect(ompPluginInstalled(plugins({ entry: "link", enabled: false }))).toBe(false);
    // Oh My Pi skips a lock entry that is neither a dependency nor a link ("stale lockfile entry").
    expect(ompPluginInstalled(plugins({ entry: "folder" }))).toBe(false);
    expect(ompPluginInstalled(plugins({ entry: "link", lock: false }))).toBe(false);
    expect(ompPluginInstalled(plugins({ entry: "none" }))).toBe(false);
  });

  /** A plugins folder where `omp plugin install` listed the extension as a dependency, with its lock entry as given. */
  function installed(input: { pkg: boolean; lockEntry?: Record<string, unknown> | "none" }) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-omp-dep-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const dir = join(root, "plugins");
    const at = join(dir, "node_modules", "@plannotator", "pi-extension");
    mkdirSync(at, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "omp-plugins", private: true, dependencies: { "@plannotator/pi-extension": "^0.29.6" } }));
    if (input.pkg) writeFileSync(join(at, "package.json"), JSON.stringify({ name: "@plannotator/pi-extension", version: "0.29.6", pi: {} }));
    const entries: Record<string, unknown> = input.lockEntry === "none" ? {} : { "@plannotator/pi-extension": input.lockEntry ?? { version: "0.29.6", enabledFeatures: null, enabled: true } };
    writeFileSync(join(dir, "omp-plugins.lock.json"), JSON.stringify({ plugins: entries, settings: {} }));
    return dir;
  }

  test("a dependency counts only with its package there (an install cut short leaves none), and a lock entry without `enabled` is off, as the loader reads them", () => {
    expect(ompPluginInstalled(installed({ pkg: true }))).toBe(true);
    expect(ompPluginInstalled(installed({ pkg: true, lockEntry: "none" }))).toBe(true);
    expect(ompPluginInstalled(installed({ pkg: false }))).toBe(false);
    // The loader skips an entry whose `enabled` is not truthy (`!runtimeState.enabled`).
    expect(ompPluginInstalled(installed({ pkg: true, lockEntry: { version: "0.29.6", enabledFeatures: null } }))).toBe(false);
    expect(ompPluginInstalled(installed({ pkg: true, lockEntry: { version: "0.29.6", enabled: false } }))).toBe(false);
  });
});

describe("Oh My Pi's folders", () => {
  test("its plugin record under PI_CONFIG_DIR and a profile; XDG data only once that folder exists", () => {
    const env = (values: Record<string, string>) => (name: string) => values[name];
    expect(ompPluginsDirs(env({}), "/home/ada", "linux")).toEqual(["/home/ada/.omp/plugins"]);
    expect(ompPluginsDirs(env({ PI_CONFIG_DIR: ".omp-work", OMP_PROFILE: "quill" }), "/home/ada", "linux")).toEqual(["/home/ada/.omp-work/profiles/quill/plugins"]);
    expect(ompPluginsDirs(env({ XDG_DATA_HOME: "/nowhere-at-all" }), "/home/ada", "linux")).toEqual(["/home/ada/.omp/plugins"]);
  });

  test("its profile, agent dir and sessions root as Oh My Pi resolves them (XDG, `default`, an override a parent's profile set)", () => {
    const env = (values: Record<string, string>) => (name: string) => values[name];
    const xdg = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-omp-xdg-")));
    cleanup.push(() => rmSync(xdg, { recursive: true, force: true }));
    // `default` and an empty OMP_PROFILE are the default profile (an empty one wins over PI_PROFILE).
    expect(ompAgentDir(env({ OMP_PROFILE: "default" }), "/home/ada")).toBe("/home/ada/.omp/agent");
    expect(ompAgentDir(env({ OMP_PROFILE: "", PI_PROFILE: "quill" }), "/home/ada")).toBe("/home/ada/.omp/agent");
    expect(ompAgentDir(env({ PI_PROFILE: "quill" }), "/home/ada")).toBe("/home/ada/.omp/profiles/quill/agent");
    // A PI_CODING_AGENT_DIR that is PI_PROFILE's own agent dir is a parent's profile, not an override.
    expect(ompAgentDir(env({ OMP_PROFILE: "", PI_PROFILE: "quill", PI_CODING_AGENT_DIR: "/home/ada/.omp/profiles/quill/agent" }), "/home/ada")).toBe("/home/ada/.omp/agent");
    expect(ompAgentDir(env({ PI_CODING_AGENT_DIR: "/srv/agent" }), "/home/ada")).toBe("/srv/agent");
    // Sessions: under the agent dir, until $XDG_DATA_HOME/omp exists (no `agent/` there); never with an override.
    expect(ompSessionsRoot(env({ XDG_DATA_HOME: xdg }), "/home/ada", "linux")).toBe("/home/ada/.omp/agent/sessions");
    mkdirSync(join(xdg, "omp", "profiles", "quill"), { recursive: true });
    expect(ompSessionsRoot(env({ XDG_DATA_HOME: xdg }), "/home/ada", "linux")).toBe(join(xdg, "omp", "sessions"));
    expect(ompSessionsRoot(env({ XDG_DATA_HOME: xdg }), "/home/ada", "win32")).toBe("/home/ada/.omp/agent/sessions");
    expect(ompSessionsRoot(env({ XDG_DATA_HOME: xdg, PI_CODING_AGENT_DIR: "/srv/agent" }), "/home/ada", "linux")).toBe("/srv/agent/sessions");
    expect(ompSessionsRoot(env({ XDG_DATA_HOME: xdg, OMP_PROFILE: "quill" }), "/home/ada", "darwin")).toBe(join(xdg, "omp", "profiles", "quill", "sessions"));
    expect(ompPluginsDirs(env({ XDG_DATA_HOME: xdg, OMP_PROFILE: "quill" }), "/home/ada", "darwin")[0]).toBe(join(xdg, "omp", "profiles", "quill", "plugins"));
  });

  test("its sessions folder names: under the temp root, under home, anywhere else", () => {
    const agent = "/home/ada/.omp/agent";
    expect(ompSessionDirOf(agent, "/home/ada/code/ledger", "/home/ada", "/tmp-root-that-is-not-there")).toBe(`${agent}/sessions/-code-ledger`);
    expect(ompSessionDirOf(agent, "/home/ada", "/home/ada", "/tmp-root-that-is-not-there")).toBe(`${agent}/sessions/-`);
    expect(ompSessionDirOf(agent, "/srv/quill-docs", "/home/ada", "/tmp-root-that-is-not-there")).toBe(`${agent}/sessions/--srv-quill-docs--`);
    expect(ompSessionDirOf(agent, "/tmp-root-that-is-not-there/x/y", "/home/ada", "/tmp-root-that-is-not-there")).toBe(`${agent}/sessions/-tmp-x-y`);
  });
});

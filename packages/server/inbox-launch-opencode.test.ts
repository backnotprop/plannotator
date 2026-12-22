import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { coordinatorWatchStateOf } from "../../tests/helpers/coordinator-watch-state";
import { installFakeOpenCodeLaunch, type FakeOpenCodeLaunchState } from "../../tests/helpers/fake-opencode-launch";
import { stubBridge } from "../../tests/helpers/stub-bridge";
import { createInboxLaunch } from "./inbox-launch";
import { OPENCODE_FORM_ELSEWHERE, OPENCODE_LAUNCH_ENV, OPENCODE_LAUNCH_WATCH_ENV, parseOpenCodeWatchList } from "@plannotator/shared/inbox/opencode-launch";
import { createOpenCodeLaunchHost, installedOpenCodePlugin, openCodeSpawnEnv } from "./inbox-launch-opencode";
import { createAgentEnvironmentFor } from "./inbox-agents";
import type { LaunchHostContext } from "./inbox-launch-host";
import type { InboxLaunchRecord } from "@plannotator/core/inbox-types";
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

/** OpenCode's lists in To once read: not the stand-in while they are read (past compose's 250 ms). */
const listedChoices = (t: ReturnType<typeof setup>) =>
  until("the lists", async () => {
    const choices = (await t.launch.composeBlock())!.agents.find((a) => a.agent === "opencode")?.choices;
    return choices && choices.models.length > 0 ? choices : null;
  });

const cachedPlugin = (home: string, version: string, launches: boolean, generation = "1794443408253", shares = false) => {
  const dir = join(home, ".cache", "opencode", "npm", "@plannotator", "opencode@latest", generation, "node_modules", "@plannotator", "opencode");
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@plannotator/opencode", version }));
  writeFileSync(join(dir, "dist", "server.js"), launches ? `const watch = process.env.${OPENCODE_LAUNCH_ENV};${shares ? ` const list = process.env.${OPENCODE_LAUNCH_WATCH_ENV};` : ""}` : "export default {};");
};

/** `full`: Settings → Agents' "Start new sessions with full permissions" as the person set it (absent: never set). */
/** `shares`: the installed plugin can live on the Inbox's shared server (else one server per session, as an older plugin). */
function setup(options: { state?: FakeOpenCodeLaunchState; plugin?: boolean; withOpenCode?: boolean; rex?: boolean; full?: boolean; shares?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-opencode-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  for (const dir of [home, dataDir, folder, join(home, ".config", "opencode")]) mkdirSync(dir, { recursive: true });
  if (options.plugin !== false) writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ plugins: ["@plannotator/opencode"] }));
  if (options.shares) cachedPlugin(home, "0.30.0", true, "1794443408253", true);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, ...(options.rex ? { startIn: "rex" } : {}), ...(options.full !== undefined ? { fullPermissions: options.full } : {}) } }));
  // Rex chosen: the tabs it was asked for (a stand-in for inbox-rex.ts; no Rex is reached).
  const rexTabs: { command: string; tab: string }[] = [];
  // What the person's login shell sets besides the base (a key added to their shell rc).
  let login: Record<string, string> = {};
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  const fake = installFakeOpenCodeLaunch(join(root, "fake"), options.state ?? {});
  const bin = options.withOpenCode === false ? join(root, "empty-bin") : fake.bin;
  mkdirSync(bin, { recursive: true });
  const path = `${bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake opencode2)
  });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  const bridge = stubBridge(dataDir, store);
  cleanup.push(() => bridge.stop());
  const engine = () => createInboxLaunch({
    store,
    live: { runStateOf: (session) => bridge.runStateOf(session) },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path, LOGIN_ONLY: "from-login", OPENCODE: "1", PLANNOTATOR_PORT: "1", PLANNOTATOR_TEST_SANDBOX: "1", ...login }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["plannotator"],
    ...(options.rex
      ? {
          rex: {
            open: async (request: { command: string; tab: string }) => (rexTabs.push({ command: request.command, tab: request.tab }), { opened: true as const, session: "session:x", window: "window:y", block: "block:z", line: "Rex · project / OpenCode" }),
            appAttachedNow: async () => true,
            paneGone: async () => null,
            closePane: async () => "closed" as const,
          },
        }
      : {}),
  });
  let launch = engine();
  cleanup.push(() => launch.stop());
  /** The Inbox quits and starts again on the same data dir. */
  const restart = () => {
    launch.stop();
    launch = engine();
  };
  let sent = 0;
  const send = async (body: string, choice: { model?: string; effort?: string; primary_agent?: string } = {}) => {
    const target = launch.target({ launch: { agent: "opencode", project_id: project.id, ...choice } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: sent++ ? `Tidy ${sent}` : "Tidy", launch: prepared.launch }).message;
    launch.begin(message);
    return message;
  };
  const stopRoute = (launchId: string) =>
    launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/stop`, "local");
  return {
    home, store, project, folder, dataDir, fake, send, stopRoute, rexTabs, restart,
    get launch() {
      return launch;
    },
    setLogin: (next: Record<string, string>) => (login = next),
  };
}

/** The OpenCode host alone, its CLI on PATH as `name` (OpenCode 2 may be installed as `opencode`). */
function bareHost(name: "opencode" | "opencode2", state: FakeOpenCodeLaunchState & { idleMs?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-opencode-host-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  const bin = join(root, "bin");
  for (const dir of [home, dataDir, folder, bin, join(home, ".config", "opencode")]) mkdirSync(dir, { recursive: true });
  // OpenCode 2's config (`plugins`): an `opencode` on PATH is that generation.
  writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ plugins: ["@plannotator/opencode"] }));
  const fake = installFakeOpenCodeLaunch(join(root, "fake"), state);
  symlinkSync(join(fake.bin, "opencode2"), join(bin, name));
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake opencode2)
  });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin` };
  const ctx = {
    dataDir,
    homeDir: home,
    platform: process.platform,
    selfCommand: ["plannotator"],
    ownEnv: () => env,
    environment: async () => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env }),
    shell: () => null,
    loginEnv: async () => env,
    launchDir: (id: string) => join(dataDir, "launch", id),
    startLog: () => {},
    displayFolder: (p: string) => p,
    bridge: { runStateOf: () => null },
    log: () => {},
  } as unknown as LaunchHostContext;
  // Another Inbox on the same data dir (one restarted), with its own options.
  const again = (options: Parameters<typeof createOpenCodeLaunchHost>[1] = {}) => {
    const next = createOpenCodeLaunchHost(ctx, options);
    cleanup.push(() => next.close());
    return next;
  };
  const host = again(state.idleMs === undefined ? {} : { idleMs: state.idleMs });
  return { host, folder, fake, home, dataDir, again };
}

describe("OpenCode through the launch engine, against the fake opencode2", () => {
  test("To offers OpenCode only with OpenCode 2, Plannotator's plugin, and a plugin new enough", async () => {
    const ready = setup();
    expect((await ready.launch.composeBlock())!.agents.map((a) => a.agent)).toContain("opencode");

    const missing = setup({ withOpenCode: false });
    expect((await missing.launch.composeBlock())!.not_ready).toContainEqual({ agent: "opencode", name: "OpenCode", code: "missing" });

    const noPlugin = setup({ plugin: false });
    expect((await noPlugin.launch.composeBlock())!.not_ready).toContainEqual({ agent: "opencode", name: "OpenCode", code: "plugin_off" });

    const oldPlugin = setup();
    cachedPlugin(oldPlugin.home, "0.28.61", false);
    expect((await oldPlugin.launch.composeBlock())!.not_ready).toContainEqual({ agent: "opencode", name: "OpenCode", code: "too_old" });

    const oldOpenCode = setup({ state: { version: "2.0.0" } });
    expect((await oldOpenCode.launch.composeBlock())!.not_ready).toContainEqual({ agent: "opencode", name: "OpenCode", code: "too_old" });
  });

  test("Send starts a private server in the folder whose plugin watches new sessions, makes the session with the picked model and variant, and the plugin takes the root", async () => {
    const t = setup();
    const choices = await listedChoices(t);
    expect(choices).toMatchObject({ models: ["opencode/flint-40b-free", "opencode/big-pickle"], effort_word: "Variant" });
    expect(choices.model_efforts).toEqual({ "opencode/flint-40b-free": ["low", "medium", "high", "xhigh", "max"], "opencode/big-pickle": [] });

    const root = await t.send("Tidy the readme.", { model: "opencode/flint-40b-free", effort: "high" });
    const session = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.to).toEqual({ host: "opencode", session });
    const [start] = t.fake.starts();
    expect(start!.argv.slice(0, 3)).toEqual(["serve", "--hostname", "127.0.0.1"]);
    expect(start!.cwd).toBe(t.folder);
    expect(start!.env).toMatchObject({ PLANNOTATOR_INBOX_TOOL: "1", PLANNOTATOR_INBOX_LAUNCHED: "1", PLANNOTATOR_DATA_DIR: t.dataDir, LOGIN_ONLY: "from-login" });
    expect(start!.env.PLANNOTATOR_INBOX_LAUNCHED_SESSION).toBeUndefined();
    expect(start!.env.OPENCODE).toBeUndefined();
    const [created] = t.fake.http("POST", /^\/api\/session$/);
    expect(created!.body).toEqual({ location: { directory: t.folder }, title: "Tidy", model: { providerID: "opencode", id: "flint-40b-free", variant: "high" } });
    await until("the root went in as a turn", () => t.fake.turns().some((turn) => turn.session === session && turn.text.includes("Tidy the readme.")));
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
  });

  test("OpenCode's own agents are offered beside the model; the one picked is the new session's agent, and one it does not list is refused", async () => {
    const t = setup({
      state: {
        agents: [
          { id: "build", mode: "primary", hidden: false },
          { id: "plan", mode: "primary", hidden: false },
          { id: "general", mode: "subagent", hidden: false },
        ],
      },
    });
    const choices = await listedChoices(t);
    expect(choices.primary_agents).toEqual(["build", "plan"]);
    await expect(t.send("Not this one.", { primary_agent: "general" })).rejects.toThrow("OpenCode has no agent general");

    const root = await t.send("Plan the readme.", { model: "opencode/big-pickle", primary_agent: "plan" });
    await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.launch).toMatchObject({ model: "opencode/big-pickle", primary_agent: "plan" });
    const [created] = t.fake.http("POST", /^\/api\/session$/);
    expect(created!.body).toEqual({ location: { directory: t.folder }, title: "Tidy", model: { providerID: "opencode", id: "big-pickle" }, agent: "plan" });
    // The next start offers it first.
    expect((await t.launch.composeBlock())!.agents.find((a) => a.agent === "opencode")?.choices?.last).toEqual({ model: "opencode/big-pickle", primary_agent: "plan" });
  });

  test("a turn that fails: one note in OpenCode's words, the line says OpenCode couldn't answer, the coordinator's watch reads it as failed, and the next good turn clears it", async () => {
    const t = setup({ state: { failTurn: "Model not found: opencode/flint-40b-free." } });
    const root = await t.send("Tidy the readme.");
    const notes = () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .filter((m) => m.author.kind === "agent" && m.body.startsWith("OpenCode's turn ended"))
        .map((m) => m.body);
    await until("the note", () => notes().length > 0);
    const failed = await until("the line", async () => {
      t.launch.sweep(true);
      const run = await t.launch.runOf(root.id);
      return run?.state === "failed" && run;
    });
    expect(failed).toMatchObject({ state: "failed", turn_error: true });
    for (let i = 0; i < 3; i++) t.launch.sweep(i % 2 === 0);
    expect(notes()).toEqual(["OpenCode's turn ended with an error: Model not found: opencode/flint-40b-free."]);
    expect(coordinatorWatchStateOf(root.thread_id, failed)).toBe("failed");

    t.fake.set({});
    const good = t.store.sendReply(root.id, { words: "Try once more.", idempotency_key: "reply-good" }).reply!;
    await until("the reply went in", () => t.fake.turns().some((turn) => turn.text.includes("Try once more.")) && t.store.message(good.id)!.delivery);
    await until("the line cleared", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
    expect(notes()).toHaveLength(1);
  }, 30_000);

  test("after the server restarts, a turn that fails before the plugin says which item it took offers no Try again: the answered root is never sent again", async () => {
    const t = setup({ state: { turnMs: 300 } });
    const root = await t.send("Tidy the readme.");
    await until("the root taken", async () => (t.launch.sweep(true), t.store.message(root.id)!.delivery && (await t.launch.runOf(root.id))?.state === "working"));
    await until("the root's turn ended", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
    const launchId = t.store.message(root.id)!.launch!.id;
    const pid = t.fake.starts()[0]!.pid;
    expect((await t.stopRoute(launchId))!.status).toBe(200);
    await until("the server ended", () => !t.fake.alive(pid));

    t.fake.set({ turnMs: 100, failTurn: "No API key for provider openai.", deliveredLate: true });
    const { reply } = t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-1" });
    await until("a second server", () => t.fake.starts()[1]);
    await until("the reply said delivered, late", () => t.store.message(reply.id)!.delivery);
    const failed = await until("the line", async () => {
      t.launch.sweep(true);
      const run = await t.launch.runOf(root.id);
      return run?.state === "failed" && run;
    });
    expect(failed).toMatchObject({ state: "failed", turn_error: true, no_retry: true });
    await t.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/retry`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/retry`, "local");
    expect(t.store.threadMessageIds(root.id).filter((id) => t.store.message(id)!.sent_again_to)).toEqual([]);
  }, 30_000);

  test("silent: never while a tool call runs (a Plannotator review waiting on the person); 12 quiet min after it ends, yes", async () => {
    const t = setup({ state: { turnMs: 60_000 } });
    cleanup.push(() => setSystemTime());
    const root = await t.send("A OPENCALL job.");
    await until("its open call", async () => (await t.launch.runOf(root.id))?.last_output_at);
    const later = async (min: number) => {
      setSystemTime(new Date(Date.now() + min * 60_000));
      return until("working by the next poll", async () => ((await t.launch.runOf(root.id))?.state === "working" ? t.launch.runOf(root.id) : null));
    };
    expect((await later(12))?.silent).toBeUndefined();
    t.fake.set({ turnMs: 60_000, speak: true });
    await until("the call ended", async () => Date.parse((await t.launch.runOf(root.id))?.last_output_at ?? "") === Date.now());
    expect((await later(12))?.silent).toBe(true);
  }, 30_000);

  test("on the shared server, a session's output is heard through the server's one stream: its run has the last output time", async () => {
    const t = setup({ shares: true, state: { turnMs: 60_000 } });
    const root = await t.send("A OPENCALL job.");
    await until("its open call", async () => (await t.launch.runOf(root.id))?.last_output_at);
  }, 30_000);

  test("silent: never once its event stream ends while the server and the turn keep running (it can't tell)", async () => {
    const t = setup({ state: { turnMs: 60_000 } });
    cleanup.push(() => setSystemTime());
    const root = await t.send("A CLOSESTREAM job.");
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    await Bun.sleep(500);
    setSystemTime(new Date(Date.now() + 12 * 60_000));
    const run = await until("working by the next poll", async () => ((await t.launch.runOf(root.id))?.state === "working" ? t.launch.runOf(root.id) : null));
    expect(run?.silent).toBeUndefined();
  }, 30_000);

  test("Stop ends the server; the next reply starts one that watches the session from the start, and the reply goes in there", async () => {
    const t = setup({ state: { turnMs: 60_000 } });
    const root = await t.send("A long job.");
    const session = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    const pid = t.fake.starts()[0]!.pid;
    expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    await until("the server ended", () => !t.fake.alive(pid));
    expect(t.fake.http("POST", /\/interrupt$/)).toHaveLength(1);

    t.fake.set({ turnMs: 100 });
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-1" });
    const again = await until("a second server", () => t.fake.starts()[1]);
    expect(again.env.PLANNOTATOR_INBOX_LAUNCHED_SESSION).toBe(session);
    await until("the reply went in on it", () => t.fake.turns().some((turn) => turn.pid === again.pid && turn.text.includes("Please go on.")));
    expect(t.fake.http("POST", /^\/api\/session$/)).toHaveLength(1);
  }, 30_000);

  test("a coordinator's other projects open in its session, and a start again opens the ones on record then, keeping the session's other rules", async () => {
    const t = setup({ state: { turnMs: 100 } });
    const folderOf = (name: string) => {
      const folder = join(t.folder, "..", name);
      mkdirSync(folder);
      return { folder, rule: { action: "external_directory", resource: `${folder}/*`, effect: "allow" }, project_id: t.store.ensureProject({ name, root: folder }).id };
    };
    const ledger = folderOf("ledger");
    const website = folderOf("website");
    const prepared = await t.launch.prepare(t.launch.target({ launch: { agent: "opencode", project_id: t.project.id, also: [{ project_id: ledger.project_id }] } })!, { name: "Desk", body: "First job.", resolveProject: async () => t.project });
    const root = t.store.startPersonThread({ project_id: t.project.id, body: "First job.", to: prepared.to, idempotency_key: "send-also", thread_name: "Desk", launch: prepared.launch }).message;
    t.launch.begin(root);
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    expect(t.fake.http("POST", /^\/api\/session$/)[0]!.body.permissions).toEqual([ledger.rule]);
    expect(t.launch.openFolders(root.id)).toMatchObject({ folders: [t.folder, ledger.folder], given: true });

    // The person saved a rule of their own on the session, then swapped the project on the setup page.
    const session = t.store.message(root.id)!.launch!.session_ref!;
    const file = join(t.fake.bin, `session-${session}.json`);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const own = { action: "shell", resource: "git push *", effect: "deny" };
    writeFileSync(file, JSON.stringify({ ...saved, permissions: [...saved.permissions, own] }));
    t.launch.setAlsoFolders(root.id, [t.folder, website.folder]);
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    await until("the server ended", () => !t.fake.alive(t.fake.starts()[0]!.pid));
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-also" });
    const changed = await until("the session's rules changed", () => t.fake.http("PATCH", new RegExp(`/${session}$`))[0]);
    expect(changed.body.permissions).toEqual([website.rule, own]);
  }, 30_000);

  test("a plugin that can share: every session runs on one server from the home folder, each in its own folder, each listed for its plugin", async () => {
    const t = setup({ shares: true });
    const other = join(t.home, "..", "second");
    mkdirSync(other, { recursive: true });
    const second = t.store.ensureProject({ name: "second", root: other });
    const one = await t.send("Tidy the readme.");
    const sessionOne = await until("the first session", () => t.store.message(one.id)!.launch!.session_ref);
    const target = t.launch.target({ launch: { agent: "opencode", project_id: second.id } })!;
    const prepared = await t.launch.prepare(target, { name: "Lint", body: "Lint it.", resolveProject: async () => second });
    const two = t.store.startPersonThread({ project_id: second.id, body: "Lint it.", to: prepared.to, idempotency_key: "send-two", thread_name: "Lint", launch: prepared.launch }).message;
    t.launch.begin(two);
    const sessionTwo = await until("the second session", () => t.store.message(two.id)!.launch!.session_ref);

    const starts = t.fake.starts();
    expect(starts).toHaveLength(1);
    expect(starts[0]!.cwd).toBe(t.home);
    expect(starts[0]!.env).toMatchObject({ PLANNOTATOR_INBOX_LAUNCHED: "1" });
    const list = starts[0]!.env.PLANNOTATOR_INBOX_LAUNCHED_WATCH!;
    expect(list.startsWith(join(t.dataDir, "inbox"))).toBe(true);
    expect(starts[0]!.env.PLANNOTATOR_INBOX_LAUNCHED_SESSION).toBeUndefined();
    expect(t.fake.http("POST", /^\/api\/session$/).map((call) => call.body.location.directory)).toEqual([t.folder, other]);
    expect(parseOpenCodeWatchList(readFileSync(list, "utf8")).sort()).toEqual([sessionOne, sessionTwo].sort());
    await until("both roots went in", () => [sessionOne, sessionTwo].every((session) => t.fake.turns().some((turn) => turn.session === session)));
  }, 30_000);

  test("on the shared server, Stop lets one session go and the server runs on; the next reply lists it again and goes in there", async () => {
    // Its plugin rereads the list slowly: polls it made before it read the Stop must not read as the session back.
    const t = setup({ shares: true, state: { turnMs: 60_000, listEveryMs: 1_500 } });
    const root = await t.send("A long job.");
    const session = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    await until("its plugin watches it", () => t.fake.calls().some((c) => c.event === "listed" && c.session === session));
    const pid = t.fake.starts()[0]!.pid;
    expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    expect(t.fake.http("POST", /\/interrupt$/)).toHaveLength(1);
    // Stop returned only once the plugin said it let go.
    expect(t.fake.calls().some((c) => c.event === "unlisted" && c.session === session)).toBe(true);
    await until("taken off the list", () => t.fake.calls().some((c) => c.event === "unlisted" && c.session === session));
    expect(t.fake.alive(pid)).toBe(true);

    t.fake.set({ turnMs: 100, listEveryMs: 1_500 });
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-1" });
    await until("the reply went in on the same server", () => t.fake.turns().some((turn) => turn.pid === pid && turn.text.includes("Please go on.")));
    expect(t.fake.starts()).toHaveLength(1);
    expect(t.fake.http("POST", /^\/api\/session$/)).toHaveLength(1);
  }, 30_000);

  test("on the shared server, a background shell is its own session's: its exit, its session's Stop and a lost event stream each end the line, and no other session's", async () => {
    const t = setup({ shares: true, state: { turnMs: 1_500 } });
    const waiting = (root: { thread_id: string }) => t.launch.decorateLaunched({ thread_id: root.thread_id, resolved_at: null, delivery: null } as never).waiting_on?.what ?? null;
    const roots = [await t.send("One BGSHELL job."), await t.send("Two BGSHELL job."), await t.send("Three BGSHELL job.")];
    const [one, two, three] = roots as [typeof roots[0], typeof roots[0], typeof roots[0]];
    await Promise.all(roots.map((root) => until("working", async () => (await t.launch.runOf(root.id))?.state === "working")));
    await until("all three wait", () => roots.every((root) => waiting(root) === "bun run build"));
    expect(t.fake.starts()).toHaveLength(1);
    t.fake.set({ turnMs: 100, shellsDone: [t.store.message(one.id)!.launch!.session_ref!] });
    await until("the first's shell exited", () => waiting(one) === null);
    expect([waiting(two), waiting(three)]).toEqual(["bun run build", "bun run build"]);
    expect((await t.stopRoute(t.store.message(two.id)!.launch!.id))!.status).toBe(200);
    expect([waiting(two), waiting(three)]).toEqual([null, "bun run build"]);
    t.fake.set({ turnMs: 100, dropStreams: true });
    await until("nothing is heard any more", () => waiting(three) === null);
  }, 30_000);

  test("on the shared server, a session started after the login env changed gets a server with that env; the old one ends with its last session", async () => {
    const t = setup({ shares: true, state: { turnMs: 60_000 } });
    t.setLogin({ STARSHIP_SESSION_KEY: "a1" });
    const one = await t.send("A long job.");
    await until("the first session", () => t.store.message(one.id)!.launch!.session_ref);
    // A prompt tool's new value per shell: still the same server.
    t.setLogin({ STARSHIP_SESSION_KEY: "b2" });
    const same = await t.send("A small job.");
    await until("the second session", () => t.store.message(same.id)!.launch!.session_ref);
    expect(t.fake.starts()).toHaveLength(1);
    expect((await t.stopRoute(t.store.message(same.id)!.launch!.id))!.status).toBe(200);
    t.setLogin({ ANTHROPIC_API_KEY: "sk-added" });
    const two = await t.send("Another job.");
    await until("the third session", () => t.store.message(two.id)!.launch!.session_ref);
    const [first, second] = t.fake.starts();
    expect(first!.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(second!.env.ANTHROPIC_API_KEY).toBe("sk-added");
    expect(second!.env.PLANNOTATOR_INBOX_LAUNCHED_WATCH).not.toBe(first!.env.PLANNOTATOR_INBOX_LAUNCHED_WATCH);
    expect(t.fake.alive(first!.pid)).toBe(true);
    expect((await t.stopRoute(t.store.message(one.id)!.launch!.id))!.status).toBe(200);
    await until("the old server ended", () => !t.fake.alive(first!.pid));
    expect(t.fake.alive(second!.pid)).toBe(true);
  }, 30_000);

  test("a newer login env's server does not end the older one under a start still making its session there", async () => {
    const t = setup({ shares: true, state: { sessionMs: 1_500, turnMs: 60_000 } });
    const one = await t.send("A long job.");
    await until("the first session being made", () => t.fake.http("POST", /^\/api\/session$/).length === 1 || null);
    t.setLogin({ ANTHROPIC_API_KEY: "sk-added" });
    const two = await t.send("Another job.");
    await until("the second server", () => t.fake.starts()[1]);
    await until("the first session", () => t.store.message(one.id)!.launch!.session_ref);
    await until("the second session", () => t.store.message(two.id)!.launch!.session_ref);
    expect(t.fake.alive(t.fake.starts()[0]!.pid)).toBe(true);
    expect(t.store.message(one.id)!.launch!.error ?? null).toBeNull();
  }, 30_000);

  test("on the shared server, Open in Terminal watches beside the Inbox: the session stays the Inbox's, the password never on the command line, and the server is not stopped under the Terminal", async () => {
    const { host, folder, fake, home, dataDir } = bareHost("opencode2", { idleMs: 300 });
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    const launch = { id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord;
    const made = await host.start(launch, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    const pid = fake.starts()[0]!.pid;
    const list = fake.starts()[0]!.env.PLANNOTATOR_INBOX_LAUNCHED_WATCH!;
    const record = JSON.parse(readFileSync(join(dataDir, "inbox", "opencode-server.json"), "utf8")).servers[0] as { url: string; password: string };
    const command = host.terminal({ ...launch, session_ref: made.session } as unknown as InboxLaunchRecord);
    expect(command).toContain(record.url);
    expect(command).toContain(made.session);
    expect(command).not.toContain(record.password);
    expect(host.attach({ ...launch, session_ref: made.session } as unknown as InboxLaunchRecord)).toBe(command);

    expect(statSync(`${list}.env`).mode & 0o777).toBe(0o600);

    const screens = () => fake.calls().filter((c) => c.event === "cli" && c.argv.includes("--server")) as { password?: string | null }[];
    const open = async () => {
      // exec: the pid closed is the screen's (Linux's sh runs a -c command in a child).
      const terminal = Bun.spawn(["/bin/sh", "-c", `exec ${command}`], { env: { PATH: `${fake.bin}:/usr/bin:/bin`, HOME: home }, stdout: "ignore", stderr: "ignore" });
      cleanup.push(() => void (fake.alive(terminal.pid) && process.kill(terminal.pid, "SIGKILL"))); // inbox-guard: own child (the fake opencode2's screen)
      const before = screens().length;
      await until("OpenCode's screen on the server", () => screens().length > before);
      return terminal;
    };
    // Two Terminals on the session (Open in Terminal twice).
    const first = await open();
    const second = await open();
    expect(screens().map((screen) => screen.password)).toEqual([record.password, record.password]);
    await Bun.sleep(400);
    expect(parseOpenCodeWatchList(readFileSync(list, "utf8"))).toEqual([made.session]);
    expect(((await host.sessions())(made.session) as { state?: string }).state).toBe("running");

    // Stopped in the Inbox while they are open: the server stays while either is, and stops once both closed.
    await host.stop(made.session);
    second.kill("SIGTERM");
    await Bun.sleep(900);
    expect(fake.alive(pid)).toBe(true);
    first.kill("SIGTERM");
    await until("the server stopped once the Terminals closed", () => !fake.alive(pid));
  }, 30_000);

  test("the Inbox closing leaves a server a Terminal is on, and the next Inbox adopts it: its Terminals work and it stops once they closed", async () => {
    const { host, folder, fake, home, dataDir, again } = bareHost("opencode2");
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    mkdirSync(join(dataDir, "launch", "l1"), { recursive: true });
    const launch = { id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord;
    const made = await host.start(launch, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    const pid = fake.starts()[0]!.pid;
    const terminal = Bun.spawn(["/bin/sh", "-c", `exec ${host.terminal({ ...launch, session_ref: made.session } as unknown as InboxLaunchRecord)}`], { env: { PATH: `${fake.bin}:/usr/bin:/bin`, HOME: home }, stdout: "ignore", stderr: "ignore" });
    cleanup.push(() => void (fake.alive(terminal.pid) && process.kill(terminal.pid, "SIGKILL"))); // inbox-guard: own child (the fake opencode2's screen)
    await until("the Terminal", () => fake.calls().some((c) => c.event === "cli" && c.argv.includes("--server")));
    await host.stop(made.session);
    host.close();
    await Bun.sleep(500);
    expect(fake.alive(pid)).toBe(true);

    const next = again({ idleMs: 300 });
    // Its password file kept: a Terminal opened from the next Inbox reaches the server too.
    await next.resume({ ...launch, session_ref: made.session } as unknown as InboxLaunchRecord);
    const later = Bun.spawn(["/bin/sh", "-c", `exec ${next.terminal({ ...launch, session_ref: made.session } as unknown as InboxLaunchRecord)}`], { env: { PATH: `${fake.bin}:/usr/bin:/bin`, HOME: home }, stdout: "ignore", stderr: "ignore" });
    cleanup.push(() => void (fake.alive(later.pid) && process.kill(later.pid, "SIGKILL"))); // inbox-guard: own child (the fake opencode2's screen)
    await until("the second Terminal", () => fake.calls().filter((c) => c.event === "cli" && c.argv.includes("--server") && (c as { password?: string }).password).length === 2);
    expect(fake.starts()).toHaveLength(1);
    await next.stop(made.session);
    terminal.kill("SIGTERM");
    await Bun.sleep(900);
    expect(fake.alive(pid)).toBe(true);
    later.kill("SIGTERM");
    await until("stopped once both Terminals closed", () => !fake.alive(pid));
  }, 30_000);

  test("Stop right after Open in Terminal, before the Terminal's shell started: the server waits for it", async () => {
    const { host, folder, fake, home } = bareHost("opencode2", { idleMs: 300 });
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    const launch = { id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord;
    const made = await host.start(launch, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    const pid = fake.starts()[0]!.pid;
    const command = host.terminal({ ...launch, session_ref: made.session } as unknown as InboxLaunchRecord);
    await host.stop(made.session);
    // Terminal and the login shell take a while.
    await Bun.sleep(1_000);
    expect(fake.alive(pid)).toBe(true);
    const terminal = Bun.spawn(["/bin/sh", "-c", `exec ${command}`], { env: { PATH: `${fake.bin}:/usr/bin:/bin`, HOME: home }, stdout: "ignore", stderr: "ignore" });
    cleanup.push(() => void (fake.alive(terminal.pid) && process.kill(terminal.pid, "SIGKILL"))); // inbox-guard: own child (the fake opencode2's screen)
    await until("the Terminal on the server", () => fake.calls().some((c) => c.event === "cli" && c.argv.includes("--server") && (c as { password?: string }).password));
    await Bun.sleep(900);
    expect(fake.alive(pid)).toBe(true);
    terminal.kill("SIGTERM");
    await until("stopped once it closed", () => !fake.alive(pid));
  }, 30_000);

  test("a watcher file whose pid another program now has, or Copy attach command's words read, does not keep the idle server", async () => {
    const { host, folder, fake, home } = bareHost("opencode2", { idleMs: 300 });
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    const made = await host.start({ id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    const list = fake.starts()[0]!.env.PLANNOTATOR_INBOX_LAUNCHED_WATCH!;
    // A Terminal closed long ago; its pid is now this test's own process.
    writeFileSync(`${list}.watch.${made.session}.${process.pid}`, String(process.pid));
    // The window reads Copy attach command's words with every run state: no Terminal opens from that.
    for (let i = 0; i < 50; i++) host.attach({ id: "l1", agent: "opencode", folder, session_ref: made.session } as unknown as InboxLaunchRecord);
    await host.stop(made.session);
    await until("the idle server stopped", () => !fake.alive(fake.starts()[0]!.pid));
  }, 30_000);

  test("the shared server outlives the Inbox: the next one adopts it with its sessions, and it stops a while after its last session left", async () => {
    const { host, folder, fake, home, dataDir, again } = bareHost("opencode2");
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    const launch = { id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord;
    mkdirSync(join(dataDir, "launch", "l1"), { recursive: true });
    const made = await host.start(launch, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    const pid = fake.starts()[0]!.pid;
    host.close();
    await Bun.sleep(500);
    expect(fake.alive(pid)).toBe(true);

    const next = again({ idleMs: 300 });
    const running = await until("the session running in the next Inbox", async () => ((await next.sessions())(made.session) as { state?: string }).state === "running" || null);
    expect(running).toBe(true);
    // A new session goes on the same server.
    const other = await next.start({ id: "l2", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Lint", login: {} });
    if (!other.ok) throw new Error(other.text);
    expect(fake.starts()).toHaveLength(1);

    expect((await next.stop(made.session)).exitCode).toBe(0);
    expect((await next.stop(other.session)).exitCode).toBe(0);
    await until("the idle server stopped", () => !fake.alive(pid));
  }, 30_000);

  test("after the plugin is updated, the adopted server keeps its session and a new one starts on a new server", async () => {
    const { host, folder, fake, home, dataDir, again } = bareHost("opencode2");
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    mkdirSync(join(dataDir, "launch", "l1"), { recursive: true });
    const made = await host.start({ id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    const first = fake.starts()[0]!.pid;
    host.close();
    cachedPlugin(home, "0.30.1", true, "1794443408254", true);
    const next = again();
    const fresh = await next.start({ id: "l2", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Lint", login: {} });
    if (!fresh.ok) throw new Error(fresh.text);
    expect(fake.starts()).toHaveLength(2);
    expect(fake.alive(first)).toBe(true);
    expect(((await next.sessions())(made.session) as { state?: string }).state).toBe("running");
  }, 30_000);

  test("after the Inbox restarts: a permission OpenCode asked meanwhile is still one card that answers OpenCode, and Stop interrupts the busy session", async () => {
    const t = setup({ shares: true });
    const root = await t.send("Please APPROVE this.");
    await until("OpenCode asked", () => t.fake.calls().some((c) => c.event === "turn"));
    await Bun.sleep(300);
    // OpenCode slow to list what waits: the Inbox sweeps meanwhile and must not withdraw the card.
    t.fake.set({ pendingListMs: 1_500 });
    t.restart();
    for (let i = 0; i < 20; i++) {
      t.launch.sweep(true);
      await Bun.sleep(100);
    }
    const cards = () => t.store.threadMessageIds(root.id).filter((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
    const id = await until("the card", () => cards()[0]);
    await Bun.sleep(500);
    expect(cards()).toHaveLength(1);
    const q = t.store.questionsOf(id)[0]!;
    const picked = { v: 1 as const, key: q.key, kind: "single" as const, prompt: q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] };
    const saved = t.store.savePicks(id, [{ key: q.key, revision: q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(id, { idempotency_key: "answer-1", questions: [{ key: q.key, revision: saved[0]!.revision }] });
    await until("OpenCode got once", () => {
      t.launch.sweep(true);
      return replies(t).includes("once");
    });
    expect(t.fake.starts()).toHaveLength(1);

    const again = await t.send("Run long.");
    const launchId = t.store.message(again.id)!.launch!.id;
    t.fake.set({ turnMs: 60_000 });
    await until("the second session's turn", () => t.fake.turns().some((turn) => turn.text.includes("Run long.")));
    t.restart();
    expect((await t.stopRoute(launchId)).status).toBe(200);
    await until("interrupted", () => t.fake.http("POST", /\/interrupt$/).length > 0);
  }, 30_000);

  test("a recorded server that is ours but never answers is stopped, its session stopped too; one whose pid another program took is never signalled", async () => {
    const { host, folder, fake, home, dataDir, again } = bareHost("opencode2");
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    mkdirSync(join(dataDir, "launch", "l1"), { recursive: true });
    const made = await host.start({ id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    const pid = fake.starts()[0]!.pid;
    host.close();
    fake.set({ infoHangs: pid });
    const next = again({ adoptMs: 500 });
    // A start waiting on the adoption gets a server that answers, never the one being stopped.
    mkdirSync(join(dataDir, "launch", "l2"), { recursive: true });
    const fresh = await next.start({ id: "l2", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Lint", login: {} });
    if (!fresh.ok) throw new Error(fresh.text);
    await until("the hung server stopped", () => !fake.alive(pid));
    await until("its session stopped", async () => (((await next.sessions())(made.session) as { state?: string }).state === "stopped" ? true : null));
    expect(fake.starts()).toHaveLength(2);
    await Bun.sleep(1_000);
    expect(((await next.sessions())(fresh.session) as { state?: string }).state).toBe("running");
    next.close();

    // A record naming a live program that is not a server of ours (this test's own process): let go, never signalled.
    const recordFile = join(dataDir, "inbox", "opencode-server.json");
    writeFileSync(recordFile, JSON.stringify({ servers: [{ pid: process.pid, url: "http://127.0.0.1:9", password: "x", envKey: "k", watchFile: join(dataDir, "inbox", "opencode-sessions-0a.json"), current: true }] }));
    // Nothing listens on its port: dropped at once, not after the 30 s a silent server gets.
    const since = Date.now();
    again();
    await until("the record dropped", () => (existsSync(recordFile) ? null : true));
    expect(Date.now() - since).toBeLessThan(5_000);
  }, 30_000);

  test("a session that joins while the idle server waits to stop keeps it running", async () => {
    const { host, folder, fake, home } = bareHost("opencode2", { idleMs: 400 });
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    const one = await host.start({ id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Tidy", login: {} });
    if (!one.ok) throw new Error(one.text);
    await host.stop(one.session);
    const two = await host.start({ id: "l2", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Lint", login: {} });
    if (!two.ok) throw new Error(two.text);
    await Bun.sleep(900);
    expect(fake.starts()).toHaveLength(1);
    expect(fake.alive(fake.starts()[0]!.pid)).toBe(true);
  }, 30_000);

  test("the Inbox closing stops a shared server with no session on it", async () => {
    const { host, folder, fake, home } = bareHost("opencode2");
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    const made = await host.start({ id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    await host.stop(made.session);
    host.close();
    await until("stopped", () => !fake.alive(fake.starts()[0]!.pid));
  }, 30_000);

  test("a server left from before an update is adopted too, and stops once its last session leaves", async () => {
    const { host, folder, fake, home, dataDir, again } = bareHost("opencode2");
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    for (const id of ["l1", "l2"]) mkdirSync(join(dataDir, "launch", id), { recursive: true });
    const old = await host.start({ id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Tidy", login: {} });
    if (!old.ok) throw new Error(old.text);
    host.close();
    cachedPlugin(home, "0.30.1", true, "1794443408254", true);
    const second = again();
    const fresh = await second.start({ id: "l2", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Lint", login: {} });
    if (!fresh.ok) throw new Error(fresh.text);
    second.close();
    const [first, next] = fake.starts().map((start) => start.pid);
    const record = () => (JSON.parse(readFileSync(join(dataDir, "inbox", "opencode-server.json"), "utf8")).servers as { pid: number; current: boolean }[]).map((r) => [r.pid, r.current]);
    expect(record().sort()).toEqual([[first, false], [next, true]].sort());

    const third = again();
    const state = async (session: string) => ((await third.sessions())(session) as { state?: string }).state;
    expect([await state(old.session), await state(fresh.session)]).toEqual(["running", "running"]);
    await third.stop(old.session);
    await until("the old server stopped", () => !fake.alive(first!));
    expect(fake.alive(next!)).toBe(true);
    await until("its record gone", () => (record().length === 1 ? true : null));
  }, 30_000);

  test("a record of a server that is gone is dropped, and the next start runs a new one", async () => {
    const { host, folder, fake, home, dataDir, again } = bareHost("opencode2");
    cachedPlugin(home, "0.30.0", true, "1794443408253", true);
    const made = await host.start({ id: "l1", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Tidy", login: {} });
    if (!made.ok) throw new Error(made.text);
    const first = fake.starts()[0]!.pid;
    host.close();
    process.kill(first, "SIGKILL"); // inbox-guard: own child (the fake opencode2)
    await until("gone", () => !fake.alive(first));
    const next = again();
    const fresh = await next.start({ id: "l2", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Lint", login: {} });
    if (!fresh.ok) throw new Error(fresh.text);
    expect(fake.starts()).toHaveLength(2);
    expect(JSON.parse(readFileSync(join(dataDir, "inbox", "opencode-server.json"), "utf8")).servers).toMatchObject([{ pid: fake.starts()[1]!.pid, current: true }]);
  }, 30_000);

  test("Rex chosen: the session is made with the picked model on a server that then ends, and a Rex tab runs OpenCode's own UI on it, the plugin watching that session", async () => {
    const t = setup({ rex: true });
    await listedChoices(t);
    const root = await t.send("Tidy the readme in Rex.", { model: "opencode/big-pickle" });
    const session = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.launch).toMatchObject({ session, rex: { line: "Rex · project / OpenCode", block: "block:z" } });
    const [created] = t.fake.http("POST", /^\/api\/session$/);
    expect(created!.body).toMatchObject({ location: { directory: t.folder }, title: "Tidy", model: { providerID: "opencode", id: "big-pickle" } });
    // The server that made it is gone: only the tab runs OpenCode (never two on one session).
    const [server] = t.fake.starts();
    await until("the making server ended", () => !t.fake.alive(server!.pid));
    expect(t.rexTabs).toHaveLength(1);
    const { command, tab } = t.rexTabs[0]!;
    expect(tab).toBe("OpenCode");
    expect(command).toContain(`cd '${t.folder}' && exec env PLANNOTATOR_INBOX_TOOL=1 PLANNOTATOR_INBOX_LAUNCHED_SESSION='${session}' PLANNOTATOR_DATA_DIR='${t.dataDir}' opencode2 --standalone --session '${session}'`);
    // The person's words reach it as its first turn through the plugin, never on the command line.
    expect(command).not.toContain("readme");
    expect(t.fake.turns()).toEqual([]);
  });

  test("Rex, right after an Inbox restart (no check has run yet): the tab runs OpenCode 2 by the name it has here, `opencode` too", async () => {
    const { host, folder } = bareHost("opencode");
    const again = await host.rexCommand!({ id: "l1", agent: "opencode", folder, session: "ses_one", session_ref: "ses_one" } as unknown as InboxLaunchRecord, { name: "Tidy", login: {}, resume: true });
    expect(again.ok && again.command).toContain(" opencode --standalone --session 'ses_one'");
  });

  test("the Inbox closing while a Rex start's short-lived server makes its session: that server ends too", async () => {
    // Making the session takes a while: the Inbox closes meanwhile.
    const { host, folder, fake } = bareHost("opencode2", { sessionMs: 5_000 });
    void host.rexCommand!({ id: "l2", agent: "opencode", folder } as unknown as InboxLaunchRecord, { name: "Tidy", login: {}, resume: false });
    const [server] = await until("the making server", () => (fake.starts().length ? fake.starts() : null));
    await until("its session asked for", () => fake.http("POST", /^\/api\/session$/).length > 0);
    host.close();
    await until("that server ended", () => !fake.alive(server!.pid));
  });

  const formNotes = (t: ReturnType<typeof setup>, root: { id: string }) =>
    t.store.threadMessageIds(root.id).map((m) => t.store.message(m)!.body).filter((body) => body.startsWith("OpenCode asked something the Inbox can't show yet"));

  test("OpenCode's own question form is sent on to the Inbox: cancelled with words for the model, and no note in the thread", async () => {
    const t = setup();
    const root = await t.send("Please ASK me something.");
    const cancel = await until("the form cancelled", () => t.fake.http("DELETE", /^\/api\/session\/[^/]+\/form\/frm_[^/]+$/)[0] ?? null);
    // With the words, OpenCode gives them to the model as the tool's result and the turn goes on (without, it ends).
    expect(cancel.query?.message).toBe(OPENCODE_FORM_ELSEWHERE);
    // A note would be written in the same step as the cancel, so it would be there by now.
    expect(formNotes(t, root)).toEqual([]);
  });

  test("any other form (web search's provider pick) is cancelled plainly, and the thread says so", async () => {
    const t = setup();
    const root = await t.send("Please WEBSEARCH this.");
    const cancel = await until("the form cancelled", () => t.fake.http("DELETE", /^\/api\/session\/[^/]+\/form\/frm_[^/]+$/)[0] ?? null);
    expect(cancel.query).toBeUndefined();
    await until("the note", () => (formNotes(t, root).length ? true : null));
    expect(formNotes(t, root)).toEqual(["OpenCode asked something the Inbox can't show yet (“Choose a web search provider”); answered Cancel."]);
  });

  test("a permission OpenCode asks is the card: Allow once and Deny, and Allow once answers once", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE this.");
    const question = await until("the card", () => {
      const id = t.store.threadMessageIds(root.id).find((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
      return id ? { id, q: t.store.questionsOf(id)[0]! } : null;
    });
    expect(question.q.choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
    const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] };
    const saved = t.store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(question.id, { idempotency_key: "answer-1", questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
    await until("OpenCode got once", () => {
      t.launch.sweep(true);
      return t.fake.http("POST", /\/permission\/[^/]+\/reply$/).some((call) => call.body?.decision === "once");
    });
  });

  const replies = (t: ReturnType<typeof setup>) => t.fake.http("POST", /\/permission\/[^/]+\/reply$/).map((call) => call.body?.decision);
  const cards = (t: ReturnType<typeof setup>, root: { id: string }) => t.store.threadMessageIds(root.id).filter((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);

  test("the session's own Inbox tool is allowed once at once, with no card; another tool's ask still draws one", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE:plannotator_inbox this.");
    await until("OpenCode got once", () => replies(t).length === 1);
    expect(replies(t)).toEqual(["once"]);
    expect(cards(t, root)).toEqual([]);
    expect(t.store.message(root.id)!.launch!.full_permissions).toBeUndefined();
    await until("the first turn over", () => t.fake.turns().length === 1);
    // A tool whose id only starts like the Inbox's (an MCP server `plannotator` with a tool `inbox_extras`): a card.
    t.store.sendReply(root.id, { words: "Then APPROVE:plannotator_inbox_extras it.", idempotency_key: "reply-1" });
    await until("the other tool's card", () => cards(t, root).length === 1);
    expect(replies(t)).toEqual(["once"]);
  }, 20_000);

  test("full permissions on: every ask of the session is allowed once at once, with no card, never always", async () => {
    const t = setup({ full: true });
    const root = await t.send("Please APPROVE this.");
    await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.launch!.full_permissions).toBe(true);
    await until("OpenCode got once", () => replies(t).length === 1);
    t.store.sendReply(root.id, { words: "Then APPROVE:github_create_issue it.", idempotency_key: "reply-1" });
    await until("the second ask answered", () => replies(t).length === 2);
    expect(replies(t)).toEqual(["once", "once"]);
    expect(cards(t, root)).toEqual([]);
  }, 20_000);

  test("Rex: the tab's OpenCode gets --auto only when the launch has full permissions", async () => {
    const { host, folder } = bareHost("opencode2");
    const base = { id: "l1", agent: "opencode", folder, session: "ses_one", session_ref: "ses_one" };
    const full = await host.rexCommand!({ ...base, full_permissions: true } as unknown as InboxLaunchRecord, { name: "Tidy", login: {}, resume: true });
    expect(full.ok && full.command).toContain(" opencode2 --standalone --auto --session 'ses_one'");
    const asks = await host.rexCommand!(base as unknown as InboxLaunchRecord, { name: "Tidy", login: {}, resume: true });
    expect(asks.ok && asks.command).toContain(" opencode2 --standalone --session 'ses_one'");
  });

  test("a plugin that fails to load in the started server fails the start with OpenCode's words, and the server ends", async () => {
    const t = setup({ state: { plugin: { version: "0.0.0-dev", status: "failed", error: "Cannot find module 'x'" } } });
    const root = await t.send("Hello.");
    const error = await until("the start failed", () => t.store.message(root.id)!.launch!.error);
    expect(error).toMatchObject({ code: "failed", text: "Plannotator's OpenCode plugin did not load: Cannot find module 'x'." });
    await until("its server ended", () => t.fake.starts().every((start) => !t.fake.alive(start.pid)));
  });

  test("OpenCode refusing to make the session fails the start with OpenCode's own reason: one line, home as ~, its password hidden", async () => {
    const refused = { name: "ProviderModelNotFoundError", data: { providerID: "ollama", modelID: "qwen-local", message: "Model not found: ollama/qwen-local.\nIts config: {HOME}/.config/opencode/opencode.json (server key {PASSWORD})" } };
    const t = setup({ state: { sessionRefusal: { status: 400, body: refused } } });
    const root = await t.send("Hello.", { model: "ollama/qwen-local" });
    const error = await until("the start failed", () => t.store.message(root.id)!.launch!.error);
    expect(error).toMatchObject({ code: "failed", text: "OpenCode did not make a session: Model not found: ollama/qwen-local. Its config: ~/.config/opencode/opencode.json (server key ••••)." });
    await until("its server ended", () => t.fake.starts().every((start) => !t.fake.alive(start.pid)));
  });

  test("a refusal's reason is at most 200 characters; one that is not JSON gives its first line; one that says nothing gives none", async () => {
    const failedText = async (sessionRefusal: { status: number; body: unknown }) => {
      const t = setup({ state: { sessionRefusal } });
      const root = await t.send("Hello.", { model: "opencode/big-pickle" });
      return (await until("the start failed", () => t.store.message(root.id)!.launch!.error)).text;
    };
    const long = await failedText({ status: 500, body: { message: `Provider said no: ${"very ".repeat(100)}long` } });
    expect(long.startsWith("OpenCode did not make a session: Provider said no: very very")).toBe(true);
    expect(long).toHaveLength("OpenCode did not make a session: ".length + 200 + 1);
    expect(await failedText({ status: 502, body: "Bad gateway from the proxy\n<html><body>…</body></html>" })).toBe("OpenCode did not make a session: Bad gateway from the proxy.");
    expect(await failedText({ status: 400, body: {} })).toBe("OpenCode did not make a session.");
  }, 30_000);
});

describe("OpenCode host pieces", () => {
  test("the spawn env drops an outer OpenCode's markers and Plannotator's names, and sets what the plugin watches", () => {
    expect(openCodeSpawnEnv({ PATH: "/bin", OPENCODE: "1", OPENCODE_PASSWORD: "inherited", OPENCODE_SERVER_PASSWORD: "theirs", PLANNOTATOR_PORT: "1", XDG_CONFIG_HOME: "/c" }, "/data", "ses_abc", "pw")).toEqual({
      PATH: "/bin",
      XDG_CONFIG_HOME: "/c",
      PLANNOTATOR_INBOX_TOOL: "1",
      PLANNOTATOR_INBOX_LAUNCHED: "1",
      PLANNOTATOR_INBOX_LAUNCHED_SESSION: "ses_abc",
      PLANNOTATOR_DATA_DIR: "/data",
      OPENCODE_PASSWORD: "pw",
      OPENCODE_SERVER_USERNAME: "opencode",
      OPENCODE_SERVER_PASSWORD: "pw",
    });
  });

  test("the installed plugin is the newest generation OpenCode installed, and it launches only when its bundle knows the launch env", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-opencode-cache-")));
    cleanup.push(() => rmSync(home, { recursive: true, force: true }));
    expect(installedOpenCodePlugin(join(home, ".cache"))).toBeNull();
    cachedPlugin(home, "0.28.61", false);
    expect(installedOpenCodePlugin(join(home, ".cache"))).toEqual({ version: "0.28.61", launches: false, shares: false });
    cachedPlugin(home, "0.29.0", true, "1794443999999");
    expect(installedOpenCodePlugin(join(home, ".cache"))).toEqual({ version: "0.29.0", launches: true, shares: false });
    // A plugin that follows the shared server's watch list.
    cachedPlugin(home, "0.30.0", true, "1794444999999", true);
    expect(installedOpenCodePlugin(join(home, ".cache"))).toEqual({ version: "0.30.0", launches: true, shares: true });
  });
});

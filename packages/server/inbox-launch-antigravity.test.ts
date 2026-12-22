/**
 * Antigravity through the real launch engine (inbox-launch.ts with its own hosts) and the real wake
 * (inbox-vibe-wake.ts, Antigravity's claim folder), against the fake `agy` (tests/helpers/fake-agy-launch.ts), never
 * the real one. What each test guards: To offers Antigravity by default when `agy` is there, and with the off switch
 * set every refusal and list reads as the other agents' only; a routine and a coordinator's start name it
 * unless it is switched off, and then runs `agy acp` as a Send does; a session started while it was offered
 * is still woken, stopped and resumed after it goes off, and its line never reads missing; a Send runs `agy acp` in the
 * folder, makes a session with the Inbox MCP server named for the Inbox's own id, and the root is its first prompt; a
 * reply during a turn waits for it; Stop is `session/cancel` then stdin (no `session/close`); the next reply runs a new
 * `agy acp` that loads the session with the same identity; an agy that runs both the passed server and the person's
 * own `plannotator-inbox` entry (as agy 1.5.26 does), or only the person's own, still has every Inbox MCP server file
 * under the started session on this Inbox (the identity is in agy's own env, which they inherit); signed out and too old
 * are one plain line; an approval is the permission card (agy's real command shape reads as one command with its
 * purpose), answered by ACP's option kinds, unknown options never picked, but the Inbox's own tool (agy's real MCP call
 * shape, on the Inbox's server) is allowed with no card and a replayed call asks nothing; full permissions put agy's
 * skip flag on argv (start and resume), an agy that refuses it starts again without it and stays full, its requests
 * allowed with no card, one too long to show included; the session's own title names it.
 * No Inbox server is started.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_DENY } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeAgyLaunch, type FakeAgyLaunchState } from "../../tests/helpers/fake-agy-launch";
import { fakeOwnEnv, fakeProgramPath } from "../../tests/helpers/fake-program";
import { createInboxLaunch } from "./inbox-launch";
import { inboxAgentsGroup } from "./inbox-agents-list";
import { ANTIGRAVITY_SIGNED_OUT, ANTIGRAVITY_TOO_OLD, antigravityAttachCommand, antigravityRefusedFullFlag, antigravityRefusedStart, antigravityTitleOf } from "./inbox-launch-antigravity";
import { ANTIGRAVITY_DECLINED_NOTE, antigravityDecision } from "./inbox-launch-antigravity-permission";
import { createInboxVibeWake } from "./inbox-vibe-wake";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerInboxScheduledTool } from "./inbox-mcp-scheduled";
import { dropStartedAntigravityMeta, fillInboxToolArguments, inboxAntigravityStarted, inboxHostSessionFromEnv } from "../../apps/hook/server/inbox-mcp-shim";
import { createInboxScheduled } from "./inbox-scheduled";
import { oneAgentEach } from "../../tests/helpers/thread-agents";
import { createCoordinatorRun } from "./inbox-coordinator-run";
import { createInboxCoordinators } from "./inbox-coordinators";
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

function setup(options: { state?: FakeAgyLaunchState; withAgy?: boolean; switchValue?: string; login?: Record<string, string>; fullPermissions?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-agy-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  // The off switch (antigravityLaunchOn): unset unless a test sets a value, read when To asks.
  const switchBefore = process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH;
  if (options.switchValue === undefined) delete process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH;
  else process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH = options.switchValue;
  cleanup.push(() => {
    if (switchBefore === undefined) delete process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH;
    else process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH = switchBefore;
  });
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  for (const dir of [home, dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, ...(options.fullPermissions !== undefined ? { fullPermissions: options.fullPermissions } : {}) } }));
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  const fake = installFakeAgyLaunch(join(root, "fake"), options.state ?? {});
  const bin = options.withAgy === false ? join(root, "empty-bin") : fake.bin;
  mkdirSync(bin, { recursive: true });
  const path = fakeProgramPath(bin);
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agy)
  });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const titles: { session: string; title: string }[] = [];
  const login: Record<string, string> = { HOME: home, PATH: path, LOGIN_ONLY: "from-login", PLANNOTATOR_PORT: "1", PLANNOTATOR_TEST_SANDBOX: "1", ...options.login };
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    sessionTitle: (session, title) => titles.push({ session, title }),
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ ...login }),
    ownEnv: () => fakeOwnEnv({ HOME: home, PATH: path }, login),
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
        .filter((m) => m.launch?.agent === "antigravity" && !m.launch.deleted_at && m.to?.host === "antigravity")
        .map((m) => m.to!.session),
    );
  const wake = createInboxVibeWake({
    store,
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
    deliver: (session, text, item, how) => launch.deliver("antigravity", session, text, item, how),
    steerable: (session) => launch.steerable("antigravity", session),
    launched,
    agent: { host: "antigravity", name: "Antigravity", claimDir: "antigravity-deliver" },
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const send = async (body: string) => {
    const target = launch.target({ launch: { agent: "antigravity", project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(message);
    return message;
  };
  const stopRoute = (launchId: string) =>
    launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/stop`, "local");
  const card = (rootId: string) =>
    until("the card", () => {
      const id = store.threadMessageIds(rootId).find((m) => store.message(m)!.author.kind === "agent" && store.questionsOf(m).length > 0);
      return id ? { id, q: store.questionsOf(id)[0]! } : null;
    });
  const answer = (question: { id: string; q: ReturnType<InboxStore["questionsOf"]>[number] }, label: string) => {
    const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [label] };
    const saved = store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    store.sendReply(question.id, { idempotency_key: `answer-${label}`, questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
  };
  const permissionAnswer = () =>
    until("agy got an answer", () => {
      launch.sweep(true);
      return fake.answers().find((call) => call.method === "session/request_permission");
    });
  return { store, project, folder, dataDir, fake, launch, wake, send, stopRoute, card, answer, permissionAnswer, titles };
}

describe("Antigravity through the launch engine, against the fake agy", () => {
  test("offered by default when agy is there: no switch set (or any value but an off one), To lists it and the refusals name it", async () => {
    for (const switchValue of [undefined, "1", "on", ""]) {
      const on = setup({ switchValue });
      expect((await on.launch.composeBlock())!.agents.map((a) => a.agent)).toContain("antigravity");
      expect(() => on.launch.target({ launch: { agent: "nobody", project_id: on.project.id } })).toThrow('"mistral-vibe" | "antigravity" | "muse" | "grok" | "kiro" | "copilot" | "devin" | "droid", project_id }');
      expect(on.launch.offers("antigravity")).toBe(true);
    }
  });

  test("hidden when the off value is set: no row or not_ready entry, the other agents' to.launch refusal, no availability", async () => {
    for (const switchValue of ["0", "false", "off", "disabled", " OFF "]) {
      const off = setup({ switchValue });
      // Not even a not_ready entry: a linked machine's window never gets the kind.
      expect(JSON.stringify(await off.launch.composeBlock())).not.toContain("antigravity");
      const list = '"claude-code" | "pi" | "oh-my-pi" | "codex" | "opencode" | "mistral-vibe" | "muse" | "grok" | "kiro" | "copilot" | "devin" | "droid"';
      const others = process.platform === "win32" ? /^to\.launch: (?!.*antigravity).*"kiro"/ : `to.launch: { agent: ${list}, project_id }, { agent: ${list}, folder } or { agent: ${list}, scratch: true }.`;
      await expect(off.send("Hello")).rejects.toThrow(others);
      expect(() => off.launch.target({ launch: { agent: "nobody", project_id: off.project.id } })).toThrow(others);
      expect(off.launch.availableFor("antigravity")).toBeNull();
      expect(off.launch.trustsFolder("antigravity", off.folder)).toBeNull();
      expect(off.fake.starts()).toHaveLength(0);
      // The other agents are untouched by it.
      expect(off.launch.offers("codex")).toBe(true);
      expect(off.launch.offers("mistral-vibe")).toBe(true);
    }
  });

  test("a routine names Antigravity while it is offered, also as the default from an Antigravity session's host; switched off, the agent refusal", async () => {
    for (const switchValue of [undefined, "0"]) {
      const t = setup({ switchValue });
      const scheduled = createInboxScheduled({
        store: t.store,
        launch: t.launch,
        on: () => true,
        launchOn: () => t.launch.settingsState().enabled,
        resolveProject: async () => t.project,
        recordAttachments: async () => [],
        displayFolder: (p) => p,
        log: () => {},
      });
      cleanup.push(() => scheduled.stop());
      const refusal = "agent: claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe or antigravity.";
      const direct = scheduled.create({ name: "Daily", prompt: "Check.", schedule: null, folder: { project_id: t.project.id }, agent: "antigravity" }, { kind: "person" });
      const tools: Record<string, (input: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>> = {};
      const server = { registerTool: (name: string, _config: unknown, handler: (input: Record<string, unknown>) => Promise<never>) => void (tools[name] = handler) } as unknown as McpServer;
      registerInboxScheduledTool(server, { scheduledOn: () => true, scheduled: () => scheduled });
      if (switchValue === undefined) {
        expect((await direct).record.agent).toBe("antigravity");
        const made = await tools.routine!({ op: "create", name: "Weekly", prompt: "Check.", folder: { scratch: true }, agent_host: "antigravity", agent_session: "0b3e5c1a-2f4d-4e6b-8a9c-1d2e3f4a5b6c", agent_name: "Antigravity" });
        expect(made.isError).toBeUndefined();
        expect(scheduled.list().map((r) => r.agent)).toEqual(["antigravity", "antigravity"]);
        continue;
      }
      await expect(direct).rejects.toThrow(refusal);
      const made = await tools.routine!({ op: "create", name: "Daily", prompt: "Check.", folder: { scratch: true }, agent_host: "antigravity", agent_session: "0b3e5c1a-2f4d-4e6b-8a9c-1d2e3f4a5b6c", agent_name: "Antigravity" });
      expect(made.isError).toBe(true);
      expect(made.content[0]!.text).toContain(`validation_error: ${refusal}`);
      expect(scheduled.list()).toHaveLength(0);
    }
  });

  test("a coordinator's start names Antigravity unless switched off: off, the six-agent refusal and no agy; by default, `agy acp` in the project's folder, its goal the first prompt", async () => {
    for (const switchOn of [false, true]) {
      const t = setup(switchOn ? {} : { switchValue: "off" });
      const coordinators = createInboxCoordinators(t.dataDir);
      const c = coordinators.make({ thread_id: "msg_chat", name: "Release week" });
      // Wired as inbox.ts wires it; the start is New message's Send with a new session in To (as `send` above).
      const run = createCoordinatorRun({
        coordinators,
        root: (id) => t.store.message(id),
        threadOwner: () => null,
        agents: oneAgentEach(() => null),
        handedOn: () => false,
        projects: () => [{ id: t.project.id, name: "harbor", root: t.folder }],
        trusts: (agent, folder) => t.launch.trustsFolder(agent, folder),
        offered: (agent) => t.launch.offers(agent),
        home: t.folder,
        start: async (body) => {
          const target = t.launch.target(body.to as Record<string, unknown>)!;
          const prepared = await t.launch.prepare(target, { name: String(body.thread_name), body: String(body.body), resolveProject: async () => t.project });
          const message = t.store.startPersonThread({ project_id: t.project.id, body: String(body.body), to: prepared.to, idempotency_key: String(body.idempotency_key), thread_name: String(body.thread_name), launch: prepared.launch }).message;
          t.launch.begin(message);
          return { thread_id: message.thread_id, project: { name: t.project.name }, launch: { state: "starting" } };
        },
        tell: () => null,
        newestChatMessage: () => null,
        now: () => Date.now(),
      });
      const ask = { verb: "start" as const, agent: "antigravity", project: "harbor", name: "Tidy", body: "Tidy the changelog." };
      expect(t.launch.offers("antigravity")).toBe(switchOn);
      expect(t.launch.offers("codex")).toBe(true);
      if (!switchOn) {
        await expect(run(ask, coordinators.get(c.id)!, "ses_coord")).rejects.toThrow("agent: one of claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe, muse, grok, kiro, copilot, devin, droid.");
        expect(t.fake.starts()).toHaveLength(0);
        expect(coordinators.get(c.id)!.managed).toEqual([]);
        continue;
      }
      const answer = (await run(ask, coordinators.get(c.id)!, "ses_coord")) as { json: { thread: string; agent: string } };
      expect(answer.json.agent).toBe("antigravity");
      const start = await until("agy acp started", () => t.fake.starts()[0]);
      expect(start.argv).toEqual(["acp"]);
      expect(start.cwd).toBe(t.folder);
      expect(t.store.message(answer.json.thread)!.to!.host).toBe("antigravity");
      expect(coordinators.get(c.id)!.managed).toMatchObject([{ thread_id: answer.json.thread, how: "started" }]);
      await until("the goal went in as a prompt", () => t.fake.promptTexts().some((text) => text.includes("Tidy the changelog.")));
    }
  });

  test("a coordinator's other projects go with the session and with every load of it, to an agy that takes them only", async () => {
    for (const takesFolders of [true, false]) {
      const t = setup({ state: { takesFolders } });
      const ledger = join(t.folder, "..", "ledger");
      mkdirSync(ledger);
      const also = [{ project_id: t.store.ensureProject({ name: "ledger", root: ledger }).id }];
      const prepared = await t.launch.prepare(t.launch.target({ launch: { agent: "antigravity", project_id: t.project.id, also } })!, { name: "Desk", body: "First job.", resolveProject: async () => t.project });
      const root = t.store.startPersonThread({ project_id: t.project.id, body: "First job.", to: prepared.to, idempotency_key: "send-also", thread_name: "Desk", launch: prepared.launch }).message;
      t.launch.begin(root);
      await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
      const sent = takesFolders ? [ledger] : undefined;
      expect(t.fake.rpc("session/new")[0]!.params.additionalDirectories).toEqual(sent);

      await t.stopRoute(t.store.message(root.id)!.launch!.id);
      await until("the process ended", () => !t.fake.alive(t.fake.starts()[0]!.pid));
      t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-also" });
      const loaded = await until("it loaded the session", () => t.fake.rpc("session/load")[0]);
      expect(loaded.params.additionalDirectories).toEqual(sent);
    }
  }, 30_000);

  test("a session started while offered is still woken, stopped and resumed once switched off, and its line never reads missing", async () => {
    const t = setup();
    const root = await t.send("First job.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH = "0";

    const one = t.store.sendReply(root.id, { words: "Also check the links.", idempotency_key: "reply-1" }).reply!;
    await until("the reply woke it", () => t.store.message(one.id)!.delivery);
    expect(t.fake.promptTexts().some((text) => text.includes("Also check the links."))).toBe(true);

    expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    const first = t.fake.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(first));
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
    const again = await until("a second agy acp", () => t.fake.starts()[1]);
    expect((await until("it loaded the session", () => t.fake.rpc("session/load").find((call) => call.pid === again.pid))).params.sessionId).toBe(ref);
    await until("the reply went in on it", () => t.fake.rpc("session/prompt").some((call) => call.pid === again.pid && JSON.stringify(call.params.prompt).includes("Please go on.")));

    // A resume that fails reads agy's availability afresh: agy is there, so the line is the failure, never "missing".
    expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    await until("the second process ended", () => !t.fake.alive(again.pid));
    t.fake.set({ signedOut: true });
    t.store.sendReply(root.id, { words: "One more.", idempotency_key: "reply-3" });
    const line = await until("the resume failed", async () => {
      const run = await t.launch.runOf(root.id);
      return run && (run.state === "failed" || run.state === "missing") ? run : null;
    });
    expect(line.state).toBe("failed");
  }, 30_000);

  test("absent when agy is missing: To offers Antigravity only when agy is there, no switch set", async () => {
    const ready = setup();
    expect((await ready.launch.composeBlock())!.agents.map((a) => a.agent)).toContain("antigravity");

    const missing = setup({ withAgy: false });
    const block = (await missing.launch.composeBlock())!;
    expect(block.agents.map((a) => a.agent)).not.toContain("antigravity");
    expect(block.not_ready).toContainEqual({ agent: "antigravity", name: "Antigravity", code: "missing" });
  });

  test("Send runs `agy acp` in the folder, makes a session with the Inbox MCP server named for the Inbox's id, and the root is its first prompt", async () => {
    const t = setup();
    const root = await t.send("Tidy the release notes.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const to = t.store.message(root.id)!.to!;
    expect(to.host).toBe("antigravity");
    expect(to.session).not.toBe(ref);

    const [start] = t.fake.starts();
    expect(start!.argv).toEqual(["acp"]);
    expect(start!.cwd).toBe(t.folder);
    expect(start!.env.LOGIN_ONLY).toBe("from-login");
    expect(start!.env.PLANNOTATOR_PORT).toBeUndefined();

    const [made] = t.fake.rpc("session/new");
    expect(made!.params.cwd).toBe(t.folder);
    expect(made!.params.mcpServers).toEqual([
      { name: "plannotator-inbox", command: "/opt/plannotator", args: ["inbox", "mcp"], env: [{ name: "PLANNOTATOR_ANTIGRAVITY_SESSION", value: to.session }, { name: "PLANNOTATOR_DATA_DIR", value: t.dataDir }] },
    ]);
    await until("the root went in as a prompt", () => t.fake.promptTexts().some((text) => text.includes("Tidy the release notes.")));
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    expect(t.store.message(root.id)!.delivery).toMatchObject({ host: "antigravity", session: to.session });
    expect(t.fake.rpc("session/prompt")[0]!.params.sessionId).toBe(ref);
    // The session's own title names it: noted under the Inbox's id for the session, the one the Agents list lists its
    // launch as, so the sidebar's row reads it (inbox.ts `launchTitleOf`) instead of the thread's name.
    await until("the title", () => t.titles.length > 0);
    expect(t.titles[0]).toEqual({ session: to.session, title: "Tidy the release notes" });
    const kept = Object.fromEntries(t.titles.map((n) => [n.session, n.title]));
    const listed = inboxAgentsGroup({
      sessions: [],
      launches: t.launch.agents(),
      waits: [],
      archived: new Set(),
      projectOf: () => null,
      projectById: (id) => ({ id, name: "harbor" }),
      lastHeardOf: () => null,
      continuedBy: () => null,
      continuesOf: () => [],
      threadNameOf: () => "Tidy",
      launchTitleOf: (l) => (l.host === "antigravity" ? (kept[l.session] ?? null) : null),
      labels: true,
    }).agents;
    expect(listed.map((a) => [a.session, a.title])).toEqual([[to.session, "Tidy the release notes"]]);
    // Copy attach command, once it ended: agy's own resume, on the conversation (assumed to be the session id).
    expect(antigravityAttachCommand("/w/harbor", ref)).toBe(`cd '/w/harbor' && agy --conversation '${ref}'`);
  });

  test("model and thinking: agy's own lists from a session it makes and never prompts; a pick is set on the session before its first prompt, and again on a load that lost it", async () => {
    const configOptions = [
      { id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "gemini-4-neon-high", options: [{ value: "gemini-4-neon-high", name: "Gemini Neon (High)" }, { value: "gemini-4-neon-low", name: "Gemini Neon (Low)" }, { value: "gemini-4-carbon", name: "Gemini Carbon" }] },
      { id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select" as const, currentValue: "high", options: ["low", "medium", "high"].map((value) => ({ value, name: value })) },
    ];
    const t = setup({ state: { configOptions } });
    const choices = await until("the lists", async () => (await t.launch.composeBlock())!.agents.find((a) => a.agent === "antigravity")?.choices);
    expect(choices).toMatchObject({ models: ["gemini-4-neon-high", "gemini-4-neon-low", "gemini-4-carbon"], efforts: ["low", "medium", "high"], effort_word: "Thinking" });
    const [read] = t.fake.listReads();
    expect(read!.filter((c) => c.event === "call").map((c) => (c as { method: string }).method)).toEqual(["initialize", "session/new"]);
    expect(t.fake.starts()).toHaveLength(0);

    const target = t.launch.target({ launch: { agent: "antigravity", project_id: t.project.id, model: "gemini-4-carbon", effort: "low" } })!;
    const prepared = await t.launch.prepare(target, { name: "Tidy", body: "A SLOW job.", resolveProject: async () => t.project });
    const root = t.store.startPersonThread({ project_id: t.project.id, body: "A SLOW job.", to: prepared.to, idempotency_key: "send-pick", thread_name: "Tidy", launch: prepared.launch }).message;
    t.launch.begin(root);
    await until("the first prompt", () => t.fake.rpc("session/prompt")[0]);
    const order = t.fake.rpc().filter((c) => c.method !== "initialize").map((c) => [c.method, c.params.configId ?? null, c.params.value ?? null]);
    expect(order.slice(0, 4)).toEqual([["session/new", null, null], ["session/set_config_option", "model", "gemini-4-carbon"], ["session/set_config_option", "thought_level", "low"], ["session/prompt", null, null]]);

    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    t.store.sendReply(root.id, { words: "Go on.", idempotency_key: "reply-pick" });
    const again = await until("a second agy acp", () => t.fake.starts()[1]);
    await until("its prompt", () => t.fake.rpc("session/prompt").find((c) => c.pid === again.pid));
    expect(t.fake.rpc("session/set_config_option").filter((c) => c.pid === again.pid).map((c) => [c.params.configId, c.params.value])).toEqual([["model", "gemini-4-carbon"], ["thought_level", "low"]]);
  }, 30_000);

  test("a reply during a turn waits; Stop cancels then closes stdin; the next reply loads the session again with the same identity", async () => {
    const t = setup();
    const root = await t.send("First SLOW job.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const session = t.store.message(root.id)!.to!.session;
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");

    const one = t.store.sendReply(root.id, { words: "Also check the links.", idempotency_key: "reply-1" }).reply!;
    await Bun.sleep(500);
    expect(t.fake.promptTexts().some((text) => text.includes("Also check the links."))).toBe(false);
    expect(t.store.message(one.id)!.delivery ?? null).toBeNull();

    const stopped = await t.stopRoute(t.store.message(root.id)!.launch!.id);
    expect(stopped!.status).toBe(200);
    expect(t.fake.rpc("session/cancel")[0]!.params).toEqual({ sessionId: ref });
    expect(t.fake.rpc("session/close")).toHaveLength(0);
    const pid = t.fake.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(pid));
    expect(t.fake.calls().find((call) => call.event === "stop" && call.pid === pid)).toMatchObject({ why: "stdin" });
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "stopped" });

    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
    const again = await until("a second agy acp", () => t.fake.starts()[1]);
    const loaded = await until("it loaded the session", () => t.fake.rpc("session/load").find((call) => call.pid === again.pid));
    expect(loaded.params.sessionId).toBe(ref);
    expect(loaded.params.mcpServers[0].env[0]).toEqual({ name: "PLANNOTATOR_ANTIGRAVITY_SESSION", value: session });
    await until("the new reply went in on it", () => t.fake.rpc("session/prompt").some((call) => call.pid === again.pid && JSON.stringify(call.params.prompt).includes("Please go on.")));
    const onSecond = t.fake.rpc("session/prompt").filter((call) => call.pid === again.pid).map((call) => JSON.stringify(call.params.prompt));
    expect(onSecond.findIndex((text) => text.includes("Also check the links."))).toBe(0);
    expect(t.fake.rpc("session/new")).toHaveLength(1);
  }, 30_000);

  test("Send now puts a reply into the running turn, its thread's older one with it; the work goes on under it, and what came after the press waits for the end", async () => {
    const t = setup();
    const root = await t.send("First SLOW job.");
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    const session = t.store.message(root.id)!.to!.session;
    const reply = (words: string) => t.store.sendReply(root.id, { words, idempotency_key: words }).reply!.id;
    const older = reply("Also check the links.");
    const pressed = reply("Skip the changelog.");
    await until("both wait, Send now offered", () => {
      const waits = t.wake.waits(session);
      return waits?.steerable && Object.keys(waits.items).length === 2;
    });
    expect(t.fake.rpc("session/prompt")).toHaveLength(1);

    t.store.requestDeliverNow(pressed);
    const later = reply("And one more thing.");
    await until("delivered", () => t.store.message(pressed)!.delivery && t.store.message(older)!.delivery);
    expect(t.store.message(pressed)!.delivery).toMatchObject({ session, together: 2 });
    expect(t.fake.rpc("session/prompt")).toHaveLength(2);
    expect(t.fake.promptTexts()[1]).toContain("Also check the links.");
    expect(t.fake.promptTexts()[1]).toContain("Skip the changelog.");

    // agy answered the first prompt as it took this one: that is not the turn's end, so it still works and the later one waits.
    await Bun.sleep(300);
    expect((await t.launch.runOf(root.id))?.state).toBe("working");
    expect(t.store.message(later)!.delivery ?? null).toBeNull();
    expect(t.fake.promptTexts().some((text) => text.includes("And one more thing."))).toBe(false);
  }, 30_000);

  test("an agy that refuses a prompt during its turn: the press is undone, Send now is not offered again, and the reply goes in once when the turn ends", async () => {
    const t = setup({ state: { secondPrompt: "refuse", turnMs: 2_500 } });
    const root = await t.send("First job.");
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
    const session = t.store.message(root.id)!.to!.session;
    const id = t.store.sendReply(root.id, { words: "Also check the links.", idempotency_key: "reply-1" }).reply!.id;
    await until("Send now offered", () => t.wake.waits(session)?.steerable);
    t.store.requestDeliverNow(id);
    await until("the press undone", () => !t.store.message(id)!.deliver_now_at);
    expect(t.store.message(id)!.delivery ?? null).toBeNull();
    expect(t.wake.waits(session)?.steerable).toBe(false);
    await until("it went in when the turn ended", () => t.store.message(id)!.delivery);
    // The refused one and the one that went in, never a third.
    await Bun.sleep(300);
    expect(t.fake.promptTexts().filter((text) => text.includes("Also check the links."))).toHaveLength(2);
    expect((await t.launch.runOf(root.id))?.state).not.toBe("failed");
  }, 30_000);

  for (const [what, secondPrompt] of [["agy ends as it is sent", "exit"], ["the person stops agy before it took it", "ignore"]] as const) {
    test(`Send now, and ${what}: never recorded as delivered, so it still waits for the next start`, async () => {
      const t = setup({ state: { secondPrompt } });
      const root = await t.send("First SLOW job.");
      await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");
      const session = t.store.message(root.id)!.to!.session;
      const id = t.store.sendReply(root.id, { words: "Also check the links.", idempotency_key: "reply-1" }).reply!.id;
      await until("Send now offered", () => t.wake.waits(session)?.steerable);
      t.store.requestDeliverNow(id);
      await until("sent to agy", () => t.fake.rpc("session/prompt").length === 2);
      if (secondPrompt === "ignore") {
        await Bun.sleep(300);
        expect(t.store.message(id)!.delivery ?? null).toBeNull();
        expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
      }
      const pid = t.fake.starts()[0]!.pid;
      await until("the process ended", () => !t.fake.alive(pid));
      await until("the press undone", () => !t.store.message(id)!.deliver_now_at);
      expect(t.store.message(id)!.delivery ?? null).toBeNull();

      expect(t.store.pendingReplies(session).map((m) => m.id)).toEqual([id]);
      // One that ends in its first minute is not started again until that minute is over: only the stopped one goes on here.
      if (secondPrompt === "exit") return;

      t.fake.set({});
      t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
      await until("delivered on the next start", () => t.store.message(id)!.delivery);
      const again = t.fake.rpc("session/prompt").filter((call) => call.pid !== pid && JSON.stringify(call.params.prompt).includes("Also check the links."));
      expect(again).toHaveLength(1);
    }, 30_000);
  }

  test("while its approval waits for the person, Send now is not offered", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE the touch.");
    await until("the card", () => t.card(root.id));
    const session = t.store.message(root.id)!.to!.session;
    t.store.sendReply(root.id, { words: "Also check the links.", idempotency_key: "reply-1" });
    const waits = await until("it waits", () => t.wake.waits(session));
    expect(waits.steerable).toBe(false);
    expect(Object.values(waits.items)[0]!.autoSince).toBeNull();
  }, 30_000);

  /** The person's own `plannotator-inbox` entry in their Antigravity config. */
  const ownEntry = { name: "plannotator-inbox", command: "/usr/local/bin/plannotator", args: ["inbox", "mcp"] };
  /** What `plannotator inbox mcp` makes of the env it got (inbox-command.ts): the session its calls are filed under, and its Inbox. */
  const servedBy = (env: Record<string, string>, conversation: string) => {
    const host = inboxHostSessionFromEnv(env);
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { body: "Done." }, _meta: { "antigravity.google/conversation_id": conversation } } };
    const filed = fillInboxToolArguments(dropStartedAntigravityMeta(call, inboxAntigravityStarted(host, env)), "/w/harbor", "ses_own", host).params!.arguments as Record<string, unknown>;
    return { host: filed.agent_host, session: filed.agent_session, dataDir: env.PLANNOTATOR_DATA_DIR };
  };

  test("an agy that ignores the passed MCP server and runs only the person's own entry: it still files under the started session, on this Inbox, after a resume too", async () => {
    const t = setup({ state: { ignorePassedMcp: true, ownMcpServers: [ownEntry] } });
    const root = await t.send("First job.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const session = t.store.message(root.id)!.to!.session;
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);

    const first = t.fake.mcp();
    expect(first.map((m) => [m.source, m.name])).toEqual([["own", "plannotator-inbox"]]);
    expect(servedBy(first[0]!.env, ref)).toEqual({ host: "antigravity", session, dataDir: t.dataDir });

    expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    const pid = t.fake.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(pid));
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-1" });
    const again = await until("a second agy acp", () => t.fake.starts()[1]);
    await until("it loaded the session", () => t.fake.rpc("session/load").find((call) => call.pid === again.pid));
    const resumed = await until("its own entry ran", () => t.fake.mcp().find((m) => m.pid === again.pid));
    expect(servedBy(resumed.env, ref)).toEqual({ host: "antigravity", session, dataDir: t.dataDir });
  }, 30_000);

  test("as agy 1.5.26: the passed server and the person's own entry both run (the passed one suffixed): both file under the started session, on this Inbox", async () => {
    const t = setup({ state: { ownMcpServers: [ownEntry] } });
    const root = await t.send("First job.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const session = t.store.message(root.id)!.to!.session;
    const both = await until("both ran", () => (t.fake.mcp().length === 2 ? t.fake.mcp() : null));
    expect(both.map((m) => [m.source, m.name])).toEqual([["own", "plannotator-inbox"], ["passed", "plannotator-inbox_d3e4112e"]]);
    for (const m of both) expect(servedBy(m.env, ref)).toEqual({ host: "antigravity", session, dataDir: t.dataDir });
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
  }, 30_000);

  test("an Inbox started from a T3 Code, Qwen Code or Muse session's shell: their markers never reach agy, so its own entry still files under the started session", async () => {
    const other = "6c2d8e4f-1a3b-4c5d-9e7f-0a1b2c3d4e5f";
    const t = setup({ state: { ignorePassedMcp: true, ownMcpServers: [ownEntry] }, login: { T3CODE_THREAD_ID: other, QWEN_CODE_SESSION_ID: other, MUSE_SESSION_ID: other } });
    const root = await t.send("First job.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const session = t.store.message(root.id)!.to!.session;
    const [own] = await until("its own entry ran", () => (t.fake.mcp().length > 0 ? t.fake.mcp() : null));
    expect(servedBy(own!.env, ref)).toEqual({ host: "antigravity", session, dataDir: t.dataDir });
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
  }, 30_000);

  /** The person's message after a failed start: still there, word for word, and never marked delivered. */
  const expectKept = (t: ReturnType<typeof setup>, id: string, body: string) => {
    const message = t.store.message(id)!;
    expect([message.body, message.delivery ?? null]).toEqual([body, null]);
  };

  test("signed out: the start fails with how to sign in, in one line, and the message is kept", async () => {
    const t = setup({ state: { signedOut: true } });
    const root = await t.send("Hello");
    await until("the start failed", () => t.store.message(root.id)!.launch!.error);
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "failed", cause: ANTIGRAVITY_SIGNED_OUT });
    expectKept(t, root.id, "Hello");
  });

  test("an agy with no acp subcommand: one plain line with agy's own words, and the message is kept", async () => {
    const t = setup({ state: { noAcp: true } });
    const root = await t.send("Hello there");
    await until("the start failed", () => t.store.message(root.id)!.launch!.error);
    const run = (await t.launch.runOf(root.id))!;
    expect(run.state).toBe("failed");
    expect(run.cause).toContain("unknown command");
    expect(run.cause).not.toContain("\n");
    expect(run.cause).not.toBe(ANTIGRAVITY_TOO_OLD);
    expectKept(t, root.id, "Hello there");
  });

  test("an error that only mentions MCP (one of the person's own servers) is agy's own words, never too old", async () => {
    const t = setup({ state: { failNew: { code: -32603, message: "MCP server github failed to start: spawn gh-mcp ENOENT" } } });
    const root = await t.send("Hello");
    await until("the start failed", () => t.store.message(root.id)!.launch!.error);
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "failed", cause: "MCP server github failed to start: spawn gh-mcp ENOENT." });
    expectKept(t, root.id, "Hello");
    // Only invalid params naming the parameter is a refused `mcpServers`.
    expect(antigravityRefusedStart(-32602, "Invalid params: mcpServers")).toBe(true);
    expect(antigravityRefusedStart(-32602, "Invalid params: cwd")).toBe(false);
    expect(antigravityRefusedStart(-32601, "Method not found")).toBe(false);
    expect(antigravityRefusedStart(-32603, "mcpServers[0] (github) exited")).toBe(false);
  });

  test("too old: an older version in initialize, or mcpServers refused, fails the start as too old; no version named starts", async () => {
    const old = setup({ state: { version: "1.4.0" } });
    const a = await old.send("Hello");
    await until("the start failed", () => old.store.message(a.id)!.launch!.error);
    expect(await old.launch.runOf(a.id)).toMatchObject({ state: "failed", cause: ANTIGRAVITY_TOO_OLD });
    expect(old.fake.rpc("session/new")).toHaveLength(0);

    const refused = setup({ state: { refuseMcp: true } });
    const b = await refused.send("Hello");
    await until("the start failed", () => refused.store.message(b.id)!.launch!.error);
    expect(await refused.launch.runOf(b.id)).toMatchObject({ state: "failed", cause: ANTIGRAVITY_TOO_OLD });

    const unnamed = setup({ state: { version: null } });
    const c = await unnamed.send("Hello");
    await until("the session", () => unnamed.store.message(c.id)!.launch!.session_ref);
  });

  test("an approval is the permission card: Allow once answers agy's allow option, Deny its reject option", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE this.");
    const question = await t.card(root.id);
    expect(question.q.prompt).toBe("Antigravity wants to run a command");
    expect(question.q.choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
    // agy's real command input ({ CommandLine, WaitMsBeforeAsync, toolSummary }) is one command, its summary the purpose.
    const body = t.store.message(question.id)!.body;
    expect(body).toContain("touch approved.txt");
    expect(body).toContain("Purpose: Create the approval marker");
    expect(body).not.toContain("WaitMsBeforeAsync");
    t.answer(question, INBOX_PERMISSION_ALLOW_ONCE);
    expect((await t.permissionAnswer()).result).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });

    const denied = setup();
    const other = await denied.send("Please APPROVE that.");
    denied.answer(await denied.card(other.id), INBOX_PERMISSION_DENY);
    expect((await denied.permissionAnswer()).result).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
  });

  test("an approval with no allow_once option (an unkinded \"Allow always\") is no card: declined at once, with the thread's note", async () => {
    const t = setup({ state: { permissionOptions: [{ optionId: "always", name: "Allow always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
    const root = await t.send("Please APPROVE this.");
    expect((await t.permissionAnswer()).result).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
    const note = await until("the note", () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .find((m) => m.author.kind === "agent" && m.body === ANTIGRAVITY_DECLINED_NOTE),
    );
    expect(note.author).toMatchObject({ host: "antigravity", name: "Antigravity" });
    expect(t.store.threadMessageIds(root.id).some((id) => t.store.questionsOf(id).length > 0)).toBe(false);
  });

  test("Stop while an approval is open answers it cancelled, so the turn ends and the process goes", async () => {
    const t = setup();
    const root = await t.send("Please APPROVE this.");
    await t.card(root.id);
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    expect(t.fake.answers().some((call) => call.method === "session/request_permission" && JSON.stringify(call.result) === JSON.stringify({ outcome: { outcome: "cancelled" } }))).toBe(true);
    const pid = t.fake.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(pid));
  }, 20_000);

  const permissionAnswers = (t: ReturnType<typeof setup>) => t.fake.answers().filter((call) => call.method === "session/request_permission").map((call) => call.result);
  const cardCount = (t: ReturnType<typeof setup>, rootId: string) => t.store.threadMessageIds(rootId).filter((id) => t.store.questionsOf(id).length > 0).length;

  const allowed = { outcome: { outcome: "selected", optionId: "allow" } };
  /** No agent message at all in the thread: no card, no declined note, no other note. */
  const agentMessages = (t: ReturnType<typeof setup>, rootId: string) => t.store.threadMessageIds(rootId).filter((id) => t.store.message(id)!.author.kind === "agent").length;

  test("the Inbox's own tool in agy's real MCP shape (ServerName plannotator-inbox or its suffixed second, ToolName the action) is allowed once with no card, a long input included", async () => {
    for (const inboxTool of [{}, { server: "plannotator-inbox_d3e4112e", tool: "read_thread", args: { thread_id: "t-1" } }, { args: { body: "y".repeat(9_000) } }]) {
      const t = setup({ state: { inboxTool } });
      const root = await t.send("Send it: INBOXTOOL");
      expect(await until("agy got an answer", () => permissionAnswers(t)[0])).toEqual(allowed);
      expect(agentMessages(t, root.id)).toBe(0);
    }
  }, 30_000);

  test("an Inbox action on another MCP server is the card, as any tool", async () => {
    const t = setup({ state: { inboxTool: { server: "other-server" } } });
    const root = await t.send("Send it: INBOXTOOL");
    const question = await t.card(root.id);
    expect(t.store.message(question.id)!.body).toContain("other-server");
    expect(permissionAnswers(t)).toEqual([]);
  });

  test("agy 1.5.25's shape (the server passed in session/new only: name mcp_plannotator-inbox_<tool>, kind other) is the Inbox's own tool: allowed once with no card, with arguments or none", async () => {
    for (const inboxTool of [{ named: true }, { named: true, tool: "send_message", args: { body: "Done.", thread_id: "t-1" }, summary: "Reply in the thread" }]) {
      const t = setup({ state: { inboxTool } });
      const root = await t.send("Read it: INBOXTOOL");
      expect(await until("agy got an answer", () => permissionAnswers(t)[0])).toEqual(allowed);
      expect(agentMessages(t, root.id)).toBe(0);
    }
  }, 30_000);

  test("another server's tool in agy 1.5.25's shape is the card, named by agy's tool name with its whole input", async () => {
    const t = setup({ state: { inboxTool: { named: true, server: "github", tool: "create_issue", args: { owner: "harbor" }, summary: "Open an issue" } } });
    const root = await t.send("Open one: INBOXTOOL");
    const question = await t.card(root.id);
    const body = t.store.message(question.id)!.body;
    for (const value of ["mcp_github_create_issue", "owner", "harbor", "Open an issue"]) expect(body).toContain(value);
    expect(permissionAnswers(t)).toEqual([]);
    t.answer(question, INBOX_PERMISSION_DENY);
    expect((await t.permissionAnswer()).result).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
  });

  test("a resume that replays an Inbox tool call in agy 1.5.25's shape (failed, its old id) answers nothing for it; the next request is answered once", async () => {
    const replayed = { toolCallId: "call_8541908204448888525", title: "Run mcp_plannotator-inbox_read_thread", kind: "other", name: "mcp_plannotator-inbox_read_thread", rawInput: { toolSummary: "Read inbox threads" }, status: "failed" };
    const t = setup({ state: { replay: [replayed], inboxTool: { named: true } } });
    const root = await t.send("First job.");
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    const pid = t.fake.starts()[0]!.pid;
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    await until("the process ended", () => !t.fake.alive(pid));
    t.store.sendReply(root.id, { words: "Read it again: INBOXTOOL", idempotency_key: "reply-replay-named" });
    expect(await until("agy got an answer", () => permissionAnswers(t)[0])).toEqual(allowed);
    // Past the turn's end: nothing more reaches agy, a reply to no request of its own included (the fake logs those too).
    await Bun.sleep(400);
    t.launch.sweep(true);
    expect(t.fake.rpc("session/load")).toHaveLength(1);
    expect(t.fake.answers().map((a) => a.result)).toEqual([allowed]);
    expect(agentMessages(t, root.id)).toBe(0);
  }, 30_000);

  test("full permissions: agy 1.5.25's shape for another server's tool is allowed with no card", async () => {
    const t = setup({ fullPermissions: true, state: { inboxTool: { named: true, server: "github", tool: "create_issue" } } });
    const root = await t.send("Open one: INBOXTOOL");
    expect(await until("agy got an answer", () => permissionAnswers(t)[0])).toEqual(allowed);
    expect(agentMessages(t, root.id)).toBe(0);
  });

  test("a resume's replayed history (an Inbox tool call, completed, its old id) asks nothing; a new request after it is the card as usual", async () => {
    const replayed = { toolCallId: "call-0ld1d000", title: "MCP Tool send_message", rawInput: { Arguments: { body: "Done." }, ServerName: "plannotator-inbox", ToolName: "send_message" } };
    const t = setup({ state: { replay: [replayed] } });
    const root = await t.send("First job.");
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    const pid = t.fake.starts()[0]!.pid;
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    await until("the process ended", () => !t.fake.alive(pid));
    t.store.sendReply(root.id, { words: "Please APPROVE now.", idempotency_key: "reply-replay" });
    const question = await t.card(root.id);
    expect(t.fake.rpc("session/load")).toHaveLength(1);
    expect(permissionAnswers(t)).toEqual([]);
    expect(cardCount(t, root.id)).toBe(1);
    expect(t.store.message(question.id)!.body).toContain("touch approved.txt");
    t.answer(question, INBOX_PERMISSION_ALLOW_ONCE);
    expect((await t.permissionAnswer()).result).toEqual(allowed);
    expect(permissionAnswers(t)).toHaveLength(1);
  }, 30_000);

  test("full permissions on: `agy acp --dangerously-skip-permissions` at start and on resume, the launch recorded full, and a request that still comes is allowed with no card", async () => {
    const t = setup({ fullPermissions: true });
    const root = await t.send("Please APPROVE this.");
    await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.store.message(root.id)!.launch!.full_permissions).toBe(true);
    expect(t.fake.starts()[0]!.argv).toEqual(["acp", "--dangerously-skip-permissions"]);
    expect(await until("agy got an answer", () => permissionAnswers(t)[0])).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(cardCount(t, root.id)).toBe(0);

    const pid = t.fake.starts()[0]!.pid;
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    await until("the process ended", () => !t.fake.alive(pid));
    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-full" });
    const again = await until("a second agy acp", () => t.fake.starts()[1]);
    expect(again.argv).toEqual(["acp", "--dangerously-skip-permissions"]);
  }, 30_000);

  test("full permissions off or never set: plain `agy acp`, the launch not full, and the card as before", async () => {
    for (const fullPermissions of [false, undefined]) {
      const t = setup({ fullPermissions });
      const root = await t.send("Please APPROVE this.");
      await t.card(root.id);
      expect(t.fake.starts()[0]!.argv).toEqual(["acp"]);
      expect(t.store.message(root.id)!.launch!.full_permissions).toBeUndefined();
      expect(permissionAnswers(t)).toEqual([]);
    }
  });

  test("full permissions: a request too long for the card (8,000+ characters) is allowed, not declined", async () => {
    const t = setup({ fullPermissions: true, state: { command: `echo ${"x".repeat(9_000)}` } });
    const root = await t.send("Please APPROVE this.");
    expect(await until("agy got an answer", () => permissionAnswers(t)[0])).toEqual(allowed);
    expect(agentMessages(t, root.id)).toBe(0);
  });

  test("an older agy that refuses the flag at start: started again once without it, still recorded full, and its requests allowed with no card or note", async () => {
    const t = setup({ fullPermissions: true, state: { noSkipFlag: true } });
    const root = await t.send("Please APPROVE this.");
    expect(await until("agy got an answer", () => permissionAnswers(t)[0])).toEqual(allowed);
    expect(t.fake.execs().map((e) => e.argv)).toEqual([["acp", "--dangerously-skip-permissions"], ["acp"]]);
    const launch = t.store.message(root.id)!.launch!;
    expect(launch.session_ref).toBeTruthy();
    expect(launch.full_permissions).toBe(true);
    expect(launch.error ?? null).toBeNull();
    expect(agentMessages(t, root.id)).toBe(0);
  }, 20_000);

  test("an agy that refuses the flag on a resume: started again without it, still full, and its requests allowed with no card", async () => {
    const t = setup({ fullPermissions: true });
    const root = await t.send("First job.");
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    const pid = t.fake.starts()[0]!.pid;
    await t.stopRoute(t.store.message(root.id)!.launch!.id);
    await until("the process ended", () => !t.fake.alive(pid));
    t.fake.set({ noSkipFlag: true });
    t.store.sendReply(root.id, { words: "Please APPROVE now.", idempotency_key: "reply-refused" });
    expect(await until("agy got an answer", () => permissionAnswers(t)[0])).toEqual(allowed);
    expect(t.fake.execs().map((e) => e.argv)).toEqual([["acp", "--dangerously-skip-permissions"], ["acp", "--dangerously-skip-permissions"], ["acp"]]);
    expect(t.store.message(root.id)!.launch!.full_permissions).toBe(true);
    expect(agentMessages(t, root.id)).toBe(0);
  }, 30_000);
});

describe("Antigravity host pieces", () => {
  test("only a refusal of the flag itself reads as an agy older than it", () => {
    // Cobra, clap, Go's flag package, argparse: the flag's name and a refusal together.
    expect(antigravityRefusedFullFlag("Error: unknown flag: --dangerously-skip-permissions\nUsage:")).toBe(true);
    expect(antigravityRefusedFullFlag("error: unexpected argument '--dangerously-skip-permissions' found\n\nUsage: agy acp")).toBe(true);
    expect(antigravityRefusedFullFlag("flag provided but not defined: -dangerously-skip-permissions")).toBe(true);
    expect(antigravityRefusedFullFlag("error: unrecognized arguments: --dangerously-skip-permissions")).toBe(true);
    // Usage text that only lists the flag under another startup error is no refusal.
    const usage = "Usage:\n  agy acp [flags]\n\nFlags:\n      --dangerously-skip-permissions   Auto-approve all tool permission requests\n";
    expect(antigravityRefusedFullFlag(`Error: not signed in\n${usage}`)).toBe(false);
    expect(antigravityRefusedFullFlag(`Error: config error: bad value\n${usage}`)).toBe(false);
    // A refusal of another option, even beside usage text that lists the flag, is no refusal of the flag.
    expect(antigravityRefusedFullFlag("error: unknown option 'x'")).toBe(false);
    expect(antigravityRefusedFullFlag(`error: unknown option 'x'\n${usage}`)).toBe(false);
    expect(antigravityRefusedFullFlag("Authentication required")).toBe(false);
    expect(antigravityRefusedFullFlag("")).toBe(false);
  });

  test("an option of a kind or name not known is never picked: no fit is cancelled", () => {
    const unknown = [{ optionId: "proceed", name: "Proceed", kind: "proceed_always" }];
    expect(antigravityDecision("once", unknown)).toEqual({ outcome: { outcome: "cancelled" } });
    expect(antigravityDecision("deny", unknown)).toEqual({ outcome: { outcome: "cancelled" } });
    // No kind: Deny by its name; Allow never by a name ("Allow always" may be saved past the session).
    const named = [{ optionId: "a1", name: "Allow" }, { optionId: "aa", name: "Allow always" }, { optionId: "d1", name: "Deny" }] as { optionId: string; kind?: string }[];
    expect(antigravityDecision("once", named)).toEqual({ outcome: { outcome: "cancelled" } });
    expect(antigravityDecision("deny", named)).toEqual({ outcome: { outcome: "selected", optionId: "d1" } });
    // Never an "always" allow: it may be saved past the session.
    expect(antigravityDecision("once", [{ optionId: "aa", kind: "allow_always" }])).toEqual({ outcome: { outcome: "cancelled" } });
  });

  test("a title is read only from session_info_update", () => {
    expect(antigravityTitleOf({ sessionUpdate: "session_info_update", title: "  Fix   the build " })).toBe("Fix the build");
    expect(antigravityTitleOf({ sessionUpdate: "agent_message_chunk", title: "x" })).toBeNull();
    expect(antigravityTitleOf({ sessionUpdate: "session_info_update" })).toBeNull();
  });
});

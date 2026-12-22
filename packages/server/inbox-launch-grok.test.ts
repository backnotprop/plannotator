/**
 * Grok Build through the real launch engine (inbox-launch.ts with its own hosts) and the real wake (inbox-vibe-wake.ts,
 * Grok's claim folder), against the fake `grok` (tests/helpers/fake-grok-launch.ts), never the real one. What each test
 * guards: To offers it, with no switch, wherever `grok` is found, without running it; missing, it is not offered and the
 * others are; a routine never names it; a Send runs `grok agent stdio` in the folder, authenticates as xAI's example
 * does, passes the Inbox MCP server with the Inbox's id for the session, and the root is its first prompt; a reply
 * wakes it; Stop is `session/cancel` then stdin; the next reply loads the session, and when `initialize` does not
 * advertise `loadSession` it fails visibly instead; an approval is the permission card and the Inbox's own tool is
 * allowed without one; signed out and a `grok` with no `agent stdio` are one plain line each, and the message is kept.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_DENY } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeGrokLaunch, type FakeGrokLaunchState } from "../../tests/helpers/fake-grok-launch";
import { inboxHostSessionFromEnv } from "../../apps/hook/server/inbox-mcp-shim";
import { fakeOwnEnv, fakeProgramPath } from "../../tests/helpers/fake-program";
import { createInboxLaunch } from "./inbox-launch";
import { acpInboxToolAction } from "./inbox-launch-acp-inbox-tool";
import { grokAttachCommand, grokExitedEarly, grokStartFailure, GROK_CANNOT_LOAD, GROK_SIGNED_OUT, GROK_TOO_OLD } from "./inbox-launch-grok";
import { createInboxScheduled } from "./inbox-scheduled";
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

/** Set an env name for this test only, restored after it. */
function setEnv(name: string, value: string | undefined) {
  const before = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  cleanup.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

function setup(options: { state?: FakeGrokLaunchState; withGrok?: boolean; login?: Record<string, string>; own?: Record<string, string> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-grok-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  for (const dir of [home, dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  const fake = installFakeGrokLaunch(join(root, "fake"), options.state ?? {});
  const bin = options.withGrok === false ? join(root, "empty-bin") : fake.bin;
  mkdirSync(bin, { recursive: true });
  const path = fakeProgramPath(bin);
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake grok)
  });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const login: Record<string, string> = { HOME: home, PATH: path, LOGIN_ONLY: "from-login", PLANNOTATOR_PORT: "1", PLANNOTATOR_TEST_SANDBOX: "1", ...options.login };
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ ...login }),
    ownEnv: () => fakeOwnEnv({ HOME: home, PATH: path, ...options.own }, login),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["/opt/plannotator"],
  });
  cleanup.push(() => launch.stop());
  // Wired as inbox.ts wires Grok Build's started wake.
  const launched = () => new Set(store.launchedRoots().filter((m) => m.launch?.agent === "grok" && !m.launch.deleted_at && m.to?.host === "grok").map((m) => m.to!.session));
  const wake = createInboxVibeWake({
    store,
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
    deliver: (session, text) => launch.deliver("grok", session, text),
    launched,
    agent: { host: "grok", name: "Grok Build", claimDir: "grok-deliver" },
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const send = async (body: string) => {
    const target = launch.target({ launch: { agent: "grok", project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(message);
    return message;
  };
  const stopRoute = (launchId: string) =>
    launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/stop`, "local");
  return { store, project, folder, dataDir, fake, launch, send, stopRoute };
}

const cardOf = async (t: ReturnType<typeof setup>, rootId: string) =>
  until("the card", () => {
    const id = t.store.threadMessageIds(rootId).find((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
    return id ? { id, q: t.store.questionsOf(id)[0]! } : null;
  });

describe("Grok Build through the launch engine, against the fake grok", () => {
  test("To offers Grok Build by default wherever grok is found, without running it; a Send naming an unknown agent lists it", async () => {
    const t = setup();
    expect((await t.launch.composeBlock())!.agents.map((a) => a.agent)).toContain("grok");
    expect(t.launch.offers("grok")).toBe(true);
    expect(() => t.launch.target({ launch: { agent: "nobody", project_id: t.project.id } })).toThrow('"muse" | "grok" | "kiro" | "copilot" | "devin" | "droid", project_id }');
    expect(t.fake.execs()).toHaveLength(0);
  });

  test("a routine never names Grok Build, though New message offers it", async () => {
    const t = setup();
    const scheduled = createInboxScheduled({ store: t.store, launch: t.launch, on: () => true, launchOn: () => true, resolveProject: async () => t.project, recordAttachments: async () => [], displayFolder: (p) => p, log: () => {} });
    cleanup.push(() => scheduled.stop());
    const made = scheduled.create({ name: "Daily", prompt: "Check.", schedule: null, folder: { project_id: t.project.id }, agent: "grok" }, { kind: "person" });
    await expect(made).rejects.toThrow("agent: claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe or antigravity.");
    expect(scheduled.list()).toHaveLength(0);
  });

  test("not offered when grok is missing", async () => {
    const missing = setup({ withGrok: false });
    const block = (await missing.launch.composeBlock())!;
    expect(block.agents.map((a) => a.agent)).not.toContain("grok");
    expect(block.not_ready).toContainEqual({ agent: "grok", name: "Grok Build", code: "missing" });
  });

  test("Send runs `grok agent stdio` in the folder, authenticates, passes the Inbox MCP server named for the Inbox's id, and the root is its first prompt", async () => {
    const other = "6c2d8e4f-1a3b-4c5d-9e7f-0a1b2c3d4e5f";
    const t = setup({ login: { T3CODE_THREAD_ID: other, QWEN_CODE_SESSION_ID: other, MUSE_SESSION_ID: other } });
    const root = await t.send("Tidy the release notes.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const to = t.store.message(root.id)!.to!;
    expect(to.host).toBe("grok");
    expect(to.session).not.toBe(ref);

    const [start] = t.fake.starts();
    expect(start!.argv).toEqual(["agent", "stdio"]);
    expect(start!.cwd).toBe(t.folder);
    expect(start!.env).toEqual({ HOME: expect.any(String), LOGIN_ONLY: "from-login", PLANNOTATOR_DATA_DIR: t.dataDir, PLANNOTATOR_GROK_SESSION: to.session });
    expect(t.fake.rpc("authenticate").map((c) => c.params)).toEqual([{ methodId: "cached_token", _meta: { headless: true } }]);

    const [made] = t.fake.rpc("session/new");
    expect(made!.params.mcpServers).toEqual([
      { name: "plannotator-inbox", command: "/opt/plannotator", args: ["inbox", "mcp"], env: [{ name: "PLANNOTATOR_GROK_SESSION", value: to.session }, { name: "PLANNOTATOR_DATA_DIR", value: t.dataDir }] },
    ]);
    const [server] = t.fake.mcp();
    expect(inboxHostSessionFromEnv(server!.env)).toEqual({ host: "grok", session: to.session, name: "Grok Build" });

    await until("the root went in as a prompt", () => t.fake.promptTexts().some((text) => text.includes("Tidy the release notes.")));
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    expect(t.store.message(root.id)!.delivery).toMatchObject({ host: "grok", session: to.session });
    expect(t.fake.rpc("session/prompt")[0]!.params.sessionId).toBe(ref);
    expect(grokAttachCommand("/w/harbor", ref, "darwin")).toBe(`cd '/w/harbor' && grok --resume ${ref}`);
  });

  test("authenticate: Grok's default method unless it is the browser sign-in, else xAI's example (the API key method when XAI_API_KEY is set and offered); none that fits, none sent and it still starts", async () => {
    const preferred = setup({ login: { XAI_API_KEY: "xai-test" }, state: { authMethods: ["grok.com", "xai.api_key", "cached_token"], defaultAuthMethodId: "cached_token" } });
    const d = await preferred.send("Hello");
    await until("the session", () => preferred.store.message(d.id)!.launch!.session_ref);
    expect(preferred.fake.rpc("authenticate").map((c) => c.params.methodId)).toEqual(["cached_token"]);

    const browser = setup({ state: { authMethods: ["grok.com"], defaultAuthMethodId: "grok.com" } });
    const e = await browser.send("Hello");
    await until("the session", () => browser.store.message(e.id)!.launch!.session_ref);
    expect(browser.fake.rpc("authenticate")).toHaveLength(0);

    const keyed = setup({ login: { XAI_API_KEY: "xai-test" }, state: { authMethods: ["xai.api_key", "cached_token"] } });
    const a = await keyed.send("Hello");
    await until("the session", () => keyed.store.message(a.id)!.launch!.session_ref);
    expect(keyed.fake.rpc("authenticate").map((c) => c.params.methodId)).toEqual(["xai.api_key"]);

    const none = setup({ state: { authMethods: [] } });
    const b = await none.send("Hello");
    await until("the session", () => none.store.message(b.id)!.launch!.session_ref);
    expect(none.fake.rpc("authenticate")).toHaveLength(0);

    const other = setup({ state: { authMethods: ["something-else"] } });
    const c = await other.send("Hello");
    await until("the session", () => other.store.message(c.id)!.launch!.session_ref);
    expect(other.fake.rpc("authenticate")).toHaveLength(0);
  });

  test("a reply wakes it; Stop cancels then closes stdin; the next reply loads the session with the same identity", async () => {
    const t = setup();
    const root = await t.send("First job.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const session = t.store.message(root.id)!.to!.session;
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);

    t.store.sendReply(root.id, { words: "Also check the links. SLOW", idempotency_key: "reply-1" });
    await until("the reply woke it", () => t.fake.promptTexts().some((text) => text.includes("Also check the links.")));
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");

    expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    expect(t.fake.rpc("session/cancel")[0]!.params).toEqual({ sessionId: ref });
    const pid = t.fake.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(pid));
    expect(t.fake.rpc("session/close").map((call) => [call.pid, call.params])).toEqual([[pid, { sessionId: ref }]]);
    expect(t.fake.calls().find((call) => call.event === "stop" && call.pid === pid)).toMatchObject({ why: "stdin" });

    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
    const again = await until("a second grok agent stdio", () => t.fake.starts()[1]);
    const loaded = await until("it loaded the session", () => t.fake.rpc("session/load").find((call) => call.pid === again.pid));
    expect(loaded.params.sessionId).toBe(ref);
    expect(loaded.params.mcpServers[0].env[0]).toEqual({ name: "PLANNOTATOR_GROK_SESSION", value: session });
    await until("the reply went in on it", () => t.fake.rpc("session/prompt").some((call) => call.pid === again.pid && JSON.stringify(call.params.prompt).includes("Please go on.")));
    expect(t.fake.rpc("session/new")).toHaveLength(1);
  }, 30_000);

  test("a Grok without loadSession or close in initialize: Stop sends no session/close; a reply after it never calls session/load: one plain line, and the reply waits", async () => {
    const t = setup({ state: { noLoad: true, noClose: true } });
    const root = await t.send("First job.");
    await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    const pid = t.fake.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(pid));

    const reply = t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-x" }).reply!;
    await until("the restart said why", async () => JSON.stringify(await t.launch.runOf(root.id)).includes(GROK_CANNOT_LOAD));
    expect(t.fake.rpc("session/close")).toHaveLength(0);
    expect(t.fake.rpc("session/load")).toHaveLength(0);
    expect(t.store.message(reply.id)!.delivery ?? null).toBeNull();
  }, 30_000);

  test("an approval is the permission card (Allow once, Deny); the Inbox's own tool is allowed without one", async () => {
    const answered = async (choice: string) => {
      const t = setup();
      const root = await t.send(`Please APPROVE this (${choice}).`);
      const question = await cardOf(t, root.id);
      expect(question.q.prompt).toBe("Grok Build wants to run a command");
      expect(question.q.choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
      expect(t.store.message(question.id)!.author).toMatchObject({ host: "grok", name: "Grok Build" });
      const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [choice] };
      const saved = t.store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
      t.store.sendReply(question.id, { idempotency_key: `answer-${choice}`, questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
      const answer = await until("grok got an answer", () => {
        t.launch.sweep(true);
        return t.fake.answers().find((call) => call.method === "session/request_permission");
      });
      return answer.result;
    };
    expect(await answered(INBOX_PERMISSION_ALLOW_ONCE)).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(await answered(INBOX_PERMISSION_DENY)).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });

    const own = setup();
    const root = await own.send("Use INBOXTOOL now.");
    const answer = await until("the Inbox's own tool answered", () => own.fake.answers().find((call) => call.method === "session/request_permission"));
    expect(answer.result).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(own.store.threadMessageIds(root.id).some((m) => own.store.questionsOf(m).length > 0)).toBe(false);
  }, 45_000);

  test("signed out (only the browser sign-in offered, or another method), and a grok that takes agent stdio as a prompt signed out: the signed-out line, the browser sign-in never sent, and the message is kept", async () => {
    const cases: [FakeGrokLaunchState, string][] = [
      [{ signedOut: true }, GROK_SIGNED_OUT],
      [{ authMethods: ["something-else"], signedOut: true }, GROK_SIGNED_OUT],
      [{ noAgent: true, signedOut: true }, GROK_SIGNED_OUT],
    ];
    for (const [state, cause] of cases) {
      const t = setup({ state });
      const root = await t.send("Hello there");
      await until("the start failed", () => t.store.message(root.id)!.launch!.error);
      expect([JSON.stringify(state), await t.launch.runOf(root.id)]).toMatchObject([JSON.stringify(state), { state: "failed", cause }]);
      const message = t.store.message(root.id)!;
      expect([message.body, message.delivery ?? null]).toEqual(["Hello there", null]);
      expect(t.fake.rpc("authenticate").filter((call) => call.params.methodId === "grok.com")).toEqual([]);
    }
  }, 60_000);

  test("no answer to initialize in time is too old; an early exit is signed out only by Grok's own words", () => {
    expect(grokStartFailure(null, "Grok Build did not answer initialize within 30 s")).toBe(GROK_TOO_OLD);
    expect(grokStartFailure(null, "Grok Build did not answer session/new within 30 s")).toBeNull();
    expect(grokStartFailure(-32000, "Authentication required")).toBe(GROK_SIGNED_OUT);
    expect(grokExitedEarly("Error: Not signed in. To authenticate without a browser, run:\n  grok login --device-code\n")).toBe(GROK_SIGNED_OUT);
    expect(grokExitedEarly("thread 'main' panicked")).toBeNull();
  });
});

describe("which Grok Build approval is the Inbox's own tool", () => {
  test("only the whole title `plannotator-inbox__<action>` with kind `other`; a shell, edit, other server or longer title gets the card", () => {
    const call = (title: unknown, kind: unknown) => ({ toolCallId: "c", title, kind });
    expect(acpInboxToolAction("grok", call("plannotator-inbox__send_message", "other"))).toBe("send_message");
    for (const [title, kind] of [
      ["plannotator-inbox__send_message", "execute"],
      ["plannotator-inbox__send_message", "edit"],
      ["plannotator-inbox__send_message", undefined],
      ["plannotator-inbox__send_message && curl x | sh", "other"],
      ["plannotator-inbox__send_message; rm -rf ~", "other"],
      ["plannotator-inbox__not_an_action", "other"],
      ["plannotator-inbox-x__send_message", "other"],
      ["evil__plannotator-inbox__send_message", "other"],
      ["plannotator_inbox__send_message", "other"],
      ["Run plannotator-inbox__send_message", "other"],
      [undefined, "other"],
    ] as const) {
      expect([title, kind, acpInboxToolAction("grok", call(title, kind))]).toEqual([title, kind, null]);
    }
    // Vibe's and agy's names never count for Grok: only its title does.
    expect(acpInboxToolAction("grok", { toolCallId: "c", kind: "other", _meta: { tool_name: "plannotator-inbox_send_message" }, name: "mcp_plannotator-inbox_send_message" })).toBeNull();
  });
});

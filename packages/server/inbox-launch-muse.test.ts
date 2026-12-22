/**
 * Muse Code through the real launch engine (inbox-launch.ts with its own hosts) and the real wake (inbox-vibe-wake.ts,
 * Muse's claim folder), against the fake `muse` (tests/helpers/fake-muse-launch.ts), never the real one. What each test
 * guards: To offers it, with no switch, wherever `muse` is found, and never runs it to list it; missing, or its ACP
 * switched off in the env, it is not offered and the other agents are; a routine never names it; a Send runs `muse acp`
 * in the folder, passes the Inbox MCP server with the Inbox's id for the session in the entry's own env, and the root
 * is its first prompt; that server files under the started session even beside Muse's own MUSE_SESSION_ID; a reply
 * wakes it; Stop is `session/cancel` then stdin; the next reply loads the session with the same identity; an approval
 * is the permission card; signed out, untrusted, ACP off and too old are one plain line each on that thread, and the
 * message is kept. No Inbox server is started.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_DENY } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeMuseLaunch, type FakeMuseLaunchState } from "../../tests/helpers/fake-muse-launch";
import { inboxHostSessionFromEnv } from "../../apps/hook/server/inbox-mcp-shim";
import { fakeOwnEnv, fakeProgramPath } from "../../tests/helpers/fake-program";
import { createInboxLaunch } from "./inbox-launch";
import { museAcpOffInEnv, museAttachCommand, MUSE_ACP_OFF, MUSE_SIGNED_OUT, MUSE_TOO_OLD, MUSE_UNTRUSTED } from "./inbox-launch-muse";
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

function setup(options: { state?: FakeMuseLaunchState; withMuse?: boolean; login?: Record<string, string>; own?: Record<string, string> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-muse-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  for (const dir of [home, dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  const fake = installFakeMuseLaunch(join(root, "fake"), options.state ?? {});
  const bin = options.withMuse === false ? join(root, "empty-bin") : fake.bin;
  mkdirSync(bin, { recursive: true });
  const path = fakeProgramPath(bin);
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake muse)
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
  // Wired as inbox.ts wires Muse's started wake.
  const launched = () => new Set(store.launchedRoots().filter((m) => m.launch?.agent === "muse" && !m.launch.deleted_at && m.to?.host === "muse").map((m) => m.to!.session));
  const wake = createInboxVibeWake({
    store,
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
    deliver: (session, text) => launch.deliver("muse", session, text),
    launched,
    agent: { host: "muse", name: "Muse Code", claimDir: "muse-deliver" },
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const send = async (body: string) => {
    const target = launch.target({ launch: { agent: "muse", project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(message);
    return message;
  };
  const stopRoute = (launchId: string) =>
    launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/stop`, "local");
  return { store, project, folder, dataDir, fake, launch, send, stopRoute };
}

describe("Muse Code through the launch engine, against the fake muse", () => {
  test("To offers Muse Code by default wherever muse is found, without running it; a Send naming an unknown agent lists it", async () => {
    const t = setup();
    expect((await t.launch.composeBlock())!.agents.map((a) => a.agent)).toContain("muse");
    expect(t.launch.offers("muse")).toBe(true);
    expect(() => t.launch.target({ launch: { agent: "nobody", project_id: t.project.id } })).toThrow('"mistral-vibe" | "antigravity" | "muse" | "grok" | "kiro" | "copilot" | "devin" | "droid", project_id }');
    // Listing it never runs muse (no --version, no probe): its version and ACP are read at start.
    expect(t.fake.execs()).toHaveLength(0);
  });

  test("a routine never names Muse Code, though New message offers it: the routine agent refusal as before", async () => {
    const t = setup();
    const scheduled = createInboxScheduled({ store: t.store, launch: t.launch, on: () => true, launchOn: () => true, resolveProject: async () => t.project, recordAttachments: async () => [], displayFolder: (p) => p, log: () => {} });
    cleanup.push(() => scheduled.stop());
    const made = scheduled.create({ name: "Daily", prompt: "Check.", schedule: null, folder: { project_id: t.project.id }, agent: "muse" }, { kind: "person" });
    await expect(made).rejects.toThrow("agent: claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe or antigravity.");
    expect(scheduled.list()).toHaveLength(0);
  });

  test("not offered when muse is missing or its ACP is switched off in the env; the other agents still are", async () => {
    const missing = setup({ withMuse: false });
    const block = (await missing.launch.composeBlock())!;
    expect(block.agents.map((a) => a.agent)).not.toContain("muse");
    expect(block.not_ready).toContainEqual({ agent: "muse", name: "Muse Code", code: "missing" });

    const off = setup({ own: { MUSE_EXPERIMENTAL_ACP: "off" } });
    const offBlock = (await off.launch.composeBlock())!;
    expect(offBlock.agents.map((a) => a.agent)).not.toContain("muse");
    expect(offBlock.not_ready).toContainEqual({ agent: "muse", name: "Muse Code", code: "unknown" });
    expect(off.fake.execs()).toHaveLength(0);
    expect(museAcpOffInEnv({ MUSE_EXPERIMENTAL_SDK_ENABLED: "off" })).toBe(true);
    expect(museAcpOffInEnv({ MUSE_EXPERIMENTAL_ACP: "on" })).toBe(false);
  });

  test("Send runs `muse acp` in the folder with the Inbox MCP server named for the Inbox's id, files its calls there, and the root is its first prompt", async () => {
    const other = "6c2d8e4f-1a3b-4c5d-9e7f-0a1b2c3d4e5f";
    const t = setup({ login: { T3CODE_THREAD_ID: other, QWEN_CODE_SESSION_ID: other, MUSE_SESSION_ID: other } });
    const root = await t.send("Tidy the release notes.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const to = t.store.message(root.id)!.to!;
    expect(to.host).toBe("muse");
    expect(to.session).not.toBe(ref);

    const [start] = t.fake.starts();
    expect(start!.argv).toEqual(["acp"]);
    expect(start!.cwd).toBe(t.folder);
    // The person's login env, no Plannotator port, none of the other sessions' markers, and the session's identity.
    expect(start!.env).toEqual({ HOME: expect.any(String), LOGIN_ONLY: "from-login", PLANNOTATOR_DATA_DIR: t.dataDir, PLANNOTATOR_MUSE_SESSION: to.session });

    const [made] = t.fake.rpc("session/new");
    expect(made!.params.mcpServers).toEqual([
      { name: "plannotator-inbox", command: "/opt/plannotator", args: ["inbox", "mcp"], env: [{ name: "PLANNOTATOR_MUSE_SESSION", value: to.session }, { name: "PLANNOTATOR_DATA_DIR", value: t.dataDir }] },
    ]);
    // Muse gives the server only its entry's env (and, assumed, its own MUSE_SESSION_ID): the shim files under the Inbox's id.
    const [server] = t.fake.mcp();
    expect(server!.env.MUSE_SESSION_ID).toBe(ref);
    expect(inboxHostSessionFromEnv(server!.env)).toEqual({ host: "muse", session: to.session, name: "Muse Code" });
    // A Muse session the person started (no launch marker) still files under Muse's own id, as on main.
    expect(inboxHostSessionFromEnv({ MUSE_SESSION_ID: ref })).toEqual({ host: "muse", session: ref, name: "Muse Code" });

    await until("the root went in as a prompt", () => t.fake.promptTexts().some((text) => text.includes("Tidy the release notes.")));
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
    expect(t.store.message(root.id)!.delivery).toMatchObject({ host: "muse", session: to.session });
    expect(t.fake.rpc("session/prompt")[0]!.params.sessionId).toBe(ref);
    expect(museAttachCommand("/w/harbor", ref, "darwin")).toBe(`cd '/w/harbor' && muse resume --session-id ${ref}`);
    expect(museAttachCommand("/w/harbor", "a b';x", "darwin")).toBe(`cd '/w/harbor' && muse resume --session-id 'a b'\\'';x'`);
  });

  test("a reply wakes it; Stop cancels then closes stdin; the next reply loads the session with the same identity", async () => {
    const t = setup();
    const root = await t.send("First job.");
    const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    const session = t.store.message(root.id)!.to!.session;
    await until("the root marked delivered", () => t.store.message(root.id)!.delivery);

    const one = t.store.sendReply(root.id, { words: "Also check the links. SLOW", idempotency_key: "reply-1" }).reply!;
    await until("the reply woke it", () => t.fake.promptTexts().some((text) => text.includes("Also check the links.")));
    await until("working", async () => (await t.launch.runOf(root.id))?.state === "working");

    expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
    expect(t.fake.rpc("session/cancel")[0]!.params).toEqual({ sessionId: ref });
    expect(t.fake.rpc("session/close")).toHaveLength(0);
    const pid = t.fake.starts()[0]!.pid;
    await until("the process ended", () => !t.fake.alive(pid));
    expect(t.fake.calls().find((call) => call.event === "stop" && call.pid === pid)).toMatchObject({ why: "stdin" });
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "stopped" });
    expect(t.store.message(one.id)).toBeTruthy();

    t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
    const again = await until("a second muse acp", () => t.fake.starts()[1]);
    const loaded = await until("it loaded the session", () => t.fake.rpc("session/load").find((call) => call.pid === again.pid));
    expect(loaded.params.sessionId).toBe(ref);
    expect(loaded.params.mcpServers[0].env[0]).toEqual({ name: "PLANNOTATOR_MUSE_SESSION", value: session });
    expect(again.env.PLANNOTATOR_MUSE_SESSION).toBe(session);
    await until("the reply went in on it", () => t.fake.rpc("session/prompt").some((call) => call.pid === again.pid && JSON.stringify(call.params.prompt).includes("Please go on.")));
    expect(t.fake.rpc("session/new")).toHaveLength(1);
  }, 30_000);

  test("an approval is the permission card: Allow once answers Muse's allow option, Deny its reject option", async () => {
    const answered = async (choice: string) => {
      const t = setup();
      const root = await t.send(`Please APPROVE this (${choice}).`);
      const question = await until("the card", () => {
        const id = t.store.threadMessageIds(root.id).find((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
        return id ? { id, q: t.store.questionsOf(id)[0]! } : null;
      });
      expect(question.q.prompt).toBe("Muse Code wants to run a command");
      expect(question.q.choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
      expect(t.store.message(question.id)!.author).toMatchObject({ host: "muse", name: "Muse Code" });
      expect(t.store.message(question.id)!.body).toContain("touch approved.txt");
      const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [choice] };
      const saved = t.store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
      t.store.sendReply(question.id, { idempotency_key: `answer-${choice}`, questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
      const answer = await until("muse got an answer", () => {
        t.launch.sweep(true);
        return t.fake.answers().find((call) => call.method === "session/request_permission");
      });
      return answer.result;
    };
    expect(await answered(INBOX_PERMISSION_ALLOW_ONCE)).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(await answered(INBOX_PERMISSION_DENY)).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
  }, 30_000);

  test("signed out, an untrusted folder, ACP turned off, no acp and an older Muse: one plain line each, and the message is kept", async () => {
    const cases: [FakeMuseLaunchState, string][] = [
      [{ signedOut: true }, MUSE_SIGNED_OUT],
      [{ untrusted: true }, MUSE_UNTRUSTED],
      [{ acpOff: true }, MUSE_ACP_OFF],
      [{ noAcp: true }, MUSE_TOO_OLD],
      [{ version: "1.3.9" }, MUSE_TOO_OLD],
    ];
    for (const [state, cause] of cases) {
      const t = setup({ state });
      const root = await t.send("Hello there");
      await until("the start failed", () => t.store.message(root.id)!.launch!.error);
      expect([JSON.stringify(state), await t.launch.runOf(root.id)]).toMatchObject([JSON.stringify(state), { state: "failed", cause }]);
      const message = t.store.message(root.id)!;
      expect([message.body, message.delivery ?? null]).toEqual(["Hello there", null]);
    }
    // No version named: taken.
    const unnamed = setup({ state: { version: null } });
    const c = await unnamed.send("Hello");
    await until("the session", () => unnamed.store.message(c.id)!.launch!.session_ref);
  }, 60_000);
});

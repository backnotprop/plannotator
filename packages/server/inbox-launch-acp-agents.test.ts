/**
 * Kiro, Copilot CLI, Devin CLI and Droid (the ACP table, inbox-launch-acp-agents.ts) through the real launch engine and
 * the real wake (inbox-vibe-wake.ts, each agent's claim folder), against one fake per agent
 * (tests/helpers/fake-acp-cli-launch.ts), never the real CLIs. Each guards, for every row: To offers it, with no
 * switch, wherever its command is found, without running it; missing, it is not offered; a routine never names it; a
 * Send runs the documented ACP command in the folder and passes the Inbox MCP server with the Inbox's id for the
 * session, and the root is its first prompt; a reply wakes it; Stop is `session/cancel` then stdin; the next reply
 * loads the session, and when `initialize` does not advertise `loadSession` it fails visibly instead; an approval is
 * the permission card; signed out and a CLI without the ACP command are one plain line each, and the message is kept.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_ACP_TABLE_AGENTS, type InboxAcpTableAgent } from "@plannotator/core/inbox-types";
import { INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_DENY } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE_ACP_CLIS, installFakeAcpCliLaunch, type FakeAcpCliLaunchState } from "../../tests/helpers/fake-acp-cli-launch";
import { fakeOwnEnv, fakeProgramPath } from "../../tests/helpers/fake-program";
import { inboxHostSessionFromEnv } from "../../apps/hook/server/inbox-mcp-shim";
import { createInboxLaunch } from "./inbox-launch";
import { acpTableAttachCommand, acpTableWordsOf } from "./inbox-launch-acp-agents";
import { createInboxScheduled } from "./inbox-scheduled";
import { createInboxVibeWake } from "./inbox-vibe-wake";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const nameOf = (agent: InboxAcpTableAgent) => INBOX_ACP_TABLE_AGENTS.find((a) => a.host === agent)!.name;
const envOf = (agent: InboxAcpTableAgent) => INBOX_ACP_TABLE_AGENTS.find((a) => a.host === agent)!.sessionEnv;
const ATTACH: Record<InboxAcpTableAgent, (ref: string) => string> = {
  kiro: (ref) => `cd '/w/harbor' && kiro-cli chat --resume-id ${ref}`,
  copilot: (ref) => `cd '/w/harbor' && copilot --resume=${ref}`,
  devin: (ref) => `cd '/w/harbor' && devin --resume ${ref}`,
  droid: (ref) => `cd '/w/harbor' && droid --resume ${ref}`,
};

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

function setup(agent: InboxAcpTableAgent, options: { state?: FakeAcpCliLaunchState; withCli?: boolean; login?: Record<string, string>; own?: Record<string, string> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `plannotator-launch-${agent}-`)));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  for (const dir of [home, dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  const fake = installFakeAcpCliLaunch(join(root, "fake"), FAKE_ACP_CLIS[agent], options.state ?? {});
  const bin = options.withCli === false ? join(root, "empty-bin") : fake.bin;
  mkdirSync(bin, { recursive: true });
  const path = fakeProgramPath(bin);
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agent)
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
  // Wired as inbox.ts wires the table's started wakes.
  const launched = () => new Set(store.launchedRoots().filter((m) => m.launch?.agent === agent && !m.launch.deleted_at && m.to?.host === agent).map((m) => m.to!.session));
  const wake = createInboxVibeWake({
    store,
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
    deliver: (session, text) => launch.deliver(agent, session, text),
    launched,
    agent: { host: agent, name: nameOf(agent), claimDir: `${agent}-deliver` },
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const send = async (body: string) => {
    const target = launch.target({ launch: { agent, project_id: project.id } })!;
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

for (const { host: agent, name } of INBOX_ACP_TABLE_AGENTS) {
  const words = acpTableWordsOf(agent);
  describe(`${name} through the launch engine, against its fake`, () => {
    test("To offers it by default wherever its command is found, without running it; a Send naming an unknown agent lists it", async () => {
      const t = setup(agent);
      expect((await t.launch.composeBlock())!.agents.map((a) => a.agent)).toContain(agent);
      expect(t.launch.offers(agent)).toBe(true);
      expect(() => t.launch.target({ launch: { agent: "nobody", project_id: t.project.id } })).toThrow(`"${agent}"`);
      expect(t.fake.execs()).toHaveLength(0);
    });

    test("a routine never names it, though New message offers it", async () => {
      const t = setup(agent);
      const scheduled = createInboxScheduled({ store: t.store, launch: t.launch, on: () => true, launchOn: () => true, resolveProject: async () => t.project, recordAttachments: async () => [], displayFolder: (p) => p, log: () => {} });
      cleanup.push(() => scheduled.stop());
      const made = scheduled.create({ name: "Daily", prompt: "Check.", schedule: null, folder: { project_id: t.project.id }, agent }, { kind: "person" });
      await expect(made).rejects.toThrow("agent: claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe or antigravity.");
      expect(scheduled.list()).toHaveLength(0);
    });

    test("not offered when its command is missing", async () => {
      const missing = setup(agent, { withCli: false });
      const block = (await missing.launch.composeBlock())!;
      expect(block.agents.map((a) => a.agent)).not.toContain(agent);
      expect(block.not_ready).toContainEqual({ agent, name, code: "missing" });
    });

    test("Send runs its ACP command in the folder, passes the Inbox MCP server named for the Inbox's id, and the root is its first prompt", async () => {
      const other = "6c2d8e4f-1a3b-4c5d-9e7f-0a1b2c3d4e5f";
      const t = setup(agent, { login: { T3CODE_THREAD_ID: other, QWEN_CODE_SESSION_ID: other, MUSE_SESSION_ID: other, PLANNOTATOR_GROK_SESSION: other } });
      const root = await t.send("Tidy the release notes.");
      const ref = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
      const to = t.store.message(root.id)!.to!;
      expect(to.host).toBe(agent);
      expect(to.session).not.toBe(ref);

      const [start] = t.fake.starts();
      expect(start!.argv).toEqual([...FAKE_ACP_CLIS[agent].args]);
      expect(start!.cwd).toBe(t.folder);
      expect(start!.env).toEqual({ HOME: expect.any(String), LOGIN_ONLY: "from-login", PLANNOTATOR_DATA_DIR: t.dataDir, [envOf(agent)]: to.session });
      expect(t.fake.rpc("authenticate")).toHaveLength(0);

      const [made] = t.fake.rpc("session/new");
      expect(made!.params.mcpServers).toEqual([
        { name: agent === "devin" ? "plannotator-inbox-session" : "plannotator-inbox", command: "/opt/plannotator", args: ["inbox", "mcp"], env: [{ name: envOf(agent), value: to.session }, { name: "PLANNOTATOR_DATA_DIR", value: t.dataDir }] },
      ]);
      const [server] = t.fake.mcp();
      expect(inboxHostSessionFromEnv(server!.env)).toEqual({ host: agent, session: to.session, name });

      await until("the root went in as a prompt", () => t.fake.promptTexts().some((text) => text.includes("Tidy the release notes.")));
      await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
      expect(t.store.message(root.id)!.delivery).toMatchObject({ host: agent, session: to.session });
      expect(t.fake.rpc("session/prompt")[0]!.params.sessionId).toBe(ref);
      expect(acpTableAttachCommand(agent, "/w/harbor", ref, "darwin")).toBe(ATTACH[agent](ref));
    });

    test("a reply wakes it; Stop cancels then closes stdin; the next reply loads the session with the same identity", async () => {
      const t = setup(agent);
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
      expect(t.fake.calls().find((call) => call.event === "stop" && call.pid === pid)).toMatchObject({ why: "stdin" });
      // Devin advertises `session/close` (a real run); the others close stdin only.
      expect(t.fake.rpc("session/close").map((call) => call.params)).toEqual(agent === "devin" ? [{ sessionId: ref }] : []);

      t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-2" });
      const again = await until("a second process", () => t.fake.starts()[1]);
      const loaded = await until("it loaded the session", () => t.fake.rpc("session/load").find((call) => call.pid === again.pid));
      expect(loaded.params.sessionId).toBe(ref);
      expect(loaded.params.mcpServers[0].env[0]).toEqual({ name: envOf(agent), value: session });
      await until("the reply went in on it", () => t.fake.rpc("session/prompt").some((call) => call.pid === again.pid && JSON.stringify(call.params.prompt).includes("Please go on.")));
      expect(t.fake.rpc("session/new")).toHaveLength(1);
    }, 30_000);

    test("without loadSession in initialize, a reply after Stop never calls session/load: one plain line, and the reply waits", async () => {
      const t = setup(agent, { state: { noLoad: true } });
      const root = await t.send("First job.");
      await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
      await until("the root marked delivered", () => t.store.message(root.id)!.delivery);
      expect((await t.stopRoute(t.store.message(root.id)!.launch!.id))!.status).toBe(200);
      const pid = t.fake.starts()[0]!.pid;
      await until("the process ended", () => !t.fake.alive(pid));

      const reply = t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-x" }).reply!;
      await until("the restart said why", async () => JSON.stringify(await t.launch.runOf(root.id)).includes(words.cannotLoad));
      expect(t.fake.rpc("session/load")).toHaveLength(0);
      expect(t.store.message(reply.id)!.delivery ?? null).toBeNull();
    }, 30_000);

    test("an approval is the permission card (Allow once, Deny), answered on the process that asked", async () => {
      for (const choice of [INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_DENY]) {
        const t = setup(agent);
        const root = await t.send(`Please APPROVE this (${choice}).`);
        const question = await cardOf(t, root.id);
        expect(question.q.prompt).toBe(`${name} wants to run a command`);
        expect(question.q.choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
        expect(t.store.message(question.id)!.author).toMatchObject({ host: agent, name });
        const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [choice] };
        const saved = t.store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
        t.store.sendReply(question.id, { idempotency_key: `answer-${choice}`, questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
        const answer = await until("it got an answer", () => {
          t.launch.sweep(true);
          return t.fake.answers().find((call) => call.method === "session/request_permission");
        });
        expect(answer.result).toEqual({ outcome: { outcome: "selected", optionId: choice === INBOX_PERMISSION_ALLOW_ONCE ? "allow" : "deny" } });
      }
    }, 45_000);

    test("signed out and a CLI without the ACP command: one plain line each, and the message is kept", async () => {
      const cases: [FakeAcpCliLaunchState, string][] = [
        ...(agent === "devin" ? [] : ([[{ signedOut: true }, words.signedOut]] as [FakeAcpCliLaunchState, string][])),
        [{ noAgent: true }, words.tooOld],
        ...(agent === "devin" ? ([[{ version: "3000.10.21" }, words.tooOld]] as [FakeAcpCliLaunchState, string][]) : []),
      ];
      for (const [state, cause] of cases) {
        const t = setup(agent, { state });
        const root = await t.send("Hello there");
        await until("the start failed", () => t.store.message(root.id)!.launch!.error);
        expect([JSON.stringify(state), await t.launch.runOf(root.id)]).toMatchObject([JSON.stringify(state), { state: "failed", cause }]);
        const message = t.store.message(root.id)!;
        expect([message.body, message.delivery ?? null]).toEqual(["Hello there", null]);
      }
    }, 60_000);

    if (agent === "devin")
      test("signed out, Devin CLI opens the session and refuses the first turn: only its run line says it isn't signed in, with Try again, and the message is kept", async () => {
        const t = setup(agent, { state: { signedOut: true } });
        const root = await t.send("Hello there");
        const run = await until("the line said why", async () => {
          t.launch.sweep(true);
          const line = await t.launch.runOf(root.id);
          return line?.cause === words.signedOut && line;
        }, 20_000);
        expect(run).toMatchObject({ state: "failed", turn_error: true });
        expect(run.no_retry).toBeUndefined();
        expect(t.store.threadMessageIds(root.id).filter((id) => t.store.message(id)!.author.kind === "agent")).toHaveLength(0);
        expect(t.store.message(root.id)!.body).toBe("Hello there");
      }, 30_000);
  });
}

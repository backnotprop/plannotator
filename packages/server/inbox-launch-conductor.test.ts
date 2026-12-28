/**
 * An agent in Conductor's cloud through the real launch engine and the Conductor wake, against the fake Conductor
 * (tests/helpers/fake-conductor.ts). The bar: its thread is the thread of an agent here, both ways, and only the icon
 * (the author's host) differs.
 */
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_CONDUCTOR_HOST } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { fakeConductor, FAKE_CONDUCTOR_KEY } from "../../tests/helpers/fake-conductor";
import { FETCHED_FILE_NAME_HEADER, FETCHED_FILE_SHA_HEADER, fetchedNameHeader } from "@plannotator/shared/inbox/saved-file";
import { inboxAgentFetchCommand } from "./inbox-agent-files";
import { FAR_READ_WORDS } from "./inbox-far-read";
import type { LinkedFiles } from "./inbox-linked-files";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { createConductorApi } from "./inbox-conductor-api";
import { createInboxConductorWake } from "./inbox-conductor-wake";
import { createInboxLaunch } from "./inbox-launch";
import { changesNotOnOrigin } from "./inbox-launch-boat-work";
import { fakeProgramPath, removeOnceFree } from "../../tests/helpers/fake-program";
import { windowPress } from "../../tests/helpers/window-press";
import { inboxHandedAwayLine } from "@plannotator/shared/inbox/connection";
import { inboxUploadAttachments, receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; await Bun.sleep(10)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

const CONFIG = '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n';
const REMOTE = "git@github.com:person/project.git";

function place(root: string) {
  const [home, dataDir, folder] = ["home", "data", "project"].map((name) => join(root, name)) as [string, string, string];
  for (const dir of [join(home, ".codex"), dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), CONFIG);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  Bun.spawnSync(["git", "init", "-q", folder]);
  Bun.spawnSync(["git", "-C", folder, "remote", "add", "origin", REMOTE]);
  return { home, dataDir, folder };
}

type Fake = ReturnType<typeof fakeConductor>;

/** One Inbox with Conductor linked to `fake` (a fresh one when absent), its data in `root` (kept when given: a restart). */
async function inbox(options: { fake?: Fake; root?: string; local?: boolean; logs?: string[]; linkedFiles?: LinkedFiles } = {}) {
  const fresh = !options.root;
  const root = options.root ?? realpathSync(mkdtempSync(join(tmpdir(), "launch-conductor-")));
  if (fresh) cleanup.push(() => removeOnceFree(root));
  const { home, dataDir, folder } = fresh ? place(root) : { home: join(root, "home"), dataDir: join(root, "data"), folder: join(root, "project") };
  const fake = options.fake ?? fakeConductor();
  const codex = options.local ? installFakeCodexLaunch(join(root, "fake")) : null;
  if (codex)
    cleanup.push(() => {
      for (const start of codex.starts()) if (codex.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake codex)
    });
  const path = fakeProgramPath(...(codex ? [codex.bin] : []));
  const api = createConductorApi({ key: async () => FAKE_CONDUCTOR_KEY, fetch: fake.fetch, origin: fake.origin, wait: () => Bun.sleep(1) });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path, CODEX_HOME: join(home, ".codex") }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: (line) => void options.logs?.push(line),
    selfCommand: ["plannotator"],
    conductor: { api, linked: () => true, ...(options.linkedFiles ? { linkedFiles: options.linkedFiles } : {}), changes: (here) => changesNotOnOrigin(here, join(dataDir, "folders")), quickMs: 15, slowMs: 150, aloneMs: 60 },
  });
  cleanup.push(() => launch.stop());
  const launchedConductor = () => new Set(store.launchedRoots().filter((m) => m.launch?.agent === INBOX_CONDUCTOR_HOST && !m.launch.deleted_at && m.to?.host === INBOX_CONDUCTOR_HOST).map((m) => m.to!.session));
  const wake = createInboxConductorWake({ store, deliver: (session, text, item) => launch.deliver(INBOX_CONDUCTOR_HOST, session, text, item), launched: launchedConductor, log: () => {} });
  cleanup.push(() => wake.stop());
  const codexWake = codex
    ? createInboxCodexWake({
        store,
        environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: path } }),
        commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: "" }),
        deliver: (session, text, item) => launch.deliver("codex", session, text, item),
        launched: (session) => launch.launched("codex", session),
        extraClis: [],
        log: () => {},
      })
    : null;
  if (codexWake) cleanup.push(() => codexWake.stop());
  const look = () => (launch.sweep(true), void wake.sweep(), void codexWake?.sweep());
  return { root, store, fake, codex, api, launch, wake, project, folder, dataDir, look };
}

type Box = Awaited<ReturnType<typeof inbox>>;

async function start(b: Box, body: string, agent: "conductor" | "codex" = "conductor") {
  const target = b.launch.target({ launch: { agent, project_id: b.project.id } })!;
  const prepared = await b.launch.prepare(target, { name: "Tidy", body, resolveProject: async () => b.project });
  const first = b.store.startPersonThread({ project_id: b.project.id, body, to: prepared.to, idempotency_key: `first-${body}`, thread_name: b.store.listRows().length ? body : "Tidy", launch: { ...prepared.launch, ...(agent === "conductor" ? { model: "codex:gpt-6.2-sol" } : {}) } }).message;
  b.launch.begin(first);
  return first;
}

function threadOf(b: Box, rootId: string) {
  return b.store.threadMessageIds(rootId).map((id) => {
    const m = b.store.message(id)!;
    return { by: m.author.kind, host: m.author.kind === "agent" ? m.author.host : null, name: m.author.kind === "agent" ? m.author.name : null, body: m.body };
  });
}

const route = (b: Box, id: string, action: string) =>
  b.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/${action}`, windowPress("http://127.0.0.1", "srv")), `/api/inbox/launch/${id}/${action}`, "local");

/**
 * One conversation: a first message, a reply, a long turn the person stops, a reply after it, a turn that fails.
 * `answer`: what an agent here does with its Inbox tool when a turn ends (it posts its reply); an agent in Conductor
 * has no such tool, and the host posts its last words. The same words either way.
 */
async function conversation(b: Box, answer: (root: string, text: string) => void, fail: (on: boolean) => void) {
  const seen: unknown[] = [];
  const first = await start(b, "Please look at the README.", b.codex ? "codex" : "conductor");
  const run = () => b.launch.runOf(first.id);
  const line = async () => {
    const r = await run();
    seen.push(r && { state: r.state, ...(r as { turn_error?: boolean }).turn_error ? { turn_error: true } : {} });
  };
  const idle = () => until("idle", async () => (b.look(), (await run()) === null));
  const replied = (text: string) => until(`the reply to "${text}"`, () => (b.look(), threadOf(b, first.id).some((m) => m.body === `Done: ${text}`)));
  let n = 0;
  const reply = (body: string) => {
    b.store.sendReply(first.id, { idempotency_key: `reply-${++n}`, words: body });
    b.launch.sweep(true);
  };

  await idle();
  answer(first.id, "Please look at the README.");
  await replied("Please look at the README.");
  await line();
  reply("And the CHANGELOG.");
  await until("working", async () => (b.look(), (await run())?.state === "working" || threadOf(b, first.id).some((m) => m.body === "Done: And the CHANGELOG.")));
  await idle();
  answer(first.id, "And the CHANGELOG.");
  await replied("And the CHANGELOG.");
  await line();
  reply("SLOW one");
  await until("working", async () => (b.look(), (await run())?.state === "working"));
  // In Conductor, a Stop before the queued message began drops it (Conductor's cancel): wait for its turn itself.
  if (!b.codex) await until("its turn began", () => [...b.fake.sessions.values()].some((s) => s.status === "working"));
  await line();
  await route(b, first.launch!.id, "stop");
  await until("stopped", async () => (await run())?.state === "stopped");
  await line();
  reply("Go on.");
  await until("working again", async () => (b.look(), (await run())?.state !== "stopped"));
  await idle();
  answer(first.id, "Go on.");
  await replied("Go on.");
  await line();
  fail(true);
  reply("Try this.");
  await until("the failure's note", () => (b.look(), threadOf(b, first.id).some((m) => m.body.includes("overloaded"))));
  await until("failed line", async () => (b.look(), (await run())?.state === "failed"));
  await line();
  return { first, seen, thread: threadOf(b, first.id) };
}

test.skipIf(process.platform === "win32")("a whole conversation reads the same in Conductor as here, word for word; only the icon differs", async () => {
  const here = await inbox({ local: true });
  const a = await conversation(
    here,
    (root, text) => {
      // What Codex's own Inbox tool does here when its turn ends: its reply, as the Codex session.
      const session = here.store.message(root)!.to!.session;
      const latest = here.store.threadMessageIds(root).at(-1)!;
      here.store.sendMessage({ project_id: here.project.id, author: { kind: "agent", host: "codex", session, name: "Codex" }, body: `Done: ${text}`, reply_to: latest, idempotency_key: `tool-${text}` });
    },
    (on) => here.codex!.set({ failTurn: on ? "The model is overloaded." : null }),
  );

  const there = await inbox();
  there.fake.setTurn((text) => (text.includes("SLOW") ? { slow: true } : text.includes("Try this") ? { fail: "The model is overloaded.", ms: 20 } : { reply: `Done: ${text}`, ms: 30, tools: [["Read", { file_path: "README.md" }]] }));
  const b = await conversation(
    there,
    () => {},
    () => {},
  );

  const icon = (t: typeof a.thread) => t.map((m) => ({ ...m, host: m.host ? "HOST" : null }));
  expect(icon(b.thread)).toEqual(icon(a.thread));
  expect(b.seen).toEqual(a.seen);
  // The only difference: the agent's messages carry Conductor's host (its icon).
  expect(new Set(b.thread.filter((m) => m.by === "agent").map((m) => m.host))).toEqual(new Set([INBOX_CONDUCTOR_HOST]));
  expect(new Set(a.thread.filter((m) => m.by === "agent").map((m) => m.host))).toEqual(new Set(["codex"]));

  // And the agent in Conductor was sent the person's words, each once, in order (the stopped turn's too).
  const session = there.store.message(b.first.id)!.to!.session;
  expect(there.fake.userTexts(session)).toEqual(["Please look at the README.", "And the CHANGELOG.", "SLOW one", "Go on.", "Try this."]);
}, 60_000);

/** A started agent, its first turn answered. */
async function started(b: Box, body = "Please look at the README.") {
  const first = await start(b, body);
  const run = () => b.launch.runOf(first.id);
  await until("the first reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body === `Done: ${body}`)));
  await until("idle", async () => (b.look(), (await run()) === null));
  const session = b.store.message(first.id)!.to!.session;
  let n = 0;
  const reply = (words: string) => {
    b.store.sendReply(first.id, { idempotency_key: `r-${++n}-${words}`, words });
    b.launch.sweep(true);
  };
  const answered = (text: string) => until(`the reply to "${text}"`, () => (b.look(), threadOf(b, first.id).some((m) => m.body === `Done: ${text}`)), 15_000);
  return { first, run, session, reply, answered, workspace: [...b.fake.workspaces.values()].find((w) => w.sessions.includes(session))! };
}

test("a correction waits for the next Conductor turn and leaves the person's reply alone", async () => {
  const b = await inbox();
  const t = await started(b);
  const agent = { kind: "agent" as const, host: INBOX_CONDUCTOR_HOST, session: t.session, name: "Conductor" };
  const write = (status: string, why?: string) => b.store.setThreadSteps({
    thread_id: t.first.id, agent, steps: [{ step: "Publish", status }], ...(why ? { correction: { by: "Release", why } } : {}),
  });
  write("waiting");
  write("done", "It shipped.");
  b.look();
  expect(b.fake.userTexts(t.session)).toHaveLength(1);
  t.reply("Verify.");
  await until("the notice", () => (b.look(), b.fake.userTexts(t.session).at(-1)?.includes("It shipped.")));
  expect(threadOf(b, t.first.id).filter((m) => m.by === "person").at(-1)?.body).toBe("Verify.");
  expect(write("waiting").changed).toBe(true);
}, 20_000);

test("a message the person types in Conductor shows in the thread as theirs, is never sent back, and the answer follows it", async () => {
  const b = await inbox();
  const t = await started(b);
  b.fake.type(t.session, "Also fix the typo in the title.");
  await t.answered("Also fix the typo in the title.");
  const thread = threadOf(b, t.first.id);
  expect(thread.map((m) => [m.by, m.body])).toEqual([
    ["person", "Please look at the README."],
    ["agent", "Done: Please look at the README."],
    ["person", "Also fix the typo in the title."],
    ["agent", "Done: Also fix the typo in the title."],
  ]);
  // Delivered already (Conductor has it): no wake hands it back.
  const typed = b.store.threadMessageIds(t.first.id).map((id) => b.store.message(id)!).find((m) => m.body === "Also fix the typo in the title.")!;
  expect(typed.delivery?.session).toBe(t.session);
  await Bun.sleep(200);
  b.look();
  await Bun.sleep(100);
  expect(b.fake.userTexts(t.session)).toEqual(["Please look at the README.", "Also fix the typo in the title."]);
  // And the person's next reply from the Inbox goes on as usual.
  t.reply("Thanks.");
  await t.answered("Thanks.");
}, 30_000);

test("an answer lost on the way back: the message goes again under Conductor's own message id and is taken once", async () => {
  const b = await inbox();
  const t = await started(b);
  // Every try of this send loses its answer, after Conductor took it: the wake tries again later, with the same id.
  b.fake.lose("POST", /\/messages$/, 5);
  t.reply("Once only, please.");
  // Conductor had it from the first try: the agent answers while the Inbox still waits to try again.
  await t.answered("Once only, please.");
  const mine = () => b.store.threadMessageIds(t.first.id).map((id) => b.store.message(id)!).find((m) => m.body === "Once only, please.")!;
  // The wake's next try (same id) gets Conductor's answer for that message, and the delivery is recorded.
  await until("delivered", () => (b.look(), !!mine().delivery), 20_000);
  expect(b.fake.userTexts(t.session).filter((x) => x === "Once only, please.")).toHaveLength(1);
  expect(threadOf(b, t.first.id).filter((m) => m.body === "Once only, please.")).toHaveLength(1);
  const ids = b.fake.calls.filter((c) => c.method === "POST" && c.path.endsWith("/messages") && c.body.message === "Once only, please.").map((c) => c.body.messageId);
  expect(ids.length).toBeGreaterThan(5);
  expect(new Set(ids).size).toBe(1);
}, 40_000);

test("the start's answer lost: the workspace it made is found by its name and used, never a second one", async () => {
  const b = await inbox();
  b.fake.lose("POST", /^\/v0\/workspaces$/);
  const t = await started(b);
  expect(b.fake.workspaces.size).toBe(1);
  expect(t.workspace.state).toBe("ready");
  expect(b.fake.calls.filter((c) => c.method === "POST" && c.path === "/v0/workspaces")).toHaveLength(1);
}, 30_000);

test("a start that fails after Conductor made the workspace archives it, and Try again starts a new one", async () => {
  const b = await inbox();
  b.fake.fail("POST", /\/messages$/, 400);
  const first = await start(b, "Please look at the README.");
  const run = () => b.launch.runOf(first.id);
  await until("failed", async () => (await run())?.state === "failed");
  expect([...b.fake.workspaces.values()].map((w) => w.state)).toEqual(["archived"]);
  await route(b, first.launch!.id, "retry");
  await until("the reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body === "Done: Please look at the README.")));
  expect([...b.fake.workspaces.values()].map((w) => w.state)).toEqual(["archived", "ready"]);
}, 30_000);

test("a workspace an Inbox killed mid-start made is archived at the next start; one it did not make is never touched", async () => {
  const b = await inbox();
  // Another workspace of the person's, made in Conductor itself: never the Inbox's to touch.
  const theirs = await (await b.fake.fetch(`${b.fake.origin}/v0/workspaces`, { method: "POST", headers: { authorization: `Bearer ${FAKE_CONDUCTOR_KEY}` }, body: JSON.stringify({ projectId: "prj_1", name: "their-own" }) })).json();
  // The killed start: its name written, the workspace made, the answer never read.
  const dir = join(b.dataDir, "inbox", "launch", "lch_killed");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "conductor.json"), JSON.stringify({ phase: "creating", name: "tidy-killed", at: new Date().toISOString() }));
  await b.fake.fetch(`${b.fake.origin}/v0/workspaces`, { method: "POST", headers: { authorization: `Bearer ${FAKE_CONDUCTOR_KEY}` }, body: JSON.stringify({ projectId: "prj_1", name: "tidy-killed" }) });
  await b.launch.stop();
  const again = await inbox({ fake: b.fake, root: b.root });
  void again;
  await until("archived", () => [...b.fake.workspaces.values()].find((w) => w.name === "tidy-killed")?.state === "archived");
  expect(b.fake.workspaces.get(theirs.workspaceId)!.state).not.toBe("archived");
  expect(JSON.parse(readFileSync(join(dir, "conductor.json"), "utf8")).phase).toBe("failed");
  expect(b.fake.calls.some((c) => c.path.includes(theirs.workspaceId))).toBe(false);
}, 30_000);

test("the Inbox restarted mid-turn: the turn's reply comes once, and the conversation goes on", async () => {
  const b = await inbox();
  const t = await started(b);
  b.fake.setTurn((text) => ({ reply: `Done: ${text}`, ms: text.includes("Long") ? 600 : 30 }));
  t.reply("Long work.");
  await until("its turn began", () => b.fake.sessions.get(t.session)!.status === "working");
  // The Inbox goes down mid-turn (its timers and wake with it) and a new one starts on the same data.
  await b.launch.stop();
  const again = await inbox({ fake: b.fake, root: b.root });
  const look = () => again.look();
  await until("the reply after the restart", () => (look(), threadOf(again, t.first.id).some((m) => m.body === "Done: Long work.")), 15_000);
  await Bun.sleep(300);
  look();
  expect(threadOf(again, t.first.id).filter((m) => m.body === "Done: Long work.")).toHaveLength(1);
  again.store.sendReply(t.first.id, { idempotency_key: "after-restart", words: "And then?" });
  again.launch.sweep(true);
  await until("answered after the restart", () => (look(), threadOf(again, t.first.id).some((m) => m.body === "Done: And then?")), 15_000);
  expect(b.fake.userTexts(t.session)).toEqual(["Please look at the README.", "Long work.", "And then?"]);
}, 40_000);

test("a reply after the workspace slept goes in and is answered, whether Conductor wakes it or holds the message", async () => {
  for (const wakeOnMessage of [true, false]) {
    const fake = fakeConductor({ wakeOnMessage });
    const b = await inbox({ fake });
    const t = await started(b);
    fake.sleep(t.workspace.id);
    await Bun.sleep(100);
    b.look();
    // Asleep is still an idle agent here, and whoever looks it up is told so from the check that runs anyway.
    expect(await t.run()).toBeNull();
    const session = b.store.message(t.first.id)!.launch!.session_ref!;
    await until("known to sleep", () => b.launch.cloudOf(session)?.machine?.state === "asleep");
    expect(b.launch.cloudOf(session)).toEqual({ machine: { state: "asleep", since: t.workspace.lastActivityAt } });
    t.reply("Are you there?");
    if (!wakeOnMessage) {
      // Conductor holds it while the workspace sleeps: sent, its turn not begun, the line says it works on it.
      await until("sent", () => fake.calls.some((c) => c.method === "POST" && c.body.message === "Are you there?"));
      expect((await t.run())?.state).toBe("working");
      fake.wake(t.workspace.id);
    }
    await t.answered("Are you there?");
    expect(fake.workspaces.size).toBe(1);
  }
}, 40_000);

test("Stop cancels in Conductor, its words after the Stop are no reply, and Try again after a failed turn sends it again as a new message", async () => {
  const b = await inbox();
  const t = await started(b);
  b.fake.setTurn((text) => (text.includes("SLOW") ? { slow: true, first: "Looking…" } : text.includes("Break") ? { fail: "The model is overloaded.", ms: 20 } : { reply: `Done: ${text}`, ms: 30 }));
  t.reply("SLOW one");
  await until("its turn began", () => b.fake.sessions.get(t.session)!.status === "working");
  await route(b, t.first.launch!.id, "stop");
  await until("stopped", async () => (await t.run())?.state === "stopped");
  expect(b.fake.calls.some((c) => c.path.endsWith("/cancel"))).toBe(true);
  expect(threadOf(b, t.first.id).some((m) => m.body === "Looking…")).toBe(false);
  t.reply("Break it.");
  await until("failed", async () => (b.look(), (await t.run())?.state === "failed"));
  expect(threadOf(b, t.first.id).at(-1)!.body).toBe("Codex's turn ended with an error: The model is overloaded.");
  b.fake.setTurn((text) => ({ reply: `Done: ${text}`, ms: 30 }));
  await route(b, t.first.launch!.id, "retry");
  await t.answered("Break it.");
  const sent = b.fake.calls.filter((c) => c.method === "POST" && c.body.message === "Break it.").map((c) => c.body.messageId);
  expect(new Set(sent).size).toBe(2);
}, 30_000);

test("stopped before the Inbox restarted: the person's next reply starts it again and reaches it once", async () => {
  const b = await inbox();
  const t = await started(b);
  await route(b, t.first.launch!.id, "stop");
  await until("stopped", async () => (await t.run())?.state === "stopped");
  b.wake.stop();
  await b.launch.stop();
  const again = await inbox({ fake: b.fake, root: b.root });
  again.store.sendReply(t.first.id, { idempotency_key: "after-stop", words: "Go on." });
  await until("the reply", () => (again.look(), threadOf(again, t.first.id).some((m) => m.body === "Done: Go on.")), 15_000);
  expect(b.fake.userTexts(t.session)).toEqual(["Please look at the README.", "Go on."]);
}, 40_000);

test("Conductor's transcript may give the Inbox's messages ids of its own: still never the person's second message", async () => {
  const b = await inbox({ fake: fakeConductor({ ownIds: false }) });
  const t = await started(b);
  t.reply("One more thing.");
  await t.answered("One more thing.");
  expect(threadOf(b, t.first.id).map((m) => m.body)).toEqual(["Please look at the README.", "Done: Please look at the README.", "One more thing.", "Done: One more thing."]);
}, 30_000);

const sh = (cwd: string, script: string) => {
  const run = Bun.spawnSync(["bash", "-c", script], { cwd, env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Dana", GIT_AUTHOR_EMAIL: "dana@example.invalid", GIT_COMMITTER_NAME: "Dana", GIT_COMMITTER_EMAIL: "dana@example.invalid" } });
  if (run.exitCode !== 0) throw new Error(`${script}\n${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};

test("what is only on this computer goes along: commits not pushed and uncommitted files as one patch, no secrets; the pushed branch is the one it starts on", async () => {
  const b = await inbox();
  sh(b.folder, "git checkout -q -b feat && echo one > a.txt && git add -A && git commit -qm pushed && git update-ref refs/remotes/origin/feat HEAD && echo two > a.txt && git commit -qam 'not pushed' && echo three > b.txt && echo KEY=1 > .env && head -c 2000 /dev/urandom > pic.bin");
  const first = await start(b, "Go on with my work.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body === "Done: Go on with my work.")));
  expect(b.fake.calls.find((c) => c.method === "POST" && c.path === "/v0/workspaces")!.body.branch).toBe("feat");
  const [file] = [...b.fake.files.values()];
  expect(file).toMatchObject({ name: "plannotator-changes.patch", sent: true });
  const session = b.store.message(first.id)!.launch!.session_ref!;
  const words = b.fake.firstMessage(session);
  expect(words).toStartWith("Go on with my work.\n\n---\n\n");
  expect(words).toContain("3 files");
  expect(words).toMatch(/\.context\/attachments\/\w+\/plannotator-changes\.patch/);

  // On GitHub's copy it makes the folder here, but for the .env.
  const copy = join(b.root, "copy");
  sh(b.root, `git clone -q project copy && cd copy && git checkout -q ${sh(b.folder, "git rev-parse refs/remotes/origin/feat")}`);
  writeFileSync(join(b.root, "changes.patch"), file!.bytes!);
  sh(copy, "git apply --3way ../changes.patch");
  for (const name of ["a.txt", "b.txt", "pic.bin"]) expect(readFileSync(join(copy, name)).equals(readFileSync(join(b.folder, name)))).toBe(true);
  expect(existsSync(join(copy, ".env"))).toBe(false);
  expect(Buffer.from(file!.bytes!).toString("latin1")).not.toContain("KEY=1");
  // Nothing of it shows in the person's thread or repository.
  expect(threadOf(b, first.id).map((m) => m.body)).toEqual(["Go on with my work.", expect.stringContaining("`.env`"), "Done: Go on with my work."]);
  expect(sh(b.folder, "git status --porcelain")).toBe("?? .env\n?? b.txt\n?? pic.bin");
});

test("nothing here that GitHub lacks: no file goes; changes Conductor does not take: the thread says so, and it starts all the same", async () => {
  const b = await inbox();
  sh(b.folder, "echo one > a.txt && git add -A && git commit -qm pushed && git update-ref refs/remotes/origin/main HEAD");
  const clean = await start(b, "Nothing new.");
  await until("its reply", () => (b.look(), threadOf(b, clean.id).some((m) => m.body === "Done: Nothing new.")));
  expect(b.fake.files.size).toBe(0);

  writeFileSync(join(b.folder, "a.txt"), "two\n");
  b.fake.fail("POST", /\/attachments$/, 400);
  const refused = await start(b, "With my change.");
  await until("its reply", () => (b.look(), threadOf(b, refused.id).some((m) => m.body === "Done: With my change.")));
  expect(threadOf(b, refused.id).filter((m) => m.body.includes("could not be sent to Conductor (1 file)"))).toHaveLength(1);
  expect(b.fake.firstMessage(b.store.message(refused.id)!.launch!.session_ref!)).not.toContain("plannotator-changes");
});

test("a question it asks is a card in the thread, the person's pick reaches it, and so does a file they send", async () => {
  const b = await inbox();
  b.fake.setTurn((text) => (text.startsWith("Ask") ? { reply: "Two ways.\n\n:::question\nWhich colour?\n\n- [ ] Red\n- [ ] Blue\n:::", ms: 20 } : { reply: `Done: ${text}`, ms: 20 }));
  const first = await start(b, "Ask me.");
  const session = () => b.store.message(first.id)!.launch!.session_ref!;
  const card = await until("the card", () => (b.look(), b.store.threadMessageIds(first.id).find((id) => b.store.questionsOf(id).length > 0)));
  const q = b.store.questionsOf(card)[0]!;
  expect(q.choices.map((c) => c.label)).toEqual(["Red", "Blue"]);
  const saved = b.store.savePicks(card, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Blue"] } }], { unsentOnly: true, confirmFull: false });
  const upload = await receiveInboxUpload(b.store.dir, "screen.png", new Blob(["made-up picture"]).stream(), { at: new Date().toISOString() });
  b.store.sendReply(card, { idempotency_key: "pick", words: "Like this one.", questions: [{ key: q.key, revision: saved[0]!.revision }], attachments: await inboxUploadAttachments(b.store.dir, [upload.upload_id], new Date().toISOString()) });
  const got = await until("the pick reaches it", () => (b.look(), b.fake.userTexts(session()).find((t) => t.includes("Blue"))));
  expect(got).toContain("Like this one.");
  expect([...b.fake.files.values()].map((f) => [f.name, f.sent, Buffer.from(f.bytes!).toString()])).toEqual([["screen.png", true, "made-up picture"]]);
});

test("its thread handed to another agent: it is told to stop, once, with neither the words nor the file for that one", async () => {
  const b = await inbox();
  const { first, session } = await started(b);
  const up = await receiveInboxUpload(b.store.dir, "colours.md", new Blob(["made-up"]).stream(), { at: new Date().toISOString() });
  b.store.sendReply(first.id, {
    idempotency_key: "handed",
    words: "Take this over.",
    attachments: await inboxUploadAttachments(b.store.dir, [up.upload_id], new Date().toISOString()),
    handoff: { to: { host: "codex", session: "ses-taker" }, label: "Codex", from: { host: INBOX_CONDUCTOR_HOST, session, wakes: true, label: "Conductor (project)" } },
  });
  b.store.settleHandoffs(0);
  await until("the notice", () => (b.look(), b.fake.userTexts(session).length > 1));
  await Bun.sleep(500);
  b.look();
  await Bun.sleep(200);
  expect(b.fake.userTexts(session)).toEqual(["Please look at the README.", inboxHandedAwayLine("Codex")]);
  expect([...b.fake.files.values()].map((f) => f.name)).toEqual([]);
});

test("its thread deleted: the workspace the Inbox made for it is archived, also at the next start, and no other one", async () => {
  const b = await inbox();
  const [gone, kept] = [await start(b, "This one goes."), await start(b, "This one stays.")];
  for (const m of [gone, kept]) await until("its reply", () => (b.look(), threadOf(b, m.id).some((x) => x.body.startsWith("Done:"))));
  const workspaceOf = (m: typeof gone) => [...b.fake.workspaces.values()].find((w) => w.sessions.includes(b.store.message(m.id)!.launch!.session_ref!))!;
  const [a, c] = [workspaceOf(gone), workspaceOf(kept)];
  b.fake.fail("POST", /\/archive$/, 400);
  b.store.deleteThread(gone.id);
  await b.launch.threadsGone();
  await until("the refused try", () => b.fake.calls.some((c) => c.path.endsWith("/archive")));
  expect(a.state).not.toBe("archived");
  await b.launch.threadsGone();
  await until("archived", () => a.state === "archived");
  expect(c.state).not.toBe("archived");
});

const states = (b: Box) => [...b.fake.workspaces.values()].map((w) => w.state);
const bodies = (b: Box, id: string) => threadOf(b, id).map((m) => `${m.by}: ${m.body}`);

test("two turns passed while the Inbox was off: each reply is in the thread, after the words it answers", async () => {
  const b = await inbox();
  const first = await start(b, "Start.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body === "Done: Start.")));
  const session = b.store.message(first.id)!.launch!.session_ref!;
  await Bun.sleep(100);
  await b.launch.stop();
  b.fake.type(session, "One from my phone.");
  await until("the first turn there", () => b.fake.sessions.get(session)!.messages.some((m) => JSON.stringify(m.content).includes("Done: One from my phone.")));
  b.fake.type(session, "Two from my phone.");
  await until("the second turn there", () => b.fake.sessions.get(session)!.messages.some((m) => JSON.stringify(m.content).includes("Done: Two from my phone.")));
  const again = await inbox({ fake: b.fake, root: b.root });
  await until("the second reply here", () => (again.look(), threadOf(again, first.id).some((m) => m.body === "Done: Two from my phone.")));
  await Bun.sleep(600);
  expect(bodies(again, first.id)).toEqual(["person: Start.", "agent: Done: Start.", "person: One from my phone.", "agent: Done: One from my phone.", "person: Two from my phone.", "agent: Done: Two from my phone."]);
}, 30_000);

test("an answer in the person's own words, a note on a pick and a free-text answer reach the agent", async () => {
  const b = await inbox();
  b.fake.setTurn((text) => (text.startsWith("Ask") ? { reply: "Some questions.\n\n:::question\nWhich colour?\n\n- [ ] Red\n- [ ] Blue\n:::\n\n:::question\nWhich size?\n\n- [ ] Small\n- [ ] Large\n:::\n\n:::question-text\nWhat should it be called?\n:::", ms: 20 } : { reply: "ok", ms: 20 }));
  const first = await start(b, "Ask me.");
  const session = () => b.store.message(first.id)!.launch!.session_ref!;
  const card = await until("the card", () => (b.look(), b.store.threadMessageIds(first.id).find((id) => b.store.questionsOf(id).length > 0)));
  const [c, s, n] = b.store.questionsOf(card) as any[];
  const saved = b.store.savePicks(card, [
    { key: c.key, revision: c.revision, answer: { v: 1, key: c.key, kind: "single", prompt: c.prompt, selected: [], other: "Dark green" } },
    { key: s.key, revision: s.revision, answer: { v: 1, key: s.key, kind: "single", prompt: s.prompt, selected: ["Large"], note: "but only on desktop" } },
    ...(n ? [{ key: n.key, revision: n.revision, answer: { v: 1, key: n.key, kind: "text", prompt: n.prompt, selected: [], text: "Harbour" } }] : []),
  ] as any, { unsentOnly: true, confirmFull: false });
  b.store.sendReply(card, { idempotency_key: "own", questions: saved.filter((q: any) => q.answer).map((q: any) => ({ key: q.key, revision: q.revision })) });
  await until("a second message there", () => (b.look(), b.fake.userTexts(session()).length > 1));
  const got = b.fake.userTexts(session())[1]!;
  for (const words of ["Dark green", "but only on desktop", "Harbour"]) expect(got).toContain(words);
}, 30_000);

test("a start's answer lost and no lookup either: after Try again the first workspace is not left running", async () => {
  const b = await inbox();
  b.fake.lose("POST", /^\/v0\/workspaces$/);
  b.fake.fail("GET", /^\/v0\/workspaces$/, 400);
  const first = await start(b, "Please look at the README.");
  await until("failed", async () => (await b.launch.runOf(first.id))?.state === "failed");
  await route(b, first.launch!.id, "retry");
  await until("the reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body.startsWith("Done:"))));
  await b.launch.stop();
  const again = await inbox({ fake: b.fake, root: b.root });
  again.look();
  await Bun.sleep(1_500);
  expect(states(b).filter((x) => x !== "archived")).toHaveLength(1);
}, 30_000);

test("its agent deleted while Conductor can't archive: the workspace is archived later, also by the next Inbox", async () => {
  const b = await inbox();
  const first = await start(b, "Please look at the README.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body.startsWith("Done:"))));
  b.fake.fail("POST", /\/archive$/, 400);
  expect((await route(b, first.launch!.id, "delete"))!.status).toBe(200);
  await b.launch.threadsGone();
  await b.launch.stop();
  const again = await inbox({ fake: b.fake, root: b.root });
  await again.launch.threadsGone();
  await Bun.sleep(800);
  expect(states(b)).toEqual(["archived"]);
}, 30_000);

test("its thread deleted while its workspace is being made: nothing is left running, and nothing was sent to it", async () => {
  const real = fakeConductor();
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  const fake = { ...real, fetch: async (url: string, init: RequestInit = {}) => (init.method === "POST" && url.endsWith("/v0/workspaces") && (await held), real.fetch(url, init)) } as Fake;
  const b = await inbox({ fake });
  const first = await start(b, "Deleted early.");
  await Bun.sleep(300);
  b.store.deleteThread(first.id);
  await b.launch.threadsGone();
  go();
  await Bun.sleep(1_500);
  expect(states(b)).toEqual(["archived"]);
  expect([...real.sessions.keys()].flatMap((s) => real.userTexts(s))).toEqual([]);
}, 30_000);

test("its thread deleted while another account is linked: the workspace is remembered, and archived once its own is back", async () => {
  const real = fakeConductor();
  let other = false;
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const fake = {
    ...real,
    // The other account knows none of this one's workspaces.
    fetch: async (url: string, init: RequestInit = {}) => {
      if (!other) return real.fetch(url, init);
      const { pathname } = new URL(url);
      return pathname === "/me" ? json({ userId: "usr_other" }) : pathname === "/v0/workspaces" ? json({ data: [], offset: 0, hasMore: false }) : json({ code: "not_found", userMessage: "Not found." }, 404);
    },
  } as Fake;
  const b = await inbox({ fake });
  const first = await start(b, "Please look at the README.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body.startsWith("Done:"))));
  other = true;
  b.store.deleteThread(first.id);
  await b.launch.threadsGone();
  await Bun.sleep(300);
  await b.launch.threadsGone();
  await Bun.sleep(300);
  expect(states(b)).not.toEqual(["archived"]);
  other = false;
  await b.launch.threadsGone();
  await until("archived", () => states(b).join() === "archived");
}, 30_000);

test("secrets in the folder's changes stay here, staged ones too, and the thread names them", async () => {
  const b = await inbox();
  sh(b.folder, "echo one > a.txt && git add -A && git commit -qm pushed && git update-ref refs/remotes/origin/main HEAD && echo two > a.txt && echo 'export K=made-up-1' > .envrc && echo 'K=made-up-2' > .dev.vars && echo 'K=made-up-3' > .env && echo 'k = \"made-up-4\"' > terraform.tfvars && git add -f .env");
  const first = await start(b, "Go on.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body.startsWith("Done:"))));
  const patch = Buffer.from([...b.fake.files.values()][0]!.bytes!).toString();
  expect(patch).not.toContain("made-up-");
  expect(patch).toContain("two");
  const note = threadOf(b, first.id).find((m) => m.body.includes("stayed on this computer"))!.body;
  for (const name of [".env", ".envrc", ".dev.vars", "terraform.tfvars"]) expect(note).toContain(`\`${name}\``);
}, 30_000);

test("local changes that can't be worked out: the thread says they did not go along", async () => {
  const b = await inbox();
  // A folder whose `origin` was never fetched here: commits and edits, and nothing known of what GitHub has.
  sh(b.folder, "echo one > a.txt && git add -A && git commit -qm mine && echo two > a.txt");
  const first = await start(b, "Go on with my work.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body.startsWith("Done:"))));
  await Bun.sleep(300);
  expect(b.fake.files.size).toBe(0);
  expect(threadOf(b, first.id).map((m) => m.body)).toContainEqual(expect.stringContaining("did not go along"));
}, 30_000);

test("a file Conductor refuses holds back nothing: the words go, and the thread and the agent are told", async () => {
  const b = await inbox();
  const first = await start(b, "Start.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body === "Done: Start.")));
  const session = b.store.message(first.id)!.launch!.session_ref!;
  b.fake.fail("POST", /\/attachments$/, 400, 1_000);
  const up = await receiveInboxUpload(b.store.dir, "clip.xyz", new Blob(["made-up"]).stream(), { at: new Date().toISOString() });
  b.store.sendReply(first.id, { idempotency_key: "r1", words: "See this file.", attachments: await inboxUploadAttachments(b.store.dir, [up.upload_id], new Date().toISOString()) });
  b.look();
  await Bun.sleep(500);
  b.store.sendReply(first.id, { idempotency_key: "r2", words: "And stop the deploy." });
  await until("both are in", () => (b.look(), b.fake.userTexts(session).some((x) => x.includes("And stop the deploy."))));
  expect(b.fake.userTexts(session)[1]).toContain("clip.xyz, which could not be passed on");
  expect(threadOf(b, first.id).map((m) => m.body)).toContainEqual(expect.stringContaining("clip.xyz could not be passed on"));
}, 40_000);

const [WAKE, QUOTED] = ["msg_01KM8000000000000000000001", "msg_01KM8000000000000000000002"];
const FILE = "att_01KM8000000000000000000003";
/** A Conductor agent beside a linked computer ("studio") that handed on WAKE with notes.md under its words. */
async function besideLinked(handedBy = ["studio"]) {
  const state = { away: false, asked: [] as string[] };
  const linkedFiles: LinkedFiles = {
    fetch: async ({ message_id }) => {
      state.asked.push(message_id);
      if (state.away) throw new Error("away");
      return new Response("# Colours\n", { headers: { [FETCHED_FILE_NAME_HEADER]: fetchedNameHeader("notes.md"), [FETCHED_FILE_SHA_HEADER]: createHash("sha256").update("# Colours\n").digest("hex") } });
    },
    isLinked: (computer) => computer === "studio",
    handedBy: (id) => (id === WAKE ? handedBy : []),
  };
  const b = await inbox({ linkedFiles });
  const first = await start(b, "Start.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body === "Done: Start.")));
  const session = b.store.message(first.id)!.launch!.session_ref!;
  const words = `Use these.\n\n${FAR_READ_WORDS.on("Studio")}${FAR_READ_WORDS.files("Studio")}\nAttached: notes.md (${inboxAgentFetchCommand(WAKE, FILE)})`;
  const deliver = (text = words) => b.launch.deliver(INBOX_CONDUCTOR_HOST, session, text, WAKE);
  const got = () => until("its words", () => b.fake.userTexts(session)[1]);
  return { b, first, session, state, words, deliver, got };
}

test("a linked computer's wake brings its file as an attachment, with no command; one of another message that its words quote is not fetched", async () => {
  const t = await besideLinked();
  const quoted = `Compare ${inboxAgentFetchCommand(QUOTED, FILE)}`;
  expect(await t.deliver(`${quoted}\n\n${t.words}`)).toBe("delivered");
  expect(await t.got()).toBe(`${quoted}\n\nUse these.`);
  expect([...t.b.fake.files.values()].map((f) => [f.name, f.sent, new TextDecoder().decode(f.bytes!)])).toEqual([["notes.md", true, "# Colours\n"]]);
  expect(t.state.asked).toEqual([WAKE]);
}, 30_000);

test("a linked computer that is away: the words go and say that the file did not come; sent again after a lost answer they are the same, though it is back", async () => {
  const t = await besideLinked();
  t.state.away = true;
  t.b.fake.lose("POST", /\/messages$/, 5);
  expect(await t.deliver()).toHaveProperty("failed");
  t.state.away = false;
  expect(await t.deliver()).toBe("delivered");
  expect(await t.got()).toBe("Use these.\n\n(They also sent notes.md, which could not be passed on to you. Say so if you need it.)");
  await Bun.sleep(200);
  expect(t.b.fake.userTexts(t.session)).toHaveLength(2);
  expect(threadOf(t.b, t.first.id).map((m) => m.body)).toContainEqual(expect.stringContaining("notes.md could not be passed on"));
}, 30_000);

test.each([["an unknown thread", [], WAKE], ["a computer that is not linked", ["elsewhere"], WAKE], ["a linked wake that list another message's file", ["studio"], QUOTED]])("words of %s fetch nothing from a linked computer", async (_of, handedBy, message) => {
  const t = await besideLinked(handedBy);
  const words = t.words.replace(WAKE, message);
  expect(await t.deliver(words)).toBe("delivered");
  expect(await t.got()).toBe(words);
  expect(t.state.asked).toEqual([]);
}, 30_000);

test("a file the upload itself refuses holds back nothing either", async () => {
  const real = fakeConductor();
  const fake = { ...real, fetch: async (url: string, init: RequestInit = {}) => (url.startsWith("https://uploads.") ? new Response(null, { status: 413 }) : real.fetch(url, init)) } as Fake;
  const b = await inbox({ fake });
  const first = await start(b, "Start.");
  await until("its reply", () => (b.look(), threadOf(b, first.id).some((m) => m.body === "Done: Start.")));
  const session = b.store.message(first.id)!.launch!.session_ref!;
  const at = new Date().toISOString();
  const up = await receiveInboxUpload(b.store.dir, "clip.mov", new Blob(["made-up"]).stream(), { at });
  b.store.sendReply(first.id, { idempotency_key: "r1", words: "See this file.", attachments: await inboxUploadAttachments(b.store.dir, [up.upload_id], at) });
  await until("its words are in", () => (b.look(), real.userTexts(session).some((x) => x.includes("See this file.") && x.includes("clip.mov, which could not be passed on"))));
}, 30_000);

test("Conductor out of reach: a Delete answers at once, deleted threads don't hold up anything else, and the workspaces are archived once it is back", async () => {
  const real = fakeConductor();
  let off = false;
  const waiting: (() => void)[] = [];
  const fake = { ...real, fetch: async (url: string, init: RequestInit = {}) => (off && (await new Promise<void>((go) => waiting.push(go))), real.fetch(url, init)) } as Fake;
  const b = await inbox({ fake });
  const [one, two] = [await start(b, "One."), await start(b, "Two.")];
  for (const m of [one, two]) await until("its reply", () => (b.look(), threadOf(b, m.id).some((x) => x.body.startsWith("Done:"))));
  off = true;
  const from = performance.now();
  expect((await route(b, one.launch!.id, "delete"))!.status).toBe(200);
  b.store.deleteThread(two.id);
  await b.launch.threadsGone();
  expect(performance.now() - from).toBeLessThan(5_000);
  off = false;
  for (const go of waiting.splice(0)) go();
  await until("both are archived", () => states(b).join() === "archived,archived");
}, 30_000);

test("New message open in several windows asks Conductor for its models once, also while it can't be reached; another account linked: asked anew", async () => {
  const real = fakeConductor();
  let off = false;
  let asked = 0;
  const fake = { ...real, fetch: async (url: string, init: RequestInit = {}) => {
    if (url.includes("favorite-models")) asked += 1;
    if (off) throw new TypeError("no route");
    return real.fetch(url, init);
  } } as Fake;
  const b = await inbox({ fake });
  const models = async () => (await b.launch.composeBlock())!.agents.find((a) => a.agent === INBOX_CONDUCTOR_HOST)?.choices?.models;
  for (const read of await Promise.all([models(), models(), models()])) expect(read).toContain("codex:gpt-6.2-sol");
  await models();
  expect(asked).toBe(1);

  off = true;
  asked = 0;
  await b.launch.threadsGone(); // as when an account is linked
  for (let i = 0; i < 4; i++) expect((await Promise.all([models(), models()])).flat().filter(Boolean)).toEqual([]);
  expect(asked).toBe(5); // the tries of one read (inbox-conductor-api.ts)

  off = false;
  await b.launch.threadsGone();
  expect(await models()).toContain("codex:gpt-6.2-sol");
}, 30_000);

test("replies waiting for the turn to end still go after a restart when the person typed in Conductor meanwhile", async () => {
  const b = await inbox();
  const t = await started(b);
  b.fake.setTurn((text) => (text.includes("SLOW") ? { reply: "Done: SLOW", ms: 2_000 } : { reply: `Done: ${text}`, ms: 30 }));
  t.reply("SLOW");
  await until("the turn runs", () => (b.look(), [...b.fake.sessions.values()].some((s) => s.status === "working")));
  // To the agent's own message: a plain reply, which the thread's read mark can settle.
  const answered = b.store.threadMessageIds(t.first.id).findLast((id) => b.store.message(id)!.author.kind === "agent")!;
  for (const words of ["FIRST", "NEXT"]) b.store.sendReply(answered, { idempotency_key: words, words });
  b.look();
  b.fake.type(t.session, "typed there");
  await until("typed shows", () => (b.look(), threadOf(b, t.first.id).some((m) => m.body === "typed there")));
  b.wake.stop();
  b.launch.stop();
  const sent = b.fake.userTexts(t.session).filter((text) => /FIRST|NEXT/.test(text));
  const again = await inbox({ root: b.root, fake: b.fake });
  await until("both went", () => (again.look(), ["FIRST", "NEXT"].every((word) => b.fake.userTexts(t.session).some((text) => text.includes(word)))));
  expect(sent.length).toBeLessThan(2);
  await Bun.sleep(200);
  expect(b.fake.userTexts(t.session).filter((text) => text.includes("FIRST"))).toHaveLength(1);
  expect(b.fake.userTexts(t.session).filter((text) => text.includes("NEXT"))).toHaveLength(1);
}, 30_000);

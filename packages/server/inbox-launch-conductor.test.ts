/**
 * An agent in Conductor's cloud through the real launch engine and the Conductor wake, against the fake Conductor
 * (tests/helpers/fake-conductor.ts). The bar: its thread is the thread of an agent here, both ways, and only the icon
 * (the author's host) differs.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_CONDUCTOR_HOST } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { fakeConductor, FAKE_CONDUCTOR_KEY } from "../../tests/helpers/fake-conductor";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { createConductorApi } from "./inbox-conductor-api";
import { createInboxConductorWake } from "./inbox-conductor-wake";
import { createInboxLaunch } from "./inbox-launch";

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
async function inbox(options: { fake?: Fake; root?: string; local?: boolean; logs?: string[] } = {}) {
  const fresh = !options.root;
  const root = options.root ?? realpathSync(mkdtempSync(join(tmpdir(), "launch-conductor-")));
  if (fresh) cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const { home, dataDir, folder } = fresh ? place(root) : { home: join(root, "home"), dataDir: join(root, "data"), folder: join(root, "project") };
  const fake = options.fake ?? fakeConductor();
  const codex = options.local ? installFakeCodexLaunch(join(root, "fake")) : null;
  if (codex)
    cleanup.push(() => {
      for (const start of codex.starts()) if (codex.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake codex)
    });
  const path = codex ? `${codex.bin}:/usr/bin:/bin` : "/usr/bin:/bin";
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
    conductor: { api, linked: () => true, quickMs: 15, slowMs: 150, aloneMs: 60 },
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
  return { root, store, fake, codex, api, launch, project, folder, dataDir, look };
}

type Box = Awaited<ReturnType<typeof inbox>>;

async function start(b: Box, body: string, agent: "conductor" | "codex" = "conductor") {
  const target = b.launch.target({ launch: { agent, project_id: b.project.id } })!;
  const prepared = await b.launch.prepare(target, { name: "Tidy", body, resolveProject: async () => b.project });
  const first = b.store.startPersonThread({ project_id: b.project.id, body, to: prepared.to, idempotency_key: `first-${body}`, thread_name: "Tidy", launch: { ...prepared.launch, ...(agent === "conductor" ? { model: "codex:gpt-6.2-sol" } : {}) } }).message;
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
  b.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/${action}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${id}/${action}`, "local");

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

test("a whole conversation reads the same in Conductor as here, word for word; only the icon differs", async () => {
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
    // Asleep is still an idle agent here.
    expect(await t.run()).toBeNull();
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

test("Conductor's transcript may give the Inbox's messages ids of its own: still never the person's second message", async () => {
  const b = await inbox({ fake: fakeConductor({ ownIds: false }) });
  const t = await started(b);
  t.reply("One more thing.");
  await t.answered("One more thing.");
  expect(threadOf(b, t.first.id).map((m) => m.body)).toEqual(["Please look at the README.", "Done: Please look at the README.", "One more thing.", "Done: One more thing."]);
}, 30_000);

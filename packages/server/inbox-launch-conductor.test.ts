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

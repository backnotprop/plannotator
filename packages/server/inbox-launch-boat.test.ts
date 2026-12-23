/**
 * Codex on boat through the real launch engine and Codex wake, against the fake `codex` running on the fake boat
 * (tests/helpers). What it guards is the bar: the thread of an agent on boat is the thread of one here.
 */
import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { fakeBoat, FAKE_BOAT_KEY, loseInput } from "../../tests/helpers/fake-boat";
import { claudeConversation, claudeConversationsCompared, claudeWorld } from "../../tests/helpers/fake-claude-stream";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { boatFleet } from "./inbox-boat-fleet";
import { boatStreams } from "./inbox-boat-streams";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { createInboxLaunch } from "./inbox-launch";
import { createLaunchBoat, type LaunchBoatTools, type LaunchBoatWork } from "./inbox-launch-boat";
import { windowPress } from "../../tests/helpers/window-press";

// Real git and real processes, many of them, on a busy runner.
setDefaultTimeout(30_000);

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; await Bun.sleep(20)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

const CONFIG = '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n';

async function setup(onBoat: boolean, parts: { work?: LaunchBoatWork; tools?: LaunchBoatTools } = {}, words = "Please APPROVE this.") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "launch-boat-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataDir, folder] = ["home", "data", "project"].map((name) => join(root, name)) as [string, string, string];
  for (const dir of [join(home, ".codex"), dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), CONFIG);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const fake = installFakeCodexLaunch(join(root, "fake"));
  const path = `${fake.bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    fake.endAll();
  });
  const boat = await fakeBoat({ path });
  const wait = () => Bun.sleep(5);
  cleanup.push(boat.stop);
  /** An Inbox on this data folder; `close` stops it as quitting does. */
  const inbox = () => {
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait });
  const store = InboxStore.open(dataDir);
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path, CODEX_HOME: join(home, ".codex"), PERSONS_SECRET: "stays-here" }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["plannotator"],
    boat: (launchDir) => createLaunchBoat({ calls: { key: FAKE_BOAT_KEY, fetch: boat.fetch, streams, wait }, fleet, launchDir, ...parts, home: (id) => boat.machines.get(id)!.home }),
  });
  const wake = createInboxCodexWake({
    store,
    environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: path } }),
    commandOf: (item, session) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: store.withStepNotice(item, session, item.body), url: "" }),
    deliver: (session, text, item) => launch.deliver("codex", session, text, item),
    launched: (session) => launch.launched("codex", session),
    extraClis: [],
    log: () => {},
  });
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    wake.stop();
    launch.stop();
    fleet.close();
    streams.close();
  };
  cleanup.push(close);
  return { store, launch, wake, close };
  };
  let now = inbox();
  const project = now.store.ensureProject({ name: "project", root: folder });
  const { store, launch } = now;
  const look = () => (now.launch.sweep(true), void now.wake.sweep());

  const target = launch.target({ launch: { agent: "codex", project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Tidy", body: words, resolveProject: async () => project });
  const first = store.startPersonThread({ project_id: project.id, body: words, to: prepared.to, idempotency_key: "first", thread_name: "Tidy", launch: { ...prepared.launch, ...(onBoat ? { boat: true as const } : {}) } }).message;
  expect(launch.agents()[0]?.boat).toEqual(onBoat ? { machine: null } : undefined);
  launch.begin(first);
  const run = () => now.launch.runOf(first.id);
  const said = (text: string) => until(`the turn "${text}"`, () => (look(), fake.turnTexts().some((t) => t.includes(text))));
  const idle = () => until("idle", async () => (look(), (await run()) === null));
  let replies = 0;
  const reply = async (body: string) => {
    now.store.sendReply(first.id, { idempotency_key: `reply-${++replies}`, words: body });
    now.launch.sweep(true);
    await said(body);
  };
  const thread = () =>
    now.store.threadMessageIds(first.id).map((id) => {
      const { store } = now;
      const m = store.message(id)!;
      return { by: m.author.kind, host: m.author.kind === "agent" ? m.author.host : null, body: m.body, questions: store.questionsOf(id).map((q) => ({ prompt: q.prompt, choices: q.choices.map((c) => c.label), state: q.state })) };
    });
  return {
    store, fake, boat, launch, first, folder, dataDir, run, said, idle, reply, thread, look,
    wakeOnly: () => void now.wake.sweep(),
    quit: () => now.close(),
    startAgain: () => void (now = inbox()),
    /** The store of the Inbox that runs now. */
    current: () => now.store,
  };
}

/** A conversation with what an ordinary one has: an approval, a working turn, Stop, a reply after it, a failed turn. */
async function conversation(t: Awaited<ReturnType<typeof setup>>) {
  const seen: unknown[] = [];
  const line = async () => {
    const run = await t.run();
    seen.push(run && { ...run, since: undefined, started_at: undefined, last_output_at: undefined, id: undefined });
  };
  const card = await until("the approval card", () => (t.look(), t.store.threadMessageIds(t.first.id).find((id) => t.store.questionsOf(id).length > 0)));
  const q = t.store.questionsOf(card)[0]!;
  const saved = t.store.savePicks(card, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] } }], { unsentOnly: true, confirmFull: false });
  t.store.sendReply(card, { idempotency_key: "approve", questions: [{ key: q.key, revision: saved[0]!.revision }] });
  await t.idle();
  await line();
  await t.reply("SLOW one");
  await until("working", async () => (await t.run())?.state === "working");
  await line();
  await t.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${t.first.launch!.id}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${t.first.launch!.id}/stop`, "local");
  await until("stopped", async () => (await t.run())?.state === "stopped");
  await line();
  t.fake.set({ failTurn: "The model is overloaded." });
  await t.reply("Go on.");
  await until("the failure's note", () => (t.look(), t.thread().some((m) => m.body.includes("overloaded"))));
  return { seen, thread: t.thread() };
}

test("a correction reaches Codex on boat with the next reply, once", async () => {
  const t = await setup(true, {}, "Read the notes.");
  await t.said("Read the notes.");
  await t.idle();
  const session = t.store.message(t.first.id)!.to!.session;
  const agent = { kind: "agent" as const, host: "codex", session, name: "Codex" };
  const input = { thread_id: t.first.id, agent };
  t.store.setThreadSteps({ ...input, steps: [{ step: "Release", status: "waiting" }] });
  t.store.setThreadSteps({ ...input, steps: [{ step: "Release", status: "done" }], correction: { by: "Desk", why: "Published today." } });
  expect(t.fake.turnTexts()).toHaveLength(1);
  await t.reply("Check.");
  expect(t.fake.turnTexts().at(-1)).toContain("Published today.");
  await t.idle();
  await t.reply("Check again.");
  expect(t.fake.turnTexts().at(-1)).not.toContain("Published today.");
}, 20_000);

test("a whole conversation reads the same on boat as here", async () => {
  const here = await setup(false);
  const there = await setup(true);
  const [a, b] = [await conversation(here), await conversation(there)];
  // The one difference: no command for a terminal here, which could not reach that Codex.
  const terminal = (run: unknown) => (run as { attach_command?: string } | null)?.attach_command;
  expect(a.seen.some(terminal)).toBe(true);
  expect(b.seen.some(terminal)).toBe(false);
  for (const run of [...a.seen, ...b.seen]) if (run) delete (run as { attach_command?: string }).attach_command;
  const plain = (value: unknown, t: typeof here) => JSON.stringify(value, null, 1).replaceAll(t.first.launch!.id, "LAUNCH").replaceAll(t.folder, "FOLDER").replaceAll(/msg_\w+/g, "MSG").replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME");
  expect(plain(b, there)).toBe(plain(a, here));

  // The agent got its own folder, and the person's words that name theirs.
  const home = realpathSync([...there.boat.machines.values()][0]!.home);
  expect(there.fake.rpc("thread/start")[0]!.params.cwd).toBe(`${[...there.boat.machines.values()][0]!.home}/project`);

  // It did run there, with nothing of this computer's: not its folder, not its login shell.
  expect(here.boat.machines.size).toBe(0);
  expect(there.boat.machines.size).toBe(1);
  for (const start of there.fake.starts()) {
    expect(start.cwd.startsWith(home)).toBe(true);
    expect(JSON.stringify(start.env)).not.toContain("stays-here");
  }
}, 40_000);

for (const kept of [true, false]) {
  test(`its machine falls asleep: still an idle agent, and a reply goes on in the same conversation (${kept ? "kept" : "lost"} in its sleep)`, async () => {
    const t = await setup(true);
    await t.said("Please APPROVE this.");
    const [machine] = [...t.boat.machines.keys()] as [string];
    // While it waits for the person's answer its turn runs, so the machine is kept up.
    await until("kept up", () => t.boat.machines.get(machine)!.ttlSeconds === 7200);
    const card = await until("the card", () => (t.look(), t.store.threadMessageIds(t.first.id).find((id) => t.store.questionsOf(id).length > 0)));
    const q = t.store.questionsOf(card)[0]!;
    const saved = t.store.savePicks(card, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] } }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(card, { idempotency_key: "approve", questions: [{ key: q.key, revision: saved[0]!.revision }] });
    await t.idle();
    await until("left to sleep", () => t.boat.machines.get(machine)!.ttlSeconds === 600);

    const before = t.thread();
    if (kept) t.boat.sleep(machine);
    else t.boat.sleepLost(machine);
    await Bun.sleep(150);
    expect(await t.run()).toBeNull();
    expect(t.launch.agents()[0]?.boat).toEqual({ machine });
    expect(t.thread()).toEqual(before);

    await t.reply("Are you there?");
    expect([...t.boat.machines.keys()]).toEqual([machine]);
    expect(t.fake.rpc("thread/resume").map((c) => c.params.threadId)).toEqual(kept ? [] : [t.store.message(t.first.id)!.launch!.session_ref]);
    expect(t.fake.rpc("thread/start")).toHaveLength(1);
    expect(t.fake.turnTexts().filter((text) => text.includes("Are you there?"))).toHaveLength(1);
  }, 20_000);
}

/** Codex on boat has answered its first turn and is idle. */
const idleCodex = async () => {
  const t = await setup(true, {}, "Say hello.");
  await t.said("Say hello.");
  await t.idle();
  return { t, machine: [...t.boat.machines.keys()][0]! };
};
const deliveryOf = (t: Awaited<ReturnType<typeof setup>>, words: string) => t.store.threadMessageIds(t.first.id).map((id) => t.store.message(id)!).find((m) => m.body === words)!.delivery ?? null;

test("Codex's input file gone from the machine: the next reply goes on in the same conversation, once", async () => {
  const { t, machine } = await idleCodex();
  const before = t.thread();
  loseInput(t.boat.machines.get(machine)!.home);
  await t.reply("Are you there?");
  await t.idle();
  expect(deliveryOf(t, "Are you there?")).not.toBeNull();
  // On Linux the same process still hears it.
  expect(t.fake.rpc("thread/resume").map((c) => c.params.threadId)).toEqual(process.platform === "linux" ? [] : [t.store.message(t.first.id)!.launch!.session_ref]);
  expect(t.fake.turnTexts().filter((text) => text.includes("Are you there?"))).toHaveLength(1);
  expect(t.thread()).toHaveLength(before.length + 1);
}, 20_000);

test.skipIf(process.platform !== "linux")("Codex's input file gone while an approval is asked: the answer arrives and the turn goes on", async () => {
  const t = await setup(true);
  const card = await until("the card", () => (t.look(), t.store.threadMessageIds(t.first.id).find((id) => t.store.questionsOf(id).length > 0)));
  loseInput([...t.boat.machines.values()][0]!.home);
  const q = t.store.questionsOf(card)[0]!;
  const saved = t.store.savePicks(card, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] } }], { unsentOnly: true, confirmFull: false });
  t.store.sendReply(card, { idempotency_key: "approve", questions: [{ key: q.key, revision: saved[0]!.revision }] });
  await t.idle();
  expect(t.fake.calls().flatMap((call) => (call.event === "answer" ? [call.result] : []))).toEqual([{ decision: "accept" }]);
  expect(t.fake.starts()).toHaveLength(1);
  expect(t.fake.turnTexts()).toHaveLength(1);
}, 20_000);

test("a reply to Codex as its machine falls asleep is delivered only once Codex has it, and once", async () => {
  const { t, machine } = await idleCodex();
  t.boat.sleep(machine, 600);
  t.store.sendReply(t.first.id, { idempotency_key: "late", words: "Are you there?" });
  for (let i = 0; i < 6; i++) t.look(), await Bun.sleep(50);
  expect(deliveryOf(t, "Are you there?")).toBeNull();
  await t.said("Are you there?");
  await t.idle();
  expect(deliveryOf(t, "Are you there?")).not.toBeNull();
  expect(t.fake.turnTexts().filter((text) => text.includes("Are you there?"))).toHaveLength(1);
  expect(t.fake.starts()).toHaveLength(1);
}, 20_000);

test("a reply to Codex while the line to boat is down goes in when it is back, once", async () => {
  const { t } = await idleCodex();
  t.boat.line(false);
  t.store.sendReply(t.first.id, { idempotency_key: "late", words: "Are you there?" });
  for (let i = 0; i < 8; i++) t.look(), await Bun.sleep(50);
  expect(deliveryOf(t, "Are you there?")).toBeNull();
  t.boat.line(true);
  await t.said("Are you there?");
  await t.idle();
  expect(deliveryOf(t, "Are you there?")).not.toBeNull();
  expect(t.fake.turnTexts().filter((text) => text.includes("Are you there?"))).toHaveLength(1);
}, 20_000);

test("Open in Terminal is refused for an agent on boat, and its session there goes on", async () => {
  const t = await setup(true);
  await t.said("Please APPROVE this.");
  const id = t.first.launch!.id;
  const res = await t.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/open`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${id}/open`, "local").catch((error) => error);
  expect(res).toMatchObject({ code: "open_unavailable" });
  expect(t.fake.starts().every((start) => t.fake.alive(start.pid))).toBe(true);
}, 20_000);

// A list that is read once a second under load may never see a short turn at work: it was, all the same.
for (const onBoat of [false, true]) {
  test(`a turn that began and ended between two looks: the line reads idle, not starting (${onBoat ? "on boat" : "here"})`, async () => {
    const t = await setup(onBoat, {}, "Say hello QUICK1.");
    t.fake.set({ turnMs: 1 });
    // Nobody looks meanwhile: only the wake runs.
    await until("the turn", () => (t.wakeOnly(), t.fake.turnTexts().some((text) => text.includes("QUICK1"))));
    await Bun.sleep(1_000);
    expect(await t.run()).toBeNull();
  }, 20_000);
}

test("deleting the agent deletes its machine", async () => {
  const t = await setup(true);
  await t.said("Please APPROVE this.");
  const id = t.first.launch!.id;
  const res = await t.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/delete`, windowPress("http://127.0.0.1", "srv")), `/api/inbox/launch/${id}/delete`, "local");
  expect(res!.status).toBe(200);
  await until("the machine is gone", () => t.boat.machines.size === 0);
  expect(existsSync(join(t.dataDir, "inbox", "launch", id))).toBe(false);
}, 20_000);

test("what each part plugs in: the code goes over before every turn and comes back after it, and the agent has its Inbox tools", async () => {
  const did: string[] = [];
  let note: string | null = null;
  const work: LaunchBoatWork = {
    send: async (place) => (did.push(`send ${place.here === t.folder}`), note),
    bring: async () => void did.push("bring"),
  };
  const inbox = { command: "plannotator", args: ["inbox", "mcp"], env: { PLANNOTATOR_PAIRING: "pass" } };
  const tools: LaunchBoatTools = { ready: async () => (did.push("tools"), inbox), ended: () => void did.push("ended") };
  const t = await setup(true, { work, tools });
  await t.said("Please APPROVE this.");
  expect(did).toEqual(["send true", "tools", "send true"]);
  expect(t.fake.rpc("thread/start")[0]!.params.config["mcp_servers.plannotator-inbox"]).toEqual(inbox);
  const card = await until("the card", () => (t.look(), t.store.threadMessageIds(t.first.id).find((id) => t.store.questionsOf(id).length > 0)));
  const q = t.store.questionsOf(card)[0]!;
  const saved = t.store.savePicks(card, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] } }], { unsentOnly: true, confirmFull: false });
  t.store.sendReply(card, { idempotency_key: "approve", questions: [{ key: q.key, revision: saved[0]!.revision }] });
  await t.idle();
  await until("brought back", () => did.at(-1) === "bring");
  note = "The person changed a.ts too.";
  did.length = 0;
  await t.reply("Go on.");
  expect(did[0]).toBe("send true");
  expect(t.fake.turnTexts().at(-1)).toStartWith("The person changed a.ts too.\n\n");
}, 20_000);

// Claude Code: today's host and its fake (`claude --bg`, its plugin polling the Inbox) against Claude Code on boat (one
// `claude -p` speaking stream-json, inbox-launch-claude-boat.ts) and its fake. The same engine, conversation and words.
test("a whole Claude Code conversation reads the same on boat as here", async () => {
  const push = (undo: () => void | Promise<void>) => void cleanup.push(undo);
  const here = await claudeWorld({ onBoat: false, cleanup: push });
  const there = await claudeWorld({ onBoat: true, cleanup: push });
  const compared = claudeConversationsCompared({ w: here, said: await claudeConversation(here) }, { w: there, said: await claudeConversation(there) });
  // The one difference, as for Codex: no terminal reaches that Claude Code, so no command and no Approve in Terminal.
  const cards = (w: typeof here) => JSON.stringify(w.store.launchedRoots().flatMap((root) => w.store.threadMessageIds(root.thread_id).map((id) => w.store.message(id)?.body))).includes("in Terminal");
  expect([cards(here), cards(there)]).toEqual([true, false]);
  expect(compared.commands.here.every((command) => command?.includes("claude attach"))).toBe(true);
  expect(compared.commands.there.every((command) => command === null)).toBe(true);
  expect(compared.there).toBe(compared.here);
  expect(there.boat.machines.size).toBe(1);
  expect(here.boat.machines.size).toBe(0);
}, 90_000);

for (const onBoat of [false, true]) {
  test(`what the person and a coordinator write while Claude Code starts reaches it, once each (${onBoat ? "on boat" : "here"})`, async () => {
    const w = await claudeWorld({ onBoat, cleanup: (undo) => void cleanup.push(undo) });
    const first = w.begin("Read the notes.");
    const reply = w.store.sendReply(first.id, { idempotency_key: "early", words: "Skip the appendix." }).reply;
    const told = w.store.tellAsCoordinator(first.id, { body: "Start with chapter two.", to: w.store.message(first.id)!.to!, coordinator_note: { coordinator: "coo_1", name: "Desk", host: "claude-code", kind: "tell" } })!;
    expect([reply, told].map((m) => m.to!.session)).toEqual(Array(2).fill(`launch:${first.launch!.id}`));
    const ids = [first.id, reply.id, told.id];
    await until("all three delivered", () => (w.look(), ids.every((id) => w.store.message(id)!.delivery)));
    await until("idle", async () => (w.look(), (await w.launch.runOf(first.id)) === null));
    const session = w.store.message(first.id)!.to!.session;
    expect(ids.map((id) => w.store.message(id)!.delivery!.session)).toEqual(Array(3).fill(session));
    if (onBoat) {
      const turns = w.stream.turns().map((t) => t.text).join("\n");
      for (const words of ["Read the notes.", "Skip the appendix.", "Start with chapter two."]) expect(turns.split(words)).toHaveLength(2);
    }
  });
}

test("an Inbox that stops in the middle of a turn: the turn goes on, and the next Inbox has all of it, once", async () => {
  const t = await setup(true);
  // It waits on an approval as the Inbox stops: the same card is there after, and its answer reaches it.
  const cards = () => t.current().threadMessageIds(t.first.id).filter((id) => t.current().questionsOf(id).length > 0);
  const card = await until("the card", () => (t.look(), cards()[0]));
  t.quit();
  t.startAgain();
  await until("it waits again", async () => (t.look(), (await t.run()) !== null && cards().length === 1 && t.current().questionsOf(card)[0]!.state === "open"));
  const q = t.current().questionsOf(card)[0]!;
  const saved = t.current().savePicks(card, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] } }], { unsentOnly: true, confirmFull: false });
  t.current().sendReply(card, { idempotency_key: "approve", questions: [{ key: q.key, revision: saved[0]!.revision }] });
  await t.idle();
  expect(cards()).toEqual([card]);

  // A long turn ends, and fails, while no Inbox runs: its note is there after the start, once, and its line says so.
  t.fake.set({ turnMs: 1_500, failTurn: "The model is overloaded." });
  await t.reply("Go on.");
  await until("working", async () => (t.look(), (await t.run())?.state === "working"));
  t.quit();
  await Bun.sleep(2_000);
  const calls = t.boat.calls.length;
  t.startAgain();
  const notes = () => t.thread().filter((m) => m.body.includes("overloaded"));
  await until("its note", () => (t.look(), notes().length > 0));
  for (let i = 0; i < 5; i++) t.look(), await Bun.sleep(50);
  expect(notes()).toHaveLength(1);

  // Stopped once more, now with nothing running: nothing is asked of boat for it, and it goes on as ever.
  t.quit();
  const quiet = t.boat.calls.length;
  t.startAgain();
  for (let i = 0; i < 5; i++) t.look(), await Bun.sleep(50);
  expect(t.boat.calls.length).toBe(quiet);
  expect(calls).toBeLessThanOrEqual(quiet);
  t.fake.set({ turnMs: 200, failTurn: null });
  await t.reply("And now?");
  await t.idle();
  expect(t.boat.machines.size).toBe(1);
  expect(t.fake.rpc("thread/start")).toHaveLength(1);
}, 60_000);

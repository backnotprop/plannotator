/**
 * A reply sent to a new session in place of the one that ended (inbox-reply-launch.ts), on a real launch engine and
 * store over a temp data dir, with the engine's fake host (tests/helpers/fake-launch-host.ts). The reply route runs
 * these same three steps (`prepare`, the store's `sendReply`, `settle`). What each test guards: the reply carries the
 * launch and takes the thread over, and the agent starts once, never again for a replayed or doubled Send; the new
 * session's first wake is the redirected and launched one; the thread's run line, its respawn and its owner follow the
 * reply's launch (the engine no longer reads launches off a thread's root alone); a start that fails keeps the reply,
 * on its placeholder, with the failed line; with the switch off nothing is prepared. A `to.launch.resume` (no field of
 * the wire) is ignored on a reply and on New message: no request names a session to resume.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxLaunchedWakeOf } from "@plannotator/core/inbox-run-line";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxReplyLaunch, replyLaunchRefusal } from "./inbox-reply-launch";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

function setup(options: { opens?: string[]; adopts?: boolean; listing?: () => Promise<string | null> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-reply-launch-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "ledger");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  const config = (enabled: boolean) => writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled } }));
  config(true);
  const clock = { now: Date.parse("2026-11-15T18:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "ledger", root: folder });
  const fake = fakeLaunchHost({ adopts: options.adopts });
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: "darwin",
    loginEnv: async () => ({ HOME: home, PATH: "" }),
    ownEnv: () => ({ HOME: home, PATH: "" }),
    installDirs: [],
    displayFolder: (path) => path,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    selfCommand: ["plannotator"],
    hosts: () => [fake.host],
    now: () => clock.now,
    // Never the real `ps`: no process runs any session unless the test says so.
    processListing: options.listing ?? (async () => ""),
  });
  restore.push(() => launch.stop());
  /** The sessions the Inbox hears from now: none, so the session that asked has ended. */
  const liveSessions = new Set<string>();
  const replyLaunch = createInboxReplyLaunch({ store, launch, live: { askerLive: (session) => liveSessions.has(session) }, resolveProject: async () => project, opens: async () => options.opens ?? [] });
  // The ended session's question: it came through a waking connection, so it can be known to have ended.
  const asked = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses-asker", name: "Claude Code" },
    body: "Retry policy for the nightly ledger sync: how many tries?",
    subject: "Retry policy for the nightly ledger sync",
    wakes: true,
    idempotency_key: "asked",
  }).message;
  /** The reply route's three steps, as inbox.ts runs them. */
  const send = async (key: string, words: string) => {
    const body = { idempotency_key: key, words, to: { launch: { agent: FAKE, project_id: project.id } } };
    const prepared = await replyLaunch.prepare(asked.id, body, null);
    const result = store.sendReply(asked.id, { words, idempotency_key: key, ...(prepared ? { to: prepared.to, launch: prepared.launch, took_over: true } : {}) });
    replyLaunch.settle(prepared, { message: result.reply, replayed: result.replayed });
    return result;
  };
  const post = (id: string, action: string) =>
    launch.route(
      new Request(`http://127.0.0.1/api/inbox/launch/${id}/${action}`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }),
      `/api/inbox/launch/${id}/${action}`,
      "local",
    );
  return { store, clock, project, fake, launch, asked, send, post, config, replyLaunch, liveSessions };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

const starts = (calls: string[]) => calls.filter((call) => call.startsWith("start "));

describe("a reply sent to a new session when the asking one ended", () => {
  test("written with its launch on the placeholder, it takes the thread over, and the agent starts once, in the thread's name", async () => {
    const { store, fake, launch, asked, send } = setup();
    const { reply } = await send("k1", "Retry 3 times with backoff.");
    expect(reply.to!.session.startsWith("launch:")).toBe(true);
    expect(reply).toMatchObject({ took_over: true, reply_to: asked.id, launch: { agent: FAKE } });
    await until(() => store.message(reply.id)!.launch!.session_ref === "f1");
    expect(starts(fake.calls)).toEqual(["start Retry policy for the nightly ledger sync"]);
    const now = store.message(reply.id)!;
    expect(now.to).toEqual({ host: FAKE, session: "session-f1" });
    // The thread's run line follows the reply's launch, though its root was never launched.
    expect((await launch.runOf(asked.thread_id))!.state).toBe("starting");
    expect(launch.attachOf(asked.thread_id)).toBe("fake attach f1");
    // Its first wake: the redirected line (it was written to the ended session) and the launched lines.
    expect(store.redirectedFrom(now)).toMatchObject({ session: "ses-asker" });
    expect(inboxLaunchedWakeOf(now)).toEqual({ agent: FAKE, project: true });
    // The new session owns the thread: the next reply goes to it.
    expect(store.threadOwner(asked.thread_id)).toEqual({ host: FAKE, session: "session-f1" });
  });

  test("in a coordinator's chat the new session opens the folders the one it replaces did; any other thread's opens none", async () => {
    const { store, send } = setup({ opens: ["/code/harbor"] });
    const { reply } = await send("k1", "Please go on.");
    expect(store.message(reply.id)!.launch!.also_folders).toEqual(["/code/harbor"]);
    const other = setup({ opens: [] });
    expect(other.store.message((await other.send("k1", "Please go on.")).reply.id)!.launch!.also_folders).toBeUndefined();
  });

  test("a replayed Send, or the same Send twice at once, starts no second agent", async () => {
    const { store, fake, asked, send } = setup();
    const [one, two] = await Promise.all([send("k1", "Retry 3 times."), send("k1", "Retry 3 times.")]);
    expect(two.reply.id).toBe(one.reply.id);
    await until(() => !!store.message(one.reply.id)!.launch!.session_ref);
    const again = await send("k1", "Retry 3 times.");
    expect(again).toMatchObject({ replayed: true, reply: { id: one.reply.id } });
    await Bun.sleep(30);
    expect(starts(fake.calls)).toHaveLength(1);
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(2);
  });

  test("the new session, stopped, is started again by the person's next reply, as a launched root's is", async () => {
    const { store, clock, fake, asked, send, post } = setup();
    const { reply } = await send("k1", "Retry 3 times.");
    await until(() => store.message(reply.id)!.launch!.session_ref === "f1");
    fake.poll("session-f1", false, clock.now);
    store.recordDelivery(reply.id, { host: FAKE, session: "session-f1" });
    const answer = store.sendMessage({ project_id: asked.project_id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "Done.", reply_to: reply.id, idempotency_key: "answer" }).message;
    await post(reply.launch!.id, "stop");
    clock.now += 1_000;
    store.sendReply(answer.id, { words: "And the alert.", idempotency_key: "k2" });
    await until(() => fake.calls.includes("resume f1"));
  });

  test("the note that its questions moved never starts the stopped session again; the person's reply still does", async () => {
    const { store, clock, fake, asked, send, post } = setup();
    const { reply } = await send("k1", "Retry 3 times.");
    await until(() => store.message(reply.id)!.launch!.session_ref === "f1");
    fake.poll("session-f1", false, clock.now);
    store.recordDelivery(reply.id, { host: FAKE, session: "session-f1" });
    const ASK = [":::question", "Alert on the third failure?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
    const question = store.sendMessage({ project_id: asked.project_id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: ASK, reply_to: reply.id, idempotency_key: "ask" }).message;
    await post(reply.launch!.id, "stop");
    clock.now += 1_000;
    // An orchestrator moves the question into its brief and archives the thread: the stopped session gets the note.
    const orch = { kind: "agent" as const, host: "claude-code", session: "ses-orch", name: "Claude Code" };
    const brief = store.sendMessage({ project_id: asked.project_id, author: orch, subject: "Morning brief", body: ASK, idempotency_key: "brief" }).message;
    store.resolveThread(asked.thread_id, true, "agent", { to: brief.id, session: "ses-orch" });
    expect(store.pendingReplies("session-f1").some((m) => m.moved_note)).toBe(true);
    await Bun.sleep(50);
    expect(fake.calls).not.toContain("resume f1");
    // The person unarchives and answers there: that reply starts it again, as before.
    store.resolveThread(asked.thread_id, false, "person");
    store.sendReply(question.id, { words: "Yes, alert.", idempotency_key: "k2" });
    await until(() => fake.calls.includes("resume f1"));
  });

  test("Ship's stop line and the Done list's reminder never start the stopped session again; Ship's watch note does (the job is not done)", async () => {
    const { store, clock, fake, asked, send, post } = setup();
    const { reply } = await send("k1", "Ship this pull request.");
    await until(() => store.message(reply.id)!.launch!.session_ref === "f1");
    fake.poll("session-f1", false, clock.now);
    store.recordDelivery(reply.id, { host: FAKE, session: "session-f1" });
    store.sendMessage({ project_id: asked.project_id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "Pushed.", reply_to: reply.id, idempotency_key: "answer" });
    await post(reply.launch!.id, "stop");
    clock.now += 1_000;
    const to = { host: FAKE, session: "session-f1" };
    store.tellShip(asked.thread_id, { body: "Stop shipping #614. Don't push or merge it; leave it as it is.", to, ship_note: { ship: "shp_1", kind: "stop" } });
    store.tellShip(asked.thread_id, { body: "Update the checklist now.", to, ship_note: { ship: `done:${asked.thread_id}`, kind: "done" } });
    expect(store.pendingReplies("session-f1").flatMap((m) => m.ship_note?.kind ?? [])).toEqual(["stop", "done"]);
    await Bun.sleep(50);
    expect(fake.calls).not.toContain("resume f1");
    store.tellShip(asked.thread_id, { body: "Checks failed on abc1234: lint. Fix them and push.\nYou are still shipping #614.", to, ship_note: { ship: "shp_1", kind: "watch" } });
    await until(() => fake.calls.includes("resume f1"));
  });

  test("a start that fails keeps the reply on its placeholder, with the failed line and Try again", async () => {
    const { store, fake, launch, asked, send } = setup();
    fake.faults.untrusted = true;
    const { reply } = await send("k1", "Retry 3 times.");
    await until(() => !!store.message(reply.id)!.launch!.error);
    const kept = store.message(reply.id)!;
    expect(kept.body).toContain("Retry 3 times.");
    expect(kept.to!.session).toBe(reply.to!.session);
    expect(await launch.runOf(asked.thread_id)).toMatchObject({ state: "failed", untrusted: true, cause: "The folder isn't trusted yet." });
    expect(launch.decorateLaunched(store.listRow(asked.thread_id)!).delivery).toMatchObject({ state: "undelivered" });
  });

  test("with starting agents off: refused in the switch's words, and nothing is written", async () => {
    const { store, asked, replyLaunch, config, project } = setup();
    config(false);
    await expect(replyLaunch.prepare(asked.id, { idempotency_key: "k1", words: "Go.", to: { launch: { agent: FAKE, project_id: project.id } } }, null)).rejects.toMatchObject({ code: "launch_off" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
  });

  test("the session that asked is still there, or never wakes (MCP only): refused as still running, nothing written or started", async () => {
    const { store, fake, asked, replyLaunch, project, liveSessions } = setup();
    const body = { idempotency_key: "k1", words: "Go.", to: { launch: { agent: FAKE, project_id: project.id } } };
    liveSessions.add("ses-asker");
    await expect(replyLaunch.prepare(asked.id, body, null)).rejects.toMatchObject({ code: "session_still_live" });
    const mcp = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "cursor", session: "ses-mcp", name: "Cursor" }, body: "Which bucket?", idempotency_key: "mcp" }).message;
    await expect(replyLaunch.prepare(mcp.id, body, null)).rejects.toMatchObject({ code: "session_still_live" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(20);
    expect(fake.calls).toEqual([]);
  });
});

describe("the order a reply's new session is refused in", () => {
  const codeOf = (input: Parameters<typeof replyLaunchRefusal>[0]) => replyLaunchRefusal(input)?.code ?? null;
  const there = { from: null, window: true };
  const bare = { from: null, window: false };

  test("a linked machine's call no press in its window made: window_only, before the switch and the asker", () => {
    expect(codeOf({ door: bare, switchOn: false, askerEnded: () => false })).toBe("window_only");
  });

  test("the switch off: launch_off, whether or not the asker ended, in the words for the machine that has it", () => {
    expect(codeOf({ door: null, switchOn: false, askerEnded: () => false })).toBe("launch_off");
    expect(replyLaunchRefusal({ door: null, switchOn: false, askerEnded: () => true })?.message).toBe("Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
    expect(replyLaunchRefusal({ door: there, switchOn: false, askerEnded: () => true })?.message).toBe("Starting agents is off on that computer. Turn it on in its Settings → Agents.");
  });

  test("the asker still there: session_still_live; ended, nothing refuses", () => {
    expect(codeOf({ door: there, switchOn: true, askerEnded: () => false })).toBe("session_still_live");
    expect(codeOf({ door: null, switchOn: true, askerEnded: () => true })).toBeNull();
  });
});

describe("no request names a session to resume", () => {
  /** An ended session of the fake agent, started outside the Inbox (no launch): its question came through a waking connection. */
  function endedOwn(world: ReturnType<typeof setup>) {
    return world.store.sendMessage({
      project_id: world.project.id,
      author: { kind: "agent", host: FAKE, session: "ses-ended", name: "Fake Agent" },
      body: "New day, new emails?",
      subject: "Daily emails",
      wakes: true,
      idempotency_key: "own",
    }).message;
  }
  const resumeTo = (world: ReturnType<typeof setup>, session = "ses-ended") => ({ launch: { agent: FAKE, project_id: world.project.id, resume: session } });

  // `to.launch.resume` is no field of the wire: ignored, as any field `to.launch` does not know. Only the saved line's
  // Resume route resumes a session (inbox-resume-saved.ts), and only the one its saved reply answers.
  test("a reply's to.launch.resume is ignored: a new session starts, never the one it names", async () => {
    const world = setup({ adopts: true });
    const asked = endedOwn(world);
    const body = { idempotency_key: "r1", words: "Go.", to: resumeTo(world) };
    const prepared = await world.replyLaunch.prepare(asked.id, body, null);
    expect(prepared!.launch.adopted_session).toBeUndefined();
    const { reply } = world.store.sendReply(asked.id, { words: "Go.", idempotency_key: "r1", to: prepared!.to, launch: prepared!.launch, took_over: true });
    world.replyLaunch.settle(prepared, { message: reply, replayed: false });
    await until(() => !!world.store.message(reply.id)!.launch!.session_ref);
    expect(starts(world.fake.calls)).toHaveLength(1);
    expect(world.fake.calls.some((call) => call.startsWith("resume"))).toBe(false);
    expect(world.store.message(reply.id)!.to!.session).not.toBe("ses-ended");
  });

  test("New message's to.launch.resume is ignored: its target names no session to resume", () => {
    const world = setup({ adopts: true });
    const target = world.launch.target({ launch: { agent: FAKE, project_id: world.project.id, resume: "ses-anyone" } })!;
    expect(target.agent).toBe(FAKE);
    expect("resume" in target).toBe(false);
  });
});

describe("a reply to a super thread's event", () => {
  /** A super thread's event: written by the feed, no session. */
  const eventIn = (world: ReturnType<typeof setup>, thread_id: string | null = null, key = "sup:1") =>
    world.store.writeSuperLine({
      project_id: world.project.id,
      thread_id,
      name: "GitHub",
      subject: "Retry uploads after a timeout",
      body: "mira asked you to review this pull request.",
      key,
      thread_name: null,
      super_event: { super_id: "sch_1", source: "github", key: "gh:acme/ledger#42", grouping: "per_item" },
    }).message;
  const sendTo = async (world: ReturnType<typeof setup>, id: string, key: string, launch: Record<string, unknown>) => {
    const words = "Please review it.";
    const prepared = await world.replyLaunch.prepare(id, { idempotency_key: key, words, to: { launch } }, null);
    const result = world.store.sendReply(id, { words, idempotency_key: key, to: prepared!.to, launch: prepared!.launch, took_over: true });
    world.replyLaunch.settle(prepared, { message: result.reply, replayed: result.replayed });
    return result.reply;
  };

  test("starts an agent that takes the thread, and keeps it when the next event comes in", async () => {
    const world = setup();
    const event = eventIn(world);
    const reply = await sendTo(world, event.id, "k1", { agent: FAKE, project_id: world.project.id });
    await until(() => !!world.store.message(reply.id)!.launch!.session_ref);
    expect(starts(world.fake.calls)).toHaveLength(1);
    eventIn(world, event.thread_id, "sup:2");
    expect(world.store.threadOwner(event.thread_id)).toEqual({ host: FAKE, session: "session-f1" });
  });

  test("refused while the agent that took the thread is still there, so one event gets no second agent", async () => {
    const world = setup();
    const event = eventIn(world);
    const reply = await sendTo(world, event.id, "k1", { agent: FAKE, project_id: world.project.id });
    await until(() => !!world.store.message(reply.id)!.launch!.session_ref);
    world.liveSessions.add("session-f1");
    const next = eventIn(world, event.thread_id, "sup:2");
    await expect(sendTo(world, next.id, "k2", { agent: FAKE, project_id: world.project.id })).rejects.toMatchObject({ code: "session_still_live" });
    expect(starts(world.fake.calls)).toHaveLength(1);
  });

  test("the run line names the project it starts in, not the feed's hidden one", async () => {
    const world = setup();
    const root = join(world.project.root, "feed");
    mkdirSync(root);
    const feed = world.store.ensureProject({ name: "acme/ledger", root, hidden: true });
    const event = eventIn({ ...world, project: feed });
    await sendTo(world, event.id, "k1", { agent: FAKE, project_id: world.project.id });
    expect(await world.launch.runOf(event.thread_id)).toMatchObject({ project: world.project.name, folder: world.project.root });
  });

  test("may start in a new scratch folder; a reply to an ended session still may not", async () => {
    const world = setup();
    const reply = await sendTo(world, eventIn(world).id, "k1", { agent: FAKE, scratch: true });
    expect(reply.launch!.scratch).toBe(true);
    await expect(sendTo(world, world.asked.id, "k2", { agent: FAKE, scratch: true })).rejects.toThrow();
  });
});

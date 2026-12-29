/**
 * The agent-host seam (inbox-launch-host.ts), on a real launch engine over a temp data dir. What each test
 * guards: a second agent registered as a `LaunchHost` drives the whole shared flow with no engine change
 * (To offers it, Send starts it and addresses the thread to it, the run line follows its own live state, its
 * permission question is written as its own agent, a reply after Stop restarts it once, Stop calls its stop
 * and withdraws through its transport, Delete calls its remove), so Claude Code is not wired into the engine; and a
 * record whose agent has no host here (after a downgrade) shows no line, is skipped by the sweep and answers
 * `launch_not_found`, never a crash. The optional seams: a host's own login-shell read (`context.loginEnv`),
 * `close` when the Inbox stops, a per-launch `stoppedNote`, a `resume` that throws (a failed restart, never
 * an unhandled rejection), and `trustOffer`: Trust folder starts a launch refused for trust once and only once,
 * for the owner alone, and a failed write leaves the message kept and says why.
 *
 * `fakeLaunchHost` (tests/helpers/fake-launch-host.ts) is the engine's test fake. Claude Code's host is there too
 * and stays out of the way: no `claude` is on the sandbox PATH.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { InboxLaunchAgent, InboxLaunchRecord, InboxListRow, InboxQuestion } from "@plannotator/core/inbox-types";
import { INBOX_RUN_START_GRACE_MS } from "@plannotator/core/inbox-run-line";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch, RUN_FIRST_READ_WAIT_MS } from "./inbox-launch";
import { ANSWER_SETTLE_MS, createLaunchPermissions } from "./inbox-launch-claude-permission";
import { resolveInboxLaunch } from "@plannotator/shared/config";
import { launchStartOf } from "./inbox-launch-env";
import { launchNoteText, launchSettingStartOf, writeLaunchNote, type LaunchHost, type LaunchHostContext, type LaunchLive, type LaunchTrustOffer } from "./inbox-launch-host";
import { createLaunchQuestions } from "./inbox-launch-permission";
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

/** `homeDir`: the home folder the engine is given, spelled from the real one (a link to it, a trailing slash). */
function setup(options: { homeDir?: (home: string, root: string) => string; agent?: InboxLaunchAgent; adapt?: (host: LaunchHost) => void; platform?: NodeJS.Platform; ownEnv?: Record<string, string>; version?: string; onChange?: () => void } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-launch-host-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "project");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(folder, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const clock = { now: Date.parse("2026-10-30T15:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "project", root: folder });
  const fake = fakeLaunchHost({ agent: options.agent });
  options.adapt?.(fake.host);
  /** The login-shell reads the engine made, and the context it gave the hosts. */
  const logins = { count: 0 };
  let context: LaunchHostContext | null = null;
  const make = () => createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: options.homeDir ? options.homeDir(home, root) : home,
    platform: options.platform ?? "darwin",
    loginEnv: async () => (logins.count++, { HOME: home, PATH: "", FAKE_LOGIN: "yes" }),
    ownEnv: () => options.ownEnv ?? { HOME: home, PATH: "" },
    installDirs: [],
    displayFolder: (path) => path,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: options.onChange ?? (() => {}),
    selfCommand: ["plannotator"],
    hosts: (made) => ((context = made), [fake.host]),
    now: () => clock.now,
    ...(options.version ? { version: options.version } : {}),
  });
  const launch = make();
  restore.push(() => launch.stop());
  /** The Inbox started again over the same store and host (the sessions live on outside it). */
  const restart = () => {
    const next = make();
    restore.push(() => next.stop());
    return next;
  };
  /** From the window. `warning`: what a Trust folder click says the person read; by default the offer's line, as the window sends it. */
  const post = (id: string, action: string, via = "local", warning: string | null | undefined = fake.faults.offer?.read().warning) =>
    launch.route(
      new Request(`http://127.0.0.1/api/inbox/launch/${id}/${action}`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv", warning }) }),
      `/api/inbox/launch/${id}/${action}`,
      via,
    );
  return { store, clock, project, home, fake, launch, post, logins, restart, context: () => context! };
}

/** An offer whose reading is one line, and no facts. */
const offerOf = (warning: string | null, accept: () => Promise<void>): LaunchTrustOffer => ({ folder: "/trusted", read: () => ({ warning, facts: [], warns: false }), accept });

/** Wait for the engine's background work (a start, a restart) to land. */
async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

describe("a thread note quoting an agent", () => {
  test("one line of what can be seen: a control, a bidi mark or a line break can't hide or reorder the text; an emoji's joiner stays", () => {
    expect(launchNoteText("rate‮ limit\n\treached\u0007", 80)).toBe("rate limit reached");
    expect(launchNoteText("🧑‍💻", 80)).toBe("🧑‍💻");
    expect(launchNoteText(null, 80)).toBe("");
  });

  test("its Markdown is escaped, so a provider's text can't draw a link or a heading in the thread", () => {
    expect(launchNoteText("# see [this](http://x) `now`", 80)).toBe("\\# see \\[this\\](http://x) \\`now\\`");
  });

  test("cut by characters to the limit, never through an emoji", () => {
    expect(launchNoteText("😀".repeat(10), 5)).toBe(`${"😀".repeat(4)}…`);
  });

  test("the note answers the thread's latest message, as the session; a failed write is logged and ends nothing", () => {
    const { store, project } = setup();
    const { message: root } = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "fake-agent", session: "s1", name: "Fake Agent" }, body: "first", idempotency_key: "root" });
    const { message: second } = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "fake-agent", session: "s1", name: "Fake Agent" }, body: "second", reply_to: root.id, idempotency_key: "second" });
    const changed: string[] = [];
    const lines: string[] = [];
    const note = { author: { host: "fake-agent", session: "s1", name: "Fake Agent" }, body: "It failed.", key: "note-1" };
    writeLaunchNote({ store, onChange: () => changed.push("changed") }, root, note, (line) => lines.push(line));
    const written = store.message(store.threadMessageIds(root.thread_id).at(-1)!)!;
    // Marked as the Inbox's own note, so the sound never rings for it (the window's notify.ts).
    expect(written).toMatchObject({ body: "It failed.", reply_to: second.id, author: { kind: "agent", session: "s1" }, launch_note: true });
    expect(changed).toEqual(["changed"]);

    const broken = { sendMessage: () => { throw new Error("the disk is full"); }, threadMessageIds: () => [] } as unknown as InboxStore;
    writeLaunchNote({ store: broken, onChange: () => changed.push("changed") }, root, note, (line) => lines.push(line));
    expect(lines.join("\n")).toContain("the disk is full");
    expect(changed).toEqual(["changed"]);
  });
});

describe("a second agent behind LaunchHost", () => {
  test("drives the shared flow: offered, started, its line, its question, Stop, a reply restarts it once, Delete", async () => {
    const { store, clock, project, fake, launch, post } = setup();

    // To offers it (Claude Code is not on the sandbox PATH).
    expect((await launch.composeBlock())!.agents).toEqual([{ agent: FAKE, name: "Fake Agent", scratch_trusted: true }]);

    // Send: the thread is addressed to the agent's placeholder, then its own session.
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy the readme", body: "Tidy the readme.", resolveProject: async () => project });
    expect(prepared.launch.agent).toBe(FAKE);
    expect(prepared.to.host).toBe(FAKE);
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy the readme.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy the readme", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    expect(fake.calls).toEqual(["start Tidy the readme"]);
    expect(store.message(root.id)!.to).toEqual({ host: FAKE, session: "session-f1" });
    expect((await launch.runOf(root.id))!.state).toBe("starting");

    // Its own live state drives the line: it takes the turn and works, then rests.
    fake.poll("session-f1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
    expect(await launch.runOf(root.id)).toMatchObject({ state: "working", agent: FAKE, attach_command: "fake attach f1" });
    const answer = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "Done.", reply_to: root.id, idempotency_key: "answer-1" }).message;
    fake.poll("session-f1", false, clock.now);
    expect(await launch.runOf(root.id)).toBeNull();

    // Its permission question is written by the shared code as its own agent, never as Claude Code.
    const asked = fake.ask(store.message(root.id)!, "session-f1");
    expect(store.message(asked)!.author).toMatchObject({ kind: "agent", host: FAKE, name: "Fake Agent" });
    expect(store.questionsOf(asked)[0]!.state).toBe("open");

    // Stop goes to its host, and withdraws the open question through its transport.
    const stopped = (await (await post(prepared.launch.id, "stop"))!.json()) as { run: { state: string; stopped_by_person: boolean } };
    expect(fake.calls.slice(-2)).toEqual(["stop f1", "withdrawAll f1"]);
    expect(stopped.run).toMatchObject({ state: "stopped", stopped_by_person: true });
    expect(store.questionsOf(asked)[0]!.state).toBe("superseded");

    // A reply to the stopped session restarts it, once per reply.
    clock.now += 1_000;
    store.sendReply(answer.id, { words: "One more thing.", idempotency_key: "reply-1" });
    await until(() => fake.calls.includes("resume f1"));
    expect(await launch.runOf(root.id)).toMatchObject({ state: "starting", again: true });
    launch.sweep(true);
    expect(fake.calls.filter((call) => call === "resume f1")).toHaveLength(1);

    // Delete: stopped and removed by its host, withdrawn through its transport; a project folder is never purged.
    const before = fake.calls.length;
    expect(await (await post(prepared.launch.id, "delete"))!.json()).toEqual({ ok: true });
    expect(fake.calls.slice(before)).toEqual(["stop f1", "remove f1", "withdrawAll f1"]);
    expect(store.message(root.id)!.launch!.deleted_at).toBeTruthy();
  });

  test("a host whose resume throws: a failed restart on the line, never an unhandled rejection (it would end the Inbox)", async () => {
    const { store, clock, project, fake, launch, post } = setup();
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-throw", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    fake.poll("session-f1", false, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
    const answer = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "Done.", reply_to: root.id, idempotency_key: "answer-throw" }).message;
    await post(prepared.launch.id, "stop");
    fake.faults.resumeThrows = true;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      clock.now += 1_000;
      store.sendReply(answer.id, { words: "One more thing.", idempotency_key: "reply-throw" });
      await until(() => fake.calls.includes("resume f1"));
      clock.now += 120_000;
      // The rejection lands a few ticks later (and would end the process uncaught).
      await Bun.sleep(50);
      expect(unhandled).toEqual([]);
      expect(await launch.runOf(root.id)).toMatchObject({ state: "failed", again: true, cause: "It did not start again." });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a reply waiting while Stop or Delete runs never starts the session again meanwhile; after Stop, only the next reply does", async () => {
    const { store, clock, project, fake, launch, post } = setup();
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-q", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    // Mid-turn, past the start grace: the follow-up waits for the turn to end.
    fake.poll("session-f1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
    const answer = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "On it.", reply_to: root.id, idempotency_key: "answer-q" }).message;
    clock.now += 120_000;
    store.sendReply(answer.id, { words: "And the changelog.", idempotency_key: "reply-q1" });
    const resumes = () => fake.calls.filter((call) => call === "resume f1").length;
    const sweeps = async () => {
      for (let i = 0; i < 5; i++) {
        launch.sweep(true);
        await Bun.sleep(5);
      }
    };

    // Stop, slow: no restart while it runs, nor after it for the reply written before it.
    let open: () => void = () => {};
    fake.faults.gate = new Promise((resolve) => (open = resolve));
    const stopped = post(prepared.launch.id, "stop");
    await sweeps();
    expect(resumes()).toBe(0);
    open();
    await stopped;
    fake.faults.gate = null;
    clock.now += 1_000;
    await sweeps();
    expect(resumes()).toBe(0);
    // The person's next reply starts it again (the held one goes along).
    store.sendReply(answer.id, { words: "Go on.", idempotency_key: "reply-q2" });
    await until(() => resumes() === 1);
    await sweeps();
    expect(resumes()).toBe(1);

    // Mid-turn again with a reply waiting; Delete, slow: never started again while it stops and removes.
    fake.poll("session-f1", true, clock.now);
    clock.now += 120_000;
    store.sendReply(answer.id, { words: "One more.", idempotency_key: "reply-q3" });
    fake.faults.gate = new Promise((resolve) => (open = resolve));
    const deleted = post(prepared.launch.id, "delete");
    await sweeps();
    open();
    await deleted;
    await sweeps();
    expect(resumes()).toBe(1);
    expect(store.message(root.id)!.launch!.deleted_at).toBeTruthy();
  });

  test("an Open in Terminal that can't run never reaches the host: its `terminal` may hand a session over", async () => {
    const { store, project, fake, launch, post } = setup();
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-open", thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    // The test's PATH is empty: no osascript.
    await expect(post(prepared.launch.id, "open")).rejects.toMatchObject({ code: "open_unavailable" });
    expect(fake.calls.filter((call) => call.startsWith("terminal"))).toEqual([]);
  });

  test("a host reads the login shell through its context: a fresh read when it asks, shared with one under way", async () => {
    const { logins, context } = setup();
    const [first, second] = await Promise.all([context().loginEnv(), context().loginEnv()]);
    expect(first).toMatchObject({ FAKE_LOGIN: "yes" });
    expect(second).toBe(first);
    expect(logins.count).toBe(1);
    // Never held: the next ask reads it again.
    await context().loginEnv();
    expect(logins.count).toBe(2);
  });

  test("Windows: a start gets the Inbox's own env (its sign-in, PATH and profile names), without the names a launch never passes", async () => {
    const logins: Record<string, string>[] = [];
    const ownEnv = {
      Path: "C:\\Windows\\System32;C:\\Users\\me\\.local\\bin",
      USERPROFILE: "C:\\Users\\me",
      ANTHROPIC_API_KEY: "not-a-key",
      PLANNOTATOR_PORT: "59812",
      PLANNOTATOR_SESSION_ID: "outer",
      CLAUDECODE: "1",
    };
    const { store, project, launch, logins: reads, context } = setup({
      platform: "win32",
      agent: "pi",
      ownEnv,
      adapt: (host) => {
        const start = host.start.bind(host);
        host.start = (record, input) => (logins.push({ ...input.login }), start(record, input));
      },
    });
    // No login shell runs on Windows: the Inbox's own env through the launch filter stands in.
    const read = await context().loginEnv();
    expect(reads.count).toBe(0);
    expect(read).toEqual({ PATH: "C:\\Windows\\System32;C:\\Users\\me\\.local\\bin", USERPROFILE: "C:\\Users\\me", ANTHROPIC_API_KEY: "not-a-key" });

    const target = launch.target({ launch: { agent: "pi", project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-win", thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => logins.length === 1);
    expect(logins[0]).toEqual(read);
  });

  test("the Inbox stops: each host's close lets go of what it holds", () => {
    const { fake, launch } = setup();
    let closed = 0;
    fake.host.close = () => void closed++;
    launch.stop();
    expect(closed).toBe(1);
  });

  test("a session that stopped without the person's Stop: the host's note for that launch, else today's line", async () => {
    const { store, clock, project, fake, launch, post } = setup();
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const started: InboxMessage[] = [];
    for (const name of ["One", "Two"]) {
      const prepared = await launch.prepare(target, { name, body: `${name}.`, resolveProject: async () => project });
      const root = store.startPersonThread({ project_id: project.id, body: `${name}.`, to: prepared.to, idempotency_key: `send-${name}`, launch: prepared.launch }).message;
      launch.begin(root);
      await until(() => !!store.message(root.id)!.launch!.session_ref);
      started.push(store.message(root.id)!);
    }
    const [one, two] = started as [InboxMessage, InboxMessage];
    // Only the first launch has a note: the note is the host's word on that launch.
    fake.host.stoppedNote = (record) => (record.id === one.launch!.id ? "It ran out of time. Your reply continues it." : null);
    for (const root of [one, two]) {
      const session = store.message(root.id)!.to!.session;
      fake.poll(session, false, clock.now);
      store.recordDelivery(root.id, { host: FAKE, session });
      store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session, name: "Fake Agent" }, body: "Done.", reply_to: root.id, idempotency_key: `answer-${root.id}` });
    }
    // Both sessions end on their own (not the person's Stop), long after their start.
    await fake.host.stop("f1");
    await fake.host.stop("f2");
    clock.now += INBOX_RUN_START_GRACE_MS * 2;
    expect(await launch.runOf(one.id)).toMatchObject({ state: "stopped", stopped_by_person: false, cause: "It ran out of time. Your reply continues it." });
    expect(await launch.runOf(two.id)).toMatchObject({ state: "stopped", stopped_by_person: false, cause: null });
    // The person's own Stop: "You stopped …", never the host's note.
    await post(one.launch!.id, "stop");
    expect(await launch.runOf(one.id)).toMatchObject({ state: "stopped", stopped_by_person: true, cause: null });
  });

  describe("a taken-back reply's agent (`callOffStarts`)", () => {
    async function begun() {
      const world = setup();
      const { store, project, launch } = world;
      const prepared = await launch.prepare(launch.target({ launch: { agent: FAKE, project_id: project.id } })!, { name: "One", body: "One.", resolveProject: async () => project });
      const { id } = store.startPersonThread({ project_id: project.id, body: "One.", to: prepared.to, idempotency_key: "send-1", launch: prepared.launch }).message;
      launch.begin(store.message(id)!);
      await until(() => !!store.message(id)!.launch!.session_ref);
      const waits = () => store.pendingReplies(store.message(id)!.to!.session).some((m) => m.id === id);
      return { ...world, id, record: () => store.message(id)!.launch!, waits };
    }
    const refusal = (ending: Promise<unknown>) => ending.then(() => null, (error) => error.code);

    test("one that never connected reads failed and may still run: it is stopped, and one that won't stop is kept each time", async () => {
      const { clock, fake, launch, id, record } = await begun();
      clock.now += INBOX_RUN_START_GRACE_MS + 1_000;
      expect(await launch.runOf(id)).toMatchObject({ state: "failed" });
      fake.faults.stopFails = "It would not stop.";
      for (let press = 0; press < 2; press++) {
        expect(await refusal(launch.callOffStarts([id]))).toBe("cannot_take_back");
        expect(record()).toMatchObject({ session_ref: "f1", stop_failed: true });
        expect([record().deleted_at, record().ending_at]).toEqual([undefined, undefined]);
      }
      delete fake.faults.stopFails;
      await launch.callOffStarts([id]);
      expect(record().deleted_at).toBeTruthy();
    });

    test("one whose session is known to have ended is no reason to refuse, though its stop fails", async () => {
      const { fake, launch, id, record } = await begun();
      await fake.host.stop("f1");
      fake.faults.stopFails = "No session f1";
      await launch.callOffStarts([id]);
      expect(record().deleted_at).toBeTruthy();
    });

    test("the Inbox quits during the stop: the next one lists the agent with its Stop, whatever the old stop came to, and ends it when asked again", async () => {
      const { fake, launch, restart, id, record, waits } = await begun();
      let release = () => {};
      fake.faults.gate = new Promise((done) => (release = done));
      const pressed = refusal(launch.callOffStarts([id]));
      await until(() => fake.calls.includes("stop f1"));
      expect([!!record().ending_at, record().deleted_at, waits()]).toEqual([true, undefined, false]);
      launch.stop();
      const next = restart();
      release();
      fake.faults.gate = null;
      expect(await pressed).toBe("cannot_take_back");
      expect([record().ending_at, record().deleted_at, record().stop_failed, waits()]).toEqual([undefined, undefined, true, true]);
      await next.callOffStarts([id]);
      expect([fake.calls.filter((call) => call === "stop f1").length, !!record().deleted_at]).toEqual([2, true]);
    });
  });

  describe("Remove on an agent without words (`removeStart`)", () => {
    async function begun() {
      const world = setup();
      const { store, project, launch } = world;
      const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
      const prepared = await launch.prepare(target, { name: "One", body: "One.", resolveProject: async () => project });
      const { id } = store.startPersonThread({ project_id: project.id, body: "One.", to: prepared.to, idempotency_key: "send-1", launch: prepared.launch }).message;
      launch.begin(store.message(id)!);
      await until(() => !!store.message(id)!.launch!.session_ref);
      return { ...world, id, listed: () => !store.message(id)!.launch!.deleted_at };
    }

    test("one that never connected may still run: it is stopped, and stays listed when it would not stop", async () => {
      const { clock, fake, launch, id, listed } = await begun();
      clock.now += INBOX_RUN_START_GRACE_MS + 1_000;
      expect(await launch.runOf(id)).toMatchObject({ state: "failed" });
      fake.faults.stopFails = "It would not stop.";
      expect(await launch.removeStart(id).then(() => "removed", (e) => e.code)).toBe("close_failed");
      expect(listed()).toBe(true);
      delete fake.faults.stopFails;
      await launch.removeStart(id);
      expect(listed()).toBe(false);
    });

    test("the Inbox ends during the stop: started again it lists the agent, and Remove stops it", async () => {
      const { fake, launch, restart, id, listed } = await begun();
      const stops = () => fake.calls.filter((call) => call === "stop f1").length;
      fake.faults.gate = new Promise(() => {});
      void launch.removeStart(id);
      await until(() => stops() === 1);
      launch.stop();
      fake.faults.gate = null;
      const next = restart();
      await until(listed);
      await next.removeStart(id);
      expect([stops(), listed()]).toEqual([2, false]);
    });
  });

  describe("a row's Session ended is about the session it names", () => {
    const pickOf = (key: string, kind: InboxQuestion["kind"], prompt: string, label: string) => ({ v: 1 as const, key, kind, prompt, selected: [label] });
    const question = (prompt: string, labels: string[]) => `:::question\n${prompt}\n${labels.map((label) => `- ${label}`).join("\n")}\n:::`;
    /** A launch that started as L and stopped; `ended` are the sessions read as not there. */
    async function stopped() {
      const world = setup();
      const { store, clock, project, fake, launch } = world;
      const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
      const prepared = await launch.prepare(target, { name: "One", body: "One.", resolveProject: async () => project });
      const root = store.startPersonThread({ project_id: project.id, body: "One.", to: prepared.to, idempotency_key: "send-1", launch: prepared.launch }).message;
      launch.begin(root);
      await until(() => !!store.message(root.id)!.launch!.session_ref);
      const L = store.message(root.id)!.to!.session;
      fake.poll(L, false, clock.now);
      store.recordDelivery(root.id, { host: FAKE, session: L });
      await fake.host.stop("f1");
      clock.now += INBOX_RUN_START_GRACE_MS * 2;
      const ended = new Set<string>([L]);
      store.setDeliveryPresence({ connection: () => null, askerLive: (session) => !ended.has(session), launchResumes: (threadId, session) => launch.resumes(threadId, session) });
      const agent = (session: string) => ({ kind: "agent" as const, host: FAKE, session, name: "Fake Agent" });
      const says = (body: string, session: string, replyTo: string, key: string) => store.sendMessage({ project_id: project.id, author: agent(session), body, reply_to: replyTo, wakes: true, idempotency_key: key }).message;
      const pick = (messageId: string, label: string) => {
        const q = store.questionsOf(messageId)[0]!;
        store.savePicks(messageId, [{ key: q.key, revision: q.revision, answer: pickOf(q.key, q.kind, q.prompt, label) }]);
      };
      return { ...world, root, L, ended, says, pick, mark: () => store.listRow(root.id)!.session_ended };
    }

    test("the stopped launched session asked and is answered, though a live agent wrote last: not ended", async () => {
      const w = await stopped();
      const asked = w.says(question("Which?", ["One", "Two"]), w.L, w.root.id, "a1");
      const later = w.says("Tagged in.", "ses_t", asked.id, "a2");
      w.pick(asked.id, "One");
      w.store.sendReply(later.id, { words: "Go on.", idempotency_key: "k1" });
      expect(w.mark()).toBeUndefined();
    });

    test("another agent asked and ended, though the stopped launched session wrote last: ended", async () => {
      const w = await stopped();
      w.ended.add("ses_t");
      const asked = w.says(question("Which?", ["One", "Two"]), "ses_t", w.root.id, "a1");
      const later = w.says("Noted.", w.L, asked.id, "a2");
      w.pick(asked.id, "One");
      w.store.sendReply(later.id, { words: "Go on.", idempotency_key: "k1" });
      expect(w.mark()).toBe(true);
    });

    test("a reply aimed at another session that ended: ended, while the launched session stays stopped", async () => {
      const w = await stopped();
      const said = w.says("Done.", w.L, w.root.id, "a1");
      w.ended.add("ses_c");
      w.store.sendReply(said.id, { words: "For you.", idempotency_key: "k1", to: { host: FAKE, session: "ses_c" } });
      expect(w.mark()).toBe(true);
    });

    test("a reply waiting on the stopped launched session: not ended; its launch deleted: ended", async () => {
      const w = await stopped();
      const said = w.says("Done.", w.L, w.root.id, "a1");
      expect(w.mark()).toBeUndefined();
      w.store.sendReply(said.id, { words: "Go on.", idempotency_key: "k1" });
      expect(w.mark()).toBeUndefined();
      await w.post(w.root.launch!.id, "delete");
      expect(w.launch.resumes(w.root.id, w.L)).toBe(false);
      expect(w.mark()).toBe(true);
    });
  });

  test("only the session the launch started reads by its launch: a root moved to another session reads as that session", async () => {
    const { store, project, fake, launch } = setup();
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "One", body: "One.", resolveProject: async () => project });
    fake.host.start = async () => ({ ok: false, code: "missing", text: "Not installed." });
    const failed = store.startPersonThread({ project_id: project.id, body: "One.", to: prepared.to, idempotency_key: "send-1", launch: prepared.launch }).message;
    launch.begin(failed);
    await until(() => !!store.message(failed.id)!.launch!.error);
    const placeholder = store.message(failed.id)!.to!.session;
    expect(launch.gone(failed.id, placeholder)).toBe(true);
    store.readdressMessage(failed.id, { host: FAKE, session: "ses_c" });
    expect(launch.gone(failed.id, "ses_c")).toBe(false);
    expect(launch.resumes(failed.id, "ses_c")).toBe(false);
  });

  test("a started root moved away: the session it started still reads by its launch, the one it moved to does not", async () => {
    const { store, project, fake, launch } = setup();
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "One", body: "One.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "One.", to: prepared.to, idempotency_key: "send-1", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => !!store.message(root.id)!.launch!.session_ref);
    const L = store.message(root.id)!.to!.session;
    expect(store.message(root.id)!.launch!.session).toBe(L);
    fake.poll(L, false, Date.now());
    store.readdressMessage(root.id, { host: FAKE, session: "ses_c" });
    expect(launch.resumes(root.id, L)).toBe(true);
    expect(launch.resumes(root.id, "ses_c")).toBe(false);
  });

  test("a scratch launch's Delete purges its folder through its host", async () => {
    const { store, fake, launch, post } = setup();
    const target = launch.target({ launch: { agent: FAKE, scratch: true } })!;
    const prepared = await launch.prepare(target, { name: "Try a thing", body: "Try a thing.", resolveProject: async (folder) => store.ensureProject({ name: "try-a-thing", root: folder }) });
    const root = store.startPersonThread({ project_id: prepared.project.id, body: "Try a thing.", to: prepared.to, idempotency_key: "send-scratch", thread_name: "Try a thing", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");

    expect(await (await post(prepared.launch.id, "delete"))!.json()).toEqual({ ok: true, scratch_removed: true });
    expect(fake.calls).toEqual(["start Try a thing", "stop f1", "remove f1", "withdrawAll f1", `purge ${prepared.launch.folder}`]);
    expect(existsSync(prepared.launch.folder)).toBe(false);
  });

  test("a launch whose agent has no host here: no line, skipped by the sweep, launch_not_found on its routes", async () => {
    const { store, project, launch, post } = setup();
    const record: InboxLaunchRecord = { id: "lch_01J00000000000000000000000", agent: "gone-agent" as InboxLaunchAgent, session_ref: "g1", folder: project.root, scratch: false, started_at: new Date(Date.now() - INBOX_RUN_START_GRACE_MS * 2).toISOString() };
    const root = store.startPersonThread({ project_id: project.id, body: "Hello.", to: { host: "gone-agent", session: "session-g1" }, idempotency_key: "send-gone", launch: record }).message;

    expect(await launch.runOf(root.id)).toBeNull();
    // Nothing here can start it again, so a reply to it does not read as doing so.
    expect(launch.resumes(root.id, "session-g1")).toBe(false);
    expect(launch.attachOf(root.id)).toBeNull();
    expect(launch.signature()).toBe(`${record.id}:-`);
    expect(() => launch.sweep(true)).not.toThrow();
    for (const action of ["stop", "open", "delete", "retry"]) await expect(post(record.id, action)).rejects.toMatchObject({ code: "launch_not_found" });
    const hook = new Request(`http://127.0.0.1/api/inbox/launch/${record.id}/permission`, { method: "POST", body: "{}" });
    await expect(launch.permissionRoute(hook, `/api/inbox/launch/${record.id}/permission`)).rejects.toMatchObject({ code: "launch_not_found" });
    // A Send naming it is refused before anything is written.
    expect(() => launch.target({ launch: { agent: "gone-agent", project_id: project.id } })).toThrow(/to\.launch/);
  });
});

describe("a host whose plugin a project's own settings turn on (#3065)", () => {
  /** Off for the machine; on only in a check that names `project.root`. Records each check's folders. */
  const onlyInProject = (asked: (readonly string[] | undefined)[], projectRoot: () => string) => (host: LaunchHost) => {
    host.available = async (folders) => {
      asked.push(folders);
      return folders?.includes(projectRoot()) ? { ok: true, version: "1.0.0" } : { ok: false, missing: false, reason: "its plugin is off", code: "plugin_off" };
    };
  };

  test("To offers it, Send in that project starts it with the project's folder checked, and a scratch Send is still refused", async () => {
    const asked: (readonly string[] | undefined)[] = [];
    let projectRoot = "";
    // Home is the temp root, so the project is a folder in home (a project on another drive is never read for this).
    const { project, launch } = setup({ homeDir: (_home, root) => root, adapt: onlyInProject(asked, () => projectRoot) });
    projectRoot = project.root;

    const block = (await launch.composeBlock())!;
    expect(block.agents.map((a) => a.agent)).toEqual([FAKE]);
    expect((block.not_ready ?? []).map((row) => row.agent)).not.toContain(FAKE);
    expect(asked).toContainEqual([project.root]);

    asked.length = 0;
    const prepared = await launch.prepare(launch.target({ launch: { agent: FAKE, project_id: project.id } })!, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    expect(prepared.launch.folder).toBe(project.root);
    expect(asked).toEqual([[project.root]]);

    await expect(launch.prepare(launch.target({ launch: { agent: FAKE, scratch: true } })!, { name: "Scratch", body: "Scratch.", resolveProject: async () => project })).rejects.toMatchObject({ code: "agent_unavailable" });
  });
});

describe("a host too old for the plugin that carries its messages (held)", () => {
  const tooOld = (host: LaunchHost) => {
    host.available = async () => ({ ok: false, missing: false, reason: "Fake Agent 2.1.280 is older than 2.1.314", code: "too_old", held: { version: "2.1.280", needs: "2.1.314" } });
  };

  test("not among the agents anything starts, its facts in not_ready with this Inbox's release, and a Send is refused", async () => {
    const { project, launch } = setup({ adapt: tooOld, version: "0.29.9" });
    const block = (await launch.composeBlock())!;
    expect(block.agents).toEqual([]);
    expect(block.not_ready).toContainEqual({ agent: FAKE, name: "Fake Agent", code: "too_old", held: { version: "2.1.280", needs: "2.1.314", plannotator: "0.29.9" } });
    await expect(launch.prepare(launch.target({ launch: { agent: FAKE, project_id: project.id } })!, { name: "Tidy", body: "Tidy.", resolveProject: async () => project })).rejects.toMatchObject({
      code: "agent_unavailable",
      message: "Fake Agent can't be started here: Fake Agent 2.1.280 is older than 2.1.314. Nothing was sent.",
    });
  });

  test("a plain too_old (launch's own floor) carries no held facts", async () => {
    const { launch } = setup({
      adapt: (host) => {
        host.available = async () => ({ ok: false, missing: false, reason: "too old", code: "too_old" });
      },
    });
    const row = (await launch.composeBlock())!.not_ready?.find((n) => n.agent === FAKE);
    expect(row).toEqual({ agent: FAKE, name: "Fake Agent", code: "too_old" });
  });
});

test("a stopped process's background job cannot reappear when a reply restarts its session", async () => {
  const KEY = "k".repeat(64);
  const t = setup({ adapt: (host) => void (host.permissions = (context) => createLaunchPermissions({ ...context, holdMs: 0 })) });
  const { store, clock, project, fake, launch } = t;
  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
  const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
  launch.begin(root);
  await until(() => store.message(root.id)!.launch!.session_ref === "f1");
  fake.poll("session-f1", true, clock.now);
  store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
  await launch.runOf(root.id);
  clock.now += 1_000;
  fake.poll("session-f1", false, clock.now);
  mkdirSync(join(store.dir, "launch", prepared.launch.id), { recursive: true });
  writeFileSync(join(store.dir, "launch", prepared.launch.id, "settings.json"), JSON.stringify({ env: { PLANNOTATOR_LAUNCH_KEY: KEY } }));
  const path = `/api/inbox/launch/${prepared.launch.id}/waiting`;
  const say = async (key: string, jobs: object[]) => (await launch.waitingRoute(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify({ key, jobs }) }), path))!.status;
  const waiting = () => launch.decorateLaunched({ thread_id: root.thread_id, resolved_at: null, delivery: null } as unknown as InboxListRow).waiting_on?.what;
  expect(await say(KEY, [{ id: "b1", what: "Old build" }])).toBe(200);
  expect(waiting()).toBe("Old build");
  const answer = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "Started.", reply_to: root.id, idempotency_key: "answer" }).message;
  expect((await t.post(prepared.launch.id, "stop"))!.status).toBe(200);
  expect(waiting()).toBeUndefined();
  clock.now += 1_000;
  const { reply } = store.sendReply(answer.id, { words: "Continue.", idempotency_key: "reply" });
  await until(() => fake.calls.includes("resume f1"));
  store.recordDelivery(reply.id, { host: FAKE, session: "session-f1" });
  fake.poll("session-f1", true, clock.now);
  expect((await launch.runOf(root.id))?.state).toBe("working");
  clock.now += 1_000;
  fake.poll("session-f1", false, clock.now);
  expect(await launch.runOf(root.id)).toBeNull();
  expect(waiting()).toBeUndefined();
});

test("the Stop hook's route: the launch's own key only; its list shows on the row at rest, an empty one clears it", async () => {
  const KEY = "k".repeat(64);
  const t = setup({ adapt: (host) => void (host.permissions = (context) => createLaunchPermissions({ ...context, holdMs: 0 })) });
  const { store, clock, project, fake, launch } = t;
  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
  const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
  launch.begin(root);
  await until(() => store.message(root.id)!.launch!.session_ref === "f1");
  fake.poll("session-f1", true, clock.now);
  store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
  await launch.runOf(root.id);
  clock.now += 1_000;
  fake.poll("session-f1", false, clock.now);
  mkdirSync(join(store.dir, "launch", prepared.launch.id), { recursive: true });
  writeFileSync(join(store.dir, "launch", prepared.launch.id, "settings.json"), JSON.stringify({ env: { PLANNOTATOR_LAUNCH_KEY: KEY } }));
  const path = `/api/inbox/launch/${prepared.launch.id}/waiting`;
  const say = async (key: string, jobs: object[]) => (await launch.waitingRoute(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify({ key, jobs }) }), path))!.status;
  const waiting = () => launch.decorateLaunched({ thread_id: root.thread_id, resolved_at: null, delivery: null } as never).waiting_on?.what;
  expect(await say("x".repeat(64), [{ id: "b1", what: "Run the tests" }])).toBe(403);
  expect(waiting()).toBeUndefined();
  expect(await say(KEY, [{ id: "b1", what: "Run the tests" }])).toBe(200);
  expect(waiting()).toBe("Run the tests");
  expect(await say(KEY, [])).toBe(200);
  expect(waiting()).toBeUndefined();
});

// The Claude Code mod answers a removal-check prompt itself only when the Inbox's own record says so: env values alone
// can be set by a repo's settings or an .envrc, and the launch's settings file is the session's own to write.
test("the skip-rm-prompts route: only an agent the person started with full permissions, asked by that very session with the launch's own key; the switch as the launch's record has it, never its settings file", async () => {
  const KEY = "k".repeat(64);
  const t = setup({ adapt: (host) => void (host.permissions = (context) => createLaunchPermissions({ ...context, holdMs: 0 })) });
  const { store, project, launch } = t;
  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
  const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: { ...prepared.launch, full_permissions: true } }).message;
  const id = prepared.launch.id;
  const session = prepared.to.session;
  const file = (env: Record<string, string>) => {
    mkdirSync(join(store.dir, "launch", id), { recursive: true });
    writeFileSync(join(store.dir, "launch", id, "settings.json"), JSON.stringify({ env: { PLANNOTATOR_LAUNCH_KEY: KEY, ...env } }));
  };
  const path = `/api/inbox/launch/${id}/skip-rm-prompts`;
  const ask = async (key: string, at = path, method = "POST", engine = launch, from: unknown = session) => {
    const response = await engine.skipRmPromptsRoute(new Request(`http://127.0.0.1${at}`, { method, ...(method === "POST" ? { body: JSON.stringify({ key, session: from }) } : {}) }), at);
    return response ? { status: response.status, body: await response.json() } : null;
  };
  const OFF = { status: 200, body: { skip_rm_prompts: false } };
  const ON = { status: 200, body: { skip_rm_prompts: true } };
  // The agent runs as the person and can write its launch's file: what it puts there turns nothing on.
  for (const value of ["", "0", "1", id]) {
    file({ PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS: value });
    expect(await ask(KEY)).toEqual(OFF);
  }
  // The Inbox keeps the switch on the launch's record (the host says it at each start and restart).
  t.context().skipRmPrompts!(id, true);
  expect(store.message(root.id)!.launch!.skip_rm_prompts).toBe(true);
  expect(await ask(KEY)).toEqual(ON);
  file({ PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS: "0" });
  expect(await ask(KEY)).toEqual(ON);
  // Another session that holds this launch's file and key (one the agent starts itself), or one that does not say who it is.
  for (const from of ["ses-another", "", null]) expect(await ask(KEY, path, "POST", launch, from)).toEqual(OFF);
  // Kept over an Inbox restart, from the store.
  expect(await ask(KEY, path, "POST", t.restart())).toEqual(ON);
  expect((await ask("x".repeat(64)))!.status).toBe(403);
  expect((await ask(""))!.status).toBe(403);
  const other = "/api/inbox/launch/lch_01J00000000000000000000001/skip-rm-prompts";
  expect((await ask(KEY, other))!.status).toBe(403);
  expect(await ask(KEY, path, "GET")).toBeNull();
  expect(await ask(KEY, `/api/inbox/launch/${id}/waiting`)).toBeNull();
  // Turned off at a restart: off at once, and gone from the record.
  t.context().skipRmPrompts!(id, false);
  expect(store.message(root.id)!.launch!.skip_rm_prompts).toBeUndefined();
  expect(await ask(KEY)).toEqual(OFF);
  // The same switch and the same call for an agent started without full permissions, whatever mode it is in by now.
  const asked = await launch.prepare(target, { name: "Asks", body: "Asks.", resolveProject: async () => project });
  store.startPersonThread({ project_id: project.id, body: "Asks.", to: asked.to, idempotency_key: "send-2", thread_name: "Asks", launch: { ...asked.launch, bypass_available: true } });
  const plain = asked.launch.id;
  mkdirSync(join(store.dir, "launch", plain), { recursive: true });
  writeFileSync(join(store.dir, "launch", plain, "settings.json"), JSON.stringify({ env: { PLANNOTATOR_LAUNCH_KEY: KEY } }));
  t.context().skipRmPrompts!(plain, true);
  expect(await ask(KEY, `/api/inbox/launch/${plain}/skip-rm-prompts`, "POST", launch, asked.to.session)).toEqual(OFF);
  // Another launch's id says nothing of this one's record.
  t.context().skipRmPrompts!("lch_01J00000000000000000000001", true);
  expect(await ask(KEY)).toEqual(OFF);
});

describe("an answered permission question, with a host that lists its own prompt", () => {
  const KEY = "k".repeat(64);
  const WAITING = { status: "waiting", state: "running", waitingFor: "permission prompt" };

  /** Claude Code's permission transport on the engine, its hook played by hand; the host says the session waits on a prompt throughout. */
  async function waitingOnTheCard() {
    const view = { reads: 0 };
    const t = setup({
      adapt: (host) => {
        host.permissions = (context) => createLaunchPermissions({ ...context, holdMs: 0 });
        host.sessions = async () => (view.reads++, () => WAITING);
      },
    });
    const { store, clock, project, fake, launch } = t;
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    fake.poll("session-f1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
    const launchId = prepared.launch.id;
    mkdirSync(join(store.dir, "launch", launchId), { recursive: true });
    writeFileSync(join(store.dir, "launch", launchId, "settings.json"), JSON.stringify({ env: { PLANNOTATOR_LAUNCH_KEY: KEY } }));
    const event = { session_id: "session-f1", cwd: "/work", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "rm -rf dist" }, permission_suggestions: [] };
    /** One call of the hook's long poll. */
    const hook = async (extra: Record<string, unknown>) => {
      const path = `/api/inbox/launch/${launchId}/permission`;
      const response = await launch.permissionRoute(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify({ key: KEY, event, ...extra }) }), path);
      return (await response!.json()) as { status: string; message_id: string };
    };
    const { message_id: asked } = await hook({ request_id: "req-00000001" });
    // The host's read: the session waits on the prompt the card asks.
    expect((await launch.runOf(root.id))!.state).toBe("waiting_answer");
    expect(view.reads).toBe(1);
    clock.now += 1_000;
    /** The person's answer, the window's way: the pick, then the Send. */
    const deny = () => {
      const question = store.questionsOf(asked)[0]!;
      const picked = { v: 1 as const, key: question.key, kind: "single" as const, prompt: question.prompt, selected: ["Deny"] };
      const saved = store.savePicks(asked, [{ key: question.key, revision: question.revision, answer: picked }], { unsentOnly: true });
      store.sendReply(asked, { idempotency_key: "answer-1", questions: [{ key: question.key, revision: saved[0]!.revision }] });
    };
    const line = async () => (await launch.runOf(root.id))!.state;
    return { ...t, view, asked, hook, deny, line };
  }

  test("from the answer on, the host's read of that prompt never says the session waits on one, even before the hook has taken the answer", async () => {
    const { clock, asked, hook, deny, line } = await waitingOnTheCard();
    deny();
    // The hook's next look is up to 200 ms away (longer when it is between calls).
    expect(await line()).toBe("working");
    clock.now += 200;
    expect(await hook({ message_id: asked })).toMatchObject({ status: "decided" });
    expect(await line()).toBe("working");
    clock.now += ANSWER_SETTLE_MS - 1;
    expect(await line()).toBe("working");
    // Settled: a new read, and it still lists a prompt, so the session really waits on its own dialog.
    clock.now += 1;
    expect(await line()).toBe("waiting_terminal");
  });

  test("a hook that never takes the answer: once settled, one read says where the session is, with no wait for the host's usual 10 s", async () => {
    const { clock, view, deny, line } = await waitingOnTheCard();
    deny();
    expect(await line()).toBe("working");
    clock.now += ANSWER_SETTLE_MS;
    expect(await line()).toBe("waiting_terminal");
    expect(view.reads).toBe(2);
  });
});

describe("opening a launched thread never waits on the host's slow read (#4207)", () => {
  const WAITING = { status: "waiting", state: "running", waitingFor: "permission prompt" };
  const WORKING = { status: "busy", state: "running", waitingFor: null };

  /** A launched session at work, on a host whose every read waits until the test answers it (`reads`), as a hung `claude agents --json` would. */
  async function hungHost(options: { restartedWithCheckHung?: boolean } = {}) {
    const reads: ((sessions: (ref: string) => typeof WAITING | typeof WORKING) => void)[] = [];
    const changes = { count: 0 };
    const t = setup({
      adapt: (host) => {
        host.sessions = () => new Promise((done) => reads.push(done));
      },
      onChange: () => changes.count++,
    });
    const { store, clock, project, fake } = t;
    let launch = t.launch;
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-hung", thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    fake.poll("session-f1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
    if (options.restartedWithCheckHung) {
      // The Inbox started again, and the agent's own check (`available`) now hangs too: nothing is known of the host.
      fake.host.available = () => new Promise(() => {});
      launch = t.restart();
      fake.poll("session-f1", true, clock.now);
    }
    /** The thread read's run line and how long it took (ms). */
    const timed = async () => {
      const started = performance.now();
      const run = await launch.runOf(root.id, true);
      return { state: run?.state ?? null, ms: performance.now() - started };
    };
    return { ...t, reads, changes, timed };
  }

  test("with a last answer, the read answers from it at once; the late answer reaches the window and the next read shows it", async () => {
    const { clock, reads, changes, timed } = await hungHost();
    // The first read ever has nothing to draw from: it waits, but only briefly.
    const first = await timed();
    expect(first.state).toBe("working");
    expect(first.ms).toBeLessThan(RUN_FIRST_READ_WAIT_MS + 1_000);
    expect(reads).toHaveLength(1);
    let before = changes.count;
    reads[0]!(() => WAITING);
    await until(() => changes.count > before);
    expect((await timed()).state).toBe("waiting_terminal");

    // Ten seconds on, the host's answer is stale and its next read hangs: the thread still opens at once, from the last answer.
    clock.now += 10_001;
    const stale = await timed();
    expect(stale.state).toBe("waiting_terminal");
    expect(stale.ms).toBeLessThan(RUN_FIRST_READ_WAIT_MS);
    expect(reads).toHaveLength(2);
    // A second open meanwhile starts no second read.
    expect((await timed()).ms).toBeLessThan(RUN_FIRST_READ_WAIT_MS);
    expect(reads).toHaveLength(2);
    // The read lands late: the engine says so (the window's `event: deliveries`), and the next read draws the new answer.
    before = changes.count;
    reads[1]!(() => WORKING);
    await until(() => changes.count > before);
    expect((await timed()).state).toBe("working");
    expect(reads).toHaveLength(2);
  });

  test("a host never read yet, whose check and read both hang, holds the read no longer than the bound; the late answer still lands", async () => {
    const { reads, changes, timed } = await hungHost({ restartedWithCheckHung: true });
    const first = await timed();
    expect(first.state).toBe("working");
    expect(first.ms).toBeGreaterThanOrEqual(RUN_FIRST_READ_WAIT_MS - 50);
    expect(first.ms).toBeLessThan(RUN_FIRST_READ_WAIT_MS + 1_000);
    const before = changes.count;
    reads[0]!(() => WAITING);
    await until(() => changes.count > before);
    const next = await timed();
    expect(next.state).toBe("waiting_terminal");
    expect(next.ms).toBeLessThan(RUN_FIRST_READ_WAIT_MS);
  });
});

describe("Trust folder (`trustOffer`)", () => {
  /** A launch whose start was refused for trust, and an offer that counts its writes and starts the host trusting. */
  async function refused(options: { atHome?: boolean; homeDir?: (home: string, root: string) => string } = {}) {
    const world = setup(options.homeDir ? { homeDir: options.homeDir } : {});
    const { store, fake, launch } = world;
    const project = options.atHome ? store.ensureProject({ name: "home", root: world.home }) : world.project;
    fake.faults.untrusted = true;
    const accepts = { count: 0 };
    fake.faults.offer = offerOf("This folder has 1 hook that will run once you trust it.", async () => {
      accepts.count += 1;
      await fake.faults.gate;
      fake.faults.untrusted = false;
    });
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-trust", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.error?.code === "untrusted");
    return { ...world, root, id: prepared.launch.id, accepts };
  }
  const startsOf = (calls: string[]) => calls.filter((call) => call.startsWith("start ")).length;
  const refusal = (promise: Promise<Response | null>) => promise.then(() => null, (error: { code?: string; message?: string }) => error);

  test("one click saves the trust, then starts the launch; the kept message goes to the new session with no second click", async () => {
    const { store, fake, post, root, id, accepts } = await refused();
    expect(startsOf(fake.calls)).toBe(1);
    expect((await post(id, "trust"))!.status).toBe(200);
    expect(accepts.count).toBe(1);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    expect(startsOf(fake.calls)).toBe(2);
    expect(store.message(root.id)!.to).toEqual({ host: FAKE, session: "session-f1" });
    expect(store.message(root.id)!.launch!.error ?? null).toBeNull();
  });

  test("a double click saves once and starts once; a click from a stale window after that does nothing", async () => {
    const { store, fake, post, root, id, accepts } = await refused();
    let open = () => {};
    fake.faults.gate = new Promise((done) => (open = done));
    const clicks = [post(id, "trust"), post(id, "trust")];
    await Bun.sleep(10);
    // Try again during the write would be a second start.
    expect(await refusal(post(id, "retry"))).toMatchObject({ code: "validation_error" });
    open();
    const answers = await Promise.all(clicks.map(async (click) => (await click)!.json()));
    expect(answers[0]).toEqual(answers[1]);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    expect((await post(id, "trust"))!.status).toBe(200);
    await Bun.sleep(20);
    expect(accepts.count).toBe(1);
    expect(startsOf(fake.calls)).toBe(2);
  });

  test("a folder that changed after the line was read: nothing is saved or started, the answer has the new line, and a click on it goes through", async () => {
    const { store, fake, post, root, id, accepts } = await refused();
    const read = fake.faults.offer!.read().warning;
    const fresh = "This folder has 2 hooks that will run once you trust it.";
    fake.faults.offer = offerOf(fresh, fake.faults.offer!.accept);
    const refused1 = await refusal(post(id, "trust", "local", read));
    expect(refused1).toMatchObject({ code: "trust_warning_changed" });
    expect(refused1!.message).toContain(fresh);
    // A window that sent no line read none.
    expect(await refusal(post(id, "trust", "local", null))).toMatchObject({ code: "trust_warning_changed" });
    expect(accepts.count).toBe(0);
    expect(startsOf(fake.calls)).toBe(1);
    expect((await post(id, "trust", "local", fresh))!.status).toBe(200);
    expect(accepts.count).toBe(1);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
  });

  test("a failed write says why; the message stays kept, nothing starts, and the button can be pressed again", async () => {
    const { store, fake, post, launch, root, id } = await refused();
    const before = store.message(root.id)!;
    const offer = fake.faults.offer!;
    fake.faults.offer = offerOf(null, async () => {
      throw new Error("Could not update ~/.claude.json: it is not plain JSON. Nothing was changed.");
    });
    expect(await refusal(post(id, "trust"))).toMatchObject({ code: "trust_failed", message: "Could not update ~/.claude.json: it is not plain JSON. Nothing was changed." });
    expect(startsOf(fake.calls)).toBe(1);
    expect(store.message(root.id)).toEqual(before);
    expect(await launch.runOf(root.id, true)).toMatchObject({ state: "failed", untrusted: true, trust: { warning: null } });
    fake.faults.offer = offer;
    await post(id, "trust");
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
  });

  test("an agent's read has no offer; the owner over the tailnet clicks like the window", async () => {
    const { store, post, launch, root, id, accepts } = await refused();
    expect((await launch.runOf(root.id, false))!.trust).toBeUndefined();
    expect(accepts.count).toBe(0);
    expect((await launch.runOf(root.id, true))!.trust).toEqual({ warning: "This folder has 1 hook that will run once you trust it." });
    expect((await post(id, "trust", "tailnet"))!.status).toBe(200);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
  });

  test("Open in Terminal of a start that has no session is this computer's: over the tailnet it is refused", async () => {
    const { post, id } = await refused();
    const answer = (await post(id, "open", "tailnet"))!;
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ code: "owner_only" });
  });

  test("the owner's window alone: an agent's bare local call, with or without this run's session, saves nothing and starts nothing", async () => {
    const { fake, launch, id, accepts } = await refused();
    const warning = fake.faults.offer!.read().warning;
    const bare = (headers: Record<string, string>, body: Record<string, unknown>) =>
      launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/trust`, { method: "POST", headers, body: JSON.stringify({ warning, ...body }) }), `/api/inbox/launch/${id}/trust`, "local");
    for (const answer of [await bare({}, { serverSession: "srv" }), await bare({}, {}), await bare({ Origin: "http://127.0.0.1", Host: "127.0.0.1" }, {}), await bare({ Origin: "http://other.example", Host: "127.0.0.1" }, { serverSession: "srv" })]) {
      expect(answer!.status).toBe(403);
      expect(((await answer!.json()) as { code: string }).code).toBe("window_only");
    }
    expect(accepts.count).toBe(0);
    expect(startsOf(fake.calls)).toBe(1);
  });

  test("a restart refused for trust goes through resume, not a new start", async () => {
    const { store, clock, project, fake, launch, post } = setup();
    const accepts = { count: 0 };
    fake.faults.offer = offerOf(null, async () => {
      accepts.count += 1;
      fake.faults.resumeUntrusted = false;
    });
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-respawn", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    fake.poll("session-f1", false, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
    const answer = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "Done.", reply_to: root.id, idempotency_key: "answer-respawn" }).message;
    await post(prepared.launch.id, "stop");
    fake.faults.resumeUntrusted = true;
    clock.now += 1_000;
    store.sendReply(answer.id, { words: "One more thing.", idempotency_key: "reply-respawn" });
    await until(() => fake.calls.includes("resume f1"));
    await Bun.sleep(10);
    clock.now += 120_000;
    expect(await launch.runOf(root.id, true)).toMatchObject({ state: "failed", untrusted: true, trust: { warning: null } });
    expect((await post(prepared.launch.id, "trust"))!.status).toBe(200);
    await until(() => fake.calls.filter((call) => call === "resume f1").length === 2);
    expect(accepts.count).toBe(1);
    expect(fake.calls.filter((call) => call.startsWith("start "))).toHaveLength(1);
  });

  test("deleted while the write waited: nothing starts", async () => {
    const { store, fake, post, root, id } = await refused();
    let open = () => {};
    fake.faults.gate = new Promise((done) => (open = done));
    const click = post(id, "trust");
    await Bun.sleep(10);
    fake.faults.gate = null;
    await post(id, "delete");
    open();
    expect((await click)!.status).toBe(200);
    await Bun.sleep(20);
    expect(startsOf(fake.calls)).toBe(1);
    expect(store.message(root.id)!.launch!.deleted_at).toBeTruthy();
  });

  test("the home folder spelled another way is still home: through a link to it, or with a trailing slash", async () => {
    const linked = (home: string, root: string) => {
      const link = join(root, "home-link");
      symlinkSync(home, link);
      return link;
    };
    for (const homeDir of [linked, (home: string) => `${home}/`]) {
      const { fake, launch, root } = await refused({ atHome: true, homeDir });
      fake.faults.offer = null;
      expect(await launch.runOf(root.id, false)).toMatchObject({ untrusted: true, home_folder: true });
    }
  });

  test("a folder the host can't trust (the home folder) shows no button and refuses the route", async () => {
    const { fake, post, launch, root, id } = await refused({ atHome: true });
    fake.faults.offer = null;
    expect((await launch.runOf(root.id, true))!.trust).toBeUndefined();
    // The how-to then says the home folder can't be trusted, for the window and an agent's read alike.
    expect(await launch.runOf(root.id, true)).toMatchObject({ untrusted: true, home_folder: true });
    expect(await launch.runOf(root.id, false)).toMatchObject({ untrusted: true, home_folder: true });
    expect(await refusal(post(id, "trust"))).toMatchObject({ code: "trust_failed" });
    expect(startsOf(fake.calls)).toBe(1);
  });
});

/**
 * Which how-to Claude Code's real host and the engine pick for a start refused for trust (`RunLine` turns the flags into
 * words: packages/inbox/runTrustHowto.test.tsx). The failure this catches: a folder whose trust would land on home, or
 * `/`, told to run Claude Code there, which would trust all of home (or `/`); or anyone else losing the words that help them.
 */
describe("the trust how-to, from Claude Code's own trust key", () => {
  const LAUNCH_ID = "lch_0123456789ABCDEFGHJKMNPQRS";
  /** A launch of Claude Code in the folder `folderOf` names, refused for trust. An empty `.git` folder is enough: the key only looks for one. */
  async function refusedIn(folderOf: (home: string, root: string) => string, options: { homeDir?: (home: string, root: string) => string; scratch?: boolean } = {}) {
    const world = setup(options.homeDir ? { homeDir: options.homeDir } : {});
    const folder = folderOf(world.home, dirname(world.home));
    const at = new Date(world.clock.now).toISOString();
    const project = world.store.ensureProject({ name: "here", root: folder });
    const record = { id: LAUNCH_ID, agent: "claude-code", session_ref: null, folder, scratch: options.scratch === true, started_at: at } as const;
    const root = world.store.startPersonThread({ project_id: project.id, body: "Tidy.", to: { host: "claude-code", session: `launch:${LAUNCH_ID}` }, idempotency_key: "howto", launch: record }).message;
    world.store.settleLaunch(root.id, { error: { code: "untrusted", text: `${folder} isn't a trusted folder yet.`, at } });
    const run = await world.launch.runOf(root.id, true);
    // An agent's read has the same sentence: the how-to is about the folder, not who is reading.
    const guest = await world.launch.runOf(root.id, false);
    if (!run?.trust) expect([guest?.trust_covers_home, guest?.home_folder]).toEqual([run?.trust_covers_home, run?.home_folder]);
    return { untrusted: run?.untrusted, trust: run?.trust, covers: run?.trust_covers_home, home: run?.home_folder };
  }
  const homeRepo = (home: string) => mkdirSync(join(home, ".git"));
  const inside = (home: string, ...parts: string[]) => {
    const folder = join(home, ...parts);
    mkdirSync(folder, { recursive: true });
    return folder;
  };
  const linkTo = (home: string, root: string) => {
    const link = join(root, "home-link");
    symlinkSync(home, link);
    return link;
  };
  const COVERS_HOME = { untrusted: true, trust: undefined, covers: true, home: undefined };
  const HOME_SENTENCE = { untrusted: true, trust: undefined, covers: undefined, home: true };
  const RUN_IT_THERE = { untrusted: true, trust: undefined, covers: undefined, home: undefined };

  test("a folder with no repo of its own under a repo rooted at home, and home itself in that repo", async () => {
    expect(await refusedIn((home) => (homeRepo(home), inside(home, "projects", "foo")))).toEqual(COVERS_HOME);
    // Home in that repo carries both flags: a window from before the new one keeps its home sentence, never "run it here".
    expect(await refusedIn((home) => (homeRepo(home), home))).toEqual({ ...COVERS_HOME, home: true });
  });

  test("the file-system root", async () => {
    expect(await refusedIn(() => "/")).toEqual(COVERS_HOME);
  });

  test("home named through a link, or with a trailing slash, still finds a repo rooted there", async () => {
    for (const homeDir of [linkTo, (home: string) => `${home}/`]) {
      expect(await refusedIn((home) => (homeRepo(home), inside(home, "projects", "foo")), { homeDir })).toEqual(COVERS_HOME);
    }
  });

  test("a scratch folder is judged by where its trust lands: the scratch root, under a repo rooted at home", async () => {
    expect(await refusedIn((home) => (homeRepo(home), inside(home, "scratch", "one")), { scratch: true })).toEqual(COVERS_HOME);
  });

  test("home with no repo keeps its own sentence, however home or the folder is spelled (samePlace)", async () => {
    expect(await refusedIn((home) => home)).toEqual(HOME_SENTENCE);
    expect(await refusedIn((home) => `${home}/`)).toEqual(HOME_SENTENCE);
    expect(await refusedIn(linkTo)).toEqual(HOME_SENTENCE);
    expect(await refusedIn((home) => home, { homeDir: (home) => `${home}/` })).toEqual(HOME_SENTENCE);
    expect(await refusedIn((home) => home, { homeDir: linkTo })).toEqual(HOME_SENTENCE);
  });

  test("a project with its own repo under a repo rooted at home gets the button, and no home sentence", async () => {
    const offered = await refusedIn((home) => {
      homeRepo(home);
      const folder = inside(home, "code", "ledger");
      mkdirSync(join(folder, ".git"));
      return folder;
    });
    expect(offered).toEqual({ untrusted: true, trust: { warning: null }, covers: undefined, home: undefined });
  });

  test("everyone else with no button keeps the words that help: a folder above home, and a scratch root at home with no repo", async () => {
    expect(await refusedIn((_home, root) => root)).toEqual(RUN_IT_THERE);
    expect(await refusedIn((home) => inside(home, "one"), { scratch: true })).toEqual(RUN_IT_THERE);
  });
});

describe("the Inbox list's Hide: what counts as an agent's new activity (attentionSince)", () => {
  const WAITING = { status: "waiting", state: "running", waitingFor: "permission prompt" };
  const WORKING = { status: "working", state: "running" };
  /** Past the host read's 10 s, so the next line reads the host again. */
  const STALE = 11_000;

  async function launched(waits: { now: boolean }) {
    const t = setup({ adapt: (host) => void (host.sessions = async () => () => (waits.now ? WAITING : WORKING)) });
    const { store, clock, project, fake, launch } = t;
    const prepared = await launch.prepare(launch.target({ launch: { agent: FAKE, project_id: project.id } })!, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    fake.poll("session-f1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-f1" });
    return { ...t, root: store.message(root.id)!, launchId: prepared.launch.id };
  }

  test("a Terminal prompt already there when the Inbox starts again is not new; one that begins after is", async () => {
    const waits = { now: false };
    const { clock, launch, root, restart } = await launched(waits);
    waits.now = true;
    clock.now += STALE;
    expect((await launch.runOf(root.id))!.state).toBe("waiting_terminal");
    expect(launch.attentionSince()(root.thread_id)).not.toBeNull();

    // A restart: the same prompt, first seen by this Inbox now, is not news.
    clock.now += 1_000;
    const again = restart();
    clock.now += STALE;
    expect((await again.runOf(root.id))!.state).toBe("waiting_terminal");
    expect(again.attentionSince()(root.thread_id)).toBeNull();

    // It answers, works, then asks again: that prompt is new.
    waits.now = false;
    clock.now += STALE;
    expect((await again.runOf(root.id))!.state).not.toBe("waiting_terminal");
    waits.now = true;
    clock.now += STALE;
    expect((await again.runOf(root.id))!.state).toBe("waiting_terminal");
    expect(again.attentionSince()(root.thread_id)).not.toBeNull();
  });

  test("the person's own Stop is not the agent's activity", async () => {
    const { launch, root, launchId, post } = await launched({ now: false });
    expect((await launch.runOf(root.id))!.state).not.toBe("stopped");
    await post(launchId, "stop");
    expect(await launch.runOf(root.id)).toMatchObject({ state: "stopped", stopped_by_person: true });
    expect(launch.attentionSince()(root.thread_id)).toBeNull();
  });
});

describe("each login read reaches the hosts", () => {
  test("a host with loginRead gets the whole env of every login read the engine makes", async () => {
    const seen: Record<string, string>[] = [];
    const t = setup({ adapt: (host) => Object.assign(host, { loginRead: (login: Record<string, string>) => seen.push({ ...login }) }) });
    await t.context().loginEnv();
    expect(t.logins.count).toBe(1);
    expect(seen).toEqual([{ HOME: t.home, PATH: "", FAKE_LOGIN: "yes" }]);
  });
});

describe("Settings → Agents' full permissions for agents other than Claude Code", () => {
  test("only once the person turned it on: never set is off for them, while Claude Code still follows the person's own bypass mode", () => {
    const of = (inboxLaunch: { fullPermissions?: boolean }) => launchSettingStartOf({ config: () => resolveInboxLaunch({ inboxLaunch }) });
    expect(of({})).toEqual({ full: false, ownMode: false, bypass: false });
    expect(of({ fullPermissions: false })).toEqual({ full: false, ownMode: false, bypass: false });
    expect(of({ fullPermissions: true })).toEqual({ full: true, ownMode: false, bypass: false });
    // Claude Code, the switch never set, its own settings in bypass mode: full, as before.
    expect(launchStartOf({ setting: null, defaultMode: "bypassPermissions", shellSkips: false, consent: true, disabled: false }).full).toBe(true);
  });
});

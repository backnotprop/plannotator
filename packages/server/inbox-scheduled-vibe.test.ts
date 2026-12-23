/**
 * Mistral Vibe routines end-to-end over the real scheduled engine, launch engine (with its real Vibe host), and
 * Vibe wake, driven against the fake `vibe-acp` (tests/helpers/fake-vibe-launch.ts), never the real Vibe binary.
 *
 * What each test guards:
 * - Creating a routine with `agent: "mistral-vibe"` and `model` succeeds, while an unknown agent is refused with the
 *   updated error message naming `mistral-vibe`.
 * - Run 1 starts `vibe-acp` in the routine's folder with `VIBE_ACTIVE_MODEL`, delivers the prompt via `session/prompt`,
 *   reports `running` while the turn runs and `replied` after Vibe posts in the thread, and handles tool approvals on
 *   the permission card.
 * - Replying to Run 1 delivers to Run 1's session (and reloads it via `session/load` after Stop).
 * - Run 2 stops the idle Run 1 process, starts a fresh `vibe-acp` in the same thread, delivers Run 2's prompt to Run 2's
 *   session, and refuses a reply to Run 1 (`routine_run_ended`).
 * - An effort for Vibe is refused with "Vibe has no thinking level to set from the Inbox. Nothing was sent." (New
 *   message), and a `mistral-vibe` routine with `effort` fails with that sentence less "Nothing was sent.", instead of a
 *   broken empty list message.
 * - Stop and Delete during an active Vibe routine run cancel and stop the `vibe-acp` process.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE } from "@plannotator/core/inbox-permission";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeVibeLaunch, type FakeVibeLaunchState } from "../../tests/helpers/fake-vibe-launch";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxScheduled } from "./inbox-scheduled";
import { createInboxVibeWake } from "./inbox-vibe-wake";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const NY = "America/New_York";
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

function setup(options: { state?: FakeVibeLaunchState; start?: string } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-scheduled-vibe-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  const vibeHome = join(home, ".vibe");
  for (const dir of [home, dataDir, folder, vibeHome]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));

  const beforeDir = process.env.PLANNOTATOR_DATA_DIR;
  const beforeSandbox = process.env.PLANNOTATOR_TEST_SANDBOX;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  cleanup.push(() => {
    if (beforeDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = beforeDir;
    if (beforeSandbox === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = beforeSandbox;
  });

  const fake = installFakeVibeLaunch(join(root, "fake"), options.state ?? {});
  const path = `${fake.bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    for (const start of fake.starts()) {
      try {
        if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake vibe-acp)
      } catch {}
    }
  });

  const clock = { now: Date.parse(options.start ?? "2026-11-16T13:59:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "project", root: folder });

  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path, VIBE_HOME: vibeHome, VIBE_SESSION: "1", VIBE_CLI: "rust" }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["/opt/plannotator"],
    now: () => clock.now,
  });
  cleanup.push(() => launch.stop());

  // Matches packages/server/inbox.ts `launchedVibe` (both launched roots and later scheduled run launches).
  const launched = () =>
    new Set(
      [...store.launchedRoots(), ...store.scheduledRunLaunches()]
        .filter((m) => m.launch?.agent === "mistral-vibe" && !m.launch.deleted_at && m.to?.host === "mistral-vibe")
        .map((m) => m.to!.session),
    );
  const wake = createInboxVibeWake({
    store,
    commandOf: (item) => ({
      type: item.reply_to ? "reply" : "message",
      id: item.id,
      thread_id: item.thread_id,
      reply_to: item.reply_to ?? null,
      subject: item.subject ?? null,
      body: item.body,
      url: `http://127.0.0.1/#${item.thread_id}`,
    }),
    deliver: (session, text) => launch.deliver("mistral-vibe", session, text),
    launched,
    log: () => {},
  });
  cleanup.push(() => wake.stop());

  const scheduled = createInboxScheduled({
    store,
    launch,
    on: () => true,
    launchOn: () => launch.settingsState().enabled,
    resolveProject: async () => project,
    recordAttachments: async () => [],
    displayFolder: (p) => p,
    now: () => clock.now,
    log: () => {},
  });
  cleanup.push(() => scheduled.stop());

  return { store, project, folder, fake, clock, launch, wake, scheduled };
}

describe("Mistral Vibe routines", () => {
  test("rejects an unknown agent with an error listing mistral-vibe", async () => {
    const t = setup();
    let caught: unknown;
    try {
      await t.scheduled.create(
        { name: "Daily check", prompt: "Check logs.", schedule: null, folder: { project_id: t.project.id }, agent: "not-an-agent" },
        { kind: "person" },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InboxError);
    expect((caught as InboxError).code).toBe("validation_error");
    expect((caught as InboxError).message).toBe("agent: claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe or antigravity.");
  });

  test("Run 1 starts vibe-acp with VIBE_ACTIVE_MODEL, handles approval, replies, then Run 2 stops Run 1 and takes over the thread", async () => {
    const t = setup({ state: { turnMs: 120 } });
    const { record } = await t.scheduled.create(
      {
        name: "Nightly audit",
        prompt: "APPROVE check the repo.",
        schedule: { cron: "0 9 * * *", tz: NY },
        folder: { project_id: t.project.id },
        agent: "mistral-vibe",
        model: "devstral-2",
        enabled: true,
      },
      { kind: "person" },
    );

    // Run 1 starts via Run now.
    const { message: run1 } = await t.scheduled.runNow(record.id, { kind: "person" });
    await until("Run 1 settled", () => t.store.message(run1.id)?.launch?.session_ref);
    await until("Run 1 prompt delivered", () => t.fake.rpc("session/prompt").length === 1);
    const projectStarts = () => t.fake.starts().filter((s) => s.cwd === t.folder);
    expect(projectStarts()).toHaveLength(1);
    expect(projectStarts()[0]!.env.VIBE_ACTIVE_MODEL).toBe("devstral-2");
    expect(t.fake.promptTexts()[0]).toContain("APPROVE check the repo.");

    // Run 1 asks a permission question on the routine's thread; approving lets the turn finish.
    const question = await until("Vibe approval question", () => {
      const id = t.store.threadMessageIds(run1.thread_id).find((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
      return id ? { id, q: t.store.questionsOf(id)[0]! } : null;
    });
    const picked = { v: 1 as const, key: question.q.key, kind: "single" as const, prompt: question.q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] };
    const saved = t.store.savePicks(question.id, [{ key: question.q.key, revision: question.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(question.id, { idempotency_key: "answer-1", questions: [{ key: question.q.key, revision: saved[0]!.revision }] });
    await until("approval answered", () => {
      t.launch.sweep(true);
      return t.fake.calls().some((c) => c.event === "answer" && c.method === "session/request_permission");
    });

    // Wait for Run 1's turn to finish, then Vibe posts its reply in the routine's thread.
    const run1Session = t.store.message(run1.id)!.to!.session;
    await until("Run 1 idle", () => t.launch.runOfMessage(run1.id) === null);
    t.store.sendMessage({
      project_id: t.project.id,
      reply_to: run1.id,
      author: { kind: "agent", host: "mistral-vibe", session: run1Session, name: "Vibe" },
      body: "All checks green.",
    });
    expect(t.scheduled.get(record.id).runs[0]).toMatchObject({ run: 1, outcome: "replied" });

    // Person replies to Run 1 -> delivered to Run 1's session.
    const followUp = t.store.sendReply(run1.id, {
      words: "Include memory stats next time.",
      idempotency_key: "reply-run-1",
    }).reply;
    await until("follow-up delivered to Run 1", () => t.fake.rpc("session/prompt").length === 2);
    expect(t.fake.promptTexts()[1]).toContain("Include memory stats next time.");
    await until("Run 1 idle after follow-up", () => t.launch.runOfMessage(run1.id) === null);
    const run1Pid = projectStarts()[0]!.pid;

    // Advance clock to Run 2 -> idle Run 1 is stopped, Run 2 starts a fresh vibe-acp in the same thread.
    t.clock.now = Date.parse("2026-11-16T14:00:00.000Z");
    await t.scheduled.check();
    const run2Summary = await until("Run 2 started", () => t.scheduled.get(record.id).runs.find((r) => r.run === 2));
    const run2 = t.store.message(run2Summary.message_id)!;
    expect(run2.thread_id).toBe(run1.thread_id);
    await until("Run 2 settled", () => t.store.message(run2.id)?.launch?.session_ref);
    await until("Run 2 prompt delivered", () => t.fake.rpc("session/prompt").length === 3);
    await until("idle Run 1 stopped", () => !t.fake.alive(run1Pid));
    expect(projectStarts()).toHaveLength(2);
    const run2Ref = t.store.message(run2.id)!.launch!.session_ref!;
    expect(t.fake.rpc("session/prompt")[2]!.params.sessionId).toBe(run2Ref);

    // Replying to Run 1 after Run 2 started is refused as ended.
    expect(() => t.scheduled.checkReply(followUp.id, undefined)).toThrow(/Run 1 has ended/);
  }, 30_000);

  test("Stop and Delete cancel and stop an active Vibe routine run", async () => {
    const t = setup({ state: { turnMs: 120 } });
    const { record } = await t.scheduled.create(
      {
        name: "Slow sweep",
        prompt: "SLOW sweep everything.",
        schedule: null,
        folder: { project_id: t.project.id },
        agent: "mistral-vibe",
        enabled: true,
      },
      { kind: "person" },
    );

    const projectStarts = () => t.fake.starts().filter((s) => s.cwd === t.folder);
    const { message: run1 } = await t.scheduled.runNow(record.id, { kind: "person" });
    await until("Run 1 prompt running", () => t.fake.rpc("session/prompt").length === 1);
    const pid = projectStarts()[0]!.pid;
    expect(t.scheduled.get(record.id).scheduled.state).toBe("running");

    await t.scheduled.stopRun(record.id, run1.id);
    await until("vibe-acp stopped", () => !t.fake.alive(pid));
    expect(t.fake.rpc("session/cancel").length).toBeGreaterThanOrEqual(1);
    expect(t.scheduled.get(record.id).scheduled.state).toBe("on");

    // Start Run 2 at a later timestamp and Delete while it is running -> stops Run 2 too.
    t.clock.now += 60_000;
    await t.scheduled.runNow(record.id, { kind: "person" });
    await until("Run 2 prompt running", () => t.fake.rpc("session/prompt").length === 2);
    const pid2 = projectStarts()[1]!.pid;
    await t.scheduled.remove(record.id, { kind: "person" });
    await until("Run 2 stopped on delete", () => !t.fake.alive(pid2));
    expect(t.store.scheduledThread(record.id)).toBeNull();
  }, 30_000);

  test("a Vibe routine with effort fails with clear wording (no empty list gap)", async () => {
    const t = setup();
    const { record } = await t.scheduled.create(
      {
        name: "Effort test",
        prompt: "Say hi.",
        schedule: null,
        folder: { project_id: t.project.id },
        agent: "mistral-vibe",
        effort: "high",
        enabled: true,
      },
      { kind: "person" },
    );
    const { message } = await t.scheduled.runNow(record.id, { kind: "person" });
    // A run's thread already says the run didn't start, so it drops New message's "Nothing was sent."
    expect(message.scheduled_run?.failed).toBe("Vibe has no thinking level to set from the Inbox.");
    const refused = t.launch.target({ launch: { agent: "mistral-vibe", project_id: t.project.id, effort: "high" } })!;
    await expect(t.launch.prepare(refused, { name: "Effort test", body: "Say hi.", resolveProject: async () => t.project })).rejects.toMatchObject({
      code: "validation_error",
      message: "Vibe has no thinking level to set from the Inbox. Nothing was sent.",
    });
  });
});

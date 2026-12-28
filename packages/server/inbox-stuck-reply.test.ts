/**
 * A reply whose session's wake was killed while it delivered it (the owner's ruling: never deliver twice, and let
 * the person move it to another session by hand). The claim the connection left stays, so that session never takes
 * the reply again; the Inbox stops reading it as on its way, and "Send to another session" moves it although the
 * session runs. A delivery still in flight keeps refusing the move. Proved on the Inbox's own pieces (store, live
 * sessions, the compose and sessions routes) with no server started; the claim folders are the ones the
 * connections write (`inboxClaimName`, the Claude Code mod's `claude-code-mod/<session>/inbox/claims/`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_POLL_PATH, inboxClaimName, INBOX_TAGS_POLL_FIELD } from "@plannotator/shared/inbox/connection";
import { InboxAgentConnection, InboxWake } from "@plannotator/shared/inbox/agent-link";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxCompose } from "./inbox-compose";
import { createInboxLiveSessions } from "./inbox-sessions";
import { inboxNoteHolder } from "./inbox-stuck-delivery";

const roots: string[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SERVER = "srv-stuck";

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-stuck-")));
  roots.push(root);
  const projectDir = join(root, "ledger");
  mkdirSync(projectDir, { recursive: true });
  const store = InboxStore.open(join(root, "data", "inbox"));
  const project = store.ensureProject({ name: "ledger", root: projectDir });
  // The Inbox's clock: `later(ms)` moves it on, so a session that stops polling reads as gone.
  let offset = 0;
  const later = (ms: number) => void (offset += ms);
  const liveOf = (of: InboxStore) => createInboxLiveSessions({ store: of, serverSession: SERVER, resolveRoot: async (path) => path, now: () => Date.now() + offset });
  const live = liveOf(store);
  // The rows read the sessions as the server wires them (inbox.ts `setDeliveryPresence`).
  store.setDeliveryPresence({ connection: live.deliveryConnectionOf, askerLive: live.askerLive, hostOf: live.hostOf, stuck: live.stuck, noTurn: live.noTurn });
  const compose = createInboxCompose({
    store,
    serverSession: SERVER,
    live,
    resolveProject: async () => project,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
  /** One poll of a session's wake, answered at once. */
  const poll = async (session: string, host: string, startedAt: number) => {
    const answered = await live.pollStarted(session, host, { project_path: projectDir, started_at: startedAt, [INBOX_TAGS_POLL_FIELD]: true });
    answered();
  };
  /** Send to another session: the code it is refused with, or "ok". */
  const move = async (messageId: string, to: { host: string; session: string }) => {
    const url = new URL(`http://127.0.0.1/api/inbox/messages/${messageId}/to`);
    const req = new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: SERVER, to }) });
    try {
      const response = await compose.route(req, url, true);
      return response?.status === 200 ? "ok" : `status ${response?.status}`;
    } catch (error) {
      if (error instanceof InboxError) return error.code;
      throw error;
    }
  };
  /** The thread window's read of the session a reply waits on (`?asker=`). */
  const asker = async (threadId: string, session: string, from = live) => {
    const path = `/api/inbox/threads/${threadId}/sessions`;
    const response = await from.route(new Request(`http://127.0.0.1${path}?asker=${session}`), path);
    return ((await response!.json()) as { asker: { live: boolean; stuck?: string[]; no_turn?: string[]; connection: { handed?: string[] } | null } }).asker;
  };
  /** A Pi wake's claim on a reply (`InboxWake`): named for the session, or an older version's by the reply id alone. */
  const piClaim = (replyId: string, session: string, files: Record<string, string> = {}, name = inboxClaimName(replyId, session)) => {
    const dir = join(store.dir, "claims", name);
    mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
    return dir;
  };
  /** The Claude Code mod's claim on a reply. */
  const modClaim = (replyId: string, session: string, files: Record<string, string>) => {
    const dir = join(store.dir, "..", "claude-code-mod", session, "inbox", "claims", replyId);
    mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
    return dir;
  };
  const sendTo = (to: { host: string; session: string }, key: string) =>
    store.startPersonThread({ project_id: project.id, body: `Rotate the staging keys (${key}).`, to, idempotency_key: key }).message;
  /** Whether the row and the thread's read say stuck, and where a move to `to` gets. */
  const reading = async (sent: { id: string; thread_id: string }, session: string) => ({
    row: store.listRow(sent.thread_id)!.delivery?.reason === "stuck",
    thread: ((await asker(sent.thread_id, session)).stuck ?? []).includes(sent.id),
  });
  /**
   * A real Pi wake (`InboxWake`) of `session`, its bridge answered by these live sessions and this store with no
   * server: its polls say its `started_at`, and its `deliver` never returns (the wake is killed mid-delivery).
   */
  const piWake = (session: string) => {
    const connection = new (class extends InboxAgentConnection {
      override async bridge(path: string, from: string, body: Record<string, unknown>) {
        if (path !== INBOX_BRIDGE_POLL_PATH) return { status: 200, text: "{}" };
        (await live.pollStarted(from, "pi", { ...body, project_path: projectDir }))();
        const commands = store.pendingReplies(from).map((m) => ({ type: "reply", id: m.id, thread_id: m.thread_id, body: m.body }));
        return { status: 200, text: JSON.stringify({ commands }) };
      }
    })({ dataDir: join(store.dir, ".."), host: "pi", agentName: "Pi", tools: [] });
    let delivering = false;
    const wake = new InboxWake(connection, session, { isBusy: () => false, deliver: () => ((delivering = true), new Promise<void>(() => {})), notify: () => {} }, 10);
    wake.start();
    return { wake, delivering: () => delivering };
  };
  return { store, project, live, liveOf, later, poll, move, asker, piClaim, modClaim, sendTo, reading, piWake };
}

const PI_A = { host: "pi", session: "ses-a" };
const PI_B = { host: "pi", session: "ses-b" };
const CC = { host: "claude-code", session: "ses-cc" };
/** A pid no process has: one that ran and exited. */
const deadPid = () => spawnSync("/usr/bin/true").pid!;
/** Set when a claim folder reads as made (its mtime), so a test never leans on the filesystem's clock. */
const madeAt = (dir: string, ms: number) => utimesSync(dir, ms / 1000, ms / 1000);

describe("a reply its session's wake took and never delivered", () => {
  test("Pi, an older wake with no pid: killed mid-delivery, it is stuck once the session's next wake polls; the reply moves by hand and that session is never handed it again", async () => {
    const w = world();
    await w.poll("ses-a", "pi", Date.now() - 60_000);
    await w.poll("ses-b", "pi", Date.now() - 60_000);
    const sent = w.sendTo(PI_A, "k1");
    const claim = w.piClaim(sent.id, "ses-a");
    // The wake polling now made the claim: it may still be delivering.
    expect(await w.reading(sent, "ses-a")).toEqual({ row: false, thread: false });
    // Pi comes back as the same session: a new wake, started a second after the claim, polls. It settles the
    // claim it finds and never delivers it, while the Inbox keeps handing it out.
    const restarted = Date.now();
    madeAt(claim, restarted - 1_000);
    await w.poll("ses-a", "pi", restarted);
    expect(w.store.pendingReplies("ses-a").map((m) => m.id)).toEqual([sent.id]);
    expect(w.store.listRow(sent.thread_id)!.delivery).toMatchObject({ state: "undelivered", reason: "stuck" });
    expect(await w.asker(sent.thread_id, "ses-a")).toMatchObject({ live: true, stuck: [sent.id] });

    // Nothing redelivered it meanwhile, and the person moves it although ses-a runs.
    expect(w.store.message(sent.id)!.delivery ?? null).toBeNull();
    expect(await w.move(sent.id, PI_B)).toBe("ok");
    expect(w.store.message(sent.id)!.to).toEqual(PI_B);
    // Only the session it moved to is handed it; ses-a never is again.
    expect(w.store.pendingReplies("ses-a")).toEqual([]);
    expect(w.store.pendingReplies("ses-b").map((m) => m.id)).toEqual([sent.id]);
    w.store.recordDelivery(sent.id, PI_B);
    expect(w.store.pendingReplies("ses-b")).toEqual([]);
    expect(w.store.listRow(sent.thread_id)!.delivery).toMatchObject({ state: "delivered" });
  });

  test("Pi, a wake that names its pid: stuck exactly when that process is gone, whichever wake of the session polls now", async () => {
    const w = world();
    await w.poll("ses-a", "pi", Date.now() - 60_000);
    await w.poll("ses-b", "pi", Date.now() - 60_000);
    // Another process of ses-a (a second `pi --resume`, or a /reload) still delivers it: a newer wake polling
    // does not make it stuck while the claimant runs.
    const held = w.sendTo(PI_A, "held");
    w.piClaim(held.id, "ses-a", { by: "wake-1", pid: String(process.pid) });
    await Bun.sleep(5);
    await w.poll("ses-a", "pi", Date.now());
    expect(await w.reading(held, "ses-a")).toEqual({ row: false, thread: false });
    expect(await w.move(held.id, PI_B)).toBe("session_still_live");
    // Its claimant's process is gone: stuck, though a wake that started before the claim still polls.
    const gone = w.sendTo(PI_A, "gone");
    w.piClaim(gone.id, "ses-a", { by: "wake-2", pid: String(deadPid()) });
    await w.poll("ses-a", "pi", Date.now() - 60_000);
    expect(await w.reading(gone, "ses-a")).toEqual({ row: true, thread: true });
    expect(await w.move(gone.id, PI_B)).toBe("ok");
  });

  test("Pi, a real wake: its claim names its process, so a newer wake of the session does not make the reply stuck while that process runs", async () => {
    const w = world();
    await w.poll("ses-b", "pi", Date.now() - 60_000);
    const sent = w.sendTo(PI_A, "real");
    const first = w.piWake("ses-a");
    const claim = join(w.store.dir, "claims", inboxClaimName(sent.id, "ses-a"));
    for (let i = 0; i < 200 && !first.delivering(); i++) await Bun.sleep(10);
    expect(first.delivering()).toBe(true);
    expect(readFileSync(join(claim, "pid"), "utf8")).toBe(String(process.pid));
    first.wake.dispose();
    // Another wake of ses-a (a /reload, a second process) polls, started after the claim.
    await Bun.sleep(5);
    const second = w.piWake("ses-a");
    for (let i = 0; i < 50; i++) await Bun.sleep(10);
    second.wake.dispose();
    expect(second.delivering()).toBe(false);
    expect(await w.reading(sent, "ses-a")).toEqual({ row: false, thread: false });
    expect(await w.move(sent.id, PI_B)).toBe("session_still_live");
    // That process is gone: the reply is stuck, and moves.
    writeFileSync(join(claim, "pid"), String(deadPid()));
    expect(await w.reading(sent, "ses-a")).toEqual({ row: true, thread: true });
    expect(await w.move(sent.id, PI_B)).toBe("ok");
  });

  test("Pi: a claim the connection reported, an older version's claim by the reply id alone, and a claim of a session that is gone are each stuck", async () => {
    const w = world();
    const started = Date.now() - 60_000;
    await w.poll("ses-a", "pi", started);
    // `reported` (its deliver failed), the session running, its wake the one that claimed it.
    const reported = w.sendTo(PI_A, "reported");
    w.piClaim(reported.id, "ses-a", { reported: "1" });
    expect(await w.reading(reported, "ses-a")).toEqual({ row: true, thread: true });
    // An older version's claim (`claims/<reply id>`), made before the wake polling now started.
    const legacy = w.sendTo(PI_A, "legacy");
    const restarted = Date.now();
    madeAt(w.piClaim(legacy.id, "ses-a", {}, legacy.id), restarted - 1_000);
    await w.poll("ses-a", "pi", restarted);
    expect(await w.reading(legacy, "ses-a")).toEqual({ row: true, thread: true });
    // The wake that claimed it is the last one the session had, and the session stops polling. It claimed it just
    // after it started, and the folder's time reads a few ms earlier (Linux's coarse file clock): still its own claim.
    const last = w.sendTo(PI_A, "last");
    madeAt(w.piClaim(last.id, "ses-a"), restarted - 8);
    expect(await w.reading(last, "ses-a")).toEqual({ row: false, thread: false });
    w.later(120_000);
    await w.poll("ses-b", "pi", Date.now());
    expect(await w.reading(last, "ses-a")).toEqual({ row: true, thread: true });
    expect(await w.move(last.id, PI_B)).toBe("ok");
  });

  test("the Claude Code mod: while the session runs only `reported` makes a claim stuck, however old its `alive`; once the session is gone, the old `alive` does", async () => {
    const w = world();
    await w.poll("ses-cc", "claude-code", Date.now() - 120_000);
    await w.poll("ses-b", "pi", Date.now() - 60_000);
    const asked = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses-cc", name: null }, body: "CSV or Parquet?", wakes: true }).message;
    const reply = w.store.sendReply(asked.id, { words: "Parquet.", idempotency_key: "r1" }).reply!;
    // Its claimant paused (Ctrl-Z, a slow tick): `alive` is past the mod's 60 s, but the session runs.
    const claim = w.modClaim(reply.id, "ses-cc", { by: "instance-1", alive: String(Date.now() - 61_000) });
    expect(await w.reading({ id: reply.id, thread_id: asked.thread_id }, "ses-cc")).toEqual({ row: false, thread: false });
    expect(await w.move(reply.id, PI_B)).toBe("session_still_live");
    // Another process of the session saw it quit and reported it.
    writeFileSync(join(claim, "reported"), "1");
    expect(w.store.listRow(asked.thread_id)!.delivery).toMatchObject({ state: "undelivered", reason: "stuck" });
    expect(await w.asker(asked.thread_id, "ses-cc")).toMatchObject({ live: true, stuck: [reply.id] });
    expect(await w.move(reply.id, PI_B)).toBe("ok");
    expect(w.store.pendingReplies("ses-cc")).toEqual([]);
    expect(w.store.pendingReplies("ses-b").map((m) => m.id)).toEqual([reply.id]);

    // No process of the session is left to report it: the session gone, `alive` is the only word.
    const toCc = w.sendTo(CC, "cc-gone");
    w.modClaim(toCc.id, "ses-cc", { by: "instance-2", alive: String(Date.now()) });
    w.later(120_000);
    await w.poll("ses-b", "pi", Date.now());
    expect(await w.reading(toCc, "ses-cc")).toEqual({ row: true, thread: true });

    // Sent into its running turn: a process that only stopped still runs it once it goes on, so the reply stays its own.
    const held = w.sendTo(CC, "cc-stopped");
    const inTurn = w.modClaim(held.id, "ses-cc", { by: "instance-3", alive: "1", in_turn: `${process.pid}\n5 more` });
    expect(await w.reading(held, "ses-cc")).toEqual({ row: false, thread: false });
    expect(await w.move(held.id, PI_B)).toBe("session_still_live");
    for (const left of [`${spawnSync("true").pid}\n`, "0\n"]) {
      writeFileSync(join(inTurn, "in_turn"), left);
      expect(await w.reading(held, "ses-cc")).toEqual({ row: true, thread: true });
    }
  });

  /** A running Claude Code, as `ps` shows it. Killed, it is gone. */
  const claudeRuns = async (argv0 = "claude") => {
    const child = spawn("sleep", ["60"], { argv0, stdio: "ignore" });
    cleanups.push(() => void child.kill("SIGKILL"));
    await new Promise((up) => child.once("spawn", up));
    return { pid: child.pid!, kill: () => new Promise<void>((gone) => (child.once("exit", () => gone()), child.kill("SIGKILL"))) };
  };

  // Take back is offered on a reply that waits: never on one Claude Code has, which refuses it.
  test("the Claude Code mod, sent into its running turn: handed over for an Inbox that just started and while the process is stopped; Not delivered as soon as that is gone and polls no more", async () => {
    const w = world();
    const sent = w.sendTo(CC, "cc-in-turn");
    const claude = await claudeRuns();
    w.modClaim(sent.id, "ses-cc", { by: "instance-1", alive: String(Date.now()), in_turn: `${claude.pid}\n` });
    inboxNoteHolder(w.store.dir, sent.id, "ses-cc", claude.pid);
    // Before its first poll there, which a stopped one never makes.
    expect((await w.asker(sent.thread_id, "ses-cc", w.liveOf(InboxStore.open(join(w.store.dir, ".."))))).connection?.handed).toEqual([sent.id]);
    await w.poll("ses-cc", "claude-code", Date.now());
    expect((await w.asker(sent.thread_id, "ses-cc")).connection?.handed).toEqual([sent.id]);
    w.later(100_000);
    const stopped = await w.asker(sent.thread_id, "ses-cc");
    expect([stopped.live, stopped.connection?.handed]).toEqual([true, [sent.id]]);
    expect(await w.reading(sent, "ses-cc")).toEqual({ row: false, thread: false });
    await w.poll("ses-cc", "claude-code", Date.now());
    await claude.kill();
    expect(await w.reading(sent, "ses-cc")).toEqual({ row: false, thread: false });
    if (process.platform === "win32") return;
    w.later(31_000);
    expect(await w.reading(sent, "ses-cc")).toEqual({ row: true, thread: true });
  });

  test("in the turn of the session its conversation goes on under: handed over again once that polls an Inbox that just started", async () => {
    const w = world();
    const sent = w.sendTo(CC, "cc-goes-on");
    w.modClaim(sent.id, "ses-2", { by: "instance-1", alive: String(Date.now()), in_turn: `${process.pid}\n` });
    const live = w.liveOf(InboxStore.open(join(w.store.dir, "..")));
    (await live.pollStarted("ses-2", "claude-code", { continues: ["ses-cc"], handed_over: ["ses-cc"] }))();
    expect((await w.asker(sent.thread_id, "ses-cc", live)).connection?.handed).toEqual([sent.id]);
  });

  // Called gone while it lives, its reply moves and then runs twice.
  describe.skipIf(process.platform === "win32")("the process in `in_turn`, half a minute after its last poll", () => {
    const held = async (pid: number, change: (claim: string) => unknown = () => {}) => {
      const w = world();
      const sent = w.sendTo(CC, "cc-pid");
      const claim = w.modClaim(sent.id, "ses-cc", { by: "instance-1", alive: String(Date.now()), in_turn: `${pid}\n` });
      inboxNoteHolder(w.store.dir, sent.id, "ses-cc", pid);
      // Before the first look at it, which is kept for a few seconds.
      await change(claim);
      await w.poll("ses-cc", "claude-code", Date.now());
      w.later(31_000);
      await w.poll("ses-b", "claude-code", Date.now());
      return { stuck: await w.reading(sent, "ses-cc"), move: await w.move(sent.id, { host: "claude-code", session: "ses-b" }) };
    };
    const GONE = { stuck: { row: true, thread: true }, move: "ok" };
    const THERE = { stuck: { row: false, thread: false }, move: "session_still_live" };

    test("it was seen, and the clock moved on by hours while it was stopped: there", async () => {
      const LONG_AGO = Date.parse("2001-01-01T00:00:00Z");
      expect(await held((await claudeRuns()).pid, (claim) => ["in_turn", "alive", "holder"].map((file) => madeAt(join(claim, file), LONG_AGO)))).toEqual(THERE);
    });
    test("its pid is nobody's here (a container's own process list): there", async () => expect(await held(deadPid())).toEqual(THERE));
    test("the same, for an Inbox that just started and before its first poll: there", async () => {
      const w = world();
      const sent = w.sendTo(CC, "cc-pid");
      w.modClaim(sent.id, "ses-cc", { by: "instance-1", alive: String(Date.now()), in_turn: `${deadPid()}\n` });
      await w.poll("ses-b", "claude-code", Date.now());
      expect(await w.reading(sent, "ses-cc")).toEqual({ row: false, thread: false });
      expect(await w.move(sent.id, { host: "claude-code", session: "ses-b" })).toBe("session_still_live");
    });
    test.each([
      ["another program's", THERE, "sleep"],
      ["a hook's, run from Claude Code's folder", THERE, "/bin/bash /home/a/.claude/hooks/claude.sh"],
      ["an MCP server's in Claude Code's folder", THERE, "node /home/a/.claude/plugins/claude-tools/server.js"],
      ["a program's with Claude Code as an argument", THERE, "/usr/bin/tmux new-session /home/a/.local/bin/claude"],
      ["Claude Code's by its path", GONE, "/home/a/.local/bin/claude --resume x"],
      ["Claude Code's in a folder with a space", GONE, "/Users/a/Library/Application Support/Claude/claude-code/2.1.358/claude --print"],
      ["Claude Code's by its version", GONE, "/home/a/.local/share/claude/versions/2.1.358"],
      ["Claude Code's script in node", GONE, "node --max-old-space-size=8192 /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume x"],
    ])("its pid is %s here, and then ends", async (_whose, says, argv0) => {
      const one = await claudeRuns(argv0);
      expect(await held(one.pid, () => one.kill())).toEqual(says);
    });
    test("another process has its pid now: gone", async () => {
      const { pid } = await claudeRuns();
      expect(await held(pid, (claim) => writeFileSync(join(claim, "holder"), `${pid} before`))).toEqual(GONE);
    });
    test("a zombie: gone", async () => {
      const parent = spawn("/bin/bash", ["-c", "(exec -a claude sleep 60) & echo $!; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"] });
      cleanups.push(() => void parent.kill("SIGKILL"));
      const pid = Number(String(await new Promise((said) => parent.stdout.once("data", said))));
      await Bun.sleep(300);
      expect(await held(pid, async () => {
        process.kill(pid, "SIGKILL"); // inbox-guard: own child (the zombie's sleep)
        await Bun.sleep(300);
        expect(() => process.kill(pid, 0)).not.toThrow();
      })).toEqual(GONE);
    });
  });

  // #5897: the mod writes `no_turn` in the claim of each reply Claude Code took and never ran.
  test("Try again on a reply Claude Code never ran sends every one of the thread's, once each, and nothing twice", async () => {
    const w = world();
    await w.poll("ses-cc", "claude-code", Date.now());
    const asked = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses-cc", name: null }, body: "CSV or Parquet?", wakes: true }).message;
    const first = w.store.sendReply(asked.id, { words: "Parquet.", idempotency_key: "r1" }).reply!;
    const newest = w.store.sendReply(asked.id, { words: "And zstd.", idempotency_key: "r2" }).reply!;
    const elsewhere = w.sendTo(CC, "other-thread");
    const claims = [first, newest, elsewhere].map((m) => w.modClaim(m.id, "ses-cc", { by: "instance-1", alive: String(Date.now()), no_turn: String(Date.now()) }));
    const press = async () => {
      const path = `/api/inbox/messages/${newest.id}/send-now`;
      const response = await w.live.route(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: SERVER }) }), path);
      return response!.status;
    };
    expect(w.store.listRow(asked.thread_id)!.delivery).toMatchObject({ state: "undelivered", reason: "no_turn" });
    expect((await w.asker(asked.thread_id, "ses-cc")).no_turn).toEqual([first.id, newest.id]);
    expect(await press()).toBe(200);
    expect(claims.map((dir) => existsSync(dir))).toEqual([false, false, true]);
    expect(w.store.pendingReplies("ses-cc").map((m) => m.id).sort()).toEqual([first.id, newest.id, elsewhere.id].sort());
    expect((await w.asker(asked.thread_id, "ses-cc")).no_turn).toBeUndefined();
    // Taken again: a second press (a linked computer's outbox sends it twice) never takes the new claim away.
    const again = w.modClaim(newest.id, "ses-cc", { by: "instance-1", alive: String(Date.now()) });
    await press().catch(() => 0);
    expect(existsSync(again)).toBe(true);
    // One that ran after all is not said not delivered.
    writeFileSync(join(claims[2]!, "delivered"), "1");
    expect(w.live.noTurn("ses-cc", elsewhere.id)).toBe(false);
  });

  test("a conversation that goes on under a new id never sends a reply that never ran by itself: Try again, or a newer reply, does, once", async () => {
    const w = world();
    // Every session before it is gone by then.
    const goesOnAs = async (session: string, before: string) => {
      w.later(10 * 60_000);
      (await w.live.pollStarted(session, "claude-code", { continues: [before] }))();
    };
    const handed = (session: string) => w.live.pendingOf(session).map((item) => item.message.id);
    const pressed = async (id: string) => {
      const path = `/api/inbox/messages/${id}/send-now`;
      await w.live.route(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: SERVER }) }), path);
    };
    const lostIn = (id: string, session: string) => w.modClaim(id, session, { by: "i", alive: String(Date.now()), no_turn: `${Date.now()} 0` });
    await w.poll("ses-cc", "claude-code", Date.now());
    const asked = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses-cc", name: null }, body: "CSV or Parquet?", wakes: true }).message;
    const first = w.store.sendReply(asked.id, { words: "Parquet.", idempotency_key: "r1" }).reply!;
    lostIn(first.id, "ses-cc");
    await goesOnAs("ses-2", "ses-cc");
    expect(handed("ses-2")).toEqual([]);
    expect((await w.asker(asked.thread_id, "ses-cc")).no_turn).toEqual([first.id]);
    await pressed(first.id);
    expect(handed("ses-2")).toEqual([first.id]);
    // Taken there now: that claim decides, and a second press leaves it alone.
    const taken = w.modClaim(first.id, "ses-2", { by: "i", alive: String(Date.now()) });
    expect((await w.asker(asked.thread_id, "ses-cc")).no_turn).toBeUndefined();
    await pressed(first.id).catch(() => undefined);
    expect(existsSync(taken)).toBe(true);
    // Lost there too, and the conversation goes on once more.
    writeFileSync(join(taken, "no_turn"), `${Date.now()} 0`);
    await goesOnAs("ses-3", "ses-2");
    expect(handed("ses-3")).toEqual([]);
    expect((await w.asker(asked.thread_id, "ses-cc")).no_turn).toEqual([first.id]);
    const newer = w.store.sendReply(asked.id, { words: "Any news?", idempotency_key: "r2" }).reply!;
    expect(handed("ses-3")).toEqual([first.id, newer.id]);
    // Both taken: still handed to the session that has them, which settles them.
    for (const id of [first.id, newer.id]) w.modClaim(id, "ses-3", { by: "i", alive: String(Date.now()) });
    expect(handed("ses-3")).toEqual([first.id, newer.id]);
    expect((await w.asker(asked.thread_id, "ses-cc")).no_turn).toBeUndefined();
  });

  test("the old session polls again after its reply was lost under the new id: not sent there by itself either", async () => {
    const w = world();
    const reply = w.sendTo(CC, "back");
    (await w.live.pollStarted("ses-2", "claude-code", { continues: ["ses-cc"] }))();
    w.modClaim(reply.id, "ses-2", { by: "i", no_turn: `${Date.now()} 0` });
    w.later(10 * 60_000);
    await w.poll("ses-cc", "claude-code", Date.now());
    expect(w.live.pendingOf("ses-cc")).toEqual([]);
    expect(w.live.noTurn("ses-cc", reply.id)).toBe(true);
  });

  test("a later reply that went does not hide the one before it that never ran: the row says Not delivered", async () => {
    const w = world();
    await w.poll("ses-cc", "claude-code", Date.now());
    const root = w.sendTo(CC, "root");
    const first = w.store.sendNewMessage(root.thread_id, { body: "First.", to: CC, idempotency_key: "m1" } as never).message;
    const later = w.store.sendNewMessage(root.thread_id, { body: "Second.", to: CC, idempotency_key: "m2" } as never).message;
    w.modClaim(first.id, "ses-cc", { by: "i", no_turn: `${Date.now()} 0` });
    for (const id of [root.id, later.id]) w.store.recordDelivery(id, CC);
    expect(w.store.listRow(root.thread_id)!.delivery).toMatchObject({ reason: "no_turn", message_id: first.id });
    w.store.recordDelivery(first.id, CC);
    expect(w.store.listRow(root.thread_id)!.delivery).toMatchObject({ reason: "delivered", message_id: later.id });
  });

  describe("a lost reply under later messages: its row and its thread say so", () => {
    const T3 = { host: "t3", session: "ses-t3" };
    const said = (w: ReturnType<typeof world>, thread: string) => ({
      row: w.store.listRow(thread)!.delivery,
      thread: w.store.windowThread(thread)!.messages.filter((m) => m.no_turn).map((m) => [m.id, m.no_turn]),
    });
    const lose = (w: ReturnType<typeof world>, id: string, session: string) => w.modClaim(id, session, { by: "i", no_turn: `${Date.now()} 0` });
    const agentSays = (w: ReturnType<typeof world>, body: string, from: { host: string; session: string }, reply_to?: string) =>
      w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: from.host, session: from.session, name: null }, body, wakes: true, ...(reply_to ? { reply_to } : {}) }).message;

    for (const agent of [CC, T3]) {
      test(`the agent wrote last (${agent.host})`, async () => {
        const w = world();
        await w.poll(agent.session, agent.host, Date.now());
        const asked = agentSays(w, "CSV or Parquet?", agent);
        const reply = w.store.sendReply(asked.id, { words: "Parquet.", idempotency_key: "r1" }).reply!;
        agentSays(w, "Still there?", agent, asked.id);
        expect(said(w, asked.thread_id)).toEqual({ row: null, thread: [] });
        const claim = lose(w, reply.id, agent.session);
        expect(said(w, asked.thread_id)).toEqual({ row: expect.objectContaining({ reason: "no_turn", message_id: reply.id, host: agent.host, lost: [`${reply.id} ${agent.session}`] }), thread: [[reply.id, [agent.session]]] });
        rmSync(claim, { recursive: true });
        expect(said(w, asked.thread_id)).toEqual({ row: null, thread: [] });
      });
    }

    test("a tagged agent's copy, and the owner answered", async () => {
      const w = world();
      await w.poll("ses-a", "pi", Date.now());
      await w.poll("ses-cc", "claude-code", Date.now());
      const asked = agentSays(w, "Ship it?", PI_A);
      const reply = w.store.sendReply(asked.id, { words: "Yes, both of you.", idempotency_key: "r1", tags: [{ ...CC, wakes: true }] }).reply!;
      lose(w, reply.id, "ses-cc");
      w.store.recordDelivery(reply.id, PI_A);
      agentSays(w, "Shipped.", PI_A, asked.id);
      expect(said(w, asked.thread_id)).toEqual({ row: expect.objectContaining({ reason: "no_turn", message_id: reply.id, host: "claude-code" }), thread: [[reply.id, ["ses-cc"]]] });
    });

    test("the last message waits for another session; for the same one, that message's line speaks for both", async () => {
      const w = world();
      await w.poll("ses-cc", "claude-code", Date.now());
      await w.poll("ses-b", "pi", Date.now());
      const root = w.sendTo(CC, "root");
      w.store.recordDelivery(root.id, CC);
      const send = (body: string, to: typeof CC) => w.store.sendNewMessage(root.thread_id, { body, to, idempotency_key: body } as never).message;
      const lost = send("First.", CC);
      lose(w, lost.id, "ses-cc");
      send("For Pi.", PI_B);
      expect(said(w, root.thread_id)).toEqual({ row: expect.objectContaining({ reason: "no_turn", message_id: lost.id }), thread: [[lost.id, ["ses-cc"]]] });
      const last = send("Second.", CC);
      expect(said(w, root.thread_id)).toEqual({ row: expect.objectContaining({ message_id: last.id }), thread: [] });
    });

    test("a row never walks the other threads' waiting messages", async () => {
      const w = world();
      await w.poll("ses-cc", "claude-code", Date.now());
      const mine = w.sendTo(CC, "mine");
      for (let i = 0; i < 5; i++) w.sendTo(CC, `other-${i}`);
      const next = w.store.sendNewMessage(mine.thread_id, { body: "Next.", to: CC, idempotency_key: "next" } as never).message;
      w.store.recordDelivery(next.id, CC);
      lose(w, mine.id, "ses-cc");
      const waiting = (w.store as unknown as { deliveryCandidates: Map<string, unknown> }).deliveryCandidates;
      const values = waiting.values.bind(waiting);
      let walks = 0;
      waiting.values = () => (walks++, values());
      expect(w.store.listRow(mine.thread_id)!.delivery).toMatchObject({ reason: "no_turn", message_id: mine.id });
      expect(walks).toBe(0);
    });
  });

  test("the Inbox's own note in the thread is no newer reply of the person's: a lost reply stays held back", async () => {
    const w = world();
    await w.poll("ses-cc", "claude-code", Date.now());
    const reply = w.sendTo(CC, "note");
    w.modClaim(reply.id, "ses-cc", { by: "i", no_turn: `${Date.now()} 0` });
    w.later(10 * 60_000);
    (await w.live.pollStarted("ses-2", "claude-code", { continues: ["ses-cc"] }))();
    const pending = w.store.pendingRepliesFor.bind(w.store);
    const withLater = (later: object) => {
      w.store.pendingRepliesFor = ((...args: Parameters<typeof pending>) => new Map([...pending(...args)].map(([id, list]) => [id, [...list, { ...reply, id: "msg_later", ...later }]]))) as typeof w.store.pendingRepliesFor;
      return w.live.pendingOf("ses-2").map((item) => item.message.id);
    };
    expect(withLater({})).toContain(reply.id);
    expect(withLater({ set_aside: ["q1"] })).not.toContain(reply.id);
  });

  test("a delivery heard after \"busy\" still ties the turn to its reply when the connection says it began with it", async () => {
    const w = world();
    await w.poll("ses-cc", "claude-code", Date.now());
    const reply = w.sendTo(CC, "tie");
    (await w.live.pollStarted("ses-cc", "claude-code", { busy: true }))();
    w.live.tookItem("ses-cc", reply.id);
    expect(w.live.runStateOf("ses-cc")?.turnItem).toBeUndefined();
    w.live.tookItem("ses-cc", reply.id, true);
    expect(w.live.runStateOf("ses-cc")?.turnItem).toBe(reply.id);
  });

  test("a tagged session that never ran a reply gets it again by its own Try again", async () => {
    const w = world();
    await w.poll("ses-a", "pi", Date.now());
    await w.poll("ses-cc", "claude-code", Date.now());
    const asked = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "pi", session: "ses-a", name: null }, body: "Ship it?", wakes: true }).message;
    const reply = w.store.sendReply(asked.id, { words: "Yes, both of you.", idempotency_key: "r1", tags: [{ ...CC, wakes: true }] }).reply!;
    const claim = w.modClaim(reply.id, "ses-cc", { by: "instance-1", alive: String(Date.now()), no_turn: String(Date.now()) });
    const at = `/api/inbox/threads/${asked.thread_id}/sessions`;
    const read = await w.live.route(new Request(`http://127.0.0.1${at}?recipients=ses-cc`), at);
    expect(((await read!.json()) as { recipients: Record<string, { no_turn?: string[] }> }).recipients["ses-cc"]!.no_turn).toEqual([reply.id]);
    const path = `/api/inbox/messages/${reply.id}/send-now`;
    await w.live.route(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: SERVER, session: "ses-cc" }) }), path);
    expect(existsSync(claim)).toBe(false);
    expect(w.store.pendingReplies("ses-cc", { tags: true }).map((m) => m.id)).toEqual([reply.id]);
  });

  test("a delivery still in flight keeps refusing the move, and the Inbox still says it is on its way", async () => {
    const w = world();
    await w.poll("ses-a", "pi", Date.now() - 60_000);
    await w.poll("ses-cc", "claude-code", Date.now() - 60_000);
    await w.poll("ses-b", "pi", Date.now() - 60_000);
    // Pi: the wake polling now made the claim, and is delivering.
    const toPi = w.sendTo(PI_A, "k1");
    w.piClaim(toPi.id, "ses-a", { by: "wake-1", pid: String(process.pid) });
    // The mod: its claimant renewed `alive` a moment ago.
    const toCc = w.sendTo(CC, "k2");
    const ccClaim = w.modClaim(toCc.id, "ses-cc", { alive: String(Date.now() - 5_000) });

    for (const [sent, session] of [
      [toPi, "ses-a"],
      [toCc, "ses-cc"],
    ] as const) {
      expect(await w.reading(sent, session)).toEqual({ row: false, thread: false });
      expect(await w.move(sent.id, PI_B)).toBe("session_still_live");
      expect(w.store.message(sent.id)!.to?.session).toBe(session);
    }
    // Delivered under its claim: never stuck, whatever else the claim says.
    writeFileSync(join(ccClaim, "reported"), "1");
    writeFileSync(join(ccClaim, "delivered"), String(Date.now()));
    expect(await w.move(toCc.id, PI_B)).toBe("session_still_live");
  });

  describe("read or answered by its session after all", () => {
    /** A message for `ses-cc` whose claim was given up, with another agent's words below it: marked in the row, the thread and the message. */
    const lost = async (kind: "message" | "tag") => {
      const w = world();
      await w.poll("ses-cc", "claude-code", Date.now() - 60_000);
      await w.poll("ses-b", "pi", Date.now() - 60_000);
      const asOwner = { kind: "agent" as const, host: "pi", session: "ses-b", name: null };
      const tagging = () => {
        const asked = w.store.sendMessage({ project_id: w.project.id, author: asOwner, body: "CSV or Parquet?", wakes: true }).message;
        return w.store.sendReply(asked.id, { words: "@Claude, you pick.", idempotency_key: "r1", tags: [{ ...CC, wakes: true }] }).reply!;
      };
      const sent = kind === "tag" ? tagging() : w.sendTo(CC, "k1");
      w.modClaim(sent.id, "ses-cc", { reported: "1" });
      const note = w.store.sendMessage({ project_id: w.project.id, author: asOwner, body: "Noted.", reply_to: sent.id }).message;
      const marked = async () => ({
        ...(await w.reading(sent, "ses-cc")),
        message: ((w.store.windowThread(sent.thread_id)!.messages.find((one) => one.id === sent.id) as { stuck?: string[] }).stuck ?? []).includes("ses-cc"),
      });
      expect(await marked()).toEqual(MARKED);
      const reads = (session: string) => {
        w.store.recordOwnRead(sent.thread_id, session);
        w.store.recordAgentRead([sent.id], session);
      };
      const says = (reply_to: string) => w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses-cc", name: null }, body: "Done.", reply_to });
      return { ...w, sent, note, marked, reads, says };
    };
    const MARKED = { row: true, thread: true, message: true };
    const CLEAR = { row: false, thread: false, message: false };

    test("a New message its resumed session read, then answered elsewhere in the thread", async () => {
      const w = await lost("message");
      w.reads("ses-cc");
      expect(await w.marked()).toEqual(CLEAR);
      w.says(w.note.id);
      expect(await w.marked()).toEqual(CLEAR);
    });

    for (const order of [["ses-b", "ses-cc"], ["ses-cc", "ses-b"]] as const) {
      test(`a tag read by ${order[0] === "ses-b" ? "the owner, then the tagged session" : "the tagged session, then the owner"}`, async () => {
        const w = await lost("tag");
        for (const session of order) {
          expect(await w.marked()).toEqual(session === "ses-cc" || order[0] === "ses-b" ? MARKED : CLEAR);
          w.reads(session);
        }
        expect(await w.marked()).toEqual(CLEAR);
        expect(w.store.windowThread(w.sent.thread_id)!.messages.some((one) => "read_by_tagged" in one)).toBe(false);
        const reopened = InboxStore.open(w.store.dir);
        expect(reopened.hadBy(reopened.message(w.sent.id)!, "ses-cc")).toBe(true);
      });
    }

    for (const kind of ["message", "tag"] as const) {
      test(`a ${kind} its session answered with no read recorded`, async () => {
        const w = await lost(kind);
        w.says(w.sent.id);
        expect(await w.marked()).toEqual(CLEAR);
      });

      test(`a ${kind} its session neither read nor answered still shows, whoever else read it and whatever it wrote besides`, async () => {
        const w = await lost(kind);
        w.reads("ses-b");
        w.says(w.note.id);
        expect(await w.marked()).toEqual(MARKED);
      });
    }
  });

  test("the thread's read names only the latest item the session owes", async () => {
    const w = world();
    await w.poll("ses-a", "pi", Date.now() - 60_000);
    await w.poll("ses-b", "pi", Date.now() - 60_000);
    const sent = w.sendTo(PI_A, "k1");
    w.piClaim(sent.id, "ses-a", { reported: "1" });
    expect((await w.asker(sent.thread_id, "ses-a")).stuck).toEqual([sent.id]);
    // Moved away, ses-a's leftover claim says nothing about it any more.
    expect(await w.move(sent.id, PI_B)).toBe("ok");
    expect((await w.asker(sent.thread_id, "ses-a")).stuck).toBeUndefined();
  });
});

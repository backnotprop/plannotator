import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxListRow, InboxThread } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer } from "./inbox";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createFarQuestions, createGoalReleases, GOAL_QUESTION_RECHECK_MS, GOAL_RELEASE_RECHECK_MS, goalQuestionFact, goalThreadAsks, goalThreadFact, type GoalReleaseRead } from "./inbox-coordinator-goal-facts";
import { COORDINATOR_WATCH_SETTLE_MS } from "./inbox-coordinator-watch";

const entry = (over: Partial<InboxCoordinatorThread> = {}): InboxCoordinatorThread => ({ thread_id: "msg_A", how: "started", from_message_id: null, added_at: "2026-12-10T00:00:00Z", ...over });
const row = (over: Partial<InboxListRow> = {}) => ({ thread_id: "msg_A", created_at: "2026-12-10T00:00:00Z", last_agent_at: "2026-12-12T00:00:00Z", resolved_at: null, sent: null, ...over }) as unknown as InboxListRow;
const pulls = (state: string) => ({ count: 1, headline: { key: "backnotprop/plannotator#5531", state }, items: [{ key: "backnotprop/plannotator#5531", state, added_at: "2026-12-11T00:00:00Z", read_at: null, checks: null, review: null, checks_at: "2026-12-13T00:00:00Z" }] });

describe("goalThreadFact", () => {
  test("marked done, merged, or let go after a merge: finished, naming the merged PR by number", () => {
    expect(goalThreadFact("msg_A", entry({ done_at: "2026-12-14T00:00:00Z" }), null, false)).toMatchObject({ end: "done" });
    expect(goalThreadFact("msg_A", entry(), row({ pulls: pulls("merged") } as never), true)).toMatchObject({ end: "merged", prs: ["#5531"] });
    expect(goalThreadFact("msg_A", entry({ released_at: "2026-12-14T00:00:00Z" }), row({ pulls: pulls("merged") } as never), false)).toMatchObject({ end: "merged" });
  });

  test("released or archived with nothing merged is let go", () => {
    expect(goalThreadFact("msg_A", entry({ released_at: "2026-12-14T00:00:00Z" }), null, false)).toMatchObject({ end: "let_go" });
    expect(goalThreadFact("msg_A", entry(), row({ resolved_at: "2026-12-14T00:00:00Z" }), false)).toMatchObject({ end: "let_go" });
  });

  test("at work: moved at its newest movement, a check run on its PR included; unknown when no row says how it stands", () => {
    expect(goalThreadFact("msg_A", entry(), row({ pulls: pulls("open") } as never), false)).toEqual({ id: "msg_A", end: null, prs: [], moved: Date.parse("2026-12-13T00:00:00Z") });
    expect(goalThreadFact("msg_A", entry(), null, false)).toBeNull();
    expect(goalThreadFact("msg_A", null, null, false)).toBeNull();
  });
});

describe("what waits for the person", () => {
  const agent = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: "Claude Code" };
  const ASK = ":::question\nWhich name?\n\n- [ ] Harbor\n- [ ] Ledger\n:::";

  test("a question and an action item are open until answered, skipped, withdrawn or archived, and then carry when that was", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-goal-waits-"));
    try {
      const store = InboxStore.open(dir);
      const project = store.ensureProject({ name: "app", root: "/work/app" });
      const send = (body: string, over: Record<string, unknown> = {}) => store.sendMessage({ project_id: project.id, author: agent, body, ...over }).message;
      const answer = (id: string, given: Record<string, unknown>) => {
        const q = store.questionsOf(id)[0]!;
        return store.sendReply(id, { idempotency_key: id, words: "", questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, ...given } as never }] }).reply!;
      };
      const fact = (id: string) => goalQuestionFact(store.windowThread(store.message(id)!.thread_id), id, store.questionsOf(id)[0]!.key);
      const [picked, skipped, withdrawn, archived] = ["a", "b", "c", "d"].map((thread) => send(ASK, { thread }));
      const action = send(":::action\nPress the button.\n:::", { thread: "e" });
      for (const one of [picked, skipped, withdrawn, archived, action]) expect(fact(one!.id)).toEqual({ open: true });

      const reply = answer(picked!.id, { selected: ["Harbor"] });
      expect(fact(picked!.id)).toEqual({ open: false, ended: Date.parse(reply.created_at) });
      answer(skipped!.id, { selected: [], skipped: true });
      const newer = send("Not needed any more.", { reply_to: withdrawn!.id, supersedes: [withdrawn!.id] });
      expect(fact(withdrawn!.id)).toEqual({ open: false, ended: Date.parse(newer.created_at) });
      store.resolveThread(archived!.id, true);
      for (const one of [skipped, archived]) expect(fact(one!.id)).toEqual({ open: false, ended: expect.any(Number) });
      expect(goalQuestionFact(store.windowThread(picked!.thread_id), picked!.id, "q-none")).toBeNull();

      expect(goalThreadAsks(store.windowThread(action.thread_id), null)).toEqual({ asks: true });
      expect(goalThreadAsks(store.windowThread(picked!.thread_id), null)).toEqual({ answered: Date.parse(reply.created_at) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a linked computer that is away: its row says it, and one that says nothing waits for nobody", () => {
    expect(goalThreadAsks(null, row({ questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: null } }))).toEqual({ asks: true });
    expect(goalThreadAsks(null, row({ questions: null }))).toEqual({});
    expect(goalThreadAsks(null, null)).toEqual({});
  });
});

describe("createFarQuestions", () => {
  const Q = "msg_Q/q-1";
  const thread = (state: string) => ({ messages: [{ id: "msg_Q", questions: [{ key: "q-1", state, picked_at: "2026-12-10T00:00:00Z" }] }] }) as unknown as InboxThread;

  test("not read yet names nothing; away keeps the last known state; never read falls back to the daily look; read again only after a while", async () => {
    let at = 0;
    let there: InboxThread | null | "away" = "away";
    let reads = 0;
    const far = createFarQuestions(async () => {
      reads += 1;
      if (there === "away") throw new Error("away");
      return there;
    }, () => at);
    const next = async () => {
      at += GOAL_QUESTION_RECHECK_MS;
      far.fact("coo_1", Q);
      await Bun.sleep(0);
      return far.fact("coo_1", Q);
    };
    expect(far.fact("coo_1", Q)).toEqual({ open: true });
    await Bun.sleep(0);
    expect(far.fact("coo_1", Q)).toBeNull();
    expect(reads).toBe(1);
    there = thread("open");
    expect(await next()).toEqual({ open: true });
    there = "away";
    expect(await next()).toEqual({ open: true });
    there = thread("sent");
    expect(await next()).toEqual({ open: false, ended: Date.parse("2026-12-10T00:00:00Z") });
    there = null;
    expect(await next()).toBeNull();
    expect(reads).toBe(5);
  });
});

describe("createGoalReleases", () => {
  const settle = async () => { for (let n = 0; n < 6; n++) await Promise.resolve(); };

  test("reads a Plannotator PR's release once in the background, keeps a stable one, and reads a pending one again only after a while", async () => {
    let t = 0;
    const reads: string[] = [];
    const answers: Record<number, GoalReleaseRead> = { 5531: { release: "v0.29.36" }, 5600: { since: 1000 } };
    const releases = createGoalReleases(async (_root, n) => (reads.push(`${n}`), answers[n] ?? null), () => t);
    // Being read: it waits, with no time yet.
    expect(releases("/repo", "backnotprop/plannotator#5531")).toEqual({ since: null });
    expect(releases("/repo", "backnotprop/plannotator#5600")).toEqual({ since: null });
    await settle();
    expect(releases("/repo", "backnotprop/plannotator#5531")).toBe("v0.29.36");
    // Merged, in no release yet: since its merge.
    expect(releases("/repo", "backnotprop/plannotator#5600")).toEqual({ since: 1000 });
    expect(reads).toEqual(["5531", "5600"]);
    t = GOAL_RELEASE_RECHECK_MS;
    answers[5600] = { release: "v0.29.37" };
    releases("/repo", "backnotprop/plannotator#5600");
    await settle();
    expect(releases("/repo", "backnotprop/plannotator#5600")).toBe("v0.29.37");
    expect(releases("/repo", "someone/else#1")).toBeUndefined();
    expect(reads).toEqual(["5531", "5600", "5600"]);
  });

  test("a read that fails or finds no merge is not known: the goal goes by the merge instead of waiting for ever", async () => {
    const releases = createGoalReleases(async (_root, n) => {
      if (n === 1) throw new Error("History unavailable");
      return null;
    });
    releases("/repo", "backnotprop/plannotator#1");
    releases("/repo", "backnotprop/plannotator#2");
    await settle();
    expect(releases("/repo", "backnotprop/plannotator#1")).toBeUndefined();
    expect(releases("/repo", "backnotprop/plannotator#2")).toBeUndefined();
  });

  test("a thread on a linked computer reads from a Plannotator checkout here, as one here does; with none here, not known", async () => {
    const roots: string[] = [];
    const releases = createGoalReleases(async (root) => (roots.push(root), { release: "v0.29.36" }), Date.now, async () => "/here/plannotator");
    expect(releases(null, "backnotprop/plannotator#5531")).toEqual({ since: null });
    await settle();
    releases(null, "backnotprop/plannotator#5531");
    await settle();
    expect(releases(null, "backnotprop/plannotator#5531")).toBe("v0.29.36");
    expect(roots).toEqual(["/here/plannotator"]);
    const none = createGoalReleases(async () => ({ release: "v0.29.36" }), Date.now, async () => null);
    none(null, "backnotprop/plannotator#5531");
    await settle();
    expect(none(null, "backnotprop/plannotator#5531")).toBeUndefined();
  });

  test("a merged thread whose every merged PR shipped carries the newest release; one waiting carries when it merged", () => {
    const two = { count: 2, headline: { key: "backnotprop/plannotator#9", state: "merged" }, items: ["#9", "#36"].map((n) => ({ key: `backnotprop/plannotator${n}`, state: "merged", added_at: "2026-12-11T00:00:00Z", read_at: null, checks: null, review: null })) };
    const shipped = { "backnotprop/plannotator#9": "v0.29.9", "backnotprop/plannotator#36": "v0.29.36" } as Record<string, string>;
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, (pr) => shipped[pr] ?? { since: null })).toMatchObject({ end: "merged", shipped: "v0.29.36" });
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, (pr) => (pr.endsWith("#9") ? "v0.29.9" : { since: 5000 }))).toMatchObject({ end: "merged", shipped: null, since: 5000 });
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, () => ({ since: null }))).toMatchObject({ shipped: null, since: null });
    // Releases not known for a PR's repository (undefined): its shipping is not known, so the merge stands alone.
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, (pr) => (pr.endsWith("#9") ? "v0.29.9" : undefined)).shipped).toBeUndefined();
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, () => undefined).shipped).toBeUndefined();
  });
});

describe("archived goal threads with scoped coordinator list", () => {
  const restore: (() => void)[] = [];
  afterEach(() => {
    for (const undo of restore.splice(0).reverse()) undo();
  });
  const setEnv = (name: string, value: string) => {
    const before = process.env[name];
    process.env[name] = value;
    restore.push(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  };
  const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

  test("coordinator asks and watch still see goals whose threads were archived (merged or let go)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-goal-archived-")));
    restore.push(() => rmSync(root, { recursive: true, force: true }));
    const dataDir = join(root, "data");
    const folder = join(root, "ledger");
    for (const dir of [dataDir, folder]) mkdirSync(dir);
    setEnv("PLANNOTATOR_DATA_DIR", dataDir);
    setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
    setEnv("PLANNOTATOR_EXPERIMENTAL", "coordinator");
    setEnv("HOME", join(root, "home"));
    setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
    const realTimeout = globalThis.setTimeout;
    let ready = false;
    const held: (() => void)[] = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: []) => {
      if (ms !== COORDINATOR_WATCH_SETTLE_MS) return realTimeout(fn, ms, ...args);
      if (ready) return realTimeout(fn, 20);
      held.push(fn);
      return realTimeout(() => {}, 0);
    }) as typeof setTimeout;
    restore.push(() => void (globalThis.setTimeout = realTimeout));

    const server = await startInboxServer({
      dataDir,
      binaryPath: null,
      phones: false,
      tailscale,
      readProjectRepo: async () => null,
      launchHosts: () => [],
      refRunner: async () => ({ exitCode: 1, stdout: "", stderr: "disabled" }),
      threadPullFixture: () => ({
        "github.com/acme/ledger#701": { state: "merged", title: "Merged PR", checks: "passing", review: "approved" },
      }),
    });
    restore.push(() => server.stop());
    const { store } = server;
    const project = store.ensureProject({ name: "ledger", root: folder });
    const base = `http://127.0.0.1:${server.port}`;
    const own = { Origin: base, "Sec-Fetch-Site": "same-origin" };
    const bridge = { Authorization: `Bearer ${server.token}` };
    const post = async (path: string, headers: Record<string, string>, body: Record<string, unknown>) => {
      const res = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };
    const command = (body: Record<string, unknown>) => post("/api/inbox/coordinator", {}, { by: { host: "claude-code", session: "ses-coord" }, ...body });

    await post(INBOX_BRIDGE_POLL_PATH, bridge, { session: "ses-coord", host: "claude-code", project_path: folder, waitMs: 0 });
    const chat = store.startPersonThread({ project_id: project.id, body: "Track the goals.", to: { host: "claude-code", session: "ses-coord" }, idempotency_key: "chat" }).message;
    const mergedThread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses-w1", name: "Claude Code" }, subject: "Fix rounding", body: "Merged." }).message;
    store.changeThreadPulls({
      thread_id: mergedThread.id,
      add: [{ key: "github.com/acme/ledger#701", host: "github.com", owner: "acme", repo: "ledger", number: 701, url: "https://github.com/acme/ledger/pull/701" }],
      by: { kind: "agent", host: "claude-code", session: "ses-w1" },
    });
    store.setThreadPullState(mergedThread.id, "github.com/acme/ledger#701", "merged");
    const stoppedThread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses-w2", name: "Claude Code" }, subject: "Old idea", body: "Abandoned." }).message;
    // Unrelated archived threads to ensure scoped list skips them without dropping archived goal threads.
    for (let i = 0; i < 15; i++) {
      const extra = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses-extra-${i}`, name: "Claude Code" }, subject: `Archive ${i}`, body: "Done." }).message;
      store.resolveThread(extra.id, true);
    }

    await post("/api/inbox/coordinators", own, { serverSession: server.serverSession, thread_id: chat.id, name: "Desk" });
    await command({ verb: "adopt", thread: mergedThread.id });
    await command({ verb: "adopt", thread: stoppedThread.id });
    await command({ verb: "ask", key: "g-merged", name: "Fix rounding bug", state: "in-progress", from: chat.id, threads: [mergedThread.id] });
    await command({ verb: "ask", key: "g-stopped", name: "Try old idea", state: "in-progress", from: chat.id, threads: [stoppedThread.id] });

    // Archive both goal threads (and release stoppedThread): goals must still see both rows.
    store.resolveThread(mergedThread.id, true);
    await command({ verb: "release", thread: stoppedThread.id });
    store.resolveThread(stoppedThread.id, true);

    const check = (await command({ verb: "asks", check: true })) as { text: string; json: { flags?: { key: string; kind: string }[] } };
    expect(check.text).toContain("g-merged");
    expect(check.text).toContain("g-stopped");
    expect(check.text).toContain("#701");
    expect(check.text).toContain("let go");

    ready = true;
    for (const look of held) look();

    // Watch look also detects the settled goals on the archived threads and writes a batch naming both.
    let found = false;
    for (let i = 0; i < 40; i++) {
      const messages = store.windowThread(chat.id)?.messages ?? [];
      const note = messages.find((m) => m.coordinator_note?.kind === "watch" && m.body.includes("Goals to check"));
      if (note) {
        expect(note.body).toContain("g-merged");
        expect(note.body).toContain("g-stopped");
        found = true;
        break;
      }
      await Bun.sleep(25);
    }
    expect(found).toBe(true);

    // A question in a thread it does not manage: how it stands is read, and nothing of it is said.
    const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses-other", name: "Claude Code" }, subject: "Names", body: ":::question\nWhich secret name?\n\n- [ ] Harbor\n- [ ] Ledger\n:::" }).message;
    const question = `${asked.id}/${store.questionsOf(asked.id)[0]!.key}`;
    const kept = JSON.stringify(await command({ verb: "ask", key: "g-stopped", keep: "Waits for a name.", waits_on: question }));
    expect(kept).toContain(question);
    expect(kept).not.toContain("secret");
  });
});

/**
 * Send on a code review opened from a T3 Code thread whose Claude T3 stopped
 * (review-t3-wake.ts): the thread is woken once, then the decision goes in.
 *
 * The real Bun review server, the mod lease watch over a `watcher.json` in a
 * temp folder, and T3's `t3` command faked in a scratch home
 * (tests/helpers/fake-t3.ts). T3 starting the thread's Claude again, whose mod
 * then takes the lease back, is played by `resumeOnWake`. No T3 and no Claude
 * run; nothing touches the real home.
 *
 * What regresses if this fails: a live thread gets a stray turn; a stopped
 * thread's Send is refused, or "sent" to nobody; the wake turn lands in the
 * person's thread twice; or Send runs past the page's 30 s and loses its words.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startReviewServer } from "@plannotator/server/review";
import { createAgentEnvironmentFor } from "@plannotator/server/inbox-agents";
import { createT3Local } from "@plannotator/server/inbox-t3-local";
import { DECISION_SEND_TIMEOUT_MS } from "@plannotator/ui/utils/sendFailure";
import { createFakeAgents } from "../../../tests/helpers/fake-agents";
import { makeFakeT3Home, type FakeT3Home } from "../../../tests/helpers/fake-t3";
import { AGENT_GONE_EXIT_CODE, endReviewWhenAgentGone, modLeaseAgentWatch } from "./review-agent-watch";
import { REVIEW_T3_WAKE_MESSAGE, reviewT3ThreadOf, reviewT3Wake } from "./review-t3-wake";

const THREAD = "thread:project:5b1d2c3e-0f1a-4b2c-8d3e-4f5a6b7c8d9e:7c6d5e4f-3a2b-4c1d-9e0f-1a2b3c4d5e6f";
const T3_ENV = { CLAUDE_CODE_ENTRYPOINT: "t3-code", T3CODE_THREAD_ID: THREAD, PLANNOTATOR_SESSION_TAG: `t3:${THREAD}` };
const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_AI", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE"] as const;
/** The stopped Claude's pid, and the one T3 starts for the wake. */
const OLD_PID = 70001;
const NEW_PID = 70002;

const saved: Record<string, string | undefined> = {};
const cleanup: (() => void)[] = [];
let dataDir = "";

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-review-t3-wake-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_AI = "disabled";
  process.env.PLANNOTATOR_REMOTE = "0";
  delete process.env.PLANNOTATOR_PORT;
});

afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key]!;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

const json = { "Content-Type": "application/json" };
const patch = () => `diff --git a/src/ledger.ts b/src/ledger.ts\n--- a/src/ledger.ts\n+++ b/src/ledger.ts\n@@ -1 +1 @@\n-a${Math.random()}\n+b\n`;
const DRAFT = [{ id: "c1", type: "comment", scope: "line", filePath: "src/ledger.ts", lineStart: 1, lineEnd: 1, side: "new", text: "Round before summing." }];
const FEEDBACK = { approved: false, feedback: "Round before summing.", annotations: [{ id: "c1" }] };
const APPROVAL = { approved: true, feedback: "", annotations: [] };

/**
 * A review opened in a T3 thread's Claude: `alive` names the processes that run (the lease's
 * holder among them while the thread's Claude runs). Budgets default to the real ones.
 */
async function world(options: {
  holderRunning: boolean;
  t3State?: Parameters<FakeT3Home["setState"]>[0];
  sendMs?: number;
  returnWaitMs?: number;
  /** The review's environment (default: a T3 thread's own Claude). */
  env?: Record<string, string>;
  /** The Claude's lease released at its end (owner null), rather than held. */
  released?: boolean;
}) {
  const agents = createFakeAgents("plannotator-review-t3-wake-");
  cleanup.push(() => agents.remove());
  const t3Home = makeFakeT3Home(agents.home, {}, { t3Threads: [THREAD] });
  if (options.t3State) t3Home.setState(options.t3State);
  const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: agents.home, env: agents.env });
  const t3 = createT3Local({ environment, sendTimeoutMs: options.sendMs ?? 8_000 });
  cleanup.push(() => t3.stop());
  const leaseFile = join(agents.root, "watcher.json");
  const alive = new Set<number>(options.holderRunning ? [OLD_PID] : []);
  writeFileSync(leaseFile, JSON.stringify({ owner: options.released ? null : "claude-old", at: 1, pid: OLD_PID }));
  const watch = modLeaseAgentWatch({
    readLease: () => {
      try {
        return readFileSync(leaseFile, "utf8");
      } catch {
        return null;
      }
    },
    now: Date.now,
    pidAlive: (pid) => alive.has(pid),
  });
  const wake = reviewT3Wake(watch, { env: options.env ?? T3_ENV, t3, ...(options.sendMs ? { sendMs: options.sendMs } : {}), ...(options.returnWaitMs ? { returnWaitMs: options.returnWaitMs } : {}) });
  // As index.ts wires it: no wake, and the mod's watch decides as before.
  const agentWatch = wake?.watch ?? watch;
  const server = await startReviewServer({
    rawPatch: patch(),
    gitRef: "HEAD",
    htmlContent: MINIMAL_HTML,
    agentPresence: () => agentWatch.presence(),
    reviveAgent: wake?.revive,
  });
  cleanup.push(() => server.stop());
  let decided = false;
  void server.waitForDecision().then(() => {
    decided = true;
  });

  /** T3 starting the thread's Claude for the wake turn, and the mod there taking the lease back. */
  const comeBack = () => {
    alive.add(NEW_PID);
    writeFileSync(leaseFile, JSON.stringify({ owner: "claude-new", at: 2, pid: NEW_PID }));
  };
  let resuming: ReturnType<typeof setInterval> | null = null;
  const resumeOnWake = (afterMs = 0) => {
    resuming = setInterval(() => {
      if (!t3Home.turns().some(([thread, text]) => thread === THREAD && text === REVIEW_T3_WAKE_MESSAGE)) return;
      clearInterval(resuming!);
      setTimeout(comeBack, afterMs);
    }, 20);
  };
  cleanup.push(() => {
    if (resuming) clearInterval(resuming);
  });

  return {
    t3Home,
    server,
    hasWake: wake !== null,
    decided: () => decided,
    comeBack,
    resumeOnWake,
    send: async (body: Record<string, unknown> = FEEDBACK) => {
      if (body.approved === true) {
        const { snapshotId } = await (await fetch(`${server.url}/api/diff`)).json();
        body = { ...body, snapshotId };
      }
      return fetch(`${server.url}/api/feedback`, { method: "POST", headers: json, body: JSON.stringify(body) });
    },
    saveDraft: () => fetch(`${server.url}/api/draft`, { method: "POST", headers: json, body: JSON.stringify({ annotations: [], codeAnnotations: DRAFT, globalAttachments: [] }) }),
    draft: async () => ((await (await fetch(`${server.url}/api/draft`)).json()) as { codeAnnotations?: unknown }).codeAnnotations,
    /** Every `t3 thread send` call, and the wake turns T3 took into the thread. */
    sendCalls: () => t3Home.sends().length,
    wakeTurns: () => t3Home.turns().filter(([thread, text]) => thread === THREAD && text === REVIEW_T3_WAKE_MESSAGE).length,
  };
}

describe("Send on a review from a T3 thread", () => {
  test("whose Claude still runs: no turn goes into the thread, and the feedback is taken as before", async () => {
    const w = await world({ holderRunning: true });
    const reply = await w.send();
    expect(reply.status).toBe(200);
    expect(await w.server.waitForDecision()).toMatchObject({ approved: false, feedback: "Round before summing." });
    expect(w.t3Home.calls()).toEqual([]);
  });

  test("whose Claude T3 stopped: one wake turn, then the feedback is taken once the thread's Claude is back", async () => {
    const w = await world({ holderRunning: false });
    w.resumeOnWake(300);
    const reply = await w.send();
    expect(reply.status).toBe(200);
    expect(await w.server.waitForDecision()).toMatchObject({ approved: false, feedback: "Round before summing." });
    expect(w.wakeTurns()).toBe(1);
    expect(w.sendCalls()).toBe(1);
  });

  test("an approval wakes it the same way, once", async () => {
    const w = await world({ holderRunning: false });
    w.resumeOnWake(100);
    expect((await w.send(APPROVAL)).status).toBe(200);
    expect(await w.server.waitForDecision()).toMatchObject({ approved: true });
    expect(w.wakeTurns()).toBe(1);
  });

  test("a double click and a second tab share one wake and take one decision", async () => {
    const w = await world({ holderRunning: false });
    w.resumeOnWake(200);
    const replies = await Promise.all([w.send(), w.send(), w.send(APPROVAL)]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(w.sendCalls()).toBe(1);
    expect(w.wakeTurns()).toBe(1);
  });

  test("a wake that never answers ends inside the page's 30 s: refused as away, words kept, nothing decided", async () => {
    // The real budgets: T3's command takes the turn and then never answers.
    const w = await world({ holderRunning: false, t3State: "taken-then-hang" });
    expect((await w.saveDraft()).ok).toBe(true);
    const started = Date.now();
    const reply = await w.send();
    const took = Date.now() - started;
    expect(reply.status).toBe(409);
    expect(((await reply.json()) as { code: string }).code).toBe("agent_away");
    expect(took).toBeLessThan(DECISION_SEND_TIMEOUT_MS - 5_000);
    expect(await w.draft()).toEqual(DRAFT);
    expect(w.decided()).toBe(false);
    expect(w.wakeTurns()).toBe(1);
  }, 40_000);

  test("Retry after a wake that failed puts no second turn in; it goes through once the Claude is back", async () => {
    // Budgets long enough for the fake `t3` (a script that starts Bun) to take the turn on a loaded runner.
    const w = await world({ holderRunning: false, t3State: "taken-then-hang", sendMs: 2_000, returnWaitMs: 2_000 });
    expect((await w.saveDraft()).ok).toBe(true);
    expect((await w.send()).status).toBe(409);
    w.t3Home.setState("up");
    expect((await w.send()).status).toBe(409);
    expect(w.sendCalls()).toBe(1);
    expect(await w.draft()).toEqual(DRAFT);
    w.comeBack();
    expect((await w.send()).status).toBe(200);
    expect(await w.server.waitForDecision()).toMatchObject({ feedback: "Round before summing." });
    expect(w.sendCalls()).toBe(1);
    expect(w.wakeTurns()).toBe(1);
  }, 20_000);

  test("with T3 closed nothing goes in and Send is refused at once; a Retry once T3 runs wakes it", async () => {
    const w = await world({ holderRunning: false, t3State: "down", returnWaitMs: 3_000 });
    const started = Date.now();
    const reply = await w.send();
    expect(reply.status).toBe(409);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(w.t3Home.turns()).toEqual([]);
    w.t3Home.setState("up");
    w.resumeOnWake(100);
    expect((await w.send()).status).toBe(200);
    expect(w.wakeTurns()).toBe(1);
  }, 20_000);

  test("a deleted thread: Send is refused at once, not after the wait; each Retry asks T3 again, and one goes through once T3 has the thread", async () => {
    // The real budgets: the 12 s wait for the Claude must not be spent.
    const w = await world({ holderRunning: false, t3State: "gone" });
    expect((await w.saveDraft()).ok).toBe(true);
    let started = Date.now();
    const reply = await w.send();
    expect(reply.status).toBe(409);
    expect(((await reply.json()) as { code: string }).code).toBe("agent_away");
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(w.t3Home.turns()).toEqual([]);
    // Nothing was taken, so the one wake is not spent: the Retry asks again, and is refused as fast.
    started = Date.now();
    expect((await w.send()).status).toBe(409);
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(w.sendCalls()).toBe(2);
    expect(await w.draft()).toEqual(DRAFT);
    expect(w.decided()).toBe(false);
    w.t3Home.setState("up");
    w.resumeOnWake(100);
    expect((await w.send()).status).toBe(200);
    expect(w.wakeTurns()).toBe(1);
  }, 30_000);

  test("T3's command errs after taking the turn: Send is refused at once; the Retry waits for the Claude and puts no second turn in", async () => {
    const w = await world({ holderRunning: false, t3State: "taken-then-fail" });
    const started = Date.now();
    expect((await w.send()).status).toBe(409);
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(w.wakeTurns()).toBe(1);
    // The Claude T3 started for that turn takes the lease a moment after the Retry arrives.
    const retry = w.send();
    w.resumeOnWake(1_000);
    expect((await retry).status).toBe(200);
    expect(await w.server.waitForDecision()).toMatchObject({ feedback: "Round before summing." });
    expect(w.sendCalls()).toBe(1);
    expect(w.wakeTurns()).toBe(1);
  }, 30_000);

  test("a review from a `claude` started inside the thread (tagged as its own session): no wake, and Send is refused as before", async () => {
    // T3's two variables are inherited; the mod of that Claude tags it `claude-code:<id>`.
    const w = await world({ holderRunning: false, released: true, env: { ...T3_ENV, PLANNOTATOR_SESSION_TAG: "claude-code:5f0e8d1c" } });
    expect(w.hasWake).toBe(false);
    const reply = await w.send();
    expect(reply.status).toBe(410);
    expect(((await reply.json()) as { code: string }).code).toBe("agent_gone");
    expect(w.t3Home.calls()).toEqual([]);
  });
});

describe("which reviews have a T3 wake", () => {
  const watchOf = (now: () => number, holderRunning: boolean) =>
    modLeaseAgentWatch({ readLease: () => JSON.stringify({ owner: "claude-old", at: 1, pid: OLD_PID }), now, pidAlive: () => holderRunning });
  const installed = (yes: boolean) => ({ installed: () => yes, send: async () => ({ sent: true as const }) });

  test("only a mod launch in a T3 thread's own Claude", () => {
    const watch = watchOf(Date.now, false);
    expect(reviewT3ThreadOf(T3_ENV)).toBe(THREAD);
    expect(reviewT3Wake(watch, { env: T3_ENV, t3: installed(true) })).not.toBeNull();
    expect(reviewT3Wake(watch, { env: { ...T3_ENV, CLAUDE_CODE_ENTRYPOINT: "cli" }, t3: installed(true) })).toBeNull();
    expect(reviewT3Wake(watch, { env: { ...T3_ENV, T3CODE_THREAD_ID: "launch:abc" }, t3: installed(true) })).toBeNull();
    expect(reviewT3Wake(watch, { env: { ...T3_ENV, PLANNOTATOR_SESSION_TAG: "t3:another-thread" }, t3: installed(true) })).toBeNull();
    expect(reviewT3Wake(watch, { env: { ...T3_ENV, PLANNOTATOR_SESSION_TAG: "claude-code:5f0e8d1c" }, t3: installed(true) })).toBeNull();
    expect(reviewT3Wake(watch, { env: { CLAUDE_CODE_ENTRYPOINT: "t3-code", T3CODE_THREAD_ID: THREAD }, t3: installed(true) })).toBeNull();
    expect(reviewT3Wake({ kind: "parent", presence: () => "gone", ended: () => true }, { env: T3_ENV, t3: installed(true) })).toBeNull();
    expect(reviewT3Wake(null, { env: T3_ENV, t3: installed(true) })).toBeNull();
  });

});

describe("how a review from a T3 thread whose Claude stopped ends", () => {
  /** The mod's watch over a lease nobody renews; every look is 5 s later (a longer gap counts as sleep). */
  const stoppedWatch = () => {
    let t = 1_000_000;
    return modLeaseAgentWatch({ readLease: () => JSON.stringify({ owner: "claude-old", at: 1, pid: OLD_PID }), now: () => (t += 5_000), pidAlive: () => false });
  };
  const installed = (yes: boolean) => ({ installed: () => yes, send: async () => ({ sent: true as const }) });
  /** The end timer as index.ts starts it, over a stand-in for the review server. */
  function ending(options: { t3: boolean; tabs: () => number; decided?: () => boolean }) {
    const wake = reviewT3Wake(stoppedWatch(), { env: T3_ENV, t3: installed(options.t3) })!;
    const told: boolean[] = [];
    const events: string[] = [];
    const exits: number[] = [];
    const server = {
      setAgentGone: (gone: boolean) => {
        if (options.decided?.()) return false;
        told.push(gone);
        return true;
      },
      openTabs: options.tabs,
      stop: () => events.push("stop"),
    };
    const stop = endReviewWhenAgentGone(wake.watch, wake.endServer(server), { everyMs: 5, noTabMs: 50, exit: (code) => exits.push(code) });
    cleanup.push(stop);
    return { wake, told, events, exits };
  }
  const until = async (done: () => boolean, ms = 5_000) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end; ) await Bun.sleep(10);
  };

  test("stays while a tab has it (Send can still wake the thread), the page never told; ends once no tab has it, with the agent-gone code", async () => {
    let tabs = 1;
    const e = ending({ t3: true, tabs: () => tabs });
    // Well past the lease's two minutes (24 looks) on the review's clock.
    await until(() => e.told.length > 0);
    await Bun.sleep(300);
    expect(e.told.length).toBeGreaterThan(0);
    expect(e.exits).toEqual([]);
    expect(e.wake.watch.presence()).toBe("away");
    tabs = 0;
    await until(() => e.exits.length > 0);
    expect(e.exits).toEqual([AGENT_GONE_EXIT_CODE]);
    expect(e.events).toEqual(["stop"]);
    expect(e.told).not.toContain(true);
  });

  test("a decision taken: never ended", async () => {
    const e = ending({ t3: true, tabs: () => 0, decided: () => true });
    await Bun.sleep(600);
    expect(e.exits).toEqual([]);
    expect(e.events).toEqual([]);
  });

  test("no `t3` command here: the page is told the agent is gone, as before", async () => {
    const e = ending({ t3: false, tabs: () => 1 });
    await until(() => e.told.includes(true));
    expect(e.told).toContain(true);
    expect(e.wake.watch.presence()).toBe("gone");
  });
});

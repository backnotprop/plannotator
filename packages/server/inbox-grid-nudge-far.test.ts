/**
 * Grid's Nudge across linked computers (approval "inbox-agent-grid", round 4; the owner, 2026-11-24: "Whatever I can do
 * on one computer, I should be able to do across computers"), on two real Inboxes linked both ways, Grid on. Studio's
 * window nudges a stale line whose thread lives on the Mini: the row Studio reads carries where the nudge goes on the
 * Mini, the nudge goes through the reply route's forward and lands in the Mini's thread once, as the person's reply
 * with its words exactly, and Studio's next read says when it went. Another press in that same quiet stretch (another
 * key: another window, the list's picks) is refused by the Mini (`409 nudge_sent`, nothing written). Once the agent
 * wrote again (a new stretch), the Mini asleep: the press is held (202) and delivered once when it is back, never
 * twice, and a second press under another key while it waits is the same held one. The other way, the Mini nudging
 * Studio's thread (Checklist on there): held once, and refused at delivery when Studio's work moved meanwhile, by a
 * step (`409 thread_moved_on`, nothing written). Starts two Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { gridNudgeKey } from "@plannotator/shared/inbox/grid-nudge-key";
import { startInboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

/** No real tailscale ever runs: serve holds nothing. */
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const ASK = "Please finish it, or tell me in a few words why it stopped.";

describe("a nudge on another computer's thread", () => {
  const dirs: string[] = [];
  const was = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    process.env.PLANNOTATOR_EXPERIMENTAL = "grid";
  });
  afterAll(() => {
    if (was.sandbox === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = was.sandbox;
    if (was.experimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
    else process.env.PLANNOTATOR_EXPERIMENTAL = was.experimental;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  // `steps`: the Checklist switch on there (a step moves a thread's stretch only while it is on, as on Grid).
  const start = (dataDir: string, steps?: true) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, ...(steps ? { steps } : {}) });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  const post = async (port: number, path: string, body: Json) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(port) }, body: JSON.stringify({ serverSession: health.serverSession, ...body }) });
  };
  const gridRow = async (port: number, thread: string) =>
    ((await get(port, "/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&grid=1")).sections as Json[]).flatMap((s) => s.threads as Json[]).find((row) => row.thread_id === thread);

  test("lands once in the Mini's thread as the person's reply, its words exactly; refused again in that stretch; in a new one, held while the Mini sleeps, delivered once", async () => {
    const dataStudio = scratch("plannotator-grid-nudge-studio-");
    const dataMini = scratch("plannotator-grid-nudge-mini-");
    const studio = await start(dataStudio);
    let mini = await start(dataMini);
    try {
      const offered = (await (await fetch(`${at(mini.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(mini.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const miniId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;

      // The Mini's agent opened a PR thread and went quiet.
      const project = mini.store.ensureProject({ name: "harbor", root: "/work/harbor" });
      const agent = { kind: "agent" as const, host: "claude-code", session: "ses_tide", name: "Claude Code" };
      const opened = mini.store.sendMessage({ project_id: project.id, author: agent, thread: "Haptics on save", body: "Opened #22." }).message;
      const failing = mini.store.sendMessage({ project_id: project.id, author: agent, body: "One test fails on the simulator.", reply_to: opened.id }).message;

      // Studio's Grid read carries where a nudge goes on the Mini.
      await waitFor("the Mini's row on Studio's Grid read", async () => (await gridRow(studio.port, opened.thread_id))?.grid_nudge?.to === failing.id, 20_000);
      const row = (await gridRow(studio.port, opened.thread_id))!;
      expect(row.machine).toBe(miniId);
      // `seq`: the thread's newest seq on the Mini, which a reply forwarded there must carry (Rule 11). `quiet_from`: where
      // the Mini says the quiet stretch began (Grid's rule), the agent's last message.
      expect(row.grid_nudge).toEqual({ to: failing.id, seq: mini.store.messageCursor(failing.id)!, agent: { host: "claude-code", session: "ses_tide" }, taken: 0, last: null, quiet_from: expect.any(String) });
      expect(Date.parse(row.grid_nudge.quiet_from)).toBe(Date.parse(failing.created_at));

      const words = `Haptics on save has been quiet for 3 h 37 min, with tests failing on #22. ${ASK}`;
      const key = (turn: number) => gridNudgeKey({ thread: opened.thread_id, quietFrom: Date.parse(failing.created_at), turn, taken: 0 });
      const nudge = (key: string) =>
        post(studio.port, `/api/inbox/m/${miniId}/messages/${failing.id}/reply`, { idempotency_key: key, words, questions: [], seen_through_seq: row.grid_nudge!.seq, nudge: { quiet_from: failing.created_at } });
      const nudgesOnMini = () => mini.store.thread(opened.thread_id)!.messages.filter((m) => m.nudge);

      expect((await nudge(key(1))).status).toBe(200);
      expect((await nudge(key(1))).status).toBe(200);
      expect(nudgesOnMini().length).toBe(1);
      const first = nudgesOnMini()[0]!;
      // A reply to the agent's last message there, so it goes to that agent (ses_tide) as a typed reply would.
      expect([first.author.kind, first.body, first.reply_to]).toEqual(["person", words, failing.id]);
      expect("nudge" in mini.store.agentThread(opened.thread_id)!.messages.at(-1)!).toBe(false);
      await waitFor("the nudge on Studio's Grid read", async () => (await gridRow(studio.port, opened.thread_id))?.grid_nudge?.last?.at === first.created_at, 20_000);

      // Another press in the same quiet stretch under another key (another window, the list's picks, a crafted call):
      // the Mini refuses it, and Studio answers the Mini's refusal, so the window can say it. Nothing written.
      const twice = await nudge(key(2));
      expect([twice.status, ((await twice.json()) as Json).code]).toEqual([409, "nudge_sent"]);
      expect(nudgesOnMini().length).toBe(1);

      // The agent writes again, past the few seconds' slack after the nudge: a new quiet stretch, which may be nudged.
      await new Promise((resolve) => setTimeout(resolve, 5500));
      const back = mini.store.sendMessage({ project_id: project.id, author: agent, body: "Stubbed the engine; one more test fails.", reply_to: failing.id }).message;
      await waitFor("the new stretch on Studio's Grid read", async () => (await gridRow(studio.port, opened.thread_id))?.grid_nudge?.to === back.id, 20_000);
      const later = (await gridRow(studio.port, opened.thread_id))!.grid_nudge!;
      expect(Date.parse(later.quiet_from)).toBe(Date.parse(back.created_at));
      const wordsLater = `Haptics on save has been quiet for 3 h 2 min. ${ASK}`;
      const keyLater = (turn: number) => gridNudgeKey({ thread: opened.thread_id, quietFrom: Date.parse(back.created_at), turn, taken: 0 });
      const nudgeLater = (key: string) =>
        post(studio.port, `/api/inbox/m/${miniId}/messages/${back.id}/reply`, { idempotency_key: key, words: wordsLater, questions: [], seen_through_seq: later.seq, nudge: { quiet_from: back.created_at } });

      // The Mini asleep: held (202), delivered once when it is back, and a second press of the same key writes nothing.
      // A press under another key while it is held (another window, a later turn) answers the held one: one nudge.
      mini.stop();
      await waitFor("the Mini offline on Studio", async () => ((await get(studio.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === miniId)?.state === "offline", 30_000);
      expect((await nudgeLater(keyLater(1))).status).toBe(202);
      const again = await nudgeLater(keyLater(2));
      expect([again.status, ((await again.json()) as Json).outbox?.key]).toEqual([202, keyLater(1)]);
      mini = await start(dataMini);
      await waitFor("the held nudge on the Mini", () => nudgesOnMini().length === 2, 45_000);
      expect((await nudgeLater(keyLater(1))).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(nudgesOnMini().length).toBe(2);
      expect(nudgesOnMini().map((m) => [m.body, m.reply_to])).toEqual([
        [words, failing.id],
        [wordsLater, back.id],
      ]);
    } finally {
      studio.stop();
      mini.stop();
    }
  }, 150_000);

  test("the other way, Mini nudging Studio's thread (Checklist on there): held once while Studio sleeps, and refused at delivery because a step moved the work meanwhile", async () => {
    const dataStudio = scratch("plannotator-grid-nudge-studio2-");
    const dataMini = scratch("plannotator-grid-nudge-mini2-");
    // The Checklist on Studio: its steps are what move the work below.
    let studio = await start(dataStudio, true);
    const mini = await start(dataMini);
    try {
      const offered = (await (await fetch(`${at(mini.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(mini.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const studioId = (await get(studio.port, "/api/inbox/threads?machines=1")).self as string;
      const studioOnMini = async () => ((await get(mini.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === studioId);
      await waitFor("Studio linked on the Mini", async () => (await studioOnMini())?.state === "online", 30_000);

      // Studio's agent went quiet in a thread of its own.
      const project = studio.store.ensureProject({ name: "harbor", root: "/work/harbor" });
      const agent = { kind: "agent" as const, host: "claude-code", session: "ses_ship", name: "Claude Code" };
      const quiet = studio.store.sendMessage({ project_id: project.id, author: agent, thread: "Release notes", body: "Drafted the notes." }).message;
      const seq = studio.store.messageCursor(quiet.id)!;
      // Then the work moved (its steps changed) after the stretch began, past the few seconds' slack.
      await new Promise((resolve) => setTimeout(resolve, 5500));
      studio.store.setThreadSteps({ thread_id: quiet.thread_id, agent, steps: [{ step: "Write the notes", status: "doing" }] });

      const words = `Release notes has been quiet for 3 h 5 min. ${ASK}`;
      const key = (turn: number) => gridNudgeKey({ thread: quiet.thread_id, quietFrom: Date.parse(quiet.created_at), turn, taken: 0 });
      const nudge = (k: string) => post(mini.port, `/api/inbox/m/${studioId}/messages/${quiet.id}/reply`, { idempotency_key: k, words, questions: [], seen_through_seq: seq, nudge: { quiet_from: quiet.created_at } });
      const nudgesOnStudio = () => studio.store.thread(quiet.thread_id)!.messages.filter((m) => m.nudge);

      studio.stop();
      await waitFor("Studio offline on the Mini", async () => (await studioOnMini())?.state === "offline", 30_000);
      expect((await nudge(key(1))).status).toBe(202);
      const again = await nudge(key(2));
      expect([again.status, ((await again.json()) as Json).outbox?.key]).toEqual([202, key(1)]);

      studio = await start(dataStudio, true);
      // Delivered when Studio is back, and refused there: the outbox keeps the refusal, the thread no nudge.
      let answer: Response | null = null;
      await waitFor("the held nudge settled", async () => (answer = await nudge(key(1))).status !== 202, 45_000);
      expect(answer!.status).toBe(409);
      expect(((await answer!.json()) as Json).code).toBe("thread_moved_on");
      expect(nudgesOnStudio()).toEqual([]);
    } finally {
      studio.stop();
      mini.stop();
    }
  }, 120_000);
});

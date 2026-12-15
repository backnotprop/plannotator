/**
 * "Check on a schedule" (inbox-super-watch.ts): a super thread whose only trigger is `{ kind: "watch" }` starts an
 * agent every N minutes on the shared clock, one at a time, stops it at its limit, when switched off, changed or
 * deleted, and when Super Threads go off; the agent writes into the thread only through `plannotator inbox bring`
 * (the verdict route), and keeps one notes file per super thread across checks. A fake launcher and a fake clock: no
 * agent, no Inbox server, no network.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { memoryVault } from "./inbox-secret-vault";
import { createInboxSuperThreads } from "./inbox-super";
import { superThreadsRoute } from "./inbox-super-routes";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const MIN = 60_000;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function world(options: { limitMs?: number; deliveredFirstTurn?: boolean; gate?: Promise<void> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "super-watch-"));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  let clock = Date.parse("2026-12-10T09:00:00.000Z");
  let on = true;
  const started: Array<{ superThreadId: string; agent: string; model?: string; promptText: string; launchId: string; watch?: string }> = [];
  const stopped: string[] = [];
  let n = 0;
  const sup = createInboxSuperThreads({
    dataDir: dir,
    store,
    on: () => on,
    resolveProject: async (p) => store.ensureProject({ name: "harbor", root: p }),
    composioVault: memoryVault(),
    curateLauncher: {
      startEphemeral: async ({ superThreadId, curator, promptText, watch }) => {
        n += 1;
        const launchId = `lch_${n}`;
        started.push({ superThreadId, agent: curator.agent, ...(curator.model ? { model: curator.model } : {}), promptText, launchId, ...(watch ? { watch } : {}) });
        if (options.gate) await options.gate;
        return { ok: true, launchId, session: `ses_${n}`, host: curator.agent, deliveredFirstTurn: options.deliveredFirstTurn ?? false };
      },
      stopEphemeral: (launchId) => void stopped.push(launchId),
    },
    watchRunLimitMs: options.limitMs ?? 60 * MIN,
    now: () => clock,
    paceMs: 1,
    perThreadGapMs: 1,
  });
  const advance = (ms: number) => {
    clock += ms;
  };
  const runOf = (i: number) => /plannotator inbox bring (swr_\w+)/.exec(started[i]!.promptText)![1]!;
  const notesOf = (i: number) => /Your notes: (\S+AGENTS\.md)/.exec(started[i]!.promptText)![1]!;
  return { dir, store, sup, started, stopped, advance, runOf, notesOf, setOn: (v: boolean) => void (on = v) };
}

const pagerduty = {
  name: "checkout-api incidents",
  triggers: [{ kind: "watch", what: "The checkout-api service on harbor: any new incident, and when one is acknowledged or resolved.", every_minutes: 10, toolkit: "pagerduty", toolkit_name: "PagerDuty" }],
};

describe("a scheduled watch runs on its interval, one at a time", () => {
  test("the first tick starts a check; the next waits for the interval and for the run before it to end", async () => {
    const w = world();
    const row = await w.sup.create(pagerduty);
    expect(row.reach).toBe("every");
    // No model picked: the agent's cheap one.
    expect(row.model).toBe("haiku");
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(1);
    expect(w.started[0]).toMatchObject({ superThreadId: row.id, agent: "claude-code", model: "haiku" });

    // Before the interval: nothing more.
    w.advance(5 * MIN);
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(1);

    // Interval passed while the first run is still out (limit 60 min here, so it is not stopped): still one.
    w.advance(6 * MIN);
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(1);
    expect(w.stopped).toEqual([]);

    // The run ends (its agent says nothing is new): the next tick past the interval starts the next check.
    w.sup.applyVerdict({ action: "quiet", event_id: w.runOf(0), why: "nothing new" });
    expect(w.stopped).toEqual(["lch_1"]);
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(2);
    expect(w.runOf(1)).not.toBe(w.runOf(0));
  });

  test("a check is stopped at its time limit", async () => {
    const w = world({ limitMs: 20 });
    await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(w.stopped).toEqual(["lch_1"]);
    // Its post command answers that it ended, and nothing is written.
    expect(() => w.sup.applyVerdict({ action: "bring", event_id: w.runOf(0), why: "late" })).toThrow(/has ended/);
    expect(w.store.listRows({}).length).toBe(0);
  });

  test("a host that does not start with a turn is woken with the words; one that does is not", async () => {
    const w = world();
    const row = await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    expect(w.sup.curateWakes.pendingFor("ses_1").map((c) => c.body)).toEqual([w.started[0]!.promptText]);

    const v = world({ deliveredFirstTurn: true });
    await v.sup.create(pagerduty);
    v.sup.tick();
    await settle();
    expect(v.sup.curateWakes.pendingFor("ses_1")).toEqual([]);
    expect(row.id).toBeTruthy();
  });
});

describe("switching it off stops it", () => {
  test("the thread switched off, changed or deleted stops its check; Super Threads off stops every check and starts none", async () => {
    const w = world();
    const a = await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    w.sup.setOn(a.id, false);
    expect(w.stopped).toEqual(["lch_1"]);
    w.advance(20 * MIN);
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(1);

    w.sup.setOn(a.id, true);
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(2);
    await w.sup.update(a.id, { model: "sonnet" });
    expect(w.stopped).toEqual(["lch_1", "lch_2"]);

    w.advance(20 * MIN);
    w.sup.tick();
    await settle();
    expect(w.started.at(-1)!.model).toBe("sonnet");
    w.sup.remove(a.id);
    expect(w.stopped).toHaveLength(3);

    const b = await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    const before = w.started.length;
    w.setOn(false);
    w.sup.changed();
    expect(w.stopped.at(-1)).toBe(w.started.at(-1)!.launchId);
    w.advance(30 * MIN);
    w.sup.tick();
    await settle();
    expect(w.started.length).toBe(before);
    expect(b.id).toBeTruthy();
  });

  test("a check started while the thread is switched off is stopped as soon as it starts", async () => {
    let release!: () => void;
    const w = world({ gate: new Promise<void>((resolve) => (release = resolve)) });
    const a = await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    // Still starting: switched off now, then its start answers.
    w.sup.setOn(a.id, false);
    expect(w.stopped).toEqual([]);
    release();
    await settle();
    expect(w.stopped).toEqual(["lch_1"]);
    expect(w.sup.watch.running(a.id)).toBeNull();
  });
});

describe("it writes to the thread only through the agent's command", () => {
  test("bring <run> posts one finding as a brought event; the same finding again is written once", async () => {
    const w = world();
    const row = await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    expect(w.store.listRows({}).length).toBe(0);
    const run = w.runOf(0);
    const posted = w.sup.applyVerdict({ action: "bring", event_id: run, why: "A new P1 on checkout-api; payments are failing.", summary: "INC-4412 opened 09:02, P1, unacknowledged.", by: { host: "claude-code" } });
    expect(posted.action).toBe("bring");
    const again = w.sup.applyVerdict({ action: "bring", event_id: run, why: "A new P1 on checkout-api; payments are failing.", summary: "INC-4412 opened 09:02, P1, unacknowledged." });
    expect(again.message_id).toBe(posted.message_id);
    const second = w.sup.applyVerdict({ action: "bring", event_id: run, why: "INC-4398 was resolved after 3 hours.", summary: "INC-4398 resolved by Bob Tully." });
    const msgs = w.store.threadMessages(posted.thread_id!);
    expect(msgs).toHaveLength(2);
    expect(second.thread_id).toBe(posted.thread_id);
    expect(msgs[0]!.super_event).toMatchObject({ super_id: row.id, source: "composio", toolkit: "pagerduty", brought: { by: { name: "Claude Code" }, why: "A new P1 on checkout-api; payments are failing." } });
    // Filed under its app, never under "GitHub".
    expect(w.store.project(msgs[0]!.project_id)?.name).toBe("PagerDuty");
    // The agent's words, escaped as event text is (it read outside text).
    expect(msgs[0]!.body).toContain("INC\\-4412 opened 09:02");
    // A check id that is not out writes nothing.
    expect(() => w.sup.applyVerdict({ action: "bring", event_id: "swr_01JZZZZZZZZZZZZZZZZZZZZZZZ", why: "x" })).toThrow(/has ended/);
    expect(w.store.threadMessages(posted.thread_id!)).toHaveLength(2);
  });

  test("the verdict route takes it from a local agent; with Super Threads off it is not reachable", async () => {
    const w = world();
    await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    const call = (on: boolean, path: string, body: unknown) =>
      superThreadsRoute(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) }), path, {
        superThreads: w.sup,
        on: () => on,
        serverSession: "srv",
        json: (b, status = 200) => Response.json(b, { status }),
        readBody: async (req) => (await req.json()) as Record<string, unknown>,
      });
    const off = await call(false, "/api/inbox/super/verdict", { action: "bring", event_id: w.runOf(0), why: "x" });
    expect(off!.status).toBe(404);
    expect(w.store.listRows({}).length).toBe(0);
    const offCreate = await call(false, "/api/inbox/super", pagerduty);
    expect(offCreate!.status).toBe(404);
    const ok = await call(true, "/api/inbox/super/verdict", { action: "bring", event_id: w.runOf(0), why: "A new incident." });
    expect(ok!.status).toBe(200);
    expect(w.store.listRows({}).length).toBe(1);
  });
});

describe("its notes", () => {
  test("one notes file per super thread, AGENTS.md with CLAUDE.md linked to it, kept and reused by the next check", async () => {
    const w = world();
    const row = await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    const notes = w.notesOf(0);
    expect(notes).toBe(join(w.dir, "inbox", "super", row.id, "watch", "AGENTS.md"));
    expect(readFileSync(notes, "utf8")).toContain("Nothing yet.");
    expect(lstatSync(join(w.dir, "inbox", "super", row.id, "watch", "CLAUDE.md")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(w.dir, "inbox", "super", row.id, "watch", "CLAUDE.md"))).toBe("AGENTS.md");
    // The launch is handed this watch's own notes folder, so its host can pre-allow reading and editing it.
    expect(w.started[0]!.watch).toBe(join(w.dir, "inbox", "super", row.id, "watch"));
    writeFileSync(notes, "# Watch notes\n\nNormal: 0 open incidents.\n");
    w.sup.applyVerdict({ action: "quiet", event_id: w.runOf(0), why: "nothing new" });
    w.advance(11 * MIN);
    w.sup.tick();
    await settle();
    expect(w.notesOf(1)).toBe(notes);
    expect(readFileSync(notes, "utf8")).toContain("Normal: 0 open incidents.");
    // Deleting the super thread keeps its notes for the window's Undo; a prune an hour on takes its folder.
    w.sup.remove(row.id);
    expect(existsSync(notes)).toBe(true);
    w.advance(7 * 60 * MIN);
    w.sup.tick();
    expect(existsSync(notes)).toBe(false);
  });

  test("the words name CLAUDE.md as the same file only where it is a link to the notes", async () => {
    const linked = world();
    await linked.sup.create(pagerduty);
    linked.sup.tick();
    await settle();
    expect(linked.started[0]!.promptText).toContain("CLAUDE.md");
    // As where no link can be made: CLAUDE.md is not the notes, so the words do not say it is.
    const w = world();
    const row = await w.sup.create(pagerduty);
    mkdirSync(join(w.dir, "inbox", "super", row.id, "watch"), { recursive: true });
    writeFileSync(join(w.dir, "inbox", "super", row.id, "watch", "CLAUDE.md"), "something else\n");
    w.sup.tick();
    await settle();
    expect(w.notesOf(0)).toBe(join(w.dir, "inbox", "super", row.id, "watch", "AGENTS.md"));
    expect(w.started[0]!.promptText).not.toContain("CLAUDE.md");
  });

  test("a restart neither starts a check early nor leaves the last one going", async () => {
    const w = world();
    const row = await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    // A second Inbox on the same data dir, as after a restart.
    const again = createInboxSuperThreads({
      dataDir: w.dir,
      store: w.store,
      on: () => true,
      resolveProject: async (p) => w.store.ensureProject({ name: "harbor", root: p }),
      composioVault: memoryVault(),
      curateLauncher: { startEphemeral: async () => ({ ok: false, code: "x", error: "x" }), stopEphemeral: (id) => void w.stopped.push(id) },
      now: () => Date.parse("2026-12-10T09:03:00.000Z"),
    });
    again.tick();
    await settle();
    expect(w.stopped).toEqual(["lch_1"]);
    expect(JSON.parse(readFileSync(join(w.dir, "inbox", "super", row.id, "watch", "watch.json"), "utf8")).launch_id).toBeNull();
  });

  test("after a reboot, the Inbox's first tick starts the check that came due while it was down, once (a routine's run-once)", async () => {
    const w = world();
    await w.sup.create(pagerduty);
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(1);
    // Three hours later the Inbox starts again on the same data dir (the computer was off): one check now, not 18.
    const started: string[] = [];
    const again = createInboxSuperThreads({
      dataDir: w.dir,
      store: w.store,
      on: () => true,
      resolveProject: async (p) => w.store.ensureProject({ name: "harbor", root: p }),
      composioVault: memoryVault(),
      curateLauncher: {
        startEphemeral: async ({ superThreadId }) => (started.push(superThreadId), { ok: true, launchId: "lch_after", session: "ses_after", host: "claude-code", deliveredFirstTurn: false }),
        stopEphemeral: () => {},
      },
      now: () => Date.parse("2026-12-10T12:00:00.000Z"),
    });
    again.tick();
    await settle();
    again.tick();
    await settle();
    expect(started).toHaveLength(1);
  });
});

describe("its words", () => {
  test("every watch, of an app or of none, is told the connected apps' tools through the Inbox for this check; each ends with the command that stops it", async () => {
    const w = world();
    await w.sup.create(pagerduty);
    await w.sup.create({ name: "Nightly job", triggers: [{ kind: "watch", what: "The nightly job's log on this computer.", every_minutes: 60 }] });
    w.sup.tick();
    await settle();
    expect(w.started).toHaveLength(2);
    const [app, local] = [0, 1].map((i) => ({ words: w.started[i]!.promptText, run: w.runOf(i), launchId: w.started[i]!.launchId }));
    for (const one of [app, local]) {
      expect(one.words).toContain(`plannotator inbox composio ${one.run} list`);
      expect(one.words).toContain(`plannotator inbox composio ${one.run} run <TOOL_SLUG>`);
      const last = one.words.split("\n").at(-1)!;
      expect(last).toStartWith(`plannotator inbox quiet ${one.run} `);
    }
    // That last command, after a finding was posted, ends the check and stops its agent at once.
    w.sup.applyVerdict({ action: "bring", event_id: app.run, why: "A new P1 on checkout-api." });
    const done = w.sup.applyVerdict({ action: "quiet", event_id: app.run, why: "done" });
    expect(done.text).toBe(`Check ${app.run} is done.`);
    expect(w.stopped).toEqual([app.launchId]);
  });
});

describe("an app with triggers still uses triggers", () => {
  test("a Composio trigger or GitHub super thread never starts a check", async () => {
    const w = world();
    await w.sup.create({ name: "Slack", triggers: [{ kind: "composio", toolkit: "slack", triggers: ["SLACK_RECEIVE_MESSAGE"] }] });
    await w.sup.create({ name: "GitHub", triggers: [{ kind: "github" }] });
    w.sup.tick();
    await settle();
    expect(w.started).toEqual([]);
  });

  test("a watch is the only trigger of its super thread, and needs its words", async () => {
    const w = world();
    await expect(w.sup.create({ name: "Mixed", triggers: [{ kind: "github" }, pagerduty.triggers[0]] })).rejects.toThrow(/only trigger/);
    await expect(w.sup.create({ name: "Empty", triggers: [{ kind: "watch", what: "  " }] })).rejects.toThrow(/what to watch/);
    await expect(w.sup.create({ name: "Fast", triggers: [{ kind: "watch", what: "x", every_minutes: 1 }] })).rejects.toThrow(/5 to 1440/);
  });
});

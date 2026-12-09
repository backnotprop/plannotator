/**
 * The Inbox's usage facts (inbox-usage-facts.ts) and its routes
 * (inbox-usage.ts), over a seeded in-memory store. Guards: each fact counts
 * what it says for the right day; names, titles, tags, paths and session ids
 * in the store never reach a report; a store of 2,000 threads and 50,000
 * messages is worked out well inside the time budget, and past the budget the
 * run is abandoned; a throwing store never fails a route.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsageReport, USAGE_INBOX_CAPS, type UsageInboxCap } from "@plannotator/core/usage-metrics";
import { EXPERIMENTAL_FEATURES, type ExperimentalFeature, type PlannotatorConfig } from "@plannotator/shared/config";
import { buildUsageReport } from "@plannotator/shared/usage-report";
import { createInboxUsage } from "./inbox-usage";
import { inboxUsageFacts, USAGE_FACTS_BUDGET_MS, UsageFactsBudgetError, type UsageFactsStore, usageAgentKind, usageInboxCaps } from "./inbox-usage-facts";

const DAY = "2026-11-30";
const SECRETS = ["harbor", "Charlie Dunn", "/Users/someone/fern-api", "fix the ledger bug", "release-2026", "sess-9f3e", "evil-host"];

function seeded(threads: number, perThread: number) {
  const messages: any[] = [];
  const questions: any[] = [];
  for (let t = 0; t < threads; t++) {
    const id = `msg_t${t}`;
    const day = t % 10 === 0 ? DAY : "2026-11-12";
    messages.push({ id, thread_id: id, reply_to: null, created_at: `${day}T10:00:00Z`, resolved_at: t % 50 === 0 ? `${DAY}T12:00:00Z` : null, title: SECRETS[t % SECRETS.length], author: { kind: "person" } });
    // One question per thread on its first agent message, with free text everywhere a question holds it: answered, skipped or still open.
    const fate = t % 3;
    questions.push({
      id: `q_t${t}`,
      project_id: SECRETS[2],
      message_id: `${id}_1`,
      key: SECRETS[3],
      position: 0,
      kind: "choice",
      prompt: `${SECRETS[3]}?`,
      parsed: { prompt: SECRETS[3], choices: [{ id: "A", label: SECRETS[0] }, { id: "B", label: SECRETS[4] }], recommended: "A" },
      stopped: null,
      holds_up: [],
      asked_by_agent_id: SECRETS[5],
      answer: fate === 2 ? null : { selected: ["A"], note: SECRETS[1], skipped: fate === 1 },
      revision: fate === 2 ? 0 : 1,
      sent_revision: fate === 2 ? 0 : 1,
      picked_by: fate === 2 ? null : { kind: "person", name: SECRETS[1] },
      picked_at: fate === 2 ? null : `${day}T13:00:00Z`,
      sent_reply_id: null,
    });
    for (let i = 1; i < perThread; i++) {
      const agent = i % 2 === 1;
      messages.push({
        id: `${id}_${i}`,
        thread_id: id,
        reply_to: id,
        created_at: `${day}T11:${String(i % 60).padStart(2, "0")}:00Z`,
        resolved_at: null,
        body: SECRETS.join(" "),
        author: agent ? { kind: "agent", host: i % 4 === 1 ? "claude-code" : SECRETS[i % SECRETS.length], session: `sess-${t}-${i % 3}`, name: SECRETS[1] } : { kind: "person" },
        attachments: i === 3 ? [{ kind: "markdown", name: SECRETS[2] }, { kind: "mermaid" }] : undefined,
        // Pictures its body shows, as the store captured them: two pictures and a video (not a picture).
        inline_images: i === 1 ? [{ kind: "image", ref: SECRETS[2], name: SECRETS[0] }, { kind: "image", ref: "b.png" }, { kind: "video", ref: "c.mp4" }] : i === 5 ? [] : undefined,
        // A Grid nudge (i 4; thread 10's is taken back) and a list-picks nudge (i 2, `from: "list"`, not Grid's).
        nudge: i === 4 ? { quiet_from: "x" } : i === 2 ? { quiet_from: "x", from: "list" } : undefined,
        taken_back_at: i === 4 && t === 10 ? `${DAY}T12:00:00Z` : undefined,
        scheduled_run: i === 5 && t % 20 === 0 ? { by: "schedule", failed: t % 40 === 0 } : undefined,
      });
    }
  }
  const store: UsageFactsStore = {
    decisionDataInput: () => ({ messages, byId: new Map(messages.map((m) => [m.id, m])), questions, headOf: (id: string) => id, labelOf: () => SECRETS[0]!, closedByArchive: () => false, reaskListedIds: () => [] }) as any,
    launchedRoots: () => [
      { launch: { started_at: `${DAY}T09:00:00Z`, agent: "codex", folder: SECRETS[2] } },
      { launch: { started_at: `${DAY}T09:30:00Z`, agent: "claude-code", t3: { thread: SECRETS[3] }, error: { code: "failed" } } },
      { launch: { started_at: "2026-11-01T09:00:00Z", agent: "pi" } },
    ] as any,
    initiatives: () => [{ name: SECRETS[4] }, { name: SECRETS[0], deleted_at: "2026-11-01T00:00:00Z" }] as any,
    threadTagMarkList: () => [
      { thread_id: "msg_t0", tag: SECRETS[4], at: `${DAY}T08:00:00Z` },
      { thread_id: "msg_t0", tag: SECRETS[0], at: `${DAY}T08:10:00Z` },
      { thread_id: "msg_t1", tag: SECRETS[4], at: "2026-11-02T08:00:00Z" },
    ],
    scheduledThreads: () => [{ enabled: true, name: SECRETS[3] }, { enabled: false }] as any,
    artifactPins: () => [{ key: SECRETS[2] }],
    threadIds: () => messages.filter((m) => m.reply_to === null).map((m) => m.id),
    replyDraft: (id: string) => (id === "msg_t3" ? { words: SECRETS[3] } : null),
    listProjects: () => [{ name: SECRETS[0] }, { name: SECRETS[1] }, { name: SECRETS[2] }],
  };
  return {
    store,
    config: () => ({ inboxBoard: true, experimental: { grid: true }, inboxLaunch: { enabled: true, startIn: "t3" as const } }),
    links: () => [{ name: SECRETS[1] }],
    devices: () => [
      { platform: "ios", revoked_at: null, last_seen_at: `${DAY}T20:00:00Z`, name: SECRETS[1] },
      { platform: "ios", revoked_at: "2026-11-01T00:00:00Z", last_seen_at: `${DAY}T20:00:00Z` },
      { platform: "machine", revoked_at: null, last_seen_at: `${DAY}T20:00:00Z` },
    ],
    env: {},
    platform: "darwin" as NodeJS.Platform,
  };
}

describe("inboxUsageFacts", () => {
  test("counts what each fact says, for that day only", () => {
    const facts = inboxUsageFacts(DAY, seeded(20, 6));
    expect(facts["inbox.caps.board"]).toBe(1);
    expect(facts["inbox.caps.grid"]).toBe(1);
    expect(facts["inbox.caps.checklist"]).toBe(1); // on by default (shown unless turned off)
    expect(facts["inbox.caps.canvas"]).toBe(1); // on by default
    expect(facts["inbox.threads.new"]).toBe(2); // threads 0 and 10
    expect(facts["inbox.threads.active"]).toBe(2);
    expect(facts["inbox.threads.archived"]).toBe(1); // thread 0 (resolved that day)
    expect(facts["inbox.agents.claude-code"]).toBe(1);
    expect(facts["inbox.agents.other"]).toBe(1); // a host not on the list
    expect(facts["inbox.agents.codex"]).toBeUndefined();
    expect(facts["inbox.sessions"]).toBe(6); // 3 per active thread
    expect([facts["inbox.artifacts.made_doc"], facts["inbox.artifacts.made_diagram"]]).toEqual([2, 2]);
    // Agent messages that day (i 1, 3, 5 of threads 0 and 10); the i 1 ones show two pictures each (their video is not one).
    expect([facts["inbox.messages.agent"], facts["inbox.messages.with_picture"], facts["inbox.artifacts.inline_images"]]).toEqual([6, 2, 4]);
    // Pictures in bodies are not attachments: the attached-image count is unchanged by them.
    expect(facts["inbox.artifacts.made_image"]).toBeUndefined();
    // Grid's nudges only: thread 0's (thread 10's was taken back; the list-picks nudges are not Grid's).
    expect(facts["inbox.grid.nudges"]).toBe(1);
    // Thread 0's question was answered that day, thread 10's skipped; both asked that day.
    expect([facts["inbox.questions.asked"], facts["inbox.questions.answered"], facts["inbox.questions.skipped"]]).toEqual([2, 1, 1]);
    expect([facts["inbox.routines.runs"], facts["inbox.routines.failed"], facts["inbox.routines.on"]]).toEqual([1, 1, 1]);
    expect([facts["inbox.started.total"], facts["inbox.started.in_inbox"], facts["inbox.started.in_t3"], facts["inbox.started.failed"]]).toEqual([2, 1, 1, 1]);
    expect([facts["inbox.tags.defined"], facts["inbox.tags.marked"]]).toEqual([1, 1]);
    expect(facts["inbox.drafts.open"]).toBe(1);
    expect(facts["inbox.artifacts.pinned"]).toBe(1);
    // How many projects the sidebar lists, never their names.
    expect(facts["inbox.projects.count"]).toBe(3);
    expect([facts["inbox.devices.computers"], facts["inbox.devices.phones"], facts["inbox.devices.phone_used"]]).toEqual([1, 1, 1]);
  });

  test("the checklist counts as on until the person turns it off", () => {
    expect(inboxUsageFacts(DAY, { ...seeded(2, 1), config: () => ({ inboxSteps: false }) })["inbox.caps.checklist"]).toBe(0);
    expect(inboxUsageFacts(DAY, { ...seeded(2, 1), config: () => ({ inboxSteps: true }) })["inbox.caps.checklist"]).toBe(1);
  });

  test("a Super Thread's event lines (hidden experimental `super`) are not agents' messages or pictures", () => {
    const deps = seeded(11, 6);
    const before = inboxUsageFacts(DAY, deps);
    const input = deps.store.decisionDataInput();
    const line = {
      id: "msg_super_1",
      thread_id: "msg_t0",
      reply_to: "msg_t0",
      created_at: `${DAY}T15:00:00Z`,
      resolved_at: null,
      body: SECRETS[3],
      author: { kind: "agent", host: "github", session: null, name: SECRETS[0] },
      inline_images: [{ kind: "image", ref: "a.png" }],
      super_event: { source: "github", key: SECRETS[5] },
    } as any;
    const store: UsageFactsStore = { ...deps.store, decisionDataInput: () => ({ ...input, messages: [...input.messages, line] }) };
    const after = inboxUsageFacts(DAY, { ...deps, store });
    for (const fact of ["inbox.messages.agent", "inbox.messages.with_picture", "inbox.artifacts.inline_images"]) {
      expect({ fact, n: after[fact] }).toEqual({ fact, n: before[fact] });
    }
  });

  test("every experimental switch is reported, resolved as the Inbox resolves it (PLANNOTATOR_EXPERIMENTAL first, then config.json)", () => {
    // Hidden experimental features not in the report (version 3 does not add them; a later version would);
    // the assertion below fails as soon as one is added to USAGE_INBOX_CAPS so this list stays temporary.
    const NOT_REPORTED_YET: readonly ExperimentalFeature[] = ["super"];
    const capOf = (name: ExperimentalFeature) => name.replace(/-/g, "_") as UsageInboxCap;
    for (const name of NOT_REPORTED_YET) {
      expect({ name, listed: (USAGE_INBOX_CAPS as readonly string[]).includes(capOf(name)) }).toEqual({ name, listed: false });
    }
    const names = (Object.keys(EXPERIMENTAL_FEATURES) as ExperimentalFeature[]).filter((n) => !NOT_REPORTED_YET.includes(n));
    const onCaps = (config: PlannotatorConfig, env: NodeJS.ProcessEnv) => {
      const caps = usageInboxCaps(config, env, "darwin");
      return names.map(capOf).filter((c) => caps[c]);
    };
    // A feature added to EXPERIMENTAL_FEATURES without a usage switch fails here.
    for (const name of names) expect({ name, listed: (USAGE_INBOX_CAPS as readonly string[]).includes(capOf(name)) }).toEqual({ name, listed: true });
    expect(onCaps({}, {})).toEqual([]);
    for (const name of names) {
      const saved: PlannotatorConfig = { experimental: { [EXPERIMENTAL_FEATURES[name]]: true } };
      expect({ name, on: onCaps(saved, {}) }).toEqual({ name, on: [capOf(name)] });
      expect({ name, on: onCaps({}, { PLANNOTATOR_EXPERIMENTAL: ` ${name.toUpperCase()} ` }) }).toEqual({ name, on: [capOf(name)] });
      expect({ name, on: onCaps(saved, { PLANNOTATOR_EXPERIMENTAL: `-${name}` }) }).toEqual({ name, on: [] });
      // And it reaches the report the Worker reads.
      const facts = inboxUsageFacts(DAY, { ...seeded(2, 1), config: () => saved });
      const body = JSON.stringify(buildUsageReport(DAY, ["inbox"], new Map(), facts));
      expect(parseUsageReport(body, "2026-12-01")?.facts).toContainEqual([`inbox.caps.${capOf(name)}`, "1"]);
    }
  });

  test("agent hosts fold into the fixed kinds", () => {
    expect(["claude", "claude-code", "cloud-grok", "cloud", "codex", "grok", "", undefined, "evil host"].map(usageAgentKind)).toEqual(["claude-code", "claude-code", "cloud", "cloud", "codex", "other", "other", "other", "other"]);
  });

  test("no name, title, tag, path or session id from the store reaches the report", () => {
    const facts = inboxUsageFacts(DAY, seeded(40, 8));
    // Every entity holding free text was read: questions (prompt, choices, note, picker) included.
    expect([facts["inbox.questions.asked"], facts["inbox.questions.answered"], facts["inbox.questions.skipped"]].every((n) => (n ?? 0) > 0)).toBe(true);
    const body = JSON.stringify(buildUsageReport(DAY, ["inbox"], new Map(), facts));
    for (const s of SECRETS) expect(body).not.toContain(s);
    expect(parseUsageReport(body, "2026-12-01")?.groups).toEqual(["inbox"]);
  });

  test("2,000 threads and 50,000 messages: inside the budget (the measured time is printed)", () => {
    const deps = seeded(2_000, 25);
    expect(deps.store.decisionDataInput().messages.length).toBe(50_000);
    const runs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      inboxUsageFacts(DAY, deps);
      runs.push(performance.now() - start);
    }
    // Printed for the PR: the slowest of three runs.
    console.log(`inboxUsageFacts on 2,000 threads / 50,000 messages: ${Math.max(...runs).toFixed(1)} ms (budget ${USAGE_FACTS_BUDGET_MS} ms)`);
    expect(Math.max(...runs)).toBeLessThan(USAGE_FACTS_BUDGET_MS);
  });

  test("past the budget the run is abandoned", () => {
    let t = 0;
    // Each look at the clock is 100 ms later: the third look is past 250 ms.
    expect(() => inboxUsageFacts(DAY, { ...seeded(200, 25), clock: () => (t += 100) })).toThrow(UsageFactsBudgetError);
  });
});

describe("the Inbox's usage routes", () => {
  const SANDBOX = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;
  const make = (store: UsageFactsStore, config: Record<string, unknown> = {}) => {
    const saved: unknown[] = [];
    const usage = createInboxUsage({
      dataDir: mkdtempSync(join(tmpdir(), "inbox-usage-")),
      version: "0.29.0",
      env: SANDBOX,
      release: true,
      serverSession: "sess-test",
      loadConfig: () => config as any,
      saveConfig: (change) => {
        saved.push(change);
        Object.assign(config, change);
      },
      facts: { ...seeded(2, 2), store, env: {} },
    });
    return { usage, saved };
  };
  const req = (path: string, body?: unknown) => new Request(`http://127.0.0.1:1${path}`, body === undefined ? {} : { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

  test("GET answers from the facts (one group per report); POST { on } is the switch; other paths are not answered", async () => {
    const { usage, saved } = make(seeded(10, 4).store);
    const res = await usage.handle(req("/api/inbox/usage?show=1"), new URL("http://x/api/inbox/usage?show=1"));
    const body = (await res!.json()) as any;
    expect(body.on).toBe(true);
    expect(body.off).toBeNull();
    for (const { report } of [...body.next, ...body.last]) expect(Object.keys(report).length).toBe(3);
    const off = await usage.handle(req("/api/inbox/usage", { on: false }), new URL("http://x/api/inbox/usage"));
    expect(((await off!.json()) as any).off).toBe("setting");
    expect(saved).toEqual([{ usageMetrics: false }]);
    expect((await usage.handle(req("/api/inbox/usage", { on: "no" }), new URL("http://x/api/inbox/usage")))!.status).toBe(400);
    expect(await usage.handle(req("/api/inbox/other"), new URL("http://x/api/inbox/other"))).toBeNull();
  });

  test("the window's counters: always 204, only the window's facts, whatever is sent", async () => {
    const { usage } = make(seeded(2, 2).store);
    for (const body of ["not json", "[]", { counts: [] }, { counts: { "inbox.grid.opened": "x", "inbox.tags.defined": 5, harbor: 1 } }, { counts: { "inbox.grid.opened": 2 } }]) {
      const res = await usage.handle(req("/api/inbox/usage/count", body), new URL("http://x/api/inbox/usage/count"));
      expect(res!.status).toBe(204);
    }
    const res = await usage.handle(req("/api/inbox/usage"), new URL("http://x/api/inbox/usage"));
    expect(res!.status).toBe(200);
  });

  test("a store that throws never fails a route or the hourly tick", async () => {
    const boom = new Proxy({}, { get: () => () => { throw new Error("store exploded"); } }) as UsageFactsStore;
    const { usage } = make(boom);
    expect(() => usage.tick()).not.toThrow();
    const res = await usage.handle(req("/api/inbox/usage?show=1"), new URL("http://x/api/inbox/usage?show=1"));
    expect(res!.status).toBe(200);
    // No Inbox report can be built from a store that throws.
    expect(((await res!.json()) as any).next.filter((r: any) => "inbox" in r.report)).toEqual([]);
    expect((await usage.handle(req("/api/inbox/usage/count", { counts: { "inbox.grid.opened": 1 } }), new URL("http://x/api/inbox/usage/count")))!.status).toBe(204);
  });
});

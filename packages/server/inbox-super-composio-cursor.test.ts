/**
 * The shared Composio cursor across polls, driven through the Super Threads engine with a fake fetch (no Inbox
 * server, no network): a rejected backlog cursor, the drain's floor, the transient hold's one-hour cap across
 * restarts and clock changes, and threads switched off, deleted or edited while their triggers are set up.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createComposioKeyStore } from "./inbox-composio-key";
import { memoryVault } from "./inbox-secret-vault";
import { createInboxSuperThreads } from "./inbox-super";
import type { ComposioFetch } from "./inbox-super-composio";

const dirs: string[] = [];
const stops: Array<() => void> = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const T = (hhmmss: string) => Date.parse(`2026-12-09T${hhmmss}.000Z`);
const iso = (ms: number) => new Date(ms).toISOString();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const SOURCE = "composio:triggers";
const USER = "plannotator_cursor_test";

interface Logs {
  (body: { cursor?: string; from?: number }): Response;
}

/** A sandboxed engine whose fake Composio has slack (ca_slack) and linear (ca_linear) connected. */
async function world(opts: { logs: Logs; upsert?: (slug: string) => Response | Promise<Response>; dir?: string; state?: object; sources?: object }) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), "plannotator-composio-cursor-"));
  if (!opts.dir) dirs.push(dir);
  const superDir = join(dir, "inbox", "super");
  mkdirSync(superDir, { recursive: true });
  if (opts.state) writeFileSync(join(superDir, "composio-state.json"), JSON.stringify({ user_id: USER, trigger_instances: {}, pending_delete_trigger_ids: [], seen_log_ids: [], ...opts.state }));
  if (opts.sources) writeFileSync(join(superDir, "sources.json"), JSON.stringify(opts.sources));
  const vault = memoryVault("keychain");
  await createComposioKeyStore({ dataDir: dir, vault }).save("cmp_cursor_test_123456");
  const clock = { now: T("14:00:00") };
  const deleted: string[] = [];
  const fetchImpl: ComposioFetch = async (url, init) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (url.includes("/api/v3/connected_accounts")) {
      return json({ items: [{ id: "ca_slack", toolkit: { slug: "slack" }, status: "ACTIVE" }, { id: "ca_linear", toolkit: { slug: "linear" }, status: "ACTIVE" }] });
    }
    const up = url.match(/trigger_instances\/([A-Z_]+)\/upsert$/);
    if (up) return opts.upsert ? opts.upsert(up[1]!) : json({ trigger_id: `ti_${up[1]}` });
    if (url.includes("/trigger_instances/manage/") && init.method === "DELETE") {
      deleted.push(decodeURIComponent(url.split("/manage/")[1]!));
      return json({ deleted: true });
    }
    if (url.includes("/api/v3/internal/trigger/logs")) return opts.logs(body);
    return json({});
  };
  const store = InboxStore.open(dir);
  const engine = createInboxSuperThreads({
    dataDir: dir,
    store,
    on: () => true,
    resolveProject: async (p) => store.ensureProject({ name: "p", root: p }),
    composioVault: vault,
    composioFetch: fetchImpl,
    paceMs: 1,
    perThreadGapMs: 1,
    now: () => clock.now,
  });
  stops.push(() => engine.stop());
  const slack = () => engine.create({ name: "Slack", triggers: [{ kind: "composio", toolkit: "slack", triggers: ["SLACK_DIRECT_MESSAGE_RECEIVED"] }] });
  const linear = (slug = "LINEAR_ISSUE_CREATED") => engine.create({ name: "Linear", triggers: [{ kind: "composio", toolkit: "linear", triggers: [slug] }] });
  const cursor = () => engine.ledger.sourceCursor(SOURCE);
  const composioState = () => JSON.parse(readFileSync(join(superDir, "composio-state.json"), "utf8"));
  return { dir, superDir, clock, engine, store, slack, linear, cursor, composioState, deleted };
}

const slackDm = (id: string, ms: number) => ({
  id,
  trigger_slug: "SLACK_DIRECT_MESSAGE_RECEIVED",
  toolkit_slug: "slack",
  user_id: USER,
  connected_account_id: "ca_slack",
  timestamp: iso(ms),
  payload: { channel: "D1", channel_type: "im", user_name: "Ana", text: `msg ${id}`, ts: `1.${id}` },
});

describe("Composio backlog cursor", () => {
  test("a backlog cursor Composio rejects is dropped once; the next poll resumes from its high-water mark (old state files load)", async () => {
    const sent: Array<{ cursor?: string; from?: number }> = [];
    const w = await world({
      // Written before floor_ms and hold_since existed.
      state: { backlog_cursor: { cursor: "stale_cur", high_water_iso: "2026-12-09T13:50:00.000Z" } },
      sources: { [SOURCE]: { last_modified: "2026-12-09T13:00:00.000Z" } },
      logs: (body) => {
        sent.push(body);
        if (body.cursor === "stale_cur") return json({ message: "invalid cursor" }, 400);
        return json({ data: [slackDm("after", T("13:58:00"))] });
      },
    });
    const s = await w.slack();
    const p1 = await w.engine.pollNow(s.id);
    expect(sent[0]?.cursor).toBe("stale_cur");
    expect(p1.error_code).toBe("http_error");
    expect(w.composioState().backlog_cursor).toBeNull();
    expect(w.cursor().last_modified).toBe("2026-12-09T13:50:00.000Z");

    w.clock.now += 60 * 60 * 1000;
    const p2 = await w.engine.pollNow(s.id);
    expect(sent[1]).toMatchObject({ from: T("13:47:00") });
    expect(sent[1]?.cursor).toBeUndefined();
    expect(p2).toMatchObject({ polled: true, error: null, queued: 1 });
  });

  test("saving a new key drops the backlog cursor", async () => {
    const sent: Array<{ cursor?: string; from?: number }> = [];
    const w = await world({
      state: { backlog_cursor: { cursor: "old_project_cur", high_water_iso: "2026-12-09T13:50:00.000Z", floor_ms: T("13:40:00") } },
      sources: { [SOURCE]: { last_modified: "2026-12-09T13:40:00.000Z" } },
      logs: (body) => {
        sent.push(body);
        return json({ data: [] });
      },
    });
    const s = await w.slack();
    await w.engine.saveComposioKey("cmp_other_project_654321");
    await w.engine.pollNow(s.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.cursor).toBeUndefined();
  });

  test("a drain whose cursor runs into endless history stops at the floor it began with and ends", async () => {
    const sent: Array<{ cursor?: string; from?: number }> = [];
    const newest = T("15:59:59");
    // Newest first, 200ms apart, never ending; cursor pages ignore `from` (history older than the poll window).
    const w = await world({
      state: {},
      logs: (body) => {
        sent.push(body);
        const page = body.cursor ? Number(body.cursor.slice(3)) : 0;
        const items = Array.from({ length: 100 }, (_, k) => slackDm(`e${page * 100 + k}`, newest - (page * 100 + k) * 200)).filter(
          (it) => body.cursor || Date.parse(it.timestamp) >= (body.from ?? 0),
        );
        return json({ data: items, next_cursor: `pg_${page + 1}` });
      },
    });
    w.clock.now = T("16:00:00");
    const s = await w.slack();
    const p1 = await w.engine.pollNow(s.id);
    expect(p1.queued).toBe(1000);
    expect(w.composioState().backlog_cursor).toMatchObject({ cursor: "pg_10", floor_ms: T("15:55:00") });

    w.clock.now += 11 * 60 * 1000;
    const p2 = await w.engine.pollNow(s.id);
    // Pages 10..14: events down to exactly 15:55:00 (event 1495); everything older is dropped and ends the drain.
    expect(p2.queued).toBe(496);
    expect(sent.at(-1)?.cursor).toBe("pg_14");
    expect(w.composioState().backlog_cursor).toBeNull();

    w.clock.now += 11 * 60 * 1000;
    const before = sent.length;
    await w.engine.pollNow(s.id);
    expect(sent[before]).toMatchObject({ from: newest - 3 * 60 * 1000 });
    expect(sent[before]?.cursor).toBeUndefined();
    // 1,500 events through the ledger: under a second locally, past the 5s default on a loaded CI runner.
  }, 30_000);
});

describe("Composio transient cursor hold", () => {
  const HELD = "2026-12-09T13:55:00.000Z";
  const ADVANCED = "2026-12-09T14:00:00.000Z";
  const holdWorld = (linearUpsert: () => Response | Promise<Response>, dir?: string) =>
    world({
      dir,
      logs: (body) => json({ data: [slackDm("s1", T("14:00:00"))].filter((it) => Date.parse(it.timestamp) >= (body.from ?? 0)) }),
      upsert: (slug) => (slug.startsWith("LINEAR") ? linearUpsert() : json({ trigger_id: `ti_${slug}` })),
    });

  for (const [name, fail] of [
    ["502", () => json({ message: "upstream" }, 502)],
    ["429", () => json({ message: "slow down" }, 429)],
    ["408", () => json({ message: "timeout" }, 408)],
    ["425", () => json({ message: "too early" }, 425)],
    ["a network failure", () => Promise.reject(new Error("socket hang up"))],
  ] as const) {
    test(`${name} while setting up another app's triggers holds the shared cursor`, async () => {
      const w = await holdWorld(fail);
      const s = await w.slack();
      await w.linear();
      await w.engine.pollNow(s.id);
      expect(w.cursor()).toMatchObject({ last_modified: HELD, hold_since: ADVANCED });
    });
  }

  test("a permanent 400 does not hold the cursor", async () => {
    const w = await holdWorld(() => json({ message: "bad config" }, 400));
    const s = await w.slack();
    await w.linear();
    await w.engine.pollNow(s.id);
    expect(w.cursor()).toMatchObject({ last_modified: ADVANCED, hold_since: null });
  });

  test("the hold ends after one hour, and a restart does not start it again", async () => {
    const w = await holdWorld(() => json({}, 502));
    const s = await w.slack();
    await w.linear();
    await w.engine.pollNow(s.id);
    w.clock.now = T("14:30:00");
    await w.engine.pollNow(s.id);
    expect(w.cursor().last_modified).toBe(HELD);
    w.engine.stop();

    const again = await holdWorld(() => json({}, 502), w.dir);
    again.clock.now = T("15:00:01");
    await again.engine.pollNow(s.id);
    expect(again.cursor().last_modified).toBe(ADVANCED);
  });

  test("a clock moved back never stretches the hold past an hour from then", async () => {
    const w = await holdWorld(() => json({}, 502));
    const s = await w.slack();
    await w.linear();
    await w.engine.pollNow(s.id);
    w.clock.now = T("12:00:00");
    w.engine.setOn(s.id, true);
    await w.engine.pollNow(s.id);
    expect(w.cursor()).toMatchObject({ last_modified: HELD, hold_since: "2026-12-09T12:00:00.000Z" });
    w.clock.now = T("13:00:01");
    w.engine.setOn(s.id, true);
    await w.engine.pollNow(s.id);
    expect(w.cursor().last_modified).toBe(ADVANCED);
  });
});

describe("threads that change while their triggers are set up", () => {
  const linearEvent = (slug: string, key: string) => ({
    id: `lin_${key}`,
    trigger_slug: slug,
    toolkit_slug: "linear",
    user_id: USER,
    connected_account_id: "ca_linear",
    timestamp: iso(T("13:59:00")),
    payload: { identifier: key, title: `Issue ${key}`, url: `https://linear.app/a/issue/${key}` },
  });

  test("a thread deleted or switched off mid-setup gets no events, no poll note and no ledger folder", async () => {
    let onUpsert: (slug: string) => void = () => {};
    const w = await world({
      state: {},
      logs: () => json({ data: [slackDm("s1", T("13:59:30")), linearEvent("LINEAR_ISSUE_CREATED", "ENG-1"), linearEvent("LINEAR_ISSUE_UPDATED", "ENG-2")] }),
      upsert: (slug) => {
        onUpsert(slug);
        return json({ trigger_id: `ti_${slug}` });
      },
    });
    const s = await w.slack();
    const gone = await w.linear("LINEAR_ISSUE_CREATED");
    const off = await w.linear("LINEAR_ISSUE_UPDATED");
    onUpsert = (slug) => {
      if (slug === "LINEAR_ISSUE_CREATED") w.engine.remove(gone.id);
      if (slug === "LINEAR_ISSUE_UPDATED") w.engine.setOn(off.id, false);
    };
    const p = await w.engine.pollNow(s.id);
    expect(p.queued).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    const subjects = w.store.listRows().map((r) => r.subject);
    expect(subjects.some((t) => t.includes("Ana"))).toBe(true);
    expect(subjects.some((t) => t.includes("ENG-"))).toBe(false);
    expect(existsSync(join(w.superDir, gone.id))).toBe(false);
    expect(w.engine.ledger.counts(off.id).last_poll_at ?? null).toBeNull();
    expect(w.composioState().trigger_instances[gone.id]).toBeUndefined();
    expect(w.composioState().trigger_instances[off.id]).toBeUndefined();
  });

  test("a thread edited mid-setup keeps none of the old config's bindings", async () => {
    let onUpsert: (slug: string) => void = () => {};
    const w = await world({
      state: {},
      logs: () => json({ data: [] }),
      upsert: (slug) => {
        onUpsert(slug);
        return json({ trigger_id: `ti_${slug}` });
      },
    });
    const s = await w.slack();
    const edited = await w.linear("LINEAR_ISSUE_CREATED");
    onUpsert = (slug) => {
      if (slug === "LINEAR_ISSUE_CREATED") void w.engine.update(edited.id, { triggers: [{ kind: "composio", toolkit: "linear", triggers: ["LINEAR_ISSUE_UPDATED"] }] });
    };
    await w.engine.pollNow(s.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(w.composioState().trigger_instances[edited.id]).toBeUndefined();
    expect(w.deleted).toContain("ti_LINEAR_ISSUE_CREATED");
  });
});

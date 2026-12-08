/**
 * Super Threads Step 1 backend tests (GitHub · Every event · No AI · PLANNOTATOR_EXPERIMENTAL=super).
 *
 * Strictly sandboxed under temp `PLANNOTATOR_DATA_DIR` with injected GitHub token/fetch —
 * never runs real `gh`, never hits GitHub, never touches `~/.plannotator`, never opens a browser.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { startInboxServer } from "./inbox";
import { createDayFileSuperLedger } from "./inbox-super-ledger";
import { createSuperPacer, type PacedSuperEmission } from "./inbox-super-pacer";
import { createInboxSuperThreads } from "./inbox-super";
import type { GitHubNotificationApiItem } from "./inbox-super-github";

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

function setEnv(name: string, value: string | undefined) {
  const before = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  restore.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("Super Threads day-file EventLedger", () => {
  test("isolates raw/deduped/quiet records from InboxStore, paginates newest-first with before cursor, hydrates on restart, and prunes old day files", () => {
    const dataDir = makeTempDir("plannotator-super-ledger-");
    const store = InboxStore.open(dataDir);
    const seqBefore = store.cursor();
    let clock = Date.parse("2026-12-08T12:00:00.000Z");

    const ledger = createDayFileSuperLedger(dataDir, { now: () => clock });
    for (let i = 1; i <= 5; i++) {
      clock += 1_000;
      ledger.record({
        super_thread_id: "sch_01",
        source: "github",
        external_key: `gh:acme/api#${i}`,
        version: `2026-12-08T12:00:0${i}.000Z`,
        title: `Issue #${i}`,
        url: `https://github.com/acme/api/issues/${i}`,
        verdict: i % 2 === 0 ? "quiet" : "deduped",
        reason: i % 2 === 0 ? "Noise" : "Unchanged",
        occurred_at: new Date(clock).toISOString(),
      });
    }

    // Hard firewall: InboxStore cursor never moved.
    expect(store.cursor()).toBe(seqBefore);
    expect(ledger.counts("sch_01")).toMatchObject({ quiet: 2, deduped: 3, surfaced: 0 });

    // Newest-first pagination using `before` cursor and UI wire shape `{ items: [{ key, title, reason, count, at, url }], next }`.
    const page1 = ledger.listQuiet("sch_01", { limit: 2 });
    expect(page1.items.map((x) => x.title)).toEqual(["Issue #5", "Issue #4"]);
    expect(page1.items[0]).toMatchObject({
      key: "gh:acme/api#5",
      title: "Issue #5",
      reason: "Unchanged",
      count: 1,
      url: "https://github.com/acme/api/issues/5",
    });
    expect(page1.next).toBe(page1.items[1]!.id);
    const page2 = ledger.listQuiet("sch_01", { limit: 2, before: page1.next });
    expect(page2.items.map((x) => x.title)).toEqual(["Issue #3", "Issue #2"]);

    // Fresh instance hydrates keys & cursors from disk.
    ledger.saveCursor("sch_01", { last_modified: "Tue, 08 Dec 2026 12:00:00 GMT", poll_interval_s: 60 });
    const reloaded = createDayFileSuperLedger(dataDir, { now: () => clock });
    expect(reloaded.lookupKey("sch_01", "gh:acme/api#3")?.version).toBe("2026-12-08T12:00:03.000Z");
    expect(reloaded.cursor("sch_01").last_modified).toBe("Tue, 08 Dec 2026 12:00:00 GMT");

    // Retention pruning unlinks day files older than 30 days.
    const eventsDir = join(dataDir, "inbox", "super-events");
    writeFileSync(join(eventsDir, "2026-10-01.jsonl"), '{"old":true}\n');
    expect(reloaded.prune(30)).toBe(1);
    expect(existsSync(join(eventsDir, "2026-10-01.jsonl"))).toBe(false);
    expect(readdirSync(eventsDir).some((f) => f === "2026-12-08.jsonl")).toBe(true);
  });
});

describe("Super Threads global pacer, burst coalescer & 10s count throttle", () => {
  test("paces globally across Super Threads and collapses >=5 burst items into one digest", () => {
    let clock = 10_000;
    const emitted: PacedSuperEmission[] = [];
    const pacer = createSuperPacer({
      emit: (e) => emitted.push(e),
      minIntervalMs: 2_000,
      burstDigestThreshold: 5,
      now: () => clock,
    });
    restore.push(() => pacer.stop());

    const makeEvent = (n: number) => ({
      source: "github" as const,
      external_key: `gh:acme/web#${n}`,
      title: `PR #${n}`,
      body: `Body #${n}`,
      occurred_at: "2026-12-08T12:00:00.000Z",
    });

    pacer.enqueue("sch_a", makeEvent(1));
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.kind).toBe("single");

    clock += 500;
    pacer.enqueue("sch_b", makeEvent(2));
    expect(emitted).toHaveLength(1);
    expect(pacer.enqueue("sch_b", makeEvent(2))).toBe(true);
    expect(pacer.pendingCount()).toBe(1);

    clock += 2_000;
    expect(pacer.flushOne()).toBe(true);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]).toMatchObject({ kind: "single", super_thread_id: "sch_b", count: 2 });

    pacer.enqueueBatch("sch_a", [10, 11, 12, 13, 14, 15].map(makeEvent));
    expect(emitted).toHaveLength(2);
    clock += 2_000;
    expect(pacer.flushOne()).toBe(true);
    expect(emitted).toHaveLength(3);
    expect(emitted[2]!.kind).toBe("digest");
    if (emitted[2]!.kind === "digest") {
      expect(emitted[2]!.total_count).toBe(6);
      expect(emitted[2]!.events).toHaveLength(6);
    }
    expect(pacer.pendingCount()).toBe(0);
  });

  test("coalesces super-counts frames to at most once every 10 seconds", async () => {
    const dataDir = makeTempDir("plannotator-super-throttle-");
    const store = InboxStore.open(dataDir);
    let clock = 100_000;
    const engine = createInboxSuperThreads({
      dataDir,
      store,
      on: () => true,
      resolveProject: async (path) => store.ensureProject({ name: "repo", root: path }),
      defaultScratchDir: () => join(dataDir, "scratch"),
      githubToken: async () => null,
      paceMs: 0,
      countThrottleMs: 10_000,
      now: () => clock,
    });
    restore.push(() => engine.stop());

    const row = await engine.create({ name: "Throttled", triggers: [{ kind: "github" }], reach: "every", grouping: "per_item" });
    const frames: Record<string, any>[] = [];
    engine.subscribeCounts((counts) => frames.push(counts));

    // Burst of 5 quiet records within 1 second -> only 1 immediate broadcast; remaining 4 wait for 10s window.
    for (let i = 0; i < 5; i++) {
      clock += 100;
      engine.ledger.record({
        super_thread_id: row.id,
        source: "github",
        external_key: `gh:acme/api#${i}`,
        title: `Noise ${i}`,
        verdict: "quiet",
        occurred_at: new Date(clock).toISOString(),
      });
    }
    expect(frames).toHaveLength(1);
    clock += 10_000;
    engine.flushCountsNow();
    expect(frames).toHaveLength(2);
    expect(frames[1]![row.id].quiet).toBe(5);
  });
});

describe("Super Threads Step 1 server integration (GitHub · Every event · No AI)", () => {
  async function startWorld(githubFetch: (url: string, init: RequestInit) => Promise<Response>) {
    const root = makeTempDir("plannotator-super-server-");
    const dataDir = join(root, "data");
    const home = join(dataDir, "agents-home");
    const repo = join(home, "acme-api");
    for (const dir of [dataDir, repo]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    setEnv("PLANNOTATOR_DATA_DIR", dataDir);
    setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
    setEnv("HOME", home);
    setEnv("PLANNOTATOR_INBOX_TAILSCALE", undefined);
    setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
    const fake = fakeLaunchHost();
    const login = { add: async () => "added" as const, remove: async () => {} };
    const server = await startInboxServer({
      dataDir,
      binaryPath: null,
      phones: false,
      launchHosts: () => [fake.host],
      scheduledLogin: login,
      superGithubToken: async () => ({ token: "gho_fake_test_token", via: "gh" }),
      superGithubFetch: githubFetch,
      superPaceMs: 0,
    });
    restore.push(() => server.stop());
    const base = `http://127.0.0.1:${server.port}`;
    const post = (path: string, body: Record<string, unknown> = {}) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ serverSession: server.serverSession, ...body }),
      });
    const get = (path: string) => fetch(`${base}${path}`);
    return { server, base, repo, dataDir, post, get };
  }

  test("stays hidden behind experimental.super, refuses bare POSTs, and surfaces GitHub notifications matching exact UI contract", async () => {
    const requests: { url: string; ifModifiedSince: string | null }[] = [];
    let pollStep = 0;
    const sampleItems = (updatedAt: string): GitHubNotificationApiItem[] => [
      {
        id: "notif_1",
        unread: true,
        reason: "review_requested",
        updated_at: updatedAt,
        subject: {
          title: "Fix super thread pacing",
          url: "https://api.github.com/repos/backnotprop/plannotator/pulls/4800",
          type: "PullRequest",
        },
        repository: { full_name: "backnotprop/plannotator", html_url: "https://github.com/backnotprop/plannotator" },
      },
      {
        id: "notif_other_repo",
        unread: true,
        reason: "mention",
        updated_at: updatedAt,
        subject: {
          title: "Ignored repo item",
          url: "https://api.github.com/repos/other/noise/issues/9",
          type: "Issue",
        },
        repository: { full_name: "other/noise", html_url: "https://github.com/other/noise" },
      },
    ];

    const world = await startWorld(async (url, init) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      requests.push({ url, ifModifiedSince: headers["If-Modified-Since"] ?? null });
      pollStep += 1;
      if (pollStep === 1) {
        return new Response(JSON.stringify(sampleItems("2026-12-08T12:00:00Z")), {
          status: 200,
          headers: { "Content-Type": "application/json", "Last-Modified": "Tue, 08 Dec 2026 12:00:00 GMT", "X-Poll-Interval": "60" },
        });
      }
      if (pollStep === 2) {
        return new Response(null, { status: 304, headers: { "X-Poll-Interval": "60" } });
      }
      if (pollStep === 3) {
        return new Response(JSON.stringify(sampleItems("2026-12-08T12:00:00Z")), {
          status: 200,
          headers: { "Content-Type": "application/json", "Last-Modified": "Tue, 08 Dec 2026 12:01:00 GMT" },
        });
      }
      return new Response(JSON.stringify(sampleItems("2026-12-08T12:05:00Z")), {
        status: 200,
        headers: { "Content-Type": "application/json", "Last-Modified": "Tue, 08 Dec 2026 12:05:00 GMT" },
      });
    });

    // Off by default: 404 super_threads_off.
    const offRes = await world.get("/api/inbox/super");
    expect(offRes.status).toBe(404);
    expect(((await offRes.json()) as { code: string }).code).toBe("super_threads_off");

    // Flip experimental.super ON.
    const onSettings = await world.post("/api/inbox/settings", { experimental: { super: true } });
    expect(onSettings.status).toBe(200);
    expect(((await onSettings.json()) as { experimental: { super: { on: boolean } } }).experimental.super.on).toBe(true);

    // Bare POST without Origin/serverSession is refused (403).
    const bareRes = await fetch(`${world.base}/api/inbox/super`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Unauthorized", triggers: [{ kind: "github" }] }),
    });
    expect(bareRes.status).toBe(403);

    // Create GitHub Super Thread filtering to backnotprop/plannotator.
    const createdRes = await world.post("/api/inbox/super", {
      name: "GitHub · plannotator",
      triggers: [{ kind: "github", repos: ["backnotprop/plannotator"] }],
      reach: "every",
      grouping: "per_item",
      icon: "github",
      goal: { label: "Zero stale review requests", target: "< 24h" },
      folder: { path: world.repo },
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { super: { id: string; reach: string; goal: { label: string } } };
    expect(created.super.reach).toBe("every");
    expect(created.super.goal.label).toBe("Zero stale review requests");
    const superId = created.super.id;

    // Poll 1: surfaces 1 filtered item with exact UI contract on row & message.
    const poll1 = (await (await world.post(`/api/inbox/super/${superId}/poll`)).json()) as { queued: number; deduped: number; not_modified: boolean };
    expect(poll1).toMatchObject({ queued: 1, deduped: 0, not_modified: false });

    const readAllRows = async () => {
      const payload = (await (await world.get("/api/inbox/threads")).json()) as { sections?: Array<{ id: string; threads: any[] }> };
      return (payload.sections ?? []).flatMap((s) => s.threads);
    };

    const rowsAfter1 = await readAllRows();
    expect(rowsAfter1).toHaveLength(1);
    expect(rowsAfter1[0].subject).toBe("backnotprop/plannotator: Fix super thread pacing");
    expect(rowsAfter1[0].section).toBe("new");
    expect(rowsAfter1[0].super).toMatchObject({
      id: superId,
      name: "GitHub · plannotator",
      source: "github",
      icon: "github",
      key: "gh:backnotprop/plannotator#4800",
      url: "https://github.com/backnotprop/plannotator/pull/4800",
      reach: "every",
      event_count: 1,
    });

    // Verify exact message author + super_event contract.
    const detail1 = (await (await world.get(`/api/inbox/threads/${rowsAfter1[0].thread_id}`)).json()) as { thread: { messages: any[] } };
    expect(detail1.thread.messages[0].author).toEqual({
      kind: "agent",
      host: "github",
      session: null,
      name: "GitHub · plannotator",
    });
    expect(detail1.thread.messages[0].super_event).toMatchObject({
      super_id: superId,
      source: "github",
      key: "gh:backnotprop/plannotator#4800",
      url: "https://github.com/backnotprop/plannotator/pull/4800",
    });

    // Poll 2: sends If-Modified-Since and honors 304.
    const poll2 = (await (await world.post(`/api/inbox/super/${superId}/poll`)).json()) as { not_modified: boolean };
    expect(poll2.not_modified).toBe(true);
    expect(requests[1]!.ifModifiedSince).toBe("Tue, 08 Dec 2026 12:00:00 GMT");

    // Poll 3: unchanged updated_at -> deduped in sidecar ledger, InboxStore thread untouched!
    const poll3 = (await (await world.post(`/api/inbox/super/${superId}/poll`)).json()) as { queued: number; deduped: number };
    expect(poll3).toMatchObject({ queued: 0, deduped: 1 });
    const detail3 = (await (await world.get(`/api/inbox/threads/${rowsAfter1[0].thread_id}`)).json()) as { thread: { messages: any[] } };
    expect(detail3.thread.messages).toHaveLength(1);

    // Poll 4: newer updated_at -> appends to the SAME thread in per_item mode!
    const poll4 = (await (await world.post(`/api/inbox/super/${superId}/poll`)).json()) as { queued: number; deduped: number };
    expect(poll4).toMatchObject({ queued: 1, deduped: 0 });
    const rowsAfter4 = await readAllRows();
    expect(rowsAfter4).toHaveLength(1);
    expect(rowsAfter4[0].super.event_count).toBe(2);

    // Quiet endpoint returns exact `{ items: [{ key, title, reason, count, at, url }], next, counts }` contract.
    const quiet = (await (await world.get(`/api/inbox/super/${superId}/quiet?limit=10`)).json()) as {
      items: any[];
      next: string | null;
      counts: { surfaced: number; deduped: number };
    };
    expect(quiet.counts.surfaced).toBe(2);
    expect(quiet.counts.deduped).toBe(1);
    expect(quiet.items).toHaveLength(3);
    expect(quiet.items[0]).toMatchObject({
      key: "gh:backnotprop/plannotator#4800",
      url: "https://github.com/backnotprop/plannotator/pull/4800",
    });

    // Synthetic test event endpoint works end-to-end.
    const testEvt = await world.post(`/api/inbox/super/${superId}/test`, { title: "Synthetic ping" });
    expect(testEvt.status).toBe(200);
    const rowsAfterTest = await readAllRows();
    expect(rowsAfterTest).toHaveLength(2);
  });
});

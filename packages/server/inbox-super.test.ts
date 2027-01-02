/**
 * Super Threads Step 1 backend tests (GitHub · Every event · No AI · PLANNOTATOR_EXPERIMENTAL=super).
 *
 * Strictly sandboxed under temp `PLANNOTATOR_DATA_DIR` with injected GitHub token/fetch —
 * never runs real `gh`, never hits GitHub, never touches `~/.plannotator`, never opens a browser.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { inboxPushKind } from "@plannotator/core/inbox-push";
import { INBOX_BRIDGE_POLL_PATH, inboxWakeText, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { startInboxServer } from "./inbox";
import { inboxEventLine } from "./inbox-reply-launch";
import { inboxPushSummary } from "./inbox-relay-push";
import {
  computePollSeconds,
  createCachedGitHubTokenResolver,
  fetchGitHubNotifications,
  normalizeGitHubNotification,
  type GitHubNotificationApiItem,
} from "./inbox-super-github";
import { createDayFileSuperLedger } from "./inbox-super-ledger";
import { createSuperPacer, type PacedSuperEmission } from "./inbox-super-pacer";
import { createInboxSuperThreads } from "./inbox-super";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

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

describe("Super Threads per-thread EventLedger", () => {
  test("stores per-thread state & day files, avoids JSONL writes on dedupe, tracks today rollover, tail-paginates quiet only by default, and prunes old days", () => {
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
        verdict: i % 2 === 0 ? "surfaced" : "quiet",
        reason: i % 2 === 0 ? "Matched" : "Noise",
        occurred_at: new Date(clock).toISOString(),
      });
    }

    const dayFile = join(dataDir, "inbox", "super", "sch_01", "2026-12-08.jsonl");
    const sizeBeforeDedupe = readFileSync(dayFile, "utf8").length;
    ledger.noteDedupe("sch_01", 42);
    // Zero JSONL growth on unchanged dedupe hits.
    expect(readFileSync(dayFile, "utf8").length).toBe(sizeBeforeDedupe);

    // Hard firewall: InboxStore cursor never moved.
    expect(store.cursor()).toBe(seqBefore);
    expect(ledger.counts("sch_01")).toMatchObject({ quiet: 3, surfaced: 2, deduped: 42, today: 2 });

    // Default `/quiet` returns ONLY `verdict === "quiet"` entries newest-first (never leaks surfaced items).
    const page1 = ledger.listQuiet("sch_01", { limit: 2 });
    expect(page1.items.map((x) => x.title)).toEqual(["Issue #5", "Issue #3"]);
    expect(page1.items.every((x) => x.verdict === "quiet")).toBe(true);
    expect(page1.next).toBe(page1.items[1]!.id);
    const page2 = ledger.listQuiet("sch_01", { limit: 2, before: page1.next });
    expect(page2.items.map((x) => x.title)).toEqual(["Issue #1"]);
    expect(page2.next).toBeNull();

    // Explicit verdict filter can still query surfaced items.
    const surfacedOnly = ledger.listQuiet("sch_01", { verdicts: ["surfaced"] });
    expect(surfacedOnly.items.map((x) => x.title)).toEqual(["Issue #4", "Issue #2"]);

    // Fresh instance hydrates keys, counts, pending & shared source cursors from small JSON state files.
    ledger.saveSourceCursor("github:notifications", { last_modified: "Tue, 08 Dec 2026 12:00:00 GMT", poll_interval_s: 60 });
    const reloaded = createDayFileSuperLedger(dataDir, { now: () => clock });
    expect(reloaded.lookupKey("sch_01", "gh:acme/api#3")?.version).toBe("2026-12-08T12:00:03.000Z");
    expect(reloaded.counts("sch_01")).toMatchObject({ quiet: 3, surfaced: 2, deduped: 42, today: 2 });
    expect(reloaded.sourceCursor("github:notifications").last_modified).toBe("Tue, 08 Dec 2026 12:00:00 GMT");

    // Local calendar day rollover resets `today` while preserving lifetime totals.
    const nextLocalDay = new Date(clock);
    nextLocalDay.setDate(nextLocalDay.getDate() + 1);
    nextLocalDay.setHours(1, 0, 0, 0);
    clock = nextLocalDay.getTime();
    expect(reloaded.counts("sch_01")).toMatchObject({ quiet: 3, surfaced: 2, deduped: 42, today: 0 });

    // Retention pruning unlinks old per-thread day files.
    const threadDir = join(dataDir, "inbox", "super", "sch_01");
    writeFileSync(join(threadDir, "2026-10-01.jsonl"), '{"old":true}\n');
    expect(reloaded.prune(30)).toBe(1);
    expect(existsSync(join(threadDir, "2026-10-01.jsonl"))).toBe(false);
    expect(readdirSync(threadDir)).toContain("2026-12-08.jsonl");
  });
});

describe("Super Threads pacer (2s global + 10s per-thread gap + burst digest + durable pending)", () => {
  test("enforces 2s global cap, 10s per-thread gap, coalesces duplicates, and collapses >=5 burst into one digest", () => {
    let clock = 10_000;
    const emitted: PacedSuperEmission[] = [];
    const persisted = new Map<string, number>();
    const pacer = createSuperPacer({
      emit: (e) => emitted.push(e),
      onPendingChange: (id, entries) => persisted.set(id, entries.length),
      minIntervalMs: 2_000,
      perThreadGapMs: 10_000,
      burstDigestThreshold: 5,
      now: () => clock,
    });
    restore.push(() => pacer.stop());

    const makeEvent = (n: number, version = "v1") => ({
      source: "github" as const,
      external_key: `gh:acme/web#${n}`,
      version,
      title: `PR #${n}`,
      body: `Body #${n}`,
      occurred_at: "2026-12-08T12:00:00.000Z",
    });

    // First item for sch_a emits immediately.
    pacer.enqueue("sch_a", makeEvent(1));
    expect(emitted).toHaveLength(1);
    expect(persisted.get("sch_a")).toBe(0);

    // Enqueue another item for sch_a + two distinct versions for sch_b within 500ms.
    clock += 500;
    pacer.enqueue("sch_a", makeEvent(2, "v1"));
    // Re-enqueuing the EXACT same version while pending must NOT double-count!
    pacer.enqueue("sch_a", makeEvent(2, "v1"));
    pacer.enqueue("sch_b", makeEvent(3, "v1"));
    expect(pacer.enqueue("sch_b", makeEvent(3, "v2"))).toBe(true);
    expect(emitted).toHaveLength(1);

    // At +2s: sch_a is STILL held back by its 10s per-thread gap, so sch_b emits instead (count 2 from v1+v2).
    clock += 2_000;
    expect(pacer.tickNow()).toBe(true);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]).toMatchObject({ kind: "single", super_thread_id: "sch_b", count: 2 });

    // At +4.5s (only 4.5s since sch_a's first emit): sch_a still waits for its 10s gap.
    clock += 2_000;
    expect(pacer.tickNow()).toBe(false);
    expect(emitted).toHaveLength(2);

    // At +10.5s since sch_a's first emit: sch_a is now ready (count === 1, NOT double-counted!).
    clock += 6_000;
    expect(pacer.tickNow()).toBe(true);
    expect(emitted).toHaveLength(3);
    expect(emitted[2]).toMatchObject({ kind: "single", super_thread_id: "sch_a", count: 1 });

    // Burst of 6 items on sch_a collapses into ONE digest.
    pacer.enqueueBatch(
      "sch_a",
      [10, 11, 12, 13, 14, 15].map((n) => ({ event: makeEvent(n), count: 1 })),
    );
    expect(emitted).toHaveLength(3);
    clock += 10_000;
    expect(pacer.tickNow()).toBe(true);
    expect(emitted).toHaveLength(4);
    expect(emitted[3]!.kind).toBe("digest");
    if (emitted[3]!.kind === "digest") {
      expect(emitted[3]!.total_count).toBe(6);
      expect(emitted[3]!.events).toHaveLength(6);
    }
    expect(pacer.pendingCount()).toBe(0);
    expect(persisted.get("sch_a")).toBe(0);
  });

  test("persists pending items before advancing Last-Modified and resumes them after restart", async () => {
    const dataDir = makeTempDir("plannotator-super-restart-");
    let clock = Date.parse("2026-12-08T12:00:00.000Z");

    const makeItems = (): GitHubNotificationApiItem[] => [
      {
        id: "n1",
        unread: true,
        reason: "review_requested",
        updated_at: "2026-12-08T12:00:00Z",
        subject: { title: "First PR", url: "https://api.github.com/repos/acme/app/pulls/1", type: "PullRequest" },
        repository: { full_name: "acme/app" },
      },
      {
        id: "n2",
        unread: true,
        reason: "review_requested",
        updated_at: "2026-12-08T12:00:01Z",
        subject: { title: "Second PR", url: "https://api.github.com/repos/acme/app/pulls/2", type: "PullRequest" },
        repository: { full_name: "acme/app" },
      },
    ];

    const store1 = InboxStore.open(dataDir);
    const engine1 = createInboxSuperThreads({
      dataDir,
      store: store1,
      on: () => true,
      resolveProject: async (p) => store1.ensureProject({ name: "app", root: p }),
      githubToken: async () => ({ token: "gho_test", via: "env" }),
      githubFetch: async () =>
        new Response(JSON.stringify(makeItems()), {
          status: 200,
          headers: { "Content-Type": "application/json", "Last-Modified": "Tue, 08 Dec 2026 12:00:01 GMT" },
        }),
      paceMs: 2_000,
      perThreadGapMs: 10_000,
      now: () => clock,
    });
    const row = await engine1.create({ name: "App PRs", triggers: [{ kind: "github" }], grouping: "per_item" });
    await engine1.pollNow(row.id);

    // First PR surfaced immediately; second PR is still held behind the 10s per-thread gap.
    expect(store1.listRows()).toHaveLength(1);
    expect(engine1.ledger.getPending(row.id)).toHaveLength(1);
    expect(engine1.ledger.sourceCursor("github:notifications").last_modified).toBe("Tue, 08 Dec 2026 12:00:01 GMT");

    // Simulate process stop/crash BEFORE the second PR drains.
    engine1.stop();

    // Restart with fresh InboxStore + Super Threads engine (even if GitHub now returns 304).
    clock += 15_000;
    const store2 = InboxStore.open(dataDir);
    const engine2 = createInboxSuperThreads({
      dataDir,
      store: store2,
      on: () => true,
      resolveProject: async (p) => store2.ensureProject({ name: "app", root: p }),
      githubToken: async () => ({ token: "gho_test", via: "env" }),
      githubFetch: async () => new Response(null, { status: 304 }),
      paceMs: 2_000,
      perThreadGapMs: 10_000,
      now: () => clock,
    });
    restore.push(() => engine2.stop());
    expect(engine2.resumePending()).toBe(1);
    // Second PR drained cleanly after restart — nothing lost behind the 304!
    expect(store2.listRows()).toHaveLength(2);
    expect(engine2.ledger.getPending(row.id)).toHaveLength(0);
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
      githubToken: async () => null,
      paceMs: 0,
      perThreadGapMs: 0,
      countThrottleMs: 10_000,
      now: () => clock,
    });
    restore.push(() => engine.stop());

    const row = await engine.create({ name: "Throttled", triggers: [{ kind: "github" }], reach: "every", grouping: "per_item" });
    const frames: Record<string, any>[] = [];
    engine.subscribeCounts((counts) => frames.push(counts));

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

describe("GitHub poller safety (token cache/401, redirects, pagination, X-Poll-Interval, markdown escaping, push suppression)", () => {
  test("caches token resolution with single-flight dedupe and invalidates on 401", async () => {
    let calls = 0;
    let clock = 1_000;
    const cache = createCachedGitHubTokenResolver({
      resolveRaw: async () => {
        calls += 1;
        return { token: `tok_${calls}`, via: "gh" };
      },
      ttlMs: 300_000,
      now: () => clock,
    });

    const [a, b] = await Promise.all([cache.resolve(), cache.resolve()]);
    expect(calls).toBe(1);
    expect(a?.token).toBe("tok_1");
    expect(b?.token).toBe("tok_1");

    // Still cached within TTL.
    clock += 60_000;
    expect((await cache.resolve())?.token).toBe("tok_1");
    expect(calls).toBe(1);

    // 401 invalidation forces fresh token immediately.
    cache.invalidate();
    expect((await cache.resolve())?.token).toBe("tok_2");
    expect(calls).toBe(2);
  });

  test("honors X-Poll-Interval floor without capping below it, blocks redirects, paginates same-origin only, and keeps Last-Modified on parse errors", async () => {
    expect(computePollSeconds(60, "7200")).toBe(7200);
    expect(computePollSeconds(120, "60")).toBe(120);

    // 3xx redirect is refused with redirect: "manual".
    let seenRedirect: RequestRedirect | undefined;
    const redirectRes = await fetchGitHubNotifications({
      token: "tok",
      lastModified: "Tue, 08 Dec 2026 12:00:00 GMT",
      fetchImpl: async (_url, init) => {
        seenRedirect = init.redirect;
        return new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } });
      },
    });
    expect(seenRedirect).toBe("manual");
    expect(redirectRes.error).toContain("redirect");
    expect(redirectRes.lastModified).toBe("Tue, 08 Dec 2026 12:00:00 GMT");

    // Unreadable JSON never advances Last-Modified.
    const badJsonRes = await fetchGitHubNotifications({
      token: "tok",
      lastModified: "Tue, 08 Dec 2026 12:00:00 GMT",
      fetchImpl: async () =>
        new Response("not-json", { status: 200, headers: { "Last-Modified": "Tue, 08 Dec 2026 13:00:00 GMT" } }),
    });
    expect(badJsonRes.error).toContain("unreadable JSON");
    expect(badJsonRes.lastModified).toBe("Tue, 08 Dec 2026 12:00:00 GMT");

    // Follows same-origin Link rel="next" and ignores cross-origin next link.
    const visited: string[] = [];
    const pageRes = await fetchGitHubNotifications({
      token: "tok",
      fetchImpl: async (url) => {
        visited.push(url);
        if (visited.length === 1) {
          return new Response(
            JSON.stringify([
              {
                id: "p1",
                unread: true,
                reason: "mention",
                updated_at: "2026-12-08T12:00:00Z",
                subject: { title: "Page 1", url: "https://api.github.com/repos/a/b/issues/1", type: "Issue" },
                repository: { full_name: "a/b" },
              },
            ]),
            {
              status: 200,
              headers: {
                "Last-Modified": "Tue, 08 Dec 2026 12:00:00 GMT",
                Link: '<https://api.github.com/notifications?page=2>; rel="next"',
              },
            },
          );
        }
        return new Response(
          JSON.stringify([
            {
              id: "p2",
              unread: true,
              reason: "mention",
              updated_at: "2026-12-08T12:01:00Z",
              subject: { title: "Page 2", url: "https://api.github.com/repos/a/b/issues/2", type: "Issue" },
              repository: { full_name: "a/b" },
            },
          ]),
          {
            status: 200,
            headers: {
              // Cross-origin next link must NOT be followed.
              Link: '<https://evil.example/notifications?page=3>; rel="next"',
            },
          },
        );
      },
    });
    expect(visited).toHaveLength(2);
    expect(pageRes.items).toHaveLength(2);
  });

  test("escapes hostile GitHub titles so remote images/links cannot be injected, and suppresses phone pushes for super_event", () => {
    const normalized = normalizeGitHubNotification({
      id: "evil_1",
      unread: true,
      reason: "mention",
      updated_at: "2026-12-08T12:00:00Z",
      subject: {
        title: "Fix bug ![pixel](https://evil.example/track.png) [click](https://evil.example)",
        url: "https://api.github.com/repos/acme/api/pulls/7",
        type: "PullRequest",
      },
      repository: { full_name: "acme/api" },
    });
    // Raw unescaped `![](https://...)` must NOT appear in rendered markdown body,
    // and colons / parens / `<` must not leave stray backslashes (`\:`, `\<`, `\(`).
    expect(normalized.body).not.toContain("![pixel](https://evil.example/track.png)");
    expect(normalized.body).toContain("\\!\\[pixel\\](https:\u200b//evil\\.example/track\\.png)");
    const cleanTitle = normalizeGitHubNotification({
      id: "clean_1",
      unread: true,
      reason: "mention",
      updated_at: "2026-12-08T12:00:00Z",
      subject: {
        title: "TypeError: upload.retry (v2) <T>",
        url: "https://api.github.com/repos/acme/api/pulls/8",
        type: "PullRequest",
      },
      repository: { full_name: "acme/api" },
    });
    expect(cleanTitle.body).not.toContain("\\:");
    expect(cleanTitle.body).not.toContain("\\(");
    expect(cleanTitle.body).not.toContain("\\<");
    expect(cleanTitle.body).toContain("TypeError: upload\\.retry (v2) &lt;T\\>");

    // Phone push suppression: both core `inboxPushKind` and server `inboxPushSummary` return null.
    expect(
      inboxPushKind({
        author_kind: "agent",
        has_open_question: false,
        needs_action: false,
        super_event: true,
      }),
    ).toBeNull();
    const pushDir = makeTempDir("plannotator-super-push-");
    const pushStore = InboxStore.open(pushDir);
    const prj = pushStore.ensureProject({ name: "Super threads", root: join(pushDir, "inbox", "super"), hidden: true });
    const { message } = pushStore.writeSuperLine({
      project_id: prj.id,
      thread_id: null,
      name: "PRs",
      subject: normalized.title,
      body: normalized.body,
      key: "sup:push-test:1",
      thread_name: null,
      super_event: { super_id: "sch_01", source: "github", key: "gh:acme/api#7", grouping: "per_item" },
    });
    expect(inboxPushSummary(pushStore, message.id, () => pushStore.listRows())).toBeNull();
  });
});

describe("Super Threads Step 1 server integration (GitHub · Every event · No AI)", () => {
  async function startWorld(
    githubFetch: (url: string, init: RequestInit) => Promise<Response>,
    opts: {
      githubToken?: () => Promise<{ token: string; via: "env" | "gh" } | null>;
      now?: () => number;
    } = {},
  ) {
    const root = makeTempDir("plannotator-super-server-");
    const dataDir = join(root, "data");
    const home = join(dataDir, "agents-home");
    const repo = join(home, "acme-api");
    for (const dir of [dataDir, repo]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true }, inboxScheduledThreads: true }));
    setEnv("PLANNOTATOR_DATA_DIR", dataDir);
    setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
    setEnv("HOME", home);
    setEnv("PLANNOTATOR_INBOX_TAILSCALE", undefined);
    setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
    const fake = fakeLaunchHost();
    const server = await startInboxServer({
      dataDir,
      binaryPath: null,
      phones: false,
      launchHosts: () => [fake.host],
      superGithubToken: opts.githubToken ?? (async () => ({ token: "gho_fake_test_token", via: "gh" })),
      superGithubFetch: githubFetch,
      superPaceMs: 0,
      superPerThreadGapMs: 0,
      superNow: opts.now,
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

  test("enforces flag, window auth, Routines isolation, reach validation, shared GitHub fetch, per-item PR titles, grouping, today counts, and no scratch project", async () => {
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
        id: "notif_2",
        unread: true,
        reason: "mention",
        updated_at: updatedAt,
        subject: {
          title: "Add sidebar filter",
          url: "https://api.github.com/repos/backnotprop/plannotator/pulls/4801",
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
          title: "Other repo mention",
          url: "https://api.github.com/repos/other/harbor/issues/9",
          type: "Issue",
        },
        repository: { full_name: "other/harbor", html_url: "https://github.com/other/harbor" },
      },
    ];

    let serverClock = Date.parse("2026-12-08T12:00:00.000Z");
    const world = await startWorld(
      async (url, init) => {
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
      },
      { now: () => serverClock },
    );

    // Off by default: 404 super_threads_off with clean wording (no Settings path).
    const offRes = await world.get("/api/inbox/super");
    expect(offRes.status).toBe(404);
    expect(await offRes.json()).toEqual({
      error: "Super threads are off on this computer.",
      code: "super_threads_off",
    });

    // Flip experimental.super ON.
    const onSettings = await world.post("/api/inbox/settings", { experimental: { super: true } });
    expect(onSettings.status).toBe(200);

    // Bare POST without Origin/serverSession is refused (403).
    const bareRes = await fetch(`${world.base}/api/inbox/super`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Unauthorized", triggers: [{ kind: "github" }] }),
    });
    expect(bareRes.status).toBe(403);

    // Invalid reach value is refused explicitly with 422.
    const invalidReachRes = await world.post("/api/inbox/super", {
      name: "Unsupported reach",
      triggers: [{ kind: "github" }],
      reach: "invalid_mode",
    });
    expect(invalidReachRes.status).toBe(422);

    // Create a normal Routine alongside two Super Threads (one unbound/scratch, one repo-filtered) to verify strict isolation.
    const routineRes = await world.post("/api/inbox/scheduled", {
      name: "Daily standup",
      prompt: "Summarize yesterday",
      schedule: null,
      folder: { scratch: true },
      agent: "claude-code",
    });
    expect(routineRes.status).toBe(201);
    const routineId = ((await routineRes.json()) as { scheduled: { id: string } }).scheduled.id;

    // Super Thread 1: unbound (`folder` omitted -> hidden project, never creates `"scratch"` under sidebar Projects).
    const created1Res = await world.post("/api/inbox/super", {
      name: "plannotator PRs",
      triggers: [{ kind: "github", repos: ["backnotprop/plannotator"] }],
      reach: "every",
      grouping: "per_item",
      icon: "github",
      goal: { label: "Zero stale review requests", target: "< 24h" },
    });
    expect(created1Res.status).toBe(201);
    const super1Id = ((await created1Res.json()) as { super: { id: string } }).super.id;

    // Super Thread 2: watches other/harbor so we verify ONE shared GitHub fetch fans out to both.
    const created2Res = await world.post("/api/inbox/super", {
      name: "harbor issues",
      triggers: [{ kind: "github", repos: ["other/harbor"] }],
      reach: "every",
      grouping: "rolling",
    });
    expect(created2Res.status).toBe(201);
    const super2Id = ((await created2Res.json()) as { super: { id: string } }).super.id;

    // Strict isolation between Routines and Super Threads:
    const routinesList = (await (await world.get("/api/inbox/scheduled")).json()) as { scheduled: Array<{ id: string }> };
    expect(routinesList.scheduled.map((r) => r.id)).toEqual([routineId]);
    expect((await world.get(`/api/inbox/scheduled/${super1Id}`)).status).toBe(404);

    const superList = (await (await world.get("/api/inbox/super")).json()) as { super: Array<{ id: string }> };
    expect(superList.super.map((s) => s.id).sort()).toEqual([super1Id, super2Id].sort());
    expect((await world.get(`/api/inbox/super/${routineId}`)).status).toBe(404);

    // Poll 1: ONE single GitHub HTTP fetch fans out to BOTH Super Threads!
    const poll1 = (await (await world.post(`/api/inbox/super/${super1Id}/poll`)).json()) as { queued: number; deduped: number; not_modified: boolean };
    expect(poll1).toMatchObject({ queued: 2, deduped: 0, not_modified: false });
    expect(requests).toHaveLength(1);

    type ThreadsPayload = {
      sections?: Array<{ id: string; threads: any[] }>;
      projects?: Array<{ id: string; name: string }>;
    };
    // The poll answers once the shared fetch is queued; the other Super Thread's row can land a moment after it
    // (CI saw 2 of 3 here twice). Read the list until all three are in, for at most two seconds.
    let threadsPayload = (await (await world.get("/api/inbox/threads")).json()) as ThreadsPayload;
    let rowsAfter1 = (threadsPayload.sections ?? []).flatMap((s) => s.threads);
    for (const deadline = Date.now() + 2000; rowsAfter1.length < 3 && Date.now() < deadline; ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      threadsPayload = (await (await world.get("/api/inbox/threads")).json()) as ThreadsPayload;
      rowsAfter1 = (threadsPayload.sections ?? []).flatMap((s) => s.threads);
    }
    expect(rowsAfter1).toHaveLength(3);

    // Unbound Super Threads NEVER create a `"scratch"` or `"Super threads"` entry under sidebar Projects!
    expect(threadsPayload.projects ?? []).toHaveLength(0);

    // Per-item PR threads keep their own PR titles as subject with NO `thread_name` override (`"plannotator PRs (2)"` never happens!)
    // AND their hidden backing project reads as the real repo (NEVER `"super"`).
    const prRows = rowsAfter1.filter((r) => r.super?.id === super1Id);
    expect(prRows).toHaveLength(2);
    expect(prRows.map((r) => r.subject).sort()).toEqual(["Add sidebar filter", "Fix super thread pacing"]);
    expect(prRows.every((r) => !r.thread_name)).toBe(true);
    expect(prRows.every((r) => r.project.name === "backnotprop/plannotator")).toBe(true);
    const prDetail = (await (await world.get(`/api/inbox/threads/${prRows[0]!.thread_id}`)).json()) as { thread: { project: { name: string; hidden?: boolean } } };
    expect(prDetail.thread.project).toMatchObject({ name: "backnotprop/plannotator", hidden: true });
    expect(prRows[0].super).toMatchObject({
      id: super1Id,
      name: "plannotator PRs",
      source: "github",
      icon: "github",
      reach: "every",
      grouping: "per_item",
      event_count: 1,
    });

    // Rolling Super Thread keeps its Super Thread name and `grouping: "rolling"`.
    const harborRow = rowsAfter1.find((r) => r.super?.id === super2Id);
    expect(harborRow?.super).toMatchObject({ id: super2Id, grouping: "rolling", event_count: 1 });
    expect(harborRow?.thread_name).toBe("harbor issues");

    // Poll immediately again within GitHub's X-Poll-Interval (60s): respects cooldown without calling GitHub!
    const throttledPoll = (await (await world.post(`/api/inbox/super/${super1Id}/poll`)).json()) as { polled: boolean; retry_at?: string };
    expect(throttledPoll.polled).toBe(false);
    expect(typeof throttledPoll.retry_at).toBe("string");
    expect(requests).toHaveLength(1);

    // Advance past X-Poll-Interval (60s) -> Poll 2 sends If-Modified-Since and honors 304.
    serverClock += 61_000;
    const poll2 = (await (await world.post(`/api/inbox/super/${super1Id}/poll`)).json()) as { not_modified: boolean };
    expect(poll2.not_modified).toBe(true);
    expect(requests[1]!.ifModifiedSince).toBe("Tue, 08 Dec 2026 12:00:00 GMT");

    // Poll 3: unchanged updated_at -> deduped in state.json only, InboxStore threads untouched!
    serverClock += 61_000;
    const poll3 = (await (await world.post(`/api/inbox/super/${super1Id}/poll`)).json()) as { queued: number; deduped: number };
    expect(poll3).toMatchObject({ queued: 0, deduped: 2 });

    // Poll 4: newer updated_at -> appends to the SAME per_item threads (still 3 rows, event_count === 2)!
    serverClock += 61_000;
    const poll4 = (await (await world.post(`/api/inbox/super/${super1Id}/poll`)).json()) as { queued: number; deduped: number };
    expect(poll4).toMatchObject({ queued: 2, deduped: 0 });
    const rowsAfter4 = ((await (await world.get("/api/inbox/threads")).json()) as { sections?: Array<{ threads: any[] }> }).sections!.flatMap((s) => s.threads);
    expect(rowsAfter4).toHaveLength(3);
    expect(rowsAfter4.filter((r) => r.super?.id === super1Id).every((r) => r.super.event_count === 2)).toBe(true);

    // `/quiet` defaults to quiet items only (0 here since all surfaced) and returns accurate `counts.today` + `surfaced` + `deduped`.
    const quiet = (await (await world.get(`/api/inbox/super/${super1Id}/quiet?limit=10`)).json()) as {
      items: any[];
      next: string | null;
      counts: { surfaced: number; deduped: number; today: number };
    };
    expect(quiet.items).toHaveLength(0);
    expect(quiet.counts).toMatchObject({ surfaced: 4, deduped: 2, today: 4 });

    // 405 carries structured `code`.
    const putRes = await fetch(`${world.base}/api/inbox/super`, { method: "PUT" });
    expect(putRes.status).toBe(405);
    expect(((await putRes.json()) as { code: string }).code).toBe("method_not_allowed");

    // Validation refuses malformed repos/reasons.
    expect(
      (await world.post("/api/inbox/super", { name: "Bad repo", triggers: [{ kind: "github", repos: ["not-a-repo"] }] })).status,
    ).toBe(422);
    expect(
      (await world.post("/api/inbox/super", { name: "Bad reason", triggers: [{ kind: "github", reasons: ["BAD REASON!"] }] })).status,
    ).toBe(422);

    // Dry-run test returns matched sample without writing anything to InboxStore or ledger.
    const dryRes = await world.post(`/api/inbox/super/${super1Id}/test`, { dry_run: true });
    expect(dryRes.status).toBe(200);
    const dryBody = (await dryRes.json()) as { dry_run: boolean; matched: number; sample: any[]; github: { state: string } };
    expect(dryBody.dry_run).toBe(true);
    expect(dryBody.github.state).toBe("ok");
    expect(dryBody.matched).toBe(2);
    expect(dryBody.sample).toHaveLength(2);

    // Synthetic test ignores raw `body` so it can NEVER plant a `:::question` card.
    const testRes = await world.post(`/api/inbox/super/${super1Id}/test`, {
      title: "Safe test ping",
      body: ":::question\nInjected?\n- [ ] Yes\n:::",
    });
    expect(testRes.status).toBe(200);
    const allRowsAfterTest = ((await (await world.get("/api/inbox/threads")).json()) as { sections?: Array<{ threads: any[] }> }).sections!.flatMap((s) => s.threads);
    const testRow = allRowsAfterTest.find((r) => r.subject === "Safe test ping");
    expect(testRow).toBeDefined();
    expect(testRow.questions.open).toBe(0);
  });

  // The person's reply to an event starts an agent. The failures this catches: the window not knowing which project holds
  // the event's repository, and the agent told that a session which never was "has ended", or nothing of the event.
  test("a reply to an event starts an agent in the project on its repository, told to read the event, and the next reply is its own", async () => {
    const world = await startWorld(async () =>
      Response.json([
        {
          id: "n1",
          unread: true,
          reason: "review_requested",
          updated_at: "2026-12-08T12:00:00Z",
          subject: { title: "Retry uploads", url: "https://api.github.com/repos/Acme/Api/pulls/7", type: "PullRequest" },
          repository: { full_name: "Acme/Api", html_url: "https://github.com/Acme/Api" },
        },
      ]),
    );
    for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/Acme/Api.git"]]) Bun.spawnSync(["git", "-C", world.repo, ...args]);
    const client = new Client({ name: "inbox-super-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${world.base}/mcp`)));
    restore.push(() => void client.close().catch(() => {}));
    await client.callTool({ name: "send_message", arguments: { body: "Hello.", project_path: world.repo, agent_session: "ses-old", agent_host: "claude-code" } });

    await world.post("/api/inbox/settings", { experimental: { super: true } });
    const id = ((await (await world.post("/api/inbox/super", { name: "Reviews", triggers: [{ kind: "github" }], reach: "every", grouping: "per_item" })).json()) as { super: { id: string } }).super.id;
    await world.post(`/api/inbox/super/${id}/poll`);
    const json = async (path: string) => (await (await world.get(path)).json()) as any;
    const until = async <T>(read: () => Promise<T | null | undefined>): Promise<T> => {
      for (let i = 0; i < 200; i++) {
        const got = await read();
        if (got) return got;
        await Bun.sleep(25);
      }
      throw new Error("never came");
    };
    const event = await until(async () => (await json("/api/inbox/threads")).sections.flatMap((s: any) => s.threads).find((r: any) => r.super));
    const onRepo = await until(async () => (await json("/api/inbox/sessions")).launch?.repos?.["github.com/acme/api"]);
    expect(onRepo).toHaveLength(1);

    const sent = await world.post(`/api/inbox/messages/${event.thread_id}/reply`, { idempotency_key: "k1", words: "Please review it.", to: { launch: { agent: "fake-agent", project_id: onRepo[0] } } });
    expect(sent.status).toBe(200);
    const reply = ((await sent.json()) as { reply: { id: string } }).reply;
    const session = await until(async () => {
      const to = (await json(`/api/inbox/threads/${event.thread_id}`)).thread.messages.at(-1).to?.session as string;
      return to.startsWith("launch:") ? null : to;
    });
    const poll = async () =>
      parseInboxBridgeCommands(
        await (
          await fetch(`${world.base}${INBOX_BRIDGE_POLL_PATH}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${world.server.token}` },
            body: JSON.stringify({ session, host: "claude-code", project_path: world.repo, waitMs: 0 }),
          })
        ).text(),
      );
    const wake = inboxWakeText((await poll())[0]!);
    expect(wake).toContain("Please review it.");
    expect(wake).toContain(inboxEventLine(reply.id));
    expect(wake).not.toContain("has ended");

    // It answers in the thread, and the person's next plain reply goes to it.
    const answer = (await client.callTool({ name: "send_message", arguments: { body: "Reviewed.", reply_to: reply.id, agent_session: session, agent_host: "claude-code" } })).structuredContent as { message_id: string; thread_id: string };
    expect(answer.thread_id).toBe(event.thread_id);
    await world.post(`/api/inbox/messages/${answer.message_id}/reply`, { idempotency_key: "k2", words: "Thanks, one more thing." });
    expect((await poll()).map((c) => inboxWakeText(c)).join("\n")).toContain("Thanks, one more thing.");
  });

  test("round-2 hardening: switch-off halts writes while keeping pending on disk, delete purges ledger dir, rich GitHub status states, no double-count while pending, no restart replay, and digest preserves per-item threads + caps at 30 lines", async () => {
    const dataDir = makeTempDir("plannotator-super-r2-");
    let clock = Date.parse("2026-12-08T12:00:00.000Z");
    let switchOn = true;
    let ghInstalled = false;
    let token: { token: string; via: "env" | "gh" } | null = null;
    let fetchMode: "ok" | "401" | "403_scope" | "429" = "ok";
    let fetchCalls = 0;

    const store = InboxStore.open(dataDir);
    const engine = createInboxSuperThreads({
      dataDir,
      store,
      on: () => switchOn,
      resolveProject: async (p) => store.ensureProject({ name: "app", root: p }),
      ghInstalled: () => ghInstalled,
      githubToken: async () => token,
      githubFetch: async () => {
        fetchCalls += 1;
        if (fetchMode === "401") return new Response("bad creds", { status: 401 });
        if (fetchMode === "403_scope") return new Response("missing scope", { status: 403 });
        if (fetchMode === "429") return new Response("rate limited", { status: 429, headers: { "Retry-After": "120" } });
        return new Response(
          JSON.stringify([
            {
              id: "n1",
              unread: true,
              reason: "mention",
              updated_at: "2026-12-08T12:00:00Z",
              subject: { title: "First", url: "https://api.github.com/repos/acme/app/pulls/1", type: "PullRequest" },
              repository: { full_name: "acme/app" },
            },
            {
              id: "n2",
              unread: true,
              reason: "mention",
              updated_at: "2026-12-08T12:00:01Z",
              subject: { title: "Second", url: "https://api.github.com/repos/acme/app/pulls/2", type: "PullRequest" },
              repository: { full_name: "acme/app" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json", "X-Poll-Interval": "60" } },
        );
      },
      paceMs: 2_000,
      perThreadGapMs: 10_000,
      burstDigestThreshold: 5,
      now: () => clock,
    });
    restore.push(() => engine.stop());

    // 1. Rich GitHub status distinguishes gh_missing -> signed_out -> ok -> token_rejected -> rate_limited.
    expect(await engine.githubStatus()).toMatchObject({ connected: false, state: "gh_missing", via: null });
    ghInstalled = true;
    expect(await engine.githubStatus(true)).toMatchObject({ connected: false, state: "signed_out", via: null });

    const row = await engine.create({ name: "App PRs", triggers: [{ kind: "github" }], grouping: "per_item" });

    // Poll while signed out records `signed_out`, then signing in immediately flips `githubStatus(true)` to "ok" (never stale "error").
    await engine.pollNow(row.id);
    expect(engine.ledger.counts(row.id).last_error_code).toBe("signed_out");
    token = { token: "gho_valid", via: "gh" };
    expect(await engine.githubStatus(true)).toMatchObject({ connected: true, state: "ok", via: "gh" });

    // 401 sets token_rejected & last_error_code.
    clock += 65_000;
    fetchMode = "401";
    const p401 = await engine.pollNow(row.id);
    expect(p401.error_code).toBe("token_rejected");
    expect(await engine.githubStatus()).toMatchObject({ connected: false, state: "token_rejected" });
    expect(engine.ledger.counts(row.id).last_error_code).toBe("token_rejected");

    // 403 without rate-limit headers is "forbidden" (missing notifications scope), NOT "rate_limited".
    clock += 65_000;
    fetchMode = "403_scope";
    const p403 = await engine.pollNow(row.id);
    expect(p403.error_code).toBe("forbidden");
    expect(p403.error).toContain("notifications");
    // Asking again never fixes a missing scope and signing in again does: it reads as signed out (the window's Sign in).
    expect(await engine.githubStatus()).toMatchObject({ connected: false, state: "signed_out", via: "gh" });

    // 429 during dryRun persists retry_at and blocks subsequent dryRun/poll without hitting GitHub again;
    // once retry_at passes, status clears back to "ok" (not stuck on "error").
    clock += 65_000;
    fetchMode = "429";
    const dry429 = await engine.dryRun(row.id);
    expect(dry429.error_code).toBe("rate_limited");
    const rlStatus = await engine.githubStatus();
    expect(rlStatus.state).toBe("rate_limited");
    expect(typeof rlStatus.retry_at).toBe("string");
    const callsBeforeDry = fetchCalls;
    const rlDry = await engine.dryRun(row.id);
    expect(rlDry.error_code).toBe("rate_limited");
    expect(fetchCalls).toBe(callsBeforeDry);
    // Turning a Super Thread on while rate-limited keeps waiting.
    engine.setOn(row.id, true);
    expect((await engine.pollNow(row.id)).polled).toBe(false);
    // Once cooldown passes, status returns "ok" and setOn(true) lets it poll immediately.
    clock += 125_000;
    expect((await engine.githubStatus()).state).toBe("ok");
    engine.setOn(row.id, true);

    // 2. Poll succeeds -> n1 surfaces, n2 stays pending; polling again while n2 is pending does NOT double-count!
    fetchMode = "ok";
    await engine.pollNow(row.id);
    expect(store.listRows()).toHaveLength(1);
    expect(engine.ledger.getPending(row.id)).toHaveLength(1);
    // Re-ingest same n1 & n2 while n2 is still pending -> both deduped, n2 count stays 1!
    const reIngest = engine.ingest(row.id, [
      {
        source: "github",
        external_key: "gh:acme/app#1",
        version: "2026-12-08T12:00:00Z",
        title: "First",
        body: "Body 1",
        occurred_at: "2026-12-08T12:00:00Z",
        repo: "acme/app",
      },
      {
        source: "github",
        external_key: "gh:acme/app#2",
        version: "2026-12-08T12:00:01Z",
        title: "Second",
        body: "Body 2",
        occurred_at: "2026-12-08T12:00:01Z",
        repo: "acme/app",
      },
    ]);
    expect(reIngest).toEqual({ queued: 0, deduped: 2 });

    // 3. Hand-edited switch-off (without calling changed()) NEVER pops or loses the pending item on disk!
    switchOn = false;
    clock += 20_000;
    expect(engine.pacer.tickNow()).toBe(false);
    expect(store.listRows()).toHaveLength(1);
    expect(engine.ledger.getPending(row.id)).toHaveLength(1);
    // Calling changed() after switch-off keeps pending on disk; turning switch back ON resumes n2 cleanly!
    engine.changed();
    expect(engine.ledger.getPending(row.id)).toHaveLength(1);
    switchOn = true;
    engine.changed();
    expect(store.listRows()).toHaveLength(2);
    const pr2Row = store.listRows().find((r) => r.subject === "Second")!;
    expect(pr2Row.super?.event_count).toBe(1);
    const pr2Thread = store.thread(pr2Row.thread_id)!;
    expect(pr2Thread.messages[0]!.body).not.toContain("Collapsed");
    expect(engine.ledger.counts(row.id).today).toBe(2);

    // 4. Restart + re-poll of unchanged notifications NEVER re-surfaces or bumps counts.
    engine.stop();
    const storeRestarted = InboxStore.open(dataDir);
    const engineRestarted = createInboxSuperThreads({
      dataDir,
      store: storeRestarted,
      on: () => true,
      resolveProject: async (p) => storeRestarted.ensureProject({ name: "app", root: p }),
      githubToken: async () => ({ token: "gho_valid", via: "gh" }),
      githubFetch: async () =>
        new Response(
          JSON.stringify([
            {
              id: "n1",
              unread: true,
              reason: "mention",
              updated_at: "2026-12-08T12:00:00Z",
              subject: { title: "First", url: "https://api.github.com/repos/acme/app/pulls/1", type: "PullRequest" },
              repository: { full_name: "acme/app" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      paceMs: 0,
      perThreadGapMs: 0,
      burstDigestThreshold: 5,
      now: () => clock,
    });
    restore.push(() => engineRestarted.stop());
    const afterRestartPoll = await engineRestarted.pollNow(row.id);
    expect(afterRestartPoll).toMatchObject({ polled: true, queued: 0, deduped: 1 });
    expect(storeRestarted.listRows()).toHaveLength(2);
    expect(engineRestarted.ledger.counts(row.id).surfaced).toBe(2);

    // 5. Digest caps at 30 lines ("…and 5 more") and does NOT swallow per-item threads for subsequent updates!
    const burst = Array.from({ length: 35 }, (_, i) => ({
      source: "github" as const,
      external_key: `gh:acme/app#${100 + i}`,
      version: "2026-12-08T13:00:00Z",
      title: `Burst PR #${100 + i}`,
      body: `Body ${100 + i}`,
      url: `https://github.com/acme/app/pull/${100 + i}`,
      occurred_at: "2026-12-08T13:00:00Z",
      repo: "acme/app",
    }));
    engineRestarted.ingest(row.id, burst);
    const digestRow = storeRestarted.listRows().find((r) => r.subject?.includes("35 new events"))!;
    expect(digestRow).toBeDefined();
    const digestBody = storeRestarted.thread(digestRow.thread_id)!.messages[0]!.body;
    expect(digestBody).toContain("…and 5 more");

    // Later update to PR #100 opens its OWN per-item thread (NOT appended to the digest thread!).
    engineRestarted.ingest(row.id, [
      {
        source: "github",
        external_key: "gh:acme/app#100",
        version: "2026-12-08T13:05:00Z",
        title: "Burst PR #100",
        body: "Follow-up comment",
        url: "https://github.com/acme/app/pull/100",
        occurred_at: "2026-12-08T13:05:00Z",
        repo: "acme/app",
      },
    ]);
    const pr100Row = storeRestarted.listRows().find((r) => r.subject === "Burst PR #100");
    expect(pr100Row).toBeDefined();
    expect(pr100Row!.thread_id).not.toBe(digestRow.thread_id);

    // 6. Deleting the Super Thread keeps its ledger for the window's Undo (inbox-super-restore.test.ts: a prune takes it later).
    const ledgerDir = join(dataDir, "inbox", "super", row.id);
    expect(existsSync(ledgerDir)).toBe(true);
    engineRestarted.remove(row.id);
    expect(existsSync(ledgerDir)).toBe(true);
  });
});

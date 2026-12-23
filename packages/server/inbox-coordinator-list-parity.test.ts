/**
 * `readListModel` and `readCoordinatorList` share one row builder (`buildOwnRows` + `madeFrom` + `keptRows`) while
 * keeping the intentional read differences (`server.md` section 3):
 *  - a coordinator still sees threads hidden by the window for their PRs (and carries no `hide_pulls`),
 *  - a coordinator sees every agent (never capped at `INBOX_AGENTS_LISTED_MAX`),
 *  - a coordinator includes archived rows whether `onlyIds` is passed or omitted, and always includes Grid fields,
 *  - frozen kept rows flow safely through coordinator reads and `keptRows.partial` never evicts unrelated rows.
 *
 * Covers local, linked computer, coordinator, archived, and snoozed threads, checking both reads against expected
 * field-level output and against each other (warm, scoped, and cold).
 */
import "../../tests/setup/sandbox-data-dir";
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_AGENTS_LISTED_MAX, parseInboxThreadPullRef, type InboxListRow } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { waitFor } from "../../tests/helpers/inbox-world";
import { createInboxKeptRows } from "./inbox-kept-rows";
import { startInboxServer, type InboxServer } from "./inbox";
import type { ThreadPullFixture } from "./inbox-thread-pulls";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const cleanup: (() => void)[] = [];

afterEach(() => {
  setSystemTime();
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function sandboxEnv(dataDir: string, extra: Record<string, string> = {}) {
  const vars: Record<string, string> = {
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
    PLANNOTATOR_TEST_SANDBOX: "1",
    PLANNOTATOR_EXPERIMENTAL: "grid,coordinator",
    ...extra,
  };
  for (const [name, value] of Object.entries(vars)) {
    const before = process.env[name];
    process.env[name] = value;
    cleanup.push(() => void (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
}

function rowMap(model: Json): Map<string, InboxListRow> {
  const out = new Map<string, InboxListRow>();
  for (const section of (model.sections ?? []) as { threads: InboxListRow[] }[]) {
    for (const row of section.threads) out.set(row.thread_id, row);
  }
  for (const row of (model.snoozed ?? []) as InboxListRow[]) {
    if (!out.has(row.thread_id)) out.set(row.thread_id, row);
  }
  return out;
}

function withoutHidePulls(row: InboxListRow): InboxListRow {
  if (!("hide_pulls" in row)) return row;
  const { hide_pulls: _dropped, ...rest } = row;
  return rest;
}

test("keptRows.partial reuses and updates scoped rows without evicting untouched threads", () => {
  const kept = createInboxKeptRows();
  const makeRow = (id: string, subject: string) => ({ thread_id: id, subject } as InboxListRow);

  let built = 0;
  const full = kept.read("|grid");
  const a1 = full.row("msg_a", ["v1"], () => {
    built++;
    return makeRow("msg_a", "A1");
  });
  const b1 = full.row("msg_b", ["v1"], () => {
    built++;
    return makeRow("msg_b", "B1");
  });
  full.done();
  expect(built).toBe(2);
  expect(Object.isFrozen(a1)).toBe(true);
  expect(Object.isFrozen(b1)).toBe(true);

  // Warm partial hit on msg_a: 0 rebuilds, same frozen object, msg_b untouched.
  const hit = kept.partial("|grid");
  const aHit = hit.row("msg_a", ["v1"], () => {
    built++;
    return makeRow("msg_a", "A_WRONG");
  });
  hit.done();
  expect(aHit).toBe(a1);
  expect(built).toBe(2);

  // Scoped update of msg_a must not evict msg_b.
  const upd = kept.partial("|grid");
  const a2 = upd.row("msg_a", ["v2"], () => {
    built++;
    return makeRow("msg_a", "A2");
  });
  upd.done();
  expect(a2).not.toBe(a1);
  expect(a2.subject).toBe("A2");
  expect(built).toBe(3);

  // Next full read gets the updated msg_a AND the preserved msg_b with 0 rebuilds.
  const nextFull = kept.read("|grid");
  expect(nextFull.row("msg_a", ["v2"], () => { built++; return makeRow("msg_a", "X"); })).toBe(a2);
  expect(nextFull.row("msg_b", ["v1"], () => { built++; return makeRow("msg_b", "Y"); })).toBe(b1);
  nextFull.done();
  expect(built).toBe(3);

  // Throwing before partial.done() leaves the cached row intact.
  const aborted = kept.partial("|grid");
  aborted.row("msg_a", ["v3"], () => makeRow("msg_a", "A3"));
  const check = kept.partial("|grid");
  expect(check.row("msg_a", ["v2"], () => { built++; return makeRow("msg_a", "Z"); })).toBe(a2);
  check.done();
  expect(built).toBe(3);

  // Partial populating a brand-new kind shares its rows with a later full read.
  const freshPartial = kept.partial("new|grid");
  const c1 = freshPartial.row("msg_c", ["v1"], () => { built++; return makeRow("msg_c", "C1"); });
  freshPartial.done();
  const afterPartial = kept.read("new|grid");
  expect(afterPartial.row("msg_c", ["v1"], () => { built++; return makeRow("msg_c", "C_WRONG"); })).toBe(c1);
  afterPartial.done();
  expect(built).toBe(4);
});

test("readListModel and readCoordinatorList match expected output and each other across local, coordinator, archived, and snoozed threads", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coord-parity-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const workDir = join(root, "work", "ledger");
  mkdirSync(workDir, { recursive: true });
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true }, inboxSteps: true }));
  sandboxEnv(dataDir);

  let clock = Date.parse("2026-12-10T10:00:00Z");
  const tick = (ms: number) => setSystemTime(new Date((clock += ms)));
  tick(0);

  const fake = fakeLaunchHost();
  const prs: Record<string, ThreadPullFixture[string]> = {
    "github.com/acme/shop#10": { state: "open", checks: "failing", review: null },
    "github.com/acme/shop#11": { state: "merged", checks: "passing", review: "approved" },
    "github.com/acme/shop#12": { state: "open", checks: "running", review: null },
    "github.com/acme/shop#13": { state: "merged", checks: "passing", review: "approved" },
    "github.com/acme/shop#99": { state: "open", checks: "passing", review: null },
  };
  const server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones: false,
    coordinator: true,
    codeReview: true,
    launchHosts: () => [fake.host],
    readProjectRepo: async () => null,
    refRunner: async () => ({ exitCode: 1, stdout: "", stderr: "disabled" }),
    threadPullFixture: () => prs,
    tailscale,
  });
  cleanup.push(() => server.stop());

  const at = `http://127.0.0.1:${server.port}`;
  const local = { Origin: at, "Sec-Fetch-Site": "same-origin" };
  const post = async (path: string, body: Json, headers: Record<string, string> = local, withSession = true) => {
    const res = await fetch(`${at}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(withSession ? { serverSession: server.serverSession, ...body } : body),
    });
    if (!res.ok) throw new Error(`${path} (${res.status}): ${await res.text()}`);
    return (await res.json()) as Json;
  };
  const getList = async (query: string) => {
    const res = await fetch(`${at}/api/inbox/threads?${query}`, { headers: local });
    if (!res.ok) throw new Error(`GET /api/inbox/threads?${query}: ${await res.text()}`);
    return (await res.json()) as Json;
  };

  const { store } = server;
  const project = store.ensureProject({ name: "ledger", root: workDir });

  // 1. Over 40 live sessions so window cap (40) vs coordinator uncapped agents is exercised directly.
  for (let i = 0; i < INBOX_AGENTS_LISTED_MAX + 12; i++) {
    tick(100);
    await post(
      INBOX_BRIDGE_POLL_PATH,
      { session: `ses_crowd_${String(i).padStart(2, "0")}`, host: "claude-code", project_path: workDir, waitMs: 0, tags: true, busy: i % 3 === 0 },
      { Authorization: `Bearer ${server.token}` },
    );
  }

  const addPull = (s: InboxServer["store"], threadId: string, refText: string) => {
    const parsed = parseInboxThreadPullRef(refText);
    if ("error" in parsed) throw new Error(parsed.error);
    s.changeThreadPulls({ thread_id: threadId, add: [parsed], by: { kind: "person" } });
  };

  const tagA = store.createInitiative({ name: "Alpha", by: { kind: "person" } });
  const tagB = store.createInitiative({ name: "Beta", by: { kind: "person" } });

  // 2. Rich local open thread (pinned, priority, tags, waiting checklist, 2 PRs, grid_seen, grid_hidden, ship_it, launched).
  tick(1000);
  const launchedPost = await post("/api/inbox/messages", {
    to: { launch: { agent: FAKE, project_id: project.id } },
    body: "Rich local launched task",
    idempotency_key: "00000000-0000-4000-8000-000000000001",
  });
  const richId = launchedPost.message.thread_id as string;
  const launchedRoot = store.launchedRoots().find((m) => m.thread_id === richId)!;
  const richSession = launchedRoot.launch?.session ?? launchedRoot.to!.session;
  fake.poll(richSession, true, clock);
  store.setPinned(richId, true);
  store.setPriority(richId, true);
  store.setThreadTag(richId, tagA.id, true);
  store.setThreadTag(richId, tagB.id, true);
  // Add PR #11 before PR #10 with different timestamps to verify sorting parity in madeFrom/withPulls.
  addPull(store, richId, "acme/shop#11");
  tick(1000);
  addPull(store, richId, "acme/shop#10");
  await post("/api/inbox/grid/seen", { seen: [{ thread: richId, through: clock, at: clock }] });
  await post("/api/inbox/grid/hidden", { thread: richId, hidden: true, at: clock });
  await post(`/api/inbox/threads/${richId}/ship-it`, { on: true, idempotency_key: "ship-rich-1" });

  // 3. Local thread whose PR is hidden in the window (must be hidden in window list, kept without hide_pulls in coordinatorList).
  tick(1000);
  const hiddenPrId = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "codex", session: "ses_crowd_01", name: null },
    subject: "Hidden PR thread",
    body: "Tracking PR #12",
  }).message.thread_id;
  addPull(store, hiddenPrId, "acme/shop#12");

  // 4. Archived goal thread (resolved + merged PR + completed checklist + tag + priority entry that must read null when archived).
  tick(1000);
  const archivedId = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_crowd_02", name: null },
    subject: "Archived goal thread",
    body: "Shipped and archived",
  }).message.thread_id;
  addPull(store, archivedId, "acme/shop#13");
  store.setThreadSteps({
    thread_id: archivedId,
    agent: { kind: "agent", host: "claude-code", session: "ses_crowd_02", name: null },
    steps: [{ step: "Ship", status: "done" }],
  });
  store.setThreadTag(archivedId, tagA.id, true);
  store.setPriority(archivedId, true);
  await post("/api/inbox/grid/seen", { seen: [{ thread: archivedId, through: clock, at: clock }] });
  // Trigger PR live state refresh from the fixture so PR #12 is open and PR #13 is merged before hiding/archiving.
  await getList("archived=include&snoozed=include&grid=1");
  await waitFor("PR fixture states landed", () => {
    const p12 = store.threadPulls(hiddenPrId)[0];
    const p13 = store.threadPulls(archivedId)[0];
    return p12?.state === "open" && p13?.state === "merged";
  }, 5_000);
  tick(1000);
  await post("/api/inbox/pulls/hidden", { threads: [hiddenPrId] });
  store.resolveThread(archivedId, true, "person");

  // 5. Snoozed threads: one active (future until), one returned (past until).
  tick(1000);
  const snoozedActiveId = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_crowd_03", name: null },
    subject: "Active snooze",
    body: "Waiting until later",
  }).message.thread_id;
  store.setSnooze(snoozedActiveId, new Date(clock + 3_600_000).toISOString());

  tick(1000);
  const snoozedReturnedId = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_crowd_04", name: null },
    subject: "Returned snooze",
    body: "Was snoozed",
  }).message.thread_id;
  store.setSnooze(snoozedReturnedId, new Date(clock + 60_000).toISOString());

  // 6. Cross-thread shared PR ownership: sharedFirst owns PR #99 (added earlier); sharedSecond shares PR #99.
  //    Scoped coordinatorList(new Set([sharedSecond])) must still know sharedFirst owns PR #99.
  tick(1000);
  const sharedFirstId = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_crowd_05", name: null },
    subject: "PR owner thread",
    body: "Owns #99",
  }).message.thread_id;
  addPull(store, sharedFirstId, "acme/shop#99");
  tick(1000);
  const sharedSecondId = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_crowd_06", name: null },
    subject: "PR follower thread",
    body: "Follows #99",
  }).message.thread_id;
  addPull(store, sharedSecondId, "acme/shop#99");

  // 7. Coordinator chat adopting richId, hiddenPrId, archivedId, snoozedActiveId, sharedSecondId.
  tick(1000);
  const coordChatId = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_crowd_07", name: null },
    subject: "Coordinator chat",
    body: "Coordinating work",
  }).message.thread_id;
  await post("/api/inbox/coordinators", { thread_id: coordChatId, name: "Mo" });
  const coordOwner = store.threadOwner(coordChatId)!;
  for (const tid of [richId, hiddenPrId, archivedId, snoozedActiveId, sharedSecondId]) {
    await post("/api/inbox/coordinator", { by: coordOwner, verb: "adopt", thread: tid }, local, false);
  }

  // Advance clock past snoozedReturnedId's snooze (still before snoozedActiveId's) and keep live sessions polled.
  tick(180_000);
  fake.poll(richSession, true, clock);
  await post(
    INBOX_BRIDGE_POLL_PATH,
    { session: richSession, host: "claude-code", project_path: workDir, waitMs: 0, tags: true, busy: true },
    { Authorization: `Bearer ${server.token}` },
  );
  store.setThreadSteps({
    thread_id: richId,
    agent: { kind: "agent", host: "claude-code", session: richSession, name: null },
    steps: [
      { step: "Build", status: "done" },
      { step: "Confirm deploy v2", status: "waiting" },
    ],
  });

  // Let PR #99's live fixture state settle before comparing both reads at the same snapshot.
  await getList("archived=include&snoozed=include&grid=1");
  await waitFor("PR #99 fixture state landed", () => store.threadPulls(sharedSecondId)[0]?.state === "open", 5_000);

  // Read window list and coordinator list against the same settled state.
  const windowFull = await getList("archived=include&snoozed=include&grid=1");
  const windowExcluded = await getList("archived=exclude&snoozed=exclude&grid=1");
  const windowNoGrid = await getList("archived=include&snoozed=include");
  const coordFull = server.coordinatorList();
  const subsetIds = new Set([richId, hiddenPrId, archivedId, snoozedActiveId, snoozedReturnedId, sharedSecondId, coordChatId]);
  const coordScoped = server.coordinatorList(subsetIds);
  const coordEmpty = server.coordinatorList(new Set());

  const windowById = rowMap(windowFull);
  const windowExcludedById = rowMap(windowExcluded);
  const coordFullById = new Map(coordFull.rows.map((r) => [r.thread_id, r]));
  const coordScopedById = new Map(coordScoped.rows.map((r) => [r.thread_id, r]));

  // --- A. Verify intentional server.md section 3 differences (today's output of BOTH reads) ---
  // 1. PR-hidden thread: omitted from window sections, kept in coordinatorList without hide_pulls.
  expect(windowById.has(hiddenPrId)).toBe(false);
  expect(coordFullById.has(hiddenPrId)).toBe(true);
  expect(coordScopedById.has(hiddenPrId)).toBe(true);
  expect(coordFullById.get(hiddenPrId)!.hide_pulls).toBeUndefined();

  // 2. Agents cap: window caps at 40, coordinatorList returns all uncapped (full, scoped, empty identical).
  expect(windowFull.agents[0].agents.length).toBe(INBOX_AGENTS_LISTED_MAX);
  expect(windowFull.agents[0].total).toBeGreaterThan(INBOX_AGENTS_LISTED_MAX);
  expect(coordFull.agents.length).toBe(windowFull.agents[0].total);
  expect(coordScoped.agents).toEqual(coordFull.agents);
  expect(coordEmpty.agents).toEqual(coordFull.agents);
  expect(coordEmpty.rows).toEqual([]);

  // 3. Archived thread: excluded when archived=exclude, included when archived=include AND in coordinatorList (full + scoped).
  const archivedExcludedSections = (windowExcluded.sections as { threads: InboxListRow[] }[]).flatMap((s) => s.threads);
  expect(archivedExcludedSections.some((r) => r.thread_id === archivedId)).toBe(false);
  expect(windowById.has(archivedId)).toBe(true);
  expect(coordFullById.has(archivedId)).toBe(true);
  expect(coordScopedById.has(archivedId)).toBe(true);

  // 4. Snoozed threads: active snooze separated into `snoozed` when snoozed=exclude; present in coordinatorList.
  expect((windowExcluded.snoozed as InboxListRow[]).some((r) => r.thread_id === snoozedActiveId)).toBe(true);
  expect(windowExcludedById.has(snoozedActiveId)).toBe(true);
  expect(coordFullById.get(snoozedActiveId)!.snoozed?.until).toBeTruthy();
  expect(coordScopedById.get(snoozedReturnedId)!.snoozed).toBeNull();
  expect(coordScopedById.get(snoozedReturnedId)!.snooze_back).toBeTruthy();

  // 5. Grid fields: omitted on window read without grid=1, always present on coordinatorList.
  const richNoGrid = rowMap(windowNoGrid).get(richId)!;
  expect(richNoGrid.grid_seen).toBeUndefined();
  expect(richNoGrid.grid_hidden).toBeUndefined();
  expect(richNoGrid.steps_progress).toBeUndefined();

  // --- B. Verify concrete expected row fields (protects against shared regressions in buildOwnRows) ---
  const richRow = coordFullById.get(richId)!;
  expect(richRow.pinned_at).toBeTruthy();
  expect(richRow.priority?.person).toBe(true);
  expect(richRow.tags).toEqual([tagA.id, tagB.id]);
  expect(richRow.steps_waiting).toBe(true);
  expect(richRow.steps_progress).toMatchObject({ done: 1, total: 2 });
  expect(richRow.pulls?.count).toBe(2);
  expect(richRow.grid_seen).toBeTruthy();
  expect(richRow.grid_hidden).toBe(true);
  expect(richRow.ship_it).toBeTruthy();
  expect(richRow.run).toBe("working");
  expect(Object.isFrozen(richRow)).toBe(true);

  const archivedRow = coordFullById.get(archivedId)!;
  expect(archivedRow.resolved_at).toBeTruthy();
  expect(archivedRow.priority).toBeNull();
  expect(archivedRow.tags).toEqual([tagA.id]);
  expect(archivedRow.done).toBeTruthy();
  expect(archivedRow.pulls?.headline.state).toBe("merged");
  expect(archivedRow.steps_progress).toMatchObject({ done: 1, total: 1 });
  expect(archivedRow.grid_seen).toBeTruthy();

  // --- C. Strict field-by-field parity between readListModel (grid=1) and readCoordinatorList (full & scoped) ---
  for (const [id, winRow] of windowById) {
    const cRow = coordFullById.get(id);
    expect(cRow).toBeDefined();
    expect(cRow).toEqual(withoutHidePulls(winRow));
  }
  for (const id of subsetIds) {
    expect(coordScopedById.get(id)).toEqual(coordFullById.get(id));
  }

  // --- D. Warm cache reuse & invalidation (scoped partial read reuses frozen objects, rebuilds on change, matches cold) ---
  const coordScopedWarm = server.coordinatorList(subsetIds);
  for (let i = 0; i < coordScoped.rows.length; i++) {
    expect(coordScopedWarm.rows[i]).toBe(coordScoped.rows[i]);
  }
  // Mutate one input (unpin richId): only richId rebuilds, and matches a completely cold read.
  store.setPinned(richId, false);
  const coordAfterUnpin = server.coordinatorList(subsetIds);
  const afterMap = new Map(coordAfterUnpin.rows.map((r) => [r.thread_id, r]));
  expect(afterMap.get(richId)!.pinned_at).toBeUndefined();
  expect(afterMap.get(archivedId)).toBe(coordScopedById.get(archivedId));
  Object.assign(store, { rowsMemo: null });
  const coordCold = server.coordinatorList();
  const coldMap = new Map(coordCold.rows.map((r) => [r.thread_id, r]));
  for (const id of subsetIds) {
    expect(afterMap.get(id)).toEqual(coldMap.get(id));
  }

  // --- E. Real coordinator HTTP endpoints consume frozen rows without mutating or throwing ---
  const coordHttp = await fetch(`${at}/api/inbox/coordinators`, { headers: local });
  expect(coordHttp.ok).toBe(true);
  const coordJson = (await coordHttp.json()) as Json;
  expect(coordJson.coordinators.length).toBe(1);
  const listCmd = await post("/api/inbox/coordinator", { by: coordOwner, verb: "list" }, local, false);
  expect(typeof listCmd.text).toBe("string");
  expect(listCmd.text.length).toBeGreaterThan(0);
});

test("linked computer parity: both linked Inboxes produce identical rows for listModel (machineRead) and coordinatorList", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coord-linked-parity-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const configDir = join(root, "config");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ inboxSteps: true }));
  sandboxEnv(configDir);

  const prs: Record<string, ThreadPullFixture[string]> = {
    "github.com/acme/linked#7": { state: "open", checks: "passing", review: "approved" },
    "github.com/acme/linked#8": { state: "merged", checks: "passing", review: "approved" },
  };
  const startOne = async (name: string) => {
    const dataDir = join(root, name);
    const workDir = join(root, `${name}-work`, "shop");
    mkdirSync(workDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    const server = await startInboxServer({
      dataDir,
      binaryPath: null,
      phones: false,
      coordinator: true,
      codeReview: true,
      launchHosts: () => [],
      readProjectRepo: async () => null,
      refRunner: async () => ({ exitCode: 1, stdout: "", stderr: "disabled" }),
      threadPullFixture: () => prs,
      tailscale,
      machineLinkTimings: { backoffMinMs: 20, backoffMaxMs: 60 } as never,
    });
    cleanup.push(() => server.stop());
    const project = server.store.ensureProject({ name: "shop", root: workDir });
    return { name, server, project, at: `http://127.0.0.1:${server.port}` };
  };

  const alpha = await startOne("alpha");
  const beta = await startOne("beta");

  const post = async (m: { server: InboxServer; at: string }, path: string, body: Json) => {
    const res = await fetch(`${m.at}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: m.at, "Sec-Fetch-Site": "same-origin" },
      body: JSON.stringify({ serverSession: m.server.serverSession, ...body }),
    });
    if (!res.ok) throw new Error(`${m.at}${path}: ${await res.text()}`);
    return (await res.json()) as Json;
  };

  // Seed local, archived, and snoozed threads on BOTH machines.
  const seed = async (m: Awaited<ReturnType<typeof startOne>>, prefix: string) => {
    const addPull = (threadId: string, refText: string) => {
      const parsed = parseInboxThreadPullRef(refText);
      if ("error" in parsed) throw new Error(parsed.error);
      m.server.store.changeThreadPulls({ thread_id: threadId, add: [parsed], by: { kind: "person" } });
    };
    const tag = m.server.store.createInitiative({ name: "SharedTag", by: { kind: "person" } });
    const openId = m.server.store.sendMessage({
      project_id: m.project.id,
      author: { kind: "agent", host: "claude-code", session: `ses_${prefix}_open`, name: null },
      subject: `${prefix} open`,
      body: "Working",
    }).message.thread_id;
    m.server.store.setPinned(openId, true);
    m.server.store.setPriority(openId, true);
    m.server.store.setThreadTag(openId, tag.id, true);
    addPull(openId, "acme/linked#7");
    m.server.store.setThreadSteps({
      thread_id: openId,
      agent: { kind: "agent", host: "claude-code", session: `ses_${prefix}_open`, name: null },
      steps: [{ step: "Check", status: "waiting" }],
    });
    await post(m, "/api/inbox/grid/seen", { seen: [{ thread: openId, through: Date.now(), at: Date.now() }] });

    const archivedId = m.server.store.sendMessage({
      project_id: m.project.id,
      author: { kind: "agent", host: "codex", session: `ses_${prefix}_arch`, name: null },
      subject: `${prefix} archived`,
      body: "Done",
    }).message.thread_id;
    addPull(archivedId, "acme/linked#8");
    m.server.store.resolveThread(archivedId, true, "person");

    const snoozedId = m.server.store.sendMessage({
      project_id: m.project.id,
      author: { kind: "agent", host: "claude-code", session: `ses_${prefix}_snz`, name: null },
      subject: `${prefix} snoozed`,
      body: "Later",
    }).message.thread_id;
    m.server.store.setSnooze(snoozedId, new Date(Date.now() + 3_600_000).toISOString());
    return { openId, archivedId, snoozedId };
  };

  const alphaIds = await seed(alpha, "alpha");
  const betaIds = await seed(beta, "beta");

  // Link alpha <-> beta both ways.
  const offer = await post(beta, "/api/inbox/machines/offer", {});
  await post(alpha, "/api/inbox/machines/link", { link: offer.link, address: beta.at, back: alpha.at });

  // Wait until both sides have synced each other's rows over the peer link.
  const mergedList = async (m: { at: string }) => {
    const res = await fetch(`${m.at}/api/inbox/threads?archived=include&snoozed=include&machines=1&grid=1`, {
      headers: { Origin: m.at, "Sec-Fetch-Site": "same-origin" },
    });
    return (await res.json()) as Json;
  };
  await waitFor("alpha sees beta's threads", async () => {
    const rows = rowMap(await mergedList(alpha));
    return rows.has(betaIds.openId) && rows.has(betaIds.archivedId) && rows.has(betaIds.snoozedId);
  }, 15_000);
  await waitFor("beta sees alpha's threads", async () => {
    const rows = rowMap(await mergedList(beta));
    return rows.has(alphaIds.openId) && rows.has(alphaIds.archivedId) && rows.has(alphaIds.snoozedId);
  }, 15_000);

  // Verify parity BOTH ways: what each machine sent over the peer link (listModel hidePulls=false, grid=1)
  // matches that machine's coordinatorList (full and scoped).
  const checkDirection = async (viewer: Awaited<ReturnType<typeof startOne>>, owner: Awaited<ReturnType<typeof startOne>>, ids: { openId: string; archivedId: string; snoozedId: string }) => {
    const viewed = rowMap(await mergedList(viewer));
    const ownerCoordFull = new Map(owner.server.coordinatorList().rows.map((r) => [r.thread_id, r]));
    const ownerCoordScoped = new Map(owner.server.coordinatorList(new Set([ids.openId, ids.archivedId, ids.snoozedId])).rows.map((r) => [r.thread_id, r]));
    for (const id of [ids.openId, ids.archivedId, ids.snoozedId]) {
      const full = ownerCoordFull.get(id)!;
      const scoped = ownerCoordScoped.get(id)!;
      const far = viewed.get(id)!;
      expect(scoped).toEqual(full);
      expect(far).toBeDefined();
      // Linked viewer attaches `machine`, maps `tags` to its unified tag id, and strips `steps_waiting` on non-coordinator window reads.
      const normalizeFar = (r: InboxListRow) => {
        const { machine: _m, tags: _t, steps_waiting: _sw, ...rest } = r;
        return rest;
      };
      expect(normalizeFar(far)).toEqual(normalizeFar(full));
      if (full.tags) expect(far.tags?.length).toBe(full.tags.length);
    }
  };

  await checkDirection(alpha, beta, betaIds);
  await checkDirection(beta, alpha, alphaIds);
});

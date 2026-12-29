/**
 * The list keeps finished rows between reads (inbox-kept-rows.ts) and makes one again only when something it was made
 * from differs. A row that forgets one of those is a wrong list the person cannot tell from a right one. So: a real
 * Inbox under long random runs of what people, agents, launches, PRs and the clock do to a row, and after each the list
 * it gives must be, field by field, the one made from nothing.
 *
 * inbox-list-random-linked.test.ts does the same for a linked machine's rows.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { changeRunner, HOSTS, random, SESSIONS, storeChanges, type Changes } from "../../tests/helpers/inbox-random-changes";
import { startInboxServer } from "./inbox";
import type { ThreadPullFixture } from "./inbox-thread-pulls";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const SEEDS = Number(process.env.KEPT_ROWS_SEEDS ?? 3);
const FROM = Number(process.env.KEPT_ROWS_FROM ?? 1);
const LENGTH = Number(process.env.KEPT_ROWS_STEPS ?? 200);

const cleanup: (() => void)[] = [];
afterEach(() => {
  setSystemTime();
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const taken = new Map<string, number>();
/** Every field the finished rows carried in some read: a run that never made one proves nothing about it. */
const carried = new Set<string>();

async function world(seed: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-kept-rows-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  mkdirSync(join(root, "work", "ledger"), { recursive: true });
  mkdirSync(dataDir);
  const config = (more: Json) => writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true }, inboxSteps: true, ...more }));
  config({});
  for (const [name, value] of [["PLANNOTATOR_DATA_DIR", dataDir], ["PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9"], ["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_EXPERIMENTAL", "grid,coordinator"]] as const) {
    const before = process.env[name];
    process.env[name] = value;
    cleanup.push(() => void (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
  let clock = Date.parse("2026-12-01T09:00:00Z");
  const pass = (ms: number) => setSystemTime(new Date((clock += ms)));
  pass(0);
  const next = random(seed);
  const fake = fakeLaunchHost();
  const prs: Record<string, ThreadPullFixture[string]> = {};
  const server = await startInboxServer({
    dataDir, binaryPath: null, phones: false, coordinator: true, codeReview: true, launchHosts: () => [fake.host], readProjectRepo: async () => null,
    refRunner: async () => ({ exitCode: 1, stdout: "", stderr: "disabled" }), threadPullFixture: () => prs, tailscale: () => ({ status: 1, stdout: "", stderr: "" }),
  });
  cleanup.push(() => server.stop());
  const at = `http://127.0.0.1:${server.port}`;
  const local = { Origin: at, "Sec-Fetch-Site": "same-origin" };
  const post = async (path: string, body: Json, headers: Record<string, string> = local) => {
    const res = await fetch(`${at}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
    if (!res.ok) throw new TypeError(`${path}: ${await res.text()}`);
    return (await res.json()) as Json;
  };
  const { store } = server;
  const made = storeChanges({ next, store: () => store, now: () => new Date(), dir: join(root, "work"), seed });
  const { int, pick, thread } = made;
  const ledger = store.ensureProject({ name: "ledger", root: join(root, "work", "ledger") });
  let n = 0;
  const launched = () => pick(store.launchedRoots().filter((m) => m.launch?.session_ref));
  const coordinators = async () => ((await (await fetch(`${at}/api/inbox/coordinators`, { headers: local })).json()) as Json).coordinators as Json[];
  const changes: Changes = {
    ...made.changes,
    "a PR on a thread": [10, made.changes["a PR on a thread"]![1]],
    "a PR moves": [10, () => {
      prs[`github.com/acme/shop#${1 + int(9)}`] = { state: pick(["open", "draft", "merged", "closed"]), checks: pick(["passing", "failing", "running", null]), review: pick(["approved", null]) } as ThreadPullFixture[string];
      pass(180_000);
    }],
    "a PR's checks move": [8, () => {
      const key = pick(Object.keys(prs));
      prs[key] = { ...prs[key], checks: pick(["passing", "failing", "running"]), review: pick(["approved", null]) };
      pass(180_000);
    }],
    "a thread's PRs hidden": [4, () => post("/api/inbox/pulls/hidden", { threads: [pick(store.allThreadPulls()).thread_id] })],
    "a PR shown again": [2, () => post("/api/inbox/pulls/hidden", { show: [pick(store.allThreadPulls()).pull] })],
    "a look on Grid": [4, () => post("/api/inbox/grid/seen", { seen: [{ thread: thread(), through: clock, at: clock }] })],
    "a line hidden on Grid": [3, () => post("/api/inbox/grid/hidden", { thread: thread(), hidden: int(3) > 0, at: clock })],
    "ship it": [4, () => post(`/api/inbox/threads/${thread()}/ship-it`, { on: true, idempotency_key: `ship-${seed}-${n}` })],
    "ship it stopped": [1, () => post(`/api/inbox/threads/${thread()}/ship-it`, { on: false })],
    "a reply draft": [4, () => {
      const id = thread();
      return post(`/api/inbox/threads/${id}/draft`, { body: `Draft ${n}`, base: store.replyDraft(id)?.updated_at ?? null });
    }],
    "a comment being written": [4, () => post(`/api/inbox/threads/${thread()}/comment-draft`, { key: `c-${n}`, text: `Hm ${n}`, images: [], base: null })],
    "a snooze": [5, () => store.setSnooze(thread(), new Date(clock + 60_000 * (1 + int(20))).toISOString())],
    "a snooze moved": [3, () => store.setSnooze(pick(store.snoozes()).thread_id, new Date(clock + 60_000 * (1 + int(20))).toISOString())],
    "the Checklist switch": [2, () => config({ inboxSteps: int(3) > 0 })],
    "a session polls": [10, () => {
      const session = pick(SESSIONS);
      return post(INBOX_BRIDGE_POLL_PATH, { session, host: HOSTS[session] ?? "claude-code", project_path: ledger.root, waitMs: 0, tags: true, busy: int(2) === 1 }, { Authorization: `Bearer ${server.token}` });
    }],
    "an agent started": [3, () => post("/api/inbox/messages", { to: { launch: { agent: FAKE, project_id: ledger.id } }, body: `Job ${n}`, idempotency_key: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` })],
    "a started agent works or rests": [12, () => fake.poll(launched()!.launch!.session ?? launched()!.to!.session, int(2) === 1, clock)],
    "a started agent asks": [2, () => {
      const root = launched()!;
      return void fake.ask(root, root.to!.session);
    }],
    "a started agent is gone": [2, () => fake.ended(launched()!.to!.session)],
    "a chat becomes a coordinator's": [2, () => post("/api/inbox/coordinators", { thread_id: thread(), name: "Mo" })],
    "a coordinator takes a thread": [3, async () => {
      const c = pick((await coordinators()).filter((one) => !one.ended_at));
      return post("/api/inbox/coordinator", { by: store.threadOwner(c.thread_id), verb: "adopt", thread: thread() });
    }],
    "time passes": [12, () => pass(pick([20_000, 61_000, 400_000, 1_200_000, 4_000_000]))],
  };
  const run = changeRunner(changes, next, taken);
  let reads = 0;
  const read = async (query: string) => {
    const res = await fetch(`${at}/api/inbox/threads?${query}&alone=${++reads}`, { headers: local });
    const { now: _now, cursor: _cursor, list_version: _version, ...model } = (await res.json()) as Json;
    return model;
  };
  return {
    int,
    change: () => {
      made.counted();
      n++;
      pass(1 + int(50));
      return run();
    },
    read,
    fresh: (query: string) => {
      // Every row of the store's is made anew, so no finished row's parts are the ones it was kept beside.
      Object.assign(store, { rowsMemo: null });
      return read(query);
    },
  };
}

function difference(a: unknown, b: unknown, path = ""): string | null {
  if (Bun.deepEquals(a, b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = difference((a as Json)[key], (b as Json)[key], `${path}/${key}`);
      if (found) return found;
    }
  }
  return `${path}: ${JSON.stringify(a)?.slice(0, 300)} is ${JSON.stringify(b)?.slice(0, 300)} made from nothing`;
}

const QUERIES = ["archived=exclude&snoozed=exclude&machines=1&grid=1", "archived=exclude&snoozed=exclude&machines=1", "grid=1", ""];

for (let seed = FROM; seed < FROM + SEEDS; seed++) {
  test(`a kept list is the one made from nothing (seed ${seed})`, async () => {
    const w = await world(seed);
    for (let i = 1; i <= LENGTH; i++) {
      const did: string[] = [];
      for (let k = w.int(3); k >= 0; k--) did.push(await w.change());
      const query = QUERIES[w.int(QUERIES.length)]!;
      // A launch goes on by itself between two reads: the kept list is judged only where nothing moved around it.
      let differs: string | null = "never read";
      for (let tries = 0; differs && tries < 3; tries++) {
        const [kept, again] = [await w.read(query), await w.read(query)];
        const whole = await w.fresh(query);
        for (const section of whole.sections as { threads: Json[] }[]) for (const row of section.threads) for (const [key, value] of Object.entries(row)) if (value !== null && value !== undefined) carried.add(key);
        differs = difference(kept, whole);
        if (differs && Bun.deepEquals(kept, again) && Bun.deepEquals(whole, await w.fresh(query))) break;
      }
      expect({ seed, i, did, query, differs }).toEqual({ seed, i, did, query, differs: null });
    }
  }, 600_000);
}

test("the runs put every part on a row", () => {
  if (process.env.LIST_RANDOM_PRINT) console.log(Object.fromEntries([...taken].sort((a, b) => a[1] - b[1])), [...carried].sort());
  const parts = ["pinned_at", "run", "ship_it", "steps_waiting", "steps_count", "snoozed", "snooze_back", "pulls", "tags", "hide_pulls", "acted_at", "last_sent", "grid_seen", "grid_hidden", "steps_progress", "grid_nudge", "done"];
  expect(parts.filter((part) => !carried.has(part))).toEqual([]);
});

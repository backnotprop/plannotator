/**
 * The Inbox memory numbers (docs/agent-guides/project-and-development.md, "Inbox memory"), at the sizes the memory
 * design names: a seeded world (seed.ts) copied larger, then one live Inbox and one store in a fresh process over it.
 *
 *   bun scripts/inbox-perf/memory.ts scale <seed data dir> <new data dir> <copies> [non-Latin-1 share]
 *   bun scripts/inbox-perf/memory.ts live <data dir (a scratch copy: it is written to)> <port>
 *   bun scripts/inbox-perf/memory.ts store <data dir (a scratch copy)>
 *   bun scripts/inbox-perf/memory.ts server-loops <data dir (a scratch copy)> [keep] [gc]
 *   bun scripts/inbox-perf/memory.ts loops <data dir (a scratch copy)>
 *   bun scripts/inbox-perf/memory.ts walks <data dir (a scratch copy)> [keep] [gc] [skip=<step>,…]
 *
 * `scale` repeats every thread record `copies` times with fresh ids and seqs after the last (projects and
 * initiatives once), as store-log/budget.test.ts does; the share of messages whose body gets a character above
 * U+00FF on every line (37% of the owner's lines carry one). `live` starts the Inbox in the sandbox of
 * live-inbox.sh and reads its memory from /proc (Linux): peak at ready, RSS 10 s later, the first and a warm list,
 * a thread never opened and the same again, and its debug log's loop stalls (`loop_stall`: count, largest, total). `store` opens the store alone: open time and peak, heap after a full
 * collection, the first list, a thread read cold and warm, an agent's keyed send and a poll's store reads.
 * `server-loops` opens the store with the thread cache's limits, reads the list, empties the cache, then times each server
 * read of every thread twice (cold, then again) with the threads it read back from disk (with `keep`, every thread held
 * and the cache never emptied, as the app runs today; first the usage facts' counts the server builds after its start),
 * with the heap and resident memory after each. `walks`
 * opens the store with the cache limits on (with `keep`, every thread held, as the app runs today) and times, with
 * thread reads, the server's reads that walked every thread (inbox-store-walks.ts; on a tree without its indexes, the
 * walks they replaced) and search's build, with the heap and resident memory at each step (after a full collection
 * with `gc`) and at the end before and after one. `loops` opens the store with the thread cache's limits, builds the
 * list, then times the reads that cover every thread for a few (Decide's queue, the set-aside check, approvals, Tidy)
 * after emptying the cache, with how many threads each read from disk. Each prints one JSON line.
 */
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heapStats } from "bun:jsc";
import { ownApprovals } from "../../packages/shared/inbox/approvals";
import { InboxStore } from "../../packages/shared/inbox/store";
import { inboxSavedIndex } from "../../packages/shared/inbox/store-log/saved-index-bun";
import { INBOX_THREAD_CACHE_LIMITS } from "../../packages/shared/inbox/store-log/thread-cache";
import { inboxTidyPlan, inboxTidyRun } from "../../packages/shared/inbox/tidy";
import { InboxSearchIndex } from "../../packages/shared/inbox/search";
import { startInboxIndexSaves } from "../../packages/server/inbox-index";
import { revealGrillMeGap } from "../../packages/shared/inbox/grill-me-tip";
import { revealHeavyUse } from "../../packages/shared/inbox/reveals";
import { routinesIntroGoodDays, routinesIntroSend } from "../../packages/shared/inbox/routines-intro";
import { splitInboxSkillsBlock } from "../../packages/core/skill-reference-block";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";

const [mode, ...args] = process.argv.slice(2);

function procStatus(pid: number | "self"): { rssMb: number; hwmMb: number; footprintMb?: number } | null {
  if (process.platform === "darwin" && pid === "self") return macStatus();
  try {
    const text = readFileSync(`/proc/${pid}/status`, "utf8");
    const kb = (key: string) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(text)?.[1] ?? 0);
    return { rssMb: Math.round(kb("VmRSS") / 1024), hwmMb: Math.round(kb("VmHWM") / 1024) };
  } catch {
    return null;
  }
}

/** macOS: resident now, the peak (getrusage), and the footprint Activity Monitor shows as Memory (`footprint`). */
function macStatus(): { rssMb: number; hwmMb: number; footprintMb?: number } {
  const text = Bun.spawnSync(["footprint", "-p", String(process.pid)]).stdout.toString();
  const found = /Footprint:\s+([\d.]+)\s+(KB|MB|GB)/.exec(text);
  const footprintMb = found ? Math.round(Number(found[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[found[2] as "KB" | "MB" | "GB"]) : undefined;
  return { rssMb: Math.round(process.memoryUsage().rss / 1048576), hwmMb: Math.round(process.resourceUsage().maxRSS / 1024), footprintMb };
}

const median = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
const ms = (n: number) => Math.round(n * 100) / 100;

async function scale(src: string, dst: string, copies: number, share: number): Promise<void> {
  refuseRealDataDir(src, "memory scale src");
  refuseRealDataDir(dst, "memory scale dst");
  const ID = /\b((?:msg|crd|stp|att|ann)_[0-9A-HJKMNP-TV-Z]{26})\b/g;
  const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  cpSync(src, dst, { recursive: true });
  rmSync(join(dst, "inbox", "inbox.json"), { force: true });
  const projects = join(dst, "inbox", "projects");
  const files: string[] = [];
  for (const key of readdirSync(projects)) for (const name of readdirSync(join(projects, key))) if (name.endsWith(".jsonl")) files.push(join(projects, key, name));
  let top = 0;
  const scanTop = (path: string) => {
    for (const raw of readFileSync(path, "utf8").split("\n")) {
      const m = /"seq":(\d+)/.exec(raw);
      if (m) top = Math.max(top, Number(m[1]));
    }
  };
  for (const file of files) scanTop(file);
  for (const extra of ["initiatives.jsonl", "scheduled.jsonl"]) if (existsSync(join(dst, "inbox", extra))) scanTop(join(dst, "inbox", extra));
  const hash = (s: string) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return (h >>> 0) / 4294967296;
  };
  let lines = 0;
  let bytes = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf8").split("\n").filter((l) => l.trim());
    const writer = Bun.file(file).writer();
    for (let c = 0; c < copies; c++) {
      const tag = B32[1 + (c >> 5)]! + B32[c & 31]!;
      for (const raw of source) {
        let line: { seq: number; kind: string; id: string; record?: { body?: unknown } };
        try {
          line = JSON.parse(c === 0 ? raw : raw.replace(ID, (id) => `${id.slice(0, 4)}${tag}${id.slice(6)}`));
        } catch {
          continue;
        }
        line.seq += c * top;
        if (share > 0 && line.kind === "message" && typeof line.record?.body === "string" && hash(line.id) < share) line.record.body += " — ✓";
        const out = `${JSON.stringify(line)}\n`;
        writer.write(out);
        lines += 1;
        bytes += Buffer.byteLength(out);
      }
    }
    await writer.end();
  }
  writeFileSync(join(dst, "inbox", "seq.json"), `${JSON.stringify({ seq: top * copies + 10 })}\n`);
  console.log(JSON.stringify({ dst, copies, share, lines, recordBytes: bytes }));
}

async function live(dataDir: string, port: number): Promise<void> {
  refuseRealDataDir(dataDir, "memory live");
  const repo = join(import.meta.dir, "..", "..");
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "inbox-memory-live-")));
  for (const dir of ["home", "bin", "gh", "xdg", "codex"]) mkdirSync(join(scratch, dir), { recursive: true });
  symlinkSync(process.execPath, join(scratch, "bin", "bun"));
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: false }, inboxScheduledThreads: false }));
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  const version = (JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string }).version;
  const deadEntry = { v: 1, pid: 99999, port, url: `http://127.0.0.1:${port}`, version, token: randomBytes(32).toString("hex"), serverSession: "seeded-dead-entry", startedAt: new Date(Date.now() - 86_400_000).toISOString() };
  writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify(deadEntry), { mode: 0o600 });
  const started = performance.now();
  const proc = Bun.spawn(["/bin/sh", join(repo, "scripts", "inbox-perf", "live-inbox.sh"), repo, dataDir, scratch], { env: { PATH: "/usr/bin:/bin" }, cwd: scratch, stdin: "ignore", stdout: Bun.file(join(scratch, "out.log")), stderr: Bun.file(join(scratch, "err.log")) });
  const pid = proc.pid;
  const out: Record<string, unknown> = {};
  let ready = false;
  for (let i = 0; i < 12000 && proc.exitCode === null; i++) {
    try {
      if ((JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8")) as { pid: number }).pid === pid) {
        const ok = await fetch(`http://127.0.0.1:${port}/api/inbox/health`).then((r) => r.ok).catch(() => false);
        if (ok) {
          ready = true;
          break;
        }
      }
    } catch {
      // Not written yet.
    }
    await Bun.sleep(25);
  }
  out.readyMs = Math.round(performance.now() - started);
  out.atReady = procStatus(pid);
  if (!ready) {
    out.error = readFileSync(join(scratch, "err.log"), "utf8").slice(-3000);
    proc.kill("SIGKILL");
    console.log(JSON.stringify(out));
    return;
  }
  await Bun.sleep(10_000);
  out.after10s = procStatus(pid);
  const get = async (path: string) => {
    const t = performance.now();
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
    const body = await response.text();
    return { ms: Math.round(performance.now() - t), status: response.status, bytes: body.length, body };
  };
  const list = await get("/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1");
  out.listCold = { ms: list.ms, status: list.status, bytes: list.bytes };
  out.afterList = procStatus(pid);
  out.listWarmMs = (await get("/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1")).ms;
  const ids = [...list.body.matchAll(/"thread_id":"(msg_[0-9A-Z]+)"/g)].map((m) => m[1]!);
  const pick = ids[Math.floor(ids.length / 2)];
  if (pick) {
    out.threadColdMs = (await get(`/api/inbox/threads/${pick}`)).ms;
    out.threadWarmMs = (await get(`/api/inbox/threads/${pick}`)).ms;
  }
  await Bun.sleep(5_000);
  out.atEnd = procStatus(pid);
  proc.kill("SIGTERM");
  await Promise.race([proc.exited, Bun.sleep(5000)]);
  if (proc.exitCode === null) proc.kill("SIGKILL");
  // The Inbox's own debug log: every stall of its loop (`loop_stall`) and when the store was read.
  const stalls: number[] = [];
  for (const file of ["debug.log.1", "debug.log"]) {
    const path = join(dataDir, "inbox", file);
    if (!existsSync(path)) continue;
    for (const text of readFileSync(path, "utf8").split("\n")) {
      if (!text.includes('"loop_stall"')) continue;
      try {
        stalls.push(Number((JSON.parse(text) as { ms: number }).ms));
      } catch {
        // A torn last line.
      }
    }
  }
  out.loopStalls = { count: stalls.length, maxMs: stalls.length > 0 ? Math.max(...stalls) : 0, totalMs: stalls.reduce((a, b) => a + b, 0) };
  console.log(JSON.stringify(out));
}

async function store(dataDir: string, savedIndex: boolean): Promise<void> {
  refuseRealDataDir(dataDir, "memory store");
  const t0 = performance.now();
  const store = InboxStore.open(dataDir, savedIndex ? { savedIndex: inboxSavedIndex } : {});
  const out: Record<string, unknown> = { openMs: Math.round(performance.now() - t0), fromIndex: store.indexStatus?.().restored, afterOpen: procStatus("self") };
  Bun.gc(true);
  out.heapMb = Math.round(heapStats().heapSize / 1048576);
  let t = performance.now();
  const rows = store.listRows({ inbox: "all" });
  out.listFirstMs = Math.round(performance.now() - t);
  out.rows = rows.length;
  out.afterList = procStatus("self");
  Bun.gc(true);
  out.heapAfterListMb = Math.round(heapStats().heapSize / 1048576);
  const threads = store.threadIds("all");
  const cold = threads[Math.floor(threads.length / 3)]!;
  t = performance.now();
  store.agentThread(cold);
  out.threadColdMs = ms(performance.now() - t);
  t = performance.now();
  store.agentThread(cold);
  out.threadWarmMs = ms(performance.now() - t);
  const root = store.message(threads[Math.floor(threads.length / 2)]!)!;
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_memory_bench", name: null };
  const sends: number[] = [];
  for (let i = 0; i < 40; i++) {
    t = performance.now();
    store.sendMessage({ project_id: root.project_id, author, body: `bench ${i}`, reply_to: root.id, idempotency_key: `memory-bench-${i}` });
    sends.push(performance.now() - t);
  }
  out.keyedSendMs = ms(median(sends));
  t = performance.now();
  store.listRows({ inbox: "all" });
  out.listAfterWritesMs = ms(performance.now() - t);
  const sessions = new Set<string>();
  for (const id of threads.slice(0, 2000)) {
    const m = store.message(id);
    if (m?.author.kind === "agent" && m.author.session) sessions.add(m.author.session);
  }
  const polls: number[] = [];
  for (let i = 0; i < 40; i++) {
    t = performance.now();
    store.pendingRepliesFor(sessions, { tags: true });
    polls.push(performance.now() - t);
  }
  out.pollMs = ms(median(polls));
  out.sessions = sessions.size;
  // A catch-up after the last 20 seqs (a window or phone back from sleep), and one from nothing (a new phone).
  const lines = store.changesSince(0);
  const tail = lines.at(-21)?.seq ?? 0;
  const tails: number[] = [];
  for (let i = 0; i < 20; i++) {
    t = performance.now();
    store.changesSince(tail);
    tails.push(performance.now() - t);
  }
  out.catchUpTailMs = ms(median(tails));
  t = performance.now();
  out.catchUpAllLines = store.changesSince(0).length;
  out.catchUpAllMs = Math.round(performance.now() - t);
  t = performance.now();
  store.diskUsage();
  out.storageMs = Math.round(performance.now() - t);
  // Search: the build from the store, how many threads it left in memory, its size, and a few searches.
  const cache = (store as unknown as { cache: { stats(): { threads: number; bytes: number } } }).cache;
  out.residentBeforeSearch = cache.stats().threads;
  const search = new InboxSearchIndex(store);
  t = performance.now();
  await search.ensureBuilt();
  out.searchBuildMs = Math.round(performance.now() - t);
  const stats = search.lastBuildStats();
  out.searchLongestSliceMs = stats ? ms(stats.longestSliceMs) : null;
  out.searchIndexMb = stats ? Math.round(stats.indexBytes / 1048576) : null;
  out.residentAfterSearch = cache.stats().threads;
  const queries: number[] = [];
  for (const q of ["rate limit", "deploy", "bench", "the", "ses", "plan review"]) {
    t = performance.now();
    search.search({ q });
    queries.push(performance.now() - t);
  }
  out.searchQueryMs = ms(median(queries));
  out.atEnd = procStatus("self");
  console.log(JSON.stringify(out));
}

/** A catch-up from nothing against its floors: the files read whole and split into lines, then every line parsed too. */
async function catchup(dataDir: string): Promise<void> {
  refuseRealDataDir(dataDir, "memory catchup");
  const store = InboxStore.open(dataDir);
  const out: Record<string, unknown> = {};
  let t = performance.now();
  const lines = store.changesSince(0);
  out.changesSinceMs = Math.round(performance.now() - t);
  out.lines = lines.length;
  t = performance.now();
  let first = -1;
  let n = 0;
  for (const _line of store.eachChangeSince(0)) {
    if (first < 0) first = performance.now() - t;
    n++;
  }
  out.firstLineMs = ms(first);
  out.eachMs = Math.round(performance.now() - t);
  // What a newly paired phone or a tab's once=1 costs end to end on this side: every line read and written as JSON.
  t = performance.now();
  let chars = 0;
  for (const line of store.eachChangeSince(0)) chars += Buffer.from(JSON.stringify(line)).length;
  out.eachSerializedMs = Math.round(performance.now() - t);
  out.serializedChars = chars;
  // The same as the events route and the relay send it: message records as written where nothing changes them.
  const payloads = await import("../../packages/server/inbox-event-payload").catch(() => null);
  if (payloads) {
    t = performance.now();
    let sent = 0;
    let firstPayload = -1;
    for (const line of store.eachChangeSince(0, true)) {
      const chunks = new payloads.InboxByteChunks();
      for (const piece of payloads.inboxEventPayloadParts(store, line)) chunks.add(piece);
      sent += chunks.take().length;
      if (firstPayload < 0) firstPayload = performance.now() - t;
    }
    out.eachPayloadMs = Math.round(performance.now() - t);
    out.firstPayloadMs = Math.round(firstPayload * 100) / 100;
    out.payloadChars = sent;
  }
  // What a newly paired phone's catch-up costs on this side: each line sealed for the relay (relay-sealed frames).
  const { encryptWithKey } = await import("../../packages/core/crypto");
  const relay = (await import("../../packages/server/inbox-relay").catch(() => null)) as { sealForRelay?: (plain: string | Uint8Array, key: string) => string } | null;
  const sealOne = relay?.sealForRelay ? async (plain: string | Uint8Array, key: string) => relay.sealForRelay!(plain, key) : encryptWithKey;
  const key = Buffer.alloc(32, 7).toString("base64url");
  t = performance.now();
  let sealed = 0;
  if (payloads) {
    for (const line of store.eachChangeSince(0, true)) {
      const [first, ...rest] = payloads.inboxEventPayloadParts(store, line);
      const head = `{"v":1,"type":"record","after":0,${first.slice(1)}`;
      const plain = rest.length ? Buffer.concat([Buffer.from(head), ...rest.map((piece) => (typeof piece === "string" ? Buffer.from(piece) : piece))]) : head;
      sealed += (await sealOne(plain, key)).length;
    }
  } else {
    for (const line of store.eachChangeSince(0)) sealed += (await sealOne(JSON.stringify({ v: 1, type: "record", after: 0, ...line }), key)).length;
  }
  out.sealAllMs = Math.round(performance.now() - t);
  out.sealedChars = sealed;
  const files = readdirSync(join(dataDir, "inbox", "projects")).flatMap((p) =>
    readdirSync(join(dataDir, "inbox", "projects", p)).filter((f) => f.endsWith(".jsonl")).map((f) => join(dataDir, "inbox", "projects", p, f)),
  );
  t = performance.now();
  let bytes = 0;
  let count = 0;
  const texts: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    bytes += text.length;
    for (const line of text.split("\n")) if (line) (count++, texts.push(line));
  }
  out.readSplitMs = Math.round(performance.now() - t);
  out.fileLines = count;
  out.fileChars = bytes;
  t = performance.now();
  for (const text of texts) JSON.parse(text);
  out.parseAllMs = Math.round(performance.now() - t);
  console.log(JSON.stringify(out));
}

async function serverLoops(dataDir: string, keep: boolean, collect: boolean): Promise<void> {
  refuseRealDataDir(dataDir, "memory server-loops");
  // Imported here: the other modes' numbers never carry the server's modules.
  const { inboxWallEntries } = await import("../../packages/server/inbox-artifact-pins");
  const { firstAgentMessageAt } = await import("../../packages/server/inbox-connect-pill-off");
  const { inboxStoreFeedbackAgents } = await import("../../packages/server/inbox-feedback");
  const { recentInboxPictures } = await import("../../packages/server/inbox-image-copies");
  const { ownLooksRead } = await import("../../packages/server/inbox-looks");
  const { personalAgentConnectedHere } = await import("../../packages/server/inbox-personal-agents");
  const { createInboxReviewIndex } = await import("../../packages/server/inbox-reviews");
  const { inboxUsageFacts } = await import("../../packages/server/inbox-usage-facts");
  const memory = (force = collect) => {
    if (force) Bun.gc(true);
    return { heapMb: Math.round(heapStats().heapSize / 1048576), ...procStatus("self") };
  };
  const t0 = performance.now();
  const store = keep ? InboxStore.open(dataDir) : InboxStore.open(dataDir, { threadCache: INBOX_THREAD_CACHE_LIMITS });
  const out: Record<string, unknown> = { keep, openMs: Math.round(performance.now() - t0), threads: store.threadIds("all").length, afterOpen: memory() };
  let t = performance.now();
  store.listRows({ inbox: "all" });
  out.listMs = Math.round(performance.now() - t);
  out.afterList = memory();
  if (!keep) store.kept().cache.evictAll();
  // What the server does a minute after its start: the usage facts' counts, built once (a no-op where the load built them).
  const prepare = (store as { prepareUsageFacts?: () => void }).prepareUsageFacts;
  if (prepare) {
    const before = store.kept().cache.stats().reads;
    t = performance.now();
    prepare.call(store);
    out.usagePrepare = { ms: ms(performance.now() - t), reads: store.kept().cache.stats().reads - before };
  }
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const reads: [string, () => unknown][] = [
    ["wall", () => inboxWallEntries(store, false, "all").length],
    ["firstAgent", () => firstAgentMessageAt(store)],
    ["feedback", () => inboxStoreFeedbackAgents(store).length],
    ["pictures", () => recentInboxPictures(store).length],
    ["looks", () => ownLooksRead(store, [], 5_000, "all").items.length],
    ["personalAgents", () => personalAgentConnectedHere({ dataDir, config: {}, store })],
    ["reviews", () => createInboxReviewIndex(store).threads().length],
    ["usageFacts", () => Object.keys(inboxUsageFacts(day, { store, config: () => ({}), links: () => [], devices: () => [], budgetMs: Number.POSITIVE_INFINITY })).length],
  ];
  for (const [name, read] of reads) {
    const passes = [0, 1].map(() => {
      const before = store.kept().cache.stats().reads;
      t = performance.now();
      const answer = read();
      return { ms: ms(performance.now() - t), reads: store.kept().cache.stats().reads - before, answer };
    });
    out[name] = { cold: passes[0], again: { ms: passes[1]!.ms, reads: passes[1]!.reads }, after: memory() };
  }
  out.atEnd = memory(false);
  out.atEndCollected = memory(true);
  console.log(JSON.stringify(out));
}

function loops(dataDir: string): void {
  refuseRealDataDir(dataDir, "memory loops");
  const store = InboxStore.open(dataDir, { threadCache: INBOX_THREAD_CACHE_LIMITS });
  const { cache } = store.kept();
  store.listRows({ inbox: "all" });
  // The sessions alive: the ten that wrote last.
  const latest = [...store.latestAgentMessages()].sort((a, b) => (store.messageCursor(b[1].id) ?? 0) - (store.messageCursor(a[1].id) ?? 0));
  const live = new Set(latest.slice(0, 10).map(([session]) => session));
  const reachOf = (session: string) => (live.has(session) ? ("wakes" as const) : null);
  const now = Date.now();
  const yielded = (threads: string[]) => ({ items: threads.length, threads: new Set(threads).size });
  const reads: Record<string, () => unknown> = {
    decisions: () => yielded(store.openDecisions({ inbox: "all" }).map((d) => d.thread.id)),
    decisionsBare: () => yielded(store.openDecisions({ inbox: "all", bare: true }).map((d) => d.thread.id)),
    setAsideDue: () => yielded([...store.setAsideDue(0), ...store.setAsideDue(10_000)]),
    approvals: () => yielded(ownApprovals(store, "all").map((a) => a.thread.id)),
    tidyPlan: () => yielded(inboxTidyPlan(store, { inbox: "all", projectId: null, surface: "list", now, reachOf, boardOn: true, stepsStale: () => true }).agents.flatMap((a) => a.items.flatMap((i) => (i.thread_id ? [i.thread_id] : [])))),
    tidyRun: () => inboxTidyRun(store, { now, idleSince: () => null, reachOf })?.agents.length ?? null,
  };
  const out: Record<string, unknown> = { threads: store.threadIds("all").length, live: live.size };
  for (const [name, read] of Object.entries(reads)) {
    const times: number[] = [];
    let threadReads = 0;
    let result: unknown = null;
    for (let i = 0; i < 3; i++) {
      cache.evictAll();
      const before = cache.stats().reads;
      const t = performance.now();
      result = read();
      times.push(performance.now() - t);
      threadReads = cache.stats().reads - before;
    }
    out[name] = { ms: ms(median(times)), reads: threadReads, result };
  }
  console.log(JSON.stringify(out));
}

/** The walks inbox-store-walks.ts replaced (packages/server/inbox.ts before it), for a tree without its indexes. */
const oldWalks = {
  heavy: (store: InboxStore, now: Date) =>
    revealHeavyUse(
      (function* () {
        for (const threadId of store.threadIds("all")) {
          const seen = store.message(threadId)?.person_seen_seq;
          if (typeof seen !== "number") continue;
          for (const id of store.threadMessageIds(threadId)) {
            const message = store.message(id);
            const seq = store.messageCursor(id);
            if (message?.author.kind === "agent" && seq !== null && seq <= seen) yield { threadId, at: message.created_at };
          }
        }
      })(),
      now,
    ),
  grillMe: (store: InboxStore) =>
    revealGrillMeGap({
      questions: (function* () {
        for (const question of store.allQuestionRecords()) if (store.message(question.message_id)) yield question;
      })(),
      skills: (function* () {
        for (const threadId of store.threadIds("all"))
          for (const id of store.threadMessageIds(threadId)) {
            const message = store.message(id);
            if (message?.author.kind !== "person" || !message.body.includes("**Skills referenced**")) continue;
            for (const skill of splitInboxSkillsBlock(message.body)?.skills ?? []) yield skill.name;
          }
      })(),
      texts: (function* () {
        for (const threadId of store.threadIds("all")) {
          const root = store.message(threadId);
          yield root?.subject;
          yield root?.thread_name;
          for (const id of store.threadMessageIds(threadId)) {
            const message = store.message(id);
            if (message?.author.kind === "agent") yield message.body;
          }
        }
      })(),
    }),
  goodDays: (store: InboxStore) =>
    routinesIntroGoodDays(
      (function* () {
        for (const threadId of store.threadIds("all"))
          for (const id of store.threadMessageIds(threadId)) {
            const message = store.message(id);
            if (message && routinesIntroSend(message)) yield message.created_at;
          }
      })(),
    ),
  agentWork: (store: InboxStore) => {
    const byProject = new Map<string, { session: string | null; folder: string | null }[]>();
    for (const threadId of store.threadIds("all"))
      for (const id of store.threadMessageIds(threadId)) {
        const message = store.message(id);
        if (!message || message.author.kind !== "agent") continue;
        byProject.set(message.project_id, [...(byProject.get(message.project_id) ?? []), { session: message.author.session ?? null, folder: message.base_path ?? null }]);
      }
    return (projectId: string) => store.projectGroup(projectId).flatMap((id) => byProject.get(id) ?? []);
  },
};

async function walks(dataDir: string, keep: boolean, collect: boolean, skip: readonly string[]): Promise<void> {
  refuseRealDataDir(dataDir, "memory walks");
  const store = keep ? InboxStore.open(dataDir) : InboxStore.open(dataDir, { threadCache: INBOX_THREAD_CACHE_LIMITS });
  const cache = store.kept().cache;
  const indexed = typeof (store as { rootSeenSeq?: unknown }).rootSeenSeq === "function";
  const fresh = indexed ? await import("../../packages/server/inbox-store-walks") : null;
  const memory = (force = collect) => {
    if (force) Bun.gc(true);
    return { heapMb: Math.round(heapStats().heapSize / 1048576), ...procStatus("self") };
  };
  const out: Record<string, unknown> = { keep, indexed, threads: store.threadIds("all").length, notResident: store.threadIds("all").filter((id) => cache.state(id) !== "resident").length, afterOpen: memory() };
  const measure = async <T>(name: string, run: () => T | Promise<T>) => {
    if (skip.includes(name)) return;
    if (!keep) cache.evictAll();
    const reads = cache.stats().reads;
    const t = performance.now();
    const value = await run();
    out[name] = { ms: ms(performance.now() - t), reads: cache.stats().reads - reads, threadsAfter: cache.stats().threads, value: typeof value === "object" ? null : value, after: memory() };
  };
  // The list's summaries once (the first list after a start), as the app has them before any of these runs.
  store.listRows({ inbox: "all" });
  out.afterList = memory();
  const now = new Date(Math.max(...store.threadIds("all").slice(-50).map((id) => Date.parse(store.listRow(id)?.last_at ?? "") || 0)));
  await measure("heavyUse", () => (fresh ? fresh.inboxHeavyUse(store, now) : oldWalks.heavy(store, now)));
  await measure("grillMeGap", () => (fresh ? fresh.inboxGrillMeGap(store) : oldWalks.grillMe(store)));
  await measure("routinesGoodDays", () => (fresh ? fresh.inboxRoutinesGoodDays(store) : oldWalks.goodDays(store)));
  const projects = store.listProjects().slice(0, 3);
  await measure("agentWork", () => {
    const work = fresh ? fresh.inboxAgentWork(store) : oldWalks.agentWork(store);
    return projects.reduce((n, p) => n + work(p.id).length, 0);
  });
  const index = new InboxSearchIndex(store, { yieldNow: () => Promise.resolve() });
  await measure("searchBuild", () => index.ensureBuilt());
  await measure("searchRecent", () => index.search({ q: "" }).recent?.length ?? 0);
  out.atEnd = procStatus("self");
  out.atEndCollected = memory(true);
  console.log(JSON.stringify(out));
}

/** Write the saved index as the Inbox's child does, at a zstd level: how long, how large, the child's peak memory. */
function saveIndex(dataDir: string, zstd: number): void {
  refuseRealDataDir(dataDir, "memory save-index");
  const saved = InboxStore.saveIndexFromFiles(dataDir, inboxSavedIndex, { zstd });
  console.log(JSON.stringify({ ...saved, zstd, indexMb: Math.round(saved.bytes / 1048576), peak: procStatus("self") }));
}

/**
 * The Inbox's side of a save: the store opened as the server opens it, then its child writes the index while a 5 ms
 * timer measures the longest stall of this loop.
 */
async function saveStall(dataDir: string): Promise<void> {
  refuseRealDataDir(dataDir, "memory save-stall");
  const store = InboxStore.open(dataDir, { threadCache: INBOX_THREAD_CACHE_LIMITS, savedIndex: inboxSavedIndex });
  const entry = join(mkdtempSync(join(tmpdir(), "inbox-index-entry-")), "entry.ts");
  writeFileSync(entry, `import { runInboxIndexCommand } from ${JSON.stringify(join(import.meta.dir, "..", "..", "packages", "server", "inbox-index.ts"))};\nprocess.exit(await runInboxIndexCommand());\n`);
  let maxLagMs = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    maxLagMs = Math.max(maxLagMs, now - last - 5);
    last = now;
  }, 5);
  const t = performance.now();
  const result = await new Promise<Record<string, unknown>>((done) => {
    startInboxIndexSaves(store, dataDir, { afterRebuildMs: 0, invocation: { binary: process.execPath, entry }, log: (event, data) => done({ event, ...data }) });
  });
  clearInterval(timer);
  console.log(JSON.stringify({ restored: store.indexStatus().restored, childMs: Math.round(performance.now() - t), maxLagMs: Math.round(maxLagMs), child: result }));
}

if (mode === "scale") await scale(args[0]!, args[1]!, Number(args[2]), Number(args[3] ?? 0));
else if (mode === "catchup") await catchup(args[0]!);
else if (mode === "live") await live(args[0]!, Number(args[1]));
else if (mode === "store") await store(args[0]!, args.includes("index"));
else if (mode === "save-index") saveIndex(args[0]!, Number(args[1] ?? 1));
else if (mode === "save-stall") await saveStall(args[0]!);
else if (mode === "server-loops") await serverLoops(args[0]!, args.includes("keep"), args.includes("gc"));
else if (mode === "loops") loops(args[0]!);
else if (mode === "walks") await walks(args[0]!, args.includes("keep"), args.includes("gc"), args.find((arg) => arg.startsWith("skip="))?.slice(5).split(",") ?? []);
else {
  console.error("usage: memory.ts scale|catchup|live|store [index]|save-index [zstd]|save-stall|server-loops|loops|walks …");
  process.exit(2);
}

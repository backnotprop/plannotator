/**
 * Compaction on a seeded world (scripts/inbox-perf/seed.ts), with the history the owner's Mac shows added through the
 * store's own writes (about 8.8 lines per question: typed notes, picks, Sends; 2.3 per message: looks and reads; 9.3
 * per steps list; about 190 per swarm), then each project compacted by the real child (`inbox-compact`) and swapped in.
 *
 *   bun scripts/inbox-perf/compact-bench.ts --root /tmp/inbox-perf/seed-huge --out results-compact.json
 *
 * Measures, per record file: lines, records and bytes before and after; the store's open (a fresh process, median of
 * 3, with its peak memory) before and after; each child's time and peak memory; and that a whole-store replay reads the
 * same before and after (`everyReadDigest`, in fresh processes). Works on a copy of `--root`'s data dir.
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InboxError } from "../../packages/shared/inbox/schema";
import { InboxStore } from "../../packages/shared/inbox/store";
import { joinSwarm, markGhostSeen, setSwarmDoing, startSwarm } from "../../packages/shared/inbox/swarm";
import { compactTempPath } from "../../packages/shared/inbox/store-log/jsonl-log";
import { everyReadDigest, storeSessions, threadSessions } from "../../packages/shared/inbox/store-log/reads";
import type { InboxCompactResult } from "../../packages/shared/inbox/store-log/compact";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";

const SELF = resolve(import.meta.path);
const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};
const NOW = new Date("2027-01-01T00:00:00.000Z");
// Linux keeps a process's peak memory across exec, so a child spawned from this big process would report this one's: VmHWM is its own.
const peakMb = () => {
  const hwm = existsSync("/proc/self/status") ? /VmHWM:\s+(\d+) kB/.exec(readFileSync("/proc/self/status", "utf8"))?.[1] : undefined;
  return hwm ? Number(hwm) / 1024 : process.resourceUsage().maxRSS / 1024;
};

// Child modes: one open, one digest, one compaction job (stdin), each printing JSON.
if (process.argv[2] === "--open") {
  const started = performance.now();
  InboxStore.open(process.argv[3]!, { now: () => NOW });
  console.log(JSON.stringify({ ms: performance.now() - started, maxRssMb: peakMb() }));
  process.exit(0);
}
if (process.argv[2] === "--digest") {
  const store = InboxStore.open(process.argv[3]!, { now: () => NOW });
  console.log(JSON.stringify({ digest: everyReadDigest(store, { sessions: storeSessions(store), threadSessions: (id) => threadSessions(store, id), bytes: false }) }));
  process.exit(0);
}
if (process.argv[2] === "inbox-compact") {
  const { runInboxCompactCommand } = await import("../../packages/server/inbox-compact");
  const code = await runInboxCompactCommand();
  process.stderr.write(JSON.stringify({ maxRssMb: peakMb() }));
  process.exit(code);
}

function run(args: string[], input?: string): { out: string; err: string; ms: number } {
  const started = performance.now();
  const child = Bun.spawnSync([process.execPath, SELF, ...args], { stdin: input ? Buffer.from(input) : "ignore", stdout: "pipe", stderr: "pipe" });
  if (child.exitCode !== 0) throw new Error(`${args[0]} failed: ${child.stderr.toString().slice(0, 2000)}`);
  return { out: child.stdout.toString(), err: child.stderr.toString(), ms: performance.now() - started };
}

const KINDS = ["messages", "questions", "steps", "pulls", "swarm", "annotations", "cards"];
function shape(dataDir: string) {
  const out: Record<string, { lines: number; records: number; bytes: number }> = {};
  const projects = join(dataDir, "inbox", "projects");
  for (const kind of KINDS) {
    const ids = new Set<string>();
    let lines = 0;
    let bytes = 0;
    for (const key of readdirSync(projects)) {
      let text: string;
      try {
        text = readFileSync(join(projects, key, `${kind}.jsonl`), "utf8");
      } catch {
        continue;
      }
      bytes += Buffer.byteLength(text);
      for (const raw of text.split("\n")) {
        if (!raw) continue;
        lines++;
        ids.add(/"id":"([^"]+)"/.exec(raw)![1]!);
      }
    }
    out[kind] = { lines, records: ids.size, bytes };
  }
  return out;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
function opens(dataDir: string) {
  const runs = [0, 1, 2].map(() => JSON.parse(run(["--open", dataDir]).out) as { ms: number; maxRssMb: number });
  return { ms: Math.round(median(runs.map((r) => r.ms))), maxRssMb: Math.round(median(runs.map((r) => r.maxRssMb))) };
}

/** The owner's history, through the store's writes: typed notes on questions, looks on threads, steps updated. */
function addHistory(dataDir: string, seed = 7, say: (what: string) => void = () => {}) {
  let s = seed;
  const random = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const store = InboxStore.open(dataDir, { now: () => NOW });
  const threads = store.threadIds("all");
  const agents = new Map<string, { kind: "agent"; host: string; session: string; name: string | null }>();
  for (const message of store.latestAgentMessages().values()) if (message.author.kind === "agent") agents.set(message.author.session!, message.author as never);
  const agentList = [...agents.values()];
  // Questions: about one per five messages, as on the owner's Mac.
  const messages = threads.reduce((n, id) => n + store.threadMessageIds(id).length, 0);
  const wanted = Math.max(0, Math.floor(messages / 5) - store.allQuestionRecords().length);
  for (let i = 0; i < wanted; i++) {
    const thread = threads[Math.floor(random() * threads.length)]!;
    const root = store.message(thread)!;
    const sent = store.sendMessage({ project_id: root.project_id, author: agentList[i % agentList.length]!, body: `Check ${i}\n\n:::question\nShip change ${i}?\n\n- [ ] Yes\n- [ ] No\n- [ ] Later\n:::`, subject: null, reply_to: thread });
    const q = store.questionsOf(sent.message.id)[0]!;
    const note = "looks fine but run the migration on staging first please";
    let revision = q.revision;
    // A pick, the note typed a few keys at a time (each save a line), then a Send.
    for (let end = 3; end <= note.length; end += 6 + Math.floor(random() * 4)) {
      const [saved] = store.savePicks(sent.message.id, [{ key: q.key, revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Yes"], note: note.slice(0, end) } }]);
      if (!saved) break;
      revision = saved.revision;
    }
    if (random() < 0.8) refused(() => store.sendReply(sent.message.id, { questions: [{ key: q.key, revision }], idempotency_key: `bench-${i}` }));
  }
  say("questions");
  // Looks and reads on roots until messages average about 2.3 lines.
  const lines = () => statLines(dataDir, "messages.jsonl");
  const target = Math.floor(2.3 * threads.reduce((n, id) => n + store.threadMessageIds(id).length, 0));
  const open = threads.filter((id) => store.message(id)!.resolved_at === null);
  for (let have = lines(), i = 0; have < target && i < 20 * target; i++) {
    // Read, then unread again: each a root line that moves only the read position.
    refused(() => store.markRead(open[Math.floor(random() * open.length)]!, i % 2 === 0));
    if (i % 500 === 499) have = lines();
  }
  say("reads");
  // Steps: a list per agent thread, updated about nine times.
  for (const thread of threads.slice(0, Math.floor(threads.length / 3))) {
    const agent = agentList[Math.floor(random() * agentList.length)]!;
    for (let n = 0; n < 9; n++) store.setThreadSteps({ thread_id: thread, agent, steps: [{ step: "Read the code", status: n > 2 ? "done" : "doing" }, { step: "Write the change", status: n > 5 ? "done" : "waiting" }, { step: `Check ${n}`, status: "waiting" }] });
  }
  say("steps");
  // Swarms: one per hundred threads, three members, about 190 lines each (doing lines and the person's looks).
  for (const thread of threads.filter((id) => store.message(id)!.resolved_at === null).slice(0, Math.ceil(threads.length / 100))) {
    startSwarm(store, thread);
    const members = agentList.slice(0, 3);
    for (const agent of members) joinSwarm(store, thread, { session: agent.session, host: agent.host, name: agent.name });
    for (let n = 0; n < 186; n++) {
      if (n % 6 === 5) markGhostSeen(store, thread);
      else setSwarmDoing(store, thread, members[n % members.length]!.session, `Working on part ${n} of the change`);
    }
  }
}

/** A write the store refuses (an archived thread, a sent question) is skipped, as a person would move on. */
function refused(write: () => unknown): void {
  try {
    write();
  } catch (error) {
    if (!(error instanceof InboxError)) throw error;
  }
}

function statLines(dataDir: string, name: string): number {
  const projects = join(dataDir, "inbox", "projects");
  let lines = 0;
  for (const key of readdirSync(projects)) {
    try {
      const text = readFileSync(join(projects, key, name), "utf8");
      for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines++;
    } catch {
      // No such file in this project.
    }
  }
  return lines;
}

const root = arg("--root");
if (!root) throw new Error("--root <seed dir> is required");
const work = mkdtempSync(join(tmpdir(), "inbox-compact-bench-"));
const dataDir = join(work, "data");
cpSync(join(root, "data"), dataDir, { recursive: true });
refuseRealDataDir(dataDir, "scripts/inbox-perf/compact-bench.ts");
const historyStarted = performance.now();
const say = (what: string) => process.stderr.write(`${Math.round(performance.now() - historyStarted)} ms ${what}\n`);
addHistory(dataDir, 7, say);
const historyMs = Math.round(performance.now() - historyStarted);
const before = shape(dataDir);
const openBefore = opens(dataDir);
const digestBefore = JSON.parse(run(["--digest", dataDir]).out).digest as string;

const store = InboxStore.open(dataDir, { now: () => NOW });
const compaction = store.logCompaction()!;
const children: { project: string; ms: number; childMs: number; maxRssMb: number; same: boolean | null; files: number }[] = [];
for (const project of store.allProjects()) {
  const snapshot = compaction.snapshot(project);
  if (!snapshot || snapshot.compact.length === 0) continue;
  const job = { snapshot, now: NOW.toISOString(), pid: process.pid, version: "dev" };
  const child = run(["inbox-compact"], JSON.stringify(job));
  const result = JSON.parse(child.out) as InboxCompactResult;
  const swapped = result.compacted.length > 0 && compaction.swap(snapshot, result.compacted);
  for (const file of result.compacted) rmSync(compactTempPath(file.path), { force: true });
  children.push({ project: project.key, ms: Math.round(child.ms), childMs: Math.round(result.ms), maxRssMb: Math.round(JSON.parse(child.err).maxRssMb), same: result.same, files: swapped ? result.compacted.length : 0 });
}
const after = shape(dataDir);
const openAfter = opens(dataDir);
const digestAfter = JSON.parse(run(["--digest", dataDir]).out).digest as string;
const recordBytes = (s: typeof before) => Object.values(s).reduce((n, k) => n + k.bytes, 0);
const result = {
  root,
  historyMs,
  before,
  after,
  recordBytes: { before: recordBytes(before), after: recordBytes(after) },
  open: { before: openBefore, after: openAfter },
  sameReads: digestBefore === digestAfter,
  children,
  childPeakMb: Math.max(...children.map((c) => c.maxRssMb)),
  childTotalMs: children.reduce((n, c) => n + c.ms, 0),
};
console.log(JSON.stringify(result, null, 2));
if (arg("--out")) writeFileSync(arg("--out")!, JSON.stringify(result, null, 2));
rmSync(work, { recursive: true, force: true });

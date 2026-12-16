// Made-up scene: one agent wake (antigravity | qwen) over a store with 900 threads, while replies wait whose retry is due
// and cannot go. Args: kind waitingConversations linkOrRegistryFiles staleServerFiles seconds pidFile
// Prints CPU and sweeps per second for the stuck phase; the caller counts syscalls by attaching strace to the pid it writes.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import * as fsAll from "node:fs";
// Count file checks and process checks made by the wake modules (patched before they load).
const counts: Record<string, number> = {};
let counting = false;
const fsm = (await import("node:fs")).default as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const name of ["statSync", "lstatSync", "fstatSync", "existsSync", "readdirSync", "readFileSync", "openSync"]) {
  const real = fsm[name]!;
  fsm[name] = (...a: unknown[]) => {
    if (counting) counts[name] = (counts[name] ?? 0) + 1;
    return real(...a);
  };
}
const realKill = process.kill.bind(process);
(process as { kill: unknown }).kill = (pid: number, sig?: string | number) => {
  if (counting) counts.kill = (counts.kill ?? 0) + 1;
  return realKill(pid, sig);
};
void fsAll;
const { InboxStore } = await import("../packages/shared/inbox/store");
const { INBOX_ANTIGRAVITY_DATA_DIRS } = await import("../packages/core/inbox-antigravity");
const { createAgentEnvironmentFor } = await import("../packages/server/inbox-agents");
const { createInboxAntigravityWake } = await import("../packages/server/inbox-antigravity-wake");
const { createInboxQwenWake } = await import("../packages/server/inbox-qwen-wake");
const { ensureQwenTrust } = await import("../packages/server/inbox-qwen-trust");

const [kind, c, files, stale, secs, pidFile] = process.argv.slice(2);
const C = Number(c), F = Number(files), H = Number(stale), SECONDS = Number(secs);
const DEAD = 2 ** 22 + 12345;
const root = mkdtempSync(join(tmpdir(), "wake-scene-"));
const home = join(root, "home");
mkdirSync(home, { recursive: true });
const dataDir = join(root, "data");
const store = InboxStore.open(dataDir);
const project = store.ensureProject({ name: "scene", root });
for (let n = 0; n < 900; n++) {
  const m = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_scene_${n % 100}`, name: "Claude Code" }, body: `Made-up thread ${n}`, wakes: n < 450 }).message;
  if (n >= 450 && n % 5 !== 0) store.sendReply(m.id, { words: `Go ahead ${n}.`, idempotency_key: `r${n}` });
}
let sweeps = 0;
const read = store.pendingRepliesFor.bind(store);
store.pendingRepliesFor = (...args: Parameters<InboxStore["pendingRepliesFor"]>) => {
  sweeps++;
  return read(...args);
};
// A stand-in qwen on PATH (never the real one).
mkdirSync(join(home, "bin"), { recursive: true });
writeFileSync(join(home, "bin", "qwen"), "#!/bin/sh\necho 0.26.2\n", { mode: 0o755 });
const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: `${join(home, "bin")}:/usr/bin:/bin` } });
let clock = Date.now();
const commandOf = (item: { id: string; thread_id: string; body: string }) => ({ type: "message" as const, id: item.id, thread_id: item.thread_id, reply_to: null, subject: null, body: item.body, url: "http://127.0.0.1/" });
const conversations = Array.from({ length: C }, () => crypto.randomUUID());
let sweep: () => Promise<void>;

if (kind === "antigravity") {
  const token = "app-token-0123456789abcdef";
  const daemon = (product: "app" | "ide") => join(home, ".gemini", INBOX_ANTIGRAVITY_DATA_DIRS[product], "daemon");
  for (const p of ["app", "ide"] as const) mkdirSync(daemon(p), { recursive: true });
  // Stale hub files an earlier App or IDE launch left (their pid is gone).
  for (let i = 0; i < H; i++) writeFileSync(join(daemon(i % 2 ? "ide" : "app"), `hub_${50000 + i}.json`), JSON.stringify({ pid: DEAD + i, httpPort: 50000 + i, csrfToken: token }));
  // Hand-overs of other conversations from agy processes that still run (this process stands in for them).
  const links = join(store.dir, "antigravity", "links");
  mkdirSync(links, { recursive: true, mode: 0o700 });
  for (let i = 0; i < F; i++) {
    const id = crypto.randomUUID();
    writeFileSync(join(links, `${id}.json`), JSON.stringify({ conversation: id, address: `127.0.0.1:${40000 + i}`, token: `cli-token-${String(i).padStart(16, "0")}`, at: new Date().toISOString(), pid: process.pid }), { mode: 0o600 });
  }
  for (const [i, session] of conversations.entries()) {
    const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "antigravity", session, name: "Antigravity" }, body: `Ship ${i}?`, wakes: true }).message;
    store.sendReply(asked.id, { words: "Yes.", idempotency_key: `ag${i}` });
  }
  // The App runs at first (a live hub) and its server is not reached: each reply is tried again later.
  const live = join(daemon("app"), "hub_57930.json");
  writeFileSync(live, JSON.stringify({ pid: process.pid, httpPort: 57930, csrfToken: token }));
  const wake = createInboxAntigravityWake({ store, environment, commandOf, log: () => {}, appClients: [], waitCheckMs: 60_000, now: () => clock });
  sweep = wake.sweep;
  await wake.sweep();
  // Then the App is closed: its hub file names a pid that is gone.
  writeFileSync(live, JSON.stringify({ pid: DEAD - 1, httpPort: 57930, csrfToken: token }));
} else {
  const qwenHome = join(home, ".qwen");
  const sessions = join(qwenHome, "sessions");
  mkdirSync(sessions, { recursive: true });
  expect((await ensureQwenTrust(dataDir, environment)).kind);
  const ident = () => {
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const stat = readFileSync(`/proc/${process.pid}/stat`, "utf8");
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    const link = Bun.spawnSync(["readlink", "/proc/self/ns/pid"]).stdout.toString().trim();
    return { procStart: `${boot}:${ticks}`, pidNs: Number(/^pid:\[(\d+)\]$/.exec(link)?.[1]) };
  };
  const record = (file: string, session: string, pid: number) =>
    writeFileSync(join(sessions, file), JSON.stringify({ schemaVersion: 1, pid, ...ident(), sessionId: session, cwd: root, name: "made-up", startedAt: Date.now(), qwenVersion: "0.26.2", kind: "tui", ipcPath: join(root, `${session}.sock`), ipcToken: "c0ffee".padEnd(64, "0") }));
  // Other sessions: running ones, and records left by ones that ended.
  for (let i = 0; i < F; i++) record(`other-${i}.json`, crypto.randomUUID(), process.pid);
  for (let i = 0; i < H; i++) record(`stale-${i}.json`, crypto.randomUUID(), DEAD + i);
  for (const [i, session] of conversations.entries()) {
    const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "qwen", session, name: "Qwen" }, body: `Ship ${i}?`, wakes: true }).message;
    store.sendReply(asked.id, { words: "Yes.", idempotency_key: `qw${i}` });
    // Running at first, its socket not there: tried again later.
    record(`w-${i}.json`, session, process.pid);
  }
  const wake = createInboxQwenWake({ store, environment, dataDir, commandOf, now: () => clock, receiptTimeoutMs: 600_000, comebackMs: 600_000, log: () => {} });
  sweep = wake.sweep;
  await wake.sweep();
  // Then those sessions are closed: their records go.
  for (let i = 0; i < C; i++) Bun.spawnSync(["/bin/sh", "-c", `exec mv "${join(sessions, `w-${i}.json`)}" "${join(root, `gone-${i}.json`)}"`]);
}
function expect(v: unknown) {
  return v;
}

clock += 31_000;
const before = sweeps;
await sweep();
await Bun.sleep(300);
writeFileSync(pidFile!, String(process.pid));
counting = true;
const cpu0 = process.cpuUsage();
const s0 = sweeps;
const t0 = performance.now();
await Bun.sleep(SECONDS * 1000);
const cpu1 = process.cpuUsage(cpu0);
counting = false;
const ms = performance.now() - t0;
console.log(`${kind} waiting=${C} files=${F} stale=${H}: cpu ${(((cpu1.user + cpu1.system) / 1000 / ms) * 100).toFixed(1)}% sweeps/s ${(((sweeps - s0) / ms) * 1000).toFixed(1)} (first sweeps ${sweeps - before}) per s: ${Object.entries(counts).map(([k, v]) => `${k}=${Math.round((v / ms) * 1000)}`).join(" ")}`);
process.exit(0);

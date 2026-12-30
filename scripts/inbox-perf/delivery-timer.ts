/**
 * What `timer:delivery` costs a run on an Inbox with several hundred started agents: README.md, "The delivery timer".
 * Makes a world (`--world`, once), then serves a copy of it from `--repo` with one window listening and the live agents
 * polling, quiet or with `--change` (an agent writes once a second). Prints one JSON line of ms a run.
 *
 *   bun scripts/inbox-perf/delivery-timer.ts --world <new folder in tmp> [--repo <checkout>] [--seconds 60] [--change] [--label main] [--prof <dir>]
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inboxId, type InboxLaunchRecord } from "../../packages/core/inbox-types";
import { InboxStore } from "../../packages/shared/inbox/store";
import { E2E_LAUNCH_OFF } from "../../tests/e2e/inbox-scratch";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";
import { markTourDecided } from "../../tests/helpers/tour-decided";

const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

interface Live { session: string; host: string; thread: string; busy: boolean; transcript: string | null }

// The shape of an Inbox used for two months: launches by thread length, by agent and place; 35 threads whose agent
// asked for permissions, all answered. Bodies are made up.
const LENGTHS: [count: number, from: number, to: number][] = [[114, 2, 5], [126, 6, 20], [60, 21, 50], [55, 51, 100], [25, 101, 300], [41, 301, 900], [2, 1700, 2200]];
const OTHER_THREADS = 1_300;
const ASKED = [9, 11, 15, 16, 21, 23, 28, 30, 31, 43, 46, 76, 79, 87, 95, 118, 123, 127, 147, 153, 157, 161, 181, 202, 205, 294, 337, 374, 408, 1_674, 2_167];
const LIVE = 24;

function makeWorld(out: string) {
  const dataDir = join(out, "data");
  refuseRealDataDir(dataDir, "scripts/inbox-perf/delivery-timer.ts");
  mkdirSync(join(out, "repo"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  let clock = Date.now() - 50 * 86_400_000;
  const store = InboxStore.open(dataDir, { now: () => new Date((clock += 1_000)) });
  const folder = realpathSync(join(out, "repo"));
  const project = store.ensureProject({ name: "repo", root: folder });
  const words = "The retry queue drains and the worker takes the next batch; the report has the numbers. ".repeat(40);
  const lengths = LENGTHS.flatMap(([count, from, to]) => Array.from({ length: count }, (_, i) => from + Math.round(((to - from) * i) / Math.max(1, count - 1))));
  const asked = new Set(ASKED.map((n) => lengths.reduce((best, len, i) => (Math.abs(len - n) < Math.abs(lengths[best]! - n) ? i : best), 0)));
  const live: Live[] = [];
  let key = 0;
  for (let i = 0; i < lengths.length; i++) {
    const agent = (i % 8 === 7 ? "codex" : i % 35 === 6 ? "antigravity" : "claude-code") as InboxLaunchRecord["agent"];
    const session = crypto.randomUUID();
    const launch: InboxLaunchRecord = { id: inboxId("lch"), agent, session_ref: null, folder, scratch: false, started_at: new Date(clock).toISOString(), ...(agent === "claude-code" && i % 3 !== 0 ? { rex: { line: "In Rex", session: `s${i % 9}`, block: `b${i}` } } : {}) };
    const root = store.startPersonThread({ project_id: project.id, body: words, to: { host: agent, session: `launch:${launch.id}` }, idempotency_key: `l${i}`, thread_name: `task ${i}`, launch }).message;
    store.settleLaunch(root.id, { to: { host: agent, session }, session_ref: session.slice(0, 8), ...(launch.rex ? { rex: launch.rex } : {}) });
    store.recordDelivery(root.id, { host: agent, session });
    let last = root.id;
    const asks = asked.has(i) ? new Set([Math.floor(lengths[i]! / 3), Math.floor(lengths[i]! / 2)]) : null;
    for (let n = 1; n < lengths[i]!; n++) {
      if (asks?.has(n)) {
        const question = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: agent, session: `perm:${session}`, name: "Claude Code" }, permission: true, body: ":::question\nAllow this command?\n\n- [ ] Allow once\n- [ ] Deny\n:::", reply_to: last, idempotency_key: `k${key++}` }).message;
        const q = store.questionsOf(question.id)[0]!;
        const reply = store.sendReply(question.id, { words: "", idempotency_key: `k${key++}`, questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Allow once"] } }] }).reply;
        store.recordDelivery(reply.id, { host: agent, session: `perm:${session}` });
      } else if (n % 3 === 2 && last !== root.id) {
        store.recordDelivery(store.sendReply(last, { words, idempotency_key: `k${key++}` }).reply.id, { host: agent, session });
      } else last = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: agent, session, name: null }, body: words, reply_to: last, idempotency_key: `k${key++}` }).message.id;
    }
    if (agent === "claude-code" && live.length < LIVE && i % 13 === 0) live.push({ session, host: agent, thread: root.id, busy: live.length % 2 === 0, transcript: join("agents-home", ".claude", "projects", folder.replace(/[^A-Za-z0-9]/g, "-"), `${session}.jsonl`) });
    // Stopped long ago, as most are.
    else if (i % 2 === 0) store.settleLaunch(root.id, { stopped: { at: new Date(clock).toISOString(), by: "coordinator" } } as never);
    if (i % 5 === 0 && !live.some((l) => l.session === session)) store.resolveThread(root.id, true, "person");
  }
  for (let t = 0; t < OTHER_THREADS; t++) {
    let last = "";
    for (let n = 0; n < 4 + (t % 34); n++) last = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `other-${t}`, name: null }, body: words, ...(last ? { reply_to: last } : { subject: `Note ${t}` }), idempotency_key: `k${key++}` }).message.id;
    if (t % 2 === 0) store.resolveThread(last, true, "person");
  }
  // What the person wrote to agents that ended, never taken.
  for (let i = 0; i < 40; i++) store.startPersonThread({ project_id: project.id, body: words, to: { host: "claude-code", session: `other-${i}` }, idempotency_key: `w${i}`, thread_name: `waits ${i}` });
  for (const l of live) {
    const path = join(dataDir, l.transcript!);
    mkdirSync(join(path, ".."), { recursive: true });
    for (let n = 0; n < 200; n++) appendFileSync(path, transcriptLine(n));
  }
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxLaunch: { enabled: true }, inboxScheduledThreads: false }));
  markTourDecided(dataDir);
  writeFileSync(join(out, "world.json"), JSON.stringify({ live, project: project.id }));
}

const transcriptLine = (n: number) => `${JSON.stringify({ type: n % 2 ? "user" : "assistant", uuid: `u${n}`, message: { role: n % 2 ? "user" : "assistant", content: n % 2 ? [{ type: "tool_result", tool_use_id: `t${n - 1}`, content: "ok ".repeat(200) }] : [{ type: "tool_use", id: `t${n}`, name: "Bash", input: { command: "true" } }] } })}\n`;

const world = resolve(flag("--world")!);
if (!existsSync(join(world, "world.json"))) {
  const t0 = performance.now();
  makeWorld(world);
  process.stderr.write(`world made in ${Math.round((performance.now() - t0) / 1000)} s\n`);
}
const { live } = JSON.parse(readFileSync(join(world, "world.json"), "utf8")) as { live: Live[] };
const repo = resolve(flag("--repo") ?? join(import.meta.dir, "..", ".."));
const seconds = Number(flag("--seconds") ?? 60);
const prof = flag("--prof");

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "inbox-perf-delivery-")));
const dataDir = join(scratch, "data");
cpSync(join(world, "data"), dataDir, { recursive: true });
refuseRealDataDir(dataDir, "scripts/inbox-perf/delivery-timer.ts");
for (const dir of ["home", "gh", "xdg", "codex", "agents"]) mkdirSync(join(scratch, dir), { recursive: true });
// Claude Code's own list: the live sessions among a hundred it still knows.
const known = [...live.map((l) => ({ sessionId: l.session, status: l.busy ? "busy" : "idle", state: "working" })), ...Array.from({ length: 100 }, () => ({ sessionId: crypto.randomUUID(), status: null, state: "stopped" }))].map((a, i) => ({ id: a.sessionId.slice(0, 8), pid: a.status ? 90_000 + i : null, kind: "background", cwd: scratch, ...a }));
writeFileSync(join(scratch, "agents.json"), JSON.stringify(known));
writeFileSync(join(scratch, "agents", "claude"), `#!/bin/sh\ncase "$1" in agents) cat '${join(scratch, "agents.json")}';; --version) echo '2.1.320 (Claude Code)';; esac\n`, { mode: 0o755 });
const out = join(scratch, "loop.json");
const proc = Bun.spawn([process.execPath, ...(prof ? ["--cpu-prof", `--cpu-prof-dir=${resolve(prof)}`] : []), join(import.meta.dir, "loop-server.ts"), repo, dataDir, out], {
  cwd: repo,
  stdin: "ignore",
  stdout: Bun.file(join(scratch, "out.log")),
  stderr: Bun.file(join(scratch, "err.log")),
  env: {
    HOME: join(scratch, "home"), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: tmpdir(), PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TEST_LAUNCH_PATH: `${join(scratch, "agents")}:/usr/bin:/bin`,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_PHONES: "0", PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_NOTES: "0", NO_ANON_PING: "1",
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GH_CONFIG_DIR: join(scratch, "gh"), GH_TOKEN: "sandbox-not-a-token", GH_PROMPT_DISABLED: "1", XDG_CONFIG_HOME: join(scratch, "xdg"), CODEX_HOME: join(scratch, "codex"),
  },
});
for (let i = 0; !existsSync(`${out}.ready`); i++) {
  if (proc.exitCode !== null || i > 1200) throw new Error(readFileSync(join(scratch, "err.log"), "utf8").slice(-3000));
  await Bun.sleep(50);
}
await Bun.sleep(100);
const { port, token } = JSON.parse(readFileSync(`${out}.ready`, "utf8")) as { port: number; token: string };
const base = `http://127.0.0.1:${port}`;
const control = new AbortController();
const signal = control.signal;
const errors: string[] = [];
const loop = async (ms: number, run: (n: number) => Promise<unknown> | void) => {
  for (let n = 0; !signal.aborted; n++) {
    try {
      await run(n);
    } catch (error) {
      if (!signal.aborted) errors.push(String(error));
    }
    await Bun.sleep(ms);
  }
};
const auth = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
for (const l of live) void loop(50, () => fetch(`${base}/api/inbox/bridge/poll`, { method: "POST", signal, headers: auth, body: JSON.stringify({ session: l.session, host: l.host, waitMs: 25_000, tags: true, busy: l.busy, ...(l.busy ? {} : { idle_since: Date.now() }) }) }).then((r) => r.text()));
void fetch(`${base}/api/inbox/events?window=perfdelivery01`, { signal, headers: { "Sec-Fetch-Site": "same-origin", Accept: "text/event-stream" } }).then(async (r) => {
  for await (const _ of r.body!) void _;
}).catch(() => {});
// A busy agent's transcript grows as it works, whatever the Inbox hears of it.
void loop(1_000, (n) => {
  for (const l of live) if (l.busy) appendFileSync(join(dataDir, l.transcript!), transcriptLine(n));
});
if (process.argv.includes("--change")) {
  void loop(1_000, async (n) => {
    const l = live[n % live.length]!;
    const response = await fetch(`${base}/mcp`, { method: "POST", signal, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "send_message", arguments: { reply_to: l.thread, body: `Pass ${n}: the retry queue drains.`, agent_session: l.session, agent_host: l.host } } }) });
    const text = await response.text();
    if (!text.includes('"message_id"')) errors.push(text.slice(0, 300));
  });
}
await Bun.sleep(15_000);
type Timers = { name: string; runs: number; ms: number; max_ms: number }[];
const timers = async () => ((await (await fetch(`${base}/api/inbox/health?timers=1`)).json()) as { timers: Timers }).timers.filter((t) => t.name.startsWith("timer:delivery"));
const before = new Map((await timers()).map((t) => [t.name, t]));
await Bun.sleep(seconds * 1000);
const after = await timers();
const runs = after.find((t) => t.name === "timer:delivery")!.runs - before.get("timer:delivery")!.runs;
const perRun = Object.fromEntries(after.map((t) => {
  const was = before.get(t.name);
  return [t.name.replace("timer:delivery", "all").replace("all:", ""), Math.round(((t.ms - (was?.ms ?? 0)) / runs) * 100) / 100];
}));
const longest = after.find((t) => t.name === "timer:delivery")!.max_ms;
control.abort();
proc.kill("SIGTERM");
await Promise.race([proc.exited, Bun.sleep(prof ? 60_000 : 5_000)]);
if (proc.exitCode === null) proc.kill("SIGKILL");
rmSync(scratch, { recursive: true, force: true });
console.log(JSON.stringify({ label: flag("--label") ?? repo, change: process.argv.includes("--change"), seconds, runs, longest, perRun, errors: errors.slice(0, 3) }));
process.exit(0);

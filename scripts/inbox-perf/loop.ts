/**
 * What holds the Inbox server's event loop on a busy Inbox: README.md, "Loop under load". One sandboxed Inbox from
 * `--repo` over a copy of a seeded world, three stand-in linked machines, every seeded session polling, three coordinators,
 * two windows reading the list once a second each (half a second apart; `--together`: at the same moment, as an event makes them), agents writing. Prints one JSON line.
 * `--window`: then, under the same load, a real window (loop-window.ts) on the checkout's built page (apps/inbox/dist).
 * `--updates`: instead, the agents of the load stop and one window (loop-updates.ts) is timed on updates that come alone, in bursts and steadily.
 *
 *   bun scripts/inbox-perf/loop.ts --repo <checkout> --root <seed.ts folder> --far <another, smaller one> [--seconds 60] [--label main] [--together] [--window | --updates] [--prof <dir>]
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inboxListSections } from "../../packages/core/inbox-list";
import { inboxRowArchived } from "../../packages/core/inbox-types";
import { InboxStore } from "../../packages/shared/inbox/store";
import { E2E_LAUNCH_OFF } from "../../tests/e2e/inbox-scratch";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";
import { markTourDecided } from "../../tests/helpers/tour-decided";
import type { PerfManifest } from "./seed";

const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const repo = resolve(flag("--repo") ?? join(import.meta.dir, "..", ".."));
const root = resolve(flag("--root")!);
const farRoot = resolve(flag("--far")!);
const seconds = Number(flag("--seconds") ?? 60);
const prof = flag("--prof");
const MACHINES = 3;
const COORDINATORS = 3;
const MANAGED = 100;

const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as PerfManifest;
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "inbox-perf-loop-")));
const dataDir = join(scratch, "data");
cpSync(manifest.dataDir, dataDir, { recursive: true });
refuseRealDataDir(dataDir, "scripts/inbox-perf/loop.ts");
for (const dir of ["home", "bin", "gh", "xdg", "codex"]) mkdirSync(join(scratch, dir), { recursive: true });
symlinkSync(process.execPath, join(scratch, "bin", "bun"));

// Stand-in linked machines: each answers one list, a different share of the far world's rows, and moves one row now and then.
const farData = join(scratch, "far");
cpSync(join(farRoot, "data"), farData, { recursive: true });
const farRows = InboxStore.open(farData).listRows({ inbox: "all" }).filter((row) => !inboxRowArchived(row));
const streams: ReadableStreamDefaultController[][] = [];
const machineRows = Array.from({ length: MACHINES }, (_, m) => farRows.filter((_, i) => i % MACHINES === m));
const machineId = (m: number) => `ibx_01K0000000000000000000000${m + 1}`;
const doors = machineRows.map((rows, m) => {
  streams.push([]);
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(req) {
      const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
      if (route === "health") return Response.json({ ok: true, inbox_id: machineId(m), machine_links: 1, version: "0.29.49" });
      if (route === "events") return new Response(new ReadableStream({ start: (c) => { streams[m]!.push(c); c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)); } }), { headers: { "Content-Type": "text/event-stream" } });
      if (route === "threads") return Response.json({ cursor: 0, sections: inboxListSections(rows), projects: [], snoozes: true, marks: [], tags: [] });
      return Response.json({ code: "device_route_not_found", error: "No." }, { status: 404 });
    },
  });
});
writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000009" }, links: doors.map((door, m) => ({ id: machineId(m), name: `Mini ${m + 1}`, token: `tok_${m}`, transport: { kind: "tailnet", url: `http://127.0.0.1:${door.port}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" })) }), { mode: 0o600 });

const own = InboxStore.open(manifest.dataDir).listRows({ inbox: "all" }).filter((row) => !inboxRowArchived(row));
const free = own.filter((row) => row.thread_id !== manifest.longThread);
const chats = free.splice(0, COORDINATORS);
const at0 = new Date().toISOString();
writeFileSync(join(dataDir, "inbox", "coordinators.json"), JSON.stringify({ v: 1, coordinators: chats.map((chat, c) => ({ id: `coo_01KBZ0000000000000000000A${"BCD"[c]}`, thread_id: chat.thread_id, created_at: at0, name: `Desk ${c + 1}`, managed: free.slice(c * MANAGED, (c + 1) * MANAGED).map((row) => ({ thread_id: row.thread_id, how: "adopted", from_message_id: null, added_at: at0 })) })) }));
writeFileSync(join(dataDir, "config.json"), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxScheduledThreads: false }));
markTourDecided(dataDir);

const out = join(scratch, "loop.json");
const proc = Bun.spawn([join(scratch, "bin", "bun"), ...(prof ? ["--cpu-prof", `--cpu-prof-dir=${resolve(prof)}`] : []), join(import.meta.dir, "loop-server.ts"), repo, dataDir, out], {
  cwd: repo,
  stdin: "ignore",
  stdout: Bun.file(join(scratch, "out.log")),
  stderr: Bun.file(join(scratch, "err.log")),
  env: {
    HOME: join(scratch, "home"), PATH: `${scratch}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: tmpdir(), PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_INBOX_DEBUG: "1",
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_PHONES: "0", PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_NOTES: "0", NO_ANON_PING: "1",
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GH_CONFIG_DIR: join(scratch, "gh"), GH_TOKEN: "sandbox-not-a-token", GH_PROMPT_DISABLED: "1", XDG_CONFIG_HOME: join(scratch, "xdg"), CODEX_HOME: join(scratch, "codex"),
  },
});
const fail = (why: string): never => {
  proc.kill("SIGKILL");
  throw new Error(`${why}\n${readFileSync(join(scratch, "err.log"), "utf8").slice(-3000)}`);
};
for (let i = 0; !existsSync(`${out}.ready`); i++) {
  if (proc.exitCode !== null || i > 1200) fail("the Inbox did not start");
  await Bun.sleep(50);
}
await Bun.sleep(100);
const { port, token } = JSON.parse(readFileSync(`${out}.ready`, "utf8")) as { port: number; token: string };
const base = `http://127.0.0.1:${port}`;
const control = new AbortController();
const signal = control.signal;
const every = async (ms: number, offset: number, run: (n: number) => Promise<void> | void) => {
  await Bun.sleep(offset);
  let next = performance.now();
  for (let n = 0; !signal.aborted; n++) {
    try {
      await run(n);
    } catch (error) {
      if (!signal.aborted) errors.push(String(error));
    }
    next = Math.max(next + ms, performance.now());
    await Bun.sleep(next - performance.now());
  }
};
const errors: string[] = [];

const sessions = manifest.sessions.filter((s) => s.host !== "codex");
const startedAt = Date.now() - 3_600_000;
sessions.forEach((s, i) => void every(0, i * 10, async (n) => {
  // One in eight goes in and out of a turn, as agents at work do.
  const busy = !still && i % 8 === 0 && n % 2 === 1;
  const answer = (await (await fetch(`${base}/api/inbox/bridge/poll`, { method: "POST", signal, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ session: s.session, host: s.host, waitMs: i % 8 === 0 ? 6_000 : 25_000, tags: true, project_path: s.folder, session_folder: s.folder, started_at: startedAt, busy, ...(busy ? {} : { idle_since: Date.now() }) }) })).json()) as { commands?: { id?: string }[] };
  for (const command of answer.commands ?? []) if (command.id) await fetch(`${base}/api/inbox/bridge/event`, { method: "POST", signal, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ session: s.session, host: s.host, type: "delivered", id: command.id }) });
}));

const windowHeaders = { "Sec-Fetch-Site": "same-origin" };
let recording = false;
/** `--updates`: the load's own agents and machines stop writing; the polls and the two reading windows go on. */
let still = false;
const lists: number[] = [];
const clicks: number[] = [];
let listed = 0;
const reads = [0, 1].map((w) => {
  void fetch(`${base}/api/inbox/events?window=perfloopwindow0${w}`, { signal, headers: { ...windowHeaders, Accept: "text/event-stream" } }).then(async (r) => {
    for await (const _ of r.body!) void _;
  }).catch(() => {});
  let since = "";
  // Out of step with the server's own one-second timers under --window: in step, a read is always behind them or never, by chance.
  return every(process.argv.includes("--window") ? 870 : 1_000, process.argv.includes("--together") ? 0 : w * 500, async () => {
    const t0 = performance.now();
    const model = (await (await fetch(`${base}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&grid=1&same=1&apart=1&since=${encodeURIComponent(since)}`, { signal, headers: windowHeaders })).json()) as { list_version: string; sections?: { threads: unknown[] }[] };
    if (recording) lists.push(performance.now() - t0);
    since = model.list_version;
    if (model.sections) listed = model.sections.reduce((n, section) => n + section.threads.length, 0);
  });
});
// What else a person clicks: a route that does no work of its own, so its time is the wait behind the loop.
void every(100, 0, async () => {
  const t0 = performance.now();
  await (await fetch(`${base}/api/inbox/health`, { signal })).text();
  if (recording) clicks.push(performance.now() - t0);
});

let sent = 0;
void every(1_500, 0, async (n) => {
  if (still) return;
  const row = own[(n * 37) % own.length]!;
  const s = sessions[n % sessions.length]!;
  const response = await fetch(`${base}/mcp`, { method: "POST", signal, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "send_message", arguments: { reply_to: row.thread_id, body: `Pass ${n}: the retry queue drains.`, agent_session: s.session, agent_host: s.host } } }) });
  const text = await response.text();
  if (!response.ok || !text.includes('"message_id"') || text.includes('"isError":true')) errors.push(text.slice(0, 300));
  else sent += 1;
});
void every(4_000, 1_000, (n) => {
  if (still) return;
  const m = n % MACHINES;
  const rows = machineRows[m]!;
  rows[n % rows.length] = { ...rows[n % rows.length]!, last_at: new Date().toISOString() };
  for (const c of streams[m]!) {
    try {
      c.enqueue(new TextEncoder().encode(`event: pins\ndata: {}\n\n`));
    } catch {
      // That stream closed.
    }
  }
});

await Bun.sleep(12_000);
proc.kill("SIGUSR2");
const logAt = existsSync(join(dataDir, "inbox", "debug.log")) ? readFileSync(join(dataDir, "inbox", "debug.log"), "utf8").length : 0;
const timersBefore = (await (await fetch(`${base}/api/inbox/health?timers=1`)).json()).timers as { name: string; runs: number; ms: number; max_ms: number }[];
recording = true;
await Bun.sleep(seconds * 1000);
recording = false;
proc.kill("SIGUSR1");
for (let i = 0; !existsSync(out) && i < 200; i++) await Bun.sleep(50);
await Bun.sleep(100);
const loop = JSON.parse(readFileSync(out, "utf8")) as { wall: number; blocked: number; stalls100: number; longest: number; cpu: number; rss: number };
const timersAfter = (await (await fetch(`${base}/api/inbox/health?timers=1`)).json()).timers as typeof timersBefore;
let windowed: Record<string, number> = {};
if (process.argv.includes("--window")) {
  const child = Bun.spawn([Bun.which("node")!, "--no-warnings", join(import.meta.dir, "loop-window.ts")], {
    stdin: new TextEncoder().encode(JSON.stringify({ origin: base, long: manifest.longThread, session: sessions[0]!.session, host: sessions[0]!.host, project: sessions[0]!.folder })),
    stderr: "inherit",
  });
  const said = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) fail("the window run failed");
  windowed = JSON.parse(said) as typeof windowed;
}
if (process.argv.includes("--updates")) {
  still = true;
  // A turn's end reaches the windows up to one poll later.
  await Bun.sleep(8_000);
  const child = Bun.spawn([Bun.which("node")!, "--no-warnings", join(import.meta.dir, "loop-updates.ts")], {
    stdin: new TextEncoder().encode(JSON.stringify({ origin: base, threads: own.slice(0, 200).map((row) => row.thread_id), sessions: sessions.slice(0, 20).map(({ session, host }) => ({ session, host })) })),
    stderr: "inherit",
  });
  const said = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) fail("the updates run failed");
  windowed = JSON.parse(said) as typeof windowed;
}
control.abort();
await Promise.allSettled(reads);
proc.kill("SIGTERM");
await Promise.race([proc.exited, Bun.sleep(prof ? 30_000 : 5_000)]);
if (proc.exitCode === null) proc.kill("SIGKILL");
for (const door of doors) door.stop(true);

const at = (list: number[], q: number) => {
  const sorted = [...list].sort((a, b) => a - b);
  return Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0) * 10) / 10;
};
const stalls: Record<string, { n: number; ms: number; max: number }> = {};
for (const line of readFileSync(join(dataDir, "inbox", "debug.log"), "utf8").slice(logAt).split("\n")) {
  if (!line.includes("loop_stall")) continue;
  const { ms, in: section } = JSON.parse(line) as { ms: number; in: string | null };
  const one = (stalls[section ?? "?"] ??= { n: 0, ms: 0, max: 0 });
  one.n += 1;
  one.ms += ms;
  one.max = Math.max(one.max, ms);
}
const timers = timersAfter.flatMap((t) => {
  const was = timersBefore.find((b) => b.name === t.name);
  const runs = t.runs - (was?.runs ?? 0);
  return runs > 0 ? [{ name: t.name, runs, ms: t.ms - (was?.ms ?? 0), max_ms: t.max_ms }] : [];
}).sort((a, b) => b.ms - a.ms).slice(0, 12);
console.log(JSON.stringify({ label: flag("--label") ?? "main", listed, seconds, sent, errors: errors.length, error: errors[0], reads: lists.length, listP50: at(lists, 0.5), listP95: at(lists, 0.95), listMax: at(lists, 1), clickP50: at(clicks, 0.5), clickP95: at(clicks, 0.95), clickMax: at(clicks, 1), blockedPct: Math.round((loop.blocked / loop.wall) * 1000) / 10, stalls100: loop.stalls100, longest: Math.round(loop.longest), cpuPct: Math.round((loop.cpu / loop.wall) * 1000) / 10, rssMb: Math.round(loop.rss / 1048576), ...windowed, stalls, timers }));
rmSync(scratch, { recursive: true, force: true });
process.exit(0);

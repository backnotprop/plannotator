/**
 * The Inbox's first minutes after a restart: README.md, "After a restart". One sandboxed Inbox from `--repo` over a copy
 * of a seeded world, its saved index as `--index` says (`older`: another version's, as after an update; `own`: this
 * build's; `none`), `--after` messages written since that index. Everything reconnects at once: 40 polling sessions, two
 * windows, three linked machines, an open thread. Writes come for 20 s of every 75, so compaction finds its quiet moment.
 * Prints one JSON line: the time blocked and the longest block of each minute from the process's start, and when the list first answered.
 *
 *   bun scripts/inbox-perf/start.ts --repo <checkout> --root <seed.ts folder> --far <another, smaller one> [--index older] [--after 200] [--minutes 15] [--label main] [--prof <dir>]
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inboxListSections } from "../../packages/core/inbox-list";
import { inboxRowArchived } from "../../packages/core/inbox-types";
import { InboxStore } from "../../packages/shared/inbox/store";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";
import type { PerfManifest } from "./seed";

const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const repo = resolve(flag("--repo") ?? join(import.meta.dir, "..", ".."));
const root = resolve(flag("--root")!);
const farRoot = resolve(flag("--far")!);
const minutes = Number(flag("--minutes") ?? 15);
const indexed = flag("--index") ?? "older";
const after = Number(flag("--after") ?? 200);
const prof = flag("--prof");
const MACHINES = 3;
const MANAGED = 100;

const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as PerfManifest;
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "inbox-perf-start-")));
const dataDir = join(scratch, "data");
cpSync(manifest.dataDir, dataDir, { recursive: true });
refuseRealDataDir(dataDir, "scripts/inbox-perf/start.ts");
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
const replyTo = own.map((row) => row.thread_id).slice(0, 400);
const chat = manifest.longThread;
writeFileSync(join(dataDir, "inbox", "coordinators.json"), JSON.stringify({ v: 1, coordinators: [{ id: "coo_01KBZ0000000000000000000AB", thread_id: chat, created_at: new Date().toISOString(), name: "Desk", managed: own.filter((row) => row.thread_id !== chat).slice(0, MANAGED).map((row) => ({ thread_id: row.thread_id, how: "adopted", from_message_id: null, added_at: new Date().toISOString() })) }] }));
writeFileSync(join(dataDir, "config.json"), JSON.stringify({ ...Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`key${i}`, { on: true, list: ["a", "b", "c"] }])), experimental: { swarm: true }, inboxLaunch: { enabled: false }, inboxScheduledThreads: false }));

if (indexed !== "none") {
  const script = `const { InboxStore } = await import(${JSON.stringify(join(repo, "packages/shared/inbox/store"))}); const { inboxSavedIndex } = await import(${JSON.stringify(join(repo, "packages/shared/inbox/store-log/saved-index-bun"))}); const saved = InboxStore.saveIndexFromFiles(${JSON.stringify(dataDir)}, ${indexed === "own" ? "inboxSavedIndex" : `{ ...inboxSavedIndex, shape: () => "v1:older" }`}); if (!saved.written) throw new Error(saved.error);`;
  const made = Bun.spawnSync([process.execPath, "-e", script], { cwd: repo });
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());
}
if (after > 0) {
  const world = InboxStore.open(dataDir);
  for (let i = 0; i < after; i++) world.sendMessage({ project_id: own[(i * 31) % own.length]!.project_id, reply_to: own[(i * 31) % own.length]!.thread_id, body: `Step ${i} is in.`, author: { kind: "agent", host: manifest.sessions[i % 40]!.host, session: manifest.sessions[i % 40]!.session, name: null }, wakes: false } as never);
}

const out = join(scratch, "loop.json");
const proc = Bun.spawn([join(scratch, "bin", "bun"), ...(prof ? ["--cpu-prof", `--cpu-prof-dir=${resolve(prof)}`] : []), join(import.meta.dir, "start-server.ts"), dataDir, out], {
  cwd: repo,
  stdin: "ignore",
  stdout: Bun.file(join(scratch, "out.log")),
  stderr: Bun.file(join(scratch, "err.log")),
  env: {
    PERF_START_REPO: repo,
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
const { port, token, born, imported, ready } = JSON.parse(readFileSync(`${out}.ready`, "utf8")) as { port: number; token: string; born: number; imported: number; ready: number };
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

const sessions = manifest.sessions.filter((s) => s.host !== "codex" && s.live).slice(0, 40);
const startedAt = Date.now() - 3_600_000;
sessions.forEach((s, i) => void every(0, i * 10, async (n) => {
  // One in eight goes in and out of a turn, as agents at work do.
  const busy = i % 8 === 0 && n % 2 === 1;
  const answer = (await (await fetch(`${base}/api/inbox/bridge/poll`, { method: "POST", signal, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ session: s.session, host: s.host, waitMs: i % 8 === 0 ? 6_000 : 25_000, tags: true, project_path: s.folder, session_folder: s.folder, started_at: startedAt, busy, ...(busy ? {} : { idle_since: Date.now() }) }) })).json()) as { commands?: { id?: string }[] };
  for (const command of answer.commands ?? []) if (command.id) await fetch(`${base}/api/inbox/bridge/event`, { method: "POST", signal, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ session: s.session, host: s.host, type: "delivered", id: command.id }) });
}));

const windowHeaders = { "Sec-Fetch-Site": "same-origin" };
let listAt = 0;
const clickAt: [number, number][] = [];
let listed = 0;
const reads = [0, 1].map((w) => {
  void fetch(`${base}/api/inbox/events?window=perfstartwindow0${w}`, { signal, headers: { ...windowHeaders, Accept: "text/event-stream" } }).then(async (r) => {
    for await (const _ of r.body!) void _;
  }).catch(() => {});
  let since = "";
  return every(2_000, w * 1_000, async () => {
    const model = (await (await fetch(`${base}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&grid=1&same=1&apart=1&since=${encodeURIComponent(since)}`, { signal, headers: windowHeaders })).json()) as { list_version: string; sections?: { threads: unknown[] }[] };
    listAt ||= Date.now() - born;
    since = model.list_version;
    if (model.sections) listed = model.sections.reduce((n, section) => n + section.threads.length, 0);
  });
});
// What else a person clicks: a route that does no work of its own, so its time is the wait behind the loop.
void every(1_000, 0, async () => {
  const t0 = performance.now();
  await (await fetch(`${base}/api/inbox/health`, { signal })).text();
  clickAt.push([Date.now() - born, performance.now() - t0]);
});

let sent = 0;
let replied = 0;
const read = async (path: string) => void (await (await fetch(`${base}/api/inbox/${path}`, { signal, headers: windowHeaders })).arrayBuffer());
void every(5_000, 200, async () => void (await Promise.all(["", "/attachments", "/sessions", "/taggable"].map((part) => read(`threads/${chat}${part}`)))));
["settings?store=0", "drafts", "agent-faces", "decisions"].forEach((path, i) => void every(6_000, 700 + i * 1_370, () => read(path)));
const serverSession = ((await (await fetch(`${base}/api/inbox/health`)).json()) as { serverSession: string }).serverSession;
const writing = () => (Date.now() - born) % 75_000 < 20_000;
void every(3_000, 400, async (n) => {
  if (!writing()) return;
  const r = await fetch(`${base}/api/inbox/messages/${replyTo[(n * 7) % replyTo.length]}/reply`, { method: "POST", signal, headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ words: `Go on with pass ${n}.`, idempotency_key: `mix-${Date.now()}-${n}`, serverSession }) });
  const text = await r.text();
  if (r.ok) replied += 1;
  else errors.push(text.slice(0, 200));
});
void every(1_500, 0, async (n) => {
  if (!writing()) return;
  const row = own[(n * 37) % own.length]!;
  const s = sessions[n % sessions.length]!;
  const response = await fetch(`${base}/mcp`, { method: "POST", signal, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "send_message", arguments: { reply_to: row.thread_id, body: `Pass ${n}: the retry queue drains.`, agent_session: s.session, agent_host: s.host } } }) });
  const text = await response.text();
  if (!response.ok || !text.includes('"message_id"') || text.includes('"isError":true')) errors.push(text.slice(0, 300));
  else sent += 1;
});
void every(4_000, 1_000, (n) => {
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

await Bun.sleep(born + minutes * 60_000 - Date.now());
const timers = (await (await fetch(`${base}/api/inbox/health?timers=1`)).json()).timers as { name: string; runs: number; ms: number; max_ms: number }[];
control.abort();
await Promise.allSettled(reads);
proc.kill("SIGTERM");
await Promise.race([proc.exited, Bun.sleep(120_000)]);
if (proc.exitCode === null) proc.kill("SIGKILL");
for (const door of doors) door.stop(true);

const { gaps, cpu } = JSON.parse(readFileSync(out, "utf8")) as { gaps: [number, number][]; cpu: number[] };
const events = readFileSync(join(dataDir, "inbox", "debug.log"), "utf8").split("\n").filter((line) => /"ev":"(store_load|loop_stall|index_saved|index_save_failed|compact\w*)"/.test(line)).map((line) => JSON.parse(line) as Record<string, any>);
const span = (from: number, to: number) => {
  const mine = gaps.filter(([at]) => at >= from * 60_000 && at < to * 60_000);
  const waits = clickAt.filter(([at]) => at >= from * 60_000 && at < to * 60_000).map(([, ms]) => ms).sort((a, b) => a - b);
  return { blockedS: Math.round(mine.reduce((sum, [, ms]) => sum + ms, 0) / 100) / 10, longest: Math.max(0, ...mine.map(([, ms]) => ms)), clickP95: Math.round(waits[Math.floor(waits.length * 0.95)] ?? 0) };
};
const stalls = (from: number, to: number) => {
  const by: Record<string, number> = {};
  for (const e of events) if (e.ev === "loop_stall" && e.t - born >= from * 60_000 && e.t - born < to * 60_000) by[e.in ?? `none:${e.last}`] = (by[e.in ?? `none:${e.last}`] ?? 0) + e.ms;
  return Object.fromEntries(Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 6));
};
console.log(JSON.stringify({ label: flag("--label") ?? "main", index: indexed, imported: Math.round(imported), ready: Math.round(ready), listAt, listed, first3: span(0, 3), first15: span(0, Math.min(15, minutes)), minutes: Array.from({ length: minutes }, (_, i) => span(i, i + 1)), cpu, sent, replied, errors: errors.length, error: errors[0], stalls3: stalls(0, 3), stallsRest: stalls(3, minutes), load: events.filter((e) => e.ev === "store_load").map(({ ms, from_index }) => ({ ms, from_index })), background: events.filter((e) => /index|compact/.test(e.ev)).map((e) => [Math.round((e.t - born) / 1000), e.ev, e.readMs ?? e.ms ?? null, e.saveMs ?? null, e.error ?? null]), timers: timers.sort((a, b) => b.ms - a.ms).slice(0, 10).map((t) => [t.name, t.runs, Math.round(t.ms), Math.round(t.max_ms)]) }));
rmSync(scratch, { recursive: true, force: true });

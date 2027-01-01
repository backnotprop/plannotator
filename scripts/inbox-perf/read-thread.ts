/**
 * Every form of the agents' `read_thread` call, timed over HTTP against a sandboxed Inbox (loop-server.ts) from `--repo`
 * over a copy of a seeded world (`--preset lopsided` has the long threads and the swarms). Each form gets an Inbox and a
 * copy of its own, so its first call is a first read. Prints one line per form: each call's milliseconds, the answer's
 * size and a hash of the answers, to compare two checkouts over one seed.
 *
 *   bun scripts/inbox-perf/read-thread.ts --repo <checkout> --root <seed.ts folder> [--only <form>] [--prof <dir>]
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
const prof = flag("--prof");
const CALLS = 4;
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as PerfManifest;

// The seed's long threads are spread over its 60 days; people write in theirs. A last message in each of the first project's
// 100 longest open threads puts those first in its list. Made once per seed, so two checkouts read the same ids.
const world = join(root, "recent");
if (!existsSync(world)) {
  cpSync(manifest.dataDir, world, { recursive: true });
  refuseRealDataDir(world, "scripts/inbox-perf/read-thread.ts");
  const seeded = InboxStore.open(world);
  const longest = seeded.listRows({ inbox: "all", projectId: manifest.projects[0]!.id }).filter((row) => row.resolved_at === null).sort((a, b) => b.message_count - a.message_count).slice(0, 100);
  for (const row of longest) seeded.sendMessage({ project_id: row.project.id, author: { kind: "agent", host: "claude-code", session: "ses_recent", name: null }, body: "The queue is in.", reply_to: row.thread_id });
  console.log(JSON.stringify({ hundred_longest: longest.reduce((n, row) => n + row.message_count, 0) }));
}
const look = realpathSync(mkdtempSync(join(tmpdir(), "inbox-perf-read-look-")));
cpSync(world, look, { recursive: true });
refuseRealDataDir(look, "scripts/inbox-perf/read-thread.ts");
const store = InboxStore.open(look);
const rows = store.listRows({ inbox: "all" }).sort((a, b) => b.message_count - a.message_count);
const long = manifest.longThread;
const second = rows.find((row) => row.thread_id !== long && row.resolved_at === null)!.thread_id;
const short = rows.find((row) => row.message_count === 6)!.thread_id;
const project = manifest.projects[0]!.root;
const swarm = rows.map((row) => store.swarmOf(row.thread_id)).find((one) => one?.ghost_id)!;
const ghost = swarm.ghost_id!;
const middle = store.thread(long)!.messages.at(-30)!.id;
const writer = store.thread(long)!.messages.find((m) => m.author.kind === "agent")!.author as { session: string };
const counts = new Map<string, number>();
for (const row of store.listRows({ inbox: "all", projectId: manifest.projects[0]!.id })) for (const session of new Set(store.thread(row.thread_id)!.messages.flatMap((m) => (m.author.kind === "agent" && m.author.session ? [m.author.session] : [])))) counts.set(session, (counts.get(session) ?? 0) + 1);
const busy = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
const cursor = store.cursor();
const stranger = "5b0c6f1e-6f0b-4c7e-9a55-0d6f0f6b7a11";
console.log(JSON.stringify({ threads: rows.length, open_in_project: store.listRows({ inbox: "all", projectId: manifest.projects[0]!.id }).filter((r) => r.resolved_at === null).length, cursor, long: store.thread(long)!.messages.length, second: store.thread(second)!.messages.length, ghost: store.thread(ghost)?.messages.length, busy_threads: counts.get(busy) }));

const FORMS: Record<string, Record<string, unknown>> = {
  "short thread": { thread_id: short, agent_session: stranger },
  "list, me": { project_path: project, agent_session: busy },
  "list, me, stranger": { project_path: project, agent_session: stranger },
  "list, anyone": { project_path: project, asked_by: "anyone", agent_session: stranger },
  "list, anyone, no session": { project_path: project },
  "list, anyone, limit 100": { project_path: project, asked_by: "anyone", limit: 100, agent_session: stranger },
  "list, anyone, archived too, limit 100": { project_path: project, asked_by: "anyone", include_resolved: true, limit: 100, agent_session: stranger },
  "list, anyone, archived too, no session, limit 100": { project_path: project, asked_by: "anyone", include_resolved: true, limit: 100 },
  "after, no thread (refused)": { project_path: project, after: cursor - 50, agent_session: stranger },
  "long thread, its writer": { thread_id: long, agent_session: writer.session },
  "long thread, stranger": { thread_id: long, agent_session: stranger },
  "long thread, no session": { thread_id: long },
  "long thread, limit 100": { thread_id: long, limit: 100, agent_session: stranger },
  "long thread, after a message": { thread_id: long, after: middle, agent_session: stranger },
  "long thread, after a cursor": { thread_id: long, after: cursor - 50, agent_session: stranger },
  "long thread, after 0": { thread_id: long, after: 0, limit: 100, agent_session: stranger },
  "long thread, message_id": { message_id: middle, agent_session: stranger },
  "long thread, full, its writer": { thread_id: long, format: "full", agent_session: writer.session },
  "long thread, full, stranger": { thread_id: long, format: "full", agent_session: stranger },
  "long thread, full, no session": { thread_id: long, format: "full" },
  "second longest, full": { thread_id: second, format: "full", agent_session: stranger },
  "priority list": { priority_list: true, agent_session: stranger },
  "ghost thread, member": { thread_id: ghost, agent_session: swarm.members[0]!.session },
  "ghost thread, stranger": { thread_id: ghost, agent_session: stranger },
  "ghost thread, full": { thread_id: ghost, format: "full", agent_session: stranger },
  "swarm's own thread": { thread_id: rows.find((row) => store.swarmOf(row.thread_id)?.ghost_id === ghost)!.thread_id, agent_session: stranger },
};

for (const [name, args] of Object.entries(FORMS)) {
  if (flag("--only") && flag("--only") !== name) continue;
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "inbox-perf-read-")));
  const dataDir = join(scratch, "data");
  cpSync(world, dataDir, { recursive: true });
  refuseRealDataDir(dataDir, "scripts/inbox-perf/read-thread.ts");
  for (const dir of ["home", "bin", "gh"]) mkdirSync(join(scratch, dir));
  symlinkSync(process.execPath, join(scratch, "bin", "bun"));
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxScheduledThreads: false, experimental: { swarm: true } }));
  markTourDecided(dataDir);
  const out = join(scratch, "loop.json");
  const proc = Bun.spawn([join(scratch, "bin", "bun"), ...(prof ? ["--cpu-prof", `--cpu-prof-dir=${resolve(prof)}`, `--cpu-prof-name=${name.replace(/\W+/g, "-")}.cpuprofile`] : []), join(import.meta.dir, "loop-server.ts"), repo, dataDir, out], {
    cwd: repo,
    stdin: "ignore",
    stdout: "ignore",
    stderr: Bun.file(join(scratch, "err.log")),
    env: {
      HOME: join(scratch, "home"), PATH: `${scratch}/bin:/usr/bin:/bin`, TMPDIR: tmpdir(), PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_INBOX_DEBUG: "1", PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_PHONES: "0", PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_NOTES: "0", NO_ANON_PING: "1", PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GH_CONFIG_DIR: join(scratch, "gh"), GH_TOKEN: "sandbox-not-a-token",
    },
  });
  for (let i = 0; !existsSync(`${out}.ready`); i++) {
    if (proc.exitCode !== null || i > 1200) throw new Error(readFileSync(join(scratch, "err.log"), "utf8").slice(-3000));
    await Bun.sleep(50);
  }
  await Bun.sleep(3_000);
  const { port } = JSON.parse(readFileSync(`${out}.ready`, "utf8")) as { port: number };
  const call = async (params: Record<string, unknown>) => {
    const from = performance.now();
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_thread", arguments: params } }) });
    const text = await response.text();
    return { ms: Math.round(performance.now() - from), text: text.replaceAll(`:${port}`, ":PORT") };
  };
  await call({ message_id: rows.at(-1)!.thread_id });
  const said: { ms: number; text: string }[] = [];
  for (let i = 0; i < CALLS; i++) {
    said.push(await call(args));
    await Bun.sleep(300);
  }
  const hash = createHash("sha256").update(said.map((one) => one.text).join("\n")).digest("hex").slice(0, 16);
  console.log(JSON.stringify({ form: name, ms: said.map((one) => one.ms), kb: Math.round(said[0]!.text.length / 1024), error: said[0]!.text.includes('"isError":true') || undefined, hash }));
  proc.kill("SIGTERM");
  await Promise.race([proc.exited, Bun.sleep(30_000)]);
  if (proc.exitCode === null) proc.kill("SIGKILL");
  rmSync(scratch, { recursive: true, force: true });
}
rmSync(look, { recursive: true, force: true });
process.exit(0);

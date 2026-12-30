/**
 * What one read of the thread list costs the server after each kind of change: README.md, "The list after one change".
 * Serves a copy of a seeded world from `--repo`, with three coordinators of 100 threads each whose record is as large
 * as months of use make it (`--record`, KB), makes one change at a time and reads the list as a window does.
 * Prints one JSON line: the median ms of the `rows` phase by kind of change, and the mean ms of one look of the
 * coordinators' watch.
 *
 *   bun scripts/inbox-perf/list-rows.ts --root <seed.ts folder> [--repo <checkout>] [--runs 12] [--record 500] [--label main]
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { InboxStore } from "../../packages/shared/inbox/store";
import { E2E_LAUNCH_OFF } from "../../tests/e2e/inbox-scratch";
import { random, storeChanges } from "../../tests/helpers/inbox-random-changes";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";
import { markTourDecided } from "../../tests/helpers/tour-decided";
import type { PerfManifest } from "./seed";

const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const repo = resolve(flag("--repo") ?? join(import.meta.dir, "..", ".."));
const runs = Number(flag("--runs") ?? 12);
const recordKb = Number(flag("--record") ?? 500);
const manifest = JSON.parse(readFileSync(join(resolve(flag("--root")!), "manifest.json"), "utf8")) as PerfManifest;
const scratch = process.env.LIST_ROWS_SCRATCH ?? realpathSync(mkdtempSync(join(tmpdir(), "inbox-perf-rows-")));
const dataDir = join(scratch, "data");
// The Inbox refuses a HOME changed after its process started: this script starts itself again in the sandbox.
if (!process.env.LIST_ROWS_SCRATCH) {
  cpSync(manifest.dataDir, dataDir, { recursive: true });
  refuseRealDataDir(dataDir, "scripts/inbox-perf/list-rows.ts");
  for (const dir of ["home", "gh", "xdg", "codex", "work"]) mkdirSync(join(scratch, dir), { recursive: true });
  const env = {
    HOME: join(scratch, "home"), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_INBOX_DEBUG: "1",
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_PHONES: "0", PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_NOTES: "0", NO_ANON_PING: "1",
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GH_CONFIG_DIR: join(scratch, "gh"), GH_TOKEN: "sandbox-not-a-token", GH_PROMPT_DISABLED: "1", XDG_CONFIG_HOME: join(scratch, "xdg"), CODEX_HOME: join(scratch, "codex"),
    TMPDIR: tmpdir(), LIST_ROWS_SCRATCH: scratch,
  };
  const child = Bun.spawn([process.execPath, ...process.execArgv, ...process.argv.slice(1)], { env, stdio: ["ignore", "inherit", "inherit"] });
  const code = await child.exited;
  rmSync(scratch, { recursive: true, force: true });
  process.exit(code);
}

process.env.PLANNOTATOR_DATA_DIR = dataDir;
const { InboxStore: Store } = (await import(join(repo, "packages/shared/inbox/store.ts"))) as { InboxStore: typeof InboxStore };
const open = Store.open(dataDir).listRows({ inbox: "all" }).filter((row) => row.resolved_at === null && row.thread_id !== manifest.longThread);
const at = new Date().toISOString();
const COORDINATORS = 3;
const MANAGED = 100;
const chats = open.splice(0, COORDINATORS);
// A record keeps every thread it ever held, with what was last told of it.
const told = { state: "working", at, key: "k".repeat(40), seen: "The retry queue drains and the worker takes the next batch. ".repeat(7), reported: "r".repeat(60) };
const RELEASED = Math.round((recordKb * 1024) / COORDINATORS / 800);
writeFileSync(join(dataDir, "inbox", "coordinators.json"), JSON.stringify({ v: 1, coordinators: chats.map((chat, c) => ({
  id: `coo_01KBZ0000000000000000A00${"BCD"[c]}`, thread_id: chat.thread_id, created_at: at, name: `Desk ${c + 1}`,
  managed: [
    ...Array.from({ length: RELEASED }, (_, i) => ({ thread_id: open[(COORDINATORS * MANAGED + i) % open.length]!.thread_id, how: "started", from_message_id: null, added_at: at, released_at: at, told })),
    ...open.slice(c * MANAGED, (c + 1) * MANAGED).map((row) => ({ thread_id: row.thread_id, how: "adopted", from_message_id: null, added_at: at, told })),
  ],
  asks: Array.from({ length: 40 }, (_, i) => ({ key: `goal-${i}`, name: `Goal ${i}`, state: "open", message_id: chat.thread_id, threads: [open[(c * MANAGED + i) % open.length]!.thread_id] })),
})) }));
writeFileSync(join(dataDir, "config.json"), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxScheduledThreads: false }));
markTourDecided(dataDir);

const { startInboxServer } = (await import(join(repo, "packages/server/inbox.ts"))) as typeof import("../../packages/server/inbox");
const server = await startInboxServer({ dataDir, htmlContent: "<!doctype html><title>Inbox</title>", phones: false, binaryPath: null, coordinator: true, publishTailnet: false });
const base = `http://127.0.0.1:${server.port}`;
const bearer = { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` };
const sessions = manifest.sessions.filter((s) => s.host !== "codex");
const poll = async (i: number, busy: boolean) => {
  const s = sessions[i % sessions.length]!;
  await (await fetch(`${base}/api/inbox/bridge/poll`, { method: "POST", headers: bearer, body: JSON.stringify({ session: s.session, host: s.host, waitMs: 0, tags: true, project_path: s.folder, session_folder: s.folder, started_at: 1, busy, ...(busy ? {} : { idle_since: Date.now() }) }) })).text();
};
for (let i = 0; i < sessions.length; i++) await poll(i, false);

let since = "";
let listed = 0;
const read = async () => {
  const res = await fetch(`${base}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&grid=1&same=1&apart=1&since=${encodeURIComponent(since)}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
  const model = (await res.json()) as { list_version: string; sections?: { threads: unknown[] }[] };
  since = model.list_version;
  if (model.sections) listed = model.sections.reduce((n, section) => n + section.threads.length, 0);
  return Number(/rows;dur=([\d.]+)/.exec(res.headers.get("server-timing") ?? "")?.[1] ?? NaN);
};
const made = storeChanges({ next: random(7), store: () => server.store as unknown as InboxStore, now: () => new Date(), dir: join(scratch, "work"), seed: 7 });
const KINDS = ["an agent's message in a thread", "seen", "a reply", "a pick", "mark read", "archive", "a pin", "a snooze", "priority", "a label", "steps", "a PR on a thread", "a delivery", "a reply draft", "a comment on a message", "a thread renamed"];
const probes: Record<string, (n: number) => unknown> = {
  nothing: () => {},
  "a turn starts or ends": (n) => poll(n >> 1, n % 2 === 0),
  ...Object.fromEntries(KINDS.map((kind) => [kind, made.changes[kind]![1]])),
};
for (let i = 0; i < 6; i++) await read();
const out: Record<string, number> = {};
const middle = (list: number[]) => Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]! * 10) / 10;
for (const [kind, change] of Object.entries(probes)) {
  const took: number[] = [];
  for (let n = 0; took.length < runs && n < runs * 6; n++) {
    made.counted();
    try {
      await change(n);
    } catch {
      continue;
    }
    took.push(await read());
  }
  if (took.length) out[kind] = middle(took);
}
// The coordinators' watch looks a moment after a change: its own time, over a run of turns.
const watchTimer = async () => ((await (await fetch(`${base}/api/inbox/health?timers=1`)).json()) as { timers: { name: string; runs: number; ms: number }[] }).timers.find((t) => t.name === "timer:coordinator-watch") ?? { runs: 0, ms: 0 };
const before = await watchTimer();
for (let n = 0; n < runs; n++) {
  await probes["a turn starts or ends"]!(n);
  await Bun.sleep(2_500);
}
const after = await watchTimer();
const watch = { runs: after.runs - before.runs, ms: Math.round(((after.ms - before.ms) / Math.max(1, after.runs - before.runs)) * 10) / 10 };
console.log(JSON.stringify({ label: flag("--label") ?? "main", threads: manifest.shape.threads, listed, recordKb, rows: out, watch }));
server.stop();
process.exit(0);

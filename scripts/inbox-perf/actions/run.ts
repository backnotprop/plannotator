/**
 * What a person does in the Inbox, timed on one or more builds in turn on this machine: README.md, "Actions".
 *
 *   bun scripts/inbox-perf/actions/run.ts --out <new folder> [--build label=<checkout>]... [--engine chromium|webkit] [--size computer|phone] [--slow 1]
 *     [--rounds 10] [--only send,open-heavy] [--trace [--invalidations]] [--try name=<script.js>]... [--delay '<path>:<ms>'] [--linked] [--prove] [--holds [--seconds 24] [--block 120]]
 *
 * Each checkout is installed and has apps/inbox built. Every round starts each build's Inbox on its own fresh copy of one
 * world, so a thread sent to, archived or read in one round is as it was in the next. Prints the table, and writes
 * presses.jsonl (every press) and table.md.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { E2E_LAUNCH_OFF } from "../../../tests/e2e/inbox-scratch";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { refuseRealDataDir } from "../../../tests/helpers/real-data-dir";
import { markTourDecided } from "../../../tests/helpers/tour-decided";
import { seedPerfInbox } from "../seed";
import { report } from "./report";
import { addThreads } from "./world";

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const repo = resolve(import.meta.dir, "../../..");
const builds = args.flatMap((arg, i) => (args[i - 1] === "--build" ? [{ label: arg.split("=")[0]!, checkout: resolve(arg.slice(arg.indexOf("=") + 1)) }] : []));
if (!builds.length) builds.push({ label: "now", checkout: repo });
for (const { checkout } of builds) if (!existsSync(join(checkout, "apps/inbox/dist/index.html"))) throw new Error(`${checkout}: build apps/inbox first`);
const out = resolve(flag("--out")!);
mkdirSync(out, { recursive: true });
const trace = args.includes("--trace") ? join(out, "traces") : undefined;
if (trace) mkdirSync(trace, { recursive: true });
const [delayPath, delayMs] = flag("--delay")?.split(/:(?=\d+$)/) ?? [];
const job = {
  threads: {} as Awaited<ReturnType<typeof addThreads>>, project: "", engine: flag("--engine") ?? "chromium", size: flag("--size") ?? "computer", slow: Number(flag("--slow") ?? 1), out, trace,
  invalidations: args.includes("--invalidations"), tries: args.flatMap((arg, i) => (args[i - 1] === "--try" ? [{ name: arg.split("=")[0]!, code: readFileSync(resolve(arg.slice(arg.indexOf("=") + 1)), "utf8") }] : [])),
  seconds: Number(flag("--seconds") ?? 24), block: Number(flag("--block") ?? 0),
  only: flag("--only")?.split(","), ...(delayPath ? { delay: { path: delayPath, ms: Number(delayMs) } } : {}),
};

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "inbox-actions-")));
const manifest = await seedPerfInbox({ out: join(scratch, "world"), preset: (flag("--preset") ?? "sweep") as "sweep", launched: 0.4 });
job.threads = await addThreads(manifest);
job.project = manifest.projects.find((p) => p.exists)!.root;
writeFileSync(join(manifest.dataDir, "config.json"), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxScheduledThreads: false, inboxBoard: true, inboxBoardIntro: { shownAt: "2026-10-01T10:00:00.000Z" } }));
markTourDecided(manifest.dataDir);

async function serve(label: string, checkout: string, round: number, from = manifest.dataDir) {
  const home = join(scratch, `${label}-${round}`);
  const dataDir = join(home, "data");
  cpSync(from, dataDir, { recursive: true });
  refuseRealDataDir(dataDir, "scripts/inbox-perf/actions/run.ts");
  for (const dir of ["home", "bin", "gh", "xdg", "codex"]) mkdirSync(join(home, dir), { recursive: true });
  symlinkSync(process.execPath, join(home, "bin", "bun"));
  const proc = Bun.spawn([join(home, "bin", "bun"), join(import.meta.dir, "../loop-server.ts"), checkout, dataDir, join(home, "server")], {
    cwd: checkout, stdin: "ignore", stdout: Bun.file(join(home, "out.log")), stderr: Bun.file(join(home, "err.log")),
    env: {
      HOME: join(home, "home"), PATH: `${home}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: tmpdir(), PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: "1",
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_PHONES: "0", PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_NOTES: "0", NO_ANON_PING: "1",
      PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GH_CONFIG_DIR: join(home, "gh"), GH_TOKEN: "sandbox-not-a-token", GH_PROMPT_DISABLED: "1", XDG_CONFIG_HOME: join(home, "xdg"), CODEX_HOME: join(home, "codex"),
    },
  });
  for (let i = 0; !existsSync(join(home, "server.ready")); i++) {
    if (proc.exitCode !== null || i > 1_200) throw new Error(`${label}: the Inbox did not start\n${readFileSync(join(home, "err.log"), "utf8").slice(-3_000)}`);
    await Bun.sleep(50);
  }
  await Bun.sleep(100);
  const { port, token } = JSON.parse(readFileSync(join(home, "server.ready"), "utf8")) as { port: number; token: string };
  const origin = `http://127.0.0.1:${port}`;
  const agents = new AbortController();
  // One start per agent, as a real one says: a new one on every poll is answered at once, and the agents then ask without end.
  let polls = 0;
  const startedAt = Date.now() - 3_600_000;
  // The threads' own agents and a dozen more listen; every fourth is in the middle of a turn, as its mark shows.
  const listening = [...Object.keys(job.threads).map((kind) => ({ host: "claude-code", session: `ses_sweep_${kind}`, folder: job.project })), ...manifest.sessions.filter((s) => s.live && s.exists && s.host !== "codex").slice(0, 12)];
  const post = async (path: string, body: object) => (await (await fetch(`${origin}/api/inbox/bridge/${path}`, { method: "POST", signal: agents.signal, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json()) as { commands?: { id?: string }[] };
  listening.forEach(({ host, session, folder }, i) => void (async () => {
    while (!agents.signal.aborted) {
      polls++;
      const busy = i % 4 === 3;
      const { commands } = await post("poll", { session, host, waitMs: 25_000, tags: true, project_path: folder, session_folder: folder, started_at: startedAt, busy, ...(busy ? {} : { idle_since: Date.now() }) });
      for (const command of commands ?? []) if (command.id) await post("event", { session, host, type: "delivered", id: command.id });
    }
  })().catch((error) => { if (!agents.signal.aborted) console.error(`${label}: an agent stopped listening: ${error}`); }));
  await Bun.sleep(1_500);
  if (polls > listening.length * 20) throw new Error(`${label}: the agents asked ${polls} times in 1.5 s; they should be waiting`);
  return { label, origin, token, stop: async () => { agents.abort(); proc.kill("SIGTERM"); await Promise.race([proc.exited, Bun.sleep(5_000)]); if (proc.exitCode === null) proc.kill("SIGKILL"); rmSync(home, { recursive: true, force: true }); } };
}

/** A second Inbox per build, with 200 threads of its own, linked to it as a person's other computer is. */
async function linkOther(up: { label: string; origin: string }[], round: number) {
  other ??= await seedPerfInbox({ out: join(scratch, "other"), preset: "small", launched: 0.4 });
  const post = async (url: string, body: object) => {
    const response = await fetch(url, { method: "POST", body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${url}: ${response.status} ${(await response.text()).slice(0, 300)}`);
    return (await response.json()) as { link: string };
  };
  const project = other.projects.find((p) => p.exists)!.root;
  const out = [];
  for (const { label, origin } of up) {
    const b = await serve(`${label}-other`, builds.find((x) => x.label === label)!.checkout, round, other.dataDir);
    const started = await fetch(`${b.origin}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { agent_host: "claude-code", agent_session: "ses_sweep_spare1", project_path: project, subject: "Far queue", body: "The queue drains." } } }) });
    const worker = /msg_[0-9A-Z]{26}/.exec(await started.text())?.[0];
    if (!worker) throw new Error(`${label}: the linked computer took no message`);
    out.push({ ...b, project, worker });
    const { link } = await post(`${b.origin}/api/inbox/machines/offer`, {});
    await post(`${origin}/api/inbox/machines/link`, { link, address: b.origin, one_way: true });
    for (let i = 0; ; i++) {
      const machines = (await (await fetch(`${origin}/api/inbox/machines`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as { machines: { self?: boolean; state: string }[] };
      if (machines.machines.some((m) => !m.self && m.state === "online")) break;
      if (i > 200) throw new Error(`${label}: the linked computer did not come online`);
      await Bun.sleep(100);
    }
  }
  return out;
}
let other: Awaited<ReturnType<typeof seedPerfInbox>> | undefined;

try {
  const rounds = Number(flag("--rounds") ?? 10);
  const first = Number(flag("--first-round") ?? 0);
  for (let round = first; round < first + rounds; round++) {
    const up = [];
    for (const { label, checkout } of builds) up.push(await serve(label, checkout, round));
    const linked = args.includes("--linked") ? await linkOther(up, round) : [];
    if (round === first) for (const { label, origin } of up) {
      const bytes = (await (await fetch(`${origin}/api/inbox/threads/${job.threads.heavy}`, { headers: { "Sec-Fetch-Site": "same-origin" } })).arrayBuffer()).byteLength;
      const rows = (await (await fetch(`${origin}/api/inbox/threads?archived=exclude&snoozed=exclude`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as { sections: { threads: unknown[] }[] };
      const world = { label, heavyMb: Math.round(bytes / 1e5) / 10, rows: rows.sections.reduce((n, s) => n + s.threads.length, 0) };
      console.log(JSON.stringify(world));
      if (world.heavyMb < 3.6) throw new Error(`the heavy thread is ${world.heavyMb} MB, under the 3.6 it stands for`);
    }
    const child = Bun.spawn([Bun.which("node")!, "--no-warnings", join(import.meta.dir, args.includes("--prove") ? "prove.ts" : args.includes("--holds") ? "holds.ts" : "drive.ts")], { stdin: new TextEncoder().encode(JSON.stringify({ ...job, round, builds: up.map(({ label, origin, token }, i) => ({ label, origin, token, project: job.project, worker: job.threads.spare1, ...(linked[i] ? { far: linked[i] } : {}) })) })), stdout: "inherit", stderr: "inherit" });
    const code = await child.exited;
    for (const one of [...up, ...linked]) await one.stop();
    if (code !== 0) throw new Error(`the ${job.engine} run failed`);
  }
  if (!args.includes("--prove") && !args.includes("--holds")) {
    const table = report(readFileSync(join(out, "presses.jsonl"), "utf8"));
    writeFileSync(join(out, "table.md"), table);
    console.log(table);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(0);

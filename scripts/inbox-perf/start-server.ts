// The Inbox under test in start.ts's sandbox, from the checkout named first: its loop is sampled from the process's first moment, and it answers the children it starts itself.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";

const repo = process.env.PERF_START_REPO!;
const command = process.argv[2];
if (command === "inbox-index") process.exit(await (await import(join(repo, "packages/server/inbox-index.ts"))).runInboxIndexCommand());
if (command === "inbox-compact") process.exit(await (await import(join(repo, "packages/server/inbox-compact.ts"))).runInboxCompactCommand("dev"));

const [dataDir, out] = process.argv.slice(2) as [string, string];
refuseRealDataDir(dataDir, "scripts/inbox-perf/start-server.ts");
process.env.PLANNOTATOR_DATA_DIR = dataDir;
const born = Date.now() - performance.now();
const { startInboxServer } = await import(join(repo, "packages/server/inbox.ts"));

const TICK = 5;
const gaps: [at: number, ms: number][] = [];
const cpu: number[] = [];
let last = performance.now();
const imported = last;
setInterval(() => {
  const now = performance.now();
  if (now - last - TICK >= 20) gaps.push([Math.round(last), Math.round(now - last - TICK)]);
  last = now;
}, TICK);
setInterval(() => {
  const used = process.cpuUsage();
  cpu.push(Math.round((used.user + used.system) / 1000));
}, 60_000).unref();
const page = join(repo, "apps/inbox/dist/index.html");
const server = await startInboxServer({ dataDir, htmlContent: existsSync(page) ? readFileSync(page, "utf8") : "<!doctype html><title>Inbox</title>", phones: false, binaryPath: null, coordinator: true, publishTailnet: false });
writeFileSync(`${out}.ready`, JSON.stringify({ port: server.port, token: server.token, born, imported, ready: performance.now() }));
process.on("SIGTERM", () => {
  writeFileSync(out, JSON.stringify({ gaps, cpu }));
  server.stop();
  process.exit(0);
});

// The Inbox under test in loop.ts's sandbox, from the checkout named first, with its event loop sampled every 5 ms.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";

const [repo, dataDir, out] = process.argv.slice(2) as [string, string, string];
refuseRealDataDir(dataDir, "scripts/inbox-perf/loop-server.ts");
process.env.PLANNOTATOR_DATA_DIR = dataDir;
const { startInboxServer } = await import(join(repo, "packages/server/inbox.ts"));
const page = join(repo, "apps/inbox/dist/index.html");
const server = await startInboxServer({ dataDir, htmlContent: existsSync(page) ? readFileSync(page, "utf8") : "<!doctype html><title>Inbox</title>", phones: false, binaryPath: null, coordinator: true, publishTailnet: false });

const TICK = 5;
let gaps: number[] = [];
let last = performance.now();
let from = last;
let cpu = process.cpuUsage();
setInterval(() => {
  const now = performance.now();
  gaps.push(now - last - TICK);
  last = now;
}, TICK);
process.on("SIGUSR2", () => {
  gaps = [];
  from = last = performance.now();
  cpu = process.cpuUsage();
});
process.on("SIGUSR1", () => {
  const used = process.cpuUsage(cpu);
  const wall = performance.now() - from;
  const blocked = gaps.filter((gap) => gap >= 20);
  Bun.gc(true);
  writeFileSync(out, JSON.stringify({ wall, blocked: blocked.reduce((a, b) => a + b, 0), stalls100: gaps.filter((gap) => gap >= 100).length, longest: Math.max(0, ...gaps), cpu: (used.user + used.system) / 1000, rss: process.memoryUsage().rss }));
});
writeFileSync(`${out}.ready`, JSON.stringify({ port: server.port, token: server.token }));
process.on("SIGTERM", () => {
  server.stop();
  process.exit(0);
});

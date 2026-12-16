// Made-up scene: an Inbox server on a temp data dir, its CPU logged every 10 s. Args: dataDir outFile seconds
import { writeFileSync } from "node:fs";
import { startInboxServer } from "../packages/server/inbox";

const [dataDir, outFile, seconds] = process.argv.slice(2);
const server = await startInboxServer({ dataDir: dataDir! });
writeFileSync(outFile!, JSON.stringify({ port: server.port, token: server.token, serverSession: server.serverSession }));
const t0 = performance.now();
let last = process.cpuUsage();
let lastT = t0;
const all: number[] = [];
setInterval(() => {
  const c = process.cpuUsage();
  const t = performance.now();
  const pct = ((c.user - last.user + c.system - last.system) / 1000 / (t - lastT)) * 100;
  all.push(pct);
  console.log(`cpu t=${Math.round((t - t0) / 1000)}s ${pct.toFixed(1)}% rss=${Math.round(process.memoryUsage().rss / 1e6)}MB`);
  last = c;
  lastT = t;
}, 10_000);
setTimeout(() => {
  const steady = all.slice(2);
  console.log(`cpu steady avg ${(steady.reduce((a, b) => a + b, 0) / Math.max(1, steady.length)).toFixed(1)}% over ${steady.length} windows`);
  server.stop();
  process.exit(0);
}, Number(seconds) * 1000);

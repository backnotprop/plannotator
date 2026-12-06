/**
 * The sweeper `stopInboxesUnderWhenGone` (tests/helpers/inbox-process.ts)
 * starts, in its own session: it reads scratch roots from its stdin, one per
 * line, and once the test process that started it is gone (the pipe ends: the
 * file finished, or its runner was killed; or that pid is no longer its
 * parent) it stops every Inbox still running under them, then exits.
 *
 * Usage: bun tests/helpers/inbox-sweep.ts <owner pid>
 */
import { isAlive, stopInboxesUnder } from "./inbox-process";

const owner = Number(process.argv[2]);
const roots = new Set<string>();
let pending = "";
let sweeping = false;

async function sweep(): Promise<never> {
  sweeping = true;
  for (const root of roots) await stopInboxesUnder(root).catch(() => []);
  process.exit(0);
}

const ownerGone = () => !Number.isSafeInteger(owner) || owner <= 1 || process.ppid !== owner || !isAlive(owner);

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  const lines = (pending + chunk).split("\n");
  pending = lines.pop() ?? "";
  for (const line of lines) if (line.trim()) roots.add(line.trim());
});
process.stdin.on("end", () => void (sweeping || sweep()));
process.stdin.on("error", () => void (sweeping || sweep()));
setInterval(() => {
  if (!sweeping && ownerGone()) void sweep();
}, 1_000);

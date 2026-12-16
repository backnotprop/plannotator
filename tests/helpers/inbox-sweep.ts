/**
 * The sweeper `stopInboxesUnderWhenGone` (tests/helpers/inbox-process.ts)
 * starts, in its own session: it reads scratch roots from its stdin, one per
 * line, and once the test process that started it is gone (the pipe ends: the
 * file finished, or its runner was killed; or that pid is no longer its
 * parent) it stops every Inbox still running under them, then exits.
 *
 * It always ends: one sweep, then exit, on every path (an error included);
 * a sweep that has not finished in a minute exits anyway; and after 30
 * minutes it exits WITHOUT sweeping whatever the owner looks like, so a
 * sweeper whose owner it can no longer tell apart never lives on, and never
 * stops anything on a guess. Each root is checked again by `stopInboxesUnder`
 * (`sweepableRoot`), so a line that is not one test's scratch folder stops
 * nothing.
 *
 * Usage: bun tests/helpers/inbox-sweep.ts <owner pid>
 */
import { isAlive, stopInboxesUnder } from "./inbox-process";

const SWEEP_LIMIT_MS = 60_000;
const LIFETIME_MS = 30 * 60_000;

const owner = Number(process.argv[2]);
const roots = new Set<string>();
let pending = "";
let sweeping = false;

const leave = () => process.exit(0);
process.on("uncaughtException", leave);
process.on("unhandledRejection", leave);

async function sweep(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  setTimeout(leave, SWEEP_LIMIT_MS);
  try {
    for (const root of roots) await stopInboxesUnder(root).catch(() => []);
  } finally {
    leave();
  }
}

const ownerGone = () => !Number.isSafeInteger(owner) || owner <= 1 || process.ppid !== owner || !isAlive(owner);

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  const lines = (pending + chunk).split("\n");
  pending = lines.pop() ?? "";
  // As written: `sweepableRoot` refuses a root with spaces around it, so trimming one could only widen it.
  for (const line of lines) if (line !== "") roots.add(line);
});
process.stdin.on("end", () => void sweep());
process.stdin.on("error", () => void sweep());
setInterval(() => {
  if (ownerGone()) void sweep();
}, 1_000);
setTimeout(() => {
  if (!sweeping) leave();
}, LIFETIME_MS);

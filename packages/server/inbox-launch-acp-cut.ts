/**
 * A turn an Inbox exit cut short, for an agent the Inbox runs over ACP (inbox-launch-acp.ts). The agent runs on the
 * Inbox's stdio, so a restart or an update ends it mid-turn. `launch/<id>/acp-turn.json` says a turn runs: written when
 * one starts, gone when it ends, or when the person stops it or opens it in Terminal, but kept when the Inbox closes (or
 * dies) during it. The next Inbox reads it once (and removes it), loads that session again and tells it to go on
 * (`inbox-launch.ts` `resumeCutTurns`). A turn that pickup started (`goOn`) is never picked up by itself again: if it is
 * cut too, the person's reply continues it. A pickup writes one note in the thread that the restart stopped it, and whether it goes on
 * (`resume` in inbox-launch-acp.ts); the cut turn's unsent words were only in that Inbox's memory. The record names the process that
 * ran the turn (its pid and when it started), so the pickup waits for that process to be gone before it loads the session.
 */

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { killWindowsProcessTree } from "@plannotator/ai/providers/command-path";
import { windowsProcessStartedAt } from "./inbox-windows-process";

const FILE = "acp-turn.json";

export interface AcpTurnRecord {
  ref: string;
  /** The process that ran the turn, and when it started (ms): a reused pid is never taken for it. */
  pid?: number;
  startedAt?: number;
  /** The turn was the pickup's own ("Go on where you left off."). */
  goOn?: boolean;
  /** Its pickup has begun and the thread's note is not written yet. */
  unsaid?: boolean;
  /** The person's message the turn was for: the go-on's answer lands under it. */
  item?: string | null;
}

/** A turn of session `ref` starts (the launch's folder must exist: a deleted launch keeps nothing). */
export function markAcpTurn(launchDir: string, record: AcpTurnRecord): void {
  if (!record.ref || !existsSync(launchDir)) return;
  try {
    // Whole or not at all: the next Inbox reads it after this one may have been killed.
    const temp = join(launchDir, `${FILE}.${process.pid}.tmp`);
    writeFileSync(temp, JSON.stringify(record));
    renameSync(temp, join(launchDir, FILE));
  } catch {
    // Not kept: a restart then leaves the turn as before, for the person's reply.
  }
}

/** No turn runs any more (it ended, or the person stopped it). */
export function clearAcpTurn(launchDir: string): void {
  rmSync(join(launchDir, FILE), { force: true });
}

/** The turn an earlier Inbox closed during, for session `ref`, read once: the record goes as it is read. */
export function takeAcpTurn(launchDir: string, ref: string): AcpTurnRecord | null {
  let text: string;
  try {
    text = readFileSync(join(launchDir, FILE), "utf8");
  } catch {
    return null;
  }
  // Read once, then gone: a half-written one too.
  clearAcpTurn(launchDir);
  try {
    const record = JSON.parse(text) as AcpTurnRecord | null;
    return record?.ref === ref ? record : null;
  } catch {
    return null;
  }
}

/**
 * Whether `pid` is still the process that started at `startedAt` (by its age, as `ps` tells it; on Windows by the
 * system's own record of it), or null when `ps` cannot tell: missing (a minimal Linux), failing, or hung past 1 s (it is
 * killed then).
 */
export async function acpProcessRuns(pid: number, startedAt: number): Promise<boolean | null> {
  if (process.platform === "win32") {
    const began = windowsProcessStartedAt(pid);
    return typeof began === "number" ? Math.abs(began - startedAt) < 3_000 : began;
  }
  try {
    const ps = Bun.spawn(["ps", "-o", "etime=", "-p", String(pid)], { env: { PATH: "/bin:/usr/bin", LC_ALL: "C" }, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 1_000, killSignal: "SIGKILL", windowsHide: true });
    const out = new Response(ps.stdout).text();
    const code = await ps.exited;
    if (ps.signalCode) return null;
    const etime = code === 0 ? (await out).trim() : "";
    const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime);
    if (!match) return false;
    const seconds = Number(match[1] ?? 0) * 86_400 + Number(match[2] ?? 0) * 3_600 + Number(match[3]) * 60 + Number(match[4]);
    return Math.abs(Date.now() - seconds * 1_000 - startedAt) < 3_000;
  } catch {
    return null;
  }
}

/**
 * The process that ran the cut turn is gone: waited for as `close()` lets it end (stdin closed, then 2 s), then ended
 * as `close()` ends it (SIGTERM to that pid, and SIGKILL 2 s later; on Windows with the processes under it). Returns early once `cancelled()`. When `ps` cannot
 * tell, nothing is signalled: the pickup waits the 2 s `close()` allows, then goes on.
 */
export async function acpTurnProcessGone(record: AcpTurnRecord, cancelled: () => boolean, log: (line: string) => void): Promise<void> {
  const { pid, startedAt } = record;
  if (!pid || !startedAt) return;
  let blind = false;
  const runs = async () => {
    if (blind) return true;
    const state = await acpProcessRuns(pid, startedAt);
    blind = state === null;
    return state !== false;
  };
  const waitGone = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (cancelled() || !(await runs())) return true;
    return blind || !(await runs());
  };
  const signal = (name: "SIGTERM" | "SIGKILL") => {
    log(`the process ${pid} that ran the cut turn still runs: ${name}`);
    if (killWindowsProcessTree(pid)) return;
    try {
      process.kill(pid, name);
    } catch {
      // Gone meanwhile.
    }
  };
  if (await waitGone(2_000)) return;
  signal("SIGTERM");
  if (await waitGone(2_000)) return;
  signal("SIGKILL");
  await waitGone(1_000);
}

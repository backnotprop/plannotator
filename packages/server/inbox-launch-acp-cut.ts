/**
 * A turn an Inbox exit cut short, for an agent the Inbox runs over ACP (inbox-launch-acp.ts). The agent runs on the
 * Inbox's stdio, so a restart or an update ends it mid-turn. `launch/<id>/acp-turn.json` says a turn runs: written when
 * one starts, gone when it ends, or when the person stops it or opens it in Terminal, but kept when the Inbox closes (or
 * dies) during it. The next Inbox reads it once (and removes it), loads that session again and tells it to go on
 * (`inbox-launch.ts` `resumeCutTurns`). A turn that pickup started (`goOn`) is never picked up by itself again: if it is
 * cut too, the person's reply continues it. The record names the process that ran the turn (its pid and when it
 * started), so the pickup waits for that process to be gone before it loads the session.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILE = "acp-turn.json";

export interface AcpTurnRecord {
  ref: string;
  /** The process that ran the turn, and when it started (ms): a reused pid is never taken for it. */
  pid?: number;
  startedAt?: number;
  /** The turn was the pickup's own ("Go on where you left off."). */
  goOn?: boolean;
}

/** A turn of session `ref` starts (the launch's folder must exist: a deleted launch keeps nothing). */
export function markAcpTurn(launchDir: string, record: AcpTurnRecord): void {
  if (!record.ref || !existsSync(launchDir)) return;
  try {
    writeFileSync(join(launchDir, FILE), JSON.stringify(record));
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
  let record: AcpTurnRecord | null = null;
  try {
    record = JSON.parse(readFileSync(join(launchDir, FILE), "utf8")) as AcpTurnRecord;
  } catch {
    return null;
  }
  clearAcpTurn(launchDir);
  return record?.ref === ref ? record : null;
}

/** Whether `pid` is still the process that started at `startedAt` (by its age, as `ps` tells it; POSIX). */
export function acpProcessRuns(pid: number, startedAt: number): boolean {
  if (process.platform === "win32") return false;
  const ps = Bun.spawnSync(["ps", "-o", "etime=", "-p", String(pid)], { env: { PATH: "/bin:/usr/bin", LC_ALL: "C" }, stdout: "pipe", stderr: "ignore" });
  const etime = ps.exitCode === 0 ? ps.stdout.toString().trim() : "";
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime);
  if (!match) return false;
  const seconds = Number(match[1] ?? 0) * 86_400 + Number(match[2] ?? 0) * 3_600 + Number(match[3]) * 60 + Number(match[4]);
  return Math.abs(Date.now() - seconds * 1_000 - startedAt) < 3_000;
}

/**
 * The process that ran the cut turn is gone: waited for as `close()` lets it end (stdin closed, then 2 s), then ended
 * as `close()` ends it (SIGTERM, and SIGKILL 2 s later). Returns early once `cancelled()`.
 */
export async function acpTurnProcessGone(record: AcpTurnRecord, cancelled: () => boolean, log: (line: string) => void): Promise<void> {
  const { pid, startedAt } = record;
  if (!pid || !startedAt) return;
  const runs = () => acpProcessRuns(pid, startedAt);
  const waitGone = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (cancelled() || !runs()) return true;
    return !runs();
  };
  const signal = (name: "SIGTERM" | "SIGKILL") => {
    log(`the process ${pid} that ran the cut turn still runs: ${name}`);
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

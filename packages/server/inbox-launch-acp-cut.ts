/**
 * A turn an Inbox exit cut short, for an agent the Inbox runs over ACP (inbox-launch-acp.ts). The agent runs on the
 * Inbox's stdio, so a restart or an update ends it mid-turn. `launch/<id>/acp-turn.json` says a turn runs: written when
 * one starts, gone when it ends, or when the person stops it, but kept when the Inbox closes (or dies) during it. The
 * next Inbox loads that session again and tells it to go on, once (`inbox-launch.ts` `resumeCutTurns`).
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILE = "acp-turn.json";

/** A turn of session `ref` starts (the launch's folder must exist: a deleted launch keeps nothing). */
export function markAcpTurn(launchDir: string, ref: string): void {
  if (!ref || !existsSync(launchDir)) return;
  try {
    writeFileSync(join(launchDir, FILE), JSON.stringify({ ref }));
  } catch {
    // Not kept: a restart then leaves the turn as before, for the person's reply.
  }
}

/** No turn runs any more (it ended, or the person stopped it). */
export function clearAcpTurn(launchDir: string): void {
  rmSync(join(launchDir, FILE), { force: true });
}

/** Whether an earlier Inbox closed during a turn of session `ref`. */
export function acpTurnCut(launchDir: string, ref: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(launchDir, FILE), "utf8")) as { ref?: unknown }).ref === ref;
  } catch {
    return false;
  }
}

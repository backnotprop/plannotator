/**
 * A launch's finished turns, each as it ended (steps and their detail), kept in the launch's folder so the chat's work
 * log outlives a restart (handbook decision 0071). One file per turn, named by what its folded line needs
 * (`<turn_at>-<ended_at>-<count>.json`), so the list is a folder read and a turn's steps are read only when opened.
 * Not in the store's log: that is read whole into memory at start. Deleting the launch removes its folder, turns too.
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { INBOX_RUN_DETAIL_KEYS, readInboxRunSteps, type InboxRunSteps, type InboxRunTurnSummary } from "@plannotator/core/inbox-run-steps";
import { writeAgentFileAtomic } from "./agent-files";

/** Per launch: the newest turns, at most this many and this much on disk; the oldest go first. */
export const RUN_TURNS_KEPT = 400;
export const RUN_TURNS_BYTES = 48 * 1024 * 1024;

const NAME = /^(\d{1,16})-(\d{1,16})-(\d{1,6})\.json$/;

export interface RunTurns {
  save(turn: InboxRunSteps): void;
  list(launchId: string): InboxRunTurnSummary[];
  read(launchId: string, turnAt: number, detail: boolean): InboxRunSteps | null;
  newest(launchId: string, detail: boolean): InboxRunSteps | null;
}

const lean = (turn: InboxRunSteps): InboxRunSteps => ({
  ...turn,
  steps: turn.steps.map((step) => {
    const out = { ...step };
    for (const key of INBOX_RUN_DETAIL_KEYS) delete out[key];
    return out;
  }),
});

export function createRunTurns(options: { launchDir: (launchId: string) => string | null }): RunTurns {
  const folder = (launchId: string): string | null => {
    const dir = options.launchDir(launchId);
    return dir ? join(dir, "turns") : null;
  };
  const files = (launchId: string): { name: string; summary: InboxRunTurnSummary }[] => {
    const dir = folder(launchId);
    if (!dir) return [];
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    return names
      .flatMap((name) => {
        const m = NAME.exec(name);
        return m ? [{ name, summary: { turn_at: Number(m[1]), ended_at: Number(m[2]), count: Number(m[3]) } }] : [];
      })
      .sort((a, b) => a.summary.turn_at - b.summary.turn_at);
  };
  const load = (launchId: string, name: string, detail: boolean): InboxRunSteps | null => {
    try {
      const turn = readInboxRunSteps(JSON.parse(readFileSync(join(folder(launchId)!, name), "utf8")));
      return turn && (detail ? turn : lean(turn));
    } catch {
      return null;
    }
  };
  const prune = (launchId: string) => {
    const dir = folder(launchId)!;
    const all = files(launchId);
    let bytes = 0;
    const sizes = all.map(({ name }) => {
      try {
        return statSync(join(dir, name)).size;
      } catch {
        return 0;
      }
    });
    for (const size of sizes) bytes += size;
    for (let i = 0; i < all.length && (all.length - i > RUN_TURNS_KEPT || bytes > RUN_TURNS_BYTES); i++) {
      rmSync(join(dir, all[i]!.name), { force: true });
      bytes -= sizes[i]!;
    }
  };

  return {
    save(turn) {
      const launchDir = options.launchDir(turn.launch_id);
      // A launch deleted meanwhile has no folder any more: nothing is kept of it.
      if (!launchDir || !existsSync(launchDir) || !turn.steps.length) return;
      const ended = turn.ended_at ?? turn.heard_at;
      try {
        for (const old of files(turn.launch_id)) if (old.summary.turn_at === turn.turn_at) rmSync(join(launchDir, "turns", old.name), { force: true });
        writeAgentFileAtomic(join(launchDir, "turns", `${turn.turn_at}-${ended}-${turn.count}.json`), JSON.stringify({ ...turn, ended_at: ended }), 0o600);
        prune(turn.launch_id);
      } catch {
        // The disk is full, or the folder can't be written: this turn's log lives in memory until the next.
      }
    },
    list: (launchId) => files(launchId).map(({ summary }) => summary),
    read(launchId, turnAt, detail) {
      const one = files(launchId).find(({ summary }) => summary.turn_at === turnAt);
      return one ? load(launchId, one.name, detail) : null;
    },
    newest(launchId, detail) {
      const last = files(launchId).at(-1);
      return last ? load(launchId, last.name, detail) : null;
    },
  };
}

/**
 * Move an agent to the person's boat account and bring it back (Cloud agents, step 4). A move waits for the agent's
 * turn to end here, then sends its work (`packWork`: the branch and the files not committed yet) and its conversation
 * (a clean session file, no sign-in in it) to a new machine of the person's own boat account, made with none of the
 * account's secrets (`noEnv`). Bring back sends both the other way and deletes that machine. Each finished move is a
 * line in the agent's thread (`InboxStore.recordMove`); while one runs, or the agent is there, its row says so
 * (`InboxAgent.moved`). Nobody signs in on the machine here: running the agent there is step 5.
 *
 * What a move needs is kept in `inbox/cloud-moves.json` (0600), one entry per moved session, so a Bring back works
 * after a restart. Claude Code and Codex only: theirs are the session files this reads.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { InboxAgentMove, InboxAgentMoved } from "@plannotator/core/inbox-cloud-accounts";
import { inboxDir, InboxError } from "@plannotator/shared/inbox/schema";
import { writeAgentFileAtomic } from "./agent-files";
import { claudeTranscriptPath } from "./inbox-launch-claude";
import type { BoatAccount, BoatMachine } from "./inbox-boat-machine";
import {
  cleanClaudeSession,
  cleanCodexSession,
  packWork,
  peekWork,
  repackScript,
  sessionTail,
  takeWork,
  unpackScript,
  type PackedWork,
} from "./inbox-cloud-pack";

export const INBOX_CLOUD_MOVES_FILE = "cloud-moves.json";
const HOME = "/home/user";
type Host = "claude-code" | "codex";

export const isMovableHost = (host: string | null): host is Host => host === "claude-code" || host === "codex";

interface MoveRecord {
  session: string;
  host: Host;
  name: string | null;
  thread_id: string;
  folder: string;
  state: InboxAgentMoved["state"];
  error: string | null;
  machine: string | null;
  /** Its session file here, and its place and line count there. */
  local_session: string | null;
  remote_session: string | null;
  sent_lines: number;
  work: PackedWork | null;
  /** What would go, read as the move starts: the line says it while the turn ends. */
  peek?: { branch: string; uncommitted: number } | null;
}

export interface CloudMoveDeps {
  dataDir: string;
  /** This computer's name, for "You brought Claude Code back to MacBook". */
  computer: () => string;
  /** A session's host and the folder it works in, and whether a turn runs now; null when not known here. */
  session: (session: string) => { host: string | null; name: string | null; folder: string | null; busy: boolean } | null;
  /** Its session file here: Claude Code's transcript, Codex's rollout (`folder`, when known, finds it sooner). */
  sessionFile: (host: Host, session: string, folder: string | null) => Promise<string | null>;
  /** The person's linked boat account, null when none is linked. */
  boat: () => Promise<{ account: BoatAccount; machine: (id: string) => BoatMachine } | null>;
  recordMove: (threadId: string, move: Omit<InboxAgentMove, "at" | "after">) => void;
  changed: () => void;
  wait?: (ms: number) => Promise<void>;
}

export function createCloudMoves(deps: CloudMoveDeps) {
  const file = join(inboxDir(deps.dataDir), INBOX_CLOUD_MOVES_FILE);
  const wait = deps.wait ?? ((ms: number) => Bun.sleep(ms));
  const records = new Map<string, MoveRecord>();
  const cancelled = new Set<string>();
  /** The last move that stopped, per session, until the next try: its row says why. */
  const failed = new Map<string, { thread_id: string; error: string }>();
  // The line says what goes while the turn ends: read once the folder is known.
  const peek = (r: MoveRecord) =>
    void peekWork(r.folder).then(
      (p) => {
        if (r.state === "moving" && !r.work) Object.assign(r, { peek: p }), save();
      },
      () => {},
    );
  try {
    for (const r of JSON.parse(readFileSync(file, "utf8")) as MoveRecord[]) records.set(r.session, r);
  } catch {}
  // A move or Bring back that a restart cut short did not finish: say so, and keep the agent where it was.
  for (const r of records.values()) {
    if (r.state === "moving") records.delete(r.session);
    else if (r.state === "back") Object.assign(r, { state: "there", error: "Bring back stopped when the Inbox restarted." });
  }

  const save = () => {
    mkdirSync(dirname(file), { recursive: true });
    writeAgentFileAtomic(file, JSON.stringify([...records.values()], null, 2), 0o600);
    deps.changed();
  };

  const remoteDir = (folder: string) => `${HOME}/${basename(folder).replace(/[^A-Za-z0-9._-]/g, "-") || "work"}`;
  const remoteSession = (r: MoveRecord, dir: string) =>
    r.host === "claude-code"
      ? `${HOME}/.claude/projects/${dir.replace(/[^A-Za-z0-9]/g, "-")}/${r.session}.jsonl`
      : `${HOME}/.codex/sessions/${codexDayPath(r.local_session!)}`;

  const stopIfCancelled = (r: MoveRecord) => {
    if (cancelled.has(r.session)) throw new Cancelled();
  };

  async function moveOut(r: MoveRecord) {
    let machine: string | null = null;
    const boat = await deps.boat();
    const scratch = mkdtempSync(join(tmpdir(), "pn-move-"));
    try {
      if (!boat) throw new Error("Link boat in Settings → Cloud agents first.");
      const local = await deps.sessionFile(r.host, r.session, r.folder || null);
      if (!local) throw new Error("its conversation was not found on this computer.");
      r.folder ||= firstCwd(readFileSync(local, "utf8")) ?? "";
      if (!r.folder || !existsSync(r.folder)) throw new Error("its folder was not found on this computer.");
      peek(r);
      // It finishes this turn here first: its session file is whole only then.
      while (deps.session(r.session)?.busy) {
        stopIfCancelled(r);
        await wait(2_000);
      }
      stopIfCancelled(r);
      const text = readFileSync(local, "utf8");
      const dir = remoteDir(r.folder);
      r.local_session = local;
      const clean = (r.host === "codex" ? cleanCodexSession : cleanClaudeSession)(text, r.folder, dir);
      const bundle = join(scratch, "work.bundle");
      r.work = await packWork(r.folder, bundle);
      stopIfCancelled(r);
      machine = await boat.account.make(`plannotator-${r.host}-${basename(r.folder)}`.slice(0, 120));
      r.machine = machine;
      save();
      stopIfCancelled(r);
      const there = boat.machine(machine);
      await there.put(`${HOME}/work.bundle`, readFileSync(bundle));
      await there.put(`${HOME}/session.jsonl`, clean.text);
      r.remote_session = remoteSession(r, dir);
      await there.run(unpackScript({ bundle: `${HOME}/work.bundle`, dir, branch: r.work.branch, session: `${HOME}/session.jsonl`, sessionPath: r.remote_session }));
      stopIfCancelled(r);
      r.sent_lines = clean.lines;
      Object.assign(r, { state: "there", error: null });
      deps.recordMove(r.thread_id, { host: r.host, session: r.session, name: r.name, to: "boat", branch: r.work.branch, uncommitted: r.work.uncommitted });
      save();
    } catch (err) {
      if (machine) await boat?.account.remove(machine).catch(() => {});
      records.delete(r.session);
      if (!(err instanceof Cancelled)) failed.set(r.session, { thread_id: r.thread_id, error: errorWords(err, "moved") });
      save();
    } finally {
      cancelled.delete(r.session);
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  async function bringBack(r: MoveRecord) {
    const boat = await deps.boat();
    const scratch = mkdtempSync(join(tmpdir(), "pn-back-"));
    try {
      if (!boat) throw new Error("Link boat in Settings → Cloud agents first.");
      if (!r.machine || !r.work || !r.remote_session || !r.local_session) throw new Error("What it needs to come back is missing.");
      const there = boat.machine(r.machine);
      const dir = remoteDir(r.folder);
      await there.run(repackScript({ bundle: `${HOME}/back.bundle`, dir, branch: r.work.branch }));
      const bundle = join(scratch, "back.bundle");
      writeFileSync(bundle, await there.get(`${HOME}/back.bundle`));
      const session = new TextDecoder().decode(await there.get(r.remote_session));
      const taken = await takeWork(r.folder, bundle, r.work);
      const tail = sessionTail(r.host, session, r.sent_lines, dir, r.folder);
      if (tail) appendFileSync(r.local_session, tail);
      await boat.account.remove(r.machine).catch(() => {});
      records.delete(r.session);
      deps.recordMove(r.thread_id, {
        host: r.host, session: r.session, name: r.name, to: "back", computer: deps.computer(),
        branch: r.work.branch, uncommitted: taken.uncommitted, commits: taken.commits, aside: taken.aside,
      });
      save();
    } catch (err) {
      Object.assign(r, { state: "there", error: errorWords(err, "brought back") });
      save();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  return {
    /** Where each moved agent is, for the Agents list. */
    movedOf(session: string): InboxAgentMoved | undefined {
      const r = records.get(session);
      if (r) return { to: "boat", state: r.state, thread_id: r.thread_id, home: deps.computer(), branch: r.work?.branch ?? r.peek?.branch ?? null, uncommitted: r.work?.uncommitted ?? r.peek?.uncommitted ?? null, error: r.error };
      const f = failed.get(session);
      return f ? { to: "boat", state: "failed", thread_id: f.thread_id, home: deps.computer(), branch: null, uncommitted: null, error: f.error } : undefined;
    },
    /** Whether replies to `session` wait: it is on boat, where nothing runs it yet. */
    away: (session: string) => records.get(session)?.state === "there",
    move(session: string, threadId: string) {
      if (records.has(session)) throw new InboxError("validation_error", "It is already moving or on boat.", { field: "session" });
      const s = deps.session(session);
      if (!s || !isMovableHost(s.host)) throw new InboxError("validation_error", "Only Claude Code and Codex can move to boat for now.", { field: "session" });
      failed.delete(session);
      const r: MoveRecord = {
        session, host: s.host, name: s.name, thread_id: threadId, folder: s.folder ?? "", state: "moving", error: null,
        machine: null, local_session: null, remote_session: null, sent_lines: 0, work: null,
      };
      records.set(session, r);
      save();
      void moveOut(r);
      return this.movedOf(session)!;
    },
    /** Cancel stops a move that has not finished (the agent stays here, nothing is left on boat), or clears one that failed. */
    cancel(session: string) {
      if (records.get(session)?.state === "moving") cancelled.add(session);
      else if (failed.delete(session)) save();
    },
    back(session: string) {
      const r = records.get(session);
      if (!r || r.state !== "there") throw new InboxError("validation_error", "It is not on boat.", { field: "session" });
      Object.assign(r, { state: "back", error: null });
      save();
      void bringBack(r);
      return this.movedOf(session)!;
    },
  };
}

export type CloudMoves = ReturnType<typeof createCloudMoves>;

class Cancelled extends Error {}

/** The folder a session file says it ran in: its first line that names one. */
export function firstCwd(text: string): string | null {
  for (const line of text.split("\n", 200)) {
    const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(line)?.[1];
    if (cwd) return JSON.parse(`"${cwd}"`);
  }
  return null;
}

const errorWords = (err: unknown, what: string) => {
  const words = err instanceof Error ? err.message : String(err);
  return `It could not be ${what}: ${words.replace(/^boat: /, "")}`;
};

/** A Codex rollout's place under `sessions/`: its day folders and file name, the same there as here. */
function codexDayPath(local: string): string {
  const parts = local.split(/[\\/]/);
  return parts.slice(-4).join("/");
}

/** Codex's rollout of `thread` under `codexHome`, newest day first; null when none. */
export async function codexRolloutFile(codexHome: string, thread: string): Promise<string | null> {
  const sessions = join(codexHome, "sessions");
  const suffix = `-${thread.toLowerCase()}.jsonl`;
  const list = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort().reverse();
  for (const y of await list(sessions))
    for (const m of await list(join(sessions, y)))
      for (const d of await list(join(sessions, y, m)))
        for (const f of await list(join(sessions, y, m, d))) if (f.startsWith("rollout-") && f.toLowerCase().endsWith(suffix)) return join(sessions, y, m, d, f);
  return null;
}

/** Claude Code's transcript of `session`: where `folder` puts it, else in whichever project folder holds it. */
export async function claudeTranscriptFile(configDir: string, session: string, folder: string | null): Promise<string | null> {
  const known = folder ? claudeTranscriptPath(configDir, folder, session) : null;
  if (known && existsSync(known)) return known;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(session)) return null;
  const projects = join(configDir, "projects");
  for (const dir of await readdir(projects).catch(() => [] as string[])) {
    const path = join(projects, dir, `${session}.jsonl`);
    if (existsSync(path)) return path;
  }
  return null;
}

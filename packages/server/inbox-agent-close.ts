/**
 * End a finished agent's session and close what it ran in, on this computer (docs/agent-guides/inbox-launch.md,
 * "Closing a finished agent"): a coordinator's `close` (inbox-coordinator-close.ts), or a linked computer's for an
 * agent here that works on a thread there (`POST agent-close`, inbox-devices.ts). Bun only (the Inbox).
 *
 * The thread and the transcript stay: a reply starts the same session again, as after Stop. Never ended: an agent
 * mid-turn, waiting on the person, with a message on its way, with unfinished work in another thread, in the pane the
 * person has in front, or in a terminal they typed in within `TYPED_WITHIN_MS`. What cannot be told is a refusal,
 * never a guess: an agent is only closed when the Inbox knows it is at rest and knows its process.
 *
 * How, by what it runs in (inbox-runs-in.ts):
 * - started by the Inbox in the background or in Rex: the engine's own Stop (`stopSession`), which closes the pane it
 *   had Rex make;
 * - a Rex or Herdr pane the person opened: the agent's process ends and the pane stays with its shell; a pane whose own
 *   program is the agent (nothing else is in it) is closed by its app;
 * - a plain terminal: the agent's process ends, the terminal stays;
 * - T3 Code: its thread is settled there, and T3 ends the idle process itself;
 * - Orca, Conductor, the cloud: no way in from here, said plainly.
 *
 * One look per close: nothing here polls, and nothing is kept per agent.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { inboxHostName, inboxRunsInWords, type InboxAgent, type InboxRunsIn } from "@plannotator/core/inbox-types";
import type { InboxSessionPlace } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxHerdr, InboxPaneNow } from "./inbox-herdr";
import type { InboxLaunchedSession } from "./inbox-launch";
import type { InboxRex } from "./inbox-rex";
import { inboxCommandIsAgent, inboxListingSessionAgents, inboxProcessListing } from "./inbox-rex-resume";

/** A key pressed in its terminal this recently: the person may be typing there. */
export const TYPED_WITHIN_MS = 10 * 60_000;

/** What a close came to. `already`: it was not running. `left`: what stays where it ran. */
export interface InboxAgentClosed {
  closed: boolean;
  already?: true;
  runs_in: InboxRunsIn | null;
  left: "nothing" | "shell" | "t3_thread" | null;
  /** A message to its thread starts the same session again by itself; else the person resumes it from the thread. */
  restarts?: boolean;
}

export interface InboxAgentCloseDeps {
  /** This computer's agent that runs `session` now, as its Agents list has it (one read of the list). */
  agent: (session: string) => InboxAgent | null;
  runsIn: (session: string, host: string | null) => InboxRunsIn | null;
  /** The Inbox started it (the engine's `launchedSessions`): where, and its own Rex pane. */
  launched: (session: string) => InboxLaunchedSession | null;
  /** Whether a turn runs, as its connection or its launch's host says now; null when neither says. */
  busy: (session: string) => boolean | null;
  stop: (session: string) => Promise<unknown>;
  said: (session: string) => InboxSessionPlace | null;
  /** Something written to it waits to be taken (a reply, a linked computer's wake). */
  pending: (session: string) => boolean;
  /** Another thread on this computer it has unfinished work in, leaving out `finished`; null when none. */
  otherWork: (session: string, finished: readonly string[]) => { id: string; name: string } | null;
  rex: Pick<InboxRex, "paneNow" | "closePane">;
  herdr: InboxHerdr;
  t3: { ended: (thread: string) => Promise<boolean | "failed" | null>; settle: (thread: string) => Promise<"settled" | "refused" | "no_answer"> };
  hostPids: (host: string, session: string, listing: string) => Promise<number[]>;
  /** Claude Code's folder (`~/.claude`), whose `sessions/<pid>.json` name each running session's process. */
  claudeDir: string | null;
  listing?: () => Promise<string | null>;
  endProcess?: (pid: number) => boolean;
  /** When a key was last pressed in the process's terminal (ms); null when it has none; undefined when it cannot be told. */
  typedAt?: (pid: number) => Promise<number | null | undefined>;
  now?: () => number;
}

const refuse = (code: string, words: string, details: Record<string, unknown> = {}) => new InboxError(code, words, details);

const sigterm = (pid: number): boolean => {
  try {
    process.kill(pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
};

/**
 * When something was last typed in a process's terminal: the terminal device's last read, which `w` shows as idle time.
 * Null for a process with no terminal.
 */
export async function terminalTypedAt(pid: number): Promise<number | null | undefined> {
  try {
    const ps = Bun.spawn(["/bin/ps", "-o", "tty=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    const name = (await new Response(ps.stdout).text()).trim();
    if ((await ps.exited) !== 0) return undefined;
    if (!name || /^\?+$/.test(name) || name === "-") return null;
    if (!/^[A-Za-z0-9/]{1,40}$/.test(name)) return undefined;
    return (await stat(join("/dev", name))).atimeMs;
  } catch {
    return undefined;
  }
}

/** The processes Claude Code's own session files name for `session`. */
async function claudePids(dir: string | null, session: string): Promise<number[]> {
  if (!dir) return [];
  try {
    const names = (await readdir(join(dir, "sessions"))).filter((name) => /^\d+\.json$/.test(name));
    const found = await Promise.all(
      names.map(async (name) => {
        try {
          const said = JSON.parse(await readFile(join(dir, "sessions", name), "utf8")) as { pid?: unknown; sessionId?: unknown };
          return said.sessionId === session && said.pid === Number.parseInt(name, 10) ? [said.pid as number] : [];
        } catch {
          return [];
        }
      }),
    );
    return found.flat();
  } catch {
    return [];
  }
}

export function createInboxAgentClose(deps: InboxAgentCloseDeps) {
  const now = deps.now ?? Date.now;
  const endProcess = deps.endProcess ?? sigterm;
  const typedAt = deps.typedAt ?? terminalTypedAt;

  /** The agent, when nothing the Inbox knows says to leave it: read again right before it is ended. Null: not running. */
  const atRest = (session: string, finished: readonly string[]): InboxAgent | null => {
    const agent = deps.agent(session);
    const mark = agent?.status_mark;
    if (mark?.state === "blocked" && mark.where === "terminal") throw refuse("agent_waits_on_person", "Its agent waits on the person at a prompt in its terminal. Nothing was closed.");
    if (agent?.state === "waiting" || mark?.state === "blocked") throw refuse("agent_waits_on_person", "Its agent waits on the person's answer. Nothing was closed.");
    if (agent?.state === "working" || mark?.state === "working" || deps.busy(session) === true) throw refuse("agent_working", "Its agent is in the middle of a turn. Close it when it is idle.");
    if (!agent || !agent.live || agent.state === "ended" || agent.launch?.run === "stopped") return null;
    if (deps.pending(session)) throw refuse("message_waiting", "A message to its agent has not been taken yet. Close it once the agent has read it.");
    const other = deps.otherWork(session, finished);
    if (other) throw refuse("agent_has_other_work", `The same agent still has unfinished work in ${other.id} (${other.name}). Nothing was closed.`, { thread: other.id });
    return agent;
  };

  const notTyping = async (pids: readonly number[]) => {
    for (const pid of pids) {
      const at = await typedAt(pid);
      if (at === undefined) throw refuse("close_unsure", "The Inbox could not tell whether the person is typing in its terminal. Nothing was closed.");
      if (at !== null && now() - at < TYPED_WITHIN_MS) throw refuse("person_is_there", `The person typed in its terminal within the last ${TYPED_WITHIN_MS / 60_000} minutes. Nothing was closed.`);
    }
  };
  const inFront = (pane: InboxPaneNow, app: string) => {
    if (pane.inFront) throw refuse("person_is_there", `It is the pane in front of the person in ${app}. Nothing was closed.`);
    if (pane.status === "working") throw refuse("agent_working", `${app} says its agent is in the middle of a turn. Close it when it is idle.`);
    if (pane.status === "blocked") throw refuse("agent_waits_on_person", `${app} says its agent waits on the person at a prompt. Nothing was closed.`);
  };
  /** A host that says nothing of its turns (Codex in its own terminal): only its pane's app can say it is at rest. */
  const restKnown = (agent: InboxAgent, pane: InboxPaneNow | null) => {
    if (deps.busy(agent.session) !== false && pane?.status !== "idle") throw refuse("turn_unknown", `${inboxHostName(agent.host ?? "")} does not say whether it is in the middle of a turn, so the Inbox leaves it running.`);
  };
  const unsure = () => refuse("close_unsure", "The Inbox could not tell which process is its agent's. Nothing was closed.");

  const close = async (session: string, options: { finished?: readonly string[] } = {}): Promise<InboxAgentClosed> => {
    const finished = options.finished ?? [];
    const agent = atRest(session, finished);
    const host = agent?.host ?? null;
    const runs = deps.runsIn(session, host);
    if (!agent) return { closed: false, already: true, runs_in: runs, left: null };
    const where = runs ? inboxRunsInWords(runs) : null;

    if (runs && (runs.in === "orca" || runs.in === "conductor" || runs.in === "cloud")) {
      throw refuse("close_not_offered", `Its agent runs in ${where}, which gives the Inbox no way to close it. Tell the person if it should go.`, { runs_in: runs.in });
    }
    if (runs?.in === "t3") {
      const ended = await deps.t3.ended(session);
      if (ended === false) throw refuse("agent_working", "T3 Code says its agent is in the middle of a turn, or waits on the person there. Nothing was closed.");
      if (ended === null) throw refuse("close_failed", "T3 Code did not answer. Nothing was closed.");
      atRest(session, finished);
      if ((await deps.t3.settle(session)) !== "settled") throw refuse("close_failed", "T3 Code did not settle its thread. Nothing was closed.");
      return { closed: true, runs_in: runs, left: "t3_thread", restarts: true };
    }

    const launched = deps.launched(session);
    const said = deps.said(session);
    const block = said?.kind === "rex" ? said.block : (launched?.block ?? null);
    const pane = said?.kind === "herdr" ? await deps.herdr.paneNow(said) : block !== null && runs?.in === "rex" ? await deps.rex.paneNow(block) : null;
    const app = said?.kind === "herdr" ? "Herdr" : "Rex";
    const asked = said?.kind === "herdr" || (block !== null && runs?.in === "rex");
    if (asked && pane === null) throw refuse("close_failed", `${app} did not answer. Nothing was closed.`);
    const there = pane === "gone" ? null : pane;
    if (there) inFront(there, app);

    const listing = await (deps.listing ?? inboxProcessListing)();
    // Windows has no `ps`: a background agent there is stopped by its host, and only its own terminal goes unseen.
    if (listing === null && process.platform !== "win32") throw unsure();
    // Started by the Inbox, and not resumed elsewhere by the person: its own Stop, which closes the pane it had Rex make.
    if (launched && (launched.in === "background" || (launched.in === "rex" && (said === null || (block !== null && block === launched.block))))) {
      // A background agent the person opened in a terminal (`claude attach <ref>`): its terminal is a process of its own.
      const ids = [session, launched.ref].filter((id): id is string => !!id && id.length >= 6);
      const opened = launched.in === "background" ? (listing ?? "").split("\n").flatMap((line) => {
        const row = /^\s*(\d+)\s+\d+\s+(.*)$/.exec(line);
        return row && Number(row[1]) !== process.pid && row[2]!.split(/[\s'"]+/).some((word) => ids.includes(word)) ? [Number(row[1])] : [];
      }) : [];
      // In the background its host says each turn (`agent.state`); in Rex only its connection or its pane does.
      if (launched.in === "rex") restKnown(agent, there);
      await notTyping(there ? there.pids.slice(0, 1) : opened);
      atRest(session, finished);
      await deps.stop(session);
      return { closed: true, runs_in: runs, left: "nothing", restarts: true };
    }

    restKnown(agent, there);
    if (listing === null || host === null) throw unsure();
    const commands = new Map(listing.split("\n").flatMap((line) => {
      const row = /^\s*(\d+)\s+\d+\s+(.*)$/.exec(line);
      return row ? [[Number(row[1]), row[2]!] as const] : [];
    }));
    const isAgent = (pid: number) => pid !== process.pid && inboxCommandIsAgent(commands.get(pid) ?? "", [host]);
    const named = [...new Set([...inboxListingSessionAgents(listing, session, [host]).agents, ...(await deps.hostPids(host, session, listing)), ...(host === "claude-code" ? await claudePids(deps.claudeDir, session) : [])])].filter(isAgent);
    // In a pane its own connection named: the agent there, and never another session's process.
    const pids = there ? there.pids.filter((pid) => isAgent(pid) && (named.length === 0 || named.includes(pid))) : named;
    if (pids.length === 0) throw unsure();
    await notTyping(pids);
    atRest(session, finished);
    // The pane's own program is the agent: nothing else is in it, so its app closes it.
    if (there && there.root !== null && pids.includes(there.root)) {
      const closed = said?.kind === "herdr" ? await deps.herdr.closePane(said) : await deps.rex.closePane({ kind: "rex", session: (there as InboxPaneNow & { session: string }).session, block: block! });
      if (closed === "refused" || closed === "no_answer") throw refuse("close_failed", `${app} did not close its pane.`);
      return { closed: true, runs_in: runs, left: "nothing" };
    }
    if (pids.filter((pid) => endProcess(pid)).length === 0) throw refuse("close_failed", "Its agent's process could not be ended.");
    return { closed: true, runs_in: runs, left: "shell" };
  };

  return { close };
}

export type InboxAgentClose = ReturnType<typeof createInboxAgentClose>;

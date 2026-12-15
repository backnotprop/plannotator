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
 * - a Rex or Herdr pane the person opened: its app closes it, shell and all (owner, 2026-12-14: "Close the pane too");
 *   only while another agent runs in the same pane does the pane stay, and this agent's process alone ends;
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
  /** This computer's agents, as its Agents list has them (one read of the list). */
  agents: () => readonly InboxAgent[];
  runsIn: (session: string, host: string | null) => InboxRunsIn | null;
  /** The Inbox started it (the engine's `launchedSessions`): where, and its own Rex pane. */
  launched: (session: string) => InboxLaunchedSession | null;
  /** Whether a turn runs, as its connection or its launch's host says now; null when neither says. */
  busy: (session: string) => boolean | null;
  stop: (session: string) => Promise<unknown>;
  said: (session: string) => InboxSessionPlace | null;
  /** Something written to it waits to be taken (a reply, a linked computer's wake). */
  pending: (session: string) => boolean;
  /** It is a running coordinator's own chat session. */
  coordinates: (sessions: readonly string[]) => boolean;
  /** A thread on this computer where it waits on the person (snoozed too), or has unfinished work in one that is not of `finished`. */
  owes: (sessions: readonly string[], finished: readonly string[]) => AgentOwes | null;
  /** The same on the linked computers it works for; a refusal thrown when one it works for cannot say. */
  owesElsewhere: (sessions: readonly string[]) => Promise<AgentOwes | null>;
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

/** What an agent still owes in a thread: an answer it waits for (`waits`), else work. */
export interface AgentOwes {
  id: string;
  name: string;
  waits: boolean;
}

/** The refusal for what an agent still owes; null when nothing. */
export const agentOwesRefusal = (owes: AgentOwes | null): InboxError | null =>
  !owes
    ? null
    : owes.waits
      ? new InboxError("agent_waits_on_person", `Its agent waits on the person in ${owes.id} (${owes.name}). Nothing was closed.`, { thread: owes.id })
      : new InboxError("agent_has_other_work", `The same agent still has unfinished work in ${owes.id} (${owes.name}). Nothing was closed.`, { thread: owes.id });

/** Every agent's own program, as `inboxCommandIsAgent` takes them besides the ones it knows. */
const AGENT_PROGRAMS = ["claude", "codex", "opencode", "pi", "omp", "oh-my-pi", "vibe", "mistral-vibe", "gemini", "grok", "droid", "copilot", "cursor-agent", "amp", "kimi", "qwen", "agy"];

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

/** The session each running Claude Code process says it runs (its `sessions/<pid>.json`), by process. */
async function claudeSessions(dir: string | null): Promise<Map<number, string>> {
  if (!dir) return new Map();
  try {
    const names = (await readdir(join(dir, "sessions"))).filter((name) => /^\d+\.json$/.test(name));
    const found = await Promise.all(
      names.map(async (name) => {
        try {
          const said = JSON.parse(await readFile(join(dir, "sessions", name), "utf8")) as { pid?: unknown; sessionId?: unknown };
          return typeof said.sessionId === "string" && said.pid === Number.parseInt(name, 10) ? [[said.pid as number, said.sessionId] as const] : [];
        } catch {
          return [];
        }
      }),
    );
    return new Map(found.flat());
  } catch {
    return new Map();
  }
}

export function createInboxAgentClose(deps: InboxAgentCloseDeps) {
  const now = deps.now ?? Date.now;
  const endProcess = deps.endProcess ?? sigterm;
  const typedAt = deps.typedAt ?? terminalTypedAt;

  /**
   * The agent, when nothing the Inbox knows says to leave it: read again right before it is ended. Null: not running.
   * `ids`: every session id its conversation has had (a `/clear` or a branch goes on under a new one), so what was
   * written to or by an earlier one counts; never an id that is another agent's now.
   */
  const atRest = (session: string, finished: readonly string[]): { agent: InboxAgent; ids: string[] } | null => {
    const all = deps.agents();
    const agent = all.find((a) => a.session === session) ?? all.find((a) => a.continues?.includes(session)) ?? null;
    const own = new Set(all.filter((a) => a !== agent).map((a) => a.session));
    const ids = [...new Set([session, ...(agent ? [agent.session, ...(agent.continues ?? [])] : [])])].filter((id) => !own.has(id));
    if (deps.coordinates(ids)) throw refuse("own_session", "That is a coordinator's own session. Nothing was closed.");
    const mark = agent?.status_mark;
    if (mark?.state === "blocked" && mark.where === "terminal") throw refuse("agent_waits_on_person", "Its agent waits on the person at a prompt in its terminal. Nothing was closed.");
    if (agent?.state === "waiting" || mark?.state === "blocked") throw refuse("agent_waits_on_person", "Its agent waits on the person's answer. Nothing was closed.");
    if (agent?.state === "working" || mark?.state === "working" || busyNow(ids) === true) throw refuse("agent_working", "Its agent is in the middle of a turn. Close it when it is idle.");
    if (!agent || !agent.live || agent.state === "ended" || agent.launch?.run === "stopped") return null;
    if (ids.some(deps.pending)) throw refuse("message_waiting", "A message to its agent has not been taken yet. Close it once the agent has read it.");
    const owes = agentOwesRefusal(deps.owes(ids, finished));
    if (owes) throw owes;
    return { agent, ids };
  };
  /** Whether a turn runs under any of its ids; null when nothing says. */
  const busyNow = (ids: readonly string[]): boolean | null => {
    const said = ids.map(deps.busy);
    return said.includes(true) ? true : said.includes(false) ? false : null;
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
  const restKnown = (agent: InboxAgent, ids: readonly string[], pane: InboxPaneNow | null) => {
    if (busyNow(ids) !== false && pane?.status !== "idle") throw refuse("turn_unknown", `${inboxHostName(agent.host ?? "")} does not say whether it is in the middle of a turn, so the Inbox leaves it running.`);
  };
  const unsure = () => refuse("close_unsure", "The Inbox could not tell which process is its agent's. Nothing was closed.");

  const close = async (asked: string, options: { finished?: readonly string[] } = {}): Promise<InboxAgentClosed> => {
    const finished = options.finished ?? [];
    const rest = atRest(asked, finished);
    if (!rest) return { closed: false, already: true, runs_in: deps.runsIn(asked, null), left: null };
    const { agent, ids } = rest;
    const { session, host } = agent;
    const runs = deps.runsIn(session, host);
    /** Right before it ends: still at rest, and still the same conversation. */
    const stillAtRest = () => {
      if (atRest(asked, finished)?.agent.session !== session) throw refuse("close_unsure", "Its session changed while the Inbox looked. Nothing was closed.");
    };

    if (runs && (runs.in === "orca" || runs.in === "conductor" || runs.in === "cloud")) {
      throw refuse("close_not_offered", `Its agent runs in ${inboxRunsInWords(runs)}, which gives the Inbox no way to close it. Tell the person if it should go.`, { runs_in: runs.in });
    }
    const elsewhere = agentOwesRefusal(await deps.owesElsewhere(ids));
    if (elsewhere) throw elsewhere;
    if (runs?.in === "t3") {
      const ended = await deps.t3.ended(session);
      if (ended === false) throw refuse("agent_working", "T3 Code says its agent is in the middle of a turn, or waits on the person there. Nothing was closed.");
      if (ended === null) throw refuse("close_failed", "T3 Code did not answer. Nothing was closed.");
      stillAtRest();
      if ((await deps.t3.settle(session)) !== "settled") throw refuse("close_failed", "T3 Code did not settle its thread. Nothing was closed.");
      return { closed: true, runs_in: runs, left: "t3_thread", restarts: true };
    }

    const started = ids.map((id) => [id, deps.launched(id)] as const).find(([, launch]) => launch !== null);
    const launched = started?.[1] ?? null;
    const said = deps.said(session);
    const block = said ? (said.kind === "rex" ? said.block : null) : launched?.in === "rex" ? launched.block : null;
    const app = said?.kind === "herdr" ? "Herdr" : "Rex";
    const pane = said?.kind === "herdr" ? await deps.herdr.paneNow(said) : block !== null ? await deps.rex.paneNow(block) : null;
    if ((said?.kind === "herdr" || block !== null) && pane === null) throw refuse("close_failed", `${app} did not answer. Nothing was closed.`);
    const there = pane === "gone" ? null : pane;
    if (there) inFront(there, app);

    // Its processes: the agent's own program, named by the session on its command line, its host's own check or Claude
    // Code's session files. One whose file names another conversation (a fork of this one) is never it.
    const listing = await (deps.listing ?? inboxProcessListing)();
    // Windows has no `ps`: only a background agent can be closed there, by its host.
    if (host === null || (listing === null && process.platform !== "win32")) throw unsure();
    const commands = new Map((listing ?? "").split("\n").flatMap((line) => {
      const row = /^\s*(\d+)\s+\d+\s+(.*)$/.exec(line);
      return row ? [[Number(row[1]), row[2]!] as const] : [];
    }));
    const files = host === "claude-code" ? await claudeSessions(deps.claudeDir) : new Map<number, string>();
    const isAgent = (pid: number) => {
      const command = commands.get(pid) ?? "";
      if (pid === process.pid || !inboxCommandIsAgent(command, [host])) return false;
      return files.has(pid) ? ids.includes(files.get(pid)!) : !/\s--fork-session(\s|$)/.test(command);
    };
    const byIds = listing === null ? [] : (await Promise.all(ids.map(async (id) => [...inboxListingSessionAgents(listing, id, [host]).agents, ...(await deps.hostPids(host, id, listing))]))).flat();
    const named = [...new Set([...byIds, ...files.keys()])].filter((pid) => isAgent(pid) && (byIds.includes(pid) || files.has(pid)));
    const inPane = there ? there.pids.filter((pid) => isAgent(pid) && (named.length === 0 || named.includes(pid))) : [];

    /** Close the person's pane it runs in. "shared": another agent runs in that pane too, so the pane is not closed. */
    const closeItsPane = async (own: readonly number[]): Promise<"closed" | "gone" | "refused" | "no_answer" | "shared"> => {
      const parents = new Map((listing ?? "").split("\n").flatMap((line) => {
        const row = /^\s*(\d+)\s+(\d+)\s/.exec(line);
        return row ? [[Number(row[1]), Number(row[2])] as const] : [];
      }));
      for (const [pid, command] of commands) {
        if (own.includes(pid) || !inboxCommandIsAgent(command, AGENT_PROGRAMS)) continue;
        // Up its parents: this agent's own child is part of it; one that reaches the pane first is another agent there.
        const seen = new Set<number>();
        for (let at: number | undefined = pid; at !== undefined && !seen.has(at) && !own.includes(at); at = parents.get(at)) {
          if (at === there!.root || (at === pid && there!.pids.includes(at))) return "shared";
          seen.add(at);
        }
      }
      return said!.kind === "herdr" ? deps.herdr.closePane(said as Extract<InboxSessionPlace, { kind: "herdr" }>) : deps.rex.closePane({ kind: "rex", session: (there as InboxPaneNow & { session: string }).session, block: block! });
    };

    // Started by the Inbox in the background: its own Stop. The person may have it open in a terminal besides
    // (`claude attach <ref>`, Claude Code's own list, or resumed there), and may be typing in it.
    if (launched?.in === "background") {
      const refs = [...ids, launched.ref].filter((id): id is string => !!id && id.length >= 6);
      const opened = [...commands].filter(([pid, command]) => pid !== process.pid && command.split(/[\s'"]+/).some((word) => refs.includes(word))).map(([pid]) => pid);
      const seen = [...new Set([...opened, ...named, ...inPane])];
      if (said && seen.length === 0) throw unsure();
      await notTyping(seen);
      // A Claude Code in a terminal that names no session may show this one (picked from its list).
      for (const [pid, command] of host === "claude-code" ? commands : []) {
        if (seen.includes(pid) || files.has(pid) || pid === process.pid || !inboxCommandIsAgent(command, [host]) || /\sattach\s/.test(command)) continue;
        const at = await typedAt(pid);
        if (typeof at === "number" && now() - at < TYPED_WITHIN_MS) throw refuse("person_is_there", "The person is typing in a Claude Code that may show this agent. Nothing was closed.");
      }
      const terminals: number[] = [];
      for (const pid of named) if ((await typedAt(pid)) != null) terminals.push(pid);
      stillAtRest();
      await deps.stop(started![0]);
      // Shown in a pane of the person's: that pane goes too.
      const shown = there && said ? seen.filter((pid) => there.pids.includes(pid)) : [];
      const pane = shown.length > 0 ? await closeItsPane(shown) : null;
      if (pane === "closed" || pane === "gone") return { closed: true, runs_in: runs, left: "nothing", restarts: true };
      const ended = terminals.filter((pid) => endProcess(pid));
      return { closed: true, runs_in: runs, left: ended.length > 0 ? "shell" : "nothing", restarts: true };
    }

    restKnown(agent, ids, there);
    // In the tab the Inbox had Rex make for it: its own Stop, which closes that tab.
    if (launched?.in === "rex" && block !== null && block === launched.block && inPane.length > 0) {
      await notTyping(inPane);
      stillAtRest();
      await deps.stop(started![0]);
      return { closed: true, runs_in: runs, left: "nothing", restarts: true };
    }

    // Where the person runs it. In a pane its own connection named, the agent there; with no word of where, or its tab
    // gone, the processes that are surely its own.
    const pids = there && said ? inPane : named;
    if (pids.length === 0) throw unsure();
    await notTyping(pids);
    stillAtRest();
    const closed = there && said ? await closeItsPane(pids) : null;
    if (closed === "refused" || closed === "no_answer") throw refuse("close_failed", `${app} did not close its pane.`);
    if (closed === "closed" || closed === "gone") return { closed: true, runs_in: runs, left: "nothing" };
    if (pids.filter((pid) => endProcess(pid)).length === 0) throw refuse("close_failed", "Its agent's process could not be ended.");
    return { closed: true, runs_in: runs, left: "shell" };
  };

  return { close };
}

export type InboxAgentClose = ReturnType<typeof createInboxAgentClose>;

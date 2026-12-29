/**
 * End a finished agent's session and close what it ran in, on this computer (docs/agent-guides/inbox-launch.md,
 * "Closing a finished agent"): a coordinator's `close` (inbox-coordinator-close.ts), or a linked computer's for an
 * agent here that works on a thread there (`POST agent-close`, inbox-devices.ts). Bun only (the Inbox).
 *
 * The thread and the transcript stay: a reply starts the same session again, as after Stop. Never ended: an agent
 * mid-turn, waiting on the person (unless its coordinator asks and the Inbox started it, so their reply starts it
 * again), with a message on its way, with unfinished work in another thread, in the pane the person has in front, or in
 * a terminal outside Rex and Herdr they typed in within `TYPED_WITHIN_MS`. What cannot be told is a refusal,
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
import { inboxCommandBeforeName, inboxProcessListing } from "./inbox-rex-resume";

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
  owes: (sessions: readonly string[], finished: readonly string[], waiting?: readonly string[]) => AgentOwes | null;
  /** The same on the linked computers it works for; a refusal thrown when one it works for cannot say. `asker`: the one that asks for this close. */
  owesElsewhere: (sessions: readonly string[], asker: string | null) => Promise<AgentOwes | null>;
  rex: Pick<InboxRex, "paneNow" | "closePane">;
  herdr: InboxHerdr;
  t3: { ended: (thread: string) => Promise<boolean | "failed" | null>; settle: (thread: string) => Promise<"settled" | "refused" | "no_answer"> };
  hostPids: (host: string, session: string, listing: string) => Promise<number[]>;
  /** Claude Code's folders (`~/.claude`, the person's own), whose `sessions/<pid>.json` name each running session's process. */
  claudeDirs: () => readonly string[];
  /** Whether a turn runs, as the session's own connection says; null when it does not. */
  saysBusy: (session: string) => boolean | null;
  listing?: () => Promise<string | null>;
  endProcess?: (pid: number) => boolean;
  /** When the session last polled, and whether it holds a poll now; null (or no dep) when it never polls. */
  lastPoll?: (session: string) => { at: number; holding: boolean } | null;
  /** When the process began (ms); null when it cannot be told. */
  startedAt?: (pid: number) => Promise<number | null>;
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

/** An agent's own program by its host id, where the two differ. Oh My Pi's sessions are Pi's host too. */
const HOST_PROGRAMS: Record<string, readonly string[]> = { "claude-code": ["claude"], opencode: ["opencode", "opencode2"], pi: ["pi", "omp"], "oh-my-pi": ["omp"], "mistral-vibe": ["vibe"], antigravity: ["agy"], cursor: ["cursor-agent"] };
const AGENT_PROGRAMS = new Set(["claude", "codex", "opencode", "opencode2", "pi", "omp", "vibe", "gemini", "grok", "droid", "copilot", "cursor-agent", "amp", "kimi", "qwen", "agy", "muse"]);
/** An agent's program run as something else than an agent (its first argument): its MCP server, Claude Code's background host. */
const HELPER = /^(?:mcp|mcp-server|daemon|(?:--)?bg-pty-host|(?:--)?bg-spare|--[\w-]+-mcp)$/;
/** How an agent's command line names the session it runs: `--resume <id>`, `--conversation=<id>`, `codex resume <id>`. */
const RUNS_SESSION = /(?:^|\s)(?:resume|-r|-s|--resume|--session|--session-id|--conversation)(?:\s+|=)'?([0-9A-Za-z_-]{6,})(?![^\s'])/g;

/** Codex's options that take the next word as their value. */
const CODEX_VALUE_FLAG = /^(?:-c|--config|--enable|--disable|-i|--image|-m|--model|--local-provider|-p|--profile|-s|--sandbox|-a|--ask-for-approval|-C|--cd|--add-dir|--remote|--remote-auth-token-env|--env)$/;

interface ProcessRow {
  parent: number;
  command: string;
  /** Its program's name, a script `node`, `bun` or Python runs included (`wrapper`), and its first argument. */
  program: string;
  wrapper: boolean;
  first: string;
}
/** `ps`'s rows (`pid ppid command`), by process. */
function processRows(listing: string | null): Map<number, ProcessRow> {
  const base = (word: string | undefined) => (word ?? "").split("/").pop()!.toLowerCase();
  return new Map(
    (listing ?? "").split("\n").flatMap((line) => {
      const row = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!row) return [];
      const words = row[3]!.trim().split(/\s+/);
      const wrapper = /^(?:node|bun|python[\d.]*)$/.test(base(words[0]));
      // The script follows the interpreter's own flags (`node --no-warnings …/gemini`, `python -m vibe`), a flag's value skipped.
      const at = wrapper ? words.findIndex((word, i) => i > 0 && !word.startsWith("-") && !/^(?:-r|--require|--import|--loader|-W|-X)$/.test(words[i - 1]!)) : 0;
      // Claude Code's installed binary is its version file (`…/claude/versions/2.1.327`).
      const program = /\/claude\/versions\/[^/]+$/.test(words[0] ?? "") ? "claude" : wrapper && at < 0 ? base(words[0]) : base(words[at]).replace(wrapper ? /\.(?:(?:c|m)?js|py)$/ : /$^/, "");
      const args = at < 0 ? [] : words.slice(at + 1);
      // `codex -c model=x mcp-server`: after its options, never a word of a prompt.
      const word = args.find((arg, i) => !arg.startsWith("-") && !(i > 0 && CODEX_VALUE_FLAG.test(args[i - 1]!)));
      const server = program === "codex" && word === "mcp-server";
      return [[Number(row[1]), { parent: Number(row[2]), command: row[3]!, program, wrapper, first: server ? "mcp-server" : (args[0] ?? "") }] as const];
    }),
  );
}
/** The sessions a command line says it runs, never ones in a thread's name after `--name`. */
const sessionsNamed = (command: string): string[] => [...inboxCommandBeforeName(command).matchAll(RUNS_SESSION)].map((m) => m[1]!);
/** It names some session, whichever: an id has a digit in it, a flag's value (`-s workspace-write`) or the next flag has none. */
const namesSession = (command: string): boolean => sessionsNamed(command).some((id) => id.length >= 8 && !id.startsWith("-") && /\d/.test(id));

/** Whether two sessions say the same pane. A Herdr pane whose socket one of them did not name may be the same one. */
const samePlace = (a: InboxSessionPlace | { kind: "rex"; block: string | null } | null, b: InboxSessionPlace | null): boolean =>
  a?.kind === "rex" && b?.kind === "rex" ? a.block === b.block : a?.kind === "herdr" && b?.kind === "herdr" ? a.pane === b.pane && (!a.socket || !b.socket || a.socket === b.socket) : false;

const refuse = (code: string, words: string, details: Record<string, unknown> = {}) => new InboxError(code, words, details);

const sigterm = (pid: number): boolean => {
  try {
    process.kill(pid, "SIGTERM");
    return true;
  } catch (error) {
    // Gone already: it ended.
    return (error as { code?: string }).code === "ESRCH";
  }
};

/** `ps`'s `etime` (`[[dd-]hh:]mm:ss`, whole seconds) as when the process began. */
const beganAt = (ran: string | undefined): number | null => {
  const [, days, hours, minutes, seconds] = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(ran ?? "") ?? [];
  return seconds === undefined ? null : Date.now() - (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
};
const psOf = async (pid: number, columns: string): Promise<string | null> => {
  const ps = Bun.spawn(["/bin/ps", "-o", columns, "-p", String(pid)], { env: { PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "ignore", stdin: "ignore", windowsHide: true });
  const text = (await new Response(ps.stdout).text()).trim();
  return (await ps.exited) === 0 ? text : null;
};
export async function processStartedAt(pid: number): Promise<number | null> {
  try {
    return beganAt((await psOf(pid, "etime=")) ?? undefined);
  } catch {
    return null;
  }
}

/**
 * When something was last typed in a process's terminal: the terminal device's last read, which `w` shows as idle time.
 * Null for a process with no terminal. A terminal not read since the process began says when that was, or when the
 * command that began it was typed: nothing was typed to the agent, so the time is 0.
 */
export async function terminalTypedAt(pid: number): Promise<number | null | undefined> {
  try {
    const row = await psOf(pid, "tty=,etime=");
    if (row === null) return undefined;
    const [name, ran] = row.split(/\s+/);
    if (!name || /^\?+$/.test(name) || name === "-") return null;
    if (!/^[A-Za-z0-9/]{1,40}$/.test(name)) return undefined;
    const at = (await stat(join("/dev", name))).atimeMs;
    const began = beganAt(ran);
    return began !== null && at <= began + 2_000 ? 0 : at;
  } catch {
    return undefined;
  }
}

/** The session each running Claude Code process says it runs (its `sessions/<pid>.json`), by process. */
export async function claudeSessions(dirs: readonly string[]): Promise<Map<number, string>> {
  return new Map((await Promise.all([...new Set(dirs)].map(claudeSessionsIn))).flatMap((found) => [...found]));
}
async function claudeSessionsIn(dir: string): Promise<Map<number, string>> {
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
  const startedAt = deps.startedAt ?? processStartedAt;

  /**
   * The agent, when nothing the Inbox knows says to leave it: read again right before it is ended. Null: not running.
   * `ids`: every session id its conversation has had (a `/clear` or a branch goes on under a new one), so what was
   * written to or by an earlier one counts; never an id that is another agent's now.
   */
  const atRest = (session: string, finished: readonly string[], waiting: readonly string[]): { agent: InboxAgent; ids: string[]; waits: boolean } | null => {
    const all = deps.agents();
    const agent = all.find((a) => a.session === session) ?? all.find((a) => a.continues?.includes(session)) ?? null;
    const own = new Set(all.filter((a) => a !== agent).map((a) => a.session));
    const ids = [...new Set([session, ...(agent ? [agent.session, ...(agent.continues ?? [])] : [])])].filter((id) => !own.has(id));
    if (deps.coordinates(ids)) throw refuse("own_session", "That is a coordinator's own session. Nothing was closed.");
    const mark = agent?.status_mark;
    if (mark?.state === "blocked" && mark.where === "terminal") throw refuse("agent_waits_on_person", "Its agent waits on the person at a prompt in its terminal. Nothing was closed.");
    const waits = agent?.state === "waiting" || mark?.state === "blocked";
    if (waits && waiting.length === 0) throw refuse("agent_waits_on_person", "Its agent waits on the person's answer. Nothing was closed.");
    if (agent?.state === "working" || mark?.state === "working" || busyNow(ids) === true) throw refuse("agent_working", "Its agent is in the middle of a turn. Close it when it is idle.");
    if (!agent || !agent.live || agent.state === "ended" || agent.launch?.run === "stopped") return null;
    if (ids.some(deps.pending)) throw refuse("message_waiting", "A message to its agent has not been taken yet. Close it once the agent has read it.");
    const owes = agentOwesRefusal(deps.owes(ids, finished, waiting));
    if (owes) throw owes;
    return { agent, ids, waits };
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
  const restKnown = (agent: InboxAgent, said: readonly (boolean | null)[], pane: InboxPaneNow | null) => {
    if ((said.includes(true) || !said.includes(false)) && pane?.status !== "idle") throw refuse("turn_unknown", `${inboxHostName(agent.host ?? "")} does not say whether it is in the middle of a turn, so the Inbox leaves it running.`);
  };
  /** Neither its connection nor its pane's app says which of the two a turn runs in. */
  const twice = () => refuse("close_unsure", "The same session is open in two places, and one of them may be in the middle of a turn. Nothing was closed.");
  const unsure = () => refuse("close_unsure", "The Inbox could not tell which process is its agent's. Nothing was closed.");

  /** `waiting`: threads where it may wait on the person's answer: closed then only where the Inbox started it and stops it itself, so their reply starts it again. */
  const close = async (asked: string, options: { finished?: readonly string[]; asker?: string; waiting?: readonly string[] } = {}): Promise<InboxAgentClosed> => {
    const finished = options.finished ?? [];
    const waiting = options.waiting ?? [];
    const rest = atRest(asked, finished, waiting);
    if (!rest) return { closed: false, already: true, runs_in: deps.runsIn(asked, null), left: null };
    const { agent, ids } = rest;
    const { session, host } = agent;
    const runs = deps.runsIn(session, host);
    /** Its process names no session: known only as the one agent of its kind in its pane. */
    let byPaneAlone = false;
    /** Then its own connection must vouch for it: an agent that just quit still reads live, and a new one may have its pane. */
    const itsPaneStill = (): number => {
      const at = deps.said(session) ?? (launched?.in === "rex" ? ({ kind: "rex", block: launched.block } as const) : null);
      const other = deps.agents().find((a) => a.live && a.session !== session && !ids.includes(a.session) && samePlace(at, deps.said(a.session)));
      if (other) throw refuse("close_unsure", "Another agent says it runs in the same pane, and nothing says which of them the process there is. Nothing was closed.");
      const poll = deps.lastPoll?.(session) ?? null;
      if (!poll?.holding) throw refuse("close_unsure", "Its agent is not connected to the Inbox now, so it may have quit and the one in its pane may be another. Nothing was closed.");
      return poll.at;
    };
    /** Right before it ends: still at rest, and still the same conversation. */
    const stillAtRest = () => {
      if (atRest(asked, finished, waiting)?.agent.session !== session) throw refuse("close_unsure", "Its session changed while the Inbox looked. Nothing was closed.");
      if (byPaneAlone) itsPaneStill();
    };

    if (runs && (runs.in === "orca" || runs.in === "conductor" || runs.in === "cloud")) {
      throw refuse("close_not_offered", `Its agent runs in ${inboxRunsInWords(runs)}, which gives the Inbox no way to close it. Tell the person if it should go.`, { runs_in: runs.in });
    }
    const elsewhere = agentOwesRefusal(await deps.owesElsewhere(ids, options.asker ?? null));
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
    const rows = processRows(listing);
    const files = host === "claude-code" ? await claudeSessions(deps.claudeDirs()) : new Map<number, string>();
    const programs = HOST_PROGRAMS[host] ?? [host];
    const ofHost = (pid: number) => pid !== process.pid && programs.includes(rows.get(pid)?.program ?? "") && !HELPER.test(rows.get(pid)!.first);
    const anyAgent = (pid: number) => AGENT_PROGRAMS.has(rows.get(pid)!.program) && !HELPER.test(rows.get(pid)!.first);
    /** A process and its parents, nearest first. */
    const line = (pid: number): number[] => {
      const out: number[] = [];
      for (let at: number | undefined = pid; at !== undefined && rows.has(at) && !out.includes(at); at = rows.get(at)!.parent) out.push(at);
      return out;
    };
    const attaches = (pid: number) => rows.get(pid)!.first === "attach";
    const isIts = (pid: number) => {
      if (!ofHost(pid) || attaches(pid)) return false;
      if (files.has(pid)) return ids.includes(files.get(pid)!);
      const { command } = rows.get(pid)!;
      if (/\s--fork-session(\s|$)/.test(command)) return ids.some((id) => new RegExp(`\\s--session-id[\\s=]+'?${id.replace(/[^0-9A-Za-z_-]/g, "")}(?![0-9A-Za-z_-])`).test(command));
      return sessionsNamed(command).some((id) => ids.includes(id)) || checked.has(pid);
    };
    const checked = new Set(listing === null ? [] : (await Promise.all(ids.map((id) => deps.hostPids(host, id, listing)))).flat());
    /** `node …/codex` and the `codex` it runs are one agent: the program itself is the one to end. */
    const withoutWrappers = (pids: readonly number[]) => pids.filter((pid) => !(rows.get(pid)!.wrapper && pids.some((other) => rows.get(other)!.parent === pid)));
    /** Of processes that all name the session, the one that runs it: a shim that stays running (Volta's `pi`) has it below. */
    const lowest = (pids: readonly number[]) => pids.filter((pid) => !pids.some((other) => other !== pid && line(other).includes(pid)));
    const family = (pids: readonly number[]) => new Set(pids.flatMap((pid) => {
      const { parent, program } = rows.get(pid)!;
      return [pid, ...(rows.get(parent)?.wrapper && rows.get(parent)!.program === program ? [parent] : []), ...line(pid).slice(1).filter(isIts)];
    }));
    const inItsPane = (pid: number) => !!there && (there.pids.includes(pid) || (there.root !== null && line(pid).includes(there.root)));
    const named = lowest([...rows.keys()].filter(isIts));
    const inPane = (() => {
      if (!there) return [];
      if (named.length > 0) return named.filter(inItsPane);
      // None names its session (`claude --continue`, `codex`): the pane's only agent of this kind is it; of two, nobody can tell.
      const unnamed = withoutWrappers([...rows.keys()].filter((pid) => ofHost(pid) && !attaches(pid) && !files.has(pid) && !namesSession(rows.get(pid)!.command) && inItsPane(pid)));
      if (unnamed.length > 1) throw unsure();
      // A background agent's own path never goes by this.
      byPaneAlone = unnamed.length > 0 && launched?.in !== "background";
      return unnamed;
    })();
    if (byPaneAlone) {
      const polled = itsPaneStill();
      const began = await startedAt(inPane[0]!);
      if (began === null || began >= polled) throw refuse("close_unsure", "The agent in its pane started after this one was last heard from, or nothing says when, so it may be another. Nothing was closed.");
    }

    /** An agent it started that still runs (`codex exec` in its background) goes down with it: not closed till that ends. */
    const runsNoOther = (pids: readonly number[]) => {
      const own = family(pids);
      for (const pid of rows.keys()) {
        if (own.has(pid) || !anyAgent(pid)) continue;
        const up = line(pid).slice(1);
        const at = up.findIndex((parent) => own.has(parent));
        // Claude Code's background host is started by whichever session came first, and runs the others' agents.
        if (at >= 0 && !up.slice(0, at).some((parent) => /^(?:daemon|(?:--)?bg-pty-host)$/.test(rows.get(parent)!.first) && rows.get(parent)!.program === "claude")) throw refuse("agent_working", "An agent it started still runs. Close it when that one is done.");
      }
    };
    /** Close the person's pane it runs in. "shared": another agent runs in that pane too, or nobody can tell, so the pane is not closed. */
    const closeItsPane = async (pids: readonly number[]): Promise<"closed" | "gone" | "refused" | "no_answer" | "shared"> => {
      const own = family(pids);
      if (there!.root === null || [...rows.keys()].some((pid) => !own.has(pid) && anyAgent(pid) && inItsPane(pid))) return "shared";
      return said!.kind === "herdr" ? deps.herdr.closePane(said as Extract<InboxSessionPlace, { kind: "herdr" }>) : deps.rex.closePane({ kind: "rex", session: (there as InboxPaneNow & { session: string }).session, block: block! });
    };
    /** End the processes; one that cannot be ended is said, never reported closed. */
    const endAll = (pids: readonly number[], words: string) => {
      if (pids.map((pid) => endProcess(pid)).includes(false)) throw refuse("close_failed", words);
    };

    // Started by the Inbox in the background: its own Stop. The person may have it open in a terminal besides
    // (`claude attach <ref>`, Claude Code's own list, or resumed there), and may be typing in it.
    if (launched?.in === "background") {
      const refs = [...ids, launched.ref].filter((id): id is string => !!id && id.length >= 6);
      const opened = [...rows].filter(([pid, row]) => pid !== process.pid && row.command.split(/[\s'"=]+/).some((word) => refs.includes(word))).map(([pid]) => pid);
      const viewers = opened.filter((pid) => ofHost(pid) && attaches(pid));
      if (said && viewers.length === 0 && named.length === 0) throw unsure();
      // The run its host keeps: nobody types in the hidden terminal Claude Code gives it.
      const hosted = [...new Set([...opened, ...named])].filter((pid) => !viewers.includes(pid) && line(pid).slice(1).some((parent) => parent === process.pid || (rows.get(parent)!.program === "claude" && HELPER.test(rows.get(parent)!.first))));
      await notTyping([...new Set([...opened, ...named])].filter((pid) => !hosted.includes(pid)));
      // A Claude Code in a terminal that names no session may show this one (picked from its list). With no session
      // file read at all, any of them would: then only the list itself.
      for (const pid of host === "claude-code" ? rows.keys() : []) {
        if (opened.includes(pid) || files.has(pid) || !ofHost(pid) || attaches(pid) || namesSession(rows.get(pid)!.command) || (files.size === 0 && rows.get(pid)!.first !== "agents")) continue;
        const at = await typedAt(pid);
        if (typeof at === "number" && now() - at < TYPED_WITHIN_MS) throw refuse("person_is_there", "The person is typing in a Claude Code that may show this agent. Nothing was closed.");
      }
      // Resumed in a terminal, it runs there on its own: the host's word and Stop are not about that one.
      const resumed: number[] = [];
      for (const pid of named) if (!hosted.includes(pid) && (await typedAt(pid)) != null) resumed.push(pid);
      // OpenCode's server names no session, so its run is not seen here: only the Inbox's own Open in Terminal says which
      // it is (`--server` shows that run, `--standalone` took it over). One started by hand is a second copy.
      const byHand = host === "opencode" && resumed.some((pid) => !/\s--(?:server|standalone)(?:[\s=]|$)/.test(rows.get(pid)!.command));
      if (resumed.length > 1 || byHand || (resumed.length > 0 && named.some((pid) => hosted.includes(pid)))) throw twice();
      if (resumed.length > 0) restKnown(agent, ids.map(deps.saysBusy), there);
      runsNoOther(named);
      stillAtRest();
      await deps.stop(started![0]);
      // Shown in a pane of the person's: that pane goes too.
      const shown = said ? [...viewers, ...resumed].filter(inItsPane) : [];
      const pane = shown.length > 0 ? await closeItsPane(shown) : null;
      const gone = pane === "closed" || pane === "gone";
      endAll(gone ? resumed.filter((pid) => !shown.includes(pid)) : resumed, "Its background run was stopped, but the one open in the person's terminal could not be ended.");
      const shell = resumed.some((pid) => !shown.includes(pid)) || (shown.length > 0 && !gone);
      return { closed: true, runs_in: runs, left: shell ? "shell" : "nothing", restarts: true };
    }

    restKnown(agent, ids.map(deps.busy), there);
    // In the tab the Inbox had Rex make for it: its own Stop, which closes that tab.
    const inOwnTab = launched?.in === "rex" && block !== null && block === launched.block && inPane.length > 0;
    // Where the person runs it. In a pane its own connection named, the agent there; with no word of where, or its tab
    // gone, the processes that are surely its own.
    const itsPane = inOwnTab || (!!there && !!said);
    if (itsPane ? inPane.length === 0 : named.length === 0) throw unsure();
    if (rest.waits && !inOwnTab) throw refuse("agent_waits_on_person", "Its agent waits on the person's answer, and their reply would not start it again. Nothing was closed.");
    const pids = itsPane ? inPane : named;
    if (named.length > 1) throw twice();
    // A Rex or Herdr pane says whether it is in front of the person (`inFront` above). Its terminal's last input does not:
    // Rex writes to every pane at once (all twelve idle panes on the owner's Mac read input within 13 s on 2026-12-18).
    if (!there) await notTyping(pids);
    runsNoOther(pids);
    stillAtRest();
    if (inOwnTab) {
      await deps.stop(started![0]);
      return { closed: true, runs_in: runs, left: "nothing", restarts: true };
    }
    const closed = itsPane ? await closeItsPane(pids) : null;
    if (closed === "refused" || closed === "no_answer") throw refuse("close_failed", `${app} did not close its pane.`);
    if (closed === "closed" || closed === "gone") return { closed: true, runs_in: runs, left: "nothing" };
    endAll(pids, "Its agent's process could not be ended.");
    return { closed: true, runs_in: runs, left: "shell" };
  };

  return { close };
}

export type InboxAgentClose = ReturnType<typeof createInboxAgentClose>;

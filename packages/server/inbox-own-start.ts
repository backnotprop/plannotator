/**
 * "Your own start command" (issue #4209): New message's "Starts in" offers each entry of config.json's `inboxStarts`
 * beside the background, Rex, T3 Code and Orca. On Send the thread is written to a fresh agent pairing made for that
 * thread alone, and the person's start command runs with the message, the thread, the project folder and the pairing in
 * its environment. Whatever it starts (on another machine, in a container) calls back with `plannotator inbox call` as
 * a paired cloud agent does (PLANNOTATOR_PAIRING), and answers in the thread. The Inbox knows nothing about where it
 * runs and holds no provider keys.
 *
 * The command runs without a shell: its argv is the list in config.json, and nothing the person wrote is ever put on
 * a command line. Its environment is the Inbox's own live one (`childEnv`) less every PLANNOTATOR_* name, plus the
 * variables below. Its agent is kept out of Settings → Cloud agents (`InboxCloudAgent.started`); its pairing reaches
 * that thread only (inbox-agent-door.ts `startedScope`), and ends on Stop, on archive, or when the command fails.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  INBOX_OWN_START_ARG_MAX,
  INBOX_OWN_START_ARGS_MAX,
  INBOX_OWN_START_NAME_MAX,
  INBOX_OWN_START_TIMEOUT_MS,
  INBOX_OWN_STARTS_MAX,
  inboxOwnStartName,
  inboxOwnStartNameOk,
  isInboxStartInOwn,
  type InboxLaunchAgent,
  type InboxOwnRunLink,
  type InboxRun,
  type InboxStartInOwn,
} from "@plannotator/core/inbox-types";
import { childEnv } from "@plannotator/shared/child-env";
import { inboxDir, InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { writeAgentFileAtomic } from "./agent-files";
import type { InboxCloudAgents } from "./inbox-cloud-agents";

/** One entry of `inboxStarts`, checked. */
export interface InboxOwnStartEntry {
  name: string;
  start: string[];
  stop: string[] | null;
}

/**
 * A message longer than this many bytes (UTF-8) is on stdin only (PLANNOTATOR_START_MESSAGE is left out): an
 * environment has a size limit (Linux: 128 KiB for one string).
 */
export const INBOX_OWN_START_ENV_MESSAGE_MAX = 100_000;

/** A start or stop command that has not exited this long after SIGTERM gets SIGKILL. */
export const INBOX_OWN_START_KILL_GRACE_MS = 5_000;

/** An ended start's record is kept this long (its thread's line reads it), then left out of own-starts.json. */
export const INBOX_OWN_START_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** The agents a Send may name for a start command: every agent New message can start. */
const OWN_START_AGENTS: Readonly<Record<InboxLaunchAgent, true>> = {
  "claude-code": true,
  pi: true,
  "oh-my-pi": true,
  codex: true,
  opencode: true,
  "mistral-vibe": true,
  antigravity: true,
  muse: true,
  grok: true,
  kiro: true,
  copilot: true,
  devin: true,
  droid: true,
  conductor: true,
};

/** SIGTERM now, SIGKILL after the grace if it still runs: a command that ignores SIGTERM can't run on. */
function killWithGrace(child: { kill: (signal?: number | NodeJS.Signals) => void; exitCode: number | null; signalCode: unknown }, graceMs: number) {
  child.kill("SIGTERM");
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, graceMs);
  (timer as { unref?: () => void }).unref?.();
}

const argvOf = (value: unknown, home: string): string[] | null => {
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.length === 0 || list.length > INBOX_OWN_START_ARGS_MAX) return null;
  if (!list.every((part) => typeof part === "string" && part !== "" && part.length <= INBOX_OWN_START_ARG_MAX && !part.includes("\u0000"))) return null;
  const [program, ...rest] = list as string[];
  // Only the program's own `~/` is the home folder; no other expansion of any kind.
  return [program!.startsWith("~/") ? join(home, program!.slice(2)) : program!, ...rest];
};

/**
 * config.json's `inboxStarts`, checked: a list of `{ name, start, stop? }`, each command a list of strings (or one
 * string, the program alone). A bad entry, a repeated name (any case) or one past the eighth is left out with a log
 * line, never refused as a whole and never a crash.
 */
export function readInboxStarts(value: unknown, log: (line: string) => void, home: string = homedir()): InboxOwnStartEntry[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    log("[inbox] config.json inboxStarts: expected a list of { name, start, stop }; ignored.");
    return [];
  }
  const entries: InboxOwnStartEntry[] = [];
  const names = new Set<string>();
  value.forEach((item, index) => {
    const skip = (why: string) => log(`[inbox] config.json inboxStarts[${index}]: ${why}; left out.`);
    if (!item || typeof item !== "object" || Array.isArray(item)) return skip("not an object");
    const raw = item as Record<string, unknown>;
    const name = typeof raw.name === "string" ? raw.name.replace(/\s+/g, " ").trim() : null;
    if (!inboxOwnStartNameOk(name)) return skip(`name: letters, digits, spaces, ".", "_" or "-", up to ${INBOX_OWN_START_NAME_MAX} characters`);
    if (names.has(name.toLowerCase())) return skip(`"${name}" is already listed`);
    const start = argvOf(raw.start, home);
    if (!start) return skip(`start: a list of strings (the program first), at most ${INBOX_OWN_START_ARGS_MAX}`);
    const stop = raw.stop === undefined || raw.stop === null ? null : argvOf(raw.stop, home);
    if (raw.stop !== undefined && raw.stop !== null && !stop) return skip(`stop: a list of strings (the program first), at most ${INBOX_OWN_START_ARGS_MAX}`);
    if (entries.length >= INBOX_OWN_STARTS_MAX) return skip(`at most ${INBOX_OWN_STARTS_MAX} entries`);
    names.add(name.toLowerCase());
    entries.push({ name, start, stop });
  });
  return entries;
}

/** One start, kept in `inbox/own-starts.json` so its line and its Stop outlive a restart. */
interface OwnStartRecord {
  id: string;
  thread_id: string;
  name: string;
  /** The agent its pairing names (`cloud.<hex>`): the thread's `to.session`. */
  session: string;
  agent: string;
  project: string;
  folder: string;
  link: Exclude<InboxOwnRunLink, "connected">;
  cause: string | null;
  /** The stop command as config.json said it at Send. */
  stop: string[] | null;
  started_at: string;
  ended_at?: string;
}

export const OWN_STARTS_FILE = "own-starts.json";

/** The words a start that never finished leaves after an Inbox restart. */
export const OWN_START_RESTARTED = "The Inbox restarted before its start command finished.";

/** The last line of stderr worth showing: trimmed, at most 300 characters. */
export function lastStderrLine(text: string): string | null {
  const line = text.split(/\r?\n/).map((part) => part.trim()).filter(Boolean).pop() ?? null;
  return line ? (line.length > 300 ? `${line.slice(0, 299)}…` : line) : null;
}

/** The environment a command gets: the live one less every PLANNOTATOR_* name, plus the start's own variables. */
export function ownStartEnv(vars: Record<string, string>): Record<string, string | undefined> {
  const env = childEnv();
  for (const key of Object.keys(env)) if (key.startsWith("PLANNOTATOR_")) delete env[key];
  return { ...env, ...vars };
}

export function createInboxOwnStarts(options: {
  dataDir: string;
  store: Pick<InboxStore, "project" | "thread">;
  cloudAgents: Pick<InboxCloudAgents, "pairStarted" | "startedFor" | "remove" | "agent" | "list">;
  entries: () => InboxOwnStartEntry[];
  onChange?: () => void;
  now?: () => Date;
  timeoutMs?: number;
  killGraceMs?: number;
  home?: string;
}) {
  const now = options.now ?? (() => new Date());
  const grace = options.killGraceMs ?? INBOX_OWN_START_KILL_GRACE_MS;
  const path = join(inboxDir(options.dataDir), OWN_STARTS_FILE);
  const children = new Map<string, { kill: () => void }>();
  let records: OwnStartRecord[] = (() => {
    try {
      const file = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { starts?: OwnStartRecord[] }) : null;
      const list = Array.isArray(file?.starts) ? file!.starts : [];
      const at = now();
      const kept = list.filter((record) => !record.ended_at || at.getTime() - Date.parse(record.ended_at) < INBOX_OWN_START_KEEP_MS);
      // A start whose command still ran when the Inbox stopped: nothing will say how it ended (`sweep` ends its pairing).
      const restarted = { link: "failed" as const, cause: OWN_START_RESTARTED, ended_at: at.toISOString() };
      return kept.map((record) => (record.link === "starting" ? { ...record, ...restarted } : record));
    } catch {
      return [];
    }
  })();
  const save = () => {
    mkdirSync(dirname(path), { recursive: true });
    writeAgentFileAtomic(path, `${JSON.stringify({ v: 1, starts: records }, null, 2)}\n`, 0o600);
    options.onChange?.();
  };
  const update = (id: string, change: Partial<OwnStartRecord>) => {
    records = records.map((record) => (record.id === id ? { ...record, ...change } : record));
    save();
  };
  const isOpen = (record: OwnStartRecord) => record.link === "starting" || record.link === "waiting";
  const entry = (name: string) => options.entries().find((candidate) => candidate.name === name) ?? null;
  const varsOf = (record: OwnStartRecord, message: string | null, pairing: string | null): Record<string, string> => ({
    PLANNOTATOR_START_ID: record.id,
    PLANNOTATOR_START_NAME: record.name,
    PLANNOTATOR_START_AGENT: record.agent,
    PLANNOTATOR_START_THREAD: record.thread_id,
    PLANNOTATOR_START_PROJECT: record.folder,
    ...(message !== null && Buffer.byteLength(message, "utf8") <= INBOX_OWN_START_ENV_MESSAGE_MAX ? { PLANNOTATOR_START_MESSAGE: message } : {}),
    ...(pairing ? { PLANNOTATOR_PAIRING: pairing } : {}),
  });
  const cwdOf = (record: OwnStartRecord) => (existsSync(record.folder) ? record.folder : (options.home ?? homedir()));
  /** The pairing ends: its agent and device go (the agent door refuses it from then on). */
  const endPairing = (record: OwnStartRecord) => void options.cloudAgents.remove(record.session);

  const runStart = (record: OwnStartRecord, argv: string[], message: string, pairing: string) => {
    let child: ReturnType<typeof Bun.spawn>;
    try {
      child = Bun.spawn(argv, {
        cwd: cwdOf(record),
        env: ownStartEnv(varsOf(record, message, pairing)),
        stdin: new Blob([message]),
        stdout: "ignore",
        stderr: "pipe",
        windowsHide: true,
      });
    } catch {
      endPairing(record);
      update(record.id, { link: "failed", cause: `Could not run ${argv[0]}.`, ended_at: now().toISOString() });
      return;
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killWithGrace(child, grace);
    }, options.timeoutMs ?? INBOX_OWN_START_TIMEOUT_MS);
    children.set(record.id, { kill: () => killWithGrace(child, grace) });
    // Its stderr, the last 8 KB: read until it exits (a process it left running may keep the pipe open, so not past that).
    let stderr = "";
    const reader = (child.stderr as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const reading = (async () => {
      for (;;) {
        const chunk = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (chunk.done) return;
        stderr = (stderr + decoder.decode(chunk.value, { stream: true })).slice(-8192);
      }
    })();
    void (async () => {
      const code = await child.exited;
      await Promise.race([reading, new Promise((done) => setTimeout(done, 300))]);
      void reader.cancel().catch(() => {});
      clearTimeout(timer);
      children.delete(record.id);
      const current = records.find((candidate) => candidate.id === record.id);
      if (!current || current.link !== "starting") return; // stopped or archived meanwhile
      if (code === 0 && !timedOut) return update(record.id, { link: "waiting" });
      endPairing(record);
      const minutes = Math.max(1, Math.round((options.timeoutMs ?? INBOX_OWN_START_TIMEOUT_MS) / 60_000));
      const cause = timedOut ? `Its start command did not finish in ${minutes} min.` : lastStderrLine(stderr);
      update(record.id, { link: "failed", cause, ended_at: now().toISOString() });
    })();
  };

  /** The stop command, in the background (Stop answers at once); its end is awaited by tests only. */
  const stopping = new Set<Promise<void>>();
  const runStop = (record: OwnStartRecord) => {
    if (!record.stop) return;
    const argv = record.stop;
    const run = (async () => {
      try {
        const env = ownStartEnv(varsOf(record, null, null));
        const child = Bun.spawn(argv, { cwd: cwdOf(record), env, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
        const timer = setTimeout(() => killWithGrace(child, grace), 60_000);
        await child.exited;
        clearTimeout(timer);
      } catch {
        // A stop command that can't run: the pairing still ends, and the line says Stopped.
      }
    })();
    stopping.add(run);
    void run.finally(() => stopping.delete(run));
  };

  const end = (record: OwnStartRecord) => {
    children.get(record.id)?.kill();
    endPairing(record);
    if (isOpen(record)) {
      update(record.id, { link: "stopped", ended_at: now().toISOString() });
      runStop(record);
    }
  };

  const runOf = (threadId: string): InboxRun | undefined => {
    const record = [...records].reverse().find((candidate) => candidate.thread_id === threadId);
    if (!record) return undefined;
    const connected = isOpen(record) && !!options.cloudAgents.agent(record.session)?.connected_at;
    const link: InboxOwnRunLink = connected ? "connected" : record.link;
    return {
      state: link === "failed" ? "failed" : link === "stopped" ? "stopped" : link === "connected" ? "working" : "starting",
      launch_id: record.id,
      agent: record.agent as InboxLaunchAgent,
      project: record.project,
      folder: record.folder,
      since: record.ended_at ?? record.started_at,
      again: false,
      stopped_by_person: link === "stopped",
      cause: link === "failed" ? record.cause : null,
      untrusted: false,
      no_retry: true,
      attach_command: null,
      own: { name: record.name, link, stop_command: !!record.stop },
    };
  };

  return {
    /** New message's entries (the launch block's `start_in.own`). */
    composeOwn: (): { id: InboxStartInOwn; name: string }[] => options.entries().map((e) => ({ id: `own:${e.name}` as InboxStartInOwn, name: e.name })),

    /** A Send's `to.launch` naming an entry (`start_in: "own:<name>"`), checked before anything is written; else null. */
    target(to: unknown): { entry: InboxOwnStartEntry; agent: InboxLaunchAgent; project_id: string } | null {
      const launch = to && typeof to === "object" && "launch" in to ? ((to as { launch: unknown }).launch as Record<string, unknown> | null) : null;
      if (!launch || typeof launch !== "object" || !isInboxStartInOwn(launch.start_in)) return null;
      const name = inboxOwnStartName(launch.start_in);
      const found = entry(name);
      if (!found) throw new InboxError("agent_unavailable", `${name} isn't set up any more. Nothing was sent.`, { field: "to.launch.start_in" });
      // New message offers an entry only for a project To (a scratch, new or cloned folder has none).
      if (typeof launch.project_id !== "string" || !options.store.project(launch.project_id)) {
        throw new InboxError("validation_error", `${name} starts in a project. Pick one, then Send again. Nothing was sent.`, { field: "to.launch" });
      }
      const agent = launch.agent;
      if (typeof agent !== "string" || !Object.hasOwn(OWN_START_AGENTS, agent)) {
        throw new InboxError("validation_error", "Pick an agent, then Send again. Nothing was sent.", { field: "to.launch.agent" });
      }
      return { entry: found, agent: agent as InboxLaunchAgent, project_id: launch.project_id };
    },

    /** Before the thread is written: the pairing its agent will call in with. None (this Inbox can't pair yet): refused. */
    async prepare(target: { entry: InboxOwnStartEntry }) {
      const paired = await options.cloudAgents.pairStarted(target.entry.name);
      if (paired.pairing) return { agent: paired.agent, pairing: paired.pairing };
      void options.cloudAgents.remove(paired.agent.session);
      throw new InboxError("agent_unavailable", `${target.entry.name} can't start yet. Try again in a moment. Nothing was sent.`, { field: "to.launch.start_in" });
    },

    /** The thread was not written: its pairing goes. */
    abandon: (session: string) => void options.cloudAgents.remove(session),

    /** The thread is written: the command runs now (the Send's answer does not wait for it). */
    begin(input: { thread_id: string; message: string; agent: string; entry: InboxOwnStartEntry; session: string; pairing: string; project_id: string }): string {
      const project = options.store.project(input.project_id);
      options.cloudAgents.startedFor(input.session, input.thread_id, input.project_id);
      const record: OwnStartRecord = {
        id: `own_${randomBytes(8).toString("hex")}`,
        thread_id: input.thread_id,
        name: input.entry.name,
        session: input.session,
        agent: input.agent,
        project: project?.name ?? "",
        folder: project?.root ?? "",
        link: "starting",
        cause: null,
        stop: input.entry.stop,
        started_at: now().toISOString(),
      };
      records = [...records, record];
      save();
      runStart(record, input.entry.start, input.message, input.pairing);
      return record.id;
    },

    /** The thread read's `run` for a thread an own start began; undefined for any other thread. */
    runOf,

    /**
     * Stop on the run line: the start command (if it still runs) is ended, the pairing ends, and the line says Stopped
     * at once; the stop command runs in the background.
     */
    stop(id: string): InboxRun | null {
      const record = records.find((candidate) => candidate.id === id);
      if (!record) throw new InboxError("launch_not_found", "That start has already ended.");
      end(record);
      return runOf(record.thread_id) ?? null;
    },

    /** The thread was archived or deleted (or its project): its start ends as on Stop. */
    threadEnded(threadId: string): void {
      for (const record of records.filter((candidate) => candidate.thread_id === threadId)) end(record);
    },

    /** A thread or a project was deleted: every open start whose thread is gone ends as on Stop. */
    threadsGone(): void {
      for (const record of records.filter((candidate) => isOpen(candidate) && !options.store.thread(candidate.thread_id))) end(record);
    },

    /** Whether a start of this thread still runs or waits (archive ends it). */
    openFor: (threadId: string) => records.some((record) => record.thread_id === threadId && isOpen(record)),

    /** Every start still open (tests). */
    open: () => records.filter(isOpen).map((record) => record.id),

    /**
     * Once at startup, after the cloud wake exists: every pairing an own start made whose start is not open ends (a
     * start the restart turned failed, a Send refused before its thread was written). Nothing can stop it otherwise.
     */
    sweep(): void {
      const open = new Set(records.filter(isOpen).map((record) => record.session));
      for (const agent of options.cloudAgents.list()) if (agent.started && !open.has(agent.session)) void options.cloudAgents.remove(agent.session);
    },

    /** The Inbox stops: every start command still running is killed (the restart's sweep ends its pairing). */
    close(): void {
      for (const child of children.values()) child.kill();
      children.clear();
    },

    /** Tests: the stop commands still running, awaited. */
    settled: async (): Promise<void> => void (await Promise.all([...stopping])),
  };
}

export type InboxOwnStarts = ReturnType<typeof createInboxOwnStarts>;

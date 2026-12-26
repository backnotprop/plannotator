/**
 * Inbox hooks: what happens in the Inbox, handed to a command or a URL the person names in `hooks.json`
 * (`~/.plannotator/hooks.json`, the data folder's). docs/agent-guides/inbox-hooks.md has the format and the events.
 *
 * One dispatcher per Inbox, on the store's own lines (`store.subscribe`), so an event fires once, on the machine that
 * holds the thread: a linked machine's window acting on it writes on that machine, and that machine's hooks run.
 * The file is read from disk only, never from an API, and read again when it changes: no restart.
 *
 * Nothing here can hold up or undo a write: a command runs in the background with a time limit; a URL is tried a few
 * times with a pause between. Each hook runs its events one after another, in seq order.
 */

import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { displayInboxSubject, type InboxAuthor, type InboxLine, type InboxQuestionRecord } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";

export const INBOX_HOOKS_FILE = "hooks.json";

export const INBOX_HOOK_EVENTS = [
  "thread.created",
  "thread.archived",
  "thread.unarchived",
  "message.received",
  "question.answered",
  "action.done",
  "session.ended",
] as const;
export type InboxHookEventName = (typeof INBOX_HOOK_EVENTS)[number];

/** How long a command may run before it is ended, and how long one try of a URL may take. */
export const INBOX_HOOK_TIMEOUT_MS = 10_000;
/** The pauses before a URL's second, third and fourth try. */
export const INBOX_HOOK_RETRY_MS = [1_000, 5_000, 25_000] as const;
/** How often the sessions are looked at for `session.ended` (only while a hook listens for it). */
export const INBOX_HOOK_PRESENCE_MS = 2_000;

export type InboxHookAuthor = { kind: "person" } | { kind: "agent"; host: string | null; session: string | null; name: string | null };

/** What a command reads on stdin and a URL gets as its body. */
export interface InboxHookEvent {
  v: 1;
  /** Unique per event: `<seq>:<event>:<message id or thread id>` (`session.ended` adds `:<session>`). */
  id: string;
  event: InboxHookEventName;
  /** The store line it came from (the event stream's cursor: `/api/inbox/events?cursor=`). `session.ended`: the store's seq when it was noticed. */
  seq: number;
  at: string;
  /** The machine that holds the thread: this Inbox (its id is the one linked machines know it by). */
  machine: { id: string | null; name: string };
  project: { id: string; name: string } | null;
  thread_id: string;
  /** The thread's page in the Inbox window, when the Inbox knows its address. */
  url: string | null;
  message_id?: string;
  author?: InboxHookAuthor;
  data: Record<string, unknown>;
}

export type InboxHookEventDraft = Omit<InboxHookEvent, "v" | "id" | "machine" | "url">;

export type InboxHook =
  | { on: readonly string[]; command: string }
  | { on: readonly string[]; url: string; secret_env?: string };

const authorOf = (author: InboxAuthor): InboxHookAuthor =>
  author.kind === "person" ? { kind: "person" } : { kind: "agent", host: author.host, session: author.session, name: author.name };

const projectOf = (store: InboxStore, id: string): InboxHookEvent["project"] => {
  const project = store.project(id);
  return project ? { id: project.id, name: project.name } : null;
};

const threadSubjectOf = (store: InboxStore, threadId: string): string | null => {
  const root = store.message(threadId);
  if (!root) return null;
  return root.thread_name ?? (root.subject ? displayInboxSubject(root.subject) : null);
};

/**
 * The events one store line makes (most make none). `previous`: a question line's record before it (the store's
 * listener hands it), which tells a Send or a mark from any other rewrite of the record.
 */
export function inboxHookEventsOf(store: InboxStore, line: InboxLine, previous?: InboxQuestionRecord): InboxHookEventDraft[] {
  if (line.kind === "message") {
    const record = line.record;
    // A swarm's ghost thread is never a thread the person sees, and a moved note is never listed.
    if (store.ghostParentOf(record.thread_id) || record.moved_note) return [];
    const base = { seq: line.seq, at: line.at, project: projectOf(store, record.project_id), thread_id: record.thread_id };
    const out: InboxHookEventDraft[] = [];
    const root = record.id === record.thread_id;
    // The line that tells people of the message: its first, or the one that let a held alert go.
    if (store.alertsOn(line)) {
      const subject = record.subject ? displayInboxSubject(record.subject) : null;
      if (root) out.push({ ...base, event: "thread.created", message_id: record.id, author: authorOf(record.author), data: { subject: threadSubjectOf(store, record.id) ?? subject } });
      out.push({
        ...base,
        event: "message.received",
        message_id: record.id,
        author: authorOf(record.author),
        data: { subject, body: record.body, reply_to: record.reply_to, thread_subject: threadSubjectOf(store, record.thread_id) },
      });
    }
    // Archive and Unarchive rewrite the root: the store keeps the seq of the line that did it.
    if (root && store.archiveSeq(record.id) === line.seq) out.push({ ...base, event: "thread.archived", data: { subject: threadSubjectOf(store, record.id) } });
    if (root && store.unarchiveSeq(record.id) === line.seq) out.push({ ...base, event: "thread.unarchived", data: { subject: threadSubjectOf(store, record.id) } });
    return out;
  }
  if (line.kind === "question") {
    const record = line.record;
    const thread = store.threadOfMessage(record.message_id);
    if (!thread || store.ghostParentOf(thread)) return [];
    const base = { seq: line.seq, at: line.at, project: projectOf(store, record.project_id), thread_id: thread, message_id: record.message_id };
    const question = { question_id: record.id, key: record.key, prompt: record.prompt };
    // Sent: the person's answer (or their mark on an action item) went to the agent in a reply.
    const sent = record.sent_reply_id !== null && record.sent_reply_id !== (previous?.sent_reply_id ?? null) && record.revision > 0 && record.sent_revision === record.revision;
    if (record.kind === "action") {
      const result = record.action_result ?? null;
      if (!result) return [];
      const byAgent = result.by === "agent" && previous?.action_result?.by !== "agent";
      if (!byAgent && !(sent && result.by === "person")) return [];
      const agentMessage = byAgent && result.message_id ? store.message(result.message_id) : null;
      const author: InboxHookAuthor = byAgent ? (agentMessage ? authorOf(agentMessage.author) : { kind: "agent", host: null, session: null, name: null }) : { kind: "person" };
      return [{ ...base, event: "action.done", author, data: { ...question, outcome: result.outcome, note: result.note, by: result.by, reply_id: byAgent ? null : record.sent_reply_id } }];
    }
    if (!sent || record.answer === null) return [];
    return [{ ...base, event: "question.answered", author: { kind: "person" }, data: { ...question, answer: record.answer, reply_id: record.sent_reply_id } }];
  }
  return [];
}

/** `hooks.json` read and checked: the hooks it names, and a line for each entry it could not take. */
export function parseInboxHooks(text: string): { hooks: InboxHook[]; problems: string[] } {
  const problems: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { hooks: [], problems: ["not valid JSON"] };
  }
  const list = (parsed as { hooks?: unknown } | null)?.hooks;
  if (!Array.isArray(list)) return { hooks: [], problems: ['no "hooks" list'] };
  const hooks: InboxHook[] = [];
  list.forEach((entry: unknown, index) => {
    const e = entry as Record<string, unknown> | null;
    const on = Array.isArray(e?.on) ? (e!.on as unknown[]).filter((name): name is string => typeof name === "string") : [];
    const unknown = on.filter((name) => name !== "*" && !(INBOX_HOOK_EVENTS as readonly string[]).includes(name));
    if (unknown.length > 0) problems.push(`hook ${index + 1}: unknown event ${unknown.join(", ")}`);
    const known = on.filter((name) => !unknown.includes(name));
    if (known.length === 0) return void problems.push(`hook ${index + 1}: "on" names no event`);
    if (typeof e?.command === "string" && e.command.trim()) return void hooks.push({ on: known, command: e.command });
    if (typeof e?.url === "string") {
      let url: URL | null = null;
      try {
        url = new URL(e.url);
      } catch {
        url = null;
      }
      if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return void problems.push(`hook ${index + 1}: "url" is not an http(s) address`);
      const secret = typeof e.secret_env === "string" && e.secret_env.trim() ? { secret_env: e.secret_env.trim() } : {};
      return void hooks.push({ on: known, url: url.href, ...secret });
    }
    problems.push(`hook ${index + 1}: needs a "command" or a "url"`);
  });
  return { hooks, problems };
}

const listens = (hook: InboxHook, event: InboxHookEventName) => hook.on.includes("*") || hook.on.includes(event);

/** `sha256=<hex>`: the HMAC-SHA256 of the exact body with the secret, as `X-Plannotator-Signature` carries it. */
export function inboxHookSignature(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

const KILL_AFTER_MS = 2_000;

/** Run one command with the event on stdin; resolves when it ends or is ended (never rejects). */
export function runInboxHookCommand(command: string, event: InboxHookEvent, body: string, options: { timeoutMs?: number; env?: NodeJS.ProcessEnv; cwd?: string } = {}): Promise<{ code: number | null; timedOut: boolean; error?: string }> {
  const group = process.platform !== "win32";
  return new Promise((resolveEnd) => {
    let child: ReturnType<typeof spawn>;
    try {
      // Its own process group, so the time limit ends what the command started too.
      child = spawn(command, { cwd: options.cwd ?? homedir(), env: { ...(options.env ?? process.env), PLANNOTATOR_EVENT: event.event }, stdio: ["pipe", "ignore", "ignore"], shell: true, detached: group, windowsHide: true });
    } catch (error) {
      return resolveEnd({ code: null, timedOut: false, error: error instanceof Error ? error.message : String(error) });
    }
    let timedOut = false;
    let done = false;
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (group && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // Gone already.
      }
    };
    const timers: ReturnType<typeof setTimeout>[] = [];
    const settle = (result: { code: number | null; timedOut: boolean; error?: string }) => {
      if (done) return;
      done = true;
      for (const timer of timers) clearTimeout(timer);
      resolveEnd(result);
    };
    timers.push(
      setTimeout(() => {
        timedOut = true;
        kill("SIGTERM");
        timers.push(setTimeout(() => kill("SIGKILL"), KILL_AFTER_MS));
        // One that never reports its end is not waited on for ever.
        timers.push(setTimeout(() => settle({ code: null, timedOut: true }), KILL_AFTER_MS * 2));
      }, options.timeoutMs ?? INBOX_HOOK_TIMEOUT_MS),
    );
    child.on("error", (error) => settle({ code: null, timedOut, error: error.message }));
    child.on("close", (code) => settle({ code, timedOut }));
    // The command may end without reading its stdin.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(body);
  });
}

/** POST one event, with retries; resolves with the last answer (never rejects). */
export async function postInboxHook(
  hook: { url: string; secret_env?: string },
  event: InboxHookEvent,
  body: string,
  options: { fetch?: typeof fetch; timeoutMs?: number; retryMs?: readonly number[]; env?: NodeJS.ProcessEnv; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ ok: boolean; status: number | null; tries: number; error?: string }> {
  const send = options.fetch ?? fetch;
  const env = options.env ?? process.env;
  const secret = hook.secret_env ? env[hook.secret_env] : undefined;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "Plannotator-Inbox-Hooks",
    "X-Plannotator-Event": event.event,
    "X-Plannotator-Delivery": event.id,
    ...(secret ? { "X-Plannotator-Signature": inboxHookSignature(secret, body) } : {}),
  };
  const pauses = options.retryMs ?? INBOX_HOOK_RETRY_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((next) => setTimeout(next, ms)));
  let last: { ok: boolean; status: number | null; tries: number; error?: string } = { ok: false, status: null, tries: 0 };
  for (let attempt = 0; attempt <= pauses.length; attempt++) {
    if (attempt > 0) await sleep(pauses[attempt - 1]!);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? INBOX_HOOK_TIMEOUT_MS);
    try {
      // A redirect is an answer, never followed: the body and its signature go only where the person said.
      const response = await send(hook.url, { method: "POST", headers, body, redirect: "manual", signal: controller.signal });
      await response.body?.cancel().catch(() => undefined);
      last = { ok: response.status >= 200 && response.status < 300, status: response.status, tries: attempt + 1 };
      // Only a server error or "too many" is worth another try; any other answer is final.
      if (last.ok || (response.status < 500 && response.status !== 429 && response.status !== 408)) return last;
    } catch (error) {
      last = { ok: false, status: null, tries: attempt + 1, error: controller.signal.aborted ? "timed out" : error instanceof Error ? error.message : String(error) };
    } finally {
      clearTimeout(timer);
    }
  }
  return last;
}

export interface InboxHooksOptions {
  store: InboxStore;
  dataDir: string;
  /** This Inbox: its id (`machines.json`'s self id, null before it has one) and its computer's name. */
  machine: () => { id: string | null; name: string };
  threadUrl?: (threadId: string) => string | null;
  /** The sessions there now (`presentSessions`): one that leaves the list has ended. */
  presentSessions?: () => readonly string[];
  log?: (line: string) => void;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  retryMs?: readonly number[];
  presenceMs?: number;
}

export interface InboxHooks {
  /** Waits until every event handed so far has run (tests). */
  idle(): Promise<void>;
  /** Looks at the sessions once now (tests; the timer does it every `presenceMs`). */
  lookAtSessions(): void;
  stop(): void;
}

export function createInboxHooks(options: InboxHooksOptions): InboxHooks {
  const { store } = options;
  const path = join(options.dataDir, INBOX_HOOKS_FILE);
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  let read: { key: string; hooks: InboxHook[] } = { key: "", hooks: [] };
  let checkedAt = 0;
  /** The file, read again when its size or time changes; looked at most every 250 ms so a burst of lines costs one stat. */
  const hooks = (): InboxHook[] => {
    const now = Date.now();
    if (now - checkedAt < 250) return read.hooks;
    checkedAt = now;
    let key = "";
    try {
      const stat = statSync(path);
      key = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      key = "";
    }
    if (key === read.key) return read.hooks;
    if (!key) {
      read = { key, hooks: [] };
      return read.hooks;
    }
    let text = "";
    try {
      text = readFileSync(path, "utf8");
    } catch {
      text = "";
    }
    const parsed = parseInboxHooks(text);
    for (const problem of parsed.problems) log(`inbox hooks: ${path}: ${problem}`);
    read = { key, hooks: parsed.hooks };
    return read.hooks;
  };

  /** One queue per hook (by its place and target), so each hook's events run in order. */
  const queues = new Map<string, Promise<void>>();
  const pending = new Set<Promise<void>>();
  let stopped = false;

  const deliver = (hook: InboxHook, event: InboxHookEvent) => {
    const body = JSON.stringify(event);
    const key = "command" in hook ? `command:${hook.command}` : `url:${hook.url}`;
    const run = async () => {
      if (stopped) return;
      if ("command" in hook) {
        const end = await runInboxHookCommand(hook.command, event, body, { timeoutMs: options.timeoutMs, env: options.env });
        if (end.timedOut) log(`inbox hooks: ${event.event} ${event.id}: the command ran past ${(options.timeoutMs ?? INBOX_HOOK_TIMEOUT_MS) / 1000}s and was ended`);
        else if (end.error) log(`inbox hooks: ${event.event} ${event.id}: the command did not start: ${end.error}`);
        else if (end.code !== 0) log(`inbox hooks: ${event.event} ${event.id}: the command exited ${end.code}`);
        return;
      }
      const sent = await postInboxHook(hook, event, body, { fetch: options.fetch, timeoutMs: options.timeoutMs, retryMs: options.retryMs, env: options.env });
      if (!sent.ok) log(`inbox hooks: ${event.event} ${event.id}: ${new URL(hook.url).host} answered ${sent.status ?? sent.error ?? "nothing"} after ${sent.tries} ${sent.tries === 1 ? "try" : "tries"}`);
    };
    const next = (queues.get(key) ?? Promise.resolve()).then(run).catch(() => undefined);
    queues.set(key, next);
    pending.add(next);
    void next.finally(() => {
      pending.delete(next);
      if (queues.get(key) === next) queues.delete(key);
    });
  };

  const dispatch = (drafts: readonly InboxHookEventDraft[], all: readonly InboxHook[]) => {
    const machine = options.machine();
    for (const draft of drafts) {
      const event: InboxHookEvent = { v: 1, id: `${draft.seq}:${draft.event}:${draft.message_id ?? draft.thread_id}${draft.event === "session.ended" ? `:${String(draft.data.session)}` : ""}`, ...draft, machine, url: options.threadUrl?.(draft.thread_id) ?? null };
      for (const hook of all) if (listens(hook, event.event)) deliver(hook, event);
    }
  };

  const unsubscribe = store.subscribe((line, previous) => {
    if (line.kind !== "message" && line.kind !== "question") return;
    const all = hooks();
    if (all.length === 0) return;
    dispatch(inboxHookEventsOf(store, line, previous), all);
  });

  // session.ended: the sessions there now, against those there at the last look. Only while a hook listens for it.
  let there: Set<string> | null = null;
  const lookAtSessions = () => {
    if (!options.presentSessions) return;
    const all = hooks().filter((hook) => listens(hook, "session.ended"));
    if (all.length === 0) {
      there = null;
      return;
    }
    const now = new Set(options.presentSessions());
    const before = there;
    there = now;
    if (!before) return;
    const drafts: InboxHookEventDraft[] = [];
    const seq = store.cursor();
    const at = new Date().toISOString();
    for (const session of before) {
      if (now.has(session)) continue;
      // Each open thread it was the one to answer in, so a script can tell which conversations went quiet.
      for (const threadId of store.sessionThreads((s) => s === session)) {
        const root = store.message(threadId);
        if (!root || root.resolved_at !== null || store.ghostParentOf(threadId)) continue;
        const owner = store.threadOwner(threadId);
        if (owner?.session !== session) continue;
        drafts.push({ seq, at, event: "session.ended", project: projectOf(store, root.project_id), thread_id: threadId, author: { kind: "agent", host: owner.host, session, name: null }, data: { session, host: owner.host, thread_subject: threadSubjectOf(store, threadId) } });
      }
    }
    if (drafts.length > 0) dispatch(drafts, all);
  };
  const presence = options.presentSessions ? setInterval(lookAtSessions, options.presenceMs ?? INBOX_HOOK_PRESENCE_MS) : null;
  presence?.unref?.();

  return {
    idle: async () => {
      while (pending.size > 0) await Promise.all([...pending]);
    },
    lookAtSessions,
    stop: () => {
      stopped = true;
      unsubscribe();
      if (presence) clearInterval(presence);
    },
  };
}

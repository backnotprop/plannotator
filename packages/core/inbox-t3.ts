/**
 * The T3 Code wake's pure parts (packages/server/inbox-t3-wake.ts runs it).
 *
 * T3 Code runs agents (Claude through the Agent SDK, where the Claude Code
 * mod stands down) and sets T3CODE_THREAD_ID in every process an agent
 * starts, its MCP servers included. The stdio shim sends as that thread, and
 * the Inbox puts the person's reply into it through T3's own MCP API, so it
 * shows in T3 as a turn like anything the person typed.
 */

/** The host id a T3 Code thread is recorded under. */
export const INBOX_T3_HOST = "t3";

/** How the person sees a T3 Code thread. */
export const INBOX_T3_NAME = "T3 Code";

/** The variable T3 Code sets in every process an agent of the thread starts. */
export const INBOX_T3_THREAD_ENV = "T3CODE_THREAD_ID";

/**
 * A T3 Code thread id. A thread made in the app is a UUID; T3 derives every
 * other thread's id from what made it, so a retry makes the same thread:
 * `mcp:<uuid>` and `mcp:launch:<sha-256 hex>` (an agent's t3_thread_launch),
 * `mcp:<uuid>:fork`, `import:<provider>:<session>` (an imported session),
 * `thread:mcp:<namespace>:<request>:<n>` (create_threads),
 * `thread:project:<project>:<uuid>` (a scheduled task's run),
 * `thread:delegated-task:<command>`, `thread:subagent:<16 hex>` and
 * `thread:provider:<driver>:native-thread:<native id>` (T3's IdAllocator:
 * each part `encodeURIComponent`ed, joined with `:`). T3 takes a send into
 * any of them, so each is the thread. The characters are those parts' (what
 * `encodeURIComponent` leaves, `%`, `:`); a short plain word passes too, as
 * T3's own rule takes any. An encoded request id of up to 256 characters
 * makes a create_threads id run past 2,000, hence the bound.
 */
const T3_THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9._~%:!*'()-]{0,4095}$/;

/** A T3 thread id that a shell command line carries as it is: none of the quoting characters `encodeURIComponent` leaves. */
const T3_THREAD_ID_PLAIN = /^[A-Za-z0-9][A-Za-z0-9._~%:-]{0,4095}$/;

export function isT3ThreadId(value: unknown): value is string {
  // Never a launch's placeholder (`launch:<id>`, the session a T3 Code launch is addressed to until T3 names its
  // thread): no T3 id has that form, and a wake that took it would send the first turn to a thread that isn't there.
  return typeof value === "string" && T3_THREAD_ID.test(value) && !value.startsWith("launch:");
}

/** Whether a T3 thread id can go into a command line (`--session t3:<id>`) unquoted. */
export function isPlainT3ThreadId(value: unknown): value is string {
  return typeof value === "string" && T3_THREAD_ID_PLAIN.test(value);
}

/**
 * Why the T3 wake cannot put a person's reply into its T3 thread now, as the
 * thread's own machine knows it (`InboxMessage.t3_wait`): no sign-in is saved
 * (`sign_in`), T3 refused the saved one as lapsed or revoked
 * (`sign_in_again`), its mode does not cover the thread (`access`), or T3
 * does not answer (`closed`). It never carries the grant or its URL. A window
 * draws no reason it does not know, and 0.29.56 and older throw on one: a new
 * one goes in a field of its own, as `t3_queued` does.
 */
export type InboxT3WaitReason = "sign_in" | "sign_in_again" | "access" | "closed";

/** What a reply waits on in T3 Code: a reason T3 did not get it, or `queued`: T3 has it, behind the thread's running turn (`t3_queued`). */
export type InboxT3Wait = InboxT3WaitReason | "queued";

export const INBOX_T3_WAIT_REASONS: readonly InboxT3WaitReason[] = ["sign_in", "sign_in_again", "access", "closed"];

export function isInboxT3WaitReason(value: unknown): value is InboxT3WaitReason {
  return typeof value === "string" && (INBOX_T3_WAIT_REASONS as readonly string[]).includes(value);
}

/** What a wake says of a reply it sent or could not: what it waits on, or `removed`: taken out of T3's queue there, so its agent reads it with the thread (`t3_removed`). */
export type InboxT3Held = InboxT3Wait | "removed";

/** The fields a reply, or its tag for one session, keeps of that. */
export function inboxT3HeldFields(held: InboxT3Held | null): { t3_wait?: InboxT3WaitReason; t3_queued?: true; t3_removed?: true } {
  if (held === null) return {};
  return held === "queued" ? { t3_queued: true } : held === "removed" ? { t3_removed: true } : { t3_wait: held };
}

export function inboxT3HeldOf(item: { t3_wait?: unknown; t3_queued?: unknown; t3_removed?: unknown }): InboxT3Held | null {
  return item.t3_removed === true ? "removed" : inboxT3WaitOf(item);
}

/** A reply, or its tag, with none of that: the one way it goes. */
export function withoutT3Held<T extends { t3_wait?: unknown; t3_queued?: unknown; t3_removed?: unknown }>(item: T): T {
  if (item.t3_wait === undefined && item.t3_queued === undefined && item.t3_removed === undefined) return item;
  const { t3_wait: _wait, t3_queued: _queued, t3_removed: _removed, ...rest } = item;
  return rest as T;
}

/** What a reply (or its row) says it waits on in T3 Code; null for nothing, or a reason this version does not know. */
export function inboxT3WaitOf(item: { t3_wait?: unknown; t3_queued?: unknown }): InboxT3Wait | null {
  if (item.t3_queued === true) return "queued";
  return isInboxT3WaitReason(item.t3_wait) ? item.t3_wait : null;
}

/** The sign-in command (`plannotator t3 --help`); the URL is T3's Copy MCP URL. */
export const INBOX_T3_LOGIN_COMMAND = "plannotator t3 login --url <T3 MCP URL>";

/** In T3, where the URL the sign-in command takes is. */
export const INBOX_T3_URL_WHERE = "In T3: Settings → Environments, the environment's menu, Copy MCP URL.";

/** The sign-in fix in words, before its command: the waiting line's and Settings → Agents' T3 Code row's. */
export const INBOX_T3_SIGN_IN_TEXT = "Sign in to T3 once and replies go in by themselves:";

/**
 * T3 Code on this machine, for Settings → Agents (`InboxAgentsModel.t3`):
 * `local`, its `t3` command can send a reply here (not on Windows); `open`, a
 * T3 server runs now; `sign_in`, the saved sign-ins as the T3 wake knows them
 * (`ran_out`: T3 refused one). Never a token, URL or epoch.
 */
export interface InboxT3Status {
  local: boolean;
  open: boolean;
  sign_in: "none" | "ok" | "read_only" | "ran_out";
}

/**
 * The line under a reply that waits on T3, and the command to copy beside it.
 * Proposed words: the owner approves them word for word before release.
 */
export function inboxT3WaitLine(reason: InboxT3Wait): { text: string; command: string | null } {
  switch (reason) {
    case "sign_in":
      return { text: `Waiting for T3 Code. ${INBOX_T3_SIGN_IN_TEXT}`, command: INBOX_T3_LOGIN_COMMAND };
    case "sign_in_again":
      return { text: "Waiting for T3 Code. Your T3 sign-in ran out. Sign in again and this goes in by itself:", command: INBOX_T3_LOGIN_COMMAND };
    case "access":
      return { text: "Waiting for T3 Code. Your T3 sign-in can't send into this thread. Sign in again and choose at least the thread's mode:", command: INBOX_T3_LOGIN_COMMAND };
    case "closed":
      return { text: "Waiting for T3 Code. T3 isn't answering. Open T3 and this goes in by itself.", command: null };
    case "queued":
      return { text: "Waiting in T3 Code", command: null };
  }
}

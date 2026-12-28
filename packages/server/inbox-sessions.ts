/**
 * Plannotator Inbox: New message (PLAN step 8; owner Q4, "just another button
 * next to reply", built as a try).
 *
 * The live sessions: every agent connection long-polls the bridge for its
 * session (packages/server/inbox.ts, `bridgePoll`), and a poll says where the
 * session works (`project_path`), when it started and whether a turn runs; a
 * `state` event says when that changes. A session is live while it polled
 * within `INBOX_SESSION_LIVE_MS`, or holds a poll open now. Kept in memory
 * only: after an Inbox restart a session is live again at its next poll.
 *
 * A session is in a thread's project when its `project_path` resolves to the
 * project's root (the resolution send_message uses: realpath, then the
 * repository, a linked worktree counting as its main repository), or, for
 * a connection that does not say where it works, when it wrote in that
 * project.
 *
 * The window's two routes (same origin and the page's serverSession, as every
 * window route):
 *   GET  /api/inbox/threads/:id/sessions  the project's live sessions, the
 *        thread's own writers first;
 *   POST /api/inbox/threads/:id/message   `{ session, body, idempotency_key }`:
 *        the person's message, addressed to that session while it is live
 *        (409 `session_not_live` otherwise, nothing written). Its connection
 *        is handed it on its next poll and delivers it like a reply.
 *
 * Replying when the asking session has ended (design record "replying when
 * the asking agent's session has ended", not in this repo): the sessions
 * route also answers whether the session that asked (`?asker=<session>`) is
 * still there (`asker: { session, live }`), with a grace of
 * `INBOX_ASKER_GRACE_MS` so a short gap, or an Inbox that just started and
 * has not heard from its sessions yet, never reads as ended. The reply route
 * (packages/server/inbox.ts) takes `to: { host, session }` and checks it with
 * `replyTarget`, as New message does.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import { endedTagRefusal, isPlainTag } from "./inbox-tags";
import { INBOX_AUTO_SEND_AFTER_MS, INBOX_MCP_WAKING_HOSTS, INBOX_SENDING_FOR_MS, inboxAgentRuntimeOf, inboxHostName, isInboxNote, isInboxRecipientSessionId, type InboxAgentRuntime, type InboxHostSessions, type InboxMessage, type InboxOpenSession, type InboxProject, type InboxRunsOn, type InboxRestartAgents, type InboxSentFrom, type InboxSessionOutdated, type InboxTag, type InboxToolHostId, isAgentAuthor, isPersonAuthor, readInboxCardGive } from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { INBOX_BLOCKED_AT_FIELD, INBOX_BLOCKED_FIELD, INBOX_BLOCKED_STALE_MS, INBOX_REFUSED_AT_FIELD, parseInboxBlocked, parseInboxRefusedAt, type InboxBlockedKind } from "@plannotator/shared/inbox/connection";
import { INBOX_STUCK_REFUSED_MS, type InboxSessionStuckKind } from "@plannotator/core/inbox-session-stuck";
import { INBOX_ASK_POLL_FIELD, INBOX_AUTO_RELOAD_POLL_FIELD, INBOX_CONTEXT_POLL_FIELD, INBOX_RUNS_ON_POLL_FIELD, INBOX_CONTINUES_POLL_FIELD, INBOX_EFFORT_LEVELS, INBOX_EFFORT_POLL_FIELD, INBOX_MODEL_POLL_FIELD, INBOX_PLACE_POLL_FIELD, parseInboxPlace, type InboxPlace, type InboxSessionPlace, INBOX_ORCA_CHAT_POLL_FIELD, parseInboxOrcaChat, INBOX_FIRST_STARTED_POLL_FIELD, INBOX_HANDED_OVER_POLL_FIELD, INBOX_HELD_POLL_FIELD, INBOX_OFF_POLL_FIELD, INBOX_RELOAD_FIELD, INBOX_SEND_NOW_POLL_FIELD, INBOX_SESSION_LABEL_INPUT_MAX, INBOX_SESSION_LIVE_MS, INBOX_TAGS_POLL_FIELD, INBOX_TITLE_POLL_FIELD } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { inboxClaimDirs } from "@plannotator/shared/inbox/claims";
import { graphemesOf, inboxStoredAgentName } from "@plannotator/core/inbox-format";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { InboxSessionReopen } from "@plannotator/core/inbox-session-reopen";
import { createReloadHold } from "./inbox-reload-hold";
import { createInboxContinuations, parseInboxContinues, parseInboxHandedOver } from "./inbox-continuations";
import { createInboxFirstSeen, type InboxFirstSeen } from "./inbox-first-seen";
import { inboxClaimAbandoned, inboxHeldInTurn, inboxModClaimState } from "./inbox-stuck-delivery";
import type { InboxTurnWaits } from "./inbox-vibe-wake";
import { parseEngine, parseLoadedPlugin, parseSessionFolder, runtimeOf, tagUpdateFix, type LoadedPlugin } from "./inbox-restart";

/** `{ runtime }` for a session that runs in another app than its host's own (Oh My Pi), else nothing. */
const runtimeField = (entry: { host: string; plugin: LoadedPlugin | null }): { runtime?: InboxAgentRuntime } => {
  const runtime = inboxAgentRuntimeOf(entry.host, entry.plugin?.host);
  return runtime ? { runtime } : {};
};

export function modelIdOf(value: unknown): string | null {
  return typeof value === "string" && /^[\w.:/@\[\]-]{1,120}$/.test(value) ? value : null;
}

/** A poll's, or a linked machine's, `runs_on`, checked. */
export function runsOnOf(value: unknown): InboxRunsOn | null {
  if (!value || typeof value !== "object") return null;
  const { provider, name, signed_in } = value as Record<string, unknown>;
  if (typeof provider !== "string" || !/^[\w.-]{1,60}$/.test(provider)) return null;
  const shown = typeof name === "string" ? name.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 60) : "";
  return { provider, name: shown || provider, signed_in: signed_in === true };
}

/** A host's own levels beside the shared ones. */
const MORE_EFFORTS: Record<string, readonly string[]> = {
  pi: ["off", "minimal"],
  codex: ["minimal", "ultra", "persistent"],
  opencode: ["minimal"],
  dsh: ["off", "minimal"],
};

export function effortLevelOf(value: unknown, host: string | null): string | null {
  return typeof value === "string" && ((INBOX_EFFORT_LEVELS as readonly string[]).includes(value) || (host && MORE_EFFORTS[host]?.includes(value))) ? value : null;
}

export function contextPercentOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;
}

/** One live session as the window reads it. */
export interface InboxLiveSession {
  session: string;
  host: string;
  started_at: string;
  last_seen_at: string;
  /** A turn runs now; null when the connection does not say. */
  busy: boolean | null;
  /** Idle since then; null while busy or when the connection does not say. */
  idle_since: string | null;
  /** It wrote in this thread. */
  wrote_thread: boolean;
  /** Its connection can deliver into a running turn (Send now); false when it does not say. */
  send_now: boolean;
  inbox_off?: true;
  /** The session's label (issue #2450), on the window's route; absent when it has none. */
  label?: string;
  /** The app it runs in when not its host's own (Oh My Pi): what names it. */
  runtime?: InboxAgentRuntime;
}

/** A session the Agents section may list (`agentSessions`): live, or ended and heard from since a day's start. Times in ms. */
export interface InboxAgentSession {
  session: string;
  host: string;
  /** The project root its `project_path` resolved to; null when it sent none. */
  root: string | null;
  startedAt: number;
  /** The earliest start this Inbox heard for it (`startedAt` moves when its connection starts again; this never does). */
  firstSeen: number;
  /** The last poll, state change or Inbox tool call. */
  lastSeen: number;
  live: boolean;
  /** A turn runs now (live only); null when the connection does not say, or it is not live. */
  busy: boolean | null;
  /**
   * What it waits on in its terminal now (INBOX_BLOCKED_FIELD: a permission prompt or a question), as its connection
   * said it in the last INBOX_BLOCKED_STALE_MS (live only); null when none, stale, or not said. Optional: absent is none.
   */
  blocked?: InboxBlockedKind | null;
  inboxOff?: true;
  label: string | null;
  model: string | null;
  effort: string | null;
  context: number | null;
  /** Pi: what its model runs on; live only. */
  runsOn?: InboxRunsOn | null;
  /** The title its host generated (INBOX_TITLE_POLL_FIELD); null when it sent none. */
  title: string | null;
  /** The app it runs in when not its host's own (Oh My Pi); absent otherwise. */
  runtime?: InboxAgentRuntime;
}

/**
 * How the session a person's message goes to is connected now, for the
 * window's line under that message: present while the session's connection
 * polls (live, no grace). `busy` null when the connection does not say.
 */
export interface InboxRecipientConnection {
  polls?: true;
  busy: boolean | null;
  idle_since: string | null;
  /** Send now can be offered: the connection said it can deliver into a running turn. */
  send_now: boolean;
  /**
   * Claude Code refused the reply its connection tried to put in, and holds
   * this session's replies until the person types there (`held`; #2780): the
   * line says "Stopped: goes in when you type in that session" (approval
   * "inbox-stopped-reply"). Present only while true. Additive.
   */
  held?: true;
  inbox_off?: true;
  /**
   * The session runs an older Plannotator plugin than a restart would load,
   * or one the installed plugin is itself behind (packages/server/inbox-restart.ts);
   * null when it is up to date or the Inbox cannot tell. Additive.
   */
  outdated: InboxSessionOutdated | null;
  /** Claude Code's own version as its poll reported it (`engine`); null when it does not say. Additive. */
  engine: string | null;
  /** The command that starts the same session again in its folder (`cd <folder> && claude --resume <id>`); null when unknown. Additive. */
  restart_command: string | null;
  /**
   * How long a reply waits on this busy session before it goes into the
   * running turn by itself, where `send_now` (`INBOX_AUTO_SEND_AFTER_MS`;
   * approval "inbox-busy-agent-reply"). Absent from an older Inbox, which
   * never does. Additive.
   */
  auto_send_after_ms: number;
  /**
   * Items that may not have reached this session (a Codex thread whose
   * `codex queue` call ran out of time): the line says they are saved for the
   * agent's next read, not queued. Absent when none. Additive.
   */
  uncertain?: string[];
  handed?: string[];
  /**
   * The items waiting on this session, by id: since when it waits on the
   * session, busy or idle (`since`, the "Undelivered N min"), and since when it may go
   * in by itself (`auto_since`: the first time the session was seen busy with
   * Send now possible; null until then), and since when the session should take
   * it now (`sending_since`: seen idle, not held, Inbox on; null while not).
   * Kept in memory: the session going away or an Inbox restart starts the clock again. Additive.
   */
  waits: Record<string, { since: string; auto_since: string | null; sending_since?: string | null }>;
  /**
   * An agy CLI conversation that has not handed its agent API over: the
   * command its agent runs once (`plannotator inbox antigravity`). The line
   * says so, with Copy (reason `link`). Absent otherwise. Additive.
   */
  link_command?: string;
}

/** The server's clock for one item waiting on a live session, busy or idle (ms). */
interface WaitClock {
  since: number;
  autoSince: number | null;
  /**
   * Since when its session should take it now (seen idle, not held, Inbox on; null while not): a reply that waited
   * on a busy turn reads "Sending" for a minute from the turn's end, not from the start of its whole wait.
   */
  sendingSince: number | null;
}

/** Its session should take a waiting item now: idle, not held, Inbox on. */
const takesNow = (entry: Pick<SeenSession, "busy" | "held" | "inboxOff">): boolean => entry.busy === false && entry.held !== true && entry.inboxOff !== true;

interface SeenSession {
  host: string;
  /** The project root its `project_path` resolved to; null when it sent none. */
  root: string | null;
  startedAt: number;
  /** The earliest `startedAt` it had (a plugin reload starts its connection again, later); absent: `startedAt`. */
  firstSeen?: number;
  /** The `started_at` its last poll said (when its wake started); absent when the poll said none. */
  wakeStartedAt?: number | null;
  lastSeen: number;
  /** Polls held open now. */
  holding: number;
  busy: boolean | null;
  idleSince: number | null;
  /** When its current turn started (busy went true); null while idle or unknown. A launched thread's "working · N min". */
  busySince?: number | null;
  /** How many polls it started (launch: a stopped or respawned session counts as live again only once it polls anew). */
  polls?: number;
  /** How many items it took as a turn (the connection's `delivered`): each began a turn, however short. */
  taken?: number;
  /** The id of the last item it took as a turn: what a launch's failed turn was for (`launchTurnItem`). */
  tookId?: string;
  /** When it took that item: this entry outlives a restart of the session's process, whose turns came later. */
  tookAt?: number;
  /** Claude's current or just-ended turn began with this delivery. Cleared on a turn begun elsewhere. */
  turnItem?: string;
  /** When that turn began (ms). */
  turnAt?: number;
  /** The last time it was seen idle (busy false); null when never. Decides whether an automatic mark went into a turn. */
  idleAt?: number | null;
  /**
   * When it last went idle (the `idleSince` of its latest idle spell), kept
   * through a later busy turn and after the session ends (Tidy's "Nothing to
   * change" must not flip back). Unlike `idleAt`, not refreshed by each poll.
   */
  lastIdleSince?: number | null;
  /** Its poll said it can deliver into a running turn (`send_now`). */
  sendNow: boolean;
  /** Its connection said Claude Code holds its replies until the person types there (`held`). Absent: no. */
  held?: boolean;
  inboxOff?: boolean;
  /** Its poll said it understands a reply it was tagged in (`tags`): only then can it be tagged. */
  tags: boolean;
  /** The title its latest poll sent (`label`, cleaned). Display only: nothing routes on it, and no MCP call reaches it. */
  label?: string | null;
  /** The title its host generated, as its latest poll sent it (INBOX_TITLE_POLL_FIELD, cleaned as `label`). Display only: list rows. */
  title?: string | null;
  /** Its poll said it can answer Ask AI live (`ask`). */
  ask?: boolean;
  /** The working folder its poll named (`project_path`), as sent; null when it sent none. */
  cwd: string | null;
  /** The linked git worktree of its project's repository it works in, by its folder's name; absent or null: the main checkout, or none. */
  worktree?: string | null;
  /**
   * Where the session started (`session_folder`, the Claude Code mod's
   * `$.session.root()` as it was at session start): the folder its
   * `claude --resume` runs in. Null when its connection sends none.
   */
  folder: string | null;
  /** What its poll said it loaded (`plugin`); null when it sent none (a connection older than the field). */
  plugin: LoadedPlugin | null;
  /** Claude Code's version (`engine`); null when it sent none. */
  engine: string | null;
  model: string | null;
  effort: string | null;
  context: number | null;
  runsOn?: InboxRunsOn | null;
  /**
   * Where its latest poll said it lives (INBOX_PLACE_POLL_FIELD: a Rex or Herdr pane's ids, Conductor, a terminal's
   * name). A hint: a pane is never shown as it is (inbox-rex.ts asks Rex before anything is drawn), nor closed
   * (inbox-agent-close.ts asks its app). Ids only. Absent: none said.
   */
  place?: InboxSessionPlace | null;
  /**
   * What its connection last said it waits on in its terminal (INBOX_BLOCKED_FIELD), and when it said it (ms). The
   * latest poll or `state` event stands: one without it clears it. Read only while said in the last
   * INBOX_BLOCKED_STALE_MS. Absent: none said.
   */
  blocked?: { kind: InboxBlockedKind; at: number } | null;
  /** When, by its connection's clock, the word above last changed (INBOX_BLOCKED_AT_FIELD); absent from an older connection. */
  blockedSaid?: number;
  /**
   * The `idle_since` its last busy word carried (its connection's last idle start, ms), and when that word came (this
   * Inbox's clock): an idle word carrying that same `idle_since`, within STALE_IDLE_MS of it, was built before that busy one.
   * Absent: the busy word carried none.
   */
  busySaid?: { idleSince: number; at: number };
  /** When a safety classifier stopped its last turn (INBOX_REFUSED_AT_FIELD); the latest idle word stands, a busy word clears it. */
  refusedAt?: number | null;
  /**
   * A session the Inbox wakes itself, with no connection that polls (Codex:
   * `codex queue`; packages/server/inbox-codex-wake.ts): seen from its MCP
   * calls, live while it called within `INBOX_WAKE_ONLY_LIVE_MS` and its
   * thread is not known to have ended. Its id, for that check.
   */
  wakeOnly?: string;
  pinned?: boolean;
  /**
   * A pinned agent an own start made for one thread (inbox-own-start.ts): it answers there, but is never offered in
   * New message's To, the @ list or Swarm.
   */
  unlisted?: true;
}

/**
 * An agent that reads the Inbox through MCP only (approval "inbox-tag-agents",
 * Q2: any MCP agent may be tagged): it is never woken, and sees a tag the next
 * time it reads the thread or waits for a reply.
 */
export interface InboxMcpAgent {
  session: string;
  host: string | null;
  /** The name it gave itself, if any. */
  name: string | null;
  /** Where it last wrote, if it wrote. */
  project_id: string | null;
  /** When it last wrote or called an Inbox tool. */
  last_at: string;
}

/** How long an MCP agent stays on the tag list after it last wrote or called a tool. */
export const INBOX_MCP_AGENT_LISTED_MS = 14 * 24 * 60 * 60 * 1000;
/** The most MCP agents the tag list offers. */
export const INBOX_MCP_AGENTS_MAX = 30;

/**
 * How long the session that asked may go without a poll before the window
 * says it has ended: twice the live window, so a slept laptop or a slow poll
 * does not show the note for a moment.
 */
export const INBOX_ASKER_GRACE_MS = 60_000;

/**
 * How long after the Inbox starts a session it has not heard from counts as there: this Inbox knows nothing of the
 * sessions from before it, and a session that kept trying a stopped Inbox tries again only every 60 s
 * (`INBOX_RETRY_MS.max`), on a 1 s tick. Past that, so no list row says "Session ended" of a live session.
 */
export const INBOX_ASKER_RESTART_GRACE_MS = 90_000;

/**
 * How long a session handed an item to go into its running turn counts as there with no poll, on a connection from
 * before its tick stopped waiting on a steer (no `steer_polls`): it does not poll until the steer goes in, which a long
 * tool call can hold for minutes.
 */
export const INBOX_ASKER_STEER_GRACE_MS = 10 * 60_000;

/**
 * Whether the agent message a reply answers came from a session that has ended: one that can be known to (its
 * connection wakes it) and that the Inbox has not heard from, with the grace.
 */
export function replacesEndedAsker(asked: InboxMessage | null | undefined, live: { askerLive(session: string): boolean }): boolean {
  if (asked?.author.kind !== "agent" || asked.wakes !== true || !asked.author.session) return false;
  return !live.askerLive(asked.author.session);
}

/**
 * Whether a session is there, for moving a reply off it or taking its thread. A launched thread's own session reads by
 * its launch: one a reply starts again is there even when stopped, and one that is gone is not, however recent.
 */
export function thereInThread(
  live: { askerLive(session: string): boolean },
  launch: { resumes(threadId: string, session: string): boolean; gone(threadId: string, session: string): boolean } | undefined,
  threadId: string,
): { askerLive(session: string): boolean } {
  return {
    askerLive: (session) => {
      if (launch?.gone(threadId, session)) return false;
      return !!launch?.resumes(threadId, session) || live.askerLive(session);
    },
  };
}

/**
 * Whether a reply aimed away from `leaving` (the session it waits on, if any) takes the thread (`took_over`): only from
 * an owner known to have ended (`ownerCanEnd`), so answering an older message cannot take a thread from a hand-off's new
 * owner or from an agent that reads through MCP; then when it leaves that owner, or answers a session read as ended.
 */
export function takesOver(
  store: { threadOwner(threadId: string): { session: string } | null; ownerCanEnd(threadId: string, session: string): boolean },
  threadId: string,
  asked: InboxMessage | null | undefined,
  leaving: string | null | undefined,
  live: { askerLive(session: string): boolean },
): boolean {
  const owner = store.threadOwner(threadId);
  if (!owner || !store.ownerCanEnd(threadId, owner.session) || live.askerLive(owner.session)) return false;
  return owner.session === leaving || replacesEndedAsker(asked, live);
}

/**
 * How long a session the Inbox wakes itself (Codex) is listed as live after
 * its last Inbox tool call: New message, compose and tags offer it that long.
 * Its thread takes a queued message whenever it runs, so this only bounds
 * the list.
 */
export const INBOX_WAKE_ONLY_LIVE_MS = 60 * 60_000;

/** The longest session label kept, in user-perceived characters (`graphemesOf`, so a family emoji or a flag is never split). */
export const INBOX_SESSION_LABEL_MAX = 60;

/**
 * A poll's `label` as the window may draw it: control characters, line
 * separators and bidi controls stripped (the same characters a thread name
 * refuses), trimmed, at most INBOX_SESSION_LABEL_MAX characters (a longer one ends in "…"). Null for
 * anything that is not a string, that leaves nothing visible, or that reads
 * as the person (`readsAsYou`).
 */
export function cleanInboxSessionLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Twice as many UTF-16 units always hold that many code points, so the first cut never spends on the rest of a long
  // string. Whole characters only: the last one of a string cut there may be half of one, and what is kept stays
  // within INBOX_SESSION_LABEL_INPUT_MAX code points.
  const head = value.slice(0, INBOX_SESSION_LABEL_INPUT_MAX * 2);
  const parts = graphemesOf(head);
  if (head.length < value.length) parts.pop();
  let points = 0;
  let input = "";
  for (const part of parts) {
    points += Array.from(part).length;
    if (points > INBOX_SESSION_LABEL_INPUT_MAX) break;
    input += part;
  }
  const text = input.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, "").trim();
  const shown = graphemesOf(text);
  const label = shown.length > INBOX_SESSION_LABEL_MAX ? `${shown.slice(0, INBOX_SESSION_LABEL_MAX - 1).join("").trimEnd()}…` : text;
  const visible = label.replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim();
  return visible && !readsAsYou(visible) ? label : null;
}

/**
 * A label that reads as the person ("You", "The person"), ignoring case, spacing, punctuation, zero-width characters,
 * full-width forms, accents and look-alike letters of other scripts. A label is display
 * only, but a message's author shows it where the person's own messages say "You", and Claude Code's comes from
 * the session's transcript, which its own model can append to. An agent's name stays allowed (a session named "Pi"
 * or "Codex" is a real name); the agent's mark beside the name, and "Claude Code · Review" where two sessions share
 * a label, tell those apart.
 */
export function readsAsYou(label: string): boolean {
  const plain = label
    .normalize("NFKC")
    .replace(/[\s\p{Default_Ignorable_Code_Point}\p{P}\p{S}]+/gu, "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/./gu, (c) => LOOK_ALIKE[c] ?? c);
  return PERSON_WORDS.has(plain);
}

/** Letters of other scripts drawn like the Latin ones of "you" and "person". */
const LOOK_ALIKE: Readonly<Record<string, string>> = { "у": "y", "ү": "y", "ʏ": "y", "γ": "y", "о": "o", "ο": "o", "ᴏ": "o", "օ": "o", "υ": "u", "ս": "u", "ᴜ": "u", "р": "p", "ρ": "p", "е": "e", "ε": "e", "ѕ": "s", "п": "n" };
/** What the window calls the person, and the words that would read as them: "You", "The person". */
const PERSON_WORDS: ReadonlySet<string> = new Set(["you", "yourself", "theperson", "person", "me"]);

const iso = (ms: number) => new Date(ms).toISOString();
const finiteMs = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

/**
 * How long after a busy word an idle word carrying the busy word's own `idle_since` is taken as said before it, and
 * dropped. A poll built idle just before a turn began can land after the turn's busy `state` event (it waits on its
 * project's root first); taken as it came, the session read idle for a second after busy was seen, and a routine's
 * run read "didn't finish". A connection keeps its `idle_since` when a turn starts, so that stale poll carries exactly
 * the busy word's value. Only that value is dropped: an older one is no stale poll of that connection but a real word
 * (another process of the session, or a turn that ended after the clock stepped back), and stands at once. Bounded,
 * so even the same value stands once the busy word has gone quiet.
 */
export const STALE_IDLE_MS = 5_000;

export function createInboxLiveSessions(options: {
  store: InboxStore;
  /** A linked computer said its session claimed the item and will never deliver it (inbox-far-tags.ts). */
  farStuck?: (session: string, itemId: string) => boolean;
  serverSession: string;
  /** Its project's root; with `worktree` and `linked` (inbox-project-root.ts), the linked worktree it works in too. */
  resolveRoot: (path: string) => Promise<string | { root: string; worktree: string | null; linked?: true }>;
  now?: () => number;
  /**
   * Whether a session on `host` that loaded `plugin` (null: its poll sent
   * none) is outdated (packages/server/inbox-restart.ts). Absent: never.
   */
  outdatedOf?: (host: string, plugin: LoadedPlugin | null, folder: string | null) => InboxSessionOutdated | null;
  /**
   * Wait, off the event loop, for `outdatedOf`'s verdicts read from disk now (Claude Code's are read in the
   * background: packages/server/inbox-restart-verdicts.ts). The thread's sessions route holds here: its line names
   * what to run.
   */
  settleVerdicts?: () => Promise<void>;
  /** A working folder as the window shows it (the home folder as `~`). */
  displayFolder?: (path: string) => string;
  /** The command that restarts a session as itself, in its folder (shown); null for a host without one. */
  restartCommandOf?: (host: string, folder: string, session: string) => string | null;
  /** How long a reply waits on a busy session before it goes in by itself. Default `INBOX_AUTO_SEND_AFTER_MS`. */
  autoSendAfterMs?: number;
  /**
   * For a session the Inbox wakes itself, with no polling connection (Codex):
   * `alive`, `dead` (its thread is gone), or null (not such a session). Such a
   * session never "ends" for want of a poll: only `dead` ends it.
   */
  wakeOnlyStatus?: (session: string) => "alive" | "dead" | null;
  /**
   * A session the Inbox wakes itself that is known to be there now, however long since its last call (an agy CLI
   * conversation whose hand-over is valid and whose agy runs: inbox-antigravity-handovers.ts): live past
   * `INBOX_WAKE_ONLY_LIVE_MS`. Called per entry on each list read: in memory, no file read.
   */
  wakeOnlyHeld?: (session: string) => boolean;
  /**
   * A session the Inbox wakes itself whose host's own state says whether a turn runs (a T3 Code thread:
   * inbox-t3-turns.ts); null when it does not say. Read only while its connection says nothing (`busy` null).
   */
  wakeOnlyBusy?: (session: string, host: string) => boolean | null;
  /**
   * Optional batch hook invoked once at the start of `agentSessions` before per-session `agentListed` calls, so
   * backing caches (such as T3's SQLite thread states) can warm uncached sessions in one read.
   */
  prepareAgentListed?: (entries: readonly { session: string; host: string }[]) => void;
  /**
   * Optional override for whether a session is shown as live in `agentSessions` (the Agents sidebar) without changing
   * `isLive` or `pollsNow`. Used for T3 Code threads so open ones stay listed after an idle process ends and settled
   * ones leave immediately while reply delivery stays undisturbed. Null keeps `liveNow`.
   */
  agentListed?: (session: string, host: string, liveNow: boolean, busy: boolean | null) => boolean | null;
  /** The items that wait for the running turn of a session the Inbox runs itself (Vibe, Antigravity, Muse), and whether Send now can put one into it; null when none waits. */
  turnWaitsOf?: (session: string) => InboxTurnWaits | null;
  /** A session on another linked computer, live there as that computer last said (inbox-far-tags.ts). */
  farLive?: (session: string) => boolean;
  /** A session on another linked computer, as its computer last said (inbox-far-tags.ts): Send now reaches it there. */
  farConnection?: (session: string) => { busy: boolean | null; send_now: boolean; inbox_off?: true } | null;
  pollsItself?: (session: string) => boolean;
  /** A session this Inbox started and wakes itself though it never polls: a tag wakes it. */
  started?: (session: string) => boolean;
  /** Such a session, here or on a linked computer, tagged in a thread not its own, that can't be started now: the tag waits until it is back. */
  tagWaitsForStart?: (threadId: string, session: string) => boolean;
  /** Such a session the person deleted, not heard since `lastAt`: a tag does not reach it. */
  deleted?: (session: string, lastAt: string) => boolean;
  /** A window waits for these linked computers' agents: how they are is read again. */
  refreshFar?: (sessions: Iterable<string>) => void;
  /** How a person gets back to the thread's sessions named (inbox-session-reopen.ts). */
  reopen?: (threadId: string, sessions: readonly string[]) => Promise<Record<string, InboxSessionReopen>>;
  sessionOff?: (session: string) => boolean;
  /** The items of a session the Inbox wakes itself that may not have reached it (a `codex queue` that ran out of time). */
  uncertainItemsOf?: (session: string) => string[];
  /** An agy CLI conversation nothing wakes until its agent hands over: the command it runs once; null otherwise. */
  linkCommandOf?: (session: string) => string | null;
  /** Each poll, with the sessions its conversation continues (nearest first): the agent icons' faces link it (inbox-agent-faces.ts). */
  onPoll?: (session: string, continues: readonly string[]) => void;
  /** Each Claude Code poll, with the Orca chat it named (INBOX_ORCA_CHAT_POLL_FIELD) or null: the Orca wake keeps it (inbox-orca-chat-wake.ts). */
  onOrcaChat?: (session: string, chat: string | null) => void;
  onLabel?: (session: string, label: string | null, title: string | null) => void;
  /** The Rex session that holds a pane its program named by block alone (inbox-rex.ts `heldBy`); null: not known (yet). */
  rexSessionOf?: (block: string) => string | null;
  /** Whether this session's reload after an update waits until it is written to (inbox-reload-hold.ts). Absent: never. */
  reloadsOnlyWhenWritten?: (session: string) => boolean;
  /** Where each session's first-seen time is kept across restarts (inbox-first-seen.ts); absent: in memory only. */
  firstSeen?: InboxFirstSeen;
  /** The person's New message was just written (not a replay): inbox.ts's `/create-routine` grant. */
  onSent?: (req: Request, body: Record<string, unknown>, message: InboxMessage) => void;
}) {
  const { store, serverSession } = options;
  const now = options.now ?? Date.now;
  const autoSendAfterMs = options.autoSendAfterMs ?? INBOX_AUTO_SEND_AFTER_MS;
  const startedAt = now();
  const sessions = new Map<string, SeenSession>();
  const firstSeen = options.firstSeen ?? createInboxFirstSeen(null);
  /**
   * MCP activity per agent session: when a tool call last named it. Presence
   * only (a session that asked is not "ended" while it talks to the Inbox); it
   * never makes a session live for New message, which needs a connection that
   * wakes it.
   */
  const mcpSeen = new Map<string, { lastSeen: number; host?: string; name?: string }>();
  const mcpEntry = (session: string) => {
    let entry = mcpSeen.get(session);
    if (!entry) {
      entry = { lastSeen: now() };
      mcpSeen.set(session, entry);
    }
    return entry;
  };
  /** A tool call named this agent session (and, when the call said so, its host and name: the tag list's MCP rows). */
  const seenOverMcp = (session: string, who: { host?: unknown; name?: unknown } = {}) => {
    if (!session) return;
    const entry = mcpEntry(session);
    entry.lastSeen = now();
    if (typeof who.host === "string" && who.host.trim() && who.host.length <= 64) entry.host = who.host.trim();
    if (typeof who.name === "string" && who.name.trim()) entry.name = inboxStoredAgentName(who.name) ?? undefined;
  };
  /**
   * project_path to its project's root. The Inbox passes its shared
   * project-root cache (packages/server/inbox-project-root.ts), which asks
   * git once per folder, so every poll after the first answers from memory
   * and a session agrees with where its sends land (a linked worktree's
   * session is in its main repository's project).
   */
  const rootOf = async (path: unknown): Promise<{ root: string; worktree: string | null } | null> => {
    if (typeof path !== "string" || !path) return null;
    const found = await options.resolveRoot(path).catch(() => null);
    if (found === null || typeof found === "string") return found === null ? null : { root: found, worktree: null };
    // A linked worktree (not its repository's main checkout) by its folder's name only: nothing outside the project is kept.
    return { root: found.root, worktree: found.linked && found.worktree && found.worktree !== found.root ? basename(found.worktree) || null : null };
  };

  /**
   * How many times a session's busy or Send now flag changed. Part of the
   * delivery signature: the signature is only compared once a second, so a
   * turn that ends and starts again between two looks (idle, then busy again)
   * left it unchanged, while a window that read the list in between kept the
   * idle state ("Sending") with no event to read it again.
   */
  let deliveryChanges = 0;
  /**
   * The same for the Agents signature: returns after expiry and changes to a session's busy flag or prompt kind. A
   * prompt set and answered between two looks left the signature unchanged, and a window that read the list in
   * between kept "Waiting for your permission" with no event to read it again.
   */
  let agentChanges = 0;
  // A session entering or leaving Conductor changes its icon, even when it stays idle.
  const setPlace = (entry: SeenSession, place: InboxSessionPlace | null) => {
    if ((entry.place?.kind === "conductor") !== (place?.kind === "conductor")) agentChanges += 1;
    entry.place = place;
  };
  const setDeliveryFlags = (entry: SeenSession, busy: boolean | null, sendNow: boolean) => {
    if (entry.busy !== busy) agentChanges += 1;
    if (entry.busy !== busy || entry.sendNow !== sendNow) deliveryChanges += 1;
    entry.busy = busy;
    entry.sendNow = sendNow;
  };
  /** Whether Claude Code holds the session's replies until the person types (`held`): a change moves the rows' "Stopped". */
  const setHeld = (entry: SeenSession, held: boolean) => {
    if ((entry.held === true) !== held) deliveryChanges += 1;
    entry.held = held;
  };
  const setInboxOff = (entry: SeenSession, value: unknown) => {
    if (typeof value !== "boolean") return;
    if ((entry.inboxOff === true) !== value) {
      deliveryChanges += 1;
      agentChanges += 1;
    }
    entry.inboxOff = value;
  };

  /**
   * A poll's or `state` event's `blocked` (INBOX_BLOCKED_FIELD): the latest word stands, with when it was said. A body
   * whose word is older than the one held (its `blocked_at` before the held one's: a poll built before the event that
   * cleared it, arriving after) changes nothing.
   */
  const setBlocked = (entry: SeenSession, body: Record<string, unknown>, at: number) => {
    const said = finiteMs(body[INBOX_BLOCKED_AT_FIELD]);
    if (said !== null && entry.blockedSaid !== undefined && said < entry.blockedSaid) return;
    if (said !== null) entry.blockedSaid = said;
    const kind = parseInboxBlocked(body[INBOX_BLOCKED_FIELD]);
    if ((entry.blocked?.kind ?? null) !== kind) agentChanges += 1;
    entry.blocked = kind ? { kind, at } : null;
  };
  /** What a session waits on in its terminal now: said in the last INBOX_BLOCKED_STALE_MS, else none. */
  const blockedOf = (entry: SeenSession): InboxBlockedKind | null =>
    entry.blocked && now() - entry.blocked.at <= INBOX_BLOCKED_STALE_MS ? entry.blocked.kind : null;

  const applyState = (entry: SeenSession, body: Record<string, unknown>, at: number) => {
    if (typeof body.busy !== "boolean") return;
    const said = finiteMs(body.idle_since);
    if (body.busy) {
      entry.busySaid = said === null ? undefined : { idleSince: said, at };
      if (entry.busy !== true) {
        entry.busySince = at;
        entry.turnItem = entry.tookAt !== undefined && entry.tookAt >= (entry.lastIdleSince ?? 0) ? entry.tookId : undefined;
        entry.turnAt = entry.turnItem ? Math.min(entry.tookAt!, at) : at;
      }
      entry.refusedAt = null;
      setDeliveryFlags(entry, true, entry.sendNow);
      entry.idleSince = null;
    } else {
      // Built before the busy word that stands (the same idle start it carried), within STALE_IDLE_MS of it either way:
      // that turn is still the latest word.
      const mark = entry.busy === true ? entry.busySaid : undefined;
      if (said !== null && mark && said === mark.idleSince && Math.abs(at - mark.at) < STALE_IDLE_MS) return;
      entry.idleSince = entry.busy === false && entry.idleSince !== null ? entry.idleSince : (said ?? at);
      entry.refusedAt = parseInboxRefusedAt(body[INBOX_REFUSED_AT_FIELD]);
      entry.lastIdleSince = entry.idleSince;
      entry.idleAt = at;
      setDeliveryFlags(entry, false, entry.sendNow);
    }
  };

  /**
   * The clocks of the items waiting on each session (approval
   * "inbox-busy-agent-reply"): an item's wait starts the first time its
   * session is seen live (busy, or idle: an idle session that does not take
   * it reads "Undelivered N min" past a minute, never "Sending" for good;
   * the owner's report, 2026-12-10) while the item waits for it, and its clock toward
   * going in by itself the first time that session is also seen able to take
   * it mid-turn (`send_now`). Never from `created_at`: a reply left for a
   * session that ended, or moved to another session, starts its wait when
   * that session is busy. A delivered or moved item leaves its session's
   * clocks; a session that stops being live loses them all. In memory only,
   * so a restart starts every clock again (never shorter).
   */
  const waits = new Map<string, Map<string, WaitClock>>();
  const trackWaitsOf = (session: string, entry: SeenSession | undefined, t: number, precomputed?: ReadonlyMap<string, InboxMessage[]>) => {
    let clocks = waits.get(session);
    if (!entry || !isLive(entry)) {
      waits.delete(session);
      return;
    }
    if (entry.busy === null && !clocks) return;
    const pending = pendingOf(session, { tags: entry.tags }, precomputed).map((item) => item.message);
    if (clocks) {
      const ids = new Set(pending.map((item) => item.id));
      for (const id of [...clocks.keys()]) if (!ids.has(id)) clocks.delete(id);
    }
    if (entry.busy !== null) {
      for (const item of pending) {
        clocks ??= new Map();
        const clock = clocks.get(item.id) ?? { since: t, autoSince: null, sendingSince: null };
        if (clock.autoSince === null && entry.busy && entry.sendNow) clock.autoSince = t;
        clock.sendingSince = takesNow(entry) ? (clock.sendingSince ?? t) : null;
        clocks.set(item.id, clock);
      }
    }
    if (clocks && clocks.size > 0) waits.set(session, clocks);
    else waits.delete(session);
  };
  /** Look at every session's waiting items now (the server's sweep, every few seconds). */
  const trackWaits = () => {
    const t = now();
    for (const session of [...waits.keys()]) if (!sessions.has(session)) waits.delete(session);
    const active: [string, SeenSession][] = [];
    const withTags = new Set<string>();
    const withoutTags = new Set<string>();
    for (const [session, entry] of sessions) {
      if (!isLive(entry)) {
        waits.delete(session);
        continue;
      }
      if (entry.busy === null && !waits.has(session)) continue;
      active.push([session, entry]);
      const bucket = entry.tags ? withTags : withoutTags;
      if (continuations.heirOf(session) === null) bucket.add(session);
      for (const inherited of continuations.inheritedBy(session)) bucket.add(inherited);
    }
    if (active.length === 0) return;
    const pendingTagged = withTags.size > 0 ? store.pendingRepliesFor(withTags, { tags: true }) : new Map<string, InboxMessage[]>();
    const pendingUntagged = withoutTags.size > 0 ? store.pendingRepliesFor(withoutTags, { tags: false }) : new Map<string, InboxMessage[]>();
    for (const [session, entry] of active) trackWaitsOf(session, entry, t, entry.tags ? pendingTagged : pendingUntagged);
  };
  /** Whether `session` has any item whose auto-send wait clock has started (`waitClockOf` has `autoSince !== null`). */
  const hasAutoWait = (session: string): boolean => {
    const standIn = standInOf(session);
    const clocks = waits.get(standIn?.session ?? session);
    if (clocks) {
      for (const clock of clocks.values()) if (clock.autoSince !== null) return true;
    }
    if (standIn) return false;
    const turn = options.turnWaitsOf?.(session);
    return !!turn && Object.values(turn.items).some((clock) => clock.autoSince !== null);
  };
  /** The clock of an item waiting on `session` (ms), or null. */
  const waitClockOf = (session: string, itemId: string): WaitClock | null => {
    const clock = waits.get(standInOf(session)?.session ?? session)?.get(itemId);
    if (clock) return clock;
    const turn = standInOf(session) ? undefined : options.turnWaitsOf?.(session)?.items[itemId];
    return turn ? { ...turn, sendingSince: null } : null;
  };
  /** The same, as the rows read it (ISO). */
  const waitOf = (session: string, itemId: string): { since: string; autoSince: string | null; sendingSince: string | null } | null => {
    const clock = waitClockOf(session, itemId);
    return clock ? { since: iso(clock.since), autoSince: clock.autoSince === null ? null : iso(clock.autoSince), sendingSince: clock.sendingSince === null ? null : iso(clock.sendingSince) } : null;
  };
  /**
   * Whether an item the Inbox marked to go in by itself at `markedAt` went
   * into a running turn when its session took it: false when the session was
   * seen idle after the mark (its own Ask question held the turn, so it went
   * in when the turn ended).
   */
  const deliveredIntoTurn = (session: string, markedAt: string | null | undefined): boolean | undefined => {
    const entry = sessions.get(session);
    const marked = markedAt ? Date.parse(markedAt) : NaN;
    if (!entry || !Number.isFinite(marked)) return undefined;
    return !(typeof entry.idleAt === "number" && entry.idleAt >= marked);
  };

  /**
   * Every session's label as its latest poll sent it (issue #2450: the `@` picker, the list rows' agents, a
   * message's author): live sessions and the ones that ended while this Inbox ran, so a finished thread keeps
   * its names until the Inbox restarts. Display only, like the To picker's: nothing routes on it and nothing is
   * stored; an agent reads it only beside a session's id.
   * No prototype, so a session id like "__proto__" or "constructor" is a plain key.
   */
  const labels = (): Record<string, string> => {
    const out = Object.create(null) as Record<string, string>;
    for (const [session, entry] of sessions) if (entry.label) out[session] = entry.label;
    return out;
  };
  const titles = (): Record<string, string> => {
    const out = Object.create(null) as Record<string, string>;
    for (const [session, entry] of sessions) if (entry.title) out[session] = entry.title;
    return out;
  };
  /** One session's label (`labels`); null when it has none. */
  const labelOf = (session: string): string | null => sessions.get(session)?.label ?? null;
  const titleOf = (session: string): string | null => sessions.get(session)?.title ?? null;
  /** Bumped each time a poll changes a label: the windows read the rows again (`event: deliveries`, `labels`). */
  let labelChanges = 0;
  const labelVersion = () => labelChanges;

  /** A poll arrived: the session is live, and says where it works. Returns the call to make when the poll answers. */
  const pollStarted = async (session: string, host: string, body: Record<string, unknown>): Promise<() => void> => {
    const at = now();
    const resolved = await rootOf(body.project_path);
    const root = resolved?.root ?? null;
    const entry: SeenSession = sessions.get(session) ?? {
      host,
      root,
      startedAt: finiteMs(body.started_at) ?? at,
      lastSeen: at,
      holding: 0,
      busy: null,
      idleSince: null,
      sendNow: false,
      cwd: null,
      folder: null,
      plugin: null,
      engine: null,
      model: null,
      effort: null,
      context: null,
      tags: false,
    };
    noteSeen(entry, at);
    entry.host = host;
    // A session the Inbox woke itself (a T3 thread its MCP sends named) that now polls is that connection from here.
    delete entry.wakeOnly;
    setDeliveryFlags(entry, entry.busy, body[INBOX_SEND_NOW_POLL_FIELD] === true);
    setHeld(entry, body[INBOX_HELD_POLL_FIELD] === true);
    setInboxOff(entry, body[INBOX_OFF_POLL_FIELD] === true);
    entry.tags = body[INBOX_TAGS_POLL_FIELD] === true;
    // Sent on every poll, so the latest stands: a poll without it (an older connection, or no longer in Rex) says none.
    setPlace(entry, parseInboxPlace(body[INBOX_PLACE_POLL_FIELD]));
    // Sent on every poll while a prompt is up in its terminal, so the latest stands: a poll without it says none.
    setBlocked(entry, body, at);
    // Sent on every poll, so the latest stands: a poll without it withdraws the claim (and without `handed_over`, the
    // host's hand-over: an older connection never sends it).
    const continues = parseInboxContinues(body[INBOX_CONTINUES_POLL_FIELD], session);
    continuations.claim(session, continues, parseInboxHandedOver(body[INBOX_HANDED_OVER_POLL_FIELD], continues));
    options.onPoll?.(session, continues);
    // Sent on every poll by a mod in an Orca chat, so the latest stands; an older mod never sends it (as before).
    if (host === "claude-code") options.onOrcaChat?.(session, parseInboxOrcaChat(body[INBOX_ORCA_CHAT_POLL_FIELD]));
    // Sent on every poll, so the latest stands: empty clears it, and an older connection never has one.
    const label = cleanInboxSessionLabel(body.label);
    if ((entry.label ?? null) !== label) labelChanges += 1;
    entry.label = label;
    const title = cleanInboxSessionLabel(body[INBOX_TITLE_POLL_FIELD]);
    if ((entry.title ?? null) !== title) labelChanges += 1;
    entry.title = title;
    options.onLabel?.(session, label, title);
    entry.ask = body[INBOX_ASK_POLL_FIELD] === true;
    // What the session loaded (additive poll fields; an older connection sends neither).
    entry.plugin = parseLoadedPlugin(body.plugin);
    entry.engine = parseEngine(body.engine);
    entry.model = modelIdOf(body[INBOX_MODEL_POLL_FIELD]);
    entry.effort = effortLevelOf(body[INBOX_EFFORT_POLL_FIELD], host);
    entry.context = contextPercentOf(body[INBOX_CONTEXT_POLL_FIELD]);
    entry.runsOn = runsOnOf(body[INBOX_RUNS_ON_POLL_FIELD]);
    if (typeof body.project_path === "string" && body.project_path) entry.cwd = body.project_path;
    const folder = parseSessionFolder(body.session_folder);
    if (folder) entry.folder = folder;
    if (resolved !== null) {
      entry.root = resolved.root;
      entry.worktree = resolved.worktree;
    }
    const started = finiteMs(body.started_at) ?? entry.startedAt;
    // The earliest of: what this Inbox kept (on disk too), this start, and the first start its connection kept.
    const first = Math.min(entry.firstSeen ?? entry.startedAt, started, firstSeen.get(session)?.first ?? started, finiteMs(body[INBOX_FIRST_STARTED_POLL_FIELD]) ?? started);
    entry.firstSeen = firstSeen.note(session, Math.min(first, at), at).first;
    entry.startedAt = started;
    entry.wakeStartedAt = finiteMs(body.started_at);
    entry.holding += 1;
    entry.polls = (entry.polls ?? 0) + 1;
    try {
      applyState(entry, body, at);
      const fresh = !sessions.has(session);
      sessions.set(session, entry);
      trackWaitsOf(session, entry, at);
      // As at this Inbox's start, for the sessions its conversation continues.
      if (fresh) handedBefore(session, pendingOf(session, { tags: true }));
    } catch (error) {
      // The poll never gets the call below, so its hold goes now (#4208): kept, the session read as live until a restart.
      entry.holding = Math.max(0, entry.holding - 1);
      throw error;
    }
    return () => {
      entry.holding = Math.max(0, entry.holding - 1);
      entry.lastSeen = now();
    };
  };

  /** A `state` event: a turn started or ended, or whether a Send now reply can go in changed. */
  const stateChanged = (session: string, host: string, body: Record<string, unknown>) => {
    const entry = sessions.get(session);
    if (!entry) return;
    const at = now();
    entry.host = host;
    noteSeen(entry, at);
    applyState(entry, body, at);
    if (typeof body[INBOX_SEND_NOW_POLL_FIELD] === "boolean") setDeliveryFlags(entry, entry.busy, body[INBOX_SEND_NOW_POLL_FIELD] === true);
    if (typeof body[INBOX_HELD_POLL_FIELD] === "boolean") setHeld(entry, body[INBOX_HELD_POLL_FIELD] === true);
    setInboxOff(entry, body[INBOX_OFF_POLL_FIELD]);
    // Every `state` event of a connection that knows the field carries it while a prompt is up: without it, none.
    setBlocked(entry, body, at);
    trackWaitsOf(session, entry, at);
  };

  /** When each session was last handed an item to go into its running turn (`INBOX_ASKER_STEER_GRACE_MS`). */
  const steering = new Map<string, number>();
  const steerHanded = (session: string) => void steering.set(session, now());
  const steerDone = (session: string) => void steering.delete(session);
  /**
   * The session took an item as a turn (`delivered`). A turn shorter than its connection's look at its own state
   * (the mod's 1 s tick) is never said busy; this count still moves, so a launch reads that turn's end (`taken`).
   * `began`: the connection says the turn that runs began with it, which `busy` may have told first.
   */
  const tookItem = (session: string, id: string, began = false) => {
    const entry = sessions.get(session);
    if (!entry) return;
    entry.taken = (entry.taken ?? 0) + 1;
    if (entry.busy !== true || began) {
      entry.turnItem = id;
      entry.turnAt = now();
    }
    entry.tookId = id;
    entry.tookAt = now();
  };

  const inLiveWindow = (entry: SeenSession) =>
    entry.wakeOnly !== undefined
      ? entry.pinned === true || now() - entry.lastSeen <= INBOX_WAKE_ONLY_LIVE_MS || options.wakeOnlyHeld?.(entry.wakeOnly) === true
      : entry.holding > 0 || now() - entry.lastSeen <= INBOX_SESSION_LIVE_MS;
  const isLive = (entry: SeenSession) =>
    inLiveWindow(entry) && (entry.wakeOnly === undefined || options.wakeOnlyStatus?.(entry.wakeOnly) !== "dead");
  /**
   * A session whose polling connection ended (for example, T3 Code released an idle Claude process) yet is still held
   * reachable through its host wake (`wakeOnlyHeld` + `"alive"`, matching `connectionOf`). Keeps `isLive` and
   * `pollsNow` false so host-wake delivery takes over cleanly while compose, reply targeting, tagging, and To pickers
   * still reach it.
   */
  const isWakeFallback = (session: string, entry: SeenSession): boolean =>
    entry.wakeOnly === undefined && !isLive(entry) && options.wakeOnlyHeld?.(session) === true && options.wakeOnlyStatus?.(session) === "alive";
  /** Whether a turn runs: as its connection said, else, for a session the Inbox wakes itself, as its host's state says. */
  const busyOf = (entry: SeenSession): boolean | null => entry.busy ?? (entry.wakeOnly !== undefined ? (options.wakeOnlyBusy?.(entry.wakeOnly, entry.host) ?? null) : null);

  const noteSeen = (entry: SeenSession, at: number) => {
    // A peer can read "ended" between two timer checks that both see this session live.
    if (!inLiveWindow(entry)) agentChanges += 1;
    entry.lastSeen = at;
  };

  /**
   * A conversation that goes on under a new session id (inbox-continuations.ts): a poll's `continues` names the
   * ids it continues, and while one of those does not poll, the continuing session stands in for it; an id the host
   * handed over to it (`handed_over`) it takes over even while that id polls.
   */
  const continuations = createInboxContinuations({
    isLive: (session) => {
      const entry = sessions.get(session);
      return !!entry && isLive(entry);
    },
  });
  /**
   * The entry that answers for `session` now: that of the live session continuing it when one stands in for it
   * (it is gone, or was handed over), else its own while it is live.
   */
  const standInOf = (session: string): { session: string; entry: SeenSession } | null => {
    const heir = continuations.heirOf(session);
    const entry = heir === null ? undefined : sessions.get(heir);
    if (heir !== null && entry) return { session: heir, entry };
    const own = sessions.get(session);
    return own && isLive(own) ? { session, entry: own } : null;
  };
  /**
   * What waits for `session`'s connection: its own items, then those of the sessions it stands in for, oldest
   * first. `as` is the session an item waits for (the one its delivery is recorded for). A session another stands in
   * for (taken over while it still polls) is handed none of its own: they are that one's.
   */
  const pendingOf = (session: string, options: { tags?: boolean } = {}, precomputed?: ReadonlyMap<string, InboxMessage[]>): { message: InboxMessage; as: string }[] => {
    // A reply another session of this conversation took and never ran: never resent by the hand-over itself. It goes on
    // once the person acts: Try again removes that claim, or a newer reply of theirs waits in its thread (never the Inbox's own note).
    const heldBack = (list: readonly InboxMessage[], at: number, as: string): boolean => {
      const { id, thread_id } = list[at]!;
      return noTurn(as, id) && inboxModClaimState(store.dir, id, session) === null && !list.slice(at + 1).some((later) => later.thread_id === thread_id && isPersonAuthor(later.author) && !isInboxNote(later) && !noTurn(as, later.id));
    };
    const ownList = continuations.heirOf(session) === null ? (precomputed ? (precomputed.get(session) ?? []) : store.pendingReplies(session, options)) : [];
    const own = ownList.filter((_, at) => !heldBack(ownList, at, session)).map((message) => ({ message, as: session }));
    const inherited = continuations.inheritedBy(session);
    if (inherited.length === 0) return own;
    const seen = new Set(own.map((item) => item.message.id));
    const out = [...own];
    const inheritedMap = precomputed
      ? new Map(inherited.flatMap((id) => { const list = precomputed.get(id); return list ? [[id, list] as const] : []; }))
      : store.pendingRepliesFor(new Set(inherited), options);
    for (const [as, list] of inheritedMap) {
      // Taken over while it still polls: an item its own connection claimed before is going in there; never twice.
      // The old id polls throughout a hand-over, so "its connection is there" says nothing about the one process that
      // made the claim: only that claim's own `alive` word does (a claimant rewrites it every few seconds).
      const claimGone = (session: string, itemId: string) =>
        inboxClaimAbandoned(store.dir, itemId, session, { there: false, polls: false, startedAt: sessions.get(session)?.wakeStartedAt ?? null }, now());
      const claimedThere = (message: InboxMessage) =>
        sessions.get(as) !== undefined && isLive(sessions.get(as)!) && inboxClaimDirs(store.dir, store.deliveryIdOf(message, as), as).some((dir) => existsSync(dir)) && !claimGone(as, message.id);
      for (const [at, message] of list.entries()) {
        if (seen.has(message.id) || (noTurn(as, message.id) ? heldBack(list, at, as) : claimedThere(message))) continue;
        seen.add(message.id);
        out.push({ message, as });
      }
    }
    const seqOf = (id: string) => store.messageCursor(id) ?? 0;
    return out.sort((a, b) => seqOf(a.message.id) - seqOf(b.message.id));
  };
  /**
   * The session `session`'s connection acts as for item `itemId`: itself, or the session it stands in for that the item
   * goes to. `named`: the ids the connection says its conversation continues (an acknowledgement's `continues`), for an
   * item it took under a stand-in that changed since (another session stands in now, or the Inbox restarted).
   */
  const actingFor = (session: string, itemId: string, named: readonly string[] = []): string => {
    const message = store.message(itemId);
    if (!message || store.isFor(message, session)) return session;
    return [...continuations.inheritedBy(session), ...named].find((old) => store.isFor(message, old)) ?? session;
  };

  /**
   * A session the Inbox wakes itself (Codex) called an Inbox tool: it is live
   * (New message, compose and tags offer it), in the project its
   * `project_path` names. Never over a session whose connection polls. `place`: where it lives (an agy CLI
   * hand-over's Rex pane); absent leaves what was said before. `at`: listed as last heard then (a Codex thread a
   * reply reaches, listed at start: inbox-codex-reachable.ts), and only when it is not listed yet.
   */
  const seenWakeOnly = async (session: string, host: string, projectPath: unknown, said: { place?: InboxSessionPlace | null; at?: number } = {}): Promise<void> => {
    if (!session) return;
    const resolved = await rootOf(projectPath);
    const root = resolved?.root ?? null;
    const at = Math.min(now(), said.at ?? Infinity);
    const known = sessions.get(session);
    if (known && (known.wakeOnly === undefined || said.at !== undefined)) return;
    const entry: SeenSession = known ?? {
      host,
      root,
      startedAt: at,
      lastSeen: at,
      holding: 0,
      busy: null,
      idleSince: null,
      sendNow: false,
      cwd: null,
      folder: null,
      plugin: null,
      engine: null,
      model: null,
      effort: null,
      context: null,
      tags: true,
      wakeOnly: session,
    };
    noteSeen(entry, at);
    if (resolved !== null) {
      entry.root = resolved.root;
      entry.worktree = resolved.worktree;
    }
    if (typeof projectPath === "string" && projectPath) entry.cwd = projectPath;
    if (said.place !== undefined) setPlace(entry, said.place);
    if (options.sessionOff) setInboxOff(entry, options.sessionOff(session));
    sessions.set(session, entry);
  };

  /**
   * A session the Inbox wakes itself named by its host's own title, read by the Inbox (Antigravity:
   * inbox-antigravity-title.ts), as a poll names a polling one: `label` given, `title` generated. Never a session
   * whose connection polls, nor a pinned one.
   */
  const nameWakeOnly = (session: string, label: string | null, title: string | null): void => {
    const entry = sessions.get(session);
    if (!entry || entry.wakeOnly === undefined || entry.pinned) return;
    if ((entry.label ?? null) !== label) labelChanges += 1;
    entry.label = label;
    if ((entry.title ?? null) !== title) labelChanges += 1;
    entry.title = title;
  };

  const markOff = (session: string, off: boolean): void => {
    const entry = sessions.get(session);
    if (entry?.wakeOnly !== undefined) setInboxOff(entry, off);
    else deliveryChanges += 1;
  };
  const lastPollSaidOff = (session: string): boolean => {
    const entry = sessions.get(session);
    return !!entry && entry.wakeOnly === undefined && entry.inboxOff === true;
  };
  /** Whether the Inbox is off for a session that does not poll now: by `plannotator inbox off`, or as its last poll said. */
  const offUnpolled = (session: string): boolean => options.sessionOff?.(session) === true || lastPollSaidOff(session);
  const wakeOnlyOff = (session: string) => (offUnpolled(session) ? { inbox_off: true as const } : {});

  const pinCloud = (session: string, root: string | null, name: string, host = "cloud", unlisted = false): void => {
    if (root === null) {
      if (sessions.get(session)?.pinned) sessions.delete(session);
      return;
    }
    const at = now();
    const known = sessions.get(session);
    sessions.set(session, {
      host,
      root,
      startedAt: known?.startedAt ?? at,
      lastSeen: at,
      holding: 0,
      busy: null,
      idleSince: null,
      sendNow: false,
      cwd: null,
      folder: null,
      plugin: null,
      engine: null,
      model: null,
      effort: null,
      context: null,
      tags: true,
      label: name,
      wakeOnly: session,
      pinned: true,
      ...(unlisted ? { unlisted: true as const } : {}),
    });
  };

  /** How a session the Inbox wakes itself is connected: it takes the item as its next turn; nothing else is known. */
  const wakeOnlyConnection = (): InboxRecipientConnection => ({
    busy: null,
    idle_since: null,
    send_now: false,
    outdated: null,
    engine: null,
    restart_command: null,
    auto_send_after_ms: autoSendAfterMs,
    waits: {},
  });
  /** Items that wait for a turn the Inbox itself runs: that session is busy, and takes one into that turn only where the agent can (Antigravity). */
  const turnWaits = (session: string): Partial<InboxRecipientConnection> => {
    const waiting = options.turnWaitsOf?.(session) ?? null;
    if (!waiting) return {};
    return {
      busy: true,
      send_now: waiting.steerable,
      waits: Object.fromEntries(Object.entries(waiting.items).map(([id, at]) => [id, { since: iso(at.since), auto_since: at.autoSince === null ? null : iso(at.autoSince), sending_since: null }])),
    };
  };
  /** `uncertain` on a connection: the items that may not have reached the session (absent when none). */
  const uncertainOf = (session: string, asked = session): { uncertain?: string[]; handed?: string[] } => {
    const items = options.uncertainItemsOf?.(session) ?? [];
    // A reply to the session `asked` whose conversation goes on under `session` is handed over as `asked`'s.
    const handed = [...new Set([asked, session].flatMap((one) => store.handover.handedTo(one)))].filter((id) => !items.includes(id));
    return { ...(items.length > 0 ? { uncertain: items } : {}), ...(handed.length > 0 ? { handed } : {}) };
  };

  /** Whether `session`'s Claude Code still has a reply in its turn, though it does not poll now (stopped with Ctrl+Z). */
  const holdsUnpolled = (session: string): boolean => {
    const handed = store.handover.handedTo(session);
    return handed.length > 0 && continuations.familyOf(session).some((one) => handed.some((id) => heldInTurn(one, id)));
  };

  /**
   * Whether the session that asked is still there, with the grace above: it
   * holds a poll, or polled or called an MCP tool
   * within `INBOX_ASKER_GRACE_MS`, or this Inbox started less than that long
   * ago (sessions are kept in memory only). The window asks only about a
   * session whose message came through a connection that wakes it
   * (`InboxMessage.wakes`).
   */
  const askerLive = (session: string): boolean => {
    // A session tagged in from another computer is there while that computer lists it (its wake waits there).
    if (!sessions.has(session) && options.farLive?.(session)) return true;
    // A session the Inbox wakes itself (Codex) is there until its thread is known to be gone.
    const wakeOnly = options.wakeOnlyStatus?.(session) ?? null;
    if (wakeOnly !== null) return wakeOnly === "alive";
    const recent = (entry: { holding?: number; lastSeen: number } | undefined) =>
      !!entry && ((entry.holding ?? 0) > 0 || now() - entry.lastSeen <= INBOX_ASKER_GRACE_MS);
    if (recent(sessions.get(session)) || recent(mcpSeen.get(session))) return true;
    // Its conversation goes on under another session id, and that one polls.
    if (continuations.heirOf(session) !== null) return true;
    const steered = steering.get(session);
    if (steered !== undefined && now() - steered <= INBOX_ASKER_STEER_GRACE_MS) return true;
    if (holdsUnpolled(session)) return true;
    return now() - startedAt <= INBOX_ASKER_RESTART_GRACE_MS;
  };

  /**
   * Whether the session a reply was delivered to at `deliveredAt` (ms) is stuck (core inbox-session-stuck.ts): it
   * still polls and rests, and a safety classifier stopped its last turn, which no turn followed. A delivery to a
   * resting session starts a turn within seconds (and clears it), so it reads stuck only INBOX_STUCK_REFUSED_MS after
   * both the stop and the delivery. Null: it is not, or this Inbox cannot tell.
   */
  const sessionStuck = (session: string, deliveredAt: number): { kind: InboxSessionStuckKind; since: number } | null => {
    const entry = sessions.get(session);
    if (!entry || !isLive(entry) || entry.busy !== false || entry.refusedAt == null) return null;
    const since = Math.max(entry.refusedAt, deliveredAt);
    return now() - since >= INBOX_STUCK_REFUSED_MS ? { kind: "refused", since: entry.refusedAt } : null;
  };

  /**
   * Whether `session`'s connection claimed item `itemId` and will never deliver it (its wake was killed while it
   * delivered: packages/server/inbox-stuck-delivery.ts). It never goes to that session again; the person may move it.
   */
  const stuck = (session: string, itemId: string): boolean =>
    options.farStuck?.(session, itemId) === true ||
    inboxClaimAbandoned(store.dir, itemId, session, { there: askerLive(session), polls: standInOf(session) !== null, startedAt: sessions.get(session)?.wakeStartedAt ?? null }, now());
  /** Whether `session`'s Claude Code has item `itemId` in its turn: it runs it, though it may be too quiet to count as there. */
  const heldInTurn = (session: string, itemId: string): boolean => inboxHeldInTurn(store.dir, itemId, session);
  /** What `session`'s Claude Code had in its turn before this Inbox started is handed over still. */
  const handedBefore = (session: string, items: readonly { message: InboxMessage; as: string }[]): void => {
    for (const { message, as } of items) if (heldInTurn(session, message.id)) store.handover.hand(message, as, "claude-code");
  };
  for (const [session, list] of store.pendingRepliesFor("all", { tags: true })) handedBefore(session, list.map((message) => ({ message, as: session })));
  /**
   * Whether Claude Code took item `itemId` for `session` and never ran it: Try again sends it there again. Its
   * conversation may have gone on under other ids: the claim of the session that answers for it now decides, else the
   * nearest one's.
   */
  const noTurn = (session: string, itemId: string): boolean => {
    for (const one of continuations.familyOf(session)) {
      const state = inboxModClaimState(store.dir, itemId, one);
      if (state !== null) return state === "no_turn";
    }
    return false;
  };
  /** The thread's items for `session` that never ran, oldest first. */
  const noTurnIn = (threadId: string, session: string): string[] =>
    store.pendingReplies(session, { tags: true }).filter((m) => m.thread_id === threadId && noTurn(session, m.id)).map((m) => m.id);
  const noTurnField = (threadId: string, session: string): { no_turn?: string[] } => {
    const ids = noTurnIn(threadId, session);
    return ids.length > 0 ? { no_turn: ids } : {};
  };
  const withNoTurn = <C extends object>(threadId: string, session: string, connection: C | null) => connection && { ...connection, ...noTurnField(threadId, session) };
  /** The thread's latest person item `session` owes, when that session claimed it and will never deliver it (`stuck`). */
  const stuckField = (threadId: string, session: string): { stuck?: string[] } => {
    const owed = (store.thread(threadId)?.messages ?? []).filter((m) => isPersonAuthor(m.author) && store.isOwner(m, session)).at(-1);
    return owed && !owed.delivery && stuck(session, owed.id) ? { stuck: [owed.id] } : {};
  };

  /**
   * The reply route's `to`: the live session of the thread's project it
   * names (the host, when given, must match), or null when it is not live.
   */
  const replyTarget = (threadId: string, to: unknown): { host: string; session: string } | null => {
    if (!to || typeof to !== "object" || Array.isArray(to)) {
      throw new InboxError("validation_error", "to: { host, session } of a live session.", { field: "to" });
    }
    const { host, session } = to as Record<string, unknown>;
    if (typeof session !== "string" || !session) throw new InboxError("validation_error", "to.session: the live session to send to.", { field: "to.session" });
    if (host !== undefined && typeof host !== "string") throw new InboxError("validation_error", "to.host: a string.", { field: "to.host" });
    const target = liveFor(threadId).sessions.find((candidate) => candidate.session === session) ?? null;
    if (!target || (host !== undefined && target.host !== host)) return null;
    return { host: target.host, session: target.session };
  };

  /**
   * The live sessions of a thread's project, and those of the thread itself from any folder (its writers and
   * the sessions tagged in it): its writers first (the latest writer first), then by start.
   */
  const liveFor = (threadId: string): { project: InboxProject; sessions: InboxLiveSession[] } => {
    const thread = store.thread(threadId);
    if (!thread) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const project = thread.project;
    const lastWrote = new Map<string, number>();
    /** The sessions of the thread itself: its writers and the ones tagged in it, from any folder. */
    const inThread = new Set<string>();
    thread.messages.forEach((message, index) => {
      if (message.author.kind === "agent" && message.author.session) {
        lastWrote.set(message.author.session, index);
        inThread.add(message.author.session);
      }
      for (const tag of message.tags ?? []) inThread.add(tag.session);
    });
    // Every folder of a combined project: a session in either can take the thread.
    const roots = new Set([project.root, ...store.projectGroup(project.id).flatMap((id) => store.project(id)?.root ?? [])]);
    const out: (InboxLiveSession & { order: number; started: number })[] = [];
    for (const [session, entry] of sessions) {
      const liveNow = isLive(entry);
      const fallback = !liveNow && isWakeFallback(session, entry);
      if (!liveNow && !fallback) continue;
      // A session that wrote in the thread or was tagged in it takes it from any folder (approval
      // "inbox-reply-recipient": the recipient pill lists it, and a reply may go to it alone).
      if (!inThread.has(session)) {
        if (entry.root !== null) {
          if (!roots.has(entry.root)) continue;
        } else {
          if (!store.wroteInProject(session, project.id)) continue;
        }
      }
      const inboxOff = liveNow ? entry.inboxOff === true : offUnpolled(session);
      out.push({
        session,
        host: entry.host,
        started_at: iso(entry.startedAt),
        last_seen_at: iso(entry.lastSeen),
        busy: liveNow ? entry.busy : (options.wakeOnlyBusy?.(session, entry.host) ?? null),
        idle_since: liveNow && entry.busy === false && entry.idleSince !== null ? iso(entry.idleSince) : null,
        wrote_thread: lastWrote.has(session),
        send_now: liveNow ? entry.sendNow : false,
        ...(inboxOff ? { inbox_off: true as const } : {}),
        ...runtimeField(entry),
        order: lastWrote.get(session) ?? -1,
        started: entry.startedAt,
      });
    }
    out.sort((a, b) => b.order - a.order || a.started - b.started);
    return { project, sessions: out.map(({ order: _order, started: _started, ...session }) => session) };
  };

  /**
   * A session of this host has polled this Inbox since it started, live now or not: entries stay in memory until the
   * Inbox stops (Settings → Agents: a Claude Code whose mod polled is new enough, inbox-claude-code-floor.ts).
   */
  const hostPolled = (host: string): boolean => {
    for (const entry of sessions.values()) if (entry.host === host && entry.wakeOnly === undefined) return true;
    return false;
  };

  /**
   * Every live session in any project (compose), with the root its
   * `project_path` resolved to (null when its connection sends none).
   */
  const allLive = (): {
    session: string;
    host: string;
    root: string | null;
    startedAt: number;
    lastSeen: number;
    busy: boolean | null;
    idleSince: number | null;
    /** Its connection understands a reply it was tagged in (`tags`). */
    tags: boolean;
    sendNow: boolean;
    inboxOff: boolean;
    label: string | null;
    /** Its connection polls this Inbox (false: a session the Inbox wakes itself, Codex, Qwen, T3, Antigravity). */
    polls: boolean;
    /** The app it runs in when not its host's own (Oh My Pi). */
    runtime?: InboxAgentRuntime;
    /** The linked worktree it works in, by its folder's name (`SeenSession.worktree`); absent in the main checkout. */
    worktree?: string;
    /** Pinned for one thread only (`SeenSession.unlisted`): never offered where a person picks a session. */
    unlisted?: true;
  }[] => {
    const out = [];
    for (const [session, entry] of sessions) {
      const liveNow = isLive(entry);
      const fallback = !liveNow && isWakeFallback(session, entry);
      if (!liveNow && !fallback) continue;
      out.push({
        session,
        polls: liveNow && entry.wakeOnly === undefined,
        host: entry.host,
        root: entry.root,
        startedAt: entry.startedAt,
        lastSeen: entry.lastSeen,
        busy: liveNow ? entry.busy : (options.wakeOnlyBusy?.(session, entry.host) ?? null),
        idleSince: liveNow && entry.busy === false ? entry.idleSince : null,
        tags: liveNow ? entry.tags : true,
        sendNow: liveNow ? entry.sendNow : false,
        inboxOff: liveNow ? entry.inboxOff === true : offUnpolled(session),
        // Its name where it has one: the name given in its host, else the title its host generated.
        label: entry.label ?? entry.title ?? null,
        ...runtimeField(entry),
        ...(entry.worktree ? { worktree: entry.worktree } : {}),
        ...(entry.unlisted ? { unlisted: true as const } : {}),
      });
    }
    return out;
  };

  /** The app a session runs in when not its host's own (Oh My Pi), as its latest poll said; undefined for any other or an unknown one. */
  const runtimeOfSession = (session: string): InboxAgentRuntime | undefined => {
    const entry = sessions.get(session);
    return entry ? inboxAgentRuntimeOf(entry.host, entry.plugin?.host) : undefined;
  };

  /**
   * The sessions the Agents section can list (packages/server/inbox-agents-list.ts): every live one, and every one
   * last heard at or after `since` (the start of the first day the list keeps, inbox-agents-list.ts
   * `inboxAgentsEndedSince`) that has ended. In memory, so a restart forgets the ended.
   * A launch's permission prompt (`perm:…`) is no session of its own, nor an own start's agent (`unlisted`): its
   * thread's run line is where it shows.
   */
  const agentSessions = (since: number): InboxAgentSession[] => {
    if (options.prepareAgentListed && sessions.size > 0) {
      options.prepareAgentListed([...sessions].map(([session, entry]) => ({ session, host: entry.host })));
    }
    const out: InboxAgentSession[] = [];
    for (const [session, entry] of sessions) {
      const liveNow = isLive(entry);
      const busyNow = liveNow ? busyOf(entry) : null;
      const live = options.agentListed?.(session, entry.host, liveNow, busyNow) ?? liveNow;
      const heard = Math.max(entry.lastSeen, mcpSeen.get(session)?.lastSeen ?? 0);
      if ((!live && heard < since) || isInboxPermissionSession(session) || entry.unlisted) continue;
      const busy = live ? (liveNow ? busyNow : (options.wakeOnlyBusy?.(session, entry.host) ?? null)) : null;
      const inboxOff = live && (liveNow ? entry.inboxOff === true : offUnpolled(session));
      out.push({
        session,
        host: entry.host,
        root: entry.root,
        startedAt: entry.startedAt,
        firstSeen: Math.min(entry.firstSeen ?? entry.startedAt, entry.startedAt),
        lastSeen: heard,
        live,
        busy,
        blocked: live && liveNow ? blockedOf(entry) : null,
        ...(inboxOff ? { inboxOff: true as const } : {}),
        label: entry.label ?? null,
        model: live && liveNow ? entry.model : null,
        effort: live && liveNow ? entry.effort : null,
        context: live && liveNow ? entry.context : null,
        runsOn: live && liveNow ? (entry.runsOn ?? null) : null,
        title: entry.title ?? null,
        ...runtimeField(entry),
      });
    }
    return out;
  };

  /**
   * What the Agents section reads from the sessions, as one string (`event: deliveries`' `agents`): which are listed,
   * live, busy or idle, and where they work, and how many times a busy flag or prompt changed (`agentChanges`, so a
   * change undone between two looks still moves it). Never the time they were last heard, which every poll moves, nor a label:
   * a label's change says `labels` to the windows (which read the list for it).
   */
  const agentsSignature = (since: number): string =>
    agentSessions(since)
      // Which ids its conversation continues: an agent is listed once for them all (inbox-agents-list.ts).
      .map((entry) => `${entry.session}:${entry.live ? (entry.busy === true ? "b" : entry.busy === false ? "i" : "n") : "e"}${entry.blocked ? `!${entry.blocked}` : ""}:${entry.root ?? ""}:${entry.model ?? ""}:${entry.effort ?? ""}:${entry.context === null ? "" : Math.floor(entry.context / 5)}${entry.runsOn ? `@${entry.runsOn.provider}${entry.runsOn.signed_in ? "+" : ""}` : ""}${entry.live ? continuations.lineOf(entry.session).map((old) => `>${old}`).join("") : ""}`)
      .join("|") + `#${continuations.signature()}#k${agentChanges}`;

  /**
   * The agents that read the Inbox through MCP only, newest first: every
   * session whose latest message did not come through a waking connection,
   * and every session an MCP tool call named with its host or name, within
   * `INBOX_MCP_AGENT_LISTED_MS`; never a session that polls now (that one is
   * live and woken).
   */
  const mcpAgents = (): InboxMcpAgent[] => {
    const cutoff = now() - INBOX_MCP_AGENT_LISTED_MS;
    const out = new Map<string, InboxMcpAgent & { at: number }>();
    for (const [session, message] of store.latestAgentMessages()) {
      if (message.wakes === true || !isAgentAuthor(message.author) || isInboxPermissionSession(session)) continue;
      const polling = sessions.get(session);
      if (polling && isLive(polling)) continue;
      const at = Date.parse(message.created_at);
      if (!(at >= cutoff)) continue;
      out.set(session, { session, host: message.author.host ?? null, name: message.author.name ?? null, project_id: message.project_id, last_at: message.created_at, at });
    }
    for (const [session, entry] of mcpSeen) {
      if (entry.lastSeen < cutoff || isInboxPermissionSession(session)) continue;
      const polling = sessions.get(session);
      if (polling && isLive(polling)) continue;
      const known = out.get(session);
      if (known) {
        if (entry.lastSeen > known.at) Object.assign(known, { at: entry.lastSeen, last_at: iso(entry.lastSeen) });
        known.host ??= entry.host ?? null;
        known.name ??= entry.name ?? null;
        continue;
      }
      // A session that never wrote is listed only when its calls said who it is.
      if (!entry.host && !entry.name) continue;
      out.set(session, { session, host: entry.host ?? null, name: entry.name ?? null, project_id: null, last_at: iso(entry.lastSeen), at: entry.lastSeen });
    }
    return [...out.values()]
      .sort((a, b) => b.at - a.at || a.session.localeCompare(b.session))
      .slice(0, INBOX_MCP_AGENTS_MAX)
      .map(({ at: _at, ...agent }) => agent);
  };

  /**
   * The reply route's `tags` (approval "inbox-tag-agents"): each `{ host?, session }`
   * names a live session whose connection understands tags (woken), or an MCP
   * agent the Inbox knows (not woken), in any project. Refused before anything
   * is written: a live session on an older Plannotator (`tag_needs_update`),
   * a session the Inbox knows under another host than the tag says
   * (`tag_host_mismatch`), and one that is neither (`session_not_live`), unless
   * `keepEnded`: a plain tag of one that ended is kept, not woken.
   */
  const tagTargets = (value: unknown, keepEnded = false): InboxTag[] => {
    if (!Array.isArray(value)) throw new InboxError("validation_error", "tags: a list of { host, session }.", { field: "tags" });
    const out: InboxTag[] = [];
    const old: string[] = [];
    const missing: string[] = [];
    const missingNames: string[] = [];
    const mismatched: string[] = [];
    let agents: InboxMcpAgent[] | null = null;
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new InboxError("validation_error", "tags: each one { host, session }.", { field: "tags" });
      const { host, session, label } = item as Record<string, unknown>;
      if (typeof session !== "string" || !session) throw new InboxError("validation_error", "tags: each one names a session.", { field: "tags" });
      // The readable label rides along (the store checks its shape).
      const labeled = typeof label === "string" ? { label } : {};
      if (host !== undefined && host !== null && typeof host !== "string") throw new InboxError("validation_error", "tags: host a string.", { field: "tags" });
      const entry = sessions.get(session);
      if (entry && isLive(entry) && (host === undefined || host === entry.host)) {
        if (entry.tags) out.push({ host: entry.host, session, ...labeled, wakes: true });
        else old.push(session);
        continue;
      }
      if (entry && isWakeFallback(session, entry) && (host === undefined || host === entry.host)) {
        out.push({ host: entry.host, session, ...labeled, wakes: true });
        continue;
      }
      agents ??= mcpAgents();
      const agent = agents.find((candidate) => candidate.session === session && (host === undefined || host === candidate.host));
      // One that was connected and is not now has ended, though it wrote through MCP too.
      const ended = keepEnded && !!agent && !!entry && !isLive(entry) && !isWakeFallback(session, entry);
      if (agent && !ended) {
        const deleted = keepEnded && isPlainTag(item) && options.deleted?.(session, agent.last_at) === true;
        out.push({ host: agent.host, session, ...(agent.name ? { name: agent.name } : {}), ...labeled, wakes: options.started?.(session) === true, ...(deleted ? { ended: true } : {}) });
        continue;
      }
      // Known, but as another agent than the tag names: say that, not "not live".
      const known = !ended && ((entry && (isLive(entry) || isWakeFallback(session, entry))) || agents.some((candidate) => candidate.session === session));
      if (known) mismatched.push(session);
      else {
        const wrote = store.latestAgentMessages().get(session)?.author;
        const from = host ?? entry?.host ?? (wrote && isAgentAuthor(wrote) ? wrote.host : null) ?? null;
        // Not heard yet by an Inbox that just started, or woken by the Inbox itself: there until known to be gone.
        const there = from !== null && (!entry || entry.wakeOnly !== undefined) && askerLive(session);
        if (keepEnded && isPlainTag(item)) out.push({ host: from, session, ...labeled, wakes: there, ...(there ? {} : { ended: true }) });
        else {
          missing.push(session);
          missingNames.push(typeof label === "string" && label.trim() ? label.trim() : from ? inboxHostName(from) : "The agent you tagged");
        }
      }
    }
    if (old.length > 0) {
      // Name the host's own command (owner approval "reload-hosts"): `/reload-plugins` in Claude Code,
      // `/reload` in Pi, `/restart` in Oh My Pi, `opencode2 reload` for OpenCode 2, with the update first
      // when the plugin on disk is itself behind this Inbox.
      const fixes = [
        ...new Set(
          old.map((session) => {
            const entry = sessions.get(session)!;
            return tagUpdateFix(runtimeOf(entry.host, entry.plugin), outdatedOf(entry));
          }),
        ),
      ];
      throw new InboxError(
        "tag_needs_update",
        `A session you tagged runs an older Plannotator that can't be tagged: nothing was sent. ${fixes.join(" ")} Or remove the tag.`,
        { sessions: old },
      );
    }
    if (mismatched.length > 0) {
      throw new InboxError(
        "tag_host_mismatch",
        "A session you tagged is another agent than the tag says: nothing was sent. Remove the tag and pick the session from the list again.",
        { sessions: mismatched },
      );
    }
    if (missing.length > 0) {
      throw endedTagRefusal(missingNames, missing);
    }
    return out;
  };

  /** Whether a session is live now with a connection that understands tags (so a notice reaches it truthfully). */
  const wakesTagged = (session: string): boolean => {
    const entry = sessions.get(session);
    return !!entry && ((isLive(entry) && entry.tags) || isWakeFallback(session, entry));
  };

  /**
   * The live session that answers Ask AI for `session`, and its host: itself, or the session its conversation goes
   * on under (`standInOf`: after /clear, a fork or a resume) when that one is the same agent, `host`. Only a
   * connection whose poll said `ask`; else null.
   */
  const askerOf = (session: string, host: string | null): { session: string; host: string } | null => {
    const stand = standInOf(session);
    if (!stand || stand.entry.ask !== true) return null;
    if (stand.session !== session && stand.entry.host !== host) return null;
    return { session: stand.session, host: stand.entry.host };
  };

  /** How a session is connected now (live, no grace), or null when its connection does not poll. */
  const connectionOf = (asked: string): InboxRecipientConnection | null => {
    // A session whose conversation goes on under another id is connected as that one is.
    const stand = standInOf(asked);
    const polls = options.pollsItself?.(asked) ? { polls: true as const } : {};
    if (!stand) {
      if (options.wakeOnlyStatus?.(asked) === "alive") return { ...wakeOnlyConnection(), ...turnWaits(asked), ...uncertainOf(asked), ...wakeOnlyOff(asked), ...polls };
      // An agy CLI conversation that has not handed over: its line says what links it (the rule reads only that).
      const link = options.linkCommandOf?.(asked) ?? null;
      if (link) return { ...wakeOnlyConnection(), link_command: link };
      if (holdsUnpolled(asked)) return { ...wakeOnlyConnection(), ...uncertainOf(asked) };
      // A session on another linked computer: as its computer last said it (busy, Send now), woken there.
      const far = options.farConnection?.(asked) ?? null;
      return far ? { ...wakeOnlyConnection(), busy: far.busy, send_now: far.send_now, ...uncertainOf(asked), ...(far.inbox_off ? { inbox_off: true as const } : {}) } : null;
    }
    const { session, entry } = stand;
    return {
      ...polls,
      busy: entry.busy,
      idle_since: entry.busy === false && entry.idleSince !== null ? iso(entry.idleSince) : null,
      send_now: entry.sendNow,
      ...(entry.held === true ? { held: true as const } : {}),
      ...(entry.inboxOff === true ? { inbox_off: true as const } : {}),
      outdated: outdatedOf(entry),
      engine: entry.engine,
      restart_command: restartCommandOf(session, entry),
      auto_send_after_ms: autoSendAfterMs,
      waits: Object.fromEntries(
        [...(waits.get(session) ?? new Map<string, WaitClock>())].map(([id, clock]) => [
          id,
          { since: iso(clock.since), auto_since: clock.autoSince === null ? null : iso(clock.autoSince), sending_since: clock.sendingSince === null ? null : iso(clock.sendingSince) },
        ]),
      ),
      ...uncertainOf(session, asked),
    };
  };

  /**
   * The live sessions a reply may go into by itself now: a turn runs and the
   * connection said it can take an item mid-turn (`send_now`). With `tags`:
   * whether the connection understands a reply it was only tagged in.
   */
  const steerableSessions = (): { session: string; tags: boolean }[] => {
    const out: { session: string; tags: boolean }[] = [];
    for (const [session, entry] of sessions) {
      if (isLive(entry) && entry.busy === true && entry.sendNow) out.push({ session, tags: entry.tags });
    }
    return out;
  };

  /** The fields a list row's delivery reads (`InboxStore.setDeliveryPresence`): `connectionOf` without its plugin checks. */
  const deliveryConnectionOf = (session: string): { busy: boolean | null; send_now: boolean; held?: true; inbox_off?: true; polls?: true; link_command?: string } | null => {
    const entry = standInOf(session)?.entry;
    const polls = options.pollsItself?.(session) ? { polls: true as const } : {};
    if (!entry) {
      if (options.wakeOnlyStatus?.(session) === "alive") {
        // As `connectionOf`: a row's line says what the thread's does.
        const turn = options.turnWaitsOf?.(session) ?? null;
        return { busy: turn ? true : null, send_now: turn?.steerable ?? false, ...wakeOnlyOff(session), ...polls };
      }
      // As `connectionOf`: the row's tooltip is then the thread's link line word for word.
      const link = options.linkCommandOf?.(session) ?? null;
      if (link) return { busy: null, send_now: false, link_command: link };
      return options.farConnection?.(session) ?? null;
    }
    return { busy: entry.busy, send_now: entry.sendNow, ...(entry.held === true ? { held: true as const } : {}), ...(entry.inboxOff === true ? { inbox_off: true as const } : {}), ...polls };
  };

  /**
   * The sessions with a waking message that `askerLive` reads as there, the only ones a row can call ended, each once
   * however it is known: a change means one of them ended or came back, so a row's "Session ended" may have moved
   * (`sessions` on `event: deliveries`). A turn starting, an MCP call or its window running out does not change it,
   * unless it moves a delivered reply's "Not answering" (below).
   */
  const presenceSignature = (): string => {
    const known = new Set([...sessions.keys(), ...mcpSeen.keys(), ...steering.keys(), ...continuations.claimed()]);
    const there = [...known].filter((session) => options.store.hasWakingMessage(session) && askerLive(session)).sort();
    // Whether the item each session took last reads stuck (`sessionStuck`): time alone makes a delivered row's "Not
    // answering", and a window reads a list of delivered rows again only for `sessions`. Read a second after the
    // store's own stamp of that delivery, so the rows have moved when this does.
    const stuck: string[] = [];
    for (const [id, entry] of sessions) {
      const kind = entry.tookAt === undefined ? undefined : sessionStuck(id, entry.tookAt + 1_000)?.kind;
      if (kind) stuck.push(`${id}x${kind}`);
    }
    return [now() - startedAt <= INBOX_ASKER_RESTART_GRACE_MS ? "g" : "", ...there, ...stuck.sort()].join("|");
  };

  /**
   * Everything the rows' delivery reads from the sessions, as one string:
   * which sessions are live, busy or idle, can take Send now, and are still
   * there for the asker grace (MCP presence and the Inbox's own start
   * included). Time alone changes it (a session stops polling, a grace runs
   * out), so the server compares it on a short timer and tells the windows
   * when it moved (`event: deliveries`). O(sessions), from memory.
   */
  const deliverySignature = (): string => {
    const t = now();
    // A session can take or return an item without a poll, a durable delivery or any other record.
    const parts: string[] = [t - startedAt <= INBOX_ASKER_RESTART_GRACE_MS ? "g" : "", String(deliveryChanges), `c:${continuations.signature()}`, `h:${store.handover.handedVersion()}`];
    for (const [id, entry] of sessions) {
      const recent = entry.holding > 0 || t - entry.lastSeen <= INBOX_ASKER_GRACE_MS;
      if (!recent) continue;
      const clocks = waits.get(id);
      // `o`: how many its session has not taken in INBOX_SENDING_FOR_MS, so a row that read Sending turns queued when one does.
      const clocked = clocks ? `w${clocks.size}a${[...clocks.values()].filter((clock) => clock.autoSince !== null).length}o${[...clocks.values()].filter((clock) => clock.sendingSince !== null && t - clock.sendingSince >= INBOX_SENDING_FOR_MS).length}` : "";
      parts.push(`${id}:${isLive(entry) ? 1 : 0}${entry.busy === null ? "n" : entry.busy ? "b" : "i"}${entry.sendNow ? "s" : ""}${entry.held ? "h" : ""}${entry.inboxOff ? "o" : ""}${clocked}`);
    }
    for (const [id, entry] of mcpSeen) {
      if (t - entry.lastSeen <= INBOX_ASKER_GRACE_MS) parts.push(`m:${id}`);
    }
    return parts.join("|");
  };

  /** The folder a restart runs in (shown with ~): where the session started, else where it works now. */
  const folderOf = (entry: SeenSession): string | null => {
    const path = entry.folder ?? entry.cwd;
    return path ? (options.displayFolder?.(path) ?? path) : null;
  };
  const restartCommandOf = (session: string, entry: SeenSession): string | null => {
    const folder = folderOf(entry);
    return folder && options.restartCommandOf ? options.restartCommandOf(entry.host, folder, session) : null;
  };

  const outdatedOf = (entry: SeenSession): InboxSessionOutdated | null => options.outdatedOf?.(entry.host, entry.plugin, entry.folder ?? entry.cwd) ?? null;

  /**
   * The live sessions of the Plannotator hosts, for Settings → Agents'
   * "Open sessions" row: each with what it loaded and whether a restart (or
   * an update) would bring it up to date. Newest first.
   */
  const hostSessions = (
    extra: (host: InboxToolHostId) => { installed: string | null; update_command: string | null },
  ): Partial<Record<InboxToolHostId, InboxHostSessions>> => {
    const out: Partial<Record<InboxToolHostId, InboxHostSessions>> = {};
    const hosts: readonly InboxToolHostId[] = ["claude-code", "pi", "opencode", "dsh", "cline", "openclaw", "hermes", "amp"];
    for (const [session, entry] of [...sessions].sort((a, b) => b[1].startedAt - a[1].startedAt)) {
      if (!isLive(entry) || !(hosts as readonly string[]).includes(entry.host)) continue;
      const host = entry.host as InboxToolHostId;
      const info = extra(host);
      const group = (out[host] ??= { running: 0, outdated: 0, installed: info.installed, update_command: info.update_command, sessions: [] });
      const outdated = outdatedOf(entry);
      const folder = folderOf(entry);
      const row: InboxOpenSession = {
        session,
        project: entry.root ? basename(entry.root) : entry.cwd ? basename(entry.cwd) : null,
        folder,
        started_at: iso(entry.startedAt),
        busy: entry.busy,
        plugin: entry.plugin?.version ?? null,
        outdated,
        restart_command: restartCommandOf(session, entry),
        ...(runtimeOf(entry.host, entry.plugin) ? { runtime: runtimeOf(entry.host, entry.plugin)! } : {}),
      };
      group.running += 1;
      if (outdated) group.outdated += 1;
      group.sessions.push(row);
    }
    return out;
  };

  /**
   * The version a `/reload-plugins` loads for this Claude Code session, when
   * the Inbox judges it outdated with a reload as the fix (`restart`): what a
   * poll answer tells a connection that reloads itself (INBOX_RELOAD_FIELD).
   * Null for any other session, or one that is up to date. The same judgment
   * as Settings → Agents and the sidebar, so the two never disagree.
   */
  const reloadOfferFor = (session: string): { installed: string | null } | null => {
    const entry = sessions.get(session);
    if (!entry || entry.host !== "claude-code") return null;
    const outdated = outdatedOf(entry);
    return outdated?.fix === "restart" ? { installed: outdated.installed ?? null } : null;
  };

  const reloadHold = createReloadHold(now);

  /**
   * What a poll answer carries about auto reload, only to a connection that
   * said it reloads itself (INBOX_AUTO_RELOAD_POLL_FIELD `true` in the poll
   * body): `{ reload: offer }` while reloadOfferFor has one and it may run
   * now, and how long to keep what waits back for it (inbox-reload-hold.ts).
   */
  const reloadAnswerFor = (session: string, body: Record<string, unknown>, waiting = false): { answer: { [INBOX_RELOAD_FIELD]?: { installed: string | null } }; holdMs: number | null; first: boolean } => {
    const offer = body[INBOX_AUTO_RELOAD_POLL_FIELD] === true ? reloadOfferFor(session) : null;
    if (!offer) {
      reloadHold.clear(session);
      return { answer: {}, holdMs: null, first: false };
    }
    const step = reloadHold.next(session, {
      version: offer.installed ?? "",
      waiting,
      busy: sessions.get(session)?.busy === true,
      onlyWhenWritten: () => options.reloadsOnlyWhenWritten?.(session) === true,
    });
    return { answer: step.offer ? { [INBOX_RELOAD_FIELD]: offer } : {}, holdMs: step.holdMs, first: step.first };
  };

  /**
   * Whether the sidebar's row counts this outdated Claude Code session: a
   * reload brings it up to date (`restart`), or its plugin on disk is itself
   * behind this Inbox (`update_plugin`: the update first, then the reload;
   * Settings → Agents, which the row opens, carries both steps). Once nothing
   * updates the plugin by itself, nothing else in plain view says so.
   */
  const claudeRowFix = (fix: string | undefined): boolean => fix === "restart" || fix === "update_plugin";

  /**
   * Live sessions the sidebar's row counts, per runtime (owner approval
   * "reload-hosts"): Claude Code's `restart` and `update_plugin` (its plugin
   * on disk is behind this Inbox, so the update comes first: `update_first`),
   * and Pi's, Oh My Pi's and OpenCode 2's `reload`. Pi's and OpenCode 2's
   * `update_extension` is not counted, as before: Settings carries it.
   */
  const restartAgents = (): InboxRestartAgents => {
    const runtimes: InboxRestartAgents["runtimes"] = {};
    let total = 0;
    let updateFirst = 0;
    for (const entry of sessions.values()) {
      if (!isLive(entry)) continue;
      const fix = outdatedOf(entry)?.fix;
      const claude = entry.host === "claude-code" && claudeRowFix(fix);
      if (!claude && fix !== "restart" && fix !== "reload") continue;
      const runtime = runtimeOf(entry.host, entry.plugin);
      if (!runtime) continue;
      runtimes[runtime] = (runtimes[runtime] ?? 0) + 1;
      total += 1;
      if (claude && fix === "update_plugin") updateFirst += 1;
    }
    return { total, runtimes, ...(updateFirst > 0 ? { update_first: updateFirst } : {}) };
  };

  /** Whether a session is live now (no grace: compose sends only to a session that polls). */
  const isSessionLive = (session: string): boolean => {
    const entry = sessions.get(session);
    return !!entry && isLive(entry);
  };

  /** A live session's turn state (a launched thread's run line); null when it is not live. */
  const runStateOf = (session: string): { busy: boolean | null; busySince: number | null; polls: number; idleSince: number | null; taken: number; tookId: string | null; tookAt: number | null; turnItem?: string; turnAt?: number; blocked?: InboxBlockedKind } | null => {
    const entry = sessions.get(session);
    return entry && isLive(entry)
      ? { busy: busyOf(entry), busySince: entry.busy === true ? (entry.busySince ?? null) : null, polls: entry.polls ?? 0, idleSince: entry.busy === false ? entry.idleSince : null, taken: entry.taken ?? 0, tookId: entry.tookId ?? null, tookAt: entry.tookAt ?? null, ...(entry.turnItem ? { turnItem: entry.turnItem, turnAt: entry.turnAt ?? entry.tookAt ?? 0 } : {}), ...(blockedOf(entry) ? { blocked: blockedOf(entry)! } : {}) }
      : null;
  };

  /**
   * Whether `session` of `host` holds or made a bridge poll within the live
   * window now: its connection (the Claude Code mod, Pi, OpenCode 2) will
   * hand it the person's reply as a turn. MCP activity never counts, nor a
   * session only the Inbox wakes (`seenWakeOnly`).
   */
  const pollsNow = (host: string, session: string): boolean => {
    const entry = sessions.get(session);
    return !!entry && entry.host === host && entry.wakeOnly === undefined && isLive(entry);
  };
  /** Whether `session` of `host` holds a bridge poll open right now (`pollsNow` also counts one that just ended). */
  const holdsPollNow = (host: string, session: string): boolean => {
    const entry = sessions.get(session);
    return !!entry && entry.host === host && entry.wakeOnly === undefined && entry.holding > 0;
  };

  /** `{ host?, session }` naming a live session or its live continuation, in any project (compose's Send). */
  const composeTarget = (to: unknown): { host: string; session: string; root: string | null } | null => {
    if (!to || typeof to !== "object" || Array.isArray(to)) {
      throw new InboxError("validation_error", "to: { host, session } of a live session.", { field: "to" });
    }
    const { host, session } = to as Record<string, unknown>;
    if (typeof session !== "string" || !session) throw new InboxError("validation_error", "to.session: the live session to send to.", { field: "to.session" });
    if (host !== undefined && typeof host !== "string") throw new InboxError("validation_error", "to.host: a string.", { field: "to.host" });
    const own = sessions.get(session);
    const target = standInOf(session) ?? (own && isWakeFallback(session, own) ? { session, entry: own } : null);
    if (!target || (host !== undefined && target.entry.host !== host)) return null;
    return { host: target.entry.host, session: target.session, root: target.entry.root };
  };

  const answer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });

  /**
   * The window's routes; null when the path is not one of them. A session carries its `label` here.
   * `sentFrom`: where the person wrote a New message, as the server told it from the request (inbox-sent-from.ts).
   */
  const route = async (req: Request, path: string, sentFrom: (body: Record<string, unknown>) => InboxSentFrom | null = () => null): Promise<Response | null> => {
    const sessionsMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/sessions$/.exec(path);
    if (sessionsMatch) {
      if (req.method !== "GET") return answer({ error: "Use GET." }, 405);
      await options.settleVerdicts?.();
      const found = liveFor(sessionsMatch[1]!);
      // Send to another session's rows (issue #2450): the label, absent when the session has none.
      const live = {
        ...found,
        sessions: found.sessions.map((session) => {
          const label = labelOf(session.session) ?? titleOf(session.session);
          return label ? { ...session, label } : session;
        }),
      };
      const { searchParams } = new URL(req.url);
      const asker = searchParams.get("asker");
      const askerConnection = asker ? connectionOf(asker) : null;
      // A connection may inspect the filesystem to judge whether it needs a restart.
      // Read each session once, including when it is both the asker and a recipient.
      const recipients = new Set(
        (searchParams.get("recipients") ?? "")
          .split(",")
          .map((session) => session.trim())
          .filter((session) => session !== ""),
      );
      options.refreshFar?.(recipients);
      const reopen = (searchParams.get("reopen") ?? "").split(",").filter(isInboxRecipientSessionId).slice(0, 50);
      return answer({
        serverSession,
        home: homedir(),
        project: live.project,
        sessions: live.sessions,
        // `connection` (additive): how that session is connected now, for the line under the person's message ("Queued", "Sending", Send now).
        // `stuck` (additive, absent when none): its items that session claimed and will never deliver. `no_turn` (additive):
        // its items in this thread Claude Code took and never ran.
        ...(asker ? { asker: { session: asker, live: askerLive(asker), connection: askerConnection, ...stuckField(sessionsMatch[1]!, asker), ...noTurnField(sessionsMatch[1]!, asker) } } : {}),
        // `recipients` (additive, "inbox-tag-agents"): how each session a reply tags is connected now, for its own line.
        ...(recipients.size > 0 ? { recipients: Object.fromEntries([...recipients].map((session) => [session, withNoTurn(sessionsMatch[1]!, session, session === asker ? askerConnection : options.tagWaitsForStart?.(sessionsMatch[1]!, session) ? null : connectionOf(session))])) } : {}),
        // `reopen` (additive): how a person gets back to each session named, for the thread's Details.
        ...(reopen.length > 0 && options.reopen ? { reopen: await options.reopen(sessionsMatch[1]!, reopen) } : {}),
      });
    }
    const sendNowMatch = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/send-now$/.exec(path);
    if (sendNowMatch) {
      if (req.method !== "POST") return answer({ error: "Use POST." }, 405);
      let body: Record<string, unknown> = {};
      try {
        const value = await req.json();
        body = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      } catch {
        throw new InboxError("validation_error", "body: expected a JSON object.");
      }
      if (checkServerSession(body, serverSession) === "mismatch") return answer(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
      return answer({ message: sendNow(sendNowMatch[1]!, typeof body.session === "string" && body.session ? body.session : null) });
    }
    const messageMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/message$/.exec(path);
    if (!messageMatch) return null;
    if (req.method !== "POST") return answer({ error: "Use POST." }, 405);
    let body: Record<string, unknown>;
    try {
      const value = await req.json();
      body = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    } catch {
      throw new InboxError("validation_error", "body: expected a JSON object.");
    }
    if (checkServerSession(body, serverSession) === "mismatch") return answer(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (typeof body.session !== "string" || !body.session) {
      throw new InboxError("validation_error", "session: the live session to write to.", { field: "session" });
    }
    const threadId = messageMatch[1]!;
    const target = liveFor(threadId).sessions.find((candidate) => candidate.session === body.session) ?? null;
    const give = readInboxCardGive(body.card);
    if (give) store.checkCardGive(give);
    const result = store.sendNewMessage(threadId, {
      body: body.body,
      idempotency_key: body.idempotency_key,
      to: target ? { host: target.host, session: target.session } : null,
      sent_from: sentFrom(body),
    });
    const given = give ? store.cardGiven(give, result.message) : null;
    if (!result.replayed) options.onSent?.(req, body, result.message);
    return answer({ message: result.message, replayed: result.replayed, ...(given ? { card: store.cardWire(given) } : {}) });
  };

  /**
   * Send now: the person's reply or message, delivered at once by its
   * session's connection (into the running turn when one runs). Refused when
   * that session's connection does not poll now or cannot deliver into a
   * running turn (`send_now_unavailable`). Once delivered it answers the
   * message as it is: the press asked for what already happened (a window
   * that had not seen the delivery yet, or a linked machine's outbox sending
   * it again after the first answer was lost), so it is no failure.
   */
  const sendNow = (messageId: string, session: string | null = null) => {
    const message = store.message(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    // A tagged session's own line (approval "inbox-tag-agents"): its own Send now.
    const tag = session && !store.isOwner(message, session) ? (message.tags?.find((t) => t.session === session) ?? null) : null;
    if (session && !tag && !store.isOwner(message, session)) throw new InboxError("not_addressed", "That session is not one this message goes to.");
    if (tag ? tag.delivery : message.delivery) return message;
    const recipient = tag ? { host: tag.host, session: tag.session } : store.recipientOf(message);
    if (!recipient) throw new InboxError("not_addressed", "Only your reply or message to an agent session can be sent now.");
    // Try again on one Claude Code never ran: every one of the thread's goes to that session once more, the pressed one last.
    if (noTurn(recipient.session, message.id)) {
      const others = noTurnIn(message.thread_id, recipient.session).filter((id) => id !== message.id);
      for (const id of [...others, message.id]) store.sendNotRun(id, recipient.session, continuations.familyOf(recipient.session));
      return store.message(message.id)!;
    }
    const connection = connectionOf(recipient.session);
    if (!connection?.send_now) {
      throw new InboxError(
        "send_now_unavailable",
        connection ? "This agent's connection cannot take a message mid-turn; it gets it when its turn ends." : "That session is not connected now; it gets this when it is back.",
      );
    }
    return store.requestDeliverNow(messageId, tag ? tag.session : null);
  };

  /** When `session` last went idle, live or not; null when never seen idle (Tidy's "Nothing to change"). */
  const lastIdleOf = (session: string): number | null => sessions.get(session)?.lastIdleSince ?? null;

  /** When `session` was last heard at all: a poll, a state event or an MCP tool call; null when never (thread steps' presence). */
  const lastHeardOf = (session: string): number | null => {
    const polled = sessions.get(session)?.lastSeen ?? null;
    const called = mcpSeen.get(session)?.lastSeen ?? null;
    return polled === null ? called : called === null ? polled : Math.max(polled, called);
  };

  /**
   * Evidence that `session` ended (thread steps' presence): it polled in this run and no longer does, or the
   * Inbox wakes it itself and knows its thread is gone. A session never seen polling is never ended here,
   * whatever host it names: it may read the thread at any time (inbox-compose.md, "Replying when the asking
   * session has ended").
   */
  const endedOf = (session: string): boolean => {
    if (options.wakeOnlyStatus?.(session) === "dead") return true;
    const entry = sessions.get(session);
    return !!entry && entry.wakeOnly === undefined && !isLive(entry);
  };

  /**
   * Whether this Inbox knows that a card's agent ended: a session it followed (its polls, in this run or an earlier
   * one) that is gone, or one it wakes itself whose host says so. Never one it hears only through tool calls, one that
   * has called since its polls stopped, or another computer's.
   */
  const cardAgentEnded = (session: string, host: string | null): boolean => {
    const woken = options.wakeOnlyStatus?.(session) ?? null;
    if (woken !== null) return woken === "dead";
    const entry = sessions.get(session);
    const called = mcpSeen.get(session)?.lastSeen;
    if (entry?.wakeOnly !== undefined || (called !== undefined && called > (entry?.lastSeen ?? 0))) return false;
    if (entry) return !isLive(entry) && continuations.heirOf(session) === null;
    if (host === null || INBOX_MCP_WAKING_HOSTS.includes(host) || !store.hasWakingMessage(session) || askerLive(session)) return false;
    return ["here", null].includes(store.sessionMachine(session));
  };

  /** When `session` last polled, and whether it holds a poll now; null for one that never polls (only the Inbox wakes it). */
  const lastPollOf = (session: string): { at: number; holding: boolean } | null => {
    const entry = sessions.get(session);
    return entry && entry.wakeOnly === undefined ? { at: entry.lastSeen, holding: entry.holding > 0 } : null;
  };

  /** Where a live session said it lives (its latest poll's place hint), in any app; null when it said none or is not live. */
  const saidPlaceOf = (session: string): InboxSessionPlace | null => {
    const entry = sessions.get(session);
    return entry && isLive(entry) ? (entry.place ?? null) : null;
  };

  /**
   * The Rex pane a live session said it lives in; null when it said none, another app, or is not live. A pane said by
   * its block alone (Rex 0.1) is placed in the session Rex says holds it (`rexSessionOf`); null until Rex has said.
   */
  const placeOf = (session: string): InboxPlace | null => {
    const place = saidPlaceOf(session);
    if (place?.kind !== "rex") return null;
    const held = place.session ?? options.rexSessionOf?.(place.block) ?? null;
    return held === null ? null : { kind: "rex", session: held, block: place.block };
  };

  /** The live sessions that said where they live (a Rex pane): what the delivery watch keeps Rex's read fresh for. */
  const placedSessions = (): string[] => [...sessions].flatMap(([session, entry]) => (entry.place?.kind === "rex" && isLive(entry) ? [session] : []));

  return {
    lastHeardOf,
    lastPollOf,
    endedOf,
    cardAgentEnded,
    pollStarted,
    placeOf,
    saidPlaceOf,
    placedSessions,
    stateChanged,
    seenWakeOnly,
    nameWakeOnly,
    pinCloud,
    liveFor,
    askerLive,
    sessionStuck,
    pendingOf,
    actingFor,
    /** The sessions `session` stands in for now (its conversation continues them, and they do not poll). */
    inheritedBy: continuations.inheritedBy,
    /** The live session standing in for `session` now, or null (the Agents list: one agent for one conversation). */
    continuedBy: continuations.heirOf,
    /** Every session id `session`'s conversation continues, nearest first. */
    continuesOf: continuations.lineOf,
    stuck,
    heldInTurn,
    noTurn,
    inboxOff: (session: string): boolean => {
      const entry = standInOf(session)?.entry;
      if (entry) return isLive(entry) && entry.inboxOff === true;
      return options.wakeOnlyStatus?.(session) === "alive" && options.sessionOff?.(session) === true;
    },
    /** Whether the session's own connection, at its last poll or `state` event, said the Inbox is off, live or not
     *  (Claude Code's `/plannotator-inbox off` lives only in its process: a chat that sleeps since says nothing). */
    lastPollSaidOff,
    markOff,
    keepsOwnOff: (session: string): boolean => {
      const entry = sessions.get(session);
      return !!entry && entry.wakeOnly === undefined && entry.pinned !== true && isLive(entry);
    },
    replyTarget,
    seenOverMcp,
    route,
    allLive,
    hostPolled,
    runtimeOfSession,
    agentSessions,
    agentsSignature,
    /** The sessions' clock (ms): "today" for the Agents section is by it. */
    clock: now,
    isSessionLive,
    runStateOf,
    tookItem,
    pollsNow,
    holdsPollNow,
    composeTarget,
    connectionOf,
    askerOf,
    deliveryConnectionOf,
    lastIdleOf,
    steerableSessions,
    autoSendAfterMs,
    trackWaits,
    hasAutoWait,
    waitClockOf,
    waitOf,
    deliveredIntoTurn,
    deliverySignature,
    presenceSignature,
    steerHanded,
    steerDone,
    hostOf: (session: string): string | null => sessions.get(session)?.host ?? mcpSeen.get(session)?.host ?? null,
    /** The folder a session started in (its conversation's), else where it works now; null when it never said. */
    workFolderOf: (session: string): string | null => {
      const entry = sessions.get(session);
      return entry ? (entry.folder ?? entry.cwd) : null;
    },
    /** The session `session`'s conversation goes on under and whether a connection polls for it now. */
    pollsFor: (session: string): { session: string; open: boolean; settling: boolean } => {
      const stand = standInOf(session);
      return { session: stand?.session ?? session, open: stand !== null && stand.entry.wakeOnly === undefined, settling: now() - startedAt <= INBOX_ASKER_RESTART_GRACE_MS };
    },
    hostSessions,
    reloadOfferFor,
    reloadAnswerFor,
    restartAgents,
    mcpAgents,
    tagTargets,
    wakesTagged,
    labels,
    titles,
    labelOf,
    titleOf,
    labelVersion,
  };
}

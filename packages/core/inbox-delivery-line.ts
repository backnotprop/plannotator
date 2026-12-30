/**
 * The line under the person's last reply or message: where it is now.
 *
 * The owner's request (2026-10-16): "The message should be less deceiving.
 * It should say this message is queued up or something. And then maybe an
 * option just to send it immediately." A reply to a session whose connection
 * wakes it (the Claude Code mod, Pi, OpenCode 2) is delivered as a turn by
 * itself once the session is idle, so the line says what it waits for, from
 * what the Inbox knows about that session's connection right now (its poll's
 * `busy`), and offers Send now while the session works and its connection
 * can put the reply into the running turn (`send_now`). A reply to an agent
 * that only reads the thread (MCP, OpenCode 1) keeps the truthful "it sees
 * it when it next reads this thread". Pure: Thread.tsx draws it.
 */

import {
  INBOX_ANTIGRAVITY_LINK_COMMAND,
  INBOX_SCRIPT_AUTHOR_NAME,
  inboxAutoSendInMinutes,
  inboxDeliveryState,
  inboxNotTakenYet,
  wholeMinutes,
  type InboxDeliverNowBy,
  inboxEngineTooOldForSendNow,
  inboxLoadedPredatesSendNow,
  inboxT3WaitOf,
  type InboxDeliveryReason,
  type InboxDeliveryState,
  type InboxReloadRuntime,
  type InboxSessionOutdated,
  type InboxSlashOutcome,
} from './inbox-types';

/** How the session the message goes to is connected now (the sessions route's `asker.connection`). */
export interface RecipientConnection {
  busy: boolean | null;
  idle_since: string | null;
  send_now: boolean;
  /** It runs an older Plannotator plugin than a restart loads (packages/server/inbox-restart.ts). Absent from an older Inbox. */
  outdated?: InboxSessionOutdated | null;
  /** Claude Code holds this session's replies until the person types there (absent: no). The line says "Stopped". */
  held?: boolean;
  inbox_off?: boolean;
  /** Claude Code's version as its poll said (absent or null: unknown). */
  engine?: string | null;
  /** `cd <folder> && claude --resume <id>`, when the Inbox knows the folder. Absent from an older Inbox. */
  restart_command?: string | null;
  /** How long a reply waits on this busy session before it goes in by itself. Absent from an older Inbox (never). */
  auto_send_after_ms?: number;
  /**
   * The server's clocks for the items waiting on this session, by id: since
   * when each waits on the busy session, and since when it may go in by
   * itself (null: not yet). Absent from an older Inbox.
   */
  waits?: Record<string, { since: string; auto_since: string | null; sending_since?: string | null }>;
  /**
   * Items that may not have reached this session (a Codex thread whose
   * `codex queue` call ran out of time): their line says saved, not queued.
   * Absent from an older Inbox and when none.
   */
  uncertain?: string[];
  /** Items Claude Code took for this session and never ran: not delivered, with Try again. Absent: none. */
  no_turn?: string[];
  /** Items its connection took for a session a reply tags, and will never deliver: not delivered. Absent: none. */
  stuck?: string[];
  handed?: string[];
  polls?: boolean;
  /** An agy CLI conversation not handed over yet: the command its agent runs once. The line says so, with Copy. Absent: none. */
  link_command?: string;
}

/** Whether an item may not have reached the session it was handed to (`connection.uncertain`), or was taken out of T3's queue. */
export function uncertainItem(connection: RecipientConnection | null | undefined, itemId: string, item?: { t3_removed?: unknown }): boolean {
  return connection?.uncertain?.includes(itemId) === true || item?.t3_removed === true;
}

export function handedItem(connection: RecipientConnection | null | undefined, itemId: string): boolean {
  return connection?.handed?.includes(itemId) === true;
}

/**
 * The wait inputs of `deliveryLine` for one item: the server's clock while it waits, its own record after the mark,
 * and whether the T3 wake says why it cannot put it in now (`t3_wait`, on a reply not delivered or taken back).
 */
export function waitInputs(
  connection: RecipientConnection | null | undefined,
  itemId: string,
  item: {
    wait_started_at?: string | null;
    deliver_now_by?: InboxDeliverNowBy | null;
    deliver_now_at?: string | null;
    into_turn?: boolean | null;
    t3_wait?: unknown;
    t3_queued?: unknown;
    delivery?: unknown;
    taken_back_at?: string | null;
  },
): Pick<DeliveryLineInput, 'waitingSince' | 'autoSince' | 'sendingSince' | 'nowBy' | 'nowAt' | 'intoTurn' | 'waitsOnT3'> {
  const clock = connection?.waits?.[itemId];
  return {
    waitingSince: clock?.since ?? item.wait_started_at ?? null,
    autoSince: clock?.auto_since ?? null,
    sendingSince: clock?.sending_since ?? null,
    nowBy: item.deliver_now_by ?? null,
    nowAt: item.deliver_now_at ?? null,
    intoTurn: item.into_turn ?? null,
    waitsOnT3: !item.delivery && !item.taken_back_at && inboxT3WaitOf(item) !== null,
  };
}

/**
 * Why Send now is not offered for a busy session, and what brings it back
 * (owner approval "restart-warning", 2026-10-19, the "Steps" line): the
 * session runs an older plugin than a restart loads (`restart`), or the
 * installed plugin is itself behind this Inbox (`update_plugin`).
 */
export interface RestartNote {
  fix: InboxSessionOutdated['fix'];
  /** The command that brings the session back as itself (Claude Code); null when the Inbox does not know its folder. */
  command: string | null;
  /** The plugin update command (`update_plugin`, `update_extension`). */
  updateCommand: string | null;
  /**
   * The runtime and its reload (owner approval "reload-hosts"): Claude Code
   * `/reload-plugins`, Pi `/reload`, Oh My Pi `/restart` (typed in the
   * session), OpenCode 2 `opencode2 reload` or `opencode2 plugin update` (run
   * in a shell), with OpenCode's fallback `opencode2 service restart`.
   */
  runtime: InboxReloadRuntime;
  reloadCommand: string;
  reloadWhere: 'session' | 'shell';
  fallbackCommand: string | null;
  /** OpenCode 2: the config pins this exact spec; it changes to `pinTo`, then `opencode2 reload`. */
  pinnedSpec: string | null;
  pinTo: string | null;
  /** OpenCode 2's `opencode2 plugin update` with no target: it updates every outdated plugin. */
  updatesAll: boolean;
}

/** Claude Code's reload (the mod reloads with the plugins). */
export const CLAUDE_RELOAD_COMMAND = '/reload-plugins';

/**
 * The restart note for a session that works now and has no Send now
 * because it runs an older plugin. Only then: an idle session gets the reply
 * at once anyway, and a session with Send now is not missing anything. An
 * engine too old for Send now stays quiet (a restart would not bring it; the
 * owner chose to say nothing about that, 2026-10-19).
 */
export function restartNote(connection: RecipientConnection | null | undefined): RestartNote | null {
  const outdated = connection?.outdated;
  if (!connection || !outdated || connection.busy !== true || connection.send_now) return null;
  if (inboxEngineTooOldForSendNow(connection.engine)) return null;
  // A session that loaded a plugin with Send now lacks it for another reason (its own Ask question holds the
  // turn, the engine refused a row): a restart would not change that, so the line never blames the plugin.
  if (!inboxLoadedPredatesSendNow(outdated.loaded)) return null;
  const command = connection.restart_command ?? null;
  const runtime = outdated.runtime ?? 'claude-code';
  const reload = {
    runtime,
    reloadCommand: outdated.reload_command ?? CLAUDE_RELOAD_COMMAND,
    reloadWhere: outdated.reload_where ?? 'session',
    fallbackCommand: outdated.fallback_command ?? null,
    pinnedSpec: outdated.pinned_spec ?? null,
    pinTo: outdated.pin_to ?? null,
    updatesAll: outdated.update_scope === 'all',
  } as const;
  if (runtime === 'claude-code') {
    if (outdated.fix === 'update_plugin') return { fix: outdated.fix, command, updateCommand: outdated.update_command ?? null, ...reload };
    if (outdated.fix !== 'restart') return null;
    return { fix: outdated.fix, command, updateCommand: null, ...reload };
  }
  // Pi, Oh My Pi, OpenCode 2: a reload alone, or the update first.
  if (outdated.fix === 'reload') return { fix: outdated.fix, command: null, updateCommand: null, ...reload };
  if (outdated.fix === 'update_extension' && (outdated.update_command || outdated.pinned_spec)) {
    return { fix: outdated.fix, command: null, updateCommand: outdated.update_command ?? null, ...reload };
  }
  return null;
}

export type DeliveryLineState = InboxDeliveryState;

export interface DeliveryLine {
  state: DeliveryLineState;
  text: string;
  /** The asking session ended: a clock, not a check. */
  ended?: boolean;
  /** Its session's connection took it and stopped while delivering it: that session never gets it, so it may move. */
  stuck?: boolean;
  /** Claude Code took it and started no turn for it: Try again sends it again. */
  noTurn?: boolean;
  /** Offer Send now: the session works and its connection can take the reply mid-turn. */
  sendNow?: boolean;
  inboxOff?: boolean;
  /**
   * It waits on a busy session (approval "inbox-busy-agent-reply"): since
   * when, whether it can go in now (`steerable`), and when it goes in by
   * itself (null: it will not). The band under the reply draws it with its
   * own minute clock (`undeliveredWords`). With `sending` (its session should
   * take it now: idle, or Send now pressed), the band reads "Sending to X…"
   * for its first minute, then "Undelivered N min · X has not taken it yet".
   */
  wait?: {
    since: string;
    steerable: boolean;
    autoSendAt: string | null;
    sending?: { from: string; now: boolean };
    /** How many of the thread's messages wait and go in together, this one among them (approval "inbox-send-all"); absent: it alone. */
    count?: number;
  };
  /** It went into the turn by itself after this many minutes ("went into its turn by itself after 5 min"). */
  autoAfterMin?: number;
  /** Marked to go in by itself, but it went in when the turn ended (the session's own Ask question held it). */
  turnEnded?: boolean;
  /** A command the line ends with, drawn as code with Copy (`link`: the agy hand-over). `text` then ends before it. */
  command?: string;
}

/**
 * The line for an agy CLI conversation that has not handed its agent API over (`link`), before its command.
 * Proposed words: the owner approves them word for word.
 */
export function inboxAntigravityLinkText(name: string): string {
  return `Saved for ${name}. To wake it, ask the agent to run:`;
}

/** The line's Copy for that command: its name and what it says once copied. Proposed words. */
export const INBOX_LINK_COMMAND_COPY = { label: 'Copy the command for the agent', announcement: 'Command copied.' } as const;

/**
 * A delivery line as one plain sentence, its command inline: for a place that cannot draw code with Copy (a 👍's
 * one-line summary, the list row's tooltip). Never a sentence that ends in "run:" with nothing after it.
 */
export function deliveryLinePlainText(line: Pick<DeliveryLine, 'text' | 'command'>): string {
  return line.command ? `${line.text} ${line.command}` : line.text;
}

/** The parts of the "Undelivered" band at `now`: "Undelivered 3 min", and what happens next. */
export interface UndeliveredWords {
  /** "Undelivered 3 min" (whole minutes, then hours, then days; "Undelivered" under a minute). */
  label: string;
  /** "goes in by itself in 2 min" / "in under a minute", or "it gets this when its turn ends". */
  next: string;
  /** It goes in by itself (the countdown shows). */
  auto: boolean;
}

/**
 * How long since `since`, in the Inbox's age units (a board card's "5m", "3h", "2d"): whole minutes under an hour,
 * whole hours under a day, then whole days; never seconds. Null under a minute. `spoken` spells every unit out for
 * an accessible name ("5 minutes"). A reply's wait here; the checklist's edge line too (inbox steps/edgeLine.ts).
 */
export function inboxAge(since: string, now: number): { short: string; long: string; spoken: string } | null {
  const minutes = wholeMinutes(since, now);
  if (minutes < 1) return null;
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return { short: `${minutes}m`, long: `${minutes} min`, spoken: plural(minutes, 'minute') };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { short: `${hours}h`, long: plural(hours, 'hour'), spoken: plural(hours, 'hour') };
  const days = Math.floor(hours / 24);
  return { short: `${days}d`, long: plural(days, 'day'), spoken: plural(days, 'day') };
}
const undeliveredAge = inboxAge;

/** "Undelivered 3 min", "Undelivered 2 hours", "Undelivered 1 day" ("Undelivered" under a minute). */
export function undeliveredLabel(since: string, now: number): string {
  const age = undeliveredAge(since, now);
  return age ? `Undelivered ${age.long}` : 'Undelivered';
}

/** The list row's short form (approval "inbox-row-byline", option A): "Undelivered 3m", "Undelivered 2h", "Undelivered 1d". */
export function undeliveredShort(since: string, now: number): string {
  const age = undeliveredAge(since, now);
  return age ? `Undelivered ${age.short}` : 'Undelivered';
}

/** How many wait: "3 undelivered, 2 min" ("3 undelivered" under a minute). */
function undeliveredCountLabel(count: number, since: string, now: number): string {
  const age = undeliveredAge(since, now);
  return age ? `${count} undelivered, ${age.long}` : `${count} undelivered`;
}

export function undeliveredWords(wait: NonNullable<DeliveryLine['wait']>, now: number): UndeliveredWords {
  if (wait.count && wait.count > 1) {
    const label = undeliveredCountLabel(wait.count, wait.since, now);
    if (!wait.autoSendAt) return { label, next: 'it gets them together when it finishes', auto: false };
    const left = inboxAutoSendInMinutes(wait.autoSendAt, now);
    return { label, next: left === null ? 'go in together now' : left === 0 ? 'go in together in under a minute' : `go in together in ${left} min`, auto: true };
  }
  const label = undeliveredLabel(wait.since, now);
  if (wait.autoSendAt) {
    const left = inboxAutoSendInMinutes(wait.autoSendAt, now);
    const next = left === null ? 'goes in by itself now' : left === 0 ? 'goes in by itself in under a minute' : `goes in by itself in ${left} min`;
    return { label, next, auto: true };
  }
  return { label, next: 'it gets this when its turn ends', auto: false };
}

/** "Sending to X…" or, after Send now, "Sending to X now…": the band's words while a `sending` wait is in its first minute. */
export function sendingText(wait: Pick<NonNullable<DeliveryLine['wait']>, 'sending' | 'count'>, name: string): string {
  const what = wait.count && wait.count > 1 ? `Sending ${wait.count} messages` : 'Sending';
  return wait.sending?.now ? `${what} to ${name} now…` : `${what} to ${name}…`;
}

/**
 * Its session should take it now (idle, or Send now pressed) and has not, past `INBOX_SENDING_FOR_MS`: "Undelivered
 * 10 min · Claude Code has not taken it yet" (the owner's report, 2026-12-10: "Sending to Claude Code…" for 36 min).
 */
export function notTakenText(wait: Pick<NonNullable<DeliveryLine['wait']>, 'since'>, name: string, now: number): string {
  return `${undeliveredLabel(wait.since, now)} · ${name} has not taken it yet`;
}

export interface DeliveryLineInput {
  /** "Claude Code", "Pi (another session)". */
  name: string;
  /** Delivered (or read by the agent) at; null while it waits. */
  deliveredAt: string | null;
  /** Formats a time for the line ("5:12 PM"). */
  time: (iso: string) => string;
  /** The session it goes to is woken by its connection (a waking agent message, or a message addressed to a live session). */
  wakes: boolean;
  /** The person pressed Send now (`deliver_now_at`). */
  sendingNow: boolean;
  /**
   * That session's connection as the Inbox knows it now: undefined while not
   * read yet or from an older Inbox (no `connection`), null when it does not
   * poll now.
   */
  connection: RecipientConnection | null | undefined;
  /** The asking session ended (a reply), with the asker's name for the line. */
  askerEnded?: { name: string } | null;
  /** Delivered, but what settled it was another agent's read: that agent's name ("Read by Claude Code, 6:25 PM"). */
  readBy?: string | null;
  /** A message addressed to a session that stopped before it took it (compose). */
  undelivered?: { host: string; /** A message the Inbox assistant could not place: no session was ever to take it. */ assistant?: boolean } | null;
  /** Its session's connection took it and stopped while delivering it (the sessions route's `asker.stuck`). */
  stuck?: boolean;
  /** Claude Code took it and started no turn for it (the sessions route's `asker.no_turn`). */
  noTurn?: boolean;
  handed?: boolean;
  /** The T3 wake says why it cannot put it in now (`t3_wait`): queued, whatever the connection's last poll says. */
  waitsOnT3?: boolean;
  /** When it began to wait on the busy session (the server's clock): the line says how long. */
  waitingSince?: string | null;
  /** When the clock toward going in by itself started (the server's); null: it does not go in by itself yet. */
  autoSince?: string | null;
  /** Since when its session should take it now (the server's clock); its "Sending" minute counts from then at the earliest. */
  sendingSince?: string | null;
  /** Delivered after the Inbox's own mark: whether it went into the running turn (`delivery.into_turn`). */
  intoTurn?: boolean | null;
  /** How many messages went in as one turn with it (`delivery.together`): "… · 3 messages together". */
  together?: number | null;
  /** What became of the slash command its words are (`delivery.slash`): "… · Started /x". */
  slash?: InboxSlashOutcome | null;
  /** Override the connection's wait before it goes in by itself (null: never, e.g. a 👍 note while they wait for the turn). */
  autoSendAfterMs?: number | null;
  /** Who asked for it to go now (`deliver_now_by`), and when (`deliver_now_at`). */
  nowBy?: InboxDeliverNowBy | null;
  nowAt?: string | null;
  /** `now`: the clock the words are written at (default `Date.now()`). */
  now?: number;
}

/** The line under a message the Inbox assistant could not place. */
export const INBOX_ASSISTANT_LEFT_TEXT = 'Not sent to an agent yet. Send it to a session.';

export function deliveryLine(input: DeliveryLineInput): DeliveryLine {
  const { name } = input;
  // The state is the shared rule's (packages/core/inbox-delivery.ts, through @plannotator/core/inbox-types), which also decides the list row's glyph.
  const decision = inboxDeliveryState({
    delivered: !!input.deliveredAt,
    undelivered: !!input.undelivered,
    stuck: !!input.stuck,
    noTurn: !!input.noTurn,
    handed: !!input.handed,
    waitsOnT3: !!input.waitsOnT3,
    askerEnded: !!input.askerEnded,
    wakes: input.wakes,
    sendingNow: input.sendingNow,
    connection: input.connection,
    waitingSince: input.waitingSince ?? null,
    autoSince: input.autoSince ?? null,
    sendingSince: input.sendingSince ?? null,
    intoTurn: input.intoTurn ?? null,
    nowBy: input.nowBy ?? null,
    nowAt: input.nowAt ?? null,
    autoSendAfterMs: input.autoSendAfterMs !== undefined ? input.autoSendAfterMs : (input.connection?.auto_send_after_ms ?? null),
    now: input.now,
  });
  // The Inbox assistant could not place it (its thread's line says why): no session was ever going to take it, so it
  // waits for the person to send it on, never for a session to be "resumed".
  const assistantLeftIt = decision.reason === 'undelivered' && input.undelivered?.assistant === true;
  const text = assistantLeftIt ? INBOX_ASSISTANT_LEFT_TEXT : deliveryText(decision.reason, {
    name,
    at: input.deliveredAt,
    readBy: input.readBy,
    time: input.time,
    undeliveredHost: input.undelivered?.host ?? name,
    endedName: input.askerEnded?.name ?? name,
    wait: decision.wait,
    autoAfterMin: decision.autoAfterMin,
    turnEnded: decision.turnEnded,
    together: input.together ?? undefined,
    now: input.now,
  });
  const command = decision.reason === 'link' ? input.connection?.link_command : undefined;
  return {
    state: decision.state,
    text: command ? inboxAntigravityLinkText(name) : decision.reason === 'delivered' ? withSlashOutcome(text, input.slash) : text,
    ...(command ? { command } : {}),
    ...(decision.reason === 'ended' ? { ended: true } : {}),
    ...(decision.reason === 'stuck' ? { stuck: true } : {}),
    ...(decision.reason === 'no_turn' ? { noTurn: true } : {}),
    ...(decision.reason === 'inbox_off' ? { inboxOff: true } : {}),
    ...(decision.reason === 'working' ? { sendNow: decision.sendNow } : {}),
    ...(decision.wait ? { wait: decision.wait } : {}),
    ...(decision.autoAfterMin !== undefined && decision.reason === 'delivered' ? { autoAfterMin: decision.autoAfterMin } : {}),
    ...(decision.turnEnded ? { turnEnded: true } : {}),
  };
}

/** A delivered line, with what became of the slash command the message is ("Started": its own turn may still run). */
export function withSlashOutcome(line: string, slash: InboxSlashOutcome | null | undefined): string {
  if (!slash) return line;
  return `${line} · ${slash.ran ? `Started /${slash.name}` : `/${slash.name} did not run`}`;
}

/** What a script's thread says after the person writes in it: no session is behind it to read the words. */
export const INBOX_SCRIPT_SAVED_TEXT = 'Saved, but no agent gets this: a script sent the message. To reach an agent, tag it with @.';

/** Saved for an agent no connection wakes; a script reads nothing, so its line says how to reach an agent instead. */
export function savedText(name: string): string {
  return name === INBOX_SCRIPT_AUTHOR_NAME ? INBOX_SCRIPT_SAVED_TEXT : `Saved for ${name}. It sees it when it next reads this thread.`;
}

/** The words for each case of the rule: the thread's line, and the list row's tooltip. */
export function deliveryText(
  reason: InboxDeliveryReason,
  words: {
    name: string;
    at: string | null;
    time: (iso: string) => string;
    undeliveredHost: string;
    /** Delivered by another agent's read: its name. */
    readBy?: string | null;
    endedName: string;
    /** It waits on a busy session (approval "inbox-busy-agent-reply"): "Undelivered 3 min · …". */
    wait?: DeliveryLine['wait'];
    /** It went into the turn by itself after this many minutes. */
    autoAfterMin?: number;
    /** Marked to go in by itself, it went in when the turn ended instead. */
    turnEnded?: boolean;
    /** This many messages went in as one turn. */
    together?: number;
    now?: number;
  },
): string {
  const { name } = words;
  switch (reason) {
    case 'delivered': {
      // Honest about a reply no connection wakes: another agent read it, which is not the agent it was for taking it.
      if (words.readBy && words.at) return `Read by ${words.readBy}, ${words.time(words.at)}`;
      const base = words.at ? `Delivered to ${name}, ${words.time(words.at)}` : `Delivered to ${name}`;
      if (words.together && words.together > 1) return `${base} · ${words.together} messages together`;
      if (words.autoAfterMin !== undefined) return `${base} · ${autoAfterText(words.autoAfterMin)}`;
      return words.turnEnded ? `${base} · ${TURN_ENDED_TEXT}` : base;
    }
    case 'undelivered':
      return `Not delivered. That ${words.undeliveredHost} session stopped before it took this. If it is resumed, it still gets it.`;
    case 'stuck':
      return `Not delivered. ${name} stopped while it was taking this, so it may not have it.`;
    case 'no_turn':
      return INBOX_NO_TURN_TEXT;
    case 'ended':
      return `Saved for ${words.endedName}. That session has ended; it gets this only if it's resumed.`;
    case 'reads':
      return savedText(name);
    case 'sending_now':
      if (words.wait && inboxNotTakenYet(words.wait, words.now ?? Date.now())) return notTakenText(words.wait, name, words.now ?? Date.now());
      return `Sending to ${name} now…`;
    case 'working': {
      if (!words.wait) return `Queued · ${name} is working; it gets this when its turn ends.`;
      const parts = undeliveredWords(words.wait, words.now ?? Date.now());
      return `${parts.label} · ${name} is working · ${parts.next}`;
    }
    case 'idle':
      if (words.wait && inboxNotTakenYet(words.wait, words.now ?? Date.now())) return notTakenText(words.wait, name, words.now ?? Date.now());
      return `Sending to ${name}…`;
    case 'away':
      return `Queued for ${name}; it gets this when its session is back.`;
    case 'next_turn':
      return `Queued for ${name}; it gets this as its next turn.`;
    case 'ack_pending':
      return `Goes to ${name} in a few seconds`;
    case 'stopped':
      return INBOX_STOPPED_REPLY_TEXT;
    case 'inbox_off':
      return INBOX_OFF_REPLY_TEXT;
    case 'handed':
      return `Handed to ${name}; it takes this at its next step.`;
    case 'link':
      return deliveryLinePlainText({ text: inboxAntigravityLinkText(name), command: INBOX_ANTIGRAVITY_LINK_COMMAND });
  }
}

/** The Sent row's line in the list, which knows no connection: queued for a waking agent, saved otherwise. */
export function sentRowLine(name: string, wakes: boolean | undefined): string {
  return wakes === true ? `Queued for ${name}; it gets this as its next turn.` : savedText(name);
}

/**
 * A Sent row whose last message is the person's Re-ask note (approval
 * "inbox-reask"): it stays Sent until the agent asks again, read or not.
 */
export function reaskRowLine(name: string, checkedAt: string | null, wakes: boolean | undefined): string {
  if (checkedAt) return `Asked ${name} to re-ask; waiting for its message.`;
  if (name === INBOX_SCRIPT_AUTHOR_NAME) return INBOX_SCRIPT_SAVED_TEXT;
  return wakes === true ? `Re-ask queued for ${name}; it gets this as its next turn.` : `Re-ask saved for ${name}. It sees it when it next reads this thread.`;
}

/**
 * A reply Claude Code refused because the person stopped that session: it
 * goes in once they type there (approval "inbox-stopped-reply", the owner's
 * exact words).
 */
export const INBOX_STOPPED_REPLY_TEXT = 'Stopped: goes in when you type in that session';

/** A reply Claude Code took and started no turn for (#5897): Try again sends it again. */
export const INBOX_NO_TURN_TEXT = 'Not delivered: Claude Code took it and no turn started';

export const INBOX_OFF_REPLY_TEXT = "Inbox off in that session: goes in when it's turned back on";

export const INBOX_OFF_LABEL = 'Inbox off';

/** An item the Inbox marked to go in by itself that waited for the turn to end (its own Ask question held it). */
export const TURN_ENDED_TEXT = 'went in when its turn ended';

/** "went into its turn by itself after 5 min". */
export function autoAfterText(minutes: number): string {
  return `went into its turn by itself after ${minutes} min`;
}

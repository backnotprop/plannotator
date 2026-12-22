/**
 * The list row's delivery glyph ("Ticks", approval "inbox-row-delivery",
 * 2026-10-20): its words, from the row's additive `delivery` field, which the
 * server decides with the thread's own rule (`inboxDeliveryState`). The
 * tooltip is the thread's line word for word (`deliveryText`); the row's
 * accessible name carries the state in words. Pure, for the tests.
 */
import { inboxAgentName, inboxNotTakenYet, inboxT3WaitLine, type InboxListRow, type InboxListSection, type InboxRowDelivery, type InboxDeliveryState } from '@plannotator/core/inbox-types';
import { deliveryText, INBOX_OFF_REPLY_TEXT, INBOX_STOPPED_REPLY_TEXT, type DeliveryLine } from './deliveryLine';
import { whenTime } from './format';
import { deliveryAgentName } from './scriptAuthor';

/** Whom it goes to, as the thread names it ("Claude Code", "Claude Code (another session)", an MCP agent's own name). */
const KNOWN_STATES: Record<InboxDeliveryState, true> = { delivered: true, undelivered: true, saved: true, queued: true, sending: true };

/** A delivery whose state this window knows. A newer Inbox (a linked computer) may send one it does not: then the row shows and says nothing of it. */
export function rowDeliveryKnown(d: InboxRowDelivery | null | undefined): d is InboxRowDelivery {
  return !!d && Object.hasOwn(KNOWN_STATES, d.state);
}

export function rowDeliveryName(d: InboxRowDelivery): string {
  const name = deliveryAgentName(d);
  return d.another_session ? `${name} (another session)` : name;
}

/** The tooltip: the thread's delivery line for the same state (a 👍's says so first). `session`: the session's own name, where it stands for its agent's. */
export function rowDeliveryLine(d: InboxRowDelivery, time: (iso: string) => string = whenTime, now: number = Date.now(), session: string | null = null): string {
  // It waits on T3 (approval "inbox-t3-reply-waiting-line"): the thread's line, word for word.
  if (d.t3_wait) return inboxT3WaitLine(d.t3_wait).text;
  const name = session ?? rowDeliveryName(d);
  // "Saved for <the agent that asked>": the session that asked may be another than the thread's first agent.
  const endedName = d.asking ? inboxAgentName({ kind: 'agent', ...d.asking }) : name;
  const text = deliveryText(d.reason, {
    name,
    at: d.at,
    readBy: d.read_by ? inboxAgentName({ kind: 'agent', host: d.read_by, name: null }) : null,
    time,
    undeliveredHost: name,
    endedName,
    wait: rowWait(d) ?? undefined,
    now,
    ...(d.state === 'delivered' && d.auto_after_min !== undefined ? { autoAfterMin: d.auto_after_min } : {}),
    ...(d.state === 'delivered' && d.turn_ended ? { turnEnded: true } : {}),
  });
  return d.kind === 'ack' ? `👍 Looks good · ${text}` : text;
}

/**
 * The row's wait on a busy session (approval "inbox-busy-agent-reply"):
 * "Undelivered N min", blue while it can go in now (`steerable`), grey when
 * it cannot. Also a reply its session should take now (idle, or Send now pressed) that it has not taken: with `now`,
 * only past its first minute (`inboxNotTakenYet`), grey. Null for every other state, and from an older Inbox.
 */
export function rowWait(d: InboxRowDelivery | null | undefined, now?: number): NonNullable<DeliveryLine['wait']> | null {
  if (!d?.waiting_since) return null;
  if (d.reason === 'working') return { since: d.waiting_since, steerable: d.steerable === true, autoSendAt: d.auto_send_at ?? null };
  if (d.reason !== 'idle' && d.reason !== 'sending_now') return null;
  // Its "Sending" minute counts from the session turning idle or the Send now press (`sending_since`), as the thread's.
  const wait = { since: d.waiting_since, steerable: false, autoSendAt: null, sending: { from: d.sending_since ?? d.waiting_since, now: d.reason === 'sending_now' } };
  return now === undefined || inboxNotTakenYet(wait, now) ? wait : null;
}

/**
 * The row's delivery as drawn at `now`: one decision with the badge (`rowWait`). A row the server last called `sending`
 * whose first minute is over (a kept list, a read that raced, an older Inbox) is queued, never the sending dots beside
 * "Undelivered N min".
 */
export function rowDeliveryAt(d: InboxRowDelivery, now: number): InboxRowDelivery {
  return d.state === 'sending' && rowWait(d, now)?.sending ? { ...d, state: 'queued' } : d;
}

/** The state in words, for the row's accessible name (the time follows it there). */
export function rowDeliverySpoken(d: InboxRowDelivery): string {
  const name = rowDeliveryName(d);
  // Held by a stopped Claude Code session (approval "inbox-stopped-reply"): the thread's words, not "queued".
  const held = d.reason === 'stopped' ? INBOX_STOPPED_REPLY_TEXT : d.reason === 'inbox_off' ? INBOX_OFF_REPLY_TEXT : null;
  const stopped = held ? held.charAt(0).toLowerCase() + held.slice(1) : null;
  // It waits on T3: the first words of the thread's line (approval "inbox-t3-reply-waiting-line"), not "queued".
  const t3 = d.t3_wait ? inboxT3WaitLine(d.t3_wait).text.split('.', 1)[0]! : null;
  // An agy conversation not linked yet: the tooltip's whole sentence, the command it runs included.
  const link = d.reason === 'link' && !t3 ? deliveryText('link', { name, at: d.at, time: whenTime, undeliveredHost: name, endedName: name }) : null;
  const words =
    t3 ??
    stopped ??
    (link && link.charAt(0).toLowerCase() + link.slice(1)) ??
    {
      delivered: `delivered to ${name}`,
      undelivered: 'not delivered',
      saved: `saved for ${name}`,
      sending: `sending to ${name}`,
      queued: `queued for ${name}`,
    }[d.state];
  const text = d.kind === 'ack' ? `Looks good, ${words}` : words;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The row's time: when it was delivered, once it was; else the thread's latest activity. */
export function rowTimeIso(row: InboxListRow): string {
  // A thread back from a snooze shows its return (a later message, when one came after it).
  if (row.snooze_back) return row.last_at;
  return row.delivery?.state === 'delivered' && row.delivery.at ? row.delivery.at : row.last_at;
}

/**
 * Whether an `event: deliveries` reads the list again: a session's label changed, a session ended or came back (a
 * row's "Session ended", on a row with no reply too), the agents moved while something draws them (`agentsShown`,
 * agentsList.ts), or some row's delivery can still move.
 */
export function deliveriesReadList(change: { labels: boolean; sessions: boolean; agents?: boolean } | undefined, sections: readonly InboxListSection[] | null, agentsShown = false): boolean {
  return !!change?.labels || !!change?.sessions || (!!change?.agents && agentsShown) || hasMovingDelivery(sections);
}

/**
 * Some row's delivery can still move with the live sessions, so
 * `event: deliveries` reads the list again: anything but delivered, and
 * saved for an agent that only reads the thread (`reads`), which only a store
 * line (its read) changes.
 */
export function hasMovingDelivery(sections: readonly InboxListSection[] | null): boolean {
  const moves = (d: InboxRowDelivery | null | undefined) => !!d && d.state !== 'delivered' && !(d.state === 'saved' && d.reason === 'reads');
  // A launched thread's row (`run` present, launch only) moves with its agent: Starting, Working, Stopped on you.
  return !!sections?.some((section) => section.threads.some((row) => moves(row.delivery) || row.run !== undefined));
}

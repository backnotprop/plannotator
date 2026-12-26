/**
 * A wake Claude Code takes but never runs (#5897). `$.prompt.submit` resolves the moment Claude Code took the prompt,
 * and a taken prompt is expected to start its turn within about a second. Claude Code 2.1.353 was seen taking one and
 * starting no turn for it: the reply read as delivered and nobody answered.
 *
 * So each reply has a state of its own, kept in its claim, and the proof of each step is the same: a turn, or a row of
 * the conversation, that names it (`(msg_…)`, on the first line of every wake). The states, who moves a reply from one
 * to the next and on what proof: docs/agent-guides/claude-code-mod.md, "A reply Claude Code takes and never runs".
 *
 * Only the mod's own main turns count: never one `prompt.submit` announced as someone else's (`fromUs: false`),
 * a question's, or one the mod aborts.
 */
import type { InboxReplyCommand } from './inbox-contract'

/** Idle time a taken wake may go without its turn starting before the poll says `taken_no_turn`. */
export const INBOX_TAKEN_NO_TURN_MS = 60_000

/** Whether `text` (a turn's words, a row of the conversation) names this reply as its wake does. */
export const namesReply = (text: string, id: string): boolean => text.includes(`(${id})`)

export interface TakenReply {
  readonly command: InboxReplyCommand
  /**
   * Rows of the conversation that named it before it went in: one sent again after a turn that failed has some. Null:
   * one sent again, and the conversation could not be read then; the first read that works counts them.
   */
  before: number | null
}

/** Replies handed to `$.prompt.submit` together, as a turn of their own: those of them not known to have run. */
export interface TakenWake {
  group: readonly TakenReply[]
  /** When it was handed over, and the tick that last counted its idle time. */
  readonly since: number
  seenAt: number
  idleMs: number
  /** `$.prompt.submit` has not answered yet (its turn may start first: `ran`). */
  submitting: boolean
  /** Replies a turn named while the submit had not answered. */
  readonly ran: Set<string>
  /** Said not run: `no_turn` is in their claims. */
  flagged: boolean
  /** Another process said it did not run, and this one could not read the conversation yet: looked at again every tick. */
  unread?: boolean
  /** Its lead's claim was seen on disk when it was handed over: gone later, the Inbox removed it (Try again). */
  readonly claimed: boolean
}

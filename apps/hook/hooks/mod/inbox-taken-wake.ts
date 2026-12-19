/**
 * A wake Claude Code takes but never runs (#5897). `$.prompt.submit` resolves the moment Claude Code took the prompt,
 * and a taken prompt is expected to start its turn within about a second. Claude Code 2.1.353 was seen taking one and
 * starting no turn for it: the reply read as delivered and nobody answered.
 *
 * So a wake that goes in as a turn of its own is delivered (`claims/<id>/delivered`, the bridge's `delivered`) only
 * when its main-loop turn starts (`InboxLink.onMainTurnStart`). Until then it is taken: its claim is held. No turn
 * after INBOX_TAKEN_NO_TURN_MS of idle (counted as the hand-over watch counts it, `idleStepOf`; busy time and a
 * compaction never count) and the poll says so (`undeliverable`, reason `taken_no_turn`); the claim is kept, since the
 * held submit may still run, and nothing is submitted again. A late start delivers it then, once.
 *
 * Only the mod's own main turns count: never one `prompt.submit` announced as someone else's (`fromUs: false`),
 * a question's, or one the mod aborts. A turn counts for a taken wake when its words match it, or when it names one
 * of that wake's reply ids (`(msg_…)`, as a wake another hook rewrote still does). Anything else never counts: the
 * person's prompt with no hook, a slash command, a task notification, or another prompt of this plugin's own (a plan
 * decision, a Send now pointer, a question) that carries the same frame.
 */
import type { InboxReplyCommand } from './inbox-contract'
import { sameQuestion } from './turns'

/** Idle time a taken wake may go without its turn starting before the poll says `taken_no_turn`. */
export const INBOX_TAKEN_NO_TURN_MS = 60_000

/** A wake handed to `$.prompt.submit` as a turn of its own, until its turn starts. */
export interface TakenWake {
  /** The words submitted. */
  readonly text: string
  /** The replies that go in as its turn, the first one leading: one unit. */
  readonly group: readonly InboxReplyCommand[]
  /** When it was handed over, and the tick that last counted its idle time. */
  readonly since: number
  seenAt: number
  idleMs: number
  /** `$.prompt.submit` has not answered yet (its turn may start first). */
  submitting: boolean
  /** Its turn started. */
  started: boolean
  /** No turn after INBOX_TAKEN_NO_TURN_MS of idle: said on the poll. */
  flagged: boolean
  /** Its lead's claim was seen on disk when it was handed over: gone later, the Inbox removed it (Try again). */
  readonly claimed: boolean
}

/**
 * The taken wake a main turn of the mod's own with `turnText` runs: the one whose words it holds whole (the longest,
 * as a group's wake holds its last reply's), else the one whose first and last lines it holds (the engine's frame and
 * trimming do not matter), else the oldest one whose reply ids it names. Null when none matches.
 */
export function takenWakeOf(taken: readonly TakenWake[], turnText: string): TakenWake | null {
  const waiting = taken.filter((one) => !one.started)
  const whole = waiting.filter((one) => turnText.includes(one.text.trim())).sort((a, b) => b.text.length - a.text.length)[0]
  return whole ?? waiting.find((one) => sameQuestion(turnText, one.text)) ?? waiting.find((one) => one.group.some((reply) => turnText.includes(`(${reply.id})`))) ?? null
}

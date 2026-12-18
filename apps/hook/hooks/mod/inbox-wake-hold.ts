/**
 * Why a wake waits after Claude Code refused it (`PromptDropped`), and when it is tried again.
 *
 * Claude Code's words for a refused `$.prompt.submit` (code.claude.com/docs/en/plugins/mods/api, "Calls and
 * background work after the user interrupts a turn" and "Calls refused in `claude -p` runs"):
 * - "the session was stopped and nobody has sent input since": the person stopped it (Esc, an interrupt). Theirs:
 *   nothing goes in until they type.
 * - "the prompt was removed from the queue before it ran": it left the queue without running. Passing: a retry
 *   either goes in or, if the person stopped the session, is refused with the words above.
 * - "the host has ended its input", "the run reached its --max-turns limit", "the run is past its --max-budget-usd
 *   limit": a retry gets the same answer.
 * Any other reason holds as a stop, unless a compaction ran around the refusal: a compaction ends by itself.
 */

export const DROP_STOPPED = 'the session was stopped and nobody has sent input since'
const DROP_LEFT_QUEUE = 'was removed from the queue before it ran'
const DROP_FINAL = ['the host has ended its input', 'its --max-turns limit', 'its --max-budget-usd limit']

/** After each refusal in a row, the wait before the next try; past the last, it waits for the person. */
export const WAKE_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000] as const
/** A refusal this close to a compaction's start or end is the compaction's. */
export const COMPACT_DROP_WINDOW_MS = 60_000

export type WakeHold =
  | { kind: 'retry'; reason: string; tries: number; retryAt: number }
  | { kind: 'input'; reason: string; droppedAt: number; gaveUp: boolean }

type DropKind = 'person' | 'passing' | 'final' | 'unknown'

export function dropKind(reason: string): DropKind {
  if (reason.includes(DROP_STOPPED)) return 'person'
  if (reason.includes(DROP_LEFT_QUEUE)) return 'passing'
  if (DROP_FINAL.some((words) => reason.includes(words))) return 'final'
  return 'unknown'
}

/** The hold after a refusal at `now`; `compaction`: one ran around it. A run of retries goes on to its bound. */
export function holdAfterDrop(reason: string, compaction: boolean, previous: WakeHold | null, now: number): WakeHold {
  const kind = dropKind(reason)
  const retrying = previous?.kind === 'retry'
  if (kind !== 'passing' && !(kind === 'unknown' && (compaction || retrying))) return { kind: 'input', reason, droppedAt: now, gaveUp: false }
  const tries = previous?.kind === 'retry' ? previous.tries + 1 : 1
  const delay = WAKE_RETRY_DELAYS_MS[tries - 1]
  if (delay === undefined) return { kind: 'input', reason, droppedAt: now, gaveUp: true }
  return { kind: 'retry', reason, tries, retryAt: now + delay }
}

/** A compaction ended at `endedAt` (Claude Code raises `session.compact` as it installs, after a refusal it caused). */
export function holdAfterCompaction(hold: WakeHold | null, endedAt: number): WakeHold | null {
  if (!hold) return null
  if (hold.kind === 'retry') return { ...hold, retryAt: Math.min(hold.retryAt, endedAt) }
  if (hold.gaveUp || dropKind(hold.reason) !== 'unknown' || endedAt - hold.droppedAt > COMPACT_DROP_WINDOW_MS) return hold
  return { kind: 'retry', reason: hold.reason, tries: 1, retryAt: endedAt }
}

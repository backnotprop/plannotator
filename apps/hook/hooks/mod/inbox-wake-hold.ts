/**
 * Why a wake waits after Claude Code refused it (`PromptDropped`), and when it is tried again.
 *
 * Claude Code's words for a refused `$.prompt.submit` (code.claude.com/docs/en/plugins/mods/api, "Calls and
 * background work after the user interrupts a turn" and "Calls refused in `claude -p` runs"):
 * - "the session was stopped and nobody has sent input since": the person stopped it (Esc, an interrupt). Theirs:
 *   nothing goes in until they type.
 * - "the prompt was removed from the queue before it ran": it left the queue without running. Passing, unless the
 *   person stopped a turn since their last input (`turn.complete` with `isAborted`). An Esc with no turn running
 *   raises no such event: then only Claude Code refusing the retry with the stop's words keeps the reply out.
 * - "the host has ended its input", "the run reached its --max-turns limit", "the run is past its --max-budget-usd
 *   limit": a retry gets the same answer.
 * Any other reason holds as a stop, unless a compaction ran around the refusal: a compaction ends by itself.
 */

export const DROP_STOPPED = 'the session was stopped and nobody has sent input since'
const DROP_LEFT_QUEUE = 'was removed from the queue before it ran'
const DROP_FINAL = ['the host has ended its input', 'its --max-turns limit', 'its --max-budget-usd limit']

/** After each refusal in a row, the wait before the next try; past the last, it waits for the person. */
export const WAKE_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000] as const
/** A refusal this soon after a compaction ended is the compaction's. */
export const COMPACT_DROP_WINDOW_MS = 60_000
/** A compaction whose end never came (its hook failed) stops counting after this. */
export const COMPACTING_MAX_MS = 15 * 60_000

/** `input` waits for the person: `refused` (a reason that does not pass), `stopped` (the person's stop), `gave_up` (every retry refused). */
export type WakeHold =
  | { kind: 'retry'; reason: string; tries: number; retryAt: number }
  | { kind: 'input'; reason: string; droppedAt: number; cause: 'refused' | 'stopped' | 'gave_up' }

type DropKind = 'person' | 'passing' | 'final' | 'unknown'

export function dropKind(reason: string): DropKind {
  if (reason.includes(DROP_STOPPED)) return 'person'
  if (reason.includes(DROP_LEFT_QUEUE)) return 'passing'
  if (DROP_FINAL.some((words) => reason.includes(words))) return 'final'
  return 'unknown'
}

/**
 * The hold after a refusal at `now`. `compaction`: one ran around it; `stopped`: the person stopped a turn since
 * their last input. A run of retries goes on to its bound.
 */
export function holdAfterDrop(reason: string, context: { compaction: boolean; stopped: boolean }, previous: WakeHold | null, now: number): WakeHold {
  const kind = dropKind(reason)
  if (context.stopped || kind === 'person') return { kind: 'input', reason, droppedAt: now, cause: 'stopped' }
  const retrying = previous?.kind === 'retry'
  if (kind !== 'passing' && !(kind === 'unknown' && (context.compaction || retrying))) return { kind: 'input', reason, droppedAt: now, cause: 'refused' }
  const tries = previous?.kind === 'retry' ? previous.tries + 1 : 1
  const delay = WAKE_RETRY_DELAYS_MS[tries - 1]
  if (delay === undefined) return { kind: 'input', reason, droppedAt: now, cause: 'gave_up' }
  return { kind: 'retry', reason, tries, retryAt: now + delay }
}

/** The person stopped a turn at `now`: a hold that could still be retried waits for their input. */
export function holdAfterStop(hold: WakeHold | null, now: number): WakeHold | null {
  if (!hold || (hold.kind === 'input' && hold.cause !== 'refused')) return hold
  return { kind: 'input', reason: hold.reason, droppedAt: now, cause: 'stopped' }
}

/**
 * A compaction was installed at `endedAt` (Claude Code raises `session.compact` only then, so a refusal at the start
 * of a long one is older than any window): a hold refused for an unknown reason is tried again, however old.
 * Unchanged, the same hold comes back.
 */
export function holdAfterCompaction(hold: WakeHold | null, endedAt: number): WakeHold | null {
  if (!hold) return null
  if (hold.kind === 'retry') return hold.retryAt <= endedAt ? hold : { ...hold, retryAt: endedAt }
  if (hold.cause !== 'refused' || dropKind(hold.reason) !== 'unknown') return hold
  return { kind: 'retry', reason: hold.reason, tries: 1, retryAt: endedAt }
}

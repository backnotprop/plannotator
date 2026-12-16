/**
 * What keeps one reply's hand-over from blocking every later one (`InboxLink.deliverNext`), and the small log
 * that lets the next such incident be read without `PLANNOTATOR_MOD_DEBUG`.
 *
 * `$.prompt.submit` waits for the session to be idle, then resolves the moment Claude Code took the prompt as a turn
 * (a refusal resolves `{ drop }`). It does not wait for the turn to end. So while the session is idle a healthy
 * hand-over settles within about a second; one still unsettled after INBOX_HANDOVER_STUCK_MS of idle (busy time is
 * never counted, so a long turn the person or the agent runs meanwhile is fine) is not likely to settle soon. The
 * link then lets the next reply go and says on the poll why this one has not landed (`undeliverable`, reason
 * `handover_unsettled`). Its claim stays live (`alive` renewed, never `reported`): the submit may still land, and a
 * claim the Inbox read as abandoned could be sent to another session too, delivering it twice. A pending submit
 * cannot be withdrawn, so it is never submitted again here. If it lands after all, the link writes `delivered` and
 * acknowledges it once, as on time; if Claude Code refuses it (`{ drop }`), the claim is given back and it waits
 * for the person's next input, as on time.
 *
 * Idle time is counted tick by tick, each step at most INBOX_HANDOVER_IDLE_STEP_MAX_MS (`idleStepOf`): the clock is
 * wall time, and a laptop's sleep or a clock jump must not read as a minute of idle.
 *
 * A reply that cannot even be claimed (`claim_failed`, `fresh_null`) is tried again every tick, as before; once it
 * has failed for INBOX_UNDELIVERABLE_AFTER_MS the poll says so (`undeliverable`) and the log has one line.
 */
import type { Host } from './host'
import { INBOX_UNDELIVERED_AFTER_MS } from './inbox-contract'

/** Idle time a hand-over may stay unsettled before the queue moves on (the Inbox's own "undelivered" age). */
export const INBOX_HANDOVER_STUCK_MS = INBOX_UNDELIVERED_AFTER_MS
/** The most idle time one tick (every second) may add: a longer gap is a sleep, a stalled timer or a clock jump. */
export const INBOX_HANDOVER_IDLE_STEP_MAX_MS = 5_000

/** The idle time a tick `gapMs` after the last one adds (never negative, never more than the step bound). */
export function idleStepOf(gapMs: number): number {
  return Number.isFinite(gapMs) ? Math.min(Math.max(gapMs, 0), INBOX_HANDOVER_IDLE_STEP_MAX_MS) : 0
}
/** How long the same reply may fail before it is claimed, tick after tick, before the poll says so. */
export const INBOX_UNDELIVERABLE_AFTER_MS = 60_000
/** Reasons a reply was not claimed that repeat while nothing changes, as opposed to one-off races. */
export const INBOX_REPEATING_REASONS: ReadonlySet<string> = new Set(['claim_failed', 'fresh_null'])
/** The log's name in the session's inbox folder, and the lines it keeps. */
export const INBOX_HANDOVER_LOG = 'handover.log'
export const INBOX_HANDOVER_LOG_LINES = 50
const LINE_MAX = 300

/** What the poll carries while a reply keeps failing before it is claimed (INBOX_UNDELIVERABLE_POLL_FIELD). */
export interface InboxUndeliverable {
  id: string
  reason: string
  since: number
}

/**
 * Notes each failure before a claim and answers the reply to report once the same one has failed for
 * INBOX_UNDELIVERABLE_AFTER_MS (any repeating reason; the latest reason is the one said). A reply that is claimed,
 * or no longer waits, clears it.
 */
export class RepeatedFailure {
  private failing: InboxUndeliverable | null = null
  private reported = false

  /** True the first time this failure crosses the bound (log it then). */
  note(id: string, reason: string, now: number): boolean {
    if (!INBOX_REPEATING_REASONS.has(reason)) return false
    if (this.failing?.id !== id) {
      this.failing = { id, reason, since: now }
      this.reported = false
    } else this.failing = { ...this.failing, reason }
    if (this.reported || now - this.failing.since < INBOX_UNDELIVERABLE_AFTER_MS) return false
    this.reported = true
    return true
  }

  clear(id?: string): void {
    if (id === undefined || this.failing?.id === id) {
      this.failing = null
      this.reported = false
    }
  }

  /** What the poll says now: the reply and its latest reason, once past the bound. */
  current(): InboxUndeliverable | null {
    return this.reported ? this.failing : null
  }
}

/**
 * One line per event in `<session inbox folder>/handover.log`, the newest INBOX_HANDOVER_LOG_LINES kept, written
 * whatever `PLANNOTATOR_MOD_DEBUG` says. Ids, reasons and times only: never a message's words. A failure to write is
 * ignored.
 */
export class HandoverLog {
  private chain: Promise<void> = Promise.resolve()

  constructor(
    private readonly host: Host,
    private readonly path: string,
  ) {}

  write(event: string, fields: Record<string, string | number>): Promise<void> {
    this.chain = this.chain.then(async () => {
      const now = await this.host.now()
      const parts = Object.entries(fields).map(([key, value]) => `${key}=${String(value).replace(/\s+/g, '_')}`)
      const line = `${new Date(now).toISOString()} ${event} ${parts.join(' ')}`.slice(0, LINE_MAX)
      const before = await this.host.readFile(this.path).catch(() => '')
      const kept = before.split('\n').filter(Boolean).slice(-(INBOX_HANDOVER_LOG_LINES - 1))
      await this.host.writeFile(this.path, `${[...kept, line].join('\n')}\n`)
    }).catch(() => undefined)
    return this.chain
  }
}

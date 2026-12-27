/**
 * Claude Code's "You should know" notes, told to the Inbox (docs/agent-guides/claude-code-mod.md, "Side notes").
 *
 * Claude Code's built-in plugin `cc-plugin-you-should-know` now and then asks the model on the side whether the person
 * is missing something, and shows what it finds above the prompt. It keeps each note with `$.store.set('sessions', …)`,
 * one entry per session, which register.ts hears. That shape is Claude Code's own and may change: an entry not
 * recognised here is no note, so the worst case is that no notes show in the Inbox.
 */
import type { InboxBridgeSideNote } from './inbox-contract'

export function isSideNoteSave(origin: unknown, key: unknown): boolean {
  const by = origin as { plugin?: unknown; tier?: unknown } | null | undefined
  return key === 'sessions' && by?.tier === 'builtin' && by.plugin === 'cc-plugin-you-should-know'
}

/** The note standing for `session` in what the plugin saved, or null. */
export function savedSideNote(saved: unknown, session: string): InboxBridgeSideNote | null {
  const entry = Array.isArray(saved) ? (saved.find((one) => one?.id === session) as { tag?: unknown; view?: Record<string, unknown> } | undefined) : undefined
  const view = entry?.view
  if (view?.kind !== 'offer' || typeof view.line !== 'string' || typeof view.shownAt !== 'number') return null
  return {
    id: `${session}:${view.shownAt}`,
    label: typeof entry?.tag === 'string' ? entry.tag : 'You should know',
    line: view.line,
    explanation: typeof view.explanation === 'string' ? view.explanation : '',
  }
}

/** Notes wait here until the Inbox has them: before the first poll answer, or while it is away. */
const WAITING_MAX = 20

export class SideNoteFeed {
  private wanted = false
  private readonly heard = new Set<string>()
  private waiting: InboxBridgeSideNote[] = []
  private sending = false

  /** `send`: true once the Inbox took it. */
  constructor(private readonly send: (note: InboxBridgeSideNote) => Promise<boolean>) {}

  /** What a poll answer said. An older Inbox never asks: those notes stay in the terminal, and none waits for its update. */
  asked(wanted: boolean): void {
    this.wanted = wanted
    if (!wanted) this.waiting = []
  }

  add(note: InboxBridgeSideNote | null): void {
    if (!note || this.heard.has(note.id)) return
    this.heard.add(note.id)
    this.waiting = [...this.waiting, note].slice(-WAITING_MAX)
    void this.tick()
  }

  async tick(): Promise<void> {
    if (!this.wanted || this.sending) return
    this.sending = true
    try {
      for (let note = this.waiting[0]; note && (await this.send(note).catch(() => false)); note = this.waiting[0]) {
        // By itself, not the first: the list may have changed while it was on its way.
        this.waiting = this.waiting.filter((one) => one !== note)
      }
    } finally {
      this.sending = false
    }
  }
}

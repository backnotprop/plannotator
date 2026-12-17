/**
 * What this session's subagents are doing, told to the Inbox (experimental
 * switch `subagents`, docs/agent-guides/inbox-subagents.md).
 *
 * Nothing is sent, read or kept until a poll answer asks (`wanted`). Then one
 * event at most every SUBAGENT_SEND_MS, whatever the number of subagents: the
 * list when it changed, and each one's steps since the last event. Keep the
 * whole written reply for the open view and just the end of thinking.
 */
import { INBOX_SUBAGENT_REPORT_MAX, INBOX_SUBAGENTS_MAX, type InboxBridgeStep, type InboxBridgeSubagent, type InboxBridgeSubagentReport, type InboxBridgeSubagentSteps, type InboxSubagentOrder, type InboxSubagentState } from './inbox-contract'

export const SUBAGENT_SEND_MS = 1_000
/** The list is read again this often while one is at work: an end no hook told (killed, a lost agent) still lands. */
export const SUBAGENT_LIST_MS = 10_000
/** How many steps one subagent may have waiting; the oldest go first. */
const STEPS_WAITING_MAX = 60
const THINKING_KEPT = 300
const NAME_MAX = 80

/** One entry of `$.agent.list()`, as far as it is read here. */
export interface EngineSubagent {
  id?: unknown
  description?: unknown
  type?: unknown
  status?: unknown
  parentId?: unknown
  name?: unknown
}

const oneLine = (value: unknown, max: number): string => {
  if (typeof value !== 'string') return ''
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

const STATES: Record<string, InboxSubagentState> = {
  pending: 'working',
  running: 'working',
  waiting: 'waiting',
  idle: 'waiting',
  completed: 'done',
  failed: 'failed',
  killed: 'stopped',
}

/** Its task in the words it was started with; else its name, else its kind. */
export function subagentName(agent: EngineSubagent): string {
  return oneLine(agent.description, NAME_MAX) || oneLine(agent.name, NAME_MAX) || oneLine(agent.type, NAME_MAX) || 'Subagent'
}

/** Inbox message and thread ids. */
const INBOX_IDS = /\bmsg_[0-9A-HJKMNP-TV-Z]{26}\b/g
const NAMED_MAX = 8

/** The Inbox ids a subagent's prompt names, only the ids: the prompt itself never leaves this process. */
export function namedThreads(prompt: unknown): string[] {
  return typeof prompt === 'string' ? [...new Set(prompt.match(INBOX_IDS) ?? [])].slice(0, NAMED_MAX) : []
}

/** The engine's list as the Inbox takes it: the ones at work first, at most INBOX_SUBAGENTS_MAX. `named`: ids by subagent. */
export function bridgeSubagents(list: readonly EngineSubagent[], named: ReadonlyMap<string, string[]> = new Map()): InboxBridgeSubagent[] {
  const out: InboxBridgeSubagent[] = []
  for (const agent of list) {
    if (typeof agent?.id !== 'string' || !agent.id) continue
    const state = STATES[String(agent.status)]
    if (!state) continue
    const type = oneLine(agent.type, NAME_MAX)
    out.push({
      id: agent.id,
      name: subagentName(agent),
      ...(type ? { type } : {}),
      state,
      ...(typeof agent.parentId === 'string' && agent.parentId ? { parent: agent.parentId } : {}),
      ...(named.get(agent.id)?.length ? { threads: named.get(agent.id) } : {}),
    })
  }
  const atWork = (agent: InboxBridgeSubagent) => (agent.state === 'working' || agent.state === 'waiting' ? 0 : 1)
  return out.sort((a, b) => atWork(a) - atWork(b)).slice(0, INBOX_SUBAGENTS_MAX)
}

export interface SubagentFeedOptions {
  now(): Promise<number>
  list(): Promise<readonly EngineSubagent[]>
  tell?(id: string, text: string): Promise<void>
  stop?(order: InboxSubagentOrder): Promise<void>
  /** True once the Inbox took it. */
  send(body: { agents?: InboxBridgeSubagent[]; steps?: InboxBridgeSubagentSteps[]; reports?: InboxBridgeSubagentReport[]; refused?: number[] }): Promise<boolean>
}

export class SubagentFeed {
  private wantedBy: string | null = null
  private readonly waiting = new Map<string, InboxBridgeStep[]>()
  private readonly reports = new Map<string, string>()
  /** Orders waiting to be carried out, and the ones taken already: the Inbox says each again until it sees it done. */
  private orders: InboxSubagentOrder[] = []
  private readonly taken = new Set<number>()
  private refused: number[] = []
  private known: InboxBridgeSubagent[] = []
  /** Ids the prompts of starts not on the list yet named, by their task's words; then by subagent. */
  private prompts: { task: string; ids: string[] }[] = []
  private readonly named = new Map<string, string[]>()
  private sentList = ''
  private stale = false
  private listedAt = 0
  private sentAt = 0
  private sending = false
  private carrying = false

  constructor(private readonly options: SubagentFeedOptions) {}

  get on(): boolean {
    return this.wantedBy !== null
  }

  /** Each subagent is told of the Inbox at its first turn (the switch `subagents`, `subagents_wanted`). */
  told = false

  /** What the last poll answer said. Another word than before: an Inbox that knows nothing yet. */
  wanted(by: string | null, told = false): void {
    this.told = by !== null && told
    if (by === this.wantedBy) return
    this.wantedBy = by
    this.sentList = ''
    this.stale = by !== null
    // Another Inbox counts its orders from one.
    this.orders = []
    this.taken.clear()
    this.refused = []
    if (by === null) {
      this.prompts = []
      this.named.clear()
      this.waiting.clear()
      this.reports.clear()
      this.known = []
    }
  }

  step(id: string, event: InboxBridgeStep): void {
    if (!this.on) return
    const events = this.waiting.get(id) ?? []
    this.waiting.set(id, events)
    const last = events[events.length - 1]
    if (event.kind === 'words') {
      const keep = event.as === 'writing' ? 65536 : THINKING_KEPT
      if (last?.kind === 'words' && last.as === event.as) last.text = (last.text + event.text).slice(-keep)
      else events.push({ ...event, text: event.text.slice(-keep) })
    } else events.push(event)
    if (events.length > STEPS_WAITING_MAX) events.splice(0, events.length - STEPS_WAITING_MAX)
    // Started, ended, or not on the list yet: its name and state are read at the next send.
    if (event.kind === 'turn_start' || event.kind === 'turn_end' || !this.known.some((agent) => agent.id === id)) this.stale = true
  }

  /** A start (the Agent tool's call): the Inbox ids its prompt names go with it once it is on the list. */
  prompted(description: unknown, prompt: unknown): void {
    const ids = namedThreads(prompt)
    if (!this.on || ids.length === 0) return
    this.prompts = [...this.prompts, { task: oneLine(description, NAME_MAX), ids }].slice(-20)
    this.stale = true
  }

  order(orders: readonly InboxSubagentOrder[]): void {
    for (const one of orders) {
      if (!this.on || this.taken.has(one.n)) continue
      this.taken.add(one.n)
      this.orders.push(one)
    }
  }

  /**
   * One a tick: a hundred picked up after a restart never start in the same second. Every Stop goes first, and at once:
   * the one whose Stop was pressed, then what it had started, so it cannot start that anew.
   */
  private async carryOut(): Promise<void> {
    const stops = this.orders.filter((one) => one.op === 'stop')
    const now = stops.length > 0 ? stops : this.orders.slice(0, 1)
    this.orders = this.orders.filter((one) => !now.includes(one))
    const { tell, stop } = this.options
    const carry = (one: InboxSubagentOrder) => {
      const done = one.op === 'stop' ? stop?.(one) : tell?.(one.id, one.text ?? '')
      return (done ?? Promise.reject(new Error('not here'))).catch(() => this.refused.push(one.n))
    }
    await Promise.all(now.filter((one) => !one.along).map(carry))
    await Promise.all(now.filter((one) => one.along).map(carry))
    this.stale = true
  }

  /** What `id` handed back as it ended. A resumed one's next report takes its place. */
  report(id: string, text: string): void {
    const said = text.trim()
    if (!this.on || !said) return
    this.reports.set(id, said.length > INBOX_SUBAGENT_REPORT_MAX ? `${said.slice(0, INBOX_SUBAGENT_REPORT_MAX - 1)}…` : said)
    this.stale = true
  }

  /**
   * Who `id` is, for a call it makes. Said whether or not the Inbox asks for subagents: what is only for the session
   * itself (its changed rules) must not go to a subagent. Its name is read only while the Inbox asks.
   */
  async who(id: string): Promise<{ id: string; name: string }> {
    if (this.on && !this.known.some((agent) => agent.id === id)) await this.readList()
    return { id, name: this.known.find((agent) => agent.id === id)?.name ?? 'Subagent' }
  }

  private async readList(): Promise<void> {
    const list = await this.options.list().catch(() => null)
    if (!list) return
    for (const agent of list) {
      if (typeof agent?.id !== 'string' || this.named.has(agent.id)) continue
      const at = this.prompts.findIndex((one) => one.task === oneLine(agent.description, NAME_MAX))
      if (at < 0) continue
      this.named.set(agent.id, this.prompts[at]!.ids)
      this.prompts.splice(at, 1)
    }
    this.known = bridgeSubagents(list, this.named)
    this.listedAt = await this.options.now()
    this.stale = false
  }

  async tick(): Promise<void> {
    if (!this.on || this.sending) return
    if (this.orders.length > 0 && !this.carrying) {
      this.carrying = true
      void this.carryOut().finally(() => (this.carrying = false))
    }
    const now = await this.options.now()
    if (now - this.sentAt < SUBAGENT_SEND_MS) return
    const working = this.known.some((agent) => agent.state === 'working' || agent.state === 'waiting')
    if (!this.stale && this.waiting.size === 0 && this.reports.size === 0 && !(working && now - this.listedAt >= SUBAGENT_LIST_MS)) return
    this.sending = true
    try {
      if (this.stale || now - this.listedAt >= SUBAGENT_LIST_MS) await this.readList()
      const list = JSON.stringify(this.known)
      const steps = [...this.waiting].map(([id, events]) => ({ id, events }))
      // Told once even when empty: a session that came back without the ones it had says so.
      const agents = list !== this.sentList
      const reports = [...this.reports].map(([id, text]) => ({ id, text }))
      const refused = this.refused
      if (!agents && steps.length === 0 && reports.length === 0 && refused.length === 0) return
      this.refused = []
      const by = this.wantedBy
      this.waiting.clear()
      this.reports.clear()
      this.sentAt = now
      const taken = await this.options.send({ ...(agents ? { agents: this.known } : {}), ...(steps.length ? { steps } : {}), ...(reports.length ? { reports } : {}), ...(refused.length ? { refused } : {}) }).catch(() => false)
      if (taken) {
        if (agents && this.wantedBy === by) this.sentList = list
        return
      }
      // Not taken: kept in order for the next send, with what came meanwhile after it.
      if (!this.on) return
      this.refused = [...refused, ...this.refused]
      for (const { id, text } of reports) if (!this.reports.has(id)) this.reports.set(id, text)
      for (const { id, events } of steps) this.waiting.set(id, [...events, ...(this.waiting.get(id) ?? [])].slice(-STEPS_WAITING_MAX))
    } finally {
      this.sending = false
    }
  }
}

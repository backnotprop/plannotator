/**
 * A wake Claude Code takes but never runs (#5897, inbox-taken-wake.ts). Seen with Claude Code 2.1.353: `$.prompt.submit`
 * resolved and no turn started; the reply read as delivered and nobody answered. The failures these catch, each
 * "sent twice or never": a reply recorded delivered before its turn starts; a taken reply never said not started, or
 * submitted again by itself; a late start not delivered; the person's own turn read as the wake's; a rewritten own turn
 * missed; a reply that ran said not delivered; busy time, a compaction or a clock jump counted as a minute of idle; the
 * word lost with the process that had it; Try again leaving one of the wake's replies behind.
 * The real controller over a memory host, no Inbox.
 */
import { describe, expect, test } from 'bun:test'
import { PlannotatorMod } from './controller'
import { PromptDropped } from './host'
import { inboxRegistryPathOf, inboxSessionDirOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_UNDELIVERABLE_POLL_FIELD, type InboxReplyCommand } from './inbox-contract'
import { INBOX_HANDOVER_LOG } from './inbox-handover-watch'
import { fakeHost, type FakeHost } from './testing/fake-host'

const DATA = '/data'
const SESSION = 'sess-1'
const DIR = inboxSessionDirOf(DATA, SESSION)
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const REPLY = {
  type: 'reply',
  id: 'msg_first',
  thread_id: 'msg_thread1',
  reply_to: 'msg_ask1',
  subject: 'Runner',
  body: 'Use the ARM runner.',
  url: 'http://127.0.0.1:4100/#thread=msg_thread1',
} as InboxReplyCommand
const CLAIM = `${DIR}/claims/${REPLY.id}`

/** How Claude Code words a plugin's prompt at turn.start. */
const framed = (text: string) => `The plannotator plugin sent a message: ${text}`

async function ticks(host: FakeHost, n: number) {
  for (let i = 0; i < n; i += 1) {
    host.clock += 1_000
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/** `from`: the next process of the same session, over the first one's files. */
function world(commands: readonly InboxReplyCommand[] = [REPLY], from?: FakeHost) {
  const host = fakeHost()
  if (from) {
    host.files = from.files
    host.clock = from.clock
    host.randomHex = (bytes) => 'cd'.repeat(bytes)
  }
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const polls: Record<string, unknown>[] = []
  // Every `delivered` the Inbox is told, as sent: a reply delivered twice shows twice.
  const delivered: string[] = []
  const events: Record<string, unknown>[] = []
  const waiting = new Map(commands.map((one) => [one.id, one]))
  host.onFetch = (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) {
      polls.push(record)
      return { status: 200, ok: true, text: JSON.stringify({ commands: [...waiting.values()] }) }
    }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === 'delivered') {
      events.push(record)
      if (waiting.has(String(record.id))) delivered.push(String(record.id))
      waiting.delete(String(record.id))
    }
    return { status: 200, ok: true, text: '{}' }
  }
  const mod = new PlannotatorMod(host, { sessionId: SESSION, dataDir: DATA, interactive: true, inboxTools: [] })
  const link = mod.inbox!
  let turns = 0
  /** A main-loop turn with `text` starts; `end` completes it. */
  const start = async (text: string) => {
    const id = `turn-${++turns}`
    await mod.onTurnStart(id, text)
    await new Promise((resolve) => setTimeout(resolve, 0))
    return { id, end: () => mod.onTurnComplete(id, '', false) }
  }
  /** The person's own prompt: `prompt.submit` announces it (`fromUs: false`), then its turn starts. */
  const typed = async (text: string) => {
    mod.onPromptEntered({ text, fromUs: false, originKind: 'composer' })
    return start(text)
  }
  const wakes = () => host.submits.filter((text) => text.includes(REPLY.body))
  const log = () => host.files.get(`${DIR}/${INBOX_HANDOVER_LOG}`) ?? ''
  const said = () => polls.at(-1)?.[INBOX_UNDELIVERABLE_POLL_FIELD] as { id: string; reason: string } | undefined
  /** Try again in the Inbox (`store.sendNotRun`): the claim is removed. */
  const tryAgain = (id: string) => {
    for (const path of [...host.files.keys()]) if (path === `${DIR}/claims/${id}` || path.startsWith(`${DIR}/claims/${id}/`)) host.files.delete(path)
  }
  const noTurn = (id: string) => host.files.has(`${DIR}/claims/${id}/no_turn`)
  return { host, mod, link, waiting, polls, events, tryAgain, noTurn, delivered, start, typed, wakes, log, said }
}

describe('a wake is delivered when its turn starts', () => {
  test('the turn starts: delivered once, and nothing logged', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    expect(w.wakes()).toHaveLength(1)
    // Taken is not delivered yet.
    expect(w.delivered).toEqual([])
    const turn = await w.start(framed(w.wakes()[0]!))
    await ticks(w.host, 1)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.host.files.has(`${CLAIM}/delivered`)).toBe(true)
    await turn.end()
    await ticks(w.host, 130)
    expect(w.wakes()).toHaveLength(1)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.log()).toBe('')
    expect(w.said()).toBeUndefined()
    w.link.dispose()
  })

  test('no turn after a minute of idle: the claim is kept, the poll says taken_no_turn, one log line, and no second submit', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    await ticks(w.host, 55)
    expect(w.said()).toBeUndefined()
    await ticks(w.host, 10)
    expect(w.said()).toEqual(expect.objectContaining({ id: REPLY.id, reason: 'taken_no_turn' }))
    expect(w.host.files.has(`${CLAIM}/by`)).toBe(true)
    expect(w.host.files.has(`${CLAIM}/delivered`)).toBe(false)
    await ticks(w.host, 300)
    expect(w.wakes()).toHaveLength(1)
    expect(w.delivered).toEqual([])
    expect(w.log().match(/ taken_no_turn /g)).toHaveLength(1)
    expect(w.log()).not.toContain(REPLY.body)
    w.link.dispose()
  })

  test('a late start after that: delivered once, and the reason leaves the poll', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 70)
    expect(w.said()?.reason).toBe('taken_no_turn')
    const late = await w.start(framed(w.wakes()[0]!))
    await late.end()
    await ticks(w.host, 5)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.host.files.has(`${CLAIM}/delivered`)).toBe(true)
    expect(w.said()).toBeUndefined()
    expect(w.wakes()).toHaveLength(1)
    w.link.dispose()
  })

  test('the person\'s own prompt starting meanwhile does not deliver the reply', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    expect(w.wakes()).toHaveLength(1)
    const theirs = await w.typed('Also bump the version.')
    await theirs.end()
    await ticks(w.host, 3)
    expect(w.delivered).toEqual([])
    const turn = await w.start(framed(w.wakes()[0]!))
    await turn.end()
    await ticks(w.host, 1)
    expect(w.delivered).toEqual([REPLY.id])
    w.link.dispose()
  })

  test('fail closed: a turn of the mod\'s own whose words differ (rewritten by another hook) but name the reply still delivers it', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    const turn = await w.start(framed(`Inbox reply (${REPLY.id}), shortened by another hook.`))
    await turn.end()
    await ticks(w.host, 70)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.said()).toBeUndefined()
    w.link.dispose()
  })

  test('busy time, a compaction and a clock jump never count toward the minute', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    expect(w.wakes()).toHaveLength(1)
    await ticks(w.host, 40)
    // The person's turn runs for five minutes: the idle count starts over after it.
    const theirs = await w.typed('Run the whole test suite.')
    await ticks(w.host, 300)
    await theirs.end()
    await ticks(w.host, 40)
    // A compaction of five minutes: not idle either.
    await w.link.onCompactStart()
    await ticks(w.host, 300)
    await w.link.onCompactEnd()
    await ticks(w.host, 40)
    // The lid closes for an hour, and the clock jumps back a day: never a minute of idle.
    w.host.clock += 60 * 60_000
    await ticks(w.host, 2)
    w.host.clock -= 24 * 60 * 60_000
    await ticks(w.host, 1)
    expect(w.log()).toBe('')
    await ticks(w.host, 20)
    expect(w.log().match(/ taken_no_turn /g)).toHaveLength(1)
    expect(w.delivered).toEqual([])
    w.link.dispose()
  })

  test('the Inbox is told the turn began with it, so one that heard "busy" first still ties the turn to it', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    await w.start(framed(w.wakes()[0]!))
    await ticks(w.host, 1)
    expect(w.events).toEqual([expect.objectContaining({ id: REPLY.id, began_turn: true })])
    w.link.dispose()
  })

  test('a reply that ran is never said not delivered: its start missed, the conversation holds it; or the conversation cannot be read', async () => {
    const missed = world()
    missed.link.start()
    await ticks(missed.host, 3)
    missed.host.transcript = [{ role: 'user', text: framed(missed.wakes()[0]!) }]
    await ticks(missed.host, 70)
    expect(missed.delivered).toEqual([REPLY.id])
    expect(missed.noTurn(REPLY.id)).toBe(false)
    missed.link.dispose()
    const unread = world()
    unread.host.messages = async () => Promise.reject(new Error('no session'))
    unread.link.start()
    await ticks(unread.host, 73)
    expect(unread.delivered).toEqual([REPLY.id])
    expect(unread.log()).toBe('')
    unread.link.dispose()
  })

  test('sent again after a turn that failed, then taken and never run: the row of its first turn does not read as this one', async () => {
    const w = world()
    w.host.transcript = [{ role: 'user', text: framed(`Plannotator Inbox: Runner (${REPLY.id})`) }]
    w.link.start()
    await ticks(w.host, 73)
    expect(w.delivered).toEqual([])
    expect(w.noTurn(REPLY.id)).toBe(true)
    w.link.dispose()
  })

  test('the session ends with it taken and never run: not delivered, not given back; the next process says so and does not submit it, and Try again sends it once', async () => {
    const first = world()
    first.link.start()
    await ticks(first.host, 3)
    first.link.dispose()
    await ticks(first.host, 3)
    expect(first.delivered).toEqual([])
    expect(first.noTurn(REPLY.id)).toBe(true)
    const next = world([REPLY], first.host)
    next.link.start()
    await ticks(next.host, 90)
    expect(next.wakes()).toEqual([])
    expect(next.said()?.reason).toBe('taken_no_turn')
    expect(next.host.files.has(`${CLAIM}/reported`)).toBe(false)
    next.tryAgain(REPLY.id)
    await ticks(next.host, 5)
    expect(next.wakes()).toHaveLength(1)
    await (await next.start(framed(next.wakes()[0]!))).end()
    await ticks(next.host, 70)
    expect(next.wakes()).toHaveLength(1)
    expect(next.delivered).toEqual([REPLY.id])
    next.link.dispose()
  })

  test('two replies of one wake that never ran, then the next process: neither goes in by itself; a new reply takes both along, once', async () => {
    const later = { ...REPLY, id: 'msg_later', body: 'And pin the image.' } as InboxReplyCommand
    const first = world([REPLY, later])
    first.link.start()
    await ticks(first.host, 73)
    first.link.dispose()
    await ticks(first.host, 3)
    const next = world([REPLY, later], first.host)
    next.link.start()
    await ticks(next.host, 90)
    expect(next.host.submits).toEqual([])
    expect([next.noTurn(REPLY.id), next.noTurn(later.id)]).toEqual([true, true])
    const news = { ...REPLY, id: 'msg_news', body: 'Any news?' } as InboxReplyCommand
    next.waiting.set(news.id, news)
    await ticks(next.host, 6)
    expect(next.host.submits).toHaveLength(1)
    await (await next.start(framed(next.host.submits[0]!))).end()
    await ticks(next.host, 70)
    expect(next.host.submits).toHaveLength(1)
    expect(next.delivered).toEqual([REPLY.id, later.id, news.id])
    next.link.dispose()
  })

  test('the session ends as its turn began unseen: the conversation holds it, delivered', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    w.host.transcript = [{ role: 'user', text: framed(w.wakes()[0]!) }]
    w.link.dispose()
    await ticks(w.host, 3)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.noTurn(REPLY.id)).toBe(false)
  })

  test('Try again on two replies that went in as one wake: both go in again, once, together', async () => {
    const later = { ...REPLY, id: 'msg_later', body: 'And pin the image.' } as InboxReplyCommand
    const w = world([REPLY, later])
    w.link.start()
    await ticks(w.host, 73)
    expect([w.noTurn(REPLY.id), w.noTurn(later.id)]).toEqual([true, true])
    w.tryAgain(REPLY.id)
    w.tryAgain(later.id)
    await ticks(w.host, 5)
    expect(w.host.submits).toHaveLength(2)
    expect(w.host.submits[1]).toContain(REPLY.body)
    expect(w.host.submits[1]).toContain(later.body)
    await (await w.start(framed(w.host.submits[1]!))).end()
    await ticks(w.host, 70)
    expect(w.host.submits).toHaveLength(2)
    expect(w.delivered).toEqual([REPLY.id, later.id])
    w.link.dispose()
  })

  test('a new reply in the thread takes the one that never ran along, first and once; one in another thread leaves it', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 73)
    const other = { ...REPLY, id: 'msg_other', thread_id: 'msg_thread2', body: 'Other thread.' } as InboxReplyCommand
    w.waiting.set(other.id, other)
    await ticks(w.host, 5)
    expect(w.host.submits.at(-1)).toContain(other.body)
    expect(w.host.submits.at(-1)).not.toContain(REPLY.body)
    await (await w.start(framed(w.host.submits.at(-1)!))).end()
    expect(w.noTurn(REPLY.id)).toBe(true)
    const next = { ...REPLY, id: 'msg_next', body: 'Any news?' } as InboxReplyCommand
    w.waiting.set(next.id, next)
    await ticks(w.host, 6)
    expect(w.host.submits).toHaveLength(3)
    const together = w.host.submits[2]!
    expect(together.indexOf(REPLY.body)).toBeGreaterThan(0)
    expect(together.indexOf(next.body)).toBeGreaterThan(together.indexOf(REPLY.body))
    await (await w.start(framed(together))).end()
    await ticks(w.host, 70)
    expect(w.host.submits).toHaveLength(3)
    expect(w.delivered).toEqual([other.id, REPLY.id, next.id])
    w.link.dispose()
  })

  test('a turn with neither its words nor this plugin\'s frame (the person\'s "hello?" with no prompt hook) never delivers it', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    const theirs = await w.start('hello?')
    await theirs.end()
    await ticks(w.host, 70)
    expect(w.delivered).toEqual([])
    expect(w.said()?.reason).toBe('taken_no_turn')
    w.link.dispose()
  })

  test('another prompt of this plugin with its frame (a plan decision) starting after the wake was taken never delivers it', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 70)
    expect(w.said()?.reason).toBe('taken_no_turn')
    const decision = await w.start(framed('Plan approved. Proceed with the implementation.'))
    await decision.end()
    await ticks(w.host, 5)
    expect(w.delivered).toEqual([])
    expect(w.said()?.reason).toBe('taken_no_turn')
    w.link.dispose()
  })

  test('two replies taken as one wake with no turn: the poll names the newest, the one the thread\'s line is for', async () => {
    const later = { ...REPLY, id: 'msg_later', body: 'And pin the image.' } as InboxReplyCommand
    const w = world([REPLY, later])
    w.link.start()
    await ticks(w.host, 3)
    expect(w.host.submits).toHaveLength(1)
    expect(w.host.submits[0]).toContain(later.body)
    await ticks(w.host, 70)
    expect(w.said()).toEqual(expect.objectContaining({ id: later.id, reason: 'taken_no_turn' }))
    w.link.dispose()
  })

  test('taken_no_turn is said over an older hand-over still unsettled: the one the window shows wins', async () => {
    const other = { ...REPLY, id: 'msg_other', thread_id: 'msg_thread2', subject: 'Other', body: 'Other thread.' } as InboxReplyCommand
    const w = world([REPLY, other])
    const submit = w.host.submit
    // The first hand-over never answers; the second is taken and starts no turn.
    w.host.submit = async (text) => (text.includes(REPLY.body) ? void w.host.submits.push(text) || new Promise<void>(() => undefined) : submit(text))
    w.link.start()
    await ticks(w.host, 70)
    expect(w.said()?.reason).toBe('handover_unsettled')
    await ticks(w.host, 70)
    expect(w.host.submits.some((text) => text.includes(other.body))).toBe(true)
    expect(w.said()).toEqual(expect.objectContaining({ id: other.id, reason: 'taken_no_turn' }))
    w.link.dispose()
  })

  const LATER = { ...REPLY, id: 'msg_later', body: 'And pin the image.' } as InboxReplyCommand
  const row = (text: string) => ({ role: 'user' as const, text: framed(text) })

  test('a reply written within the minute of one that never ran takes it along: both in one turn, first the older one, once', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 20)
    w.waiting.set(LATER.id, LATER)
    await ticks(w.host, 60)
    expect(w.host.submits).toHaveLength(2)
    const together = w.host.submits[1]!
    expect(together.indexOf(REPLY.body)).toBeGreaterThan(0)
    expect(together.indexOf(LATER.body)).toBeGreaterThan(together.indexOf(REPLY.body))
    await (await w.start(framed(together))).end()
    await ticks(w.host, 70)
    expect(w.host.submits).toHaveLength(2)
    expect(w.delivered).toEqual([REPLY.id, LATER.id])
    w.link.dispose()
  })

  test('a turn delivers only the replies it names: a late start of the first leaves the second not run', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 73)
    const alone = w.host.submits[0]!
    w.waiting.set(LATER.id, LATER)
    await ticks(w.host, 6)
    expect(w.host.submits).toHaveLength(2)
    await (await w.start(framed(alone))).end()
    await ticks(w.host, 2)
    expect(w.delivered).toEqual([REPLY.id])
    await ticks(w.host, 70)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.noTurn(LATER.id)).toBe(true)
    w.link.dispose()
  })

  test('the conversation shows one of two replies ran: that one is delivered, the other is not run', async () => {
    const w = world([REPLY, LATER])
    w.link.start()
    await ticks(w.host, 3)
    w.host.transcript = [row(`Plannotator Inbox: Runner (${REPLY.id})`)]
    await ticks(w.host, 70)
    expect(w.delivered).toEqual([REPLY.id])
    expect([w.noTurn(REPLY.id), w.noTurn(LATER.id)]).toEqual([false, true])
    w.link.dispose()
  })

  test('a conversation that never answers holds no reply back, and never calls one not run', async () => {
    const w = world()
    w.host.messages = () => new Promise(() => undefined)
    w.link.start()
    await ticks(w.host, 5)
    expect(w.wakes()).toHaveLength(1)
    await ticks(w.host, 70)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.noTurn(REPLY.id)).toBe(false)
    w.link.dispose()
  })

  test('sent again after a turn that failed, and the session ends within the minute: not run, not delivered', async () => {
    const w = world()
    w.host.transcript = [row(`Plannotator Inbox: Runner (${REPLY.id})`)]
    w.link.start()
    await ticks(w.host, 3)
    expect(w.wakes()).toHaveLength(1)
    w.link.dispose()
    await ticks(w.host, 3)
    expect(w.delivered).toEqual([])
    expect(w.noTurn(REPLY.id)).toBe(true)
    // The next process knows that old row too: it is no proof that this one ran.
    const next = world([REPLY], w.host)
    next.host.transcript = w.host.transcript
    next.link.start()
    await ticks(next.host, 5)
    expect(next.delivered).toEqual([])
    expect(next.wakes()).toEqual([])
    next.link.dispose()
  })

  test('the next process finds that a reply said not run did run: delivered, and not sent again', async () => {
    const first = world()
    first.link.start()
    await ticks(first.host, 73)
    expect(first.noTurn(REPLY.id)).toBe(true)
    first.link.dispose()
    const next = world([REPLY], first.host)
    next.host.transcript = [row(first.wakes()[0]!)]
    next.link.start()
    await ticks(next.host, 5)
    expect(next.delivered).toEqual([REPLY.id])
    expect(next.wakes()).toEqual([])
    next.link.dispose()
  })

  /** The next read of the conversation fails; the ones after it work. */
  const failsOnce = (host: FakeHost) => {
    const read = host.messages
    host.messages = async () => {
      host.messages = read
      throw new Error('busy')
    }
  }

  for (const reads of ['once', 'not until the person wrote again'] as const) {
    test(`said not run by the process before, but it ran, and the next one cannot read the conversation ${reads === 'once' ? 'at first' : reads}: never sent twice`, async () => {
      const first = world()
      first.link.start()
      await ticks(first.host, 73)
      expect(first.noTurn(REPLY.id)).toBe(true)
      first.link.dispose()
      const next = world([REPLY], first.host)
      next.host.transcript = [row(first.wakes()[0]!)]
      const read = next.host.messages
      if (reads === 'once') failsOnce(next.host)
      else next.host.messages = async () => Promise.reject(new Error('busy'))
      next.link.start()
      await ticks(next.host, 5)
      const news = { ...REPLY, id: 'msg_news', body: 'Any news?' } as InboxReplyCommand
      next.waiting.set(news.id, news)
      await ticks(next.host, 6)
      expect(next.host.submits).toHaveLength(1)
      expect(next.wakes()).toEqual([])
      await (await next.start(framed(next.host.submits[0]!))).end()
      next.host.messages = read
      await ticks(next.host, 6)
      expect(next.wakes()).toEqual([])
      expect([...next.delivered].sort()).toEqual([REPLY.id, news.id])
      next.link.dispose()
    })
  }

  test('said not run by the process before, but its turn started, and the conversation shows it only 5 s later: never sent twice', async () => {
    const first = world()
    first.link.start()
    for (let i = 0; i < 20 && first.wakes().length === 0; i += 1) await ticks(first.host, 1)
    first.link.dispose()
    await ticks(first.host, 1)
    expect(first.noTurn(REPLY.id)).toBe(true)
    const next = world([REPLY], first.host)
    next.link.start()
    await ticks(next.host, 5)
    expect(next.delivered).toEqual([])
    next.host.transcript = [row(first.wakes()[0]!)]
    const news = { ...REPLY, id: 'msg_news', body: 'Any news?' } as InboxReplyCommand
    next.waiting.set(news.id, news)
    await ticks(next.host, 6)
    expect(next.host.submits).toHaveLength(1)
    expect(next.wakes()).toEqual([])
    expect(next.delivered).toContain(REPLY.id)
    next.link.dispose()
  })

  test('one that never ran, left out while the conversation could not be read: the next reply takes it along', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 73)
    const news = { ...REPLY, id: 'msg_news', body: 'Any news?' } as InboxReplyCommand
    const read = w.host.messages
    w.host.messages = async () => Promise.reject(new Error('busy'))
    w.waiting.set(news.id, news)
    await ticks(w.host, 6)
    expect(w.wakes()).toHaveLength(1)
    w.host.messages = read
    await (await w.start(framed(w.host.submits.at(-1)!))).end()
    const next = { ...REPLY, id: 'msg_next', body: 'And now?' } as InboxReplyCommand
    w.waiting.set(next.id, next)
    await ticks(w.host, 6)
    expect(w.wakes()).toHaveLength(2)
    expect(w.host.submits.at(-1)).toContain(next.body)
    w.link.dispose()
  })

  test('sent again while the conversation cannot be read, then lost: the old row is no proof that it ran', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 73)
    w.host.transcript = [row(w.wakes()[0]!)]
    w.tryAgain(REPLY.id)
    failsOnce(w.host)
    await ticks(w.host, 78)
    expect(w.wakes()).toHaveLength(2)
    expect(w.delivered).toEqual([])
    expect(w.noTurn(REPLY.id)).toBe(true)
    w.link.dispose()
  })

  test('a new reply handed over while the conversation cannot be read, its start missed: its own row is proof that it ran', async () => {
    const w = world()
    const submit = w.host.submit
    let refusals = 1
    w.host.submit = async (text) => {
      // Refused first: nothing went in, so it is as new as before.
      if (refusals-- > 0) throw new PromptDropped('busy')
      w.host.transcript = [row(text)]
      return submit(text)
    }
    const read = w.host.messages
    w.host.messages = async () => Promise.reject(new Error('busy'))
    w.link.start()
    await ticks(w.host, 5)
    expect(w.wakes()).toHaveLength(0)
    await (await w.typed('hello?')).end()
    for (let i = 0; i < 20 && w.wakes().length === 0; i += 1) await ticks(w.host, 1)
    expect(w.wakes()).toHaveLength(1)
    w.host.messages = read
    await ticks(w.host, 73)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.noTurn(REPLY.id)).toBe(false)
    expect(w.wakes()).toHaveLength(1)
    w.link.dispose()
  })

  test('the Inbox\'s own note in the thread does not send a reply that never ran again', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 73)
    const note = { ...REPLY, id: 'msg_note', body: 'Set aside.', note: true } as InboxReplyCommand
    w.waiting.set(note.id, note)
    await ticks(w.host, 6)
    expect(w.host.submits.at(-1)).toContain(note.body)
    expect(w.wakes()).toHaveLength(1)
    expect(w.noTurn(REPLY.id)).toBe(true)
    w.link.dispose()
  })

  /** One poll answers without the reply (another session stands in for this one a while), the next has it again. */
  const leftOutOnce = async (w: ReturnType<typeof world>) => {
    const before = w.polls.length
    w.waiting.delete(REPLY.id)
    while (w.polls.length === before) await ticks(w.host, 1)
    w.waiting.set(REPLY.id, REPLY)
  }

  test('said not run, then one poll leaves it out: not submitted again by itself, and a late turn delivers it once', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 73)
    expect(w.noTurn(REPLY.id)).toBe(true)
    await leftOutOnce(w)
    await ticks(w.host, 30)
    expect(w.wakes()).toHaveLength(1)
    await (await w.start(framed(w.wakes()[0]!))).end()
    await ticks(w.host, 5)
    expect(w.delivered).toEqual([REPLY.id])
    expect(w.wakes()).toHaveLength(1)
    w.link.dispose()
  })

  test('taken, and one poll leaves it out within the minute: still said not run, and not submitted again', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 10)
    expect(w.wakes()).toHaveLength(1)
    await leftOutOnce(w)
    await ticks(w.host, 90)
    expect(w.wakes()).toHaveLength(1)
    expect(w.noTurn(REPLY.id)).toBe(true)
    w.link.dispose()
  })

  test('left out by a poll, then its claim removed: Try again submits it once more, and so does a move to another session and back', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 73)
    await leftOutOnce(w)
    await ticks(w.host, 5)
    expect(w.wakes()).toHaveLength(1)
    w.tryAgain(REPLY.id)
    await ticks(w.host, 73)
    expect(w.wakes()).toHaveLength(2)
    expect(w.noTurn(REPLY.id)).toBe(true)
    await leftOutOnce(w)
    // Moved back here (`store.readdressMessage`): the claim it left here is removed, as Try again does.
    w.tryAgain(REPLY.id)
    await ticks(w.host, 5)
    expect(w.wakes()).toHaveLength(3)
    await (await w.start(framed(w.wakes()[2]!))).end()
    await ticks(w.host, 70)
    expect(w.wakes()).toHaveLength(3)
    expect(w.delivered).toEqual([REPLY.id])
    w.link.dispose()
  })
})

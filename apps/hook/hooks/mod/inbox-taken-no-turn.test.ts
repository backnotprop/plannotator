/**
 * A wake Claude Code takes but never runs (#5897, inbox-taken-wake.ts). Seen with Claude Code 2.1.353: `$.prompt.submit`
 * resolved and no turn started; the reply read as delivered and nobody answered. The failures these catch, each
 * "sent twice or never": a reply recorded delivered before its turn starts; a taken reply never said not started, or
 * submitted again; a late start not delivered; the person's own turn read as the wake's; a rewritten own turn missed;
 * busy time, a compaction or a clock jump counted as a minute of idle; a claim given back on dispose.
 * The real controller over a memory host, no Inbox.
 */
import { describe, expect, test } from 'bun:test'
import { PlannotatorMod } from './controller'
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

function world(commands: readonly InboxReplyCommand[] = [REPLY]) {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const polls: Record<string, unknown>[] = []
  // Every `delivered` the Inbox is told, as sent: a reply delivered twice shows twice.
  const delivered: string[] = []
  const waiting = new Map(commands.map((one) => [one.id, one]))
  host.onFetch = (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) {
      polls.push(record)
      return { status: 200, ok: true, text: JSON.stringify({ commands: [...waiting.values()] }) }
    }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === 'delivered') {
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
  return { host, mod, link, delivered, start, typed, wakes, log, said }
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

  // Nobody renews a disposed link's claim: read as abandoned it could go to another session while the held submit
  // still runs here. So it is delivered, as before #5897, never given back.
  test('disposed while taken (session end, /clear, a reload): delivered once, the claim never given back', async () => {
    const w = world()
    w.link.start()
    await ticks(w.host, 3)
    expect(w.host.files.has(`${CLAIM}/by`)).toBe(true)
    w.link.dispose()
    await ticks(w.host, 3)
    expect(w.host.files.has(`${CLAIM}/delivered`)).toBe(true)
    expect(w.host.runs.some((run) => run.argv.includes('plannotator-inbox-release'))).toBe(false)
    expect(w.delivered).toEqual([REPLY.id])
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
})

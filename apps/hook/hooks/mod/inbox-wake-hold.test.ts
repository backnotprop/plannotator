/**
 * A wake Claude Code refuses for something that ends by itself is tried again without the person; one the person
 * stopped waits for their input. The owner's report: after an idle coordinator session compacted, the Inbox's
 * messages waited two hours until the person typed there. Claude Code's reason for a compaction's refusal is not
 * documented; COMPACTION_REASON stands in for it (any reason not in inbox-wake-hold.ts's list). A memory host, no Inbox.
 */
import { describe, expect, test } from 'bun:test'
import { PromptDropped } from './host'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_HELD_POLL_FIELD, type InboxReplyCommand } from './inbox-contract'
import { DROP_STOPPED, WAKE_RETRY_DELAYS_MS } from './inbox-wake-hold'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const COMPACTION_REASON = 'plugin input is held while the conversation compacts'
const LEFT_QUEUE = 'the prompt was removed from the queue before it ran'
const registry = (port: number) => JSON.stringify({ v: 1, pid: port, port, token: String(port).repeat(10), serverSession: `srv-${port}`, url: `http://127.0.0.1:${port}` })
const reply = (n: number): InboxReplyCommand =>
  ({ type: 'reply', id: `msg_reply${n}`, thread_id: `msg_thread${n}`, reply_to: `msg_ask${n}`, subject: `Job ${n}`, body: `Job ${n} finished.`, url: `http://127.0.0.1/#thread=msg_thread${n}` }) as InboxReplyCommand

function world(replies: InboxReplyCommand[]) {
  const host = fakeHost()
  let port = 4100
  let up = true
  host.files.set(inboxRegistryPathOf(DATA), registry(port))
  const debug: string[] = []
  host.debug = (line) => debug.push(line)
  const polls: Record<string, unknown>[] = []
  const waiting = new Map(replies.map((one) => [one.id, one]))
  host.onFetch = (url, body) => {
    if (!up || !url.startsWith(`http://127.0.0.1:${port}/`)) throw new Error('connection refused')
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) {
      polls.push(record)
      return { status: 200, ok: true, text: JSON.stringify({ commands: [...waiting.values()] }) }
    }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === 'delivered') waiting.delete(String(record.id))
    return { status: 200, ok: true, text: '{}' }
  }
  // What Claude Code answers `$.prompt.submit` now: null takes the turn, a string refuses it with that reason.
  let refusing: string | null = null
  const tries: string[] = []
  host.submit = async (text) => {
    tries.push(text)
    if (refusing !== null) throw new PromptDropped(refusing)
    host.submits.push(text)
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: [], isBusy: () => false, instanceId: 'me' })
  return {
    host,
    link,
    polls,
    debug,
    tries,
    refuse: (reason: string | null) => (refusing = reason),
    went: (n: number) => host.submits.filter((text) => text.includes(reply(n).body)).length,
    restartInbox: () => {
      up = false
      port += 1
      host.files.set(inboxRegistryPathOf(DATA), registry(port))
      return () => (up = true)
    },
  }
}

async function ticks(host: ReturnType<typeof fakeHost>, n: number, stepMs = 1_000) {
  for (let i = 0; i < n; i += 1) {
    host.clock += stepMs
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('a wake refused around a compaction', () => {
  test('goes in by itself once the compaction is installed: once each, oldest first, never reported as stopped', async () => {
    const w = world([reply(1), reply(2)])
    w.refuse(COMPACTION_REASON)
    w.link.start()
    await w.link.onCompactStart()
    await ticks(w.host, 4)
    expect(w.tries.length).toBeGreaterThanOrEqual(1)
    expect(w.host.submits).toEqual([])

    w.refuse(null)
    await w.link.onCompactEnd()
    await ticks(w.host, 8)
    expect(w.went(1)).toBe(1)
    expect(w.went(2)).toBe(1)
    expect(w.host.submits.findIndex((text) => text.includes(reply(1).body))).toBeLessThan(w.host.submits.findIndex((text) => text.includes(reply(2).body)))
    for (const poll of w.polls) expect(poll[INBOX_HELD_POLL_FIELD]).toBeUndefined()
    w.link.dispose()
  })

  test('a refusal seen before Claude Code raised the compaction: it goes in as the compaction is installed', async () => {
    const w = world([reply(1)])
    w.refuse(COMPACTION_REASON)
    w.link.start()
    await ticks(w.host, 4)
    expect(w.tries.length).toBe(1)

    w.refuse(null)
    await w.link.onCompactStart()
    await w.link.onCompactEnd()
    await ticks(w.host, 3)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })

  test('a prompt that left the queue is tried again after seconds, with no compaction and no input', async () => {
    const w = world([reply(1)])
    w.refuse(LEFT_QUEUE)
    w.link.start()
    await ticks(w.host, 3)
    expect(w.tries.length).toBe(1)
    w.refuse(null)
    await ticks(w.host, WAKE_RETRY_DELAYS_MS[0] / 1_000 + 2)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })

  test('refused on every try: after the last retry it waits for the person, says so, and goes in once after they type', async () => {
    const w = world([reply(1)])
    w.refuse(COMPACTION_REASON)
    w.link.start()
    await w.link.onCompactStart()
    await w.link.onCompactEnd()
    const total = WAKE_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0)
    await ticks(w.host, total / 1_000 + 30)
    expect(w.tries.length).toBe(WAKE_RETRY_DELAYS_MS.length + 1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)
    expect(w.debug.some((line) => line.includes('after every retry; it waits for the person'))).toBe(true)
    expect([...w.host.files.values()].some((text) => text.includes('wake_retry_gave_up'))).toBe(true)
    await ticks(w.host, 120)
    expect(w.tries.length).toBe(WAKE_RETRY_DELAYS_MS.length + 1)

    w.refuse(null)
    w.link.onForeignPrompt({ originKind: 'composer' })
    await ticks(w.host, 4)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })

  test('the Inbox restarts while a reply is held for a retry: it goes in once when both are back', async () => {
    const w = world([reply(1)])
    w.refuse(COMPACTION_REASON)
    w.link.start()
    await w.link.onCompactStart()
    await ticks(w.host, 3)
    const back = w.restartInbox()
    w.refuse(null)
    await w.link.onCompactEnd()
    await ticks(w.host, 5)
    expect(w.went(1)).toBe(0)
    back()
    await ticks(w.host, 70)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })
})

describe('a wake the person stopped', () => {
  test('waits for their input even when a compaction ran, says Stopped, and is never tried again until then', async () => {
    const w = world([reply(1)])
    w.refuse(DROP_STOPPED)
    w.link.start()
    await w.link.onCompactStart()
    await ticks(w.host, 4)
    await w.link.onCompactEnd()
    await ticks(w.host, 400, 5_000)
    expect(w.tries.length).toBe(1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)

    w.refuse(null)
    w.link.onForeignPrompt({ originKind: 'composer' })
    await ticks(w.host, 4)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })

  test('a reason it does not know, with no compaction, holds as today', async () => {
    const w = world([reply(1)])
    w.refuse('a reason nobody documented')
    w.link.start()
    await ticks(w.host, 200, 5_000)
    expect(w.tries.length).toBe(1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)
    w.link.dispose()
  })
})

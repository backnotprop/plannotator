/**
 * A reply the held poll hands out goes in the moment it arrives when the session is idle, not at the next 1 s tick,
 * and arriving early never weakens the rules the tick keeps: one hand-over at a time (the tick and the poll never both
 * start one), never into a running turn, and after a turn ends the session is still seen idle by two ticks first (a
 * prompt the person typed during the turn starts before it). A memory host whose poll is held until the test answers
 * it, as the Inbox holds it until the person's reply is written; no Inbox.
 */
import { describe, expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf, inboxSessionDirOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, type InboxReplyCommand } from './inbox-contract'
import type { HttpResult } from './host'
import { fakeHost, type FakeHost } from './testing/fake-host'

const DATA = '/data'
const SESSION = 'sess-1'
const DIR = inboxSessionDirOf(DATA, SESSION)
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const FIRST = {
  type: 'reply',
  id: 'msg_first',
  thread_id: 'msg_thread1',
  reply_to: 'msg_ask1',
  subject: 'Runner',
  body: 'Use the ARM runner.',
  url: 'http://127.0.0.1:4100/#thread=msg_thread1',
} as InboxReplyCommand

/** Let the work a poll answer or a tick started finish, without firing a tick. */
async function settle() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * A session whose Inbox holds each long poll until `arrive()` answers it with the replies waiting then; the poll just
 * before a delivery (waitMs 0) answers at once, after `freshDelayMs`. Counts the ticks that fired.
 */
function world(options: { busy?: () => boolean; freshDelayMs?: number } = {}) {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const waiting: InboxReplyCommand[] = []
  const delivered: string[] = []
  let held: ((result: HttpResult) => void) | null = null
  const answer = (): HttpResult => ({ status: 200, ok: true, text: JSON.stringify({ commands: waiting }) })
  host.onFetch = async (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) {
      if (record.waitMs === 0) {
        if (options.freshDelayMs) await new Promise((resolve) => setTimeout(resolve, options.freshDelayMs))
        return answer()
      }
      // Held until a reply is written (or for good: the test ends first).
      if (waiting.length > 0) return answer()
      return new Promise<HttpResult>((resolve) => (held = resolve))
    }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === 'delivered') {
      if (!delivered.includes(record.id as string)) delivered.push(record.id as string)
      const at = waiting.findIndex((command) => command.id === record.id)
      if (at >= 0) waiting.splice(at, 1)
    }
    return { status: 200, ok: true, text: '{}' }
  }
  let fired = 0
  const tick = async () => {
    fired += 1
    host.clock += 1_000
    await host.tick()
    await settle()
  }
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i += 1) await tick()
  }
  /** The person's reply is written: the held poll answers with it. */
  const arrive = (command: InboxReplyCommand) => {
    waiting.push(command)
    const resolve = held
    held = null
    if (!resolve) throw new Error('no poll was held')
    resolve(answer())
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: SESSION, tools: [], isBusy: options.busy ?? (() => false), instanceId: 'me' })
  return { host, link, delivered, tick, ticks, arrive, fired: () => fired, isHeld: () => held !== null }
}

const submitted = (host: FakeHost, command: InboxReplyCommand) => host.submits.filter((text) => text.includes(command.body)).length
const claims = (host: FakeHost) => host.runs.filter((call) => call.argv[3] === 'plannotator-inbox-claim').length

describe('a reply handed over on arrival', () => {
  test('an idle session takes it the moment the held poll answers, with no tick in between, and reports it delivered', async () => {
    const w = world()
    w.link.start()
    await w.ticks(3)
    expect(w.isHeld()).toBe(true)
    const before = w.fired()
    w.arrive(FIRST)
    await settle()
    expect(w.fired()).toBe(before)
    expect(submitted(w.host, FIRST)).toBe(1)
    expect(w.host.files.has(`${DIR}/claims/${FIRST.id}/delivered`)).toBe(true)
    expect(w.delivered).toEqual([FIRST.id])
    // The next ticks never hand it over again.
    await w.ticks(5)
    expect(submitted(w.host, FIRST)).toBe(1)
    w.link.dispose()
  })

  test('the poll and a tick racing for the same reply start one hand-over: one claim, one submit', async () => {
    // The check just before the claim takes a while, so a tick fires while the poll's hand-over is under way.
    const w = world({ freshDelayMs: 5 })
    let land: (() => void) | null = null
    w.host.submit = async (text) => {
      w.host.submits.push(text)
      await new Promise<void>((resolve) => (land = resolve))
    }
    w.link.start()
    await w.ticks(3)
    w.arrive(FIRST)
    // A tick in the same moment, then more while the submit waits for Claude Code.
    await w.tick()
    await w.ticks(5)
    expect(claims(w.host)).toBe(1)
    expect(submitted(w.host, FIRST)).toBe(1)
    land!()
    await w.ticks(3)
    expect(w.delivered).toEqual([FIRST.id])
    expect(claims(w.host)).toBe(1)
    expect(submitted(w.host, FIRST)).toBe(1)
    w.link.dispose()
  })

  test('arriving during a turn it waits for the turn to end, then for two idle ticks', async () => {
    let busy = false
    const w = world({ busy: () => busy })
    w.link.start()
    await w.ticks(3)
    busy = true
    await w.tick()
    w.arrive(FIRST)
    await settle()
    expect(w.host.submits).toEqual([])
    await w.ticks(10)
    expect(w.host.submits).toEqual([])
    // The turn ends: the first idle tick is the window a prompt the person queued during the turn starts in.
    busy = false
    await w.tick()
    expect(w.host.submits).toEqual([])
    await w.tick()
    expect(submitted(w.host, FIRST)).toBe(1)
    expect(w.delivered).toEqual([FIRST.id])
    w.link.dispose()
  })

  test('a turn that started since the last tick stops it: nothing is claimed or submitted until that turn ends', async () => {
    let busy = false
    const w = world({ busy: () => busy })
    w.link.start()
    await w.ticks(3)
    // The person typed after the last tick; no tick has seen the turn yet.
    busy = true
    w.arrive(FIRST)
    await settle()
    expect(claims(w.host)).toBe(0)
    expect(w.host.submits).toEqual([])
    busy = false
    await w.ticks(3)
    expect(submitted(w.host, FIRST)).toBe(1)
    w.link.dispose()
  })

  test('a reply the person typed over at idle (their prompt starts a turn) waits for two idle ticks again', async () => {
    const w = world()
    w.link.start()
    await w.ticks(3)
    // Someone else's prompt entered at idle: its turn is about to start.
    w.link.onForeignPrompt({ originKind: 'composer' })
    w.arrive(FIRST)
    await settle()
    expect(w.host.submits).toEqual([])
    await w.tick()
    expect(w.host.submits).toEqual([])
    await w.tick()
    expect(submitted(w.host, FIRST)).toBe(1)
    w.link.dispose()
  })
})

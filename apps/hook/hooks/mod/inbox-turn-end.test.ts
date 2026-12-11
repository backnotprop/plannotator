/**
 * The link tells the Inbox how the session's last turn ended when it ended early (INBOX_TURN_END_FIELD): a safety
 * classifier's stop (the stream's stop reason `refusal`) or an interrupt. The Inbox reads it to say why a reply
 * delivered here has no answer. The failures these guard: a classifier's stop never said (the owner waited on a
 * session that would not answer); a normal end, or a new turn, still saying the old stop; a subagent's or an earlier
 * turn's stop taken for the main turn's.
 */
import { expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_TURN_END_FIELD } from './inbox-contract'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })

/** A link driven by `steps` (one per tick, before it); returns every state event and poll body the Inbox got. */
async function run(steps: ((link: InboxLink, busy: { now: boolean }) => void)[]) {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const events: Record<string, unknown>[] = []
  const polls: Record<string, unknown>[] = []
  host.onFetch = (url, body) => {
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH)) events.push(body as Record<string, unknown>)
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) polls.push(body as Record<string, unknown>)
    return { status: 200, ok: true, text: JSON.stringify({ commands: [] }) }
  }
  const busy = { now: false }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'ses-1', tools: [], isBusy: () => busy.now, instanceId: 'me' })
  link.start()
  for (const step of [() => {}, ...steps]) {
    step(link, busy)
    host.clock += 1_000
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  link.dispose()
  return { events: events.filter((body) => body.type === 'state'), polls }
}

const turn = (id: string, stop: string | null, aborted = false) => [
  (link: InboxLink, busy: { now: boolean }) => {
    link.onMainTurnStart()
    busy.now = true
  },
  (link: InboxLink, busy: { now: boolean }) => {
    link.onMainStepStop(id, stop)
    link.onMainTurnComplete(id, aborted)
    busy.now = false
  },
]

test("a turn a safety classifier stopped: the idle word says so, with when it ended, and polls repeat it", async () => {
  const { events, polls } = await run(turn('t1', 'refusal'))
  const idle = events.at(-1)!
  expect(idle.busy).toBe(false)
  expect(idle[INBOX_TURN_END_FIELD]).toEqual({ reason: 'refusal', at: idle.idle_since })
  expect(polls.at(-1)?.[INBOX_TURN_END_FIELD]).toEqual({ reason: 'refusal', at: idle.idle_since })
})

test('an interrupted turn says aborted; a normal end says nothing', async () => {
  expect((await run(turn('t1', 'end_turn', true))).events.at(-1)?.[INBOX_TURN_END_FIELD]).toMatchObject({ reason: 'aborted' })
  const normal = await run(turn('t1', 'end_turn'))
  expect(INBOX_TURN_END_FIELD in normal.events.at(-1)!).toBe(false)
})

test("the next turn clears it: busy says nothing, and a normal end after it says nothing", async () => {
  const { events, polls } = await run([...turn('t1', 'refusal'), ...turn('t2', 'end_turn')])
  const busyWord = events.filter((body) => body.busy === true).at(-1)!
  expect(INBOX_TURN_END_FIELD in busyWord).toBe(false)
  expect(INBOX_TURN_END_FIELD in events.at(-1)!).toBe(false)
  expect(INBOX_TURN_END_FIELD in polls.at(-1)!).toBe(false)
})

test("another turn's refusal is not this turn's end", async () => {
  const { events } = await run([
    (link, busy) => {
      link.onMainTurnStart()
      busy.now = true
    },
    (link, busy) => {
      link.onMainStepStop('other-turn', 'refusal')
      link.onMainTurnComplete('t1')
      busy.now = false
    },
  ])
  expect(INBOX_TURN_END_FIELD in events.at(-1)!).toBe(false)
})

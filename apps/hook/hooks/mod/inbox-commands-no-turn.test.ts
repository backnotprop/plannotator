/**
 * A slash command sent from the Inbox whose note turn Claude Code takes but does not start (#5897,
 * inbox-taken-wake.ts), over the real controller and a memory host. The failures these catch: a command run with no
 * turn that announced it, run twice, or never run after Try again; its thread silent when it can no longer run.
 */
import { expect, test } from 'bun:test'
import { PlannotatorMod } from './controller'
import { inboxRegistryPathOf, inboxSessionDirOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, type InboxReplyCommand } from './inbox-contract'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const SESSION = 'sess-1'
const CLAIMS = `${inboxSessionDirOf(DATA, SESSION)}/claims`
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const REPLY = {
  type: 'reply', id: 'msg_first', thread_id: 'msg_thread1', reply_to: 'msg_ask1', subject: 'Runner', body: '/grill-me the plan',
  url: 'http://127.0.0.1:4100/#thread=msg_thread1', slash: { name: 'grill-me', args: 'the plan', body: '' },
} as InboxReplyCommand
const RAN = [{ command: 'grill-me', args: 'the plan' }]

function world() {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const ran: { command: string; args: string }[] = []
  host.listCommands = async () => [{ name: 'grill-me', source: 'user' }]
  host.runCommand = async (command, args) => void ran.push({ command, args })
  let waits = true
  const events: Record<string, unknown>[] = []
  host.onFetch = (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: waits ? [REPLY] : [] }) }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === 'delivered') {
      events.push(record)
      waits = false
    }
    return { status: 200, ok: true, text: '{}' }
  }
  const mod = new PlannotatorMod(host, { sessionId: SESSION, dataDir: DATA, interactive: true, inboxTools: [] })
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i += 1) {
      host.clock += 1_000
      await host.tick()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  let turns = 0
  /** A turn with `text` starts and ends. */
  const turn = async (text: string) => {
    const id = `turn-${++turns}`
    await mod.onTurnStart(id, text)
    await ticks(1)
    await mod.onTurnComplete(id, '', false)
    await ticks(1)
  }
  const wakes = () => host.submits.filter((text) => text.includes(`(${REPLY.id})`))
  /** Try again in the Inbox: its claim is removed. */
  const tryAgain = () => {
    for (const path of [...host.files.keys()]) if (path.startsWith(`${CLAIMS}/${REPLY.id}`)) host.files.delete(path)
  }
  const outcomes = () => events.map((event) => event.slash).filter(Boolean)
  /** The person takes the message back, or it moves to another session. */
  const gone = () => void (waits = false)
  mod.inbox!.start()
  return { host, mod, ran, events, ticks, turn, wakes, tryAgain, gone, outcomes, notRun: () => host.files.has(`${CLAIMS}/${REPLY.id}/no_turn`) }
}

test('its note turn never starts: not delivered and nothing runs; Try again sends the command, which runs once', async () => {
  const w = world()
  await w.ticks(73)
  expect([w.notRun(), w.events, w.ran]).toEqual([true, [], []])
  w.tryAgain()
  await w.ticks(5)
  expect(w.wakes()).toHaveLength(2)
  expect(w.wakes()[1]).toContain("the person's /grill-me runs as a slash command right after this turn")
  await w.turn(w.wakes()[1]!)
  expect(w.ran).toEqual(RAN)
  expect(w.outcomes()).toEqual([{ name: 'grill-me', ran: true }])
  await w.ticks(70)
  expect(w.ran).toEqual(RAN)
  w.mod.dispose()
})

test('its note turn starts after all, once it read not delivered: the command runs once', async () => {
  const w = world()
  await w.ticks(73)
  expect(w.notRun()).toBe(true)
  await w.turn(w.wakes()[0]!)
  expect(w.ran).toEqual(RAN)
  expect(w.wakes()).toHaveLength(1)
  w.mod.dispose()
})

test('the start of its note turn was missed and the conversation holds it: delivered, and the thread says it did not run', async () => {
  const w = world()
  await w.ticks(3)
  w.host.transcript = [{ role: 'user', text: w.wakes()[0]! }]
  await w.ticks(70)
  expect(w.events.length).toBeGreaterThan(0)
  expect(w.ran).toEqual([])
  expect(w.outcomes()).toEqual([{ name: 'grill-me', ran: false }])
  w.mod.dispose()
})

test('a prompt the person types that names the reply is not its note turn: nothing runs after it', async () => {
  const w = world()
  await w.ticks(3)
  const typed = `what is this (${REPLY.id})?`
  w.mod.onPromptEntered({ text: typed, fromUs: false, originKind: 'composer' })
  await w.turn(typed)
  expect(w.ran).toEqual([])
  w.mod.dispose()
})

test('its note turn starts late, after the message left for another session: nothing runs here', async () => {
  const w = world()
  await w.ticks(73)
  w.gone()
  await w.ticks(30)
  await w.turn(w.wakes()[0]!)
  expect(w.ran).toEqual([])
  w.mod.dispose()
})

/**
 * Stop from the Inbox on a session it did not start (`turn_stop`): the running turn is ended once however often the
 * Inbox says it, never one that is this session's own question; the command the turn ran is stopped with it, since
 * Claude Code puts it in the background and its end starts the session working again; one the agent put there goes on.
 */
import { expect, test } from 'bun:test'
import { PlannotatorMod } from './controller'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_TURN_STOP_EVENT, INBOX_TURN_STOP_FIELD, inboxTurnStoppedText } from './inbox-contract'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'

test('a Stop said on several polls ends one turn and is answered once; a new one ends the next', async () => {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' }))
  const answered: unknown[] = []
  let order: number | null = 7
  host.onFetch = (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: [], ...(order === null ? {} : { [INBOX_TURN_STOP_FIELD]: order }) }) }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === INBOX_BRIDGE_TURN_STOP_EVENT) answered.push([record.n, record.ok])
    return { status: 200, ok: true, text: '{}' }
  }
  let stopped = 0
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: [], isBusy: () => true, instanceId: 'me', stopTurn: async () => ++stopped === 1 })
  link.start()
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i += 1) {
      host.clock += 1_000
      await host.tick()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  await ticks(4)
  expect(stopped).toBe(1)
  order = 8
  await ticks(3)
  expect(answered).toEqual([[7, true], [8, false]])
  link.dispose()
})

test('the command of a stopped turn is stopped and said so; one put in the background without a Stop goes on', async () => {
  const host = fakeHost()
  const tasks: string[] = []
  const told: string[] = []
  // As Claude Code does while the turn is still ending.
  let refusals = 2
  host.stopSubagent = async (id) => {
    if (refusals-- > 0) throw new Error("The user doesn't want to take this action right now.")
    tasks.push(id)
  }
  host.appendUserRow = async (text) => void told.push(text)
  const mod = new PlannotatorMod(host, { sessionId: 'sess-1', dataDir: DATA, interactive: true })
  const left = { result: { backgroundTaskId: 'b1', backgroundedByTurnAbort: true } }
  await mod.onTurnStart('turn-1', 'run the tests')
  // Escape in the terminal, not a Stop from here.
  await mod.onShellReturned(left)
  expect(tasks).toEqual([])
  expect(await mod.stopTurn()).toBe(true)
  expect(host.aborted).toEqual(['turn-1'])
  await mod.onShellReturned({ result: { backgroundTaskId: 'b0' } })
  await mod.onShellReturned(left)
  expect(tasks).toEqual(['b1'])
  expect(told).toEqual([inboxTurnStoppedText()])
  // One that cannot be stopped is never said to be.
  refusals = Infinity
  await mod.onShellReturned(left).catch(() => undefined)
  expect(told).toHaveLength(1)
  refusals = 0
  await mod.onTurnStart('turn-2', 'go on')
  await mod.onShellReturned(left)
  expect(tasks).toEqual(['b1'])
})

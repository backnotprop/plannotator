/**
 * What a Claude Code session tells the Inbox about its subagents (subagents.ts): nothing until a poll answer asks, then
 * at most one event a second however many work; the list again to an Inbox that restarted; a call a subagent makes
 * says which one. A memory host, no Inbox.
 */
import { describe, expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_SUBAGENTS_EVENT, INBOX_SUBAGENTS_DO_FIELD, INBOX_SUBAGENTS_WANTED_FIELD, type InboxBridgeSubagent } from './inbox-contract'
import { SubagentFeed, bridgeSubagents, type EngineSubagent } from './subagents'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const agent = (n: number, more: Partial<EngineSubagent> = {}): EngineSubagent => ({ id: `a${n}`, description: `Job ${n}`, type: 'general-purpose', status: 'running', ...more })

type Sent = { reports?: { id: string; text: string }[]; agents?: InboxBridgeSubagent[]; steps?: { id: string; events: { kind: string; text?: string }[] }[] }

function feedWorld(list: EngineSubagent[]) {
  const sent: Sent[] = []
  const w = { now: 0, list, sent, taken: true, reads: 0 }
  const feed = new SubagentFeed({
    now: async () => w.now,
    list: async () => {
      w.reads += 1
      return w.list
    },
    send: async (body) => {
      sent.push(JSON.parse(JSON.stringify(body)))
      return w.taken
    },
  })
  const tick = async (ms = 1_000) => {
    w.now += ms
    await feed.tick()
  }
  return { w, feed, tick }
}

describe('the feed', () => {
  test('reads, keeps and sends nothing until asked, and nothing once no longer asked', async () => {
    const { w, feed, tick } = feedWorld([agent(1)])
    feed.step('a1', { kind: 'turn_start' })
    await tick()
    expect([w.reads, w.sent.length]).toEqual([0, 0])
    feed.wanted('run-1')
    await tick()
    expect(w.sent).toEqual([{ agents: [{ id: 'a1', name: 'Job 1', type: 'general-purpose', state: 'working' }] }])
    feed.wanted(null)
    feed.step('a1', { kind: 'turn_end' })
    await tick()
    expect(w.sent.length).toBe(1)
    // A call it makes is still marked as a subagent's, without reading the list.
    const reads = w.reads
    expect(await feed.who('a2')).toEqual({ id: 'a2', name: 'Subagent' })
    expect(w.reads).toBe(reads)
  })

  test("sends the Inbox ids a subagent's prompt names, never the prompt, and nothing of it while not asked", async () => {
    const { w, feed, tick } = feedWorld([])
    const prompt = 'For thread msg_01MA2K4QKNS95YFMDKKV1C8TQF (harbor berths): run bun test berths and report what fails.'
    feed.prompted('Run the berth tests', prompt)
    feed.wanted('run-1')
    feed.prompted('Run the berth tests', prompt)
    feed.prompted('Clean up old worktrees', 'Remove worktrees older than a week.')
    w.list = [agent(1, { description: 'Run the berth tests' }), agent(2, { description: 'Clean up old worktrees' })]
    await tick()
    expect(w.sent.at(-1)?.agents?.map((one) => [one.id, one.threads])).toEqual([['a1', ['msg_01MA2K4QKNS95YFMDKKV1C8TQF']], ['a2', undefined]])
    expect(JSON.stringify(w.sent)).not.toContain('bun test berths')
  })

  test('keeps writing together across streamed chunks longer than the thinking preview', async () => {
    const { w, feed, tick } = feedWorld([agent(1)])
    feed.wanted('run-1')
    const opening = 'First paragraph.\n'.repeat(50)
    feed.step('a1', { kind: 'words', as: 'writing', text: opening })
    feed.step('a1', { kind: 'words', as: 'writing', text: 'Last paragraph.' })
    await tick()
    expect(w.sent[0]!.steps![0]!.events).toEqual([{ kind: 'words', as: 'writing', text: opening + 'Last paragraph.' }])
  })

  test('a hundred at work are one small event a second, and the list goes only when it changed', async () => {
    const { w, feed, tick } = feedWorld(Array.from({ length: 100 }, (_, n) => agent(n)))
    feed.wanted('run-1')
    await tick()
    w.sent.length = 0
    for (let tenth = 0; tenth < 50; tenth += 1) {
      for (let n = 0; n < 100; n += 1) feed.step(`a${n}`, { kind: 'words', as: 'thinking', text: 'a long stretch of thinking '.repeat(4) })
      await tick(100)
    }
    expect(w.sent.length).toBeLessThanOrEqual(5)
    expect(w.sent.every((body) => body.agents === undefined && body.steps!.length === 100)).toBe(true)
    expect(Math.max(...w.sent.map((body) => JSON.stringify(body).length))).toBeLessThan(60_000)
  })

  test('an Inbox that restarted hears the whole list again; one that did not answer gets the same steps next time, in order', async () => {
    const { w, feed, tick } = feedWorld([agent(1)])
    feed.wanted('run-1')
    await tick()
    feed.wanted('run-2')
    await tick()
    expect(w.sent.map((body) => body.agents?.length)).toEqual([1, 1])
    w.taken = false
    feed.step('a1', { kind: 'tool', id: 't1', name: 'Bash' })
    await tick()
    w.taken = true
    feed.step('a1', { kind: 'tool_end', id: 't1' })
    await tick()
    expect(w.sent.at(-1)!.steps).toEqual([{ id: 'a1', events: [{ kind: 'tool', id: 't1', name: 'Bash' }, { kind: 'tool_end', id: 't1' }] as never }])
  })

  test('what one hands back goes once, cut, and again when the Inbox did not answer; nothing while not asked', async () => {
    const { w, feed, tick } = feedWorld([agent(1)])
    feed.report('a1', 'Too early.')
    feed.wanted('run-1')
    w.taken = false
    feed.report('a1', `Found it. ${'x'.repeat(9_000)}`)
    await tick()
    w.taken = true
    await tick()
    await tick()
    const told = w.sent.flatMap((body) => body.reports ?? [])
    expect(told.map((one) => [one.id, one.text.length, one.text.slice(0, 9)])).toEqual([['a1', 4_000, 'Found it.'], ['a1', 4_000, 'Found it.']])
  })

  test('an end no hook told of is found while one is at work; with none at work nothing is read', async () => {
    const { w, feed, tick } = feedWorld([agent(1)])
    feed.wanted('run-1')
    await tick()
    w.list = [agent(1, { status: 'killed' })]
    for (let n = 0; n < 11; n += 1) await tick()
    expect(w.sent.at(-1)!.agents![0]!.state).toBe('stopped')
    const reads = w.reads
    for (let n = 0; n < 60; n += 1) await tick()
    expect(w.reads).toBe(reads)
  })

  test('the ones at work come first when there are more than one event lists', () => {
    const list = [...Array.from({ length: 400 }, (_, n) => agent(n, { status: 'completed' })), agent(999)]
    const told = bridgeSubagents(list)
    expect([told.length, told[0]!.id]).toEqual([300, 'a999'])
  })
})

const TOOLS = [{ name: 'send_message', description: 'Send.', inputSchema: { type: 'object', properties: { body: { type: 'string' } } } }]

describe('on the session’s connection', () => {
  async function linkWorld(wanted: string | null) {
    const host = fakeHost()
    host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
    Object.assign(host, { listSubagents: async () => [agent(1)] })
    const events: Record<string, unknown>[] = []
    const calls: Record<string, any>[] = []
    host.onFetch = (url, body) => {
      const record = body as Record<string, any>
      if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: [], ...(wanted ? { [INBOX_SUBAGENTS_WANTED_FIELD]: wanted } : {}) }) }
      if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === INBOX_BRIDGE_SUBAGENTS_EVENT) events.push(record)
      if (url.endsWith('/api/inbox/health')) return { status: 200, ok: true, text: JSON.stringify({ serverSession: 'srv' }) }
      if (record?.method === 'tools/call') calls.push(record.params)
      return { status: 200, ok: true, text: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ok' }] } }) }
    }
    const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: TOOLS, isBusy: () => false, instanceId: 'me' })
    link.start()
    for (let n = 0; n < 5; n += 1) {
      host.clock += 1_000
      await host.tick()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    return { link, events, calls }
  }
  const SEND = { action: 'send_message', body: 'Found it.' }

  test('a subagent’s call names it, while not asked too; the session’s own call does not', async () => {
    const on = await linkWorld('run-1')
    expect(on.events[0]).toMatchObject({ session: 'sess-1', agents: [{ id: 'a1', name: 'Job 1', state: 'working' }] })
    await on.link.callTool(SEND, '/work', 'a1')
    await on.link.callTool(SEND, '/work')
    const key = 'ai.plannotator/subagent'
    expect(on.calls.map((call) => call._meta?.[key])).toEqual([{ id: 'a1', name: 'Job 1' }, undefined])
    const off = await linkWorld(null)
    await off.link.callTool(SEND, '/work', 'a1')
    expect([off.events.length, off.calls[0]!._meta?.[key]]).toEqual([0, { id: 'a1', name: 'Subagent' }])
  })

  test('a reply for one subagent goes to it while the session works; one it cannot take goes to the session; orders are done once', async () => {
    const run = async (takes: boolean, busy: boolean) => {
      const host = fakeHost()
      host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
      const told: string[] = []
      const stopped: string[] = []
      const rows: string[] = []
      Object.assign(host, {
        listSubagents: async () => [agent(1)],
        sessionAppendAvailable: async () => true,
        appendUserRow: async (text: string) => void rows.push(text),
        tellSubagent: async (id: string, text: string) => {
          if (!takes) throw new Error('gone')
          told.push(`${id}: ${text}`)
        },
        stopSubagent: async (id: string) => void stopped.push(id),
      })
      let waits = true
      const polls: Record<string, unknown>[] = []
      const refused: number[] = []
      host.onFetch = (url, body) => {
        const record = body as Record<string, any>
        if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) {
          polls.push(record)
          const reply = { type: 'reply', id: 'msg_r1', thread_id: 'msg_t1', reply_to: 'msg_q1', subject: 'Release', body: 'Use Fastnet.', url: 'http://127.0.0.1:4100/', subagent: { id: 'a1', name: 'Job 1' } }
          return { status: 200, ok: true, text: JSON.stringify({ commands: waits ? [reply] : [], [INBOX_SUBAGENTS_WANTED_FIELD]: 'run-1', [INBOX_SUBAGENTS_DO_FIELD]: [{ n: 1, id: 'a7', op: 'resume', text: 'Go on.' }, { n: 2, id: 'a8', op: 'stop', with: 1 }, { n: 3, id: 'a9', op: 'stop', along: true }] }) }
        }
        if (record?.type === 'delivered') waits = false
        if (record?.type === INBOX_BRIDGE_SUBAGENTS_EVENT) refused.push(...(record.refused ?? []))
        return { status: 200, ok: true, text: JSON.stringify({ serverSession: 'srv' }) }
      }
      const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: TOOLS, isBusy: () => busy, instanceId: 'me' })
      link.start()
      for (let n = 0; n < 8; n += 1) {
        host.clock += 1_000
        await host.tick()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      return { told, rows, stopped, refused, polls, waits, submits: host.submits.map(String) }
    }
    const direct = await run(true, true)
    // The session hears what the person did, with no turn: of the one whose Stop was pressed, not of each stopped with it.
    expect([...direct.rows].sort()).toEqual([expect.stringContaining('pressed Stop on your subagent "Subagent" (agent a8). What it had started itself is stopped too (1).'), expect.stringContaining('wrote to your subagent "Job 1" (agent a1), and it has the message: "Use Fastnet."')])
    expect(direct.polls[0]![INBOX_SUBAGENTS_DO_FIELD]).toBe(true)
    expect(direct.told.map((text) => text.split('\n')[0])).toEqual(expect.arrayContaining(['a1: Plannotator Inbox: Release (msg_r1)', 'a7: Go on.']))
    expect([direct.told.length, direct.stopped, direct.submits, direct.waits]).toEqual([2, ['a8', 'a9'], [], false])
    const gone = await run(false, false)
    expect([gone.told, gone.refused, gone.submits.length]).toEqual([[], [1], 1])
    expect(gone.submits[0]).toContain('[This is for your subagent "Job 1" (agent a1)')
  })
})

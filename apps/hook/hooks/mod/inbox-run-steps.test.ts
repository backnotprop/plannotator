/**
 * The rolling lines from a Claude Code session the Inbox started (inbox-launch.md, "The rolling lines"): the session
 * sends what it does only once the Inbox's poll answer asks for it (`steps_wanted`), and stops when it no longer does;
 * a turn's and a tool's start and end go at once, a stretch of words gathers into one event's words. And what goes
 * under a tool's step from its result (run-steps.ts). A memory host, no Inbox.
 */
import { describe, expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_STEPS_EVENT, INBOX_STEPS_WANTED_FIELD, type InboxBridgeStep } from './inbox-contract'
import { lastLine, patchCounts, stepTap, stepThrough, toolEndDetail } from './run-steps'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })

async function ticks(host: ReturnType<typeof fakeHost>, n: number) {
  for (let i = 0; i < n; i += 1) {
    host.clock += 1_000
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function world() {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const sent: InboxBridgeStep[][] = []
  let wanted = false
  host.onFetch = (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: [], ...(wanted ? { [INBOX_STEPS_WANTED_FIELD]: true } : {}) }) }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === INBOX_BRIDGE_STEPS_EVENT) sent.push(record.events as InboxBridgeStep[])
    return { status: 200, ok: true, text: '{}' }
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: [], isBusy: () => false, instanceId: 'me' })
  return { host, link, sent, want: (on: boolean) => (wanted = on) }
}

describe('a Claude Code session’s steps', () => {
  test('nothing goes until the Inbox asks; then turns and tools at once, words gathered; nothing once it stops asking', async () => {
    const { host, link, sent, want } = world()
    link.start()
    await ticks(host, 3)
    link.step({ kind: 'turn_start' })
    await settle()
    expect(link.wantsSteps).toBe(false)
    expect(sent).toEqual([])

    want(true)
    await ticks(host, 3)
    expect(link.wantsSteps).toBe(true)
    link.step({ kind: 'turn_start' })
    link.step({ kind: 'words', as: 'thinking', text: 'Check the ' })
    link.step({ kind: 'words', as: 'thinking', text: 'lock first.' })
    link.step({ kind: 'tool', id: 'toolu_1', name: 'Bash' })
    await settle()
    await settle()
    const all = sent.flat()
    expect(all).toEqual([
      { kind: 'turn_start' },
      { kind: 'words', as: 'thinking', text: 'Check the lock first.' },
      { kind: 'tool', id: 'toolu_1', name: 'Bash' },
    ])
    // Words alone wait for the tick.
    link.step({ kind: 'words', as: 'writing', text: 'Done.' })
    await settle()
    expect(sent.flat()).toHaveLength(3)
    await ticks(host, 1)
    expect(sent.flat().at(-1)).toEqual({ kind: 'words', as: 'writing', text: 'Done.' })

    want(false)
    await ticks(host, 3)
    const before = sent.length
    link.step({ kind: 'turn_end' })
    await ticks(host, 1)
    expect(sent).toHaveLength(before)
  })
})

describe('what goes under a tool’s step', () => {
  test('a command’s last line that says something (its errors when it printed nothing else); an edit’s lines', () => {
    expect(toolEndDetail('Bash', { result: { stdout: ' 42 pass\n 0 fail\n\n', stderr: '' } })).toEqual({ detail: '0 fail' })
    expect(toolEndDetail('Bash', { result: { stdout: '', stderr: 'command not found: bunx\n' }, isError: true })).toEqual({ detail: 'command not found: bunx' })
    expect(toolEndDetail('Edit', { result: { filePath: '/w/a.ts', structuredPatch: [{ lines: [' a', '-b', '+B', '+c'] }] } })).toEqual({ detail: '+2 −1' })
    expect(toolEndDetail('Read', { result: { file: {} } })).toEqual({})
    expect(toolEndDetail('Bash', null)).toEqual({})
    expect(lastLine(42)).toBeUndefined()
    expect(patchCounts([{ lines: [' same'] }])).toBeUndefined()
  })
})

describe('the plugin’s watch on a turn', () => {
  test('a model request’s stream goes on untouched; its words go as they come, a tool by its name, then with its whole input', async () => {
    const heard: InboxBridgeStep[] = []
    const chunks = [
      { kind: 'thinking', text: 'Check it.' },
      { kind: 'tool', index: 1, id: 'toolu_1', name: 'Bash' },
      { kind: 'input', index: 1, json: '{"command":"bun ' },
      { kind: 'input', index: 1, json: 'test"}' },
      { kind: 'tool', index: 2, id: 'toolu_2', name: 'Read' },
      { kind: 'input', index: 2, json: '{"file_pa' },
      { kind: 'stop', stopReason: 'tool_use' },
    ]
    async function* engine() {
      for (const chunk of chunks) yield chunk
      return 'the result'
    }
    const passed: unknown[] = []
    const stream = stepTap({ step: (event) => heard.push(event) })(engine())
    let step = await stream.next()
    while (!step.done) {
      passed.push(step.value)
      step = await stream.next()
    }
    expect(passed).toEqual(chunks)
    expect(step.value).toBe('the result')
    // A call whose input never came whole (the request cut off) is not described again.
    expect(heard).toEqual([
      { kind: 'words', as: 'thinking', text: 'Check it.' },
      { kind: 'tool', id: 'toolu_1', name: 'Bash' },
      { kind: 'tool', id: 'toolu_2', name: 'Read' },
      { kind: 'tool', id: 'toolu_1', name: 'Bash', input: { command: 'bun test' } },
    ])
    const plain = engine()
    expect(stepTap(null)(plain)).toBe(plain)
  })

  test('a tool call ends once: with its result’s error and detail, failed when it threw, plainly done when answered without it', async () => {
    const heard: InboxBridgeStep[] = []
    const sink = { step: (event: InboxBridgeStep) => heard.push(event) }
    const ran = stepThrough(sink, { tool_use_id: 'toolu_1', tool: 'Bash' }, async () => ({ result: { stdout: 'ok\n' }, isError: true }))
    expect(await ran.next({})).toEqual({ result: { stdout: 'ok\n' }, isError: true })
    ran.settled()
    const threw = stepThrough(sink, { tool_use_id: 'toolu_2', tool: 'Read' }, async () => {
      throw new Error('gone')
    })
    await expect(threw.next({})).rejects.toThrow('gone')
    threw.settled()
    const answered = stepThrough(sink, { tool_use_id: 'toolu_3', tool: 'plannotator' }, async () => ({}))
    answered.settled()
    expect(heard).toEqual([
      { kind: 'tool_end', id: 'toolu_1', failed: true, detail: 'ok' },
      { kind: 'tool_end', id: 'toolu_2', failed: true },
      { kind: 'tool_end', id: 'toolu_3' },
    ])
    const next = async () => ({})
    expect(stepThrough(null, { tool_use_id: 'toolu_4' }, next).next).toBe(next)
  })
})

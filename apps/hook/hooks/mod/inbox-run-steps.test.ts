/**
 * The rolling lines from a Claude Code session the Inbox started (inbox-launch.md, "The rolling lines"): the session
 * sends what it does only once the Inbox's poll answer asks for it (`steps_wanted`), and stops when it no longer does;
 * a turn's and a tool's start and end go at once, a stretch of words gathers into one event's words. And what goes
 * under a tool's step from its result (run-steps.ts). A memory host, no Inbox.
 */
import { describe, expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_STEPS_EVENT, INBOX_STEPS_WANTED_FIELD, type InboxBridgeStep } from './inbox-contract'
import { lastLine, patchCounts, stepInput, stepTap, stepThrough, toolEndDetail } from './run-steps'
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

describe('a send the Inbox did not take', () => {
  test('is kept, in order, and goes with what came after at the next tick', async () => {
    const host = fakeHost()
    host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
    const sent: InboxBridgeStep[][] = []
    let down = false
    host.onFetch = (url, body) => {
      const record = body as Record<string, unknown>
      if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: [], [INBOX_STEPS_WANTED_FIELD]: true }) }
      if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === INBOX_BRIDGE_STEPS_EVENT) {
        if (down) return { status: 503, ok: false, text: '' }
        sent.push(record.events as InboxBridgeStep[])
      }
      return { status: 200, ok: true, text: '{}' }
    }
    const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: [], isBusy: () => false, instanceId: 'me' })
    link.start()
    await ticks(host, 3)
    down = true
    link.step({ kind: 'turn_start' })
    await settle()
    link.step({ kind: 'tool', id: 'toolu_1', name: 'Read' })
    await settle()
    expect(sent).toEqual([])
    down = false
    link.step({ kind: 'turn_end' })
    await ticks(host, 2)
    expect(sent.flat()).toEqual([{ kind: 'turn_start' }, { kind: 'tool', id: 'toolu_1', name: 'Read' }, { kind: 'turn_end' }])
  })
})

describe('what goes under a tool’s step', () => {
  test('a command’s last line and its output; an errored call’s last line and what the model read; an edit’s lines and patch', () => {
    expect(toolEndDetail('Bash', { result: { stdout: ' 42 pass\n 0 fail\n\n', stderr: '' } })).toEqual({ detail: '0 fail', output: ' 42 pass\n 0 fail\n\n' })
    expect(toolEndDetail('Bash', { result: { stdout: '', stderr: 'warn: slow\n' } })).toEqual({ detail: 'warn: slow', output: 'warn: slow\n' })
    // Only its end: the Inbox keeps no more either.
    expect(toolEndDetail('Bash', { result: { stdout: 'x'.repeat(20_000) + 'END' } }).output).toHaveLength(16_384)
    // As the engine gives an errored call: `text` what the model read, `result` the error text, never the record.
    expect(toolEndDetail('Bash', { result: 'Exit code 1\n3 pass\n1 fail', text: 'Exit code 1\n3 pass\n1 fail\n', isError: true })).toEqual({ detail: '1 fail', output: 'Exit code 1\n3 pass\n1 fail\n' })
    expect(toolEndDetail('Read', { result: undefined, text: 'File does not exist.', isError: true })).toEqual({ detail: 'File does not exist.', output: 'File does not exist.' })
    expect(toolEndDetail('Edit', { result: { filePath: '/w/a.ts', structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [' a', '-b', '+B', '+c'] }] } })).toEqual({ detail: '+2 −1', diff: '--- a/w/a.ts\n+++ b/w/a.ts\n@@ -1,2 +1,3 @@\n a\n-b\n+B\n+c' })
    expect(toolEndDetail('Read', { result: { file: {} } })).toEqual({})
    expect(toolEndDetail('Bash', null)).toEqual({})
    expect(lastLine(42)).toBeUndefined()
    expect(patchCounts([{ lines: [' same'] }])).toBeUndefined()
  })

  test('a call’s arguments as the words read them: its strings, cut, none of the call’s own fields', () => {
    const command = 'echo one\n'.repeat(100) + 'echo last'
    expect(stepInput({ tool: 'Bash', command, description: 'Show all lines' })).toEqual({ command, description: 'Show all lines' })
    expect(stepInput({ tool: 'Write', tool_use_id: 'toolu_1', agentId: 'a', requestMeta: { x: 'y' }, file_path: '/w/a.ts', content: 'x'.repeat(10_000), replace_all: true })).toEqual({ file_path: '/w/a.ts', content: 'x'.repeat(500) })
  })
})

describe('the plugin’s watch on a turn', () => {
  test('a model request’s stream goes on untouched; its words go as they come, each tool by its name', async () => {
    const heard: InboxBridgeStep[] = []
    const chunks = [
      { kind: 'thinking', text: 'Check it.' },
      { kind: 'tool', index: 1, id: 'toolu_1', name: 'Bash' },
      { kind: 'input', index: 1, json: '{"command":"bun test"}' },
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
    expect(heard).toEqual([
      { kind: 'words', as: 'thinking', text: 'Check it.' },
      { kind: 'tool', id: 'toolu_1', name: 'Bash' },
    ])
    const plain = engine()
    expect(stepTap(null)(plain)).toBe(plain)
  })

  test('stopped early by a hook above, the stream beneath is stopped too, as a plain yield* would', async () => {
    let closed = false
    async function* engine() {
      try {
        yield { kind: 'text', text: 'a' }
        yield { kind: 'text', text: 'b' }
      } finally {
        closed = true
      }
    }
    const stream = stepTap({ step: () => {} })(engine())
    await stream.next()
    await stream.return(undefined)
    expect(closed).toBe(true)
  })

  test('a tool call: described with its arguments as it starts, then ends once with its result, failed when it errored, threw or was refused', async () => {
    const heard: InboxBridgeStep[] = []
    const sink = { step: (event: InboxBridgeStep) => heard.push(event) }
    const errored = { result: 'Exit code 1\nok', text: 'Exit code 1\nok', isError: true }
    const ran = stepThrough(sink, { tool_use_id: 'toolu_1', tool: 'Bash', command: 'bun test' } as never, async () => errored)
    // Described before it runs: a tool can end while its model request still streams.
    expect(heard).toEqual([{ kind: 'tool', id: 'toolu_1', name: 'Bash', input: { command: 'bun test' } }])
    expect(await ran.next({})).toBe(errored)
    ran.settled()
    const threw = stepThrough(sink, { tool_use_id: 'toolu_2', tool: 'Read' }, async () => {
      throw new Error('gone')
    })
    await expect(threw.next({})).rejects.toThrow('gone')
    threw.settled()
    const refused = stepThrough(sink, { tool_use_id: 'toolu_3', tool: 'Bash' }, async () => ({ deny: 'not here' }))
    await refused.next({})
    const answered = stepThrough(sink, { tool_use_id: 'toolu_4', tool: 'plannotator' }, async () => ({}))
    answered.settled()
    expect(heard.filter((event) => event.kind === 'tool_end')).toEqual([
      { kind: 'tool_end', id: 'toolu_1', failed: true, detail: 'ok', output: 'Exit code 1\nok' },
      { kind: 'tool_end', id: 'toolu_2', failed: true },
      { kind: 'tool_end', id: 'toolu_3', failed: true },
      { kind: 'tool_end', id: 'toolu_4' },
    ])
    // TodoWrite's list is the turn's checklist once the call went through; a refused one changes nothing.
    const todos = [{ content: 'Fix the cap', status: 'in_progress', activeForm: 'Fixing the cap' }]
    await stepThrough(sink, { tool_use_id: 'toolu_6', tool: 'TodoWrite', todos } as never, async () => ({ deny: 'no' })).next({})
    expect(heard.some((event) => event.kind === 'plan')).toBe(false)
    await stepThrough(sink, { tool_use_id: 'toolu_7', tool: 'TodoWrite', todos } as never, async () => ({ result: {} })).next({})
    expect(heard.slice(-2)).toEqual([{ kind: 'plan', entries: todos }, { kind: 'tool_end', id: 'toolu_7', failed: false }])
    const next = async () => ({})
    expect(stepThrough(null, { tool_use_id: 'toolu_5' }, next).next).toBe(next)
  })
})

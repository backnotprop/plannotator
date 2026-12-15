/**
 * A Claude Code session that started before the person turned the Inbox on here: its next main turn links it, as
 * `session.start` would have (the tool, and a link whose polls say it can answer Ask AI), once, and a turn costs
 * nothing once linked or while a switch keeps the Inbox off.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { inboxRegistryPathOf } from './inbox'
import { INBOX_ASK_POLL_FIELD, INBOX_OFF_POLL_FIELD, INBOX_SUBAGENTS_WANTED_FIELD } from './inbox-contract'

const DATA = '/data'
const MARK = `${DATA}/inbox/turned-on`
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const INBOX_TOOL = 'plannotator_inbox'
const KEYS = [Symbol.for('plannotator.mod.inboxOff'), Symbol.for('plannotator.mod.inboxStartOff')]

type Hook = ($: unknown, e: unknown, next: (e: unknown) => unknown) => Promise<any>

async function freshHooks(name: string) {
  const { register } = (await import(`./register?${name}`)) as typeof import('./register')
  const held = new Map<string, Hook>()
  register(((event: string, ...args: unknown[]) => {
    if (!held.has(event)) held.set(event, args.at(-1) as Hook)
  }) as Parameters<typeof import('./register').register>[0])
  return (event: string) => held.get(event)!
}

const REPLY = {
  type: 'reply',
  id: 'msg_reply1',
  thread_id: 'msg_thread1',
  reply_to: 'msg_ask1',
  subject: 'fern-api rollout',
  body: 'Hold the fern-api rollout until Bob Tully is back.',
  url: 'http://127.0.0.1:4100/#thread=msg_thread1',
}

function engineOver(env: Record<string, string>, options: { reply?: boolean; refuseInboxTool?: boolean; subagents?: boolean } = {}) {
  let waiting = options.reply === true
  const files = new Map<string, string>([
    ['/bin/sh', ''],
    [inboxRegistryPathOf(DATA), REGISTRY],
    [MARK, '{"on":false,"by":"command"}'],
  ])
  const timers = new Set<{ ms: number; fn: () => void; due: number }>()
  let clock = 1_000_000
  let turn = 0
  const world = {
    files,
    tools: [] as string[],
    polls: [] as Record<string, unknown>[],
    submits: [] as string[],
    appended: [] as { agentId?: string; message: { content: { text: string }[] } }[],
    events: [] as Record<string, any>[],
    refused: 0,
    markReads: 0,
    tick: async (n: number) => {
      for (let i = 0; i < n; i += 1) {
        clock += 1_000
        for (const timer of [...timers]) {
          if (!timers.has(timer) || clock < timer.due) continue
          timer.due += timer.ms
          timer.fn()
        }
        for (let spin = 0; spin < 500; spin += 1) await Promise.resolve()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    },
    turnStart: (hook: (event: string) => Hook) => hook('turn.start')(world.$, { turnId: `turn-${(turn += 1)}`, text: 'Go on.' }, async (e) => e),
    turnComplete: (hook: (event: string) => Hook) => hook('turn.complete')(world.$, { turnId: `turn-${turn}`, answer: 'Done.' }, async (e) => e),
    $: {
      env: {
        get: async (name: string) => (name in env ? env[name] : name === 'HOME' ? '/home/me' : name === 'PLANNOTATOR_DATA_DIR' ? DATA : undefined),
        set: async () => undefined,
      },
      fs: {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => {
          if (path === MARK) world.markReads += 1
          const text = files.get(path)
          if (text === undefined) throw new Error(`ENOENT: ${path}`)
          return text
        },
        write: async (path: string, text: string) => void files.set(path, text),
        stat: async () => null,
      },
      session: {
        id: async () => 'sess-late-link',
        cwd: async () => '/home/me/src/app',
        root: async () => '/home/me/src/app',
        messages: async () => [],
        append: async (entry: never) => void world.appended.push(entry),
        version: async () => ({ version: '2.1.319', base: '2.1.319' }),
      },
      clock: {
        now: async () => clock,
        sleep: (ms: number, options?: { signal?: AbortSignal }) =>
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, ms)
            options?.signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              resolve()
            })
          }),
        every: (ms: number, fn: () => void) => {
          const timer = { ms, fn, due: clock + ms }
          timers.add(timer)
          return { cancel: () => timers.delete(timer) }
        },
      },
      store: { get: async () => undefined, set: async () => undefined },
      process: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) },
      http: {
        fetch: async (url: string, init: { body?: string }) => {
          const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
          if (url.endsWith('/api/inbox/bridge/poll')) world.polls.push(body)
          if (body.type === 'delivered') waiting = false
          if (body.type) world.events.push(body)
          return { status: 200, ok: true, text: JSON.stringify({ commands: waiting ? [REPLY] : [], ...(options.subagents ? { [INBOX_SUBAGENTS_WANTED_FIELD]: 'run-1' } : {}) }) }
        },
      },
      tool: {
        register: async (spec: { name: string }) => {
          if (options.refuseInboxTool && spec.name === INBOX_TOOL) {
            world.refused += 1
            return {}
          }
          world.tools.push(spec.name)
          return { tool: `mcp__plugin_plannotator__${spec.name}` }
        },
      },
      command: { list: async () => [], register: async () => undefined, run: async () => ({}) },
      agent: { list: async () => (options.subagents ? [{ id: 'a1', description: 'Read the notes', type: 'general-purpose', status: 'running' }] : []) },
      ui: { log: () => undefined, status: () => undefined, toast: () => undefined },
      prompt: { submit: async (input: { text: string }) => void world.submits.push(input.text), suggest: async () => undefined, read: async () => ({ text: '', cursor: 0 }) },
      turn: { abort: async () => undefined },
    },
  }
  return world
}

const kept = new Map<symbol, unknown>()
beforeEach(() => {
  for (const key of KEYS) {
    kept.set(key, (globalThis as Record<symbol, unknown>)[key])
    delete (globalThis as Record<symbol, unknown>)[key]
  }
})
afterEach(() => {
  for (const key of KEYS) {
    if (kept.get(key) === undefined) delete (globalThis as Record<symbol, unknown>)[key]
    else (globalThis as Record<symbol, unknown>)[key] = kept.get(key)
  }
})

test('the Inbox turned on after the session started: the next turn links it once, and a linked turn reads nothing', async () => {
  const hook = await freshHooks('late-link')
  const world = engineOver({})
  await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
  await world.turnStart(hook)
  await world.tick(3)
  expect(world.tools).not.toContain(INBOX_TOOL)
  expect(world.polls).toEqual([])

  world.files.set(MARK, '{"on":true,"by":"command"}')
  await world.turnStart(hook)
  await world.tick(3)
  expect(world.tools.filter((name) => name === INBOX_TOOL)).toEqual([INBOX_TOOL])
  expect(world.polls.length).toBeGreaterThan(0)
  expect(world.polls.at(-1)?.[INBOX_ASK_POLL_FIELD]).toBe(true)

  const reads = world.markReads
  await world.turnStart(hook)
  await world.turnStart(hook)
  expect(world.markReads).toBe(reads)
  expect(world.tools.filter((name) => name === INBOX_TOOL)).toEqual([INBOX_TOOL])
  await hook('session.end')(world.$, {}, async (e) => e)
})

test('the Inbox tool switched off: turning the Inbox on later links nothing, and no turn reads the mark', async () => {
  const hook = await freshHooks('late-link-off')
  const world = engineOver({ PLANNOTATOR_INBOX_TOOL: '0' })
  await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
  world.files.set(MARK, '{"on":true,"by":"command"}')
  const reads = world.markReads
  await world.turnStart(hook)
  await world.tick(3)
  expect(world.markReads).toBe(reads)
  expect(world.tools).not.toContain(INBOX_TOOL)
  expect(world.polls).toEqual([])
  await hook('session.end')(world.$, {}, async (e) => e)
})

test('started with PLANNOTATOR_INBOX=off, the Inbox turned on later: the late link polls as off and delivers nothing', async () => {
  const hook = await freshHooks('late-link-start-off')
  const world = engineOver({ PLANNOTATOR_INBOX: 'off' }, { reply: true })
  await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
  await world.turnStart(hook)
  await world.turnComplete(hook)

  world.files.set(MARK, '{"on":true,"by":"command"}')
  await world.turnStart(hook)
  await world.turnComplete(hook)
  await world.tick(6)
  expect(world.polls.length).toBeGreaterThan(0)
  for (const poll of world.polls) expect(poll[INBOX_OFF_POLL_FIELD]).toBe(true)
  expect(world.submits.filter((text) => text.includes(REPLY.body))).toEqual([])
  await hook('session.end')(world.$, {}, async (e) => e)
})

test('the engine refuses the tool at the late link: nothing links, as at a start, and later turns neither read the mark nor try again', async () => {
  const hook = await freshHooks('late-link-refused')
  const world = engineOver({}, { refuseInboxTool: true })
  await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
  world.files.set(MARK, '{"on":true,"by":"command"}')
  await world.turnStart(hook)
  await world.tick(3)
  expect(world.refused).toBe(1)
  const reads = world.markReads
  await world.turnStart(hook)
  await world.turnStart(hook)
  await world.tick(3)
  expect(world.refused).toBe(1)
  expect(world.markReads).toBe(reads)
  expect(world.tools).not.toContain(INBOX_TOOL)
  expect(world.polls).toEqual([])
  await hook('session.end')(world.$, {}, async (e) => e)
})

test('a subagent is told once how the Inbox works for it, and its report goes on unchanged with a copy to the Inbox', async () => {
  const run = async (name: string, config: string, subagents: boolean) => {
    const hook = await freshHooks(name)
    const world = engineOver({}, { subagents })
    world.files.set(`${DATA}/config.json`, config)
    world.files.set(MARK, '{"on":true,"by":"command"}')
    await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    await world.turnStart(hook)
    await world.tick(4)
    for (const turnId of ['s1', 's2']) await hook('turn.start')(world.$, { turnId, agentId: 'a1', text: 'Read the notes.' }, async (e) => e)
    const report = { agentId: 'a1', subagentType: 'general-purpose', status: 'completed', text: 'Two files matter.' }
    const answer = await hook('agent.report')(world.$, report, async (e) => e)
    await world.tick(4)
    await hook('session.end')(world.$, {}, async (e) => e)
    return { answer, report, appended: world.appended, reports: world.events.flatMap((event) => event.reports ?? []) }
  }
  const on = await run('subagent-note', '{}', true)
  expect(on.appended.map((entry) => entry.agentId)).toEqual(['a1'])
  expect(on.appended[0]!.message.content[0]!.text).toContain(`mcp__plugin_plannotator__${INBOX_TOOL}`)
  expect(on.answer).toBe(on.report)
  expect(on.reports).toEqual([{ id: 'a1', text: 'Two files matter.' }])
  // The Inbox does not show subagents: they work exactly as before.
  const off = await run('subagent-note-off', '{}', false)
  expect([off.appended, off.reports, off.answer === off.report]).toEqual([[], [], true])
  // The person turned the reminder off: no words of ours in anyone's conversation.
  expect((await run('subagent-note-quiet', '{"inboxReminder":false}', true)).appended).toEqual([])
})

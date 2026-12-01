import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { inboxRegistryPathOf } from './inbox'
import { INBOX_OFF_NOTICE, INBOX_OFF_POLL_FIELD, INBOX_ON_AGENT_TEXT, INBOX_ON_NOTICE } from './inbox-contract'

const DATA = '/data'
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

function engineOver(env: Record<string, string>, options: { refuseInboxTool?: boolean; notTurnedOn?: boolean } = {}) {
  const files = new Map<string, string>([
    ['/bin/sh', ''],
    [inboxRegistryPathOf(DATA), REGISTRY],
  ])
  files.set(`${DATA}/inbox/turned-on`, options.notTurnedOn ? '{"on":false,"by":"command"}' : '{"on":true,"by":"command"}')
  const timers = new Set<{ ms: number; fn: () => void; due: number }>()
  let clock = 1_000_000
  const world = {
    files,
    sessionId: 'sess-start-off',
    tools: [] as string[],
    envSet: new Map<string, string | undefined>(),
    polls: [] as Record<string, unknown>[],
    contexts: [] as (string[] | null)[],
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
    $: {
      env: {
        get: async (name: string) => (name in env ? env[name] : name === 'HOME' ? '/home/me' : name === 'PLANNOTATOR_DATA_DIR' ? DATA : undefined),
        set: async (name: string, value: string | undefined) => void world.envSet.set(name, value),
      },
      fs: {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => {
          const text = files.get(path)
          if (text === undefined) throw new Error(`ENOENT: ${path}`)
          return text
        },
        write: async (path: string, text: string) => void files.set(path, text),
        stat: async () => null,
      },
      session: {
        id: async () => world.sessionId,
        cwd: async () => '/home/me/src/app',
        root: async () => '/home/me/src/app',
        messages: async () => [],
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
      process: { run: async () => ({ exitCode: 0, stdout: 'Plannotator Inbox: http://127.0.0.1:4100/\n', stderr: '' }) },
      http: {
        fetch: async (url: string, init: { body?: string }) => {
          if (url.endsWith('/api/inbox/bridge/poll')) world.polls.push(JSON.parse(init.body ?? '{}') as Record<string, unknown>)
          return { status: 200, ok: true, text: JSON.stringify({ commands: [] }) }
        },
      },
      tool: {
        register: async (spec: { name: string }) => {
          if (options.refuseInboxTool && spec.name === INBOX_TOOL) throw new Error('no tool registrar here')
          world.tools.push(spec.name)
          return { tool: `mcp__plugin_plannotator__${spec.name}` }
        },
      },
      command: { list: async () => [], register: async () => undefined, run: async () => ({}) },
      agent: { list: async () => [] },
      ui: { log: () => undefined, status: () => undefined, toast: () => undefined },
      prompt: { submit: async () => undefined, suggest: async () => undefined, read: async () => ({ text: '', cursor: 0 }) },
      turn: { abort: async () => undefined },
    },
  }
  return world
}

async function prompt(hook: (event: string) => Hook, world: ReturnType<typeof engineOver>, text: string) {
  await hook('prompt.submit')(world.$, { text, origin: { kind: 'composer' } }, async (e: any) => {
    world.contexts.push(Array.isArray(e.context) ? e.context : null)
    return { text: e.text }
  })
}

const pass = (e: unknown) => e
const inboxText = (values: Iterable<string | undefined | null>) => [...values].filter((value): value is string => typeof value === 'string' && /inbox/i.test(value))

describe('PLANNOTATOR_INBOX=off: a Claude Code session that starts with the Inbox off', () => {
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

  test('no Inbox tool and no Inbox text over a start, prompts, a compaction and a reload, while polls say off; on brings the tool and the reminder', async () => {
    const hook = await freshHooks('start-off')
    const world = engineOver({ PLANNOTATOR_INBOX: 'off' })
    await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    await prompt(hook, world, 'Refactor the handler.')
    await hook('session.compact')(world.$, { trigger: 'auto' }, pass)
    await prompt(hook, world, 'Go on.')
    const off = await hook('command.run')(world.$, { command: 'plannotator-inbox', args: 'off' }, pass)
    await world.tick(4)

    expect(world.tools).not.toContain(INBOX_TOOL)
    expect(world.contexts).toEqual([null, null])
    expect(inboxText(world.envSet.values())).toEqual([])
    expect(off).toEqual({ text: INBOX_OFF_NOTICE, context: [] })
    expect(world.polls.length).toBeGreaterThan(0)
    for (const poll of world.polls) expect(poll[INBOX_OFF_POLL_FIELD]).toBe(true)

    await hook('session.end')(world.$, {}, pass)
    const reloaded = await freshHooks('start-off-reloaded')
    await reloaded('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    expect(world.tools).not.toContain(INBOX_TOOL)

    const on = await reloaded('command.run')(world.$, { command: 'plannotator-inbox', args: 'on' }, pass)
    expect(on).toEqual({ text: INBOX_ON_NOTICE, context: [INBOX_ON_AGENT_TEXT] })
    expect(world.tools).toContain(INBOX_TOOL)
    await prompt(reloaded, world, 'Back to it.')
    expect(world.contexts.at(-1)?.join('\n')).toContain(`mcp__plugin_plannotator__${INBOX_TOOL} send_message`)
    expect(world.envSet.get('PLANNOTATOR_INBOX_REMINDER')).toContain(`mcp__plugin_plannotator__${INBOX_TOOL}`)
    world.polls.length = 0
    await world.tick(4)
    expect(world.polls.at(-1)?.[INBOX_OFF_POLL_FIELD]).toBe(false)
    await reloaded('session.end')(world.$, {}, pass)
  })

  test('while silent: /clear keeps it silent, a bare /plannotator-inbox opens the Inbox without briefing the agent', async () => {
    const hook = await freshHooks('start-off-clear')
    const world = engineOver({ PLANNOTATOR_INBOX: 'off' })
    await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    await prompt(hook, world, 'Refactor the handler.')
    world.sessionId = 'sess-start-off-cleared'
    await prompt(hook, world, 'Something else.')
    await hook('session.compact')(world.$, { trigger: 'auto' }, pass)
    const opened = await hook('command.run')(world.$, { command: 'plannotator-inbox', args: '' }, pass)

    expect(world.contexts).toEqual([null, null])
    expect(inboxText(world.envSet.values())).toEqual([])
    expect(opened.text).toContain('http://127.0.0.1:4100/')
    expect(opened.context).toBeUndefined()
    expect(world.tools).not.toContain(INBOX_TOOL)
    await hook('session.end')(world.$, {}, pass)
  })

  test('on when the engine refuses the tool: the session stays silent and off, a later off still briefs nothing', async () => {
    const hook = await freshHooks('start-off-refused')
    const world = engineOver({ PLANNOTATOR_INBOX: 'off' }, { refuseInboxTool: true })
    await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    const on = await hook('command.run')(world.$, { command: 'plannotator-inbox', args: 'on' }, pass)
    await prompt(hook, world, 'Go on.')
    const off = await hook('command.run')(world.$, { command: 'plannotator-inbox', args: 'off' }, pass)
    world.polls.length = 0
    await world.tick(4)

    expect(on).toEqual({ text: INBOX_OFF_NOTICE, context: [] })
    expect(off).toEqual({ text: INBOX_OFF_NOTICE, context: [] })
    expect(world.contexts).toEqual([null])
    expect(inboxText(world.envSet.values())).toEqual([])
    expect(world.polls.length).toBeGreaterThan(0)
    for (const poll of world.polls) expect(poll[INBOX_OFF_POLL_FIELD]).toBe(true)
    await hook('session.end')(world.$, {}, pass)
  })

  test('before the Inbox was turned on here: a bare /plannotator-inbox opens it without briefing, and the next load keeps the session silent', async () => {
    const hook = await freshHooks('start-off-not-turned-on')
    const world = engineOver({ PLANNOTATOR_INBOX: 'off' }, { notTurnedOn: true })
    await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    const opened = await hook('command.run')(world.$, { command: 'plannotator-inbox', args: '' }, pass)
    expect(opened.text).toContain('http://127.0.0.1:4100/')
    expect(opened.context).toBeUndefined()
    await hook('session.end')(world.$, {}, pass)

    world.files.set(`${DATA}/inbox/turned-on`, '{"on":true,"by":"command"}')
    const reloaded = await freshHooks('start-off-turned-on-later')
    await reloaded('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    await prompt(reloaded, world, 'Go on.')
    expect(world.tools).not.toContain(INBOX_TOOL)
    expect(world.contexts).toEqual([null])
    await reloaded('session.end')(world.$, {}, pass)
  })

  test('with no Inbox tool here, on ends the start: the command and a later bare one answer as without the setting', async () => {
    const hook = await freshHooks('start-off-no-tool-on')
    const world = engineOver({ PLANNOTATOR_INBOX: 'off' }, { notTurnedOn: true })
    await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    const on = await hook('command.run')(world.$, { command: 'plannotator-inbox', args: 'on' }, pass)
    const bare = await hook('command.run')(world.$, { command: 'plannotator-inbox', args: '' }, pass)
    expect(on.context?.length).toBe(1)
    expect(bare.context?.length).toBe(1)
    await hook('session.end')(world.$, {}, pass)
  })

  test('without the setting the tool registers and the first prompt carries the reminder', async () => {
    const hook = await freshHooks('start-on')
    const world = engineOver({})
    await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/home/me/src/app' }))
    await prompt(hook, world, 'Refactor the handler.')
    expect(world.tools).toContain(INBOX_TOOL)
    expect(world.contexts[0]?.join('\n')).toContain(`mcp__plugin_plannotator__${INBOX_TOOL} send_message`)
    await hook('session.end')(world.$, {}, pass)
  })
})

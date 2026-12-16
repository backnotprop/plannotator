/**
 * register.ts's `session.end` rule and self-heal (self-heal.ts), through the
 * real registered hooks on a fake `$` (the engine harness in apps/hook/tests
 * needs `claude plugin test`). What can regress: another session's end
 * disposing this one, the dispose waiting on a `$` call, the self-heal never
 * armed or never armed again after the engine ended it, and a healed Inbox
 * link taking a lease another live process holds.
 */
import { describe, expect, test } from 'bun:test'
import { inboxRegistryPathOf, inboxSessionDirOf, INBOX_TICK_MS } from './inbox'
import { MOD_HEAL_EVERY_MS } from './self-heal'

type Hook = ($: unknown, e: unknown, next: (e: unknown) => unknown) => unknown

async function freshHooks(name: string) {
  const { register } = (await import(`./register?${name}`)) as typeof import('./register')
  const held = new Map<string, Hook>()
  register(((event: string, ...args: unknown[]) => {
    if (!held.has(event)) held.set(event, args.at(-1) as Hook)
  }) as Parameters<typeof import('./register').register>[0])
  return (event: string) => held.get(event)!
}

async function settle() {
  for (let spin = 0; spin < 50; spin += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const SESSION = 'sess-heal'
const DATA = '/data'
const LEASE = `${inboxSessionDirOf(DATA, SESSION)}/watcher.json`
const REGISTRY = JSON.stringify({ v: 1, pid: 4242, port: 5150, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:5150' })

const DEBUG_LOG = `${DATA}/claude-code-mod/debug.log`

/** The engine beneath the mod: files, a clock the test moves, and the timers it arms (the test fires them). */
function engine(options: { debug?: boolean; pid?: string } = {}) {
  const files = new Map<string, string>([
    ['/bin/sh', ''],
    [inboxRegistryPathOf(DATA), REGISTRY],
    // The person turned the Inbox on here (inbox-turned-on.ts).
    [`${DATA}/inbox/turned-on`, '{"on":true,"by":"command"}'],
  ])
  const env = new Map<string, string>([
    ['HOME', '/home/me'],
    ['PLANNOTATOR_DATA_DIR', DATA],
    ...(options.debug ? ([['PLANNOTATOR_MOD_DEBUG', '1']] as const) : []),
  ])
  const store = new Map<string, unknown>()
  const timers: { ms: number; fn: () => void; live: boolean }[] = []
  const world = {
    files,
    timers,
    now: 1_000_000,
    /** What `$.session.id()` answers: the process's session now. */
    sessionId: SESSION,
    /** The lines the mod appended to its debug log (`PLANNOTATOR_MOD_DEBUG=1`). */
    debugLines: [] as string[],
    /** What the shell says its parent is: the Claude Code process the mod runs in. */
    pid: options.pid ?? '4242',
    /** Set: `$.session.id()` never answers. */
    idHangs: false,
    live: (ms: number) => timers.filter((timer) => timer.live && timer.ms === ms),
    async fire(ms: number) {
      for (const timer of world.live(ms)) timer.fn()
      await settle()
    },
    $: {
      env: { get: async (name: string) => env.get(name), set: async (name: string, value: string) => void env.set(name, value) },
      fs: {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => {
          const text = files.get(path)
          if (text === undefined) throw new Error(`ENOENT: ${path}`)
          return text
        },
        write: async (path: string, text: string) => void files.set(path, text),
        stat: async (path: string) => (files.has(path) ? { kind: 'file', size: files.get(path)!.length } : null),
      },
      session: {
        id: () => (world.idHangs ? new Promise(() => undefined) : Promise.resolve(world.sessionId)),
        cwd: async () => '/w',
        root: async () => '/w',
        messages: async () => [],
        version: async () => ({ version: '2.1.318', base: '2.1.318' }),
      },
      clock: {
        now: async () => world.now,
        sleep: async () => undefined,
        every: (ms: number, fn: () => void) => {
          const timer = { ms, fn, live: true }
          timers.push(timer)
          return { cancel: () => void (timer.live = false) }
        },
      },
      store: { get: async (key: string) => store.get(key), set: async (key: string, value: unknown) => void store.set(key, value) },
      process: {
        run: async (argv: readonly string[], options?: { stdin?: string }) => {
          if (argv.includes(DEBUG_LOG) && options?.stdin) world.debugLines.push(...options.stdin.split('\n').filter(Boolean))
          if (argv.includes('plannotator-host-pid')) return { exitCode: 0, stdout: `${world.pid}\n`, stderr: '' }
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      },
      http: { fetch: async () => ({ status: 200, ok: true, text: JSON.stringify({ commands: [] }) }) },
      tool: { register: async (spec: { name: string }) => ({ tool: `mcp__plugin_plannotator__${spec.name}` }) },
      command: { list: async () => [], register: async () => undefined },
      ui: { log: () => undefined, status: () => undefined, toast: () => undefined },
      prompt: { submit: async () => undefined, suggest: async () => undefined },
      turn: { abort: async () => undefined },
    },
  }
  return world
}

const pass = (e: unknown) => e

async function started(name: string, options: { debug?: boolean; pid?: string } = {}) {
  const hook = await freshHooks(name)
  const world = engine(options)
  await hook('session.start')(world.$, { isInteractive: true }, async () => ({ cwd: '/w' }))
  await settle()
  return { hook, world }
}

const lease = (world: ReturnType<typeof engine>) => JSON.parse(world.files.get(LEASE) ?? 'null') as { owner: string | null } | null

describe('session.end', () => {
  test("another session's or a subagent's end keeps the instance polling and its lease", async () => {
    const { hook, world } = await started('end-other')
    expect(world.live(INBOX_TICK_MS)).toHaveLength(1)
    const owner = lease(world)?.owner
    expect(owner).toBeTruthy()

    await hook('session.end')(world.$, { reason: 'other', sessionId: 'fork-1' }, pass)
    await hook('session.end')(world.$, { reason: 'other', sessionId: SESSION, agentId: 'agent-7' }, pass)
    await settle()

    expect(world.live(INBOX_TICK_MS)).toHaveLength(1)
    expect(lease(world)?.owner).toBe(owner)
  })

  test("this session's own end disposes at once, without waiting on $.session.id()", async () => {
    const { hook, world } = await started('end-own')
    world.idHangs = true
    const ended = await Promise.race([
      Promise.resolve(hook('session.end')(world.$, { reason: 'prompt_input_exit', sessionId: SESSION }, pass)).then(() => 'ended'),
      new Promise((resolve) => setTimeout(() => resolve('held'), 200)),
    ])
    await settle()

    expect(ended).toBe('ended')
    expect(world.live(INBOX_TICK_MS)).toHaveLength(0)
    expect(lease(world)?.owner).toBeNull()
  })
})

describe('the self-heal', () => {
  test('session.start arms it once; a disposed instance is made again after one whole period, and only then', async () => {
    const { hook, world } = await started('heal-rebuild')
    expect(world.live(MOD_HEAL_EVERY_MS)).toHaveLength(1)

    await hook('session.end')(world.$, { reason: 'other', sessionId: SESSION }, pass)
    await settle()
    expect(world.live(INBOX_TICK_MS)).toHaveLength(0)

    // Within the period (/clear may still be moving the id): nothing.
    world.now += MOD_HEAL_EVERY_MS - 1
    await world.fire(MOD_HEAL_EVERY_MS)
    expect(world.live(INBOX_TICK_MS)).toHaveLength(0)

    world.now += 1
    await world.fire(MOD_HEAL_EVERY_MS)
    expect(world.live(INBOX_TICK_MS)).toHaveLength(1)
    // Live again: another look makes nothing new.
    world.now += MOD_HEAL_EVERY_MS
    await world.fire(MOD_HEAL_EVERY_MS)
    expect(world.timers.filter((timer) => timer.ms === INBOX_TICK_MS)).toHaveLength(2)
  })

  test('a timer the engine ended (it stopped firing) is armed again at a turn end, never twice', async () => {
    const { hook, world } = await started('heal-rearm')
    expect(world.timers.filter((timer) => timer.ms === MOD_HEAL_EVERY_MS)).toHaveLength(1)
    const turnEnd = async (id: string) => {
      await hook('turn.complete')(world.$, { turnId: id, answer: 'Done.' }, pass)
      await settle()
    }

    // Firing: left alone.
    world.now += MOD_HEAL_EVERY_MS
    await world.fire(MOD_HEAL_EVERY_MS)
    world.now += MOD_HEAL_EVERY_MS
    await turnEnd('t1')
    expect(world.timers.filter((timer) => timer.ms === MOD_HEAL_EVERY_MS)).toHaveLength(1)

    // Silent for two periods: one new timer, the old one cancelled.
    world.now += 2 * MOD_HEAL_EVERY_MS
    await turnEnd('t2')
    await turnEnd('t3')
    expect(world.timers.filter((timer) => timer.ms === MOD_HEAL_EVERY_MS)).toHaveLength(2)
    expect(world.live(MOD_HEAL_EVERY_MS)).toHaveLength(1)
  })

  test("a healed link never takes the lease another live process holds (it says nothing of the person's presence)", async () => {
    const { hook, world } = await started('heal-lease')
    await hook('session.end')(world.$, { reason: 'other', sessionId: SESSION }, pass)
    await settle()
    expect(lease(world)?.owner).toBeNull()

    world.now += MOD_HEAL_EVERY_MS
    // Another process on this session, where the person last worked, holds a live lease.
    const other = JSON.stringify({ owner: 'other-process', at: world.now, touchedAt: world.now - 5_000 })
    world.files.set(LEASE, other)
    await world.fire(MOD_HEAL_EVERY_MS)
    expect(world.live(INBOX_TICK_MS)).toHaveLength(1)
    expect(lease(world)?.owner).toBe('other-process')
    for (let second = 0; second < 6; second++) {
      world.now += 1_000
      world.files.set(LEASE, JSON.stringify({ owner: 'other-process', at: world.now, touchedAt: world.now - 5_000 }))
      await world.fire(INBOX_TICK_MS)
      expect(lease(world)?.owner).toBe('other-process')
    }
  })
})

describe('the debug log when the session id moves (#4208)', () => {
  // A conversation that goes on under a new id kept its old id live in the Inbox. Whether a second process or one
  // process moving between its ids did it can only be read from the log: each line carries its module's tag.
  const served = (world: ReturnType<typeof engine>) =>
    world.debugLines.flatMap((text) => {
      const found = /serves session (\S+) now \(before: (\S+)\)/.exec(text)
      const tag = /\[([0-9a-f]+) pid (\S+)\]/.exec(text)
      return found ? [{ now: found[1], before: found[2], tag: tag?.[1], pid: tag?.[2] }] : []
    })

  test('each instance this module makes says which session it serves now and which before, by a hook or by the self-heal', async () => {
    const { hook, world } = await started('debug-moved', { debug: true })
    expect(served(world).map(({ now, before }) => [now, before])).toEqual([[SESSION, 'none']])

    // The process goes on under a new id: the next turn's hook makes the instance for it.
    world.sessionId = 'sess-moved'
    await hook('turn.start')(world.$, { turnId: 't1', text: 'Go on.' }, pass)
    await settle()
    // Back to the first id with no hook: the self-heal makes it again.
    world.sessionId = SESSION
    world.now += MOD_HEAL_EVERY_MS
    await world.fire(MOD_HEAL_EVERY_MS)

    const lines = served(world)
    expect(lines.map(({ now, before }) => [now, before])).toEqual([
      [SESSION, 'none'],
      ['sess-moved', SESSION],
      [SESSION, 'sess-moved'],
    ])
    // One module made them all: one tag, and the process's pid beside it.
    expect(new Set(lines.map(({ tag }) => tag)).size).toBe(1)
    expect(lines.map(({ pid }) => pid)).toEqual(['4242', '4242', '4242'])
  })

  test('a reloaded module and a second process read apart: a new tag under the same pid, or another pid', async () => {
    const first = served((await started('debug-first', { debug: true })).world)[0]
    const reloaded = served((await started('debug-reloaded', { debug: true })).world)[0]
    const other = served((await started('debug-other', { debug: true, pid: '5151' })).world)[0]
    expect(first.tag).toMatch(/^[0-9a-f]{6}$/)
    expect(reloaded.pid).toBe(first.pid)
    expect(reloaded.tag).not.toBe(first.tag)
    expect(other.pid).toBe('5151')
  })

  test('nothing is written with the debug log off', async () => {
    const { hook, world } = await started('debug-off')
    world.sessionId = 'sess-moved'
    await hook('turn.start')(world.$, { turnId: 't1', text: 'Go on.' }, pass)
    await settle()
    expect(world.debugLines).toEqual([])
  })
})

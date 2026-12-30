/**
 * Opening a review behind Claude Code's built-in guard (`cc-plugin-sec-default`, Team and Enterprise logins and
 * managed machines). From Claude Code 2.1.326 the guard holds each call the model makes until the session allowed
 * it: a person's mod's `$.process.run` that repeats a held call is refused ("this repeats a Bash call that is not
 * allowed; serve an allowed call at tool.run"), and its re-check of that call is sent past the mod's own
 * `tool.check` hook ("its tool.check hook was skipped"). The guard forgets the call at `tool.run`.
 *
 * Driven through the real registered hooks on a fake `$`, in the order the engine runs them with the guard seated
 * first: the guard holds the call, the mod's `tool.call`, the session's permission check (the guard sends
 * `tool.check` past the mod: its hook is never called here), the guard forgets the call, the mod's `tool.run`. The
 * stand-in guard refuses EVERY start while a call is held, the strictest reading of the rule, so nothing here
 * leans on how the guard matches words.
 *
 * What can regress: the `plannotator` tool, or a taken-over Bash `plannotator annotate notes.md --gate --json`,
 * failing with the guard's refusal (0.28.67 under Claude Code 2.1.326); a call passed on that nothing serves at
 * `tool.run`; the CLI run for real for a taken-over command; a call the person refused opened anyway; a refused
 * start leaving its launch folder behind; anything changing where no guard refuses (answered at `tool.call`, no
 * permission step, as before); a call opened twice where it is handed over twice at `tool.run`; and the mod's
 * module naming `tool.run`, which an engine before 2.1.326 refuses whole, or hooking a glob (#4752). Only the
 * companion plugin `plannotator-run`'s hook (apps/hook-run), registered by the name `tool.run` (#3915), hears it;
 * it opens the call through the named action the mod adds in `engine.create`. Which engine loads which module is the
 * engine harness's to hold (scripts/test-claude-code-mod.sh).
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { PlannotatorMod } from './controller'
import { GUARD_PROBE_TAG, HELD_AT_RUN_TEXT, isServedAtRun } from './early-run'
import { inboxRegistryPathOf } from './inbox'
import { register as registerCompanion } from '../../../hook-run/hooks/register'

type Hook = ($: unknown, e: unknown, next: unknown) => unknown

/** The companion plugin's hooks (apps/hook-run), as an engine registers them. */
function companionHooks() {
  const held = new Map<string, Hook>()
  const matchers = new Map<string, unknown>()
  registerCompanion(((event: string, ...args: unknown[]) => {
    held.set(event, args.at(-1) as Hook)
    if (args.length > 1) matchers.set(event, args[0])
  }) as Parameters<typeof registerCompanion>[0])
  return { hook: (event: string) => held.get(event), events: [...held.keys()], matchers }
}

/** The guard's words, as `$.process.run` rejects with them for this plugin. */
const REFUSAL = 'plannotator: $.process.run: this repeats a Bash call that is not allowed; serve an allowed call at tool.run'

const SESSION = 'sess-guarded'
const DATA = '/data'
/** The mod's tool as the fake engine registers it (`$.tool.register` answers `mcp__plugin_plannotator__<name>`). */
const MOD_TOOL = 'mcp__plugin_plannotator__plannotator'
const TERMINAL_START = { isInteractive: true, surface: 'terminal', cwd: '/w' }
/** The Inbox tool as the fake engine registers it. */
const INBOX_TOOL = 'mcp__plugin_plannotator__plannotator_inbox'
/** A running Inbox's registry (`engine(…, { inbox: true })` answers its health and /mcp). */
const INBOX_REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })

/** The module's hooks as an engine registers them. */
async function freshHooks(name: string) {
  const { register } = (await import(`./register?early-run-${name}`)) as typeof import('./register')
  const held = new Map<string, Hook>()
  const matchers = new Map<string, unknown>()
  register(((event: string, ...args: unknown[]) => {
    if (held.has(event)) return
    held.set(event, args.at(-1) as Hook)
    if (args.length > 1) matchers.set(event, args[0])
  }) as Parameters<typeof import('./register').register>[0])
  return { hook: (event: string) => held.get(event)!, events: [...held.keys()], matchers }
}

/** Which plugins' hooks hear `tool.run`. */
type RunChain = {
  /** The companion plugin is installed (its hook is `tool.run` by name; the mod has none, nor a glob). */
  companion?: boolean
  /** The main plugin's named action is missing (the main plugin not installed, or its module not loaded). */
  noAction?: boolean
}

/**
 * The plugins' part of the chain at tool.run (Claude Code 2.1.326+). By default with both plugins installed: only
 * the companion's by-name hook hears it, and it reaches the mod through `$.plannotatorRun`, which the engine builds
 * from the mod's `engine.create` hook. Each hook's `next` is the next one, then what is beneath: for the mod's own
 * tool, the plugin tools' "no hook answered this call" (#3915).
 */
function atRun(setup: { hook: (event: string) => Hook }, chain: RunChain = {}): Hook {
  const { companion = true, noAction = false } = chain
  return async ($, e, core) => {
    const engine$ = noAction ? $ : await built$(setup, $, { companion })
    const hearers: Hook[] = []
    if (companion) hearers.push(companionHooks().hook('tool.run')!)
    const step = (index: number): ((e: unknown) => unknown) =>
      Object.assign((call: unknown) => (index < hearers.length ? hearers[index]!(engine$, call, step(index + 1)) : (core as (e: unknown) => unknown)(call)), { event: 'tool.run' })
    return step(0)(e)
  }
}

/**
 * `$` as the engine builds it in `engine.create`: the mod's named action, and with the companion installed its own
 * (`$.plannotatorRunCompanion`, which tells the mod what it serves at tool.run). Every hook of one load sees this `$`.
 */
async function built$(setup: { hook: (event: string) => Hook }, $: unknown, chain: { companion?: boolean } = {}): Promise<any> {
  const withMod = await setup.hook('engine.create')($, {}, async () => $)
  if (chain.companion === false) return withMod
  return companionHooks().hook('engine.create')!(withMod, {}, async () => withMod)
}

async function settle() {
  for (let spin = 0; spin < 50; spin += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * The engine beneath the mod, with the guard's early-run rule on when `guarded`. One engine is one Claude Code
 * process: its environment is its own; `store` is `$.store`, which processes share (pass one Map to two engines).
 */
function engine(guarded: boolean, options: { store?: Map<string, unknown>; env?: Record<string, string>; inbox?: boolean; asks?: boolean } = {}) {
  const files = new Map<string, string>([['/bin/sh', '']])
  if (options.inbox) {
    files.set(inboxRegistryPathOf(DATA), INBOX_REGISTRY)
    // The person turned the Inbox on here (inbox-turned-on.ts).
    files.set(`${DATA}/inbox/turned-on`, '{"on":true,"by":"command"}')
  }
  const env = new Map<string, string>(Object.entries({ HOME: '/home/me', PLANNOTATOR_DATA_DIR: DATA, ...(options.inbox ? {} : { PLANNOTATOR_INBOX_TOOL: '0' }), ...options.env }))
  const store = options.store ?? new Map<string, unknown>()
  const world = {
    /** The session the process is in now: `/clear` and an in-process `/resume` change it without a session.start. */
    sessionId: SESSION,
    /** `$.store` fails from now on for run-live's keys (`plannotatorRun.*`; the rest of the mod needs its store). */
    storeFails: false,
    /** The live mark's variable fails to read or write from now on. */
    markFails: { read: false, write: false },
    env,
    files,
    /** The model's calls the guard holds: from their tool.call until tool.run (or, refused, until the next prompt). */
    held: new Set<string>(),
    /** Starts the guard refused. */
    refused: 0,
    /** The CLI argv of every start that went ahead. */
    launched: [] as string[][],
    /** Every Inbox tool the session's calls reached (`tools/call` on the Inbox's /mcp), with its arguments. */
    inboxCalls: [] as { name: string; arguments: Record<string, unknown> }[],
    /** Guard probes run (GUARD_PROBE_TAG), refused or not. */
    probes: 0,
    $: {
      env: {
        get: async (name: string) => {
          if (name === 'PLANNOTATOR_RUN_LOAD' && world.markFails.read) throw new Error('env: revoked')
          return env.get(name)
        },
        set: async (name: string, value: string) => {
          if (name === 'PLANNOTATOR_RUN_LOAD' && world.markFails.write) throw new Error('env: revoked')
          env.set(name, value)
        },
      },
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
        id: async () => world.sessionId,
        cwd: async () => '/w',
        root: async () => '/w',
        messages: async () => [],
        version: async () => ({ version: '2.1.327', base: '2.1.327' }),
      },
      clock: {
        now: async () => 1_000_000,
        sleep: () => new Promise<void>((resolve) => setTimeout(resolve, 5)),
        every: () => ({ cancel: () => undefined }),
      },
      store: {
        get: async (key: string) => {
          if (world.storeFails && key.startsWith('plannotatorRun.')) throw new Error('store: revoked')
          return store.get(key)
        },
        set: async (key: string, value: unknown) => {
          if (world.storeFails && key.startsWith('plannotatorRun.')) throw new Error('store: revoked')
          store.set(key, value)
        },
      },
      process: {
        run: async (argv: string[]) => {
          const [, , , tag, dir] = argv
          if (tag === GUARD_PROBE_TAG) {
            world.probes += 1
            if (guarded && world.held.size > 0) throw new Error(REFUSAL)
          }
          if (tag === 'plannotator-launch') {
            if (guarded && world.held.size > 0) {
              world.refused += 1
              throw new Error(REFUSAL)
            }
            world.launched.push(argv.slice(5))
            // The CLI comes up at once (as in apps/hook/tests/register.test.ts).
            files.set(`${dir}/ready`, `${JSON.stringify({ url: 'http://localhost:4321', isRemote: false, port: 4321 })}\n`)
          }
          if (tag === 'plannotator-cleanup') for (const path of [...files.keys()]) if (path.startsWith(`${dir}/`)) files.delete(path)
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      },
      http: {
        // The Inbox (with `inbox`): its health, and its /mcp answering every tool.
        fetch: async (url: string, init: { body?: string } = {}) => {
          if (!options.inbox) return { status: 404, ok: false, headers: {}, text: '' }
          if (url.endsWith('/api/inbox/health')) return { status: 200, ok: true, headers: {}, text: JSON.stringify({ serverSession: 'srv' }) }
          const body = JSON.parse(init.body ?? '{}') as { method?: string; params?: { name: string; arguments: Record<string, unknown> } }
          if (url.endsWith('/mcp') && body.method === 'tools/call' && body.params) {
            world.inboxCalls.push(body.params)
            return { status: 200, ok: true, headers: {}, text: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: `${body.params.name}: done` }] } }) }
          }
          return { status: 200, ok: true, headers: {}, text: JSON.stringify({ commands: [] }) }
        },
      },
      tool: {
        register: async (spec: { name: string }) => ({ tool: `mcp__plugin_plannotator__${spec.name}` }),
        // The session's own rules (`asks`: none of them covers the call).
        check: async () => ({ decision: options.asks ? 'ask' : 'allow' }),
      },
      command: { list: async () => [], register: async () => undefined },
      ui: { log: () => undefined, status: () => undefined, toast: () => undefined },
      prompt: { submit: async () => undefined, suggest: async () => undefined, read: async () => ({ text: '', cursor: 0 }) },
      turn: { abort: async () => undefined },
    },
  }
  return world
}

async function started(name: string, guarded: boolean, options: Parameters<typeof engine>[1] = {}) {
  const hooks = await freshHooks(name)
  const world = engine(guarded, options)
  await hooks.hook('session.start')(world.$, TERMINAL_START, async () => ({ cwd: '/w' }))
  await settle()
  return { ...hooks, world }
}

/** Launch folders that still hold a `stdin`: one per start that went ahead, none for a refused one. */
const launchFolders = (world: ReturnType<typeof engine>) => [...world.files.keys()].filter((path) => path.endsWith('/stdin'))

/**
 * One model call through the chain, the guard seated first. `person` is the session's permission decision
 * (rules, mode, auto mode's classifier or a prompt). What reached core is counted: for the mod's tool that is a
 * call nothing served, for Bash the command run for real.
 */
async function modelCall(setup: Awaited<ReturnType<typeof started>>, call: Record<string, unknown>, person: 'allow' | 'deny' = 'allow', chain: RunChain = {}) {
  const { hook, world } = setup
  const reached = { permission: 0, core: [] as unknown[] }
  world.held.add(String(call.tool_use_id))
  const core = Object.assign(async (e: any) => {
    reached.core.push(e)
    return e.tool === 'Bash' ? { result: { stdout: 'the CLI ran', stderr: '', interrupted: false } } : { deny: `no hook answered ${e.tool}` }
  }, { event: 'tool.run' })
  // What the engine runs beneath the mod's tool.call: the permission check, then tool.run.
  const beneath = async (e: any) => {
    reached.permission += 1
    // Refused: the guard keeps holding the call until the person's next prompt.
    if (person === 'deny') return { deny: 'The user doesn\'t want to proceed with this tool use.' }
    // Allowed: forgotten at tool.run, ahead of the hooks beneath the guard.
    world.held.delete(String(e.tool_use_id))
    return atRun(setup, chain)(world.$, e, core)
  }
  const answer = await hook('tool.call')(chain.noAction ? world.$ : await built$(setup, world.$, chain), call, beneath)
  return { answer: answer as any, reached }
}

const TOOL_CALL = { tool: MOD_TOOL, tool_use_id: 'toolu_tool', action: 'annotate', target: 'notes.md', gate: true }
const BASH_CALL = { tool: 'Bash', tool_use_id: 'toolu_bash', command: 'plannotator annotate notes.md --gate --json', description: 'Open notes.md in Plannotator' }

describe('behind the guard (Claude Code 2.1.326+, a Team or Enterprise login)', () => {
  test('the plannotator tool: the start the guard refuses goes to the session\'s check instead, and opens at tool.run', async () => {
    const setup = await started('tool', true)
    const { answer, reached } = await modelCall(setup, TOOL_CALL)

    expect(answer.deny).toBeUndefined()
    expect(answer.result).toContain('Opened notes.md in Plannotator: http://localhost:4321')
    expect([setup.world.refused, reached.permission, reached.core.length]).toEqual([1, 1, 0])
    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
    expect(launchFolders(setup.world)).toHaveLength(1)
  })

  test('a taken-over Bash `plannotator annotate notes.md --gate --json`: checked as the command it is, opened at tool.run, never run', async () => {
    const setup = await started('bash', true)
    const { answer, reached } = await modelCall(setup, BASH_CALL)

    expect(answer.result).toEqual({ stdout: expect.stringContaining('Opened notes.md in Plannotator: http://localhost:4321'), stderr: '', interrupted: false })
    expect([setup.world.refused, reached.permission, reached.core.length]).toEqual([1, 1, 0])
    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
    expect(launchFolders(setup.world)).toHaveLength(1)
  })

  test.each([
    ['the plannotator tool', 'tool', TOOL_CALL],
    ['a taken-over Bash command', 'bash', BASH_CALL],
  ])('%s the person refuses at the permission check opens nothing, and the refusal is what Claude reads', async (_name, id, call) => {
    const setup = await started(`refused-${id}`, true)
    const { answer, reached } = await modelCall(setup, call, 'deny')

    expect(answer).toEqual({ deny: 'The user doesn\'t want to proceed with this tool use.' })
    expect([setup.world.launched, reached.core, launchFolders(setup.world)]).toEqual([[], [], []])
  })

  // The person refuses the tool, then allows a Bash fallback with the same words in the same turn: the
  // guard still holds the refused call, so it refuses the start at tool.run too. Its advice ("serve an
  // allowed call at tool.run") would send Claude in a circle there; Claude reads what to do instead.
  test('a start refused at tool.run reads as the held call it is, not as the guard\'s advice', async () => {
    const setup = await started('held-at-run', true)
    await modelCall(setup, TOOL_CALL, 'deny')
    const { answer, reached } = await modelCall(setup, BASH_CALL)

    expect(answer).toEqual({ deny: HELD_AT_RUN_TEXT })
    expect(HELD_AT_RUN_TEXT).not.toContain('tool.run')
    expect([setup.world.launched, reached.core, launchFolders(setup.world)]).toEqual([[], [], []])
  })

  test("the mod's tool reaching tool.run is answered whatever ran before it (its tool.call or tool.check hook skipped)", async () => {
    const setup = await started('run-alone', true)
    const { world } = setup
    // The instance exists by tool.run in a real run (tool.call made it); here nothing else ran first.
    await setup.hook('tool.call')(world.$, { tool: 'Read', tool_use_id: 'toolu_read' }, async () => ({ result: 'read' }))
    const core = Object.assign(async () => ({ deny: `no hook answered ${MOD_TOOL}` }), { event: 'tool.run' })

    const answer = (await atRun(setup)(world.$, TOOL_CALL, core)) as { result?: string }

    expect(answer.result).toContain('Opened notes.md in Plannotator')
    expect(world.launched).toHaveLength(1)
  })

  test("at tool.run, a subagent's `plannotator annotate` and any other command run as written", async () => {
    const setup = await started('run-as-written', true)
    const { world } = setup
    const core = Object.assign(async (e: unknown) => ({ ran: e }), { event: 'tool.run' })

    for (const call of [
      { tool: 'Bash', tool_use_id: 'toolu_sub', agentId: 'agent_1', command: 'plannotator annotate notes.md' },
      { tool: 'Bash', tool_use_id: 'toolu_ls', command: 'ls -la' },
      { tool: 'Bash', tool_use_id: 'toolu_strict', command: 'plannotator annotate notes.md --require-approval' },
    ]) {
      for (const chain of [{}, { companion: false }]) {
        expect(await atRun(setup, chain)(world.$, call, core)).toEqual({ ran: call })
      }
    }
    expect(world.launched).toEqual([])
  })
})

// The Inbox tool behind the guard. The mod answered `plannotator_inbox` itself at tool.call, and the guard keeps a
// call a hook answered until the person's next prompt, which an Inbox reply's turn is not. So after an Inbox call
// every review whose start shared its words (the folder `project_path` names) was refused at tool.call and again at
// tool.run, for as long as the person only answered in the Inbox. Behind the guard, with a companion that hears the
// Inbox tool, an Inbox call the session's rules allow is answered at tool.run, where the guard has forgotten it. One
// they would ask about is answered at tool.call: an Inbox call never costs the person a question.
describe('the Inbox tool behind the guard', () => {
  const READ = { tool: INBOX_TOOL, tool_use_id: 'toolu_inbox_read', action: 'read_thread' }
  const SEND = { tool: INBOX_TOOL, tool_use_id: 'toolu_inbox_send', action: 'send_message', body: 'Found it.' }

  test('an Inbox call is answered at tool.run after the session\'s check, so a review after it still opens', async () => {
    const setup = await started('inbox-then-review', true, { inbox: true })
    const inbox = await modelCall(setup, READ)

    expect(inbox.answer).toEqual({ result: expect.stringContaining('read_thread: done') })
    expect([inbox.reached.permission, inbox.reached.core.length, setup.world.inboxCalls.length]).toEqual([1, 0, 1])

    const review = await modelCall(setup, TOOL_CALL)
    expect(review.answer.result).toContain('Opened notes.md in Plannotator: http://localhost:4321')
    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
  })

  test('an Inbox call the session would ask about is answered at tool.call, so nobody is asked', async () => {
    const setup = await started('inbox-would-ask', true, { inbox: true, asks: true })
    const { answer, reached } = await modelCall(setup, SEND)

    expect(answer).toEqual({ result: expect.stringContaining('send_message: done') })
    expect([reached.permission, setup.world.inboxCalls.length]).toEqual([0, 1])
  })

  test('the guard is probed once per process, not on every Inbox call', async () => {
    const setup = await started('inbox-probe-once', true, { inbox: true })
    await modelCall(setup, READ)
    await modelCall(setup, { ...READ, tool_use_id: 'toolu_inbox_read_2' })

    expect(setup.world.probes).toBe(1)
    expect(setup.world.inboxCalls).toHaveLength(2)
  })

  test('an Inbox call the person refuses reaches no Inbox tool, and the refusal is what Claude reads', async () => {
    const setup = await started('inbox-refused', true, { inbox: true })
    const { answer } = await modelCall(setup, SEND, 'deny')

    expect(answer).toEqual({ deny: 'The user doesn\'t want to proceed with this tool use.' })
    expect(setup.world.inboxCalls).toEqual([])
  })

  test('one Inbox send handed over twice at tool.run is sent once, and both get the same answer', async () => {
    const setup = await started('inbox-sent-once', true, { inbox: true })
    await setup.hook('tool.call')(setup.world.$, { tool: 'Read', tool_use_id: 'toolu_read' }, async () => ({ result: 'read' }))
    const engine$ = await built$(setup, setup.world.$)
    const companionRun = companionHooks().hook('tool.run')!
    const beneath = Object.assign(async () => ({ deny: 'no hook answered this call' }), { event: 'tool.run' })

    const [a, b] = await Promise.all([companionRun(engine$, SEND, beneath), companionRun(engine$, SEND, beneath)])

    expect(setup.world.inboxCalls.map((call) => call.name)).toEqual(['send_message'])
    expect(b).toEqual(a)
    expect(a).toEqual({ result: expect.stringContaining('send_message: done') })
  })

  test('with no companion, or one that does not hear the Inbox tool, an Inbox call is answered at tool.call, never left to "no hook answered"', async () => {
    const setup = await started('inbox-no-companion', true, { inbox: true })
    const { answer, reached } = await modelCall(setup, READ, 'allow', { companion: false })

    expect(answer).toEqual({ result: expect.stringContaining('read_thread: done') })
    expect([reached.permission, reached.core.length]).toEqual([0, 0])
  })

  test('where no guard refuses, an Inbox call is answered at tool.call as before: no permission step', async () => {
    const setup = await started('inbox-unguarded', false, { inbox: true })
    const { answer, reached } = await modelCall(setup, READ)

    expect(answer).toEqual({ result: expect.stringContaining('read_thread: done') })
    expect([reached.permission, reached.core.length, setup.world.inboxCalls.length]).toEqual([0, 0, 1])
  })
})

// Two plugins (Claude Code 2.1.287+ loads the mod; the companion hooks tool.run by name, 2.1.326+). A review opened
// twice must never happen: one call handed to the mod's action more than once (two copies of the companion in the
// chain, a repeat while the first open runs) launches once, and every hand-over gets the same answer.
describe('two plugins at tool.run', () => {
  test.each([
    ['the tool', TOOL_CALL],
    ['a taken-over Bash command', BASH_CALL],
  ] as const)('with the companion: %s held by the guard opens once', async (_name, call) => {
    const setup = await started(`both-${call.tool_use_id}`, true)
    const { answer, reached } = await modelCall(setup, call, 'allow')

    expect(JSON.stringify(answer.result)).toContain('Opened notes.md in Plannotator: http://localhost:4321')
    expect([setup.world.refused, reached.permission, reached.core.length]).toEqual([1, 1, 0])
    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
    expect(launchFolders(setup.world)).toHaveLength(1)
  })

  test.each([
    ['the tool', TOOL_CALL],
    ['a taken-over Bash command', BASH_CALL],
  ] as const)('the same call handed over twice at once, %s: one launch, the same answer from both and from a late repeat', async (_name, call) => {
    const setup = await started(`at-once-${call.tool_use_id}`, true)
    await setup.hook('tool.call')(setup.world.$, { tool: 'Read', tool_use_id: 'toolu_read' }, async () => ({ result: 'read' }))
    const engine$ = await setup.hook('engine.create')(setup.world.$, {}, async () => setup.world.$)
    const companionRun = companionHooks().hook('tool.run')!
    const reached: unknown[] = []
    const beneath = Object.assign(async (e: unknown) => {
      reached.push(e)
      return { deny: 'no hook answered this call' }
    }, { event: 'tool.run' })

    const [a, b] = await Promise.all([companionRun(engine$, call, beneath), companionRun(engine$, call, beneath)])
    const late = await companionRun(engine$, call, beneath)

    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
    expect(b).toEqual(a)
    expect(late).toEqual(a)
    expect(reached).toEqual([])
    expect(JSON.stringify(a)).toContain('Opened notes.md in Plannotator')
  })

  test('another call (another tool_use_id) still opens', async () => {
    const setup = await started('two-calls', true)
    await modelCall(setup, TOOL_CALL, 'allow')
    await modelCall(setup, { ...TOOL_CALL, tool_use_id: 'toolu_other', target: 'other.md' }, 'allow')

    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate'], ['plannotator', 'annotate', 'other.md', '--gate']])
  })

  // The cost the owner accepted on 2026-12-08 (#4752): the mod keeps no `tool.*` glob, so on Claude Code
  // 2.1.326-2.1.328, as from 2.1.329, nothing of the main plugin hears tool.run without the companion.
  test('the mod alone (no companion), any engine with tool.run: a held tool call reaches "no hook answered", a held Bash take-over runs as written', async () => {
    const setup = await started('mod-alone', true)
    const tool = await modelCall(setup, TOOL_CALL, 'allow', { companion: false })
    const bash = await modelCall(setup, BASH_CALL, 'allow', { companion: false })

    expect(tool.answer).toEqual({ deny: `no hook answered ${MOD_TOOL}` })
    expect(bash.answer).toEqual({ result: { stdout: 'the CLI ran', stderr: '', interrupted: false } })
    expect(setup.world.launched).toEqual([])
    expect([tool.reached.core.length, bash.reached.core.length]).toEqual([1, 1])
  })

  // The Inbox's Agents list reads "waiting on a permission" for a Bash prompt only in a process that saw tool.run
  // (terminal-prompts.ts). With the glob gone that signal arrives only through the companion's hand-over.
  describe('the run of a call reaches the session (the Agents list signal)', () => {
    const original = PlannotatorMod.prototype.onToolRan
    afterEach(() => {
      PlannotatorMod.prototype.onToolRan = original
    })

    test('through the companion: every call it hands over is reported as run, served or not; without it, none', async () => {
      const ran: string[] = []
      PlannotatorMod.prototype.onToolRan = function (this: PlannotatorMod, callId: string) {
        ran.push(callId)
        return original.call(this, callId)
      }
      const setup = await started('ran-signal', false)
      // The session's instance, as a call's tool.call makes it before its run.
      await setup.hook('tool.call')(setup.world.$, { tool: 'Read', tool_use_id: 'toolu_read' }, async () => ({ result: 'read' }))
      const core = Object.assign(async (e: unknown) => ({ ran: e }), { event: 'tool.run' })
      const npm = { tool: 'Bash', tool_use_id: 'toolu_npm', command: 'npm test' }

      await atRun(setup, { companion: false })(setup.world.$, npm, core)
      expect(ran).toEqual([])
      await atRun(setup)(setup.world.$, npm, core)
      expect(ran).toEqual(['toolu_npm'])
    })
  })

  test('the companion without the main plugin\'s action passes every call on untouched', async () => {
    const setup = await started('no-action', true)
    const core = Object.assign(async (e: unknown) => ({ ran: e }), { event: 'tool.run' })

    for (const call of [TOOL_CALL, BASH_CALL]) expect(await atRun(setup, { noAction: true })(setup.world.$, call, core)).toEqual({ ran: call })
    expect(setup.world.launched).toEqual([])
  })

  test('with the mod off, the companion passes every call on untouched', async () => {
    const hooks = await freshHooks('mod-off')
    const world = engine(true)
    world.$.env.set('PLANNOTATOR_CLAUDE_MOD', '0')
    await hooks.hook('session.start')(world.$, TERMINAL_START, async () => ({ cwd: '/w' }))
    await settle()
    const core = Object.assign(async (e: unknown) => ({ ran: e }), { event: 'tool.run' })

    for (const call of [TOOL_CALL, BASH_CALL]) expect(await atRun(hooks)(world.$, call, core)).toEqual({ ran: call })
    expect(world.launched).toEqual([])
  })

  test("a call from another session (after /clear, before the mod caught up) is passed on, not opened in the old one", async () => {
    const setup = await started('other-session', true)
    const core = Object.assign(async (e: unknown) => ({ ran: e }), { event: 'tool.run' })
    const engine$ = await setup.hook('engine.create')(setup.world.$, {}, async () => setup.world.$)

    expect(await (engine$ as any).plannotatorRun.open({ e: TOOL_CALL, sessionId: 'sess-other' })).toBeUndefined()
    expect(await atRun(setup)({ ...setup.world.$, session: { ...setup.world.$.session, id: async () => 'sess-other' } }, TOOL_CALL, core)).toEqual({ ran: TOOL_CALL })
    expect(setup.world.launched).toEqual([])
  })
})

describe('a module reload (/reload-plugins, the auto reload after an update): the engine keeps $.store', () => {
  const core = () => Object.assign(async (e: unknown) => ({ ran: e }), { event: 'tool.run' })
  /** The module loaded again over the same engine (its store kept), as a reload does. */
  async function reloaded(setup: Awaited<ReturnType<typeof started>>, name: string) {
    const next = await freshHooks(name)
    await next.hook('session.start')(setup.world.$, TERMINAL_START, async () => ({ cwd: '/w' }))
    await settle()
    return next
  }
  const viaAction = (engine$: unknown, call: unknown, beneath: unknown) => companionHooks().hook('tool.run')!(engine$, call, beneath)

  test('the action of the module a reload replaced opens nothing: the companion passes the call on; the live module\'s action opens it once', async () => {
    const setup = await started('reload-old', true)
    const oldEngine$ = await setup.hook('engine.create')(setup.world.$, {}, async () => setup.world.$)
    const live = await reloaded(setup, 'reload-new')

    for (const call of [TOOL_CALL, BASH_CALL]) expect(await viaAction(oldEngine$, call, core())).toEqual({ ran: call })
    expect(setup.world.launched).toEqual([])

    const liveEngine$ = await live.hook('engine.create')(setup.world.$, {}, async () => setup.world.$)
    expect(JSON.stringify(await viaAction(liveEngine$, TOOL_CALL, core()))).toContain('Opened notes.md in Plannotator')
    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
  })

  test('no action at all (a 0.29.8 module still running, or none loaded): the companion passes the call on, never throws', async () => {
    const setup = await started('reload-no-action', true)
    for (const call of [TOOL_CALL, BASH_CALL]) expect(await viaAction(setup.world.$, call, core())).toEqual({ ran: call })
    expect(await viaAction({ ...setup.world.$, plannotatorRun: { open: async () => { throw new Error('revoked') } } }, TOOL_CALL, core())).toEqual({ ran: TOOL_CALL })
    expect(setup.world.launched).toEqual([])
  })

  test('a reload between a call being claimed and answered: the new module never opens it again; the first answer still comes back', async () => {
    const setup = await started('reload-claimed-companion', true)
    const oldEngine$ = await setup.hook('engine.create')(setup.world.$, {}, async () => setup.world.$)
    const first = viaAction(oldEngine$, TOOL_CALL, core())
    await settle()
    const live = await reloaded(setup, 'reload-claimed-new-companion')
    const liveEngine$ = await live.hook('engine.create')(setup.world.$, {}, async () => setup.world.$)

    const again = await viaAction(liveEngine$, TOOL_CALL, core())

    expect(again).toEqual({ ran: TOOL_CALL })
    expect(JSON.stringify(await first)).toContain('Opened notes.md in Plannotator')
    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
  })
})

// On 2.1.329+ behind the guard only the companion hears tool.run (modelCall's default chain). The live module must
// open every legitimate call wherever the process goes on under another session id with no session.start, and in
// a second process on the same session; only a module that knows a reload replaced it stands down.
describe('the live module opens after /resume, /clear, a second process and a broken store; once each', () => {
  const core = () => Object.assign(async (e: unknown) => ({ ran: e }), { event: 'tool.run' })
  const opened = (answer: unknown) => JSON.stringify(answer).includes('Opened notes.md in Plannotator')
  /** The same call reaching the companion again (a second hearer, a repeat): answered, never launched again. */
  const again = (setup: Awaited<ReturnType<typeof started>>, call: object) => atRun(setup)(setup.world.$, call, core())

  test.each([
    ['an in-process /resume to a session an earlier process started', 'sess-earlier'],
    ['/clear', 'sess-cleared'],
    ['a fork (a branched conversation, a new id)', 'sess-forked'],
  ])('%s: opens once', async (_name, nextSession) => {
    // What an earlier round's per-session mark left in the shared store must not matter.
    const store = new Map<string, unknown>([['plannotatorRun.live', { 'sess-earlier': { token: 'earlier-process-load', at: 1 } }]])
    const setup = await started(`live-${nextSession}`, true, { store })
    setup.world.sessionId = nextSession
    const call = { ...TOOL_CALL, tool_use_id: `toolu_${nextSession}` }

    const { answer, reached } = await modelCall(setup, call)
    expect(opened(answer)).toBe(true)
    expect(reached.core).toEqual([])
    expect(opened(await again(setup, call))).toBe(true)
    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
  })

  test('a second process on the same session id (claude --resume in another terminal): each opens the calls it hears, once', async () => {
    const store = new Map<string, unknown>()
    const first = await started('live-two-first', true, { store })
    const second = await started('live-two-second', true, { store })
    const call = (id: string) => ({ ...TOOL_CALL, tool_use_id: id })

    expect(opened((await modelCall(first, call('toolu_first'))).answer)).toBe(true)
    expect(opened((await modelCall(second, call('toolu_second'))).answer)).toBe(true)
    // The first process again, after the second started on its session.
    expect(opened((await modelCall(first, call('toolu_first_again'))).answer)).toBe(true)
    expect(opened(await again(first, call('toolu_first_again')))).toBe(true)

    expect(first.world.launched).toHaveLength(2)
    expect(second.world.launched).toHaveLength(1)
  })

  test('the store failing and the mark unreadable: the live module still opens, once', async () => {
    const setup = await started('live-broken-store', true)
    setup.world.storeFails = true
    setup.world.markFails.read = true
    setup.world.sessionId = 'sess-resumed'

    expect(opened((await modelCall(setup, TOOL_CALL)).answer)).toBe(true)
    expect(opened(await again(setup, TOOL_CALL))).toBe(true)
    expect(setup.world.launched).toHaveLength(1)
  })

  test("a mark this load never wrote (a parent Claude Code's, inherited; its own write refused): the live module still opens, once", async () => {
    const hooks = await freshHooks('live-foreign-mark')
    const world = engine(true, { env: { PLANNOTATOR_RUN_LOAD: 'parent-process-load' } })
    world.markFails.write = true
    await hooks.hook('session.start')(world.$, TERMINAL_START, async () => ({ cwd: '/w' }))
    await settle()
    const setup = { ...hooks, world }

    expect(opened((await modelCall(setup, TOOL_CALL)).answer)).toBe(true)
    expect(opened(await again(setup, TOOL_CALL))).toBe(true)
    expect(world.launched).toHaveLength(1)
  })

  test('after a reload and then a /resume: the replaced module stands down, the live one opens, once', async () => {
    const old = await started('live-reload-old', true)
    const oldEngine$ = await old.hook('engine.create')(old.world.$, {}, async () => old.world.$)
    const live = { ...(await freshHooks('live-reload-new')), world: old.world }
    await live.hook('session.start')(old.world.$, TERMINAL_START, async () => ({ cwd: '/w' }))
    await settle()

    // The replaced module, same session: it knows it was replaced.
    expect(await companionHooks().hook('tool.run')!(oldEngine$, TOOL_CALL, core())).toEqual({ ran: TOOL_CALL })
    expect(old.world.launched).toEqual([])

    old.world.sessionId = 'sess-resumed'
    const call = { ...TOOL_CALL, tool_use_id: 'toolu_after_reload' }
    expect(opened((await modelCall(live, call)).answer)).toBe(true)
    expect(await companionHooks().hook('tool.run')!(oldEngine$, call, core())).toEqual({ ran: call })
    expect(old.world.launched).toHaveLength(1)
  })
})

describe('where no guard refuses: as before', () => {
  test.each([
    ['the plannotator tool', 'tool', TOOL_CALL],
    ['a taken-over Bash command', 'bash', BASH_CALL],
  ])('%s is answered at tool.call: no permission step, nothing beneath runs', async (_name, id, call) => {
    const setup = await started(`open-${id}`, false)
    const { answer, reached } = await modelCall(setup, call)

    expect(answer.deny).toBeUndefined()
    expect(JSON.stringify(answer.result)).toContain('Opened notes.md in Plannotator: http://localhost:4321')
    expect([reached.permission, reached.core.length, setup.world.launched.length]).toEqual([0, 0, 1])
  })

  test('another start error is still the answer, never passed on', async () => {
    const setup = await started('other-error', false)
    setup.world.$.process.run = async (argv: string[]) => {
      if (argv[3] === 'plannotator-launch') throw new Error('spawn plannotator ENOENT')
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    const { answer, reached } = await modelCall(setup, TOOL_CALL)

    expect(answer).toEqual({ deny: 'Plannotator could not start: spawn plannotator ENOENT' })
    expect(reached.permission).toBe(0)
  })
})

describe('registration', () => {
  test('the mod names no tool.run (2.1.287-2.1.325 load it) and hooks no glob (#4752); the companion hooks tool.run by name on the tools the mod serves there', async () => {
    const { events } = await freshHooks('registration')

    expect(events).not.toContain('tool.run')
    expect(events).toContain('engine.create')
    expect(events.filter((event) => event.includes('*') || event.startsWith('!'))).toEqual([])
    const source = await Bun.file(new URL('./register.ts', import.meta.url)).text()
    expect(source).not.toMatch(/\bon\(\s*['"`]tool\.run['"`]/)

    const companion = companionHooks()
    expect(companion.events).toEqual(['engine.create', 'tool.run'])
    // Matched like the engine matches: a name, or a pattern, in the `tool` list.
    const list = (companion.matchers.get('tool.run') as { tool: (string | RegExp)[] }).tool
    const hears = (name: string) => list.some((entry) => (typeof entry === 'string' ? entry === name : entry.test(name)))
    const names = ['Bash', MOD_TOOL, 'mcp__plannotator__plannotator', 'Read', 'Edit', INBOX_TOOL, 'mcp__plannotator__plannotator_inbox', 'mcp__github__create_issue']
    expect(names.filter(hears)).toEqual(['Bash', MOD_TOOL, 'mcp__plannotator__plannotator', INBOX_TOOL, 'mcp__plannotator__plannotator_inbox'])
    // A call tool.call passes on is one this hook hears, or nothing would serve it.
    expect(names.map(isServedAtRun)).toEqual(names.map(hears))
  })
})

// The companion's hook runs on every Bash call: nothing it meets may throw into the engine, and the call is passed
// on exactly once.
describe('the companion never throws into the engine', () => {
  const run = (engine$: unknown, call: unknown) => {
    const passed: unknown[] = []
    const next = async (e: unknown) => {
      passed.push(e)
      return { ran: e }
    }
    return { answer: companionHooks().hook('tool.run')!(engine$, call, next), passed }
  }

  test('no named action: the call is passed on and $.session.id is never called', async () => {
    let asked = 0
    const session = { id: async () => (asked += 1, SESSION) }
    for (const engine$ of [{ session }, { session, plannotatorRun: {} }, { session, plannotatorRun: { open: 'not a function' } }]) {
      const { answer, passed } = run(engine$, BASH_CALL)
      expect(await answer).toEqual({ ran: BASH_CALL })
      expect(passed).toEqual([BASH_CALL])
    }
    expect(asked).toBe(0)
  })

  test('$.session.id rejects: the call is passed on, nothing thrown, never asked to open', async () => {
    const asked: unknown[] = []
    const engine$ = { session: { id: async () => { throw new Error('no session') } }, plannotatorRun: { open: async (input: { e?: unknown }) => (asked.push(input.e), input.e ? { ok: true } : undefined) } }
    const { answer, passed } = run(engine$, TOOL_CALL)
    expect(await answer).toEqual({ ran: TOOL_CALL })
    expect(passed).toEqual([TOOL_CALL])
    expect(asked.filter(Boolean)).toEqual([])
  })

  test("the mod's action, asked with no call (the companion's first step), answers nothing and opens nothing", async () => {
    const setup = await started('empty-ask', true)
    const engine$ = await setup.hook('engine.create')(setup.world.$, {}, async () => setup.world.$)
    expect(await (engine$ as any).plannotatorRun.open({})).toBeUndefined()
    expect(JSON.stringify(await companionHooks().hook('tool.run')!(engine$, TOOL_CALL, async (e: unknown) => ({ ran: e })))).toContain('Opened notes.md in Plannotator')
    expect(setup.world.launched).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
  })

  test('the action throws, or reading $ throws: the call is passed on once', async () => {
    const throwsAtOnce = { session: { id: async () => SESSION }, plannotatorRun: { open: () => { throw new Error('boom') } } }
    const throwsOnRead = { session: { id: async () => SESSION }, get plannotatorRun(): unknown { throw new Error('revoked') } }
    for (const engine$ of [throwsAtOnce, throwsOnRead]) {
      const { answer, passed } = run(engine$, BASH_CALL)
      expect(await answer).toEqual({ ran: BASH_CALL })
      expect(passed).toEqual([BASH_CALL])
    }
  })
})

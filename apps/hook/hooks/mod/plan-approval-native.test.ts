import { describe, expect, test } from 'bun:test'
import type { register } from './register'

// Native plan approval (`PLANNOTATOR_PLAN_APPROVAL=native` /
// `{ "planApproval": "native" }`, #4237): once the person approved the plan in
// Plannotator, the approved ExitPlanMode's permission prompt goes on to
// Claude Code's own plan dialog, which keeps "Yes, clear context". It fails
// when the mod still answers that prompt with its allow (the dialog never
// shows), or when it passes the prompt on without the record the plugin's
// command hook needs to stay out of the way (a second review would open).

const DATA = '/data'
const PLAN = '# Ship it\n\n1. Do the thing.\n'

type Hook = ($: unknown, e: unknown, next: (e: unknown) => unknown) => unknown

function hooks(registerOn: typeof register) {
  const held = new Map<string, Hook>()
  registerOn((event: string, ...args: unknown[]) => {
    if (!held.has(event)) held.set(event, args.at(-1) as Hook)
  })
  return (event: string) => held.get(event)!
}

/** Each test gets its own module: session.start decides once per process. */
async function freshRegister(name: string): Promise<typeof register> {
  const path = `./register?${name}`
  return ((await import(path)) as { register: typeof register }).register
}

function engine(env: Record<string, string>, config?: Record<string, unknown>) {
  const files = new Map<string, string>([['/bin/sh', '']])
  if (config) files.set(`${DATA}/config.json`, JSON.stringify(config))
  let now = 1_000_000
  const timers: (() => void)[] = []
  const launchDirs: string[] = []
  const store = new Map<string, unknown>()
  const values: Record<string, string> = { HOME: '/home/me', PLANNOTATOR_DATA_DIR: DATA, PLANNOTATOR_INBOX_TOOL: '0', ...env }
  const $ = {
    env: { get: async (name: string) => values[name], set: async () => undefined },
    fs: {
      exists: async (path: string) => files.has(path) || path === DATA,
      read: async (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw new Error(`ENOENT: ${path}`)
        return text
      },
      write: async (path: string, text: string) => void files.set(path, text),
      mkdir: async () => undefined,
      remove: async () => undefined,
      stat: async () => null,
    },
    session: {
      id: async () => 'sess-native',
      cwd: async () => '/w',
      root: async () => '/w',
      messages: async () => [],
      version: async () => ({ version: '2.1.316', base: '2.1.316' }),
    },
    clock: {
      now: async () => now,
      sleep: async (ms: number) => void (now += ms),
      every: (_ms: number, fn: () => void) => {
        timers.push(fn)
        return { cancel: () => void timers.splice(timers.indexOf(fn), 1) }
      },
    },
    // The approval goes through the store between the review's decision and Claude's next ExitPlanMode.
    store: { get: async (key: string) => store.get(key), set: async (key: string, value: unknown) => void store.set(key, value) },
    process: {
      run: async (argv: string[]) => {
        // The detached CLI comes up at once (`plannotator-launch <dir> ...` writes its ready file).
        const at = argv.indexOf('plannotator-launch')
        if (at >= 0) {
          launchDirs.push(argv[at + 1]!)
          files.set(`${argv[at + 1]}/ready`, `${JSON.stringify({ url: 'http://localhost:4321', isRemote: false, port: 4321 })}\n`)
        }
        // `rm -f` of the approval record once the call settles.
        const rm = argv.indexOf('plannotator-rm')
        if (rm >= 0) files.delete(argv[rm + 1]!)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
      spawn: async () => ({ pid: 1 }),
    },
    http: { fetch: async () => ({ status: 404, ok: false, text: '' }) },
    tool: { register: async (spec: { name: string }) => ({ tool: `mcp__plugin_plannotator__${spec.name}` }) },
    command: { list: async () => [], register: async () => undefined },
    ui: { log: () => undefined, status: () => undefined, toast: () => undefined },
    prompt: { submit: async () => undefined, suggest: async () => undefined },
    turn: { abort: async () => undefined },
  }
  /** Run the mod's timers until `done` holds (each tick moves the clock a second). */
  async function tickUntil(done: () => boolean): Promise<void> {
    for (let i = 0; i < 50 && !done(); i += 1) {
      now += 1_000
      for (const fn of [...timers]) fn()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  return { $, files, launchDirs, tickUntil }
}

const records = (files: Map<string, string>) => [...files.keys()].filter((path) => path.includes('/plan-approvals/'))

/**
 * A plan reviewed and approved in Plannotator, then Claude's second
 * ExitPlanMode with the approved text. Returns what the permission prompt
 * raised during that call got from the mod, and the approval records on disk
 * at that moment.
 */
async function approveThenCall(name: string, env: Record<string, string>, config?: Record<string, unknown>) {
  const on = hooks(await freshRegister(name))
  const world = engine(env, config)
  const { $, files, launchDirs, tickUntil } = world
  await on('session.start')($, { isInteractive: true }, async () => ({ cwd: '/w' }))

  const first = (await on('tool.call')($, { tool: 'ExitPlanMode', tool_use_id: 'toolu_1', plan: PLAN }, () => ({ ran: true }))) as { deny?: string }
  expect(first.deny).toContain('NOT approved')
  expect(launchDirs).toHaveLength(1)
  files.set(
    `${launchDirs[0]}/result.json`,
    JSON.stringify({ v: 1, surface: 'plan', decision: 'approved', message: 'Plan approved.', noop: false, approvedPlan: PLAN, permissionMode: 'acceptEdits' }),
  )
  await tickUntil(() => !files.has(`${launchDirs[0]}/ready`) || [...files.keys()].some((path) => path.endsWith('/settled/delivered')))

  const passed = { passed: true }
  let prompt: unknown
  let recordsDuringPrompt: string[] = []
  const call = await on('tool.call')($, { tool: 'ExitPlanMode', tool_use_id: 'toolu_2', plan: PLAN }, async () => {
    recordsDuringPrompt = records(files)
    // Claude Code raises the permission prompt while the call runs.
    prompt = await on('classic.PermissionRequest')($, { tool_name: 'ExitPlanMode', tool_use_id: 'toolu_2', tool_input: { plan: PLAN } }, () => passed)
    return { ran: true }
  })
  return { call, prompt, passed, recordsDuringPrompt, recordsAfter: records(files) }
}

describe('native plan approval', () => {
  test("PLANNOTATOR_PLAN_APPROVAL=native: the approved call's permission prompt goes on to Claude Code's dialog, with the record for the command hook on disk", async () => {
    const run = await approveThenCall('plan-approval-native-env', { PLANNOTATOR_PLAN_APPROVAL: 'native' })
    expect(run.call).toEqual({ ran: true })
    expect(run.prompt).toBe(run.passed)
    expect(run.recordsDuringPrompt).toEqual([`${DATA}/claude-code-mod/sess-native/plan-approvals/toolu_2.json`])
    // Gone once the call settles, as without the setting.
    expect(run.recordsAfter).toEqual([])
  })

  test('config.json planApproval native does the same; unset, the mod answers the prompt with its allow', async () => {
    const native = await approveThenCall('plan-approval-native-config', {}, { planApproval: 'native' })
    expect(native.prompt).toBe(native.passed)

    const unset = await approveThenCall('plan-approval-native-unset', {})
    expect(unset.prompt).toEqual({
      decision: {
        behavior: 'allow',
        updatedInput: { plan: PLAN },
        updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      },
    })
  })

  test('the env var wins over config.json', async () => {
    const run = await approveThenCall('plan-approval-native-env-wins', { PLANNOTATOR_PLAN_APPROVAL: 'plannotator' }, { planApproval: 'native' })
    expect((run.prompt as { decision?: { behavior?: string } }).decision?.behavior).toBe('allow')
  })
})

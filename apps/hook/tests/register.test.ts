// Run with `claude plugin test apps/hook` (Claude Code's mod harness: the
// engine's own `$`, this plugin loaded as it ships). Not a bun test: bun skips
// this folder (bunfig.toml pathIgnorePatterns). The logic is covered by the
// bun tests beside the sources in hooks/mod/.
import { describe, expect, mock, test, tier } from 'claude-code/testing'
import { INBOX_OFF_AGENT_TEXT, INBOX_OFF_NOTICE, INBOX_OFF_POLL_FIELD, INBOX_OFF_TOOL_TEXT, INBOX_ON_AGENT_TEXT, inboxReminderText } from '../hooks/mod/inbox-contract'
import { CLAUDE_CODE_VERSION } from './engine-under-test'
// Staged here from apps/hook-run/hooks/register.ts by scripts/test-claude-code-mod.sh: the companion plugin.
import { register as companionRegister } from './plannotator-run-register'
import { inboxOffState } from '../hooks/mod/inbox-off-state'

tier('user')

const SESSION = { surface: 'terminal', isInteractive: true, cwd: '/work' } as const

/** What the engine names a plugin's registered tool (the mock answers with this). */
const TOOL_PREFIX = 'mcp__plugin_plannotator_tools__'
const TOOL = `${TOOL_PREFIX}plannotator`
/** The Inbox's gate (packages/shared/inbox/turned-on.ts): the person's own `plannotator inbox` writes it. */
const TURNED_ON = '/home/me/.plannotator/inbox/turned-on'

/** The world beneath the mod: a session, a file map, and a CLI that comes up at once. */
function world(
  on: any,
  options: {
    files?: Map<string, string>
    modEnv?: string
    env?: Record<string, string>
    cliStderr?: string
    /** Answers `$.http.fetch` (a value, or a promise of one: a slow Inbox). */
    fetch?: (e: any) => any
    sessionId?: () => string
    /** Tool names `$.tool.register` refuses, as a session without a tool registrar would. */
    refuseTools?: string[]
    /** Answers a process run itself (its result value), or undefined for the default. */
    run?: (argv: string[], files: Map<string, string>) => { exitCode: number; stdout: string; stderr: string } | undefined
    /** What the mod's `$.store` holds at the start. */
    store?: Record<string, unknown>
    /** Prompts the bottom drops (as a settings hook's block would), by their text. */
    dropPrompt?: (text: string) => boolean
    /** Holds the engine's own session start (the mod decides after it) until it settles. */
    sessionStarted?: Promise<void>
    /** Holds every `$.tool.register` until it settles; `onRegister` runs as each one arrives. */
    toolRegistered?: Promise<void>
    onRegister?: (name: string) => void
    /** The person never ran `plannotator inbox` here: no `inbox/turned-on` mark (by default there is one). */
    noMark?: boolean
    /** What `$.command.list()` answers (by default the person's own plannotator-review skill). */
    commands?: { name: string; description: string; source: string }[]
  } = {},
) {
  const files = options.files ?? new Map<string, string>()
  if (!options.noMark && !files.has(TURNED_ON)) files.set(TURNED_ON, '{"on":true,"by":"command"}')
  const offState = inboxOffState()
  offState.off = false
  offState.owed = null
  offState.told.clear()
  const runs: string[][] = []
  const submits: string[] = []
  const logs: string[] = []
  on('session.start', async ($: any, e: any) => {
    await options.sessionStarted
    return { cwd: e.cwd }
  })
  on('session.id', () => ({ value: options.sessionId?.() ?? 'session-1' }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.end', ($: any, e: any) => ({ sessionId: e.sessionId }))
  on('command.list', () => ({ value: options.commands ?? [{ name: 'plannotator-review', description: 'skill', source: 'user' }] }))
  const registered: string[] = []
  on('command.register', ($: any, e: any) => {
    registered.push(e.name)
    return { value: { command: e.name } }
  })
  const tools: { name: string; inputSchema: any }[] = []
  on('tool.register', async ($: any, e: any) => {
    options.onRegister?.(e.name)
    await options.toolRegistered
    if (options.refuseTools?.includes(e.name)) return { deny: `no tool registrar for ${e.name}` }
    tools.push({ name: e.name, inputSchema: e.inputSchema })
    return { value: { tool: `${TOOL_PREFIX}${e.name}` } }
  })
  // The mod is on by default: no knob set unless a test opts out.
  mock.env(on, { HOME: '/home/me', ...(options.modEnv === undefined ? {} : { PLANNOTATOR_CLAUDE_MOD: options.modEnv }), ...options.env })
  const env = new Map<string, string | undefined>()
  on('env.set', ($: any, e: any) => {
    env.set(e.name, e.value)
    return { value: undefined }
  })
  // The mod's $.store, in memory and readable by the test.
  const store = new Map<string, unknown>(Object.entries(options.store ?? {}))
  on('store.get', ($: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', ($: any, e: any) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', ($: any, e: any) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  const clock = mock.clock(on)
  // On Windows the engine hands `/home/me/x` to these hooks as `C:\home\me\x`.
  const posix = (path: string) => path.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')
  on('fs.exists', ($: any, e: any) => ({ value: files.has(posix(e.path)) || posix(e.path) === '/bin/sh' }))
  on('fs.read', ($: any, e: any) => (files.has(posix(e.path)) ? { value: files.get(posix(e.path)) } : { deny: `ENOENT: ${e.path}` }))
  on('fs.write', ($: any, e: any) => {
    files.set(posix(e.path), e.text)
    return { value: undefined }
  })
  on('process.run', ($: any, e: any) => {
    const argv: string[] = [...e.argv]
    runs.push(argv)
    const answered = options.run?.(argv, files)
    if (answered) return { value: answered }
    if (argv[3] === 'plannotator-launch' && options.cliStderr !== undefined) {
      // A CLI that refuses the subcommand and exits at once.
      files.set(`${argv[4]}/stderr`, options.cliStderr)
      files.set(`${argv[4]}/exit`, '1\n')
    } else if (argv[3] === 'plannotator-launch') {
      files.set(`${argv[4]}/ready`, `${JSON.stringify({ url: 'http://localhost:4321', isRemote: false, port: 4321 })}\n`)
    }
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  /** The context each prompt arrived with at the bottom, in order (null: none). */
  const contexts: (readonly string[] | null)[] = []
  on('prompt.submit', ($: any, e: any) => {
    submits.push(e.text)
    contexts.push(Array.isArray(e.context) ? e.context : null)
    if (options.dropPrompt?.(e.text)) return { drop: 'blocked beneath' }
    return { text: e.text, origin: e.origin, ...(Array.isArray(e.context) ? { context: e.context } : {}) }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', ($: any, e: any) => {
    logs.push(e.text)
    return { value: undefined }
  })
  // The bridge: no server answers (an older binary), so the loop stops.
  on('http.fetch', async ($: any, e: any) => ({ value: (await options.fetch?.(e)) ?? { status: 404, ok: false, headers: {}, text: '' } }))
  return { files, runs, submits, contexts, logs, clock, env, registered, tools, store }
}

// --- The Plannotator Inbox on port 5150, for the register tests and the guard tests ---

const INBOX_TOOL = `${TOOL_PREFIX}plannotator_inbox`
const REGISTRY = JSON.stringify({ v: 1, pid: 777, port: 5150, url: 'http://localhost:5150/', version: '0.29.0', token: 't'.repeat(64), serverSession: 'srv-1', startedAt: '2026-10-07T00:00:00.000Z' })
const tool = (name: string, properties: Record<string, unknown>) => ({ name, description: `${name}: what it does. More detail.`, inputSchema: { type: 'object', properties } })
const TOOLS = [
  tool('send_message', { body: { type: 'string', description: 'The message.' }, project_path: { type: 'string' }, agent_session: { type: 'string' }, agent_host: { type: 'string' }, agent_name: { type: 'string' }, reply_to: { type: 'string' } }),
  tool('read_thread', { thread_id: { type: 'string' }, project_path: { type: 'string' }, agent_session: { type: 'string' } }),
  tool('resolve_message', { message_id: { type: 'string' } }),
]
const GUIDE_TOOL = tool('submit_guide', { patch: { type: 'string' }, project_path: { type: 'string' } })

/** An Inbox on port 5150 answering /mcp with `tools`, health, and the bridge from `bridge`. */
function inbox(tools: unknown[], calls: { url: string; body: any }[], bridge: (path: string, body: any) => unknown = () => ({ commands: [] })) {
  return (e: any) => {
    const body = e.init?.body ? JSON.parse(e.init.body) : undefined
    calls.push({ url: e.url, body })
    const answer = (value: unknown) => ({ status: 200, ok: true, headers: {}, text: JSON.stringify(value) })
    if (e.url === 'http://127.0.0.1:5150/mcp' && body?.method === 'tools/list') return { status: 200, ok: true, headers: {}, text: `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools } })}\n\n` }
    if (e.url === 'http://127.0.0.1:5150/mcp' && body?.method === 'tools/call') {
      return answer({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Sent to the Plannotator Inbox, thread msg_1: http://localhost:5150/#thread=msg_1\nThe person\'s reply arrives in this session.' }], structuredContent: { thread_id: 'msg_1' } } })
    }
    if (e.url === 'http://127.0.0.1:5150/api/inbox/health') return answer({ ok: true, app: 'plannotator-inbox', serverSession: 'srv-1', peek: true })
    if (e.url.startsWith('http://127.0.0.1:5150/api/inbox/bridge/')) return answer(bridge(e.url.slice('http://127.0.0.1:5150'.length), body))
    return { status: 404, ok: false, headers: {}, text: '' }
  }
}

/** The turn Claude Code starts for the prompt the mod just submitted: the kit answers `$.prompt.submit` and starts none, and a reply is delivered by its turn (#5897). */
const startSubmittedTurn = ($: any, w: { submits: string[] }) => $.turn.start({ turnId: 'wake-turn', text: `The plannotator plugin sent a message: ${w.submits.at(-1)}` })

const withRegistry = () => new Map<string, string>([['/home/me/.plannotator', ''], ['/home/me/.plannotator/inbox/inbox.json', REGISTRY]])

describe('register', () => {
  test('ExitPlanMode is answered with deny at once and the review starts detached', async ($: any, on: any) => {
    const w = world(on)
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n\n1. Ship.\n' })

    expect(answer.deny).toContain('NOT approved')
    // The session tag every process the session starts inherits.
    expect(w.env.get('PLANNOTATOR_SESSION_TAG')).toBe('claude-code:session-1')
    const launch = w.runs.find((argv) => argv[3] === 'plannotator-launch')
    expect(launch?.slice(5)).toEqual(['plannotator', 'claude-mod-plan'])
  })

  // #2007: an organization's guard plugin (cc-plugin-sec-default) can send
  // classic.PermissionRequest past the mod, so the plugin's own command hook
  // gets the approved call. While the call runs, the approval is on disk for
  // it; once the call settles it is gone.
  test('approved: the approved call is recorded for the classic hook while it runs, then removed', async ($: any, on: any) => {
    const w = world(on, {
      run: (argv, files) => {
        if (argv[3] !== 'plannotator-rm') return undefined
        files.delete(argv[4]!)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })
    const plan = '# Plan\n\n1. Ship.\n'
    let during: any[] = []
    on('tool.call', ($: any, e: any) => {
      during = [...w.files.keys()].filter((path) => path.includes('/plan-approvals/')).map((path) => ({ path, ...JSON.parse(w.files.get(path)!) }))
      return { result: 'ExitPlanMode ran' }
    })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'ExitPlanMode', plan })
    const dir = w.runs.find((argv) => argv[3] === 'plannotator-launch')?.[4]
    w.files.set(
      `${dir}/result.json`,
      JSON.stringify({ v: 1, surface: 'plan', decision: 'approved', message: 'Plan approved.', noop: false, approvedPlan: plan, permissionMode: 'acceptEdits' }),
    )
    await w.clock.advance(1_000)

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan })

    expect(answer.result).toBe('ExitPlanMode ran')
    expect(during).toHaveLength(1)
    expect(during[0].path.startsWith('/home/me/.plannotator/claude-code-mod/session-1/plan-approvals/')).toBe(true)
    expect(during[0]).toMatchObject({ v: 1, plan, permissionMode: 'acceptEdits' })
    expect([...w.files.keys()].filter((path) => path.includes('/plan-approvals/'))).toEqual([])
  })

  // #2159: the mod's classic.PermissionRequest hook is matched on
  // ExitPlanMode, so the approved call still gets its allow from the mod...
  test('approved: the permission prompt of the approved ExitPlanMode is answered by the mod', async ($: any, on: any) => {
    const w = world(on)
    const plan = '# Plan\n\n1. Ship.\n'
    let bottomRan = false
    on('classic.PermissionRequest', () => {
      bottomRan = true
      return {}
    })
    let permission: any
    // The permission prompt Claude Code raises once the call reaches it,
    // raised through the test's engine (the outer `$`).
    on('tool.call', async (_: any, e: any) => {
      permission = await $.classic.PermissionRequest({ tool_name: 'ExitPlanMode', tool_use_id: e.tool_use_id, tool_input: { plan } })
      return { result: 'ExitPlanMode ran' }
    })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'ExitPlanMode', plan })
    const dir = w.runs.find((argv) => argv[3] === 'plannotator-launch')?.[4]
    w.files.set(
      `${dir}/result.json`,
      JSON.stringify({ v: 1, surface: 'plan', decision: 'approved', message: 'Plan approved.', noop: false, approvedPlan: plan, permissionMode: 'acceptEdits' }),
    )
    await w.clock.advance(1_000)

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan })

    expect(answer.result).toBe('ExitPlanMode ran')
    expect(bottomRan).toBe(false)
    expect(permission?.decision?.behavior).toBe('allow')
    expect(permission?.decision?.updatedInput?.plan).toBe(plan)
    expect(permission?.decision?.updatedPermissions).toEqual([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }])
  })

  // "Decide in Claude Code instead": the mod steps aside for that one plan,
  // so the permission prompt reaches the hooks beneath (the plugin's classic
  // command hook, which stays silent for it) and Claude Code's own dialog asks.
  test("Decide in Claude Code instead: the next call's permission prompt is passed on", async ($: any, on: any) => {
    const w = world(on)
    const plan = '# Plan\n\n1. Ship.\n'
    let bottomRan = false
    on('classic.PermissionRequest', () => {
      bottomRan = true
      return {}
    })
    let permission: any
    on('tool.call', async (_: any, e: any) => {
      permission = await $.classic.PermissionRequest({ tool_name: 'ExitPlanMode', tool_use_id: e.tool_use_id, tool_input: { plan } })
      return { result: 'ExitPlanMode ran' }
    })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'ExitPlanMode', plan })
    const dir = w.runs.find((argv) => argv[3] === 'plannotator-launch')?.[4]
    // A terminal session the Inbox did not launch: the review may offer the row.
    expect(JSON.parse(w.files.get(`${dir}/stdin`) ?? '{}').hostDialog).toBe(true)
    w.files.set(
      `${dir}/result.json`,
      JSON.stringify({ v: 1, surface: 'plan', decision: 'dismissed', message: 'Decide in its dialog.', noop: false, approvedPlan: plan, hostDialog: true }),
    )
    await w.clock.advance(1_000)

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan })

    expect(answer.result).toBe('ExitPlanMode ran')
    expect(bottomRan).toBe(true)
    expect(permission?.decision).toBeUndefined()
  })

  test("a session the Inbox launched (claude --bg) never offers Decide in Claude Code instead", async ($: any, on: any) => {
    const w = world(on, { env: { PLANNOTATOR_LAUNCH: 'launch-1' } })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n\n1. Ship.\n' })
    const dir = w.runs.find((argv) => argv[3] === 'plannotator-launch')?.[4]
    expect(JSON.parse(w.files.get(`${dir}/stdin`) ?? '{}').hostDialog).toBeUndefined()
  })

  // ...while another tool's permission prompt is left to the hooks beneath.
  test("another tool's permission prompt goes past the mod untouched", async ($: any, on: any) => {
    world(on)
    const seen: any[] = []
    on('classic.PermissionRequest', ($: any, e: any) => {
      seen.push(e)
      return { decision: { behavior: 'deny', message: 'beneath' } }
    })
    await $.session.start(SESSION)

    const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'ls' } })

    expect(answer.decision).toEqual({ behavior: 'deny', message: 'beneath' })
    expect(seen).toHaveLength(1)
    expect(seen[0].tool_name).toBe('Bash')
    expect(seen[0].tool_input).toEqual({ command: 'ls' })
  })

  // CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS (skip-rm-prompts.ts),
  // with the engine's own `$`: the call's verdict reaches the mod's tool.check
  // hook, and its removal prompt in bypass mode is answered with allow, unless
  // the person's settings hold an ask rule for rm.
  for (const [name, settings, answered] of [
    ['answered with allow', {}, true],
    ["left to the person's ask rule", { permissions: { ask: ['Bash(rm *)'] } }, false],
  ] as const) {
    test(`the variable set, in bypass mode: a removal prompt is ${name}`, async ($: any, on: any) => {
      world(on, { env: { CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS: '1' } })
      on('settings.read', () => ({ value: settings }))
      const command = 'rm -rf t/logs/*/*'
      on('tool.check', () => ({ decision: 'ask', reason: "Dangerous rm operation detected: '/work/t/logs/*/*'" }))
      on('classic.PermissionRequest', () => ({ decision: { behavior: 'deny', message: 'beneath' } }))
      await $.session.start(SESSION)

      const verdict = await $.tool.check({ tool: 'Bash', input: { command }, tool_use_id: 'toolu_rm' })
      const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command }, permission_mode: 'bypassPermissions' })

      expect(verdict.decision).toBe('ask')
      expect(answer.decision).toEqual(answered ? { behavior: 'allow' } : { behavior: 'deny', message: 'beneath' })
    })
  }

  test('the decision arrives later as a plugin turn', async ($: any, on: any) => {
    const w = world(on)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n\n1. Ship.\n' })
    const dir = w.runs.find((argv) => argv[3] === 'plannotator-launch')?.[4]
    w.files.set(
      `${dir}/result.json`,
      JSON.stringify({ v: 1, surface: 'plan', decision: 'denied', message: 'YOUR PLAN WAS NOT APPROVED.\n\nadd tests', noop: false }),
    )

    await w.clock.advance(1_000)

    expect(w.submits).toHaveLength(1)
    expect(w.submits[0]).toContain('add tests')
  })

  test("the user's /plannotator-review skill is answered by the mod and returns at once", async ($: any, on: any) => {
    const w = world(on)
    await $.session.start(SESSION)

    const { text } = await $.command.run({ command: 'plannotator-review', args: '', origin: { kind: 'composer' } })

    expect(text).toContain('http://localhost:4321')
    expect(w.runs.some((argv) => argv.includes('review'))).toBe(true)
  })

  // command.run is matched by name (#1740): every Plannotator command must
  // still reach the mod, the skill-held one (the world's command.list gives
  // the user a plannotator-review skill) and the two the mod registers alike;
  // a name the matcher missed would run the user's blocking skill instead.
  test('all three commands are answered by the mod, skill-held and registered; another plugin\'s command is not touched', async ($: any, on: any) => {
    const w = world(on, { run: (argv) => (argv[1] === 'inbox' ? { exitCode: 0, stdout: 'http://localhost:5555/\n', stderr: '' } : undefined) })
    on('session.messages', () => ({ value: [{ role: 'assistant', text: 'Here is the plan I wrote.' }] }))
    const reachedBeneath: string[] = []
    on('command.run', ($: any, e: any) => {
      reachedBeneath.push(e.command)
      return { text: `${e.command} ran beneath` }
    })
    await $.session.start(SESSION)

    expect(w.registered.sort()).toEqual(['plannotator-annotate', 'plannotator-inbox', 'plannotator-last'])
    for (const [command, args, subcommand] of [
      ['plannotator-review', '', 'review'],
      ['plannotator-annotate', 'notes.md', 'annotate'],
      ['plannotator-last', '', 'annotate-last'],
    ]) {
      const { text } = await $.command.run({ command, args, origin: { kind: 'composer' } })
      expect(text).toContain('http://localhost:4321')
      expect(w.runs.some((argv) => argv[3] === 'plannotator-launch' && argv[6] === subcommand)).toBe(true)
    }
    // /plannotator-inbox opens the Inbox (plannotator inbox --open) and answers with its address.
    const inboxAnswer = await $.command.run({ command: 'plannotator-inbox', args: '', origin: { kind: 'composer' } })
    expect(w.runs.some((argv) => argv.join(' ') === 'plannotator inbox --open')).toBe(true)
    expect(inboxAnswer.text).toContain('http://localhost:5555/')
    // Opened: the model gets the Inbox briefing as the answer's hidden context (no turn).
    expect(inboxAnswer.context?.[0]).toContain('plannotator inbox --help')
    const other = await $.command.run({ command: 'frontend-status', args: '', origin: { kind: 'composer' } })

    expect(other.text).toBe('frontend-status ran beneath')
    expect(reachedBeneath).toEqual(['frontend-status'])
  })

  test('knob off (PLANNOTATOR_CLAUDE_MOD=0): inert. ExitPlanMode and the skills reach the classic flow; nothing is registered or set', async ($: any, on: any) => {
    const w = world(on, { modEnv: '0' })
    on('tool.call', () => ({ result: 'the classic flow ran' }))
    on('command.run', () => ({ text: 'the skill ran' }))
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n' })
    const { text } = await $.command.run({ command: 'plannotator-review', args: '', origin: { kind: 'composer' } })

    expect(answer.result).toBe('the classic flow ran')
    expect(text).toBe('the skill ran')
    expect(w.runs).toEqual([])
    expect(w.registered).toEqual([])
    expect(w.tools).toEqual([])
    expect(w.env.size).toBe(0)
  })

  test('the plannotator tool is registered and a call opens the session detached and returns at once', async ($: any, on: any) => {
    const w = world(on)
    await $.session.start(SESSION)

    // plannotator_inbox first: registered before the instance, from the bundled list until an Inbox ran.
    expect(w.tools.map((tool) => tool.name)).toEqual(['plannotator_inbox', 'plannotator'])
    expect(w.tools.find((tool) => tool.name === 'plannotator')?.inputSchema.required).toEqual(['action'])
    // The mod registers the tailscale variant of the contract (#2166).
    expect(w.tools.find((tool) => tool.name === 'plannotator')?.inputSchema.properties.tailscale?.type).toBe('boolean')

    const answer = await $.tool.call({ tool: TOOL, action: 'annotate', target: 'notes.md', gate: true })

    expect(answer.result).toContain('http://localhost:4321')
    expect(answer.result).toContain('End your turn')
    const launch = w.runs.find((argv) => argv[3] === 'plannotator-launch')
    expect(launch?.slice(5)).toEqual(['plannotator', 'annotate', 'notes.md', '--gate'])
  })

  test('a bad tool call is an error result and launches nothing', async ($: any, on: any) => {
    const w = world(on)
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: TOOL, action: 'annotate' })

    expect(answer.deny).toContain('needs a target')
    expect(w.runs.some((argv) => argv[3] === 'plannotator-launch')).toBe(false)
  })

  test('a subagent cannot annotate the main session\'s last message through the tool', async ($: any, on: any) => {
    const w = world(on)
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: TOOL, agentId: 'sub-1', action: 'last' })

    expect(answer.deny).toContain('subagent')
    expect(w.runs.some((argv) => argv[3] === 'plannotator-launch')).toBe(false)
  })

  test('the tool-opened review delivers its feedback later as a plugin turn', async ($: any, on: any) => {
    const w = world(on)
    await $.session.start(SESSION)
    await $.tool.call({ tool: TOOL, action: 'annotate', target: 'notes.md' })
    const dir = w.runs.find((argv) => argv[3] === 'plannotator-launch')?.[4]
    w.files.set(`${dir}/result.json`, JSON.stringify({ v: 1, surface: 'annotate', decision: 'annotated', message: 'fix line 3', noop: false, annotationCount: 1 }))

    await w.clock.advance(1_000)

    expect(w.submits).toHaveLength(1)
    expect(w.submits[0]).toContain('fix line 3')
  })

  test('knob off through config.json in the data dir', async ($: any, on: any) => {
    const files = new Map<string, string>([['/home/me/.plannotator', ''], ['/home/me/.plannotator/config.json', '{"claudeCodeMod": false}']])
    const w = world(on, { files })
    on('tool.call', () => ({ result: 'the classic flow ran' }))
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n\n1. Ship.\n' })

    expect(answer.result).toBe('the classic flow ran')
    expect(w.runs).toEqual([])
    expect(w.tools).toEqual([])
  })

  // The agent tool switch turns off ONLY the tool: a user who wants it out of
  // Claude's tool list keeps the slash commands, non-blocking plan review and
  // the Bash take-over (which adds nothing to Claude's context).
  test('agentTool off in config.json: no plannotator tool; plan review, commands and the Bash take-over still run', async ($: any, on: any) => {
    const files = new Map<string, string>([['/home/me/.plannotator', ''], ['/home/me/.plannotator/config.json', '{"agentTool": false}']])
    const w = world(on, { files })
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.tool)
      return { result: 'the classic flow ran' }
    })
    await $.session.start(SESSION)

    // The Inbox tool is its own switch (inboxTool), on by default.
    expect(w.tools.map((tool) => tool.name)).toEqual(['plannotator_inbox'])
    const plan = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n\n1. Ship.\n' })
    expect(plan.deny).toContain('NOT approved')
    const command = await $.command.run({ command: 'plannotator-review', args: '', origin: { kind: 'composer' } })
    expect(command.text).toContain('http://localhost:4321')
    const bash = await $.tool.call({ tool: 'Bash', command: 'plannotator annotate /work/a.md' })
    expect(bash.result.stdout).toContain('http://localhost:4321')
    expect(ran).toEqual([])
  })

  // Version skew: the plugin updates from main, the binary on its own. A CLI
  // with no claude-mod-plan (0.27.25 prints this) must leave plan review to the
  // classic flow, every time, instead of failing the call.
  test('a CLI without claude-mod-plan: ExitPlanMode reaches the classic flow, with one line saying why', async ($: any, on: any) => {
    const w = world(on, { cliStderr: "Unknown command: claude-mod-plan\n\nRun 'plannotator --help' for the list of commands.\n" })
    on('tool.call', () => ({ result: 'the classic flow ran' }))
    await $.session.start(SESSION)

    const first = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n\n1. Ship.\n' })
    const second = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n\n1. Ship.\n2. Test.\n' })

    expect(first.result).toBe('the classic flow ran')
    expect(second.result).toBe('the classic flow ran')
    expect(w.runs.filter((argv) => argv[3] === 'plannotator-launch')).toHaveLength(1)
    expect(w.logs.filter((line) => line.includes('classic review'))).toHaveLength(1)
  })

  test('a -p session keeps the classic flow: ExitPlanMode is not touched; it gets the Inbox tool alone', async ($: any, on: any) => {
    const w = world(on)
    on('tool.call', () => ({ result: 'the classic flow ran' }))
    await $.session.start({ ...SESSION, surface: null, isInteractive: false })

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n' })

    expect(answer.result).toBe('the classic flow ran')
    // No plannotator tool: a one-shot run may end before a decision comes back; the CLI waits for it inside the run.
    expect(w.tools.map((t) => t.name)).toEqual(['plannotator_inbox'])
  })

  // T3 Code hosts Claude Code through the Agent SDK too: CLAUDE_CODE_ENTRYPOINT=t3-code, and T3CODE_THREAD_ID for a
  // thread's Claude. The mod runs there as the thread; T3 owns Plan mode.
  test('a T3 Code thread runs the mod as the thread: both tools, the session tagged t3:<thread>, ExitPlanMode left to T3', async ($: any, on: any) => {
    const w = world(on, { env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', T3CODE_THREAD_ID: 'a1b2c3d4-0000-4000-8000-000000000001' } })
    on('tool.call', () => ({ result: 'the classic flow ran' }))
    await $.session.start({ ...SESSION, surface: null, isInteractive: false })

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n' })

    expect(answer.result).toBe('the classic flow ran')
    expect(w.tools.map((t) => t.name)).toEqual(['plannotator_inbox', 'plannotator'])
    expect(w.env.get('PLANNOTATOR_SESSION_TAG')).toBe('t3:a1b2c3d4-0000-4000-8000-000000000001')
  })

  // The VS Code extension hosts Claude Code through the Agent SDK (not interactive, no surface at start) and
  // starts its chat panel's CLI with CLAUDE_CODE_ENTRYPOINT=claude-vscode (#3111): the mod runs there.
  test("the VS Code extension's chat panel runs the mod: ExitPlanMode is the mod's, and both tools are registered", async ($: any, on: any) => {
    const w = world(on, { env: { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' } })
    on('tool.call', () => ({ result: 'the classic flow ran' }))
    await $.session.start({ ...SESSION, surface: null, isInteractive: false })

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n' })

    // The mod opened the review and told Claude to wait for the decision, as in the terminal.
    expect(answer.deny).toContain('NOT approved')
    expect(w.tools.map((t) => t.name)).toEqual(['plannotator_inbox', 'plannotator'])
  })

  // Whether the panel shows Claude Code's plan prompt was never checked: an agent there must not wait on one.
  test("the VS Code chat panel's review never offers Decide in Claude Code instead", async ($: any, on: any) => {
    const w = world(on, { env: { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' } })
    await $.session.start({ ...SESSION, surface: null, isInteractive: false })
    await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n' })
    const dir = w.runs.find((argv) => argv[3] === 'plannotator-launch')?.[4]
    expect(typeof dir).toBe('string')
    expect(JSON.parse(w.files.get(`${dir}/stdin`) ?? '{}').hostDialog).toBeUndefined()
  })

  test('a claude -p started inside a VS Code panel session (it inherits claude-vscode) keeps the classic flow', async ($: any, on: any) => {
    const w = world(on, { env: { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1' } })
    on('tool.call', () => ({ result: 'the classic flow ran' }))
    await $.session.start({ ...SESSION, surface: null, isInteractive: false })

    const answer = await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n' })

    expect(answer.result).toBe('the classic flow ran')
    expect(w.tools.map((t) => t.name)).toEqual(['plannotator_inbox'])
  })

  test('Claude running the CLI through Bash gets the tool: answered at once, the command never runs', async ($: any, on: any) => {
    const w = world(on)
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.command)
      return { result: { stdout: 'the command ran', stderr: '', interrupted: false } }
    })
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: 'Bash', command: 'plannotator annotate /work/INDEX.html --gate --json' })

    expect(ran).toEqual([])
    expect(answer.result.stdout).toContain('http://localhost:4321')
    expect(answer.result.stdout).toContain('End your turn')
    const launch = w.runs.find((argv) => argv[3] === 'plannotator-launch')
    expect(launch?.slice(5)).toEqual(['plannotator', 'annotate', '/work/INDEX.html', '--gate'])
  })

  test('a list of files is one review: one launch, the paths in order, named as a bundle', async ($: any, on: any) => {
    const w = world(on)
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.command)
      return { result: { stdout: 'the command ran', stderr: '', interrupted: false } }
    })
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: TOOL, action: 'annotate', target: ['spec.md', 'ui/mock.html'] })
    expect(answer.result).toContain('2 files: spec.md, mock.html')
    const launches = w.runs.filter((argv) => argv[3] === 'plannotator-launch')
    expect(launches).toHaveLength(1)
    expect(launches[0]?.slice(5)).toEqual(['plannotator', 'annotate', 'spec.md', 'ui/mock.html'])

    // The same through Bash: several file paths are taken over as the list.
    const bash = await $.tool.call({ tool: 'Bash', command: 'plannotator annotate a.md b.md --json' })
    expect(ran).toEqual([])
    expect(bash.result.stdout).toContain('2 files: a.md, b.md')
  })

  test('Bash commands the tool cannot represent run as written', async ($: any, on: any) => {
    const w = world(on)
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.command)
      return { result: { stdout: 'the command ran', stderr: '', interrupted: false } }
    })
    await $.session.start(SESSION)
    const commands = [
      'plannotator annotate a.md --gate --json --require-approval',
      'plannotator annotate a.md --gate --json | jq .decision',
      'cd docs && plannotator annotate a.md',
      './plannotator review',
    ]

    for (const command of commands) await $.tool.call({ tool: 'Bash', command })
    // A subagent may work in its own cwd/worktree: its command runs for real.
    await $.tool.call({ tool: 'Bash', agentId: 'sub-1', command: 'plannotator review' })

    expect(ran).toEqual([...commands, 'plannotator review'])
    expect(w.runs.some((argv) => argv[3] === 'plannotator-launch')).toBe(false)
  })

  // list makes a GET through $.http.fetch with no body (the engine's real
  // fetch shape); close a POST. Both reach the review's server, nothing else.
  test('list and close go through $.http.fetch to the review\'s own server', async ($: any, on: any) => {
    const asked: { method: string; url: string; body: unknown }[] = []
    const w = world(on, {
      fetch: (e: any) => {
        asked.push({ method: e.init?.method, url: e.url, body: e.init?.body })
        if (e.url.endsWith('/api/host/status')) {
          return { status: 200, ok: true, headers: {}, text: JSON.stringify({ kind: 'annotate', documents: [], unsentAnnotations: 2, decided: false }) }
        }
        if (e.url.endsWith('/api/host/close')) return { status: 200, ok: true, headers: {}, text: JSON.stringify({ unsentAnnotations: 2 }) }
        return undefined
      },
    })
    await $.session.start(SESSION)
    const opened = await $.tool.call({ tool: TOOL, action: 'annotate', target: 'notes.md' })
    const id = /Session: (pn-[0-9a-f]{6})/.exec(opened.result)?.[1]
    expect(id).toBeDefined()

    const listed = await $.tool.call({ tool: TOOL, action: 'list' })
    expect(listed.result).toContain(`${id} · annotate`)
    expect(listed.result).toContain('unsent: 2')
    const status = asked.find((call) => call.url.endsWith('/api/host/status'))
    expect(status?.method).toBe('GET')
    // The engine's fetch is handed no body for a GET.
    expect(status?.body).toBeUndefined()

    const closed = await $.tool.call({ tool: TOOL, action: 'close', session: id })
    expect(closed.result).toContain('2 unsent comments')
    expect(asked.find((call) => call.url.endsWith('/api/host/close'))?.method).toBe('POST')
    expect(asked.every((call) => call.url.startsWith('http://127.0.0.1:4321/'))).toBe(true)
    expect(w.submits).toEqual([])
  })

  test('knob off (PLANNOTATOR_CLAUDE_MOD=0): a Bash plannotator command runs as written', async ($: any, on: any) => {
    const w = world(on, { modEnv: '0' })
    on('tool.call', () => ({ result: { stdout: 'the command ran', stderr: '', interrupted: false } }))
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: 'Bash', command: 'plannotator annotate a.md --gate --json' })

    expect(answer.result.stdout).toBe('the command ran')
    expect(w.runs).toEqual([])
  })

  // --- The Plannotator Inbox (plannotator_inbox and the reply wake, inbox.ts) ---


  test('no inbox/inbox.json yet: plannotator_inbox is registered from the bundled list, and nothing asks the Inbox or writes a file', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { fetch: inbox(TOOLS, calls) })
    await $.session.start(SESSION)
    await w.clock.advance(5_000)

    expect(w.tools.map((t) => t.name)).toEqual(['plannotator_inbox', 'plannotator'])
    const registered = w.tools.find((t) => t.name === 'plannotator_inbox')
    // Every action a real Inbox offers, in the contract's order (INBOX_TOOL_ACTIONS); `steps` is every agent's (2026-12-04).
    expect(registered?.inputSchema.properties.action.enum).toEqual(['send_message', 'read_thread', 'search', 'resolve_message', 'snooze_thread', 'rename_thread', 'add_rule', 'thread_pulls', 'submit_guide', 'get_guide_brief', 'steps'])
    expect(calls).toEqual([])
    expect([...w.files.keys()].filter((path) => path.includes('/inbox') && path !== TURNED_ON)).toEqual([])
    expect(w.runs.filter((argv) => argv.includes('inbox'))).toEqual([])
  })

  // The Inbox is off until the person runs it (inbox-turned-on.ts): no tool, no reminder, nothing asked or started.
  test('the person never ran plannotator inbox here: no plannotator_inbox, no reminder, nothing run', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { fetch: inbox(TOOLS, calls), noMark: true })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })

    expect(w.tools.map((t) => t.name)).toEqual(['plannotator'])
    expect(w.contexts).toEqual([null])
    expect(calls).toEqual([])
    expect(w.runs.filter((argv) => argv.includes('inbox'))).toEqual([])
    expect(w.files.has(TURNED_ON)).toBe(false)
  })

  // An Inbox that ran before the mark, or that an older plannotator started (it writes no mark): on, written once.
  test('an Inbox ran here with no mark (inbox.json from before, or an older plannotator): plannotator_inbox, and the mark written on', async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), noMark: true })
    await $.session.start(SESSION)

    expect(w.tools.map((t) => t.name)).toEqual(['plannotator_inbox', 'plannotator'])
    expect(JSON.parse(w.files.get(TURNED_ON)!)).toMatchObject({ on: true, by: 'update-existing' })
  })

  test('the first plannotator_inbox call with no Inbox yet starts one with plannotator inbox --background', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, {
      fetch: inbox(TOOLS, calls),
      // `plannotator inbox --background` writes the registry, as the real one does.
      run: (argv, files) => {
        if (argv[0] !== 'plannotator' || argv[1] !== 'inbox') return undefined
        files.set('/home/me/.plannotator/inbox/inbox.json', REGISTRY)
        return { exitCode: 0, stdout: 'http://localhost:5150/\n', stderr: '' }
      },
    })
    await $.session.start(SESSION)
    const answer = await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })
    expect(answer.result).toContain('Sent to the Plannotator Inbox')
    expect(w.runs.some((argv) => argv.join(' ') === 'plannotator inbox --background')).toBe(true)
    expect(calls.some((c) => c.body?.method === 'tools/call')).toBe(true)
  })

  // A --reply-on-resume launch starts its turn while session.start still registers the tools.
  test('a turn that starts while plannotator_inbox registers still gets the Inbox link', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    let release: () => void = () => undefined
    let registering: () => void = () => undefined
    const entered = new Promise<void>((resolve) => (registering = resolve))
    const w = world(on, {
      files: withRegistry(),
      fetch: inbox(TOOLS, calls),
      toolRegistered: new Promise<void>((resolve) => (release = resolve)),
      onRegister: (name) => name === 'plannotator_inbox' && registering(),
    })
    on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
    const started = $.session.start(SESSION)
    await entered
    await $.turn.start({ text: 'go on', turnId: 'turn-1' })
    release()
    await started

    const answer = await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })
    expect(answer.deny).toBeUndefined()
    expect(answer.result).toContain('Sent to the Plannotator Inbox')
    expect(w.tools.map((t) => t.name)).toContain('plannotator_inbox')
  })

  // --- The Inbox reminder: the first prompt's context (#2243) ---
  //
  // Claude Code 2.1.314's built-in cc-plugin-sec-default (Team/Enterprise
  // accounts, managed settings) sits in the prepend tier and sends events past
  // every user-tier hook; read from the 2.1.314 binary: classic.*,
  // prompt.context, session.compact (the three the mod could hook), and also
  // prompt.section, prompt.attachment, prompt.compose, skill.prompt,
  // attribution.text and settings.read. For every hook of ours the engine
  // passes by that way, Claude Code prints "plannotator: its <event> hook was
  // skipped. ..." once per session, even for a hook whose matcher does not
  // match the event. The stand-in reports each such link through the test's
  // ui.log, from the trace the engine reports from.
  const GUARD = {
    name: 'sec-default-standin',
    tier: 'prepend' as const,
    register(on: any) {
      on('classic.*', async ($: any, e: any, next: any) => {
        const result = await next.to(e, 'append')
        for (const link of next.trace) if (link.plugin === 'plannotator' && link.outcome === 'skipped') await $.ui.log(`skipped: ${next.event}`)
        return result
      })
      on('prompt.context', async ($: any, e: any, next: any) => {
        const result = await next.to(e, 'append')
        for (const link of next.trace) if (link.plugin === 'plannotator' && link.outcome === 'skipped') await $.ui.log(`skipped: ${next.event}`)
        return result
      })
      on('session.compact', async ($: any, e: any, next: any) => {
        const result = await next.to(e, 'append')
        for (const link of next.trace) if (link.plugin === 'plannotator' && link.outcome === 'skipped') await $.ui.log(`skipped: ${next.event}`)
        return result
      })
    },
  }
  const REMINDER = inboxReminderText(INBOX_TOOL)
  const firstTurn = { answer: 'done', durationMs: 5, isAborted: false, reason: 'answer' as const }
  const SUMMARY_ROWS = [{ role: 'user', text: 'Summary: the handler is refactored.', toolUses: [] }]
  const skippedOf = (logs: string[]) => logs.filter((line) => line.startsWith('skipped: '))

  // Under the guard the mod's Bash permission hook is passed by like every
  // classic.* hook: the removal prompt stays exactly as it is today.
  test('under the guard, a removal prompt in bypass mode with the variable set is left to the dialog', { plugins: [GUARD] }, async ($: any, on: any) => {
    world(on, { env: { CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS: '1' } })
    on('settings.read', () => ({ value: {} }))
    const command = 'rm -rf t/logs/*/*'
    on('tool.check', () => ({ decision: 'ask', reason: "Dangerous rm operation detected: '/work/t/logs/*/*'" }))
    on('classic.PermissionRequest', () => ({ decision: { behavior: 'deny', message: 'beneath' } }))
    await $.session.start(SESSION)

    await $.tool.check({ tool: 'Bash', input: { command }, tool_use_id: 'toolu_rm' })
    const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command }, permission_mode: 'bypassPermissions' })

    expect(answer.decision).toEqual({ behavior: 'deny', message: 'beneath' })
  })

  test('under the guard, the mod has no prompt.context or classic.SessionStart hook for Claude Code to report skipped', { plugins: [GUARD] }, async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    on('prompt.context', ($: any, e: any) => ({ blocks: e.blocks }))
    on('classic.SessionStart', () => ({}))
    await $.session.start(SESSION)

    await $.classic.SessionStart({ source: 'startup' })
    await $.prompt.context({ blocks: [] })
    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.classic.SessionStart({ source: 'resume' })
    await $.classic.SessionStart({ source: 'clear' })

    expect(skippedOf(w.logs)).toEqual([])
  })

  test('a standard machine: the first prompt carries the reminder once; no context block, nothing learned, and a compaction adds no second copy (its command hook prints the variable)', async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    on('prompt.context', ($: any, e: any) => ({ blocks: e.blocks }))
    on('session.compact', () => ({ messages: SUMMARY_ROWS }))
    on('turn.complete', ($: any, e: any) => ({ text: e.answer }))
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'Refactor the handler.' })
    const context = await $.prompt.context({ blocks: [{ name: 'currentDate', text: '2026-10-30' }] })
    await $.turn.complete({ turnId: 'turn-1', ...firstTurn })
    await $.prompt.submit({ text: 'And the tests.' })
    await $.session.compact({ trigger: 'auto', messages: SUMMARY_ROWS })
    // The engine computes the context again after a compaction.
    const afterCompaction = await $.prompt.context({ blocks: [] })
    await $.prompt.submit({ text: 'Go on.' })

    // The exact text, naming the tool as the engine registered it (tool search finds the deferred tool by it).
    expect(w.contexts).toEqual([[REMINDER], null, null])
    expect(REMINDER).toContain(`${INBOX_TOOL} send_message`)
    expect(context.blocks).toEqual([{ name: 'currentDate', text: '2026-10-30' }])
    expect(afterCompaction.blocks).toEqual([])
    // What the SessionStart compact command hook prints: the one copy after a compaction.
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
    expect(w.store.has('inboxReminderContextWorks')).toBe(false)
    // The record a resume reads: this session's first prompt had the reminder.
    expect(Object.keys(w.store.get('inboxReminderSessions') as object)).toEqual(['session-1'])
  })

  test('/plannotator-inbox off, then a compaction: the compact hook prints the off sentence, sends are refused, polls say off; on lifts it', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, calls) })
    on('session.compact', () => ({ messages: SUMMARY_ROWS }))
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })

    const off = await $.command.run({ command: 'plannotator-inbox', args: 'off', origin: { kind: 'composer' } })
    expect(off.text).toBe(INBOX_OFF_NOTICE)
    expect(off.context).toEqual([INBOX_OFF_AGENT_TEXT])
    await $.session.compact({ trigger: 'auto', messages: SUMMARY_ROWS })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(INBOX_OFF_AGENT_TEXT)
    await $.prompt.submit({ text: 'Go on.' })
    expect((await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })).deny).toBe(INBOX_OFF_TOOL_TEXT)
    await w.clock.advance(3_000)
    expect(calls.filter((c) => c.url.endsWith('/api/inbox/bridge/poll')).at(-1)?.body[INBOX_OFF_POLL_FIELD]).toBe(true)

    const back = await $.command.run({ command: 'plannotator-inbox', args: 'on', origin: { kind: 'composer' } })
    expect(back.context).toEqual([INBOX_ON_AGENT_TEXT])
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
    expect((await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })).result).toContain('Sent to the Plannotator Inbox')
  })

  test('off, then /clear, then on: the next prompt is briefed as a fresh conversation would be', async ($: any, on: any) => {
    let sessionId = 'session-1'
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), sessionId: () => sessionId })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.command.run({ command: 'plannotator-inbox', args: 'off', origin: { kind: 'composer' } })
    sessionId = 'session-2'
    await $.prompt.submit({ text: 'Something else.' })
    await $.prompt.submit({ text: 'And more.' })
    await $.command.run({ command: 'plannotator-inbox', args: 'on', origin: { kind: 'composer' } })
    await $.prompt.submit({ text: 'Back to it.' })
    await $.prompt.submit({ text: 'Go on.' })
    expect(w.contexts).toEqual([[REMINDER], [INBOX_OFF_AGENT_TEXT], null, [REMINDER], null])
  })

  test('off typed while a turn runs, then /clear: the new conversation gets the off sentence once', async ($: any, on: any) => {
    let sessionId = 'session-1'
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), sessionId: () => sessionId })
    on('turn.start', ($: any, e: any) => ({ turnId: e.turnId }))
    on('turn.complete', ($: any, e: any) => ({ text: e.answer }))
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.turn.start({ text: 'Refactor the handler.', turnId: 'turn-1' })
    await $.command.run({ command: 'plannotator-inbox', args: 'off', origin: { kind: 'composer' } })
    await $.turn.complete({ turnId: 'turn-1', ...firstTurn })
    sessionId = 'session-2'
    await $.prompt.submit({ text: 'Something else.' })
    await $.prompt.submit({ text: 'And more.' })
    expect(w.contexts.slice(1)).toEqual([[INBOX_OFF_AGENT_TEXT], null])
    await $.command.run({ command: 'plannotator-inbox', args: 'on', origin: { kind: 'composer' } })
  })

  test('the reminder switched off: the off sentence after /clear and an owed on sentence still go in', async ($: any, on: any) => {
    const files = withRegistry()
    files.set('/home/me/.plannotator/config.json', JSON.stringify({ inboxReminder: { 'claude-code': false } }))
    let sessionId = 'session-1'
    const w = world(on, { files, fetch: inbox(TOOLS, []), sessionId: () => sessionId })
    on('turn.start', ($: any, e: any) => ({ turnId: e.turnId }))
    on('turn.complete', ($: any, e: any) => ({ text: e.answer }))
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.command.run({ command: 'plannotator-inbox', args: 'off', origin: { kind: 'composer' } })
    sessionId = 'session-2'
    await $.prompt.submit({ text: 'Something else.' })
    await $.turn.start({ text: 'Go on.', turnId: 'turn-2' })
    await $.command.run({ command: 'plannotator-inbox', args: 'on', origin: { kind: 'composer' } })
    await $.turn.complete({ turnId: 'turn-2', ...firstTurn })
    await $.prompt.submit({ text: 'And the tests.' })
    expect(w.contexts).toEqual([null, [INBOX_OFF_AGENT_TEXT], [INBOX_ON_AGENT_TEXT]])
  })

  test('/plannotator-inbox off survives /clear in the same process; on clears it', async ($: any, on: any) => {
    let sessionId = 'session-1'
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, calls), sessionId: () => sessionId })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.command.run({ command: 'plannotator-inbox', args: 'off', origin: { kind: 'composer' } })

    sessionId = 'session-2'
    await $.prompt.submit({ text: 'Something else.' })
    expect(w.contexts.at(-1)).toEqual([INBOX_OFF_AGENT_TEXT])
    expect((await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })).deny).toBe(INBOX_OFF_TOOL_TEXT)
    await w.clock.advance(3_000)
    expect(calls.filter((c) => c.url.endsWith('/api/inbox/bridge/poll') && c.body.session === 'session-2').at(-1)?.body[INBOX_OFF_POLL_FIELD]).toBe(true)

    await $.command.run({ command: 'plannotator-inbox', args: 'on', origin: { kind: 'composer' } })
    expect((await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })).result).toContain('Sent to the Plannotator Inbox')
    await w.clock.advance(3_000)
    expect(calls.filter((c) => c.url.endsWith('/api/inbox/bridge/poll')).at(-1)?.body[INBOX_OFF_POLL_FIELD]).toBe(false)
  })

  test('/plannotator-inbox on typed while a turn runs: the next prompt carries the on sentence once', async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    on('turn.start', ($: any, e: any) => ({ turnId: e.turnId }))
    on('turn.complete', ($: any, e: any) => ({ text: e.answer }))
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.command.run({ command: 'plannotator-inbox', args: 'off', origin: { kind: 'composer' } })
    await $.turn.start({ text: 'Go on.', turnId: 'turn-2' })
    await $.command.run({ command: 'plannotator-inbox', args: 'on', origin: { kind: 'composer' } })
    await $.turn.complete({ turnId: 'turn-2', ...firstTurn })

    await $.prompt.submit({ text: 'And the tests.' })
    await $.prompt.submit({ text: 'Go on.' })
    expect(w.contexts.slice(-2)).toEqual([[INBOX_ON_AGENT_TEXT], null])
  })

  test('a guarded machine: the same, the reminder once per conversation, again after /clear, and the plain reminder for the compact hook', { plugins: [GUARD] }, async ($: any, on: any) => {
    let sessionId = 'session-1'
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), sessionId: () => sessionId })
    on('prompt.context', ($: any, e: any) => ({ blocks: e.blocks }))
    on('session.compact', () => ({ messages: SUMMARY_ROWS }))
    on('turn.complete', ($: any, e: any) => ({ text: e.answer }))
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.prompt.context({ blocks: [] })
    await $.turn.complete({ turnId: 'turn-1', ...firstTurn })
    await $.prompt.submit({ text: 'And the tests.' })
    await $.session.compact({ trigger: 'auto', messages: SUMMARY_ROWS })
    await $.prompt.submit({ text: 'Go on.' })
    // /clear: the same process goes on under a new session id, with no history.
    sessionId = 'session-2'
    await $.prompt.submit({ text: 'Something else.' })
    await $.prompt.submit({ text: 'And more.' })

    expect(w.contexts).toEqual([[REMINDER], null, null, [REMINDER], null])
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
    expect(w.store.has('inboxReminderContextWorks')).toBe(false)
  })

  test('a fresh conversation that opened with a slash command (a model turn of its own): the first typed prompt still carries the reminder', async ($: any, on: any) => {
    let rows: unknown[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    on('session.messages', () => ({ value: rows }))
    await $.session.start(SESSION)

    await $.prompt.submit({ text: '/simplify', command: { name: 'simplify', args: '' } })
    rows = [{ role: 'user', text: '/simplify' }, { role: 'assistant', text: 'Simplified.' }]
    await $.prompt.submit({ text: 'Thanks. Now the tests.' })

    expect(w.contexts).toEqual([null, [REMINDER]])
  })

  test("a fresh conversation whose first turn was this plugin's own prompt: the person's first prompt still carries the reminder", async ($: any, on: any) => {
    let rows: unknown[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    on('session.messages', () => ({ value: rows }))
    on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
    await $.session.start(SESSION)

    // A turn our own $.prompt.submit started: our prompt.submit hook never sees it, turn.start does.
    await $.turn.start({ text: 'The plannotator plugin sent a message: …', turnId: 'turn-1' })
    rows = [{ role: 'user', text: 'The plannotator plugin sent a message: …' }, { role: 'assistant', text: 'Read it.' }]
    await $.prompt.submit({ text: 'Go on.' })

    expect(w.contexts).toEqual([[REMINDER]])
  })

  test('no reminder with { "inboxReminder": false }', async ($: any, on: any) => {
    const files = withRegistry()
    files.set('/home/me/.plannotator/config.json', JSON.stringify({ inboxReminder: { 'claude-code': false } }))
    const w = world(on, { files, fetch: inbox(TOOLS, []) })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    expect(w.contexts).toEqual([null])
  })

  // #2194: config.json `prompts.inbox`. Without a usable one, the bytes are today's.
  test('prompts.inbox unset (other prompts set, a blank reminder, another agent\'s own): the context and the variable are today\'s, byte for byte', async ($: any, on: any) => {
    const files = withRegistry()
    files.set('/home/me/.plannotator/config.json', JSON.stringify({ prompts: { review: { denied: 'Check.' }, inbox: { reminder: '  ', runtimes: { pi: { reminder: 'Pi only.' } } } } }))
    const w = world(on, { files, fetch: inbox(TOOLS, []) })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    expect(w.contexts).toEqual([[REMINDER]])
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
  })

  test('prompts.inbox set: Claude Code\'s own text replaces the line, plannotator_inbox in it named as the engine registered it', async ($: any, on: any) => {
    const files = withRegistry()
    files.set('/home/me/.plannotator/config.json', JSON.stringify({ prompts: { inbox: { reminder: 'Shared.', runtimes: { 'claude-code': { reminder: 'Ask your upstream session first; plannotator_inbox only when it is gone.' } } } } }))
    const w = world(on, { files, fetch: inbox(TOOLS, []) })
    await $.session.start(SESSION)
    const own = `Ask your upstream session first; ${INBOX_TOOL} only when it is gone.`
    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.prompt.submit({ text: 'And the tests.' })
    expect(w.contexts).toEqual([[own], null])
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(own)
  })

  test('$.tool.register refused plannotator_inbox: no reminder naming a tool the session lacks', async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), refuseTools: ['plannotator_inbox'] })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    expect(w.tools.some((t) => t.name === 'plannotator_inbox')).toBe(false)
    expect(w.contexts).toEqual([null])
    expect(w.logs.some((line) => line.includes('plannotator_inbox tool is not available'))).toBe(true)
  })

  // Live on 2.1.310 the engine raised the first prompt.context BEFORE the
  // mod's session.start had registered plannotator_inbox (#2167 review). A
  // first prompt that early waits for session.start's decision.
  test('a first prompt while session.start is still registering the tool (a slow Inbox /mcp): it waits and carries the reminder', async ($: any, on: any) => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answer = inbox(TOOLS, [])
    const w = world(on, {
      files: withRegistry(),
      fetch: async (e: any) => {
        await held
        return answer(e)
      },
    })

    const starting = $.session.start(SESSION)
    const submitted = $.prompt.submit({ text: 'Refactor the handler.' })
    await w.clock.settle()
    expect(w.tools.some((t) => t.name === 'plannotator_inbox')).toBe(false)
    expect(w.contexts).toEqual([])
    release()
    await starting
    await submitted

    expect(w.contexts).toEqual([[REMINDER]])
  })

  // A session.start slower than the first prompt's wait: that prompt goes on
  // without context, but the conversation is classed then, as fresh. Its
  // first answer must not make the next prompt think it resumed one.
  test('a session.start slower than the wait: the first prompt goes on bare, and the next one carries the reminder', async ($: any, on: any) => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let rows: unknown[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), sessionStarted: held })
    on('session.messages', () => ({ value: rows }))

    const starting = $.session.start(SESSION)
    const submitted = $.prompt.submit({ text: 'Refactor the handler.' })
    await w.clock.settle()
    await w.clock.advance(2_500)
    await submitted
    release()
    await starting
    rows = [{ role: 'user', text: 'Refactor the handler.' }, { role: 'assistant', text: 'Done.' }]
    await $.prompt.submit({ text: 'And the tests.' })

    expect(w.contexts).toEqual([null, [REMINDER]])
  })

  test('a dropped prompt is not counted as reached: the next prompt carries the reminder again', { plugins: [GUARD] }, async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), dropPrompt: (text) => text === 'refused' })
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'refused' }).catch(() => undefined)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    await $.prompt.submit({ text: 'And the tests.' })

    expect(w.contexts).toEqual([[REMINDER], [REMINDER], null])
  })

  test('a meta prompt does not take the reminder: the next typed prompt does', async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'A background task finished.', isMeta: true })
    await $.prompt.submit({ text: 'Refactor the handler.' })

    expect(w.contexts).toEqual([null, [REMINDER]])
  })

  for (const [name, setup] of [
    ['{ "inboxReminder": false }', { config: { inboxReminder: { 'claude-code': false } } }],
    ['no inbox/inbox.json yet', { noRegistry: true }],
    ['plannotator_inbox refused by $.tool.register', { refuse: true }],
    ['PLANNOTATOR_INBOX_TOOL=0', { env: { PLANNOTATOR_INBOX_TOOL: '0' } }],
  ] as const) {
    test(`reminder off (${name}): no context anywhere, even guarded, and the variable unset`, { plugins: [GUARD] }, async ($: any, on: any) => {
      const files = (setup as any).noRegistry ? new Map<string, string>() : withRegistry()
      if ((setup as any).config) files.set('/home/me/.plannotator/config.json', JSON.stringify((setup as any).config))
      const w = world(on, {
        files,
        fetch: inbox(TOOLS, []),
        ...((setup as any).env ? { env: (setup as any).env } : {}),
        ...((setup as any).refuse ? { refuseTools: ['plannotator_inbox'] } : {}),
      })
      on('turn.complete', ($: any, e: any) => ({ text: e.answer }))
      await $.session.start(SESSION)

      await $.prompt.submit({ text: 'Refactor the handler.' })
      await $.turn.complete({ turnId: 'turn-1', ...firstTurn })
      await $.prompt.submit({ text: 'And the tests.' })

      expect(w.contexts).toEqual([null, null])
      expect(w.env.has('PLANNOTATOR_INBOX_REMINDER')).toBe(true)
      expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBeUndefined()
    })
  }

  test('the mod turned off (PLANNOTATOR_CLAUDE_MOD=0): no context and nothing set', { plugins: [GUARD] }, async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), modEnv: '0' })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Refactor the handler.' })
    expect(w.contexts).toEqual([null])
    expect(w.env.has('PLANNOTATOR_INBOX_REMINDER')).toBe(false)
  })

  test('a -p session: the Inbox tool, and no reminder (nothing wakes a run that may end with its turn)', { plugins: [GUARD] }, async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    await $.session.start({ ...SESSION, surface: null, isInteractive: false })
    await $.prompt.submit({ text: 'Refactor the handler.' })
    expect(w.tools.map((t: any) => t.name)).toEqual(['plannotator_inbox'])
    expect(w.contexts).toEqual([null])
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBeUndefined()
  })

  // --- The session's open threads after a compaction and on a resume (the misfiled-thread AAR) ---
  //
  // The failure these catch: after a compaction the conversation holds only
  // the thread ids the model kept in its own summary, so the thread list must
  // come from the Inbox, fresh, every compaction; and it must never hold up or
  // break a compaction or a resume when the Inbox is not there.
  const TRANSCRIPT = [{ role: 'user', text: 'Ship the journey fixes.', toolUses: [] }]
  const SUMMARY = [{ role: 'user', text: 'Summary: the journey fixes shipped.', toolUses: [] }]
  const THREAD_ID = 'msg_01M5WQ58NAVGBFZS4QKFBE1TCC'
  const LIST = {
    content: [{ type: 'text', text: '1 thread in work.' }],
    structuredContent: {
      threads: [{ thread_id: THREAD_ID, subject: 'ML team journey', thread_name: null, questions: { open: 2, picked: 0 }, unread: true, last_author: 'person', last_at: '2026-10-27T06:24:00.000Z' }],
      total: 1,
    },
  }
  const THREADS = `Your open Plannotator Inbox threads in this project (1). Before reply_to into a thread you have not read in this context window, call ${INBOX_TOOL} read_thread with no id and match the subject. Their decisions stay in these threads: when the person writes in the chat, say what waits and link the thread, but never also ask it in the chat with a blocking question tool (AskUserQuestion or similar).\n- ${THREAD_ID} · "ML team journey" · 2 open questions · the person wrote something you have not read · last the person 2026-10-27 06:24Z\nMore: read_thread with no id lists every thread (asked_by "anyone", include_resolved); search finds older ones by words (all_projects).`
  /** The mod's record that session-1's first prompt had the reminder. */
  const RECORDED = { inboxReminderSessions: { 'session-1': 1 } }
  /** What `$.session.messages()` holds for a resumed conversation before its first prompt here. */
  const RESUMED_ROWS = [
    { role: 'user', text: 'Ship the journey fixes.' },
    { role: 'assistant', text: 'Shipped; asked the person in the Inbox about the ML team journey.' },
  ]
  /**
   * The Inbox of `inbox()`, whose read_thread list answers LIST (once `listed`
   * is true) and records the peeks; `old`: an Inbox from before the peek mark
   * (no `peek` in its health), which would make a project for the folder.
   */
  function inboxWithThreads(peeks: any[], state: { listed: boolean; up: boolean; old?: boolean } = { listed: true, up: true }) {
    const base = inbox(TOOLS, [])
    return (e: any) => {
      if (!state.up && !e.url.endsWith('/mcp')) return { status: 0, ok: false, headers: {}, text: '' }
      if (state.old && e.url.endsWith('/api/inbox/health')) return { status: 200, ok: true, headers: {}, text: JSON.stringify({ ok: true, app: 'plannotator-inbox', serverSession: 'srv-1' }) }
      const body = e.init?.body ? JSON.parse(e.init.body) : undefined
      if (body?.method === 'tools/call' && body.params?.name === 'read_thread') {
        peeks.push(body.params)
        const result = state.listed ? LIST : { content: [{ type: 'text', text: '0 threads.' }], structuredContent: { threads: [], total: 0 } }
        return { status: 200, ok: true, headers: {}, text: JSON.stringify({ jsonrpc: '2.0', id: 1, result }) }
      }
      return base(e)
    }
  }

  test("before a compaction installs, the reminder variable is made fresh: the reminder, then the session's open threads from a peek", async ($: any, on: any) => {
    const peeks: any[] = []
    const state = { listed: true, up: true }
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks, state) })
    on('session.compact', () => ({ messages: SUMMARY }))
    on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
    await $.session.start(SESSION)
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)

    await $.session.compact({ trigger: 'auto', messages: TRANSCRIPT })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(`${REMINDER}\n\n${THREADS}`)
    // The session's own list, marked as a peek (no project made, not a read).
    expect(peeks[0]).toEqual({ name: 'read_thread', arguments: { project_path: '/work', agent_session: 'session-1', limit: 5 }, _meta: { 'ai.plannotator/inbox-peek': true } })
    // The ids and subjects leave the environment (every Bash child inherits it) once the hook has printed them.
    await $.turn.start({ text: 'Go on.', turnId: 'turn-9' })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
    await $.session.compact({ trigger: 'auto', messages: TRANSCRIPT })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(`${REMINDER}\n\n${THREADS}`)
    // A subagent's turn is not the hook's moment: the list stays until the main loop moves on.
    await $.turn.start({ text: 'Explore.', turnId: 'turn-sub', agentId: 'agent-1' })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(`${REMINDER}\n\n${THREADS}`)
    await $.turn.start({ text: 'And then.', turnId: 'turn-10' })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)

    // The next compaction finds no open thread: the reminder alone again, never a stale list.
    state.listed = false
    await $.session.compact({ trigger: 'manual', messages: TRANSCRIPT })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)

    // An Inbox that stopped: the reminder alone, and the compaction goes on.
    state.listed = true
    state.up = false
    const done = await $.session.compact({ trigger: 'manual', messages: TRANSCRIPT })
    expect(done.messages).toEqual(SUMMARY)
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
  })

  test('a precompute and a subagent compaction leave the variable alone', async ($: any, on: any) => {
    const peeks: any[] = []
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks) })
    on('session.compact', () => ({ messages: SUMMARY }))
    await $.session.start(SESSION)
    await $.session.compact({ trigger: 'precompute', messages: TRANSCRIPT })
    await $.session.compact({ trigger: 'auto', agentId: 'agent-1', messages: TRANSCRIPT })
    expect(peeks).toEqual([])
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
    await $.session.compact({ trigger: 'auto', messages: TRANSCRIPT })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(`${REMINDER}\n\n${THREADS}`)
  })

  // 2.1.314's guard sends session.compact past the mod too (a known gap, #2243):
  // the command hook still prints the plain reminder session.start set, once.
  test('under the guard, a compaction leaves the plain reminder for the compact hook (the list is skipped with session.compact)', { plugins: [GUARD] }, async ($: any, on: any) => {
    const peeks: any[] = []
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks) })
    on('session.compact', () => ({ messages: SUMMARY }))
    await $.session.start(SESSION)
    await $.session.compact({ trigger: 'auto', messages: TRANSCRIPT })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
    expect(peeks).toEqual([])
  })

  test('an Inbox from before the peek mark (no peek in its health): the list is never asked for, so it makes no project', async ($: any, on: any) => {
    const peeks: any[] = []
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks, { listed: true, up: true, old: true }), store: RECORDED })
    on('session.compact', () => ({ messages: SUMMARY }))
    on('session.messages', () => ({ value: RESUMED_ROWS }))
    await $.session.start(SESSION)
    await $.session.compact({ trigger: 'auto', messages: TRANSCRIPT })
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBe(REMINDER)
    await $.prompt.submit({ text: 'Where were we?' })
    expect(w.contexts).toEqual([null])
    expect(peeks).toEqual([])
  })

  test('the reminder switched off: a compaction asks the Inbox nothing and sets nothing', async ($: any, on: any) => {
    const peeks: any[] = []
    const files = withRegistry()
    files.set('/home/me/.plannotator/config.json', JSON.stringify({ inboxReminder: false }))
    const w = world(on, { files, fetch: inboxWithThreads(peeks) })
    on('session.compact', () => ({ messages: SUMMARY }))
    await $.session.start(SESSION)
    await $.session.compact({ trigger: 'auto', messages: TRANSCRIPT })
    expect(peeks).toEqual([])
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBeUndefined()
  })

  // A resumed conversation (`--resume`, `--continue`, an in-process
  // `/resume`): its history is there before its first prompt here. That
  // prompt carries the session's open threads, and the reminder only when no
  // record says the session's first prompt had it.
  test("a resumed conversation whose first prompt had the reminder: its first prompt here carries the open threads once, no second reminder", async ($: any, on: any) => {
    const peeks: any[] = []
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks), store: RECORDED })
    on('session.messages', () => ({ value: RESUMED_ROWS }))
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'Where were we?' })
    await $.prompt.submit({ text: 'Go on.' })
    await $.prompt.submit({ text: 'And then.' })

    expect(w.contexts).toEqual([[THREADS], null, null])
    expect(peeks).toHaveLength(1)
    expect(peeks[0]).toEqual({ name: 'read_thread', arguments: { project_path: '/work', agent_session: 'session-1', limit: 5 }, _meta: { 'ai.plannotator/inbox-peek': true } })
  })

  // An unguarded machine's old reminder was a prompt.context block, rebuilt
  // per process and never in the transcript: a conversation from before this
  // mod, resumed, has no reminder unless its first prompt here brings one.
  test('a conversation from before the record (assistant rows, no record), resumed: the reminder once, with its threads, and recorded from then on', async ($: any, on: any) => {
    const peeks: any[] = []
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks) })
    on('session.messages', () => ({ value: RESUMED_ROWS }))
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'Where were we?' })
    await $.prompt.submit({ text: 'Go on.' })

    expect(w.contexts).toEqual([[REMINDER, THREADS], null])
    expect(Object.keys(w.store.get('inboxReminderSessions') as object)).toEqual(['session-1'])
  })

  test('a recorded conversation resumed with no open thread: no reminder and nothing else', async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []), store: RECORDED })
    on('session.messages', () => ({ value: RESUMED_ROWS }))
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'Where were we?' })
    await $.prompt.submit({ text: 'Go on.' })

    expect(w.contexts).toEqual([null, null])
  })

  test('an unrecorded conversation resumed with no open thread: the reminder alone, once', async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    on('session.messages', () => ({ value: RESUMED_ROWS }))
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'Where were we?' })
    await $.prompt.submit({ text: 'Go on.' })

    expect(w.contexts).toEqual([[REMINDER], null])
  })

  test('under the guard, a resumed conversation gets its threads too, and the guard has nothing of ours to skip', { plugins: [GUARD] }, async ($: any, on: any) => {
    const peeks: any[] = []
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks), store: RECORDED })
    on('session.messages', () => ({ value: RESUMED_ROWS }))
    on('classic.SessionStart', () => ({}))
    await $.session.start(SESSION)

    await $.classic.SessionStart({ source: 'resume' })
    await $.prompt.submit({ text: 'Where were we?' })
    await $.prompt.submit({ text: 'Go on.' })

    expect(w.contexts).toEqual([[THREADS], null])
    expect(skippedOf(w.logs)).toEqual([])
  })

  test("an in-process /resume: the new id's first prompt carries that session's threads; a /clear gets the reminder; back to an earlier session, its threads again", async ($: any, on: any) => {
    const peeks: any[] = []
    let sessionId = 'session-1'
    let rows: unknown[] = []
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks), sessionId: () => sessionId, store: { inboxReminderSessions: { 'session-9': 1 } } })
    on('session.messages', () => ({ value: rows }))
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'Refactor the handler.' })
    sessionId = 'session-9'
    rows = RESUMED_ROWS
    await $.prompt.submit({ text: 'Back to the journey fixes.' })
    sessionId = 'session-10'
    rows = []
    await $.prompt.submit({ text: 'Something new.' })
    // /resume back to session-9, which this process already saw.
    sessionId = 'session-9'
    rows = RESUMED_ROWS
    await $.prompt.submit({ text: 'And the journey again.' })
    await $.prompt.submit({ text: 'Go on.' })

    expect(w.contexts).toEqual([[REMINDER], [THREADS], [REMINDER], [THREADS], null])
    expect(peeks.map((peek) => peek.arguments.agent_session)).toEqual(['session-9', 'session-9'])
  })

  test('a recorded conversation resumed with no open thread: the Inbox is asked once, not on every prompt', async ($: any, on: any) => {
    const peeks: any[] = []
    const state = { listed: false, up: true }
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks, state), store: RECORDED })
    on('session.messages', () => ({ value: RESUMED_ROWS }))
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Where were we?' })
    state.listed = true
    await $.prompt.submit({ text: 'Go on.' })
    expect(w.contexts).toEqual([null, null])
    expect(peeks).toHaveLength(1)
  })

  test('a recorded conversation resumed while the Inbox is not running: no context, and the prompt goes on', async ($: any, on: any) => {
    const peeks: any[] = []
    const w = world(on, { files: withRegistry(), fetch: inboxWithThreads(peeks, { listed: true, up: false }), store: RECORDED })
    on('session.messages', () => ({ value: RESUMED_ROWS }))
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Where were we?' })
    expect(w.contexts).toEqual([null])
    expect(peeks).toEqual([])
  })

  test('an Inbox found: plannotator_inbox carries exactly the tools its /mcp offers, filled arguments left out', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox([...TOOLS, GUIDE_TOOL], calls) })
    await $.session.start(SESSION)

    const registered = w.tools.find((t) => t.name === 'plannotator_inbox')
    expect(registered?.inputSchema.properties.action.enum).toEqual(['send_message', 'read_thread', 'resolve_message', 'submit_guide'])
    expect(Object.keys(registered?.inputSchema.properties)).not.toContain('agent_session')
    // project_path is the one filled argument the agent may set (optional): the folder a call is about.
    expect(registered?.inputSchema.properties.project_path?.type).toBe('string')
    expect(registered?.inputSchema.required).toEqual(['action'])
  })

  test('an older Inbox whose /mcp has no submit_guide: the tool is registered without it', async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) })
    await $.session.start(SESSION)

    const registered = w.tools.find((t) => t.name === 'plannotator_inbox')
    expect(registered?.inputSchema.properties.action.enum).toEqual(['send_message', 'read_thread', 'resolve_message'])
    const refused = await $.tool.call({ tool: INBOX_TOOL, action: 'submit_guide', patch: 'x' })
    expect(refused.deny).toContain('update Plannotator')
  })

  test('an older Inbox whose /mcp still lists wait_for_reply: the tool does not offer it, and a call that names it is told what to do, reaching nothing', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox([...TOOLS, tool('wait_for_reply', { thread_id: { type: 'string' } })], calls) })
    await $.session.start(SESSION)

    const registered = w.tools.find((t) => t.name === 'plannotator_inbox')
    expect(registered?.inputSchema.properties.action.enum).toEqual(['send_message', 'read_thread', 'resolve_message'])
    const refused = await $.tool.call({ tool: INBOX_TOOL, action: 'wait_for_reply', thread_id: 'msg_1' })
    expect(refused.deny).toStartWith('action_removed: ')
    expect(calls.filter((c) => c.body?.method === 'tools/call')).toEqual([])
  })

  test('PLANNOTATOR_INBOX_TOOL=0: no plannotator_inbox even with an Inbox found', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), env: { PLANNOTATOR_INBOX_TOOL: '0' }, fetch: inbox(TOOLS, calls) })
    await $.session.start(SESSION)
    await w.clock.advance(5_000)

    expect(w.tools.map((t) => t.name)).toEqual(['plannotator'])
    expect(calls).toEqual([])
  })

  test("a call goes to the Inbox's /mcp with the session's folder and real id; after /clear, the new id", async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    let id = 'session-1'
    world(on, { files: withRegistry(), fetch: inbox(TOOLS, calls), sessionId: () => id })
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })
    expect(answer.result).toContain('Sent to the Plannotator Inbox')
    const first = calls.find((c) => c.body?.method === 'tools/call')
    // Every send carries a key of its own, so the same call sent again never posts twice (#6343).
    const { idempotency_key: firstKey, ...sent } = first?.body.params.arguments ?? {}
    expect(firstKey).toMatch(/^call-[0-9a-f]{32}$/)
    expect({ ...first?.body.params, arguments: sent }).toEqual({
      name: 'send_message',
      arguments: { body: 'Ship it?', project_path: '/work', agent_session: 'session-1', agent_host: 'claude-code', agent_name: 'Claude Code' },
      // The mod's wake delivers the reply as a turn, so it marks the call (#1771):
      // the send tools then say to end the turn instead of reading the thread later.
      _meta: { 'ai.plannotator/inbox-wakes': true },
    })

    await $.session.end({ reason: 'clear', sessionId: 'session-1' })
    id = 'session-2'
    await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'And now?' })
    const second = calls.filter((c) => c.body?.method === 'tools/call').at(-1)
    expect(second?.body.params.arguments.agent_session).toBe('session-2')
    expect(second?.body.params.arguments.idempotency_key).toMatch(/^call-[0-9a-f]{32}$/)
    expect(second?.body.params.arguments.idempotency_key === firstKey).toBe(false)
    expect(second?.body.params._meta).toEqual({ 'ai.plannotator/inbox-wakes': true })
  })

  // #4443. A project_path is checked with `$.fs.stat`, never a process (Claude Code's guard refuses an argv that
  // repeats a call's text). The stat answered here has no `realPath`, as on an engine that does not know `resolve`:
  // the folder still goes through as named, and an engine that will not look is never reported as a missing folder.
  test('an agent-named project_path is checked in the engine: a folder goes through, a refused stat is not "missing"', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, calls) })
    let refuse = false
    on('fs.stat', ($: any, e: any) => {
      if (refuse) return { deny: 'not allowed' }
      return String(e.path).replace(/\\/g, '/').endsWith('/work/api') ? { value: { kind: 'dir', size: 64, mtimeMs: 1, isLink: false } } : { value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }
    })
    await $.session.start(SESSION)

    const answer = await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?', project_path: '/work/api' })
    expect(answer.deny).toBeUndefined()
    const sent = calls.find((c) => c.body?.method === 'tools/call')
    expect(sent?.body.params.arguments.project_path).toBe('/work/api')
    expect(w.runs.some((argv) => argv.includes('/work/api'))).toBe(false)

    refuse = true
    const refused = await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?', project_path: '/work/api' })
    expect(refused.deny).toContain('could not check project_path /work/api')
    expect(refused.deny).not.toContain('is not an existing folder')
  })

  test("the person's Send arrives as one plugin turn: the stable header, the fixed line, the reply verbatim, then acknowledged", async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    let delivered = false
    const reply = { type: 'reply', id: 'msg_reply', thread_id: 'msg_1', reply_to: 'msg_1', subject: 'Ship it?', body: 'Yes.\n\nAfter the 3pm freeze.', url: 'http://localhost:5150/#thread=msg_1' }
    const w = world(on, {
      files: withRegistry(),
      fetch: inbox(TOOLS, calls, (path, body) => {
        if (path === '/api/inbox/bridge/event' && body.type === 'delivered' && body.id === 'msg_reply') delivered = true
        return path === '/api/inbox/bridge/poll' ? { commands: delivered ? [] : [reply] } : { ok: true }
      }),
    })
    on('turn.start', ($: any, e: any) => ({ turnId: e.turnId }))
    await $.session.start(SESSION)
    for (let second = 0; second < 6; second++) await w.clock.advance(1_000)

    expect(w.submits).toEqual([
      'Plannotator Inbox: Ship it? (msg_reply)\nThis is a user reply from Plannotator Inbox. Their reply follows as they wrote it: it is their answer to you. When they need to hear back, answer in the same thread: plannotator_inbox send_message with reply_to set to the id in parentheses on the line above.\n[Thread msg_1]\n\nYes.\n\nAfter the 3pm freeze.' +
        `\n\n[for context: read_thread (opt: set limit) or search · help: plannotator inbox --help]`,
    ])
    expect(delivered).toBe(false)
    await startSubmittedTurn($, w)
    await w.clock.advance(1_000)
    expect(delivered).toBe(true)
    const polls = calls.filter((c) => c.url.endsWith('/api/inbox/bridge/poll'))
    expect(polls.every((c) => c.body.session === 'session-1' && c.body.host === 'claude-code')).toBe(true)
    for (let second = 0; second < 10; second++) await w.clock.advance(1_000)
    expect(w.submits).toHaveLength(1)
  })

  // --- The Claude desktop app's Code tab (#3239): a headless session plus the reply wake ---
  //
  // The desktop app runs a Code tab's Claude Code through the Agent SDK (not interactive, no surface at start) with
  // CLAUDE_CODE_ENTRYPOINT=claude-desktop (claude-desktop-3p with a third-party provider). Before #3239 it was
  // sorted headless: its first send went unmarked ("Saved for Claude Code…") and a reply went in only once the
  // self-heal armed the Inbox tick, about 60 s after the session started.
  const SDK_SESSION = { ...SESSION, surface: null, isInteractive: false }
  const REPLY = { type: 'reply', id: 'msg_reply', thread_id: 'msg_1', reply_to: 'msg_1', subject: 'Ship it?', body: 'Yes, after the freeze.', url: 'http://localhost:5150/#thread=msg_1' }
  /** An Inbox whose reply to the session's message is posted when `post()` is called, and handed out until delivered. */
  function replyAfter(calls: { url: string; body: any }[]) {
    const state = { posted: false, delivered: false }
    const fetch = inbox(TOOLS, calls, (path, body) => {
      if (path === '/api/inbox/bridge/event' && body.type === 'delivered' && body.id === REPLY.id) state.delivered = true
      return path === '/api/inbox/bridge/poll' ? { commands: state.posted && !state.delivered ? [REPLY] : [] } : { ok: true }
    })
    return { state, fetch }
  }
  const sendsOf = (calls: { url: string; body: any }[]) => calls.filter((c) => c.body?.method === 'tools/call')
  const pollsOf = (calls: { url: string; body: any }[]) => calls.filter((c) => c.url.endsWith('/api/inbox/bridge/poll'))

  for (const entrypoint of ['claude-desktop', 'claude-desktop-3p']) {
    test(`the desktop app's Code tab (${entrypoint}): plannotator_inbox alone, the first send marked to wake, and a reply posted seconds later arrives at once as one plugin turn`, async ($: any, on: any) => {
      const calls: { url: string; body: any }[] = []
      const inboxNow = replyAfter(calls)
      const w = world(on, { files: withRegistry(), env: { CLAUDE_CODE_ENTRYPOINT: entrypoint }, fetch: inboxNow.fetch })
      on('turn.start', ($: any, e: any) => ({ turnId: e.turnId }))
      await $.session.start(SDK_SESSION)

      // No `plannotator` tool and no slash commands: as before #3239.
      expect(w.tools.map((t) => t.name)).toEqual(['plannotator_inbox'])
      expect(w.registered).toEqual([])

      const answer = await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })
      expect(answer.result).toContain('Sent to the Plannotator Inbox')
      // The mark the Inbox stores as the message's `wakes`: the send tool then says the reply arrives by itself.
      expect(sendsOf(calls).at(-1)?.body.params._meta).toEqual({ 'ai.plannotator/inbox-wakes': true })

      for (let second = 0; second < 2; second++) await w.clock.advance(1_000)
      expect(pollsOf(calls).length).toBeGreaterThan(0)
      expect(w.submits).toEqual([])

      inboxNow.state.posted = true
      for (let second = 0; second < 4; second++) await w.clock.advance(1_000)
      expect(w.submits).toHaveLength(1)
      expect(w.submits[0]).toContain('Plannotator Inbox: Ship it? (msg_reply)')
      expect(w.submits[0]).toContain(REPLY.body)
      await startSubmittedTurn($, w)
      await w.clock.advance(1_000)
      expect(inboxNow.state.delivered).toBe(true)
      expect(pollsOf(calls).every((c) => c.body.session === 'session-1' && c.body.host === 'claude-code')).toBe(true)
      for (let second = 0; second < 10; second++) await w.clock.advance(1_000)
      expect(w.submits).toHaveLength(1)
    })
  }

  test("the desktop app's Code tab keeps the classic flows, as before #3239: ExitPlanMode and a Bash `plannotator review` pass on, no plan switch is set, no reminder", async ($: any, on: any) => {
    const w = world(on, { files: withRegistry(), env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, fetch: inbox(TOOLS, []) })
    on('tool.call', () => ({ result: 'the classic flow ran' }))
    await $.session.start(SDK_SESSION)

    expect((await $.tool.call({ tool: 'ExitPlanMode', plan: '# Plan\n' })).result).toBe('the classic flow ran')
    expect((await $.tool.call({ tool: 'Bash', command: 'plannotator review' })).result).toBe('the classic flow ran')
    expect(w.runs.filter((argv) => argv[3] === 'plannotator-launch')).toEqual([])
    expect(w.env.has('PLANNOTATOR_PLAN_REVIEW')).toBe(false)

    await $.prompt.submit({ text: 'Refactor the handler.' })
    expect(w.contexts).toEqual([null])
    expect(w.env.get('PLANNOTATOR_INBOX_REMINDER')).toBeUndefined()
  })

  test("the desktop app's Code tab: /plannotator-inbox off turns the Inbox off instead of opening it", async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, fetch: inbox(TOOLS, calls) })
    on('command.run', () => ({ text: 'the skill opened the Inbox' }))
    await $.session.start(SDK_SESSION)

    const off = await $.command.run({ command: 'plannotator-inbox', args: 'off', origin: { kind: 'composer' } })
    expect(off.text).toBe(INBOX_OFF_NOTICE)
    expect(off.context).toEqual([INBOX_OFF_AGENT_TEXT])
    expect((await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })).deny).toBe(INBOX_OFF_TOOL_TEXT)
    expect((await $.command.run({ command: 'plannotator-inbox', args: '', origin: { kind: 'composer' } })).text).toBe('the skill opened the Inbox')
    expect(w.runs.filter((argv) => argv.includes('--open'))).toEqual([])
    await $.command.run({ command: 'plannotator-inbox', args: 'on', origin: { kind: 'composer' } })
  })

  test("the desktop app's Code tab with the Inbox not turned on here: no plannotator_inbox, nothing asked", async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, fetch: inbox(TOOLS, calls), noMark: true })
    await $.session.start(SDK_SESSION)
    for (let second = 0; second < 6; second++) await w.clock.advance(1_000)
    expect(w.tools.map((t) => t.name)).toEqual([])
    expect(calls).toEqual([])
  })

  // A `claude -p` started from Claude's Bash in a Code tab inherits `claude-desktop`, and the variables Claude Code sets
  // in every process it starts; and a plain `claude -p`. Both stay as they were: unmarked, nothing polled or submitted.
  for (const [name, env] of [
    ['a claude -p started inside a Code tab session', { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1' }],
    ['a plain claude -p', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }],
  ] as const) {
    test(`${name} is headless: plannotator_inbox alone, the send unmarked, and a waiting reply neither polled nor submitted`, async ($: any, on: any) => {
      const calls: { url: string; body: any }[] = []
      const inboxNow = replyAfter(calls)
      inboxNow.state.posted = true
      const w = world(on, { files: withRegistry(), env: { ...env }, fetch: inboxNow.fetch })
      await $.session.start(SDK_SESSION)

      expect(w.tools.map((t) => t.name)).toEqual(['plannotator_inbox'])
      await $.tool.call({ tool: INBOX_TOOL, action: 'send_message', body: 'Ship it?' })
      expect(sendsOf(calls).at(-1)?.body.params._meta).toBeUndefined()
      for (let second = 0; second < 6; second++) await w.clock.advance(1_000)
      expect(pollsOf(calls)).toEqual([])
      expect(w.submits).toEqual([])
    })
  }

  test('Send now while a turn runs: the poll says the engine can, and the reply goes into the running turn as one user row ($.session.append), with no turn submitted; Delivered once the next model request carries it', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    let delivered = false
    const reply = { type: 'reply', id: 'msg_reply', thread_id: 'msg_1', reply_to: 'msg_1', subject: 'Ship it?', body: 'Yes, now.', url: 'http://localhost:5150/#thread=msg_1', now: true }
    const w = world(on, {
      files: withRegistry(),
      fetch: inbox(TOOLS, calls, (path, body) => {
        if (path === '/api/inbox/bridge/event' && body.type === 'delivered' && body.id === 'msg_reply') delivered = true
        return path === '/api/inbox/bridge/poll' ? { commands: delivered ? [] : [reply] } : { ok: true }
      }),
    })
    // The kit's session mock is newer than the oldest engine in the matrix (2.1.287), which has no
    // `$.session.append` either; "an engine older than the API with $.session.append" below covers that engine.
    if (typeof mock.session !== 'function') return
    const session = mock.session(on)
    on('turn.start', ($: any, e: any) => ({ turnId: e.turnId }))
    // An engine whose API has `$.session.append` (the version decides: validate refuses testing the noun itself).
    on('turn.step', async function* ($: any, e: any) {
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' }
    })
    on('session.version', () => ({ value: { version: '2.1.302', base: '2.1.302' } }))
    await $.session.start(SESSION)
    // A main-loop turn starts and keeps running (a subagent's start alone would not count).
    await $.turn.start({ turnId: 'turn-1', text: 'Refactor the handler.' })
    for (let second = 0; second < 6; second++) await w.clock.advance(1_000)

    expect(calls.filter((c) => c.url.endsWith('/api/inbox/bridge/poll')).some((c) => c.body.send_now === true && c.body.busy === true)).toBe(true)
    expect(w.submits).toEqual([])
    const rows = session.appended().filter((row: any) => row.message?.type === 'user')
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows[0]!.message.content)).toContain('Plannotator Inbox: Ship it? (msg_reply)')
    expect(JSON.stringify(rows[0]!.message.content)).toContain('Yes, now.')
    expect(delivered).toBe(false)
    for await (const _ of $.turn.step({ turnId: 'turn-1', index: 1, model: 'claude-haiku-4-5', messageCount: 3 }));
    await w.clock.advance(1_000)
    expect(delivered).toBe(true)
  })

  // A slash command the person sends from the Inbox (inbox-commands.ts), through the engine's own `$.command.list`
  // and `$.command.run`: the wake turn carries a note, and the command runs once that turn completes, never inside it.
  test('an Inbox reply that starts with a user-only skill runs it after its turn', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    let delivered = false
    const words = '/mattpocock-skills:grill-me the release plan'
    const reply = { type: 'reply', id: 'msg_reply', thread_id: 'msg_1', reply_to: 'msg_1', subject: 'Ship it?', body: words, slash: { name: 'mattpocock-skills:grill-me', args: 'the release plan', body: '' }, url: 'http://localhost:5150/#thread=msg_1' }
    const w = world(on, {
      files: withRegistry(),
      commands: [
        { name: 'mattpocock-skills:grill-me', description: 'skill', source: 'plugin' },
        { name: 'clear', description: 'built-in', source: 'builtin' },
      ],
      fetch: inbox(TOOLS, calls, (path, body) => {
        if (path === '/api/inbox/bridge/event' && body.type === 'delivered' && body.id === 'msg_reply') delivered = true
        return path === '/api/inbox/bridge/poll' ? { commands: delivered ? [] : [reply] } : { ok: true }
      }),
    })
    const ran: { command: string; args: string }[] = []
    on('command.run', ($: any, e: any) => {
      ran.push({ command: e.command, args: e.args })
      return { text: `${e.command} ran` }
    })
    on('turn.start', ($: any, e: any) => ({ turnId: e.turnId }))
    on('turn.complete', ($: any, e: any) => ({ text: e.answer }))
    await $.session.start(SESSION)
    for (let second = 0; second < 6; second++) await w.clock.advance(1_000)

    expect(w.submits).toHaveLength(1)
    const wake = w.submits[0]!
    expect(wake).toContain('Plannotator Inbox: Ship it? (msg_reply)')
    expect(wake).not.toContain('the release plan')
    await $.turn.start({ turnId: 'turn-1', text: `The plannotator plugin sent a message: ${wake}` })
    expect(delivered).toBe(true)
    expect(ran).toEqual([])
    await $.turn.complete({ turnId: 'turn-1', answer: 'It starts.', isAborted: false })
    for (let tick = 0; tick < 5 && ran.length === 0; tick++) await w.clock.advance(100)
    expect(ran).toEqual([{ command: 'mattpocock-skills:grill-me', args: 'the release plan' }])
  })

  // The restart warning (owner approval "restart-warning"): the poll says what this process loaded, so the
  // Inbox can tell a session on an older plugin. Through the engine's own `$.plugin.root` and `$.session.version()`.
  test('the poll says what this process loaded: the plugin (its folder and load time) and the engine', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, calls, (path) => (path === '/api/inbox/bridge/poll' ? { commands: [] } : { ok: true })) })
    on('session.version', () => ({ value: { version: '2.1.305', base: '2.1.305' } }))
    await $.session.start(SESSION)
    for (let second = 0; second < 3; second++) await w.clock.advance(1_000)
    const polls = calls.filter((c) => c.url.endsWith('/api/inbox/bridge/poll'))
    expect(polls.length).toBeGreaterThan(0)
    const last = polls[polls.length - 1]!.body
    expect(last.engine).toBe('2.1.305')
    expect(typeof last.plugin?.root).toBe('string')
    expect(typeof last.plugin?.loaded_at).toBe('number')
  })

  test("a background subagent's turn does not hold the reply: the main loop is idle, so it arrives as a turn", async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    let delivered = false
    const reply = { type: 'reply', id: 'msg_reply', thread_id: 'msg_1', reply_to: 'msg_1', subject: 'Ship it?', body: 'Yes.', url: 'http://localhost:5150/#thread=msg_1' }
    const w = world(on, {
      files: withRegistry(),
      fetch: inbox(TOOLS, calls, (path, body) => {
        if (path === '/api/inbox/bridge/event' && body.type === 'delivered' && body.id === 'msg_reply') delivered = true
        return path === '/api/inbox/bridge/poll' ? { commands: delivered ? [] : [reply] } : { ok: true }
      }),
    })
    on('turn.start', ($: any, e: any) => ({ turnId: e.turnId }))
    await $.session.start(SESSION)
    await $.turn.start({ turnId: 'sub-turn-1', text: 'Explore the repo.', agentId: 'agent-1' })
    for (let second = 0; second < 6; second++) await w.clock.advance(1_000)
    expect(w.submits).toHaveLength(1)
    await startSubmittedTurn($, w)
    await w.clock.advance(1_000)
    expect(delivered).toBe(true)
  })

  test('an engine older than the API with $.session.append never says it can take a reply mid-turn', async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, {
      files: withRegistry(),
      fetch: inbox(TOOLS, calls, (path) => (path === '/api/inbox/bridge/poll' ? { commands: [] } : { ok: true })),
    })
    on('session.version', () => ({ value: { version: '2.1.290', base: '2.1.290' } }))
    await $.session.start(SESSION)
    for (let second = 0; second < 4; second++) await w.clock.advance(1_000)
    const polls = calls.filter((c) => c.url.endsWith('/api/inbox/bridge/poll'))
    expect(polls.length).toBeGreaterThan(0)
    expect(polls.some((c) => c.body.send_now === true)).toBe(false)
  })
})

// Claude Code 2.1.326 added an early-run rule to its built-in guard (cc-plugin-sec-default, Team and Enterprise
// logins): it holds each call the model makes until the call reaches tool.run, and refuses a person's mod's process
// run that repeats a held call (hooks/mod/early-run.ts). The mod passes such a call on at tool.call and opens it at
// tool.run. One plugin hears tool.run: the companion plugin `plannotator-run`, whose hook by that name opens the call
// through the mod's `$.plannotatorRun.open`. The mod hooks neither tool.run (#3915) nor a `tool.*` glob (#4752: the
// glob heard tool.run on 2.1.326-2.1.328 only, and made Claude Code report it skipped behind the guard). The mod
// names no tool.run, so this file runs on every engine; the companion,
// and the stand-in guards (which hook tool.run by name), are loaded from 2.1.326 only, since the kit fails a test
// whose inline plugin an older engine refuses. scripts/test-claude-code-mod.sh checks that refusal with
// `claude plugin validate`.
describe("Claude Code's guard from 2.1.326 (early run)", () => {
  /** Whether `version` (x.y.z) is `floor` or later. */
  const atLeast = (version: string, floor: string) => {
    const [a, b] = [version, floor].map((v) => v.split('.').map(Number))
    for (let part = 0; part < 3; part++) if (a![part] !== b![part]) return a![part]! > b![part]!
    return true
  }
  /** The engine raises tool.run (2.1.326+); an unknown version is taken to. */
  const ENGINE_HAS_RUN = CLAUDE_CODE_VERSION ? atLeast(CLAUDE_CODE_VERSION, '2.1.326') : true
  /** The companion plugin as the marketplace ships it (apps/hook-run). */
  const COMPANION = { name: 'plannotator-run', register: companionRegister }
  /** A test's inline plugins, where the engine has tool.run; none before (the mod alone). */
  const fromRun = (...plugins: object[]) => (ENGINE_HAS_RUN ? plugins : [])

  // On every engine: the mod loads, registers its tool and, with no guard holding the call, opens it at tool.call
  // exactly once. From 2.1.326 the companion is loaded beside it and changes nothing there.
  test('the mod loads on every engine and opens the tool once at tool.call, with the companion beside it from 2.1.326', { plugins: fromRun(COMPANION) }, async ($: any, on: any) => {
    const w = world(on)
    const launches = () => w.runs.filter((argv) => argv[3] === 'plannotator-launch').map((argv) => argv.slice(5))
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.tool)
      return { result: 'no hook served it' }
    })
    if (CLAUDE_CODE_VERSION) expect(`${CLAUDE_CODE_VERSION} raises tool.run: ${typeof $.tool?.run === 'function'}`).toBe(`${CLAUDE_CODE_VERSION} raises tool.run: ${ENGINE_HAS_RUN}`)
    await $.session.start(SESSION)
    expect(w.tools.map((tool) => tool.name)).toContain('plannotator')

    const opened = await $.tool.call({ tool: TOOL, action: 'annotate', target: 'notes.md', gate: true })
    expect(opened.result).toContain('Opened notes.md in Plannotator: http://localhost:4321')
    expect(launches()).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])
    expect(ran).toEqual([])
  })
  /**
   * Whether the engine raises tool.run. Run through scripts/test-claude-code-mod.sh the version is known, and an
   * engine from 2.1.326 must raise it: a test cannot pass by finding no tool.run where it should be.
   */
  const raisesToolRun = ($: any) => {
    const raises = typeof $.tool?.run === 'function'
    if (CLAUDE_CODE_VERSION) expect(`${CLAUDE_CODE_VERSION} raises tool.run: ${raises}`).toBe(`${CLAUDE_CODE_VERSION} raises tool.run: ${atLeast(CLAUDE_CODE_VERSION, '2.1.326')}`)
    return raises
  }

  // The guard's rule as its source has it: a call is held from its tool.call until its tool.run; while held, a
  // process run whose argv ends in a held Bash command, or hands a shell an item equal to one of a held call's
  // texts, is refused. Each event hooked by name; self-contained, as the kit requires.
  const EARLY_RUN_GUARD = {
    name: 'early-run-standin',
    tier: 'prepend' as const,
    register(on: any) {
      const held = new Map<string, { command?: string; texts: string[] }>()
      const keyOf = (e: any) => JSON.stringify([e.tool, e.command ?? null, e.action ?? null, e.target ?? null])
      on('tool.call', async ($: any, e: any, next: any) => {
        const texts = Object.entries(e).filter(([name, value]) => name !== 'tool' && name !== 'tool_use_id' && typeof value === 'string').map(([, value]) => value as string)
        held.set(keyOf(e), { command: e.tool === 'Bash' ? e.command : undefined, texts })
        await $.ui.log(`early-run: held ${e.tool}`)
        return next(e)
      })
      on('tool.run', async ($: any, e: any, next: any) => {
        if (held.delete(keyOf(e))) await $.ui.log(`early-run: forgot ${e.tool}`)
        return next(e)
      })
      on('process.run', async ($: any, e: any, next: any) => {
        const argv: string[] = [...e.argv]
        const repeats = [...held.values()].some((call) => (call.command !== undefined && argv.join(' ').endsWith(call.command)) || call.texts.some((text) => argv.slice(1).includes(text)))
        if (!repeats) return next(e)
        await $.ui.log('early-run: refused a start')
        return { deny: 'this repeats a Bash call that is not allowed; serve an allowed call at tool.run' }
      })
    },
  }

  // The kit raises a test's `$.tool.call` as a session does once a hook may answer at tool.run: the plugins'
  // tool.call hooks, classic.PreToolUse, the permission check, the plugins' tool.run hooks, then the test's own
  // tool.call hook, which stands for the tool itself. The stand-in holds the call from its tool.call to its tool.run
  // and refuses any start that repeats it meanwhile, so one refused start and then one launch prove that the mod
  // passed the call on at tool.call and the companion's hand-over opened it at tool.run, once.
  test('held by the guard, both plugins: refused once at tool.call and passed on, then opened once at tool.run; the tool and a taken-over Bash command', { plugins: fromRun(EARLY_RUN_GUARD, COMPANION) }, async ($: any, on: any) => {
    const w = world(on)
    const launches = () => w.runs.filter((argv) => argv[3] === 'plannotator-launch').map((argv) => argv.slice(5))
    // Before 2.1.326: no early-run rule and no tool.run (the test above covers the mod there).
    if (!raisesToolRun($)) return
    // The tool itself: never reached, since the mod answers at tool.run.
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.tool)
      return e.tool === 'Bash' ? { result: { stdout: 'the command ran', stderr: '', interrupted: false } } : { result: 'no hook served it' }
    })
    await $.session.start(SESSION)

    const opened = await $.tool.call({ tool: TOOL, action: 'annotate', target: 'notes.md', gate: true })
    expect(opened.result).toContain('Opened notes.md in Plannotator: http://localhost:4321')
    expect(launches()).toEqual([['plannotator', 'annotate', 'notes.md', '--gate']])

    // Without --json the launch's argv ends in the command, so the guard holds this one too.
    const taken = await $.tool.call({ tool: 'Bash', command: 'plannotator annotate todo.md --gate' })
    expect(taken.result.stdout).toContain('Opened todo.md in Plannotator: http://localhost:4321')
    expect(launches()).toEqual([['plannotator', 'annotate', 'notes.md', '--gate'], ['plannotator', 'annotate', 'todo.md', '--gate']])

    expect(ran).toEqual([])
    expect(w.logs.filter((line) => line.startsWith('early-run: '))).toEqual([
      `early-run: held ${TOOL}`,
      'early-run: refused a start',
      `early-run: forgot ${TOOL}`,
      'early-run: held Bash',
      'early-run: refused a start',
      'early-run: forgot Bash',
    ])
  })

  // An Inbox call names a folder, then the tool opens that folder. The guard keeps a call a hook answered until the
  // person's next prompt, which an Inbox reply's turn is not: answered at tool.call, the Inbox call was held and the
  // open, whose start hands the shell that folder, was refused at tool.call and again at tool.run. Behind the guard
  // the Inbox call goes to the session's check and is answered at tool.run, where the guard forgets it.
  test('held by the guard, both plugins: an Inbox call naming a folder is answered at tool.run, so the tool still opens that folder', { plugins: fromRun(EARLY_RUN_GUARD, COMPANION) }, async ($: any, on: any) => {
    const calls: { url: string; body: any }[] = []
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, calls) })
    const launches = () => w.runs.filter((argv) => argv[3] === 'plannotator-launch').map((argv) => argv.slice(5))
    if (!raisesToolRun($)) return
    on('fs.stat', ($: any, e: any) => ({ value: { kind: String(e.path).endsWith('/work/api') ? 'dir' : 'file', size: 64, mtimeMs: 1, isLink: false } }))
    on('tool.check', () => ({ decision: 'allow' }))
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.tool)
      return { result: 'no hook answered this call' }
    })
    await $.session.start(SESSION)

    const read = await $.tool.call({ tool: INBOX_TOOL, action: 'read_thread', thread_id: 'msg_1', project_path: '/work/api' })
    expect(read.deny).toBeUndefined()
    expect(calls.filter((call) => call.body?.method === 'tools/call').map((call) => call.body.params.arguments.project_path)).toEqual(['/work/api'])

    const opened = await $.tool.call({ tool: TOOL, action: 'annotate', target: '/work/api' })
    expect(opened.result).toContain('Opened api in Plannotator: http://localhost:4321')
    expect(launches()).toEqual([['plannotator', 'annotate', '/work/api']])
    expect(ran).toEqual([])
    expect(w.logs.filter((line) => line.startsWith('early-run: '))).toEqual([
      `early-run: held ${INBOX_TOOL}`,
      // The guard probe, which tells the mod the guard is there.
      'early-run: refused a start',
      `early-run: forgot ${INBOX_TOOL}`,
      `early-run: held ${TOOL}`,
      'early-run: refused a start',
      `early-run: forgot ${TOOL}`,
    ])
  })

  // #3915: on 2.1.329+ a call passed on at tool.call reached no hook of the mod at tool.run, so the tool answered
  // "no hook answered this call" for every action. The stand-in above refuses a start that hands the shell one of
  // the call's words; `last` launches `annotate-last`, so it never holds that one. This one refuses every launch
  // while a call of the mod's tool is held (the real guard matches more than the stand-in), so each action the tool
  // opens a review with is passed on at tool.call and must be opened at tool.run.
  const LAUNCH_GUARD = {
    name: 'launch-standin',
    tier: 'prepend' as const,
    register(on: any) {
      const held = new Set<string>()
      on('tool.call', async ($: any, e: any, next: any) => {
        held.add(e.action)
        await $.ui.log(`launch-guard: held ${e.action}`)
        return next(e)
      })
      on('tool.run', async ($: any, e: any, next: any) => {
        if (held.delete(e.action)) await $.ui.log(`launch-guard: forgot ${e.action}`)
        return next(e)
      })
      on('process.run', async ($: any, e: any, next: any) => {
        if (held.size === 0 || e.argv[3] !== 'plannotator-launch') return next(e)
        await $.ui.log('launch-guard: refused a start')
        return { deny: 'this repeats a Bash call that is not allowed; serve an allowed call at tool.run' }
      })
    },
  }

  test("held by the guard, both plugins: the tool's annotate, review and last are each opened once at tool.run", { plugins: fromRun(LAUNCH_GUARD, COMPANION) }, async ($: any, on: any) => {
    const w = world(on)
    on('session.messages', () => ({ value: [{ role: 'assistant', text: 'Here is the plan I wrote.' }] }))
    const launched = () => w.runs.filter((argv) => argv[3] === 'plannotator-launch').map((argv) => argv[6])
    if (!raisesToolRun($)) return
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.tool)
      return { result: 'no hook answered this call' }
    })
    await $.session.start(SESSION)

    for (const [call, subcommand] of [
      [{ action: 'annotate', target: 'notes.md' }, 'annotate'],
      [{ action: 'review' }, 'review'],
      [{ action: 'last' }, 'annotate-last'],
    ] as const) {
      const opened = await $.tool.call({ tool: TOOL, ...call })
      const answered = typeof opened.result === 'string' && opened.result.includes('Opened ') && opened.result.includes('http://localhost:4321')
      expect(`${call.action} opened: ${answered}`).toBe(`${call.action} opened: true`)
      expect(launched().at(-1)).toBe(subcommand)
    }

    expect(launched()).toEqual(['annotate', 'review', 'annotate-last'])
    expect(ran).toEqual([])
    expect(w.logs.filter((line) => line.startsWith('launch-guard: '))).toEqual(
      ['annotate', 'review', 'last'].flatMap((action) => [`launch-guard: held ${action}`, 'launch-guard: refused a start', `launch-guard: forgot ${action}`]),
    )
  })

  // The control: the same held calls with the mod alone (a person who has only the main plugin). Nothing of the mod
  // hears tool.run on any engine (no glob since #4752, an accepted cost on 2.1.326-2.1.328), so the call reaches the
  // tool itself: the tool's "no hook answered", the Bash command run as written. That is why the companion is
  // needed, and why the tests above prove it opened them.
  test('held by the guard, the mod alone: never opened at tool.run, on any engine', { plugins: fromRun(EARLY_RUN_GUARD) }, async ($: any, on: any) => {
    const w = world(on)
    const launches = () => w.runs.filter((argv) => argv[3] === 'plannotator-launch').length
    if (!raisesToolRun($)) return
    const ran: string[] = []
    on('tool.call', ($: any, e: any) => {
      ran.push(e.tool)
      return e.tool === 'Bash' ? { result: { stdout: 'the command ran', stderr: '', interrupted: false } } : { result: 'no hook answered this call' }
    })
    await $.session.start(SESSION)

    const opened = await $.tool.call({ tool: TOOL, action: 'annotate', target: 'notes.md' })
    const taken = await $.tool.call({ tool: 'Bash', command: 'plannotator annotate todo.md --gate' })
    const tool = typeof opened.result === 'string' && opened.result.includes('Opened notes.md')
    const bash = String(taken.result?.stdout ?? '').includes('Opened todo.md')
    expect(`the mod alone on ${CLAUDE_CODE_VERSION}: tool opened ${tool}, Bash opened ${bash}, launches ${launches()}, reached the tool ${ran.length}`).toBe(
      `the mod alone on ${CLAUDE_CODE_VERSION}: tool opened false, Bash opened false, launches 0, reached the tool 2`,
    )
  })

  // #4752 (reversing review M2's decision to keep the glob, owner, 2026-12-08). The engine picks a module's hooks for
  // an event by pattern, so a `tool.*` hook is in the chain of every tool.* event, and a guard that sends one past the
  // user tier makes Claude Code report that hook skipped there, matcher or not (as #2243 found for classic hooks).
  // The real guard does so with an organization's tools' tool.describe and tool.offer, so with the mod's old run glob
  // every session on a Team or Enterprise login printed "plannotator: its tool.offer hook was skipped" and "its
  // tool.describe hook was skipped". The probe shows the report still happens for a glob: a `tool.*` hook whose
  // matcher names a key the event lacks (`tool_use_id`). The mod has no glob now, and the companion's `tool.run` hook
  // is not in that chain, so neither is reported.
  const DESCRIBE_GUARD = {
    name: 'describe-standin',
    tier: 'prepend' as const,
    register(on: any) {
      on('tool.*', async ($: any, e: any, next: any) => {
        if (next.event !== 'tool.describe' && next.event !== 'tool.offer') return next(e)
        const result = await next.to(e, 'append')
        for (const link of next.trace) if (link.outcome === 'skipped') await $.ui.log(`passed by: ${link.plugin} ${next.event}`)
        return result
      })
    },
  }
  const MATCHER_PROBE = {
    name: 'matcher-probe',
    register(on: any) {
      on('tool.*', { tool: 'mcp__org_tools__lookup', tool_use_id: /^toolu_/ }, ($: any, e: any, next: any) => next(e))
    },
  }

  test("a guard that sends an organization tool's tool.describe past the user tier reports the probe's glob skipped, not the mod nor the companion", { plugins: [DESCRIBE_GUARD, MATCHER_PROBE, ...fromRun(COMPANION)] }, async ($: any, on: any) => {
    const w = world(on)
    // `$.tool.describe` is among the engine's own calls from 2.1.318 at the latest: there the case must run.
    const describes = typeof $.tool?.describe === 'function'
    if (CLAUDE_CODE_VERSION && atLeast(CLAUDE_CODE_VERSION, '2.1.318')) expect(`${CLAUDE_CODE_VERSION} raises tool.describe: ${describes}`).toBe(`${CLAUDE_CODE_VERSION} raises tool.describe: true`)
    if (!describes) return
    on('tool.describe', ($: any, e: any) => ({ description: e.description }))
    await $.session.start(SESSION)

    await $.tool.describe({ tool: 'mcp__org_tools__lookup', description: 'Looks a record up.', provider: { plugin: 'matcher-probe', tier: 'user' } })

    expect(w.logs.filter((line) => line.startsWith('passed by: ')).sort()).toEqual(['passed by: matcher-probe tool.describe'])
  })

  test("a guard that sends an organization tool's tool.offer past the user tier reports the probe's glob skipped, not the mod nor the companion", { plugins: [DESCRIBE_GUARD, MATCHER_PROBE, ...fromRun(COMPANION)] }, async ($: any, on: any) => {
    const w = world(on)
    // Engines without `$.tool.offer` cannot raise the event, so there is nothing to report.
    if (typeof $.tool?.offer !== 'function') return
    on('tool.offer', () => ({ isOffered: true }))
    await $.session.start(SESSION)

    await $.tool.offer({ tool: 'mcp__org_tools__lookup', provider: { plugin: 'matcher-probe', tier: 'user' } })

    expect(w.logs.filter((line) => line.startsWith('passed by: ')).sort()).toEqual(['passed by: matcher-probe tool.offer'])
  })
})

// What waits on the person where the session runs (hooks/mod/terminal-prompts.ts), for the Inbox's Agents list. The
// mod reads it only from hooks it has anyway (tool.call, the Bash-matched tool.check, the companion's run hand-over),
// never with a wildcard or a hook on another tool's permission (an engine refuses two matcherless `tool.*` hooks, and
// a hook there changes how other tools' prompts behave). The failures this guards on each engine of test.yml's
// matrix: a question's answer, a Bash call's result or a Bash verdict reaching the caller changed (the mod only
// watches).
describe('watching for prompts where the session runs', () => {
  test("an AskUserQuestion answer, a Bash result and a Bash ask verdict reach the caller unchanged", async ($: any, on: any) => {
    world(on)
    const called: string[] = []
    // An ask for one command only (the call below is another): a Bash prompt as the session would raise it.
    on('tool.check', ($: any, e: any, next: any) => (e.input?.command === 'rm -rf build' ? { decision: 'ask', reason: 'beneath' } : next(e)))
    on('tool.call', ($: any, e: any) => {
      called.push(e.tool)
      return e.tool === 'AskUserQuestion' ? { result: { answers: { 'Which database?': 'Postgres' } } } : { result: `ran ${e.command}` }
    })
    await $.session.start(SESSION)
    const asked = await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which database?' }] })
    expect(asked.result).toEqual({ answers: { 'Which database?': 'Postgres' } })
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm run build' })
    expect(ran.result).toBe('ran npm run build')
    expect(called).toEqual(['AskUserQuestion', 'Bash'])
    const verdict = await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' } })
    expect([verdict.decision, verdict.reason]).toEqual(['ask', 'beneath'])
  })
})

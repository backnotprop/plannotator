import { describe, expect, test } from 'bun:test'
import { PromptDropped, submitOrThrow } from './host'
import { COMMANDS, INBOX_COMMAND } from './launch'
import { PLAN_TOOL } from './plan'
import { register } from './register'

/** Every `on(...)` the module makes, as written: the event, then the matcher when there is one. */
function registrations(): { event: string; matcher: unknown }[] {
  const out: { event: string; matcher: unknown }[] = []
  register((event: string, ...args: unknown[]) => {
    out.push({ event, matcher: args.length > 1 ? args[0] : undefined })
  })
  return out
}

// #1740: Claude Code shows a command's answer under the name of every plugin
// hooking `command.run`, so an unmatched hook here labeled other plugins'
// commands `<plugin>+plannotator: …`. A matcher that misses one of ours brings
// back the blocking skill for that command instead (the hook never runs).
describe('command.run registration', () => {
  test('is matched on exactly the commands the mod answers, and the two that change a session name', () => {
    const hooks = registrations().filter((hook) => hook.event === 'command.run')

    expect(hooks).toHaveLength(2)
    const matched = hooks.map((hook) => {
      const matcher = hook.matcher as { command?: unknown } | undefined
      expect(Array.isArray(matcher?.command)).toBe(true)
      return [...(matcher?.command as string[])].sort()
    })
    expect(matched).toContainEqual([...Object.keys(COMMANDS), INBOX_COMMAND.name].sort())
    expect(matched).toContainEqual(['clear', 'rename'])
    expect(Object.keys(COMMANDS).sort()).toEqual(['plannotator-annotate', 'plannotator-last', 'plannotator-review'])
    expect(INBOX_COMMAND.name).toBe('plannotator-inbox')
  })
})

// #2243: a classic hook cc-plugin-sec-default sends past the mod is a "hook was
// skipped" line every session on a guarded account. The session name must never
// bring these two back (owner's decision on #2450).
describe('no classic hook for the session name', () => {
  test('classic.PermissionRequest is the only classic event the mod hooks', () => {
    const events = registrations().map((hook) => hook.event)

    expect(new Set(events.filter((event) => event.startsWith('classic.')))).toEqual(new Set(['classic.PermissionRequest']))
  })
})

// #2159: a guard plugin seated above the mod (cc-plugin-sec-default) sends
// classic.PermissionRequest past it, and the engine prints "its
// classic.PermissionRequest hook was skipped" for every event the hook is
// selected for. Unmatched, that was the first permission prompt of any tool in
// every session. Matched on ExitPlanMode, the engine selects it for plan
// approvals alone, which the approval record plan.ts writes answers; the one
// other is matched on Bash in bypass mode, for the removal prompts the
// CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS variable waives
// (skip-rm-prompts.ts). #4051: matched on Bash alone, it was selected for every
// Bash permission prompt, the most common one, and the line came back.
describe('classic.PermissionRequest registration', () => {
  const hooks = () => registrations().filter((hook) => hook.event === 'classic.PermissionRequest')
  /** The hooks the engine selects for a prompt: those whose every matcher key equals the prompt's. */
  const selectedFor = (prompt: Record<string, unknown>) =>
    hooks().filter((hook) => Object.entries((hook.matcher ?? {}) as Record<string, unknown>).every(([key, want]) => prompt[key] === want))

  test('a Bash permission prompt outside bypass mode selects none of them', () => {
    for (const permission_mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', undefined]) {
      expect(selectedFor({ tool_name: 'Bash', permission_mode, tool_input: { command: 'npm test' } })).toEqual([])
      expect(selectedFor({ tool_name: 'Read', permission_mode, tool_input: { file_path: '/work/a.ts' } })).toEqual([])
    }
  })

  test('a plan approval selects the plan hook in every mode; a removal prompt in bypass mode selects the Bash one', () => {
    for (const permission_mode of ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', undefined]) {
      expect(selectedFor({ tool_name: PLAN_TOOL, permission_mode, tool_input: { plan: '# Plan' } }).map((hook) => hook.matcher)).toEqual([{ tool_name: PLAN_TOOL }])
    }
    expect(selectedFor({ tool_name: 'Bash', permission_mode: 'bypassPermissions', tool_input: { command: 'rm -rf logs/*' } })).toHaveLength(1)
    expect(PLAN_TOOL).toBe('ExitPlanMode')
  })

  test('no classic.* glob or wildcard hook selects other tools\' permission prompts', () => {
    const hooks = registrations()

    // The one glob is `tool.*`, the mod's tool.run hook (early-run.ts: an engine before 2.1.326 refuses a module
    // naming tool.run), matched on Bash and the mod's own tool; never a classic event.
    expect(hooks.map((hook) => hook.event).filter((event) => event === '*' || event.startsWith('!') || (event.endsWith('.*') && event !== 'tool.*'))).toEqual([])
    expect(hooks.filter((hook) => hook.event === 'tool.*').map((hook) => Array.isArray((hook.matcher as { tool?: unknown } | undefined)?.tool))).toEqual([true])
  })
})

// The owner's report: Claude Code's `$.prompt.submit` RESOLVES `{ drop: <reason> }` for a prompt it refuses
// (after the person stopped the session, until someone types). Read as a turn that started, an Inbox reply was
// marked delivered and never went in. register.ts's `submit` is `submitOrThrow(() => $.prompt.submit({ text }))`.
describe("the submit adapter reads $.prompt.submit's answer", () => {
  const STOPPED = 'the session was stopped and nobody has sent input since'

  test('a drop rejects with PromptDropped, carrying the reason, whatever the reason', async () => {
    for (const reason of [STOPPED, 'plugin input is held', '']) {
      const error = await submitOrThrow(async () => ({ drop: reason })).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(PromptDropped)
      expect((error as PromptDropped).reason).toBe(reason)
    }
  })

  test('a drop that is not a string is a refusal too, with no words of its own', async () => {
    for (const drop of [true, { reason: 'held' }, 1]) {
      const error = await submitOrThrow(async () => ({ drop })).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(PromptDropped)
      expect((error as PromptDropped).reason).toBe('')
    }
  })

  test('a prompt that went in resolves, whatever the engine answered with', async () => {
    for (const answer of [undefined, null, {}, { text: 'x' }, { drop: undefined }, { drop: null }, { drop: false }]) await expect(submitOrThrow(async () => answer)).resolves.toBeUndefined()
  })

  test('a real failure keeps its own error', async () => {
    const failure = new Error('$.prompt.submit takes text alone')
    const error = await submitOrThrow(async () => Promise.reject(failure)).catch((caught: unknown) => caught)

    expect(error).toBe(failure)
    expect(error).not.toBeInstanceOf(PromptDropped)
  })
})

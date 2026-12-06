import { describe, expect, test } from 'bun:test'
import { AGENT_TOOL_DEFAULTS, AUTO_RELOAD_DEFAULT, INBOX_TOOL_DEFAULTS, resolveAgentTool, resolveAutoReload, resolveClaudeCodeMod, resolveInboxReminder, resolveInboxTool, resolvePlanApproval, resolvePlanReview } from '@plannotator/shared/config'
import { AGENT_TOOL_DEFAULT, INBOX_TOOL_DEFAULT, resolveAgentToolEnabled, resolveAutoReloadEnabled, resolveClaudeModEnabled, resolveInboxReminderEnabled, resolveInboxToolEnabled, resolvePlanApprovalNative, resolvePlanReviewEnabled } from './enabled'

// The mod cannot import packages/shared, so it mirrors resolveClaudeCodeMod.
// The failure this guards: the two drift, and the CLI docs/settings say the
// mod is off while the mod turns itself on (or the reverse).
describe('on/off knob', () => {
  const envs = [undefined, '', '1', 'true', 'ON', ' on ', '0', 'false', 'off', 'disabled', 'yes', 'garbage']
  const configs: unknown[] = [undefined, true, false, 'true', 'false', '1', '0', 'yes', 1, null]

  test('the mod and packages/shared resolve every combination the same way', () => {
    for (const env of envs) {
      for (const value of configs) {
        const config = value === undefined ? {} : { claudeCodeMod: value }
        const shared = resolveClaudeCodeMod(config as never, env === undefined ? {} : { PLANNOTATOR_CLAUDE_MOD: env })
        expect([env, value, resolveClaudeModEnabled(env, JSON.stringify(config))]).toEqual([env, value, shared])
      }
    }
  })

  // The owner's decision: on for everyone who has not opted out. A regression
  // here silently returns every user to the blocking flows.
  test('on by default: no setting, an empty or unrecognized env value, an unreadable config file', () => {
    expect(resolveClaudeModEnabled(undefined, null)).toBe(true)
    expect(resolveClaudeModEnabled('', '{}')).toBe(true)
    expect(resolveClaudeModEnabled('garbage', null)).toBe(true)
    expect(resolveClaudeModEnabled(undefined, '{ not json')).toBe(true)
    expect(resolveClaudeCodeMod({}, {})).toBe(true)
  })

  test('the opt-out: an off env value or claudeCodeMod false; the env wins over the file', () => {
    for (const off of ['0', 'false', 'off', 'disabled', ' OFF ']) expect(resolveClaudeModEnabled(off, null)).toBe(false)
    expect(resolveClaudeModEnabled(undefined, '{"claudeCodeMod":false}')).toBe(false)
    expect(resolveClaudeModEnabled(undefined, '{"claudeCodeMod":"0"}')).toBe(false)
    expect(resolveClaudeModEnabled('1', '{"claudeCodeMod":false}')).toBe(true)
    expect(resolveClaudeModEnabled('0', '{"claudeCodeMod":true}')).toBe(false)
  })
})

// Same mirror for the `plannotator` tool switch: the failure is the mod
// registering the tool for a user who turned it off (or the reverse), or the
// owner flipping the default in one place only.
describe('agent tool switch', () => {
  const envs = [undefined, '', '1', 'true', 'ON', ' on ', '0', 'false', 'off', 'disabled', 'yes', 'garbage']
  const configs: unknown[] = [undefined, true, false, 'true', 'false', '1', '0', 'yes', 1, null]

  test('the mod and packages/shared resolve every combination the same way', () => {
    for (const env of envs) {
      for (const value of configs) {
        const config = value === undefined ? {} : { agentTool: value }
        const shared = resolveAgentTool(config as never, env === undefined ? {} : { PLANNOTATOR_AGENT_TOOL: env }, 'claude-code')
        expect([env, value, resolveAgentToolEnabled(env, JSON.stringify(config))]).toEqual([env, value, shared])
      }
    }
    expect(resolveAgentToolEnabled(undefined, '{ not json')).toBe(resolveAgentTool({}, {}, 'claude-code'))
    expect(AGENT_TOOL_DEFAULT).toBe(AGENT_TOOL_DEFAULTS['claude-code'])
  })

  test('agentTool is its own key: it never reads claudeCodeMod, and the mod switch never reads agentTool', () => {
    expect(resolveAgentToolEnabled(undefined, '{"claudeCodeMod":false}')).toBe(AGENT_TOOL_DEFAULT)
    expect(resolveClaudeModEnabled(undefined, '{"agentTool":false}')).toBe(true)
  })
})

// Same mirror for plan review: the failure is the mod intercepting ExitPlanMode
// while the CLI hook passes it through (or the reverse), leaving no review or two.
describe('plan review switch', () => {
  const envs = [undefined, '', '1', 'true', 'ON', ' on ', '0', 'false', 'off', 'disabled', 'yes', 'garbage']
  const configs: unknown[] = [undefined, true, false, 'true', 'false', '1', '0', 'yes', 1, null]

  test('the mod and packages/shared resolve every combination the same way', () => {
    for (const env of envs) {
      for (const value of configs) {
        const config = value === undefined ? {} : { planReview: value }
        const shared = resolvePlanReview(config as never, env === undefined ? {} : { PLANNOTATOR_PLAN_REVIEW: env })
        expect([env, value, resolvePlanReviewEnabled(env, JSON.stringify(config))]).toEqual([env, value, shared])
      }
    }
    expect(resolvePlanReviewEnabled(undefined, '{ not json')).toBe(resolvePlanReview({}, {}))
  })

  test('on by default', () => {
    expect(resolvePlanReviewEnabled(undefined, null)).toBe(true)
    expect(resolvePlanReview({}, {})).toBe(true)
  })
})

// Same mirror for native plan approval (#4237): the failure is the mod passing
// an approved plan on to Claude Code's dialog while the CLI allows it (or
// the reverse), so the setting works in one half of the flow only.
describe('plan approval switch', () => {
  const envs = [undefined, '', 'native', ' NATIVE ', 'Native', 'plannotator', ' Plannotator ', '0', '1', 'true', 'off', 'garbage']
  const configs: unknown[] = [undefined, 'native', ' Native ', 'plannotator', 'PLANNOTATOR', '', 'dialog', true, false, 1, null, {}, []]

  test('the mod and packages/shared resolve every combination the same way', () => {
    for (const env of envs) {
      const processEnv = env === undefined ? {} : { PLANNOTATOR_PLAN_APPROVAL: env }
      for (const value of configs) {
        const config = value === undefined ? {} : { planApproval: value }
        const shared = resolvePlanApproval(config as never, processEnv) === 'native'
        expect([env, value, resolvePlanApprovalNative(env, JSON.stringify(config))]).toEqual([env, value, shared])
      }
      for (const text of [null, '', '{ not json']) {
        expect([env, text, resolvePlanApprovalNative(env, text)]).toEqual([env, text, resolvePlanApproval({}, processEnv) === 'native'])
      }
    }
  })

  test("off by default, and the env var wins over config.json either way", () => {
    expect(resolvePlanApprovalNative(undefined, null)).toBe(false)
    expect(resolvePlanApproval({}, {})).toBe('plannotator')
    expect(resolvePlanApprovalNative('native', JSON.stringify({ planApproval: 'plannotator' }))).toBe(true)
    expect(resolvePlanApprovalNative('plannotator', JSON.stringify({ planApproval: 'native' }))).toBe(false)
    // An unrecognized env value is unset: the file decides.
    expect(resolvePlanApprovalNative('garbage', JSON.stringify({ planApproval: 'native' }))).toBe(true)
  })
})

// Same mirror for auto reload: the failure is the mod running /reload-plugins
// for a user who turned it off with the key Pi already reads (or the reverse).
describe('auto reload switch', () => {
  const envs = [undefined, '', '1', 'true', 'ON', ' on ', '0', 'false', 'off', 'disabled', ' OFF ', 'False', 'yes', 'garbage']
  const configs: unknown[] = [undefined, true, false, 'true', 'false', '1', '0', 'TRUE', ' False ', 'yes', 1, 0, null, {}, []]

  test('the mod and packages/shared resolve every combination the same way', () => {
    for (const env of envs) {
      const processEnv = env === undefined ? {} : { PLANNOTATOR_AUTO_RELOAD: env }
      for (const value of configs) {
        const config = value === undefined ? {} : { autoReload: value }
        const shared = resolveAutoReload(config as never, processEnv)
        expect([env, value, resolveAutoReloadEnabled(env, JSON.stringify(config))]).toEqual([env, value, shared])
      }
      // An unreadable or broken config.json reads as none (packages/shared's loadConfig gives {}).
      for (const text of [null, '', '{ not json']) {
        expect([env, text, resolveAutoReloadEnabled(env, text)]).toEqual([env, text, resolveAutoReload({}, processEnv)])
      }
    }
    expect(resolveAutoReloadEnabled(undefined, null)).toBe(AUTO_RELOAD_DEFAULT)
  })
})

// Same mirror for the Inbox connection: the failure is the mod registering the
// plannotator_inbox tool for a user who turned it off (or the reverse).
describe('inbox tool switch', () => {
  const envs = [undefined, '', '1', 'true', 'ON', ' on ', '0', 'false', 'off', 'disabled', 'yes', 'garbage']
  const configs: unknown[] = [
    undefined, true, false, 'true', 'false', '1', '0', 'yes', 1, null,
    // One value per host, as the Inbox's Settings writes it.
    { 'claude-code': false }, { 'claude-code': true, pi: false }, { pi: true }, { 'claude-code': 'false' }, [],
  ]

  test('the mod and packages/shared resolve every combination the same way', () => {
    for (const env of envs) {
      for (const value of configs) {
        const config = value === undefined ? {} : { inboxTool: value }
        const shared = resolveInboxTool(config as never, env === undefined ? {} : { PLANNOTATOR_INBOX_TOOL: env }, 'claude-code')
        expect([env, value, resolveInboxToolEnabled(env, JSON.stringify(config))]).toEqual([env, value, shared])
      }
    }
    expect(resolveInboxToolEnabled(undefined, '{ not json')).toBe(resolveInboxTool({}, {}, 'claude-code'))
    expect(INBOX_TOOL_DEFAULT).toBe(INBOX_TOOL_DEFAULTS['claude-code'])
  })

  test('inboxTool is its own key: agentTool off leaves it on', () => {
    expect(resolveInboxToolEnabled(undefined, '{"agentTool":false}')).toBe(INBOX_TOOL_DEFAULT)
  })
})

// The reminder's mirror: the failure is the mod adding the session-start line
// for a user who turned it off, or to a session without the Inbox tool.
describe('inbox reminder switch', () => {
  const envs = [undefined, '', '1', 'off', '0', 'garbage']
  const tools: unknown[] = [undefined, true, false, { 'claude-code': false }, { pi: true }]
  const reminders: unknown[] = [undefined, true, false, 'false', '1', { 'claude-code': false }, { 'claude-code': true }, { pi: false }, [], null]

  test('the mod and packages/shared resolve every combination the same way', () => {
    for (const env of envs) {
      for (const tool of tools) {
        for (const reminder of reminders) {
          const config: Record<string, unknown> = {}
          if (tool !== undefined) config.inboxTool = tool
          if (reminder !== undefined) config.inboxReminder = reminder
          const shared = resolveInboxReminder(config as never, env === undefined ? {} : { PLANNOTATOR_INBOX_TOOL: env }, 'claude-code')
          expect([env, tool, reminder, resolveInboxReminderEnabled(env, JSON.stringify(config))]).toEqual([env, tool, reminder, shared])
        }
      }
    }
    expect(resolveInboxReminderEnabled(undefined, '{ not json')).toBe(resolveInboxReminder({}, {}, 'claude-code'))
  })

  test('never without the tool, whatever the reminder key says', () => {
    expect(resolveInboxReminderEnabled('0', '{"inboxReminder":true}')).toBe(false)
    expect(resolveInboxReminderEnabled(undefined, '{"inboxTool":false,"inboxReminder":true}')).toBe(false)
  })
})

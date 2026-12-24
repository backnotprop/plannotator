/**
 * The Claude Code commands this session offers in the Inbox's `/` list (INBOX_COMMANDS_POLL_FIELD), and how a `run`
 * one runs. `$.command.list()` labels bundled skills and local commands alike `builtin`, so each offered name is
 * listed here. A `run` command returns its text and never opens a panel.
 */
import type { InboxAgentCommand } from './inbox-contract'

/** Bundled skills the model starts with its Skill tool. */
export const CLAUDE_SKILL_COMMANDS: ReadonlySet<string> = new Set(['simplify', 'loop', 'init', 'security-review'])

/** Local commands the mod runs itself and reports the text of. */
export const CLAUDE_RUN_COMMANDS: ReadonlySet<string> = new Set(['compact', 'context', 'cost'])

/** A run Claude Code refused before it started (the person stopped the session, a host limit, a turn running). */
export class CommandHeld extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CommandHeld'
  }
}

const HELD_REASON = /\b(?:stop\w*|interrupt\w*|input|limit\w*|turns?|busy|queue\w*)\b/i

interface ListedCommand {
  name: string
  description?: string
  source?: string
}

function isListedCommand(value: unknown): value is ListedCommand {
  return !!value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string'
}

/** What `$.command.list()` gave, narrowed to the built-ins this session offers. */
export function claudeAgentCommands(listed: unknown): InboxAgentCommand[] {
  if (!Array.isArray(listed)) return []
  const out: InboxAgentCommand[] = []
  for (const entry of listed) {
    if (!isListedCommand(entry) || entry.source !== 'builtin') continue
    const kind = CLAUDE_RUN_COMMANDS.has(entry.name) ? 'run' : CLAUDE_SKILL_COMMANDS.has(entry.name) ? 'skill' : null
    if (kind) out.push({ name: entry.name, description: typeof entry.description === 'string' ? entry.description : '', kind })
  }
  return out
}

export interface ClaudeCommandEngine {
  command: { run(input: { command: string; args?: string }): Promise<{ text?: string; context?: readonly string[] } | null | undefined> }
  session: { compact(input?: { instructions?: string }): Promise<unknown> }
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Runs a `run` command and resolves its text. Rejects with `CommandHeld` when Claude Code refused it before it ran. */
export async function runClaudeCommand($: ClaudeCommandEngine, command: { name: string; args: string }): Promise<string> {
  if (!CLAUDE_RUN_COMMANDS.has(command.name)) throw new Error(`/${command.name} is not a command this session runs from the Inbox.`)
  try {
    if (command.name === 'compact') {
      const args = command.args.trim()
      const result = await $.session.compact(args ? { instructions: args } : {})
      const skipped = !!result && typeof result === 'object' && 'skip' in result && (result as { skip?: unknown }).skip
      return skipped ? 'A hook stopped the compaction. The conversation is unchanged.' : 'Compacted the conversation.'
    }
    const result = await $.command.run({ command: command.name, args: command.args })
    // An interactive session draws `/context` as a panel and returns its table only as the model's notes.
    const text = result?.text?.trim()
    if (text) return '```\n' + text + '\n```'
    return (result?.context ?? []).join('\n\n').trim() || `/${command.name} printed nothing.`
  } catch (error) {
    const reason = reasonOf(error)
    if (HELD_REASON.test(reason)) throw new CommandHeld(reason)
    throw error
  }
}

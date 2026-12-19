/**
 * A slash command the person sends through the Plannotator Inbox runs in the
 * session as if typed in the terminal: skills with `disable-model-invocation:
 * true` start too, with `$ARGUMENTS`, their `allowed-tools`, hooks and
 * `context: fork`. `InboxSlashCommands` holds it all; `InboxLink` (inbox.ts)
 * only calls it as it delivers and as turns start and end. The pure part below
 * it: which words are a command, which command they name, and the notes the
 * wake turn carries instead of the words.
 */

import type { Host } from './host'
import { inboxWakeCommand, type InboxReplyCommand } from './inbox-contract'

/** Command sources an Inbox message may run: skills, plugin commands, the person's own commands. Never built-ins or MCP prompts. */
const ALLOWED_SOURCES: readonly string[] = ['plugin', 'user']

export interface SlashLine {
  name: string
  args: string
}

/** A command as `$.command.list()` lists it. */
export interface ListedCommand {
  name: string
  source: string
}

/** A command to run, with its arguments: what `$.command.run` takes. */
export interface CommandRun {
  command: string
  args: string
}

export type ResolvedCommand ={ command: string } | { ambiguous: string[] } | null

/** One delivery's view of the session's commands, read once (`InboxSlashCommands.forDelivery`); every call is sync. */
export interface InboxSlashReader {
  /** It needs a turn of its own: it starts a command, which runs when that turn ends (`inboxTogether`'s `alone`). */
  alone(command: InboxReplyCommand): boolean
  /** The command as it goes in: a note in place of the words it runs, or the words with a note when the name is ambiguous. */
  worded(command: InboxReplyCommand): InboxReplyCommand
  /** The command it runs once its turn ends, or null. */
  runOf(command: InboxReplyCommand): CommandRun | null
}

const NO_SLASH: InboxSlashReader = { alone: () => false, worded: (command) => command, runOf: () => null }

/**
 * The person's slash commands from the Inbox, for one session (`InboxLink`): which waiting messages start one
 * (`forDelivery`), the ones whose note turn went in (`hold`), matched to their turn as it starts (`turnStarted`, by
 * the `(msg_…)` the wake's header carries), and run when that turn ends (`turnEnded`). `InboxLink` holds it; the
 * controller tells it as main turns start and end.
 */
export class InboxSlashCommands {
  /** By message id. More than one when a hand-over got stuck and the next went in. */
  private readonly runs = new Map<string, CommandRun & { marker: string; turnId: string | null }>()

  constructor(private readonly host: Pick<Host, 'listCommands' | 'runCommand' | 'toast' | 'debug'>) {}

  /** `$.command.list` read once for the delivery; a session that cannot run commands reads nothing and words nothing. */
  async forDelivery(): Promise<InboxSlashReader> {
    if (!this.host.runCommand || !this.host.listCommands) return NO_SLASH
    const listed = await this.host.listCommands().catch(() => [])
    const seen = new Map<InboxReplyCommand, { command: InboxReplyCommand; run: CommandRun | null }>()
    const of = (command: InboxReplyCommand) => {
      if (!seen.has(command)) seen.set(command, withSlashCommand(command, listed))
      return seen.get(command)!
    }
    return { alone: (command) => of(command).run !== null, worded: (command) => of(command).command, runOf: (command) => of(command).run }
  }

  /** The note turn of message `id` is going in: `run` runs when that turn ends. Null holds nothing. */
  hold(id: string, run: CommandRun | null): void {
    if (run) this.runs.set(id, { ...run, marker: `(${id})`, turnId: null })
  }

  /** No turn went in for `id` (a dropped or failed hand-over): nothing runs after it. */
  forget(id: string): void {
    this.runs.delete(id)
  }

  /** A main-loop turn started: a held command whose message it carries runs when it ends. */
  turnStarted(turnId: string, text: string): void {
    for (const run of this.runs.values()) if (run.turnId === null && text.includes(run.marker)) run.turnId = turnId
  }

  /** A main-loop turn ended: the command it announced runs, no longer held (`aborted`: a toast instead). */
  turnEnded(turnId: string, aborted: boolean): void {
    const entry = [...this.runs].find(([, held]) => held.turnId === turnId)
    if (!entry) return
    this.runs.delete(entry[0])
    this.run({ command: entry[1].command, args: entry[1].args }, aborted)
  }

  /**
   * Run the command its turn announced, as if typed (the engine queues it for idle). Not awaited: this runs inside
   * `turn.complete`, and the command's own turn must not wait on that hook. A stopped turn or a refused command: a toast.
   */
  private run(run: CommandRun, aborted: boolean): void {
    if (aborted) {
      this.host.toast(`Plannotator Inbox: /${run.command} did not run, because its turn was stopped. Send it again from the Inbox, or type it.`)
      return
    }
    if (!this.host.runCommand) return
    this.host.debug(`inbox: running /${run.command}`)
    void this.host.runCommand(run.command, run.args).catch((error) => {
      this.host.toast(`Plannotator Inbox: /${run.command} could not start (${error instanceof Error ? error.message : String(error)}).`)
    })
  }
}

/**
 * The command as it goes in, and the slash command it starts: the person's words start with `/name` and `name` is
 * one of this session's skills or plugin or user commands. Then the words make way for a one-line note, and the
 * command runs when that turn ends. A short name several commands end in keeps the words, with a note to ask which.
 * Anything else: the command as it came.
 */
function withSlashCommand(command: InboxReplyCommand, listed: readonly ListedCommand[]): { command: InboxReplyCommand; run: CommandRun | null } {
  const unchanged = { command, run: null }
  // `words_length`: the Inbox says where the person's words end (an older Inbox does not, and nothing runs).
  // One for a subagent that could not be handed to it is for this session to pass on, never to run itself.
  if (typeof command.words_length !== 'number' || command.reask || command.handoff || command.subagent) return unchanged
  // The still-open sentence the store wrote among the words goes, as the wake takes it out anyway.
  const wake = inboxWakeCommand(command)
  const end = command.words_length - (command.body.length - wake.body.length)
  if (end <= 0) return unchanged
  const words = wake.body.slice(0, end)
  const after = wake.body.slice(end).replace(/^\n+/, '')
  const slash = inboxSlashOf(words, listed)
  if (!slash) return unchanged
  if (slash.kind === 'ambiguous') {
    return { command: { ...wake, body: [words, ambiguousCommandNote(slash.name, slash.candidates), after].filter(Boolean).join('\n\n') }, run: null }
  }
  return {
    command: { ...wake, body: [commandStartsNote(slash.command), slash.rest, after].filter(Boolean).join('\n\n') },
    run: { command: slash.command, args: slash.args },
  }
}

/** The command the words start with: `/name` first, everything after it (later lines included) its arguments. */
export function parseSlashLine(words: string): SlashLine | null {
  const match = /^\s*\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?:[ \t]+|\n|$)([\s\S]*)$/.exec(words)
  if (!match) return null
  return { name: match[1] ?? '', args: (match[2] ?? '').trim() }
}

/**
 * The command `name` runs: an allowed command of that exact name, else (a
 * name without a plugin prefix) the one allowed command ending in `:name`.
 * Several: ambiguous. None: null, and the words go in as words.
 */
export function resolveCommand(name: string, listed: readonly ListedCommand[]): ResolvedCommand {
  const allowed = listed.filter((command) => ALLOWED_SOURCES.includes(command.source))
  if (allowed.some((command) => command.name === name)) return { command: name }
  if (name.includes(':')) return null
  const matches = [...new Set(allowed.filter((command) => command.name.endsWith(`:${name}`)).map((command) => command.name))].sort()
  if (matches.length === 1) return { command: matches[0]! }
  if (matches.length > 1) return { ambiguous: matches }
  return null
}

/** The note the wake turn carries in place of the person's command (clean-room tested: one line, no tool calls). */
export function commandStartsNote(command: string): string {
  return `[Plannotator Inbox: the person's /${command} runs as a slash command right after this turn, as if they typed it. Reply with one line saying it starts; no tool calls, no Inbox message now.]`
}

/** The note under the person's words when a short name fits several commands: none ran, Claude asks which. */
export function ambiguousCommandNote(name: string, candidates: readonly string[]): string {
  return `[Plannotator Inbox: /${name} matches several commands (${candidates.map((candidate) => `/${candidate}`).join(', ')}), so none ran. Ask the person in this Inbox thread which one they mean; they can send it again with the full name.]`
}

/**
 * The person's words as a command: `run` with its arguments and `rest`, what
 * of the words still goes in the wake turn (the composer's skills block
 * without the skill that runs); `ambiguous` for a short name several
 * commands end in; null when the words are not a command this session runs.
 */
export type InboxSlash = ({ kind: 'run'; rest: string } & CommandRun) |{ kind: 'ambiguous'; name: string; candidates: string[] }

export function inboxSlashOf(words: string, listed: readonly ListedCommand[]): InboxSlash | null {
  // The composer's block goes after the words (Skill references, inbox-compose.md): never part of the arguments.
  const split = splitSkillsBlock(words)
  const slash = parseSlashLine(split ? split.before : words)
  if (!slash) return null
  const resolved = resolveCommand(slash.name, listed)
  if (!resolved) return null
  if ('ambiguous' in resolved) return { kind: 'ambiguous', name: slash.name, candidates: resolved.ambiguous }
  // The block names the skill in full; the person may have typed its short name.
  const namesToDrop = new Set([slash.name, resolved.command])
  return { kind: 'run', command: resolved.command, args: slash.args, rest: split ? blockWithout(split.block, namesToDrop) : '' }
}

/**
 * The block without the skills in `names`: their list lines and their
 * instructions, which the command now carries itself. The Inbox's notes stay
 * (the grill-me note says where the interview asks). With no skill left, the
 * notes alone.
 */
function blockWithout(block: string, names: ReadonlySet<string>): string {
  const lines = block.split('\n').map((line) => line.replace(/\r$/, ''))
  const heading = lines[0] ?? ''
  const listed: string[] = []
  const sections: string[][] = []
  let open: { name: string; note: boolean; lines: string[] } | null = null
  for (const line of lines.slice(1)) {
    if (open) {
      open.lines.push(line)
      const end = (open.note ? NOTE_END_RE : END_RE).exec(line)
      if (end && end[1] === open.name) {
        if (open.note || !names.has(open.name)) sections.push(open.lines)
        open = null
      }
      continue
    }
    const item = LIST_LINE_RE.exec(line)
    if (item) {
      if (!names.has(item[1]!)) listed.push(line)
      continue
    }
    const begin = BEGIN_RE.exec(line)
    const note = NOTE_BEGIN_RE.exec(line)
    if (begin || note) open = { name: (begin ?? note)![1]!, note: !!note, lines: [line] }
  }
  const parts = [...(listed.length > 0 ? [[heading, ...listed].join('\n')] : []), ...sections.map((section) => section.join('\n'))]
  return parts.join('\n\n')
}

// --- A copy of the reader in packages/core/skill-reference-block.ts (a hooks module imports only its own folder).
// inbox-commands.test.ts fails when the two read a body differently.

const INBOX_HEADING_RE = /^\*\*Skills referenced\*\* \(the person is asking you to invoke these skills when acting on this (reply|message)\):$/
const LIST_LINE_RE = /^- `([^`\n]+)`(.*)$/
const BEGIN_RE = /^--- BEGIN SKILL INSTRUCTIONS: (.+) ---$/
const END_RE = /^--- END SKILL INSTRUCTIONS: (.+) ---$/
const NOTE_BEGIN_RE = /^--- BEGIN PLANNOTATOR NOTE: (.+) ---$/
const NOTE_END_RE = /^--- END PLANNOTATOR NOTE: (.+) ---$/

interface SkillReference {
  name: string
  humanOnly: boolean
  included: boolean
  bytes: number
}

interface SkillsSplit {
  before: string
  block: string
  subject: 'reply' | 'message'
  skills: SkillReference[]
}

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length

function readBlockTail(lines: readonly string[], from: number): SkillReference[] | null {
  const skills: SkillReference[] = []
  let i = from
  for (; i < lines.length; i++) {
    const match = LIST_LINE_RE.exec(lines[i]!)
    if (!match) break
    const note = match[2]!
    skills.push({
      name: match[1]!,
      humanOnly: note.includes('cannot be invoked by a model') || note.includes('human-invocation-only'),
      included: note.includes('its instructions are included below'),
      bytes: 0,
    })
  }
  if (skills.length === 0) return null
  const byName = new Map(skills.map((s) => [s.name, s]))
  const seen = new Set<string>()
  const noted = new Set<string>()
  let open: { name: string; start: number; note: boolean } | null = null
  for (; i < lines.length; i++) {
    const line = lines[i]!
    if (open) {
      const end = (open.note ? NOTE_END_RE : END_RE).exec(line)
      if (end && end[1] === open.name) {
        if (!open.note) byName.get(open.name)!.bytes = utf8Bytes(lines.slice(open.start, i + 1).join('\n'))
        open = null
      }
      continue
    }
    if (line.trim() === '') continue
    const note = NOTE_BEGIN_RE.exec(line)
    if (note && byName.has(note[1]!) && !noted.has(note[1]!)) {
      noted.add(note[1]!)
      open = { name: note[1]!, start: i, note: true }
      continue
    }
    const begin = BEGIN_RE.exec(line)
    if (!begin || !byName.get(begin[1]!)?.included || seen.has(begin[1]!)) return null
    seen.add(begin[1]!)
    open = { name: begin[1]!, start: i, note: false }
  }
  return open ? null : skills
}

/** The composer's skills block at the END of the person's words, or null (packages/core `splitInboxSkillsBlock`). */
export function splitSkillsBlock(body: string): SkillsSplit | null {
  const lines = body.split('\n').map((line) => line.replace(/\r$/, ''))
  for (let at = lines.length - 1; at >= 0; at--) {
    const heading = INBOX_HEADING_RE.exec(lines[at]!)
    if (!heading || (at > 0 && lines[at - 1]!.trim() !== '')) continue
    const skills = readBlockTail(lines, at + 1)
    if (!skills) continue
    return {
      before: lines.slice(0, at).join('\n').trimEnd(),
      block: lines.slice(at).join('\n').trimEnd(),
      subject: heading[1] as 'reply' | 'message',
      skills,
    }
  }
  return null
}

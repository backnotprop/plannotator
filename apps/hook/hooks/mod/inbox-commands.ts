/**
 * A slash command the person sends through the Plannotator Inbox runs in the
 * session as if typed in the terminal (`InboxLink.deliverNext` in inbox.ts):
 * skills with `disable-model-invocation: true` start too, with `$ARGUMENTS`,
 * their `allowed-tools`, hooks and `context: fork`. The pure part: which
 * words are a command, which command they name, and the notes the wake turn
 * carries instead of the words.
 */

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

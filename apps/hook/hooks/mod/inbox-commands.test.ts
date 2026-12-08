/**
 * A slash command the person sends through the Inbox runs in the session (inbox-commands.ts): which words are a
 * command, which command they name, and what the command gets as its arguments.
 */
import { describe, expect, test } from 'bun:test'
import { composeInboxSkillsBlock } from '../../../../packages/core/inbox-skills-compose'
import { INBOX_MESSAGE_SKILL_AUDIENCE, splitInboxSkillsBlock } from '../../../../packages/core/skill-reference-block'
import type { SkillCatalogEntry, SkillExportContent } from '../../../../packages/core/skill-references-render'
import { inboxSlashOf, parseSlashLine, resolveCommand, splitSkillsBlock } from './inbox-commands'

const LISTED = [
  { name: 'mattpocock-skills:implement', source: 'plugin' },
  { name: 'mattpocock-skills:implement-spec', source: 'plugin' },
  { name: 'radar', source: 'user' },
  { name: 'clear', source: 'builtin' },
  { name: 'compact', source: 'builtin' },
  { name: 'mcp-prompt', source: 'mcp' },
  { name: 'srv:summarize', source: 'mcp' },
]

describe('the slash line', () => {
  // Catches: later lines dropped from the arguments, or a command name cut at `:` or `-`.
  test('the first word is the name; everything after it, later lines included, is the arguments', () => {
    expect(parseSlashLine('/mattpocock-skills:implement 55\nKeep the old API.\n\nStop after step 1.')).toEqual({
      name: 'mattpocock-skills:implement',
      args: '55\nKeep the old API.\n\nStop after step 1.',
    })
    expect(parseSlashLine('/radar')).toEqual({ name: 'radar', args: '' })
    expect(parseSlashLine('/radar\ncheck mail')).toEqual({ name: 'radar', args: 'check mail' })
  })

  // Catches: a command started by words that only mention one, or by a path.
  test('words that do not start with a slash name are not a command', () => {
    expect(parseSlashLine('please run /implement 3')).toBeNull()
    expect(parseSlashLine('Answered 3 questions.\n\n## Answers to your questions')).toBeNull()
    expect(parseSlashLine('')).toBeNull()
    expect(parseSlashLine('/')).toBeNull()
    expect(parseSlashLine('//comment')).toBeNull()
  })
})

describe('which command a name runs', () => {
  // Catches: the person's own skills and plugin skills not found by their full name.
  test('an exact name of a plugin or user command runs that command', () => {
    expect(resolveCommand('radar', LISTED)).toEqual({ command: 'radar' })
    expect(resolveCommand('mattpocock-skills:implement', LISTED)).toEqual({ command: 'mattpocock-skills:implement' })
  })

  // Catches: the person having to type the plugin prefix; a prefix match (`implement` hitting `implement-spec`).
  test('a short name runs the one plugin command it ends', () => {
    expect(resolveCommand('implement', LISTED)).toEqual({ command: 'mattpocock-skills:implement' })
  })

  // Catches: the wrong one of two same-named skills started.
  test('a short name several plugins share runs nothing and names them all', () => {
    const listed = [...LISTED, { name: 'agentlake-skills:implement', source: 'plugin' }]
    expect(resolveCommand('implement', listed)).toEqual({ ambiguous: ['agentlake-skills:implement', 'mattpocock-skills:implement'] })
  })

  // Catches: a message from the Inbox resetting or reconfiguring the session (`/clear`, `/model`), or an MCP prompt run.
  test('built-ins, MCP prompts and unknown names never resolve', () => {
    expect(resolveCommand('clear', LISTED)).toBeNull()
    expect(resolveCommand('compact', LISTED)).toBeNull()
    expect(resolveCommand('mcp-prompt', LISTED)).toBeNull()
    expect(resolveCommand('summarize', LISTED)).toBeNull()
    expect(resolveCommand('home', LISTED)).toBeNull() // "/home/ml/x is broken" starts like a command
    expect(resolveCommand('other:implement', LISTED)).toBeNull()
  })
})

/** The block the Inbox's composer puts under the person's words when they pick skills (packages/core). */
function pickedBlock(refs: SkillCatalogEntry[]): string {
  const contents = new Map<string, SkillExportContent>(
    refs.filter((ref) => ref.humanOnly).map((ref) => [ref.name, { content: `# ${ref.name}\n\nSTEPS OF ${ref.name}`, truncated: false, dir: `/skills/${ref.name}`, path: `/skills/${ref.name}/SKILL.md` }]),
  )
  return composeInboxSkillsBlock(refs, contents, INBOX_MESSAGE_SKILL_AUDIENCE)
}

const GRILL: SkillCatalogEntry = { name: 'mattpocock-skills:grill-me', root: 'claude', humanOnly: true }
const WRITE: SkillCatalogEntry = { name: 'write-better', root: 'claude', humanOnly: false }
const TDD: SkillCatalogEntry = { name: 'mattpocock-skills:tdd', root: 'claude', humanOnly: true }
const SESSION = [
  { name: 'mattpocock-skills:grill-me', source: 'plugin' },
  { name: 'mattpocock-skills:tdd', source: 'plugin' },
  { name: 'mattpocock-skills:implement', source: 'plugin' },
  { name: 'agentlake-skills:implement', source: 'plugin' },
]

describe('a command picked in the composer, with the skills block under it', () => {
  // Catches: the whole inlined SKILL.md handed to the command as its arguments.
  test("the arguments are the person's words only", () => {
    const words = `/mattpocock-skills:grill-me the release plan\nfocus on rollback\n\n${pickedBlock([GRILL])}`
    expect(inboxSlashOf(words, SESSION)).toMatchObject({ kind: 'run', command: 'mattpocock-skills:grill-me', args: 'the release plan\nfocus on rollback' })
  })

  // Catches: the command's turn getting its own SKILL.md a second time, or the other picked skills lost.
  test("the run skill's instructions leave the wake; other picked skills and the Inbox's note stay", () => {
    const slash = inboxSlashOf(`/mattpocock-skills:grill-me the plan\n\n${pickedBlock([GRILL, WRITE, TDD])}`, SESSION)
    if (slash?.kind !== 'run') throw new Error('expected a run')
    expect(slash.rest).not.toContain('STEPS OF mattpocock-skills:grill-me')
    expect(slash.rest).not.toContain('`mattpocock-skills:grill-me` (cannot')
    expect(slash.rest).toContain('- `write-better`')
    expect(slash.rest).toContain('STEPS OF mattpocock-skills:tdd')
    // The grill-me note (packages/core/grill-me.ts) says where the interview asks: still true for the command's turn.
    expect(slash.rest).toContain('BEGIN PLANNOTATOR NOTE: mattpocock-skills:grill-me')
  })

  // Catches: an empty heading left behind when the run skill was the only one picked.
  test('the run skill alone: nothing of the block stays', () => {
    expect(inboxSlashOf(`/mattpocock-skills:tdd add parsing\n\n${pickedBlock([TDD])}`, SESSION)).toEqual({ kind: 'run', command: 'mattpocock-skills:tdd', args: 'add parsing', rest: '' })
  })

  // Catches: a short name (the block says the full name) keeping its SKILL.md in the wake.
  test('a short name drops the full-named skill it ran', () => {
    const slash = inboxSlashOf(`/tdd add parsing\n\n${pickedBlock([TDD, WRITE])}`, SESSION)
    if (slash?.kind !== 'run') throw new Error('expected a run')
    expect(slash.rest).not.toContain('STEPS OF mattpocock-skills:tdd')
    expect(slash.rest).toContain('- `write-better`')
  })

  // Catches: one of two same-named skills started on a guess.
  test('an ambiguous short name runs nothing and names every candidate', () => {
    expect(inboxSlashOf('/implement 55', SESSION)).toEqual({ kind: 'ambiguous', name: 'implement', candidates: ['agentlake-skills:implement', 'mattpocock-skills:implement'] })
  })

  // Catches: a picked skill that is not a command of this session (an Inbox built-in like /swarm) swallowing the words.
  test('a name the session cannot run is no command', () => {
    expect(inboxSlashOf('/swarm build the thing', SESSION)).toBeNull()
  })
})

describe('the mod reads the skills block as packages/core does (the mod cannot import it)', () => {
  // Catches: the mod's copy of splitInboxSkillsBlock drifting from the Inbox's.
  test.each([
    ['a block', `/x go\n\n${pickedBlock([GRILL, WRITE, TDD])}`],
    ['no block', '/x go'],
    ['words after the block', `/x go\n\n${pickedBlock([TDD])}\n\nmore words`],
    ['a heading in the words', '**Skills referenced** (the person is asking you to invoke these skills when acting on this reply):\n- `a`\n\nbut then more'],
    ['an unclosed section', `/x\n\n${pickedBlock([TDD]).replace(/--- END SKILL INSTRUCTIONS.*$/m, '')}`],
  ])('%s', (_name, body) => {
    expect(splitSkillsBlock(body)).toEqual(splitInboxSkillsBlock(body))
  })
})

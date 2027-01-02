import { describe, expect, test } from 'bun:test'
import {
  parsePlannotatorToolInput,
  plannotatorCommandToToolInput,
  plannotatorToolArgs,
  plannotatorToolDescription,
  plannotatorToolInputSchema,
  PLANNOTATOR_TOOL_DESCRIPTION,
  PLANNOTATOR_TOOL_INPUT_SCHEMA,
  PLANNOTATOR_TOOL_MAX_TEXT,
  PLANNOTATOR_TOOL_TAILSCALE_DESCRIPTION,
  PLANNOTATOR_TOOL_TAILSCALE_INPUT_SCHEMA,
} from './plannotator-tool'

// `title` is an opt-in of its own (the CLI's `--title`), taken only by a host
// that parses with `{ title: true }` (the Claude Code mod). Every other host
// must keep refusing it, and the host that opts in must register a schema
// that carries it and pass it to the CLI where the CLI reads it.

const MOD = { tailscale: true, title: true }

describe('without the title opt-in', () => {
  test('title is an unknown field and `--title` runs as written', () => {
    for (const options of [{}, { tailscale: true }]) {
      expect(parsePlannotatorToolInput({ action: 'annotate', target: 'notes.md', title: 'Spec' }, options)).toEqual({
        ok: false,
        error: 'Invalid plannotator call: unknown field "title".',
      })
      expect(plannotatorCommandToToolInput('plannotator annotate x.md --title "Spec review" --json', options)).toBeNull()
    }
  })

  test('the composers give the existing schemas and descriptions, the same objects', () => {
    expect(plannotatorToolInputSchema()).toBe(PLANNOTATOR_TOOL_INPUT_SCHEMA)
    expect(plannotatorToolDescription()).toBe(PLANNOTATOR_TOOL_DESCRIPTION)
    expect(plannotatorToolInputSchema({ tailscale: true })).toBe(PLANNOTATOR_TOOL_TAILSCALE_INPUT_SCHEMA)
    expect(plannotatorToolDescription({ tailscale: true })).toBe(PLANNOTATOR_TOOL_TAILSCALE_DESCRIPTION)
  })
})

describe('the title opt-in', () => {
  const parse = (value: unknown) => parsePlannotatorToolInput(value, MOD)
  const args = (value: unknown) => {
    const parsed = parse(value)
    if (!parsed.ok) throw new Error(parsed.error)
    return plannotatorToolArgs(parsed.input)
  }
  const refused = (error: string) => ({ ok: false, error: `Invalid plannotator call: ${error}.` })

  test('the schema adds exactly a string title; the description does not change and fits the cap', () => {
    const schema = plannotatorToolInputSchema(MOD)
    const { title, ...rest } = schema.properties as typeof schema.properties & { title: { type: string } }
    expect(title.type).toBe('string')
    expect(rest).toEqual(PLANNOTATOR_TOOL_TAILSCALE_INPUT_SCHEMA.properties)
    expect(schema.additionalProperties).toBe(false)
    expect(schema.required).toEqual(['action'])
    expect(plannotatorToolDescription(MOD)).toBe(PLANNOTATOR_TOOL_TAILSCALE_DESCRIPTION)
    // Claude Code cuts an MCP tool description at 2,048 characters.
    expect(plannotatorToolDescription(MOD).length).toBeLessThan(2048)
    // Title alone adds it to the plain schema.
    const { title: alone, ...plain } = plannotatorToolInputSchema({ title: true }).properties as typeof PLANNOTATOR_TOOL_INPUT_SCHEMA.properties & { title: unknown }
    expect(alone).toEqual(title)
    expect(plain).toEqual(PLANNOTATOR_TOOL_INPUT_SCHEMA.properties)
  })

  test('annotate, review and last pass --title where the CLI reads it', () => {
    expect(args({ action: 'annotate', target: 'notes.md', title: 'Spec: notes' })).toEqual(['notes.md', '--title', 'Spec: notes'])
    expect(args({ action: 'annotate', target: 'notes.md', gate: true, options: { markdown: true }, title: 'T', tailscale: true })).toEqual([
      'notes.md', '--gate', '--markdown', '--title', 'T', '--tailscale',
    ])
    expect(args({ action: 'review', target: '../wt', title: 'PR 7' })).toEqual(['--title', 'PR 7', '../wt'])
    expect(args({ action: 'review', options: { base: 'main' }, title: 'PR 7', cloudflareAccess: true })).toEqual([
      '--base', 'main', '--cloudflare-access', '--title', 'PR 7',
    ])
    expect(args({ action: 'last', title: 'My reply' })).toEqual(['--title', 'My reply'])
    expect(args({ action: 'last', title: 'My reply', tailscale: true })).toEqual(['--title', 'My reply', '--tailscale'])
  })

  test('whitespace collapses and the ends are trimmed; nothing is cut', () => {
    expect(parse({ action: 'annotate', target: 'notes.md', title: '  a \n  b  ' })).toEqual({
      ok: true,
      input: { action: 'annotate', target: 'notes.md', title: 'a b' },
    })
    const long = 'x'.repeat(PLANNOTATOR_TOOL_MAX_TEXT)
    expect(parse({ action: 'last', title: long })).toEqual({ ok: true, input: { action: 'last', title: long } })
  })

  test('a blank title is no title, on any action', () => {
    for (const title of ['', '   ', '\n\t']) {
      expect(parse({ action: 'annotate', target: 'notes.md', title })).toEqual({ ok: true, input: { action: 'annotate', target: 'notes.md' } })
      expect(parse({ action: 'last', title })).toEqual({ ok: true, input: { action: 'last' } })
      expect(parse({ action: 'list', title })).toEqual({ ok: true, input: { action: 'list' } })
      expect(parse({ action: 'close', session: 'all', title })).toEqual({ ok: true, input: { action: 'close', session: 'all' } })
    }
    expect(parse({ action: 'list', title: null })).toEqual({ ok: true, input: { action: 'list' } })
  })

  test('a bad title is refused with a reason', () => {
    expect(parse({ action: 'list', title: 'x' })).toEqual(refused('title is for actions "annotate", "review" and "last" only'))
    expect(parse({ action: 'close', session: 'all', title: 'x' })).toEqual(refused('title is for actions "annotate", "review" and "last" only'))
    expect(parse({ action: 'annotate', target: 'notes.md', title: 7 })).toEqual(refused('title must be a string'))
    expect(parse({ action: 'annotate', target: 'notes.md', title: '--gate' })).toEqual(refused('title must not start with "--"'))
    expect(parse({ action: 'annotate', target: 'notes.md', title: '  --x' })).toEqual(refused('title must not start with "--"'))
    expect(parse({ action: 'review', title: 'a\u0000b' })).toEqual(refused('title must not contain control characters'))
    expect(parse({ action: 'review', title: 'a\u001bb' })).toEqual(refused('title must not contain control characters'))
    expect(parse({ action: 'last', title: 'x'.repeat(PLANNOTATOR_TOOL_MAX_TEXT + 1) })).toEqual(
      refused(`title is longer than ${PLANNOTATOR_TOOL_MAX_TEXT} characters`),
    )
    // One leading dash is a title, not a flag, to the CLI.
    expect(args({ action: 'last', title: '-draft' })).toEqual(['--title', '-draft'])
  })

  test('the shell take-over maps --title <text> to title', () => {
    expect(plannotatorCommandToToolInput('plannotator annotate x.md --title "Spec review" --json', MOD)).toEqual({
      action: 'annotate',
      target: 'x.md',
      title: 'Spec review',
    })
    expect(plannotatorCommandToToolInput("plannotator review --title 'PR 7' ../wt", MOD)).toEqual({ action: 'review', target: '../wt', title: 'PR 7' })
    expect(plannotatorCommandToToolInput('plannotator annotate-last --title Notes --tailscale', MOD)).toEqual({
      action: 'last',
      title: 'Notes',
      tailscale: true,
    })
    // The title's words are never targets.
    expect(plannotatorCommandToToolInput('plannotator annotate a.md --title "b.md c.md"', MOD)).toEqual({ action: 'annotate', target: 'a.md', title: 'b.md c.md' })
  })

  test('a --title the CLI would refuse runs as written', () => {
    expect(plannotatorCommandToToolInput('plannotator annotate x.md --title', MOD)).toBeNull()
    expect(plannotatorCommandToToolInput('plannotator annotate x.md --title --gate', MOD)).toBeNull()
    expect(plannotatorCommandToToolInput('plannotator annotate x.md --title a --title b', MOD)).toBeNull()
  })
})

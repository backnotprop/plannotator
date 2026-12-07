import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import {
  isOlderCliBundleRefusal,
  normalizePlannotatorSessionId,
  plannotatorBundleSubject,
  parsePlannotatorToolInput,
  preparePlannotatorToolPatchFile,
  plannotatorDecisionHeading,
  plannotatorDistinctSubjects,
  plannotatorSameTarget,
  plannotatorTargetSubject,
  plannotatorToolArgs,
  plannotatorToolCloseText,
  plannotatorToolListText,
  plannotatorToolOpenedText,
  PLANNOTATOR_TOOL_INPUT_SCHEMA,
} from './plannotator-tool'

function args(value: unknown): string[] {
  const parsed = parsePlannotatorToolInput(value)
  if (!parsed.ok) throw new Error(parsed.error)
  return plannotatorToolArgs(parsed.input)
}

function error(value: unknown): string {
  const parsed = parsePlannotatorToolInput(value)
  if (parsed.ok) throw new Error(`accepted ${JSON.stringify(value)}`)
  return parsed.error
}

describe('plannotator tool: arguments', () => {
  // The failure: a call maps to argv the slash command would not produce
  // (a lost flag, a target split in two, a flag order the CLI misreads).
  test('maps each action to the slash command words', () => {
    expect(args({ action: 'annotate', target: 'docs/my notes.md' })).toEqual(['docs/my notes.md'])
    expect(args({ action: 'annotate', target: 'spec.md', gate: true, options: { markdown: true } })).toEqual(['spec.md', '--gate', '--markdown'])
    expect(args({ action: 'review' })).toEqual([])
    expect(args({ action: 'review', target: 'https://github.com/o/r/pull/7' })).toEqual(['https://github.com/o/r/pull/7'])
    expect(args({ action: 'review', target: '../wt', options: { base: 'feature/part-1' } })).toEqual(['--base', 'feature/part-1', '../wt'])
    expect(args({ action: 'review', target: 'https://github.com/o/r/pull/7', options: { guide: '1796127932478-harbor' } })).toEqual(['--guide', '1796127932478-harbor', 'https://github.com/o/r/pull/7'])
    expect(args({ action: 'last' })).toEqual([])
  })

  test('a relative patch file is resolved and passed as one literal argument', async () => {
    const cwd = mkdtempSync(resolve(tmpdir(), 'plannotator-tool-patch-'))
    try {
      const patchFile = resolve(cwd, 'review patch.diff')
      writeFileSync(patchFile, 'diff --git a/test.txt b/test.txt\n')
      for (const [path, expected] of [['review patch.diff', patchFile], ['.', null], ['missing.diff', null]] as const) {
        const parsed = parsePlannotatorToolInput({ action: 'review', options: { patchFile: path } })
        if (!parsed.ok) throw new Error(parsed.error)
        const error = await preparePlannotatorToolPatchFile(parsed.input, name => {
          const file = resolve(cwd, name)
          return statSync(file, { throwIfNoEntry: false })?.isFile() ? file : null
        })
        if (expected) {
          expect(error).toBeUndefined()
          expect(plannotatorToolArgs(parsed.input)).toEqual(['--patch-file', expected])
        } else {
          expect(error).toContain('existing regular file')
        }
      }
    } finally {
      rmSync(cwd, { force: true, recursive: true })
    }
  })

  // #1907: a review's gate is the host's (deliver a bare Approve as a
  // message); passing --gate on would make a CLI older than `review --gate`
  // refuse the launch.
  test('a gated review is accepted and its gate is never passed to the CLI', () => {
    const parsed = parsePlannotatorToolInput({ action: 'review', gate: true, options: { base: 'main' } })
    expect(parsed).toEqual({ ok: true, input: { action: 'review', gate: true, options: { base: 'main' } } })
    expect(args({ action: 'review', gate: true, target: '../wt' })).toEqual(['../wt'])
  })

  test('false defaults a model fills in are ignored, not errors', () => {
    expect(args({ action: 'review', gate: false, options: { markdown: false } })).toEqual([])
    expect(args({ action: 'last', gate: false, options: {} })).toEqual([])
  })
})

describe('plannotator tool: strict validation', () => {
  test('refuses what the CLI would misread or the action does not take', () => {
    expect(error(null)).toContain('object')
    expect(error({ action: 'plan' })).toContain('action')
    expect(error({ action: 'annotate' })).toContain('needs a target')
    expect(error({ action: 'annotate', target: '--hook' })).toContain('"-"')
    expect(error({ action: 'annotate', target: 'a.md\nb.md' })).toContain('control')
    expect(error({ action: 'annotate', target: '  ' })).toContain('empty')
    expect(error({ action: 'last', target: 'x.md' })).toContain('no target')
    expect(error({ action: 'last', gate: true })).toContain('gate')
    expect(error({ action: 'annotate', target: 'a.md', options: { base: 'main' } })).toContain('options.base')
    expect(error({ action: 'review', options: { base: '-c' } })).toContain('"-"')
    expect(error({ action: 'review', options: { base: 'a b' } })).toContain('spaces')
    expect(error({ action: 'review', options: { markdown: true } })).toContain('options.markdown')
    expect(error({ action: 'annotate', target: 'a.md', options: { guide: 'g1' } })).toContain('options.guide')
    expect(error({ action: 'review', options: { guide: 7 } })).toContain('options.guide')
    expect(error({ action: 'review', options: { guide: '--json' } })).toContain('"-"')
    expect(error({ action: 'review', json: true })).toContain('unknown field')
    expect(error({ action: 'annotate', target: 'notes.md', options: { patchFile: 'review.diff' } })).toContain('options.patchFile')
    expect(error({ action: 'review', target: '.git', options: { patchFile: 'review.diff' } })).toContain('cannot be used with target')
    expect(error({ action: 'review', options: { base: 'main', patchFile: 'review.diff' } })).toContain('cannot be used with target or options.base')
    expect(error({ action: 'review', options: { patchFile: '--json' } })).toContain('"-"')
    expect(error({ action: 'review', options: { patchFile: 'a.diff\nb.diff' } })).toContain('control')
    expect(error({ action: 'review', options: { diffType: 'staged' } })).toContain('unknown option')
    expect(error({ action: 'annotate', target: 'a.md', gate: 'yes' })).toContain('gate')
  })

  test('the schema names exactly the fields the validator accepts', () => {
    expect(Object.keys(PLANNOTATOR_TOOL_INPUT_SCHEMA.properties).sort()).toEqual(['action', 'gate', 'options', 'session', 'target'])
    expect([...PLANNOTATOR_TOOL_INPUT_SCHEMA.properties.action.enum].sort()).toEqual(['annotate', 'close', 'last', 'list', 'review'])
    expect(Object.keys(PLANNOTATOR_TOOL_INPUT_SCHEMA.properties.options.properties).sort()).toEqual(['base', 'guide', 'markdown', 'patchFile'])
  })
})

// #2292: GitHub Copilot's Responses models treat the function as strict, so
// every property is required and the model fills each one it means to omit
// with an empty value. The failure: every call is refused ("takes no target")
// and the model repeats it, so the tool cannot be used on that route at all.
describe('plannotator tool: empty optional fields from a strict-schema model', () => {
  // The exact call from the report, sent 17 times in a row.
  const copilotList = { action: 'list', target: '', gate: false, options: { base: '', markdown: false }, session: '' }

  test('the reported Copilot list call is the plain list call', () => {
    expect(parsePlannotatorToolInput(copilotList)).toEqual({ ok: true, input: { action: 'list' } })
  })

  test('every action accepts its strict-schema shape, keeping only the fields it set', () => {
    const filled = { target: '', gate: false, options: { base: '', markdown: false }, session: '' }
    expect(parsePlannotatorToolInput({ ...filled, action: 'last' })).toEqual({ ok: true, input: { action: 'last' } })
    expect(parsePlannotatorToolInput({ ...filled, action: 'review' })).toEqual({ ok: true, input: { action: 'review' } })
    expect(parsePlannotatorToolInput({ ...filled, action: 'review', options: { base: 'main', markdown: false } })).toEqual({
      ok: true,
      input: { action: 'review', options: { base: 'main' } },
    })
    expect(parsePlannotatorToolInput({ ...filled, action: 'annotate', target: 'spec.md', gate: true })).toEqual({
      ok: true,
      input: { action: 'annotate', target: 'spec.md', gate: true },
    })
    expect(parsePlannotatorToolInput({ ...filled, action: 'close', session: 'pn-3f2a9c' })).toEqual({
      ok: true,
      input: { action: 'close', session: 'pn-3f2a9c' },
    })
  })

  test('null, an empty list and an empty object are absent too, at the top level and in options', () => {
    expect(parsePlannotatorToolInput({ action: 'list', target: null, gate: null, options: null, session: null })).toEqual({ ok: true, input: { action: 'list' } })
    expect(parsePlannotatorToolInput({ action: 'last', target: [], options: {} })).toEqual({ ok: true, input: { action: 'last' } })
    expect(parsePlannotatorToolInput({ action: 'annotate', target: 'a.md', options: { base: null, markdown: null } })).toEqual({
      ok: true,
      input: { action: 'annotate', target: 'a.md' },
    })
    const tailnet = parsePlannotatorToolInput({ action: 'list', tailscale: null, target: '' }, { tailscale: true })
    expect(tailnet).toEqual({ ok: true, input: { action: 'list' } })
  })

  // The failure: reading empty as absent loosens a required field, and an
  // empty annotate target or close session is accepted.
  test('a required field sent empty is still missing', () => {
    for (const empty of ['', null, []]) {
      expect(error({ ...copilotList, action: 'annotate', target: empty })).toContain('needs a target')
    }
    for (const empty of ['', null]) {
      expect(error({ ...copilotList, action: 'close', session: empty })).toContain('needs a session')
      expect(error({ ...copilotList, action: empty })).toContain('action must be')
    }
  })

  // The failure: the empty-value rule swallows a real value or an unknown
  // key, and a wrong call slips through instead of being refused.
  test('non-empty values are still checked strictly', () => {
    expect(error({ ...copilotList, target: 'x.md' })).toContain('no target')
    expect(error({ ...copilotList, session: 'pn-3f2a9c' })).toContain('session')
    expect(error({ ...copilotList, action: 'annotate', target: '  ' })).toContain('empty')
    expect(error({ ...copilotList, action: 'annotate', target: ['a.md', ''] })).toContain('target[1]')
    expect(error({ ...copilotList, options: { base: '', markdown: false, diffType: '' } })).toContain('unknown option "diffType"')
    expect(error({ ...copilotList, json: '' })).toContain('unknown field "json"')
    expect(error({ ...copilotList, tailscale: null })).toContain('unknown field "tailscale"')
    expect(error({ ...copilotList, options: 'none' })).toContain('options must be an object')
    expect(error({ ...copilotList, gate: 0 })).toContain('gate')
    expect(error({ ...copilotList, action: 'close', session: '  ' })).toContain('pn-3f2a9c')
  })
})

describe('plannotator tool v2: several targets', () => {
  // The failure: a list is re-split, reordered, or a list where it means
  // nothing (review) is silently flattened into one argument.
  test('annotate keeps the list in order, one argument per file, duplicates dropped', () => {
    expect(args({ action: 'annotate', target: ['spec.md', 'mock.html', 'notes.md'] })).toEqual(['spec.md', 'mock.html', 'notes.md'])
    expect(args({ action: 'annotate', target: ['b.md', 'a.md', 'b.md'], gate: true })).toEqual(['b.md', 'a.md', '--gate'])
  })

  // The failure: a bare list entry ("README") reaches the CLI as a word, the
  // CLI reads the list as prose, and a missing file silently narrows the
  // review to the files that exist.
  test('a bare list entry is passed as a path, so a missing one fails instead of being read as prose', () => {
    expect(args({ action: 'annotate', target: ['README', 'docs/a.md'] })).toEqual(['./README', 'docs/a.md'])
    expect(args({ action: 'annotate', target: 'README' })).toEqual(['README'])
  })

  test('a one-file list is the plain single-target call', () => {
    const parsed = parsePlannotatorToolInput({ action: 'annotate', target: ['notes.md', ' notes.md '] })
    expect(parsed.ok && parsed.input.target).toBe('notes.md')
  })

  test('refuses an empty list, a bad entry, and a list outside annotate', () => {
    expect(error({ action: 'annotate', target: [] })).toContain('needs a target')
    expect(error({ action: 'annotate', target: ['a.md', '--hook'] })).toContain('target[1]')
    expect(error({ action: 'annotate', target: ['a.md', 3] })).toContain('target[1]')
    expect(error({ action: 'review', target: ['a', 'b'] })).toContain('annotate')
  })
})

describe('plannotator tool: reviews of several files', () => {
  // The failure: a host cannot tell an older CLI's refusal of several paths
  // from the current CLI's own ambiguity error (a URL among the files), and
  // either tells the agent to update when it should fix its call, or the
  // reverse.
  test('an older CLI refusal is the ambiguity error without the bundle hint', () => {
    const older = 'Ambiguous annotate arguments: 2 of them each resolve to an existing target.\n  a.md -> /r/a.md\n  b.md -> /r/b.md\nRe-run with exactly one target: plannotator annotate <...>'
    expect(isOlderCliBundleRefusal(older)).toBe(true)
    expect(isOlderCliBundleRefusal(`${older}\nTo review several files together, pass only their paths: plannotator annotate a.md b.html`)).toBe(false)
    expect(isOlderCliBundleRefusal('File not found: a.md')).toBe(false)
  })

  test('a bundle is named by its count and first file names', () => {
    expect(plannotatorBundleSubject(['/r/spec.md', '/r/mock.html'])).toBe('2 files: spec.md, mock.html')
    expect(plannotatorBundleSubject(['a.md', 'docs/b.md', 'c\\d.md', 'e.md', 'f.md'])).toBe('5 files: a.md, b.md, d.md +2 more')
  })
})

describe('plannotator tool v2: list, close, reply', () => {
  test('list and close take no open fields; close needs a session id or "all"', () => {
    expect(args({ action: 'list' })).toEqual([])
    expect(error({ action: 'list', target: 'x.md' })).toContain('no target')
    expect(error({ action: 'list', session: 'pn-3f2a9c' })).toContain('session')
    expect(error({ action: 'close' })).toContain('needs a session')
    expect(error({ action: 'close', session: 'notes.md' })).toContain('pn-3f2a9c')
    expect(error({ action: 'close', session: 'pn-3f2a9c', gate: true })).toContain('gate')
    const all = parsePlannotatorToolInput({ action: 'close', session: 'ALL' })
    expect(all.ok && all.input.session).toBe('all')
    const one = parsePlannotatorToolInput({ action: 'close', session: ' PN-3F2A9C ' })
    expect(one.ok && one.input.session).toBe('pn-3f2a9c')
  })

  // `reply` was reserved for live comments and always errored; it is out of
  // the contract until the comment loop delivers single comments. A model
  // that still sends it gets a validation error, not a host-specific refusal.
  test('reply and its fields are not part of the contract', () => {
    expect(error({ action: 'reply', session: 'pn-3f2a9c', comment: 'c3', text: 'Done.' })).toContain('unknown field "comment"')
    expect(error({ action: 'reply', session: 'pn-3f2a9c' })).toContain('action must be')
    for (const field of ['comment', 'text', 'resolve']) {
      expect(error({ action: 'annotate', target: 'a.md', [field]: 'x' })).toContain(`unknown field "${field}"`)
    }
  })

  test('session ids normalize from what an agent may type', () => {
    expect(normalizePlannotatorSessionId('3F2A9C')).toBe('pn-3f2a9c')
    expect(normalizePlannotatorSessionId('pn-3f2a9')).toBeNull()
    expect(normalizePlannotatorSessionId('pn-3f2a9cz')).toBeNull()
  })
})

// The failure (a real report): two files named QUESTIONS.md, and a decision
// heading that named only the base name, so the agent acted on the other one.
describe('targets: every heading and opened text can name the full path', () => {
  test('a target follows the heading line; a bundle lists every file; no target keeps the old heading', () => {
    expect(plannotatorDecisionHeading('QUESTIONS.md', 'pn-3f2a9c', 'Approved', '/w/releases-2026-10-04/QUESTIONS.md')).toBe(
      'Plannotator: QUESTIONS.md (pn-3f2a9c) — Approved.\nTarget: /w/releases-2026-10-04/QUESTIONS.md',
    )
    expect(plannotatorDecisionHeading('2 files: a.md, b.md', 'pn-3f2a9c', 'Feedback', ['/w/a.md', '/w/b.md'])).toBe(
      'Plannotator: 2 files: a.md, b.md (pn-3f2a9c) — Feedback.\nTargets:\n- /w/a.md\n- /w/b.md',
    )
    expect(plannotatorDecisionHeading('notes.md', 'pn-3f2a9c', 'Approved', '')).toBe('Plannotator: notes.md (pn-3f2a9c) — Approved.')
    const opened = plannotatorToolOpenedText('QUESTIONS.md', 'http://localhost:1', true, 'pn-3f2a9c', '/w/r/QUESTIONS.md').split('\n')
    expect(opened.slice(0, 2)).toEqual(['Session: pn-3f2a9c', 'Target: /w/r/QUESTIONS.md'])
  })

  test('same-named open reviews of different files are told apart by the shortest distinct tail of their paths', () => {
    expect(
      plannotatorDistinctSubjects([
        { subject: 'QUESTIONS.md', target: '/w/releases-2026-10-04/QUESTIONS.md' },
        { subject: 'QUESTIONS.md', target: '/w/releases-2026-09-20/QUESTIONS.md' },
        { subject: 'notes.md', target: '/w/notes.md' },
        { subject: 'PR #3', target: 'https://github.com/o/r/pull/3' },
      ]),
    ).toEqual(['releases-2026-10-04/QUESTIONS.md', 'releases-2026-09-20/QUESTIONS.md', 'notes.md', 'PR #3'])
    // Parents with the same name: go up until the paths differ.
    expect(
      plannotatorDistinctSubjects([
        { subject: 'changes in web', target: '/a/app/web' },
        { subject: 'changes in web', target: '/b/app/web' },
      ]),
    ).toEqual(['changes in a/app/web', 'changes in b/app/web'])
    // The same file twice, or no target: nothing to tell apart.
    expect(
      plannotatorDistinctSubjects([
        { subject: 'QUESTIONS.md', target: '/w/QUESTIONS.md' },
        { subject: 'QUESTIONS.md', target: '/w/QUESTIONS.md/' },
        { subject: 'QUESTIONS.md' },
      ]),
    ).toEqual(['QUESTIONS.md', 'QUESTIONS.md', 'QUESTIONS.md'])
  })

  test('targets compare by entry, trailing separators ignored', () => {
    expect(plannotatorSameTarget('/w/a/', '/w/a')).toBe(true)
    expect(plannotatorSameTarget(['/w/a', '/w/b'], ['/w/a', '/w/b'])).toBe(true)
    expect(plannotatorSameTarget(['/w/a', '/w/b'], ['/w/b', '/w/a'])).toBe(false)
    expect(plannotatorSameTarget('/w/a', undefined)).toBe(false)
  })
})

describe('plannotator tool v2: texts name the session id', () => {
  // The failure: the agent cannot tie a decision message or a list line back
  // to the review it opened, so it cannot close the right one.
  test('opened text leads with the id; the decision heading carries it', () => {
    expect(plannotatorToolOpenedText('notes.md', 'http://localhost:1', false, 'pn-3f2a9c').split('\n')[0]).toBe('Session: pn-3f2a9c')
    expect(plannotatorToolOpenedText('notes.md', 'http://localhost:1', false)).not.toContain('Session:')
    expect(plannotatorDecisionHeading('notes.md', 'pn-3f2a9c', 'Feedback · 3 comments')).toBe('Plannotator: notes.md (pn-3f2a9c) — Feedback · 3 comments.')
    expect(plannotatorDecisionHeading('notes.md', undefined, 'Approved')).toBe('Plannotator: notes.md — Approved.')
  })

  test('list reports each review once with its unsent count, unknown when the server cannot say', () => {
    const text = plannotatorToolListText([
      { id: 'pn-aaaaaa', kind: 'annotate', subject: 'notes.md', url: 'http://localhost:1', ageMs: 5 * 60_000, state: 'open', unsent: 2 },
      { id: 'pn-bbbbbb', kind: 'plan', subject: 'Plan v1', ageMs: 0, state: 'starting', unsent: null },
    ])
    const lines = text.split('\n')
    expect(lines.filter((line) => line.startsWith('pn-aaaaaa'))[0]).toContain('unsent: 2')
    expect(lines.filter((line) => line.startsWith('pn-bbbbbb'))[0]).toContain('unsent: unknown')
    expect(text).toContain('5 min')
  })

  test('close reports the saved count per review and refuses plan reviews', () => {
    const text = plannotatorToolCloseText([
      { id: 'pn-aaaaaa', subject: 'notes.md', closed: true, unsent: 3 },
      { id: 'pn-bbbbbb', subject: 'Plan v2', closed: false, reason: 'plan' },
    ])
    expect(text).toContain('pn-aaaaaa')
    expect(text).toContain('3 unsent comments')
    expect(text).toMatch(/Not closed: Plan v2 \(pn-bbbbbb\)/)
  })
})

describe('plannotator tool: subjects from the target the CLI opened', () => {
  // The failure: a subject naming words the CLI dropped ("2 files: ., a.md")
  // or a full path where one line should carry only names.
  test('annotate: a file name, a URL host, or a bundle of file names', () => {
    expect(plannotatorTargetSubject('annotate', '/work/a.md')).toBe('a.md')
    expect(plannotatorTargetSubject('annotate', '/work/docs/')).toBe('docs')
    expect(plannotatorTargetSubject('annotate', 'https://example.com/page?q=1')).toBe('example.com')
    expect(plannotatorTargetSubject('annotate', ['/work/spec.md', '/work/ui/mock.html'])).toBe('2 files: spec.md, mock.html')
    expect(plannotatorTargetSubject('annotate', ['/work/only.md'])).toBe('only.md')
  })

  test('review: a pull request, or the reviewed directory', () => {
    expect(plannotatorTargetSubject('review', 'https://github.com/o/r/pull/12')).toBe('PR #12')
    expect(plannotatorTargetSubject('review', 'https://gitlab.com/g/r/-/merge_requests/7')).toBe('MR !7')
    expect(plannotatorTargetSubject('review', '/work/repo')).toBe('changes in repo')
  })

  test('nothing usable: null, so the host keeps its own subject', () => {
    expect(plannotatorTargetSubject('annotate', undefined)).toBeNull()
    expect(plannotatorTargetSubject('annotate', '  ')).toBeNull()
    expect(plannotatorTargetSubject('annotate', [])).toBeNull()
    expect(plannotatorTargetSubject('review', ['/a', '/b'])).toBeNull()
  })
})

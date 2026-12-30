/**
 * A branched conversation tells the Inbox which session it continues
 * (INBOX_CONTINUES_POLL_FIELD), so the person's reply to the old session id
 * reaches it. Claude Code writes `forkedFrom: { sessionId, messageUuid }` on
 * every row it copies into a branch's transcript. The failures these guard:
 * a branch that never names its source (its replies wait on the old id for
 * good); a conversation that is no branch naming one (it would take another
 * session's replies); message text that quotes such a row taken as one; a
 * transcript that is not there yet never looked for again; the transcript
 * read on every poll.
 *
 * A conversation handed over to a new session names nothing in its own
 * transcript: Claude Code ends the OLD transcript with
 * `{"type":"continued-in","sessionId":<old>,"continuedInSessionId":<new>}`.
 * The failures these guard: the new session never finding the one handed over
 * to it (the reported case); a line of hand-overs cut short; records that
 * point at each other looping; a broken or stale record taken for a
 * hand-over; a stranger's hand-over taken; the folder read on every poll.
 *
 * Real files and a real `/bin/sh` in a temp folder, and a memory host for the
 * poll: never the person's own ~/.claude, no Inbox. Every id is made up.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Host } from './host'
import {
  InboxLink,
  inboxRegistryPathOf,
  TRANSCRIPT_CONTINUED_IN_CHAIN_MAX,
  TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS,
  TRANSCRIPT_CONTINUED_IN_LOOKS_MAX,
  TRANSCRIPT_CONTINUED_IN_RETRY_MS,
  TRANSCRIPT_CONTINUED_IN_SCRIPT,
  TRANSCRIPT_HANDED_WATCH_MS,
  TRANSCRIPT_FORKED_FROM_RETRY_MS,
  TRANSCRIPT_TURN_AFTER,
  TranscriptContinuedIn,
  TranscriptForkedFrom,
  transcriptContinuedLineOf,
  transcriptFolderHandoversOf,
  transcriptFolderPassOf,
  transcriptForkedFromOf,
  transcriptHandedOverOf,
  transcriptHandoversOf,
  transcriptScanInputOf,
  effortLevelOf,
} from './inbox'
import type { InboxLinkOptions, TranscriptScanFile } from './inbox'
import { INBOX_BRIDGE_POLL_PATH, INBOX_CONTEXT_POLL_FIELD, INBOX_CONTEXT_SINCE_POLL_FIELD, INBOX_CONTINUES_POLL_FIELD, INBOX_EFFORT_POLL_FIELD, INBOX_HANDED_OVER_POLL_FIELD, INBOX_MODEL_POLL_FIELD } from './inbox-contract'
import { fakeHost } from './testing/fake-host'

const scratch = mkdtempSync(join(tmpdir(), 'plannotator-continues-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const OLD = '3f6c2a1e-6b1d-4c55-9a3e-0d1c2b3a4f5e'
const NEW = '9d2b7c40-1a5e-4f0b-8c3d-6e7f8a9b0c1d'
const line = (record: unknown) => `${JSON.stringify(record)}\n`
const copied = (text: string, from = OLD) =>
  line({ type: 'user', sessionId: NEW, message: { role: 'user', content: text }, uuid: 'u1', forkedFrom: { sessionId: from, messageUuid: 'u1' } })
const plain = (text: string) => line({ type: 'user', sessionId: NEW, message: { role: 'user', content: text }, uuid: 'u2' })

let fileCount = 0
const pathOf = () => join(scratch, `t${(fileCount += 1)}.jsonl`)

/** A host on real files and real processes, counting the shell reads. */
function realHost() {
  const state = { now: 1_000_000, runs: 0 }
  const host: Pick<Host, 'fileSize' | 'run' | 'now'> = {
    now: async () => state.now,
    fileSize: async (path) => {
      try {
        const stat = statSync(path)
        return stat.isFile() ? stat.size : null
      } catch {
        return null
      }
    },
    run: async (argv, init) => {
      state.runs += 1
      const child = Bun.spawnSync([...argv], { stdin: init?.stdin === undefined ? 'ignore' : new TextEncoder().encode(init.stdin), stdout: 'pipe', stderr: 'pipe' })
      return { exitCode: child.exitCode ?? 1, stdout: child.stdout.toString(), stderr: child.stderr.toString() }
    },
  }
  return { host, state }
}

/**
 * The oracle: what one read of each file's last `window` bytes finds, as the look did before it kept what it read
 * (#4393): the folder's 200 newest `.jsonl` files, newest first; each one's last 4 record lines in that window, each
 * after a `turn-after` line when a real turn follows it; 400 lines at most.
 */
function fullScanOf(dir: string, window: number) {
  const names = readdirSync(dir)
    .filter((name) => /^[A-Za-z0-9][A-Za-z0-9._-]*[.]jsonl$/.test(name))
    .map((name) => ({ name, time: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time || a.name.localeCompare(b.name))
    .slice(0, 200)
  const out: string[] = []
  for (const { name } of names) {
    const bytes = readFileSync(join(dir, name))
    const lines = bytes.subarray(Math.max(0, bytes.length - window)).toString('latin1').split('\n')
    if (lines.at(-1) === '') lines.pop()
    const records: { at: number; text: string }[] = []
    let last = -1
    lines.forEach((text, at) => {
      if (text.includes('"type":"continued-in"')) records.push({ at, text: text.slice(0, 1024) })
      else if (text.includes('"type":"user"') || text.includes('"type":"assistant"')) last = at
    })
    for (const { at, text } of records.slice(-4)) out.push(...(last > at ? [TRANSCRIPT_TURN_AFTER, text] : [text]))
  }
  return transcriptHandoversOf(out.slice(0, 400).join('\n'))
}

/** Looks over `dir` with TRANSCRIPT_CONTINUED_IN_SCRIPT, from what `known` holds, until one reads every file. */
function scanned(dir: string, window: number, options: { known?: Map<string, TranscriptScanFile>; budget?: number; env?: Record<string, string>; onPass?: (spent: number) => void } = {}) {
  let known = options.known ?? new Map<string, TranscriptScanFile>()
  const passes: { spent: number; complete: boolean }[] = []
  for (let i = 0; i < 50; i += 1) {
    const argv = ['/bin/sh', '-c', TRANSCRIPT_CONTINUED_IN_SCRIPT, 'continued-in', dir, String(window), '200', String(options.budget ?? 1 << 30), '30']
    const child = Bun.spawnSync(argv, { stdin: new TextEncoder().encode(transcriptScanInputOf(known)), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...options.env } })
    expect(child.exitCode).toBe(0)
    const pass = transcriptFolderPassOf(child.stdout.toString(), known)
    known = pass.files
    passes.push({ spent: pass.spent, complete: pass.complete })
    options.onPass?.(pass.spent)
    if (pass.complete) return { handovers: transcriptFolderHandoversOf(known, pass.order, window), known, passes }
  }
  throw new Error('no look read every file')
}

describe("the session a branch's transcript names", () => {
  test('a branch names the session its rows were copied from, read once', async () => {
    const path = pathOf()
    writeFileSync(path, line({ type: 'custom-title', customTitle: 'Runner', sessionId: NEW }) + copied('Which runner?') + copied('ARM.') + plain('Go on.'))
    const { host, state } = realHost()
    const from = new TranscriptForkedFrom(host, NEW, async () => [join(scratch, 'missing.jsonl'), path])
    expect(await from.read()).toEqual([OLD])
    expect(await from.read()).toEqual([OLD])
    expect(state.runs).toBe(1)
  })

  test('a conversation that is no branch names nothing, and is not read again', async () => {
    const path = pathOf()
    // Its text quotes a branch's row: inside a string the quotes are escaped, so it is not one.
    writeFileSync(path, plain('Hello.') + plain(`look at this row: ${copied('x')}`))
    const { host, state } = realHost()
    const from = new TranscriptForkedFrom(host, NEW, async () => [path])
    expect(await from.read()).toEqual([])
    state.now += 10 * 60_000
    expect(await from.read()).toEqual([])
    expect(state.runs).toBe(1)
  })

  test('a transcript that is not there yet is looked for again after a wait, never on every poll', async () => {
    const path = pathOf()
    const { host, state } = realHost()
    const from = new TranscriptForkedFrom(host, NEW, async () => [path])
    expect(await from.read()).toEqual([])
    writeFileSync(path, copied('Which runner?'))
    // Within the wait: not looked for.
    expect(await from.read()).toEqual([])
    expect(state.runs).toBe(0)
    state.now += TRANSCRIPT_FORKED_FROM_RETRY_MS
    expect(await from.read()).toEqual([OLD])
  })

  test('only a session id that is not its own counts', () => {
    expect(transcriptForkedFromOf(`"forkedFrom":{"sessionId":"${OLD}"\n`, NEW)).toBe(OLD)
    expect(transcriptForkedFromOf(`"forkedFrom":{"sessionId":"${NEW}"\n`, NEW)).toBeNull()
    expect(transcriptForkedFromOf('"forkedFrom":{"sessionId":""\n', NEW)).toBeNull()
    expect(transcriptForkedFromOf('', NEW)).toBeNull()
    expect(transcriptForkedFromOf('"forkedFrom":{"sessionId":"../../etc"\n', NEW)).toBeNull()
  })
})

describe('the sessions whose transcripts say they were continued in this one', () => {
  const A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const C = '33333333-cccc-4ccc-8ccc-cccccccccccc'
  const STRANGER = '44444444-dddd-4ddd-8ddd-dddddddddddd'
  const handover = (from: string, to: string) => line({ type: 'continued-in', timestamp: '2026-01-02T03:04:05.000Z', sessionId: from, continuedInSessionId: to })
  const turn = (sessionId: string, text: string) => line({ parentUuid: null, type: 'user', sessionId, message: { role: 'user', content: text }, uuid: 'u1' })
  const reply = (sessionId: string, text: string) =>
    line({ parentUuid: 'u1', type: 'assistant', sessionId, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' }, uuid: 'a1' })
  const compacted = (sessionId: string) =>
    line({ type: 'system', subtype: 'compact_boundary', sessionId, compactMetadata: { trigger: 'manual' } }) + turn(sessionId, 'This session continues an earlier conversation.')

  let folderCount = 0
  /** A project folder of transcripts, as Claude Code lays one out: `<session id>.jsonl` each. */
  function project(files: Record<string, string>): string {
    const dir = join(scratch, `project-${(folderCount += 1)}`)
    mkdirSync(dir)
    for (const [sessionId, text] of Object.entries(files)) writeFileSync(join(dir, `${sessionId}.jsonl`), text)
    return dir
  }
  const finder = (dir: string, sessionId: string) => {
    const { host, state } = realHost()
    return { state, found: new TranscriptContinuedIn(host, sessionId, async () => [join(dir, `${sessionId}.jsonl`)]) }
  }

  test('a session handed a conversation finds the old session, though its own transcript names nothing; read once', async () => {
    const dir = project({
      [A]: turn(A, 'Which runner?') + reply(A, 'ARM.') + handover(A, B),
      [B]: compacted(B),
      [STRANGER]: turn(STRANGER, 'Unrelated.') + reply(STRANGER, 'Yes.'),
    })
    const { found, state } = finder(dir, B)
    expect(await found.read()).toEqual([A])
    expect(state.runs).toBe(1)
    // No turn followed the record: Claude Code handed it over, so the Inbox may take it even while A still polls.
    expect(found.handedOver()).toEqual([A])
    // The folder is never looked over again; while A stays handed over, the next poll reads A's transcript once, and
    // after that each poll only looks at its size.
    for (let i = 0; i < 10; i += 1) {
      state.now += TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS
      expect(await found.read()).toEqual([A])
    }
    expect(state.runs).toBe(2)
    expect(found.handedOver()).toEqual([A])
    // The same transcript names no branch source: this case is found only through the old one.
    const { host } = realHost()
    expect(await new TranscriptForkedFrom(host, B, async () => [join(dir, `${B}.jsonl`)]).read()).toEqual([])
  })

  test('bookkeeping rows after the record change nothing', async () => {
    const dir = project({
      [A]: turn(A, 'Which runner?') + reply(A, 'ARM.') + handover(A, B) + line({ type: 'custom-title', customTitle: 'Runner', sessionId: A }) + line({ type: 'last-prompt', sessionId: A, lastPrompt: 'Which runner?' }),
      [B]: compacted(B),
    })
    const { found } = finder(dir, B)
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([A])
  })

  test('a line of two hand-overs is followed, nearest first', async () => {
    const dir = project({
      [A]: turn(A, 'One.') + reply(A, 'Two.') + handover(A, B),
      [B]: compacted(B) + reply(B, 'Three.') + handover(B, C),
      [C]: compacted(C),
    })
    const c = finder(dir, C).found
    expect(await c.read()).toEqual([B, A])
    expect(c.handedOver()).toEqual([B, A])
    expect(await finder(dir, B).found.read()).toEqual([A])
  })

  test('records that point at each other end the line and never name the session itself', async () => {
    const dir = project({
      [A]: turn(A, 'One.') + handover(A, B),
      [B]: turn(B, 'Two.') + handover(B, A),
      [C]: turn(C, 'Three.') + handover(C, C),
    })
    expect(await finder(dir, A).found.read()).toEqual([B])
    expect(await finder(dir, B).found.read()).toEqual([A])
    expect(transcriptContinuedLineOf([{ from: A, to: B }, { from: B, to: C }, { from: C, to: A }], A)).toEqual([C, B])
    // A long line stops at the most the poll takes.
    const long = Array.from({ length: 20 }, (_, i) => ({ from: `s${i + 1}`, to: `s${i}` }))
    expect(transcriptContinuedLineOf(long, 's0')).toEqual(Array.from({ length: TRANSCRIPT_CONTINUED_IN_CHAIN_MAX }, (_, i) => `s${i + 1}`))
  })

  test('a missing, cut or garbled record, and another session\'s, hand nothing over; looked for a few times at once, then now and then', async () => {
    const whole = handover(A, B)
    const dir = project({
      // No record at all.
      [A]: turn(A, 'One.') + reply(A, 'Two.'),
      // Cut short (the write did not finish).
      '55555555-eeee-4eee-8eee-eeeeeeeeeeee': turn(A, 'One.') + whole.slice(0, whole.length - 12),
      // Not JSON.
      '66666666-ffff-4fff-8fff-ffffffffffff': `{"type":"continued-in","sessionId":"${A}","continuedInSessionId":"${B}",,}\n`,
      // No id, an id that is no id, and its own id.
      '77777777-aaaa-4aaa-8aaa-000000000001': line({ type: 'continued-in', sessionId: A }) ,
      '77777777-aaaa-4aaa-8aaa-000000000002': line({ type: 'continued-in', sessionId: '../../etc', continuedInSessionId: B }),
      // A message that quotes such a record: inside a string the quotes are escaped.
      '77777777-aaaa-4aaa-8aaa-000000000003': reply(STRANGER, `the row was ${whole}`) ,
      // Another session's hand-over.
      '77777777-aaaa-4aaa-8aaa-000000000005': handover(STRANGER, C),
      [B]: compacted(B),
    })
    const { found, state } = finder(dir, B)
    expect(await found.read()).toEqual([])
    // Looked for again a few times (the record is written just after the new session starts)...
    for (let i = 1; i < TRANSCRIPT_CONTINUED_IN_LOOKS_MAX; i += 1) {
      state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS * 2 ** (i - 1)
      expect(await found.read()).toEqual([])
    }
    expect(state.runs).toBe(TRANSCRIPT_CONTINUED_IN_LOOKS_MAX)
    // ...then only every TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS, however often the session polls.
    for (let i = 0; i < 50; i += 1) {
      state.now += 1_000
      expect(await found.read()).toEqual([])
    }
    expect(state.runs).toBe(TRANSCRIPT_CONTINUED_IN_LOOKS_MAX)
    state.now += TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS
    expect(await found.read()).toEqual([])
    expect(state.runs).toBe(TRANSCRIPT_CONTINUED_IN_LOOKS_MAX + 1)
    // A record that turns up long after the session started is found at the next of those looks.
    writeFileSync(join(dir, `${A}.jsonl`), turn(A, 'One.') + handover(A, B))
    state.now += TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS
    expect(await found.read()).toEqual([A])
  })

  // An old transcript may go on growing after the hand-over (bookkeeping rows, or the person going back to it):
  // the record was looked for only in its last 8 KB, and one conversation could then be listed as two agents.
  test('a record deep in a large transcript is found', async () => {
    const later = (line({ type: 'system', subtype: 'informational', sessionId: A, content: 'x'.repeat(4_000) })).repeat(3_000)
    expect(later.length).toBeGreaterThan(12_000_000)
    const dir = project({ [A]: turn(A, 'One.') + reply(A, 'Two.') + handover(A, B) + later, [B]: compacted(B) })
    expect(await finder(dir, B).found.read()).toEqual([A])
  })

  test('real turns after the record do not undo it, but it is no hand-over: the person went back to the old session', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B) + turn(A, 'Back here.') + reply(A, 'Welcome back.'), [B]: compacted(B) })
    const { found, state } = finder(dir, B)
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([])
    // Nothing handed over: kept as found, never looked at again.
    state.now += TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS * 3
    expect(await found.read()).toEqual([A])
    expect(state.runs).toBe(1)
  })

  /** A finder whose shell runs are kept, to see what each read of a transcript was asked for. */
  const watcher = (dir: string, sessionId: string, fail?: (argv: readonly string[]) => boolean) => {
    const { host, state } = realHost()
    const runs: string[][] = []
    const run: Host['run'] = async (argv, init) => {
      runs.push([...argv])
      if (fail?.(argv)) return { exitCode: 124, stdout: '', stderr: '' }
      return host.run(argv, init)
    }
    return { state, runs, found: new TranscriptContinuedIn({ ...host, run }, sessionId, async () => [join(dir, `${sessionId}.jsonl`)]) }
  }

  test('the person going back to the old session ends its hand-over at the next poll, reading only what was appended, for good', async () => {
    const dir = project({ [A]: turn(A, 'One.') + reply(A, 'Two.') + handover(A, B), [B]: compacted(B) })
    const old = join(dir, `${A}.jsonl`)
    const { found, state, runs } = watcher(dir, B)
    expect(await found.read()).toEqual([A])
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    await found.read()
    const watching = runs.length
    // Bookkeeping rows after the record: read (the size changed), and it stands.
    appendFileSync(old, line({ type: 'custom-title', customTitle: 'Runner', sessionId: A }))
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([A])
    expect(runs.length).toBe(watching + 1)
    // Nothing changed: no read at all, however often it polls.
    for (let i = 0; i < 5; i += 1) {
      state.now += TRANSCRIPT_HANDED_WATCH_MS
      await found.read()
    }
    expect(runs.length).toBe(watching + 1)
    // The person types in the old session: the next poll ends it, even the one just before a delivery.
    const before = statSync(old).size
    appendFileSync(old, turn(A, 'Back here.') + reply(A, 'Welcome back.'))
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    expect(await found.read({ cached: true })).toEqual([A])
    expect(found.handedOver()).toEqual([])
    expect(runs.at(-1)).toContain(`+${before + 1}`)
    // Ended for good: the record alone again does not bring it back.
    writeFileSync(old, handover(A, B))
    state.now += TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([])
  })

  test('a turn just after the look that found the hand-over is still seen: the first read of the old transcript is whole', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B) })
    const { found, state } = watcher(dir, B)
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([A])
    appendFileSync(join(dir, `${A}.jsonl`), turn(A, 'Back here.'))
    // The poll just before a delivery never makes that first whole read; the next poll does.
    expect(await found.read({ cached: true })).toEqual([A])
    expect(found.handedOver()).toEqual([A])
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    await found.read()
    expect(found.handedOver()).toEqual([])
  })

  test('found after looks that failed, a hand-over still ends when the person goes back', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B) })
    let failures = 2
    const { found, state } = watcher(dir, B, (argv) => argv.includes(dir) && (failures -= 1) >= 0)
    expect(await found.read()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await found.read()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS * 2
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([A])
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    await found.read()
    expect(found.handedOver()).toEqual([A])
    appendFileSync(join(dir, `${A}.jsonl`), turn(A, 'Back here.'))
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    await found.read()
    expect(found.handedOver()).toEqual([])
  })

  test('handed on again to another session (a later record, no turn between): it is no longer this one\'s', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B), [C]: compacted(C) })
    const { found, state } = watcher(dir, B)
    expect(await found.read()).toEqual([A])
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    await found.read()
    expect(found.handedOver()).toEqual([A])
    appendFileSync(join(dir, `${A}.jsonl`), handover(A, C))
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    await found.read()
    expect(found.handedOver()).toEqual([])
    // Found together by a look: the later record wins, for both sessions.
    const both = project({ [A]: turn(A, 'One.') + handover(A, B) + handover(A, C), [B]: compacted(B), [C]: compacted(C) })
    const b = finder(both, B).found
    const c = finder(both, C).found
    expect([await b.read(), await c.read()]).toEqual([[A], [A]])
    expect([b.handedOver(), c.handedOver()]).toEqual([[], [A]])
  })

  test('one look at a time, and never one from the poll just before a delivery', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B) })
    const { found, state } = finder(dir, B)
    expect(await found.read({ cached: true })).toEqual([])
    expect(state.runs).toBe(0)
    const both = await Promise.all([found.read(), found.read()])
    expect(state.runs).toBe(1)
    expect(both).toContainEqual([A])
  })

  test('an old transcript that is not where the look found its record ends the hand-over (the old id keeps its own)', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B) })
    const { found, state } = finder(dir, B)
    expect(await found.read()).toEqual([A])
    renameSync(join(dir, `${A}.jsonl`), join(dir, `${A}.moved`))
    state.now += TRANSCRIPT_HANDED_WATCH_MS
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([])
  })

  test('a line of three is followed through a middle session that went on after its hand-over', async () => {
    const D = '88888888-dddd-4ddd-8ddd-dddddddddddd'
    const dir = project({
      [A]: turn(A, 'One.') + handover(A, B),
      [B]: compacted(B) + handover(B, C) + turn(B, 'Still here.') + reply(B, 'Yes.'),
      [C]: compacted(C) + reply(C, 'Three.') + handover(C, D),
      [D]: compacted(D),
    })
    const d = finder(dir, D).found
    expect(await d.read()).toEqual([C, B, A])
    // B went on after it handed over to C: C is handed over, B is not, nor A behind it.
    expect(d.handedOver()).toEqual([C])
  })

  test('a session handed over twice names both; two sessions that just share a folder continue nothing', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B) + turn(A, 'Back.') + reply(A, 'Yes.') + handover(A, C), [B]: compacted(B), [C]: compacted(C) })
    const b = finder(dir, B).found
    const c = finder(dir, C).found
    expect(await b.read()).toEqual([A])
    expect(await c.read()).toEqual([A])
    // Only the later hand-over stands: the person went back to A after the first one.
    expect([b.handedOver(), c.handedOver()]).toEqual([[], [A]])
    const two = project({ [A]: turn(A, 'One.') + reply(A, 'Two.'), [B]: turn(B, 'Other window.') + reply(B, 'Yes.') })
    expect(await finder(two, A).found.read()).toEqual([])
    expect(await finder(two, B).found.read()).toEqual([])
  })

  test('a record written after the first look is found on a later one, never on every poll', async () => {
    const dir = project({ [A]: turn(A, 'One.') + reply(A, 'Two.'), [B]: compacted(B) })
    const { found, state } = finder(dir, B)
    expect(await found.read()).toEqual([])
    writeFileSync(join(dir, `${A}.jsonl`), turn(A, 'One.') + reply(A, 'Two.') + handover(A, B))
    expect(await found.read()).toEqual([])
    expect(state.runs).toBe(1)
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await found.read()).toEqual([A])
    expect(state.runs).toBe(2)
  })

  test('looks that run out of time lose nothing, and a fresh hand-over is still found at the next one', async () => {
    const dir = project({ [A]: turn(A, 'One.'), [B]: compacted(B) })
    const { host, state } = realHost()
    let timeouts = 2
    const found = new TranscriptContinuedIn({
      now: host.now,
      run: async (argv, init) => {
        if ((timeouts -= 1) >= 0) throw new Error('timed out')
        return host.run(argv, init)
      },
    }, B, async () => [join(dir, `${B}.jsonl`)])

    expect(await found.read()).toEqual([])
    writeFileSync(join(dir, `${A}.jsonl`), turn(A, 'One.') + handover(A, B))
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await found.read()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS * 2
    expect(await found.read()).toEqual([A])
  })

  test('the mark of a later turn belongs only to the record right after it', () => {
    const output = [TRANSCRIPT_TURN_AFTER, handover(A, B).trim(), TRANSCRIPT_TURN_AFTER, `{"type":"continued-in","sessionId":"${C}",,}`, handover(C, B).trim(), TRANSCRIPT_TURN_AFTER, ''].join('\n')
    expect(transcriptHandoversOf(output)).toEqual([{ from: A, to: B, wentBack: true }, { from: C, to: B }])
    // A line of two in which the nearer one went on: neither is handed over.
    expect(transcriptHandedOverOf([{ from: A, to: B }, { from: B, to: C, wentBack: true }], C, [B, A])).toEqual([])
  })

  test('the cap on what a look prints never keeps a record without the mark of the turn after it', () => {
    // 50 transcripts with 4 records each, every one followed by a turn (8 lines each), and a newer one with a single
    // record: 401 lines, so the cap of 400 cuts inside the oldest transcript's last pair.
    const dir = project({})
    for (let i = 0; i < 50; i += 1) {
      const from = `f${String(i).padStart(2, '0')}`
      writeFileSync(join(dir, `${from}.jsonl`), [1, 2, 3, 4].map((n) => handover(from, `t${n}`) + turn(from, 'Back.')).join(''))
      utimesSync(join(dir, `${from}.jsonl`), 1_000 + i, 1_000 + i)
    }
    writeFileSync(join(dir, 'newest.jsonl'), handover('newest', B))
    utimesSync(join(dir, 'newest.jsonl'), 5_000, 5_000)
    const found = scanned(dir, 4096).handovers
    expect(found).toEqual(fullScanOf(dir, 4096))
    expect(found[0]).toEqual({ from: 'newest', to: B })
    // Every record kept from a transcript with turns after its records says so; the cut one is dropped whole.
    expect(found.slice(1).every((record) => record.wentBack === true)).toBe(true)
    expect(found).toHaveLength(1 + 49 * 4 + 3)
  })

  // #4393: a look keeps what it read and reads only what changed. Whatever happened to the files in between, what it
  // finds must be what one read of every file's window finds.
  test('what each look finds is what one read of every file would find, however the files changed in between', () => {
    const W = 2048
    const dir = project({})
    let clock = 10_000
    const at = (name: string, time = (clock += 10)) => utimesSync(join(dir, `${name}.jsonl`), time, time)
    const put = (name: string, text: string) => {
      writeFileSync(join(dir, `${name}.jsonl`), text, 'latin1')
      at(name)
    }
    const add = (name: string, text: string) => {
      appendFileSync(join(dir, `${name}.jsonl`), text)
      at(name)
    }
    const rows = (s: string, n: number) => Array.from({ length: n }, (_, i) => line({ type: 'system', sessionId: s, content: `row ${i} ${'x'.repeat(150)}` })).join('')
    put('f1', rows('f1', 3) + handover('f1', B))
    put('f2', rows('f2', 20))
    put('f3', handover('f3', B) + turn('f3', 'Back.'))
    put('f4', [1, 2, 3, 4, 5].map((n) => handover('f4', `t${n}`)).join('') + rows('f4', 2))
    put('f6', rows('f6', 2))
    // Every file read in one look, and one file a look (the byte budget at its least).
    let wide = new Map<string, TranscriptScanFile>()
    let narrow = new Map<string, TranscriptScanFile>()
    const check = (step: string) => {
      const want = fullScanOf(dir, W)
      const one = scanned(dir, W, { known: wide })
      const many = scanned(dir, W, { known: narrow, budget: 1 })
      wide = one.known
      narrow = many.known
      expect({ step, found: one.handovers }).toEqual({ step, found: want })
      expect({ step, found: many.handovers }).toEqual({ step, found: want })
      return want
    }
    expect(check('first look').length).toBeGreaterThan(0)
    add('f1', rows('f1', 2))
    check('rows appended after a record')
    add('f1', turn('f1', 'Back here.'))
    check('a real turn appended after a record')
    add('f3', rows('f3', 20))
    check('a record pushed out of the window by later rows')
    const half = handover('f2', B)
    add('f2', half.slice(0, 30))
    check('a record half written (its type already there)')
    add('f2', half.slice(30))
    check('the rest of it written')
    const early = handover('f6', C)
    add('f6', early.slice(0, 10))
    check('a record cut before its type')
    add('f6', early.slice(10) + rows('f6', 1))
    check('the rest of it, and more rows')
    add('f4', handover('f4', 't6').trimEnd())
    check('a record as the last line, with no newline')
    add('f4', `\n${rows('f4', 1)}`)
    check('its newline written, and more rows')
    truncateSync(join(dir, 'f1.jsonl'), 200)
    at('f1')
    check('a transcript cut shorter')
    // Written again in place (the same file), past its old size: what was read before is gone.
    put('f2', rows('f2', 20) + handover('f2', C) + rows('f2', 1))
    check('cut and written again past its old size')
    // Another file of the same size and time put in its place.
    const f4 = join(dir, 'f4.jsonl')
    const { mtime } = statSync(f4)
    writeFileSync(join(dir, 'f4.tmp'), readFileSync(f4, 'latin1').replace('"t5"', '"t9"'), 'latin1')
    utimesSync(join(dir, 'f4.tmp'), mtime, mtime)
    renameSync(join(dir, 'f4.tmp'), f4)
    check('replaced by a file of the same size and time')
    // The same file written again at the same size, at another time.
    writeFileSync(f4, readFileSync(f4, 'latin1').replace('"t4"', '"t8"'), 'latin1')
    at('f4')
    check('rewritten at the same size')
    // A clock that went back: the file grew, its time is older than the last look saw.
    add('f1', handover('f1', C))
    at('f1', 5_000)
    check('grown, with a time from before')
    rmSync(join(dir, 'f2.jsonl'))
    put('f5', handover('f5', B))
    check('one gone, one new')
  })

  /** A `dd` in front of the real one: its big reads' bytes go to `log`; with `slow`, each big read first waits that long and notes it in `log.starts`. */
  function ddShim(slow?: string) {
    const bin = join(scratch, `bin-${(folderCount += 1)}`)
    mkdirSync(bin)
    const log = join(bin, 'log')
    writeFileSync(log, '')
    writeFileSync(join(bin, 'dd'), `#!/bin/sh\ncase " $* " in *" bs=65536 "*) ;; *) exec ${Bun.which('dd')} "$@" ;; esac\n${slow ? `echo start >> '${log}.starts'; sleep ${slow}\n` : ''}${Bun.which('dd')} "$@" | tee -a '${log}'\n`)
    chmodSync(join(bin, 'dd'), 0o755)
    const starts = () => {
      try {
        return readFileSync(`${log}.starts`, 'utf8').split('\n').filter(Boolean).length
      } catch {
        return 0
      }
    }
    return { env: { PATH: `${bin}:${process.env.PATH}` }, read: () => statSync(log).size, starts }
  }

  test('a look reads at most its byte budget, the newest files first, and an unchanged file not at all', () => {
    const W = 1024 * 1024
    const dir = project({})
    const body = line({ type: 'system', content: 'x'.repeat(1_000) }).repeat(150)
    for (let i = 0; i < 6; i += 1) {
      writeFileSync(join(dir, `g${i}.jsonl`), i === 5 ? handover(`g${i}`, B) + body : body)
      utimesSync(join(dir, `g${i}.jsonl`), 2_000 - i, 2_000 - i)
    }
    const dd = ddShim()
    const budget = 400_000
    const read: number[] = []
    let before = dd.read()
    const first = scanned(dir, W, {
      budget,
      env: dd.env,
      onPass: (spent) => {
        read.push(dd.read() - before)
        before = dd.read()
        expect(spent).toBeLessThanOrEqual(budget)
      },
    })
    expect(read.length).toBeGreaterThan(1)
    for (const bytes of read) expect(bytes).toBeLessThanOrEqual(budget)
    expect(first.handovers).toEqual(fullScanOf(dir, W))
    expect(first.handovers).toEqual([{ from: 'g5', to: B }])
    // Nothing changed: a listing, no bytes.
    before = dd.read()
    const again = scanned(dir, W, { known: first.known, env: dd.env })
    expect(again.passes).toEqual([{ spent: 0, complete: true }])
    expect(dd.read() - before).toBe(0)
    // One file grew a little: only its new bytes (and the blocks they sit in) are read.
    appendFileSync(join(dir, 'g0.jsonl'), turn('g0', 'More.'))
    utimesSync(join(dir, 'g0.jsonl'), 3_000, 3_000)
    before = dd.read()
    const grown = scanned(dir, W, { known: again.known, env: dd.env })
    expect(dd.read() - before).toBeLessThanOrEqual(2 * 65536)
    expect(grown.handovers).toEqual(fullScanOf(dir, W))
  })

  test('a look stopped from outside leaves no reading going on, and one out of time stops by itself', async () => {
    const dir = project({})
    for (let i = 0; i < 8; i += 1) {
      writeFileSync(join(dir, `h${i}.jsonl`), line({ type: 'system', content: 'x'.repeat(1_000) }).repeat(50))
      utimesSync(join(dir, `h${i}.jsonl`), 2_000 - i, 2_000 - i)
    }
    const dd = ddShim('0.4')
    const argv = (seconds: string) => ['/bin/sh', '-c', TRANSCRIPT_CONTINUED_IN_SCRIPT, 'continued-in', dir, '1048576', '200', String(1 << 30), seconds]
    const child = Bun.spawn(argv('60'), { stdin: new TextEncoder().encode(''), stdout: 'ignore', stderr: 'ignore', env: { ...process.env, ...dd.env } })
    for (let i = 0; i < 200 && dd.starts() < 2; i += 1) await Bun.sleep(50)
    expect(dd.starts()).toBeGreaterThanOrEqual(2)
    child.kill('SIGKILL')
    await child.exited
    const atKill = dd.starts()
    // Before, the loop over the files went on in a subshell after its shell was killed (#4393).
    await Bun.sleep(1_500)
    expect(dd.starts()).toBe(atKill)
    // Its own time (1 s) runs out long before 8 slow reads: it leaves the rest to the next look and ends.
    const out = Bun.spawnSync(argv('1'), { stdin: new TextEncoder().encode(''), stdout: 'pipe', env: { ...process.env, ...dd.env } })
    expect(out.exitCode).toBe(0)
    expect(out.stdout.toString()).toContain('later h7.jsonl')
  })

  test('one look at a time, even while a call hangs; a call that ran out of time is not made again on every poll', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B) })
    const { host, state } = realHost()
    let calls = 0
    const hung: { stop?: (error: Error) => void } = {}
    const found = new TranscriptContinuedIn({
      now: host.now,
      run: async (argv, init) => {
        calls += 1
        if (calls > 1) return host.run(argv, init)
        return new Promise((_, reject) => {
          hung.stop = reject
        })
      },
    }, B, async () => [join(dir, `${B}.jsonl`)])
    const first = found.read()
    for (let i = 0; i < 5; i += 1) expect(await found.read()).toEqual([])
    expect(calls).toBe(1)
    hung.stop?.(new Error('timed out'))
    expect(await first).toEqual([])
    expect(await found.read()).toEqual([])
    expect(calls).toBe(1)
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await found.read()).toEqual([A])
    expect(calls).toBe(2)
  })

  test('a look whose budget ran out answers what it found, and hands over only once a look read every file', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B), [C]: turn(C, 'Unrelated.') })
    utimesSync(join(dir, `${A}.jsonl`), 3_000, 3_000)
    utimesSync(join(dir, `${B}.jsonl`), 2_000, 2_000)
    utimesSync(join(dir, `${C}.jsonl`), 1_000, 1_000)
    const { host, state } = realHost()
    // One file a look: the budget argument at its least.
    const found = new TranscriptContinuedIn({ now: host.now, run: async (argv, init) => host.run([...argv.slice(0, 7), '1', ...argv.slice(8)], init) }, B, async () => [join(dir, `${B}.jsonl`)])
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([A])
    expect(state.runs).toBe(3)
  })

  /** A PATH whose `name` fails (exit 1, nothing printed): for every call, or only those whose arguments hold `when`. */
  function failingTool(name: string, when?: string) {
    const bin = join(scratch, `bin-${(folderCount += 1)}`)
    mkdirSync(bin)
    writeFileSync(join(bin, name), `#!/bin/sh\n${when ? `case " $* " in *"${when}"*) exit 1 ;; esac\nexec ${Bun.which(name)} "$@"\n` : 'exit 1\n'}`)
    chmodSync(join(bin, name), 0o755)
    return `${bin}:${process.env.PATH}`
  }
  const finderOn = (dir: string, sessionId: string, PATH: string) => {
    const { host, state } = realHost()
    const run: Host['run'] = (argv, init) => host.run(['/usr/bin/env', `PATH=${PATH}`, ...argv], init)
    return { state, found: new TranscriptContinuedIn({ now: host.now, run }, sessionId, async () => [join(dir, `${sessionId}.jsonl`)]) }
  }

  test('a file whose read a tool in the script failed keeps the looks to their waits, never one every 2 s', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B) })
    // The awk that reads A's records fails: its block says no `next`, and what was known of A stands.
    const { found, state } = finderOn(dir, B, failingTool('awk', ' base='))
    expect(await found.read()).toEqual([])
    for (let i = 1; i < TRANSCRIPT_CONTINUED_IN_LOOKS_MAX; i += 1) {
      state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS * 2 ** (i - 1)
      expect(await found.read()).toEqual([])
    }
    expect(state.runs).toBe(TRANSCRIPT_CONTINUED_IN_LOOKS_MAX)
    for (let i = 0; i < 30; i += 1) {
      state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
      expect(await found.read()).toEqual([])
    }
    expect(state.runs).toBe(TRANSCRIPT_CONTINUED_IN_LOOKS_MAX)
    // No checksum at all (cksum fails): every file still counts, and the hand-over is found and settled.
    const noCheck = finderOn(dir, B, failingTool('cksum')).found
    expect(await noCheck.read()).toEqual([A])
    expect(noCheck.handedOver()).toEqual([A])
  })

  test('the first look never hands the script an empty stdin, and a blank line there is nothing known', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B) })
    const { host } = realHost()
    const stdins: (string | undefined)[] = []
    const run: Host['run'] = (argv, init) => {
      stdins.push(init?.stdin)
      return host.run(argv, init)
    }
    expect(await new TranscriptContinuedIn({ now: host.now, run }, B, async () => [join(dir, `${B}.jsonl`)]).read()).toEqual([A])
    expect(stdins).toEqual(['\n'])
  })

  test('a symlinked transcript is read through its link, whole', async () => {
    const elsewhere = join(scratch, `elsewhere-${(folderCount += 1)}`)
    mkdirSync(elsewhere)
    writeFileSync(join(elsewhere, 'old.jsonl'), turn(A, 'Which runner?') + reply(A, 'ARM.') + handover(A, B))
    const dir = project({ [B]: compacted(B) })
    symlinkSync(join(elsewhere, 'old.jsonl'), join(dir, `${A}.jsonl`))
    const { found } = finder(dir, B)
    expect(await found.read()).toEqual([A])
    expect(found.handedOver()).toEqual([A])
  })

  test('a finished record on a last line with no newline counts; a half-written one is read again once the rest comes', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B).trimEnd(), [B]: compacted(B) })
    const whole = finder(dir, B).found
    expect(await whole.read()).toEqual([A])
    expect(whole.handedOver()).toEqual([A])
    const record = handover(C, B)
    const later = project({ [C]: turn(C, 'One.') + record.slice(0, 40), [B]: compacted(B) })
    const half = finder(later, B)
    expect(await half.found.read()).toEqual([])
    appendFileSync(join(later, `${C}.jsonl`), record.slice(40).trimEnd())
    half.state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await half.found.read()).toEqual([C])
    expect(half.found.handedOver()).toEqual([C])
  })

  test('only the end of a long transcript is read, and a folder that is not there is nothing', async () => {
    const dir = project({ [A]: turn(A, 'x'.repeat(3 * 1024 * 1024)) + reply(A, 'Two.') + handover(A, B), [B]: compacted(B) })
    expect(await finder(dir, B).found.read()).toEqual([A])
    expect(await finder(join(scratch, 'no-such-folder'), B).found.read()).toEqual([])
  })

  // #4208: a continuation that never names its old session gets none of its items. Only the debug log can tell
  // "nothing there" from "the look failed" (a folder too large for the time a look has, #4393).
  test('each look says in the debug log what it found, or that it failed, with ids and never a path', async () => {
    const dir = project({ [A]: turn(A, 'Which runner?') + handover(A, B), [B]: compacted(B) })
    const paths = async () => [join(dir, `${B}.jsonl`)]
    const { host } = realHost()
    const said: string[] = []
    expect(await new TranscriptContinuedIn({ ...host, debug: (text) => void said.push(text) }, B, paths).read()).toEqual([A])
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(B)
    expect(said[0]).toContain(A)
    expect(said[0]).not.toContain(dir)

    // The look ran out of time (the call threw), or the shell failed: nothing found, and the line says the look failed.
    for (const run of [
      async () => {
        throw new Error('timed out')
      },
      async () => ({ exitCode: 2, stdout: '', stderr: '' }),
    ]) {
      const failed: string[] = []
      expect(await new TranscriptContinuedIn({ now: host.now, run, debug: (text) => void failed.push(text) }, B, paths).read()).toEqual([])
      expect(failed).toHaveLength(1)
      expect(failed[0]).toContain(B)
      expect(failed[0]).not.toContain(A)
      expect(failed[0]).toMatch(/1 failed \((stopped|exit 2)\)/)
    }
  })
})

describe('what the poll says', () => {
  const DATA = '/data'
  const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })

  async function pollsOf(continues?: () => Promise<readonly string[]>, contextPercent?: () => Promise<number | null>, more: Partial<InboxLinkOptions> = {}) {
    const host = fakeHost()
    host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
    const polls: Record<string, unknown>[] = []
    host.onFetch = (url, body) => {
      if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) polls.push(body as Record<string, unknown>)
      return { status: 200, ok: true, text: JSON.stringify({ commands: [] }) }
    }
    const link = new InboxLink({ host, dataDir: DATA, sessionId: NEW, tools: [], isBusy: () => false, instanceId: 'me', ...(continues ? { continues } : {}), ...(contextPercent ? { contextPercent } : {}), ...more })
    link.start()
    for (let i = 0; i < 4; i += 1) {
      host.clock += 1_000
      await host.tick()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    link.dispose()
    expect(polls.length).toBeGreaterThan(0)
    return polls
  }

  test('a branch sends the session it continues on every poll', async () => {
    for (const poll of await pollsOf(async () => [OLD])) expect(poll[INBOX_CONTINUES_POLL_FIELD]).toEqual([OLD])
  })

  test('a conversation that continues nothing, or whose source cannot be read, sends no such field', async () => {
    for (const poll of await pollsOf(async () => [])) expect(INBOX_CONTINUES_POLL_FIELD in poll).toBe(false)
    for (const poll of await pollsOf(async () => Promise.reject(new Error('no shell')))) expect(INBOX_CONTINUES_POLL_FIELD in poll).toBe(false)
    for (const poll of await pollsOf()) expect(INBOX_CONTINUES_POLL_FIELD in poll).toBe(false)
  })

  test('the poll says which of the sessions it continues Claude Code handed over to it: only those, none on a throw', async () => {
    const OTHER = '5a5a5a5a-1b1b-4c4c-8d8d-9e9e9e9e9e9e'
    for (const poll of await pollsOf(async () => [OLD, OTHER], undefined, { handedOver: () => [OTHER, 'a-stranger'] })) {
      expect(poll[INBOX_CONTINUES_POLL_FIELD]).toEqual([OLD, OTHER])
      expect(poll[INBOX_HANDED_OVER_POLL_FIELD]).toEqual([OTHER])
    }
    for (const poll of await pollsOf(async () => [OLD], undefined, { handedOver: () => [] })) expect(INBOX_HANDED_OVER_POLL_FIELD in poll).toBe(false)
    for (const poll of await pollsOf(async () => [], undefined, { handedOver: () => [OLD] })) expect(INBOX_HANDED_OVER_POLL_FIELD in poll).toBe(false)
    const throws = () => {
      throw new Error('no read')
    }
    for (const poll of await pollsOf(async () => [OLD], undefined, { handedOver: throws })) {
      expect(poll[INBOX_CONTINUES_POLL_FIELD]).toEqual([OLD])
      expect(INBOX_HANDED_OVER_POLL_FIELD in poll).toBe(false)
    }
  })

  test('every poll says when the context last started fresh; none when the session does not know', async () => {
    let since = '2026-12-16T08:00:00.000Z'
    for (const poll of await pollsOf(undefined, undefined, { contextSince: () => since })) expect(poll[INBOX_CONTEXT_SINCE_POLL_FIELD]).toBe(since)
    since = '2026-12-16T10:00:00.000Z'
    for (const poll of await pollsOf(undefined, undefined, { contextSince: () => since })) expect(poll[INBOX_CONTEXT_SINCE_POLL_FIELD]).toBe(since)
    for (const poll of await pollsOf()) expect(INBOX_CONTEXT_SINCE_POLL_FIELD in poll).toBe(false)
  })

  test('the model and the last effort ride on every poll; neither when the engine says nothing or the read fails', async () => {
    for (const poll of await pollsOf(undefined, undefined, { model: async () => 'claude-opus-5-5', effort: () => 'high' })) {
      expect([poll[INBOX_MODEL_POLL_FIELD], poll[INBOX_EFFORT_POLL_FIELD]]).toEqual(['claude-opus-5-5', 'high'])
    }
    for (const poll of await pollsOf(undefined, undefined, { model: async () => Promise.reject(new Error('older engine')), effort: () => null })) {
      expect(INBOX_MODEL_POLL_FIELD in poll || INBOX_EFFORT_POLL_FIELD in poll).toBe(false)
    }
  })

  test('only a named effort level is kept from a model request', () => {
    expect(['high', 'xhigh', 7, 'turbo', undefined].map(effortLevelOf)).toEqual(['high', 'xhigh', null, null, null])
  })

  test("the context window's fill rides on every poll; none when the engine says nothing or the read fails", async () => {
    for (const poll of await pollsOf(undefined, async () => 63)) expect(poll[INBOX_CONTEXT_POLL_FIELD]).toBe(63)
    for (const poll of await pollsOf(undefined, async () => null)) expect(INBOX_CONTEXT_POLL_FIELD in poll).toBe(false)
    for (const poll of await pollsOf(undefined, async () => Promise.reject(new Error('older engine')))) expect(INBOX_CONTEXT_POLL_FIELD in poll).toBe(false)
  })
})

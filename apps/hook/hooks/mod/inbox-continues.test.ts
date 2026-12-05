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
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Host } from './host'
import {
  InboxLink,
  inboxRegistryPathOf,
  TRANSCRIPT_CONTINUED_IN_CHAIN_MAX,
  TRANSCRIPT_CONTINUED_IN_FULL_RETRY_MS,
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
  transcriptForkedFromOf,
  transcriptHandedOverOf,
  transcriptHandoversOf,
  effortLevelOf,
} from './inbox'
import type { InboxLinkOptions } from './inbox'
import { INBOX_BRIDGE_POLL_PATH, INBOX_CONTEXT_POLL_FIELD, INBOX_CONTINUES_POLL_FIELD, INBOX_EFFORT_POLL_FIELD, INBOX_HANDED_OVER_POLL_FIELD, INBOX_MODEL_POLL_FIELD } from './inbox-contract'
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
    run: async (argv) => {
      state.runs += 1
      const child = Bun.spawnSync([...argv], { stdout: 'pipe', stderr: 'pipe' })
      return { exitCode: child.exitCode ?? 1, stdout: child.stdout.toString(), stderr: child.stderr.toString() }
    },
  }
  return { host, state }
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

  // A hand-over buried beyond the bounded read window is intentionally skipped; scanning the entire transcript
  // would make every session pay for large project folders, even when no hand-over exists.
  test('a hand-over older than the bounded read window is not matched', async () => {
    const later = (line({ type: 'system', subtype: 'informational', sessionId: A, content: 'x'.repeat(4_000) })).repeat(3_000)
    expect(later.length).toBeGreaterThan(12_000_000)
    const dir = project({ [A]: turn(A, 'One.') + reply(A, 'Two.') + handover(A, B) + later, [B]: compacted(B) })
    expect(await finder(dir, B).found.read()).toEqual([])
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

  test('found by a look over recent bytes only (deep looks failing), a hand-over still ends when the person goes back', async () => {
    const dir = project({ [A]: turn(A, 'One.') + handover(A, B), [B]: compacted(B) })
    const { found, state } = watcher(dir, B, (argv) => argv.includes(String(64 * 1024 * 1024)) && argv.includes(dir))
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

  test('after deep looks time out twice in a row a recent hand-over can still be found', async () => {
    const dir = project({ [A]: turn(A, 'One.'), [B]: compacted(B) })
    const { host, state } = realHost()
    let timeouts = 0
    const found = new TranscriptContinuedIn({
      now: host.now,
      run: async (argv) => {
        if (Number(argv.at(-2)) >= TRANSCRIPT_CONTINUED_IN_READ_BYTES) {
          timeouts += 1
          throw new Error('timed out')
        }
        return host.run(argv)
      },
    }, B, async () => [join(dir, `${B}.jsonl`)])

    expect(await found.read()).toEqual([])
    writeFileSync(join(dir, `${A}.jsonl`), turn(A, 'One.') + handover(A, B))
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await found.read()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS * 2
    expect(await found.read()).toEqual([A])
    expect(timeouts).toBe(2)
  })

  test('deep looks are put off only after two in a row fail, and one that works starts the count again', async () => {
    const later = line({ type: 'system', content: 'x'.repeat(4_000) }).repeat(300)
    const dir = project({ [A]: handover(A, B) + later, [B]: compacted(B) })
    const { host, state } = realHost()
    // What each deep look does, in turn: fail, work and find nothing, or read the folder.
    const deep = ['fail', 'nothing', 'fail', 'fail', 'read']
    const looks: string[] = []
    const found = new TranscriptContinuedIn({
      now: host.now,
      run: async (argv) => {
        if (Number(argv.at(-2)) < TRANSCRIPT_CONTINUED_IN_READ_BYTES) {
          looks.push('recent')
          return host.run(argv)
        }
        looks.push('deep')
        const outcome = deep.shift()
        if (outcome === 'fail') return { exitCode: 124, stdout: '', stderr: '' }
        if (outcome === 'nothing') return { exitCode: 0, stdout: '', stderr: '' }
        return host.run(argv)
      },
    }, B, async () => [join(dir, `${B}.jsonl`)])

    expect(await found.read()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS
    expect(await found.read()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS * 2
    expect(await found.read()).toEqual([])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS * 4
    expect(await found.read()).toEqual([])
    // One failure, one that worked, then two failures: deep in each, then only recent records until the wait ends.
    expect(looks).toEqual(['deep', 'deep', 'deep', 'deep'])
    state.now += TRANSCRIPT_CONTINUED_IN_RETRY_MS * 8
    expect(await found.read()).toEqual([])
    expect(looks.at(-1)).toBe('recent')
    state.now += TRANSCRIPT_CONTINUED_IN_FULL_RETRY_MS
    expect(await found.read()).toEqual([A])
    expect(looks.at(-1)).toBe('deep')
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
    const out = Bun.spawnSync(['sh', '-c', TRANSCRIPT_CONTINUED_IN_SCRIPT, 'continued-in', dir, '4096', '200'], { stdout: 'pipe' }).stdout.toString()
    expect(out.trimEnd().split('\n')).toHaveLength(400)
    const found = transcriptHandoversOf(out)
    expect(found[0]).toEqual({ from: 'newest', to: B })
    // Every record kept from a transcript with turns after its records says so; the cut one is dropped whole.
    expect(found.slice(1).every((record) => record.wentBack === true)).toBe(true)
    expect(found).toHaveLength(1 + 49 * 4 + 3)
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
      expect(failed[0]).toMatch(/1 failed \(full /)
    }

    // Deep looks put off after two failures in a row: the line says the next look read only recent records.
    const lines: string[] = []
    const { state } = realHost()
    const putOff = new TranscriptContinuedIn(
      { now: async () => state.now, run: async () => ({ exitCode: 124, stdout: '', stderr: '' }), debug: (text) => void lines.push(text) },
      B,
      paths,
    )
    for (const wait of [0, TRANSCRIPT_CONTINUED_IN_RETRY_MS, TRANSCRIPT_CONTINUED_IN_RETRY_MS * 2]) {
      state.now += wait
      expect(await putOff.read()).toEqual([])
    }
    expect(lines.map((text) => /\((\d+) full, (\d+) recent\), 1 failed \((\w+) exit 124\)/.exec(text)?.slice(1))).toEqual([
      ['1', '0', 'full'],
      ['1', '0', 'full'],
      ['0', '1', 'recent'],
    ])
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

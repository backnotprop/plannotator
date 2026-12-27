/**
 * Claude Code's "You should know" notes on their way to the Inbox (side-notes.ts). The saved entry below is one Claude
 * Code 2.1.358 really wrote, words replaced. What regresses: another plugin's save taken for a note, another session's
 * note told as this one's, a note told twice or lost to an Inbox that is away, anything sent to an Inbox that is older.
 */
import { describe, expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_SIDE_NOTE_EVENT, INBOX_SIDE_NOTES_WANTED_FIELD } from './inbox-contract'
import { isSideNoteSave, savedSideNote, SideNoteFeed } from './side-notes'
import { fakeHost } from './testing/fake-host'

const BUILT_IN = { plugin: 'cc-plugin-you-should-know', tier: 'builtin', pluginId: 'cc-plugin-you-should-know@builtin' }
const NOTE = { id: 'sess-1:1798408619213', label: 'Heads up', line: 'The import now skips rows without a date.', explanation: '**Skipped rows**\n\n* Nothing says how many.' }
const entry = (id: string, more: object = {}) => ({
  id, askedTurn: 'e9d8', offeredTurn: 'e9d8', tag: 'Heads up', checked: 1, checks: [{ number: 1, step: 6, outcome: 'shown', latencyMs: 8737, at: 1798408619240 }],
  view: { kind: 'offer', line: NOTE.line, explanation: NOTE.explanation, shownAt: 1798408619213 }, ...more,
})

describe("reading Claude Code's save", () => {
  test("only the built-in plugin's own save of its sessions counts", () => {
    expect(isSideNoteSave(BUILT_IN, 'sessions')).toBe(true)
    expect(isSideNoteSave(BUILT_IN, 'seen')).toBe(false)
    expect(isSideNoteSave({ ...BUILT_IN, tier: 'user' }, 'sessions')).toBe(false)
    expect(isSideNoteSave({ plugin: 'my-notes', tier: 'user' }, 'sessions')).toBe(false)
    expect(isSideNoteSave(undefined, 'sessions')).toBe(false)
  })

  test("this session's standing note, and never another's", () => {
    expect(savedSideNote([entry('sess-0', { tag: 'You should know' }), entry('sess-1')], 'sess-1')).toEqual(NOTE)
    expect(savedSideNote([entry('sess-0')], 'sess-1')).toBeNull()
  })

  test('a check that found nothing, a note put away, and a shape this version does not know are no note', () => {
    for (const saved of [[{ id: 'sess-1', askedTurn: 'e9d8' }], [entry('sess-1', { view: { kind: 'feedback', shownAt: 1 } })], [entry('sess-1', { view: { kind: 'offer', line: 7, shownAt: 1 } })], [entry('sess-1', { view: { kind: 'offer', line: 'x' } })], { 'sess-1': entry('sess-1') }, null, [null]])
      expect(savedSideNote(saved, 'sess-1')).toBeNull()
  })
})

describe('telling the Inbox', () => {
  function world(wanted: boolean) {
    const host = fakeHost()
    host.files.set(inboxRegistryPathOf('/data'), JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' }))
    const told: unknown[] = []
    const w = { told, wanted, away: false, link: null as unknown as InboxLink, async ticks(n: number) {
      for (let i = 0; i < n; i += 1) {
        host.clock += 1_000
        await host.tick()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    } }
    host.onFetch = (url, body) => {
      const record = body as Record<string, unknown>
      if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: [], ...(w.wanted ? { [INBOX_SIDE_NOTES_WANTED_FIELD]: true } : {}) }) }
      if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === INBOX_BRIDGE_SIDE_NOTE_EVENT) {
        if (w.away) return { status: 503, ok: false, text: '' }
        told.push(record.note)
      }
      return { status: 200, ok: true, text: JSON.stringify({ serverSession: 'srv' }) }
    }
    w.link = new InboxLink({ host, dataDir: '/data', sessionId: 'sess-1', tools: [], isBusy: () => false, instanceId: 'me' } as unknown as ConstructorParameters<typeof InboxLink>[0])
    w.link.start()
    return w
  }

  test('a note goes once, however often Claude Code saves it', async () => {
    const w = world(true)
    await w.ticks(5)
    for (let n = 0; n < 3; n += 1) w.link.sideNotes.add(NOTE)
    await w.ticks(5)
    expect(w.told).toEqual([NOTE])
  })

  test('a note that came before the first poll, or while the Inbox was away, still arrives, once', async () => {
    const w = world(true)
    w.link.sideNotes.add(NOTE)
    await w.ticks(5)
    expect(w.told).toEqual([NOTE])
    w.away = true
    const later = { ...NOTE, id: 'sess-1:2' }
    w.link.sideNotes.add(later)
    await w.ticks(5)
    expect(w.told).toEqual([NOTE])
    w.away = false
    await w.ticks(5)
    expect(w.told).toEqual([NOTE, later])
  })

  test('a note that comes while another is on its way is not lost, though the list is full or was emptied', async () => {
    const note = (n: number) => ({ ...NOTE, id: `sess-1:${n}` })
    for (const emptied of [false, true]) {
      const told: string[] = []
      let took = (_: boolean) => {}
      const feed = new SideNoteFeed((one) => (told.push(one.id), told.length > 1 ? Promise.resolve(true) : new Promise((done) => (took = done))))
      feed.asked(true)
      feed.add(note(0))
      if (emptied) feed.asked(false)
      const later = Array.from({ length: emptied ? 1 : 20 }, (_, n) => note(n + 1))
      for (const one of later) feed.add(one)
      feed.asked(true)
      took(true)
      await new Promise((done) => setTimeout(done, 0))
      await feed.tick()
      expect(told).toEqual(['sess-1:0', ...later.map((one) => one.id)])
    }
  })

  test('an older Inbox is told nothing, and once it is updated only what comes then', async () => {
    const w = world(false)
    w.link.sideNotes.add(NOTE)
    await w.ticks(8)
    expect(w.told).toEqual([])
    // Hours of kept notes would all land at once, in whatever thread the session works for by then.
    w.wanted = true
    await w.ticks(5)
    const later = { ...NOTE, id: 'sess-1:2' }
    w.link.sideNotes.add(later)
    await w.ticks(5)
    expect(w.told).toEqual([later])
  })
})

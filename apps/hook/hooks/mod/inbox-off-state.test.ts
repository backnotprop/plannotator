import { afterEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { INBOX_ON_AGENT_TEXT } from './inbox-contract'
import { inboxOffState } from './inbox-off-state'

const MODULE = join(import.meta.dir, 'inbox-off-state.ts')

afterEach(() => {
  const state = inboxOffState()
  state.off = false
  state.owed = null
  state.told.clear()
})

test('a reload evaluates the module again: off stays off and an owed sentence stays owed', async () => {
  const state = inboxOffState()
  state.off = true
  state.owed = INBOX_ON_AGENT_TEXT
  state.told.add('sess-1')
  const reloaded = (await import(`${MODULE}?reload=${Date.now()}`)) as typeof import('./inbox-off-state')
  expect(reloaded.inboxOffState).not.toBe(inboxOffState)
  expect(reloaded.inboxOffState()).toMatchObject({ off: true, owed: INBOX_ON_AGENT_TEXT })
  expect(reloaded.inboxOffState().told.has('sess-1')).toBe(true)
})

test('a new process starts with the Inbox on, whatever this one holds', () => {
  inboxOffState().off = true
  const child = spawnSync(process.execPath, ['-e', `import { inboxOffState } from ${JSON.stringify(MODULE)}; console.log(JSON.stringify({ off: inboxOffState().off, owed: inboxOffState().owed }))`], { encoding: 'utf8', timeout: 20_000 })
  expect(child.status).toBe(0)
  expect(JSON.parse(child.stdout.trim())).toEqual({ off: false, owed: null })
})

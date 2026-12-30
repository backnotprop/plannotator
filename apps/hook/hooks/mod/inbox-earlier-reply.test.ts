/** A reply that waits in a Claude Code session is still handed over when a later one of its thread went first. */
import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InboxStore } from '@plannotator/shared/inbox/store'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_POLL_PATH } from './inbox-contract'
import { PromptDropped } from './host'
import { fakeHost } from './testing/fake-host'
const DATA = '/data'
const TOOLS = [{ name: 'send_message', description: 'x', inputSchema: { type: 'object' } }] as never
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }) })
/** The mod's link against a real store: a poll answers what waits, an acknowledgement records the delivery. */
function world(busy: () => boolean) {
  const root = mkdtempSync(join(tmpdir(), 'plannotator-mod-earlier-')); roots.push(root)
  const store = InboxStore.open(root)
  const project = store.ensureProject({ name: 'ledger', root: '/work' })
  const author = { kind: 'agent' as const, host: 'claude-code', session: 'sess-1' }
  const asked = store.sendMessage({ project_id: project.id, body: 'Ship?', author, wakes: true, idempotency_key: 'q' }).message
  const bySub = store.sendMessage({ project_id: project.id, body: 'Which one?', reply_to: asked.id, author: { ...author, subagent: { id: 'a1', name: 'Job 1' } }, wakes: true, idempotency_key: 's' } as never).message
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const told: string[] = []
  Object.assign(host, { sessionAppendAvailable: async () => true, appendUserRow: async () => {}, tellSubagent: async (_: string, t: string) => void told.push(t), stopSubagent: async () => {}, listSubagents: async () => [] })
  host.onFetch = (url, body) => {
    const r = body as Record<string, any>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: store.pendingReplies('sess-1', { tags: true }).map((m) => ({ type: 'reply', id: m.id, thread_id: m.thread_id, reply_to: m.reply_to, subject: null, body: m.body, url: 'http://127.0.0.1:4100/', ...(store.subagentOf(m, 'sess-1') ? { subagent: store.subagentOf(m, 'sess-1') } : {}) })) }) }
    if (r?.type === 'delivered') store.recordDelivery(r.id, { host: 'claude-code', session: 'sess-1' })
    return { status: 200, ok: true, text: JSON.stringify({ serverSession: 'srv' }) }
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: TOOLS, isBusy: busy, instanceId: 'me' })
  link.start()
  const run = async (n: number) => { for (; n > 0; n--) { host.clock += 1_000; await host.tick(); await new Promise((r) => setTimeout(r, 0)) } }
  return { store, asked, bySub, host, told, run, link }
}
test('a reply waiting for the turn to end still goes after a later one went straight to a subagent', async () => {
  let busy = true
  const w = world(() => busy)
  w.store.sendReply(w.asked.id, { idempotency_key: 'a', words: 'FIRST' })
  await w.run(4)
  w.store.sendReply(w.bySub.id, { idempotency_key: 'b', words: 'SECOND', for_subagent: { id: 'a1', name: 'Job 1' } } as never)
  await w.run(6)
  busy = false
  await w.run(20)
  expect(w.host.submits.join()).toContain('FIRST')
})
test('a hand-over that hung for a minute and is then refused goes again after a later one went', async () => {
  const w = world(() => false)
  let refuse!: (e: Error) => void
  const submitted: string[] = []
  w.host.submit = (async (text: string) => { submitted.push(text.includes('FIRST') ? 'FIRST' : 'SECOND'); if (submitted.length === 1) await new Promise((_, no) => (refuse = no)) }) as never
  w.store.sendReply(w.asked.id, { idempotency_key: 'a', words: 'FIRST' })
  await w.run(5)
  await w.run(90)
  w.store.sendReply(w.asked.id, { idempotency_key: 'b', words: 'SECOND' })
  await w.run(10)
  refuse(new PromptDropped('superseded'))
  await w.run(5)
  // The person's next input lifts the hold a refusal leaves.
  w.link.onMainTurnStart()
  await w.run(20)
  expect(submitted.filter((s) => s === 'FIRST').length).toBe(2)
})

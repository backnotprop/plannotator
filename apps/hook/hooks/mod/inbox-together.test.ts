/**
 * Messages that wait on a working agent go in as one turn (owner, 2026-12-14: "When it finishes, all together, with a
 * Send all button to push them in now"), against a real Inbox. The failure this guards: 30 quick messages became 30
 * turns, one after another.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { InboxThread } from '../../../../packages/core/inbox-types'
import { startInboxServer, type InboxServer } from '../../../../packages/server/inbox'
import { INBOX_WAKES_META_KEY } from '../../../../packages/shared/inbox/connection'
import { INBOX_BRIDGE_POLL_PATH } from './inbox-contract'
import { ClaudeSession } from './testing/claude-session'

const SESSION = 'session-together'
const roots: string[] = []
const servers: InboxServer[] = []
const clients: Client[] = []
const stops: (() => void)[] = []

afterEach(async () => {
  for (const stop of stops.splice(0)) stop()
  for (const client of clients.splice(0)) await client.close().catch(() => {})
  for (const server of servers.splice(0)) server.stop()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function until(what: string, check: () => unknown | Promise<unknown>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await Bun.sleep(20)
  }
}

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-mod-together-')))
  roots.push(root)
  const project = join(root, 'api')
  mkdirSync(project, { recursive: true })
  const dataDir = join(root, 'data')
  const server = await startInboxServer({ dataDir, binaryPath: null })
  servers.push(server)
  const client = new Client({ name: 'mod-together', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)))
  clients.push(client)
  const base = `http://127.0.0.1:${server.port}/api/inbox`
  const post = (path: string, body: Record<string, unknown>) =>
    fetch(`${base}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${server.port}` }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) })
  const asked = (
    await client.callTool({
      name: 'send_message',
      arguments: { body: 'Which runner?', project_path: project, agent_session: SESSION, agent_host: 'claude-code', agent_name: 'Claude Code' },
      _meta: { [INBOX_WAKES_META_KEY]: true },
    })
  ).structuredContent as { message_id: string; thread_id: string }
  const reply = async (key: string, words: string) =>
    ((await (await post(`messages/${asked.message_id}/reply`, { idempotency_key: key, words })).json()) as { reply: { id: string } }).reply.id
  const takeBack = async (id: string) => {
    const response = await post(`messages/${id}/take-back`, {})
    const body = (await response.json()) as { by?: string }
    return { ok: response.status === 200, by: body.by ?? null }
  }
  const sendNow = async (id: string) => (await post(`messages/${id}/send-now`, {})).status
  const delivered = async (id: string) =>
    ((await (await fetch(`${base}/threads/${asked.thread_id}`)).json()) as { thread: InboxThread }).thread.messages.find((m) => m.id === id)?.delivery ?? null
  const open = async () => {
    const session = await ClaudeSession.start({ env: { PATH: process.env.PATH ?? '', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir }, cwd: project, store: new Map(), sessionId: SESSION, dataDir })
    stops.push(() => session.quit())
    await until('it to poll', () => session.host.fetches.some((url) => url.includes(INBOX_BRIDGE_POLL_PATH)))
    return session
  }
  /** The person makes this thread a coordinator's chat: the Inbox writes its agent a note of its own there. */
  const makeCoordinator = async () => (await post('coordinators', { thread_id: asked.thread_id })).status
  return { reply, takeBack, sendNow, delivered, makeCoordinator, open }
}


const texts = (session: ClaudeSession) => [...session.host.submits, ...session.host.appended]
const order = (text: string, parts: string[]) => parts.map((part) => text.indexOf(part))

describe('messages waiting on a working Claude Code', () => {
  test('go in as one turn when it finishes, in the order they were written, each recorded as delivered', async () => {
    const w = await world()
    const session = await w.open()
    await session.startTurn('a long tool call')
    const ids = [await w.reply('k-1', 'Use Parquet.'), await w.reply('k-2', 'Keep a CSV too.'), await w.reply('k-3', 'Name files by month.')]
    await Bun.sleep(1_500)
    expect(texts(session)).toEqual([])
    await session.endTurn()
    await until('all three recorded', async () => (await Promise.all(ids.map(w.delivered))).every(Boolean))
    expect(texts(session)).toHaveLength(1)
    const at = order(texts(session)[0]!, ['Use Parquet.', 'Keep a CSV too.', 'Name files by month.'])
    expect(at.every((n) => n >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    for (const id of ids) expect(texts(session)[0]).toContain(id)
  }, 30_000)

  test('Send now on the newest puts them all into the running turn at once', async () => {
    const w = await world()
    const session = await w.open()
    await session.startTurn('a long tool call')
    const ids = [await w.reply('k-1', 'Use Parquet.'), await w.reply('k-2', 'Keep a CSV too.')]
    await until('send now accepted', async () => (await w.sendNow(ids[1]!)) === 200, 5_000)
    await until('the row', async () => session.host.appended.length === 1)
    session.step()
    await until('both recorded', async () => (await Promise.all(ids.map(w.delivered))).every(Boolean))
    expect(session.host.appended).toHaveLength(1)
    expect(session.host.appended[0]).toContain('Use Parquet.')
    expect(session.host.appended[0]).toContain('Keep a CSV too.')
    expect(session.host.submits).toEqual([])
  }, 30_000)

  test("in a coordinator's chat: the Inbox's own note goes in alone, the person's messages share a turn, its threads counted once", async () => {
    const before = process.env.PLANNOTATOR_EXPERIMENTAL
    process.env.PLANNOTATOR_EXPERIMENTAL = 'coordinator'
    try {
      const w = await world()
      const session = await w.open()
      await session.startTurn('a long tool call')
      expect(await w.makeCoordinator()).toBe(200)
      const said = ['Use Parquet.', 'Keep a CSV too.', 'Name files by month.']
      const ids: string[] = []
      for (const [n, words] of said.entries()) ids.push(await w.reply(`k-${n}`, words))
      await until('send now accepted', async () => (await w.sendNow(ids[2]!)) === 200, 5_000)
      await until('the rows', async () => said.every((words) => session.host.appended.some((row) => row.includes(words))))
      session.step()
      await until('all recorded', async () => (await Promise.all(ids.map(w.delivered))).every(Boolean))
      expect(session.host.appended.map((text) => said.filter((words) => text.includes(words)))).toEqual([[], said])
      expect(session.host.appended[1]!.split('[Threads you coordinate now:')).toHaveLength(2)
    } finally {
      if (before === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL
      else process.env.PLANNOTATOR_EXPERIMENTAL = before
    }
  }, 30_000)

  test('one taken back between the list and its claim stays out, and the rest go in', async () => {
    const w = await world()
    const session = await w.open()
    await session.startTurn('a long tool call')
    const ids = [await w.reply('k-1', 'Use Parquet.'), await w.reply('k-2', 'Keep a CSV too.')]
    let taken: { ok: boolean } | null = null
    const run0 = session.host.run
    session.host.run = async (argv, init) => {
      // The person presses Take back right before the second message is claimed.
      if (!taken && argv.some((arg) => arg.endsWith(`/claims/${ids[1]}`)) && argv.some((arg) => arg.includes('mkdir "$d"'))) taken = await w.takeBack(ids[1]!)
      return run0(argv, init)
    }
    await session.endTurn()
    await until('the first recorded', async () => !!(await w.delivered(ids[0]!)))
    await Bun.sleep(1_000)
    const said = texts(session).some((text) => text.includes('Keep a CSV too.'))
    expect(taken).not.toBeNull()
    // Taken back and delivered must never both be true.
    expect(said).toBe(!taken!.ok)
  }, 30_000)
})

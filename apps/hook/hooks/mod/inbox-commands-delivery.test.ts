/**
 * The person sends `/name args` from the Inbox and the session runs it as if typed (inbox-commands.ts): a real
 * Inbox in process, a `ClaudeSession` whose host lists and runs commands, the person's reply through the window's
 * own route. The note turn goes in first and is delivered; the command runs when that turn ends.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { startInboxServer, type InboxServer } from '../../../../packages/server/inbox'
import { INBOX_WAKES_META_KEY } from '../../../../packages/shared/inbox/connection'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_POLL_PATH } from './inbox-contract'
import { ClaudeSession } from './testing/claude-session'
import { fakeHost } from './testing/fake-host'

const SESSION = 'session-commands'
const COMMANDS = [
  { name: 'mattpocock-skills:grill-me', source: 'plugin' },
  { name: 'clear', source: 'builtin' },
]

const roots: string[] = []
const servers: InboxServer[] = []
const clients: Client[] = []
const sessions: ClaudeSession[] = []

afterEach(async () => {
  for (const session of sessions.splice(0)) session.quit()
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

/** The session asked in the Inbox; the person can reply to it. `runs: false`: an engine without `$.command.run`. */
async function world(options: { runs?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-mod-commands-')))
  roots.push(root)
  const project = join(root, 'api')
  const home = join(root, 'home')
  mkdirSync(project, { recursive: true })
  mkdirSync(home, { recursive: true })
  const dataDir = join(root, 'data')
  const server = await startInboxServer({ dataDir, binaryPath: null })
  servers.push(server)
  const client = new Client({ name: 'mod-commands-test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)))
  clients.push(client)
  const base = `http://127.0.0.1:${server.port}`
  const asked = (
    await client.callTool({
      name: 'send_message',
      arguments: { body: 'What next?', project_path: project, agent_session: SESSION, agent_host: 'claude-code', agent_name: 'Claude Code' },
      _meta: { [INBOX_WAKES_META_KEY]: true },
    })
  ).structuredContent as { message_id: string; thread_id: string }
  const reply = async (key: string, words: string) =>
    (
      (await (
        await fetch(`${base}/api/inbox/messages/${asked.message_id}/reply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: key, words }),
        })
      ).json()) as { reply: { id: string } }
    ).reply.id
  const delivery = async (id: string) =>
    ((await (await fetch(`${base}/api/inbox/threads/${asked.thread_id}`)).json()) as { thread: { messages: { id: string; delivery?: { session: string } | null }[] } }).thread.messages.find(
      (message) => message.id === id,
    )?.delivery ?? null
  const sendNow = async (id: string) => {
    const pressed = await fetch(`${base}/api/inbox/messages/${id}/send-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ serverSession: server.serverSession }),
    })
    expect(pressed.status).toBe(200)
  }
  const session = await ClaudeSession.start({
    env: { PATH: process.env.PATH ?? '', HOME: home, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir },
    cwd: project,
    store: new Map(),
    sessionId: SESSION,
    dataDir,
  })
  sessions.push(session)
  session.host.commands = COMMANDS
  if (options.runs === false) delete session.host.runCommand
  await until('the session to poll', () => session.host.fetches.some((url) => url.includes(INBOX_BRIDGE_POLL_PATH)))
  return { session, reply, delivery, sendNow, server, asked }
}

const wakeOf = async (session: ClaudeSession, id: string) => {
  await until(`the wake of ${id}`, () => session.host.submits.some((text) => text.includes(`(${id})`)))
  return session.host.submits.find((text) => text.includes(`(${id})`))!
}

describe('a slash command sent from the Inbox', () => {
  // Catches: the command never run, run with the wrong arguments, run before its turn ended, or the reply left undelivered.
  test('the wake carries a note in place of the words; the command runs with its arguments once that turn ends; the reply reads delivered', async () => {
    const { session, reply, delivery } = await world()
    session.holdPluginTurns = true
    const id = await reply('k1', '/mattpocock-skills:grill-me the release plan\nfocus on rollback')
    const wake = await wakeOf(session, id)
    expect(wake.startsWith(`Plannotator Inbox: `)).toBe(true)
    expect(wake).toContain(`(${id})`)
    expect(wake).not.toContain('focus on rollback')
    expect(wake).toContain('/mattpocock-skills:grill-me')
    await until('the note turn', () => session.running !== null)
    expect(session.host.ran).toEqual([])
    session.endTurn('It starts.')
    await until('the run', () => session.host.ran.length > 0)
    expect(session.host.ran).toEqual([{ command: 'mattpocock-skills:grill-me', args: 'the release plan\nfocus on rollback' }])
    await until('the delivery', async () => (await delivery(id)) !== null)
    expect(session.host.toasts).toEqual([])
  }, 40_000)

  // Catches: a slash command folded into one turn with plain messages waiting next to it, where it is only words and never runs.
  test('waiting with plain messages in its thread, it goes in a turn of its own and runs; the plain ones are not swallowed', async () => {
    const { session, reply, delivery } = await world()
    await session.startTurn('a long tool call')
    const before = await reply('k1', 'Use Parquet.')
    const slash = await reply('k2', '/mattpocock-skills:grill-me the plan')
    const after = await reply('k3', 'Keep a CSV too.')
    await Bun.sleep(1_000)
    expect(session.host.submits).toEqual([])
    session.endTurn()
    await until('the run', () => session.host.ran.length > 0)
    expect(session.host.ran).toEqual([{ command: 'mattpocock-skills:grill-me', args: 'the plan' }])
    await until('all three delivered', async () => (await Promise.all([before, slash, after].map(delivery))).every(Boolean))
    const turnOf = (id: string) => session.host.submits.filter((text) => text.includes(`(${id})`))
    expect(turnOf(before)).toHaveLength(1)
    expect(turnOf(slash)).toHaveLength(1)
    expect(turnOf(after)).toHaveLength(1)
    expect(turnOf(before)[0]).not.toContain(`(${slash})`)
    expect(turnOf(slash)[0]).not.toContain(`(${after})`)
    expect(turnOf(after)[0]).toContain('Keep a CSV too.')
  }, 40_000)

  // Catches: a short name falling through to a plugin's command (`/review` running some plugin's `x:review`).
  test("a plugin's command runs by its full name only; its short name goes in as words", async () => {
    const { session, reply } = await world()
    const short = await reply('k1', '/grill-me now')
    expect(await wakeOf(session, short)).toContain('\n\n/grill-me now\n\n')
    await reply('k2', '/mattpocock-skills:grill-me now')
    await until('the run', () => session.host.ran.length > 0)
    expect(session.host.ran).toEqual([{ command: 'mattpocock-skills:grill-me', args: 'now' }])
  }, 40_000)

  // Catches: a command started after the person stopped the turn that announced it.
  test('the note turn is stopped: nothing runs, and a toast says so', async () => {
    const { session, reply } = await world()
    session.holdPluginTurns = true
    const id = await reply('k1', '/mattpocock-skills:grill-me now')
    await wakeOf(session, id)
    await until('the note turn', () => session.running !== null)
    session.endTurn('', true)
    await until('the toast', () => session.host.toasts.length > 0)
    expect(session.host.toasts[0]).toContain('/mattpocock-skills:grill-me')
    await Bun.sleep(300)
    expect(session.host.ran).toEqual([])
  }, 40_000)

  // Catches: a refused command failing in silence.
  test('Claude Code refuses the command: a toast says it did not start', async () => {
    const { session, reply } = await world()
    session.host.onRunCommand = async () => {
      throw new Error('unknown command')
    }
    await reply('k1', '/mattpocock-skills:grill-me now')
    await until('the toast', () => session.host.toasts.length > 0)
    expect(session.host.toasts[0]).toContain('/mattpocock-skills:grill-me')
    expect(session.host.toasts[0]).toContain('unknown command')
  }, 40_000)

  // Catches: an Inbox message resetting or reconfiguring the session.
  test('a built-in never runs: its words go in as words', async () => {
    const { session, reply } = await world()
    const id = await reply('k1', '/clear')
    const wake = await wakeOf(session, id)
    expect(wake).toContain('\n\n/clear\n\n')
    await Bun.sleep(500)
    expect(session.host.ran).toEqual([])
  }, 40_000)

  // Catches: a bundled skill the person also has a skill or command for (`/loop`) running from the Inbox.
  test("a built-in's name never runs, even when a command of the person's has it too", async () => {
    const { session, reply } = await world()
    session.host.commands = [...COMMANDS, { name: 'loop', source: 'user' }, { name: 'loop', source: 'builtin' }]
    const id = await reply('k1', '/loop 5m check the deploy')
    expect(await wakeOf(session, id)).toContain('\n\n/loop 5m check the deploy\n\n')
    await Bun.sleep(500)
    expect(session.host.ran).toEqual([])
  }, 40_000)

  // Catches: one of Claude Code's own commands that it ships as a plugin (`/diff`, as `$.command.list` gives it on 2.1.355) run from the Inbox.
  test("a command Claude Code ships as its own plugin never runs", async () => {
    const { session, reply } = await world()
    session.host.commands = [...COMMANDS, { name: 'diff', source: 'plugin', plugin: 'cc-plugin-diff' }]
    const id = await reply('k1', '/diff')
    expect(await wakeOf(session, id)).toContain('\n\n/diff\n\n')
    await Bun.sleep(500)
    expect(session.host.ran).toEqual([])
  }, 40_000)

  // Catches: the command landing inside a running turn as text, where it never runs as a command.
  test('Send now with a command waits for the session to be idle, then goes in as a turn and runs', async () => {
    const { session, reply, sendNow } = await world()
    await session.startTurn('Refactor the handler.')
    const id = await reply('k1', '/mattpocock-skills:grill-me now')
    await sendNow(id)
    await Bun.sleep(2_500)
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toEqual([])
    session.endTurn()
    await wakeOf(session, id)
    await until('the run', () => session.host.ran.length > 0)
    expect(session.host.appended).toEqual([])
  }, 40_000)

  // Catches: a command sent from another of the person's computers not run, or run with the line the Inbox adds
  // under a linked computer's words ("They sent this from their linked computer …") as part of its arguments.
  test('sent from a linked computer: the same run, with the same arguments', async () => {
    const { session, server, asked, delivery } = await world()
    const farRoot = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-mod-commands-far-')))
    roots.push(farRoot)
    const far = await startInboxServer({ dataDir: join(farRoot, 'data'), binaryPath: null })
    servers.push(far)
    const bearer = (inbox: InboxServer) => ({ Authorization: `Bearer ${inbox.token}`, 'Content-Type': 'application/json' })
    const offer = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/control/machines/offer`, { method: 'POST', headers: bearer(server), body: '{}' })).json()) as { link: string }
    const linked = await fetch(`http://127.0.0.1:${far.port}/api/inbox/control/machines/link`, {
      method: 'POST',
      headers: bearer(far),
      body: JSON.stringify({ link: offer.link, address: `http://127.0.0.1:${server.port}`, one_way: true }),
    })
    expect(linked.status).toBe(201)
    const machine = ((await linked.json()) as { machine: { id: string } }).machine.id
    await until('the link online', async () => {
      const { machines } = (await (await fetch(`http://127.0.0.1:${far.port}/api/inbox/machines`)).json()) as { machines: { id: string; state: string }[] }
      return machines.find((m) => m.id === machine)?.state === 'online'
    })
    const origin = `http://127.0.0.1:${far.port}`
    const sent = await fetch(`${origin}/api/inbox/m/${machine}/messages/${asked.message_id}/reply`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverSession: far.serverSession, seen_through_seq: Number.MAX_SAFE_INTEGER, idempotency_key: 'far-1', words: '/mattpocock-skills:grill-me the release plan', questions: [] }),
    })
    expect(sent.status).toBe(200)
    const id = ((await sent.json()) as { reply: { id: string } }).reply.id
    await until('the run', () => session.host.ran.length > 0)
    expect(session.host.ran).toEqual([{ command: 'mattpocock-skills:grill-me', args: 'the release plan' }])
    await until('the delivery', async () => (await delivery(id)) !== null)
  }, 60_000)

  // Catches: an engine without `$.command.run` (or the switch off) losing the person's words.
  test('a session that cannot run commands gets the words as before', async () => {
    const { session, reply } = await world({ runs: false })
    const id = await reply('k1', '/mattpocock-skills:grill-me now')
    const wake = await wakeOf(session, id)
    expect(wake).toContain('\n\n/mattpocock-skills:grill-me now\n\n')
  }, 40_000)
})

describe('next to replies for a subagent', () => {
  const said = (id: string, body: string, more: Record<string, unknown> = {}) => ({ type: 'reply', id, thread_id: 'msg_t1', reply_to: 'msg_q1', subject: 'Release', body, words_length: body.length, url: 'http://127.0.0.1:4100/', ...more })
  const FOR_ONE = { subagent: { id: 'a1', name: 'Job 1' } }

  /** A memory host: the long poll lists `first`, every later look `then`, less what was delivered. */
  async function linkWorld(first: { id: string }[], then: { id: string }[], takes: boolean) {
    const host = fakeHost()
    host.files.set(inboxRegistryPathOf('/data'), JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' }))
    const ran: unknown[] = []
    const told: string[] = []
    const listed = { count: 0 }
    Object.assign(host, {
      listCommands: async () => {
        listed.count += 1
        return COMMANDS
      },
      runCommand: async (command: string, args: string) => void ran.push({ command, args }),
      tellSubagent: async (_id: string, text: string) => {
        if (!takes) throw new Error('gone')
        told.push(text)
      },
    })
    const delivered = new Set<string>()
    let polls = 0
    host.onFetch = (url, body) => {
      const record = body as Record<string, any>
      if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: (polls++ === 0 ? first : then).filter((one) => !delivered.has(one.id)) }) }
      if (record?.type === 'delivered') delivered.add(record.id)
      return { status: 200, ok: true, text: JSON.stringify({ serverSession: 'srv' }) }
    }
    const link = new InboxLink({ host, dataDir: '/data', sessionId: 'sess-1', tools: [], isBusy: () => false, instanceId: 'me' })
    link.start()
    const ticks = async (count: number) => {
      for (let n = 0; n < count; n += 1) {
        host.clock += 1_000
        await host.tick()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }
    await ticks(12)
    const submits = host.submits.map(String)
    submits.forEach((text, n) => {
      link.onMainTurnStart()
      link.slashCommands.turnStarted(`turn-${n}`, text)
      link.onMainTurnComplete(`turn-${n}`)
      link.slashCommands.turnEnded(`turn-${n}`, false)
    })
    await ticks(1)
    return { submits, told, ran, listed }
  }

  // Catches: the session's command list read again for every waiting message (a slow `$.command.list` per message
  // holds up the turn), instead of once for the delivery that groups them.
  test('one delivery of several waiting messages reads the command list once', async () => {
    const waiting = [said('msg_r1', 'Use Parquet.'), said('msg_r2', 'Keep a CSV too.'), said('msg_r3', 'And a README.')]
    const { submits, listed } = await linkWorld(waiting, waiting, true)
    expect(submits).toHaveLength(1)
    for (const id of ['msg_r1', 'msg_r2', 'msg_r3']) expect(submits[0]).toContain(`(${id})`)
    expect(listed.count).toBe(1)
  })

  // Catches: the session running a command the person wrote to one of its subagents.
  test('a command for a subagent that could not be handed to it is passed on as words, never run by the session', async () => {
    const reply = said('msg_r1', '/mattpocock-skills:grill-me now', FOR_ONE)
    const { submits, ran } = await linkWorld([reply], [reply], false)
    expect(submits).toHaveLength(1)
    expect(submits[0]).toContain('[This is for your subagent "Job 1" (agent a1)')
    expect(submits[0]).toContain('\n\n/mattpocock-skills:grill-me now\n\n')
    expect(ran).toEqual([])
  })

  // Catches: a group that swallows the subagent's reply, or the command, that came in while it was put together.
  test('a group leaves out the reply for a subagent and stops before the command', async () => {
    const plain = said('msg_r1', 'Use Parquet.')
    const { submits, told, ran } = await linkWorld([plain], [plain, said('msg_r2', 'Use Fastnet.', FOR_ONE), said('msg_r3', 'Keep a CSV too.'), said('msg_r4', '/mattpocock-skills:grill-me the plan')], true)
    expect(submits).toHaveLength(2)
    expect(submits[0]).toContain('(msg_r1)')
    expect(submits[0]).toContain('(msg_r3)')
    expect(submits[0]).not.toContain('Use Fastnet.')
    expect(submits[0]).not.toContain('(msg_r4)')
    expect(submits[1]).toContain('(msg_r4)')
    expect(told).toEqual([expect.stringContaining('Use Fastnet.')])
    expect(ran).toEqual([{ command: 'mattpocock-skills:grill-me', args: 'the plan' }])
  })
})

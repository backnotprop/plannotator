/**
 * The person sends `/name args` from the Inbox and the session runs it as if typed (inbox-commands.ts): a real
 * Inbox in process, a `ClaudeSession` whose host lists and runs commands, the person's reply through the window's
 * own route. The note turn goes in first and is delivered; the command runs when that turn ends.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
  const server = await startInboxServer({ dataDir, binaryPath: null, slashCommands: true })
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
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: key, words }),
        })
      ).json()) as { reply: { id: string } }
    ).reply.id
  const delivery = async (id: string) =>
    ((await (await fetch(`${base}/api/inbox/threads/${asked.thread_id}`)).json()) as { thread: { messages: { id: string; delivery?: { session: string; slash?: { name: string; ran: boolean } } | null }[] } }).thread.messages.find(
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
  const store = new Map()
  const open = () => ClaudeSession.start({
    env: { PATH: process.env.PATH ?? '', HOME: home, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir },
    cwd: project,
    store,
    sessionId: SESSION,
    dataDir,
  }).then((opened) => {
    sessions.push(opened)
    opened.host.commands = COMMANDS
    return opened
  })
  const session = await open()
  if (options.runs === false) delete session.host.runCommand
  await until('the session to poll', () => session.host.fetches.some((url) => url.includes(INBOX_BRIDGE_POLL_PATH)))
  return { session, resume: open, reply, delivery, sendNow, server, asked }
}

const wakeOf = async (session: ClaudeSession, id: string) => {
  await until(`the wake of ${id}`, () => session.host.submits.some((text) => text.includes(`(${id})`)))
  return session.host.submits.find((text) => text.includes(`(${id})`))!
}

/** Another of the person's computers, linked with `server`'s both ways. `machine`: `server`'s id there. */
async function linkedTo(server: InboxServer) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-mod-commands-far-')))
  roots.push(root)
  const far = await startInboxServer({ dataDir: join(root, 'data'), binaryPath: null, slashCommands: true })
  servers.push(far)
  const base = `http://127.0.0.1:${server.port}`
  const origin = `http://127.0.0.1:${far.port}`
  const post = (url: string, body: object) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const { link } = (await (await post(`${base}/api/inbox/machines/offer`, {})).json()) as { link: string }
  const linked = await post(`${origin}/api/inbox/machines/link`, { link, address: base, back: origin })
  expect(linked.status).toBe(201)
  const machine = ((await linked.json()) as { machine: { id: string } }).machine.id
  for (const at of [base, origin]) {
    await until('the link online', async () => ((await (await fetch(`${at}/api/inbox/machines`)).json()) as { machines: { state: string }[] }).machines.some((m) => m.state === 'online'))
  }
  return { far, origin, machine }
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
    await until('the thread to say it started', async () => (await delivery(id))?.slash)
    expect((await delivery(id))!.slash).toEqual({ name: 'mattpocock-skills:grill-me', ran: true })
    expect(session.host.toasts).toEqual([])
  }, 40_000)

  // Catches: the thread left without what became of the command because the Inbox was away when it started.
  test('the Inbox does not answer when the command starts: the thread says so once it does', async () => {
    const { session, reply, delivery } = await world()
    session.holdPluginTurns = true
    const id = await reply('k1', '/mattpocock-skills:grill-me now')
    await until('the delivery', async () => (await delivery(id)) !== null)
    const answered = session.host.fetch
    let refused = 0
    session.host.fetch = async (url, init) => {
      if (refused < 2 && String(init?.body).includes('"slash"')) {
        refused += 1
        throw new Error('away')
      }
      return answered(url, init)
    }
    session.endTurn('It starts.')
    await until('the thread to say it started', async () => (await delivery(id))?.slash)
    expect(refused).toBe(2)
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
  test('the note turn is stopped: nothing runs, and a toast and the thread say so', async () => {
    const { session, reply, delivery } = await world()
    session.holdPluginTurns = true
    const id = await reply('k1', '/mattpocock-skills:grill-me now')
    await wakeOf(session, id)
    await until('the note turn', () => session.running !== null)
    session.endTurn('', true)
    await until('the thread to say so', async () => (await delivery(id))?.slash)
    expect((await delivery(id))!.slash!.ran).toBe(false)
    await until('the toast', () => session.host.toasts.length > 0)
    expect(session.host.toasts[0]).toContain('/mattpocock-skills:grill-me')
    await Bun.sleep(300)
    expect(session.host.ran).toEqual([])
  }, 40_000)

  // Catches: a refused command failing in silence.
  test('Claude Code refuses the command: a toast and the thread say it did not start', async () => {
    const { session, reply, delivery } = await world()
    session.host.onRunCommand = async () => {
      throw new Error('unknown command')
    }
    const id = await reply('k1', '/mattpocock-skills:grill-me now')
    await until('the toast', () => session.host.toasts.length > 0)
    expect(session.host.toasts[0]).toContain('/mattpocock-skills:grill-me')
    expect(session.host.toasts[0]).toContain('unknown command')
    await until('the thread to say so', async () => (await delivery(id))?.slash)
    expect((await delivery(id))!.slash!.ran).toBe(false)
  }, 40_000)

  // Catches: an Inbox message resetting the session (`/clear`), running a bundled skill or an MCP prompt, or one of
  // these running because a command of the person's shares its name.
  test("a built-in, one of Claude Code's own plugins' commands and an MCP prompt never run: their words go in as words, and the thread says so", async () => {
    const { session, reply, delivery } = await world()
    // Sources and plugin names as `$.command.list` gives them on Claude Code 2.1.355.
    session.host.commands = [
      ...COMMANDS,
      { name: 'loop', source: 'user' },
      { name: 'loop', source: 'builtin' },
      { name: 'diff', source: 'plugin', plugin: 'cc-plugin-diff' },
      { name: 'srv:summarize', source: 'mcp' },
    ]
    for (const words of ['/clear', '/loop 5m check the deploy', '/diff', '/srv:summarize', '/unknown one']) {
      const id = await reply(words, words)
      expect(await wakeOf(session, id)).toContain(`\n\n${words}\n\n`)
      await until('the thread to say it did not run', async () => (await delivery(id))?.slash)
      expect((await delivery(id))!.slash).toEqual({ name: words.slice(1).split(' ')[0]!, ran: false })
    }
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

  // Catches: the thread silent on a command that went into a running turn as words, when the process that knew it is killed.
  test('a command this session may not run, sent into a running turn, and Claude Code killed: the resumed session says it did not run', async () => {
    const { session, resume, reply, sendNow, delivery } = await world()
    await session.startTurn('Refactor the handler.')
    const id = await reply('k1', '/unknown one')
    await sendNow(id)
    const inTurn = join(roots.at(-1)!, 'data', 'claude-code-mod', SESSION, 'inbox', 'claims', id, 'in_turn')
    await until('the words in the turn', () => session.host.appended.length > 0 && existsSync(inTurn))
    session.kill()
    writeFileSync(inTurn, `${Bun.spawnSync(['true']).pid}\n`)
    const resumed = await resume()
    resumed.host.requestTexts = async () => [...session.host.appended]
    await until('the delivery', async () => (await delivery(id)) !== null, 40_000)
    expect((await delivery(id))!.slash).toEqual({ name: 'unknown', ran: false })
    expect(resumed.host.ran).toEqual([])
  }, 90_000)

  // Catches: a command sent from another of the person's computers not run, or run with the line the Inbox adds
  // under a linked computer's words ("They sent this from their linked computer …") as part of its arguments.
  test('sent from a linked computer: the same run, with the same arguments', async () => {
    const { session, server, asked, delivery } = await world()
    const { far, origin, machine } = await linkedTo(server)
    const sent = await fetch(`${origin}/api/inbox/m/${machine}/messages/${asked.message_id}/reply`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverSession: far.serverSession, seen_through_seq: Number.MAX_SAFE_INTEGER, idempotency_key: 'far-1', words: '/mattpocock-skills:grill-me the release plan', questions: [] }),
    })
    expect(sent.status).toBe(200)
    const id = ((await sent.json()) as { reply: { id: string } }).reply.id
    await until('the run', () => session.host.ran.length > 0)
    expect(session.host.ran).toEqual([{ command: 'mattpocock-skills:grill-me', args: 'the release plan' }])
    // Said in the thread, here and in the linked computer's window.
    await until('the thread to say it started', async () => (await delivery(id))?.slash)
    const read = (await (await fetch(`${origin}/api/inbox/m/${machine}/threads/${asked.thread_id}`)).json()) as { thread: { messages: { id: string; delivery?: { slash?: unknown } }[] } }
    expect(read.thread.messages.find((message) => message.id === id)!.delivery!.slash).toEqual({ name: 'mattpocock-skills:grill-me', ran: true })
  }, 60_000)

  // Catches: the thread on a linked computer never told what became of the command this computer's session ran (its
  // second report dropped as a repeat of the first), or the paths of that computer's files handed to the session here.
  test('a thread on a linked computer that tags this session: the command runs here, and that thread says it started', async () => {
    const { session, server } = await world()
    const { far, origin, machine } = await linkedTo(server)
    const folder = join(roots.at(-1)!, 'web')
    mkdirSync(folder, { recursive: true })
    const client = new Client({ name: 'mod-commands-test-far', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)))
    clients.push(client)
    const { message_id, thread_id } = (await client.callTool({ name: 'send_message', arguments: { body: 'What next?', project_path: folder, agent_session: 'session-there', agent_host: 'codex', agent_name: 'Codex' } })).structuredContent as { message_id: string; thread_id: string }
    const upload = await fetch(`${origin}/api/inbox/uploads?name=plan.md&serverSession=${far.serverSession}`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'text/markdown' }, body: '# Plan' })
    expect(upload.status, await upload.clone().text()).toBeLessThan(300)
    const uploads = [((await upload.json()) as { upload: { upload_id: string } }).upload.upload_id]
    const sent = await fetch(`${origin}/api/inbox/messages/${message_id}/reply`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverSession: far.serverSession, idempotency_key: 'tag-1', uploads, words: '/mattpocock-skills:grill-me the release plan', tags: [{ session: SESSION, host: 'claude-code', machine }] }),
    })
    expect(sent.status, await sent.clone().text()).toBe(200)
    await until('the run', () => session.host.ran.length > 0)
    const wake = session.host.submits.find((text) => text.includes('plan.md'))!
    expect(wake).toContain('fetch_file')
    expect(wake).not.toContain('plannotator-mod-commands-far-')
    const tag = async () => {
      const { thread } = (await (await fetch(`${origin}/api/inbox/threads/${thread_id}`)).json()) as { thread: { messages: { tags?: { session: string; delivery?: { slash?: unknown } }[] }[] } }
      return thread.messages.at(-1)!.tags?.find((one) => one.session === SESSION)
    }
    await until('the thread there to say it started', async () => (await tag())?.delivery?.slash)
    expect((await tag())!.delivery!.slash).toEqual({ name: 'mattpocock-skills:grill-me', ran: true })
  }, 60_000)

  // Catches: no way to write to Claude about a command without running it, the extra slash reaching Claude, or a slash
  // taken from words that name no command.
  test('//name goes in as /name in words: nothing runs, and what is not a name keeps both slashes', async () => {
    const { session, reply, delivery } = await world()
    const escaped = await reply('k1', '//mattpocock-skills:grill-me is what I meant\n\n//tdd too')
    expect(await wakeOf(session, escaped)).toContain('\n\n/mattpocock-skills:grill-me is what I meant\n\n//tdd too\n\n')
    await until('the reply to read delivered', () => delivery(escaped))
    const quoted = await reply('k2', '> What next?\n\n//tdd first')
    expect(await wakeOf(session, quoted)).toContain('> What next?\n\n/tdd first\n\n')
    await until('the reply to read delivered', () => delivery(quoted))
    const comment = await reply('k3', '// TODO is all it says')
    expect(await wakeOf(session, comment)).toContain('\n\n// TODO is all it says\n\n')
    expect(session.host.ran).toEqual([])
  }, 40_000)

  // Catches: an engine without `$.command.run` losing the person's words, or reading `//name` another way.
  test('a session that cannot run commands gets the words as before', async () => {
    const { session, reply, delivery } = await world({ runs: false })
    const id = await reply('k1', '/mattpocock-skills:grill-me now')
    const wake = await wakeOf(session, id)
    expect(wake).toContain('\n\n/mattpocock-skills:grill-me now\n\n')
    await until('the reply to read delivered', () => delivery(id))
    expect(await wakeOf(session, await reply('k2', '//todo stays'))).toContain('\n\n/todo stays\n\n')
  }, 40_000)
})

describe('next to replies for a subagent', () => {
  const said = (id: string, body: string, more: Record<string, unknown> = {}) => ({ type: 'reply', id, thread_id: 'msg_t1', reply_to: 'msg_q1', subject: 'Release', body, ...(body.startsWith('/') ? { slash: { name: body.slice(1).split(' ')[0], args: body.split(' ').slice(1).join(' '), body: '' } } : {}), url: 'http://127.0.0.1:4100/', ...more })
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
      link.onMainTurnStart({ turnId: `turn-${n}`, text, ours: true })
      link.onMainTurnComplete(`turn-${n}`, false)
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

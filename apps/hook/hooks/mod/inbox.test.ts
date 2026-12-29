/**
 * The Claude Code connection to the Plannotator Inbox, proved against a REAL
 * Inbox: `plannotator inbox --background` under a temp data dir (the compiled
 * binary when PLANNOTATOR_INBOX_TEST_BINARY names one, as the Inbox e2e job
 * runs it; otherwise the CLI from source), the mod's own code on a Host of
 * real processes, HTTP and files (testing/claude-session.ts), and the
 * person's Send through the window's own route. No mocks.
 *
 * Set INBOX_PROOF_DIR to keep a transcript of each proof there.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { INBOX_STILL_OPEN_LINE } from '../../../../packages/core/inbox-questions'
import { inboxAckLine, inboxAgentTool, inboxSentNowFollowUpText, INBOX_DONE_WAKE_LINE, INBOX_MESSAGE_INSTRUCTION, INBOX_NAME_THREAD_LINE, INBOX_NEW_THREAD_INSTRUCTION, INBOX_TOOL_ACTIONS, INBOX_WAKE_CLOSING_LINE, INBOX_WAKE_INSTRUCTION, INBOX_TAGGED_INSTRUCTION, inboxAlsoTaggedLine, inboxRedirectedLine, inboxTaggedLine, inboxWakeText, mcpAnswerOf } from './inbox-contract'
import { ClaudeSession } from './testing/claude-session'
import { removeStubbedHtml, stubBuiltHtml } from '../../../../tests/helpers/inbox-world'
import { stubbedAgentClis } from '../../../../tests/helpers/agent-cli-guard'
import { inboxEntryOf, isAlive, mustSignalInbox, stopInboxesUnder, stopInboxesUnderWhenGone, stopProvenInboxes } from '../../../../tests/helpers/inbox-process'
import { INBOX_DISCOVER_TIMEOUT_MS, requestTextsOf, STORE_INBOX_TOOLS } from './inbox'
import { realProcessTimeout } from '../../../../tests/helpers/real-process-timeout';
realProcessTimeout();

const entry = resolve(import.meta.dir, '../../server/index.ts')
const binary = process.env.PLANNOTATOR_INBOX_TEST_BINARY
const proofDir = process.env.INBOX_PROOF_DIR
let stubs: string[] = []
const roots: string[] = []
const sessions: ClaudeSession[] = []

beforeAll(() => {
  // The CLI from source imports the built HTML; the Inbox never serves it.
  stubs = stubBuiltHtml()
})
afterAll(() => {
  removeStubbedHtml(stubs)
})
afterEach(async () => {
  try {
    for (const session of sessions.splice(0)) {
      try {
        session.quit()
      } catch {
        // The world's Inbox is stopped below either way.
      }
    }
  } finally {
    for (const root of roots.splice(0)) {
      // Only an Inbox proven to be the one this world started (tests/helpers/inbox-process.ts).
      const entry = inboxEntryOf(join(root, 'home', '.plannotator'))
      if (entry) await stopProvenInboxes([{ entry, root }], { signal: 'SIGKILL' })
      // And any the registry does not name now: one the mod's tool call was still starting
      // (`plannotator inbox --background` from `$.process.run`, which quit() does not end), or one it replaced.
      await stopInboxesUnder(root)
      rmSync(root, { recursive: true, force: true })
    }
  }
}, 30_000)
// After the cleanup hooks: a stub's failure stops the hooks registered behind it.
const agents = stubbedAgentClis()

/** SIGKILL the world's Inbox, once proven to be the one it started, and wait for it to die. */
async function killInbox(w: World): Promise<number> {
  const { pid } = await mustSignalInbox(inboxEntryOf(w.dataDir), w.root, 'SIGKILL')
  await waitFor('the Inbox to die', () => !isAlive(pid))
  return pid
}

interface World {
  root: string
  dataDir: string
  project: string
  browserMarker: string
  env: Record<string, string>
  store: Map<string, unknown>
  proof: (line: string) => void
}

function world(name: string): World {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-mod-')))
  roots.push(root)
  // Its Inboxes run detached, in their own session: if this runner is killed before afterEach, they are stopped then.
  stopInboxesUnderWhenGone(root)
  const home = join(root, 'home')
  const dataDir = join(home, '.plannotator')
  const project = join(root, 'refund-service')
  const bin = join(root, 'bin')
  mkdirSync(project, { recursive: true })
  mkdirSync(bin, { recursive: true })
  // `plannotator` on PATH, as the mod runs it.
  const plannotator = join(bin, 'plannotator')
  writeFileSync(plannotator, binary ? `#!/bin/sh\nexec '${binary}' "$@"\n` : `#!/bin/sh\nexec '${process.execPath}' '${entry}' "$@"\n`)
  chmodSync(plannotator, 0o755)
  const browserMarker = join(root, 'browser-opened')
  const browser = join(root, 'fake-browser.sh')
  writeFileSync(browser, `#!/bin/sh\necho "$1" >> '${browserMarker}'\n`)
  chmodSync(browser, 0o755)
  const proofFile = proofDir ? join(proofDir, `${name}.txt`) : null
  if (proofFile) {
    mkdirSync(proofDir!, { recursive: true })
    writeFileSync(proofFile, `# ${name}\n# Inbox: ${binary ? `compiled binary ${binary}` : 'CLI from source'}\n\n`)
  }
  return {
    root,
    dataDir,
    project,
    browserMarker,
    store: new Map(),
    env: {
      ...agents.env,
      PATH: `${bin}:${agents.env.PATH}`,
      HOME: home,
      TMPDIR: tmpdir(),
      PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_BROWSER: browser,
    },
    proof: (line) => {
      if (proofFile) appendFileSync(proofFile, `${line}\n`)
    },
  }
}

/** The person runs the Inbox once: `plannotator inbox --background` (no tab). */
function startInbox(w: World): { pid: number; port: number; url: string } {
  const run = Bun.spawnSync([join(w.root, 'bin', 'plannotator'), 'inbox', '--background'], { env: w.env, cwd: w.root })
  if (run.exitCode !== 0) throw new Error(`inbox --background failed: ${run.stderr.toString()}`)
  return registry(w)
}

function registry(w: World): { pid: number; port: number; url: string; token: string } {
  return JSON.parse(readFileSync(join(w.dataDir, 'inbox', 'inbox.json'), 'utf8'))
}

async function open(w: World, sessionId: string, t3Thread?: string): Promise<ClaudeSession> {
  const session = await ClaudeSession.start({ env: w.env, cwd: w.project, store: w.store, sessionId, dataDir: w.dataDir, ...(t3Thread ? { t3Thread } : {}) })
  sessions.push(session)
  return session
}

async function waitFor<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await Bun.sleep(100)
  }
}

interface ThreadMessage {
  id: string
  body: string
  author: { kind: string; session?: string | null; host?: string | null; name?: string | null }
  delivery?: { state: string; host: string; session: string; at: string } | null
}

async function thread(w: World, threadId: string): Promise<{ subject: string; thread_name: string | null; project: { root: string }; messages: ThreadMessage[] }> {
  const response = await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads/${threadId}`)
  return ((await response.json()) as { thread: never }).thread
}

async function send(session: ClaudeSession, w: World, body: string): Promise<{ message_id: string; thread_id: string }> {
  const answer = await session.callInbox({ action: 'send_message', body }, w.project)
  if ('deny' in answer) throw new Error(answer.deny)
  w.proof(`> plannotator_inbox send_message (session ${session.sessionId})\n${answer.text}\n`)
  const structured = JSON.parse(answer.text.slice(answer.text.indexOf('{'))) as { message_id: string; thread_id: string }
  return structured
}

/** The person's Send, through the route the window posts to. */
async function personSends(w: World, messageId: string, words: string): Promise<string> {
  const { port } = registry(w)
  const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
  const response = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${messageId}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-${messageId}-${words.length}`, words }),
  })
  expect(response.status).toBe(200)
  const reply = ((await response.json()) as { reply: { id: string; body: string } }).reply
  w.proof(`> the person presses Send in the Inbox window on ${messageId}\n${reply.body}\n`)
  return reply.id
}

/** A wake without what the Inbox's context adds to an older Inbox's wake: the thread line back to its id, no Replying to. */
const withoutContext = (text: string) =>
  text
    .split('\n')
    .filter((line) => !line.startsWith('[Replying to '))
    .map((line) => line.replace(/^\[Thread (msg_[0-9A-Za-z]+):.*\]$/, '[Thread $1]'))
    .join('\n')
/** A reply's stored body as the wake carries it: without the still-open sentence the details line replaces. */
const bodyInWake = (body: string) =>
  body
    .split('\n\n')
    .filter((part) => !INBOX_STILL_OPEN_LINE.test(part))
    .join('\n\n')

const QUESTION = [
  'The refund webhook retries forever on a 409.',
  '',
  ':::question',
  'What should the worker do on a Stripe 409?',
  '',
  '- [ ] Retry with the same idempotency key',
  '- [ ] Fail the job and alert',
  ':::',
].join('\n')

describe('Claude Code ↔ Plannotator Inbox (real Inbox, real processes)', () => {
  test('no registry: the tool from the bundled list, nothing polls or writes, and the first call starts the Inbox; once the Inbox ran, the tool carries exactly what its /mcp offers', async () => {
    const w = world('01-registry-and-tool-list')
    const silent = await open(w, 'session-silent')
    // Before this computer ever ran the Inbox: the list bundled with the mod (pinned to a real Inbox by inbox-default-tools.test.ts).
    expect(silent.inboxTools?.map((tool) => tool.name)).toEqual(INBOX_TOOL_ACTIONS.filter((name) => name !== 'card' && name !== 'routine'))
    expect(silent.mod.inbox).not.toBeNull()
    await Bun.sleep(2_500)
    expect(silent.host.fetches).toEqual([])
    expect(existsSync(join(w.dataDir, 'claude-code-mod', 'session-silent', 'inbox'))).toBe(false)
    expect(existsSync(join(w.dataDir, 'inbox'))).toBe(false)
    w.proof('no inbox/inbox.json: plannotator_inbox from the bundled list, 0 HTTP requests and no files in 2.5 s')

    // The first call starts the Inbox (plannotator inbox --background, no tab) and the message lands.
    const first = await send(silent, w, 'Is the staging deploy green?')
    expect((await thread(w, first.thread_id)).messages[0]?.author).toMatchObject({ host: 'claude-code', session: 'session-silent' })
    expect(existsSync(w.browserMarker)).toBe(false)
    // And from then on the wake polls this session's replies.
    await waitFor('the wake to poll the new Inbox', () => silent.host.fetches.some((url) => url.endsWith('/api/inbox/bridge/poll')))
    w.proof(`the first call started the Inbox (pid ${registry(w).pid}) and landed thread ${first.thread_id}; the wake polls it now`)
    silent.quit()
    const session = await open(w, 'session-1')
    const names = session.inboxTools?.map((tool) => tool.name)
    // What this Inbox's /mcp lists, asked directly: the tool carries exactly those it can (an older
    // Inbox without submit_guide gets no such action: the engine harness proves that case).
    const listed = await fetch(`http://127.0.0.1:${registry(w).port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    const offered = mcpAnswerOf(await listed.text())?.result as { tools: { name: string }[] }
    expect(names).toEqual(INBOX_TOOL_ACTIONS.filter((action) => offered.tools.some((tool) => tool.name === action)))
    expect(names).toContain('submit_guide')
    expect(names).not.toContain('record_decision')
    const spec = inboxAgentTool(session.inboxTools!)!
    const actions = (spec.inputSchema.properties as { action: { enum: string[] } }).action.enum
    expect(actions).toEqual(names!)
    // The filled arguments never reach the agent's schema, except an optional project_path; the question guide rides `body`.
    const properties = Object.keys(spec.inputSchema.properties as object)
    for (const filled of ['agent_session', 'agent_host', 'agent_name']) expect(properties).not.toContain(filled)
    expect(properties).toContain('project_path')
    expect(spec.inputSchema.required).toEqual(['action'])
    expect((spec.inputSchema.properties as { body: { description: string } }).body.description).toContain(':::question')
    expect(spec.description.length).toBeLessThan(2_048)
    w.proof(`registry present, Inbox running: plannotator_inbox actions = ${JSON.stringify(actions)}\n\n${spec.description}`)
  }, 60_000)

  test("send_message through the tool lands a thread in the session's project, signed by Claude Code and this session", async () => {
    const w = world('02-send-message')
    startInbox(w)
    const session = await open(w, 'session-send')
    const sent = await send(session, w, QUESTION)
    const t = await thread(w, sent.thread_id)
    expect(t.project.root).toBe(w.project)
    expect(t.subject).toBe('What should the worker do on a Stripe 409?')
    expect(t.messages[0]?.author).toMatchObject({ kind: 'agent', host: 'claude-code', name: 'Claude Code', session: 'session-send' })
    const bad = await session.callInbox({ action: 'send_message', body: 'x', agent_session: 'someone-else' }, w.project)
    expect('deny' in bad && bad.deny).toContain('takes no "agent_session"')
    // The mod's wake delivers the reply as a turn: the result says to end the turn, never to wait.
    const next = await session.callInbox({ action: 'send_message', body: 'A second note.' }, w.project)
    expect('text' in next && next.text).toContain('arrives in this session by itself')
    expect('text' in next && next.text).not.toContain('call read_thread')
    w.proof(`thread ${sent.thread_id}: project ${t.project.root}, author ${JSON.stringify(t.messages[0]?.author)}`)
  }, 60_000)

  test('a long thread through the tool: read_thread answers a windowed transcript as text alone (no JSON after it), and search finds a message by its words', async () => {
    const w = world('02b-long-thread')
    startInbox(w)
    const session = await open(w, 'session-long')
    const first = await send(session, w, `Round 1: the queue drains in order.\n\n${QUESTION}`)
    let last = first.message_id
    const own = [first.message_id]
    for (let round = 2; round <= 20; round++) {
      const reply = await personSends(w, last, `Round ${round - 1}: go ahead.`)
      const answer = await session.callInbox({ action: 'send_message', reply_to: reply, body: `Round ${round}: the queue drains in order.${round === 13 ? ' The flamingo budget is set.' : ''}` }, w.project)
      if ('deny' in answer) throw new Error(answer.deny)
      last = JSON.parse(answer.text.slice(answer.text.indexOf('{'))).message_id
      own.push(last)
    }
    const read = await session.callInbox({ action: 'read_thread', thread_id: first.thread_id }, w.project)
    if ('deny' in read) throw new Error(read.deny)
    expect(read.text.split('\n')[0]).toStartWith(`Thread ${first.thread_id} (What should the worker do on a Stripe 409?): 39 messages, 19 from the person.`)
    // The transcript is complete: the connection hands it over without the JSON.
    expect(read.text).not.toContain('{"thread"')
    // The session reads its own messages marked as its own (core's read_thread "you"), here one of its one-line messages.
    expect(read.text).toContain(`- ${own[9]} · Claude Code (you) · `)
    expect(read.text).toContain(`- ${first.message_id}/`)
    expect(read.text).toContain(`(Q1) open: What should the worker do on a Stripe 409?`)
    expect(read.text).toMatch(/\nCursor \d+: read_thread after: \d+ returns only what is new since this read\.$/)
    expect(Buffer.byteLength(read.text)).toBeLessThan(12_000)
    const found = await session.callInbox({ action: 'search', query: 'flamingo' }, w.project)
    if ('deny' in found) throw new Error(found.deny)
    expect(found.text.split('\n')[0]).toBe('1 message matches "flamingo" in refund-service:')
    expect(found.text).not.toContain('{"query"')
    w.proof(`> plannotator_inbox read_thread (39 messages)\n${read.text}\n\n> plannotator_inbox search flamingo\n${found.text}`)
  }, 120_000)

  test("the person's Send reaches the asking session once, as a turn: the stable header, the fixed line, the reply verbatim; Delivered, then Replied", async () => {
    const w = world('03-send-wakes-the-session')
    startInbox(w)
    const session = await open(w, 'session-wake')
    // The wake turn runs until ended here: a turn that ends having sent nothing posts its last words in the thread (#5925).
    session.holdPluginTurns = true
    const asked = await send(session, w, QUESTION)
    const words = 'Retry with the same key.\n\nAnd log the 409 body so we can see why.'
    const replyId = await personSends(w, asked.message_id, words)

    const turn = await waitFor('the wake turn', () => session.turns.find((t) => t.text.includes(replyId)))
    await Bun.sleep(3_000)
    expect(session.host.submits).toHaveLength(1)
    const text = session.host.submits[0]!
    const lines = text.split('\n')
    // A plain reply in a thread with no short name: the subject stays out of the wake (#2464).
    expect(lines[0]).toBe(`Plannotator Inbox: a reply (${replyId})`)
    expect(lines[1]).toBe(INBOX_WAKE_INSTRUCTION)
    const reply = (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)!
    expect(withoutContext(text)).toBe(inboxWakeText({ id: replyId, thread_id: asked.thread_id, subject: null, body: bodyInWake(reply.body), done_known: true }))
    // The details line names the thread; the closing line ends the wake.
    expect(lines[2]).toBe(`[Thread ${asked.thread_id}: 2 messages, 1 question open, don't re-ask it; if the reply answers it, use answered_in_reply. If your work changed it (new pictures, choices or words), ask the new version and put the old one's id in supersedes, so its card closes. If your work settled it, or it no longer matters, take it back: put its id in supersedes on your next message here. Your last message was just now]`)
    expect(lines.at(-1)).toBe(INBOX_WAKE_CLOSING_LINE)
    // The body sits whole above the closing line, after the first lines.
    expect(text.endsWith(`\n\n${bodyInWake(reply.body)}\n\n${INBOX_DONE_WAKE_LINE}\n\n${lines.at(-1)}`)).toBe(true)
    expect(text).toContain(words)
    w.proof(`turn.start ${turn.id}:\n${turn.text}\n`)

    const delivered = await waitFor('the delivery record', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery)
    expect(delivered).toMatchObject({ state: 'delivered', host: 'claude-code', session: 'session-wake' })
    const list = (await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads`)).json()) as { sections: { id: string; threads: { thread_id: string; sent: { checked_at: string | null } | null }[] }[] }
    const row = list.sections.flatMap((s) => s.threads).find((r) => r.thread_id === asked.thread_id)
    expect(row?.sent?.checked_at).toBe(delivered.at)
    w.proof(`thread shows: Delivered to Claude Code, ${delivered.at} (reply.delivery ${JSON.stringify(delivered)})`)

    const done = await session.callInbox({ action: 'send_message', body: 'Done: retries reuse the key and the 409 body is logged.', reply_to: replyId }, w.project)
    if ('deny' in done) throw new Error(done.deny)
    session.endTurn()
    const after = await thread(w, asked.thread_id)
    expect(after.messages.at(-1)?.author).toMatchObject({ kind: 'agent', session: 'session-wake' })
    w.proof('thread shows: Replied (the asking session wrote after the delivered reply)')
    await Bun.sleep(2_500)
    expect(session.host.submits).toHaveLength(1)
  }, 90_000)

  test("the person's 👍 Looks good reaches the session once, after the Undo window, as one short turn naming the message; the window says Delivered", async () => {
    const w = world('12-looks-good-wakes-the-session')
    startInbox(w)
    const session = await open(w, 'session-ack')
    // The wake turn runs until ended here: a turn that ends having sent nothing posts its last words in the thread (#5925).
    session.holdPluginTurns = true
    const sent = await send(session, w, 'Merged the refund fix. CI is green on main; nothing needs you here.')
    const { port } = registry(w)
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    const pressed = Date.now()
    const response = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${sent.message_id}/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ serverSession: health.serverSession }),
    })
    expect(response.status).toBe(200)
    w.proof(`> the person presses 👍 Looks good in the Inbox window on ${sent.message_id}`)

    const turn = await waitFor('the 👍 turn', () => session.turns.find((t) => t.text.includes(inboxAckLine(sent.message_id))), 40_000)
    // Not before the Undo window (10 s) passed.
    expect(Date.now() - pressed).toBeGreaterThanOrEqual(9_500)
    await Bun.sleep(3_000)
    expect(session.host.submits).toHaveLength(1)
    const text = session.host.submits[0]!
    const lines = text.split('\n')
    expect(lines).toHaveLength(4)
    // The 👍 closes with its thread alone.
    expect(lines.slice(2)).toEqual(['', `[thread ${sent.thread_id}]`])
    const noteId = /\((msg_[0-9A-Z]+)\)$/.exec(lines[0]!)![1]!
    const subject = (await thread(w, sent.thread_id)).subject
    expect(lines[0]).toBe(`Plannotator Inbox: ${subject} (${noteId})`)
    expect(lines[1]).toBe(`The person reacted 👍 Looks good to your message (${sent.message_id}). Take it as a go.`)
    expect(text).toBe(inboxWakeText({ id: noteId, thread_id: sent.thread_id, subject, body: lines[1]!, ack_of: sent.message_id }))
    w.proof(`turn.start ${turn.id}:\n${turn.text}\n`)

    const ack = await waitFor('the delivered 👍', async () => {
      const message = (await thread(w, sent.thread_id)).messages.find((m) => m.id === sent.message_id) as ThreadMessage & { ack?: { delivered_at?: string | null } }
      return message.ack?.delivered_at ? message.ack : null
    })
    // The note that carried it is not a message of the thread.
    expect((await thread(w, sent.thread_id)).messages.map((m) => m.id)).toEqual([sent.message_id])
    session.endTurn()
    w.proof(`thread shows: 👍 Looks good · Delivered to Claude Code, ${ack.delivered_at}`)
    await Bun.sleep(2_500)
    expect(session.host.submits).toHaveLength(1)
  }, 90_000)

  test('a typed prompt goes first: a reply waits while the person works, and a prompt typed into the reply turn takes it over without a second delivery or an abort', async () => {
    const w = world('04-take-over')
    startInbox(w)
    const session = await open(w, 'session-busy')
    const asked = await send(session, w, QUESTION)

    await session.type('Refactor the webhook handler while you wait.')
    const replyId = await personSends(w, asked.message_id, 'Fail the job and alert.')
    await Bun.sleep(3_500)
    expect(session.host.submits).toEqual([])
    // Typed into the person's own running turn: still theirs, still waiting.
    await session.type('Also rename the file.')
    await Bun.sleep(1_500)
    expect(session.host.submits).toEqual([])
    w.proof('the person\'s turn runs: the reply waits in the mod (0 submits after 5 s)')
    session.endTurn()
    // At idle the person types again before the grace passed: that turn goes first.
    await session.type('One more thing: add a test.')
    await Bun.sleep(2_500)
    expect(session.host.submits).toEqual([])
    w.proof('the person typed at idle: their turn goes first (0 submits)')

    session.holdPluginTurns = true
    session.endTurn()
    const turn = await waitFor('the wake turn', () => session.turns.find((t) => t.text.includes(replyId)))
    // The person types into the reply's own turn: the rest of the turn is theirs.
    await session.type('Actually, hold off on that.')
    await Bun.sleep(2_500)
    session.endTurn()
    await Bun.sleep(2_500)
    expect(session.host.submits).toHaveLength(1)
    expect(session.host.aborted).toEqual([])
    const delivered = (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery
    expect(delivered?.state).toBe('delivered')
    w.proof(`reply turn ${turn.id} taken over by a typed prompt: 1 submit, 0 aborts, delivered once at ${delivered?.at}`)
  }, 90_000)

  test('/clear follows the new session id: a reply to the old session is not delivered into the new one, and the new session gets its own', async () => {
    const w = world('05-clear')
    startInbox(w)
    const session = await open(w, 'session-before-clear')
    const before = await send(session, w, 'Which branch should the hotfix go on?')
    session.clear('session-after-clear')
    const oldReply = await personSends(w, before.message_id, 'release/2.4')
    await Bun.sleep(4_000)
    expect(session.host.submits).toEqual([])
    w.proof(`after /clear: the reply ${oldReply} to session-before-clear is not delivered into session-after-clear`)

    const after = await send(session, w, 'Ship the hotfix now or after QA?')
    expect((await thread(w, after.thread_id)).messages[0]?.author.session).toBe('session-after-clear')
    const newReply = await personSends(w, after.message_id, 'After QA.')
    await waitFor('the new session\'s wake', () => session.host.submits.length === 1)
    expect(session.host.submits[0]).toContain(`(${newReply})`)
    // The old session's reply still waits for it on the Inbox (a resume gets it).
    const poll = await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/bridge/poll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${registry(w).token}` },
      body: JSON.stringify({ session: 'session-before-clear', waitMs: 0 }),
    })
    expect(((await poll.json()) as { commands: { id: string }[] }).commands.map((c) => c.id)).toEqual([oldReply])
    w.proof(`session-after-clear got only its own reply ${newReply}; ${oldReply} still waits for session-before-clear`)
  }, 90_000)

  test('two Claude Code processes on one session deliver each reply exactly once, in the process the person last worked in', async () => {
    const w = world('06-two-processes')
    startInbox(w)
    const first = await open(w, 'session-twice')
    const second = await open(w, 'session-twice')
    const asked = await send(first, w, QUESTION)
    const replyId = await personSends(w, asked.message_id, 'Retry with the same key.')
    await waitFor('one delivery', () => first.host.submits.length + second.host.submits.length >= 1)
    await Bun.sleep(4_000)
    expect(first.host.submits.length + second.host.submits.length).toBe(1)
    // The tool call in `first` made it the person's process.
    expect(first.host.submits).toHaveLength(1)
    w.proof(`reply ${replyId}: first ${first.host.submits.length}, second ${second.host.submits.length}`)

    // The person moves to the second process and types there: the next reply lands there, once.
    await second.type('Continue from here.')
    second.endTurn()
    const next = await send(second, w, 'And the 410 case?')
    await Bun.sleep(6_000)
    const nextReply = await personSends(w, next.message_id, 'Treat 410 as done.')
    await waitFor('the second delivery', () => first.host.submits.length + second.host.submits.length >= 2)
    await Bun.sleep(4_000)
    expect(first.host.submits).toHaveLength(1)
    expect(second.host.submits).toHaveLength(1)
    expect(second.host.submits[0]).toContain(`(${nextReply})`)
    w.proof(`reply ${nextReply} after the person moved to the second process: first ${first.host.submits.length}, second ${second.host.submits.length}`)
  }, 90_000)

  test("the agent's answer to a wake lands in the same thread: send_message with reply_to set to the id the wake's first line names (a named thread too)", async () => {
    const w = world('08-answer-after-wake')
    startInbox(w)
    const session = await open(w, 'session-answer')
    // The wake turn runs until ended here: a turn that ends having sent nothing posts its last words in the thread (#5925).
    session.holdPluginTurns = true
    const asked = await session.callInbox({ action: 'send_message', body: QUESTION, thread: 'refund-webhooks' }, w.project)
    if ('deny' in asked) throw new Error(asked.deny)
    const sent = JSON.parse(asked.text.slice(asked.text.indexOf('{'))) as { message_id: string; thread_id: string }
    w.proof(`> plannotator_inbox send_message thread "refund-webhooks"\n${asked.text}\n`)
    const replyId = await personSends(w, sent.message_id, 'Retry with the same key.')
    await waitFor('the wake turn', () => session.host.submits.length === 1)
    const wake = session.host.submits[0]!
    // What the fixed line tells the agent to do, read from the turn as the agent reads it.
    const header = /^Plannotator Inbox: .* \((msg_[0-9A-Z]+)\)$/.exec(wake.split('\n')[0]!)
    expect(header?.[1]).toBe(replyId)
    expect(wake.split('\n')[1]).toContain('reply_to set to the id in parentheses on the line above')
    const answer = await session.callInbox({ action: 'send_message', reply_to: header![1], body: 'Done: retries reuse the key.' }, w.project)
    if ('deny' in answer) throw new Error(answer.deny)
    session.endTurn()
    const answered = JSON.parse(answer.text.slice(answer.text.indexOf('{'))) as { thread_id: string; new_thread: boolean }
    expect(answered.thread_id).toBe(sent.thread_id)
    expect(answered.new_thread).toBe(false)
    const t = await thread(w, sent.thread_id)
    expect(t.messages.map((m) => m.author.kind)).toEqual(['agent', 'person', 'agent'])
    w.proof(`wake line 1: ${wake.split('\n')[0]}\n> plannotator_inbox send_message reply_to ${header![1]}\nlanded in ${answered.thread_id} (the asked thread ${sent.thread_id}), new_thread ${answered.new_thread}`)
    // Why the line says reply_to: without it the answer would start another thread.
    const loose = await session.callInbox({ action: 'send_message', body: 'An answer without reply_to.' }, w.project)
    if ('deny' in loose) throw new Error(loose.deny)
    expect((JSON.parse(loose.text.slice(loose.text.indexOf('{'))) as { thread_id: string }).thread_id).not.toBe(sent.thread_id)
    w.proof('the same answer without reply_to lands in a different thread')
  }, 90_000)

  test('a dead Inbox is started detached by the first tool call, with no browser tab, and the message lands', async () => {
    const w = world('07-dead-inbox-started')
    const first = startInbox(w)
    const session = await open(w, 'session-dead')
    expect(session.inboxTools).not.toBeNull()
    expect(await killInbox(w)).toBe(first.pid)
    w.proof(`killed the Inbox (pid ${first.pid}); inbox.json stays`)

    const sent = await send(session, w, 'Is the staging deploy green?')
    const now = registry(w)
    expect(now.pid).not.toBe(first.pid)
    expect((await thread(w, sent.thread_id)).messages[0]?.body).toBe('Is the staging deploy green?')
    expect(existsSync(w.browserMarker)).toBe(false)
    w.proof(`the tool call started a new Inbox (pid ${now.pid}) through plannotator inbox --background; no browser opened`)

    // A new session whose Inbox is stopped still gets the tool, from the list the Inbox last offered.
    expect(await killInbox(w)).toBe(now.pid)
    const later = await open(w, 'session-dead-2')
    expect(later.inboxTools?.map((tool) => tool.name)).toEqual(session.inboxTools?.map((tool) => tool.name))
    w.proof('a session starting while the Inbox is stopped registers the tool from the list the Inbox last offered')
  }, 90_000)

  test("project_path names the project for a session working in another folder; a bad one is refused before the Inbox is reached", async () => {
    const w = world('07b-project-path')
    const first = startInbox(w)
    const notes = join(w.root, 'meeting-notes')
    mkdirSync(notes, { recursive: true })
    writeFileSync(join(w.project, 'replay.sh'), '#!/bin/sh\necho replay\n')
    const session = await open(w, 'session-notes')

    const named = await session.callInbox({ action: 'send_message', body: 'The script I ran.', project_path: '../refund-service', attachments: ['replay.sh'] }, notes)
    if ('deny' in named) throw new Error(named.deny)
    const sent = JSON.parse(named.text.slice(named.text.indexOf('{'))) as { thread_id: string; attachments: { kind: string }[] }
    expect((await thread(w, sent.thread_id)).project.root).toBe(w.project)
    expect(sent.attachments[0]?.kind).toBe('code')
    // Without it, the session's own project (where it started), wherever the shell stands; a relative attachment is
    // still the file in the folder the agent works in.
    writeFileSync(join(notes, 'minutes.md'), '# Minutes\n')
    const plain = await session.callInbox({ action: 'send_message', body: 'From the notes folder.', attachments: ['minutes.md'] }, notes)
    if ('deny' in plain) throw new Error(plain.deny)
    const plainSent = JSON.parse(plain.text.slice(plain.text.indexOf('{'))) as { thread_id: string; attachments: { name: string; kind: string }[] }
    expect((await thread(w, plainSent.thread_id)).project.root).toBe(w.project)
    expect(plainSent.attachments.map((a) => [a.name, a.kind])).toEqual([['minutes.md', 'markdown']])
    w.proof(`project_path "../refund-service" from ${notes} landed in ${w.project}; without it, also in ${w.project} (the session's folder), with notes/minutes.md attached`)

    // Claude Code's guard (early-run.ts) refuses any process whose argv repeats a text of a call that has not run.
    // A project_path is such a text. The mod checks it with `$.fs.stat` and doesn't start a process for it.
    for (const given of ['../refund-service', w.project, '.']) {
      session.host.onRun = (argv) => {
        if (argv.includes(given)) throw new Error('plannotator: $.process.run: this repeats a Bash call that is not allowed; serve an allowed call at tool.run')
      }
      const guarded = await session.callInbox({ action: 'send_message', body: `Filed as ${given}.`, project_path: given }, given === '.' ? w.project : notes)
      if ('deny' in guarded) throw new Error(guarded.deny)
      const guardedSent = JSON.parse(guarded.text.slice(guarded.text.indexOf('{'))) as { thread_id: string }
      expect((await thread(w, guardedSent.thread_id)).project.root, given).toBe(w.project)
    }
    session.host.onRun = () => undefined
    w.proof(`behind the guard, project_path "../refund-service", "${w.project}" and "." all landed in ${w.project}`)

    // An engine that will not look is reported as that, never as a missing folder.
    session.host.onStat = () => {
      throw new Error('plannotator: $.fs.stat: not allowed failed: DENIED')
    }
    const unchecked = await session.callInbox({ action: 'send_message', body: 'x', project_path: '../refund-service' }, notes)
    expect('deny' in unchecked && unchecked.deny).toContain('could not check project_path ../refund-service')
    session.host.onStat = () => undefined

    expect(await killInbox(w)).toBe(first.pid)
    for (const bad of ['../missing', join(w.project, 'replay.sh'), 'two\nlines']) {
      const refused = await session.callInbox({ action: 'send_message', body: 'x', project_path: bad }, notes)
      expect('deny' in refused && refused.deny, bad).toContain('project_path')
    }
    // Nothing started the stopped Inbox: the registry still names the dead one.
    expect(registry(w).pid).toBe(first.pid)
  }, 60_000)

  // The failure this guards: the person's first prompt waits for session.start,
  // and `$.http.fetch` gives up only after 30 s, so an Inbox that accepts and
  // never answers (stopped with Ctrl-Z, a port another server holds) held every
  // Claude Code start for 30 s.
  test('a wedged Inbox (accepts, never answers) does not hold session start: the list it last offered stands within the bound', async () => {
    const w = world('08-wedged-inbox')
    const wedged = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
    const registryPath = join(w.dataDir, 'inbox', 'inbox.json')
    // A pid that has exited: afterEach kills whatever pid the registry names.
    const exited = Bun.spawnSync(['true']).pid
    try {
      mkdirSync(join(w.dataDir, 'inbox'), { recursive: true })
      writeFileSync(
        registryPath,
        JSON.stringify({ v: 1, pid: exited, port: wedged.port, token: 'x'.repeat(32), serverSession: 'wedged', url: `http://127.0.0.1:${wedged.port}/` }),
      )
      const remembered = [{ name: 'send_message', description: 'Send.', inputSchema: { type: 'object', properties: { body: { type: 'string' } } } }]
      w.store.set(STORE_INBOX_TOOLS, { tools: remembered })
      const started = Date.now()
      const session = await open(w, 'session-wedged')
      const took = Date.now() - started
      expect(session.inboxTools?.map((tool) => tool.name)).toEqual(['send_message'])
      expect(took).toBeLessThan(INBOX_DISCOVER_TIMEOUT_MS + 2_000)
      w.proof(`registry names a port that accepts and never answers: session start took ${took} ms and kept the remembered list`)
    } finally {
      rmSync(registryPath, { force: true })
      wedged.stop(true)
    }
  }, 20_000)
  // Plan step 8, record 5.x: New message. The failure this guards: the person
  // writes to a live session of the project and it never arrives, arrives
  // twice, or lands in a session the person did not pick.
  test('a reply that waited through a turn says what the thread holds at delivery: once, with the fresher words', async () => {
    const w = world('03a-waited-through-a-turn')
    startInbox(w)
    const session = await open(w, 'session-waits')
    const update = await send(session, w, 'Run finished. The export now streams rows to the file.')
    await session.startTurn('Refactor the webhook handler.')
    const replyId = await personSends(w, update.message_id, 'Keep going.')
    // The link polls while the turn runs, so it already holds the reply as the thread was then.
    await Bun.sleep(3_000)
    expect(session.host.submits).toEqual([])
    const asked = await session.callInbox({ action: 'send_message', body: QUESTION, reply_to: update.message_id }, w.project)
    expect('deny' in asked).toBe(false)
    await session.endTurn('Done.')
    await waitFor('the wake turn', () => session.turns.find((t) => t.text.includes(replyId)))
    await Bun.sleep(3_000)
    expect(session.host.submits).toHaveLength(1)
    expect(session.host.submits[0]!.split('\n')[2]).toBe(`[Thread ${update.thread_id}: 3 messages, 1 question open, don't re-ask it; if the reply answers it, use answered_in_reply. If your work changed it (new pictures, choices or words), ask the new version and put the old one's id in supersedes, so its card closes. If your work settled it, or it no longer matters, take it back: put its id in supersedes on your next message here. Your last message was just now]`)
  }, 120_000)

  test('New message: the polls make both sessions of the project live (the writer first); the message reaches the picked session once, as a turn; a gone session is refused', async () => {
    const w = world('09-new-message')
    startInbox(w)
    const writer = await open(w, 'session-writer')
    const asked = await send(writer, w, 'Run finished. The export now streams rows to the file.')
    const other = await open(w, 'session-other')
    const { port } = registry(w)
    const live = await waitFor('both sessions live', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${asked.thread_id}/sessions`)).json()) as {
        sessions: { session: string; host: string; busy: boolean | null; wrote_thread: boolean }[]
      }
      return model.sessions.length === 2 ? model.sessions : null
    })
    expect(live.map((s) => [s.session, s.host, s.wrote_thread, s.busy])).toEqual([
      ['session-writer', 'claude-code', true, false],
      ['session-other', 'claude-code', false, false],
    ])
    w.proof(`live sessions of the thread's project, from the mod's polls (project_path = ${w.project}):\n${JSON.stringify(live, null, 2)}\n`)

    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    const post = (session: string, body: string, key: string) =>
      fetch(`http://127.0.0.1:${port}/api/inbox/threads/${asked.thread_id}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({ serverSession: health.serverSession, session, body, idempotency_key: key }),
      })
    const words = 'While you are in there, add a header row to the CSV export.'
    const response = await post('session-other', words, 'nm-1')
    expect(response.status).toBe(200)
    const message = ((await response.json()) as { message: { id: string; to: unknown; reply_to: unknown } }).message
    expect(message).toMatchObject({ reply_to: null, to: { host: 'claude-code', session: 'session-other' } })
    // A double press of Send writes nothing new.
    expect(((await (await post('session-other', words, 'nm-1')).json()) as { replayed: boolean; message: { id: string } })).toMatchObject({ replayed: true, message: { id: message.id } })

    const turn = await waitFor('the New message turn', () => other.turns.find((t) => t.text.includes(message.id)))
    await Bun.sleep(3_000)
    expect(other.host.submits.map(withoutContext)).toEqual([inboxWakeText({ type: 'message', id: message.id, thread_id: asked.thread_id, subject: 'Run finished. The export now streams rows to the file.', body: words, done_known: true })])
    const lines = other.host.submits[0]!.split('\n')
    expect(lines[0]).toBe(`Plannotator Inbox: Run finished. The export now streams rows to the file. (${message.id})`)
    expect(lines[1]).toBe(INBOX_MESSAGE_INSTRUCTION)
    expect(other.host.submits[0]!.endsWith(`\n\n${words}\n\n${INBOX_DONE_WAKE_LINE}\n\n${INBOX_WAKE_CLOSING_LINE}`)).toBe(true)
    expect(writer.host.submits).toEqual([])
    w.proof(`turn.start ${turn.id} in session-other:\n${turn.text}\n\nsession-writer submits: ${writer.host.submits.length}`)

    const delivered = await waitFor('the delivery record', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === message.id)?.delivery)
    expect(delivered).toMatchObject({ state: 'delivered', host: 'claude-code', session: 'session-other' })
    w.proof(`thread shows: Delivered to Claude Code, ${delivered.at}`)

    // The wake's fixed line asks for reply_to set to the id it names: that answer lands in the same thread.
    const answer = await other.callInbox({ action: 'send_message', body: 'Added the header row.', reply_to: message.id }, w.project)
    if ('deny' in answer) throw new Error(answer.deny)
    expect((await thread(w, asked.thread_id)).messages.at(-1)).toMatchObject({ body: 'Added the header row.', author: { kind: 'agent', session: 'session-other' } })
    w.proof('session-other answered with reply_to the id in the wake: the answer is the last message of the same thread')

    // The picked session quits: it is not live once its last poll is 30 s old,
    // and a message to it is refused, nothing written.
    other.quit()
    const before = (await thread(w, asked.thread_id)).messages.length
    await waitFor('session-other no longer live', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${asked.thread_id}/sessions`)).json()) as { sessions: { session: string }[] }
      return model.sessions.every((s) => s.session !== 'session-other') ? true : null
    }, 60_000)
    const refused = await post('session-other', 'Are you there?', 'nm-2')
    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { code: string }).code).toBe('session_not_live')
    expect((await thread(w, asked.thread_id)).messages).toHaveLength(before)
    w.proof('session-other quit: gone from the live list after 30 s; a New message to it answers 409 session_not_live and writes nothing')
  }, 120_000)

  test('the asking session ended and the person sent the reply to another live session: that session is woken once, with the line saying the asker ended; the asker is not', async () => {
    const w = world('10-ended-session-reply')
    startInbox(w)
    const asker = await open(w, 'session-asker')
    const asked = await send(asker, w, QUESTION)
    asker.quit()
    const taker = await open(w, 'session-taker')
    const { port } = registry(w)
    await waitFor('the other session live', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${asked.thread_id}/sessions`)).json()) as { sessions: { session: string }[] }
      return model.sessions.some((s) => s.session === 'session-taker') ? true : null
    })
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    const words = 'Retry with the same key.'
    const response = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${asked.message_id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: 'ended-1', words, to: { host: 'claude-code', session: 'session-taker' } }),
    })
    expect(response.status).toBe(200)
    const reply = ((await response.json()) as { reply: { id: string; body: string } }).reply
    w.proof(`> the person picks session-taker at Send (session-asker has ended)\n${reply.body}\n`)

    const turn = await waitFor('the redirected reply turn', () => taker.turns.find((t) => t.text.includes(reply.id)))
    await Bun.sleep(3_000)
    expect(taker.host.submits.map(withoutContext)).toEqual([
      inboxWakeText({ id: reply.id, subject: 'What should the worker do on a Stripe 409?', thread_id: asked.thread_id, body: bodyInWake(reply.body), redirected_from: 'Claude Code', done_known: true }),
    ])
    const lines = taker.host.submits[0]!.split('\n')
    expect(lines[1]).toBe(INBOX_WAKE_INSTRUCTION)
    expect(lines[2]).toBe(inboxRedirectedLine('Claude Code', reply.id))
    expect(asker.host.submits).toEqual([])
    w.proof(`turn.start ${turn.id} in session-taker:\n${turn.text}`)

    const delivered = await waitFor('the delivery record', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === reply.id)?.delivery)
    expect(delivered).toMatchObject({ state: 'delivered', host: 'claude-code', session: 'session-taker' })
    w.proof(`thread shows: Delivered to Claude Code (another session), ${delivered.at}`)
  }, 120_000)

  test("tags: the person tags another live session in the owner's reply; each is woken once, the owner told who else got it, the tagged one told to read the thread first; the tagged one's read never swallows the owner's wake", async () => {
    const w = world('10b-tagged-sessions')
    startInbox(w)
    const owner = await open(w, 'session-owner')
    const asked = await send(owner, w, QUESTION)
    const tagged = await open(w, 'session-tagged')
    const { port } = registry(w)
    // The mod says it understands tags: the window offers the session.
    await waitFor('the tagged session taggable', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${asked.thread_id}/taggable`)).json()) as { sessions: { session: string; taggable: boolean }[] }
      return model.sessions.some((s) => s.session === 'session-tagged' && s.taggable) ? true : null
    })
    // The owner is busy, so its wake waits; the tagged session reads the thread first meanwhile (as its wake will tell it).
    await owner.startTurn('Refactor the webhook handler.')
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    const response = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${asked.message_id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({
        serverSession: health.serverSession,
        idempotency_key: 'tag-1',
        words: 'Retry with the same key. @Claude Code (another session) add a test for the 409 path.',
        tags: [{ host: 'claude-code', session: 'session-tagged', label: 'Claude Code (another session)' }],
      }),
    })
    expect(response.status).toBe(200)
    const reply = ((await response.json()) as { reply: { id: string; body: string } }).reply
    w.proof(`> the person tags session-tagged in the reply to session-owner\n${reply.body}\n`)

    const tagTurn = await waitFor('the tagged turn', () => tagged.turns.find((t) => t.text.includes(reply.id)))
    expect(tagged.host.submits.map(withoutContext)).toEqual([
      inboxWakeText({ id: reply.id, subject: 'What should the worker do on a Stripe 409?', thread_id: asked.thread_id, body: bodyInWake(reply.body), tagged: { owner: 'Claude Code' } }),
    ])
    const tagLines = tagged.host.submits[0]!.split('\n')
    expect(tagLines[1]).toBe(INBOX_TAGGED_INSTRUCTION)
    expect(tagLines[2]).toBe(inboxTaggedLine('Claude Code', reply.id))
    w.proof(`turn.start ${tagTurn.id} in session-tagged:\n${tagTurn.text}`)
    // It reads the thread, as told, before the owner's turn ends.
    const read = await tagged.callInbox({ action: 'read_thread', message_id: reply.id }, w.project)
    expect('deny' in read).toBe(false)

    expect(owner.host.submits).toEqual([])
    await owner.endTurn('Done.')
    const ownerTurn = await waitFor('the owner turn', () => owner.turns.find((t) => t.text.includes(reply.id)))
    await Bun.sleep(3_000)
    expect(owner.host.submits.map(withoutContext)).toEqual([
      inboxWakeText({ id: reply.id, subject: null, thread_id: asked.thread_id, body: bodyInWake(reply.body), also_tagged: ['Claude Code'], done_known: true }),
    ])
    expect(owner.host.submits[0]!.split('\n')[2]).toBe(inboxAlsoTaggedLine(['Claude Code']))
    // Each woken once, no more.
    expect(tagged.host.submits).toHaveLength(1)
    w.proof(`turn.start ${ownerTurn.id} in session-owner:\n${ownerTurn.text}`)

    const message = await waitFor('both deliveries', async () => {
      const found = (await thread(w, asked.thread_id)).messages.find((m) => m.id === reply.id) as ThreadMessage & { tags?: { delivery?: { session: string } | null }[] }
      return found?.delivery && found.tags?.[0]?.delivery ? found : null
    })
    expect(message.delivery).toMatchObject({ session: 'session-owner' })
    expect(message.tags?.[0]?.delivery).toMatchObject({ session: 'session-tagged' })
    w.proof(`thread shows: Delivered to Claude Code; Delivered to Claude Code (another session)`)
  }, 120_000)

  test('compose: the person starts a thread with a session that never wrote in the Inbox; it arrives once as a new-thread turn, the answer lands in that thread, and the session\'s next message starts its own', async () => {
    const w = world('11-compose-new-thread')
    startInbox(w)
    const session = await open(w, 'session-compose')
    // The wake turn runs until ended here: a turn that ends having sent nothing posts its last words in the thread (#5925).
    session.holdPluginTurns = true
    const { port } = registry(w)
    // The mod's poll says where it works: listed under the project before it ever wrote.
    const listed = await waitFor('the session in the live list', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/sessions`)).json()) as {
        projects: { project: { id: string | null; root: string }; sessions: { session: string; host: string; busy: boolean | null }[] }[]
      }
      return model.projects.find((group) => group.project.root === w.project && group.sessions.some((s) => s.session === 'session-compose')) ?? null
    })
    expect(listed.project.id).toBeNull()
    w.proof(`live sessions in every project (GET /api/inbox/sessions):\n${JSON.stringify(listed, null, 2)}\n`)

    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    const words = 'Idea: show which session wrote each thread.\n\nA small chip on each row would do.'
    const response = await fetch(`http://127.0.0.1:${port}/api/inbox/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ serverSession: health.serverSession, to: { host: 'claude-code', session: 'session-compose' }, body: words, idempotency_key: 'compose-1' }),
    })
    expect(response.status).toBe(200)
    const message = ((await response.json()) as { message: { id: string; thread_id: string } }).message
    w.proof(`> the person sends from compose to session-compose: ${message.id}`)

    const turn = await waitFor('the new-thread turn', () => session.turns.find((t) => t.text.includes(message.id)))
    await Bun.sleep(3_000)
    // The thread's subject is its short name; the wake asks the session to name the thread (its chip).
    expect(session.host.submits).toEqual([inboxWakeText({ type: 'message', new_thread: true, name_thread: true, id: message.id, subject: 'Idea: show which session wrote each thread', thread_id: message.thread_id, body: words, done_known: true })])
    expect(session.host.submits[0]!.split('\n').slice(1, 3)).toEqual([INBOX_NEW_THREAD_INSTRUCTION, INBOX_NAME_THREAD_LINE])
    w.proof(`turn.start ${turn.id} in session-compose:\n${turn.text}\n`)
    const delivered = await waitFor('the delivery record', async () => (await thread(w, message.thread_id)).messages[0]?.delivery)
    expect(delivered).toMatchObject({ host: 'claude-code', session: 'session-compose' })

    // The answer names the thread through the tool's own `thread` field: the name round-trips to the chip.
    const answer = await session.callInbox({ action: 'send_message', body: "I'll add the chip after this fix.", reply_to: message.id, thread: 'Session chip' }, w.project)
    if ('deny' in answer) throw new Error(answer.deny)
    expect(JSON.stringify(answer)).toContain('Named this thread: Session chip.')
    session.endTurn()
    const named = await thread(w, message.thread_id)
    expect(named.messages.map((m) => m.author.kind)).toEqual(['person', 'agent'])
    expect(named.thread_name).toBe('Session chip')
    w.proof(`> plannotator_inbox send_message reply_to ${message.id} thread "Session chip"\nthe thread's name: ${named.thread_name}`)
    // Without reply_to, the session's next message starts its own thread.
    const own = await send(session, w, 'Unrelated: the export is done.')
    expect(own.thread_id).not.toBe(message.thread_id)
    w.proof('the answer with reply_to landed in the person\'s thread; the session\'s next message without reply_to started its own thread')
  }, 120_000)

  test('Send now while Claude works: the session says it can, the window reads it as queued and busy, and the reply goes into the running turn at once (one user row, no turn); the next request carries it; Delivered', async () => {
    const w = world('12-send-now-into-the-running-turn')
    startInbox(w)
    const session = await open(w, 'session-send-now')
    const asked = await send(session, w, QUESTION)
    const { port } = registry(w)

    // Claude is working (a long turn: background subagents' notifications keep starting turns).
    await session.startTurn('Refactor the webhook handler.')
    const replyId = await personSends(w, asked.message_id, 'Retry with the same key.')
    // What the window reads under the reply: queued, the session busy, Send now offered.
    const connection = await waitFor('the busy connection', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${asked.thread_id}/sessions?asker=session-send-now`)).json()) as {
        asker: { connection: { busy: boolean | null; send_now: boolean } | null }
      }
      return model.asker.connection?.busy === true ? model.asker.connection : null
    })
    expect(connection).toMatchObject({ busy: true, send_now: true })
    await Bun.sleep(2_500)
    expect(session.host.submits).toEqual([])
    expect(session.host.appended).toEqual([])
    w.proof('Claude works: the reply is queued (0 submits, 0 rows after 2.5 s); the sessions route says busy, send_now')

    // The person presses Send now.
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    const pressed = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${replyId}/send-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ serverSession: health.serverSession }),
    })
    expect(pressed.status).toBe(200)
    w.proof(`> the person presses Send now on ${replyId}`)
    const row = await waitFor('the row in the running turn', () => session.host.appended[0])
    const reply = (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)!
    expect(withoutContext(row)).toBe(inboxWakeText({ id: replyId, thread_id: asked.thread_id, subject: null, body: bodyInWake(reply.body), done_known: true }))
    expect(session.host.notices).toHaveLength(1)
    expect(session.host.submits).toEqual([])
    w.proof(`$.session.append (user row, into the running turn):\n${row}\n`)
    // A tool runs: Claude has not read it, so it is handed over, not delivered, and stays so past a claim's refresh.
    await Bun.sleep(6_500)
    expect((await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery ?? null).toBeNull()
    const held = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${asked.thread_id}/sessions?asker=session-send-now`)).json()) as { asker: { connection: { handed?: string[]; uncertain?: string[] } } }
    expect(held.asker.connection.handed).toEqual([replyId])
    expect(held.asker.connection.uncertain).toBeUndefined()

    // The turn's next model request carries it, then the turn ends: no extra turn, no second delivery.
    session.step()
    const delivered = await waitFor('the delivery record', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery)
    expect(delivered).toMatchObject({ host: 'claude-code', session: 'session-send-now' })
    session.endTurn()
    await Bun.sleep(2_500)
    expect(session.host.submits).toEqual([])
    expect(session.host.appended).toHaveLength(1)
    expect(session.host.aborted).toEqual([])
    w.proof('the next request carried it; the turn ended: 0 submits, 1 row, 0 aborts')
  }, 120_000)

  test('Send now as the turn was making its last request: no request carried the row, so one short turn points Claude at it', async () => {
    const w = world('13-send-now-as-the-turn-ends')
    startInbox(w)
    const session = await open(w, 'session-late')
    const asked = await send(session, w, QUESTION)
    const { port } = registry(w)
    await session.startTurn('Write the summary.')
    const replyId = await personSends(w, asked.message_id, 'Fail the job and alert.')
    await waitFor('the busy connection', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${asked.thread_id}/sessions?asker=session-late`)).json()) as {
        asker: { connection: { busy: boolean | null } | null }
      }
      return model.asker.connection?.busy === true
    })
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${replyId}/send-now`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
          body: JSON.stringify({ serverSession: health.serverSession }),
        })
      ).status,
    ).toBe(200)
    await waitFor('the row in the running turn', () => session.host.appended[0])
    // The turn ends with no model request after the row.
    session.endTurn()
    const follow = await waitFor('the follow-up turn', () => session.host.submits[0])
    expect(follow).toBe(inboxSentNowFollowUpText({ id: replyId, subject: null, type: 'reply' }))
    await waitFor('the delivery record', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery)
    await Bun.sleep(2_000)
    expect(session.host.submits).toHaveLength(1)
    w.proof(`the turn ended before reading it: one follow-up turn:\n${follow}\n`)
  }, 120_000)

  /** Send now pressed on a reply, as the window does. */
  async function pressSendNow(w: World, replyId: string): Promise<void> {
    const { port } = registry(w)
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    const pressed = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${replyId}/send-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ serverSession: health.serverSession }),
    })
    expect(pressed.status).toBe(200)
  }

  /** The person's Take back; its status (409: it may have gone in). */
  async function pressTakeBack(w: World, replyId: string): Promise<number> {
    const { port } = registry(w)
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
    return (await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${replyId}/take-back`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ serverSession: health.serverSession }) })).status
  }

  /** Waits until the Inbox has heard this session busy (its poll said so). */
  async function busyKnown(w: World, threadId: string, session: string): Promise<void> {
    await waitFor('the busy connection', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads/${threadId}/sessions?asker=${session}`)).json()) as {
        asker: { connection: { busy: boolean | null; send_now: boolean } | null }
      }
      return model.asker.connection?.busy === true && model.asker.connection.send_now === true
    })
  }

  for (const ends of ['the next step takes them', 'the turn ends first', 'Esc'] as const) {
    test(`Send now where the engine takes a person's words: they go in as theirs, our lines as a note; ${ends}`, async () => {
      const w = world(`13-own-words-${ends.replaceAll(' ', '-').replace("'", '')}`)
      startInbox(w)
      const session = await open(w, 'session-own')
      session.takesPersonsWords()
      const asked = await send(session, w, QUESTION)
      await session.startTurn('Refactor the handler.')
      const replyId = await personSends(w, asked.message_id, 'Use tea.')
      await busyKnown(w, asked.thread_id, 'session-own')
      await pressSendNow(w, replyId)
      await waitFor("the person's words", () => session.personsWords[0])
      expect(session.personsWords).toEqual(['Use tea.'])
      expect(session.host.appended).toHaveLength(1)
      expect(session.host.appended[0]).toContain(replyId)
      expect(session.host.appended[0]).not.toContain('Use tea.')
      const delivery = async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery ?? null
      await Bun.sleep(1_500)
      expect(await delivery()).toBeNull()

      if (ends === 'the next step takes them') session.step()
      else if (ends === 'the turn ends first') session.endTurn()
      else session.stop()
      if (ends === 'Esc') {
        // None of them went in: the whole reply waits, no longer handed over, and goes in once when the person types again.
        await waitFor('no longer handed over', async () => {
          const model = (await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads/${asked.thread_id}/sessions?asker=session-own`)).json()) as { asker: { connection: { handed?: string[] } | null } }
          return model.asker.connection && !model.asker.connection.handed?.includes(replyId)
        })
        expect(await delivery()).toBeNull()
        await session.type('Go on.')
        session.endTurn()
        await waitFor('the whole reply', () => session.turns.find((turn) => turn.text.includes('Use tea.') && turn.text.includes(replyId)))
      }
      await waitFor('the delivery record', delivery)
      await Bun.sleep(2_500)
      expect(session.personsWords).toHaveLength(1)
      expect(session.turns.filter((turn) => turn.text.includes(replyId))).toHaveLength(ends === 'Esc' ? 1 : 0)
      if (ends === 'the turn ends first') expect(session.turns.at(-1)?.text).toBe('Use tea.')
    }, 120_000)
  }

  for (const refused of ['Esc', 'a limit, and the turn runs on'] as const) test(`${refused} before Claude's next step: the reply's words did not go in, so it can be taken back, and then reaches Claude never`, async () => {
    const w = world(`13-own-words-take-back-${refused.slice(0, 3)}`)
    startInbox(w)
    const session = await open(w, 'session-esc')
    session.takesPersonsWords()
    // Its report is still on its way when the person presses Esc.
    const real = session.host.fetch
    let reported = false
    session.host.fetch = async (url, init) => {
      const report = url.endsWith('/bridge/event') && (JSON.parse(init.body ?? '{}') as { type?: string }).type === 'into_turn'
      if (report) await Bun.sleep(2_000)
      const answer = await real(url, init)
      reported ||= report
      return answer
    }
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Refactor the handler.')
    const replyId = await personSends(w, asked.message_id, 'Use tea.')
    await busyKnown(w, asked.thread_id, 'session-esc')
    await pressSendNow(w, replyId)
    await waitFor("the person's words", () => session.personsWords[0])
    const takeBack = () => pressTakeBack(w, replyId)
    expect(await takeBack()).toBe(409)
    if (refused === 'Esc') session.stop()
    else session.refusePersonsWords()
    await waitFor('the report', () => reported)
    // At once: not after the 10 s the Inbox keeps what a session just asked for.
    const refusedAt = Date.now()
    await waitFor('Take back', async () => (await takeBack()) === 200)
    expect(Date.now() - refusedAt).toBeLessThan(3_000)
    await session.type('Go on.')
    session.endTurn()
    await Bun.sleep(3_000)
    expect(session.turns.some((turn) => turn.text.includes(replyId))).toBe(false)
  }, 120_000)

  test("the person's words refused while another reply is on its way: that one stays reserved and goes in once; the refused one can be taken back once it has", async () => {
    const w = world('13-own-words-refused-beside-another')
    startInbox(w)
    const session = await open(w, 'session-beside')
    session.takesPersonsWords()
    const one = await send(session, w, QUESTION)
    const two = await send(session, w, QUESTION.replace('refund', 'payout'))
    await session.startTurn('Refactor the handler.')
    const refused = await personSends(w, one.message_id, 'Use tea.')
    await busyKnown(w, one.thread_id, 'session-beside')
    await pressSendNow(w, refused)
    await waitFor("the person's words", () => session.personsWords[0])
    const other = await personSends(w, two.message_id, 'Use coffee.')
    // The other one was asked for, and its claim is not made yet: only the Inbox's short hold keeps it.
    const run = session.host.run
    let claiming = false
    let goOn = () => {}
    const gate = new Promise<void>((resolve) => (goOn = resolve))
    session.host.run = async (argv, init) => {
      if (!claiming && argv.includes('plannotator-inbox-claim') && argv.some((arg) => arg.includes(other))) {
        claiming = true
        await gate
      }
      return run(argv, init)
    }
    await pressSendNow(w, other)
    await waitFor('its claim', () => claiming)
    session.refusePersonsWords()
    // Longer than the refusal needs to be told, shorter than the 10 s of that hold.
    await Bun.sleep(3_000)
    expect(await pressTakeBack(w, other)).toBe(409)
    goOn()
    const reached = () => [...session.host.appended, ...session.personsWords, ...session.turns.map((turn) => turn.text)]
    await waitFor('the other one', () => reached().some((text) => text.includes('Use coffee.')))
    const goneInAt = Date.now()
    await waitFor('Take back', async () => (await pressTakeBack(w, refused)) === 200)
    expect(Date.now() - goneInAt).toBeLessThan(3_000)
    session.step()
    await waitFor('Delivered', async () => (await thread(w, two.thread_id)).messages.find((m) => m.id === other)?.delivery)
    session.endTurn()
    await Bun.sleep(3_000)
    expect(reached().filter((text) => text.includes('Use coffee.'))).toHaveLength(1)
    expect(session.turns.some((turn) => turn.text.includes('Use tea.'))).toBe(false)
  }, 120_000)

  test('Esc after the reply had to be called Delivered (nobody could be told it waits): the words still reach Claude, whole, once', async () => {
    const w = world('13-own-words-esc-delivered')
    startInbox(w)
    const session = await open(w, 'session-esc-delivered')
    session.takesPersonsWords()
    const real = session.host.fetch
    session.host.fetch = async (url, init) =>
      url.endsWith('/bridge/event') && (JSON.parse(init.body ?? '{}') as { type?: string }).type === 'into_turn' ? { status: 200, ok: true, text: '{"ok":true,"handed":false}' } : real(url, init)
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Refactor the handler.')
    const replyId = await personSends(w, asked.message_id, 'Use tea.')
    await busyKnown(w, asked.thread_id, 'session-esc-delivered')
    await pressSendNow(w, replyId)
    await waitFor('Delivered', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery)
    session.stop()
    await session.type('Go on.')
    session.endTurn()
    const whole = () => session.turns.filter((turn) => turn.text.includes(replyId) && turn.text.includes('Use tea.'))
    await waitFor('the whole reply', () => whole()[0])
    session.endTurn()
    await Bun.sleep(4_000)
    expect(whole()).toHaveLength(1)
  }, 120_000)

  for (const [what, split, saved, gone] of [
    ['whole, and the conversation has it', false, true, true],
    ['whole, and nothing of it was saved', false, false, true],
    ['in two parts, and only the note was saved', true, true, true],
    ['in two parts, and nothing was saved', true, false, true],
    ['whole, not saved, but its process is still there', false, false, false],
    ['whole, and the conversation can not be read', false, null, true],
  ] as const) {
    test(`Claude Code is killed before it reads a Send now, ${what}: what the resumed session does with it`, async () => {
      const id = `session-killed-${what.replaceAll(/[ ,]+/g, '-')}`
      const w = world(`13-${id}`)
      startInbox(w)
      const session = await open(w, id)
      if (split) session.takesPersonsWords()
      const asked = await send(session, w, QUESTION)
      await session.startTurn('Refactor the handler.')
      const replyId = await personSends(w, asked.message_id, 'Use tea.')
      await busyKnown(w, asked.thread_id, id)
      await pressSendNow(w, replyId)
      const claim = join(w.dataDir, 'claude-code-mod', id, 'inbox', 'claims', replyId)
      await waitFor('in the turn', () => (split ? session.personsWords[0] : session.host.appended[0]) && existsSync(join(claim, 'in_turn')))
      const conversation = saved ? [...session.host.appended] : []
      session.kill()
      expect(readFileSync(join(claim, 'in_turn'), 'utf8')).toBe(`${process.pid}\n${split ? 'Use tea.' : ''}`)
      if (gone) writeFileSync(join(claim, 'in_turn'), `${Bun.spawnSync(['true']).pid}\n${split ? 'Use tea.' : ''}`)
      // Its process is gone: the minute a living one gets is not waited for.
      writeFileSync(join(claim, 'alive'), String(Date.now() - (gone ? 0 : 120_000)))
      const resumed = await open(w, id)
      let looks = 0
      // The first look fails, and its saved rows come in late: the second finds none.
      resumed.host.requestTexts = async () => (saved === null || looks++ === 0 ? Promise.reject(new Error('busy')) : looks > 2 ? conversation : [])
      const delivery = async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery
      const whole = () => resumed.turns.filter((turn) => turn.text.includes(replyId) && turn.text.includes('Use tea.'))
      const left = !gone || saved === null
      if (left) await waitFor('left to the person', () => existsSync(join(claim, 'reported')), 30_000)
      else await waitFor('Delivered', delivery, 30_000)
      resumed.endTurn()
      await Bun.sleep(4_000)
      expect(whole()).toHaveLength(left || (saved && !split) ? 0 : 1)
      expect(!!(await delivery())).toBe(!left)
    }, 180_000)
  }

  for (const [when, saved, runs] of [
    ['before it reads a Send now: the process that resumes the thread runs it once', false, 1],
    ['before it reads a Send now that its conversation has: the process that resumes the thread is pointed at it', true, 0],
    ['after it read a Send now: the process that resumes the thread never gets it', null, 0],
  ] as const) test(`Claude Code is killed in a T3 Code thread ${when}`, async () => {
    const T3 = '7f0c1c52-6f0e-4a35-9d0b-0b7c2f1f7a11'
    const w = world(`13-killed-in-t3-${saved}`)
    startInbox(w)
    const session = await open(w, 'session-in-t3', T3)
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Refactor the handler.')
    const replyId = await personSends(w, asked.message_id, 'Use tea.')
    await busyKnown(w, asked.thread_id, T3)
    await pressSendNow(w, replyId)
    const claim = join(w.dataDir, 'claude-code-mod', T3, 'inbox', 'claims', replyId)
    await waitFor('in the turn', () => session.host.appended[0] && existsSync(join(claim, 'in_turn')))
    await waitFor('handed over', async () => ((await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads/${asked.thread_id}/sessions?asker=${T3}`)).json()) as { asker: { connection?: { handed?: string[] } } }).asker.connection?.handed?.includes(replyId))
    const delivery = async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery
    if (saved === null) {
      session.step()
      await waitFor('Delivered', delivery)
    }
    session.kill()
    if (existsSync(claim)) writeFileSync(join(claim, 'in_turn'), `${Bun.spawnSync(['true']).pid}\n`)
    const resumed = await open(w, 'session-in-t3', T3)
    if (saved !== false) resumed.host.requestTexts = async () => [...session.host.appended]
    await waitFor('Delivered', delivery, 40_000)
    await Bun.sleep(saved === null ? 20_000 : 5_000)
    expect(resumed.turns.filter((turn) => turn.text.includes(replyId) && turn.text.includes('Use tea.'))).toHaveLength(runs)
    expect(resumed.turns.filter((turn) => turn.text.includes(replyId))).toHaveLength(saved === null ? 0 : 1)
  }, 180_000)

  for (const [when, how] of [
    ['in a T3 Code thread, the Inbox does not hear it twice: it is told again, and the claim stands until then', 'unheard'],
    ['in a T3 Code thread, the process telling the Inbox is killed before the Inbox hears it: the next one runs it once', 'killed'],
    ['in a T3 Code thread, the process telling the Inbox is killed once the Inbox heard it: it cannot be taken back, and the next one runs it once', 'heard'],
    ['in a terminal, an Inbox that refuses to hear it: the claim is given up all the same, and it runs once', 'refused'],
  ] as const) test(`A reply left unread by a killed Claude Code waits again, ${when}`, async () => {
    const T3 = how === 'refused' ? undefined : '7f0c1c52-6f0e-4a35-9d0b-0b7c2f1f7a12'
    const as = T3 ?? 'session-waits-again'
    const w = world(`13-waits-again-${how}`)
    startInbox(w)
    const session = await open(w, 'session-waits-again', T3)
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Refactor the handler.')
    const replyId = await personSends(w, asked.message_id, 'Use tea.')
    await busyKnown(w, asked.thread_id, as)
    await pressSendNow(w, replyId)
    const claim = join(w.dataDir, 'claude-code-mod', as, 'inbox', 'claims', replyId)
    await waitFor('in the turn', () => session.host.appended[0] && existsSync(join(claim, 'in_turn')))
    await waitFor('handed over', async () => ((await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads/${asked.thread_id}/sessions?asker=${as}`)).json()) as { asker: { connection?: { handed?: string[] } } }).asker.connection?.handed?.includes(replyId))
    session.kill()
    writeFileSync(join(claim, 'in_turn'), `${Bun.spawnSync(['true']).pid}\n`)

    const resumed = await open(w, 'session-waits-again', T3)
    resumed.host.requestTexts = async () => []
    const real = resumed.host.fetch
    const claimed: boolean[] = []
    resumed.host.fetch = async (url, init) => {
      if (!url.endsWith('/bridge/event') || !init?.body?.includes('send_now_failed')) return real(url, init)
      claimed.push(existsSync(claim))
      if (how === 'refused') return { status: 400, ok: false, text: '{"code":"validation_error"}' }
      if (how === 'unheard' && claimed.length < 3) {
        if (claimed.length === 1) throw new Error('no answer')
        return { status: 503, ok: false, text: '' }
      }
      if (how === 'heard') await real(url, init)
      if (how === 'killed' || how === 'heard') {
        resumed.kill()
        return new Promise(() => undefined)
      }
      return real(url, init)
    }
    await waitFor('the Inbox is told', () => claimed.length > 0, 40_000)
    let last = resumed
    if (how === 'killed' || how === 'heard') {
      const { port } = registry(w)
      const { serverSession } = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string }
      const back = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${replyId}/take-back`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify({ serverSession }) })
      expect(back.status).toBe(409)
      last = await open(w, 'session-waits-again', T3)
      last.host.requestTexts = async () => []
    }
    await waitFor('Delivered', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery, 60_000)
    await Bun.sleep(5_000)
    expect(claimed.every(Boolean)).toBe(true)
    expect(claimed).toHaveLength(how === 'unheard' ? 3 : 1)
    expect([...(last === resumed ? [] : resumed.turns), ...last.turns].filter((turn) => turn.text.includes(replyId) && turn.text.includes('Use tea.'))).toHaveLength(1)
  }, 200_000)

  test('A reply left unread by a killed Claude Code, resumed twice at once: the later process leaves the claim the first one made since, and it runs once', async () => {
    const w = world('13-resumed-twice')
    startInbox(w)
    const id = 'session-resumed-twice'
    const session = await open(w, id)
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Refactor the handler.')
    const replyId = await personSends(w, asked.message_id, 'Use tea.')
    await busyKnown(w, asked.thread_id, id)
    await pressSendNow(w, replyId)
    const claim = join(w.dataDir, 'claude-code-mod', id, 'inbox', 'claims', replyId)
    await waitFor('in the turn', () => session.host.appended[0] && existsSync(join(claim, 'in_turn')))
    session.kill()
    writeFileSync(join(claim, 'in_turn'), `${Bun.spawnSync(['true']).pid}\n`)

    const slow = await open(w, id)
    slow.host.requestTexts = async () => []
    const told = Promise.withResolvers<void>()
    const goOn = Promise.withResolvers<void>()
    const real = slow.host.fetch
    slow.host.fetch = async (url, init) => {
      const answer = await real(url, init)
      if (!url.endsWith('/bridge/event') || !init?.body?.includes('send_now_failed')) return answer
      told.resolve()
      await goOn.promise
      return answer
    }
    await told.promise
    const quick = await open(w, id)
    quick.host.requestTexts = async () => []
    const submit = quick.host.submit
    const claimed = Promise.withResolvers<void>()
    const goIn = Promise.withResolvers<void>()
    quick.host.submit = async (text) => {
      if (text.includes(replyId)) {
        claimed.resolve()
        await goIn.promise
      }
      return submit(text)
    }
    await quick.type('Go on.')
    quick.endTurn()
    await claimed.promise
    const by = readFileSync(join(claim, 'by'), 'utf8')
    goOn.resolve()
    await Bun.sleep(3_000)
    expect(existsSync(claim) && readFileSync(join(claim, 'by'), 'utf8')).toBe(by)
    goIn.resolve()
    await waitFor('Delivered', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery, 40_000)
    await Bun.sleep(5_000)
    expect([...slow.turns, ...quick.turns].filter((turn) => turn.text.includes(replyId) && turn.text.includes('Use tea.'))).toHaveLength(1)
  }, 120_000)

  test("two Send nows before Claude's next step: the second goes in whole after the first, never its words beside the first one's note", async () => {
    const w = world('13-own-words-twice')
    startInbox(w)
    const session = await open(w, 'session-twice')
    session.takesPersonsWords()
    const one = await send(session, w, QUESTION)
    const two = await send(session, w, QUESTION.replace('refund', 'payout'))
    await session.startTurn('Refactor the handler.')
    const first = await personSends(w, one.message_id, 'Use tea.')
    await busyKnown(w, one.thread_id, 'session-twice')
    await pressSendNow(w, first)
    await waitFor("the first one's words", () => session.personsWords[0])
    const second = await personSends(w, two.message_id, 'Use coffee.')
    await busyKnown(w, two.thread_id, 'session-twice')
    await pressSendNow(w, second)
    await waitFor('the second one', () => session.host.appended[1])
    expect(session.personsWords).toEqual(['Use tea.'])
    expect(session.host.appended[1]).toContain(second)
    expect(session.host.appended[1]).toContain('Use coffee.')
    session.step()
    const delivery = async (thread_id: string, id: string) => (await thread(w, thread_id)).messages.find((m) => m.id === id)?.delivery
    await waitFor('both delivered', async () => (await delivery(one.thread_id, first)) && (await delivery(two.thread_id, second)))
    session.endTurn()
  }, 120_000)

  test('an app from before "in the running turn": the reply is Delivered at once, so it cannot be taken back and still be read; the turn ending unread still points Claude at it, once', async () => {
    const w = world('13-send-now-older-app')
    startInbox(w)
    const session = await open(w, 'session-older-app')
    const real = session.host.fetch
    const events: string[] = []
    session.host.fetch = async (url, init) => {
      const body = url.endsWith('/bridge/event') ? (JSON.parse(init.body ?? '{}') as { type?: string }) : null
      if (body?.type) events.push(body.type)
      return body?.type === 'into_turn' ? { status: 400, ok: false, text: '{"code":"validation_error"}' } : real(url, init)
    }
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Write the summary.')
    const replyId = await personSends(w, asked.message_id, 'Fail the job and alert.')
    await busyKnown(w, asked.thread_id, 'session-older-app')
    await pressSendNow(w, replyId)
    await waitFor('the row in the running turn', () => session.host.appended[0])
    await waitFor('Delivered with no request yet', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery)
    session.endTurn()
    expect(await waitFor('the follow-up turn', () => session.host.submits[0])).toBe(inboxSentNowFollowUpText({ id: replyId, subject: null, type: 'reply' }))
    await Bun.sleep(1_500)
    expect(events.filter((type) => type === 'delivered')).toHaveLength(1)
    expect(session.host.submits).toHaveLength(1)
  }, 120_000)

  for (const how of ['whole', 'in two parts'] as const) test(`the Inbox fails to answer that the reply is in the turn (${how}): it is asked again until it does, and Delivered still comes with the read`, async () => {
    const w = world(`13-send-now-no-answer-${how.replaceAll(' ', '-')}`)
    startInbox(w)
    const session = await open(w, 'session-no-answer')
    if (how === 'in two parts') session.takesPersonsWords()
    const real = session.host.fetch
    const events: string[] = []
    session.host.fetch = async (url, init) => {
      const type = url.endsWith('/bridge/event') ? (JSON.parse(init.body ?? '{}') as { type?: string }).type : undefined
      if (type) events.push(type)
      const asked = events.filter((one) => one === 'into_turn').length
      if (type === 'into_turn' && asked === 1) return { status: 500, ok: false, text: '' }
      if (type === 'into_turn' && asked === 2) throw new Error('no answer')
      return real(url, init)
    }
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Write the summary.')
    const replyId = await personSends(w, asked.message_id, 'Fail the job and alert.')
    await busyKnown(w, asked.thread_id, 'session-no-answer')
    await pressSendNow(w, replyId)
    await waitFor('asked a third time', () => events.filter((type) => type === 'into_turn').length === 3)
    await Bun.sleep(4_000)
    expect(events.filter((type) => type === 'into_turn')).toHaveLength(3)
    expect(events).not.toContain('delivered')
    session.step()
    await waitFor('Delivered', async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery)
    session.endTurn()
    await Bun.sleep(3_000)
    const words = [...session.host.appended, ...session.personsWords, ...session.turns.map((turn) => turn.text)]
    expect(words.filter((text) => text.includes('Fail the job and alert.'))).toHaveLength(1)
    expect(session.host.submits).toEqual([])
  }, 120_000)

  test('a Send now that went in whole, and Esc before Claude read it: Delivered only with the next request, read once', async () => {
    const w = world('13-send-now-whole-esc')
    startInbox(w)
    const session = await open(w, 'session-whole-esc')
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Write the summary.')
    const replyId = await personSends(w, asked.message_id, 'Fail the job and alert.')
    await busyKnown(w, asked.thread_id, 'session-whole-esc')
    await pressSendNow(w, replyId)
    await waitFor('the row in the running turn', () => session.host.appended[0])
    const delivery = async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery ?? null
    session.stop()
    await Bun.sleep(4_000)
    expect(await delivery()).toBeNull()
    await session.type('Go on.')
    session.step()
    await waitFor('Delivered', delivery)
    session.endTurn()
    await Bun.sleep(3_000)
    expect([...session.host.appended, ...session.turns.map((turn) => turn.text)].filter((text) => text.includes('Fail the job and alert.'))).toHaveLength(1)
  }, 120_000)

  for (const [how, saved] of [['the session closes', true], ['the session closes, and it was not saved', false], ['/clear', true]] as const) test(`a Send now that went in whole, Esc before Claude read it, then ${how}: never Delivered before the session is back`, async () => {
    const w = world(`13-send-now-esc-${how.replaceAll(/[^a-z]+/g, '-')}`)
    startInbox(w)
    const session = await open(w, 'session-esc-left')
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Write the summary.')
    const replyId = await personSends(w, asked.message_id, 'Fail the job and alert.')
    await busyKnown(w, asked.thread_id, 'session-esc-left')
    await pressSendNow(w, replyId)
    await waitFor('the row in the running turn', () => session.host.appended[0])
    const delivery = async () => (await thread(w, asked.thread_id)).messages.find((m) => m.id === replyId)?.delivery ?? null
    session.stop()
    await Bun.sleep(1_500)
    if (how === '/clear') session.clear('session-esc-new')
    else session.quit()
    await Bun.sleep(4_000)
    expect(await delivery()).toBeNull()
    const resumed = await open(w, 'session-esc-left')
    // As Claude Code 2.1.358 gives it: the unread note stands inside the interrupted command's result.
    const note = session.host.appended.map((text) => `The tool use was rejected.\n\n<system-reminder>\nNote from the plannotator plugin, not from the user:\n${text}\n</system-reminder>`)
    resumed.host.requestTexts = async () => requestTextsOf(saved ? [{ role: 'user', content: note.map((content) => ({ type: 'tool_result', content })) }] : [])
    await waitFor('Delivered', delivery, 30_000)
    resumed.endTurn()
    await Bun.sleep(3_000)
    expect(resumed.turns.filter((turn) => turn.text.includes('Fail the job and alert.'))).toHaveLength(saved ? 0 : 1)
    expect(resumed.host.submits.filter((text) => text === inboxSentNowFollowUpText({ id: replyId, subject: null, type: 'reply' }))).toHaveLength(saved ? 1 : 0)
    expect(session.host.submits.filter((text) => text.includes('Fail the job and alert.'))).toEqual([])
  }, 120_000)

  test('Send now, and the turn ends just before the row would go in (after the claim): it goes in as a turn, never as a row in an idle conversation', async () => {
    const w = world('14-send-now-turn-ends-before-the-append')
    startInbox(w)
    const session = await open(w, 'session-race')
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Refactor the handler.')
    const replyId = await personSends(w, asked.message_id, 'Retry with the same key.')
    await busyKnown(w, asked.thread_id, 'session-race')
    // The turn ends while the delivery is claimed: every check before it read busy.
    session.host.onRun = (argv) => {
      if (argv.includes('plannotator-inbox-claim')) session.endTurn()
    }
    await pressSendNow(w, replyId)
    const turn = await waitFor('the wake turn', () => session.turns.find((t) => t.text.includes(replyId)))
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toHaveLength(1)
    expect(session.host.submits[0]!.startsWith(`Plannotator Inbox: a reply (${replyId})`)).toBe(true)
    w.proof(`the turn ended before the append: delivered as turn ${turn.id}, 0 rows`)
  }, 120_000)

  test('Send now, and the turn ends while the row goes in: the pointer turn goes at once (the next turn would otherwise mark it read)', async () => {
    const w = world('15-send-now-turn-ends-during-the-append')
    startInbox(w)
    const session = await open(w, 'session-during')
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Refactor the handler.')
    const replyId = await personSends(w, asked.message_id, 'Fail the job and alert.')
    await busyKnown(w, asked.thread_id, 'session-during')
    session.host.onAppend = async () => {
      session.endTurn()
    }
    await pressSendNow(w, replyId)
    const follow = await waitFor('the pointer turn', () => session.host.submits[0])
    expect(session.host.appended).toHaveLength(1)
    expect(follow).toBe(inboxSentNowFollowUpText({ id: replyId, subject: null, type: 'reply' }))
    // A later turn's step does not swallow it, and nothing is sent twice.
    await session.startTurn('Next thing.')
    session.step()
    session.endTurn()
    await Bun.sleep(1_500)
    expect(session.host.submits).toHaveLength(1)
  }, 120_000)

  test("Send now while this session's own Ask question runs, or waits queued: never into that turn; it goes in as a turn once the session is idle", async () => {
    const w = world('16-send-now-ask-this-session')
    startInbox(w)
    const session = await open(w, 'session-ask')
    const asked = await send(session, w, QUESTION)
    const sink = { delta: () => {}, tool: () => {}, done: () => {}, error: () => {} }
    // Queued: the question is in flight, no turn runs yet.
    expect(session.mod.turns.beginAsk('ask-1', 'What does the retry loop do?', sink)).toBe(true)
    const replyId = await personSends(w, asked.message_id, 'Retry with the same key.')
    // The Inbox hears the session busy and unable to take a reply now: no Send now offered, and a press is refused.
    await waitFor('the busy connection without Send now', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads/${asked.thread_id}/sessions?asker=session-ask`)).json()) as {
        asker: { connection: { busy: boolean | null; send_now: boolean } | null }
      }
      return model.asker.connection?.busy === true && model.asker.connection.send_now === false
    })
    const health = (await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/health`)).json()) as { serverSession: string }
    const refused = await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/messages/${replyId}/send-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${registry(w).port}` },
      body: JSON.stringify({ serverSession: health.serverSession }),
    })
    expect(refused.status).toBe(409)
    await Bun.sleep(3_000)
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toEqual([])
    // Running: the question's own turn.
    await session.startTurn('Plannotator asks: What does the retry loop do?')
    await Bun.sleep(3_000)
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toEqual([])
    w.proof('the Ask question queued, then running: 0 rows, 0 submits')
    session.endTurn('It retries three times.')
    await waitFor('the wake turn', () => session.turns.find((t) => t.text.includes(replyId)))
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toHaveLength(1)
  }, 120_000)

  // The failure this catches: another plugin (a connector that delivers its own messages as turns) had its
  // turn running when the person pressed Send now (or the Inbox's 5-minute auto-send fired); the reply went
  // into that turn as a row, and the plugin read the agent's answer to our reply as the answer to its message.
  test("another plugin's turn running: Send now is not offered and a press is refused; the reply waits and goes in once, as a turn, when the session is idle", async () => {
    const w = world('16a-send-now-another-plugins-turn')
    startInbox(w)
    const session = await open(w, 'session-other-plugin')
    const asked = await send(session, w, QUESTION)
    await session.otherPluginPrompt('workspaces', 'Review the checkout PR and report back.')
    const replyId = await personSends(w, asked.message_id, 'Retry with the same key.')
    await waitFor('the busy connection without Send now', async () => {
      const model = (await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads/${asked.thread_id}/sessions?asker=session-other-plugin`)).json()) as {
        asker: { connection: { busy: boolean | null; send_now: boolean } | null }
      }
      return model.asker.connection?.busy === true && model.asker.connection.send_now === false
    })
    const health = (await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/health`)).json()) as { serverSession: string }
    const refused = await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/messages/${replyId}/send-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${registry(w).port}` },
      body: JSON.stringify({ serverSession: health.serverSession }),
    })
    expect(refused.status).toBe(409)
    await Bun.sleep(3_000)
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toEqual([])
    w.proof("another plugin's turn runs: send_now false, Send now refused, 0 rows, 0 submits")
    session.endTurn('Reviewed.')
    await waitFor('the wake turn', () => session.turns.find((t) => t.text.includes(replyId)))
    await Bun.sleep(1_500)
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toHaveLength(1)
    expect(session.host.aborted).toEqual([])
  }, 120_000)

  // The failure this catches: a claim held while the reply waits (here, the session's own Ask question took
  // the turn after the claim) whose `alive` goes stale, so another process reports a reply this one still holds.
  test("Send now claimed, then this session's own Ask question holds the turn: the claim is given back while it waits, and the reply goes in once, as a turn", async () => {
    const w = world('16b-send-now-held-claim-alive')
    startInbox(w)
    const session = await open(w, 'session-held')
    const asked = await send(session, w, QUESTION)
    await session.startTurn('Refactor the handler.')
    const replyId = await personSends(w, asked.message_id, 'Retry with the same key.')
    await busyKnown(w, asked.thread_id, 'session-held')
    const sink = { delta: () => {}, tool: () => {}, done: () => {}, error: () => {} }
    // At the claim, the person's turn ends and an Ask question is queued: busy, and no turn to go into.
    let claimed = false
    let released = false
    session.host.onRun = (argv) => {
      if (argv.includes('plannotator-inbox-release')) released = true
      if (!argv.includes('plannotator-inbox-claim') || claimed) return
      claimed = true
      session.endTurn()
      expect(session.mod.turns.beginAsk('ask-held', 'What does the retry loop do?', sink)).toBe(true)
    }
    await pressSendNow(w, replyId)
    const claim = join(w.dataDir, 'claude-code-mod', 'session-held', 'inbox', 'claims', replyId)
    await waitFor('the claim, then its release', () => released)
    // Nothing went in under it, so the claim is given back (any process may deliver it), not held.
    await waitFor('the claim given back', () => !existsSync(claim))
    await Bun.sleep(6_000)
    expect(existsSync(claim)).toBe(false)
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toEqual([])
    // The Ask question runs and ends: the reply goes in as a turn, once.
    await session.startTurn('Plannotator asks: What does the retry loop do?')
    session.endTurn('It retries three times.')
    await waitFor('the wake turn', () => session.turns.find((t) => t.text.includes(replyId)))
    expect(session.host.appended).toEqual([])
    expect(session.host.submits).toHaveLength(1)
  }, 120_000)

  test('two processes on one session: the claimant\'s turn starts right after its claim and the person moves to the other process; that process delivers the reply once', async () => {
    const w = world('16c-claim-then-lease-moves')
    startInbox(w)
    const first = await open(w, 'session-moves')
    const second = await open(w, 'session-moves')
    // The tool call in `first` makes it the person's process, so it claims the reply.
    const asked = await send(first, w, QUESTION)
    // Right after its claim, a turn starts in `first` (busy: the reply cannot go in there now).
    first.host.onRun = (argv) => {
      if (!argv.includes('plannotator-inbox-claim')) return
      first.host.onRun = () => undefined
      void first.startTurn('Keep refactoring the handler.')
    }
    const replyId = await personSends(w, asked.message_id, 'Retry with the same key.')
    await waitFor('the turn in the claimant', () => first.turns.some((t) => t.text === 'Keep refactoring the handler.'))
    // The person moves to the second process while that turn runs: the lease follows them.
    await second.type('Over here now.')
    second.endTurn()
    await waitFor('the delivery in the second process', () => second.host.submits.some((text) => text.includes(`(${replyId})`)), 40_000)
    expect(first.host.submits).toEqual([])
    // The claimant's turn ends: still exactly one delivery.
    first.endTurn()
    await Bun.sleep(6_000)
    expect([...first.host.submits, ...second.host.submits].filter((text) => text.includes(`(${replyId})`))).toHaveLength(1)
    w.proof(`reply ${replyId}: claimed in the first process, delivered once in the second`)
  }, 90_000)

  test('Send now with an older reply waiting for the same session: both go into the running turn, oldest first', async () => {
    const w = world('17-send-now-keeps-the-order')
    startInbox(w)
    const session = await open(w, 'session-order')
    const first = await send(session, w, QUESTION)
    const second = await session.callInbox({ action: 'send_message', body: 'Second question: rename the worker?', thread: 'naming' }, w.project)
    if ('deny' in second) throw new Error(second.deny)
    const secondId = (JSON.parse(second.text.slice(second.text.indexOf('{'))) as { message_id: string; thread_id: string })
    await session.startTurn('Refactor the handler.')
    const older = await personSends(w, first.message_id, 'Retry with the same key.')
    const newer = await personSends(w, secondId.message_id, 'Yes, rename it.')
    await busyKnown(w, first.thread_id, 'session-order')
    await pressSendNow(w, newer)
    await waitFor('both rows', () => session.host.appended.length === 2)
    expect(session.host.appended[0]!).toContain(`(${older})`)
    expect(session.host.appended[1]!).toContain(`(${newer})`)
    expect(session.host.submits).toEqual([])
  }, 120_000)
})

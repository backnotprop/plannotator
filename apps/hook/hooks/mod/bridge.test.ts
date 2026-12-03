/**
 * The mod's pull-bridge client against the real server half
 * (packages/ai/session-bridge-pull.ts), with `$.http.fetch` answered by the
 * server's own request handler.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { createPullSessionBridge, type PullSessionBridge } from '../../../../packages/ai/session-bridge-pull.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBridge, OTHER_PLUGIN_INTERRUPT_TEXT, SESSION_COULD_NOT_ANSWER_TEXT, SESSION_GONE_INTERRUPT_TEXT, TAKEN_OVER_INTERRUPT_TEXT, takenOverFallback } from './bridge'
import { submitOrThrow } from './host'
import { fakeHost, type FakeHost } from './testing/fake-host'
import { TAKEN_OVER_BY_PERSON_TEXT, TurnTracker } from './turns'

const TOKEN = 'k'.repeat(64)
let server: PullSessionBridge | null = null
let live = true

afterEach(() => {
  live = false
  server?.dispose()
  server = null
})

function wire(host: FakeHost, bridge: PullSessionBridge, options: { olderServer?: boolean } = {}) {
  host.onFetch = async (url, body) => {
    const response = await bridge.handle(
      new Request(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    if (!response) return { status: 404, ok: false, text: '' }
    let text = await response.text()
    if (options.olderServer && url.endsWith('/poll')) {
      // A server from before the `features` advert.
      const { features: _features, ...rest } = JSON.parse(text)
      text = JSON.stringify(rest)
    }
    return { status: response.status, ok: response.ok, text }
  }
}

async function until(check: () => boolean, ms = 3_000) {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function collector() {
  const seen = { deltas: '', done: null as string | null, error: null as string | null, message: null as string | null }
  return {
    seen,
    sink: {
      delta: (text: string) => {
        seen.deltas += text
      },
      done: (answer: string) => {
        seen.done = answer
      },
      error: (code: string, message?: string) => {
        seen.error = code
        seen.message = message ?? null
      },
    },
  }
}

describe('Ask this session over the pull bridge', () => {
  test('a question runs as a turn and its answer goes back to Plannotator', async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const turns = new TurnTracker()
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
    const running = client.run()

    await until(() => server!.bridge.status() === 'ready')
    const { seen, sink } = collector()
    server.bridge.ask({ askId: 'ask-1', text: '[Plannotator Ask AI] Why step 2?', mode: 'turn' }, sink, new AbortController().signal)

    await until(() => host.submits.length === 1)
    expect(host.submits[0]).toBe('[Plannotator Ask AI] Why step 2?')

    // Its turn starts, framed as Claude Code frames a plugin's prompt (seen live).
    turns.onTurnStart('turn-1', 'The plannotator plugin sent a message:\n[Plannotator Ask AI] Why step 2?\nThis is how Claude Code surfaces a prompt a plugin submits between turns.')
    turns.onText('turn-1', 'Because ')
    turns.onText('turn-1', 'it is needed.')
    turns.onTurnComplete('turn-1', 'Because it is needed.', false)
    client.pushStatus()

    await until(() => seen.done !== null)
    expect(seen.done).toBe('Because it is needed.')
    expect(seen.deltas).toBe('Because it is needed.')

    live = false
    server.dispose()
    await running
  })

  // Review of #2780: Claude Code resolves `{ drop }` for a prompt it refuses (after a Stop, until someone types).
  // Read as taken, the question waited for a turn that never came; it ends `failed`, with words even for an empty reason.
  for (const [reason, shown] of [
    ['the session was stopped and nobody has sent input since', 'the session was stopped and nobody has sent input since'],
    ['  ', SESSION_COULD_NOT_ANSWER_TEXT],
  ] as const) {
    test(`a question whose prompt Claude Code drops ends failed, not waiting (${JSON.stringify(reason)})`, async () => {
      live = true
      server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
      const host = fakeHost()
      wire(host, server)
      host.submit = (text) =>
        submitOrThrow(async () => {
          host.submits.push(text)
          return { drop: reason }
        })
      const turns = new TurnTracker()
      const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
      const running = client.run()

      await until(() => server!.bridge.status() === 'ready')
      const { seen, sink } = collector()
      server.bridge.ask({ askId: 'ask-1', text: '[Plannotator Ask AI] Why step 2?', mode: 'turn' }, sink, new AbortController().signal)

      await until(() => seen.error !== null)
      expect(host.submits).toHaveLength(1)
      expect(seen.error).toBe('failed')
      expect(seen.message).toBe(shown)
      expect(seen.done).toBeNull()
      // Nothing waits in the engine for it: no later turn is taken as its answer.
      expect(turns.queuedPrompts()).toEqual([])

      live = false
      server.dispose()
      await running
    })
  }

  test("the empty-reason words are the server's own fallback for a failed question", () => {
    const source = readFileSync(join(import.meta.dir, '../../../../packages/ai/session-bridge.ts'), 'utf8')
    expect(source).toContain(`message || ${JSON.stringify(SESSION_COULD_NOT_ANSWER_TEXT)}`)
  })

  test('Claude mid-turn reads as busy, and an interrupt aborts the running turn', async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const turns = new TurnTracker()
    turns.onTurnStart('user-turn', 'refactor the parser')
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
    const running = client.run()

    await until(() => server!.bridge.status() === 'busy')
    await server.bridge.interrupt?.()
    expect(host.aborted).toEqual(['user-turn'])

    live = false
    server.dispose()
    await running
  })

  // The failure this guards: a poll stays open up to 15 s past `/clear` or a
  // lease move, and an interrupt arriving on it aborted the turn of whatever
  // conversation the process had gone on with, and reported ok.
  test('an interrupt on a held poll after the session ended aborts nothing and reports ok: false', async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const events: unknown[] = []
    const answer = host.onFetch!
    host.onFetch = (url, body) => {
      if (url.endsWith('/event')) events.push(body)
      return answer(url, body)
    }
    const turns = new TurnTracker()
    turns.onTurnStart('new-conversation-turn', 'a turn of the next conversation')
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
    const running = client.run()
    await until(() => server!.bridge.status() === 'busy')

    live = false
    const refused = await Promise.resolve(server.bridge.interrupt!()).then(() => 'reported ok', (error: Error) => error.message)

    expect(host.aborted).toEqual([])
    expect(refused).toBe(SESSION_GONE_INTERRUPT_TEXT)
    expect(events).toContainEqual({ type: 'interrupted', interruptId: 'interrupt-1', ok: false, message: SESSION_GONE_INTERRUPT_TEXT })

    server.dispose()
    await running
  })

  // The failure this guards: "Interrupt and ask now" aborted a turn another
  // plugin's prompt started, cutting off the answer that plugin waits for.
  test("an interrupt never aborts a turn another plugin's prompt started", async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const turns = new TurnTracker()
    turns.onPromptEntered({ text: 'Review PR 12.', fromUs: false, originKind: 'plugin' })
    turns.onTurnStart('plugin-turn', 'The workspaces plugin sent a message: Review PR 12.')
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
    const running = client.run()

    await until(() => server!.bridge.status() === 'busy')
    await expect(server.bridge.interrupt!()).rejects.toThrow(OTHER_PLUGIN_INTERRUPT_TEXT)
    expect(host.aborted).toEqual([])

    live = false
    server.dispose()
    await running
  })

  // The failure this guards: another plugin's prompt was folded into our Ask question's turn, and the
  // reviewer's Stop then aborted that turn, cutting off the answer the other plugin waits for.
  test("a Stop on a question whose turn another plugin's prompt joined closes the question and aborts nothing", async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const turns = new TurnTracker()
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
    const running = client.run()

    await until(() => server!.bridge.status() === 'ready')
    const { seen, sink } = collector()
    const controller = new AbortController()
    server.bridge.ask({ askId: 'ask-joined', text: '[Plannotator Ask AI] Why step 2?', mode: 'turn' }, sink, controller.signal)
    await until(() => host.submits.length === 1)
    turns.onTurnStart('ask-turn', 'The plannotator plugin sent a message:\n[Plannotator Ask AI] Why step 2?')
    expect(turns.ownsTurn('ask-turn')).toBe(true)
    turns.onPromptEntered({ text: 'Review PR 12.', fromUs: false, originKind: 'plugin', turnId: 'ask-turn' })
    controller.abort()

    await until(() => seen.error !== null)
    expect(seen.error).toBe('aborted')
    await Bun.sleep(50)
    expect(host.aborted).toEqual([])
    expect(turns.isActiveAsk('ask-joined')).toBe(false)

    live = false
    server.dispose()
    await running
  })

  test('a cancelled question that is still queued is confirmed and its turn aborted when it starts', async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const turns = new TurnTracker()
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
    const running = client.run()

    await until(() => server!.bridge.status() === 'ready')
    const { seen, sink } = collector()
    const controller = new AbortController()
    server.bridge.ask({ askId: 'ask-2', text: '[Plannotator Ask AI] Q', mode: 'turn' }, sink, controller.signal)
    await until(() => host.submits.length === 1)
    controller.abort()

    await until(() => seen.error !== null)
    expect(turns.onTurnStart('late-turn', '[Plannotator Ask AI] Q')).toBe('late-turn')

    live = false
    server.dispose()
    await running
  })

  // The failure this guards: the person typed into the question's turn, and
  // the reply to their prompt streamed into Plannotator as the answer, and
  // "Interrupt and ask now" then aborted the person's own work.
  test('a prompt typed into the question\'s turn settles it as taken over, and the turn is never interrupted', async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const turns = new TurnTracker()
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
    const running = client.run()

    await until(() => server!.bridge.status() === 'ready')
    const { seen, sink } = collector()
    const controller = new AbortController()
    server.bridge.ask({ askId: 'ask-3', text: '[Plannotator Ask AI] Why step 2?', mode: 'turn' }, sink, controller.signal)
    await until(() => host.submits.length === 1)

    turns.onTurnStart('turn-3', 'The plannotator plugin sent a message:\n[Plannotator Ask AI] Why step 2?')
    turns.onStep('turn-3')
    turns.onText('turn-3', 'Because ')
    turns.onPromptEntered({ text: 'also fix the tests', fromUs: false, turnId: 'turn-3', originKind: 'composer' })
    turns.onStep('turn-3')
    turns.onText('turn-3', 'Fixed the tests.')

    await until(() => seen.error !== null)
    expect(seen.error).toBe('taken_over')
    expect(seen.message).toBe(TAKEN_OVER_BY_PERSON_TEXT)
    expect(seen.deltas).toBe('Because ')

    // A late Stop and "Interrupt and ask now" both leave the person's turn alone.
    controller.abort()
    await expect(server.bridge.interrupt!()).rejects.toThrow(TAKEN_OVER_INTERRUPT_TEXT)
    expect(host.aborted).toEqual([])

    live = false
    server.dispose()
    await running
  })

  // The failure this guards: a newer mod against an older CLI, whose server
  // reads `taken_over` as `failed` and whose UI then replaces the partial
  // answer with the error.
  test('against a server that does not advertise taken_over, a take-over settles as the partial answer plus the note', async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server, { olderServer: true })
    const turns = new TurnTracker()
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns, isLive: () => live })
    const running = client.run()

    await until(() => server!.bridge.status() === 'ready')
    const { seen, sink } = collector()
    server.bridge.ask({ askId: 'ask-4', text: '[Plannotator Ask AI] Why step 2?', mode: 'turn' }, sink, new AbortController().signal)
    await until(() => host.submits.length === 1)
    turns.onTurnStart('turn-4', 'The plannotator plugin sent a message:\n[Plannotator Ask AI] Why step 2?')
    turns.onStep('turn-4')
    turns.onText('turn-4', 'Because ')
    turns.onPromptEntered({ text: 'also fix the tests', fromUs: false, turnId: 'turn-4', originKind: 'composer' })
    turns.onStep('turn-4')

    await until(() => seen.done !== null)
    expect(seen.error).toBeNull()
    expect(seen.done).toBe(takenOverFallback('Because ', TAKEN_OVER_BY_PERSON_TEXT).answer)
    expect(seen.deltas).toBe(seen.done)
    expect(seen.done).toContain(TAKEN_OVER_BY_PERSON_TEXT)

    live = false
    server.dispose()
    await running
  })

  test('a wrong token stops the client instead of retrying forever', async () => {
    live = true
    server = createPullSessionBridge({ token: 'x'.repeat(64), host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns: new TurnTracker(), isLive: () => live })
    expect(await client.run()).toMatchObject({ reason: 'refused', status: 401 })
    expect(host.submits).toEqual([])
  })
})

// The controller decides from these whether to start the loop again, so each
// way a loop ends has to say which it was.
describe('how a bridge loop ends', () => {
  const POLL = 'http://127.0.0.1:4321/api/ai/bridge/poll'

  function client(host: FakeHost, isLive = () => true) {
    return createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns: new TurnTracker(), isLive, maxFailures: 3 })
  }

  test('a server that stops answering ends it as failures, saying whether a poll got through first', async () => {
    const host = fakeHost()
    let polls = 0
    host.onFetch = (url) => {
      if (url !== POLL) return { status: 200, ok: true, text: '{}' }
      polls += 1
      // The first poll is answered; then the server goes silent ($.http.fetch gives up).
      if (polls === 1) return { status: 200, ok: true, text: JSON.stringify({ commands: [] }) }
      throw new Error('The operation timed out.')
    }
    expect(await client(host).run()).toEqual({ reason: 'failures', connected: true })

    const never = fakeHost()
    never.onFetch = () => {
      throw new Error('connection refused')
    }
    expect(await client(never).run()).toEqual({ reason: 'failures', connected: false })
  })

  test('a CLI without the bridge (404) ends it as refused', async () => {
    const host = fakeHost()
    expect(await client(host).run()).toMatchObject({ reason: 'refused', status: 404 })
  })

  test('superseded: the next poll waits 10-14 s instead of taking the server back at once', async () => {
    const host = fakeHost()
    const pollTimes: number[] = []
    host.onFetch = (url) => {
      if (url !== POLL) return { status: 200, ok: true, text: '{}' }
      pollTimes.push(host.clock)
      // Superseded twice (another client polls this server), then the server closes.
      const body = pollTimes.length <= 2 ? { commands: [], superseded: true } : { commands: [], closing: true }
      return { status: 200, ok: true, text: JSON.stringify(body) }
    }
    expect(await client(host).run()).toEqual({ reason: 'closing', connected: true })
    expect(pollTimes).toHaveLength(3)
    for (const [index, time] of pollTimes.slice(1).entries()) {
      const gap = time - (pollTimes[index] as number)
      expect(gap).toBeGreaterThanOrEqual(10_000)
      expect(gap).toBeLessThanOrEqual(14_000)
    }
  })

  test('a question an open poll brings after the client stopped being live is refused as gone, and never submitted', async () => {
    const host = fakeHost()
    const events: unknown[] = []
    let live = true
    host.onFetch = (url, body) => {
      if (url !== POLL) {
        events.push(body)
        return { status: 200, ok: true, text: '{}' }
      }
      live = false
      return { status: 200, ok: true, text: JSON.stringify({ commands: [{ type: 'ask', askId: 'late', text: 'Why?', mode: 'turn' }] }) }
    }
    await client(host, () => live).run()

    expect(host.submits).toEqual([])
    expect(events).toEqual([{ type: 'error', askId: 'late', code: 'gone' }])
  })

  test('a review that is no longer live ends it as ended', async () => {
    const host = fakeHost()
    let live = true
    host.onFetch = () => {
      live = false
      return { status: 200, ok: true, text: JSON.stringify({ commands: [] }) }
    }
    expect(await client(host, () => live).run()).toEqual({ reason: 'ended', connected: true })
  })
})

// The review loop: a screen's sends, carried by the same bridge.
describe('sends over the pull bridge', () => {
  test('a client that takes sends says so, puts each in the session once, and reports it delivered', async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false }, resendAfterMs: 20 })
    const host = fakeHost()
    wire(host, server)
    const turns = new TurnTracker()
    let release: () => void = () => {}
    const delivering: string[] = []
    const client = createBridge({
      host,
      baseUrl: 'http://127.0.0.1:4321',
      token: TOKEN,
      turns,
      isLive: () => live,
      sends: {
        toolReply: () => true,
        states: new Map(),
        deliver: (command) => {
          delivering.push(command.text)
          // The turn waits for Claude to go idle: the server sends again meanwhile, and nothing is put in twice.
          return new Promise<void>((resolve) => {
            release = resolve
          })
        },
      },
    })
    const running = client.run()
    await until(() => server!.sends.ready)
    expect(server.sends.toolReply).toBe(true)

    const outcome: string[] = []
    server.sends.deliver('snd_1', '# Comments on your work', { mode: 'round', round: 1, comments: 1 }, { delivered: () => outcome.push('delivered'), failed: (message) => outcome.push(`failed ${message}`) })
    await until(() => delivering.length === 1)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(delivering).toEqual(['# Comments on your work'])
    expect(outcome).toEqual([])
    release()
    await until(() => outcome.length === 1)
    expect(outcome).toEqual(['delivered'])

    live = false
    server.dispose()
    await running
  })

  test('a client without the review loop takes no send: the server keeps it', async () => {
    live = true
    server = createPullSessionBridge({ token: TOKEN, host: 'claude-code', modes: { turn: true, transient: false } })
    const host = fakeHost()
    wire(host, server)
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns: new TurnTracker(), isLive: () => live })
    const running = client.run()
    await until(() => server!.bridge.status() === 'ready')
    expect(server.sends.ready).toBe(false)
    server.sends.deliver('snd_1', 'text', { mode: 'now', round: 1, comments: 1 }, { delivered: () => {}, failed: () => {} })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(host.submits).toEqual([])

    live = false
    server.dispose()
    await running
  })
})

describe('sends: what became of each, across bridge loops', () => {
  const POLL_URL = 'http://127.0.0.1:4321/api/ai/bridge/poll'
  function serverOnce(host: FakeHost, command: Record<string, unknown>) {
    const events: unknown[] = []
    let served = false
    host.onFetch = (url, body) => {
      if (url !== POLL_URL) {
        events.push(body)
        return { status: 200, ok: true, text: '{}' }
      }
      if (served) return { status: 200, ok: true, text: JSON.stringify({ commands: [], closing: true }) }
      served = true
      return { status: 200, ok: true, text: JSON.stringify({ commands: [command] }) }
    }
    return events
  }
  const send = { type: 'send', sendId: 'snd_1', text: 'Comments', mode: 'round', round: 1, comments: 1 }

  // The failure this guards: a loop restarted after the server went silent put a send in twice.
  test('a send this review already put in is answered with its state by a new loop, never put in again', async () => {
    const states = new Map<string, 'received' | 'delivered'>([['snd_1', 'delivered']])
    const host = fakeHost()
    const events = serverOnce(host, send)
    const delivered: string[] = []
    const client = createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns: new TurnTracker(), isLive: () => true, sends: { toolReply: () => false, states, deliver: async (command) => void delivered.push(command.sendId) } })
    await client.run()
    expect(delivered).toEqual([])
    expect(events).toContainEqual({ type: 'send', sendId: 'snd_1', state: 'delivered' })
  })

  // The failure this guards: a failed send was answered "failed" forever, so a retry never reached the session.
  test('a send that failed is tried again when the server hands it over again', async () => {
    const states = new Map<string, 'received' | 'delivered'>()
    let attempts = 0
    const deliver = async () => {
      attempts += 1
      if (attempts === 1) throw new Error('refused')
    }
    for (let round = 0; round < 2; round += 1) {
      const host = fakeHost()
      const events = serverOnce(host, send)
      await createBridge({ host, baseUrl: 'http://127.0.0.1:4321', token: TOKEN, turns: new TurnTracker(), isLive: () => true, sends: { toolReply: () => false, states, deliver } }).run()
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(events).toContainEqual({ type: 'send', sendId: 'snd_1', state: round === 0 ? 'failed' : 'delivered', ...(round === 0 ? { message: 'refused' } : {}) })
    }
    expect(attempts).toBe(2)
  })
})

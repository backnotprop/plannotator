/** Claude Code's reason for a compaction's refusal is undocumented: COMPACTION_REASON is any reason not in inbox-wake-hold.ts. */
import { describe, expect, test } from 'bun:test'
import { PromptDropped } from './host'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_HELD_POLL_FIELD, type InboxReplyCommand } from './inbox-contract'
import { COMPACTING_MAX_MS, DROP_STOPPED, WAKE_RETRY_DELAYS_MS } from './inbox-wake-hold'
import type { register } from './register'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const COMPACTION_REASON = 'plugin input is held while the conversation compacts'
const LEFT_QUEUE = 'the prompt was removed from the queue before it ran'
const registry = (port: number) => JSON.stringify({ v: 1, pid: port, port, token: String(port).repeat(10), serverSession: `srv-${port}`, url: `http://127.0.0.1:${port}` })
const reply = (n: number): InboxReplyCommand =>
  ({ type: 'reply', id: `msg_reply${n}`, thread_id: `msg_thread${n}`, reply_to: `msg_ask${n}`, subject: `Job ${n}`, body: `Job ${n} finished.`, url: `http://127.0.0.1/#thread=msg_thread${n}` }) as InboxReplyCommand

function world(replies: InboxReplyCommand[]) {
  const host = fakeHost()
  let port = 4100
  let up = true
  host.files.set(inboxRegistryPathOf(DATA), registry(port))
  const debug: string[] = []
  host.debug = (line) => debug.push(line)
  const polls: Record<string, unknown>[] = []
  const waiting = new Map(replies.map((one) => [one.id, one]))
  host.onFetch = (url, body) => {
    if (!up || !url.startsWith(`http://127.0.0.1:${port}/`)) throw new Error('connection refused')
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) {
      polls.push(record)
      return { status: 200, ok: true, text: JSON.stringify({ commands: [...waiting.values()] }) }
    }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === 'delivered') waiting.delete(String(record.id))
    return { status: 200, ok: true, text: '{}' }
  }
  // What Claude Code answers `$.prompt.submit` now: null takes the turn, a string refuses it with that reason.
  let refusing: string | null = null
  const tries: string[] = []
  host.submit = async (text) => {
    tries.push(text)
    if (refusing !== null) throw new PromptDropped(refusing)
    host.submits.push(text)
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: [], isBusy: () => false, instanceId: 'me' })
  return {
    host,
    link,
    polls,
    debug,
    tries,
    refuse: (reason: string | null) => (refusing = reason),
    went: (n: number) => host.submits.filter((text) => text.includes(reply(n).body)).length,
    triedFor: (n: number) => tries.filter((text) => text.includes(reply(n).body)).length,
    give: (one: InboxReplyCommand) => waiting.set(one.id, one),
    take: (n: number) => waiting.delete(reply(n).id),
    restartInbox: () => {
      up = false
      port += 1
      host.files.set(inboxRegistryPathOf(DATA), registry(port))
      return () => (up = true)
    },
  }
}

async function ticks(host: ReturnType<typeof fakeHost>, n: number, stepMs = 1_000) {
  for (let i = 0; i < n; i += 1) {
    host.clock += stepMs
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('a wake refused around a compaction', () => {
  test('goes in by itself once the compaction is installed: once each, oldest first, never reported as stopped', async () => {
    const w = world([reply(1), reply(2)])
    w.refuse(COMPACTION_REASON)
    w.link.start()
    await w.link.onCompactStart()
    await ticks(w.host, 4)
    expect(w.tries.length).toBeGreaterThanOrEqual(1)
    expect(w.host.submits).toEqual([])

    w.refuse(null)
    await w.link.onCompactEnd()
    // register.ts ends one compaction twice (session.compact, then session.start with source compact).
    await w.link.onCompactEnd()
    expect(w.debug.filter((line) => line.includes('a compaction ended')).length).toBe(1)
    await ticks(w.host, 8)
    expect(w.went(1)).toBe(1)
    expect(w.went(2)).toBe(1)
    expect(w.host.submits.findIndex((text) => text.includes(reply(1).body))).toBeLessThan(w.host.submits.findIndex((text) => text.includes(reply(2).body)))
    for (const poll of w.polls) expect(poll[INBOX_HELD_POLL_FIELD]).toBeUndefined()
    w.link.dispose()
  })

  test('refused at the start of a long compaction, before Claude Code raised it: it goes in once it is installed, minutes later', async () => {
    const w = world([reply(1)])
    w.refuse(COMPACTION_REASON)
    w.link.start()
    await ticks(w.host, 4)
    await ticks(w.host, 60, 5_000)
    expect(w.tries.length).toBe(1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)

    w.refuse(null)
    await w.link.onCompactStart()
    await w.link.onCompactEnd()
    await ticks(w.host, 3)
    await ticks(w.host, 60, 5_000)
    expect(w.went(1)).toBe(1)
    expect(w.tries.length).toBe(2)
    w.link.dispose()
  })

  test('a prompt that left the queue is tried again after seconds, with no compaction and no input', async () => {
    const w = world([reply(1)])
    w.refuse(LEFT_QUEUE)
    w.link.start()
    await ticks(w.host, 3)
    expect(w.tries.length).toBe(1)
    w.refuse(null)
    await ticks(w.host, WAKE_RETRY_DELAYS_MS[0] / 1_000 + 2)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })

  test('refused on every try: after the last retry it waits for the person, says so, and goes in once after they type', async () => {
    const w = world([reply(1)])
    w.refuse(COMPACTION_REASON)
    w.link.start()
    await w.link.onCompactStart()
    await w.link.onCompactEnd()
    const total = WAKE_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0)
    await ticks(w.host, total / 1_000 + 30)
    expect(w.tries.length).toBe(WAKE_RETRY_DELAYS_MS.length + 1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)
    expect(w.debug.some((line) => line.includes('after every retry; it waits for the person'))).toBe(true)
    expect([...w.host.files.values()].some((text) => text.includes('wake_retry_gave_up'))).toBe(true)
    await ticks(w.host, 120)
    expect(w.tries.length).toBe(WAKE_RETRY_DELAYS_MS.length + 1)

    w.refuse(null)
    w.link.onForeignPrompt({ originKind: 'composer' })
    await ticks(w.host, 4)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })

  test('the Inbox restarts while a reply is held for a retry: it goes in once when both are back', async () => {
    const w = world([reply(1)])
    w.refuse(COMPACTION_REASON)
    w.link.start()
    await w.link.onCompactStart()
    await ticks(w.host, 3)
    const back = w.restartInbox()
    w.refuse(null)
    await w.link.onCompactEnd()
    await ticks(w.host, 5)
    expect(w.went(1)).toBe(0)
    back()
    await ticks(w.host, 70)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })
})

describe('a wake the person stopped', () => {
  test('Esc while it is queued: it left the queue, the retry is refused as stopped, and nothing is tried until they type', async () => {
    const w = world([reply(1)])
    w.refuse(LEFT_QUEUE)
    w.link.start()
    await ticks(w.host, 3)
    expect(w.tries.length).toBe(1)
    w.refuse(DROP_STOPPED)
    await ticks(w.host, WAKE_RETRY_DELAYS_MS[0] / 1_000 + 2)
    expect(w.tries.length).toBe(2)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)
    await ticks(w.host, 400, 5_000)
    expect(w.tries.length).toBe(2)

    w.refuse(null)
    w.link.onForeignPrompt({ originKind: 'composer' })
    await ticks(w.host, 4)
    expect(w.went(1)).toBe(1)
    expect(w.tries.length).toBe(3)
    w.link.dispose()
  })

  test('the person stopped a turn: a refusal that would pass waits for their input, before or after the stop, even if Claude Code would take it', async () => {
    for (const stopFirst of [false, true]) {
      const w = world([reply(1)])
      w.refuse(LEFT_QUEUE)
      if (stopFirst) await w.link.onMainTurnAborted()
      w.link.start()
      await ticks(w.host, 3)
      expect(w.tries.length).toBe(1)
      if (!stopFirst) await w.link.onMainTurnAborted()
      w.refuse(null)
      await ticks(w.host, 30)
      await w.link.onCompactStart()
      await w.link.onCompactEnd()
      await ticks(w.host, 30)
      expect(w.tries.length).toBe(1)
      expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)

      w.link.onForeignPrompt({ originKind: 'composer' })
      await ticks(w.host, 4)
      expect(w.went(1)).toBe(1)
      w.link.dispose()
    }
  })

  test('waits for their input even when a compaction ran, says Stopped, and is never tried again until then', async () => {
    const w = world([reply(1)])
    w.refuse(DROP_STOPPED)
    w.link.start()
    await w.link.onCompactStart()
    await ticks(w.host, 4)
    await w.link.onCompactEnd()
    await ticks(w.host, 400, 5_000)
    expect(w.tries.length).toBe(1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)

    w.refuse(null)
    w.link.onForeignPrompt({ originKind: 'composer' })
    await ticks(w.host, 4)
    expect(w.went(1)).toBe(1)
    w.link.dispose()
  })

  test('a reason it does not know, with no compaction, holds as today', async () => {
    const w = world([reply(1)])
    w.refuse('a reason nobody documented')
    w.link.start()
    await ticks(w.host, 200, 5_000)
    expect(w.tries.length).toBe(1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)
    w.link.dispose()
  })
})

describe('what a retry run does not outlive', () => {
  test('its replies: once the Inbox stops handing them out, a later refusal starts afresh', async () => {
    const w = world([reply(1)])
    w.refuse(LEFT_QUEUE)
    w.link.start()
    await ticks(w.host, 3)
    w.take(1)
    await ticks(w.host, 10)
    w.refuse(COMPACTION_REASON)
    w.give(reply(2))
    await ticks(w.host, 200, 5_000)
    expect(w.triedFor(1)).toBe(1)
    expect(w.triedFor(2)).toBe(1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)
    w.link.dispose()
  })

  test('a compaction whose end never came: later refusals are not counted as its own', async () => {
    const w = world([])
    w.link.start()
    await w.link.onCompactStart()
    await ticks(w.host, 3)
    w.host.clock += COMPACTING_MAX_MS
    w.refuse(COMPACTION_REASON)
    w.give(reply(1))
    await ticks(w.host, 200, 5_000)
    expect(w.tries.length).toBe(1)
    expect(w.polls.at(-1)?.[INBOX_HELD_POLL_FIELD]).toBe(true)
    w.link.dispose()
  })
})

type Hook = ($: unknown, e: unknown, next: (e: unknown) => unknown) => unknown

/** register.ts's hooks on an in-memory `$`, one module copy per world; Claude Code refuses `$.prompt.submit` with `refusing`. */
async function engineWorld(name: string) {
  const { register: registerOn } = (await import(`./register?wake-hold-${name}`)) as { register: typeof register }
  const hooks = new Map<string, Hook>()
  registerOn((event: string, ...args: unknown[]) => void (hooks.has(event) || hooks.set(event, args.at(-1) as Hook)))
  const files = new Map<string, string>([
    ['/bin/sh', ''],
    [inboxRegistryPathOf(DATA), registry(4100)],
    [`${DATA}/inbox/turned-on`, '{"on":true,"by":"command"}'],
  ])
  const timers = new Set<{ ms: number; fn: () => void; due: number }>()
  const waiting = new Map<string, InboxReplyCommand>()
  const tries: string[] = []
  const submits: string[] = []
  let refusing: string | null = null
  let clock = 1_000_000
  const $ = {
    env: { get: async (key: string) => (key === 'HOME' ? '/home/me' : key === 'PLANNOTATOR_DATA_DIR' ? DATA : undefined), set: async () => undefined },
    fs: {
      exists: async (file: string) => files.has(file),
      read: async (file: string) => files.get(file) ?? Promise.reject(new Error(`ENOENT: ${file}`)),
      write: async (file: string, text: string) => void files.set(file, text),
      stat: async () => null,
    },
    session: { id: async () => 'sess-hooks', cwd: async () => '/home/me/app', root: async () => '/home/me/app', messages: async () => [], version: async () => ({ version: '2.1.316', base: '2.1.316' }) },
    clock: {
      now: async () => clock,
      sleep: (ms: number, options?: { signal?: AbortSignal }) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms)
          options?.signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()))
        }),
      every: (ms: number, fn: () => void) => {
        const timer = { ms, fn, due: clock + ms }
        timers.add(timer)
        return { cancel: () => timers.delete(timer) }
      },
    },
    store: { get: async () => undefined, set: async () => undefined },
    process: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) },
    http: {
      fetch: async (url: string, init: { body?: string }) => {
        const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
        if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && body.type === 'delivered') waiting.delete(String(body.id))
        const commands = url.endsWith(INBOX_BRIDGE_POLL_PATH) ? [...waiting.values()] : []
        return { status: 200, ok: true, text: JSON.stringify({ commands }) }
      },
    },
    tool: { register: async (spec: { name: string }) => ({ tool: `mcp__plugin_plannotator__${spec.name}` }) },
    command: { list: async () => [], register: async () => undefined },
    ui: { log: () => undefined, status: () => undefined, toast: () => undefined },
    prompt: {
      submit: async ({ text }: { text: string }) => {
        tries.push(text)
        if (refusing !== null) return { drop: refusing }
        submits.push(text)
      },
      suggest: async () => undefined,
      read: async () => ({ text: '' }),
    },
    turn: { abort: async () => undefined },
  }
  const tick = async (n: number, stepMs = 1_000) => {
    for (let i = 0; i < n; i += 1) {
      clock += stepMs
      for (const timer of [...timers]) {
        if (!timers.has(timer) || clock < timer.due) continue
        timer.due = clock + timer.ms
        timer.fn()
      }
      for (let spin = 0; spin < 500; spin += 1) await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  await hooks.get('session.start')!($, { isInteractive: true }, async () => ({ cwd: '/home/me/app' }))
  return {
    $,
    hook: (event: string) => hooks.get(event)!,
    tick,
    tries,
    submits,
    refuse: (reason: string | null) => (refusing = reason),
    give: (one: InboxReplyCommand) => waiting.set(one.id, one),
  }
}

describe("register.ts's wiring", () => {
  test('a compaction installed (session.compact, or session.start with source compact) sends the reply it refused', async () => {
    const ends: [string, (w: Awaited<ReturnType<typeof engineWorld>>) => Promise<unknown>][] = [
      ['session.compact', async (w) => w.hook('session.compact')(w.$, { trigger: 'auto' }, async () => ({}))],
      ['session.start', async (w) => w.hook('session.start')(w.$, { source: 'compact' }, async () => ({}))],
    ]
    for (const [event, end] of ends) {
      const w = await engineWorld(`installed-${event}`)
      w.refuse(COMPACTION_REASON)
      w.give(reply(1))
      await w.tick(6)
      await w.tick(60, 5_000)
      expect(w.tries.length).toBe(1)
      w.refuse(null)
      await end(w)
      await w.tick(6)
      expect(w.submits.length).toBe(1)
    }
  })

  test('a compaction hook that fails still ends the compaction', async () => {
    const w = await engineWorld('failed')
    await w.tick(3)
    await expect(Promise.resolve(w.hook('session.compact')(w.$, { trigger: 'auto' }, async () => Promise.reject(new Error('summary failed'))))).rejects.toThrow('summary failed')
    await w.tick(30, 5_000)
    w.refuse(COMPACTION_REASON)
    w.give(reply(1))
    await w.tick(6)
    await w.tick(200, 5_000)
    expect(w.tries.length).toBe(1)
  })

  test("a main turn the person stopped (turn.complete isAborted): a prompt that left the queue is not tried again until they type", async () => {
    const w = await engineWorld('aborted')
    w.refuse(LEFT_QUEUE)
    w.give(reply(1))
    for (let i = 0; i < 10 && w.tries.length === 0; i += 1) await w.tick(1)
    expect(w.tries.length).toBe(1)
    await w.hook('turn.complete')(w.$, { turnId: 'turn-1', isAborted: true }, async () => ({}))
    w.refuse(null)
    await w.tick(30)
    expect(w.tries.length).toBe(1)
    expect(w.submits.length).toBe(0)
  })
})

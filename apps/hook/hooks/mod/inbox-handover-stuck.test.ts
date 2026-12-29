/**
 * One reply's hand-over never blocks every later one, and a reply that cannot be claimed is not retried silently
 * for ever (inbox-handover-watch.ts). Seen live: a person's reply sat "Sending to Claude Code…" for 36 minutes at an
 * idle session, with nothing in any log. The failures these catch: a `$.prompt.submit` that never settles keeps
 * every later reply waiting; a hand-over given up on is offered to another session while it may still land (twice);
 * a claim that fails every tick says nothing to anyone; a removed working folder stops every claim. A memory host,
 * no Inbox.
 */
import { describe, expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf, inboxSessionDirOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_UNDELIVERABLE_POLL_FIELD, inboxSentNowFollowUpText, type InboxReplyCommand } from './inbox-contract'
import { INBOX_HANDOVER_LOG } from './inbox-handover-watch'
import { PromptDropped } from './host'
import { fakeHost, type FakeHost } from './testing/fake-host'

const DATA = '/data'
const SESSION = 'sess-1'
const DIR = inboxSessionDirOf(DATA, SESSION)
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const reply = (id: string, body: string): InboxReplyCommand =>
  ({ type: 'reply', id, thread_id: 'msg_thread1', reply_to: 'msg_ask1', subject: 'Runner', body, url: 'http://127.0.0.1:4100/#thread=msg_thread1' }) as InboxReplyCommand
const FIRST = reply('msg_first', 'Use the ARM runner.')
// In another thread: one thread's waiting messages go in as one turn (inbox-together.test.ts).
const SECOND = { ...reply('msg_second', 'And pin the image.'), thread_id: 'msg_thread2' }
// A reply with an upload and open questions, as the Inbox words it for the agent (`inboxBodyForAgent`).
const WITH_FILE = reply(
  'msg_file',
  'Okay, these may help you I think.\n\nAttached: logs.zip (/data/inbox/attachments/msg_file/logs.zip)\n\nNo new answers in this reply; 2 questions are still open in this thread.',
)

async function ticks(host: FakeHost, n: number) {
  for (let i = 0; i < n; i += 1) {
    host.clock += 1_000
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/** A session whose Inbox hands out `waiting` until each is acknowledged. */
function world(waiting: InboxReplyCommand[], options: { busy?: () => boolean; instanceId?: string; host?: FakeHost } = {}) {
  const host = options.host ?? fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const polls: Record<string, unknown>[] = []
  const delivered: string[] = []
  const left = [...waiting]
  host.onFetch = (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) {
      polls.push(record)
      return { status: 200, ok: true, text: JSON.stringify({ commands: left }) }
    }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === 'delivered') {
      // Recorded once, as the Inbox does (the tick may send an acknowledgement already on its way again).
      if (!delivered.includes(record.id as string)) delivered.push(record.id as string)
      const at = left.findIndex((command) => command.id === record.id)
      if (at >= 0) left.splice(at, 1)
    }
    return { status: 200, ok: true, text: '{}' }
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: SESSION, tools: [], isBusy: options.busy ?? (() => false), instanceId: options.instanceId ?? 'me' })
  return { host, link, polls, delivered }
}

const submitted = (host: FakeHost, command: InboxReplyCommand) => host.submits.filter((text) => text.includes(command.body)).length

describe('a hand-over that never lands', () => {
  test('the first submit never settles: the second reply still goes in, the first stays this session\'s, and its late landing counts once', async () => {
    const { host, link, delivered, polls } = world([FIRST, SECOND])
    let land: (() => void) | null = null
    host.submit = async (text) => {
      host.submits.push(text)
      // The first reply's submit hangs (until the test lets it land); every other goes in at once.
      if (text.includes(FIRST.body) && !land) await new Promise<void>((resolve) => (land = resolve))
    }
    link.start()
    await ticks(host, 5)
    expect(submitted(host, FIRST)).toBe(1)
    // Under the bound nothing moves.
    await ticks(host, 30)
    expect(submitted(host, SECOND)).toBe(0)
    // Past a minute of idle: the queue moves on, and the poll says why the first has not landed.
    await ticks(host, 40)
    expect(submitted(host, SECOND)).toBe(1)
    expect(delivered).toEqual([SECOND.id])
    const said = polls.at(-1)?.[INBOX_UNDELIVERABLE_POLL_FIELD] as { id: string; reason: string } | undefined
    expect(said?.id).toBe(FIRST.id)
    expect(said?.reason).toBe('handover_unsettled')
    // Its submit may still land, so the claim stays live: never `reported` (the Inbox would offer it to another
    // session, and it would go in twice), its `alive` renewed, and it is never submitted again here.
    const alive = host.files.get(`${DIR}/claims/${FIRST.id}/alive`)
    await ticks(host, 90)
    expect(host.files.has(`${DIR}/claims/${FIRST.id}/reported`)).toBe(false)
    expect(Number(host.files.get(`${DIR}/claims/${FIRST.id}/alive`))).toBeGreaterThan(Number(alive))
    expect(host.clock - Number(host.files.get(`${DIR}/claims/${FIRST.id}/alive`))).toBeLessThan(10_000)
    expect(submitted(host, FIRST)).toBe(1)
    expect(host.files.get(`${DIR}/${INBOX_HANDOVER_LOG}`)?.match(/handover_stuck/g)).toHaveLength(1)
    // It lands after all: recorded delivered and acknowledged once, never submitted again, and the poll stops saying it.
    land!()
    await ticks(host, 3)
    expect(host.files.has(`${DIR}/claims/${FIRST.id}/delivered`)).toBe(true)
    expect(host.files.has(`${DIR}/claims/${FIRST.id}/reported`)).toBe(false)
    expect(delivered).toEqual([SECOND.id, FIRST.id])
    await ticks(host, 10)
    expect(delivered).toEqual([SECOND.id, FIRST.id])
    expect(submitted(host, FIRST)).toBe(1)
    expect(polls.at(-1)?.[INBOX_UNDELIVERABLE_POLL_FIELD]).toBeUndefined()
    expect(host.files.get(`${DIR}/${INBOX_HANDOVER_LOG}`)).not.toContain(FIRST.body)
    link.dispose()
  })

  test('refused after the queue moved on: the claim is given back and the reply goes in once after the person types', async () => {
    const { host, link, delivered } = world([FIRST])
    let refuse: (() => void) | null = null
    host.submit = async (text) => {
      host.submits.push(text)
      // The first hand-over hangs, then Claude Code refuses it (`{ drop }`); later ones go in at once.
      if (!refuse) await new Promise<void>((_, reject) => (refuse = () => reject(new PromptDropped('stopped'))))
    }
    link.start()
    await ticks(host, 75)
    expect(submitted(host, FIRST)).toBe(1)
    refuse!()
    await ticks(host, 5)
    // Nothing went in: the claim is gone (not stuck here for good), and it waits for the person's input.
    expect(host.files.has(`${DIR}/claims/${FIRST.id}`)).toBe(false)
    expect(submitted(host, FIRST)).toBe(1)
    expect(delivered).toEqual([])
    link.onForeignPrompt({ originKind: 'composer' })
    await ticks(host, 5)
    expect(submitted(host, FIRST)).toBe(2)
    expect(delivered).toEqual([FIRST.id])
    await ticks(host, 10)
    expect(submitted(host, FIRST)).toBe(2)
    link.dispose()
  })

  test('left out of one poll after the queue moved on, then listed again: still submitted once', async () => {
    const { host, link, delivered } = world([FIRST])
    let land: (() => void) | null = null
    host.submit = async (text) => {
      host.submits.push(text)
      if (!land) await new Promise<void>((resolve) => (land = resolve))
    }
    const listing = host.onFetch
    let unlisted = false
    host.onFetch = (url, body) => (unlisted && url.endsWith(INBOX_BRIDGE_POLL_PATH) ? { status: 200, ok: true, text: JSON.stringify({ commands: [] }) } : listing(url, body))
    link.start()
    await ticks(host, 75)
    expect(submitted(host, FIRST)).toBe(1)
    unlisted = true
    await ticks(host, 3)
    unlisted = false
    await ticks(host, 10)
    expect(submitted(host, FIRST)).toBe(1)
    land!()
    await ticks(host, 3)
    expect(delivered).toEqual([FIRST.id])
    expect(submitted(host, FIRST)).toBe(1)
    link.dispose()
  })

  test('a laptop sleep or a clock jump is not a minute of idle', async () => {
    const { host, link, delivered } = world([FIRST, SECOND])
    let land: (() => void) | null = null
    host.submit = async (text) => {
      host.submits.push(text)
      if (text.includes(FIRST.body) && !land) await new Promise<void>((resolve) => (land = resolve))
    }
    link.start()
    await ticks(host, 5)
    expect(submitted(host, FIRST)).toBe(1)
    // The lid closes for an hour: the first tick after wake sees a big jump on the wall clock.
    host.clock += 60 * 60_000
    await ticks(host, 3)
    expect(submitted(host, SECOND)).toBe(0)
    // And the clock jumps back a day: never a negative idle, never stuck early.
    host.clock -= 24 * 60 * 60_000
    await ticks(host, 3)
    expect(submitted(host, SECOND)).toBe(0)
    // The prompt is taken right after: the usual path.
    land!()
    await ticks(host, 5)
    expect(delivered).toEqual([FIRST.id, SECOND.id])
    expect(host.files.get(`${DIR}/${INBOX_HANDOVER_LOG}`) ?? '').not.toContain('handover_stuck')
    link.dispose()
  })

  test('busy time never counts: a submit that waits through a long turn is not given up on', async () => {
    let busy = false
    const { host, link, delivered } = world([FIRST], { busy: () => busy })
    let land: (() => void) | null = null
    host.submit = async (text) => {
      host.submits.push(text)
      await new Promise<void>((resolve) => (land = resolve))
    }
    link.start()
    await ticks(host, 5)
    expect(submitted(host, FIRST)).toBe(1)
    // The person typed: a turn runs for five minutes, then ends, and the waiting prompt is taken.
    busy = true
    await ticks(host, 300)
    busy = false
    await ticks(host, 2)
    land!()
    await ticks(host, 3)
    expect(host.files.has(`${DIR}/claims/${FIRST.id}/reported`)).toBe(false)
    expect(delivered).toEqual([FIRST.id])
    link.dispose()
  })
})

describe('a reply that cannot be claimed', () => {
  test('a claim refused every tick is said on the poll, with the reason, after about a minute, and logged once', async () => {
    const { host, link, polls } = world([FIRST])
    host.onRun = (call) => {
      if (call.argv.includes('plannotator-inbox-claim')) throw new Error('$.process.run: this repeats a Bash call that is not allowed; serve an allowed call at tool.run')
    }
    link.start()
    await ticks(host, 30)
    expect(polls.some((poll) => poll[INBOX_UNDELIVERABLE_POLL_FIELD] !== undefined)).toBe(false)
    await ticks(host, 45)
    const said = polls.at(-1)?.[INBOX_UNDELIVERABLE_POLL_FIELD] as { id: string; reason: string } | undefined
    expect(said?.id).toBe(FIRST.id)
    expect(said?.reason).toBe('claim_failed')
    await ticks(host, 60)
    const log = host.files.get(`${DIR}/${INBOX_HANDOVER_LOG}`) ?? ''
    expect(log.match(/not_claimed/g)).toHaveLength(1)
    expect(log).toContain('reason=claim_failed')
    expect(log).toContain('this_repeats_a_Bash_call')
    expect(host.submits).toEqual([])
    // The claim works again: it goes in, and the poll stops saying it.
    host.onRun = () => undefined
    await ticks(host, 5)
    expect(submitted(host, FIRST)).toBe(1)
    await ticks(host, 3)
    expect(polls.at(-1)?.[INBOX_UNDELIVERABLE_POLL_FIELD]).toBeUndefined()
    link.dispose()
  })
})

describe('the claim of a killed process, and the next one ended half way through taking it over', () => {
  test.each([
    ['the conversation has the reply: after a minute Claude is pointed at it, as it gets it with the next request anyway', true],
    ['the conversation does not have it: the person is told after a minute, not never', false],
  ])('%s', async (_what, has) => {
    const host = fakeHost()
    const { delivered } = world([FIRST], { host })
    const claim = `${DIR}/claims/${FIRST.id}`
    for (const [file, text] of [['', ''], ['/by', 'killed'], ['/in_turn', '41\n'], ['/alive', String(host.clock)], ['/over', '']] as const) host.files.set(claim + file, text)
    host.onRun = (call) => (call.argv[3] === 'plannotator-alive' && call.argv[4] === '41' ? { exitCode: 1, stdout: '', stderr: '' } : undefined)
    host.requestTexts = async () => (has ? [`Reply (${FIRST.id})`] : [])
    host.messages = async () => []
    // The conversation is read before its time limit, which this host's `sleep` would end at once.
    host.sleep = () => new Promise(() => undefined)
    const link = new InboxLink({ host, dataDir: DATA, sessionId: SESSION, tools: [], isBusy: () => false, instanceId: 'me', hostPid: async () => 42 })
    link.start()
    await ticks(host, 50)
    expect([host.files.has(`${claim}/reported`), host.submits]).toEqual([false, []])
    await ticks(host, 40)
    expect(host.files.has(`${claim}/reported`)).toBe(!has)
    expect([host.submits, delivered]).toEqual(has ? [[inboxSentNowFollowUpText(FIRST)], [FIRST.id]] : [[], []])
    link.dispose()
  })
})

describe('the session\'s working folder was removed', () => {
  test('the link\'s own scripts run in the data dir, so the folder, the claim and a release still work', async () => {
    let busy = false
    const host = fakeHost()
    // The agent `cd`'d into a worktree that was removed since: a process with no cwd of its own starts there and
    // cannot start at all. One told to run in a folder that is there starts.
    const there = (folder: string) => [...host.files.keys()].some((path) => path.startsWith(`${folder}/`))
    host.onRun = (call) => {
      if (call.cwd === undefined || !there(call.cwd)) throw new Error(`posix_spawn: ENOENT: no such file or directory, cwd '${call.cwd ?? '/work/removed-worktree'}'`)
    }
    const { link, delivered } = world([FIRST], { host, busy: () => busy })
    // A turn starts between the claim and the hand-over: the claim is given back (a release), then it goes in at idle.
    let claims = 0
    const onRun = host.onRun
    host.onRun = (call) => {
      onRun(call)
      if (call.argv[3] === 'plannotator-inbox-claim' && ++claims === 1) busy = true
    }
    link.start()
    await ticks(host, 5)
    expect(host.runs.some((call) => call.argv[3] === 'plannotator-inbox-release')).toBe(true)
    expect(host.submits).toEqual([])
    busy = false
    await ticks(host, 5)
    expect(submitted(host, FIRST)).toBe(1)
    expect(delivered).toEqual([FIRST.id])
    for (const name of ['plannotator-mkdir', 'plannotator-inbox-claim', 'plannotator-inbox-release']) {
      const runs = host.runs.filter((call) => call.argv[3] === name)
      expect(runs.length).toBeGreaterThan(0)
      for (const call of runs) expect(call.cwd).toBe(DATA)
    }
    link.dispose()
  })
})

describe('the usual path is unchanged', () => {
  test('an idle session takes a reply (one with an upload too) within a few ticks and reports it delivered; nothing is logged', async () => {
    const { host, link, delivered, polls } = world([WITH_FILE, FIRST])
    link.start()
    await ticks(host, 8)
    expect(submitted(host, WITH_FILE)).toBe(1)
    expect(submitted(host, FIRST)).toBe(1)
    expect(delivered).toEqual([WITH_FILE.id, FIRST.id])
    expect(host.files.has(`${DIR}/${INBOX_HANDOVER_LOG}`)).toBe(false)
    for (const poll of polls) expect(poll[INBOX_UNDELIVERABLE_POLL_FIELD]).toBeUndefined()
    link.dispose()
  })

  test('a reply that arrives during another plugin\'s turn goes in after that turn', async () => {
    let busy = false
    const { host, link, delivered } = world([], { busy: () => busy })
    link.start()
    await ticks(host, 3)
    busy = true
    link.onForeignPrompt({ originKind: 'plugin', turnId: 'turn-talk' })
    host.onFetch = ((previous) => (url, body) => {
      if (url.endsWith(INBOX_BRIDGE_POLL_PATH) && !delivered.includes(FIRST.id)) return { status: 200, ok: true, text: JSON.stringify({ commands: [FIRST] }) }
      return previous(url, body)
    })(host.onFetch)
    await ticks(host, 20)
    expect(host.submits).toEqual([])
    busy = false
    await ticks(host, 5)
    expect(submitted(host, FIRST)).toBe(1)
    expect(delivered).toEqual([FIRST.id])
    link.dispose()
  })
})

describe('two processes on one session', () => {
  test('one delivers, the other stands down and says so', async () => {
    const host = fakeHost()
    const a = world([FIRST], { host, instanceId: 'proc-a' })
    a.link.start()
    await ticks(host, 1)
    // The person moved to a second process on the same session: it takes the lease.
    const b = world([FIRST], { host, instanceId: 'proc-b' })
    b.link.start()
    await ticks(host, 10)
    expect(submitted(host, FIRST)).toBe(1)
    expect(host.files.get(`${DIR}/claims/${FIRST.id}/by`)).toBe('proc-b')
    const log = host.files.get(`${DIR}/${INBOX_HANDOVER_LOG}`) ?? ''
    expect(log.match(/lease_lost/g)).toHaveLength(1)
    expect(log).toContain('me=proc-a')
    a.link.dispose()
    b.link.dispose()
  })
})

describe('slash commands across a hand-over that never lands', () => {
  // Catches: the next slash command's run replacing the stuck one's, so the stuck one's note says "starts next" when it
  // lands late and nothing runs.
  test('two slash commands, the first stuck: each runs after its own turn, the late one too', async () => {
    const slash = (id: string, body: string): InboxReplyCommand => ({ ...reply(id, body), slash: { name: 'mattpocock-skills:grill-me', args: body.split(' ').slice(1).join(' '), body: '' } })
    const first = slash('msg_slash1', '/mattpocock-skills:grill-me the plan')
    const second = slash('msg_slash2', '/mattpocock-skills:grill-me the rollout')
    const { host, link, delivered } = world([first, second])
    const ran: { command: string; args: string }[] = []
    host.listCommands = async () => [{ name: 'mattpocock-skills:grill-me', source: 'plugin' }]
    host.runCommand = async (command, args) => void ran.push({ command, args })
    let land: (() => void) | null = null
    host.submit = async (text) => {
      host.submits.push(text)
      if (text.includes(`(${first.id})`) && !land) await new Promise<void>((resolve) => (land = resolve))
    }
    const wakeOf = (id: string) => host.submits.find((text) => text.includes(`(${id})`))!
    link.start()
    await ticks(host, 75)
    // The first is stuck; the second goes in, and its turn runs its own command.
    expect(delivered).toEqual([second.id])
    link.onMainTurnStart({ turnId: 'turn-2', text: wakeOf(second.id), ours: true })
    link.onMainTurnComplete('turn-2', false)
    await ticks(host, 1)
    expect(ran).toEqual([{ command: 'mattpocock-skills:grill-me', args: 'the rollout' }])
    // The first lands late: its turn runs its command.
    land!()
    await ticks(host, 3)
    link.onMainTurnStart({ turnId: 'turn-1', text: wakeOf(first.id), ours: true })
    link.onMainTurnComplete('turn-1', false)
    await ticks(host, 1)
    expect(ran).toEqual([
      { command: 'mattpocock-skills:grill-me', args: 'the rollout' },
      { command: 'mattpocock-skills:grill-me', args: 'the plan' },
    ])
    link.dispose()
  })
})

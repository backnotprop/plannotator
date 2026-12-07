/**
 * Try again on a launched Claude Code session's failed turn (`store.sendAgain`): the Inbox hands the same message to
 * the session once more, with its claim removed. The failure this guards: the first delivery was recorded, but the
 * link's next poll was still held when Try again came, so no poll ever answered without the message; the link kept it
 * as already settled, and every later poll handed it out again for nothing, until the session restarted.
 */
import { expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, type InboxReplyCommand } from './inbox-contract'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const MESSAGE = {
  type: 'reply',
  id: 'msg_second1',
  thread_id: 'msg_thread1',
  reply_to: 'msg_thread1',
  subject: 'ledger pages',
  body: 'Second try: use 2,500 accounts a page instead.',
  url: 'http://127.0.0.1:4100/#thread=msg_thread1',
} as InboxReplyCommand

async function ticks(host: ReturnType<typeof fakeHost>, n: number) {
  for (let i = 0; i < n; i += 1) {
    host.clock += 1_000
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function world() {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  let waiting = true
  let held: (() => void)[] = []
  const answer = () => ({ status: 200, ok: true, text: JSON.stringify({ commands: waiting ? [MESSAGE] : [] }) })
  host.onFetch = (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) {
      // Nothing waits: a poll with a wait is held until the Inbox has something for it.
      if (waiting || !record.waitMs) return answer()
      return new Promise((resolve) => held.push(() => resolve(answer())))
    }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === 'delivered' && record.id === MESSAGE.id) waiting = false
    return { status: 200, ok: true, text: '{}' }
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: [], isBusy: () => false, instanceId: 'me' })
  return {
    host,
    link,
    held: () => held.length,
    /**
     * The message waits for the session again and a held poll answers at once. Try again removes its claim
     * (`keepClaim` false); `keepClaim` is a hand-out with the claim still standing (a tag of it another session took).
     */
    handOutAgain(keepClaim = false) {
      if (!keepClaim) for (const path of [...host.files.keys()]) if (path.includes(`/claims/${MESSAGE.id}`)) host.files.delete(path)
      waiting = true
      const now = held
      held = []
      for (const release of now) release()
    },
  }
}

const delivered = (host: ReturnType<typeof fakeHost>) => host.submits.filter((text) => text.includes(MESSAGE.body))

test('Try again while the poll is held puts the same message in again', async () => {
  const { host, link, held, handOutAgain } = world()
  link.start()
  await ticks(host, 6)
  expect(delivered(host)).toHaveLength(1)
  // Delivered and recorded: the next poll waits (the turn fails meanwhile), and the person presses Try again.
  expect(held()).toBeGreaterThan(0)
  handOutAgain()
  await ticks(host, 6)
  expect(delivered(host)).toHaveLength(2)
  link.dispose()
})

test('a message handed out again while its claim stands is not put in twice', async () => {
  const { host, link, held, handOutAgain } = world()
  link.start()
  await ticks(host, 6)
  expect(delivered(host)).toHaveLength(1)
  expect(held()).toBeGreaterThan(0)
  // This process wins its own claim again, so only the standing claim may keep it settled.
  handOutAgain(true)
  await ticks(host, 8)
  expect(delivered(host)).toHaveLength(1)
  link.dispose()
})

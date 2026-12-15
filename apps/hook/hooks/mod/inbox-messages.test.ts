/**
 * Another session's message on its way into a coordinator's session (InboxLink.keepMessage): asked of the Inbox only when
 * its last poll answer wanted it, and held back only on its clear yes. What regresses: a message lost to an Inbox that is
 * away or older. A memory host, no Inbox.
 */
import { expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_MESSAGE_EVENT, INBOX_BRIDGE_POLL_PATH, INBOX_MESSAGES_WANTED_FIELD } from './inbox-contract'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })

async function world(wanted: boolean, answer: { status: number; text: string }) {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const asked: unknown[] = []
  host.onFetch = (url, body) => {
    const record = body as Record<string, unknown>
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) return { status: 200, ok: true, text: JSON.stringify({ commands: [], ...(wanted ? { [INBOX_MESSAGES_WANTED_FIELD]: true } : {}) }) }
    if (url.endsWith(INBOX_BRIDGE_EVENT_PATH) && record.type === INBOX_BRIDGE_MESSAGE_EVENT) {
      asked.push(record.text)
      return { ...answer, ok: answer.status === 200 }
    }
    return { status: 200, ok: true, text: JSON.stringify({ serverSession: 'srv' }) }
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'sess-1', tools: [], isBusy: () => false, instanceId: 'me' } as unknown as ConstructorParameters<typeof InboxLink>[0])
  link.start()
  for (let n = 0; n < 5; n += 1) {
    host.clock += 1_000
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { asked, kept: await link.keepMessage('words') }
}

test('asked only when wanted, and kept only on a clear yes', async () => {
  const yes = { status: 200, text: JSON.stringify({ ok: true, kept: true }) }
  expect(await world(true, yes)).toEqual({ asked: ['words'], kept: true })
  expect(await world(false, yes)).toEqual({ asked: [], kept: false })
  for (const answer of [{ status: 200, text: JSON.stringify({ ok: true, kept: false }) }, { status: 200, text: '{"ok":true}' }, { status: 400, text: JSON.stringify({ kept: true }) }, { status: 200, text: 'not json' }])
    expect((await world(true, answer)).kept).toBe(false)
})

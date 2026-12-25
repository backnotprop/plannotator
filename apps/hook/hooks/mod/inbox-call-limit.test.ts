/**
 * A `plannotator_inbox` call may take as long as the Inbox needs for files that go to a linked computer (45 s). Claude
 * Code's own `$.http.fetch` ends after 30 s unless told otherwise, so an answer that was coming read as none, and the
 * agent sent its message a second time.
 */
import { expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_DEFAULT_TOOLS } from './inbox-default-tools'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })

async function send(takesMs: number) {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  let key: unknown
  host.fetch = async (url, init) => {
    if (!url.endsWith('/mcp')) return { status: 200, ok: true, text: JSON.stringify({ serverSession: 'srv', commands: [] }) }
    key = JSON.parse(init.body!).params.arguments.idempotency_key
    if (takesMs > (init.timeoutMs ?? 30_000)) throw new Error('The operation timed out.')
    return { status: 200, ok: true, text: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Sent.' }] } }) }
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'ses-1', tools: INBOX_DEFAULT_TOOLS.map((tool) => ({ ...tool })), isBusy: () => false, instanceId: 'me' })
  const said = await link.callTool({ action: 'send_message', body: 'With a large file.' }, '/work')
  link.dispose()
  return { said, key }
}

test('an answer that takes 45 s is heard; one that never comes names the key to send again with', async () => {
  expect((await send(45_000)).said).toMatchObject({ text: expect.stringContaining('Sent.') })
  const { said, key } = await send(Infinity)
  expect(key).toMatch(/^call-/)
  expect((said as { deny: string }).deny).toContain(`idempotency_key ${key}.`)
})

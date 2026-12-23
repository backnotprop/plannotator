/**
 * The Claude Code mod's poll says which Orca chat the session is (INBOX_ORCA_CHAT_POLL_FIELD) when Orca started it,
 * and nothing otherwise. The failures these guard: a chat id sent from outside Orca (VS Code's panel, a terminal that
 * inherited the variable), an id that is not one Orca makes, a host that cannot tell breaking the poll, and the mod's
 * copy of the rule drifting from the shared one (inbox-contract.test.ts holds the bytes). A memory host for the poll:
 * no Inbox, no Orca.
 */
import { describe, expect, test } from 'bun:test'
import { InboxLink, inboxRegistryPathOf } from './inbox'
import { INBOX_BRIDGE_POLL_PATH, INBOX_ORCA_CHAT_POLL_FIELD, inboxOrcaChatFromEnv } from './inbox-contract'
import { fakeHost } from './testing/fake-host'

const DATA = '/data'
const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4100, token: 't'.repeat(40), serverSession: 'srv', url: 'http://127.0.0.1:4100' })
const CHAT = '3540ecf3-47c3-4876-b825-81bf5d6b3595'

async function pollsOf(orcaChat?: () => Promise<string | null>) {
  const host = fakeHost()
  host.files.set(inboxRegistryPathOf(DATA), REGISTRY)
  const polls: Record<string, unknown>[] = []
  host.onFetch = (url, body) => {
    if (url.endsWith(INBOX_BRIDGE_POLL_PATH)) polls.push(body as Record<string, unknown>)
    return { status: 200, ok: true, text: JSON.stringify({ commands: [] }) }
  }
  const link = new InboxLink({ host, dataDir: DATA, sessionId: 'ses-1', tools: [], isBusy: () => false, instanceId: 'me', ...(orcaChat ? { orcaChat } : {}) })
  link.start()
  for (let i = 0; i < 4; i += 1) {
    host.clock += 1_000
    await host.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  link.dispose()
  expect(polls.length).toBeGreaterThan(0)
  return polls
}

describe('which Orca chat the session is, on the poll', () => {
  test("in an Orca chat: every poll carries Orca's id for the chat", async () => {
    const env = { CLAUDE_CODE_ENTRYPOINT: 'orca', ORCA_AGENT_SESSION_ID: CHAT }
    for (const poll of await pollsOf(async () => inboxOrcaChatFromEnv(env))) expect(poll[INBOX_ORCA_CHAT_POLL_FIELD]).toBe(CHAT)
  })

  test("another entrypoint with Orca's variable, an id Orca never makes, a host that cannot tell, or no option: no such field", async () => {
    for (const env of [
      { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', ORCA_AGENT_SESSION_ID: CHAT },
      { CLAUDE_CODE_ENTRYPOINT: 'cli', ORCA_AGENT_SESSION_ID: CHAT },
      { CLAUDE_CODE_ENTRYPOINT: 'orca' },
      { CLAUDE_CODE_ENTRYPOINT: 'orca', ORCA_AGENT_SESSION_ID: '' },
      { CLAUDE_CODE_ENTRYPOINT: 'orca', ORCA_AGENT_SESSION_ID: '../chat' },
      { CLAUDE_CODE_ENTRYPOINT: 'orca', ORCA_AGENT_SESSION_ID: 'a b' },
      { CLAUDE_CODE_ENTRYPOINT: 'orca', ORCA_AGENT_SESSION_ID: 'x'.repeat(201) },
    ]) {
      for (const poll of await pollsOf(async () => inboxOrcaChatFromEnv(env))) expect(INBOX_ORCA_CHAT_POLL_FIELD in poll).toBe(false)
    }
    for (const poll of await pollsOf(async () => Promise.reject(new Error('no env')))) expect(INBOX_ORCA_CHAT_POLL_FIELD in poll).toBe(false)
    for (const poll of await pollsOf()) expect(INBOX_ORCA_CHAT_POLL_FIELD in poll).toBe(false)
  })
})

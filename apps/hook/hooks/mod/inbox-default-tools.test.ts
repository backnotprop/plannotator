import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startInboxServer, type InboxServer } from '@plannotator/server/inbox'
import { INBOX_ARCHIVE_TOOL_DESCRIPTION, INBOX_TOOL_ACTIONS, inboxAgentTool, inboxToolsWithoutStyle, mcpAnswerOf, parseInboxToolList } from './inbox-contract'
import { INBOX_DEFAULT_TOOLS } from './inbox-default-tools'

/** Every action a default Inbox serves: not `card`, listed only while the person has the Board on (config.json `inboxBoard`, off by default), nor `routine` (`inboxScheduledThreads`, off by default); `steps` is served to every agent (the Checklist is on for everybody, 2026-12-04). */
const SERVED_ACTIONS = INBOX_TOOL_ACTIONS.filter((name) => name !== 'card' && name !== 'routine')

// The failure this guards: a Claude Code session that starts before the Inbox
// ever ran registers plannotator_inbox from the bundled list, and that list
// drifted from what the Inbox actually serves (a renamed field, a new action),
// so Claude calls the Inbox with arguments it refuses.
describe('the bundled Inbox tool list', () => {
  let dataDir: string
  let inbox: InboxServer

  beforeAll(async () => {
    dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-mod-default-tools-')))
    inbox = await startInboxServer({ dataDir, version: 'test', binaryPath: null, phones: false })
  })
  afterAll(() => {
    inbox?.stop()
    rmSync(dataDir, { recursive: true, force: true })
  })

  test("is exactly what a real Inbox's /mcp tools/list answers (run scripts/sync-mod-inbox-tools.ts when it is not)", async () => {
    const response = await fetch(`http://127.0.0.1:${inbox.port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    const served = parseInboxToolList(mcpAnswerOf(await response.text())?.result)
    expect(served.map((tool) => tool.name)).toEqual([...SERVED_ACTIONS])
    // The bundled list is the writing style's off words (only a running Inbox can say what it is; on by default).
    const bundled = inboxToolsWithoutStyle(served).map((tool) => (tool.name === 'resolve_message' ? { ...tool, description: INBOX_ARCHIVE_TOOL_DESCRIPTION } : tool))
    expect(JSON.parse(JSON.stringify(INBOX_DEFAULT_TOOLS))).toEqual(JSON.parse(JSON.stringify(bundled)))
    // The plugin can be newer than the Inbox: it says Done only beside one whose own words do.
    const line = (tools: Parameters<typeof inboxAgentTool>[0]) => inboxAgentTool(tools)!.description.split('\n').find((one) => one.startsWith('- resolve_message:'))
    expect(line(served)).toContain('Move a thread to Done')
    expect(line(INBOX_DEFAULT_TOOLS)).toContain('Archive a thread')
    expect(inboxAgentTool(served)!.description.length).toBeLessThan(2_048)
  })
})

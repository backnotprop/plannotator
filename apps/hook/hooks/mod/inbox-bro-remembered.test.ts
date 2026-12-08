import { describe, expect, test } from 'bun:test'
import type { Host } from './host'
import { discoverInboxTools, STORE_INBOX_TOOLS } from './inbox'
import { INBOX_BRO_LINE, INBOX_WRITING_STYLE_META_KEY, inboxAgentTool, inboxBodyWithStyle, parseInboxToolList, type InboxToolInfo } from './inbox-contract'

// The mod's copy of the writing style (it replaced Bro mode): a list remembered from an Inbox with any text, the
// default sentence or the person's own, must not outlive the person changing or clearing it, and only a running
// Inbox can say what it is. The agent tool carries any text the Inbox names, and an older Inbox's Bro line still.
const SERVED = 'The message, markdown. The rest of what the Inbox says.'
const CUSTOM = 'Lead with the answer. Keep it to five lines.'
const listWith = (body: string, style?: string): InboxToolInfo[] => [
  {
    name: 'send_message',
    description: 'Send.',
    inputSchema: { type: 'object', properties: { body: { type: 'string', description: body } } },
    ...(style === undefined ? {} : { _meta: { [INBOX_WRITING_STYLE_META_KEY]: style } }),
  },
]

/** No registry: the Inbox is stopped, and the store holds what it last answered. */
const stopped = (list: InboxToolInfo[]) =>
  ({
    exists: async () => false,
    storeGet: async (key: string) => (key === STORE_INBOX_TOOLS ? { tools: list } : null),
  }) as unknown as Host

describe('the tool list remembered for a stopped Inbox', () => {
  test('kept with the default sentence (from this Inbox, or an older one with Bro mode on): the off words, byte for byte', async () => {
    expect(await discoverInboxTools(stopped(listWith(inboxBodyWithStyle(SERVED, INBOX_BRO_LINE), INBOX_BRO_LINE)), '/nowhere')).toEqual(listWith(SERVED))
    expect(await discoverInboxTools(stopped(listWith(inboxBodyWithStyle(SERVED, INBOX_BRO_LINE))), '/nowhere')).toEqual(listWith(SERVED))
  })

  test("kept with the person's own text: the off words, byte for byte", async () => {
    expect(await discoverInboxTools(stopped(listWith(inboxBodyWithStyle(SERVED, CUSTOM), CUSTOM)), '/nowhere')).toEqual(listWith(SERVED))
  })

  test('kept with it off: unchanged', async () => {
    expect(await discoverInboxTools(stopped(listWith(SERVED)), '/nowhere')).toEqual(listWith(SERVED))
  })
})

describe("the mod's agent tool", () => {
  const bodyOf = (list: InboxToolInfo[]) => ((inboxAgentTool(parseInboxToolList({ tools: list }))!.inputSchema.properties as Record<string, { description: string }>).body!.description)

  test("the person's own text, named in `_meta`: once, right after the field's first words", () => {
    const body = bodyOf(listWith(inboxBodyWithStyle(SERVED, CUSTOM), CUSTOM))
    expect(body).toContain(`The message, markdown. ${CUSTOM} `)
    expect(body.split(CUSTOM).length - 1).toBe(1)
  })

  test("an older Inbox's Bro line, with no `_meta`: carried as before", () => {
    expect(bodyOf(listWith(inboxBodyWithStyle(SERVED, INBOX_BRO_LINE)))).toContain(`The message, markdown. ${INBOX_BRO_LINE} `)
  })

  test('off: no style', () => {
    expect(bodyOf(listWith(SERVED))).not.toContain('jargon')
  })
})

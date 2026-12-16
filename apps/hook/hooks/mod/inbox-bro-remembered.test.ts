import { describe, expect, test } from 'bun:test'
import type { Host } from './host'
import { discoverInboxTools, STORE_INBOX_TOOLS } from './inbox'
import { INBOX_BRO_LINE, INBOX_SCREEN_RULE, INBOX_WRITING_STYLE_META_KEY, inboxAgentTool, inboxBodyWithStyle, parseInboxToolList, type InboxToolInfo } from './inbox-contract'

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

/**
 * No registry: the Inbox is stopped, the store holds what it last answered (null: nothing, the bundled list goes), and
 * `/data/config.json` holds `config` (undefined: no file).
 */
const stopped = (list: InboxToolInfo[] | null, config?: Record<string, unknown>) =>
  ({
    exists: async () => false,
    storeGet: async (key: string) => (key === STORE_INBOX_TOOLS && list ? { tools: list } : null),
    readFile: async (path: string) => {
      if (path === '/data/config.json' && config) return JSON.stringify(config)
      throw new Error(`ENOENT: ${path}`)
    },
  }) as unknown as Host

const sendBodyOf = (list: InboxToolInfo[]) => (list.find((tool) => tool.name === 'send_message')!.inputSchema.properties as Record<string, { description: string }>).body!.description

describe('the tool list remembered for a stopped Inbox: what config.json says now, whatever it was kept with', () => {
  const KEPT: [string, InboxToolInfo[]][] = [
    ['the default sentence', listWith(inboxBodyWithStyle(SERVED, INBOX_BRO_LINE))],
    ["the person's own text", listWith(inboxBodyWithStyle(SERVED, CUSTOM), CUSTOM)],
    ['nothing', listWith(SERVED)],
  ]
  for (const [kept, list] of KEPT) {
    test(`kept with ${kept}, never set here: the default sentence, no \`_meta\``, async () => {
      expect(await discoverInboxTools(stopped(list), '/data')).toEqual(listWith(inboxBodyWithStyle(SERVED, INBOX_BRO_LINE)))
    })

    test(`kept with ${kept}, custom text set here: that text, named in \`_meta\``, async () => {
      expect(await discoverInboxTools(stopped(list, { inboxWritingStyle: 'Short lines.' }), '/data')).toEqual(listWith(inboxBodyWithStyle(SERVED, 'Short lines.'), 'Short lines.'))
    })

    test(`kept with ${kept}, cleared or Bro mode turned off here: the off words, byte for byte`, async () => {
      expect(await discoverInboxTools(stopped(list, { inboxWritingStyle: '' }), '/data')).toEqual(listWith(SERVED))
      expect(await discoverInboxTools(stopped(list, { inboxBro: false }), '/data')).toEqual(listWith(SERVED))
    })
  }
})

describe('the bundled list (nothing remembered)', () => {
  test('never set: the default sentence, once, right after the body\'s first words (the screen rule stands above them)', async () => {
    const body = sendBodyOf(await discoverInboxTools(stopped(null), '/data'))
    expect(body.startsWith(`${INBOX_SCREEN_RULE}\n\nThe message, markdown. ${INBOX_BRO_LINE} `)).toBe(true)
    expect(body.split(INBOX_BRO_LINE).length - 1).toBe(1)
  })

  test('custom text: that text; cleared: none', async () => {
    expect(sendBodyOf(await discoverInboxTools(stopped(null, { inboxWritingStyle: CUSTOM }), '/data'))).toContain(`The message, markdown. ${CUSTOM} `)
    const cleared = sendBodyOf(await discoverInboxTools(stopped(null, { inboxWritingStyle: '' }), '/data'))
    expect(cleared).not.toContain(INBOX_BRO_LINE)
    expect(cleared).not.toContain(CUSTOM)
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

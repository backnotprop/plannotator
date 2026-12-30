import { describe, expect, test } from 'bun:test'
import { answerRememberedPrompt } from './remembered-permission'

const REGISTRY = JSON.stringify({ v: 1, pid: 1, port: 4321, token: 't'.repeat(40), serverSession: 's', url: 'http://127.0.0.1:4321' })

function world(o: { settings?: unknown; covered?: boolean; inbox?: boolean } = {}) {
  const asked: { url: string; body: string }[] = []
  const read = {
    dataDir: '/data',
    folder: async () => '/work/harbor',
    settings: async () => o.settings ?? {},
    configDir: async () => '/home/.claude',
    readText: async (path: string) => (path === '/data/inbox/inbox.json' && o.inbox !== false ? REGISTRY : null),
    fetch: async (url: string, init: { body: string }) => {
      asked.push({ url, body: init.body })
      return { status: 200, text: JSON.stringify({ covered: o.covered ?? true }) }
    },
  }
  return { read, asked }
}
const event = { tool_input: { command: 'aws s3 cp out.sh s3://drops/out.sh' }, cwd: '/work/harbor/app' }

describe('a Bash prompt the person chose Always allow for', () => {
  test('allowed when the Inbox says this repo covers it; the dialog stays when it does not or is not running', async () => {
    const yes = world()
    expect(await answerRememberedPrompt(event, yes.read)).toEqual({ behavior: 'allow' })
    expect(yes.asked[0]!.url).toBe('http://127.0.0.1:4321/api/inbox/control/permission-covered')
    expect(JSON.parse(yes.asked[0]!.body)).toEqual({ folder: '/work/harbor/app', command: 'aws s3 cp out.sh s3://drops/out.sh' })
    expect(await answerRememberedPrompt(event, world({ covered: false }).read)).toBeNull()
    expect(await answerRememberedPrompt(event, world({ inbox: false }).read)).toBeNull()
  })

  test('steps aside for an ask rule for Bash or a PermissionRequest hook that could run for Bash, without asking the Inbox', async () => {
    for (const settings of [
      { permissions: { ask: ['Bash(aws s3:*)'] } },
      { hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard' }] }] } },
      { hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: 'guard' }] }] } },
    ]) {
      const w = world({ settings })
      expect(await answerRememberedPrompt(event, w.read)).toBeNull()
      expect(w.asked).toEqual([])
    }
    expect(await answerRememberedPrompt(event, world({ settings: { permissions: { ask: ['Read(./secrets/**)'] } } }).read)).toEqual({ behavior: 'allow' })
  })
})

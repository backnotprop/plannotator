import { expect, test } from 'bun:test'
import { InboxSlashCommands } from './inbox-commands'

// Catches: a session that ends (or reloads its plugins) before the announced command runs leaving "It starts." as the
// thread's last word; and a wake that has not gone in yet reported as delivered, which would lose the message.
test('the session ends during the note turn: the command never runs, and only the one whose turn started is said', () => {
  const told: unknown[] = []
  const ran: string[] = []
  const commands = new InboxSlashCommands(
    { listCommands: async () => [], runCommand: async (name: string) => void ran.push(name), toast: () => undefined, debug: () => undefined } as never,
    (id, slash) => told.push([id, slash]),
  )
  commands.hold('msg_in', { name: 'grill-me', args: '', body: '' })
  commands.hold('msg_waiting', { name: 'tdd', args: '', body: '' })
  commands.turnStarted('t1', 'Plannotator Inbox: the person replied (msg_in)')
  commands.stop()
  commands.turnEnded('t1', false)
  expect(told).toEqual([['msg_in', { name: 'grill-me', ran: false }]])
  expect(ran).toEqual([])
})

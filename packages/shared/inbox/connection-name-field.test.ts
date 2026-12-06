/**
 * `name` means one thing to rename_thread (the thread's new name) and another to routine (the few words the person
 * knows a routine by). The agent tool describes a shared field once, from its first action, so with Routines on an
 * agent read rename_thread's words for a routine's name. Shared, `name` carries each action's own words; alone, it
 * reads as any field, and every other shared field is unchanged.
 */
import { expect, test } from 'bun:test'
import { inboxAgentTool, type InboxToolInfo } from './connection'

const tool = (name: string, properties: Record<string, { description: string }>): InboxToolInfo => ({
  name,
  description: `${name}.`,
  inputSchema: { type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, { type: 'string', ...value }])) },
})

const RENAME = tool('rename_thread', { thread_id: { description: 'Thread or message id.' }, name: { description: 'New thread name (1-120 characters, one line).' } })
const ROUTINE = tool('routine', { thread_id: { description: 'The thread you are working in.' }, name: { description: 'A few words the person knows it by, e.g. "Morning triage".' } })

const fieldOf = (tools: InboxToolInfo[], field: string) =>
  ((inboxAgentTool(tools)!.inputSchema.properties as Record<string, { description: string }>)[field] ?? null)?.description

test("with both actions, name carries each action's own words; with one, that action's words as before", () => {
  expect(fieldOf([RENAME, ROUTINE], 'name')).toBe('rename_thread: New thread name (1-120 characters, one line). routine: A few words the person knows it by, e.g. "Morning triage".')
  expect(fieldOf([RENAME], 'name')).toBe('(rename_thread) New thread name (1-120 characters, one line).')
  expect(fieldOf([ROUTINE], 'name')).toBe('(routine) A few words the person knows it by, e.g. "Morning triage".')
})

test('any other shared field is still described once, from its first action', () => {
  expect(fieldOf([RENAME, ROUTINE], 'thread_id')).toBe('(rename_thread, routine) Thread or message id.')
})

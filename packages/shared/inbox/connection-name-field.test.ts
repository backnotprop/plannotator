/**
 * `name` means one thing to rename_thread (the thread's new name) and another to routine (the few words the person
 * knows a routine by); `subject` means rename_thread's new subject, and send_message's and submit_guide's subject for
 * a new thread. The agent tool describes a shared field once, from its first action, so an agent read one action's
 * words for another's. These fields carry each set of words after the actions that say it; where every action says
 * the same, they read as any field, and every other shared field is unchanged.
 */
import { expect, test } from 'bun:test'
import { inboxAgentTool, type InboxToolInfo } from './connection'

const tool = (name: string, properties: Record<string, { description: string }>): InboxToolInfo => ({
  name,
  description: `${name}.`,
  inputSchema: { type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, { type: 'string', ...value }])) },
})

const NEW_THREAD_SUBJECT = "A short one-line subject when this starts a thread. Plain text: no line breaks. Default: the first question's prompt, else the first line."
const SEND = tool('send_message', { subject: { description: NEW_THREAD_SUBJECT } })
const RENAME = tool('rename_thread', {
  thread_id: { description: 'Thread or message id.' },
  name: { description: 'New thread name (1-120 characters, one line).' },
  subject: { description: 'New one-line subject / scope summary for the thread.' },
})
const GUIDE = tool('submit_guide', { subject: { description: NEW_THREAD_SUBJECT } })
const ROUTINE = tool('routine', { thread_id: { description: 'The thread you are working in.' }, name: { description: 'A few words the person knows it by, e.g. "Morning triage".' } })

const fieldOf = (tools: InboxToolInfo[], field: string) =>
  ((inboxAgentTool(tools)!.inputSchema.properties as Record<string, { description: string }>)[field] ?? null)?.description

test("with both actions, name carries each action's own words; with one, that action's words as before", () => {
  expect(fieldOf([RENAME, ROUTINE], 'name')).toBe('(rename_thread) New thread name (1-120 characters, one line). (routine) A few words the person knows it by, e.g. "Morning triage".')
  expect(fieldOf([RENAME], 'name')).toBe('(rename_thread) New thread name (1-120 characters, one line).')
  expect(fieldOf([ROUTINE], 'name')).toBe('(routine) A few words the person knows it by, e.g. "Morning triage".')
})

test("subject: rename_thread's words beside the new-thread words send_message and submit_guide share; without rename_thread, as before", () => {
  expect(fieldOf([SEND, RENAME, GUIDE], 'subject')).toBe(`(send_message, submit_guide) ${NEW_THREAD_SUBJECT} (rename_thread) New one-line subject / scope summary for the thread.`)
  expect(fieldOf([SEND, GUIDE], 'subject')).toBe(`(send_message, submit_guide) ${NEW_THREAD_SUBJECT}`)
  expect(fieldOf([RENAME], 'subject')).toBe('(rename_thread) New one-line subject / scope summary for the thread.')
})

test('any other shared field is still described once, from its first action', () => {
  expect(fieldOf([RENAME, ROUTINE], 'thread_id')).toBe('(rename_thread, routine) Thread or message id.')
})

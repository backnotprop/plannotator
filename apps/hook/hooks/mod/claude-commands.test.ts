import { expect, test } from 'bun:test'
import { CommandHeld, runClaudeCommand, type ClaudeCommandEngine } from './claude-commands'

function engine(result: Awaited<ReturnType<ClaudeCommandEngine['command']['run']>>): ClaudeCommandEngine {
  return { command: { run: async () => result }, session: { compact: async () => undefined } }
}

test.each<{ name: string; result: Awaited<ReturnType<ClaudeCommandEngine['command']['run']>>; want: string }>([
  { name: 'text output, kept as printed', result: { text: 'Total cost: $0.12\nDuration: 4s' }, want: '```\nTotal cost: $0.12\nDuration: 4s\n```' },
  { name: 'a panel whose output is only the model notes', result: { context: ['## Context Usage', '| a | b |'] }, want: '## Context Usage\n\n| a | b |' },
  { name: 'nothing at all', result: {}, want: '/context printed nothing.' },
])('a run command posts what it printed: $name', async ({ result, want }) => {
  expect(await runClaudeCommand(engine(result), { name: 'context', args: '' })).toBe(want)
})

test.each<{ name: string; message: string; held: boolean }>([
  { name: 'a Stop', message: 'The session was stopped', held: true },
  { name: 'a running turn', message: 'Cannot run while a turn is in progress', held: true },
  { name: 'a host limit', message: 'Usage limit reached', held: true },
  { name: 'a word that only contains turn', message: 'Command did not return any output', held: false },
])('a rejection is held only when Claude Code refused before running: $name', async ({ message, held }) => {
  const $ = { command: { run: async () => { throw new Error(message) } }, session: { compact: async () => undefined } }
  const error = await runClaudeCommand($, { name: 'context', args: '' }).catch((e: unknown) => e)
  expect(error instanceof CommandHeld).toBe(held)
})

import { expect, test } from 'bun:test'
import { runClaudeCommand, type ClaudeCommandEngine } from './claude-commands'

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

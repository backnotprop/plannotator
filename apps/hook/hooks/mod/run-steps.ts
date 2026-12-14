/**
 * The rolling lines under "<agent> is working" (inbox-launch.md, "The rolling lines"), from a Claude Code session the
 * Inbox started: what goes under a tool's step once it ends. A command's last line of output that says something; the
 * lines an edit added and removed. The words of the step itself are the Inbox's (inbox-run-step-words.ts).
 */

import type { InboxBridgeStep } from './inbox-contract'

/** The last line of `output` that says something, or undefined. */
export function lastLine(output: unknown): string | undefined {
  if (typeof output !== 'string') return undefined
  const lines = output.split('\n').map((line) => line.trim()).filter(Boolean)
  return lines[lines.length - 1]
}

/** "+31 −12" from a structured patch (Edit's and Write's results: hunks of `lines`, each starting "+", "-" or " "). */
export function patchCounts(patch: unknown): string | undefined {
  if (!Array.isArray(patch)) return undefined
  let add = 0
  let del = 0
  for (const hunk of patch) {
    const lines = (hunk as { lines?: unknown } | null)?.lines
    if (!Array.isArray(lines)) continue
    for (const line of lines) {
      if (typeof line !== 'string') continue
      if (line.startsWith('+')) add += 1
      else if (line.startsWith('-')) del += 1
    }
  }
  return add || del ? `+${add} −${del}` : undefined
}

/** The detail under a tool's step once it ended, from its `tool.call` result: `{ detail }`, or nothing. */
export function toolEndDetail(tool: unknown, result: unknown): { detail?: string } {
  const answer = (result as { result?: unknown; isError?: unknown } | null)?.result as Record<string, unknown> | undefined
  if (!answer || typeof answer !== 'object') return {}
  if (tool === 'Bash') {
    const line = lastLine(answer.stdout) ?? lastLine(answer.stderr)
    return line ? { detail: line } : {}
  }
  const counts = patchCounts(answer.structuredPatch)
  return counts ? { detail: counts } : {}
}

/** Where a session's steps go: the Inbox link (InboxLink.step). */
export type StepSink = { step(event: InboxBridgeStep): void }

/** A tool call's end, as its `tool.call` result tells it. */
export function toolEnd(id: string, tool: unknown, result: unknown): InboxBridgeStep {
  return { kind: 'tool_end', id, failed: (result as { isError?: unknown } | null)?.isError === true, ...toolEndDetail(tool, result) }
}

type Chunk = { kind?: unknown; text?: unknown; id?: unknown; name?: unknown; index?: unknown; json?: unknown }

/**
 * A main-loop model request's stream, watched for the session's steps and passed on untouched: its thinking and its
 * words, each tool named as its call starts and described again once its input (streamed as pieces of JSON) is whole.
 * With no sink, the stream itself.
 */
export function stepTap(sink: StepSink | null) {
  return <S extends AsyncGenerator<unknown, unknown>>(stream: S): S => (sink ? (tapped(sink, stream) as S) : stream)
}

async function* tapped<T, R>(sink: StepSink, stream: AsyncGenerator<T, R>): AsyncGenerator<T, R> {
  const tools = new Map<unknown, { id: string; name: string; json: string }>()
  let step = await stream.next()
  while (!step.done) {
    const chunk = step.value as Chunk | null
    if (chunk?.kind === 'thinking' && typeof chunk.text === 'string') sink.step({ kind: 'words', as: 'thinking', text: chunk.text })
    else if (chunk?.kind === 'text' && typeof chunk.text === 'string') sink.step({ kind: 'words', as: 'writing', text: chunk.text })
    else if (chunk?.kind === 'tool' && typeof chunk.id === 'string' && typeof chunk.name === 'string') {
      tools.set(chunk.index, { id: chunk.id, name: chunk.name, json: '' })
      sink.step({ kind: 'tool', id: chunk.id, name: chunk.name })
    } else if (chunk?.kind === 'input' && typeof chunk.json === 'string') {
      const tool = tools.get(chunk.index)
      if (tool) tool.json += chunk.json
    }
    yield step.value
    step = await stream.next()
  }
  for (const tool of tools.values()) {
    let input: unknown
    try {
      input = tool.json ? JSON.parse(tool.json) : {}
    } catch {
      continue
    }
    sink.step({ kind: 'tool', id: tool.id, name: tool.name, input })
  }
  return step.value
}

/**
 * A `tool.call` hook's `next`, watched for the call's end (`tool_end`, once): its result's error and detail, a
 * failure when it threw, and plainly done when the hook answered without it (`settled`, in its `finally`). With no
 * sink or no call id, `next` itself and nothing sent.
 */
export function stepThrough<N extends (e: any) => Promise<unknown>>(sink: StepSink | null, e: { tool_use_id?: unknown; tool?: unknown } | null, next: N): { next: N; settled(): void } {
  const id = typeof e?.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : null
  if (!sink || !id) return { next, settled: () => {} }
  let ended = false
  const end = (event: InboxBridgeStep) => {
    if (ended) return
    ended = true
    sink.step(event)
  }
  const watched = (async (input: unknown) => {
    try {
      const result = await next(input)
      end(toolEnd(id, e?.tool, result))
      return result
    } catch (error) {
      end({ kind: 'tool_end', id, failed: true })
      throw error
    }
  }) as N
  return { next: watched, settled: () => end({ kind: 'tool_end', id }) }
}

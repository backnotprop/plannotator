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

/**
 * The detail under a tool's step once it ended, from its `tool.call` result: `{ detail }`, or nothing. An errored call
 * carries what the model read (`text`; `result` is then the error text or nothing, never the tool's record): its last
 * line. A refused one (`deny`) has none.
 */
export function toolEndDetail(tool: unknown, result: unknown): { detail?: string } {
  const answer = (result ?? {}) as { result?: unknown; text?: unknown; isError?: unknown }
  if (answer.isError === true) {
    const line = lastLine(answer.text) ?? lastLine(answer.result)
    return line ? { detail: line } : {}
  }
  const record = answer.result as Record<string, unknown> | undefined
  if (!record || typeof record !== 'object') return {}
  if (tool === 'Bash') {
    const line = lastLine(record.stdout) ?? lastLine(record.stderr)
    return line ? { detail: line } : {}
  }
  const counts = patchCounts(record.structuredPatch)
  return counts ? { detail: counts } : {}
}

/** Where a session's steps go: the Inbox link (InboxLink.step). */
export type StepSink = { step(event: InboxBridgeStep): void }

/** A tool call's end, as its `tool.call` result tells it. */
export function toolEnd(id: string, tool: unknown, result: unknown): InboxBridgeStep {
  const answer = (result ?? {}) as { isError?: unknown; deny?: unknown }
  return { kind: 'tool_end', id, failed: answer.isError === true || typeof answer.deny === 'string', ...toolEndDetail(tool, result) }
}

/** `tool.call`'s own fields, not the tool's arguments. */
const CALL_FIELDS = new Set(['tool', 'tool_use_id', 'agentId', 'consent', 'requestMeta'])
/** A string argument longer than this is cut: the words read a path, a command's first line, a pattern, a link. */
const INPUT_TEXT_MAX = 500

/** A call's arguments as the step's words read them: its string fields, each cut, never a whole file's content. */
export function stepInput(e: Record<string, unknown>): Record<string, string> {
  const input: Record<string, string> = {}
  for (const [key, value] of Object.entries(e)) {
    if (!CALL_FIELDS.has(key) && typeof value === 'string') input[key] = value.slice(0, INPUT_TEXT_MAX)
  }
  return input
}

type Chunk = { kind?: unknown; text?: unknown; id?: unknown; name?: unknown }

/**
 * A main-loop model request's stream, watched for the session's steps and passed on untouched: its thinking and its
 * words, and each tool named as its call starts (`tool.call` describes it once its arguments are whole, stepThrough).
 * Stopped early by a hook above, it stops the stream beneath too, as a plain `yield*` would. With no sink, the stream
 * itself.
 */
export function stepTap(sink: StepSink | null) {
  return <S extends AsyncGenerator<unknown, unknown>>(stream: S): S => (sink ? (tapped(sink, stream) as S) : stream)
}

async function* tapped<T, R>(sink: StepSink, stream: AsyncGenerator<T, R>): AsyncGenerator<T, R> {
  let step: IteratorResult<T, R> | null = null
  try {
    step = await stream.next()
    while (!step.done) {
      const chunk = step.value as Chunk | null
      if (chunk?.kind === 'thinking' && typeof chunk.text === 'string') sink.step({ kind: 'words', as: 'thinking', text: chunk.text })
      else if (chunk?.kind === 'text' && typeof chunk.text === 'string') sink.step({ kind: 'words', as: 'writing', text: chunk.text })
      else if (chunk?.kind === 'tool' && typeof chunk.id === 'string' && typeof chunk.name === 'string') sink.step({ kind: 'tool', id: chunk.id, name: chunk.name })
      yield step.value
      step = await stream.next()
    }
    return step.value
  } finally {
    if (!step?.done) await stream.return?.(undefined as R)
  }
}

/**
 * A `tool.call` hook's `next`, watched: the call described with its arguments as it starts (a tool can run, and end,
 * while its model request still streams), then its end (`tool_end`, once): its result's error and detail, a failure
 * when it threw or was refused, and plainly done when the hook answered without it (`settled`, in its `finally`).
 * With no sink or no call id, `next` itself and nothing sent.
 */
export function stepThrough<N extends (e: any) => Promise<unknown>>(sink: StepSink | null, e: { tool_use_id?: unknown; tool?: unknown } | null, next: N): { next: N; settled(): void } {
  const id = typeof e?.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : null
  if (!sink || !id) return { next, settled: () => {} }
  if (typeof e?.tool === 'string') sink.step({ kind: 'tool', id, name: e.tool, input: stepInput(e as Record<string, unknown>) })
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

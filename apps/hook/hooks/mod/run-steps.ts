import { InboxEditReader } from './edit-reader'
import type { InboxBridgeStep } from './inbox-contract'

export function lastLine(output: unknown): string | undefined {
  if (typeof output !== 'string') return undefined
  const lines = output.split('\n').map((line) => line.trim()).filter(Boolean)
  return lines[lines.length - 1]
}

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

// The Inbox cuts them again (INBOX_RUN_OUTPUT_MAX, INBOX_RUN_DIFF_MAX); here only so one event stays small.
const OUTPUT_MAX = 16_384
const DIFF_MAX = 32_768
const tail = (text: string) => text.slice(-OUTPUT_MAX)

/** A structured patch's hunks as unified text, or undefined. */
export function patchText(file: unknown, patch: unknown): string | undefined {
  if (!Array.isArray(patch) || !patch.length) return undefined
  const name = String(file).replace(/^\/+/, '')
  const out = [`--- a/${name}`, `+++ b/${name}`]
  for (const hunk of patch as { oldStart?: unknown; oldLines?: unknown; newStart?: unknown; newLines?: unknown; lines?: unknown }[]) {
    if (!Array.isArray(hunk?.lines)) continue
    out.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines.filter((line): line is string => typeof line === 'string'))
  }
  return out.length > 2 ? out.join('\n').slice(0, DIFF_MAX) : undefined
}

const joined = (...parts: unknown[]) => parts.filter((part): part is string => typeof part === 'string' && part.trim() !== '').join('\n')

// On error the engine puts what the model read in `text`; `result` is then never the tool's record.
export function toolEndDetail(tool: unknown, result: unknown): { detail?: string; output?: string; diff?: string } {
  const answer = (result ?? {}) as { result?: unknown; text?: unknown; isError?: unknown }
  if (answer.isError === true) {
    const line = lastLine(answer.text) ?? lastLine(answer.result)
    const output = joined(answer.text) || joined(answer.result)
    return { ...(line ? { detail: line } : {}), ...(output ? { output: tail(output) } : {}) }
  }
  const record = answer.result as Record<string, unknown> | undefined
  if (!record || typeof record !== 'object') return {}
  if (tool === 'Bash') {
    const line = lastLine(record.stdout) ?? lastLine(record.stderr)
    const output = joined(record.stdout, record.stderr)
    return { ...(line ? { detail: line } : {}), ...(output ? { output: tail(output) } : {}) }
  }
  const counts = patchCounts(record.structuredPatch)
  const diff = patchText(record.filePath, record.structuredPatch)
  return { ...(counts ? { detail: counts } : {}), ...(diff ? { diff } : {}) }
}

export type StepSink = { step(event: InboxBridgeStep): void }

export function toolEnd(id: string, tool: unknown, result: unknown): InboxBridgeStep {
  const answer = (result ?? {}) as { isError?: unknown; deny?: unknown }
  return { kind: 'tool_end', id, failed: answer.isError === true || typeof answer.deny === 'string', ...toolEndDetail(tool, result) }
}

const CALL_FIELDS = new Set(['tool', 'tool_use_id', 'agentId', 'consent', 'requestMeta'])
const INPUT_TEXT_MAX = 500

export function stepInput(e: Record<string, unknown>): Record<string, string> {
  const input: Record<string, string> = {}
  for (const [key, value] of Object.entries(e)) {
    if (!CALL_FIELDS.has(key) && typeof value === 'string') input[key] = value.slice(0, key === 'command' ? 65536 : INPUT_TEXT_MAX)
  }
  return input
}

type Chunk = { kind?: unknown; text?: unknown; id?: unknown; name?: unknown; index?: unknown; json?: unknown }

export function stepTap(sink: StepSink | null) {
  return <S extends AsyncGenerator<unknown, unknown>>(stream: S): S => (sink ? (tapped(sink, stream) as S) : stream)
}

async function* tapped<T, R>(sink: StepSink, stream: AsyncGenerator<T, R>): AsyncGenerator<T, R> {
  let step: IteratorResult<T, R> | null = null
  const edits = new InboxEditReader()
  try {
    step = await stream.next()
    while (!step.done) {
      const chunk = step.value as Chunk | null
      if (chunk?.kind === 'thinking' && typeof chunk.text === 'string') sink.step({ kind: 'words', as: 'thinking', text: chunk.text })
      else if (chunk?.kind === 'text' && typeof chunk.text === 'string') sink.step({ kind: 'words', as: 'writing', text: chunk.text })
      else if (chunk?.kind === 'tool' && typeof chunk.id === 'string' && typeof chunk.name === 'string') {
        sink.step({ kind: 'tool', id: chunk.id, name: chunk.name })
        edits.start(String(chunk.index), chunk.id, chunk.name)
      } else if (chunk?.kind === 'input' && typeof chunk.json === 'string') {
        const edit = edits.input(String(chunk.index), chunk.json)
        if (edit) sink.step(edit)
      }
      yield step.value
      step = await stream.next()
    }
    return step.value
  } finally {
    // As a plain `yield*` would: a hook above that stops early stops the engine's stream too.
    if (!step?.done) await stream.return?.(undefined as R)
  }
}

export function stepThrough<N extends (e: any) => Promise<unknown>>(sink: StepSink | null, e: { tool_use_id?: unknown; tool?: unknown } | null, next: N): { next: N; settled(): void } {
  const id = typeof e?.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : null
  if (!sink || !id) return { next, settled: () => {} }
  // Described here, not at the stream's end: a tool can run and end while its request still streams.
  if (typeof e?.tool === 'string') sink.step({ kind: 'tool', id, name: e.tool, input: stepInput(e as Record<string, unknown>) })
  // TodoWrite's list is the turn's checklist once the call went through: a refused or failed one changes nothing.
  const todos = (e as { todos?: unknown }).todos
  const plan: InboxBridgeStep | null = e?.tool === 'TodoWrite' && Array.isArray(todos) ? { kind: 'plan', entries: todos.slice(0, 50) } : null
  let ended = false
  const end = (event: InboxBridgeStep) => {
    if (ended) return
    ended = true
    sink.step(event)
  }
  const watched = (async (input: unknown) => {
    try {
      const result = await next(input)
      const done = toolEnd(id, e?.tool, result)
      if (plan && !ended && done.kind === 'tool_end' && !done.failed) sink.step(plan)
      end(done)
      return result
    } catch (error) {
      end({ kind: 'tool_end', id, failed: true })
      throw error
    }
  }) as N
  return { next: watched, settled: () => end({ kind: 'tool_end', id }) }
}

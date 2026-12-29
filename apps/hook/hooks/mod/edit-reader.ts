/** What a tool call that is still being typed says it edits. The same reader as packages/shared/inbox/edit-reader.ts (its test runs both): a mod ships its own files. */
import type { InboxBridgeStep } from './inbox-contract'

type InboxEditStep = Extract<InboxBridgeStep, { kind: 'edit' }>

const EDITS = /^(?:multi|notebook)?_?(?:edit|write)$/i
const STRING = String.raw`"((?:[^"\\]|\\.)*)"`
const PATH = new RegExp(String.raw`"(?:file_path|filePath|path)"\s*:\s*${STRING}`)
const OLD = new RegExp(String.raw`"(?:old_string|oldString|oldText)"\s*:\s*${STRING}`)
const OLD_MAX = 4_000
/** Input past this with no file named yet is not followed. */
const JSON_MAX = 65_536
/** The Inbox forgets an edit it has not heard of for 20 s: one still being typed is said again. */
const AGAIN_MS = 8_000

function field(json: string, shape: RegExp): string | null {
  const found = shape.exec(json)
  if (!found) return null
  try {
    return JSON.parse(`"${found[1]}"`) as string
  } catch {
    return null
  }
}

interface Call {
  id: string
  writes: boolean
  /** Null: nothing more to read in it. */
  json: string | null
  said: InboxEditStep | null
  at: number
}

/** Reads the calls of one session. `key`: how its host names a call while its input streams. */
export class InboxEditReader {
  private readonly calls = new Map<string, Call>()

  constructor(private readonly now: () => number = Date.now) {}

  start(key: string, id: string, name: string): void {
    if (EDITS.test(name)) this.calls.set(key, { id, writes: /write/i.test(name), json: '', said: null, at: 0 })
  }

  /** More of a call's input: the edit when there is more to say of it. */
  input(key: string, delta: string): InboxEditStep | null {
    const call = this.calls.get(key)
    if (!call) return null
    const before = call.said
    if (call.json !== null) {
      call.json += delta
      // Only a closing quote can finish a field.
      if (!delta.includes('"') && call.json.length <= JSON_MAX) return this.again(call)
      const path = call.said?.path ?? field(call.json, PATH)
      const old = path && !call.writes ? field(call.json, OLD) : null
      if (path && (!call.said || old)) call.said = { kind: 'edit', id: call.id, path, ...(old ? { old: old.slice(0, OLD_MAX) } : {}) }
      if (old || (path && call.writes) || call.json.length > JSON_MAX) call.json = null
    }
    return call.said !== before ? this.say(call) : this.again(call)
  }

  private again(call: Call): InboxEditStep | null {
    return call.said && this.now() - call.at >= AGAIN_MS ? this.say(call) : null
  }

  private say(call: Call): InboxEditStep | null {
    call.at = this.now()
    return call.said
  }

  clear(): void {
    this.calls.clear()
  }
}

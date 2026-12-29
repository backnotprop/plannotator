/** What a tool call that is still being typed says it edits: its file, then the words it takes out. */

/** An agent's edit before its save, as its session tells the Inbox. An older Inbox skips it. */
export interface InboxEditStep {
  kind: "edit";
  id: string;
  path: string;
  old?: string;
}

const EDITS = /^(?:multi|notebook)?_?(?:edit|write)$/i;
const STRING = String.raw`"((?:[^"\\]|\\.)*)"`;
const PATH = new RegExp(String.raw`"(?:file_path|filePath|path)"\s*:\s*${STRING}`);
const OLD = new RegExp(String.raw`"(?:old_string|oldString|oldText)"\s*:\s*${STRING}`);
const OLD_MAX = 4_000;
/** Input past this with no file named yet is not followed. */
const JSON_MAX = 65_536;
/** The Inbox forgets an edit it has not heard of for 20 s: one still being typed is said again. */
const AGAIN_MS = 8_000;

function field(json: string, shape: RegExp): string | null {
  const found = shape.exec(json);
  if (!found) return null;
  try {
    return JSON.parse(`"${found[1]}"`) as string;
  } catch {
    return null;
  }
}

interface Call {
  id: string;
  writes: boolean;
  /** Null: nothing more to read in it. */
  json: string | null;
  said: InboxEditStep | null;
  at: number;
}

/** Reads the calls of one session. `key`: how its host names a call while its input streams. */
export class InboxEditReader {
  private readonly calls = new Map<string, Call>();

  constructor(private readonly now: () => number = Date.now) {}

  start(key: string, id: string, name: string): void {
    if (EDITS.test(name)) this.calls.set(key, { id, writes: /write/i.test(name), json: "", said: null, at: 0 });
  }

  /** More of a call's input: the edit when there is more to say of it. */
  input(key: string, delta: string): InboxEditStep | null {
    const call = this.calls.get(key);
    if (!call) return null;
    const before = call.said;
    if (call.json !== null) {
      call.json += delta;
      // Only a closing quote can finish a field.
      if (!delta.includes('"') && call.json.length <= JSON_MAX) return this.again(call);
      const path = call.said?.path ?? field(call.json, PATH);
      const old = path && !call.writes ? field(call.json, OLD) : null;
      if (path && (!call.said || old)) call.said = { kind: "edit", id: call.id, path, ...(old ? { old: old.slice(0, OLD_MAX) } : {}) };
      if (old || (path && call.writes) || call.json.length > JSON_MAX) call.json = null;
    }
    return call.said !== before ? this.say(call) : this.again(call);
  }

  private again(call: Call): InboxEditStep | null {
    return call.said && this.now() - call.at >= AGAIN_MS ? this.say(call) : null;
  }

  private say(call: Call): InboxEditStep | null {
    call.at = this.now();
    return call.said;
  }

  clear(): void {
    this.calls.clear();
  }
}

/** An edit in a call whose input is whole: it names a file and brings text for it. */
export function inboxEditOf(id: string, input: unknown): InboxEditStep | null {
  if (!input || typeof input !== "object") return null;
  const given = input as Record<string, unknown>;
  const path = given.file_path ?? given.filePath ?? given.path;
  const first = Array.isArray(given.edits) ? (given.edits[0] as Record<string, unknown> | undefined) : undefined;
  const old = given.old_string ?? given.oldString ?? given.oldText ?? first?.oldText ?? first?.old_string;
  const text = given.new_string ?? given.newString ?? given.newText ?? given.content ?? first?.newText ?? first?.new_string;
  if (typeof path !== "string" || !path || (typeof old !== "string" && typeof text !== "string")) return null;
  return { kind: "edit", id, path, ...(typeof old === "string" && old ? { old: old.slice(0, OLD_MAX) } : {}) };
}

const record = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Pi streams a call's input by its place in the message; the call itself is in the message so far. */
export function readPiEdit(reader: InboxEditReader, raw: unknown): InboxEditStep | null {
  const part = record(raw);
  if (part.type !== "toolcall_start" && part.type !== "toolcall_delta") return null;
  const key = String(part.contentIndex);
  if (part.type === "toolcall_delta") return reader.input(key, typeof part.delta === "string" ? part.delta : "");
  const content = record(part.partial).content;
  const call = record(Array.isArray(content) ? content[Number(part.contentIndex)] : null);
  if (typeof call.id === "string" && typeof call.name === "string") reader.start(key, call.id, call.name);
  return null;
}

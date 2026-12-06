/**
 * An agent's folder as Claude Code's `$.fs.stat` sees it. The check runs in the engine, not in a shell, because
 * Claude Code's guard refuses a mod's `$.process.run` whose argv repeats a text from a model call that has not run
 * yet (early-run.ts). A `project_path` is such a text.
 */

import { isAbsolutePath } from './paths'

/** `$.fs.stat` with `resolve`, as the engine answers it. */
export type StatResolved = (path: string, options: { resolve: true }) => Promise<unknown>

/** The codes that say nothing, or no folder, is at a path: `failed: <code>` at the end of the engine's error, or `code`. */
const NOT_FOUND_CODES = new Set(['ENOENT', 'ENOTDIR'])

/** At most this many characters of the engine's error reach the agent. */
export const STAT_FAILURE_MAX = 200

/**
 * Whether the engine's error says nothing is there. Only its own code counts: an `error.code`, or the code after the
 * last ` failed: ` of its message (the path, which the agent wrote, comes before it). Anything else (a refusal, a
 * timeout, a message in another form) is not a missing folder.
 */
export function isNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ('code' in error && typeof error.code === 'string' && NOT_FOUND_CODES.has(error.code)) return true
  if (!(error instanceof Error)) return false
  const at = error.message.lastIndexOf(' failed: ')
  if (at === -1) return false
  const code = /^[A-Z]+\b/.exec(error.message.slice(at + ' failed: '.length))
  return code !== null && NOT_FOUND_CODES.has(code[0])
}

/**
 * The engine's error as one bounded line for the agent: its message only (an Error's, or a string), the first line
 * (a line or paragraph separator ends one too), control characters made spaces, at most STAT_FAILURE_MAX characters, without a
 * closing period (the sentence adds one).
 */
export function statFailureText(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  let line = (message.split(/\r\n|[\n\r\p{Zl}\p{Zp}]/u)[0] ?? '').replace(/\p{Cc}/gu, ' ').trim()
  if (line.length > STAT_FAILURE_MAX) line = `${line.slice(0, STAT_FAILURE_MAX - 1)}…`
  line = line.replace(/[.\s]+$/, '')
  return line === '' ? 'Claude Code gave no reason' : line
}

/**
 * The physical path of the folder at `path`, or null when nothing or no folder is there. Rejects when the engine
 * would not look: its refusal, or a stat that is neither a folder nor a file and has no `realPath`, which is what it
 * answers for a resolve it refused (`{ kind: 'other', isLink: true }`).
 *
 * Version skew: an engine that does not know `resolve` answers a plain stat (no `realPath`). A folder there (or one
 * whose `realPath` is not absolute) is used as named: the Inbox makes every `project_path` a realpath itself
 * (`inboxProjectFolder`), so it files into the same project, and a call that worked on that engine is never refused.
 */
export async function folderRealPath(stat: StatResolved, path: string): Promise<string | null> {
  let found: unknown
  try {
    found = await stat(path, { resolve: true })
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
  if (typeof found === 'object' && found !== null && 'kind' in found) {
    if ('realPath' in found && typeof found.realPath === 'string') {
      if (found.kind !== 'dir') return null
      return isAbsolutePath(found.realPath) ? found.realPath : path
    }
    if (found.kind === 'dir') return path
    if (found.kind === 'file') return null
  }
  throw new Error(`Claude Code did not resolve ${path}`)
}

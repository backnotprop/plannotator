/**
 * An agent's folder as Claude Code's `$.fs.stat` sees it. The check runs in the engine, not in a shell, because
 * Claude Code's guard refuses a mod's `$.process.run` whose argv repeats a text from a model call that has not run
 * yet (early-run.ts). A `project_path` is such a text.
 */

import { isAbsolutePath } from './paths'

/** `$.fs.stat` as the engine answers it: with `resolve`, or plain (no options) for the retry. */
export type StatResolved = (path: string, options?: { resolve: true }) => Promise<unknown>

/** The codes that say nothing, or no folder, is at a path. */
const NOT_FOUND_CODES = new Set(['ENOENT', 'ENOTDIR'])

/** The same in an error's message, in the forms a Node or Bun fs error, or the engine's `failed: <code>`, takes. */
const NOT_FOUND_TEXT = /\bENOENT\b|\bENOTDIR\b|no such file or directory|not a directory/i

/** At most this many characters of the engine's error reach the agent. */
export const STAT_FAILURE_MAX = 200

/**
 * Whether the engine's error says nothing, or no folder, is there: ENOENT or ENOTDIR as the `code` of the error or of
 * its `cause`, or in its message (or its cause's) in any case, or the words "no such file or directory" or "not a
 * directory". The engine's error format is not documented, so every shape a Node or Bun fs error takes counts.
 * Anything else (a refusal, a timeout) is not a missing folder.
 */
export function isNotFound(error: unknown, depth = 0): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ('code' in error && typeof error.code === 'string' && NOT_FOUND_CODES.has(error.code.toUpperCase())) return true
  if (error instanceof Error && NOT_FOUND_TEXT.test(error.message)) return true
  return depth < 3 && 'cause' in error && isNotFound(error.cause, depth + 1)
}

/** A stat answer's `kind`, `isLink` and `realPath`, or null when it is no stat. */
function statOf(value: unknown): { kind: unknown; isLink: boolean; realPath: string | null } | null {
  if (typeof value !== 'object' || value === null || !('kind' in value)) return null
  return {
    kind: value.kind,
    isLink: 'isLink' in value && value.isLink === true,
    realPath: 'realPath' in value && typeof value.realPath === 'string' ? value.realPath : null,
  }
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
 * The physical path of the folder at `path`, or `path` as written, or null when nothing or no folder is there.
 *
 * A folder `path` as written is enough: the Inbox makes every `project_path` a realpath itself (`inboxProjectFolder`)
 * and refuses one that is no folder, so it files into the same project. So the physical path is used when the engine
 * gives one, and `path` when:
 * - the engine does not know `resolve` (version skew): a plain stat of a folder (or a `realPath` that is not absolute);
 * - the resolved stat is not usable and nothing said missing: a resolve the engine refused (a link,
 *   `{ kind: 'other', isLink: true }`), its refusal, or no answer. Then a plain stat decides: a folder, or a link the
 *   engine will not follow, is `path` (as main's `cd -P` entered a linked folder), a file is null.
 * Rejects only when the plain stat fails too (not as missing) or says nothing usable.
 */
export async function folderRealPath(stat: StatResolved, path: string): Promise<string | null> {
  let unusable: unknown = null
  try {
    const found = statOf(await stat(path, { resolve: true }))
    if (found !== null && found.realPath !== null) {
      if (found.kind !== 'dir') return null
      return isAbsolutePath(found.realPath) ? found.realPath : path
    }
    if (found?.kind === 'dir') return path
    if (found?.kind === 'file') return null
  } catch (error) {
    if (isNotFound(error)) return null
    unusable = error
  }
  let plain: ReturnType<typeof statOf>
  try {
    plain = statOf(await stat(path))
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
  if (plain?.kind === 'file') return null
  if (plain?.kind === 'dir' || plain?.isLink === true) return path
  throw unusable ?? new Error(`Claude Code did not resolve ${path}`)
}

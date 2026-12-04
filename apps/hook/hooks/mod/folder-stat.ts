/**
 * An agent's folder as Claude Code's `$.fs.stat` sees it. The check runs in the engine, not in a shell, because
 * Claude Code's guard refuses a mod's `$.process.run` whose argv repeats a text from a model call that has not run
 * yet (early-run.ts). A `project_path` is such a text.
 */

/** `$.fs.stat` with `resolve`, as the engine answers it. */
export type StatResolved = (path: string, options: { resolve: true }) => Promise<unknown>

const MISSING = / failed: (ENOENT|ENOTDIR)$/

function realPathOf(value: unknown): { kind: unknown; realPath: string } | null {
  if (typeof value !== 'object' || value === null || !('realPath' in value) || typeof value.realPath !== 'string') return null
  return { kind: 'kind' in value ? value.kind : undefined, realPath: value.realPath }
}

/**
 * The physical path of the folder at `path`, or null when nothing or no folder is there. Rejects when the engine
 * would not look: its refusal, or a stat with no `realPath`, which is what it answers for a resolve it refused.
 */
export async function folderRealPath(stat: StatResolved, path: string): Promise<string | null> {
  let found: unknown
  try {
    found = await stat(path, { resolve: true })
  } catch (error) {
    if (error instanceof Error && MISSING.test(error.message)) return null
    throw error
  }
  const resolved = realPathOf(found)
  if (resolved === null) throw new Error(`Claude Code did not resolve ${path}`)
  return resolved.kind === 'dir' ? resolved.realPath : null
}

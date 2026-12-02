/**
 * The agent's `project_path` in the Claude Code mod (`inboxProjectPath`): the
 * working folder is taken without running the check, and anything the check
 * does not confirm as a folder is refused.
 */
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessResult } from './host'
import { inboxProjectPath } from './inbox'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A host whose `run` answers with `answer` and records what it was asked to run. */
function host(answer: (argv: readonly string[]) => Promise<ProcessResult>) {
  const runs: (readonly string[])[] = []
  return {
    runs,
    run: (argv: readonly string[]) => {
      runs.push(argv)
      return answer(argv)
    },
  }
}

const spawnScript = async (argv: readonly string[]): Promise<ProcessResult> => {
  const proc = Bun.spawnSync([...argv])
  return { exitCode: proc.exitCode ?? -1, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() }
}

test.each(['/work/refund-worker', '/work/refund-worker/', '.', './'])('project_path %p names the working folder and runs no check', async (given) => {
  const checks = host(() => Promise.reject(new Error('the check must not run')))
  expect(await inboxProjectPath(checks, '/work/refund-worker', given)).toBe('/work/refund-worker')
  expect(checks.runs).toEqual([])
})

test.skipIf(process.platform === 'win32')('the real check: an existing folder comes back as its physical path, a missing one is refused', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-project-path-')))
  roots.push(root)
  mkdirSync(join(root, 'refund-worker'))
  mkdirSync(join(root, 'notes'))
  const real = host(spawnScript)
  expect(await inboxProjectPath(real, join(root, 'notes'), '../refund-worker')).toBe(join(root, 'refund-worker'))
  expect(await inboxProjectPath(real, join(root, 'notes'), '../missing')).toBeNull()
  expect(real.runs).toHaveLength(2)
})

test('a check that could not start refuses the path', async () => {
  expect(await inboxProjectPath(host(() => Promise.reject(new Error('spawn failed'))), '/work/notes', '../refund-worker')).toBeNull()
})

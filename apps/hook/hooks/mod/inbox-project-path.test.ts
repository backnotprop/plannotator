/**
 * The agent's `project_path` in the Claude Code mod (`inboxProjectPath`): the
 * working folder is taken without running the check, only the check's own
 * finding that the folder is missing (exit 3) refuses the call, and a check that could not run
 * or did not finish lets the path through for the Inbox to judge.
 */
import { afterEach, describe, expect, test } from 'bun:test'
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

describe("an agent's project_path", () => {
  test('the working folder, with or without a trailing slash, and "." are taken as they are, with no check run', async () => {
    const cwd = '/work/refund-worker'
    const checks = host(() => Promise.reject(new Error('the check must not run')))
    for (const given of [cwd, `${cwd}/`, '.', './']) expect(await inboxProjectPath(checks, cwd, given), given).toBe(cwd)
    expect(checks.runs).toEqual([])
  })

  test('a folder that does not exist (the check exits 3) is refused', async () => {
    expect(await inboxProjectPath(host(async () => ({ exitCode: 3, stdout: '', stderr: '' })), '/work/refund-worker', '../missing')).toBeNull()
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

  test('a check that could not start forwards the path: absolute as given, relative under the working folder', async () => {
    const failed = host(() => Promise.reject(new Error('spawn failed')))
    expect(await inboxProjectPath(failed, '/work/notes', '/work/refund-worker')).toBe('/work/refund-worker')
    expect(await inboxProjectPath(failed, '/work/notes/', '../refund-worker')).toBe('/work/notes/../refund-worker')
    expect(failed.runs).toHaveLength(2)
  })

  test('a check that timed out or failed some other way forwards the path too', async () => {
    for (const result of [
      { exitCode: null, stdout: '', stderr: '' },
      { exitCode: 137, stdout: '', stderr: '' },
      { exitCode: 1, stdout: '', stderr: 'sh: not found' },
    ] as unknown as ProcessResult[]) {
      expect(await inboxProjectPath(host(async () => result), '/work/notes', '../refund-worker'), JSON.stringify(result)).toBe('/work/notes/../refund-worker')
    }
  })
})

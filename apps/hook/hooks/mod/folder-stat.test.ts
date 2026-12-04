import { expect, test } from 'bun:test'
import { folderRealPath } from './folder-stat'

const DENIED = 'plannotator: $.fs.stat: not allowed failed: DENIED'

// Answers recorded from Claude Code 2.1.336's `$.fs.stat(path, { resolve: true })`, and the stand-in it returns
// for a resolve it refused (`{ kind: 'other', isLink: true }`, no `realPath`).
test.each<{ name: string; answer: () => Promise<unknown>; want: string | null }>([
  { name: 'a folder', answer: async () => ({ kind: 'dir', size: 64, mtimeMs: 1, isLink: false, realPath: '/work/api', version: 1 }), want: '/work/api' },
  { name: 'a link to a folder', answer: async () => ({ kind: 'dir', size: 64, mtimeMs: 1, isLink: true, realPath: '/work/api', version: 1 }), want: '/work/api' },
  { name: 'a file', answer: async () => ({ kind: 'file', size: 0, mtimeMs: 1, isLink: false, realPath: '/work/api/replay.sh', version: 1 }), want: null },
  { name: 'nothing there', answer: () => Promise.reject(new Error('plannotator: $.fs.stat(/work/missing) failed: ENOENT')), want: null },
  { name: 'below a file', answer: () => Promise.reject(new Error('plannotator: $.fs.stat(/work/replay.sh/x) failed: ENOTDIR')), want: null },
])('$name', async ({ answer, want }) => {
  expect(await folderRealPath(answer, '/work/x')).toBe(want)
})

test.each<{ name: string; answer: () => Promise<unknown> }>([
  { name: 'the engine refused', answer: () => Promise.reject(new Error(DENIED)) },
  { name: 'the engine answered the refused-resolve stand-in', answer: async () => ({ kind: 'other', size: 0, mtimeMs: 0, isLink: true }) },
  { name: 'the engine answered nothing', answer: async () => undefined },
])('$name: rejects instead of calling the folder missing', async ({ answer }) => {
  expect(folderRealPath(answer, '/work/api')).rejects.toThrow()
})

import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  inboxClaimArgv,
  inboxReleaseArgv,
  inboxTakeOverArgv,
  TRANSCRIPT_CONTINUED_IN_SCRIPT,
  TRANSCRIPT_FORKED_FROM_SCRIPT,
  TRANSCRIPT_HANDED_WATCH_SCRIPT,
  TRANSCRIPT_TITLE_SCRIPT,
  transcriptFolderHandoversOf,
  transcriptFolderPassOf,
  transcriptForkedFromOf,
  transcriptScanInputOf,
  transcriptTitleOf,
} from './inbox'
import type { TranscriptScanFile } from './inbox'
import {
  aliveArgv,
  CLAIM_EXIT,
  claimArgv,
  cliArgvFor,
  cleanupArgv,
  DEBUG_LOG_MAX_BYTES,
  debugAppendArgv,
  launchArgv,
  LAUNCH_FILES,
  privateDirArgv,
  pruneArgvs,
  pruneArgv,
  removeFileArgv,
  SETTLED_BY,
  SETTLED_DIR,
  STOP_EXIT,
  stopArgv,
  waitArgv,
} from './launch'
import { gitBashShell } from './git-bash'
import { encodePowerShell, powerShellScript, powerShellShell } from './powershell'
import { POSIX_SHELL, resolveShell, shellArgv, useShell, type ShellHost } from './shell'

describe('the PowerShell shell, on any host', () => {
  test("a typed Windows path with an apostrophe reaches the CLI whole, through PowerShell and through Git Bash", () => {
    const path = "C:\\Users\\Administrator\\O'Brien [x]\\{a,b}\\plan.md"
    const dir = 'C:\\Users\\Administrator\\.plannotator\\claude-code-mod\\s\\1'
    for (const shell of [powerShellShell('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), gitBashShell('C:\\Program Files\\Git\\bin\\bash.exe')]) {
      useShell(shell)
      try {
        // Bare, the apostrophe opens nothing; quoted, the space and brackets stay too.
        expect(cliArgvFor('annotate', "C:\\Users\\Administrator\\O'Brien\\plan.md --gate")).toEqual(['plannotator', 'annotate', "C:\\Users\\Administrator\\O'Brien\\plan.md", '--gate'])
        const cli = cliArgvFor('annotate', `"${path}" --gate`)
        expect(cli).toEqual(['plannotator', 'annotate', path, '--gate'])
        const argv = launchArgv(dir, cli)
        if (shell.name === 'sh') expect(argv.slice(-4)).toEqual(cli)
        else {
          // PowerShell reads each argument back from its own base64, so no quote in it is ever PowerShell syntax.
          const script = Buffer.from(argv.at(-1)!, 'base64').toString('utf16le')
          const encoded = [...script.matchAll(/\(Read-Argument '([^']*)'\)/g)].map((m) => Buffer.from(m[1]!, 'base64').toString('utf16le'))
          expect(encoded).toEqual([dir, ...cli])
        }
      } finally {
        useShell(POSIX_SHELL)
      }
    }
  })

  test('-EncodedCommand is UTF-16LE base64, non-ASCII and surrogate pairs included', () => {
    for (const text of ['', 'a', 'ab', 'abc', "Write-Output 'é ✓ 😀'", 'C:\\Users\\Zoë\\repo']) {
      expect(encodePowerShell(text)).toBe(Buffer.from(text, 'utf16le').toString('base64'))
    }
  })

  test("it uses launch.ts's names: the claim folder, the overflow file and the debug log's cap", () => {
    // powershell.ts imports nothing from launch.ts, so a rename there must reach here.
    expect(SETTLED_BY).toBe(`${SETTLED_DIR}/by`)
    expect(powerShellScript('claim', [])).toContain(`'${SETTLED_DIR}'`)
    expect(powerShellScript('cleanup', [])).toContain(`'${LAUNCH_FILES.overflow}'`)
    expect(powerShellScript('debug-append', [])).toContain(`-gt ${DEBUG_LOG_MAX_BYTES}`)
  })

  test('prune splits into calls that each fit a Windows command line, every folder in its group', () => {
    const dirs = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `C:\\Users\\someone-with-a-long-name\\.plannotator\\claude-code-mod\\${tag}-session-${i}\\1794089445458-1-e1bfda`)
    const groups = { cleaned: dirs(50, 'c'), dead: dirs(50, 'd'), expired: dirs(50, 'e') }
    useShell(powerShellShell('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'))
    try {
      const calls = pruneArgvs(groups)
      expect(calls.length).toBeGreaterThan(1)
      for (const argv of calls) expect(argv.join(' ').length).toBeLessThan(32_767)
    } finally {
      useShell(POSIX_SHELL)
    }
    // Under /bin/sh the words are readable: with a small budget, the batches hold every folder once, under its own flag.
    const seen = { cleaned: [] as string[], dead: [] as string[], expired: [] as string[] }
    const calls = pruneArgvs(groups, 4_000)
    expect(calls.length).toBeGreaterThan(1)
    for (const argv of calls) {
      let mode: keyof typeof seen = 'cleaned'
      for (const word of argv.slice(4)) {
        if (word.startsWith('--')) mode = word.slice(2) as keyof typeof seen
        else seen[mode].push(word)
      }
    }
    expect(seen).toEqual(groups)
    expect(pruneArgvs({ cleaned: ['/a'], dead: [], expired: [] })).toHaveLength(1)
  })

  test('Windows takes powershell.exe, never a file that happens to sit at /bin/sh; elsewhere /bin/sh stays', async () => {
    const host = (env: Record<string, string>, files: string[]): ShellHost => ({ exists: async (p) => files.includes(p), env: async (n) => env[n] })
    // Windows on another drive, so nothing passes by matching C:\Windows.
    const ps = 'E:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    const shell = await resolveShell(host({ OS: 'Windows_NT', SYSTEMROOT: 'E:\\Win' }, ['/bin/sh', ps]))
    expect(shell?.argv('alive', '', 'plannotator-alive', ['1'])[0]).toBe(ps)
    // No SYSTEMROOT: WINDIR names the same folder.
    expect((await resolveShell(host({ OS: 'Windows_NT', WINDIR: 'E:\\Win' }, [ps])))?.argv('alive', '', 't', ['1'])[0]).toBe(ps)
    // Neither: no folder to look in, so no shell, never a guessed C:\Windows.
    expect(await resolveShell(host({ OS: 'Windows_NT' }, [ps, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe']))).toBeNull()
    expect(await resolveShell(host({ OS: 'Windows_NT' }, ['/bin/sh']))).toBeNull()
    expect(await resolveShell(host({}, ['/bin/sh']))).toBe(POSIX_SHELL)
  })
})

const WINDOWS = process.platform === 'win32' ? (process.env.SystemRoot ?? process.env.windir ?? '') : ''
const POWERSHELL = WINDOWS && join(WINDOWS, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

// Every script's twin, run for real. Each contract below is the POSIX script's.
// Every call starts a fresh powershell.exe (about 0.2 s idle, seconds under load), and a test makes up to ten.
setDefaultTimeout(30_000)

describe.skipIf(!POWERSHELL || !existsSync(POWERSHELL))('the PowerShell twins of the scripts', () => {
  const dirs: string[] = []
  const pids: string[] = []
  afterEach(() => {
    useShell(POSIX_SHELL)
    // inbox-guard: own child (a renamed copy of ping this test started, never an Inbox)
    for (const pid of pids.splice(0)) Bun.spawnSync(['taskkill', '/F', '/PID', pid])
    for (const dir of dirs.splice(0)) {
      // The hidden watcher writes `exit` after its CLI ends and holds the stream files until then.
      for (let i = 0; i < 50 && existsSync(join(dir, 'pid')) && !existsSync(join(dir, 'exit')); i++) Bun.sleepSync(100)
      for (let i = 0; i < 20; i++) {
        try {
          rmSync(dir, { recursive: true, force: true })
          break
        } catch {
          Bun.sleepSync(100)
        }
      }
    }
  })
  // Not named after the CLI: the stop check looks for "plannotator" in the whole command line.
  const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), 'pn-ps-'))
    dirs.push(dir)
    return dir
  }
  // windowsHide: no console, as under Claude Code. With one, stdin and stdout
  // decode in the console's code page, which can hide an encoding bug.
  const run = (argv: string[], stdin?: string, options: { cwd?: string; env?: Record<string, string> } = {}) => {
    useShell(powerShellShell(POWERSHELL))
    const result = Bun.spawnSync(argv, { stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin), stdout: 'pipe', stderr: 'pipe', windowsHide: true, ...options })
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() }
  }
  const ps = () => {
    useShell(powerShellShell(POWERSHELL))
  }

  test('claim: one winner; the same claimant again wins; another loses; a cleaned-up launch or a missing one loses', () => {
    ps()
    const dir = scratch()
    writeFileSync(join(dir, 'stdin'), '')
    expect(run(claimArgv(dir, 'me')).code).toBe(CLAIM_EXIT.won)
    expect(readFileSync(join(dir, SETTLED_BY), 'utf8')).toBe('me')
    expect(run(claimArgv(dir, 'me')).code).toBe(CLAIM_EXIT.won)
    expect(run(claimArgv(dir, 'other')).code).toBe(CLAIM_EXIT.lost)
    const cleaned = scratch()
    expect(run(claimArgv(cleaned, 'me')).code).toBe(CLAIM_EXIT.lost)
    expect(run(claimArgv(join(cleaned, 'gone'), 'me')).code).toBe(CLAIM_EXIT.lost)
  })

  test("Inbox claim and release: one winner, and only the winner's undelivered claim is released", () => {
    ps()
    const claim = join(scratch(), 'claims', 'msg_1')
    expect(run(inboxClaimArgv(claim, 'me')).code).toBe(0)
    expect(run(inboxClaimArgv(claim, 'me')).code).toBe(0)
    expect(run(inboxClaimArgv(claim, 'other')).code).toBe(3)
    expect(run(inboxReleaseArgv(claim, 'other')).code).toBe(0)
    expect(existsSync(claim)).toBe(true)
    writeFileSync(join(claim, 'delivered'), '')
    run(inboxReleaseArgv(claim, 'me'))
    expect(existsSync(claim)).toBe(true)
    rmSync(join(claim, 'delivered'))
    run(inboxReleaseArgv(claim, 'me'))
    expect(existsSync(claim)).toBe(false)
  })

  test("Inbox take over: only while the claim is still the gone process's, never one made since", () => {
    ps()
    const claim = join(scratch(), 'claims', 'msg_1')
    run(inboxClaimArgv(claim, 'gone'))
    writeFileSync(join(claim, 'in_turn'), '41\nUse tea.')
    expect(run(inboxTakeOverArgv(claim, '41', '42')).code).toBe(0)
    expect(run(inboxTakeOverArgv(claim, '41', '43')).code).toBe(3)
    expect(readFileSync(join(claim, 'in_turn'), 'utf8')).toBe('42\n')
    expect(run(inboxTakeOverArgv(claim, '42')).code).toBe(0)
    expect(existsSync(claim)).toBe(false)
    expect(run(inboxClaimArgv(claim, 'first')).code).toBe(0)
    expect(run(inboxTakeOverArgv(claim, '42')).code).toBe(3)
    expect(readFileSync(join(claim, 'by'), 'utf8')).toBe('first')
  })

  test('prune: cleaned up or delivered goes; a live or decided one stays until its mode allows', () => {
    ps()
    const base = scratch()
    const make = (name: string, files: string[]) => {
      const d = join(base, name)
      mkdirSync(join(d, SETTLED_DIR), { recursive: true })
      for (const f of files) writeFileSync(join(d, f), f === 'pid' ? '999999' : '')
      return d
    }
    const cleaned = join(base, 'cleaned')
    mkdirSync(cleaned)
    const delivered = make('delivered', ['stdin', 'result.json', `${SETTLED_DIR}/delivered`])
    const claimedUndelivered = make('claimed', ['stdin', 'result.json'])
    rmSync(join(base, 'claimed', SETTLED_DIR), { recursive: true })
    mkdirSync(join(base, 'claimed', SETTLED_DIR))
    const deadDecided = join(base, 'dead-decided')
    mkdirSync(deadDecided)
    for (const f of ['stdin', 'pid', 'exit']) writeFileSync(join(deadDecided, f), f === 'pid' ? '999999' : '')
    const deadUndecided = join(base, 'dead-undecided')
    mkdirSync(deadUndecided)
    for (const f of ['stdin', 'pid']) writeFileSync(join(deadUndecided, f), '999999')
    const lines = (out: string) => out.split('\n').map((l) => l.trim()).filter(Boolean).sort()
    const all = [cleaned, delivered, claimedUndelivered, deadDecided, deadUndecided]
    expect(lines(run(pruneArgv({ cleaned: all, dead: [], expired: [] })).out)).toEqual([cleaned, delivered].sort())
    expect(lines(run(pruneArgv({ cleaned: [], dead: all, expired: [] })).out)).toEqual([cleaned, delivered, deadUndecided].sort())
    expect(lines(run(pruneArgv({ cleaned: [], dead: [], expired: all })).out)).toEqual(all.slice().sort())
  })

  test('launch returns at once; the CLI is alive, stop ends it, and its exit code lands', () => {
    ps()
    const dir = scratch()
    const exe = join(dir, 'plannotator.exe')
    copyFileSync(join(WINDOWS, 'System32', 'PING.EXE'), exe)
    writeFileSync(join(dir, 'stdin'), '')
    const started = Date.now()
    expect(run(launchArgv(dir, [exe, '-n', '30', '127.0.0.1'])).code).toBe(0)
    expect(Date.now() - started).toBeLessThan(5_000)
    for (let i = 0; i < 100 && !existsSync(join(dir, 'pid')); i++) Bun.sleepSync(100)
    const pid = readFileSync(join(dir, 'pid'), 'utf8').trim()
    pids.push(pid)
    expect(run(aliveArgv(pid)).code).toBe(0)
    expect(run(stopArgv(pid, [join(dir, 'result.json')])).code).toBe(STOP_EXIT.stopped)
    for (let i = 0; i < 100 && !existsSync(join(dir, 'exit')); i++) Bun.sleepSync(100)
    expect(existsSync(join(dir, 'exit'))).toBe(true)
    expect(run(aliveArgv(pid)).code).not.toBe(0)
  })

  test('a bare CLI name runs the plannotator.exe on PATH, never one in the session folder', () => {
    ps()
    // The environment with PATH set to `path`, whatever case the variable's name has here (Windows: Path).
    const withPath = (path: string) => {
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries(process.env)) if (key.toUpperCase() !== 'PATH' && value !== undefined) env[key] = value
      env.PATH = path
      return env
    }
    const systemPath = [join(WINDOWS, 'System32'), WINDOWS].join(';')
    // A repository folder holding its own plannotator.exe, with none on PATH: nothing runs.
    const repo = scratch()
    copyFileSync(join(WINDOWS, 'System32', 'PING.EXE'), join(repo, 'plannotator.exe'))
    const planted = scratch()
    writeFileSync(join(planted, 'stdin'), '')
    expect(run(launchArgv(planted, ['plannotator', '-n', '1', '127.0.0.1']), undefined, { cwd: repo, env: withPath(systemPath) }).code).toBe(0)
    for (let i = 0; i < 100 && !existsSync(join(planted, 'exit')); i++) Bun.sleepSync(100)
    expect(readFileSync(join(planted, 'exit'), 'utf8').trim()).toBe('127')
    expect(existsSync(join(planted, 'pid'))).toBe(false)
    // The same name with a plannotator.exe on PATH: that one runs.
    const bin = scratch()
    copyFileSync(join(WINDOWS, 'System32', 'PING.EXE'), join(bin, 'plannotator.exe'))
    const found = scratch()
    writeFileSync(join(found, 'stdin'), '')
    expect(run(launchArgv(found, ['plannotator', '-n', '1', '127.0.0.1']), undefined, { cwd: repo, env: withPath(`${bin};${systemPath}`) }).code).toBe(0)
    for (let i = 0; i < 100 && !existsSync(join(found, 'exit')); i++) Bun.sleepSync(100)
    expect(readFileSync(join(found, 'exit'), 'utf8').trim()).toBe('0')
  })

  test("stop refuses a pid that is not plannotator, and a decided review's", () => {
    ps()
    const dir = scratch()
    const exe = join(dir, 'not-the-cli.exe')
    copyFileSync(join(WINDOWS, 'System32', 'PING.EXE'), exe)
    writeFileSync(join(dir, 'stdin'), '')
    run(launchArgv(dir, [exe, '-n', '30', '127.0.0.1']))
    for (let i = 0; i < 100 && !existsSync(join(dir, 'pid')); i++) Bun.sleepSync(100)
    const pid = readFileSync(join(dir, 'pid'), 'utf8').trim()
    pids.push(pid)
    expect(run(stopArgv(pid, [])).code).toBe(STOP_EXIT.notPlannotator)
    writeFileSync(join(dir, 'result.json'), '{}')
    expect(run(stopArgv(pid, [join(dir, 'result.json')])).code).toBe(STOP_EXIT.decided)
  })

  test('an argument with quotes, spaces, a trailing backslash or nothing at all reaches the CLI whole', () => {
    ps()
    const dir = scratch()
    writeFileSync(join(dir, 'stdin'), 'from stdin')
    const node = Bun.which('node')
    if (!node) return
    const script = join(dir, 'echo.js')
    writeFileSync(script, "process.argv.slice(2).forEach((a) => console.log(JSON.stringify(a))); let s = ''; process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => console.log(JSON.stringify(s)))")
    const args = ['plain', 'has space', 'quote"inside', "it's", 'trailing\\', '']
    run(launchArgv(dir, [node, script, ...args]))
    for (let i = 0; i < 100 && !existsSync(join(dir, 'exit')); i++) Bun.sleepSync(100)
    const seen = readFileSync(join(dir, 'stdout'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    expect(seen).toEqual([...args, 'from stdin'])
    expect(readFileSync(join(dir, 'exit'), 'utf8').trim()).toBe('0')
  })

  test('wait, mkdir, rm and cleanup', () => {
    ps()
    const dir = scratch()
    expect(run(waitArgv([join(dir, 'never')], 300)).code).toBe(1)
    writeFileSync(join(dir, 'ready'), '')
    expect(run(waitArgv([join(dir, 'never'), join(dir, 'ready')], 300)).code).toBe(0)
    const made = run(privateDirArgv(join(dir, 'a', 'b')))
    expect(made.code).toBe(0)
    expect(existsSync(join(dir, 'a', 'b'))).toBe(true)
    expect(made.out).toBe(`${process.cwd()}\n`)
    run(removeFileArgv(join(dir, 'ready')))
    expect(existsSync(join(dir, 'ready'))).toBe(false)
    const launch = join(dir, 'launch')
    mkdirSync(join(launch, SETTLED_DIR), { recursive: true })
    for (const f of ['stdin', 'pid', 'exit', SETTLED_BY]) writeFileSync(join(launch, f), '')
    expect(run(cleanupArgv(launch)).code).toBe(0)
    expect(existsSync(launch)).toBe(false)
  })

  test('debug append: stdin is appended, as UTF-8', () => {
    ps()
    const log = join(scratch(), 'logs', 'debug.log')
    run(debugAppendArgv(log), 'one ✓\n')
    run(debugAppendArgv(log), 'two\n')
    expect(readFileSync(log, 'utf8')).toBe('one ✓\ntwo\n')
  })

  test("transcript title: the region's titles and counts read as the POSIX script's", () => {
    ps()
    const path = join(scratch(), 'session.jsonl')
    const title = JSON.stringify({ type: 'custom-title', customTitle: 'Windows ✓', sessionId: 's1' })
    const text = `{"type":"user"}\n${title}\n{"type":"assistant","partial":`
    writeFileSync(path, text)
    const length = Buffer.byteLength(text)
    const result = run(shellArgv('transcript-title', TRANSCRIPT_TITLE_SCRIPT, 'sh', ['1', path, String(length)]))
    expect(result.code).toBe(0)
    const found = transcriptTitleOf(result.out, 's1', 0, length)
    expect(found?.title).toBe('Windows ✓')
    // The last line had no newline yet: the next read starts at it.
    expect(found?.next).toBe(length - Buffer.byteLength('{"type":"assistant","partial":'))
  })

  test("transcript forked-from: a branch's source session reads as the POSIX script's", () => {
    ps()
    const branch = join(scratch(), 'branch.jsonl')
    writeFileSync(branch, `${JSON.stringify({ type: 'user', sessionId: 's2', forkedFrom: { sessionId: 's1', messageUuid: 'u1' } })}\n`)
    const result = run(shellArgv('transcript-forked-from', TRANSCRIPT_FORKED_FROM_SCRIPT, 'sh', [branch, '4096']))
    expect(result.code).toBe(0)
    expect(transcriptForkedFromOf(result.out, 's2')).toBe('s1')
    const plain = join(scratch(), 'plain.jsonl')
    writeFileSync(plain, '{"type":"user","sessionId":"s2"}\n')
    expect(run(shellArgv('transcript-forked-from', TRANSCRIPT_FORKED_FROM_SCRIPT, 'sh', [plain, '4096']))).toMatchObject({ code: 0, out: '' })
    expect(run(shellArgv('transcript-forked-from', TRANSCRIPT_FORKED_FROM_SCRIPT, 'sh', [join(scratch(), 'missing.jsonl'), '4096']))).toMatchObject({ code: 0, out: '' })
  })

  test("transcript continued-in: a folder's hand-overs read as the POSIX script's", () => {
    ps()
    const dir = join(scratch(), 'project')
    mkdirSync(dir)
    const handover = (from: string, to: string) => `${JSON.stringify({ type: 'continued-in', sessionId: from, continuedInSessionId: to })}\n`
    writeFileSync(join(dir, 's1.jsonl'), `{"type":"user","sessionId":"s1"}\n${handover('s1', 's2')}{"type":"custom-title","customTitle":"T"}\n`)
    // A real turn after the record does not undo it; the read says it follows (the person went back there).
    writeFileSync(join(dir, 's3.jsonl'), `${handover('s3', 's5')}{"type":"assistant","sessionId":"s3"}\n`)
    writeFileSync(join(dir, 's2.jsonl'), '{"type":"user","sessionId":"s2"}\n')
    writeFileSync(join(dir, 'notes.txt'), handover('s4', 's2'))
    const look = (folder: string, known: Map<string, TranscriptScanFile>) => {
      const result = run(shellArgv('transcript-continued-in', TRANSCRIPT_CONTINUED_IN_SCRIPT, 'sh', [folder, '4096', '50', String(1 << 30), '30']), transcriptScanInputOf(known))
      expect(result.code).toBe(0)
      const pass = transcriptFolderPassOf(result.out, known)
      expect(pass.complete).toBe(true)
      return { ...pass, found: transcriptFolderHandoversOf(pass.files, pass.order, 4096).sort((a, b) => a.from.localeCompare(b.from)) }
    }
    const first = look(dir, new Map())
    expect(first.found).toEqual([{ from: 's1', to: 's2' }, { from: 's3', to: 's5', wentBack: true }])
    // Nothing changed: nothing read. One file grew: only its new bytes, and a turn there marks its record.
    expect(look(dir, first.files).spent).toBe(0)
    appendFileSync(join(dir, 's1.jsonl'), '{"type":"assistant","sessionId":"s1"}\n')
    const grown = look(dir, first.files)
    expect(grown.spent).toBe('{"type":"assistant","sessionId":"s1"}\n'.length)
    expect(grown.found).toEqual([{ from: 's1', to: 's2', wentBack: true }, { from: 's3', to: 's5', wentBack: true }])
    // Cut and written again past its old size: read whole, and the old record is gone.
    writeFileSync(join(dir, 's1.jsonl'), `{"type":"user","sessionId":"s1"}\n${handover('s1', 's9')}${'{"type":"system"}\n'.repeat(4)}`)
    expect(look(dir, grown.files).found).toEqual([{ from: 's1', to: 's9' }, { from: 's3', to: 's5', wentBack: true }])
    expect(look(join(scratch(), 'missing'), new Map())).toMatchObject({ order: [], found: [] })
    // A byte order mark and CRLF lines: offsets stay byte offsets. A record on a last line with no newline counts, and
    // the file read on from there after it grew finds the turn after it.
    const crlf = join(scratch(), 'crlf')
    mkdirSync(crlf)
    const record = JSON.stringify({ type: 'continued-in', sessionId: 's6', continuedInSessionId: 's7' })
    const text = `﻿{"type":"user","sessionId":"s6"}\r\n{"type":"system"}\r\n${record}`
    writeFileSync(join(crlf, 's6.jsonl'), text)
    const once = look(crlf, new Map())
    expect(once.found).toEqual([{ from: 's6', to: 's7' }])
    expect(once.files.get('s6.jsonl')?.records.map((r) => r.offset)).toEqual([Buffer.byteLength(text) - Buffer.byteLength(record)])
    appendFileSync(join(crlf, 's6.jsonl'), '\r\n{"type":"assistant","sessionId":"s6"}\r\n')
    expect(look(crlf, once.files).found).toEqual([{ from: 's6', to: 's7', wentBack: true }])
  })

  test("transcript handed-watch: one old transcript's last bytes or its appended bytes, read as the POSIX script's", () => {
    ps()
    const file = join(scratch(), 's1.jsonl')
    const record = JSON.stringify({ type: 'continued-in', sessionId: 's1', continuedInSessionId: 's2' })
    const head = `{"type":"user","sessionId":"s1"}\n${record}\n`
    writeFileSync(file, `${head}{"type":"custom-title","customTitle":"T"}\n`)
    const watch = (from: string) => run(shellArgv('transcript-handed-watch', TRANSCRIPT_HANDED_WATCH_SCRIPT, 'sh', [file, from]))
    // The last bytes: the turn before the record is seen, but none follows it.
    expect(watch('4096')).toMatchObject({ code: 0, out: `turn-seen\n${record}\n` })
    // Only what comes after the record (1-based): bookkeeping, then a real turn.
    expect(watch(`+${head.length + 1}`)).toMatchObject({ code: 0, out: '' })
    writeFileSync(file, `${head}{"type":"custom-title","customTitle":"T"}\n{"type":"assistant","sessionId":"s1"}\n`)
    expect(watch(`+${head.length + 1}`)).toMatchObject({ code: 0, out: 'turn-seen\n' })
    expect(watch('4096')).toMatchObject({ code: 0, out: `turn-seen\nturn-after\n${record}\n` })
    expect(run(shellArgv('transcript-handed-watch', TRANSCRIPT_HANDED_WATCH_SCRIPT, 'sh', [join(scratch(), 'missing.jsonl'), '4096']))).toMatchObject({ code: 0, out: '' })
  })

  // PowerShell reads ‘ ’ ‚ ‛ as single quotes too, so an argument holding one
  // could end a quoted string and run what follows.
  test('an argument with any kind of quote is data, never code', () => {
    ps()
    const dir = scratch()
    for (const quote of ["'", '‘', '’', '‚', '‛']) {
      const attack = join(dir, `x${quote}) ; Write-Line PWNED ; $z = @(${quote}y`)
      expect(run(privateDirArgv(attack)).out).not.toContain('PWNED')
      expect(existsSync(attack)).toBe(true)
    }
    const named = join(dir, 'Max’s notes')
    expect(run(privateDirArgv(named)).code).toBe(0)
    expect(existsSync(named)).toBe(true)
  })
})

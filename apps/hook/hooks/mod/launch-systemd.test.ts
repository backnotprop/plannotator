import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn as spawnChild } from 'node:child_process'
import { NO_BROWSER } from '../../../../tests/helpers/no-browser'
import { EXPANDING_SYSTEMD_RUN, HOSTILE_WORDS } from './testing/fake-systemd-run'
import { cleanupArgv, launchArgv } from './launch'

const systemd = process.platform === 'linux' ? Bun.which('systemd-run') : null
const systemctl = process.platform === 'linux' ? Bun.which('systemctl') : null
const supportsScope = !!systemd && !!systemctl && Bun.spawnSync([systemd, '--user', '--scope', '--quiet', '--collect', '--', 'true'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0

async function waitFor(path: string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!existsSync(path) && Date.now() < deadline) await Bun.sleep(25)
  expect(existsSync(path)).toBe(true)
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function sandbox(): { root: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'plannotator-systemd-'))
  roots.push(root)
  const dir = join(root, 'launch')
  mkdirSync(dir)
  writeFileSync(join(dir, 'stdin'), 'test input\n')
  return { root, dir }
}

// What /proc/self/cgroup shows (cgroup v2) for a process in T3 Code's
// per-thread scope, and for one in a login session (SSH, a console).
const AGENT_SCOPE = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-t3code.slice/t3code-claude-harbor.scope\n'
const LOGIN_SESSION = '0::/user.slice/user-1000.slice/session-3.scope\n'

function cgroupFile(root: string, content: string): string {
  const file = join(root, `cgroup-${crypto.randomUUID()}`)
  writeFileSync(file, content)
  return file
}

describe.skipIf(process.platform !== 'linux')('detached launch without a usable user manager', () => {
  test('falls back to the original launch when systemd-run fails', async () => {
    const { root, dir } = sandbox()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'systemd-run'), '#!/bin/sh\necho attempted > "$PLANNOTATOR_DATA_DIR/attempted"\nexit 1\n')
    chmodSync(join(bin, 'systemd-run'), 0o755)
    const child = Bun.spawn(launchArgv(dir, ['/bin/sh', '-c', 'cat; exit 7']), {
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, PLANNOTATOR_DATA_DIR: root, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_MOD_CGROUP_FILE: cgroupFile(root, AGENT_SCOPE) },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    expect(await child.exited).toBe(0)
    await waitFor(join(dir, 'exit'))
    expect(existsSync(join(root, 'attempted'))).toBe(true)
    expect(readFileSync(join(dir, 'stdout'), 'utf8')).toBe('test input\n')
    expect(readFileSync(join(dir, 'exit'), 'utf8').trim()).toBe('7')
  })

  test('does not launch twice if systemd-run reports an error after starting the worker', async () => {
    const { root, dir } = sandbox()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'systemd-run'), '#!/bin/sh\nshift 5\n"$@"\nexit 1\n')
    chmodSync(join(bin, 'systemd-run'), 0o755)
    const worker = ['/bin/sh', '-c', 'echo ran >> "$1/runs"; exit 7', 'worker', root]
    const child = Bun.spawn(launchArgv(dir, worker), {
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, PLANNOTATOR_DATA_DIR: root, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_MOD_CGROUP_FILE: cgroupFile(root, AGENT_SCOPE) },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    expect(await child.exited).toBe(0)
    await waitFor(join(dir, 'exit'))
    await Bun.sleep(100)
    expect(readFileSync(join(root, 'runs'), 'utf8')).toBe('ran\n')
    expect(readFileSync(join(dir, 'exit'), 'utf8').trim()).toBe('7')
  })

  test('does not relaunch if cleanup removes the marker before systemd-run returns', async () => {
    const { root, dir } = sandbox()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'systemd-run'), '#!/bin/sh\nshift 5\n"$@"\necho done > "$PLANNOTATOR_DATA_DIR/worker-done"\nwhile [ ! -e "$PLANNOTATOR_DATA_DIR/release" ]; do sleep 0.05; done\nexit 1\n')
    chmodSync(join(bin, 'systemd-run'), 0o755)
    const child = Bun.spawn(launchArgv(dir, ['/bin/sh', '-c', 'echo ran >> "$1/runs"', 'worker', root]), {
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, PLANNOTATOR_DATA_DIR: root, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_MOD_CGROUP_FILE: cgroupFile(root, AGENT_SCOPE) },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    expect(await child.exited).toBe(0)
    await waitFor(join(root, 'worker-done'))
    expect(Bun.spawnSync(cleanupArgv(dir), { stdout: 'ignore', stderr: 'ignore' }).exitCode).toBe(0)
    writeFileSync(join(root, 'release'), '')
    await Bun.sleep(150)
    expect(readFileSync(join(root, 'runs'), 'utf8')).toBe('ran\n')
    expect(existsSync(dir)).toBe(false)
  })
})

const setsidBin = process.platform === 'win32' ? null : Bun.which('setsid')

// T3 Code starts its Claude as a process-group leader and, when it stops the
// thread, kills that whole group (`kill -KILL 0`) as well as stopping its scope.
describe.skipIf(!setsidBin)('detached launch from an agent whose process group is killed', () => {
  test("the server and its exit waiter survive a SIGKILL to the agent's process group", async () => {
    const { root, dir } = sandbox()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Linux\n')
    // `systemd-run --scope` runs its command in its own process, as this exec does.
    writeFileSync(join(bin, 'systemd-run'), '#!/bin/sh\nshift 5\nexec "$@"\n')
    writeFileSync(join(bin, 'setsid'), `#!/bin/sh\nexec '${setsidBin}' "$@"\n`)
    for (const name of ['uname', 'systemd-run', 'setsid']) chmodSync(join(bin, name), 0o755)
    const worker = ['/bin/sh', '-c', 'i=0; while [ ! -e "$1/release" ] && [ $i -lt 1200 ]; do sleep 0.05; i=$((i+1)); done; echo done; exit 7', 'worker', root]
    // The agent: a process-group leader that runs the launch and stays.
    const agent = spawnChild('/bin/sh', ['-c', '"$@"; sleep 60', 'agent', ...launchArgv(dir, worker)], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, PLANNOTATOR_DATA_DIR: root, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_MOD_CGROUP_FILE: cgroupFile(root, AGENT_SCOPE) },
    })
    try {
      await waitFor(join(dir, 'scope-started'))
      await waitFor(join(dir, 'pid'))
      process.kill(-agent.pid!, 'SIGKILL')
      writeFileSync(join(root, 'release'), '')
      await waitFor(join(dir, 'exit'))
      expect(readFileSync(join(dir, 'exit'), 'utf8').trim()).toBe('7')
      expect(readFileSync(join(dir, 'stdout'), 'utf8').trim()).toBe('done')
    } finally {
      writeFileSync(join(root, 'release'), '')
      try { process.kill(-agent.pid!, 'SIGKILL') } catch {}
    }
  }, 20_000)
})

const perlBin = process.platform === 'win32' ? null : Bun.which('perl')
const perlSetsid = !!perlBin && Bun.spawnSync([perlBin, '-MPOSIX', '-e', 'POSIX::setsid() or exit 1'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0
const psBin = process.platform === 'win32' ? null : Bun.which('ps')

interface AgentLaunch {
  root: string
  dir: string
  /** The agent's pid, which is also its process group. */
  agent: number
  /** The pid the launch's pid file names. */
  pid: number
  /** The stand-in CLI's own pid and process group, as it saw them. */
  self: number
  pgid: number
}

/**
 * A launch from an agent that, like T3 Code's Claude, leads its own process
 * group. PATH holds only `bin` (made by `tools`) and, with `systemPath`, the
 * system's folders. The stand-in CLI records its pid and group, then waits for
 * `release`.
 */
async function launchFromAgent(o: { uname: string; systemPath: boolean; tools: (bin: string) => void; cgroup?: string }): Promise<AgentLaunch> {
  const { root, dir } = sandbox()
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uname'), `#!/bin/sh\necho '${o.uname}'\n`)
  chmodSync(join(bin, 'uname'), 0o755)
  o.tools(bin)
  const worker = ['/bin/sh', '-c', 'echo $$ > "$1/self"; "$2" -o pgid= -p $$ > "$1/pgid"; i=0; while [ ! -e "$1/release" ] && [ $i -lt 1200 ]; do sleep 0.05; i=$((i+1)); done; echo done; exit 7', 'worker', root, psBin!]
  const agent = spawnChild('/bin/sh', ['-c', '"$@"; sleep 60', 'agent', ...launchArgv(dir, worker)], {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      PATH: o.systemPath ? `${bin}:/usr/bin:/bin` : bin,
      PLANNOTATOR_DATA_DIR: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      ...(o.cgroup ? { PLANNOTATOR_MOD_CGROUP_FILE: cgroupFile(root, o.cgroup) } : {}),
    },
  })
  launched.push({ root, agent: agent.pid! })
  await waitFor(join(dir, 'pid'))
  const number = (path: string) => Number(readFileSync(path, 'utf8').trim())
  // Known for the cleanup before anything else can throw: the stand-in is in a session of its own by now.
  launched[launched.length - 1]!.pid = number(join(dir, 'pid'))
  await waitFor(join(root, 'pgid'))
  await Bun.sleep(50)
  const launch = { root, dir, agent: agent.pid!, pid: number(join(dir, 'pid')), self: number(join(root, 'self')), pgid: number(join(root, 'pgid')) }
  launched[launched.length - 1]!.pid = launch.pid
  return launch
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function gone(pid: number): Promise<boolean> {
  const deadline = Date.now() + 5_000
  while (running(pid) && Date.now() < deadline) await Bun.sleep(25)
  return !running(pid)
}

// Each launch's agent group and stand-in, ended by exact pid whatever a test did.
const launched: Array<{ root: string; agent: number; pid?: number }> = []
afterEach(() => {
  for (const launch of launched.splice(0)) {
    try { process.kill(-launch.agent, 'SIGKILL') } catch {}
    if (launch.pid && running(launch.pid)) { try { process.kill(launch.pid, 'SIGKILL') } catch {} }
  }
})

/** A `setsid` that is there but cannot help (BusyBox's has no --wait): the launch must go on to perl. */
function failingSetsid(bin: string): void {
  writeFileSync(join(bin, 'setsid'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'setsid'), 0o755)
}

/** Only what the plain launch and the stand-ins need besides `uname`: no setsid, no perl. */
function bareTools(bin: string): void {
  for (const name of ['nohup', 'mv', 'sleep', 'cat']) symlinkSync(Bun.which(name)!, join(bin, name))
}

// macOS has no setsid but ships /usr/bin/perl: the plain launch starts the CLI
// in a session of its own through perl, so T3 Code's `kill -KILL 0` misses it.
describe.skipIf(!perlSetsid || !psBin)('the plain launch from an agent whose process group is killed', () => {
  test("through perl, the server and its exit waiter outlive a SIGKILL to the agent's process group, and its pid file names it", async () => {
    const launch = await launchFromAgent({ uname: 'Darwin', systemPath: true, tools: failingSetsid })
    expect(launch.pid).toBe(launch.self)
    expect(launch.pgid).not.toBe(launch.agent)
    process.kill(-launch.agent, 'SIGKILL')
    await Bun.sleep(200)
    expect(running(launch.pid)).toBe(true)
    writeFileSync(join(launch.root, 'release'), '')
    await waitFor(join(launch.dir, 'exit'))
    expect(readFileSync(join(launch.dir, 'exit'), 'utf8').trim()).toBe('7')
    expect(readFileSync(join(launch.dir, 'stdout'), 'utf8').trim()).toBe('done')
    expect(await gone(launch.pid)).toBe(true)
  }, 20_000)

  test.skipIf(!setsidBin)('through setsid (Linux in a login session or without systemd), the same', async () => {
    const launch = await launchFromAgent({ uname: 'Linux', systemPath: true, tools: () => {}, cgroup: LOGIN_SESSION })
    expect(launch.pid).toBe(launch.self)
    expect(launch.pgid).not.toBe(launch.agent)
    process.kill(-launch.agent, 'SIGKILL')
    await Bun.sleep(200)
    expect(running(launch.pid)).toBe(true)
    writeFileSync(join(launch.root, 'release'), '')
    await waitFor(join(launch.dir, 'exit'))
    expect(readFileSync(join(launch.dir, 'exit'), 'utf8').trim()).toBe('7')
  }, 20_000)

  test('Git Bash keeps the launch in its own process group, as before, even with perl there', async () => {
    const launch = await launchFromAgent({ uname: 'MINGW64_NT-10.0-19045', systemPath: true, tools: failingSetsid })
    expect(launch.pid).toBe(launch.self)
    expect(launch.pgid).toBe(launch.agent)
  }, 20_000)
})

describe.skipIf(process.platform === 'win32' || !psBin)('the plain launch with neither setsid nor perl', () => {
  test("starts the server as before: in the agent's process group, which takes it along", async () => {
    const launch = await launchFromAgent({ uname: 'Darwin', systemPath: false, tools: bareTools })
    expect(launch.pid).toBe(launch.self)
    expect(launch.pgid).toBe(launch.agent)
    process.kill(-launch.agent, 'SIGKILL')
    expect(await gone(launch.pid)).toBe(true)
  }, 20_000)
})

/** A plain launch of `cliArgv` (no agent group): waits for its exit file. */
async function plainLaunch(tools: (bin: string) => void, systemPath: boolean, cliArgv: (root: string) => string[]): Promise<{ root: string; dir: string; exit: string }> {
  const { root, dir } = sandbox()
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Darwin\n')
  chmodSync(join(bin, 'uname'), 0o755)
  tools(bin)
  const child = Bun.spawn(launchArgv(dir, cliArgv(root)), {
    env: { ...process.env, PATH: systemPath ? `${bin}:/usr/bin:/bin` : bin, PLANNOTATOR_DATA_DIR: root, PLANNOTATOR_BROWSER: NO_BROWSER },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
  })
  expect(await child.exited).toBe(0)
  await waitFor(join(dir, 'exit'))
  return { root, dir, exit: readFileSync(join(dir, 'exit'), 'utf8').trim() }
}

describe.skipIf(process.platform === 'win32')('what reaches the CLI through the plain launch', () => {
  const ways = [
    { name: 'through perl', tools: failingSetsid, systemPath: true, skip: !perlSetsid },
    { name: 'with neither setsid nor perl', tools: bareTools, systemPath: false, skip: false },
  ]
  for (const way of ways) {
    test.skipIf(way.skip)(`${way.name}: stdin, the exit code and words full of quotes and $ arrive unchanged`, async () => {
      const piped = await plainLaunch(way.tools, way.systemPath, () => ['/bin/sh', '-c', 'cat; exit 7'])
      expect(piped.exit).toBe('7')
      expect(readFileSync(join(piped.dir, 'stdout'), 'utf8')).toBe('test input\n')

      const words = await plainLaunch(way.tools, way.systemPath, (root) => dumpArgv(root, HOSTILE_WORDS))
      expect(words.exit).toBe('0')
      expect(dumped(words.root).argv).toEqual(HOSTILE_WORDS)
      expect(existsSync(join(words.root, 'pwned'))).toBe(false)
      expect(existsSync(join(words.dir, 'pwned'))).toBe(false)
    }, 20_000)

    test.skipIf(way.skip)(`${way.name}: a CLI that is not there exits 127 and says so on stderr`, async () => {
      const missing = await plainLaunch(way.tools, way.systemPath, (root) => [join(root, 'no-such-plannotator'), 'review'])
      expect(missing.exit).toBe('127')
      expect(readFileSync(join(missing.dir, 'stderr'), 'utf8')).toContain('no-such-plannotator')
    }, 20_000)
  }
})

describe.skipIf(!supportsScope)('detached launch inside a systemd user scope', () => {
  test('server and its exit waiter survive the old scope stopping', async () => {
    const { root, dir } = sandbox()
    const unit = `plannotator-mod-test-${process.pid}-${crypto.randomUUID()}`
    const worker = ['/bin/sh', '-c', 'i=0; while [ ! -e "$1/release" ] && [ $i -lt 1200 ]; do sleep 0.05; i=$((i+1)); done; echo done; exit 7', 'worker', root]
    const parent = Bun.spawn([systemd!, '--user', '--scope', '--quiet', '--unit', unit, '--', '/bin/sh', '-c', '"$@"; sleep 60', 'parent', ...launchArgv(dir, worker)], {
      env: { ...process.env, PLANNOTATOR_DATA_DIR: root, PLANNOTATOR_BROWSER: NO_BROWSER },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    let pid: number | undefined
    try {
      await waitFor(join(dir, 'pid'))
      await waitFor(join(dir, 'scope-started'))
      pid = Number(readFileSync(join(dir, 'pid'), 'utf8').trim())
      expect(Bun.spawnSync([systemctl!, '--user', 'stop', `${unit}.scope`], { stdout: 'ignore', stderr: 'ignore' }).exitCode).toBe(0)
      expect(() => process.kill(pid!, 0)).not.toThrow()
      writeFileSync(join(root, 'release'), '')
      await waitFor(join(dir, 'exit'))
      expect(readFileSync(join(dir, 'exit'), 'utf8').trim()).toBe('7')
      expect(readFileSync(join(dir, 'stdout'), 'utf8').trim()).toBe('done')
      pid = undefined
    } finally {
      Bun.spawnSync([systemctl!, '--user', 'stop', `${unit}.scope`], { stdout: 'ignore', stderr: 'ignore' })
      if (pid) { try { process.kill(pid, 'SIGTERM') } catch {} }
      parent.kill()
      await parent.exited
    }
  }, 20_000)

  // systemd-run 254+ expands `$NAME`, `${NAME}` and `$$` in the command it runs.
  test("the person's words reach the CLI unchanged through systemd-run", async () => {
    const { root, dir } = sandbox()
    const unit = `plannotator-mod-test-${process.pid}-${crypto.randomUUID()}`
    const words = ['$HOME', '$TODO.md', 'a$$b', '${HOME}/x']
    const parent = Bun.spawn([systemd!, '--user', '--scope', '--quiet', '--unit', unit, '--', '/bin/sh', '-c', '"$@"; sleep 60', 'parent', ...launchArgv(dir, dumpArgv(root, words))], {
      env: { ...process.env, PLANNOTATOR_DATA_DIR: root, PLANNOTATOR_BROWSER: NO_BROWSER },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    try {
      await waitFor(join(dir, 'exit'))
      expect(existsSync(join(dir, 'scope-started'))).toBe(true)
      expect(dumped(root).argv).toEqual(words)
    } finally {
      Bun.spawnSync([systemctl!, '--user', 'stop', `${unit}.scope`], { stdout: 'ignore', stderr: 'ignore' })
      parent.kill()
      await parent.exited
    }
  }, 20_000)
})

// The CLI stand-in: records the argv it got and any PLANNOTATOR_SCOPE_ variable left in its environment.
function dumpArgv(root: string, words: readonly string[]): string[] {
  const script = join(root, 'dump.js')
  writeFileSync(script, [
    "const { writeFileSync } = require('node:fs')",
    "const leaked = Object.keys(process.env).filter((k) => k.startsWith('PLANNOTATOR_SCOPE_'))",
    'writeFileSync(process.argv[2], JSON.stringify({ argv: process.argv.slice(3), leaked }))',
  ].join('\n'))
  return [process.execPath, script, join(root, 'argv.json'), ...words]
}

function dumped(root: string): { argv: string[]; leaked: string[] } {
  return JSON.parse(readFileSync(join(root, 'argv.json'), 'utf8'))
}

interface FakeLaunch {
  /** What the fake `uname -s` prints. */
  uname: string
  /** /proc/self/cgroup's content, or null for a file that cannot be read. */
  cgroup: string | null
  /** The launch directory's name inside the sandbox. */
  dirName?: string
  words?: readonly string[]
}

async function fakeLaunch(o: FakeLaunch): Promise<{ argv: string[]; leaked: string[]; systemdRunCalls: number; scopeStarted: boolean }> {
  const root = mkdtempSync(join(tmpdir(), 'plannotator-scope-fake-'))
  roots.push(root)
  const dir = join(root, o.dirName ?? 'launch')
  mkdirSync(dir)
  writeFileSync(join(dir, 'stdin'), '')
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uname'), `#!/bin/sh\necho '${o.uname}'\n`)
  writeFileSync(join(bin, 'systemd-run'), '#!/bin/sh\nexec "$FAKE_BUN" "$FAKE_SYSTEMD_RUN" "$@"\n')
  chmodSync(join(bin, 'uname'), 0o755)
  chmodSync(join(bin, 'systemd-run'), 0o755)
  writeFileSync(join(root, 'systemd-run.js'), EXPANDING_SYSTEMD_RUN)
  const calls = join(root, 'calls')
  const child = Bun.spawn(launchArgv(dir, dumpArgv(root, o.words ?? ['plain.md'])), {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${bin}:/usr/bin:/bin`,
      PLANNOTATOR_DATA_DIR: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_MOD_CGROUP_FILE: o.cgroup === null ? join(root, 'no-cgroup-file') : cgroupFile(root, o.cgroup),
      FAKE_BUN: process.execPath,
      FAKE_SYSTEMD_RUN: join(root, 'systemd-run.js'),
      FAKE_CALLS: calls,
    },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
  })
  expect(await child.exited).toBe(0)
  await waitFor(join(dir, 'exit'))
  expect(readFileSync(join(dir, 'exit'), 'utf8').trim()).toBe('0')
  expect(existsSync(join(root, 'pwned'))).toBe(false)
  return {
    ...dumped(root),
    systemdRunCalls: existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0,
    scopeStarted: existsSync(join(dir, 'scope-started')),
  }
}

describe.skipIf(process.platform === 'win32')('which launch the wrapper takes, and what reaches the CLI', () => {
  test('in an agent scope, a launch directory and words full of $ and quotes reach the CLI byte for byte, as they do in a login session', async () => {
    const dirName = 'launch a$$b ${HOME} $HOME'
    const scoped = await fakeLaunch({ uname: 'Linux', cgroup: AGENT_SCOPE, dirName, words: HOSTILE_WORDS })
    expect(scoped.systemdRunCalls).toBe(1)
    expect(scoped.scopeStarted).toBe(true)
    expect(scoped.argv).toEqual(HOSTILE_WORDS)
    expect(scoped.leaked).toEqual([])

    const plain = await fakeLaunch({ uname: 'Linux', cgroup: LOGIN_SESSION, dirName, words: HOSTILE_WORDS })
    expect(plain.systemdRunCalls).toBe(0)
    expect(plain.argv).toEqual(HOSTILE_WORDS)
  }, 20_000)

  test('a login session takes the plain launch and never runs systemd-run', async () => {
    const launch = await fakeLaunch({ uname: 'Linux', cgroup: LOGIN_SESSION })
    expect(launch.systemdRunCalls).toBe(0)
    expect(launch.scopeStarted).toBe(false)
    expect(launch.argv).toEqual(['plain.md'])
  })

  test('an unreadable /proc/self/cgroup takes the plain launch', async () => {
    const launch = await fakeLaunch({ uname: 'Linux', cgroup: null })
    expect(launch.systemdRunCalls).toBe(0)
    expect(launch.argv).toEqual(['plain.md'])
  })

  test('cgroup v1: the name=systemd line decides', async () => {
    const v1 = (unit: string) => `12:pids:/user.slice/user-1000.slice\n2:cpu,cpuacct:/user.slice\n1:name=systemd:/user.slice/user-1000.slice/${unit}\n0::/\n`
    expect((await fakeLaunch({ uname: 'Linux', cgroup: v1('session-c2.scope') })).systemdRunCalls).toBe(0)
    expect((await fakeLaunch({ uname: 'Linux', cgroup: v1('user@1000.service/app.slice/app-t3code.slice/t3code-claude-fern.scope') })).systemdRunCalls).toBe(1)
  })

  test('macOS and Git Bash never consult systemd-run, even from an agent scope', async () => {
    for (const uname of ['Darwin', 'MINGW64_NT-10.0-19045']) {
      const launch = await fakeLaunch({ uname, cgroup: AGENT_SCOPE, words: HOSTILE_WORDS })
      expect(launch.systemdRunCalls).toBe(0)
      expect(launch.scopeStarted).toBe(false)
      expect(launch.argv).toEqual(HOSTILE_WORDS)
    }
  }, 20_000)
})

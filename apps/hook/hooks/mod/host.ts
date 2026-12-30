/**
 * What the mod's logic needs from Claude Code, as plain closures over `$`.
 *
 * `register.ts` builds one from the engine's `$` at `session.start`; unit
 * tests (bun) build one from memory. Keeping every `$` call in register.ts is
 * also what `claude plugin validate` needs to follow `$`.
 */

import type { ListedCommand } from './inbox-commands'
import type { EngineSubagent } from './subagents'

export interface ProcessResult {
  exitCode: number
  stdout: string
  stderr: string
}

export interface HttpResult {
  status: number
  ok: boolean
  text: string
}

export interface TranscriptMessage {
  role: 'user' | 'assistant'
  text: string
}

/** What this process loaded: the Inbox poll's `plugin` field. */
export interface LoadedPluginInfo {
  /** plugin.json's version; null when unreadable. */
  version: string | null
  /** The plugin's folder (`$.plugin.root`); null when it could not be read. */
  root: string | null
  /** When the module loaded, ms since the epoch. */
  loaded_at: number
}

export interface TimerHandle {
  cancel: () => void
}

/**
 * `$.prompt.submit` did not take the prompt: the engine RESOLVES `{ drop:
 * <reason> }` instead of rejecting, whatever the reason, while it holds
 * plugins' input until someone types: after the person stops the session
 * (Esc, a remote interrupt: "the session was stopped and nobody has sent
 * input since"), and seen after an idle compaction. No turn starts and
 * nothing entered the conversation, so the caller may try again later.
 */
export class PromptDropped extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'PromptDropped'
  }
}

/** `$.prompt.submit`'s answer read: any `drop` rejects with `PromptDropped`; anything else is a prompt that went in. */
export async function submitOrThrow(submit: () => Promise<unknown>): Promise<void> {
  const result = (await submit()) as { drop?: unknown } | null | undefined
  // Any `drop` the engine set (not undefined, null or false) is a refusal; only a string reason is kept as words.
  if (result && typeof result === 'object' && 'drop' in result && result.drop !== undefined && result.drop !== null && result.drop !== false) {
    throw new PromptDropped(typeof result.drop === 'string' ? result.drop : '')
  }
}

export interface Host {
  now(): Promise<number>
  /**
   * `$.clock.sleep`: counts against a hook's 10 s budget while it waits, so
   * never used inside one, except as a short bound raced against a `$` call
   * (inbox.ts `within`), aborted through `signal` the moment that call settles.
   */
  sleep(ms: number, signal?: AbortSignal): Promise<void>
  /**
   * Resolve once any of `paths` exists, or after `timeoutMs`. Waits inside a
   * `$.process.run` call, which (unlike a `$.clock` wait) does not count
   * against a hook's budget.
   */
  waitForAny(paths: readonly string[], timeoutMs: number): Promise<void>
  every(ms: number, fn: () => void): TimerHandle
  run(argv: readonly string[], init?: { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number }): Promise<ProcessResult>
  readFile(path: string): Promise<string>
  writeFile(path: string, text: string): Promise<void>
  exists(path: string): Promise<boolean>
  /** The physical path of the folder at `path` (`folderRealPath`), or null when no folder is there. Rejects when the engine would not look. */
  folderRealPath(path: string): Promise<string | null>
  /** Size in bytes, or null when the path is not a regular file. */
  fileSize(path: string): Promise<number | null>
  storeGet(key: string): Promise<unknown>
  storeSet(key: string, value: unknown): Promise<void>
  /**
   * `$.prompt.submit`: runs once the session is idle, read under the plugin's
   * name. Resolves once the turn was taken. Rejects with `PromptDropped` when
   * the engine refused the prompt (no turn started: try again after the
   * person's next input), and with any other error when it failed.
   */
  submit(text: string): Promise<void>
  /**
   * `$.session.append` of a user-role row (the model reads it; the person
   * does not see it as typed): in a running turn it is in the turn's next
   * model request. Rejects when the row was
   * refused, or the engine has no `$.session.append`. Optional for hosts
   * (tests) that model an engine without it.
   */
  appendUserRow?(text: string): Promise<void>
  /** The person's own words into the running turn, as their message; resolves once they entered it (or, when it ended, a turn of their own). */
  submitPersonsWords?(text: string): Promise<void>
  /** As `submit`, but read at the running turn's next step; a turn of its own when that turn ended first. */
  submitIntoTurn?(text: string): Promise<void>
  /** Whether this engine lets a prompt join the running turn (`$.prompt.submit` with `wait: false`). */
  joinsTurnAvailable?(): Promise<boolean>
  /**
   * Whether this engine has `$.session.append` (a build that documents it;
   * `claude plugin validate` refuses reading `$.session.append` as a value,
   * so it is decided from the engine's version). Absent or false: Send now
   * is never advertised.
   */
  sessionAppendAvailable?(): Promise<boolean>
  /** `$.agent.list()`: this session's subagents. Rejects, or absent, on an engine without it. */
  listSubagents?(): Promise<readonly EngineSubagent[]>
  /** Write to one subagent: read at its next step; a finished or cut-off one goes on with its memory. Rejects when it could not. */
  tellSubagent?(id: string, text: string): Promise<void>
  /** Stop one that is at work. Rejects when it could not. */
  stopSubagent?(id: string): Promise<void>
  /**
   * The plugin this process loaded: its plugin.json version, its folder
   * (`$.plugin.root`) and when the module loaded (ms). Read once per process.
   * The Inbox poll carries it, so the Inbox can say when a restart would
   * load a newer plugin. The engine's host always answers (with null parts
   * when a read failed); optional for test hosts, which then send nothing.
   */
  loadedPlugin?(): Promise<LoadedPluginInfo | null>
  /**
   * The prompt box's text now (`$.prompt.read()`; `''` where no box is drawn).
   * Optional: without it Plannotator never reloads itself (auto-reload.ts).
   */
  readPrompt?(): Promise<string>
  /**
   * `$.command.run({ command: 'reload-plugins', args: 'plannotator' })`: queued
   * by the engine and run once the session is idle; rejects when the engine
   * refused it before it ran. Called only from a timer, never from a hook a
   * turn waits on. Optional: without it Plannotator never reloads itself.
   */
  runReload?(): Promise<unknown>
  /**
   * `$.command.list()`: the session's commands with their source (`plugin`,
   * `user`, `builtin`, `mcp`, ...). Optional, with `runCommand`.
   */
  listCommands?(): Promise<ListedCommand[]>
  /**
   * `$.command.run({ command, args })`, for a slash command the person sent
   * through the Inbox (inbox-commands.ts): run once the session is idle, as if
   * typed. Rejects when the engine refused it. Called at the end of the turn
   * that announced it, never inside `prompt.submit` (the engine refuses it
   * there). Optional: without it the words go in as words.
   */
  runCommand?(command: string, args: string): Promise<unknown>
  /** Claude Code's own version (`$.session.version()`'s `base`); null when unknown. Optional. */
  engineVersion?(): Promise<string | null>
  /** `$.session.append` of a notice the transcript shows and the model never reads. */
  appendNotice?(text: string): Promise<void>
  /**
   * `$.env.set` of PLANNOTATOR_SESSION_PROJECT (INBOX_SESSION_PROJECT_ENV in
   * inbox.ts), which every process the session starts from then on inherits.
   * Optional: a test host without it exports nothing.
   */
  setSessionProject?(value: string): Promise<void>
  suggest(text: string): Promise<void>
  status(text: string | undefined): void
  log(text: string): void
  toast(text: string): void
  messages(): Promise<TranscriptMessage[]>
  /**
   * The person's side of the conversation as the next request carries it, a text block each. Unlike `messages`, with
   * the rows a plugin wrote that no request carried yet. Rejects where the engine cannot give it.
   */
  requestTexts?(): Promise<string[]>
  /** `body` absent for a GET. Without `timeoutMs`, and before 2.1.333 with it, Claude Code ends the request after 30 s. */
  fetch(url: string, init: { method: string; headers: Record<string, string>; body?: string; timeoutMs?: number }): Promise<HttpResult>
  abortTurn(turnId: string): Promise<void>
  randomHex(bytes: number): string
  /** A line in the mod's debug log (PLANNOTATOR_MOD_DEBUG=1); a no-op otherwise. */
  debug(text: string): void
  sha256(text: string): Promise<string>
}

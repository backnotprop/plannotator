/**
 * Opening a review behind Claude Code's built-in guard, which holds a model's
 * call until the session allowed it.
 *
 * Where `cc-plugin-sec-default` is seated (a Team or Enterprise login, or a
 * machine with managed settings), Claude Code 2.1.326 added an "early run" rule
 * to it: the guard remembers each call the model makes until the call reaches
 * `tool.run` (allowed, about to run) or, for a call a hook answered or refused,
 * until the person's next prompt. While it remembers one, a person-installed
 * mod's `$.process.run` that repeats it is refused: an argv that ends in a
 * remembered Bash command, or that hands a shell an item equal to one of a
 * remembered call's texts (an MCP call's `annotate`, its target path), each
 * checked as a Bash call against the session's rules. The mod answered the
 * `plannotator` tool and a taken-over Bash `plannotator` command at `tool.call`,
 * ahead of the permission check, and its launch hands `/bin/sh` the call's
 * words, so every open was refused: `$.process.run: this repeats a Bash call
 * that is not allowed; serve an allowed call at tool.run`. A
 * `Bash(plannotator:*)` rule cannot allow it: for the tool, the Bash calls the
 * guard checks are the bare words (`annotate`, the path).
 *
 * What the mod does: it still answers at `tool.call`, so nothing changes where
 * the guard does not refuse (no guard, or a call that repeats nothing). When the guard refuses the launch, the mod passes the call
 * on instead: the session decides it (its rules, its mode, auto mode's
 * classifier, a prompt), and the mod opens it at `tool.run`, where the guard
 * has forgotten the call, when the companion plugin `plannotator-run`
 * (apps/hook-run) hands it over; without the companion nothing opens it there
 * (the tool gets "no hook answered this call", a Bash command runs as
 * written). It never answers a permission question and never
 * reads its own `tool.check` hook, which the guard sends its re-checks past
 * ("its tool.check hook was skipped").
 *
 * The `plannotator_inbox` tool starts nothing the guard could refuse, so the
 * mod answering it at `tool.call` went through, and the guard kept the call,
 * as one a hook answered, until the person's next prompt. A turn an Inbox
 * reply starts is not one. Until the person typed in the terminal, every
 * later start that handed a shell one of that call's texts was refused, at
 * `tool.call` and again at `tool.run`: a review of the folder an Inbox call
 * named in `project_path`. So behind the guard the mod passes an Inbox call on
 * as it passes the tool on, and answers it at `tool.run`, where the guard has
 * forgotten it. Nothing refuses an Inbox call to show that the guard is
 * there, so the mod asks it once per process with a probe that hands a shell
 * the call's `action` word (guardProbeArgv), which the guard refuses only
 * while it holds that call. It passes an Inbox call on only when the
 * companion says its hook hears the Inbox tool
 * (`$.plannotatorRunCompanion.hears()`); behind an older companion, or none,
 * the Inbox tool is answered at `tool.call` as before. So is a call the
 * session's rules would ask about (`$.tool.check`): nobody is asked for it.
 */

import { PROBE_SCRIPT, shellArgv } from './shell'
import { SHELL_TOOL } from './take-over'

/**
 * The guard's refusal of a repeat (`earlyRunRefusal` in Claude Code's
 * `mods/sec-default`), inside the error `$.process.run` rejects with
 * (`<plugin>: $.process.run: this repeats a Bash call that is not allowed; serve
 * an allowed call at tool.run`). Its other form, for a script tool ("pass it
 * on with next"), never names a call the mod launches.
 */
const EARLY_RUN_REFUSAL = /\bthis repeats an? \S+ call that is not allowed; serve an allowed call at tool\.run\b/

/** Whether `text` (a launch's error, as the mod words it) carries the guard's early-run refusal. */
export function isEarlyRunRefusal(text: unknown): boolean {
  return typeof text === 'string' && EARLY_RUN_REFUSAL.test(text)
}

/** The event an allowed call runs at (Claude Code 2.1.326+). */
export const RUN_EVENT = 'tool.run'

/**
 * What Claude reads when the guard refuses the start at `tool.run`, where its
 * own advice ("serve an allowed call at tool.run") no longer applies. The
 * call was allowed and the guard forgot it there, so another call it still
 * holds shares this one's words. That is a call refused, or one a hook
 * answered, and the guard keeps it until the person types in this session (an
 * Inbox reply is not that).
 */
export const HELD_AT_RUN_TEXT =
  'Plannotator could not start: Claude Code\'s guard is still holding an earlier call with the same words (one refused, or one a plugin answered, such as a plannotator_inbox call that named this folder), so it refused this start. It lets go only when the person types a message in this session\'s own chat; a reply in the Plannotator Inbox does not count. Tell them, where they are talking to you: type any message in this session, and the review opens. If this follows plannotator_inbox calls, allowing the plannotator_inbox tool in /permissions stops it from happening again. Call again after they typed, not before.'

/** The answer at `tool.run`: the guard's refusal there reads as HELD_AT_RUN_TEXT, anything else as it was. */
export function answerAtRun<A extends object>(answer: A | { deny: string }): A | { deny: string } {
  return 'deny' in answer && isEarlyRunRefusal(answer.deny) ? { deny: HELD_AT_RUN_TEXT } : answer
}

/**
 * A plugin tool named `plannotator` as the engine names it (`mcp__<server>__plannotator`);
 * the mod still checks the call names its own registered tool.
 */
const MOD_TOOL = /^mcp__.+__plannotator$/

/** The mod's `plannotator_inbox` tool as the engine names it (`mcp__<server>__plannotator_inbox`). */
const INBOX_TOOL = /^mcp__.+__plannotator_inbox$/

/**
 * Whether the companion plugin's `tool.run` hook (apps/hook-run, matched on
 * Claude Code's shell and the mod's `plannotator` and `plannotator_inbox`
 * tools) hears calls to `tool`, so a call passed on there can be served.
 */
export function isServedAtRun(tool: unknown): boolean {
  return typeof tool === 'string' && (tool === SHELL_TOOL || MOD_TOOL.test(tool) || INBOX_TOOL.test(tool))
}

/** What the companion's `$.plannotatorRunCompanion.hears()` names when its hook hears the Inbox tool. */
export const COMPANION_HEARS_INBOX = 'plannotator_inbox'

/** The tag (`$0`) of the guard probe (guardProbeArgv). */
export const GUARD_PROBE_TAG = 'plannotator-guard-probe'

/**
 * The guard probe: a script that only prints `ok`, handed `word` (an Inbox
 * call's `action`). The guard refuses it, as a repeat of that call, only while
 * it holds the call, so a refusal (isEarlyRunRefusal) at `tool.call` says the
 * guard is seated. Where a Bash rule allows that bare word the probe runs, and
 * the Inbox tool is answered at `tool.call` as without a guard.
 */
export function guardProbeArgv(word: string): string[] {
  return shellArgv('probe', PROBE_SCRIPT, GUARD_PROBE_TAG, [word])
}

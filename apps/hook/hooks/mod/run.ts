/**
 * The mod's second hooks module (`hooks/hooks.json`, "modules"): the `tool.run`
 * hook alone, registered by that name.
 *
 * From Claude Code 2.1.329 the engine raises `tool.run` only for a hook
 * registered by the name (a `tool.*` hook no longer hears it, #3915), and an
 * engine before 2.1.326 has no `tool.run` and refuses to load a module whose
 * source names it ("tool.run" is not an event), whatever wraps the call. So the
 * name lives here, apart from register.ts: an older engine refuses this module
 * alone and loads register.ts, where no call ever reaches `tool.run` (no guard
 * refuses a start; early-run.ts). The hook's work is register.ts's, handed over
 * through `setRunHook`; this file adds nothing to it.
 */

import { RUN_MATCHER, runHook } from './early-run'

export function register(on: (event: string, ...args: unknown[]) => void) {
  // The name is a literal: the engine reads the source and takes nothing else in on().
  on('tool.run', RUN_MATCHER, ($: unknown, e: unknown, next: unknown) => runHook()($, e, next))
}

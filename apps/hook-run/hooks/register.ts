/**
 * The companion plugin `plannotator-run`: the Plannotator mod's `tool.run`
 * hook, in a plugin of its own.
 *
 * From Claude Code 2.1.329 the engine raises `tool.run` only for a hook
 * registered by that name, not for a `tool.*` glob (#3915), so behind Claude
 * Code's guard (Team and Enterprise logins, early-run.ts) a held `plannotator`
 * call or taken-over Bash command opens only there. Claude Code before 2.1.326
 * has no `tool.run` and refuses a whole hooks module that names it; kept here,
 * only this small module is refused on those engines and the main
 * `plannotator` plugin (apps/hook/hooks/mod/register.ts) loads.
 *
 * It holds no state and launches nothing itself. It asks the main mod, through
 * the named action that module adds in `engine.create`
 * (`$.plannotatorRun.open`), to open the call; the mod opens each call once
 * even where its own `tool.*` hook also hears it (2.1.326-2.1.328). With no
 * main plugin, the mod off, or no answer, the call goes on untouched.
 *
 * No dependency link between the two plugins: on Claude Code 2.1.287 an update
 * that adds one does not install it and marks the main plugin failed. The
 * installers add this plugin on Claude Code 2.1.326 and later.
 *
 * Self-contained (no imports, nothing from outside the function): the engine
 * harness loads this same `register` as an inline plugin. The event a string
 * literal and the hook a function literal, as the engine requires.
 */
export function register(on: any) {
  on('tool.run', { tool: ['Bash', /^mcp__.+__plannotator$/] }, async ($: any, e: any, next: any) => {
    const sessionId = String(await $.session.id())
    let answer: unknown
    try {
      answer = await $.plannotatorRun.open({ e, sessionId })
    } catch (error) {
      // No main plugin (no such action) or it failed: as if this hook were not here.
      answer = undefined
    }
    return answer && typeof answer === 'object' ? answer : next(e)
  })
}

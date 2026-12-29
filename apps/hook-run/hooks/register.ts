/**
 * The companion plugin `plannotator-run`: the Plannotator mod's `tool.run`
 * hook, in a plugin of its own.
 *
 * From Claude Code 2.1.329 the engine raises `tool.run` only for a hook
 * registered by that name, not for a `tool.*` glob (#3915), and the main mod
 * keeps no glob (#4752), so behind Claude Code's guard (Team and Enterprise
 * logins, early-run.ts) a held `plannotator` call or taken-over Bash command
 * opens only there, and a `plannotator_inbox` call the mod passed on is
 * answered only there. Claude Code before 2.1.326
 * has no `tool.run` and refuses a whole hooks module that names it; kept here,
 * only this small module is refused on those engines and the main
 * `plannotator` plugin (apps/hook/hooks/mod/register.ts) loads.
 *
 * It holds no state and launches nothing itself. It asks the main mod, through
 * the named action that module adds in `engine.create`
 * (`$.plannotatorRun.open`), to open the call, which the mod opens once. The
 * main plugin has no `tool.run` hook of its own, nor a `tool.*` glob (#4752),
 * so on every engine this is the only way a held call opens. With no main
 * plugin, the mod off, or no answer, the call goes on untouched.
 *
 * It also adds a named action of its own in `engine.create`,
 * `$.plannotatorRunCompanion.hears()`: the tools this hook hears. The mod
 * passes a `plannotator_inbox` call on to the session's check only where that
 * list names the Inbox tool, so behind an older companion, whose hook does not
 * hear it, the Inbox tool is still answered at `tool.call`.
 *
 * No dependency link between the two plugins: on Claude Code 2.1.287 an update
 * that adds one does not install it and marks the main plugin failed. The
 * installers add this plugin on Claude Code 2.1.326 and later.
 *
 * It runs on every Bash call, so nothing in it may throw into the engine: one
 * try covers the whole body. The engine allows `$` only as `$.noun.event(...)`
 * (no `typeof $.plannotatorRun`), so the first step calls the action with no
 * call in it, which the mod answers with nothing: with no named action (no
 * main plugin, or one that adds none) that throws, and nothing else on `$`
 * runs, not even `$.session.id()`. Any error, from `$` or from the action,
 * passes the call on untouched. `next` is called once, outside the try, so a
 * call is never passed on twice.
 *
 * Self-contained (no imports, nothing from outside the function): the engine
 * harness loads this same `register` as an inline plugin. The event a string
 * literal and the hook a function literal, as the engine requires.
 */
export function register(on: any) {
  // The tools the tool.run hook below hears, which the mod reads before it passes an Inbox call on.
  on('engine.create', async ($: any, e: any, next: any) => {
    const built = await next(e)
    return { ...built, plannotatorRunCompanion: { hears: async () => ['Bash', 'plannotator', 'plannotator_inbox'] } }
  })
  on('tool.run', { tool: ['Bash', /^mcp__.+__plannotator(_inbox)?$/] }, async ($: any, e: any, next: any) => {
    let answer: unknown
    try {
      // Asked first with no call: the action answers nothing, and where there is
      // none this throws before anything else on `$` runs.
      await $.plannotatorRun.open({})
      const sessionId = String(await $.session.id())
      answer = await $.plannotatorRun.open({ e, sessionId })
    } catch {
      // As if this hook were not here.
      answer = undefined
    }
    return answer && typeof answer === 'object' ? answer : next(e)
  })
}

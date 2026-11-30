/**
 * EXPERIMENT: the companion plugin `plannotator-run`.
 *
 * Its one hook is `tool.run` by name: from Claude Code 2.1.329 the engine
 * raises `tool.run` for no glob (#3915), and Claude Code before 2.1.326 has no
 * `tool.run` and refuses a module that names it. Kept in a plugin of its own,
 * only this small module is refused on those engines; the main `plannotator`
 * plugin's module (apps/hook/hooks/mod/register.ts) loads there.
 *
 * It holds no state. It asks the main module, through the bridge that module
 * puts on `globalThis` under `Symbol.for('plannotator.mod.runBridge')`, to open
 * the call; with no bridge (main plugin missing or the mod off) or no answer,
 * the call goes on as if this hook were not there.
 *
 * Self-contained (no imports, nothing from outside the function): the engine
 * harness loads this same `register` as an inline plugin.
 */
export function register(on: any) {
  on('tool.run', { tool: ['Bash', /^mcp__.+__plannotator$/] }, async ($: any, e: any, next: any) => {
    const sessionId = String(await $.session.id())
    // EXPERIMENT round 2: first the noun the main module adds in engine.create.
    let viaNoun: any
    try {
      viaNoun = await $.plannotatorRun.open({ e, sessionId })
    } catch (error) {
      await $.ui.log(`plannotator-run: noun threw: ${String(error).slice(0, 200)}`)
    }
    if (viaNoun && typeof viaNoun === 'object') {
      await $.ui.log('plannotator-run: noun answered')
      return viaNoun
    }
    await $.ui.log(`plannotator-run: noun gave ${viaNoun === null ? 'null' : typeof viaNoun}`)
    const bridge = (globalThis as any)[Symbol.for('plannotator.mod.runBridge')]
    if (!bridge || bridge.v !== 1 || typeof bridge.open !== 'function') {
      // EXPERIMENT diagnostics.
      await $.ui.log(`plannotator-run: no bridge (${typeof bridge})`)
      return next(e)
    }
    const answer = await bridge.open(e, sessionId)
    await $.ui.log(`plannotator-run: bridge ${answer === undefined ? 'passed' : 'answered'}`)
    return answer === undefined ? next(e) : answer
  })
}

import { describe, expect, test } from 'bun:test'
import { PlannotatorMod } from './controller'
import { shellTakeOver } from './take-over'
import { fakeHost, type FakeHost, type RunCall } from './testing/fake-host'

// The tool's `title` names the review page through the CLI's `--title`: the
// mod must pass it where the CLI reads it, keep the titled launch's target,
// and refuse it where no page opens.

const SESSION = { sessionId: 'session-1', dataDir: '/data', interactive: true }

function isLaunch(call: RunCall): boolean {
  return call.argv[0] === '/bin/sh' && call.argv[3] === 'plannotator-launch'
}

function launches(host: FakeHost): RunCall[] {
  return host.runs.filter(isLaunch)
}

/** Every launch comes up at once with an older CLI's ready line (no `target`), so the mod names the target itself. */
function serve(host: FakeHost) {
  host.onRun = (call) => {
    if (!isLaunch(call)) return
    host.files.set(`${call.argv[4] as string}/ready`, `${JSON.stringify({ url: 'http://localhost:6060', isRemote: false, port: 6060 })}\n`)
  }
}

describe('the plannotator tool: title', () => {
  test('annotate, review and last carry --title to the CLI', async () => {
    const host = fakeHost()
    serve(host)
    host.transcript = [{ role: 'assistant', text: 'Here is the design.' }]
    const mod = new PlannotatorMod(host, SESSION)

    await mod.runTool({ action: 'annotate', target: 'notes.md', title: 'Spec: notes' })
    await mod.runTool({ action: 'review', target: '../wt', title: 'PR 7' })
    await mod.runTool({ action: 'last', title: '  My \n reply ', tailscale: false })

    const [a, r, l] = launches(host)
    expect(a?.argv.slice(5)).toEqual(['plannotator', 'annotate', 'notes.md', '--title', 'Spec: notes'])
    expect(r?.argv.slice(5)).toEqual(['plannotator', 'review', '--title', 'PR 7', '../wt'])
    expect(l?.argv.slice(5)).toEqual(['plannotator', 'annotate-last', '--stdin', '--title', 'My reply'])
  })

  test('a titled last keeps --tailscale after the title', async () => {
    const host = fakeHost()
    host.transcript = [{ role: 'assistant', text: 'Hi.' }]
    const mod = new PlannotatorMod(host, SESSION)
    await mod.runTool({ action: 'last', title: 'My reply', tailscale: true })
    expect(launches(host)[0]?.argv.slice(5)).toEqual(['plannotator', 'annotate-last', '--stdin', '--title', 'My reply', '--tailscale'])
  })

  test('a titled annotate still names its absolute target; the title is not a target word', async () => {
    const host = fakeHost()
    serve(host)
    const mod = new PlannotatorMod(host, SESSION)
    const answer = await mod.runTool({ action: 'annotate', target: '/work/notes.md', title: 'Spec: notes' })
    expect('text' in answer && answer.text).toContain('Target: /work/notes.md')
    expect('text' in answer && answer.text).toContain('Opened notes.md in Plannotator')
  })

  test('a blank title gives today\'s argv', async () => {
    const host = fakeHost()
    serve(host)
    const mod = new PlannotatorMod(host, SESSION)
    await mod.runTool({ action: 'annotate', target: 'notes.md', title: '   ' })
    expect(launches(host)[0]?.argv.slice(5)).toEqual(['plannotator', 'annotate', 'notes.md'])
  })

  test('a title on list is refused and launches nothing', async () => {
    const host = fakeHost()
    const mod = new PlannotatorMod(host, SESSION)
    const answer = await mod.runTool({ action: 'list', title: 'x' })
    expect(answer).toEqual({ deny: 'Invalid plannotator call: title is for actions "annotate", "review" and "last" only.' })
    expect(launches(host)).toHaveLength(0)
  })

  test('a Bash `plannotator annotate --title` is taken over with the title', () => {
    expect(shellTakeOver('plannotator annotate x.md --title "Spec review" --json', false)).toEqual({
      action: 'annotate',
      target: 'x.md',
      title: 'Spec review',
    })
  })
})

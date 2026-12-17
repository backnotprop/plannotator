import { describe, expect, test } from 'bun:test';
import { formatLine, newestGreen, parseLine, runQueue, suspectOf, type Commit, type Item } from './main-look';

const item = (name: string, kind: Item['kind'] = 'test'): Item => ({ kind, name, file: name, cmd: [], why: '' });

describe('the look at main', () => {
  test('a test that fails and then passes at once is unsteady, not red; type errors are not run twice; what the time does not allow is listed', async () => {
    const calls: string[] = [];
    const answers: Record<string, boolean[]> = { flaky: [false, true], broken: [false, false], types: [false, true] };
    const { results, notReached } = await runQueue([item('types', 'types'), item('flaky'), item('broken'), item('late')], Date.now() + 60_000, 1, async (i) => {
      calls.push(i.name);
      if (i.name === 'broken') await Bun.sleep(10);
      return { ok: answers[i.name]?.shift() ?? true, out: '', cut: false };
    });
    const state = Object.fromEntries(results.map((r) => [r.name, r.state]));
    expect(state).toEqual({ types: 'fail', flaky: 'unsteady', broken: 'fail', late: 'pass' });
    expect(calls.filter((c) => c === 'types')).toHaveLength(1);
    expect(notReached).toEqual([]);
    const cut = await runQueue([item('a'), item('b')], Date.now() + 1_000, 1, async () => ({ ok: true, out: '', cut: false }));
    expect(cut.notReached.map((i) => i.name)).toEqual(['a', 'b']);
  });

  test('the suspect is the merge whose files the failing test reads, not the newest one', () => {
    const commits: Commit[] = [
      { sha: 'c3', subject: 'Merge pull request #3', pr: 3, files: ['apps/marketing/x.astro'] },
      { sha: 'c2', subject: 'Merge pull request #2', pr: 2, files: ['packages/inbox/App.tsx'] },
      { sha: 'c1', subject: 'Merge pull request #1', pr: 1, files: ['packages/server/inbox.ts'] },
    ];
    const reach = new Set(['packages/server/inbox.ts']);
    expect(suspectOf({ file: 'tests/x.test.ts', out: '' }, commits, reach)?.pr).toBe(1);
    // A tree-wide guard reads everything: the file its failure names wins.
    expect(suspectOf({ file: 'tests/inbox-structure.test.ts', out: 'packages/inbox/App.tsx grew by 12 lines' }, commits, reach)?.pr).toBe(2);
    expect(suspectOf({ file: 'tests/y.test.ts', out: '' }, commits, new Set())).toBeNull();
  });

  test('the range starts at the newest green commit, a look or a heavy run, that main contains', () => {
    const history = ['a', 'b', 'c', 'd'];
    const ancestor = (x: string, y: string) => history.includes(x) && history.indexOf(x) <= history.indexOf(y);
    expect(newestGreen(['b', 'zz', 'c', 'a'], 'd', ancestor)).toBe('c');
    expect(newestGreen(['zz'], 'd', ancestor)).toBeNull();
  });

  test('the verdict step names the failing test and the suspect, which `status` and the next look read back', () => {
    const red = parseLine(formatLine({ verdict: 'red', base: 'a'.repeat(40), head: 'b'.repeat(40), suspects: ['#5693', '#5695'], failing: 'tests/inbox-structure.test.ts' }, '2 failing, 9 not reached'));
    expect(red).toEqual({ verdict: 'red', base: 'a'.repeat(10), head: 'b'.repeat(10), suspects: ['#5693', '#5695'], failing: 'tests/inbox-structure.test.ts' });
    expect(parseLine('look: none')).toBeNull();
  });
});

/**
 * A fast, report-only look at main after every merge, and at a fork's pull request.
 *
 *   bun run scripts/main-look.ts run [--base <ref>] [--head <ref>]   one look (CI; by hand on any range, no comments)
 *   bun run scripts/main-look.ts status [count]                       the last looks on main, from GitHub's API
 *
 * How it works:
 *  1. Range: from the newest commit a look or a heavy run ended green on to HEAD (a fork PR: its merge base), so nothing slips between looks.
 *  2. A range of docs and website files only gets the tree-wide guards alone: it cannot break types or tests.
 *  3. Queue, most relevant first: type checks of the projects the change reaches, the guards, then the tests the map gives the changed files.
 *  4. Runs the queue on every core until the budget (LOOK_BUDGET_S); what it did not reach is listed, never dropped silently.
 *  5. A test that fails is run again at once: passing then makes it "unsteady", failing again makes the look red.
 *  6. Suspect: for each failure, the merge in the range that touched the failing test, the files its output names, or what it imports.
 *  7. Report: the job summary, and the verdict as the name of the workflow's last step (`status` and the next look read it back).
 *  8. On main: one comment per failing test and suspect on its PR (or commit), found again by a hidden marker, edited when it passes again.
 *  9. It never fails its job, blocks, cancels or waits for anything; the release gate and heavy.yml never read it.
 * 10. Repository ties are the CONFIG block and the test map (scripts/ci-affected.ts); copy those two to use it elsewhere.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildGraph, changesBetween, closureOf, CORE_GUARDS, ownTests, plan, pushLight, testFiles, windowTests, type Change, type Graph } from './ci-affected';
import { domList, heavyFiles } from './ci-test-lane';

// ---------------------------------------------------------------------------
// CONFIG: this repository's names.

export const CONFIG = {
  workflow: 'main-look.yml',
  /** A heavy run that passed also counts as green: its workflow, and the job that is its verdict. Partial runs never count. */
  heavy: { workflow: 'heavy.yml', job: 'Heavy CI (all green)', partialTitle: 'Heavy (partial' },
  /** The tree-wide guards, run first on every look. */
  guards: [
    'tests/inbox-structure.test.ts', 'tests/inbox-api-table.test.ts', 'scripts/ci-test-lanes.test.ts', 'scripts/dom-test-allowlist.test.ts',
    'tests/agents-md-size.test.ts', 'scripts/ci-never-bottleneck.test.ts', ...CORE_GUARDS,
  ],
  /** The type checks: every `tsc --noEmit -p <tsconfig>` of the root typecheck script. */
  typecheckScript: 'typecheck',
  /** A change here can move every project's types. */
  typesAll: [/(^|\/)tsconfig[^/]*\.json$/, /^bun\.lock$/, /(^|\/)package\.json$/],
  budgetS: Number(process.env.LOOK_BUDGET_S || 300),
  /** One file never takes more than this. */
  fileCapS: 150,
  lookback: 60,
};

export const repoRoot = resolve(import.meta.dir, '..');
export const STEP_PREFIX = 'look: ';

// ---------------------------------------------------------------------------
// git and GitHub

const git = (args: string[]) => {
  const r = Bun.spawnSync(['git', ...args], { cwd: repoRoot });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().trim();
};
const isAncestor = (a: string, b: string) => Bun.spawnSync(['git', 'merge-base', '--is-ancestor', a, b], { cwd: repoRoot }).exitCode === 0;

type Api = (path: string, init?: { method: string; body: unknown }) => Promise<any>;
function github(env = process.env): Api {
  const repo = env.GITHUB_REPOSITORY || 'backnotprop/plannotator';
  return async (path, init) => {
    const url = `${env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}/${path}`;
    if (!env.GH_TOKEN) {
      // By hand: the gh CLI's own sign-in.
      const args = ['gh', 'api', `repos/${repo}/${path}`, ...(init ? ['-X', init.method, '--input', '-'] : [])];
      const r = Bun.spawnSync(args, { stdin: init ? Buffer.from(JSON.stringify(init.body)) : undefined });
      if (r.exitCode !== 0) throw new Error(`gh api ${path.split('?')[0]}: ${r.stderr.toString().trim()}`);
      return JSON.parse(r.stdout.toString() || 'null');
    }
    const res = await fetch(url, {
      method: init?.method ?? 'GET',
      body: init ? JSON.stringify(init.body) : undefined,
      headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`GitHub ${res.status} on ${path.split('?')[0]}`);
    return res.json();
  };
}

// ---------------------------------------------------------------------------
// The verdict line: the name of the workflow's last step.

export type Verdict = 'green' | 'red' | 'unsteady';
export type Line = { verdict: Verdict; base: string; head: string; suspects: string[] };
export const formatLine = (l: Line, extra: string) =>
  `${STEP_PREFIX}${l.verdict} ${l.base.slice(0, 10)}..${l.head.slice(0, 10)}${l.suspects.length ? ` | suspect ${l.suspects.join(',')}` : ''}${extra ? ` | ${extra}` : ''}`;
export function parseLine(name: string): Line | null {
  const m = /^look: (green|red|unsteady) ([0-9a-f]+)\.\.([0-9a-f]+)(?: \| suspect ([^|\s]+))?/.exec(name);
  return m ? { verdict: m[1] as Verdict, base: m[2]!, head: m[3]!, suspects: m[4] ? m[4].split(',') : [] } : null;
}

type Run = { id: number; head_sha: string; html_url: string; created_at: string; status: string; conclusion: string | null; display_title?: string };
type Look = { run: Run; line: Line | null };

async function looks(api: Api, count: number): Promise<Look[]> {
  const runs: Run[] = (await api(`actions/workflows/${CONFIG.workflow}/runs?branch=main&event=push&per_page=${count}`)).workflow_runs ?? [];
  return Promise.all(runs.map(async (run) => {
    if (run.status !== 'completed') return { run, line: null };
    const jobs = (await api(`actions/runs/${run.id}/jobs`)).jobs ?? [];
    const step = jobs.flatMap((j: any) => j.steps ?? []).find((s: any) => typeof s.name === 'string' && s.name.startsWith(STEP_PREFIX));
    return { run, line: step ? parseLine(step.name) : null };
  }));
}

/** The newest commit, an ancestor of head, that a look (green or unsteady) or a full heavy run ended green on. */
export function newestGreen(candidates: string[], head: string, ancestor = isAncestor): string | null {
  const ok = candidates.filter((c) => ancestor(c, head));
  return ok.find((c) => ok.every((o) => ancestor(o, c))) ?? null;
}

async function greenBase(api: Api, head: string, past: Look[]): Promise<string | null> {
  const lookGreens = past.filter((l) => l.line && l.line.verdict !== 'red').map((l) => l.run.head_sha);
  const heavy: Run[] = (await api(`actions/workflows/${CONFIG.heavy.workflow}/runs?branch=main&status=success&per_page=20`)).workflow_runs ?? [];
  const heavyGreens: string[] = [];
  for (const run of heavy.filter((r) => !(r.display_title ?? '').startsWith(CONFIG.heavy.partialTitle))) {
    const jobs = (await api(`actions/runs/${run.id}/jobs?per_page=100`)).jobs ?? [];
    if (jobs.some((j: any) => j.name === CONFIG.heavy.job && j.conclusion === 'success')) heavyGreens.push(run.head_sha);
  }
  return newestGreen([...new Set([...lookGreens, ...heavyGreens])].filter((s) => s !== head), head);
}

// ---------------------------------------------------------------------------
// The queue

export type Item = { kind: 'types' | 'guard' | 'test'; name: string; cmd: string[]; env?: Record<string, string>; why: string; file?: string };
export type Result = Item & { state: 'pass' | 'fail' | 'unsteady' | 'cut'; ms: number; out: string };

/** The type-check projects of the root script, with what each needs. */
export function typeProjects(): string[] {
  const script = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts[CONFIG.typecheckScript] as string;
  return [...script.matchAll(/tsc --noEmit -p (\S+)/g)].map((m) => m[1]!);
}

/** Every file that reaches one of the changed files (the reverse of imports and named paths). */
export function reaching(g: Graph, changed: string[]): Set<string> {
  const rev = new Map<string, string[]>();
  for (const [f, n] of Object.entries(g.graph)) for (const d of [...n.imports, ...n.refs, ...(n.vendored ? [n.vendored] : [])]) {
    const a = rev.get(d); if (a) a.push(f); else rev.set(d, [f]);
  }
  const seen = new Set(changed);
  const stack = [...changed];
  while (stack.length) for (const f of rev.get(stack.pop()!) ?? []) if (!seen.has(f)) { seen.add(f); stack.push(f); }
  return seen;
}

const depth = (a: string, b: string) => { const x = a.split('/'); const y = b.split('/'); let n = 0; while (n < x.length && x[n] === y[n]) n++; return n; };

export function queue(g: Graph, changes: Change[]): { items: Item[]; left: string[]; notes: string[] } {
  const notes: string[] = [];
  const dom = new Set(domList());
  const heavy = new Set(heavyFiles());
  const testCmd = (f: string) => (dom.has(f) ? { cmd: ['bun', 'test', '--isolate', f], env: { DOM_TESTS: '1' } } : { cmd: ['bun', 'test', f] });
  const guards: Item[] = CONFIG.guards.filter((f, i, a) => a.indexOf(f) === i && g.files.includes(f)).map((f) => ({ kind: 'guard', name: f, file: f, why: 'tree-wide guard', ...testCmd(f) }));
  if (changes.every((c) => pushLight(c.path))) {
    notes.push('docs and website only: the guards alone (no types or app tests can change)');
    return { items: guards, left: [], notes };
  }
  const paths = changes.map((c) => c.path);
  const reach = reaching(g, paths);
  const all = paths.some((p) => CONFIG.typesAll.some((r) => r.test(p)));
  const types: Item[] = typeProjects()
    .filter((p) => { const dir = dirname(p) === '.' ? '' : `${dirname(p)}/`; return all || [...reach].some((f) => f.startsWith(dir) && /\.(ts|tsx|mts|cts)$/.test(f)); })
    .map((p) => ({ kind: 'types', name: `types ${p}`, cmd: ['node_modules/.bin/tsc', '--noEmit', '-p', p], why: all ? 'a manifest or tsconfig changed' : 'reaches a changed file' }));

  const tests = testFiles(g);
  const p = plan(g, { changes, docsOnly: false });
  const ordered: { f: string; why: string }[] = [];
  for (const o of ownTests(g, changes, tests, p.tests)) ordered.push({ f: o.path, why: `${o.why} (${o.via})` });
  const win = windowTests(g, changes, tests);
  for (const f of win?.tests ?? []) ordered.push({ f, why: `window test (${win!.trigger})` });
  if (p.mode === 'all') notes.push(`the map cannot narrow this range (${p.reasons[0]}): only the tests nearest the changed files run`);
  else {
    const near = (t: string) => Math.max(...paths.map((c) => depth(t, c)));
    for (const t of p.tests.filter((t) => t.why === 'changed' || t.why === 'reached').sort((a, b) => near(b.path) - near(a.path) || a.path.localeCompare(b.path))) {
      ordered.push({ f: t.path, why: `reaches ${t.via ?? t.path}` });
    }
  }
  const seen = new Set(guards.map((i) => i.name));
  const left: string[] = [];
  const testItems: Item[] = [];
  for (const { f, why } of ordered) {
    if (seen.has(f)) continue;
    seen.add(f);
    if (heavy.has(f)) { left.push(`${f} (a heavy-lane file: heavy.yml)`); continue; }
    testItems.push({ kind: 'test', name: f, file: f, why, ...testCmd(f) });
  }
  // The projects that hold a changed file first; then one type check per two tests, so a wide type change cannot starve the tests.
  const own = (t: Item) => paths.some((c) => c.startsWith(`${dirname(t.cmd[3]!)}/`));
  types.sort((a, b) => Number(own(b)) - Number(own(a)));
  const items: Item[] = [...guards];
  while (types.length || testItems.length) items.push(...types.splice(0, 1), ...testItems.splice(0, 2));
  return { items, left, notes };
}

async function exec(item: Item, ms: number): Promise<{ ok: boolean; out: string; cut: boolean }> {
  const child = Bun.spawn(item.cmd, { cwd: repoRoot, env: { ...process.env, ...item.env }, stdout: 'pipe', stderr: 'pipe' });
  let cut = false;
  const timer = setTimeout(() => { cut = true; child.kill('SIGKILL'); }, Math.max(ms, 1));
  const text = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  await child.exited;
  clearTimeout(timer);
  // A process the test left behind can hold the pipes open: its output waits 5 s at most.
  const [out, err] = (await Promise.race([text, Bun.sleep(5_000).then(() => ['', '(output still open 5 s after the test ended)'])])) as string[];
  return { ok: !cut && child.exitCode === 0, out: `${out}\n${err}`.slice(-20_000), cut };
}

/** Runs the items, most relevant first, on `slots` at once, until the deadline. A failing test runs again at once. */
export async function runQueue(items: Item[], deadline: number, slots: number, run = exec): Promise<{ results: Result[]; notReached: Item[] }> {
  const results: Result[] = [];
  const todo = [...items];
  const worker = async () => {
    for (let item = todo.shift(); item; item = todo.shift()) {
      const left = deadline - Date.now();
      if (left < 5_000) { todo.unshift(item); return; }
      const t0 = Date.now();
      const first = await run(item, Math.min(left, CONFIG.fileCapS * 1000));
      let state: Result['state'] = first.ok ? 'pass' : first.cut ? 'cut' : 'fail';
      if (state === 'fail' && item.kind !== 'types') {
        const again = await run(item, Math.min(Math.max(deadline - Date.now(), 1), CONFIG.fileCapS * 1000));
        if (again.ok) state = 'unsteady';
      }
      results.push({ ...item, state, ms: Date.now() - t0, out: first.out });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, slots) }, worker));
  return { results, notReached: todo };
}

// ---------------------------------------------------------------------------
// Suspects

export type Commit = { sha: string; subject: string; pr: number | null; files: string[] };
export const prOf = (subject: string) => Number(/Merge pull request #(\d+)/.exec(subject)?.[1] ?? /\(#(\d+)\)\s*$/.exec(subject)?.[1]) || null;

function commitsIn(base: string, head: string): Commit[] {
  const out = git(['log', '--first-parent', '--format=%H%x09%s', `${base}..${head}`]);
  return out.split('\n').filter(Boolean).map((l) => {
    const [sha, subject = ''] = l.split('\t') as [string, string];
    return { sha, subject, pr: prOf(subject), files: git(['diff', '--name-only', `${sha}^1`, sha]).split('\n').filter(Boolean) };
  });
}

/** The likeliest commit for a failure: it changed the failing file, a file the failure names, or what the failing file imports; the newest wins a tie. */
export function suspectOf(r: Pick<Result, 'file' | 'out'>, commits: Commit[], reach: Set<string>): Commit | null {
  let best: Commit | null = null;
  let top = 0;
  for (const c of commits) {
    let s = 0;
    for (const f of c.files) {
      if (f === r.file) s += 100;
      else if (r.out.includes(f)) s += 10;
      else if (reach.has(f)) s += 1;
    }
    if (s > top) { top = s; best = c; }
  }
  return best;
}

const ref = (c: Commit) => (c.pr ? `#${c.pr}` : c.sha.slice(0, 10));

// ---------------------------------------------------------------------------
// Comments: one per failing test and suspect, found again by its marker.

const MARK = (test: string, sha: string) => `<!-- main-look test=${test} suspect=${sha} -->`;
const noMention = (s: string) => s.replace(/@/g, '@​');
const tail = (s: string, n: number) => s.trim().split('\n').slice(-n).join('\n').replace(/```/g, "'''");

async function commentsOn(api: Api, target: string): Promise<{ id: number; body: string }[]> {
  return (await api(`${target}/comments?per_page=100`)) ?? [];
}
const targetOf = (c: { pr: number | null; sha: string }) => (c.pr ? `issues/${c.pr}` : `commits/${c.sha}`);
const editPath = (c: { pr: number | null }, id: number) => (c.pr ? `issues/comments/${id}` : `comments/${id}`);

export async function comment(api: Api, fails: { r: Result; c: Commit }[], passed: Set<string>, past: Look[], head: string, runUrl: string, log: string[]) {
  for (const { r, c } of fails) {
    const body = noMention(`${MARK(r.name, c.sha)}\n**The look at main finds \`${r.name}\` failing**, and this merge is the likeliest cause (it changed what the test reads). Seen at ${head.slice(0, 10)}: ${runUrl}\n\n\`\`\`\n${tail(r.out, 25)}\n\`\`\`\nThis comment is edited when a later look passes it. Report only: nothing waits on it.`);
    try {
      const existing = (await commentsOn(api, targetOf(c))).find((x) => x.body.includes(MARK(r.name, c.sha)));
      if (existing) await api(editPath(c, existing.id), { method: 'PATCH', body: { body } });
      else await api(`${targetOf(c)}/comments`, { method: 'POST', body: { body } });
      log.push(`commented on ${ref(c)} for ${r.name}`);
    } catch (e) { log.push(`could not comment on ${ref(c)}: ${(e as Error).message}`); }
  }
  // Edit the comments of earlier red looks whose test passed in this one.
  // The red looks since the last one that was not red (newest first).
  const since = past.filter((l) => l.line).findIndex((l) => l.line!.verdict !== 'red');
  const reds = past.filter((l) => l.line).slice(0, since < 0 ? undefined : since);
  const suspects = new Set(reds.flatMap((l) => l.line!.suspects));
  for (const s of suspects) {
    const c = s.startsWith('#') ? { pr: Number(s.slice(1)), sha: '' } : { pr: null, sha: s };
    try {
      for (const x of await commentsOn(api, targetOf(c))) {
        const m = /<!-- main-look test=(\S+) suspect=\S+ -->/.exec(x.body);
        if (!m || !passed.has(m[1]!) || x.body.includes('**Passing again**')) continue;
        await api(editPath(c, x.id), { method: 'PATCH', body: { body: noMention(`${m[0]}\n**Passing again**: the look at ${head.slice(0, 10)} passes \`${m[1]}\` (${runUrl}). It was red earlier; nothing to do.`) } });
        log.push(`marked ${s} passing again for ${m[1]}`);
      }
    } catch (e) { log.push(`could not read the comments on ${s}: ${(e as Error).message}`); }
  }
}

// ---------------------------------------------------------------------------
// One look

async function look(args: string[]) {
  const t0 = Date.now();
  const deadline = t0 + CONFIG.budgetS * 1000;
  // Whatever hangs, the look ends itself 2 minutes past its budget, well inside the job's 10, and says so (no verdict: the range stays).
  setTimeout(() => {
    const msg = `The look stopped itself ${CONFIG.budgetS + 120} s in: something hung (a test or a git read). No verdict; the next look covers this range again.`;
    console.log(msg);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${msg}\n`);
    process.exit(0);
  }, (CONFIG.budgetS + 120) * 1000).unref();
  const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const env = process.env;
  const onMain = env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main' && !opt('--base');
  const head = git(['rev-parse', opt('--head') ?? 'HEAD']);
  const api = github();
  const summary: string[] = [];
  let past: Look[] = [];
  let base = opt('--base') ? git(['rev-parse', opt('--base')!]) : null;
  if (!base && env.GITHUB_EVENT_NAME === 'pull_request') base = git(['rev-parse', `${head}^1`]);
  if (!base) {
    try { past = await looks(api, CONFIG.lookback); base = await greenBase(api, head, past); } catch (e) { summary.push(`Could not read earlier looks: ${(e as Error).message}`); }
    if (!base) { base = git(['rev-parse', `${head}~1`]); summary.push('No green look or heavy run found in reach: this look covers the last merge only.'); }
  }
  const changes = changesBetween(base, head);
  const commits = env.GITHUB_EVENT_NAME === 'pull_request' ? [] : commitsIn(base, head);
  const g = buildGraph();
  const { items, left, notes } = queue(g, changes);
  const slots = Number(env.LOOK_SLOTS) || availableParallelism();
  const { results, notReached } = await runQueue(items, deadline, slots);

  const failed = results.filter((r) => r.state === 'fail');
  const unsteady = results.filter((r) => r.state === 'unsteady');
  const cut = results.filter((r) => r.state === 'cut');
  const fails = failed.map((r) => {
    const reach = r.file ? closureOf(g, [r.file]) : reaching(g, []);
    if (r.kind === 'types') for (const f of changes.map((c) => c.path)) reach.add(f);
    return { r, c: suspectOf(r, commits, reach) };
  });
  const verdict: Verdict = failed.length ? 'red' : unsteady.length ? 'unsteady' : 'green';
  const suspects = [...new Set(fails.flatMap(({ c }) => (c ? [ref(c)] : [])))];
  const extra = [failed.length && `${failed.length} failing`, unsteady.length && `${unsteady.length} unsteady`, (notReached.length + cut.length) && `${notReached.length + cut.length} not reached`].filter(Boolean).join(', ');
  const line = formatLine({ verdict, base, head, suspects }, extra);

  const runUrl = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : 'a local run';
  const log: string[] = [];
  if (onMain && env.GH_TOKEN) {
    const passed = new Set(results.filter((r) => r.state === 'pass' || r.state === 'unsteady').map((r) => r.name));
    await comment(api, fails.filter((f): f is { r: Result; c: Commit } => !!f.c), passed, past, head, runUrl, log);
  }

  const s = (ms: number) => `${Math.round(ms / 1000)} s`;
  const md: string[] = [`### ${verdict === 'red' ? 'Red' : verdict === 'unsteady' ? 'Green, with unsteady tests' : 'Green'}: ${base.slice(0, 10)}..${head.slice(0, 10)} in ${s(Date.now() - t0)}`, '', ...summary, ...notes.map((n) => `- ${n}`)];
  md.push(`Ran ${results.length} of ${items.length} checks (${results.filter((r) => r.kind === 'types').length} type checks, ${results.filter((r) => r.kind !== 'types').length} test files) on ${slots} cores.`);
  for (const { r, c } of fails) md.push('', `**Failing: \`${r.name}\`** (${r.why}). Likeliest: ${c ? `${ref(c)} ${c.subject} (${c.sha.slice(0, 10)})` : 'no merge in the range touched what it reads'}`, '```', tail(r.out, 40), '```');
  for (const r of unsteady) md.push(`- Unsteady (failed, then passed at once): \`${r.name}\``);
  if (commits.length) md.push('', `Merges in the range (${commits.length}):`, ...commits.slice(0, 60).map((c) => `- ${c.sha.slice(0, 10)} ${c.subject}`));
  const missed = [...cut.map((r) => `${r.name} (stopped at the time limit)`), ...notReached.map((i) => i.name), ...left];
  if (missed.length) md.push('', `Not reached in ${CONFIG.budgetS} s (${missed.length}; heavy.yml runs them):`, ...missed.slice(0, 80).map((m) => `- ${m}`));
  md.push('', 'Browser specs: none here (they need the compiled app, more than this look has); heavy.yml runs them.');
  md.push(...log.map((l) => `- ${l}`));
  console.log(md.join('\n'));
  console.log(`\n${line}`);
  console.log(`MAIN_LOOK_TIMES ${JSON.stringify(results.map((r) => [r.name, r.state, r.ms]))}`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${md.join('\n')}\n`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `line=${line.replace(/\n/g, ' ')}\n`);
}

async function status(count: number) {
  for (const l of await looks(github(), count)) {
    const when = l.run.created_at.replace('T', ' ').slice(0, 16);
    console.log(`${when}  ${l.run.head_sha.slice(0, 10)}  ${l.line ? l.line.verdict.padEnd(8) : (l.run.conclusion ?? l.run.status).padEnd(8)}  ${l.line ? `${l.line.base}..${l.line.head}${l.line.suspects.length ? `  suspect ${l.line.suspects.join(', ')}` : ''}` : ''}  ${l.run.html_url}`);
  }
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'run') await look(rest);
    else if (cmd === 'status') await status(Number(rest[0]) || 15);
    else { console.error('usage: bun run scripts/main-look.ts run [--base <ref>] [--head <ref>] | status [count]'); process.exit(2); }
  } catch (e) {
    // Report only: a look that cannot finish says so and still never fails its job.
    console.log(`The look could not finish: ${(e as Error).stack ?? e}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `The look could not finish: ${(e as Error).message}\n`);
  }
  // A process a test left behind can keep Bun alive after the report: the look is done.
  process.exit(0);
}

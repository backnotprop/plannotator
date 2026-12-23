/**
 * `inbox approvals check`: what a change (`base..head`) does to what the person said yes to
 * (docs/agent-guides/inbox-approvals.md). Three answers, from git alone:
 *  - the screens it touches, and the standing approvals that name them;
 *  - the screens it changes that no yes of its own covers;
 *  - approved things it takes back: lines an approved change added that are gone, and not merely moved.
 * The repository says which files draw which screen (`.product/screens.json`); a window file it does not name is
 * said aloud, never passed over. Screens are not compared as pictures.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { standingApprovals, type InboxApproval } from "@plannotator/core/inbox-approvals";

export interface ScreensMap {
  /** Files that draw something a person sees; one of these that no screen names is reported. */
  watched: string[];
  /** Files every screen uses: a change there touches them all. */
  shared: string[];
  screens: Record<string, string[]>;
}

export const SCREENS_FILE = ".product/screens.json";
/** A removal smaller than this is a tidy-up, not a take-back. */
const TAKEN_LINES = 3;

export function readScreensMap(cwd: string): ScreensMap | null {
  try {
    const raw = JSON.parse(readFileSync(join(cwd, SCREENS_FILE), "utf8")) as Partial<ScreensMap>;
    return { watched: raw.watched ?? [], shared: raw.shared ?? [], screens: raw.screens ?? {} };
  } catch {
    return null;
  }
}

export function git(cwd: string, ...args: string[]): string {
  const run = spawnSync("git", ["-c", "core.quotepath=off", ...args], { cwd, env: process.env, windowsHide: true, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${(run.stderr || "failed").trim()}`);
  return run.stdout;
}

const tried = (cwd: string, ...args: string[]): string | null => {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
};

const lines = (text: string | null) => (text ?? "").split("\n").filter(Boolean);
const isTest = (file: string) => /(^|\/)(tests?|fixtures)\/|\.(test|spec|scenarios)\.[a-z]+$/.test(file);
const matches = (file: string, globs: readonly string[]) => globs.some((g) => new Bun.Glob(g).match(file));

export function screensOf(files: readonly string[], map: ScreensMap): { screens: string[]; unknown: string[] } {
  const screens = new Set<string>();
  const unknown: string[] = [];
  for (const file of files) {
    if (isTest(file)) continue;
    if (matches(file, map.shared)) {
      for (const name of Object.keys(map.screens)) screens.add(name);
      continue;
    }
    const named = Object.keys(map.screens).filter((name) => matches(file, map.screens[name]!));
    named.forEach((name) => screens.add(name));
    if (!named.length && matches(file, map.watched)) unknown.push(file);
  }
  return { screens: [...screens].sort(), unknown };
}

/** Each pull request merged into `ref`, by number: its merge commit. */
function merges(cwd: string, ref: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of lines(tried(cwd, "log", "--merges", "--format=%H %s", ref))) {
    const found = /^([0-9a-f]+) Merge pull request #(\d+) /.exec(line);
    if (found && !out.has(Number(found[2]))) out.set(Number(found[2]), found[1]!);
  }
  return out;
}

/** The commits a commit brought in: a merge's side, else itself. */
function broughtBy(cwd: string, commit: string): string[] {
  const full = tried(cwd, "rev-parse", "--verify", "-q", `${commit}^{commit}`)?.trim();
  if (!full) return [];
  const second = tried(cwd, "rev-parse", "--verify", "-q", `${full}^2`)?.trim();
  return second ? [full, ...lines(tried(cwd, "rev-list", `${full}^1..${second}`))] : [full];
}

/** This repository as `owner/name`, from its origin; null when it has none. */
export function repoOf(cwd: string): string | null {
  return /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?\s*$/.exec(tried(cwd, "remote", "get-url", "origin") ?? "")?.[1]?.toLowerCase() ?? null;
}

/** A pull request of another repository says nothing about this one, whatever its number. */
export const ofRepo = (pull: string, repo: string | null): boolean => {
  const named = /([\w.-]+\/[\w.-]+?)(?:[#!]|\/pull\/|\/-\/merge_requests\/)\d+\/?$/.exec(pull)?.[1]?.toLowerCase();
  return !repo || !named || named === repo;
};

const numberOf = (pull: string) => Number(/(?:[#!]|\/pull\/|\/merge_requests\/)(\d+)\/?$/.exec(pull)?.[1] ?? NaN);

/** One git answer per commit: a long record names the same commits hundreds of times. */
function once<T>(ask: (commit: string) => T): (commit: string) => T {
  const known = new Map<string, T>();
  return (commit) => {
    let answer = known.get(commit);
    if (answer === undefined) known.set(commit, (answer = ask(commit)));
    return answer;
  };
}

export interface Built {
  approval: InboxApproval;
  /** Every commit that made it, that this repository has. */
  commits: Set<string>;
  screens: string[];
}

/** What git knows of each approval: the commits that made it, and the screens they (or the record) name. */
export function builtApprovals(cwd: string, head: string, approvals: readonly InboxApproval[], map: ScreensMap): Built[] {
  const merged = merges(cwd, head);
  const repo = repoOf(cwd);
  const filesOf = once((commit) => lines(tried(cwd, "diff", "--name-only", `${commit}^1`, commit)));
  const brought = once((commit) => broughtBy(cwd, commit));
  const screensAt = once((commit) => screensOf(filesOf(commit), map).screens);
  return approvals.map((approval) => {
    // Named commits first; a thread's pull requests stand for an entry that names none.
    const tips = approval.commits.length ? approval.commits : approval.pulls.flatMap((p) => (ofRepo(p, repo) ? (merged.get(numberOf(p)) ?? []) : []));
    const commits = new Set(tips.flatMap(brought));
    const derived = approval.screens.length ? approval.screens : commits.size ? [...new Set(tips.flatMap(screensAt))].sort() : [];
    return { approval, commits, screens: derived };
  });
}

/** `-a,b` of each hunk: the lines of the base file this change removes, and every line it adds anywhere. */
function removedLines(cwd: string, base: string, head: string, file: string): { at: number[]; texts: string[]; added: string[] } {
  const at: number[] = [];
  const texts: string[] = [];
  const added: string[] = [];
  for (const line of (tried(cwd, "diff", "-U0", "--no-renames", base, head, "--", file) ?? "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? /.exec(line);
    if (hunk) for (let i = 0, n = hunk[2] === undefined ? 1 : Number(hunk[2]); i < n; i++) at.push(Number(hunk[1]) + i);
    else if (line.startsWith("+") && !line.startsWith("+++")) added.push(line.slice(1).trim());
    else if (line.startsWith("-") && !line.startsWith("---")) texts.push(line.slice(1).trim());
  }
  return { at, texts, added };
}

export interface TakenBack {
  approval: InboxApproval;
  /** `gone`: the first of those lines, so a reader can tell an edit from a removal. */
  files: { file: string; lines: number; gone: string[] }[];
}

export interface ApprovalCheck {
  screens: string[];
  unknown: string[];
  /** Standing approvals that name a touched screen, newest first. */
  named: InboxApproval[];
  /** Touched screens with no yes among the approvals this change builds. */
  uncovered: string[];
  takenBack: TakenBack[];
  addedTo: AddedTo[];
}

/** An approved line that only gained words. Not a take-back, but what it gained can hide it. */
export interface AddedTo {
  approval: InboxApproval;
  file: string;
  was: string;
  now: string;
}

const words = (text: string): string[] => text.match(/[\w-]+|[^\s\w-]/g) ?? [];
/** `now` still has every word of `was`, in order. A short or much longer line proves nothing. */
function grewFrom(was: string, now: string): boolean {
  const old = words(was);
  const next = words(now);
  if (old.length < 6 || next.length > old.length * 2) return false;
  let at = 0;
  for (const word of next) if (word === old[at]) at++;
  return at === old.length;
}

/** Who last wrote each line of a file at a commit. */
function blamed(cwd: string, commit: string, file: string): Map<number, { commit: string; text: string }> {
  const owner = new Map<number, { commit: string; text: string }>();
  let by = "";
  let line = 0;
  for (const row of (tried(cwd, "blame", "--line-porcelain", commit, "--", file) ?? "").split("\n")) {
    const header = /^([0-9a-f]{40}) \d+ (\d+)/.exec(row);
    if (header) [by, line] = [header[1]!, Number(header[2])];
    else if (row.startsWith("\t")) owner.set(line, { commit: by, text: row.slice(1).trim() });
  }
  return owner;
}

/**
 * Lines an approved change added that a later one removed, and that are not back at `head`. Walked one change at a
 * time along `from..head`: a screen approved and taken out again between two releases shows in neither end.
 */
function takenBack(cwd: string, from: string, head: string, built: readonly Built[], map: ScreensMap): { takenBack: TakenBack[]; addedTo: AddedTo[] } {
  const known = built.filter((b) => b.commits.size);
  if (!known.length) return { takenBack: [], addedTo: [] };
  const drawn = (f: string) => !isTest(f) && (matches(f, map.watched) || matches(f, map.shared));
  const steps = lines(git(cwd, "rev-list", "--first-parent", "--reverse", `${from}..${head}`))
    .map((step) => ({ step, files: lines(tried(cwd, "diff", "--name-only", "--no-renames", `${step}^1`, step)).filter(drawn) }))
    .filter((s) => s.files.length);
  if (!steps.length) return { takenBack: [], addedTo: [] };
  // Only an approved commit that touched a file this change touches can lose lines here: one question to git finds them.
  const touching = new Set(lines(tried(cwd, "log", "--full-history", "--format=%H", "--no-renames", head, "--", ...new Set(steps.flatMap((s) => s.files)))));
  const changedBy = once((c) => lines(tried(cwd, "diff-tree", "-r", "--no-commit-id", "--name-only", "--no-renames", c)));
  const touched = known.map((b) => ({ ...b, files: new Set([...b.commits].filter((c) => touching.has(c)).flatMap(changedBy)) })).filter((b) => b.files.size);
  const linesAt = (commit: string) => once((file) => new Set((tried(cwd, "show", `${commit}:${file}`) ?? "").split("\n").map((l) => l.trim())));
  const headLines = linesAt(head);
  const fromLines = linesAt(from);
  // A release cut off main's line can already lack what a step on main removes: that step takes nothing from it.
  const inRange = new Set(lines(git(cwd, "rev-list", `${from}..${head}`)));
  const added = new Set((tried(cwd, "diff", "-U0", "--no-renames", from, head) ?? "").split("\n").flatMap((l) => (l.startsWith("+") && !l.startsWith("+++") ? [l.slice(1).trim()] : [])));

  /** What the approved commits added: a step that removes none of it needs no blame. */
  const theirLines = new Set<string>();
  for (const c of new Set(touched.flatMap((b) => [...b.commits].filter((c) => touching.has(c))))) {
    for (const l of (tried(cwd, "diff-tree", "-r", "-p", "-U0", "--no-commit-id", "--no-renames", c) ?? "").split("\n")) if (l.startsWith("+")) theirLines.add(l.slice(1).trim());
  }
  /** Braces, blank lines and comments say nothing about what a screen shows. */
  const says = (text: string) => !/^(\/\/|\/\*|\*|\{\/\*)/.test(text) && text.replace(/[^A-Za-z0-9]/g, "").length > 3;

  const newLines = new Map<string, string[]>();
  const grownInto = (file: string, was: string) => {
    let now = newLines.get(file);
    if (!now) newLines.set(file, (now = removedLines(cwd, from, head, file).added));
    return now.find((line) => grewFrom(was, line));
  };
  const found = new Map<string, { approval: InboxApproval; files: Map<string, Set<string>> }>();
  const grown = new Map<string, AddedTo>();
  for (const { step, files: changed } of steps) {
    const files = changed.filter((f) => touched.some((b) => b.files.has(f)));
    if (!files.length) continue;
    const removals = files.map((file) => ({ file, ...removedLines(cwd, `${step}^1`, step, file) }));
    const moved = new Set(removals.flatMap((r) => r.added));
    for (const { file, at, texts } of removals) {
      if (!texts.some((t) => says(t) && theirLines.has(t) && !moved.has(t) && !added.has(t) && !headLines(file).has(t))) continue;
      const owner = blamed(cwd, `${step}^1`, file);
      for (const { approval, commits, files: theirs } of touched) {
        // The change that built it rewrites nothing of its own.
        if (!theirs.has(file) || commits.has(step)) continue;
        for (const n of at) {
          const was = owner.get(n);
          if (!was || !commits.has(was.commit) || !says(was.text)) continue;
          if (moved.has(was.text) || added.has(was.text) || headLines(file).has(was.text)) continue;
          if (!inRange.has(was.commit) && !fromLines(file).has(was.text)) continue;
          const now = grownInto(file, was.text);
          if (now) {
            grown.set(`${approval.id}\n${file}\n${was.text}`, { approval, file, was: was.text.slice(0, 120), now: now.slice(0, 160) });
            continue;
          }
          const entry = found.get(approval.id) ?? { approval, files: new Map<string, Set<string>>() };
          entry.files.set(file, (entry.files.get(file) ?? new Set()).add(was.text));
          found.set(approval.id, entry);
        }
      }
    }
  }
  const gone = [...found.values()]
    .map(({ approval, files }) => ({ approval, files: [...files].map(([file, gone]) => ({ file, lines: gone.size, gone: [...gone].slice(0, 3).map((l) => l.slice(0, 120)) })) }))
    .filter((t) => t.files.reduce((n, f) => n + f.lines, 0) >= TAKEN_LINES);
  return { takenBack: gone, addedTo: [...grown.values()] };
}

export function checkChange(cwd: string, base: string, head: string, approvals: readonly InboxApproval[], map: ScreensMap): ApprovalCheck {
  // What the change itself does, not what the base gained since it left.
  const from = tried(cwd, "merge-base", base, head)?.trim() || base;
  const changed = lines(git(cwd, "diff", "--name-only", "--no-renames", from, head));
  const { screens, unknown } = screensOf(changed, map);
  const built = builtApprovals(cwd, head, standingApprovals(approvals), map);
  const named = built.filter((b) => b.screens.some((s) => screens.includes(s)));

  const own = new Set(lines(git(cwd, "rev-list", `${from}..${head}`)));
  const covered = new Set(built.filter((b) => [...b.commits].some((c) => own.has(c))).flatMap((b) => b.screens));

  const taken = takenBack(cwd, from, head, built, map);
  return {
    screens,
    unknown,
    named: named.map((b) => b.approval).sort((a, b) => b.at.localeCompare(a.at)),
    uncovered: screens.filter((s) => !covered.has(s)),
    ...taken,
  };
}

/** The two ends of what is asked about: a range, one commit, or a pull request (merged here, or fetched). */
export function changeEnds(cwd: string, ask: { range?: string; commit?: string; pr?: number }): { base: string; head: string } {
  const main = tried(cwd, "rev-parse", "--abbrev-ref", "origin/HEAD")?.trim() || "origin/main";
  if (ask.range) {
    const found = /^(.+?)\.\.\.?(.*)$/.exec(ask.range);
    if (!found) throw new Error("--range takes <base>..<head>.");
    return { base: found[1]!, head: found[2] || "HEAD" };
  }
  if (ask.commit) return { base: `${ask.commit}^1`, head: ask.commit };
  const merged = merges(cwd, main).get(ask.pr!) ?? merges(cwd, "HEAD").get(ask.pr!);
  if (merged) return { base: `${merged}^1`, head: merged };
  git(cwd, "fetch", "-q", "origin", `pull/${ask.pr}/head`);
  return { base: main, head: git(cwd, "rev-parse", "FETCH_HEAD").trim() };
}

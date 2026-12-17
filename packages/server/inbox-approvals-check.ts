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
  const run = spawnSync("git", ["-c", "core.quotepath=off", ...args], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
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

const numberOf = (pull: string) => Number(/[#!](\d+)$|\/pull\/(\d+)/.exec(pull)?.slice(1).find(Boolean) ?? NaN);

export interface Built {
  approval: InboxApproval;
  /** Every commit that made it, that this repository has. */
  commits: Set<string>;
  screens: string[];
}

/** What git knows of each approval: the commits that made it, and the screens they (or the record) name. */
export function builtApprovals(cwd: string, head: string, approvals: readonly InboxApproval[], map: ScreensMap): Built[] {
  const merged = merges(cwd, head);
  const files = new Map<string, string[]>();
  const filesOf = (commit: string) => {
    let known = files.get(commit);
    if (!known) files.set(commit, (known = lines(tried(cwd, "diff", "--name-only", `${commit}^1`, commit))));
    return known;
  };
  return approvals.map((approval) => {
    // Named commits first; a thread's pull requests stand for an entry that names none.
    const tips = approval.commits.length ? approval.commits : approval.pulls.flatMap((p) => merged.get(numberOf(p)) ?? []);
    const commits = new Set(tips.flatMap((c) => broughtBy(cwd, c)));
    const derived = approval.screens.length ? approval.screens : screensOf(tips.flatMap((c) => (commits.size ? filesOf(c) : [])), map).screens;
    return { approval, commits, screens: derived };
  });
}

/** `-a,b` of each hunk: the lines of the base file this change removes, and every line it adds anywhere. */
function removedLines(cwd: string, base: string, head: string, file: string): { at: number[]; added: string[] } {
  const at: number[] = [];
  const added: string[] = [];
  for (const line of (tried(cwd, "diff", "-U0", "--no-renames", base, head, "--", file) ?? "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? /.exec(line);
    if (hunk) for (let i = 0, n = hunk[2] === undefined ? 1 : Number(hunk[2]); i < n; i++) at.push(Number(hunk[1]) + i);
    else if (line.startsWith("+") && !line.startsWith("+++")) added.push(line.slice(1).trim());
  }
  return { at, added };
}

export interface TakenBack {
  approval: InboxApproval;
  files: { file: string; lines: number }[];
}

export interface ApprovalCheck {
  screens: string[];
  unknown: string[];
  /** Standing approvals that name a touched screen, newest first. */
  named: InboxApproval[];
  /** Touched screens with no yes among the approvals this change builds. */
  uncovered: string[];
  takenBack: TakenBack[];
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

  // Lines an approved commit added, removed here and not found again anywhere the change adds.
  const older = built.filter((b) => b.commits.size && ![...b.commits].some((c) => own.has(c)));
  const drawn = changed.filter((f) => !isTest(f) && (matches(f, map.watched) || matches(f, map.shared)));
  const removals = drawn.map((file) => ({ file, ...removedLines(cwd, from, head, file) }));
  const reappear = new Set(removals.flatMap((r) => r.added));
  const taken = new Map<string, TakenBack>();
  for (const { file, at } of removals) {
    if (!at.length || !older.length) continue;
    const owner = new Map<number, { commit: string; text: string }>();
    let commit = "";
    let line = 0;
    for (const row of (tried(cwd, "blame", "--line-porcelain", from, "--", file) ?? "").split("\n")) {
      const header = /^([0-9a-f]{40}) \d+ (\d+)/.exec(row);
      if (header) [commit, line] = [header[1]!, Number(header[2])];
      else if (row.startsWith("\t")) owner.set(line, { commit, text: row.slice(1).trim() });
    }
    for (const { approval, commits } of older) {
      const gone = at.filter((n) => {
        const was = owner.get(n);
        // Braces and blank lines say nothing about what a screen shows.
        return !!was && commits.has(was.commit) && was.text.replace(/[^A-Za-z0-9]/g, "").length > 3 && !reappear.has(was.text);
      }).length;
      if (!gone) continue;
      const entry = taken.get(approval.id) ?? { approval, files: [] };
      entry.files.push({ file, lines: gone });
      taken.set(approval.id, entry);
    }
  }
  return {
    screens,
    unknown,
    named: named.map((b) => b.approval).sort((a, b) => b.at.localeCompare(a.at)),
    uncovered: screens.filter((s) => !covered.has(s)),
    takenBack: [...taken.values()].filter((t) => t.files.reduce((n, f) => n + f.lines, 0) >= TAKEN_LINES),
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

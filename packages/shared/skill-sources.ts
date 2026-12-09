/**
 * Which skill sources a review may read, as one pure policy, shared by every
 * harness's server (Bun and Pi).
 *
 * `sourcesFor` decides which kinds of source a review reads, and in what
 * order; the loader (review-skill-loader.ts) only reads that list. Which
 * plugins count stays in plugin-skills.ts. No disk I/O here, so the policy is
 * checked by table tests alone.
 *
 * Every subject reads the person's own skills (global roots, then
 * user-installed plugins). A local review also reads the repository's skills
 * from its working tree, ahead of the person's own: the person wrote those
 * changes, so there is no one to distrust, and a team's skill for this
 * repository is the more specific one. A pull request reads no repository
 * skills yet; it will read them from its base branch, never from the branch
 * under review, so a pull request cannot change its own reviewer (#3727).
 * See docs/custom-reviews.md.
 */

/** The harness a skill belongs to. An unknown root reads as "universal" in the UI. */
export type SkillRoot = "claude" | "codex" | "universal" | "opencode" | "gemini" | "qwen";

/**
 * What a review is looking at. The kind decides which repository skills a
 * review may trust, so a new kind is a compile error in `sourcesFor`.
 */
export type ReviewSubject =
  /** The person's own changes in `repo`: its working tree is theirs to trust. */
  | { kind: "local"; repo: string }
  /**
   * A pull request or remote branch in `repo`. Skills may come only from
   * `base`, the branch it merges into (`origin/main`), so a pull request cannot
   * change its own reviewer.
   */
  | { kind: "pr"; repo: string; base: string }
  /** No repository: plan review, annotate, the Inbox catalog. */
  | { kind: "none" };

/** The subject for callers that review no repository. */
export const NO_REVIEW_SUBJECT = { kind: "none" } as const satisfies ReviewSubject;

/** One place skills are read from, in the order a name clash is settled. */
export type SkillSource =
  /** A global skills folder the person owns (`~/.claude/skills`, ...). */
  | { kind: "root"; dir: string; root: SkillRoot }
  /** Skills from harness plugins the person installed at user scope. */
  | { kind: "plugins" }
  /** The skill folders (REPO_SKILL_DIRS) in the working tree at `repo`. */
  | { kind: "worktree"; repo: string };

/** Whose a skill is, as the picker labels it: the person's own, or the repository's. */
export type SkillOrigin = "personal" | "repo";

/**
 * The folders a repository keeps skills in, relative to its top level, in clash
 * order. A `.claude/skills` that links to `.agents/skills` lists each skill once.
 */
export const REPO_SKILL_DIRS: ReadonlyArray<{ path: string; root: SkillRoot }> = [
  { path: ".claude/skills", root: "claude" },
  { path: ".agents/skills", root: "universal" },
];

/**
 * The ordered sources a review of `subject` may read. `roots` are the
 * resolved global roots (resolveGlobalSkillRoots), already in clash order.
 * Earlier sources win a name clash: a repository's skill hides the person's
 * own of the same name, and their own folders hide a plugin skill.
 */
export function sourcesFor(
  subject: ReviewSubject,
  roots: ReadonlyArray<{ dir: string; root: SkillRoot }>,
): SkillSource[] {
  const own: SkillSource[] = [
    ...roots.map(({ dir, root }): SkillSource => ({ kind: "root", dir, root })),
    { kind: "plugins" },
  ];
  switch (subject.kind) {
    case "local":
      return [{ kind: "worktree", repo: subject.repo }, ...own];
    case "pr":
      return own;
    case "none":
      return own;
    default:
      return unreachable(subject);
  }
}

function unreachable(subject: never): never {
  throw new Error(`skill-sources: unknown review subject ${JSON.stringify(subject)}`);
}

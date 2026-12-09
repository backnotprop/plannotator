/**
 * Which skill sources a review may read, as one pure policy, shared by every
 * harness's server (Bun and Pi).
 *
 * `sourcesFor` decides which kinds of source a review reads, and in what
 * order; the loader (review-skill-loader.ts) only reads that list. Which
 * plugins count stays in plugin-skills.ts. No disk I/O here, so the policy is
 * checked by table tests alone.
 *
 * Today every subject reads the person's own skills only (global roots, then
 * user-installed plugins). Nothing from the project under review is read: a
 * pull request from a fork could otherwise put instructions into the reviewer.
 * Repository skills will be read from the repository's protected branch
 * (#3727), which a pull request cannot change without being merged.
 * See docs/custom-reviews.md.
 */

/** The harness a skill belongs to. An unknown root reads as "universal" in the UI. */
export type SkillRoot = "claude" | "codex" | "universal" | "opencode" | "gemini" | "qwen";

/**
 * What a review is looking at. The kind decides which repository skills a
 * review may trust, so a new kind is a compile error in `sourcesFor`.
 */
export type ReviewSubject =
  /**
   * A review in the git repository at `repo`, of local work or of a pull
   * request alike. `protectedBranch` is the remote-tracking branch the work
   * merges into (`origin/main`), never the branch under review: only merged
   * skills are trusted.
   */
  | { kind: "repo"; repo: string; protectedBranch: string }
  /** No repository: plan review, annotate, the Inbox catalog. */
  | { kind: "none" };

/** The subject for callers that review no repository. */
export const NO_REVIEW_SUBJECT = { kind: "none" } as const satisfies ReviewSubject;

/** One place skills are read from, in the order a name clash is settled. */
export type SkillSource =
  /** A global skills folder the person owns (`~/.claude/skills`, ...). */
  | { kind: "root"; dir: string; root: SkillRoot }
  /** Skills from harness plugins the person installed at user scope. */
  | { kind: "plugins" };

/**
 * The ordered sources a review of `subject` may read. `roots` are the
 * resolved global roots (resolveGlobalSkillRoots), already in clash order.
 * Earlier sources win a name clash, so the person's own folders hide a plugin
 * skill of the same name.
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
    case "repo":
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

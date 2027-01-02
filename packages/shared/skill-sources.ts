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
export type SkillRoot = "claude" | "codex" | "universal" | "opencode" | "gemini" | "qwen" | "pi";

declare const repoKeyBrand: unique symbol;

/**
 * Which clone a repository skill belongs to, for remembering whether it is
 * enabled: the clone's main folder, shared by all its worktrees. Made only by
 * `repoKey`, so a working-tree path cannot pass for one.
 */
export type RepoKey = string & { readonly [repoKeyBrand]: true };

/** The key of the clone whose main folder is `mainFolder`. */
export function repoKey(mainFolder: string): RepoKey {
  // SAFETY: the brand records that the string names a clone's main folder; this is its one constructor.
  return mainFolder as RepoKey;
}

/**
 * What a review is looking at. The kind decides which repository skills a
 * review may trust, so a new kind is a compile error in `sourcesFor`.
 */
export type ReviewSubject =
  /**
   * The person's own changes in the working tree at `repo`, a worktree of the
   * clone `key`: its working tree is theirs to trust.
   */
  | { kind: "local"; repo: string; key: RepoKey }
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
  /** The skill folders (REPO_SKILL_DIRS) in the working tree at `repo`, a worktree of the clone `key`. */
  | { kind: "worktree"; repo: string; key: RepoKey };

/**
 * Whose a skill is: the person's own, or the repository's. A repository skill
 * carries its clone, so whether it is enabled is remembered per clone.
 */
export type SkillOrigin =
  | { kind: "personal" }
  | { kind: "repo"; key: RepoKey };

/**
 * Where a skill comes from, as the picker and the review dropdown tag it: the
 * repository, or the harness folder of the person's own skill.
 */
export type SkillPlace = "repo" | SkillRoot;

/** The tag of a skill whose origin is `origin`, found under `root`. */
export function skillPlace(origin: SkillOrigin, root: SkillRoot): SkillPlace {
  switch (origin.kind) {
    case "personal":
      return root;
    case "repo":
      return "repo";
  }
}

/**
 * Which skill a review means, as the picker and a launch name it: whose it is
 * and its name. The person's own skill and the repository's of the same name
 * are two skills. A repository skill's clone comes from the review's subject,
 * never from the client.
 */
export interface SkillId {
  origin: SkillOrigin["kind"];
  name: string;
}

const SKILL_ID_PREFIX: Record<SkillOrigin["kind"], string> = {
  personal: "skill",
  repo: "repo-skill",
};
const SKILL_ORIGINS: readonly SkillOrigin["kind"][] = ["personal", "repo"];

/**
 * The review id of a skill: `skill:<name>` for the person's own (the id every
 * earlier Plannotator used), `repo-skill:<name>` for the repository's.
 */
export function encodeSkillId(id: SkillId): string {
  return `${SKILL_ID_PREFIX[id.origin]}:${id.name}`;
}

/** Why a string is not a skill's review id. */
export type SkillIdError =
  | { kind: "not-a-skill-id"; raw: string }
  | { kind: "empty-name"; raw: string };

/**
 * Read a review id written by encodeSkillId. Splits at the first colon only:
 * a plugin skill's name holds one (`github:pr-comments`).
 */
export function decodeSkillId(raw: string): { ok: true; id: SkillId } | { ok: false; error: SkillIdError } {
  const colon = raw.indexOf(":");
  const prefix = colon < 0 ? raw : raw.slice(0, colon);
  const origin = SKILL_ORIGINS.find((o) => SKILL_ID_PREFIX[o] === prefix);
  if (colon < 0 || origin === undefined) return { ok: false, error: { kind: "not-a-skill-id", raw } };
  const name = raw.slice(colon + 1);
  if (!name) return { ok: false, error: { kind: "empty-name", raw } };
  return { ok: true, id: { origin, name } };
}

/**
 * The skills the person enabled as reviews: their own by name, and each
 * clone's repository skills by name under its key. Decoded from
 * `review-skills.json` by the loader.
 */
export interface EnabledSkills {
  personal: readonly string[];
  repos: ReadonlyMap<RepoKey, readonly string[]>;
}

export const NO_ENABLED_SKILLS: EnabledSkills = { personal: [], repos: new Map() };

/** The names enabled for skills of `origin`, in the order they were enabled. */
export function enabledFor(enabled: EnabledSkills, origin: SkillOrigin): readonly string[] {
  switch (origin.kind) {
    case "personal":
      return enabled.personal;
    case "repo":
      return enabled.repos.get(origin.key) ?? [];
    default:
      return unreachable(origin);
  }
}

/** `enabled` with `name` enabled for skills of `origin`; unchanged when it already is. */
export function withEnabled(enabled: EnabledSkills, origin: SkillOrigin, name: string): EnabledSkills {
  const names = enabledFor(enabled, origin);
  if (names.includes(name)) return enabled;
  switch (origin.kind) {
    case "personal":
      return { ...enabled, personal: [...names, name] };
    case "repo":
      return { ...enabled, repos: new Map(enabled.repos).set(origin.key, [...names, name]) };
    default:
      return unreachable(origin);
  }
}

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
 * Earlier sources come first in the picker. A repository's skill and the
 * person's own of the same name are both listed; among the person's own,
 * their folders hide a plugin skill of the same name, and among the
 * repository's, `.claude/skills` hides `.agents/skills`.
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
      return [{ kind: "worktree", repo: subject.repo, key: subject.key }, ...own];
    case "pr":
      return own;
    case "none":
      return own;
    default:
      return unreachable(subject);
  }
}

function unreachable(value: never): never {
  throw new Error(`skill-sources: unknown variant ${JSON.stringify(value)}`);
}

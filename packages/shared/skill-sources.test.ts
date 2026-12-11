import { describe, expect, test } from "bun:test";
import {
  decodeSkillId,
  enabledFor,
  encodeSkillId,
  type EnabledSkills,
  NO_ENABLED_SKILLS,
  repoKey,
  type ReviewSubject,
  type SkillOrigin,
  type SkillSource,
  sourcesFor,
  withEnabled,
} from "./skill-sources";

const roots = [
  { dir: "/home/me/.claude/skills", root: "claude" as const },
  { dir: "/home/me/.agents/skills", root: "universal" as const },
];

const ownSources: SkillSource[] = [
  { kind: "root", dir: "/home/me/.claude/skills", root: "claude" },
  { kind: "root", dir: "/home/me/.agents/skills", root: "universal" },
  { kind: "plugins" },
];

describe("sourcesFor", () => {
  test("local work reads the repository's working tree first, then the person's own skills", () => {
    expect(sourcesFor({ kind: "local", repo: "/work/feature", key: repoKey("/work/repo") }, roots)).toEqual([
      { kind: "worktree", repo: "/work/feature", key: repoKey("/work/repo") },
      ...ownSources,
    ]);
  });

  test.each<[string, ReviewSubject]>([
    ["a pull request", { kind: "pr", repo: "/work/repo", base: "origin/main" }],
    ["no repository", { kind: "none" }],
  ])("%s reads only the person's own skills, never a working tree", (_, subject) => {
    expect(sourcesFor(subject, roots)).toEqual(ownSources);
  });
});

describe("enabled skills", () => {
  const personal: SkillOrigin = { kind: "personal" };
  const shop: SkillOrigin = { kind: "repo", key: repoKey("/work/shop") };
  const other: SkillOrigin = { kind: "repo", key: repoKey("/work/other") };

  test("a repository skill is enabled in its own clone only, and a personal one everywhere", () => {
    const enabled = withEnabled(withEnabled(NO_ENABLED_SKILLS, shop, "pr-review"), personal, "my-review");

    expect(enabledFor(enabled, shop)).toEqual(["pr-review"]);
    expect(enabledFor(enabled, other)).toEqual([]);
    expect(enabledFor(enabled, personal)).toEqual(["my-review"]);
  });

  test("enabling a name twice keeps one entry, in the order first enabled", () => {
    const once: EnabledSkills = withEnabled(withEnabled(NO_ENABLED_SKILLS, shop, "a"), shop, "b");

    expect(withEnabled(once, shop, "a")).toBe(once);
    expect(enabledFor(once, shop)).toEqual(["a", "b"]);
  });
});

describe("skill ids", () => {
  test.each([
    [{ origin: "personal", name: "pr-review" }, "skill:pr-review"],
    [{ origin: "repo", name: "pr-review" }, "repo-skill:pr-review"],
    [{ origin: "personal", name: "github:pr-comments" }, "skill:github:pr-comments"],
  ] as const)("%o is %s, and reads back the same", (id, raw) => {
    expect(encodeSkillId(id)).toBe(raw);
    expect(decodeSkillId(raw)).toEqual({ ok: true, id });
  });

  test.each([
    ["builtin:default", "not-a-skill-id"],
    ["pr-review", "not-a-skill-id"],
    ["skill:", "empty-name"],
  ] as const)("%s is not a skill id (%s)", (raw, kind) => {
    expect(decodeSkillId(raw)).toEqual({ ok: false, error: { kind, raw } });
  });
});

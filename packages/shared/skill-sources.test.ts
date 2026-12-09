import { describe, expect, test } from "bun:test";
import { type ReviewSubject, type SkillSource, sourcesFor } from "./skill-sources";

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
  test.each<[string, ReviewSubject]>([
    ["a repository review", { kind: "repo", repo: "/work/repo", protectedBranch: "origin/main" }],
    ["no repository", { kind: "none" }],
  ])("%s reads only the person's own skills, roots before plugins", (_, subject) => {
    expect(sourcesFor(subject, roots)).toEqual(ownSources);
  });
});

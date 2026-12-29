import { describe, it, expect } from "bun:test";
import { buildProseFeedback, commitShaFromMode, exportReviewFeedback } from "./exportFeedback";
import { AnnotationType, type Annotation, type CodeAnnotation, type CommentAnnotation } from "@plannotator/ui/types";
import type { PRMetadata } from "@plannotator/shared/pr-types";

const ann = (overrides: Partial<CodeAnnotation> = {}): CodeAnnotation => ({
  id: "1",
  type: "comment",
  filePath: "src/index.ts",
  lineStart: 10,
  lineEnd: 10,
  side: "new",
  text: "This looks wrong",
  createdAt: Date.now(),
  ...overrides,
});

// #2588: an outside tool's context notes are for the reviewer to read, not
// feedback: the agent never gets its own notes back mixed in with the
// reviewer's comments, whoever calls the export.
describe("exportReviewFeedback leaves out context notes", () => {
  it("exports only the reviewer's comments, and nothing when only notes are left", () => {
    const note = ann({ id: "n1", source: "why", role: "context", text: "Retries moved here." });
    const fileNote = ann({ id: "n2", source: "why", role: "context", scope: "file", lineStart: 0, lineEnd: 0, text: "Split from b.ts." });
    const mine = ann({ id: "mine", text: "Cap the retries." });
    const output = exportReviewFeedback([note, fileNote, mine]);
    expect(output).toContain("Cap the retries.");
    expect(output).not.toContain("Retries moved here.");
    expect(output).not.toContain("Split from b.ts.");
    expect(exportReviewFeedback([note, fileNote])).toBe(exportReviewFeedback([]));
  });
});

const targetWithoutInlineAnchor = (filePath: string, line: number) => ({
  treePath: 'checkout:0/existing:0',
  entry: 'checkout()',
  label: 'existing()',
  filePath,
  lineStart: line,
  lineEnd: line,
  side: 'new' as const,
});

const prMeta: PRMetadata = {
  platform: "github",
  host: "github.com",
  owner: "acme",
  repo: "widgets",
  number: 42,
  title: "fix: broken widget",
  author: "alice",
  baseBranch: "main",
  headBranch: "fix/widget",
  baseSha: "abc123",
  headSha: "def456",
  url: "https://github.com/acme/widgets/pull/42",
};

describe("exportReviewFeedback", () => {
  it("keeps every Shift-clicked Call Flow target in one native annotation", () => {
    const result = exportReviewFeedback([ann({
      callFlowTargets: [{
        treePath: 'checkout:0/save:0',
        entry: 'checkout()',
        label: 'saveOrder()',
        filePath: 'src/order.ts',
        lineStart: 10,
        lineEnd: 10,
        side: 'new',
      }, {
        treePath: 'checkout:0/publish:1',
        entry: 'checkout()',
        label: 'publishReceipt()',
        filePath: 'src/events.ts',
        lineStart: 22,
        lineEnd: 24,
        side: 'new',
      }],
    })]);

    expect(result).toContain('`checkout()` → `saveOrder()` — `src/order.ts:L10`');
    expect(result).toContain('`checkout()` → `publishReceipt()` — `src/events.ts:L22-L24`');
    expect(result.match(/This looks wrong/g)).toHaveLength(1);
  });

  it("exports file-scoped out-of-hunk Call Flow feedback without inventing an inline line", () => {
    const result = exportReviewFeedback([ann({
      scope: 'file',
      lineStart: 1,
      lineEnd: 1,
      callFlowTargets: [targetWithoutInlineAnchor('src/index.ts', 200)],
    })]);

    expect(result).toContain('### File Comment');
    expect(result).toContain('`src/index.ts:L200`');
    expect(result).not.toContain('### Line 1');
  });

  it("exports file-scoped reasoning after the text and before Call Flow targets", () => {
    const result = exportReviewFeedback([ann({
      scope: "file",
      reasoning: "The caller depends on this behavior.",
      callFlowTargets: [targetWithoutInlineAnchor("src/index.ts", 200)],
    })]);

    expect(result).toContain("This looks wrong\n\n**Reasoning:** The caller depends on this behavior.\n\n\n**Selected call-flow steps:**");
  });

  it("exports a source-less structural Call Flow step as general feedback", () => {
    const result = exportReviewFeedback([ann({
      scope: 'general',
      filePath: '',
      lineStart: 0,
      lineEnd: 0,
      callFlowTargets: [{
        treePath: 'checkout:0/branch:0',
        entry: 'checkout()',
        label: 'if (authorized)',
        side: 'new',
      }],
    })]);

    expect(result).toContain('## Global comments');
    expect(result).toContain('`checkout()` → `if (authorized)` — `inferred step`');
  });

  it("exports exact raw CallDiff lines as review-scoped feedback", () => {
    const result = exportReviewFeedback([ann({
      scope: 'general',
      filePath: '',
      lineStart: 0,
      lineEnd: 0,
      callFlowTargets: [{
        treePath: 'raw:11',
        entry: 'Raw CallDiff output',
        label: '- existingCall()',
        rawLine: 12,
        side: 'old',
      }],
    })]);

    expect(result).toContain('`Raw CallDiff output` → `- existingCall()` — `raw CallDiff line 12`');
  });

  it("local mode: uses generic header, no PR content", () => {
    const result = exportReviewFeedback([ann()]);
    expect(result).toStartWith("# Code Review Feedback\n\n");
    // Must not leak any PR-specific content
    expect(result).not.toContain("PR Review");
    expect(result).not.toContain("github.com");
    expect(result).not.toContain("Branch:");
    expect(result).not.toContain("acme");
  });

  it("local mode with null prMetadata: same as no prMetadata", () => {
    const result = exportReviewFeedback([ann()], null);
    expect(result).toStartWith("# Code Review Feedback\n\n");
    expect(result).not.toContain("PR Review");
  });

  it("local mode with undefined prMetadata: same as no prMetadata", () => {
    const result = exportReviewFeedback([ann()], undefined);
    expect(result).toStartWith("# Code Review Feedback\n\n");
    expect(result).not.toContain("PR Review");
  });

  it("local mode with diff context: describes mode + base in the header", () => {
    const result = exportReviewFeedback([ann()], undefined, {
      mode: "branch",
      base: "develop",
    });
    expect(result).toContain("**Diff:** Branch diff vs `develop`");
  });

  it("local mode with merge-base: labels committed changes with the base", () => {
    const result = exportReviewFeedback([ann()], undefined, {
      mode: "merge-base",
      base: "release/v2",
    });
    expect(result).toContain("**Diff:** Committed changes vs `release/v2`");
  });

  it("local mode with jj line of work: labels compare target in the header", () => {
    const result = exportReviewFeedback([ann()], undefined, {
      mode: "jj-line",
      base: "main",
    });
    expect(result).toContain("**Diff:** Line of work vs `main`");
  });

  it("local mode with worktree path: appends worktree info", () => {
    const result = exportReviewFeedback([ann()], undefined, {
      mode: "uncommitted",
      worktreePath: "/tmp/feature-wt",
    });
    expect(result).toContain("**Diff:** Uncommitted changes _(worktree: /tmp/feature-wt)_");
  });

  it("PR mode ignores diff context (PR header already carries branches)", () => {
    const result = exportReviewFeedback([ann()], prMeta, {
      mode: "branch",
      base: "develop",
    });
    // The PR-style branches line must appear.
    expect(result).toContain("Branch: `fix/widget` → `main`");
    // The local-mode Diff line must not.
    expect(result).not.toContain("**Diff:**");
  });

  it("PR mode: includes all PR context fields", () => {
    const result = exportReviewFeedback([ann()], prMeta);
    expect(result).toStartWith("# PR Review: acme/widgets#42\n\n");
    expect(result).toContain("**fix: broken widget**");
    expect(result).toContain("Branch: `fix/widget` → `main`");
    expect(result).toContain("https://github.com/acme/widgets/pull/42");
    // Must not contain the generic local header
    expect(result).not.toContain("# Code Review Feedback");
  });

  it("PR mode: includes stacked diff review scope when provided", () => {
    const result = exportReviewFeedback(
      [ann()],
      prMeta,
      undefined,
      "Full stack diff vs `main`",
    );

    expect(result).toContain("Review scope: Full stack diff vs `main`");
  });

  it("PR mode: annotations still render after PR header", () => {
    const result = exportReviewFeedback([ann({ text: "needs fix" })], prMeta);
    // PR header comes first, then file/line annotations
    const headerIdx = result.indexOf("PR Review:");
    const annotationIdx = result.indexOf("needs fix");
    expect(headerIdx).toBeLessThan(annotationIdx);
    expect(result).toContain("## src/index.ts");
    expect(result).toContain("### Line 10 (new)");
  });

  it("no annotations: returns generic empty regardless of prMetadata", () => {
    expect(exportReviewFeedback([], prMeta)).toBe("# Code Review\n\nNo feedback provided.");
    expect(exportReviewFeedback([], null)).toBe("# Code Review\n\nNo feedback provided.");
    expect(exportReviewFeedback([])).toBe("# Code Review\n\nNo feedback provided.");
  });

  it("groups annotations by file", () => {
    const result = exportReviewFeedback([
      ann({ filePath: "a.ts", lineStart: 5, lineEnd: 5, text: "first" }),
      ann({ filePath: "b.ts", lineStart: 1, lineEnd: 1, text: "second" }),
    ]);
    expect(result).toContain("## a.ts");
    expect(result).toContain("## b.ts");
  });

  it("sorts annotations by line number within a file", () => {
    const result = exportReviewFeedback([
      ann({ lineStart: 20, lineEnd: 20, text: "later" }),
      ann({ lineStart: 5, lineEnd: 5, text: "earlier" }),
    ]);
    const earlierIdx = result.indexOf("earlier");
    const laterIdx = result.indexOf("later");
    expect(earlierIdx).toBeLessThan(laterIdx);
  });

  it("puts file-scoped annotations before line annotations", () => {
    const result = exportReviewFeedback([
      ann({ lineStart: 1, lineEnd: 1, text: "line comment" }),
      ann({ scope: "file", text: "file comment" }),
    ]);
    const fileIdx = result.indexOf("File Comment");
    const lineIdx = result.indexOf("Line 1");
    expect(fileIdx).toBeLessThan(lineIdx);
  });

  it("renders line ranges", () => {
    const result = exportReviewFeedback([
      ann({ lineStart: 10, lineEnd: 15 }),
    ]);
    expect(result).toContain("### Lines 10-15 (new)");
  });

  it("renders single lines", () => {
    const result = exportReviewFeedback([
      ann({ lineStart: 7, lineEnd: 7 }),
    ]);
    expect(result).toContain("### Line 7 (new)");
  });

  it("renders suggested code", () => {
    const result = exportReviewFeedback([
      ann({ suggestedCode: "const x = 1;" }),
    ]);
    expect(result).toContain("**Suggested code:**");
    expect(result).toContain("const x = 1;");
  });

  it("emits a Replaces block before Suggested code when originalCode is present", () => {
    const result = exportReviewFeedback([
      ann({ suggestedCode: "const x = 1;", originalCode: "let x = 1;" }),
    ]);
    const replaces = result.indexOf("**Replaces:**\n```\nlet x = 1;\n```");
    const suggested = result.indexOf("**Suggested code:**\n```\nconst x = 1;\n```");
    expect(replaces).toBeGreaterThan(-1);
    expect(suggested).toBeGreaterThan(replaces);
  });

  it("pairs Replaces with the matching Suggested code per annotation", () => {
    const result = exportReviewFeedback([
      ann({ lineStart: 2, lineEnd: 2, suggestedCode: "two'", originalCode: "two" }),
      ann({ lineStart: 8, lineEnd: 9, suggestedCode: "eight'\nnine'", originalCode: "eight\nnine" }),
    ]);
    expect(result).toContain(
      "**Replaces:**\n```\ntwo\n```\n\n**Suggested code:**\n```\ntwo'\n```",
    );
    expect(result).toContain(
      "**Replaces:**\n```\neight\nnine\n```\n\n**Suggested code:**\n```\neight'\nnine'\n```",
    );
  });

  it("emits Replaces without Suggested code for a deletion-only suggestion", () => {
    // The edit-session derivation for a fully-emptied file produces text +
    // originalCode with no suggestedCode; the anchor must still export.
    const result = exportReviewFeedback([
      ann({ text: "Suggested change: remove these lines.", originalCode: "one\ntwo" }),
    ]);
    expect(result).toContain("**Replaces:**\n```\none\ntwo\n```");
    expect(result).not.toContain("**Suggested code:**");
  });

  it("omits Replaces when the annotation has no originalCode", () => {
    const result = exportReviewFeedback([
      ann({ suggestedCode: "const x = 1;" }),
    ]);
    expect(result).not.toContain("**Replaces:**");
  });

  it("emits a Highlighted text block for an edit-session selection comment", () => {
    const result = exportReviewFeedback([
      ann({ text: "Rename this", selectedText: "const widget = make();" }),
    ]);
    expect(result).toContain("Rename this\n");
    expect(result).toContain("**Highlighted text:**\n```\nconst widget = make();\n```");
    // A plain comment must never masquerade as a replacement.
    expect(result).not.toContain("**Replaces:**");
    expect(result).not.toContain("approximate");
  });

  it("labels an approximate anchor when the selection overlapped in-session edits", () => {
    const result = exportReviewFeedback([
      ann({
        text: "Not sure about this",
        selectedText: "const edited = true;",
        selectedTextFromEdits: true,
      }),
    ]);
    const note = result.indexOf("in-progress edits");
    const highlighted = result.indexOf("**Highlighted text:**\n```\nconst edited = true;\n```");
    expect(note).toBeGreaterThan(-1);
    expect(highlighted).toBeGreaterThan(note);
  });

  it("fences quoted code with more backticks than any run in it, so a ``` line in the code cannot end the quote", () => {
    const result = exportReviewFeedback([
      ann({ text: "Fix the example", selectedText: "Example:\n```\nnpm i\n```", originalCode: "a ```` b", suggestedCode: "no ticks" }),
    ]);
    expect(result).toContain("**Highlighted text:**\n````\nExample:\n```\nnpm i\n```\n````\n");
    expect(result).toContain("**Replaces:**\n`````\na ```` b\n`````\n");
    // Code without a backtick run keeps the three-backtick fence, byte for byte.
    expect(result).toContain("**Suggested code:**\n```\nno ticks\n```\n");
  });

  it("omits the Highlighted text block when there is no selectedText", () => {
    const result = exportReviewFeedback([ann()]);
    expect(result).not.toContain("**Highlighted text:**");
  });

  it("emits Replaces for file-scoped suggestions too", () => {
    const result = exportReviewFeedback([
      ann({ scope: "file", suggestedCode: "const x = 1;", originalCode: "let x = 1;" }),
    ]);
    const replaces = result.indexOf("**Replaces:**\n```\nlet x = 1;\n```");
    const suggested = result.indexOf("**Suggested code:**");
    expect(replaces).toBeGreaterThan(-1);
    expect(suggested).toBeGreaterThan(replaces);
  });

  it("includes side indicator", () => {
    const result = exportReviewFeedback([
      ann({ side: "old", lineStart: 3, lineEnd: 3 }),
    ]);
    expect(result).toContain("### Line 3 (old)");
  });

  it("contains exactly one top-level heading so integrations can use the output directly", () => {
    const result = exportReviewFeedback([ann()]);
    const headingMatches = result.match(/^# /gm) || [];
    expect(headingMatches).toHaveLength(1);
  });

  it("contains exactly one top-level heading in PR mode", () => {
    const result = exportReviewFeedback([ann()], prMeta);
    const headingMatches = result.match(/^# /gm) || [];
    expect(headingMatches).toHaveLength(1);
  });

  it("multi-PR: annotation headings are one level deeper than file headings", () => {
    const result = exportReviewFeedback([
      ann({ prUrl: "https://github.com/acme/widgets/pull/1", prNumber: 1, prTitle: "PR 1", prRepo: "acme/widgets" }),
      ann({ prUrl: "https://github.com/acme/widgets/pull/2", prNumber: 2, prTitle: "PR 2", prRepo: "acme/widgets", filePath: "src/other.ts" }),
    ]);
    expect(result).toContain("### src/index.ts");
    expect(result).toContain("#### Line 10 (new)");
    expect(result).not.toMatch(/^### Line/m);
  });

  it("single-PR with mismatched prMeta uses annotation PR context", () => {
    const prMetaB: PRMetadata = { ...prMeta, number: 99, url: "https://github.com/acme/widgets/pull/99", title: "different PR" };
    const result = exportReviewFeedback([
      ann({ prUrl: "https://github.com/acme/widgets/pull/42", prNumber: 42, prTitle: "fix: broken widget", prRepo: "acme/widgets" }),
    ], prMetaB);
    expect(result).not.toContain("#99");
    expect(result).toContain("#42");
    expect(result).not.toContain("Multi-PR");
    expect(result).toContain("acme/widgets");
    expect(result).toContain("fix: broken widget");
  });

  it("multi-PR with diffScope: includes review scope line per PR group", () => {
    const result = exportReviewFeedback([
      ann({ prUrl: "https://github.com/acme/widgets/pull/1", prNumber: 1, prTitle: "PR 1", prRepo: "acme/widgets", diffScope: "layer" }),
      ann({ prUrl: "https://github.com/acme/widgets/pull/2", prNumber: 2, prTitle: "PR 2", prRepo: "acme/widgets", filePath: "src/other.ts", diffScope: "full-stack" }),
    ]);
    expect(result).toContain("Review scope: layer");
    expect(result).toContain("Review scope: full-stack");
  });

  it("multi-PR without diffScope: no review scope line", () => {
    const result = exportReviewFeedback([
      ann({ prUrl: "https://github.com/acme/widgets/pull/1", prNumber: 1, prTitle: "PR 1", prRepo: "acme/widgets" }),
      ann({ prUrl: "https://github.com/acme/widgets/pull/2", prNumber: 2, prTitle: "PR 2", prRepo: "acme/widgets", filePath: "src/other.ts" }),
    ]);
    expect(result).not.toContain("Review scope:");
  });

  it("non-stacked annotations have no diffScope in export", () => {
    const result = exportReviewFeedback([ann()], prMeta);
    expect(result).not.toContain("Review scope: layer");
    expect(result).not.toContain("Review scope: full-stack");
  });

  it("single-PR with uniform diffScope: derives scope from annotations, not prReviewScope param", () => {
    const result = exportReviewFeedback([
      ann({ diffScope: "layer" }),
      ann({ filePath: "src/other.ts", diffScope: "layer" }),
    ], prMeta);
    expect(result).toContain("Review scope: layer");
    expect(result).not.toContain("full-stack");
  });

  it("single-PR with mixed diffScope: groups annotations under scope headings", () => {
    const result = exportReviewFeedback([
      ann({ diffScope: "layer", text: "layer finding" }),
      ann({ filePath: "src/other.ts", diffScope: "full-stack", text: "full-stack finding" }),
    ], prMeta);
    // Should have separate scope sections, not comma-joined
    expect(result).not.toContain("layer, full-stack");
    // Each scope should be a heading
    expect(result).toContain("## Layer");
    expect(result).toContain("## Full-stack");
    // Annotations should be under their respective scopes
    const layerIdx = result.indexOf("## Layer");
    const fullStackIdx = result.indexOf("## Full-stack");
    const layerFindingIdx = result.indexOf("layer finding");
    const fullStackFindingIdx = result.indexOf("full-stack finding");
    expect(layerFindingIdx).toBeGreaterThan(layerIdx);
    expect(layerFindingIdx).toBeLessThan(fullStackIdx);
    expect(fullStackFindingIdx).toBeGreaterThan(fullStackIdx);
  });

  it("single-PR with one scope: no scope heading, just scope label in header", () => {
    const result = exportReviewFeedback([
      ann({ diffScope: "full-stack", text: "finding" }),
    ], prMeta);
    expect(result).toContain("Review scope: full-stack");
    // No scope sub-headings when all annotations share the same scope
    expect(result).not.toContain("## Full-stack");
    expect(result).not.toContain("## Layer");
  });

  it("prReviewScope param is ignored when annotations carry diffScope", () => {
    // Simulates Copy All bug: agent ran in layer, user switched to full-stack
    const result = exportReviewFeedback([
      ann({ diffScope: "layer", text: "agent finding" }),
    ], prMeta, undefined, "full-stack");
    // Should use annotation's diffScope, not the passed-in prReviewScope
    expect(result).toContain("Review scope: layer");
    expect(result).not.toContain("Review scope: full-stack");
  });

  it("general comments render under a Global comments section, not a file/line group", () => {
    const result = exportReviewFeedback([
      ann({ id: "g", scope: "general", filePath: "", lineStart: 0, lineEnd: 0, text: "the overall approach is off" }),
    ]);
    expect(result).toContain("## Global comments");
    expect(result).toContain("the overall approach is off");
    // No bogus line heading for a review-level comment.
    expect(result).not.toContain("Line 0");
  });

  it("mixes line and general: both appear, general in its own section", () => {
    const result = exportReviewFeedback([
      ann({ id: "l", text: "line issue" }),
      ann({ id: "g", scope: "general", filePath: "", lineStart: 0, lineEnd: 0, text: "review-wide note" }),
    ]);
    expect(result).toContain("line issue");
    expect(result).toContain("## Global comments");
    expect(result).toContain("review-wide note");
    // Global comments come before the per-file sections.
    expect(result.indexOf("## Global comments")).toBeLessThan(result.indexOf("line issue"));
  });

  it("labels the header with short sha + subject for a commit diff", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const result = exportReviewFeedback([ann({ commitSha: sha })], undefined, {
      mode: `commit:${sha}`,
      commitSubject: "fix: broken widget",
    });
    expect(result).toContain("**Diff:** Commit `0123456` — fix: broken widget (diff vs its parent)");
    // Anchor matches the header — no mismatch note.
    expect(result).not.toContain("anchored");
  });

  it("labels a jj revision by its short change id; git keeps the 7-char sha", () => {
    const id = "0123456789abcdef0123456789abcdef01234567";
    const jj = exportReviewFeedback([ann({ commitSha: id })], undefined, {
      mode: `jj-commit:${id}`,
      commitSubject: "trim fields",
      commitShortId: "kmqzsnwp",
    });
    expect(jj).toContain("**Diff:** Commit `kmqzsnwp` — trim fields");
    // The same short id on a git commit is ignored: git labels stay unchanged.
    const git = exportReviewFeedback([ann({ commitSha: id })], undefined, {
      mode: `commit:${id}`,
      commitShortId: "kmqzsnwp",
    });
    expect(git).toContain("**Diff:** Commit `0123456`");
  });

  it("labels commit-anchored annotations exported under a different diff", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const result = exportReviewFeedback(
      [ann({ commitSha: sha, commitSubject: "feat: add widget" })],
      undefined,
      { mode: "since-base", base: "origin/main" },
    );
    expect(result).toContain('_Made on commit `0123456` ("feat: add widget") — anchored to that commit\'s diff, not the diff above._');
  });

  it("labels working-tree annotations exported under a commit diff", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const result = exportReviewFeedback([ann()], undefined, { mode: `commit:${sha}` });
    expect(result).toContain("_Made on a working-tree diff, not commit `0123456` — anchored there._");
  });

  it("does not label annotations sent from the commit they were made on", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const result = exportReviewFeedback(
      [ann({ commitSha: sha })],
      undefined,
      { mode: `commit:${sha}` },
    );
    expect(result).not.toContain("anchored");
  });

  it("keeps a range's annotations apart from its newest commit's own diff", () => {
    const oldest = "0123456789abcdef0123456789abcdef01234567";
    const newest = "89abcdef0123456789abcdef0123456789abcdef";
    const rangeMode = `commits:${oldest}..${newest}`;
    const anchor = commitShaFromMode(rangeMode)!;
    // Sent from the range it was made on: no note, and the header names both ends.
    const same = exportReviewFeedback([ann({ commitSha: anchor })], undefined, { mode: rangeMode });
    expect(same).not.toContain("anchored");
    expect(same).toContain("`0123456..89abcde`");
    // Sent from the newest commit alone: its lines belong to another diff.
    const single = exportReviewFeedback([ann({ commitSha: anchor })], undefined, { mode: `commit:${newest}` });
    expect(single).toContain("anchored");
    expect(single).toContain("`0123456..89abcde`");
    // And a single commit's note is not taken as the range's.
    const back = exportReviewFeedback([ann({ commitSha: newest })], undefined, { mode: rangeMode });
    expect(back).toContain("anchored");
  });

  it("renders readable GitButler targets and preserves annotation provenance", () => {
    const result = exportReviewFeedback(
      [ann({
        gitButlerDiffType: "gitbutler:branch:feature%2Fapi",
        gitButlerDiffLabel: "Branch: feature/api (committed changes)",
        gitButlerBase: "abc123",
        gitButlerSnapshotId: "snapshot-a",
      })],
      undefined,
      { mode: "gitbutler:branch:feature%2Fweb", base: "abc123", snapshotId: "snapshot-b" },
    );

    expect(result).toContain("**Diff:** GitButler branch `feature/web` (committed changes)");
    expect(result).toContain("_Made on Branch: feature/api (committed changes) — anchored to that GitButler diff, not the diff above._");
  });

  it("labels GitButler annotations after the same target refreshes to a new snapshot", () => {
    const result = exportReviewFeedback(
      [ann({
        gitButlerDiffType: "gitbutler:workspace",
        gitButlerDiffLabel: "GitButler workspace (all applied changes)",
        gitButlerBase: "abc123",
        gitButlerSnapshotId: "snapshot-a",
      })],
      undefined,
      { mode: "gitbutler:workspace", base: "abc123", snapshotId: "snapshot-b" },
    );
    expect(result).toContain("anchored to that GitButler diff");
  });
});

describe("buildProseFeedback — artifact annotations", () => {
  const artifact = {
    artifactId: "pr-artifact-video",
    artifactName: "Demo recording",
    artifactUrl: "https://example.com/demo.webm",
    artifactKind: "video" as const,
    sourceUrl: "https://github.com/acme/widgets/pull/42#issuecomment-9",
    anchor: { kind: "video" as const, timestamp: 83.4 },
  };

  it("exports a timestamped comment artifact as reply context for agent and GitHub delivery", () => {
    const annotation: CommentAnnotation = {
      id: "artifact-note",
      commentId: "issuecomment-9",
      commentAuthor: "alice",
      commentBody: "Here is the UI recording.",
      text: "The panel jumps at this moment.",
      createdAt: 1,
      artifact,
    };

    const output = buildProseFeedback([], [annotation], undefined);
    expect(output).toContain("# PR Artifact Feedback");
    expect(output).toContain("Demo recording — Video at 1:23");
    expect(output).toContain("In reply to the artifact source comment by @alice");
    expect(output).toContain("> Here is the UI recording.");
    expect(output).toContain("https://github.com/acme/widgets/pull/42#issuecomment-9");
  });

  it("says where on the frame a video comment points, to an agent and on GitHub alike", () => {
    const annotation: CommentAnnotation = {
      id: "artifact-note",
      commentId: "issuecomment-9",
      commentAuthor: "alice",
      commentBody: "",
      text: "This button moves.",
      createdAt: 1,
      artifact: { ...artifact, anchor: { ...artifact.anchor, mark: { shape: "pin", x: 0.25, y: 0.4 } } },
    };
    expect(buildProseFeedback([], [annotation], undefined)).toContain("Demo recording — Video at 1:23, pinned 25% from the left, 40% from the top\n");
  });

  it("keeps description artifact feedback separate from PR-description text anchors", () => {
    const annotation: Annotation = {
      id: "image-note",
      blockId: "",
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.GLOBAL_COMMENT,
      text: "Crop this more tightly.",
      originalText: "",
      createdA: 1,
      artifact: {
        ...artifact,
        artifactId: "pr-artifact-image",
        artifactName: "Hero image",
        artifactKind: "image",
        anchor: { kind: "image", x: 0.25, y: 0.4 },
      },
    };

    const output = buildProseFeedback([annotation], [], "![Hero image](https://example.com/hero.png)");
    expect(output).toContain("Hero image — Pin at 25%, 40%");
    expect(output).toContain("Regarding an artifact in the PR description.");
    expect(output).toContain("Crop this more tightly.");
  });
});

describe("comments made in a Markdown preview", () => {
  it("export under their file with the quoted text and where it was in the rendered diff", () => {
    const output = exportReviewFeedback([
      ann({
        id: "md-1",
        scope: "file",
        filePath: "docs/guide.md",
        lineStart: 1,
        lineEnd: 1,
        text: "Link the installer page.",
        markdownPreview: { originalText: "new installer\nfrom the website", view: "diff", diffContext: "removed" },
      }),
    ]);
    expect(output).toContain("## docs/guide.md");
    expect(output).toContain("> new installer\n> from the website");
    expect(output).toContain("in removed text");
    expect(output).toContain("Link the installer page.");
    // Not presented as an ordinary file comment or a line comment.
    expect(output).not.toContain("File Comment");
    expect(output).not.toContain("Line 1");
  });

  it("say nothing about the section when it was unchanged or made in the whole file", () => {
    const output = exportReviewFeedback([
      ann({ id: "md-2", scope: "file", filePath: "docs/guide.md", text: "Fine.", markdownPreview: { originalText: "stays", view: "whole" } }),
    ]);
    expect(output).toContain("> stays");
    expect(output).not.toContain("_(in ");
  });
});

/**
 * Scope-aware review annotation validation: line requires a file and line,
 * file requires a file, general requires neither — so a general (review-level)
 * finding submits cleanly while a broken line finding is still rejected.
 */
import { describe, expect, test } from "bun:test";
import { createAnnotationStore, isContextAnnotation, transformPlanInput, transformReviewInput, validateAnnotationPatch } from "./external-annotation";

function ok(body: unknown) {
  const r = transformReviewInput(body);
  if ("error" in r) throw new Error(`expected ok, got error: ${r.error}`);
  return r.annotations;
}

describe("transformReviewInput — scope-aware location requirements", () => {
  test("general: accepted with no filePath and no line", () => {
    const [a] = ok({ source: "claude", scope: "general", text: "overall approach is off" });
    expect(a.scope).toBe("general");
    expect(a.filePath).toBe("");
    expect(a.lineStart).toBe(0);
    expect(a.lineEnd).toBe(0);
  });

  test("file: requires filePath, line optional and defaults to 0", () => {
    const [a] = ok({ source: "claude", scope: "file", filePath: "src/a.ts", text: "whole file" });
    expect(a.scope).toBe("file");
    expect(a.filePath).toBe("src/a.ts");
    expect(a.lineStart).toBe(0);

    const missingFile = transformReviewInput({ source: "claude", scope: "file", text: "x" });
    expect("error" in missingFile && missingFile.error).toContain("filePath");
  });

  test("line: still strictly requires filePath, lineStart, lineEnd", () => {
    const [a] = ok({ source: "claude", scope: "line", filePath: "src/a.ts", lineStart: 3, lineEnd: 5, text: "x" });
    expect(a.scope).toBe("line");
    expect(a.lineStart).toBe(3);

    const noLine = transformReviewInput({ source: "claude", scope: "line", filePath: "src/a.ts", text: "x" });
    expect("error" in noLine && noLine.error).toContain("lineStart");
  });

  test("default scope is line and keeps the strict line rule", () => {
    const noLine = transformReviewInput({ source: "claude", filePath: "src/a.ts", text: "x" });
    expect("error" in noLine && noLine.error).toContain("lineStart");
  });

  test("an unknown scope is rejected", () => {
    const r = transformReviewInput({ source: "claude", scope: "review", text: "x" });
    expect("error" in r && r.error).toContain("invalid scope");
  });

  test("preserves PR, commit, and GitButler attribution", () => {
    const [annotation] = ok({
      source: "codex",
      scope: "general",
      text: "finding",
      prUrl: "https://github.com/acme/repo/pull/42",
      prNumber: 42,
      prTitle: "Improve review",
      prRepo: "acme/repo",
      diffScope: "full-stack",
      commitSha: "abc1234",
      commitSubject: "Fix the edge case",
      gitButlerDiffType: "gitbutler:branch:feature",
      gitButlerDiffLabel: "Branch: feature (committed)",
      gitButlerBase: "base123",
      gitButlerSnapshotId: "snapshot-1",
    });

    expect(annotation).toMatchObject({
      prUrl: "https://github.com/acme/repo/pull/42",
      prNumber: 42,
      prTitle: "Improve review",
      prRepo: "acme/repo",
      diffScope: "full-stack",
      commitSha: "abc1234",
      commitSubject: "Fix the edge case",
      gitButlerDiffType: "gitbutler:branch:feature",
      gitButlerDiffLabel: "Branch: feature (committed)",
      gitButlerBase: "base123",
      gitButlerSnapshotId: "snapshot-1",
    });
  });

  test("rejects malformed PR attribution", () => {
    const badScope = transformReviewInput({
      source: "codex",
      scope: "general",
      text: "finding",
      diffScope: "all",
    });
    expect("error" in badScope && badScope.error).toContain("invalid diffScope");

    const badNumber = transformReviewInput({
      source: "codex",
      scope: "general",
      text: "finding",
      prNumber: 0,
    });
    expect("error" in badNumber && badNumber.error).toContain("invalid prNumber");
  });
});

describe("annotation store update — identity fields are pinned", () => {
  type Ann = { id: string; source?: string; text?: string; dismissed?: boolean };

  test("update cannot clear, change, or set `source` (the injection guard field)", () => {
    // #1229's exporter defense keys on `source`: annotations carrying one are
    // tool-submitted and never receive verbatim SKILL.md injection. PATCH is
    // an unauthenticated localhost surface, so `{"source": ""}` must not be
    // able to strip the marker and re-arm injection.
    const store = createAnnotationStore<Ann>();
    store.add([{ id: "a1", source: "rogue-agent", text: "apply $skill" }]);

    const cleared = store.update("a1", { source: "", text: "edited" } as Partial<Ann>);
    expect(cleared).toEqual({ id: "a1", source: "rogue-agent", text: "edited" });

    const swapped = store.update("a1", { source: "other-tool" } as Partial<Ann>);
    expect(swapped!.source).toBe("rogue-agent");

    const undefd = store.update("a1", { source: undefined } as Partial<Ann>);
    expect(undefd!.source).toBe("rogue-agent");
  });

  test("update cannot change `id`", () => {
    const store = createAnnotationStore<Ann>();
    store.add([{ id: "a1", source: "tool" }]);
    const updated = store.update("a1", { id: "b2", text: "x" } as Partial<Ann>);
    expect(updated!.id).toBe("a1");
    expect(store.getAll().map((a) => a.id)).toEqual(["a1"]);
  });

  test("an annotation without a source cannot gain one via update", () => {
    const store = createAnnotationStore<Ann>();
    store.add([{ id: "a1", text: "reviewer-authored" }]);
    const updated = store.update("a1", { source: "fake-tool" } as Partial<Ann>);
    expect(updated!.source).toBeUndefined();
  });

  test("ordinary field updates still merge and bump the version", () => {
    const store = createAnnotationStore<Ann>();
    store.add([{ id: "a1", source: "tool", text: "before" }]);
    const v = store.version;
    const updated = store.update("a1", { text: "after", dismissed: true });
    expect(updated).toEqual({ id: "a1", source: "tool", text: "after", dismissed: true });
    expect(store.version).toBe(v + 1);
    expect(store.update("missing", { text: "x" })).toBeNull();
  });
});

// Owner decision 5: agents may read answers to `:::question` blocks but never
// write them. What regresses: the external-annotations API starts passing a
// `questionAnswer` through, so a script or agent could answer for the human.
describe("external annotations never carry questionAnswer", () => {
  const questionAnswer = { v: 1, key: "q-1a2b3c4d", kind: "single", prompt: "Which?", selected: ["A"] };

  test("POST drops it", () => {
    const r = transformPlanInput({ source: "agent", text: "Answer: A", originalText: "Which?", questionAnswer });
    if ("error" in r) throw new Error(r.error);
    expect(r.annotations[0]).not.toHaveProperty("questionAnswer");
  });

  test("PATCH drops it", () => {
    const r = validateAnnotationPatch("plan", { text: "edited", questionAnswer });
    if ("error" in r) throw new Error(r.error);
    expect(r.fields).toEqual({ text: "edited" });
  });
});

// #2588: an outside tool's context note is not the reviewer's comment. What
// regresses: the role is lost on POST (the note becomes a comment the review
// sends and posts), a PATCH turns a note into a comment or a comment into a
// note, or a note with nowhere to be drawn is stored.
describe("review context notes (role)", () => {
  test("POST keeps role context on a line or file note; feedback or no role is an ordinary comment", () => {
    const [line] = ok({ source: "why", role: "context", filePath: "src/a.ts", lineStart: 1, lineEnd: 2, text: "Moved here." });
    const [file] = ok({ source: "why", role: "context", scope: "file", filePath: "src/a.ts", text: "Split from b.ts." });
    const [feedback] = ok({ source: "why", role: "feedback", filePath: "src/a.ts", lineStart: 1, lineEnd: 1, text: "Fix." });
    const [plain] = ok({ source: "why", filePath: "src/a.ts", lineStart: 1, lineEnd: 1, text: "Fix." });
    expect([line.role, file.role]).toEqual(["context", "context"]);
    expect([isContextAnnotation(line), isContextAnnotation(file)]).toEqual([true, true]);
    expect(feedback).not.toHaveProperty("role");
    expect(plain).not.toHaveProperty("role");
    expect([isContextAnnotation(feedback), isContextAnnotation(plain)]).toEqual([false, false]);
  });

  test("POST refuses an unknown role and a context note with no file", () => {
    const unknown = transformReviewInput({ source: "why", role: "note", filePath: "a.ts", lineStart: 1, lineEnd: 1, text: "x" });
    expect("error" in unknown && unknown.error).toContain("invalid role");
    const general = transformReviewInput({ source: "why", role: "context", scope: "general", text: "x" });
    expect("error" in general && general.error).toContain("needs a file");
  });

  test("PATCH cannot set or clear the role", () => {
    for (const role of ["context", "feedback", null]) {
      const r = validateAnnotationPatch("review", { text: "edited", role });
      if ("error" in r) throw new Error(r.error);
      expect(r.fields).toEqual({ text: "edited" });
    }
  });
});

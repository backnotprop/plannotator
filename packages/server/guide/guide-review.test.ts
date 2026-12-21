import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import * as guideReview from "./guide-review";
import * as coreGuidePrompt from "@plannotator/shared/guide-prompt";
import {
  GUIDE_REVIEW_PROMPT,
  buildGuideMarkerOutputContract,
  buildGuideUserMessage,
  composeGuideMarkerPrompt,
  composeGuideMethodology,
  createGuideSession,
  repairGuideJsonText,
  parseGuideStreamOutput,
} from "./guide-review";
import { GUIDE_EXTRA_INSTRUCTIONS_MAX_CHARS } from "@plannotator/shared/guide";
import type { DiffType } from "../vcs";
import { extractMarkerNonce, markerClose, markerOpen } from "../marker-review";

// Pins the behaviors the PR-993 review rounds fixed. This module previously
// had NO direct coverage — the repair ladder and validation are pure logic
// exercised only end-to-end through live agent runs, which is exactly where
// regressions hide.

const FILES = ["src/a.ts", "src/b.ts", "src/c.ts"];
const PI_FIXTURE_NONCE = "pn0123456789ab";
const piInsufficientCreditsStdout = readFileSync(
  new URL("../fixtures/pi-insufficient-credits.ndjson", import.meta.url),
  "utf8",
);

function guideJson(sections: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ title: "T", intent: "I", sections, unplacedFiles: [], ...extra });
}

// validateGuideOutput's own coverage lives beside it in
// packages/core/guide-prompt.test.ts.

describe("guide prompt re-exports", () => {
  it("serves the published @plannotator/core/guide-prompt implementation, not a copy", () => {
    // External hosts (Workspaces) generate guides from @plannotator/core; the
    // in-app engines must run the very same prompt, schema and validator, so a
    // re-inlined server copy that could drift from the published one fails here.
    // (@plannotator/shared/guide-prompt is the one-line re-export of core.)
    for (const name of [
      "GUIDE_REVIEW_PROMPT",
      "GUIDE_SCHEMA_JSON",
      "GUIDE_NO_SECTIONS_ERROR",
      "buildGuideUserMessage",
      "validateGuideOutput",
    ] as const) {
      expect(guideReview[name]).toBe(coreGuidePrompt[name]);
    }
  });
});

describe("repairGuideJsonText", () => {
  it("passes valid JSON through", () => {
    const out = repairGuideJsonText(guideJson([{ title: "S", overview: "o", diffs: [{ file: "f" }] }]));
    expect(out?.sections?.length).toBe(1);
  });

  it("strips trailing commas outside strings (but not inside them)", () => {
    const text = `{"title":"a, b,","intent":"","sections":[{"title":"S","overview":"o","diffs":[{"file":"f"},]},],"unplacedFiles":[]}`;
    const out = repairGuideJsonText(text);
    expect(out?.sections?.length).toBe(1);
    expect((out as { title?: string })?.title).toBe("a, b,");
  });

  it("closes unbalanced brackets from truncated output, including a dangling string", () => {
    const truncated = `{"title":"T","intent":"","sections":[{"title":"S","overview":"cut off mid-sent`;
    const out = repairGuideJsonText(truncated);
    expect(out).not.toBeNull();
    expect(Array.isArray(out?.sections)).toBe(true);
  });

  it("returns null for hopeless input (fail-closed, recovery flow takes over)", () => {
    expect(repairGuideJsonText("not json at all")).toBeNull();
    expect(repairGuideJsonText("")).toBeNull();
  });
});

describe("parseGuideStreamOutput", () => {
  it("extracts structured_output from the last claude stream-json result event", () => {
    const guide = JSON.parse(guideJson([{ title: "S", overview: "o", diffs: [{ file: "f" }] }]));
    const stream = [
      JSON.stringify({ type: "system", subtype: "init" }),
      JSON.stringify({ type: "result", subtype: "success", structured_output: guide }),
    ].join("\n");
    const out = parseGuideStreamOutput(stream);
    expect(out?.sections?.length).toBe(1);
  });

  it("repairs a truncated final result line via the embedded structured_output value", () => {
    const guide = guideJson([{ title: "S", overview: "o", diffs: [{ file: "f" }] }]);
    // Simulate the NDJSON result event cut off mid-stream: valid prefix,
    // then the structured_output value truncated before its closing braces.
    const truncatedLine = `{"type":"result","structured_output":${guide.slice(0, guide.length - 20)}`;
    const out = parseGuideStreamOutput(truncatedLine);
    expect(out).not.toBeNull();
    expect(Array.isArray(out?.sections)).toBe(true);
  });

  // Multiple result events: see findClaudeStructuredOutput in claude-review.ts.
  it("reads an earlier result's guide when trailing results are empty or errors", () => {
    const guide = JSON.parse(guideJson([{ title: "Early", overview: "o", diffs: [{ file: "f" }] }]));
    const stream = [
      JSON.stringify({ type: "result", is_error: false, result_index: 0, structured_output: guide }),
      JSON.stringify({ type: "result", is_error: false, num_turns: 0, result_index: 1 }),
      JSON.stringify({ type: "result", is_error: true, num_turns: 0, result_index: 2 }),
    ].join("\n");
    expect(parseGuideStreamOutput(stream)?.sections?.[0]?.title).toBe("Early");
  });

  it("still repairs a truncated result line followed by an empty trailing result", () => {
    const guide = guideJson([{ title: "S", overview: "o", diffs: [{ file: "f" }] }]);
    const stream = [
      `{"type":"result","structured_output":${guide.slice(0, guide.length - 20)}`,
      JSON.stringify({ type: "result", is_error: false, num_turns: 0 }),
    ].join("\n");
    expect(Array.isArray(parseGuideStreamOutput(stream)?.sections)).toBe(true);
  });

  it("returns null when no result event carries a guide with sections", () => {
    const stream = [
      JSON.stringify({ type: "result", is_error: false, structured_output: { sections: [] } }),
      JSON.stringify({ type: "result", is_error: false, num_turns: 0 }),
    ].join("\n");
    expect(parseGuideStreamOutput(stream)).toBeNull();
  });
  it("returns null on empty stdout", () => {
    expect(parseGuideStreamOutput("")).toBeNull();
  });
});

describe("guide extra instructions (#1265)", () => {
  it("absent or blank instructions return the organizer prompt byte-identical", () => {
    expect(composeGuideMethodology()).toBe(GUIDE_REVIEW_PROMPT);
    expect(composeGuideMethodology("")).toBe(GUIDE_REVIEW_PROMPT);
    expect(composeGuideMethodology("   \n\t ")).toBe(GUIDE_REVIEW_PROMPT);
  });

  it("appends instructions after the full methodology, never replacing it", () => {
    const composed = composeGuideMethodology("Prefer product vocabulary over internal codenames.");
    expect(composed.startsWith(GUIDE_REVIEW_PROMPT)).toBe(true);
    expect(composed).toContain("## Additional reviewer instructions");
    expect(composed.endsWith("Prefer product vocabulary over internal codenames.")).toBe(true);
  });

  it("the longest instructions still fit one Windows command line with the marker contract and a review context", () => {
    const prompt = composeGuideMarkerPrompt("c".repeat(4_000), PI_FIXTURE_NONCE, "i".repeat(GUIDE_EXTRA_INSTRUCTIONS_MAX_CHARS));
    expect(prompt).toContain("i".repeat(GUIDE_EXTRA_INSTRUCTIONS_MAX_CHARS));
    expect(prompt.length).toBeLessThan(32_767 - 500);
  });

  it("truncates instructions past the length cap", () => {
    const long = "A".repeat(GUIDE_EXTRA_INSTRUCTIONS_MAX_CHARS) + "OVERFLOW";
    const composed = composeGuideMethodology(long);
    expect(composed).toContain("A".repeat(GUIDE_EXTRA_INSTRUCTIONS_MAX_CHARS));
    expect(composed).not.toContain("OVERFLOW");
  });

  it("marker prompt without instructions keeps the exact pre-feature byte layout", () => {
    const nonce = PI_FIXTURE_NONCE;
    const expected =
      GUIDE_REVIEW_PROMPT + "\n\n" + buildGuideMarkerOutputContract(nonce) + "\n\n---\n\n" + "msg";
    expect(composeGuideMarkerPrompt("msg", nonce)).toBe(expected);
    expect(composeGuideMarkerPrompt("msg", nonce, "  ")).toBe(expected);
  });

  it("marker prompt with instructions carries the appended section before the output contract", () => {
    const composed = composeGuideMarkerPrompt("msg", PI_FIXTURE_NONCE, "Never invent ticket IDs.");
    const sectionAt = composed.indexOf("## Additional reviewer instructions");
    const contractAt = composed.indexOf("## Output contract");
    expect(sectionAt).toBeGreaterThan(-1);
    expect(contractAt).toBeGreaterThan(sectionAt);
    expect(composed).toContain("Never invent ticket IDs.");
  });

  it("nonce-shaped tags in instructions are defanged so first-match nonce recovery stays correct", () => {
    // The instructions section precedes the output contract, and
    // extractMarkerNonce takes the FIRST tag-shaped match in the prompt: a
    // pasted example tag would hijack recovery and fail a valid marker run.
    const evil = "Wrap output like <plannotator-review-json:pnabc123def456> as before.";
    expect(composeGuideMethodology(evil)).not.toMatch(/<\/?plannotator-review-json:pn[0-9a-f]{12}>/);
    expect(composeGuideMethodology(evil)).toContain("[marker tag removed]");
    const composed = composeGuideMarkerPrompt("msg", PI_FIXTURE_NONCE, evil);
    expect(extractMarkerNonce(composed)).toBe(PI_FIXTURE_NONCE);
  });

  it("buildCommand without instructions produces the exact prior claude prompt bytes", async () => {
    const session = createGuideSession();
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: "diff",
      diffType: "uncommitted" as DiffType,
      config: { engine: "claude" },
    });
    const userMessage = buildGuideUserMessage("diff", "uncommitted" as DiffType, undefined, undefined, undefined);
    expect(built.prompt).toBe(GUIDE_REVIEW_PROMPT + "\n\n---\n\n" + userMessage);
    expect(built.stdinPrompt).toBe(built.prompt);
  });

  it("buildCommand threads config.instructions into the claude prompt", async () => {
    const session = createGuideSession();
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: "diff",
      diffType: "uncommitted" as DiffType,
      config: { engine: "claude", instructions: "Use product names." },
    });
    expect(built.prompt).toContain("## Additional reviewer instructions");
    expect(built.prompt).toContain("Use product names.");
    expect(built.prompt!.startsWith(GUIDE_REVIEW_PROMPT)).toBe(true);
  });

  it("repair launches ignore instructions (mechanical fix, not a content rewrite)", async () => {
    const session = createGuideSession();
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: "diff",
      diffType: "uncommitted" as DiffType,
      config: { engine: "claude", instructions: "Use product names." },
      repair: { payload: "{}" },
    });
    expect(built.label).toBe("Guide Repair");
    expect(built.prompt).not.toContain("## Additional reviewer instructions");
    expect(built.prompt).not.toContain("Use product names.");
  });
});

describe("createGuideSession Claude completion with several result events", () => {
  it("captures the newest result's structured_output for repair, not a trailing empty result", async () => {
    const jobId = "claude-invalid-then-empty";
    // An output the parse rejects (no sections), then a trailing empty result:
    // the repair UI must still get the rejected output to start from.
    const rejected = { title: "T", intent: "I", sections: [] };
    const stdout = [
      JSON.stringify({ type: "result", is_error: false, result_index: 0, structured_output: rejected }),
      JSON.stringify({ type: "result", is_error: false, num_turns: 0, result_index: 1 }),
    ].join("\n");
    const session = createGuideSession();
    const result = await session.onJobComplete({ job: { id: jobId, engine: "claude" }, meta: { stdout }, changedFiles: FILES });
    expect(result.summary).toBeNull();
    expect(JSON.parse(session.getFailedPayload(jobId) ?? "null")).toEqual(rejected);
  });

  it("completes a guide delivered by an earlier result event", async () => {
    const jobId = "claude-valid-then-empty";
    const guide = JSON.parse(guideJson([{ title: "Early", overview: "o", diffs: [{ file: "src/a.ts", summary: "A." }] }]));
    const stdout = [
      JSON.stringify({ type: "result", is_error: false, result_index: 0, structured_output: guide }),
      JSON.stringify({ type: "result", is_error: true, num_turns: 0, result_index: 1 }),
    ].join("\n");
    const session = createGuideSession();
    const result = await session.onJobComplete({ job: { id: jobId, engine: "claude" }, meta: { stdout }, changedFiles: FILES });
    expect(result.summary?.correctness).toBe("Guide Generated");
    expect(session.getGuide(jobId)?.sections[0].title).toBe("Early");
  });
});

describe("createGuideSession marker completion", () => {
  it("surfaces a Pi provider failure instead of classifying exit-0 NDJSON as malformed guide output", async () => {
    const session = createGuideSession();
    const result = await session.onJobComplete({
      job: {
        id: "pi-insufficient-credits",
        engine: "pi",
        prompt: composeGuideMarkerPrompt("Review the changed files.", PI_FIXTURE_NONCE),
      },
      meta: { stdout: piInsufficientCreditsStdout },
      changedFiles: FILES,
    });

    expect(result).toEqual({ summary: null, error: "Insufficient API credits" });
    expect(session.failedPayloads.has("pi-insufficient-credits")).toBe(false);
  });

  it("keeps ordinary malformed Pi output on the strict parse and repair path", async () => {
    const jobId = "pi-malformed-guide";
    const stdout = JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "I could not format the guide." }],
        stopReason: "stop",
      },
    });
    const session = createGuideSession();

    const result = await session.onJobComplete({
      job: {
        id: jobId,
        engine: "pi",
        prompt: composeGuideMarkerPrompt("Review the changed files.", PI_FIXTURE_NONCE),
      },
      meta: { stdout },
      changedFiles: FILES,
    });

    expect(result).toEqual({ summary: null });
    expect(session.failedPayloads.has(jobId)).toBe(true);
    expect(session.getGuide(jobId)).toBeNull();
  });

  it("preserves a valid marker guide after an earlier transient Pi error event", async () => {
    const jobId = "pi-recovered-guide";
    const validGuide = guideJson([
      {
        title: "Recovered",
        overview: "The retry completed.",
        diffs: [{ file: "src/a.ts", summary: "Updates A." }],
      },
    ]);
    const transientErrorPrefix = piInsufficientCreditsStdout
      .trimEnd()
      .split("\n")
      .slice(0, 5)
      .join("\n");
    const successfulMessage = JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{
          type: "text",
          text: `${markerOpen(PI_FIXTURE_NONCE)}\n${validGuide}\n${markerClose(PI_FIXTURE_NONCE)}`,
        }],
        stopReason: "stop",
      },
    });
    const session = createGuideSession();

    const result = await session.onJobComplete({
      job: {
        id: jobId,
        engine: "pi",
        prompt: composeGuideMarkerPrompt("Review the changed files.", PI_FIXTURE_NONCE),
      },
      meta: { stdout: `${transientErrorPrefix}\n${successfulMessage}\n` },
      changedFiles: FILES,
    });

    expect(result.error).toBeUndefined();
    expect(result.summary?.correctness).toBe("Guide Generated");
    expect(session.getGuide(jobId)?.sections[0].title).toBe("Recovered");
  });
});

describe("createGuideSession launch review memo (portable export)", () => {
  const review = (n: number) => ({
    rawPatch: `diff --git a/f${n}.ts b/f${n}.ts\n`,
    gitRef: "HEAD",
    source: { kind: "local" as const },
  });

  it("records the launch review on the failure path too, so a repair or export sees the same diff", async () => {
    const session = createGuideSession();
    await session.onJobComplete({
      job: { id: "failed-1", engine: "pi", prompt: composeGuideMarkerPrompt("x", PI_FIXTURE_NONCE) },
      meta: { stdout: "not json" },
      changedFiles: FILES,
      launchReview: review(1),
    });
    expect(session.getGuide("failed-1")).toBeNull();
    expect(session.getLaunchReview("failed-1")).toEqual(review(1));
    expect(session.getLaunchReview("never")).toBeNull();
  });

  it("keeps only the most recent launch reviews (each carries a full patch)", async () => {
    const session = createGuideSession();
    for (let i = 0; i < 25; i++) {
      await session.onJobComplete({
        job: { id: `job-${i}`, engine: "pi", prompt: composeGuideMarkerPrompt("x", PI_FIXTURE_NONCE) },
        meta: { stdout: "not json" },
        changedFiles: FILES,
        launchReview: review(i),
      });
    }
    expect(session.launchReviews.size).toBe(20);
    expect(session.getLaunchReview("job-0")).toBeNull();
    expect(session.getLaunchReview("job-24")).toEqual(review(24));
  });
});

// #3798: the prompt stays `-p <prompt>` while it fits on the command line, and
// a prompt too long for any platform's command line (over 1 MiB) reaches the
// job as stdinPrompt instead.
describe("createGuideSession with Copilot CLI (#3798)", () => {
  it("keeps an ordinary Guided Review prompt in -p", async () => {
    const session = createGuideSession();
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: "diff --git a/small.ts b/small.ts\n+const line = 1;\n",
      diffType: "uncommitted" as DiffType,
      config: { engine: "copilot", model: "claude-sonnet-5" },
    });
    expect(built.engine).toBe("copilot");
    expect(built.stdinPrompt).toBeUndefined();
    expect(built.command.slice(-2)).toEqual(["-p", built.prompt]);
  });

  it("passes an oversized Guided Review prompt (with embedded patch) via stdinPrompt instead of argv", async () => {
    const session = createGuideSession();
    const largePatch = "diff --git a/big.ts b/big.ts\n" + "+const line = 1;\n".repeat(70_000);
    expect(largePatch.length).toBeGreaterThan(1_048_576);
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: largePatch,
      diffType: "uncommitted" as DiffType,
      options: { prDiffScope: "full-stack" },
      prMetadata: { platform: "github", url: "https://github.com/org/repo/pull/42" } as never,
      config: { engine: "copilot", model: "claude-sonnet-5" },
    });
    expect(built.engine).toBe("copilot");
    expect(built.stdinPrompt).toBe(built.prompt);
    expect(built.prompt).toContain(largePatch);
    expect(built.command).not.toContain("-p");
    expect(built.command.join(" ").length).toBeLessThan(2_000);
  });

  it("passes an oversized Guide Repair prompt via stdinPrompt instead of argv", async () => {
    const session = createGuideSession();
    const brokenPayload = '{"sections": [' + '{"title": "x"},'.repeat(75_000);
    expect(brokenPayload.length).toBeGreaterThan(1_048_576);
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: "",
      diffType: "uncommitted" as DiffType,
      config: { engine: "copilot", model: "claude-sonnet-5" },
      repair: { payload: brokenPayload },
    });
    expect(built.engine).toBe("copilot");
    expect(built.label).toBe("Guide Repair");
    expect(built.stdinPrompt).toBe(built.prompt);
    expect(built.prompt).toContain(brokenPayload);
    expect(built.command).not.toContain("-p");
    expect(built.command.join(" ").length).toBeLessThan(2_000);
  });
});

// Antigravity (an ACP engine) runs Guided Reviews over `agy acp --sandbox`
// using the shared marker-block contract, with prompt delivered via stdinPrompt.
// guide-review.ts is vendored into the Pi server, so this covers both runtimes.
describe("createGuideSession supports Antigravity (ACP marker engine)", () => {
  it("builds a sandboxed ACP guide command with prompt on stdinPrompt and parses its marker output", async () => {
    const session = createGuideSession();
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: "diff --git a/small.ts b/small.ts\n+const line = 1;\n",
      diffType: "uncommitted" as DiffType,
      changedFiles: [{ path: "small.ts", additions: 1, deletions: 0 }],
      config: { engine: "antigravity", model: "gemini-4-neon-high", thinking: "low" },
    });
    expect(built.engine).toBe("antigravity");
    expect(built.label).toBe("Guided Review");
    expect(built.command).toEqual(["agy", "acp", "--sandbox"]);
    expect(built.captureStdout).toBe(true);
    expect(built.model).toBe("gemini-4-neon-high");
    expect(built.thinking).toBe("low");
    expect(built.stdinPrompt).toBe(built.prompt);
    expect(built.prompt).toContain("Run each command on its own as one simple invocation");
    const nonce = extractMarkerNonce(built.prompt ?? "");
    expect(nonce).not.toBeNull();

    const guide = {
      title: "Add line constant",
      intent: "Introduces a single constant in small.ts.",
      sections: [
        {
          title: "Constant definition",
          overview: "Adds `line` to `small.ts`.",
          diffs: [{ file: "small.ts", summary: "Defines `line = 1`." }],
        },
      ],
      unplacedFiles: [],
    };
    const stdout = [
      JSON.stringify({ type: "session", model: "gemini-4-neon-high", effort: "low" }),
      JSON.stringify({ type: "text", text: `Done.\n${markerOpen(nonce!)}\n${JSON.stringify(guide)}\n${markerClose(nonce!)}\n` }),
      JSON.stringify({ type: "end", stopReason: "end_turn" }),
    ].join("\n");

    const completed = await session.onJobComplete({
      job: { id: "agy-guide-1", engine: "antigravity", prompt: built.prompt },
      meta: { stdout },
      changedFiles: ["small.ts"],
    });
    expect(completed.error).toBeUndefined();
    expect(completed.summary?.correctness).toBe("Guide Generated");
    expect(session.getGuide("agy-guide-1")?.sections[0]?.diffs[0]?.file).toBe("small.ts");
  });

  it("uses low effort (not minimal) for Antigravity repair jobs", async () => {
    const session = createGuideSession();
    const brokenPayload = '{"title":"T","sections":[{"title":"S","overview":"O","diffs":[{"file":"small.ts",';
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: "diff --git a/small.ts b/small.ts\n+const line = 1;\n",
      diffType: "uncommitted" as DiffType,
      config: { engine: "antigravity", model: "gemini-4-neon-high" },
      repair: { payload: brokenPayload },
    });
    expect(built.engine).toBe("antigravity");
    expect(built.label).toBe("Guide Repair");
    expect(built.command).toEqual(["agy", "acp", "--sandbox"]);
    expect(built.thinking).toBe("low");
    expect(built.stdinPrompt).toBe(built.prompt);
    expect(built.prompt).toContain(brokenPayload);
  });

  it("surfaces ACP stopReason errors when marker parsing fails", async () => {
    const session = createGuideSession();
    const built = await session.buildCommand({
      cwd: "/tmp",
      patch: "diff --git a/small.ts b/small.ts\n+const line = 1;\n",
      diffType: "uncommitted" as DiffType,
      config: { engine: "antigravity" },
    });
    const stdout = [
      JSON.stringify({ type: "text", text: "Truncated response without marker." }),
      JSON.stringify({ type: "end", stopReason: "max_tokens" }),
    ].join("\n");
    const completed = await session.onJobComplete({
      job: { id: "agy-guide-err", engine: "antigravity", prompt: built.prompt },
      meta: { stdout },
      changedFiles: ["small.ts"],
    });
    expect(completed.summary).toBeNull();
    expect(completed.error).toBe("Antigravity reached its token limit before it finished.");
  });
});

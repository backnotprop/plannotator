import { describe, expect, test } from "bun:test";
import { reviewLiveSessionOf, reviewLiveTargetOf, reviewLiveTargetOfOpenCode, takeReviewLiveKey } from "./review-live";

describe("who opened the review, as each host says it", () => {
  test("Claude Code's session tag names the session; anything else names none", () => {
    expect(reviewLiveTargetOf("claude-code:2f0c9a1e-7b")).toEqual({ host: "claude-code", session: "2f0c9a1e-7b" });
    for (const tag of [undefined, "", "claude-code", ":x", "claude-code:"]) expect(reviewLiveTargetOf(tag)).toBeNull();
  });

  test("OpenCode's inboxSession is its session; an older plugin sends none and a strange value is dropped", () => {
    expect(reviewLiveTargetOfOpenCode("ses_7d21abc")).toEqual({ host: "opencode", session: "ses_7d21abc" });
    for (const value of [undefined, null, 42, "", "a b", "x".repeat(201)]) expect(reviewLiveTargetOfOpenCode(value)).toBeNull();
  });

  test("a review the Inbox opened names its thread and key; one an agent opened names none", () => {
    expect(reviewLiveSessionOf({ PLANNOTATOR_REVIEW_LIVE_THREAD: "msg_01ABC", PLANNOTATOR_REVIEW_LIVE_KEY: "branch:fix/x" })).toEqual({ thread: "msg_01ABC", key: "branch:fix/x", title: "branch:fix/x" });
    expect(reviewLiveSessionOf({})).toBeNull();
    expect(reviewLiveSessionOf({ PLANNOTATOR_REVIEW_LIVE_THREAD: "../x", PLANNOTATOR_REVIEW_LIVE_KEY: "k" })).toBeNull();
  });

  test("a --patch-file review takes a caller-named patch: key and leaves none behind", () => {
    const env: Record<string, string | undefined> = { PLANNOTATOR_REVIEW_LIVE_KEY: " patch:users/me/fix ", PLANNOTATOR_REVIEW_LIVE_TITLE: "Fix" };
    expect(takeReviewLiveKey(env, true)).toEqual({ key: "patch:users/me/fix", title: "Fix" });
    expect(env).toEqual({});
  });

  test("a hand-set key is ignored outside a --patch-file review, or when it is not patch:<name>", () => {
    for (const [key, patchFile] of [["patch:x", false], ["branch:main", true], ["pr:https://github.com/o/r/pull/1", true], ["patch:", true], ["patch: ", true], ["  ", true], ["patch:a\tb", true], [`patch:${"x".repeat(600)}`, true]] as const) {
      const env: Record<string, string | undefined> = { PLANNOTATOR_REVIEW_LIVE_KEY: key };
      expect(takeReviewLiveKey(env, patchFile)).toBeNull();
      expect(env).toEqual({});
    }
  });

  test("an Inbox-reopened review keeps its key and its environment", () => {
    const env: Record<string, string | undefined> = { PLANNOTATOR_REVIEW_LIVE_THREAD: "msg_01ABC", PLANNOTATOR_REVIEW_LIVE_KEY: "pr:https://github.com/o/r/pull/1", PLANNOTATOR_REVIEW_LIVE_TITLE: "Fix" };
    expect(takeReviewLiveKey(env, false)).toEqual({ key: "pr:https://github.com/o/r/pull/1", title: "Fix" });
    expect(env.PLANNOTATOR_REVIEW_LIVE_KEY).toBe("pr:https://github.com/o/r/pull/1");
  });
});

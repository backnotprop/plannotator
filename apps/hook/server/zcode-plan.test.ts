import { describe, expect, test } from "bun:test";
import { zcodePlanDeniedMessage, zcodePlanHookOutput } from "./zcode-plan";

describe("ZCode plan decisions", () => {
  test("an approval carries the reviewed plan over a stale inline one, keeps the other input, and changes no mode", () => {
    const toolInput = { plan: "# Old plan", planFilePath: "/work/.zcode/plans/p.md", extra: 1 };
    expect(JSON.parse(zcodePlanHookOutput({ approved: true }, { toolInput, plan: "# Reviewed plan" }))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: {
          behavior: "allow",
          updatedInput: { plan: "# Reviewed plan", planFilePath: "/work/.zcode/plans/p.md", extra: 1 },
        },
      },
    });
  });

  test("a deny carries the feedback and the ZCode tool name, with no feedback file", () => {
    const output = JSON.parse(zcodePlanHookOutput({ approved: false, feedback: "Use an LRU." })) as {
      hookSpecificOutput: { decision: Record<string, unknown> };
    };
    expect(output.hookSpecificOutput.decision.behavior).toBe("deny");
    expect(output.hookSpecificOutput.decision.message).toContain("Use an LRU.");
    expect(output.hookSpecificOutput.decision.message).toContain("ExitPlanMode");
    expect(output.hookSpecificOutput.decision.message).not.toContain("plan-feedback");
    expect(output.hookSpecificOutput.decision.updatedInput).toBeUndefined();
    expect(output.hookSpecificOutput.decision.updatedPermissions).toBeUndefined();
  });

  test("answersOnly selects the answered prompt, not the denied one", () => {
    const answered = zcodePlanDeniedMessage({ approved: false, answersOnly: true });
    const output = JSON.parse(zcodePlanHookOutput({ approved: false, answersOnly: true })) as {
      hookSpecificOutput: { decision: { message: string } };
    };
    expect(output.hookSpecificOutput.decision.message).toBe(answered);
    expect(output.hookSpecificOutput.decision.message).not.toBe(
      zcodePlanDeniedMessage({ approved: false }),
    );
  });
});

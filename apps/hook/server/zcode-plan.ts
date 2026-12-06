/**
 * ZCode plan review: the PermissionRequest hook on `ExitPlanMode`.
 *
 * ZCode sends the Claude Code-compatible payload (snake_case plus the internal
 * camelCase fields): `hook_event_name`, `tool_name`, `tool_input` (`plan`
 * inline, `planFilePath` when the host wrote one), `session_id`,
 * `transcript_path`, `cwd`, `permission_mode`. Its own `ZCODE_*` variables
 * name the hook process, so the origin is detected as zcode (or passed with
 * `--origin zcode` by the plugin).
 *
 * What the decision does in ZCode:
 * - allow: the tool runs; no `updatedInput`/`updatedPermissions` are sent, so
 *   there is no Claude-only `setMode` and the approved plan is the one ZCode
 *   already has in `tool_input`.
 * - deny: ZCode ends the turn with `plan_exit_denied` (its tool executor stops
 *   the turn for a denied ExitPlanMode unless the native plan card set the
 *   internal `reasonSource: "plan_approval_feedback"`, which a hook cannot).
 *   The deny message carries the reviewer's feedback and reaches the agent;
 *   there is no feedback file and no follow-up delivery path.
 */

import { composePlanDeniedMessage, getPlanToolName } from "@plannotator/shared/prompts";

export interface ZcodePlanDecision {
  approved: boolean;
  feedback?: string;
  answersOnly?: boolean;
}

/** The deny text: the shared deny prompt with the reviewer's feedback. */
export function zcodePlanDeniedMessage(result: ZcodePlanDecision): string {
  return composePlanDeniedMessage("zcode", undefined, {
    toolName: getPlanToolName("zcode"),
    planFileRule: "",
    feedback: result.feedback || "Plan changes requested",
  }, { answersOnly: result.answersOnly });
}

/**
 * The hook's stdout for a review decision, in ZCode's PermissionRequest shape.
 *
 * Approve is a bare allow, the shape tried in a real ZCode. No `updatedInput`:
 * nobody has confirmed ZCode accepts it. So a plan file edited after ZCode
 * took its copy is approved as ZCode holds it.
 */
export function zcodePlanHookOutput(result: ZcodePlanDecision): string {
  if (result.approved) {
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow" },
      },
    });
  }
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: {
        behavior: "deny",
        message: zcodePlanDeniedMessage(result),
      },
    },
  });
}

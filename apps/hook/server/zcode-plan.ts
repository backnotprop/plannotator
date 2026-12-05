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
 * - allow: the tool runs; `updatedInput` carries the reviewed plan (see
 *   zcodePlanHookOutput) and no `updatedPermissions` are sent, so there is no
 *   Claude-only `setMode`.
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
 * An approval echoes the tool input with the plan the person reviewed (read
 * from `planFilePath` when the host wrote one), as the Claude Code hook does,
 * so an approval names that version and not a stale inline snapshot. No
 * `updatedPermissions`: the hook never changes ZCode's mode.
 */
export function zcodePlanHookOutput(
  result: ZcodePlanDecision,
  reviewed?: { toolInput?: Record<string, unknown>; plan: string },
): string {
  if (result.approved) {
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: {
          behavior: "allow",
          ...(reviewed && { updatedInput: { ...reviewed.toolInput, plan: reviewed.plan } }),
        },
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

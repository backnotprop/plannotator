import type { Origin } from "@plannotator/shared/agents";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { getAnnotateApprovedWithNotesPrompt } from "@plannotator/shared/prompts";
import { annotateDecisionRecord, type AnnotateOutcome, type AnnotateTarget } from "./strict-annotate-result";

export type { AnnotateOutcome } from "./strict-annotate-result";

export interface AnnotateOutputOptions {
  hook: boolean;
  json: boolean;
}

export interface AnnotateApprovalCapabilityOptions {
  gate: boolean;
  hook: boolean;
}

export interface AnnotateClientLeaseCapabilityOptions extends AnnotateOutputOptions {
  gate: boolean;
  /** True for remote/shared sessions, where a lost tab connection is expected and not abandonment. */
  isRemote: boolean;
}

/**
 * What a plaintext approval WITH notes is framed with: the configured
 * approved-with-notes prompt, the same framing the result file, OpenCode and Pi
 * deliver. `context` names the file/folder/URL (`File: <path>`); annotate-last
 * has none.
 */
export interface AnnotateApprovalNotesContext {
  runtime?: Origin;
  context?: string;
  config?: PlannotatorConfig;
}

const APPROVED_PLAINTEXT_MARKER = "The user approved.";

/**
 * Whether an approval can carry a note to the agent, which is what shows
 * "Approve with a note…" / "Approve with notes" in the annotate header. Every
 * gated output delivers it (JSON as `feedback`, plaintext as the
 * approved-with-notes message, and the Claude Code mod's result file, which a
 * plaintext launch also writes) except `--hook`, whose protocol has no message
 * on approval.
 */
export function supportsAnnotateApprovalNotes(
  options: AnnotateApprovalCapabilityOptions,
): boolean {
  return options.gate && !options.hook;
}

/**
 * Local direct structured annotate gates (`--gate --json`, not `--hook`, not
 * a remote/shared session) are the only transport where a tab's abandonment
 * can be safely resolved automatically — the caller is already blocked on a
 * structured decision and no other protocol (hook JSON, plaintext) depends on
 * the exact timing of the response.
 */
export function supportsAnnotateClientLease(
  options: AnnotateClientLeaseCapabilityOptions,
): boolean {
  return options.gate && options.json && !options.hook && !options.isRemote;
}

/**
 * Per-session facts a `--json` record adds. `target` is what the session
 * was of, in full (absolute path, URL, or a bundle's files), so a consumer
 * that delivers the decision as a message (the OpenCode CLI bridge) names it
 * from the CLI's own resolution, never from the words it passed in. Additive:
 * plaintext and `--hook` output never carry it; the strict gate record does.
 */
export interface AnnotateOutcomeExtra {
  target?: AnnotateTarget;
}

export function formatAnnotateOutcome(
  result: AnnotateOutcome,
  options: AnnotateOutputOptions,
  /** The approval-notes framing (plaintext) and the session's target (`--json`). */
  extra: AnnotateApprovalNotesContext & AnnotateOutcomeExtra = {},
): string | null {
  if (options.hook) {
    if (result.approved || result.exit) return null;
    return result.feedback
      ? JSON.stringify({ decision: "block", reason: result.feedback })
      : null;
  }

  if (options.json) return annotateDecisionRecord(result, extra.target, { nothingToSend: true });

  if (result.exit) return null;
  if (result.approved) {
    // A bare approval keeps the legacy marker byte for byte; only an approval
    // that carries a note (gate sessions, "Approve with a note…") is framed.
    const feedback = result.feedback?.trim() ? result.feedback : "";
    if (!feedback) return APPROVED_PLAINTEXT_MARKER;
    return getAnnotateApprovedWithNotesPrompt(extra.runtime, extra.config, {
      context: extra.context,
      feedback,
    });
  }
  return result.feedback || null;
}

export function createAnnotateOutcomeEmitter(
  options: AnnotateOutputOptions,
): (result: AnnotateOutcome, extra?: AnnotateApprovalNotesContext & AnnotateOutcomeExtra) => void {
  return (result, extra) => {
    const output = formatAnnotateOutcome(result, options, extra);
    if (output !== null) console.log(output);
  };
}

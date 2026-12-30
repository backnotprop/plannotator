import type { DecisionActionId, DecisionExtraActionId } from "@plannotator/ui/utils/decisionSpec";

/**
 * Pure transport routing for the plan-review decision control (#1057).
 *
 * `buildDecisionSpec({ app: 'plan' })` decides what the header offers; this
 * decides where each choice goes, on plan review's two existing transports
 * and nothing else: `/api/deny` (feedback, answers-only when the only
 * feedback is answers) and `/api/approve` (with the session's feedback as
 * notes, or bare). Kept pure so the exhaustive switch below fails the build
 * when the spec gains an id without a route.
 */
export type PlanDecisionRoute =
  /** The visible primary: approve when nothing is ready, else deny. */
  | { kind: "primary" }
  /** Commit the note as a GLOBAL_COMMENT, then submit on the next render
   *  (the annotate mechanism, #1436). `deny` sends it as feedback; `approve`
   *  sends it as the approval's notes (only offered where delivered). */
  | { kind: "note"; route: "deny" | "approve" }
  /** /api/approve. `discardFeedback` omits `feedback` from the body: the
   *  confirmed "Approve, discard …" row. Otherwise the session's feedback
   *  rides along, exactly as plan Approve always sent it. */
  | { kind: "approve"; discardFeedback: boolean }
  /** /api/host-dialog: "Decide in Claude Code instead". No decision; the
   *  review closes and Claude Code's own plan dialog asks the person. */
  | { kind: "decide-in-host" };

export function resolvePlanDecisionAction(id: DecisionActionId | DecisionExtraActionId): PlanDecisionRoute {
  switch (id) {
    case "decide-in-host":
      return { kind: "decide-in-host" };
    case "primary":
      return { kind: "primary" };
    case "note-with-approval":
      return { kind: "note", route: "approve" };
    case "request-changes":
    case "note-with-feedback":
      return { kind: "note", route: "deny" };
    case "approve-with-notes":
      return { kind: "approve", discardFeedback: false };
    case "discard-and-finish":
      return { kind: "approve", discardFeedback: true };
  }
}

/**
 * What already settled the review when a decision arrives second (another
 * tab decided first): the server answers `duplicate` with it, so this tab's
 * screen says what really happened. Undefined for a first decision, or an
 * older server that does not say.
 */
export async function settledElsewhere(res: Response): Promise<"approved" | "denied" | "handed-over" | undefined> {
  const body = (await res.json().catch(() => null)) as { duplicate?: unknown; decision?: unknown } | null;
  if (body?.duplicate !== true) return undefined;
  return body.decision === "approved" || body.decision === "denied" || body.decision === "handed-over" ? body.decision : undefined;
}

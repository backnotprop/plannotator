/**
 * Non-blocking plan review: the decisions behind the `tool.call` hook on
 * ExitPlanMode and the `classic.PermissionRequest` answer. Pure.
 */

import { isAbsolutePath } from './paths'

/** Claude Code's plan-mode tool. */
export const PLAN_TOOL = 'ExitPlanMode'

/** The annotate cap the CLI applies to a plan file it trusts (MAX_ANNOTATABLE_FILE_BYTES). */
export const MAX_PLAN_FILE_BYTES = 2 * 1024 * 1024

/**
 * Whether the plan file named by ExitPlanMode may be read instead of its
 * inline `plan` (the #1667 stale-snapshot fix, mirrored from
 * `apps/hook/server/claude-plan.ts`): an absolute `.md` path.
 * The caller also requires a regular file within MAX_PLAN_FILE_BYTES.
 */
export function isTrustablePlanPath(path: unknown): path is string {
  return typeof path === 'string' && isAbsolutePath(path) && /\.md$/i.test(path)
}

/** Hash input: trailing whitespace is not a different plan. */
export function normalizePlanForHash(plan: string): string {
  return plan.replace(/\s+$/, '')
}

/** The approval the reviewer gave, waiting for Claude's next ExitPlanMode. */
export interface PendingApproval {
  hash: string
  plan: string
  permissionMode?: string
  version: number
  /**
   * Not an approval: "Decide in Claude Code instead". The next call for this
   * plan is passed on with no allow from the mod (the classic hook stays
   * silent), so Claude Code shows its own plan dialog for it.
   */
  hostDialog?: true
}

/** The open review of this session, if any. */
export interface OpenPlanReview {
  launchId: string
  dir: string
  version: number
  revisionSeq: number
  url?: string
}

export type PlanCallAction =
  | { kind: 'pass-approved'; approval: PendingApproval }
  | { kind: 'revise'; review: OpenPlanReview }
  | { kind: 'start' }

/** What an ExitPlanMode call does, given the session's plan review state. */
export function planCallAction(
  planHash: string,
  state: { approval: PendingApproval | null; open: OpenPlanReview | null },
): PlanCallAction {
  if (state.approval && state.approval.hash === planHash) return { kind: 'pass-approved', approval: state.approval }
  if (state.open) return { kind: 'revise', review: state.open }
  return { kind: 'start' }
}

/**
 * The approved call's record for the plugin's own PermissionRequest command
 * hook (#2007). On Team/Enterprise accounts Claude Code seats its built-in
 * guard (`cc-plugin-sec-default`) above the person's plugins, and it sends
 * `classic.PermissionRequest` past this mod. The event then reaches the
 * command hook (`plannotator`), which reads this record and allows the call
 * instead of opening a second review. Written while the approved call is in
 * flight, removed when it settles.
 *
 * A copy of the CLI's contract (`apps/hook/server/mod-plan-approval.ts`; a
 * hooks module imports only its own files); `mod-plan-approval.test.ts` keeps
 * them equal.
 */
export const PLAN_APPROVALS_DIR = 'plan-approvals'
export const PLAN_APPROVAL_RECORD_VERSION = 1
/**
 * "Decide in Claude Code instead": a version an older command hook does not
 * know, so it skips the record (and opens its own review) instead of reading
 * it as an approval and allowing the call.
 */
export const PLAN_HANDOVER_RECORD_VERSION = 2

export interface PlanApprovalRecord {
  v: typeof PLAN_APPROVAL_RECORD_VERSION | typeof PLAN_HANDOVER_RECORD_VERSION
  hash: string
  plan: string
  permissionMode?: string
  at: number
  /** "Decide in Claude Code instead": the command hook gives no decision, Claude Code's own plan dialog asks. */
  hostDialog?: true
}

export function planApprovalRecord(approval: PendingApproval, at: number): PlanApprovalRecord {
  return {
    v: approval.hostDialog ? PLAN_HANDOVER_RECORD_VERSION : PLAN_APPROVAL_RECORD_VERSION,
    hash: approval.hash,
    plan: approval.plan,
    ...(approval.permissionMode ? { permissionMode: approval.permissionMode } : {}),
    at,
    ...(approval.hostDialog ? { hostDialog: true as const } : {}),
  }
}

/** The `classic.PermissionRequest` decision that lets the approved plan through. */
export function approvedPermissionDecision(toolInput: unknown, approval: PendingApproval) {
  const input = toolInput && typeof toolInput === 'object' ? (toolInput as Record<string, unknown>) : {}
  return {
    behavior: 'allow' as const,
    // Claude Code drops an ExitPlanMode allow without updatedInput (>= 2.1.199);
    // carry the approved text so execution starts from what the reviewer saw.
    updatedInput: { ...input, plan: approval.plan },
    ...(approval.permissionMode
      ? { updatedPermissions: [{ type: 'setMode' as const, mode: approval.permissionMode, destination: 'session' as const }] }
      : {}),
  }
}

// --- Copy (what Claude reads in the denied ExitPlanMode result) -----------

export function waitingDenyText(version: number, url?: string): string {
  // The link ends its line: a terminal links up to the next space, so a `).` after it would be part of the link.
  const where = url ? `: ${url}\n` : '. '
  return `Plan v${version} is open in Plannotator for the user's review${where}It is NOT approved. Stay in plan mode and do not implement. End your turn. The user's decision will arrive as a message from the plannotator plugin. Until then you may answer questions, and you may revise the plan by calling ExitPlanMode again.`
}

export function revisedDenyText(version: number): string {
  return `Plan v${version} replaced v${version - 1} in the open review. Still not approved. End your turn and wait for the decision.`
}

export function unchangedDenyText(version: number): string {
  return `Plan v${version} is unchanged and still in review. It is NOT approved. End your turn and wait for the decision.`
}

export function decidingDenyText(): string {
  return 'The user is recording a decision on the plan in Plannotator right now, so this revision was not added. It is NOT approved. End your turn and wait for the decision message from the plannotator plugin.'
}

export function revisionPendingDenyText(version: number): string {
  return `Plan v${version} was sent to the open Plannotator review. It is NOT approved. End your turn and wait for the decision.`
}

/**
 * Whether a `plannotator claude-mod-plan` launch failed because the CLI is
 * older than the plugin (the two update separately) and has no such
 * subcommand: 0.27.11+ answers "Unknown command", and older CLIs read any
 * unknown subcommand as the classic hook, which finds no hook event on stdin.
 */
export function cliLacksModPlan(stderr: string): boolean {
  return /Unknown command: claude-mod-plan\b/.test(stderr) || /No plan content in hook event/.test(stderr)
}

/** Logged once per session when the CLI has no non-blocking plan review. */
export const CLASSIC_PLAN_REVIEW_TEXT =
  'Your plannotator CLI is older than the Plannotator plugin and has no non-blocking plan review, so plans open in the classic review, which holds this session until you decide. Update the CLI (curl -fsSL https://plannotator.ai/install.sh | bash, or on Windows irm https://plannotator.ai/install.ps1 | iex) and start or resume a session to get non-blocking plan review.'

/**
 * Sent to Claude when the old CLI refused only after the ExitPlanMode call had
 * already been told a review was open: nothing is open, so ask for the call again.
 */
export const CLASSIC_PLAN_RETRY_TEXT =
  "The plan review did not open: the user's plannotator CLI is older than the Plannotator plugin and has no non-blocking plan review. The plan is NOT approved. Call ExitPlanMode again with the same plan; it will open in the classic review."

/** Shown in the status line and toasts. */
export function planWaitingStatus(version: number): string {
  return `Plan v${version} · waiting for your review`
}

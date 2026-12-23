/**
 * A place inside a runtime for New message's "Starts in" (approval "starts-in-places"): its forms, checked the same
 * way by the server (`to.launch.place`), a draft (`start_place`) and the window.
 */
import { inboxLaunchTokenOk } from "./inbox-launch-choice";
import type { InboxStartInPlace, InboxStartPlace } from "./inbox-types";

const REX_SESSION = /^session:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** A branch name a T3 start may name (`--worktree=<branch>`): no leading "-", no "..", git's usual characters. */
export const startPlaceBranchOk = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(value) && !value.includes("..") && !value.endsWith(".lock") && !value.endsWith("/");

/** The runtime a place belongs to. */
export const startPlaceRuntime = (place: InboxStartPlace): InboxStartInPlace => ("orca_workspace" in place ? "orca" : "t3_worktree" in place ? "t3" : "rex");

/** The key a place is told apart by within its runtime (an id, a branch, or `new`). */
export const startPlaceKey = (place: InboxStartPlace): string =>
  "orca_workspace" in place ? place.orca_workspace : "rex_session" in place ? place.rex_session : "t3_worktree" in place ? place.t3_worktree.base : "new";

/** `value` read as an `InboxStartPlace` (exactly one of its forms, its value checked), else null. */
export function startPlaceOf(value: unknown): InboxStartPlace | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.keys(value).length !== 1) return null;
  const v = value as Record<string, unknown>;
  if (inboxLaunchTokenOk(v.orca_workspace)) return { orca_workspace: v.orca_workspace };
  if (typeof v.rex_session === "string" && REX_SESSION.test(v.rex_session)) return { rex_session: v.rex_session };
  if (v.rex_new_session === true) return { rex_new_session: true };
  const worktree = v.t3_worktree as Record<string, unknown> | null | undefined;
  if (worktree && typeof worktree === "object" && Object.keys(worktree).length === 1 && startPlaceBranchOk(worktree.base)) return { t3_worktree: { base: worktree.base } };
  return null;
}

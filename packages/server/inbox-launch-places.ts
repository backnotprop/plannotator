/**
 * New message's "Starts in", step 2 (approval "starts-in-places"): the place inside the chosen runtime where one new
 * session starts, for that message only. Each runtime's places are read only when the person opens its list
 * (`GET /api/inbox/launch/places`), never when New message or the Starts-in menu opens:
 *
 *  - Orca: the project's workspaces (`orca worktree list`, inbox-launch-orca.ts `workspaces`); a pick starts the chat
 *    with `--worktree id:<workspace>`.
 *  - Rex: every Rex session, the person's own too (inbox-rex.ts `sessions`); a pick opens a new tab in it. "New
 *    session" needs no list.
 *  - T3 Code: the project folder's branches (a local git read, T3 not asked); a pick starts the thread in a new T3
 *    worktree from that branch (`--worktree=<branch>`). T3's existing worktrees are not offered: its command line has
 *    no way to start a thread in one.
 *
 * Each read waits at most START_PLACES_WAIT_MS; one that doesn't come back in time, or a runtime that isn't open, is
 * `unavailable` and the default place still stands. A Send's pick (`to.launch.place`) is checked on the computer that
 * starts it, before anything is written: Orca and Rex are asked again at every Send (a list the window showed may be
 * stale), a T3 base branch is looked up in the folder's git, and a "new" form needs nothing. No pick: step 1 exactly
 * (inbox-launch-start-in.ts). A folder outside home is listed or checked only after the drive answered (the caller's
 * `reader.resolve`), and a path outside home that a runtime names (another Orca project or workspace) is compared as
 * written, never resolved, so a drive that stopped answering never holds the server in a realpath here.
 */
import { askFolders } from "@plannotator/shared/inbox/folder-asks";
import { realpathSync } from "node:fs";
import { startPlaceBranchOk, startPlaceKey, startPlaceOf, startPlaceRuntime } from "@plannotator/core/inbox-start-place";
import type { InboxStartIn, InboxStartInPlace, InboxStartPlace, InboxStartPlaceItem, InboxStartPlaces } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { ReviewGitRuntime } from "@plannotator/shared/review-core";
import { offlineGit } from "./inbox-branch-reports";
import type { OrcaWorkspace } from "./inbox-launch-orca";
import { startInOfTarget } from "./inbox-launch-start-in";
import type { InboxRexListedSession } from "./inbox-rex";

/** The longest a list waits for its runtime (Orca's two spawns, Rex's read, git's branches). */
export const START_PLACES_WAIT_MS = 4_000;
/** The most branches T3 Code's list offers (newest first). */
const BRANCHES_MAX = 200;

/** `to.launch.start_in` and `to.launch.place`, checked together: a place only with its own runtime as `start_in`. */
export function startOfTarget(value: Record<string, unknown>): { start_in?: Exclude<InboxStartIn, `own:${string}`>; place?: InboxStartPlace } {
  const startIn = startInOfTarget(value);
  if (value.place === undefined) return startIn;
  const place = startPlaceOf(value.place);
  if (!place) throw new InboxError("validation_error", 'to.launch.place: { orca_workspace }, { rex_session }, { rex_new_session: true } or { t3_worktree: { base } }.', { field: "to.launch.place" });
  const runtime = startPlaceRuntime(place);
  if (startIn.start_in !== runtime) throw new InboxError("validation_error", `to.launch.place: only with to.launch.start_in "${runtime}".`, { field: "to.launch.place" });
  return { ...startIn, place };
}

/** What a launch record keeps of a place, per runtime (`InboxLaunchRecord.orca.workspace`, `.rex.place`, `.t3.worktree`). */
export function startPlaceRecord(place: InboxStartPlace | undefined): { orca: { workspace?: string }; rex: { place?: string }; t3: { worktree?: string } } {
  return {
    orca: place && "orca_workspace" in place ? { workspace: place.orca_workspace } : {},
    rex: place && "rex_session" in place ? { place: place.rex_session } : place && "rex_new_session" in place ? { place: "new" } : {},
    t3: place && "t3_worktree" in place ? { worktree: place.t3_worktree.base } : {},
  };
}

/** The project a list or a check is for: its id (Rex's key for the Inbox's session), folder and name. */
export type StartPlacesProject = { key: string; folder: string; name: string };

/** The folder's local branches, newest first (no host reached, no prompt); null when git can't read them. */
export async function gitBranches(runtime: ReviewGitRuntime, folder: string, timeoutMs: number): Promise<string[] | null> {
  const answer = await offlineGit(runtime)
    .runGit(["for-each-ref", "--sort=-committerdate", `--count=${BRANCHES_MAX}`, "--format=%(refname)", "refs/heads/"], { cwd: folder, timeoutMs })
    .catch(() => null);
  if (!answer || answer.exitCode !== 0) return null;
  return answer.stdout
    .split("\n")
    .map((line) => line.trim().replace(/^refs\/heads\//, ""))
    .filter((name) => startPlaceBranchOk(name));
}

const real = (folder: string) => {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
};

/** Resolves to `value`, or null once `ms` passed first (a read that fails is null too). */
function within<T>(value: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([value.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** Whether the folder has the local branch `branch` (`git show-ref`, nothing reached); null when git can't say. */
export async function gitBranchThere(runtime: ReviewGitRuntime, folder: string, branch: string, timeoutMs: number): Promise<boolean | null> {
  if (!startPlaceBranchOk(branch)) return false;
  const answer = await offlineGit(runtime)
    .runGit(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: folder, timeoutMs })
    .catch(() => null);
  if (!answer) return null;
  // show-ref --verify --quiet: 0 there, 1 not there; anything else is git not reading the folder.
  return answer.exitCode === 0 ? true : answer.exitCode === 1 ? false : null;
}

export interface StartPlacesDeps {
  /** `resolvable`: whether a path Orca names may be resolved here (one outside home is not: its drive may not answer). */
  orca: { workspaces(folder: string, timeoutMs?: number, resolvable?: (path: string) => boolean): Promise<OrcaWorkspace[] | null> };
  rex?: { sessions(projectKey: string, timeoutMs?: number): Promise<InboxRexListedSession[] | null> } | null;
  branches(folder: string, timeoutMs: number): Promise<string[] | null>;
  /** Whether the folder has that local branch now (a Send's check of a T3 pick); null when git can't say. */
  branchThere(folder: string, branch: string, timeoutMs: number): Promise<boolean | null>;
  /** A path outside home (its drive is read off this process, never resolved here). */
  outsideHome(path: string): boolean;
  waitMs?: number;
}

/** The lists, and the Send's check of a pick against them. */
export function createStartPlaces(deps: StartPlacesDeps) {
  const waitMs = deps.waitMs ?? START_PLACES_WAIT_MS;
  const keyOf = startPlaceKey;

  const resolvable = (path: string) => !deps.outsideHome(path);
  /**
   * The runtime's places, read now. `check`: a Send's check of a pick, which gives Orca's two calls their own wait each
   * (the list shares one wait between them), so a slow moment is not taken for "couldn't list".
   */
  const read = async (runtime: InboxStartInPlace, project: StartPlacesProject, check = false): Promise<InboxStartPlaceItem[] | null> => {
    if (runtime === "orca") {
      if (await askFolders([project.folder])) return null;
      const listed = await within(deps.orca.workspaces(project.folder, waitMs, resolvable), check ? 2 * waitMs : waitMs);
      if (!listed) return null;
      // The folder's own workspace is the default row; the others, by Orca's names. The same path needs no realpath, and
      // a workspace path outside home is never resolved here (its drive may not answer; the folder's own did).
      const own = real(project.folder);
      const isOwn = (path: string) => path === project.folder || path === own || (resolvable(path) && real(path) === own);
      return listed.filter((ws) => !ws.path || !isOwn(ws.path)).map((ws) => ({ place: { orca_workspace: ws.id }, name: ws.name, ...(ws.branch && ws.branch !== ws.name ? { sub: ws.branch } : {}) }));
    }
    if (runtime === "rex") {
      if (!deps.rex) return null;
      const listed = await within(deps.rex.sessions(project.key, waitMs), waitMs);
      if (!listed) return null;
      // The Inbox's session for this project first (the default place), then Rex's order.
      const sorted = [...listed.filter((s) => s.project), ...listed.filter((s) => !s.project)];
      return sorted.map((s) => ({ place: { rex_session: s.id }, name: s.label, whose: s.inbox ? ("inbox" as const) : ("yours" as const), ...(s.project ? { default: true as const } : {}) }));
    }
    const branches = await within(deps.branches(project.folder, waitMs), waitMs);
    return branches ? branches.map((base) => ({ place: { t3_worktree: { base } }, name: base })) : null;
  };

  const list = async (runtime: InboxStartInPlace, project: StartPlacesProject, check = false): Promise<InboxStartPlaces> => {
    const places = await read(runtime, project, check);
    if (!places) return { start_in: runtime, places: [], unavailable: true };
    return { start_in: runtime, places };
  };

  return {
    list,
    /**
     * A Send's pick, before anything is written: a "new" form, or a place its runtime has now. Orca and Rex are asked
     * again every time (what the window listed may be gone: a pick never starts somewhere else); a T3 base branch is
     * looked up in the folder's git. Otherwise `place_unavailable` (it isn't there now) or `place_unread` (the runtime
     * couldn't say: the window keeps the pick for the next Send), in the refusals' words.
     */
    async check(place: InboxStartPlace, project: StartPlacesProject): Promise<void> {
      if ("rex_new_session" in place) return;
      const runtime = startPlaceRuntime(place);
      const key = keyOf(place);
      const refuse = (unread: boolean) => new InboxError(unread ? "place_unread" : "place_unavailable", placeRefusal(runtime, unread, project.name, key), { field: "to.launch.place" });
      if ("t3_worktree" in place) {
        const there = await within(deps.branchThere(project.folder, key, waitMs), waitMs);
        if (there === true) return;
        throw refuse(there === null);
      }
      const again = await list(runtime, project, true);
      if (again.places.some((item) => keyOf(item.place) === key)) return;
      throw refuse(again.unavailable === true);
    },
  };
}

/** The refusal of a pick that runtime doesn't list now (or couldn't list). */
function placeRefusal(runtime: InboxStartInPlace, unread: boolean, project: string, key: string): string {
  if (runtime === "orca") return unread ? "Orca didn't list its workspaces. Nothing was sent." : "That workspace isn't in Orca now. Nothing was sent.";
  if (runtime === "rex") return unread ? "Rex didn't list its sessions. Nothing was sent." : "That session isn't in Rex now. Nothing was sent.";
  return unread ? `${project}'s branches couldn't be read. Nothing was sent.` : `There's no branch ${key} in ${project} now. Nothing was sent.`;
}

export type StartPlaces = ReturnType<typeof createStartPlaces>;

/**
 * A project's icon from the agents' icons (approval: the owner, 2026-12-03, "let the user determine how their icons
 * look"): an icon from the icon sets (`set:<set>/<icon>`, inbox-icon-sets.ts) or a picture an agent animated for the
 * project ("Animate it", inbox-icon-animate.ts), kept as `own:<hash>` with the agents' pictures (inbox-agent-icons.ts).
 * It is kept in the project's `look` (`face`, inbox-project-pictures.ts) and served by the project's own picture route
 * with `face=1`, so a linked machine's window and the phone page draw it through the route the door already maps.
 *
 * Nothing here is new about trust: a set's icon is the one the icon sets route serves, and an agent's picture went
 * through `AgentIcons.add` (sniffed, at most 512 KB) before any project could show it. Both are served with the
 * agents' pictures' headers (`agentIconHeaders`: a sandbox CSP, nosniff, an SVG downloads when opened as a page) and
 * the window draws them only as an `<img>` or a CSS mask, where an SVG runs no script and loads nothing.
 */

import { inboxOwnFaceHash, inboxSetFaceParts, isInboxOwnFace, isInboxSetFace } from "@plannotator/core/inbox-types";
import type { AgentIcons } from "./inbox-agent-icons";

export interface ProjectFaceSources {
  icons: AgentIcons;
  /** A set's icon as the icon sets route serves it, or null where it is not kept here. */
  setIcon: (set: string, icon: string) => Promise<{ type: string; body: ArrayBuffer | Uint8Array } | null> | { type: string; body: ArrayBuffer | Uint8Array } | null;
}

/** A face's picture: a set's icon, or an agent's picture (its still with `still`), or null when it is not kept here. */
export async function projectFacePicture(face: string, still: boolean, sources: ProjectFaceSources): Promise<{ type: string; body: ArrayBuffer | Uint8Array } | null> {
  if (isInboxOwnFace(face)) return sources.icons.read(inboxOwnFaceHash(face), still);
  if (isInboxSetFace(face)) {
    const { set, icon } = inboxSetFaceParts(face);
    return await sources.setIcon(set, icon);
  }
  return null;
}

/** Whether a face a window asks to keep for a project can be drawn here (a picture or a set's icon that is kept). */
export async function projectFaceKept(face: string, sources: ProjectFaceSources): Promise<boolean> {
  return (await projectFacePicture(face, true, sources)) !== null;
}

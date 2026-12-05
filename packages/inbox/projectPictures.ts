/**
 * The Inbox's projects as the window last read them, for letter marks (letterMarks.tsx): each one's name (a Board card
 * names only an id) and when its picture was set (Set picture…), the browser's cache key for the picture. Learnt from
 * every list read (api.ts), so a picture set in another window shows here at the next read.
 */
import { useSyncExternalStore } from 'react';
import { isInboxOwnFace, isInboxSetFace } from '@plannotator/core/inbox-types';
import type { MarksChoice } from './listLook';
import { inboxUrl, machineOf } from './inboxUrl';

/**
 * A project's icon picked with Set icon…: one of the eight colours and a glyph's name (none: its letters), or an icon
 * from the agents' icon sets or a picture an agent animated for it (`face`: `set:<set>/<icon>` or `own:<hash>`).
 */
export interface ProjectLook {
  hue: number;
  glyph?: string;
  face?: string;
}

const isProjectFace = (value: unknown): value is string => typeof value === 'string' && (isInboxSetFace(value) || isInboxOwnFace(value));

/** What the project menu's Set icon… hands on: a picture file, null to take it away, or an icon (null: the letters). */
export type ProjectIconPick = File | null | { look: ProjectLook | null };

interface KnownProject {
  name: string;
  /** When its picture was set (Set picture…), from the Inbox's projects; absent when none. */
  picture?: number;
  /** Its icon (Set icon…); absent when none, and from an older Inbox (a linked one draws its letters). */
  look?: ProjectLook;
}

/** A look as a list read brings it, or undefined: anything else (a newer shape, a bad colour) is passed over. */
function lookOf(value: unknown): ProjectLook | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { hue, glyph, face } = value as { hue?: unknown; glyph?: unknown; face?: unknown };
  if (typeof hue !== 'number' || !Number.isInteger(hue) || hue < 0 || hue > 7) return undefined;
  if (isProjectFace(face)) return { hue, face };
  return typeof glyph === 'string' && glyph ? { hue, glyph } : { hue };
}

const sameLook = (a: ProjectLook | undefined, b: ProjectLook | undefined) => a?.hue === b?.hue && a?.glyph === b?.glyph && a?.face === b?.face;
const projects = new Map<string, KnownProject>();
let projectsVersion = 0;
const projectListeners = new Set<() => void>();

function notifyProjects(): void {
  projectsVersion++;
  for (const listener of projectListeners) listener();
}

/** A row as `learnProjects` reads it: its project and the agent sessions in it. */
interface SessionsRow {
  project: { id: string; name: string };
  author: { kind: string; session?: string | null };
  addressee?: { session?: string | null } | null;
  participants?: readonly { session?: string | null }[];
}

/**
 * The project of each agent session, by the rows reads brought: an agent's project tile (agents/projectFace.tsx) for an
 * agent the Agents list no longer names. One rule, whatever order rows come in: a project the session wrote a thread
 * in over one it was only addressed or took part in, and among those the lowest project id. So a session in threads
 * of two projects keeps one tile, and a read that brings nothing new changes nothing (and redraws nothing).
 */
const sessionProjects = new Map<string, { id: string; name: string; rank: 0 | 1 }>();
// Its own listeners: a new session redraws the agents' tiles, never every letter mark.
const sessionListeners = new Set<() => void>();

export function sessionProjectOf(session: string): { id: string; name: string } | null {
  const held = sessionProjects.get(session);
  return held ? { id: held.id, name: held.name } : null;
}

/** Hear each read that taught a session's project (agents/projectFace.tsx). Returns the way to stop. */
export function onSessionProjects(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => void sessionListeners.delete(listener);
}

function notifySessions(): void {
  for (const listener of [...sessionListeners]) listener();
}

/** The Inbox's projects as a list read brought them: their names and when each one's picture was set; `rows`: its sessions' projects. */
export function learnProjects(list: readonly { id: string; name: string; picture?: number; look?: unknown }[], rows: readonly SessionsRow[] = []): void {
  let sessionsChanged = false;
  for (const row of rows) {
    const sessions: [string | null | undefined, 0 | 1][] = [
      [row.author.kind === 'agent' ? row.author.session : null, 0],
      [row.addressee?.session, 1],
      ...(row.participants ?? []).map((p): [string | null | undefined, 1] => [p.session, 1]),
    ];
    for (const [session, rank] of sessions) {
      if (!session) continue;
      const before = sessionProjects.get(session);
      if (before?.id === row.project.id) {
        // The same project: a better rank or a new name is kept; the rest is what it was.
        if (before.name === row.project.name && before.rank <= rank) continue;
      } else if (before && (before.rank < rank || (before.rank === rank && before.id < row.project.id))) continue;
      sessionProjects.set(session, { id: row.project.id, name: row.project.name, rank: before?.id === row.project.id ? (Math.min(before.rank, rank) as 0 | 1) : rank });
      sessionsChanged = true;
    }
  }
  if (sessionsChanged) notifySessions();
  let changed = false;
  for (const project of list) {
    const before = projects.get(project.id);
    const picture = typeof project.picture === 'number' ? project.picture : undefined;
    const look = lookOf(project.look);
    if (before && before.name === project.name && before.picture === picture && sameLook(before.look, look)) continue;
    projects.set(project.id, { name: project.name, ...(picture === undefined ? {} : { picture }), ...(look ? { look } : {}) });
    changed = true;
  }
  if (changed) notifyProjects();
}

/** A project's name, or null (one no list has named yet). */
export function knownProjectName(projectId: string): string | null {
  return projects.get(projectId)?.name ?? null;
}

/** Whether the project has a picture someone set (the project menu offers to take it away). */
export function hasSetPicture(projectId: string): boolean {
  return projects.get(projectId)?.picture !== undefined;
}

/** The project's icon picked with Set icon…, or null (none, or a linked Inbox from before icons). */
export function knownLook(projectId: string): ProjectLook | null {
  return projects.get(projectId)?.look ?? null;
}

export function useKnownProjects(): number {
  return useSyncExternalStore(
    (listener) => {
      projectListeners.add(listener);
      return () => projectListeners.delete(listener);
    },
    () => projectsVersion,
    () => projectsVersion,
  );
}

/**
 * The project picture's address, or null when there is nothing to ask for: no picture set and both picture switches
 * off, or no picture set and an icon picked (Set icon…). A linked machine's project asks that machine, through this Inbox's forward (`inboxUrl`). `v` is the browser's
 * cache key: it changes when a picture is set or taken away, or a switch moves. `logo=1` asks for the repo's logo
 * whatever the saved look says, so a look drawn before it is saved (the list dialog's Detailed card) shows its logos,
 * and its picture is the one the list then keeps in the cache. GitHub pictures the Inbox takes from the saved look only.
 */
export function projectPictureUrl(projectId: string, marks: MarksChoice): string | null {
  if (!projectId) return null;
  const set = projects.get(projectId)?.picture;
  // An icon picked with Set icon… is drawn before the repo's logo and the GitHub picture: neither is asked for.
  if (set === undefined && ((!marks.logo && !marks.github) || projects.get(projectId)?.look)) return null;
  return inboxUrl(`/projects/${encodeURIComponent(projectId)}/picture`, `v=${set ?? 0}-${marks.logo ? 1 : 0}${marks.github ? 1 : 0}${marks.logo ? '&logo=1' : ''}`, machineOf(projectId));
}

/**
 * What the project draws with no picture set and no icon picked (Set icon…'s first tile, which keeps `look: null`):
 * the repo's logo or the GitHub picture when a switch is on, else null (its letters). With a picture set, it is asked
 * for without it (`upload=0`), as keeping the first tile takes that picture away.
 */
export function defaultPictureUrl(projectId: string, marks: MarksChoice): string | null {
  if (!projectId || (!marks.logo && !marks.github)) return null;
  const query = `v=0-${marks.logo ? 1 : 0}${marks.github ? 1 : 0}${marks.logo ? '&logo=1' : ''}${projects.get(projectId)?.picture === undefined ? '' : '&upload=0'}`;
  return inboxUrl(`/projects/${encodeURIComponent(projectId)}/picture`, query, machineOf(projectId));
}

/**
 * A project's icon from the agents' icons (`look.face`), as the project's machine serves it (`face=1`; a linked
 * machine's through this Inbox's forward). `still`: its first frame, for one an agent animated. `v` is the face, so a
 * new pick is a new address.
 */
export function projectFaceUrl(projectId: string, face: string, still: boolean): string {
  return inboxUrl(`/projects/${encodeURIComponent(projectId)}/picture`, `face=1${still ? '&still=1' : ''}&v=${encodeURIComponent(face)}`, machineOf(projectId));
}

/** Tests only. */
export function resetKnownProjectsForTests(): void {
  projects.clear();
  sessionProjects.clear();
  notifyProjects();
  notifySessions();
}

/** The most Set picture… sends: the Inbox refuses more (PROJECT_PICTURE_MAX_BYTES on the server). */
export const PICTURE_MAX_BYTES = 512 * 1024;

/**
 * A picked file as the data: URL the Inbox takes, or the approved refusal: a file over 512 KB (a phone photo) is
 * refused here, before it is read, so a big file is never read into memory or sent.
 */
export async function pictureFromFile(file: Blob): Promise<{ picture: string } | { refused: string }> {
  if (file.size > PICTURE_MAX_BYTES) return { refused: 'Picture: at most 512 KB.' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return { picture: `data:${file.type || 'application/octet-stream'};base64,${btoa(binary)}` };
}

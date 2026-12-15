/** What a machine answers about the folder a new agent starts in: its folders, and where a git URL would be cloned (api.ts asks). */

/** `GET /api/inbox/launch/folders`: the folder names in one folder under home, and the path as the server read it (`~/…`). */
export interface HomeFoldersAnswer {
  path: string;
  exists: boolean;
  /** What the path is: a folder, one that can't be opened, a file, or nothing (absent from an older Inbox). */
  state?: 'folder' | 'locked' | 'file' | 'missing';
  folders: string[];
  /** Of `folders`, the ones that can't be opened (absent from an older Inbox). */
  locked?: string[];
  /** A folder can be made in it (absent from an older Inbox, and for a path that isn't a folder). */
  writable?: boolean;
  /** A path that isn't there: the nearest folder above it that is, and its folders (absent from an older Inbox). */
  nearest?: { path: string; folders: string[] };
  /** A missing path under a file or a folder that can't be opened. */
  blocked?: { path: string; state: 'file' | 'locked' };
  /** The folder itself is never started in (home, a folder above it, `/`, the folder drives are in). Absent: it can be. */
  start?: false;
  /** Of `folders`, the ones listed but never started in (absent from an older Inbox). */
  nostart?: string[];
}

/** Clone from a git URL: where that machine would clone it (`GET /api/inbox/launch/clone`), each path as `~/…`. */
export interface CloneTargetAnswer {
  /** The folder the clone goes in. */
  into: string;
  /** The clone's own folder: the repo's name, or the next free `-2`, `-3` (C10). */
  path: string;
  name: string;
  /** `already`: that folder is a clone of the same repo, so it starts there (C9). */
  state: 'clone' | 'already';
  /** The repo's name was another folder's (C10). */
  taken: string | null;
  /** A clone can be made in `into` (C15c). */
  writable: boolean;
}

/** The quiet check after a paste (C11): whether that machine's git can read the repo. */
export type CloneReach = 'ok' | 'auth' | 'not_found' | 'network' | 'failed';

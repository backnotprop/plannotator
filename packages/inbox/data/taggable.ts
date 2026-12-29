/** One session the person may tag with `@` (packages/server/inbox-tags.ts). */
export interface TaggableSession {
  session: string;
  host: string | null;
  /** `live`: its connection polls and wakes it; `mcp`: it reads the Inbox only. */
  kind: 'live' | 'mcp';
  name: string | null;
  /** A live session's label (issue #2450). Absent when it has none and from an older Inbox. */
  label?: string;
  /** The name the thread keeps for it (thread/threadNames.ts). Absent outside the thread, in one with one agent and from an older Inbox. */
  agent_name?: string;
  project: { id: string | null; name: string; root: string | null } | null;
  started_at: string | null;
  last_at: string;
  busy: boolean | null;
  idle_since: string | null;
  /** False: a live session on an older Plannotator; update it to tag it. */
  taggable: boolean;
  /** Woken only because its Inbox started it: a swarm does not take it as one it wakes. */
  started?: true;
  owner: boolean;
  wrote_thread: boolean;
  /** The thread it last wrote in, by name; `started_thread`: the one the Inbox started it for. Absent from an older Inbox. */
  thread?: string;
  started_thread?: string;
}

export interface TaggableModel {
  serverSession: string;
  owner: { host: string | null; session: string } | null;
  sessions: TaggableSession[];
}

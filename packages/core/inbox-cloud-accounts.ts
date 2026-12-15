/**
 * Settings → Cloud agents → "Start agents in the cloud": the person's own boat and Conductor accounts, as the Inbox
 * shows them (server inbox-cloud-accounts.ts). Never the key: its last 4, where it is kept, and the account's name.
 */

export type InboxCloudProvider = "boat" | "conductor";

export const INBOX_CLOUD_PROVIDERS: readonly InboxCloudProvider[] = ["boat", "conductor"];

/** The label every machine the Inbox makes on boat carries, so only those are counted (and later stopped). */
export const INBOX_BOAT_LABEL = { key: "made-by", value: "plannotator-inbox" } as const;

export interface InboxCloudAccount {
  provider: InboxCloudProvider;
  linked: boolean;
  /** The account's name as its service gives it (boat: the login; Conductor: the name or organization). */
  account: string | null;
  last4: string | null;
  /** Where the key is kept: "keychain", "secret-service", "dpapi" or "file". */
  store: string | null;
  /**
   * What runs there now, for linked boat: the Inbox's own machines, how many are up and how many are stopped, and
   * what they cost since midnight UTC (US dollars; null when boat's answer left them out). Null for Conductor and
   * while it could not be read.
   */
  now: { working: number; asleep: number; dollars_today: number | null } | null;
  /** The service's own words when the key stopped working or the account could not be read. */
  problem: string | null;
}

export interface InboxCloudAccounts {
  accounts: InboxCloudAccount[];
}

/** What is linked on a computer, by name (`GET /api/inbox/cloud-accounts/linked`): the coordinator's page reads it. */
export interface InboxCloudLinked {
  linked: { provider: InboxCloudProvider; account: string | null }[];
}

/**
 * Whether the Agents list offers Move to boat. Off until an agent runs there (Cloud agents plan, step 5): until then a
 * moved agent could not answer (the owner, 2026-12-14: "hide it until step 5"). The moves themselves are built and tested.
 */
export const INBOX_CLOUD_MOVE_OFFERED = false;

/**
 * Whether an agent can be started on boat: New message's "Starts in", Settings, `coordinator start --in boat`. Off until
 * a run with real agents has passed; `PLANNOTATOR_BOAT_STARTS=1` turns it on for one Inbox, for that run. Off, a launch
 * already there goes on.
 */
export const INBOX_BOAT_STARTS_OFFERED = false;
export const inboxBoatStartsOffered = (): boolean =>
  INBOX_BOAT_STARTS_OFFERED || (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PLANNOTATOR_BOAT_STARTS === "1";

/**
 * A move of an agent's work and conversation to the person's boat account, or back (Cloud agents, step 4; server
 * inbox-cloud-move.ts). One entry per finished move, on the thread's root (`InboxMessage.moves`): the thread draws
 * "You moved Claude Code to boat. Branch passkeys and 3 uncommitted files went with it." where it happened.
 */
export interface InboxAgentMove {
  host: string | null;
  session: string;
  name?: string | null;
  /** "boat", or "back" to this computer (`computer`, its name). */
  to: "boat" | "back";
  computer?: string;
  at: string;
  /** The thread's last message when it moved: the line is drawn after it. */
  after: string;
  branch: string;
  uncommitted: number;
  /** Back: the commits made there. */
  commits?: number;
  /** Back: the branch the work landed on beside `branch`, when this computer's copy had changed meanwhile. */
  aside?: string | null;
}

/** Where a moved agent is now, on its row in the Agents list (`InboxAgent.moved`). */
export interface InboxAgentMoved {
  to: "boat";
  /** "moving": finishing its turn here, then going; "there": on boat; "back": on its way back; "failed": a move that stopped, so it is still here (`error` says why). */
  state: "moving" | "there" | "back" | "failed";
  thread_id: string;
  /** The computer it comes back to, by name ("Bring back to MacBook"). */
  home: string;
  branch: string | null;
  uncommitted: number | null;
  /** Why the last move or Bring back stopped, in words: it is still where it was. */
  error: string | null;
}

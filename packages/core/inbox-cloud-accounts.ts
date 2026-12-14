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
   * what they cost since midnight UTC (US dollars). Null for Conductor and while it could not be read.
   */
  now: { working: number; asleep: number; dollars_today: number } | null;
  /** The service's own words when the key stopped working or the account could not be read. */
  problem: string | null;
}

export interface InboxCloudAccounts {
  accounts: InboxCloudAccount[];
}

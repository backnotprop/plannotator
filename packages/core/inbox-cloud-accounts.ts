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

/** The agents a rule can send to the cloud, and where each one starts there. */
export const INBOX_CLOUD_AGENTS = ["claude-code", "codex"] as const;
export type InboxCloudAgent = (typeof INBOX_CLOUD_AGENTS)[number];

export const INBOX_CLOUD_LONG_MINUTES = [15, 30, 60] as const;
export const INBOX_CLOUD_BUSY_AGENTS = [2, 4, 8] as const;

/**
 * "When to use the cloud": besides when the person asks, work the coordinator expects to take longer than `minutes`,
 * more than `agents` agents running on this computer, and new work while this computer sleeps. `where` is the
 * service each agent starts on. Read by the coordinator; nothing starts in the cloud from them yet.
 */
export interface InboxCloudRules {
  long_work: { on: boolean; minutes: (typeof INBOX_CLOUD_LONG_MINUTES)[number] };
  busy: { on: boolean; agents: (typeof INBOX_CLOUD_BUSY_AGENTS)[number] };
  asleep: { on: boolean };
  where: Record<InboxCloudAgent, InboxCloudProvider>;
}

export const INBOX_CLOUD_RULES_DEFAULT: InboxCloudRules = {
  long_work: { on: true, minutes: 30 },
  busy: { on: true, agents: 4 },
  asleep: { on: true },
  where: { "claude-code": "boat", codex: "boat" },
};

/** Any stored or sent value as rules: each part that is not one falls back to the default's. */
export function inboxCloudRulesOf(value: unknown): InboxCloudRules {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, Record<string, unknown> | undefined>;
  const d = INBOX_CLOUD_RULES_DEFAULT;
  const on = (part: Record<string, unknown> | undefined, fallback: boolean) => (typeof part?.on === "boolean" ? part.on : fallback);
  const pick = <T extends number>(choices: readonly T[], x: unknown, fallback: T): T => (choices.includes(x as T) ? (x as T) : fallback);
  const where = { ...d.where };
  for (const agent of INBOX_CLOUD_AGENTS) {
    const place = v.where?.[agent];
    if (place === "boat" || place === "conductor") where[agent] = place;
  }
  return {
    long_work: { on: on(v.long_work, d.long_work.on), minutes: pick(INBOX_CLOUD_LONG_MINUTES, v.long_work?.minutes, d.long_work.minutes) },
    busy: { on: on(v.busy, d.busy.on), agents: pick(INBOX_CLOUD_BUSY_AGENTS, v.busy?.agents, d.busy.agents) },
    asleep: { on: on(v.asleep, d.asleep.on) },
    where,
  };
}

export interface InboxCloudAccounts {
  accounts: InboxCloudAccount[];
}

/** Where the coordinator starts agents (`GET`/`POST /api/inbox/cloud-accounts/rules`): the rules, and what is linked. */
export interface InboxCloudRulesView {
  linked: InboxCloudProvider[];
  rules: InboxCloudRules;
}

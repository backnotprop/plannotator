/**
 * The approval record (docs/agent-guides/inbox-approvals.md): what the person said about things they were shown.
 * An entry is read from what they already did: Looks good, an answer on a card that shows pictures, words sending a
 * version back. A command adds only what the Inbox cannot know (commits, pull requests, screens), as a mark on the
 * message. Pure, for the server, the command and the tests.
 */

/** `picked` and `told` are choices and yeses; `said` is words with no choice; `sent_back` is a no. */
export const INBOX_APPROVAL_HOWS = ["looks_good", "picked", "told", "said", "sent_back"] as const;
export type InboxApprovalHow = (typeof INBOX_APPROVAL_HOWS)[number];

/** A yes or a choice is protected from being taken back. Words alone and a no are not. */
export const approvalProtects = (how: InboxApprovalHow): boolean => how === "looks_good" || how === "picked" || how === "told";

/** Stored on the message an entry is about (`InboxMessage.approvals`), under the question's key ("" for the message itself). */
export interface InboxApprovalLinks {
  commits?: string[];
  pulls?: string[];
  screens?: string[];
  /** Entry ids this one overrides. */
  replaces?: string[];
  /** Taken out for a fault (data lost, sent twice, people stuck): it may go, and stays listed until it is put back. */
  out?: { at: string; why: string } | null;
  /** A yes the person gave outside a card: on their own message, or an agent's with their words quoted. */
  told?: { at: string; quote?: string } | null;
}

export interface InboxApproval {
  /** The message id, with `/<question key>` for a card's answer. */
  id: string;
  /** The same for every answer about one thing: the newest yes stands. */
  subject: string;
  how: InboxApprovalHow;
  at: string;
  /** What it is about: the card's question, else what the look is called. */
  title: string;
  /** The person's answer. Never exported. */
  words: string | null;
  /** An agent passed the yes on; the person did not give it in the Inbox. */
  relayed: boolean;
  pictures: { sha256: string; label: string; id?: string; chosen?: boolean }[];
  pulls: string[];
  commits: string[];
  screens: string[];
  replaces: string[];
  /** The entry that overrides this one; null while it stands. */
  replaced_by: string | null;
  out: { at: string; why: string } | null;
  thread: { id: string; name: string };
  project: { id: string; name: string };
  /** The linked computer it lives on; absent for this one's. */
  machine?: string;
}

const SCREEN = /^[A-Za-z0-9][A-Za-z0-9 _./-]{0,63}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;

/** A request to add to the record, as kept. Anything it does not know is dropped. */
export function readApprovalLinks(body: unknown): { key: string; links: InboxApprovalLinks } {
  const o = (body ?? {}) as Record<string, unknown>;
  const list = (value: unknown, ok: (v: string) => boolean) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length <= 200 && ok(v)) : []);
  const links: InboxApprovalLinks = {
    commits: list(o.commits, (v) => COMMIT.test(v)),
    pulls: list(o.pulls, (v) => v.length > 0),
    screens: list(o.screens, (v) => SCREEN.test(v)),
    replaces: list(o.replaces, (v) => v.startsWith("msg_")),
  };
  const out = o.out as { why?: unknown } | null | undefined;
  if (out === null) links.out = null;
  else if (out && typeof out.why === "string" && out.why.trim()) links.out = { at: new Date().toISOString(), why: out.why.trim().slice(0, 500) };
  const told = o.told as { quote?: unknown } | null | undefined;
  if (told === null) links.told = null;
  else if (told) links.told = { at: new Date().toISOString(), ...(typeof told.quote === "string" && told.quote.trim() ? { quote: told.quote.trim().slice(0, 1000) } : {}) };
  return { key: typeof o.key === "string" ? o.key : "", links };
}

/**
 * Marks what was overridden: by a later yes or choice about the same subject, or by an entry that names it. A later
 * no about a newer version overrides nothing: what they said yes to before is still what they have.
 */
export function settleApprovals(entries: readonly InboxApproval[]): InboxApproval[] {
  const sorted = [...entries].sort((a, b) => a.at.localeCompare(b.at));
  const by = new Map<string, string>();
  const latest = new Map<string, string>();
  for (const entry of sorted) {
    for (const id of entry.replaces) by.set(id, entry.id);
    if (!approvalProtects(entry.how)) continue;
    const before = latest.get(entry.subject);
    if (before && before !== entry.id) by.set(before, entry.id);
    latest.set(entry.subject, entry.id);
  }
  return sorted.reverse().map((entry) => ({ ...entry, replaced_by: by.get(entry.id) ?? null }));
}

/** The entries a change or a release must not take back. */
export const standingApprovals = (entries: readonly InboxApproval[]): InboxApproval[] =>
  entries.filter((e) => approvalProtects(e.how) && !e.replaced_by && !e.out);

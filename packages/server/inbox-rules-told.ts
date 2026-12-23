/**
 * Running sessions hear when the person's rules change ("Rules for your agents", config.json `prompts.inbox`): a save
 * by an agent (`add_rule`), a Settings edit, an Undo, a linked machine's list (inbox-rules-shared.ts) or a hand edit
 * of config.json. A session reads the rules when it starts (the reminder, the note, the MCP instructions); from then
 * on the Inbox keeps a hash of the rules it last told that session (`rules-told.json`, so a restart forgets nothing).
 * When the rules differ, the session's next wake or Inbox tool result carries one paragraph: the rules as they are now
 * (or that they were cleared). Then that session knows them.
 *
 * A session the Inbox meets for the first time read the rules at its start, unless it wrote in the Inbox before the
 * rules last changed (a host that does not poll, met first after the change): it is told.
 *
 * A wake can be handed out again (a poll answered twice, a cloud wake retried): the same item carries the same
 * paragraph again, so nothing is lost when the first hand-out never arrived. No polling, no timers.
 *
 * The rules only for coordinators go to a session only while it coordinates, by the Inbox's own record, and only once:
 * all of them when it becomes one, then only what changed, and all again only when its context started fresh (its poll's
 * `context_since` moved: a compaction, a restart, a resume) or, for an agent that never says so, after
 * COORDINATOR_RULES_AGAIN_MS. Never under every wake. Once it stops, one line says they no longer apply. Its setup page
 * in words (coordinator-setup-words.ts) goes the same way, whole: once, again when its context started fresh, and again
 * when what it says changed.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { INBOX_NOTE_AGENT_IDS, INBOX_PROMPT_HOSTS, type InboxMcpTier } from "@plannotator/core/inbox-types";
import { inboxAgentWords, inboxCoordinatorRulesText, inboxReminderCustomText, inboxReminderFor, inboxReminderRulesText, inboxReminderWithRules, INBOX_RULES_LEAD, INBOX_RULES_MORE_LINE } from "@plannotator/shared/inbox/connection";
import { INBOX_RULES_CHANGED_LINE, INBOX_RULES_CLEARED_LINE } from "@plannotator/shared/inbox/dont-ask";
import { COORDINATOR_RULES_OVER_LINE, isCoordinatorSetupNote, coordinatorRulesChangedLines, coordinatorRulesLines, coordinatorRuleUnits } from "@plannotator/shared/inbox/coordinator-setup-words";
import { inboxMcpSent, resolveInboxMcpReminder } from "./inbox-mcp-instructions";

/** The paragraph a session gets after its rules changed: the rules now, after their lead, or that they were cleared. */
export function inboxRulesChangedParagraph(rules: string | null): string {
  return rules ? `${INBOX_RULES_CHANGED_LINE}\n${INBOX_RULES_LEAD}\n${rules}` : INBOX_RULES_CLEARED_LINE;
}

/** The rules a session of `host` reads: its own slot's when it has one, else the shared ones; none while code review only. Never those only for coordinators. */
export function inboxRulesFor(config: unknown, host: string | null): string | null {
  const words = inboxAgentWords(config && typeof config === "object" ? (config as { inboxReviewOnly?: unknown }) : null);
  if (!words.personText) return null;
  // `shared` is no host: inboxReminderRulesText then reads `prompts.inbox.rules` alone.
  return inboxReminderRulesText(config, host && (INBOX_PROMPT_HOSTS as readonly string[]).includes(host) ? host : "shared");
}

/** How long a coordinator that never says when its context started fresh keeps its rules before it is given them again. */
export const COORDINATOR_RULES_AGAIN_MS = 6 * 3_600_000;

/** The rules only for coordinators, as a coordinator of `host` reads them under its wakes; null: none, or code review only. */
export function inboxCoordinatorRulesFor(config: unknown, host: string | null): string | null {
  const words = inboxAgentWords(config && typeof config === "object" ? (config as { inboxReviewOnly?: unknown }) : null);
  return words.personText ? inboxCoordinatorRulesText(config, host ?? "shared") : null;
}

/** A small JSON file read and written whole (written by rename, so a crash leaves the old one). */
export function jsonFile<T extends object>(file: string, empty: () => T): { load: () => T; save: (value: T) => void } {
  return {
    load: () => {
      try {
        const read = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown) : null;
        return read && typeof read === "object" && !Array.isArray(read) ? (read as T) : empty();
      } catch {
        return empty();
      }
    },
    save: (value) => {
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(value));
        renameSync(tmp, file);
      } catch {
        // Not written: this run still holds it.
      }
    },
  };
}

const hashOf = (text: string | null) => createHash("sha256").update(text ?? "\u0000none").digest("base64url").slice(0, 16);

interface Told {
  host: string | null;
  hash: string;
  /** When it was last told: a session not told for KEEP_DAYS is forgotten at the next start (met again as new). */
  at?: string;
}

const KEEP_DAYS = 30;

/**
 * Whether what a session of `host` starts with left out some of these rules: it never read them all. A session met
 * first on an MCP tool call whose client said who it is (`tier`) read the shared rules in that client's MCP
 * instructions, whole or not at all. Otherwise Claude Code, Pi and OpenCode read them in their reminder (the person's
 * own when set), which cuts past its room (INBOX_RULES_MORE_LINE); every other agent reads the shared rules in the MCP
 * instructions: Codex, Gemini, Qwen and Cursor in other clients' room, an agent the Inbox cannot place in the tightest.
 */
const cutAtStart = (config: unknown, rules: string | null, host: string | null, tier?: InboxMcpTier) => {
  if (rules === null) return false;
  if (!tier && host && (INBOX_PROMPT_HOSTS as readonly string[]).includes(host)) {
    const shown = inboxReminderWithRules(inboxReminderFor(inboxReminderCustomText(config, host), LONGEST_TOOL_NAME), rules, LONGEST_TOOL_NAME);
    return shown.endsWith(INBOX_RULES_MORE_LINE) || !shown.includes(INBOX_RULES_LEAD);
  }
  // None while the reminder is off everywhere: the person's text goes to no MCP session (inboxMcpReminderOn).
  const mcp = resolveInboxMcpReminder(config);
  const room = tier ?? (host && (INBOX_NOTE_AGENT_IDS as readonly string[]).includes(host) ? "other" : "claude_code_old");
  return mcp !== null && !(mcp.rules === rules && inboxMcpSent(mcp, room).rules);
};
const LONGEST_TOOL_NAME = "mcp__plannotator__plannotator_inbox";

/** What a coordinator was last given of its rules, when, and its context's start then (`context_since`; null: never said). */
interface CoordinatorTold {
  rules: string[];
  at: string;
  since: string | null;
}

interface Saved {
  /** The hash of every rule slot, and when it last changed. */
  all: string | null;
  changed_at: string | null;
  sessions: Record<string, Told>;
  coordinators?: Record<string, CoordinatorTold>;
  /** The setup page's words each coordinator was last given (a hash), by a wake or by a note that held them. */
  setups?: Record<string, { hash: string; at: string; since: string | null }>;
}

export interface RulesToldOptions {
  /** Where the hashes live; none: memory only (tests). */
  file?: string;
  /** Whether `session` wrote in the Inbox before `at` (it was running then). */
  wroteBefore?: (session: string, at: string) => boolean;
  now?: () => string;
  /**
   * Whether `session` is a coordinator's chat agent now, by the Inbox's own record (never by what the session says).
   * Only then is it given the rules only for coordinators; once it is not, it is told they no longer apply.
   */
  coordinating?: (session: string) => boolean;
  /** COORDINATOR_RULES_AGAIN_MS, for tests. */
  againMs?: number;
  /** The setup page in words of the coordinator whose chat `session` is the agent of (coordinatorSetupLines); null: none. */
  coordinatorSetup?: (session: string) => string | null;
}

export function createRulesTold(loadConfig: () => unknown, options: RulesToldOptions = {}) {
  const now = options.now ?? (() => new Date().toISOString());
  const empty = (): Saved => ({ all: null, changed_at: null, sessions: {} });
  const disk = options.file ? jsonFile<Saved>(options.file, empty) : null;
  const read = disk?.load() ?? empty();
  // Unreadable: every session counts as new. Sessions not told for KEEP_DAYS are gone from the file.
  const cutoff = Date.parse(now()) - KEEP_DAYS * 86_400_000;
  const kept = read.sessions && typeof read.sessions === "object" ? Object.entries(read.sessions).filter(([, told]) => !told?.at || Date.parse(told.at) >= cutoff) : null;
  const coordinatorsRead = read.coordinators && typeof read.coordinators === "object" ? Object.entries(read.coordinators).filter(([, told]) => Array.isArray(told?.rules) && Date.parse(told.at) >= cutoff) : [];
  const saved: Saved = kept ? { all: read.all ?? null, changed_at: read.changed_at ?? null, sessions: Object.fromEntries(kept), coordinators: Object.fromEntries(coordinatorsRead) } : empty();
  saved.coordinators ??= {};
  saved.setups = read.setups && typeof read.setups === "object" ? Object.fromEntries(Object.entries(read.setups).filter(([, given]) => typeof given?.hash === "string" && Date.parse(given.at) >= cutoff)) : {};
  const againMs = options.againMs ?? COORDINATOR_RULES_AGAIN_MS;
  /** Each polling session's `context_since`, as its last poll said it. */
  const sinceBy = new Map<string, string>();
  const persist = () => disk?.save(saved);
  if (kept && kept.length < Object.keys(read.sessions).length) persist();
  /** The item that carried each session's last paragraph, and that paragraph: handed out again, it carries it again. */
  const carried = new Map<string, { carrier: string; text: string }>();
  /** Each polling session's last word on whether its wakes' words carry the paragraph (INBOX_RULES_CHANGED_POLL_FIELD). */
  const carriesBy = new Map<string, boolean>();

  const coordinates = (session: string | null) => session !== null && options.coordinating?.(session) === true;
  /** The rules `host` sessions have (never those only for coordinators). */
  const rulesFor = (host: string | null) => {
    const config = loadConfig();
    // Any change of any slot, a hand edit too, moves the time the rules last changed. Not one of the coordinators'
    // rules: for a session met first after it, nothing changed.
    const all = hashOf(JSON.stringify(INBOX_PROMPT_HOSTS.map((h) => inboxRulesFor(config, h)).concat(inboxRulesFor(config, null))));
    if (all !== saved.all) {
      if (saved.all !== null) saved.changed_at = now();
      saved.all = all;
      persist();
    }
    return inboxRulesFor(config, host);
  };
  /**
   * Whether what was given at `given.at` is gone from the session's context: the clock went back since, its context started fresh since (a
   * `context_since` other than the one it had then; given before it said one, given before that time), or, for a
   * session that never says, COORDINATOR_RULES_AGAIN_MS passed.
   */
  const staleSince = (given: { at: string; since: string | null }, since: string | null) =>
    // A record from later than now: the clock went back, so its times say nothing.
    !(Date.parse(given.at) <= Date.parse(now())) ||
    (since !== null ? (given.since !== null ? given.since !== since : Date.parse(given.at) < Date.parse(since)) : Date.parse(now()) - Date.parse(given.at) >= againMs);
  const coordinatorRules = (host: string | null) => coordinatorRuleUnits(inboxCoordinatorRulesFor(loadConfig(), host));
  /**
   * What `session` is given of the rules only for coordinators now: all of them when it was never given them, or its
   * context started fresh since (`fresh`: a cloud run, which always starts so); else only what changed; or, once it
   * no longer coordinates, the line that says so. Marked as given as it is worded.
   */
  const coordinatorPart = (session: string, host: string | null, fresh = false): string => {
    const told = saved.coordinators![session];
    if (!coordinates(session)) {
      if (!told) return "";
      delete saved.coordinators![session];
      delete saved.setups![session];
      persist();
      return COORDINATOR_RULES_OVER_LINE;
    }
    const rules = coordinatorRules(host);
    const since = sinceBy.get(session) ?? null;
    const stale = told !== undefined && staleSince(told, since);
    const whole = fresh || !told || stale;
    const added = told ? rules.filter((rule) => !told.rules.includes(rule)) : rules;
    // One moved to everyone's rules is not gone: those rules say it.
    const everyone = new Set(coordinatorRuleUnits(rulesFor(host)));
    const removed = told ? told.rules.filter((rule) => !rules.includes(rule) && !everyone.has(rule)) : [];
    // Its setup page in words: again when they changed, or as its rules are (a fresh context, after hours).
    // An older connection's wakes never show this paragraph: its setup goes under each recap instead (wakesHide).
    const setup = carriesBy.get(session) === false ? null : (options.coordinatorSetup?.(session) ?? null);
    const given = saved.setups![session];
    const setupStale = given === undefined || given.hash !== hashOf(setup) || staleSince(given, since);
    const setupNow = setup !== null && (fresh || setupStale);
    if (!whole && !added.length && !removed.length && !setupNow) {
      // Only moved to everyone's rules: nothing to say, but it is no longer one of these.
      if (told && told.rules.length !== rules.length) {
        saved.coordinators![session] = { ...told, rules };
        persist();
      }
      return "";
    }
    saved.coordinators![session] = { rules, at: now(), since };
    if (setup !== null) saved.setups![session] = { hash: hashOf(setup), at: now(), since };
    persist();
    return [setupNow ? setup : "", whole ? coordinatorRulesLines(rules) : coordinatorRulesChangedLines(added, removed)].filter(Boolean).join("\n\n");
  };
  /** Written only when it changes what the file says. */
  const set = (session: string, told: { host: string | null; hash: string }) => {
    const held = saved.sessions[session];
    if (held && held.hash === told.hash && held.host === told.host) return;
    saved.sessions[session] = { ...told, at: now() };
    persist();
  };
  /**
   * The session's record; met for the first time, it read the rules as they are now, unless it wrote before they
   * changed, or its reminder had no room for them all: then its first wake or tool result carries them. What it read is
   * never the coordinators' rules, so a coordinator's first one carries those.
   */
  const met = (session: string, host: string | null, cloud = false, tier?: InboxMcpTier): Told => {
    const held = saved.sessions[session];
    if (held) return held;
    const rules = rulesFor(host);
    const before = !cloud && saved.changed_at !== null && options.wroteBefore?.(session, saved.changed_at) === true;
    const unknown = cloud ? null : before ? "\u0000before" : cutAtStart(loadConfig(), rules, host, tier) ? "\u0000cut" : undefined;
    set(session, { host, hash: unknown === undefined ? hashOf(rules) : hashOf(unknown) });
    return saved.sessions[session]!;
  };

  return {
    /** A session's first contact (a poll, a tool call); `carries`: a poll's word that its wakes' words carry the paragraph. */
    seen(session: string, host: string | null, carries?: boolean, since?: unknown): void {
      if (carries !== undefined) carriesBy.set(session, carries);
      // Any other start than the last one said is a fresh context, an earlier one too: a restart whose clock went back.
      if (typeof since === "string" && Number.isFinite(Date.parse(since))) sinceBy.set(session, since);
      met(session, host);
    },
    /** Whether `session`'s wakes never show the rules paragraph (an older connection said so): its coordinator rules and setup then go under each wake (inbox.ts). */
    wakesHide(session: string): boolean {
      return carriesBy.get(session) === false;
    },
    /**
     * A cloud wake's rules, after their lead ("" when none): every wake carries them, as each cloud run starts fresh.
     * Its tool results in that run then carry only a change made after the wake.
     */
    wake(session: string): string {
      const rules = rulesFor(null);
      set(session, { host: null, hash: hashOf(rules) });
      return [rules ? `${INBOX_RULES_LEAD}\n${rules}` : "", coordinatorPart(session, null, true)].filter(Boolean).join("\n\n");
    },
    /**
     * Just before `session` saves the rules itself: the returned call, made just after the save, marks it as knowing
     * the rules now only when it knew them as they were before, so another agent's change it never heard is still told.
     */
    saving(session: string, host: string | null): () => void {
      const at = met(session, host);
      const before = hashOf(rulesFor(host ?? at.host));
      const given = saved.coordinators![session];
      const rulesBefore = given ? JSON.stringify(coordinatorRules(host ?? at.host)) : null;
      return () => {
        if (saved.sessions[session]?.hash === before) set(session, { host: host ?? at.host, hash: hashOf(rulesFor(host ?? at.host)) });
        // A coordinator that saves one of its own knows it: it is not given it back as new.
        if (given && saved.coordinators![session] === given && JSON.stringify(given.rules) === rulesBefore) {
          saved.coordinators![session] = { ...given, rules: coordinatorRules(host ?? at.host) };
          persist();
        }
      };
    },
    /**
     * The paragraph for `session` on `carrier` (a wake's item id; null for a tool result), or "" when its rules are
     * the ones it knows. `cloud`: a cloud agent, which knows no rules at its first contact. `tier`: an MCP tool call's
     * client, which read the rules in its MCP instructions.
     */
    /** A note just written to `session` that holds its setup page's words (the made note, a setup change's note): given. */
    setupCarried(session: string, body: string): void {
      const setup = options.coordinatorSetup?.(session) ?? null;
      if (setup === null) return;
      // A note of one change (the instructions alone) holds only what changed; the rest it was given still holds.
      const given = saved.setups![session];
      const onTop = isCoordinatorSetupNote(body) && given !== undefined && !staleSince(given, sinceBy.get(session) ?? null);
      if (!body.includes(setup) && !onTop) return;
      saved.setups![session] = { hash: hashOf(setup), at: now(), since: sinceBy.get(session) ?? null };
      persist();
    },
    paragraph(session: string, host: string | null, carrier: string | null, options: { cloud?: boolean; tier?: InboxMcpTier } = {}): string {
      const again = carried.get(session);
      if (carrier !== null && again?.carrier === carrier) return again.text;
      // A wake to a session whose polls do not say they carry it: left untold, for its next Inbox tool result.
      if (carrier !== null && carriesBy.get(session) === false) return "";
      const at = met(session, host, options.cloud, options.tier);
      const rules = rulesFor(host ?? at.host);
      const changed = at.hash === hashOf(rules) ? "" : inboxRulesChangedParagraph(rules);
      if (changed) set(session, { host: host ?? at.host, hash: hashOf(rules) });
      const text = [changed, coordinatorPart(session, host ?? at.host)].filter(Boolean).join("\n\n");
      if (carrier !== null && text) carried.set(session, { carrier, text });
      return text;
    },
  };
}

export type RulesTold = ReturnType<typeof createRulesTold>;

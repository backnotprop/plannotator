/**
 * Anonymous daily usage metrics: the contract (the list of facts, their
 * allowed values, and the one validator the sender and the Worker share).
 *
 * Browser-safe and dependency-free: the Plannotator process that builds a
 * report and the Worker that receives it (apps/telemetry) both read this one
 * list, so what a client may
 * send and what the Worker accepts can never disagree.
 *
 * The rules this file enforces:
 *  - One report is one complete UTC day (`day`, YYYY-MM-DD) and nothing finer.
 *  - Only the facts listed in USAGE_FACTS exist. Each is a switch (0 or 1) or
 *    a count in a fixed bucket ("0", "1", "2-5", "6-20", "21+"; a few version-4
 *    facts have their own short bucket list, `values`). There is no
 *    free text anywhere: no names, titles, paths, tags, search words, prompts,
 *    message text, model names, host names, versions or times.
 *  - Facts come in groups: `inbox` (what the Inbox saw that day) and one group
 *    per review tool (`plan`, `annotate`, `review`: which annotation-toolbar
 *    actions were used). A report carries any non-empty set of groups, and a
 *    group it carries holds every one of that group's facts, so each group's
 *    numbers add up to the same number of reports.
 *  - No ID of any kind, no install age, no version: nothing in a report links
 *    it to another day's report or to another report.
 *
 * The Worker keeps no report. It adds 1 to a daily counter per (day, fact,
 * value) and stores nothing that ties two facts of one report together (see
 * apps/telemetry/README.md).
 */

/**
 * The newest report version. Bumped when the fact list grows; a fact names the
 * version that added it (`since`). A report says the oldest version that holds
 * every fact of the groups it carries (`usageReportBody`), so a group the bump
 * did not touch is still sent as before. The Worker accepts every version in
 * USAGE_SCHEMA_VERSIONS, each complete against its own list, so releases from
 * before a bump keep counting; it ships before a release that sends the new
 * version (apps/telemetry/README.md, "Report versions").
 *  - 1: the first list.
 *  - 2: Inbox switches swarm, coordinator and thread_pane (every experimental switch).
 *  - 3: the Inbox list's view and order (`inbox.list.*`), and the person's own use (`inbox.person.*`: used the window, Sends, times a thread was opened).
 *  - 4: how the person keeps up with the Inbox (USAGE_KEEPING_UP_FACTS): open, waiting and idle threads, time to
 *    answer, how a card was answered, questions withdrawn, agent messages that ask nothing, hours with an answer.
 *    Worked out whole or not at all (`computed`): a report missing one is sent as version 3.
 *  - 5: whether the person opens a thread's earlier messages (USAGE_EARLIER_FACTS).
 */
export const USAGE_SCHEMA_VERSION = 5;
/** Every version the Worker accepts, oldest first. */
export const USAGE_SCHEMA_VERSIONS = [1, 2, 3, 4, 5] as const;

/** The count buckets, smallest first. */
export const USAGE_BUCKETS = ["0", "1", "2-5", "6-20", "21+"] as const;
export type UsageBucket = (typeof USAGE_BUCKETS)[number];

/** Wider count buckets, for counts that are large on a busy Inbox (open threads). */
export const USAGE_WIDE_BUCKETS = ["0", "1-5", "6-20", "21-100", "101-500", "501+"] as const;
/** How many of the day's 24 UTC hours had something. */
export const USAGE_HOUR_BUCKETS = ["0", "1-3", "4-8", "9-12", "13+"] as const;
/** A share, in quarters; `few` when there were too few to say (USAGE_SHARE_MIN). Half-open bands: 25% is `25-50%`. */
export const USAGE_SHARE_BANDS = ["few", "0-25%", "25-50%", "50-75%", "75-100%"] as const;
/** Under this many, a share is `few`. */
export const USAGE_SHARE_MIN = 10;

/** A count in the wide buckets. Negative or not-a-number counts as 0. */
export function usageWideBucket(n: number): (typeof USAGE_WIDE_BUCKETS)[number] {
  if (!(n >= 1)) return "0";
  if (n <= 5) return "1-5";
  if (n <= 20) return "6-20";
  if (n <= 100) return "21-100";
  if (n <= 500) return "101-500";
  return "501+";
}

/** A number of hours (0 to 24) in its bucket. */
export function usageHourBucket(n: number): (typeof USAGE_HOUR_BUCKETS)[number] {
  if (!(n >= 1)) return "0";
  if (n <= 3) return "1-3";
  if (n <= 8) return "4-8";
  if (n <= 12) return "9-12";
  return "13+";
}

/** `part` of `whole` as its band; `few` when `whole` is under USAGE_SHARE_MIN. */
export function usageShareBand(part: number, whole: number): (typeof USAGE_SHARE_BANDS)[number] {
  if (!(whole >= USAGE_SHARE_MIN) || !(part >= 0)) return "few";
  const share = Math.min(part, whole) / whole;
  if (share < 0.25) return "0-25%";
  if (share < 0.5) return "25-50%";
  if (share < 0.75) return "50-75%";
  return "75-100%";
}

/** A share of something rare, finer at the low end; `few` under USAGE_SHARE_MIN. `0%` is none; half-open like USAGE_SHARE_BANDS. */
export const USAGE_RARE_SHARE_BANDS = ["few", "0%", "0-5%", "5-15%", "15-40%", "40-100%"] as const;

/** A percentage (0 to 100; below 0: too few to say) as its band. */
export function usageRareShareBand(percent: number): (typeof USAGE_RARE_SHARE_BANDS)[number] {
  if (!(percent >= 0)) return "few";
  if (percent === 0) return "0%";
  if (percent < 5) return "0-5%";
  if (percent < 15) return "5-15%";
  if (percent < 40) return "15-40%";
  return "40-100%";
}

/** A switch is sent as 0 or 1. */
export const USAGE_SWITCH_VALUES = [0, 1] as const;
export type UsageSwitch = (typeof USAGE_SWITCH_VALUES)[number];

export type UsageFactKind = "switch" | "bucket";

/** A count, in its bucket. Negative or not-a-number counts as 0. */
export function usageBucket(n: number): UsageBucket {
  if (!(n >= 1)) return "0";
  if (n < 2) return "1";
  if (n <= 5) return "2-5";
  if (n <= 20) return "6-20";
  return "21+";
}

/** The review tools whose annotation toolbars are counted. */
export const USAGE_TOOL_GROUPS = ["plan", "annotate", "review"] as const;
export type UsageToolGroup = (typeof USAGE_TOOL_GROUPS)[number];

export const USAGE_GROUPS = ["inbox", ...USAGE_TOOL_GROUPS] as const;
export type UsageGroup = (typeof USAGE_GROUPS)[number];

// ── The facts ──

/** The Inbox switches reported (the resolved value, after the environment). */
export const USAGE_INBOX_CAPS = [
  "board",
  "checklist",
  "routines",
  "code_review",
  "review_only",
  "grid",
  "swarm",
  "coordinator",
  "thread_pane",
  "canvas",
  "decision_mode",
  "bro",
  "float_drafts",
  "split_view",
  "voice",
  "phones",
  "start_agents",
  "start_full_permissions",
  "notifications",
  "sound",
  "auto_update",
  "agent_status",
] as const;
export type UsageInboxCap = (typeof USAGE_INBOX_CAPS)[number];

/** The report version each Inbox switch arrived in (absent: 1). */
const CAP_SINCE: Partial<Record<UsageInboxCap, number>> = { swarm: 2, coordinator: 2, thread_pane: 2 };

/**
 * The agent kinds counted, a fixed list. A kind not listed here counts as
 * `other`. Never a session, model or host name.
 */
export const USAGE_AGENT_KINDS = [
  "claude-code",
  "claude-app",
  "codex",
  "gemini",
  "qwen",
  "cursor",
  "windsurf",
  "amp",
  "cline",
  "kiro",
  "pi",
  "oh-my-pi",
  "opencode",
  "dsh",
  "muse",
  "openclaw",
  "hermes",
  "antigravity",
  "t3",
  "orca",
  "cloud",
  "other",
] as const;
export type UsageAgentKind = (typeof USAGE_AGENT_KINDS)[number];

/** Where an agent started from the Inbox ran (InboxStartIn: the Inbox itself, in the background, or Orca, Rex or T3 Code). */
export const USAGE_START_PLACES = ["inbox", "orca", "rex", "t3"] as const;
export type UsageStartPlace = (typeof USAGE_START_PLACES)[number];

/** Artifact kinds, grouped (InboxAttachmentKind folds into these). */
export const USAGE_ARTIFACT_KINDS = ["doc", "page", "diagram", "image", "media", "other"] as const;
export type UsageArtifactKind = (typeof USAGE_ARTIFACT_KINDS)[number];

/** The list filters (ListFilter's dimensions) and the board view, counted when the person used them that day. */
export const USAGE_FILTERS = ["project", "agent", "tag", "updated", "not_seen", "routines", "pulls", "board_view"] as const;
export type UsageFilter = (typeof USAGE_FILTERS)[number];

/** The list's views in the ⋮ menu (packages/inbox listView.ts: Simple list, Agents; `smart` was Smart groups, removed 2026-12-21, kept in the report's shape), counted on each day the list was shown in one. */
export const USAGE_LIST_VIEWS = ["smart", "simple", "agents"] as const;
export type UsageListView = (typeof USAGE_LIST_VIEWS)[number];

/** The list's own orders a person turns on (packages/inbox listViewSwitch.ts: Recent activity, Last sent), counted when turned on that day. */
export const USAGE_LIST_SORTS = ["recent", "sent"] as const;
export type UsageListSort = (typeof USAGE_LIST_SORTS)[number];

/**
 * The annotation-toolbar actions counted. Plan review and annotate share one
 * toolbar (packages/ui AnnotationToolbar and its comment popover); code
 * review has its own (packages/review-editor AnnotationToolbar), with no
 * delete, no quick labels and no thumbs up.
 */
export const USAGE_DOC_ACTIONS = ["comment", "delete", "quick_label", "thumbs_up", "ask_ai", "copy", "global_comment", "image"] as const;
export const USAGE_REVIEW_ACTIONS = ["comment", "suggestion", "conventional_label", "ask_ai", "file_comment", "global_comment"] as const;
export type UsageToolAction = (typeof USAGE_DOC_ACTIONS)[number] | (typeof USAGE_REVIEW_ACTIONS)[number];

/** The actions each tool's toolbar offers. */
export const USAGE_TOOL_ACTIONS: Record<UsageToolGroup, readonly UsageToolAction[]> = {
  plan: USAGE_DOC_ACTIONS,
  annotate: USAGE_DOC_ACTIONS,
  review: USAGE_REVIEW_ACTIONS,
};

export interface UsageFactDef {
  /** The full path, group first: `inbox.caps.board`, `plan.comment`. */
  readonly path: string;
  readonly kind: UsageFactKind;
  /** Plain words: what this fact says, for the docs. */
  readonly label: string;
  /** The report version that added it: a report of an older version does not carry it. */
  readonly since: number;
  /** A count's own buckets, its zero first (absent: USAGE_BUCKETS). */
  readonly values?: readonly string[];
  /**
   * Worked out by the sender as a whole (the Inbox's version-4 facts): when one is missing from what the sender
   * worked out, the report is sent at the version before (`usageVersionFor`), never with a made-up zero.
   */
  readonly computed?: boolean;
  /** Worked out by the sender from two of the day's counts, part and whole: their percentage, or too few to say. */
  readonly share?: readonly [part: string, whole: string];
}

const fact = (path: string, kind: UsageFactKind, label: string, since = 1): UsageFactDef => ({ path, kind, label, since });
const keepingUp = (path: string, label: string, values: readonly string[] = USAGE_BUCKETS): UsageFactDef => ({ path, kind: "bucket", label, since: 4, values, computed: true });

/**
 * How the person keeps up with the Inbox (version 4), for one UTC day. Only counts in buckets and one share in
 * quarters: nothing from a message's words, a title, a project, a path, a session or a model, and no time finer than
 * the UTC day (an hour is only counted, never sent). The rules are in packages/server/inbox-usage-keeping-up.ts.
 */
export const USAGE_KEEPING_UP_FACTS: readonly UsageFactDef[] = [
  keepingUp("inbox.threads.open", "Threads not archived at the end of the day", USAGE_WIDE_BUCKETS),
  keepingUp("inbox.threads.idle_7d", "Of those, threads with no message for 7 days or more", USAGE_WIDE_BUCKETS),
  keepingUp("inbox.threads.waiting", "Of those, threads with a question or action item waiting on the person", USAGE_WIDE_BUCKETS),
  keepingUp("inbox.answer_time.under_5m", "Questions answered within 5 minutes of being asked"),
  keepingUp("inbox.answer_time.under_1h", "Questions answered in 5 minutes to an hour"),
  keepingUp("inbox.answer_time.under_1d", "Questions answered in an hour to a day"),
  keepingUp("inbox.answer_time.longer", "Questions answered after a day or more"),
  keepingUp("inbox.answered_how.recommended", "Questions answered with the recommended choice"),
  keepingUp("inbox.answered_how.other_choice", "Questions answered with another choice"),
  keepingUp("inbox.answered_how.own_words", "Questions answered in the person's own words (Other, a note, or a written answer)"),
  keepingUp("inbox.questions.withdrawn", "Questions an agent replaced or withdrew"),
  keepingUp("inbox.messages.ask_nothing", "Share of agents' messages that asked nothing (few: under 10 messages)", USAGE_SHARE_BANDS),
  keepingUp("inbox.answer_hours", "Hours of the day (UTC) with an answer from the person", USAGE_HOUR_BUCKETS),
];

/**
 * Whether the person opens a thread's earlier messages (version 5): the thread folds them to one-line rows and a
 * "Show N earlier" step. Counted by the window, a count per press; never which thread or message.
 */
export const USAGE_EARLIER_FACTS: readonly UsageFactDef[] = [
  fact("inbox.earlier.opens", "bucket", "Times a thread was shown with earlier messages folded", 5),
  fact("inbox.earlier.row_opened", "bucket", "Folded earlier messages the person opened", 5),
  fact("inbox.earlier.show_pressed", "bucket", "Presses of Show N earlier or Show all", 5),
  fact("inbox.earlier.opens_looked_back", "bucket", "Of those times, the ones where the person opened an earlier message (a row, Show earlier or Expand all)", 5),
  { path: "inbox.earlier.looked_back_share", kind: "bucket", label: "The share of those times where the person opened an earlier message (few: under 10)", since: 5, values: USAGE_RARE_SHARE_BANDS, share: ["inbox.earlier.opens_looked_back", "inbox.earlier.opens"] },
];

const CAP_LABELS: Record<UsageInboxCap, string> = {
  board: "Board is on",
  checklist: "Checklist is on",
  routines: "Routines are on",
  code_review: "Code review in the Inbox is on",
  review_only: "The Inbox is set to code review only",
  grid: "Grid is on",
  swarm: "Swarm is on",
  coordinator: "Coordinator is on",
  thread_pane: "Work and decisions (the thread pane) is on",
  canvas: "Canvas is on",
  decision_mode: "Decision mode is on",
  bro: "How agents write to you has a text (the default included)",
  float_drafts: "Floating drafts are on",
  split_view: "Split view is on",
  voice: "Voice is on",
  phones: "Phones are on",
  start_agents: "Starting agents from the Inbox is on",
  start_full_permissions: "Agents started from the Inbox get full permissions",
  notifications: "Notifications are on",
  sound: "Sound is on",
  auto_update: "Automatic updates are on",
  agent_status: "Agent status is on",
};

const ARTIFACT_LABELS: Record<UsageArtifactKind, string> = {
  doc: "documents (Markdown, text)",
  page: "web pages (HTML)",
  diagram: "diagrams",
  image: "images",
  media: "video and audio",
  other: "other files (code, PDF, anything else)",
};

const FILTER_LABELS: Record<UsageFilter, string> = {
  project: "Filtered the list by project",
  agent: "Filtered the list by agent",
  tag: "Filtered the list by tag",
  updated: "Filtered the list by when it was updated",
  not_seen: "Filtered the list to not seen",
  routines: "Filtered the list to routines",
  pulls: "Filtered the list to pull requests",
  board_view: "Switched the list to the board view",
};

const LIST_VIEW_LABELS: Record<UsageListView, string> = {
  smart: "The list was shown as Smart groups",
  simple: "The list was shown as Simple list",
  agents: "The list was shown as Agents",
};

const LIST_SORT_LABELS: Record<UsageListSort, string> = {
  recent: "Sorted the list by Recent activity",
  sent: "Sorted the list by Last sent",
};

const ACTION_LABELS: Record<UsageToolAction, string> = {
  comment: "comments on a selection",
  delete: "deletions",
  quick_label: "quick labels (other than thumbs up)",
  thumbs_up: "thumbs up",
  ask_ai: "Ask AI questions",
  copy: "copies from the toolbar",
  global_comment: "general comments (not on a selection)",
  image: "comments with an image attached",
  suggestion: "comments with suggested code",
  conventional_label: "comments with a label (such as issue or nit)",
  file_comment: "comments on a whole file",
};

const START_PLACE_NAMES: Record<UsageStartPlace, string> = { inbox: "the Inbox (in the background)", orca: "Orca", rex: "Rex", t3: "T3 Code" };

const TOOL_NAMES: Record<UsageToolGroup, string> = { plan: "Plan review", annotate: "Annotate", review: "Code review" };

/** Every fact, in the order a report lists them. */
export const USAGE_FACTS: readonly UsageFactDef[] = [
  ...USAGE_INBOX_CAPS.map((c) => fact(`inbox.caps.${c}`, "switch", CAP_LABELS[c], CAP_SINCE[c])),
  ...USAGE_AGENT_KINDS.map((a) => fact(`inbox.agents.${a}`, "switch", `An agent of this kind wrote in the Inbox: ${a}`)),
  fact("inbox.sessions", "bucket", "Agent sessions that wrote in the Inbox"),
  fact("inbox.started.total", "bucket", "Agents started from the Inbox"),
  ...USAGE_START_PLACES.map((p) => fact(`inbox.started.in_${p}`, "bucket", `Agents started from the Inbox that ran in ${START_PLACE_NAMES[p]}`)),
  fact("inbox.started.failed", "bucket", "Agents started from the Inbox that failed to start"),
  fact("inbox.threads.new", "bucket", "New threads"),
  fact("inbox.threads.active", "bucket", "Threads with a new message"),
  fact("inbox.threads.archived", "bucket", "Threads archived (and still archived)"),
  fact("inbox.tags.defined", "bucket", "Tags that exist (at report time)"),
  fact("inbox.tags.marked", "bucket", "Threads whose tags were last changed that day"),
  fact("inbox.drafts.open", "bucket", "Unsent drafts (at report time)"),
  fact("inbox.drafts.sent", "bucket", "Drafts sent"),
  fact("inbox.drafts.discarded", "bucket", "Drafts thrown away"),
  fact("inbox.routines.on", "bucket", "Routines switched on (at report time)"),
  fact("inbox.routines.runs", "bucket", "Routine runs"),
  fact("inbox.routines.failed", "bucket", "Routine runs that failed or were skipped"),
  fact("inbox.grid.opened", "bucket", "Times Grid was opened"),
  fact("inbox.grid.nudges", "bucket", "Nudges sent from Grid"),
  ...USAGE_ARTIFACT_KINDS.map((k) => fact(`inbox.artifacts.made_${k}`, "bucket", `Artifacts made: ${ARTIFACT_LABELS[k]}`)),
  fact("inbox.artifacts.opened", "bucket", "Times an artifact was opened"),
  fact("inbox.artifacts.pinned", "bucket", "Pinned artifacts (at report time)"),
  fact("inbox.questions.asked", "bucket", "Questions asked"),
  fact("inbox.questions.answered", "bucket", "Questions answered"),
  fact("inbox.questions.skipped", "bucket", "Questions skipped"),
  ...USAGE_FILTERS.map((f) => fact(`inbox.filters.${f}`, "switch", FILTER_LABELS[f])),
  ...USAGE_LIST_VIEWS.map((v) => fact(`inbox.list.view_${v}`, "switch", LIST_VIEW_LABELS[v], 3)),
  fact("inbox.list.view_switched", "switch", "Switched the list to another view", 3),
  ...USAGE_LIST_SORTS.map((s) => fact(`inbox.list.sort_${s}`, "switch", LIST_SORT_LABELS[s], 3)),
  fact("inbox.search.uses", "bucket", "Searches that opened a result"),
  fact("inbox.devices.computers", "bucket", "Other computers linked (at report time)"),
  fact("inbox.devices.phones", "bucket", "Phones paired (at report time)"),
  fact("inbox.devices.phone_used", "switch", "A paired phone was used"),
  fact("inbox.person.used", "switch", "A person used the Inbox window (it was shown and focused)", 3),
  fact("inbox.person.sends", "bucket", "Sends the person made (replies, answers, comments, new threads and messages)", 3),
  fact("inbox.person.threads_opened", "bucket", "Times the person opened a thread", 3),
  ...USAGE_KEEPING_UP_FACTS,
  ...USAGE_EARLIER_FACTS,
  ...USAGE_TOOL_GROUPS.flatMap((g) => USAGE_TOOL_ACTIONS[g].map((a) => fact(`${g}.${a}`, "bucket", `${TOOL_NAMES[g]}: ${ACTION_LABELS[a]}`))),
];

const FACT_BY_PATH: ReadonlyMap<string, UsageFactDef> = new Map(USAGE_FACTS.map((f) => [f.path, f]));

export function usageFact(path: string): UsageFactDef | undefined {
  return FACT_BY_PATH.get(path);
}

/** The group a fact path belongs to. */
export function usageFactGroup(path: string): UsageGroup {
  return path.slice(0, path.indexOf(".")) as UsageGroup;
}

/** The values a fact may hold, as the strings the Worker stores. */
export function usageFactValues(def: UsageFactDef): readonly string[] {
  return def.kind === "switch" ? ["0", "1"] : (def.values ?? USAGE_BUCKETS);
}

/**
 * A raw number as the value `def` sends: a switch is 1 when above 0; a count goes in its own buckets. The share
 * (USAGE_SHARE_BANDS) is sent as a percentage (`part * 100 / whole`), or -1 when there were too few to say.
 */
export function usageValueOf(def: UsageFactDef, raw: number): UsageValue {
  if (def.kind === "switch") return raw > 0 ? 1 : 0;
  if (def.values === USAGE_WIDE_BUCKETS) return usageWideBucket(raw);
  if (def.values === USAGE_HOUR_BUCKETS) return usageHourBucket(raw);
  if (def.values === USAGE_SHARE_BANDS) return raw >= 0 ? usageShareBand(raw, 100) : "few";
  if (def.values === USAGE_RARE_SHARE_BANDS) return usageRareShareBand(raw);
  return usageBucket(raw);
}

/** A fact's value when nothing was counted: 0 for a switch, its first bucket for a count. */
function usageFactZero(def: UsageFactDef): UsageValue {
  return def.kind === "switch" ? 0 : ((def.values?.[0] ?? "0") as UsageValue);
}

/** The value meaning "nothing" ("0"): the Worker stores no row for it, except for a fact added after version 1 (`usageZeroStored`). */
export const USAGE_ZERO = "0";

/**
 * Whether the Worker stores a fact's "0" too. A fact added after version 1 is
 * missing from older releases' reports of its group, so its zero cannot be
 * read back as the group's reports minus its other values: its rows are
 * stored whole, and their sum is how many reports carried it.
 */
export function usageZeroStored(path: string): boolean {
  return (FACT_BY_PATH.get(path)?.since ?? 1) > 1;
}

/** The facts a report of version `v` carries, in USAGE_FACTS order. */
export function usageFactsOfVersion(v: number): readonly UsageFactDef[] {
  return USAGE_FACTS.filter((f) => f.since <= v);
}

/**
 * The oldest version that holds every fact of `groups`: the version a report of those groups says. With `worked`
 * (what the sender worked out), a `computed` fact missing from it caps the version below the one that added it, so
 * a report whose version-4 facts could not be worked out goes as version 3, exactly as before.
 */
export function usageVersionFor(groups: readonly UsageGroup[], worked?: (path: string) => boolean): number {
  let cap = Number.POSITIVE_INFINITY;
  if (worked) for (const f of USAGE_FACTS) if (f.computed && groups.includes(usageFactGroup(f.path)) && !worked(f.path)) cap = Math.min(cap, f.since - 1);
  let v = 1;
  for (const f of USAGE_FACTS) if (f.since > v && f.since <= cap && groups.includes(usageFactGroup(f.path))) v = f.since;
  return v;
}

// ── The report ──

/** One fact's value: 0 or 1 for a switch, a bucket string for a count. */
export type UsageValue = UsageSwitch | UsageBucket | (typeof USAGE_WIDE_BUCKETS)[number] | (typeof USAGE_HOUR_BUCKETS)[number] | (typeof USAGE_SHARE_BANDS)[number] | (typeof USAGE_RARE_SHARE_BANDS)[number];

/** A report's facts, flat: path → value. */
export type UsageFacts = Partial<Record<string, UsageValue>>;

/**
 * The report as it is sent: `{"v":4,"day":"2026-11-30","inbox":{"caps":{"board":1,…},…},"plan":{"comment":"2-5",…}}`.
 * Nested by the path's parts; built only by `usageReportBody`.
 */
export type UsageReport = { v: number; day: string } & Partial<Record<UsageGroup, Record<string, unknown>>>;

/**
 * The exact body for `day` and `facts` (flat). Every fact of a group named in
 * `groups` is written, a missing one as zero; a path not in USAGE_FACTS, or a
 * value outside its kind, throws (a programming error, never sent).
 * `version` (default: usageVersionFor(groups)) leaves out every fact a newer
 * version added: the body an older Worker accepts.
 */
export function usageReportBody(day: string, groups: readonly UsageGroup[], facts: UsageFacts, version: number = usageVersionFor(groups)): UsageReport {
  if (!DAY_RE.test(day)) throw new Error(`usage report: bad day ${day}`);
  for (const path of Object.keys(facts)) {
    const def = FACT_BY_PATH.get(path);
    if (!def) throw new Error(`usage report: unknown fact ${path}`);
    if (!groups.includes(usageFactGroup(path))) throw new Error(`usage report: ${path} outside the groups sent`);
    if (!usageValueFits(def, facts[path])) throw new Error(`usage report: bad value for ${path}`);
  }
  if (!(USAGE_SCHEMA_VERSIONS as readonly number[]).includes(version)) throw new Error(`usage report: bad version ${version}`);
  const report: UsageReport = { v: Math.min(version, usageVersionFor(groups)), day };
  for (const def of USAGE_FACTS) {
    const group = usageFactGroup(def.path);
    if (!groups.includes(group) || def.since > report.v) continue;
    const parts = def.path.split(".");
    let node = report as Record<string, unknown>;
    for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
    node[parts.at(-1)!] = facts[def.path] ?? usageFactZero(def);
  }
  return report;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** How many days back a report's `day` may be (a computer that was off for a few days still reports them). */
export const USAGE_MAX_DAYS_BACK = 7;

/** A parsed report: its version, its day, the groups it carried, and each fact as (path, value). */
export interface ParsedUsageReport {
  v: number;
  day: string;
  groups: UsageGroup[];
  /** Every fact of every carried group, in USAGE_FACTS order, as (path, value string), zeros included. */
  facts: [string, string][];
}

/**
 * The report, or null. Strict: exactly `v` (one of USAGE_SCHEMA_VERSIONS), `day` (a UTC day
 * from USAGE_MAX_DAYS_BACK days before `today` up to the day before it), and
 * at least one group; every group complete against version `v`'s list (every
 * one of its facts of that version, no other key, at every level); every value of its fact's kind and type (a switch the
 * number 0 or 1, a count one of the bucket strings).
 */
export function parseUsageReport(text: string, today: string): ParsedUsageReport | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(value)) return null;
  const { v, day, ...rest } = value as Record<string, unknown>;
  if (typeof v !== "number" || !(USAGE_SCHEMA_VERSIONS as readonly number[]).includes(v)) return null;
  if (typeof day !== "string" || !DAY_RE.test(day) || !validDay(day)) return null;
  const todayAt = Date.parse(`${today}T00:00:00Z`);
  const dayAt = Date.parse(`${day}T00:00:00Z`);
  if (!(dayAt < todayAt && dayAt >= todayAt - USAGE_MAX_DAYS_BACK * DAY_MS)) return null;
  const groups = Object.keys(rest);
  if (groups.length === 0) return null;
  if (!groups.every((g) => (USAGE_GROUPS as readonly string[]).includes(g))) return null;
  const leaves: [string, unknown][] = [];
  for (const g of groups) if (!collectLeaves(rest[g], g, leaves)) return null;
  const expected = usageFactsOfVersion(v).filter((f) => groups.includes(usageFactGroup(f.path)));
  if (leaves.length !== expected.length) return null;
  const seen = new Map(leaves);
  const facts: [string, string][] = [];
  for (const def of expected) {
    if (!seen.has(def.path)) return null;
    const leaf = seen.get(def.path);
    if (!usageValueFits(def, leaf)) return null;
    facts.push([def.path, String(leaf)]);
  }
  return { v, day, groups: USAGE_GROUPS.filter((g) => groups.includes(g)), facts };
}

/** A switch is exactly the number 0 or 1; a count exactly one of its own bucket strings. */
function usageValueFits(def: UsageFactDef, value: unknown): boolean {
  if (def.kind === "switch") return value === 0 || value === 1;
  return typeof value === "string" && usageFactValues(def).includes(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A real calendar day (not 2026-02-31). */
function validDay(day: string): boolean {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/** Walk an object, collecting (path, leaf) for every non-object value; false on an array or an empty object. */
function collectLeaves(node: unknown, path: string, out: [string, unknown][]): boolean {
  if (!isPlainObject(node)) return false;
  const keys = Object.keys(node);
  if (keys.length === 0) return false;
  for (const key of keys) {
    const child = node[key];
    const childPath = `${path}.${key}`;
    if (isPlainObject(child)) {
      if (!collectLeaves(child, childPath, out)) return false;
    } else if (Array.isArray(child)) return false;
    else {
      if (!FACT_BY_PATH.has(childPath)) return false;
      out.push([childPath, child]);
    }
  }
  return true;
}

/** The longest body a client can send: every group, every count at its longest bucket. Checked against the Worker's cap in its tests. */
export function longestUsageReportBody(): string {
  const facts: UsageFacts = {};
  for (const def of USAGE_FACTS) facts[def.path] = def.kind === "switch" ? 1 : (usageFactValues(def).reduce((a, b) => (b.length > a.length ? b : a)) as UsageValue);
  return JSON.stringify(usageReportBody("2026-12-31", USAGE_GROUPS, facts));
}

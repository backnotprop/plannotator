/**
 * Anonymous daily usage metrics: the contract (the list of facts, their
 * allowed values, and the one validator the sender and the Worker share).
 *
 * Browser-safe and dependency-free: the Plannotator process that builds a
 * report, the Inbox window that shows "See what's sent", and the Worker that
 * receives it (apps/telemetry) all read this one list, so what a client may
 * send and what the Worker accepts can never disagree.
 *
 * The rules this file enforces:
 *  - One report is one complete UTC day (`day`, YYYY-MM-DD) and nothing finer.
 *  - Only the facts listed in USAGE_FACTS exist. Each is a switch (0 or 1),
 *    a count in a fixed bucket ("0", "1", "2-5", "6-20", "21+"), or a choice
 *    from its own short fixed list (the theme: "light", "dark", …). There is no
 *    free text anywhere: no names, titles, paths, tags, search words, prompts,
 *    message text, model names, host names, versions or times.
 *  - Facts come in groups: `inbox` (what the Inbox saw that day), `ui` (which
 *    of the Inbox's buttons and menu items a window used) and one group per review tool (`plan`, `annotate`, `review`: which annotation-toolbar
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
 *  - 3: how the Inbox looks (each row option, rows changed from the default, text size, theme, sidebar customized,
 *    which list views a window had chosen) and the pictures from the computer in agents' messages (agent messages,
 *    those showing such a picture, such pictures shown in message bodies); what a window did (opened, a thread opened,
 *    the phone layout, the sidebar folded away) and how many projects there are; and the `ui` group, which of the
 *    Inbox's buttons and menu items were used (USAGE_USE_FACTS).
 */
export const USAGE_SCHEMA_VERSION = 3;
/** Every version the Worker accepts, oldest first. */
export const USAGE_SCHEMA_VERSIONS = [1, 2, 3] as const;

/** The count buckets, smallest first. */
export const USAGE_BUCKETS = ["0", "1", "2-5", "6-20", "21+"] as const;
export type UsageBucket = (typeof USAGE_BUCKETS)[number];

/** A switch is sent as 0 or 1. */
export const USAGE_SWITCH_VALUES = [0, 1] as const;
export type UsageSwitch = (typeof USAGE_SWITCH_VALUES)[number];

export type UsageFactKind = "switch" | "bucket" | "choice";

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

/**
 * `ui`: which of the Inbox's buttons and menu items a window used that day (USAGE_USE_FACTS). Its own group so a "0"
 * costs nothing: a `ui` report is sent only for a day a window reported something, its count of reports is the
 * denominator, and only its "1"s are stored (`usageZeroStored`).
 */
export const USAGE_GROUPS = ["inbox", "ui", ...USAGE_TOOL_GROUPS] as const;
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
 * The Inbox list's row options (core `INBOX_ROWS_OPTIONS`, config.json `inboxRows`), each reported on or off, by its
 * stored name in snake case. A fixed list: a row option added later is not reported until a new version adds it here
 * (inbox-usage-facts.test.ts fails until it does), so a version's fact list never changes under the Worker.
 */
export const USAGE_ROW_OPTIONS = [
  "highlight",
  "compact",
  "hide_agents",
  "small_names",
  "hide_project",
  "hide_preview",
  "roomy",
  "unread_dot",
  "preview_two",
  "relative_time",
  "title_first",
  "marks_threads",
  "marks_projects",
  "mark_inline",
  "mark_dot",
  "repo_logo",
  "github_pictures",
  "time_below",
  "dividers",
  "status_mark",
  "bold_names",
  "hide_pulls",
  "agent_project_icons",
  "hide_machine_names",
] as const;
export type UsageRowOption = (typeof USAGE_ROW_OPTIONS)[number];

/** The Inbox text size, coarse: 14 px (or unset) is `default`, 12 and 13 `smaller`, 15 `larger`. The first is the fallback. */
export const USAGE_TEXT_SIZES = ["default", "smaller", "larger"] as const;
/** The theme mode (config.json `theme.mode`): `unset` when never chosen (the browser's cookie, else the OS, decides). The first is the fallback. */
export const USAGE_THEME_MODES = ["unset", "light", "dark", "system"] as const;
/**
 * The list views a window can choose (the ⋮ menu's View: Smart groups, Simple list, Agents), counted when a window had
 * one chosen that day (whether or not the list was on screen).
 */
export const USAGE_LIST_VIEWS = ["grouped", "list", "agents"] as const;
export type UsageListView = (typeof USAGE_LIST_VIEWS)[number];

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
  /** Plain words: what this fact says, for "See what's sent" and the docs. */
  readonly label: string;
  /** The report version that added it: a report of an older version does not carry it. */
  readonly since: number;
  /** A choice's values, the fallback first (a choice only). */
  readonly values?: readonly string[];
}

const fact = (path: string, kind: UsageFactKind, label: string, since = 1): UsageFactDef => ({ path, kind, label, since });
const choice = (path: string, values: readonly string[], label: string, since: number): UsageFactDef => ({ path, kind: "choice", label, since, values });

/** The version that added the Inbox's look and its message pictures. */
const LOOK_SINCE = 3;

const ROW_LABELS: Record<UsageRowOption, string> = {
  highlight: "Rows: Highlight thread subject is on",
  compact: "Rows: Compact rows are on",
  hide_agents: "Rows: agent icons are hidden",
  small_names: "Rows: Smaller thread names are on",
  hide_project: "Rows: the project is hidden",
  hide_preview: "Rows: no preview line",
  roomy: "Rows: Roomy density",
  unread_dot: "Rows: unread shown as a dot",
  preview_two: "Rows: two-line preview",
  relative_time: "Rows: relative time (4m, 3h)",
  title_first: "Rows: the thread name on the first line",
  marks_threads: "Rows: letter marks on threads",
  marks_projects: "Rows: letter marks on projects",
  mark_inline: "Rows: mark style Inline",
  mark_dot: "Rows: mark style Dot",
  repo_logo: "Rows: logo from the repo",
  github_pictures: "Rows: GitHub pictures",
  time_below: "Rows: the time under the preview",
  dividers: "Rows: dividers between rows",
  status_mark: "Rows: one status mark at the row's end",
  bold_names: "Rows: bold thread names",
  hide_pulls: "Rows: pull requests hidden",
  agent_project_icons: "Rows: agent icons from the project name",
  hide_machine_names: "Rows: computer names on projects hidden",
};

const LIST_VIEW_NAMES: Record<UsageListView, string> = { grouped: "Smart groups", list: "Simple list", agents: "Agents" };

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

const use = <const P extends string>(path: P, label: string) => ({ path, label });

/**
 * The `ui` group: which of the Inbox's buttons and menu items a window used at least once that day, each a switch.
 * Only "used" or "not used": never how often, and never on which thread, project, agent or tag. The window marks them
 * from a fixed table of controls (packages/inbox/usageMarks.ts) and from the address it writes (packages/inbox/
 * routeUsage.ts). A control added here needs its row there; a hidden or experimental feature is never listed.
 */
export const USAGE_USE_FACTS = [
  use("ui.nav.search", "Used in the sidebar or the list's header: Search"),
  use("ui.nav.compose", "Used in the sidebar or the list's header: New message"),
  use("ui.nav.inbox", "Used in the sidebar: Inbox"),
  use("ui.nav.board", "Used in the sidebar: Board"),
  use("ui.nav.routines", "Used in the sidebar: Routines"),
  use("ui.nav.reviews", "Used in the sidebar: Reviews"),
  use("ui.nav.artifacts", "Used in the sidebar: Artifacts"),
  use("ui.nav.drafts", "Used in the sidebar: Drafts"),
  use("ui.nav.settings", "Used in the sidebar: Settings"),
  use("ui.nav.help", "Used in the sidebar: Help"),
  use("ui.nav.help_tour", "Used in the Help menu: Take the tour"),
  use("ui.nav.help_feedback", "Used in the Help menu: Feedback"),
  use("ui.nav.theme", "Used in the sidebar: light or dark"),
  use("ui.nav.pinned", "Used in the sidebar: a starred thread"),
  use("ui.nav.agent", "Used in the sidebar: an agent"),
  use("ui.nav.agent_add", "Used in the sidebar: Add agent or Add machine"),
  use("ui.nav.agent_rename", "Used in an agent's menu: Rename or Reset name"),
  use("ui.nav.agent_stop", "Used in an agent's menu: Stop"),
  use("ui.nav.agent_delete", "Used in an agent's menu: Delete session"),
  use("ui.nav.project", "Used in the sidebar: a project"),
  use("ui.nav.project_page", "Opened a project's list (from anywhere)"),
  use("ui.nav.project_new", "Used in the sidebar: a project's +"),
  use("ui.nav.project_rename", "Used in a project's menu: Rename or Reset name"),
  use("ui.nav.project_icon", "Used in a project's menu: Set icon or Remove picture"),
  use("ui.nav.project_read_all", "Used in a project's menu: Mark all as read"),
  use("ui.nav.project_archive_all", "Used in a project's menu: Archive all"),
  use("ui.nav.project_combine", "Used in the sidebar: Combine projects"),
  use("ui.nav.tag", "Used in the sidebar: a tag"),
  use("ui.nav.tag_menu", "Used in a tag's menu: Rename, Color, Highlight or Delete"),
  use("ui.nav.tag_new", "Used in the sidebar: New tag"),
  use("ui.nav.fold", "Used in the sidebar: a section's heading (fold or unfold)"),
  use("ui.nav.collapse", "Used: the sidebar's toggle"),
  use("ui.nav.customize", "Used in the sidebar's menu: Show in sidebar"),
  use("ui.list.filter_open", "Used in the list's header: the filter"),
  use("ui.list.more", "Used in the list's header: the ⋯ menu"),
  use("ui.list.select", "Used in the list's menu: Select threads"),
  use("ui.list.mark_all_read", "Used in the list's menu: Mark all as read"),
  use("ui.list.show_archived", "Used in the list's menu: Show archived"),
  use("ui.list.refresh", "Used in the list's menu: Refresh"),
  use("ui.list.tidy", "Used in the list's menu: Tidy"),
  use("ui.list.section_fold", "Used in the list: a group's heading (fold or unfold)"),
  use("ui.list.section_menu", "Used in a group's menu: an item"),
  use("ui.list.new_pill", "Used in the list: the new threads pill"),
  use("ui.row.hover_archive", "Used on a row: Archive"),
  use("ui.row.hover_read", "Used on a row: Mark read or Mark unread"),
  use("ui.row.hover_snooze", "Used on a row: Snooze"),
  use("ui.row.menu_pin", "Used in a row's menu: Star or Unstar"),
  use("ui.row.menu_copy", "Used in a row's menu: a Copy item"),
  use("ui.row.menu_priority", "Used in a row's menu: Add to or Remove from Priority"),
  use("ui.row.menu_rename", "Used in a row's menu: Rename"),
  use("ui.row.menu_read", "Used in a row's menu: Mark read or Mark unread"),
  use("ui.row.menu_snooze", "Used in a row's menu: Snooze or Unsnooze"),
  use("ui.row.menu_archive", "Used in a row's menu: Archive or Unarchive"),
  use("ui.row.menu_open_beside", "Used in a row's menu: Open to the side or in its own tab"),
  use("ui.picks.archive", "Used with selected threads: Archive"),
  use("ui.picks.read", "Used with selected threads: Mark read"),
  use("ui.picks.snooze", "Used with selected threads: Snooze (the bar or their menu)"),
  use("ui.picks.tag", "Used with selected threads: Add tag"),
  use("ui.picks.combine", "Used with selected threads: Combine"),
  use("ui.head.back", "Used in a thread's header: Back"),
  use("ui.head.artifacts", "Used in a thread's header: Artifacts"),
  use("ui.head.questions", "Used in a thread's header: Questions only"),
  use("ui.head.expand", "Used in a thread's header: Expand or fold all messages"),
  use("ui.head.close", "Used in a thread's header: Close"),
  use("ui.head.more", "Used in a thread's header: the ⋯ menu"),
  use("ui.tmenu.rename", "Used in a thread's menu: Rename thread"),
  use("ui.tmenu.copy_thread", "Used in a thread's or a message's menu: Copy thread"),
  use("ui.tmenu.copy_link", "Used in a thread's menu: Copy link"),
  use("ui.tmenu.copy_id", "Used in a thread's menu: Copy thread ID"),
  use("ui.tmenu.star", "Used in a thread's menu: Star or Unstar"),
  use("ui.tmenu.priority", "Used in a thread's menu: Add to or Remove from Priority"),
  use("ui.tmenu.mark_read", "Used in a thread's menu: Mark read"),
  use("ui.tmenu.mark_unread", "Used in a thread's menu: Mark unread"),
  use("ui.tmenu.snooze", "Used in a thread's menu: Snooze or Unsnooze"),
  use("ui.tmenu.archive", "Used in a thread's menu: Archive or Unarchive"),
  use("ui.tmenu.export", "Used in a thread's menu: Export decisions"),
  use("ui.tmenu.guide", "Used in a thread's menu: Request guided review"),
  use("ui.tmenu.add_pull", "Used in a thread's menu: Add a pull request"),
  use("ui.tmenu.tag", "Used in a thread's menu: Add tag"),
  use("ui.msg.more", "Used on a message: the ⋯ menu"),
  use("ui.msg.copy", "Used in a message's menu: Copy message or Copy link to message"),
  use("ui.msg.reply", "Used on a message: Reply"),
  use("ui.msg.react", "Used on a message: a reaction (its face, its menu or its tray)"),
  use("ui.msg.fold", "Used on a message: fold or unfold"),
  use("ui.msg.download", "Used in an open file's bar: Download"),
  use("ui.ask.other", "Used on a question: Other"),
  use("ui.ask.note", "Used on a question: Add note"),
  use("ui.ask.skip", "Used on a question: Skip"),
  use("ui.ask.accept", "Used on a question: Accept recommended"),
  use("ui.ask.action_done", "Used on an action item: Done"),
  use("ui.ask.action_cant", "Used on an action item: Can't do it"),
  use("ui.ask.reask", "Used in the open questions' list: Re-ask"),
  use("ui.foot.reply", "Used in a thread's foot: Reply"),
  use("ui.foot.looks_good", "Used in a thread's foot: Looks good (the button or the tray's 👍)"),
  use("ui.foot.tray", "Used in a thread's foot: the reactions tray (a saved emoji, Save an emoji, Any emoji or Edit)"),
  use("ui.foot.open_questions", "Used in a thread's foot: the open questions"),
  use("ui.foot.steps", "Used in a thread's foot: Steps"),
  use("ui.compose.voice", "Used in the reply: the microphone"),
  use("ui.compose.attach", "Used in the reply: Attach a file"),
  use("ui.compose.send_elsewhere", "Used in the reply: Send to another session"),
  use("ui.compose.start_new", "Used in a new message: start an agent"),
  use("ui.compose.machine", "Used in a new message: the computer"),
  use("ui.compose.starts_in", "Used in a new message: where the agent starts"),
  use("ui.settings.prompts", "Opened Settings: Prompts"),
  use("ui.settings.cloud_agents", "Opened Settings: Cloud agents"),
  use("ui.settings.accounts", "Opened Settings: Accounts"),
  use("ui.settings.activity", "Opened Settings: Activity"),
  use("ui.settings.archived", "Opened Settings: Archived"),
  use("ui.settings.storage", "Opened Settings: Storage"),
] as const;
export type UsageUseFact = (typeof USAGE_USE_FACTS)[number]["path"];

/** What a window did that day, in the `inbox` group: the denominators for the `ui` group's switches. */
export const USAGE_WINDOW_SEEN = ["inbox.window.opened", "inbox.window.thread_opened", "inbox.window.phone", "inbox.look.sidebar_collapsed"] as const;

/**
 * Every fact a window may count (POST /api/inbox/usage/count): what only the window sees. The window's type and the
 * server's accepted set are both this list, so they cannot drift.
 */
export const USAGE_WINDOW_FACTS = [
  "inbox.grid.opened",
  "inbox.artifacts.opened",
  "inbox.drafts.discarded",
  ...USAGE_FILTERS.map((f) => `inbox.filters.${f}` as const),
  // The list view a window had chosen (each browser's cookie, never on the server).
  ...USAGE_LIST_VIEWS.map((v) => `inbox.view.${v}` as const),
  ...USAGE_WINDOW_SEEN,
  ...USAGE_USE_FACTS.map((f) => f.path),
] as const;
export type UsageWindowFact = (typeof USAGE_WINDOW_FACTS)[number];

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
  fact("inbox.artifacts.inline_images", "bucket", "Pictures from the computer shown in agents' message bodies", LOOK_SINCE),
  fact("inbox.messages.agent", "bucket", "Agent messages", LOOK_SINCE),
  fact("inbox.messages.with_picture", "bucket", "Agent messages that show at least one picture from the computer in their body", LOOK_SINCE),
  fact("inbox.artifacts.opened", "bucket", "Times an artifact was opened"),
  fact("inbox.artifacts.pinned", "bucket", "Pinned artifacts (at report time)"),
  fact("inbox.questions.asked", "bucket", "Questions asked"),
  fact("inbox.questions.answered", "bucket", "Questions answered"),
  fact("inbox.questions.skipped", "bucket", "Questions skipped"),
  ...USAGE_FILTERS.map((f) => fact(`inbox.filters.${f}`, "switch", FILTER_LABELS[f])),
  fact("inbox.search.uses", "bucket", "Searches that opened a result"),
  fact("inbox.devices.computers", "bucket", "Other computers linked (at report time)"),
  fact("inbox.devices.phones", "bucket", "Phones paired (at report time)"),
  fact("inbox.devices.phone_used", "switch", "A paired phone was used"),
  ...USAGE_ROW_OPTIONS.map((o) => fact(`inbox.rows.${o}`, "switch", ROW_LABELS[o], LOOK_SINCE)),
  fact("inbox.rows.custom", "switch", "The rows look different from the default (at report time)", LOOK_SINCE),
  choice("inbox.look.text_size", USAGE_TEXT_SIZES, "Text size: default, smaller or larger", LOOK_SINCE),
  choice("inbox.look.theme", USAGE_THEME_MODES, "Theme mode: light, dark, system, or never chosen", LOOK_SINCE),
  fact("inbox.look.sidebar_custom", "switch", "The sidebar was customized", LOOK_SINCE),
  ...USAGE_LIST_VIEWS.map((v) => fact(`inbox.view.${v}`, "switch", `A window had chosen the list view ${LIST_VIEW_NAMES[v]}`, LOOK_SINCE)),
  fact("inbox.window.opened", "switch", "A window opened the Inbox", LOOK_SINCE),
  fact("inbox.window.thread_opened", "switch", "A window opened a thread", LOOK_SINCE),
  fact("inbox.window.phone", "switch", "A window showed the phone layout", LOOK_SINCE),
  fact("inbox.look.sidebar_collapsed", "switch", "A window opened with the sidebar folded away", LOOK_SINCE),
  fact("inbox.projects.count", "bucket", "Projects in the sidebar (at report time)", LOOK_SINCE),
  ...USAGE_USE_FACTS.map((u) => fact(u.path, "switch", u.label, LOOK_SINCE)),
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
  if (def.kind === "choice") return def.values ?? [];
  return def.kind === "switch" ? ["0", "1"] : USAGE_BUCKETS;
}

/** A fact's "nothing": 0 for a switch, "0" for a count, a choice's fallback (its first value). */
export function usageFactFallback(def: UsageFactDef): UsageValue {
  if (def.kind === "choice") return def.values![0]!;
  return def.kind === "switch" ? 0 : "0";
}

/** The value meaning "nothing" ("0"): the Worker stores no row for it, except for a fact added after its group (`usageZeroStored`). A choice is never "0": its value is always stored. */
export const USAGE_ZERO = "0";

/** The version each group first appeared in: the oldest `since` among its facts (`ui`: 3; the others: 1). */
const GROUP_SINCE: ReadonlyMap<string, number> = (() => {
  const out = new Map<string, number>();
  for (const f of USAGE_FACTS) {
    const g = usageFactGroup(f.path);
    out.set(g, Math.min(out.get(g) ?? f.since, f.since));
  }
  return out;
})();

/**
 * Whether the Worker stores a fact's "0" too. A fact added after its group
 * first appeared is missing from older releases' reports of its group, so its
 * zero cannot be read back as the group's reports minus its other values: its
 * rows are stored whole, and their sum is how many reports carried it. A fact
 * that came with its group (every version-1 fact; every `ui` fact of version 3)
 * is in every report of that group, so its "0" is not stored.
 */
export function usageZeroStored(path: string): boolean {
  const def = FACT_BY_PATH.get(path);
  if (!def) return false;
  return def.since > (GROUP_SINCE.get(usageFactGroup(path)) ?? 1);
}

/** The facts a report of version `v` carries, in USAGE_FACTS order. */
export function usageFactsOfVersion(v: number): readonly UsageFactDef[] {
  return USAGE_FACTS.filter((f) => f.since <= v);
}

/** The oldest version that holds every fact of `groups`: the version a report of those groups says. */
export function usageVersionFor(groups: readonly UsageGroup[]): number {
  let v = 1;
  for (const f of USAGE_FACTS) if (f.since > v && groups.includes(usageFactGroup(f.path))) v = f.since;
  return v;
}

// ── The report ──

/** One fact's value: 0 or 1 for a switch, a bucket string for a count, one of its values for a choice. */
export type UsageValue = UsageSwitch | UsageBucket | string;

/** A report's facts, flat: path → value. */
export type UsageFacts = Partial<Record<string, UsageValue>>;

/**
 * The report as it is sent: `{"v":2,"day":"2026-11-30","inbox":{"caps":{"board":1,…},…},"plan":{"comment":"2-5",…}}`.
 * Nested by the path's parts; built only by `usageReportBody`.
 */
export type UsageReport = { v: number; day: string } & Partial<Record<UsageGroup, Record<string, unknown>>>;

/**
 * The exact body for `day` and `facts` (flat). Every fact of a group named in
 * `groups` is written, a missing one as zero; a path not in USAGE_FACTS, or a
 * value outside its kind, throws (a programming error, never sent).
 */
export function usageReportBody(day: string, groups: readonly UsageGroup[], facts: UsageFacts): UsageReport {
  if (!DAY_RE.test(day)) throw new Error(`usage report: bad day ${day}`);
  for (const path of Object.keys(facts)) {
    const def = FACT_BY_PATH.get(path);
    if (!def) throw new Error(`usage report: unknown fact ${path}`);
    if (!groups.includes(usageFactGroup(path))) throw new Error(`usage report: ${path} outside the groups sent`);
    if (!usageValueFits(def, facts[path])) throw new Error(`usage report: bad value for ${path}`);
  }
  const report: UsageReport = { v: usageVersionFor(groups), day };
  for (const def of USAGE_FACTS) {
    const group = usageFactGroup(def.path);
    if (!groups.includes(group)) continue;
    const parts = def.path.split(".");
    let node = report as Record<string, unknown>;
    for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
    node[parts.at(-1)!] = facts[def.path] ?? usageFactFallback(def);
  }
  return report;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** The most keys one counter batch may carry (a window's, a toolbar's); a server reads no more of one. */
export const USAGE_MAX_BATCH_KEYS = 32;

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

/** A switch is exactly the number 0 or 1; a count exactly one of the bucket strings; a choice exactly one of its values. */
function usageValueFits(def: UsageFactDef, value: unknown): boolean {
  if (def.kind === "switch") return value === 0 || value === 1;
  if (def.kind === "choice") return typeof value === "string" && (def.values ?? []).includes(value);
  return typeof value === "string" && (USAGE_BUCKETS as readonly string[]).includes(value);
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
  for (const def of USAGE_FACTS) facts[def.path] = def.kind === "switch" ? 1 : def.kind === "choice" ? [...def.values!].sort((a, b) => b.length - a.length)[0]! : "6-20";
  return JSON.stringify(usageReportBody("2026-12-31", USAGE_GROUPS, facts));
}

/**
 * Plannotator Config
 *
 * Reads/writes ~/.plannotator/config.json for persistent user settings.
 * Runtime-agnostic: uses only node:fs, node:os, node:child_process.
 */

import { childEnv } from "./child-env";
import { isAbsolute, join, resolve } from "path";
import { getPlannotatorDataDir } from "./data-dir";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  openSync,
  writeSync,
  closeSync,
  fsyncSync,
  utimesSync,
  statSync,
  unlinkSync,
  renameSync,
  realpathSync,
} from "fs";
import { execSync } from "child_process";
import { homedir } from "os";

import type { DefaultDiffType, DiffLineBgIntensity, DiffOptions, DisplayOptions, JjDefaultDiffType, ReviewDefaults, ThemeConfig } from '@plannotator/core/config-types';
import { parseAgentSwitchConfig, agentSwitchConfigValue, type AgentSwitchConfigValue } from './agent-switch';
import { isLocalhostSubdomain } from './loopback-host';
import { INBOX_TOOL_NAME, inboxAgentWords, inboxNoteHoldsRules, inboxReminderCustomText, inboxReminderFor, inboxReminderRulesText } from './inbox/connection';
import { mergeFirstRunSeen, parseAnnotateView, parseFirstRunSeen, parsePermissionMode, type AnnotateView, type FirstRunSeen, type PermissionMode } from '@plannotator/core/config-types';
export type { DefaultDiffType, DiffLineBgIntensity, DiffOptions, DisplayOptions, JjDefaultDiffType, ReviewDefaults, ThemeConfig };

/** Single conventional comment label entry stored in config.json */
export interface CCLabelConfig {
  label: string;
  display: string;
  blocking: boolean;
}

/** Single Quick Label entry stored in config.json (mirrors QuickLabel in packages/ui) */
export interface QuickLabelConfig {
  id: string;
  emoji: string;
  text: string;
  color: string;
  tip?: string;
}

export type PromptSectionOverrides = Record<string, string | undefined>;

export type PromptRuntime =
  | "claude-code"
  | "amp"
  | "droid"
  | "kiro-cli"
  | "opencode"
  | "copilot-cli"
  | "pi"
  | "codex"
  | "gemini-cli"
  | "oh-my-pi"
  | "mistral-vibe"
  | "qwen-code"
  | "dsh"
  | "zcode"
  | "antigravity";

interface PromptSectionConfig {
  [key: string]: string | Partial<Record<PromptRuntime, PromptSectionOverrides>> | undefined;
  runtimes?: Partial<Record<PromptRuntime, PromptSectionOverrides>>;
}

export interface PromptConfig {
  review?: PromptSectionConfig & {
    approved?: string;
    approvedWithNotes?: string;
    denied?: string;
  };
  plan?: PromptSectionConfig & {
    approved?: string;
    approvedWithNotes?: string;
    autoApproved?: string;
    denied?: string;
    /** A deny whose only feedback is answers to the plan's questions. */
    answered?: string;
  };
  annotate?: PromptSectionConfig & {
    fileFeedback?: string;
    messageFeedback?: string;
    approved?: string;
    approvedWithNotes?: string;
  };
  /**
   * The Plannotator Inbox's reminder at session start (approval
   * "inbox-prompts-page", #2194): `reminder` for every host, and
   * `runtimes.<claude-code|pi|opencode>.reminder` for one host, which wins.
   * Set, it REPLACES the built-in line (INBOX_REMINDER_TEXT /
   * INBOX_REMINDER_TEXT_NO_WAKE); empty, whitespace or longer than
   * INBOX_REMINDER_MAX_CHARS counts as unset. Whether the reminder is sent at
   * all stays `inboxReminder`. Read once per session start.
   */
  inbox?: {
    reminder?: string;
    rules?: string;
    runtimes?: Partial<Record<InboxToolHost, { reminder?: string; rules?: string }>>;
  };
}

const PROMPT_SECTIONS = ["review", "plan", "annotate"] as const;

export function mergePromptConfig(
  current?: PromptConfig,
  partial?: PromptConfig,
): PromptConfig | undefined {
  if (!current && !partial) return undefined;

  const result: Record<string, any> = { ...current, ...partial };

  for (const section of PROMPT_SECTIONS) {
    const cur = current?.[section];
    const par = partial?.[section];
    if (cur || par) {
      result[section] = {
        ...cur,
        ...par,
        runtimes: (cur?.runtimes || par?.runtimes)
          ? { ...cur?.runtimes, ...par?.runtimes }
          : undefined,
      };
    }
  }

  // The Inbox section merges key by key, each host's entry too, so writing one
  // key keeps the others; a key the write sets to undefined is deleted, and an
  // entry or section left empty goes with it. Only when the write names
  // `inbox`: otherwise whatever config.json holds there is kept verbatim.
  if (partial && Object.prototype.hasOwnProperty.call(partial, "inbox")) {
    result.inbox = mergeInboxPromptConfig(current?.inbox, partial.inbox);
    if (Object.values(result).every((value) => value === undefined)) return undefined;
  }

  return result as PromptConfig;
}

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function withoutUndefined(value: Record<string, unknown>): Record<string, unknown> | undefined {
  const kept = Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
  return Object.keys(kept).length > 0 ? kept : undefined;
}

function mergeInboxPromptConfig(current: unknown, partial: unknown): PromptConfig["inbox"] {
  const par = plainRecord(partial);
  if (!par) return partial as PromptConfig["inbox"];
  const cur = plainRecord(current) ?? {};
  const merged: Record<string, unknown> = { ...cur, ...par };
  if (Object.prototype.hasOwnProperty.call(par, "runtimes")) {
    const parRuntimes = plainRecord(par.runtimes);
    if (!parRuntimes) {
      merged.runtimes = par.runtimes;
    } else {
      const runtimes: Record<string, unknown> = { ...plainRecord(cur.runtimes) };
      for (const [host, entry] of Object.entries(parRuntimes)) {
        const parEntry = plainRecord(entry);
        runtimes[host] = parEntry ? withoutUndefined({ ...plainRecord(runtimes[host]), ...parEntry }) : entry;
      }
      merged.runtimes = withoutUndefined(runtimes);
    }
  } else if (cur.runtimes !== undefined) {
    merged.runtimes = cur.runtimes;
  }
  return withoutUndefined(merged) as PromptConfig["inbox"];
}

/**
 * An external presenter (packages/shared/presenter.ts): an executable that
 * shows a session URL in its own surface (a terminal host's browser pane)
 * instead of the default browser.
 */
export interface PresenterConfig {
  /** Executable implementing Plannotator's JSON presenter protocol. */
  command: string;
  /**
   * "herdr" (the default) only enables the presenter inside a Herdr pane.
   * "always" enables it in every environment.
   */
  when?: "herdr" | "always";
}

export interface PlannotatorConfig {
  displayName?: string;
  diffOptions?: DiffOptions;
  /**
   * Optional external presenter. The executable receives one JSON request on
   * stdin and returns one JSON response on stdout. Hand-edited only.
   */
  presenter?: PresenterConfig;
  /** The plan / annotate Display settings and the markdown selection mode. */
  displayOptions?: DisplayOptions;
  /** Saved review defaults for a VCS other than Git (today: `jj`). Unknown keys are kept. */
  reviewDefaults?: ReviewDefaults;
  /** Optional analysis layers used by code review. */
  reviewAnalysis?: {
    semanticDiff?: boolean;
    /** Call-stack impact analysis powered by the optional CallDiff runtime. */
    callFlow?: boolean;
  };
  /**
   * Appearance: which mode, plus the palette assigned to each half of the
   * light/dark pair. Written by the UI through POST /api/config, so a choice
   * made in one session is picked up by the next one (each hook invocation
   * runs on its own random port).
   */
  theme?: ThemeConfig;
  prompts?: PromptConfig;
  conventionalComments?: boolean;
  /** null = explicitly cleared (use defaults), undefined = not set */
  conventionalLabels?: CCLabelConfig[] | null;
  /** null = explicitly cleared (use defaults), undefined = not set */
  quickLabels?: QuickLabelConfig[] | null;
  /** The one-time dialogs seen (#1052; machine state, in state.json): saveFirstRunSeen, packages/ui/utils/firstRunSeen.ts. */
  firstRunSeen?: FirstRunSeen;
  /**
   * The permission mode last chosen on this computer for after a plan is approved (#1052; Settings → Permission Mode
   * or its first-run setup, through the plan server's POST /api/config). A browser that never chose one uses it; a
   * browser's own choice (its cookie) still wins there. packages/ui/utils/permissionMode.ts.
   */
  permissionMode?: PermissionMode;
  /**
   * OpenCode: which agent the session switches to after a plan is approved or
   * review feedback is sent: "disabled", an agent name, or
   * `{ "switchTo": "custom", "customName": "<name>" }` (#1390). Written by
   * the UI through POST /api/config, because some webviews (Glimpse) keep no
   * cookies between runs. Unset: the surface's default (plan approval switches
   * to "build", review feedback stays). See `@plannotator/core/agent-switch`.
   */
  agentSwitch?: AgentSwitchConfigValue;
  /**
   * Enable `gh attestation verify` during CLI installation/upgrade.
   * Read by scripts/install.sh|ps1|cmd on every run (not by any runtime code).
   * When true, the installer runs build-provenance verification after the
   * SHA256 checksum check; requires `gh` CLI installed and authenticated
   * (`gh auth login`). OS-level opt-in only — no UI surface. Default: false.
   */
  verifyAttestation?: boolean;
  /**
   * Per-agent installer integration opt-outs. Read by
   * scripts/install.sh|ps1|cmd on every run (not by any runtime code).
   * When an agent's flag is true, the installer does not write that agent's
   * integration even when the agent is detected, reports the detected state
   * honestly ("detected, skipped"), and never removes an integration a
   * previous install already wired. Overridden by the
   * PLANNOTATOR_SKIP_CODEX_INSTALL / PLANNOTATOR_SKIP_GEMINI_INSTALL /
   * PLANNOTATOR_SKIP_KIRO_INSTALL / PLANNOTATOR_SKIP_VIBE_INSTALL /
   * PLANNOTATOR_SKIP_OPENCODE_INSTALL / PLANNOTATOR_SKIP_QWEN_INSTALL env
   * vars, which are in turn overridden by the --skip-codex / --skip-gemini /
   * --skip-kiro / --skip-vibe / --skip-opencode / --skip-qwen flags.
   * OpenCode has no detection leg, so its entry is a plain do-not-write
   * switch. `skills` skips the skills/slash-command
   * checkout for every scope (PLANNOTATOR_SKIP_SKILLS_INSTALL / --skip-skills).
   * `claudePlugin` stops the installers from updating an already-installed
   * Claude Code plugin (`claude plugin marketplace update plannotator` +
   * `claude plugin update plannotator@plannotator`);
   * PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE / --skip-claude-plugin
   * (-SkipClaudePlugin). Default: all off.
   */
  skipInstall?: {
    codex?: boolean;
    gemini?: boolean;
    kiro?: boolean;
    vibe?: boolean;
    opencode?: boolean;
    qwen?: boolean;
    skills?: boolean;
    claudePlugin?: boolean;
  };
  /**
   * Enable Jina Reader for URL-to-markdown conversion during annotation.
   * When true (default), `plannotator annotate <url>` routes through
   * r.jina.ai for better JS-rendered page support and reader-mode extraction.
   * Set to false to always use plain fetch + Turndown.
   */
  jina?: boolean;
  /**
   * Save per-file version history when annotating local files. Powers the
   * annotate version diff ("what changed since I last looked"). NOTE: this
   * writes a copy of each annotated file's content under
   * ~/.plannotator/history/ (or PLANNOTATOR_DATA_DIR). Set to false to keep
   * annotate sessions fully stateless. Default: true.
   */
  annotateHistory?: boolean;
  /**
   * The view an annotate session opens in: "wide", "focus" or "edit" (the
   * document toolbar's Wide | Focus | Edit). Unset or invalid keeps today's
   * default (panels as they are, not editing); a view the document cannot
   * use falls back to that default too. Config only: a click in the toolbar
   * changes the view for that session and is never written back here.
   */
  annotateView?: AnnotateView;
  /**
   * Durably archive every submitted review under ~/.plannotator/feedback/
   * (or PLANNOTATOR_DATA_DIR): one append-only JSONL record per submission
   * plus a markdown sidecar for the ones that carry content. NOTE: this
   * writes the user's own feedback text and the document/code excerpts it
   * quotes to disk, and nothing prunes the directory. Set to false to never
   * write. Default: true. Annotate-surface records additionally honor
   * `annotateHistory`, so the stateless-annotate promise is unchanged.
   */
  feedbackHistory?: boolean;
  /**
   * Extra file extensions annotate treats as markdown (#1307), e.g.
   * [".livemd"] for Livebook notebooks. Listed extensions are accepted
   * everywhere .md is accepted on the annotate path and render as markdown.
   * Entries must start with a dot and carry no path separators or globs;
   * invalid entries are dropped and `.env` can never be registered (annotate
   * copies file contents into the data dir). Resolved by
   * `resolveMarkdownExtensions` in ./markdown-extensions. Default: none.
   */
  markdownExtensions?: string[];
  /**
   * Persist successful Guided Reviews (guide content + per-section reviewed
   * state) under ~/.plannotator/guides/ (or PLANNOTATOR_DATA_DIR) so they
   * survive closing Plannotator. Set to false to disable writes; already-saved
   * guides remain readable and listed. Default: true.
   */
  guideHistory?: boolean;
  /**
   * Remember which files a code review marked viewed, across review sessions,
   * under ~/.plannotator/review-progress/ (or PLANNOTATOR_DATA_DIR). Records
   * carry repo file paths in plain text and nothing prunes them. Set to false
   * to never read or write them; viewed marks then ride the annotation draft,
   * as they do for review modes without a durable identity. Default: true.
   */
  reviewProgress?: boolean;
  /**
   * Opt-in background auto-update for the compiled `plannotator` binary.
   * When true, a session started by the CLI checks GitHub for a newer stable
   * release at most once per 24h and, when no other review session is open,
   * runs the normal install script for that exact tag in a detached process
   * (output in update.log in the data dir). PLANNOTATOR_AUTO_UPDATE wins over
   * this key. Default: false.
   */
  autoUpdate?: boolean;
  /**
   * Anonymous daily usage totals (packages/shared/usage-report.ts): false turns
   * them off (Settings → About → Privacy). Default: on. DO_NOT_TRACK,
   * NO_ANON_PING and CI turn them off whatever this says; nothing turns them on.
   */
  usageMetrics?: boolean;
  /**
   * Update notices: whether Plannotator asks GitHub (every few minutes per machine,
   * from the machine, never the browser) whether a newer stable release
   * exists, and tells you in the Inbox, the review windows and the terminal.
   * `false` makes no automatic request at all, which also stops auto-update;
   * `plannotator update` and the Inbox's Check now still ask when you run them.
   * PLANNOTATOR_UPDATE_CHECK wins over this key. Default: true.
   */
  updateCheck?: boolean;
  /**
   * The Claude Code mod (apps/hook/hooks/mod/): non-blocking plan review,
   * annotate, code review and annotate-last, plus "Ask this session", where
   * Claude Code runs hooks modules. On by default; `false` turns it off.
   * PLANNOTATOR_CLAUDE_MOD wins over this key. Default: true.
   */
  claudeCodeMod?: boolean;
  /**
   * The `plannotator` agent tool (packages/shared/plannotator-tool.ts) on the
   * hosts that register it: the Claude Code mod, Pi (and the Pi extension in
   * Oh My Pi), OpenCode 2 and DeepSeek Harness. `true` puts it in the agent's
   * tool list, `false` keeps it out (the slash commands are unchanged either
   * way). Read once when a session starts, so a change applies to the next
   * session. PLANNOTATOR_AGENT_TOOL wins over this key. Unset: the host's
   * default, AGENT_TOOL_DEFAULTS (on for the Claude Code mod and Oh My Pi, off
   * on Pi, OpenCode 2 and DeepSeek Harness).
   */
  agentTool?: boolean;
  /**
   * Plan review of Claude Code's ExitPlanMode (Claude Code only: Pi and
   * OpenCode have no such hook). `false` leaves plan approval to Claude
   * Code's own dialog. The rest of Plannotator is unchanged.
   * PLANNOTATOR_PLAN_REVIEW wins over this key. Default: true.
   */
  planReview?: boolean;
  /**
   * Pi: when the Plannotator extension on disk is newer than the one this
   * Pi loaded, Pi reloads itself once the session is quiet (no run, no open
   * review, question or dialog, nothing typed for a while, an empty editor).
   * `false` turns it off: Pi then shows the one-line note with `/reload`.
   * Claude Code (the mod): an idle session runs `/reload-plugins plannotator`
   * when the Inbox says a newer plugin is installed. `false` turns it off: the
   * Inbox tool stays, and the Inbox shows its manual `/reload-plugins` notice.
   * PLANNOTATOR_AUTO_RELOAD wins over this key. Unset: AUTO_RELOAD_DEFAULT.
   */
  autoReload?: boolean;
  /**
   * Claude Code (the mod): an Inbox message or reply whose words start with
   * `/name args`, `name` a skill or a plugin or user command of the session,
   * runs that command as if typed in the terminal. Off, the words go in as
   * words. Settings → About's switch writes it. PLANNOTATOR_INBOX_COMMANDS
   * wins over this key. Unset: INBOX_COMMANDS_DEFAULT.
   */
  inboxCommands?: boolean;
  /**
   * The Plannotator Inbox's `plannotator_inbox` tool on the hosts that will
   * register it (the Claude Code mod, Pi, OpenCode 2), set from the Inbox's
   * own Settings: `true` / `false` for every host, or one boolean per host
   * (`{ "claude-code": true, "pi": false }`). Read once when a session starts,
   * so a change applies to the next session. PLANNOTATOR_INBOX_TOOL wins over
   * this key. Unset (or a host left out): INBOX_TOOL_DEFAULTS.
   */
  inboxTool?: boolean | Partial<Record<InboxToolHost, boolean>>;
  /**
   * The stdio command the Inbox writes as each agent's `plannotator-inbox`
   * entry, in place of `<this CLI> inbox mcp`: a wrapper that starts
   * `plannotator inbox mcp` itself (a sandbox, a devcontainer, Nix, or an app
   * that hosts the agents). Argv of 1 to 4 strings, the first an absolute
   * path (parseInboxMcpCommand). PLANNOTATOR_INBOX_MCP_COMMAND wins over this
   * key. Unset or invalid: `<this CLI> inbox mcp`.
   */
  inboxMcpCommand?: string[];
  /**
   * The Plannotator Inbox's one-line reminder at session start
   * (INBOX_REMINDER_TEXT), on the hosts that register `plannotator_inbox`
   * (the Claude Code mod, Pi, OpenCode), set in this file or by the Inbox's Settings → Agents: `true` / `false`
   * for every host, or one boolean per host. It only ever applies where that
   * session has the Inbox tool and the Inbox has run on this computer
   * (`inbox/inbox.json` exists at session start), so the tool switch
   * (PLANNOTATOR_INBOX_TOOL, `inboxTool`) turns it off too; there is no env
   * var of its own. Read once when a session starts. Unset (or a host left
   * out): on wherever the tool is on.
   */
  inboxReminder?: boolean | Partial<Record<InboxToolHost, boolean>>;
  /**
   * The Plannotator Inbox's debug log (`inbox/debug.log` in the data dir), as
   * `PLANNOTATOR_INBOX_DEBUG=1`. Config-only, read when the Inbox starts.
   */
  inboxDebug?: boolean;
  /**
   * The Plannotator Inbox's browser notifications, set from the Inbox page
   * (its one-time ask and its Settings), kept here rather than in the page's
   * localStorage so they survive the Inbox moving to another port (another
   * origin). `enabled` / `dismissed` are settings (config.json); `allowedOrigin`
   * is machine state (state.json). `enabled`: notify at all (unset: on). `dismissed`: the person answered the ask with "Not now". `allowedOrigin`:
   * the page origin where the person last turned them on, so a page on a new
   * port asks again with "The Inbox moved to a new address".
   */
  inboxNotifications?: {
    enabled?: boolean;
    dismissed?: boolean;
    allowedOrigin?: string | null;
  };
  /**
   * The Plannotator Inbox's sound ("Ding-dong"), set from the Inbox
   * page (its Settings row and its one-time dialog), kept here for the same
   * reason as `inboxNotifications`: the Inbox's port, and so its origin, can
   * change. `enabled`: ring at all (unset: on). `volume`: 10 to 100 (unset:
   * 60), the same on every device. `dialogDueFor`: the version whose first
   * start found someone who used an earlier Inbox, so the one-time "The Inbox
   * can ring now" dialog waits for a page to claim it. `dialogShownFor`: the
   * version it was shown for (or a fresh install was marked with, so it never
   * shows); once set it never shows again. Both are written by the server
   * only; the claim is a compare-and-set, so only one tab ever shows it.
   */
  /**
   * The Plannotator Inbox window's text size: the body size in px (12, 13,
   * 14 or 15) its whole type ramp scales from. Unset: 14. Written by the
   * Inbox's Settings → General → Appearance through POST /api/inbox/settings
   * `{ text_size }`.
   */
  inboxTextSize?: number;
  /**
   * The Plannotator Inbox window's font: '' (unset) the theme's, `serif`,
   * `sans-serif`, `monospace`, or an installed family's name. Written by the
   * Inbox's Settings → General → Appearance through POST /api/inbox/settings
   * `{ font }`.
   */
  inboxFont?: string;
  /**
   * The Inbox reaction tray's saved emoji (approval "inbox-reaction-tray"):
   * up to 5, each with the person's name for it (optional), in the order
   * saved, each with its skill (optional: a skill name, approval
   * "inbox-reactions-every-message"). Unset: none saved. Written by the tray's + through POST
   * /api/inbox/settings `{ reactions }`; an entry that is not an emoji is
   * dropped on read, and so is a skill that is not a skill name.
   */
  inboxReactions?: { emoji: string; label?: string; skill?: string }[];
  /** How many times `inboxReactions` was saved: windows take a list only when it is newer than the last they took. */
  inboxReactionsRev?: number;
  /**
   * This Inbox has synced `inboxReactions` with a linked machine before: until then a linked machine's set is merged
   * with this one instead of the newer replacing the older (server/inbox-reactions-shared.ts).
   */
  inboxReactionsSynced?: boolean;
  /**
   * The person's rules for agents (`prompts.inbox` rules) as this Inbox and each linked machine last agreed on them,
   * by link: the base of the three-way merge when their lists meet (server/inbox-rules-shared.ts).
   */
  inboxRulesBases?: Record<string, { shared: string | null; runtimes: Record<string, string | null>; stamp?: number; own?: number; kinds?: true }>;
  /** Moves forward with each change of the rules here; a linked machine merges no list older than one it merged. */
  inboxRulesStamp?: number;
  /** The rules as they were before the last merge with a linked machine that took any out, so none is lost for good. */
  inboxRulesPrevious?: { rules: { shared: string | null; runtimes: Record<string, string | null> }; at: string };
  /** Who saved each rule an agent saved through `add_rule`, by the rule's text; synced with the rules (server/inbox-rules-shared.ts). */
  inboxRulesSavedBy?: { text: string; session: string; host: string | null; at: string }[];
  /** A mark for each time a rule was typed or saved, `gone` once taken out, so no linked machine's old copy brings it back (server/inbox-rules-shared.ts). */
  inboxRulesMarks?: { slot: "shared" | "claude-code" | "pi" | "opencode"; text: string; id: string; gone?: true }[];
  /**
   * How the Inbox list's rows look: the names of the row options that are on
   * (core `INBOX_ROWS_OPTIONS`), every other one off. Unset: none written yet
   * (a window adopts its browser's old cookies once). Written by the Inbox's ⋮
   * menu and Settings → Rows through POST /api/inbox/settings `{ rows }`. A
   * name this build does not know is dropped on read.
   */
  inboxRows?: string[];
  /** How many times `inboxRows` was saved: windows take a look only when it is newer than the last they took. */
  inboxRowsRev?: number;
  /**
   * The list's "Show archived" switch (⋮ menu, POST /api/inbox/settings `{ show_archived }`), kept the same on every
   * linked machine: `rev` counts saves across them, `by` is the machine that saved it. Unset: off.
   */
  inboxShowArchived?: { on: boolean; rev: number; by: string | null };
  /**
   * When the person last flipped each Settings → Capabilities switch (`board`, `steps`, …, `grid`; ms since 1970) and
   * on which Inbox (`ibx_…`): the newer flip wins on every linked computer (packages/server/inbox-capability-set.ts).
   * A switch with no entry was never flipped since this was kept. The switches themselves stay in their own keys. A
   * save names only the switches it stamps: the others are kept (saveConfig merges it key by key).
   */
  inboxCapabilityFlips?: Record<string, { at: number; by: string | null }>;
  /**
   * The defaults `inboxRows` was saved under (core `INBOX_ROWS_DEFAULTS_VERSION`, 2: smaller thread names on).
   * Unset: saved before that, so an empty `inboxRows` is read as today's defaults (core `inboxRowsSaved`).
   */
  inboxRowsDefaults?: number;
  /**
   * The look before the last save of `inboxRows` (null: none was saved before it), so the last change can be undone
   * (`plannotator inbox rows undo`, the Rows page's Undo after an agent's change). Written with every save.
   */
  inboxRowsPrev?: string[] | null;
  /** Who made the last save of `inboxRows`, when an agent's command did (`{ host, session }`); null for the person's own. */
  inboxRowsBy?: { host: string; session: string } | null;
  /**
   * The Inbox sidebar's layout (approval "inbox-sidebar-customize"): `{ top, bottom, hidden }`, lists of item names
   * (core `INBOX_SIDEBAR_ITEMS`): the order of the top and bottom stacks, and the items hidden. Unset: today's
   * sidebar. Written by the sidebar's right-click menu and its Customize panel through POST /api/inbox/settings
   * `{ sidebar }`. Read leniently (core `inboxSidebarRead`): a name this build does not know is dropped, and an item
   * the layout does not name takes its default place. `v: 2` marks a layout stored by a build from 2026-12-01 on
   * (core `INBOX_SIDEBAR_STORE_VERSION`); one without it in the old default order reads with Drafts under Inbox.
   */
  inboxSidebar?: { top?: string[]; bottom?: string[]; hidden?: string[]; v?: number };
  /** How many times `inboxSidebar` was saved: windows take a layout only when it is newer than the last they took. */
  inboxSidebarRev?: number;
  /**
   * The Connect agent pill's one switch-off (packages/server/inbox-connect-pill-off.ts): when the server turned the
   * sidebar's `copy-prompt` item off by itself, a day after the first agent connected. Once set it never runs again,
   * so a person who turns the pill back on keeps it. `rev`: the `inboxSidebarRev` that switch-off saved (absent when
   * the item was already hidden); `first`: that save was the first layout ever saved (the Sidebar tip still counts
   * the sidebar as never customized). Written by the server only, to state.json (MACHINE_STATE_KEYS).
   */
  inboxSidebarConnectOff?: { at?: string; rev?: number; first?: boolean };
  /**
   * The Inbox's onboarding tour, per machine (approval "inbox-onboarding-tour"):
   * when it was started, finished or skipped, and whether the first real thread
   * offers notifications once more. Written by the server only, through POST
   * /api/inbox/settings `{ tour }`.
   */
  inboxTour?: { version?: number; seen_at?: string | null; finished_at?: string | null; skipped_at?: string | null; notify_again?: boolean };
  /**
   * Experimental features, each off unless switched on (owner, approval
   * "inbox-decision-mode": experimental features ship off by default behind a
   * flag the person turns on). Read through `resolveExperimental`;
   * PLANNOTATOR_EXPERIMENTAL wins over this key. Written by the Inbox's
   * Settings → Capabilities → Experimental through POST /api/inbox/settings
   * `{ experimental: { grid } }`. `grid`: the Inbox's Grid page
   * (approval "inbox-agent-grid"). `decisionMode`: the old place of Decision
   * mode's switch, now `inboxDecisionMode`; read only as its fallback
   * (`inboxDecisionModeOn`), never written. `coordinator`: this computer's
   * own (docs/agent-guides/inbox-coordinator.md), never shared with a linked one. `threadPane`: the thread's side
   * pane, "Work and decisions" (docs/agent-guides/inbox-window.md), named `thread-pane` in PLANNOTATOR_EXPERIMENTAL.
   */
  experimental?: { decisionMode?: boolean; grid?: boolean; swarm?: boolean; coordinator?: boolean; threadPane?: boolean; super?: boolean; cloudAgents?: boolean; subagents?: boolean };
  /**
   * Decision mode (the owner, 2026-11-24: "default on, switch off in capabilities, no longer experimental"): on
   * unless false. On: a thread's open questions offer "Decide", one question at a time in a focused dialog, answers
   * saved as drafts and sent only with the person's Send. A window feature only: nothing an agent
   * reads. Written by Settings → Capabilities (`POST /api/inbox/settings` `{ decision_mode: { on } }`), read on every
   * request through `inboxDecisionModeOn`.
   */
  inboxDecisionMode?: boolean;
  /**
   * The Board's one-time first-visit dialog (approval "inbox-board", intro
   * amendment): `shownAt` once a page on this computer or the owner's phone
   * claimed it (or the Board reveal showed it)
   * (`POST /api/inbox/board/intro`, a compare-and-set), once per machine.
   */
  inboxBoardIntro?: { shownAt?: string };
  /**
   * The Inbox's one-time "Choose how your list looks" dialog: decided at the first release start of each `version`
   * (packages/server/inbox-list-intro.ts). Version 2 (approval "inbox-rows-dialog", the three looks) is due for
   * everyone, fresh installs included (`dueAt`); version 1's record (the switches, approval
   * "inbox-list-options-intro") moves under `before`. `shownAt` once a page on this computer claimed it
   * (`POST /api/inbox/list-intro`, a compare-and-set): once per machine and version. No `version`: version 1.
   */
  /**
   * The Inbox's start view (packages/inbox/simpleIntro.ts): "list" for an Inbox new when it was stamped, "grouped" for
   * one already in use. Written once by the Inbox; a browser that picked no view draws it.
   */
  inboxListStart?: "list" | "grouped";
  inboxListIntro?: { dueAt?: string; shownAt?: string; version?: number; before?: { dueAt?: string; shownAt?: string } };
  /**
   * Inbox voice dictation (approval "inbox-voice"), off unless turned on. Written by Settings → Voice and the
   * announcement (`POST /api/inbox/settings` `{ voice }`).
   */
  /**
   * `serverUrl`: the `server` engine's OpenAI-compatible address, set in Settings → Voice (`apiUrl`: the same, from an
   * earlier build, with `engine: "api"`). `apiModel`: its model, config only (packages/server/inbox-voice-endpoint.ts).
   */
  inboxVoice?: { on?: boolean; phonesOnly?: boolean; engine?: "codex" | "api" | "server"; serverUrl?: string; apiUrl?: string; apiModel?: string };
  /** The voice announcement: the list intro's rule (`dueAt`, or `shownAt` on a fresh install), claimed with `POST /api/inbox/voice/intro`. `skippedAt`: the check found no ChatGPT login, so it never asks again. */
  inboxVoiceIntro?: { dueAt?: string; shownAt?: string; skippedAt?: string };
  /**
   * The one-time Snooze announcement (approval "inbox-snooze-announce"; rules in packages/server/inbox-snooze-intro.ts). Written
   * only by a release build. `firstUseAt`: the oldest record of the event log, rebuilt once at the first release start
   * that knows this key (and filled in later when the log was empty then). `snoozedAt`: the person snoozed something
   * (the window, the phone, a linked machine's forward), so it never shows. `shownAt`: a page claimed it (`POST
   * /api/inbox/snooze-intro`, a compare-and-set), once per machine.
   */
  inboxSnoozeIntro?: { firstUseAt?: string; snoozedAt?: string; shownAt?: string };
  /**
   * The one-time Priority dialog (reveals.ts `priority`; packages/server/inbox-priority-intro.ts). `usedAt`: the person
   * added a thread to Priority on this machine, so the dialog never shows; inbox/priority.json cannot say so, it deletes
   * itself with its last entry. Its claim is the line's (`inboxReveals.priority`).
   */
  inboxPriorityIntro?: { usedAt?: string };
  /**
   * The person used tags (packages/server/inbox-tags-used.ts): `usedAt`, written once, by their first tag write or the
   * first list read that finds their tags. From then on the window offers Add tag everywhere, as the list's `tags_used`.
   */
  inboxTagsUsed?: { usedAt?: string };
  /**
   * The Board (approval "inbox-board", 2026-10-26 amendment): something the
   * person turns on. On: the sidebar's Board row and page, and the Inbox
   * serves the agents' `card` tool. Off: neither, every card kept. Written by
   * the Inbox's Settings → Capabilities (`POST /api/inbox/settings`
   * `{ board: { on } }`), read on every request. Three readings (approval
   * "inbox-feature-reveal"): unset = not decided yet (off, and the only state
   * the reveal offers it in), `true` = on, `false` = the person switched it
   * off. Nothing writes it automatically: the reveal's claim turns nothing
   * on, and only its dialog's "Turn it on" writes `true` (opt-in, the owner
   * 2026-11-04).
   */
  inboxBoard?: boolean;
  /** Routines (packages/server/inbox-scheduled.ts): off unless the person turned them on. Not offered on Windows. */
  inboxScheduledThreads?: boolean;
  /**
   * Thread steps (approval "inbox-thread-steps", 2026-11-03): something the
   * person turns on, off by default. On: the thread's steps button, the
   * steps in the Board's opened card, and the agents' `steps` tool, wake
   * line, compaction line and Tidy rule. Off: none of it, every list kept.
   * Written by the Inbox's Settings → Capabilities (`POST
   * /api/inbox/settings` `{ steps: { on } }`), read on every request.
   */
  inboxSteps?: boolean;
  /**
   * Bro mode's old switch (approval "bro-mode", 2026-11-05), read only to migrate to `inboxWritingStyle` (the owner,
   * 2026-12-08): `false` (the person turned it off) keeps the writing style off while `inboxWritingStyle` is unset.
   * Nothing writes it any more.
   */
  inboxBro?: boolean;
  /**
   * How agents write to you (Settings → Prompts; packages/shared/inbox/writing-style.ts): the person's text, carried in
   * send_message's `body` field right after "The message, markdown.". An empty string is off. Unset: the default
   * sentence (on for everyone), unless `inboxBro` is false. Written by `POST /api/inbox/settings`
   * `{ prompts: { writing_style } }`, read on every request.
   */
  inboxWritingStyle?: string;
  /**
   * Agent status (owner, 2026-11-18; off by default): the status mark on every agent's icon in the Inbox (working,
   * waiting on you in the Inbox or in the agent; no idle mark). Off or unset: only agents in a Rex pane
   * carry one, as before. Written by Settings → General → Appearance and the list's ⋮ menu
   * (`POST /api/inbox/settings` `{ agent_status: { on } }`), read on every list.
   */
  inboxAgentStatus?: boolean;
  /**
   * Floating reply drafts (approval "inbox-reply-floaters"; the owner, 2026-11-08: off by default). On: a reply draft
   * set aside or left behind floats in the Inbox's bottom right corner. Off or unset: it stays in Drafts. Written by
   * Settings → Capabilities → Experimental (`POST /api/inbox/settings` `{ float_drafts: { on } }`), read on every request.
   */
  inboxFloatDrafts?: boolean;
  /**
   * Where the Inbox's Post decisions puts a thread's decisions on a pull request (design brief "export-decisions" step
   * 2; the owner, 2026-11-10: the description by default): `description` (a marked section of the PR's description),
   * `comment` (one comment), `both` (a short section in the description that links to the full comment). Unset: the
   * description. Written by the Post group's "Where" in Export decisions (`POST /api/inbox/settings/decisions-post`).
   */
  inboxDecisionsPostTo?: "description" | "comment" | "both";
  /**
   * The warning before a Mark read that sets questions aside (the owner's ask, 2026-11-10). On unless false: false
   * once the person ticked "Don't show this again" in it. Written by the warning and by Settings → General → When an
   * agent sends you something (`POST /api/inbox/settings` `{ mark_read_warning: { on } }`), read on every request.
   */
  inboxMarkReadWarning?: boolean;
  /**
   * Settings → General → When an agent sends you something → "Put new messages straight into the list" (the owner,
   * 2026-12-09). Off unless true: off, new agent activity waits behind the list's "N new · Show" line as it always has;
   * on, it comes straight into the list as Show brings it in. Written by that switch and by the line's one-time tip
   * (`POST /api/inbox/settings` `{ straight_in: { on } }`), read on every request.
   */
  inboxStraightIn?: boolean;
  /**
   * The thread's message rail (packages/inbox/parts/ThreadTickRail.tsx): off unless true. True once the person showed
   * it from the thread's ⋯ menu (or Undo on a hide); false once they hid it (its right-click menu, the ⋯ menu). Written
   * by those (`POST /api/inbox/settings` `{ thread_ticks: { on } }`), read on every request.
   */
  inboxThreadTicks?: boolean;
  /**
   * The "Star the repo" ask (approval "star-ask", 2026-11-06), once across
   * every surface (packages/shared/star-ask.ts reads and writes it, nothing
   * else does). `shownAt`: a surface showed it, so none shows it again.
   * `answer`: `starred` (gh starred it on the click), `opened` (the GitHub
   * page opened), `not-now`, or `already` (starred before it showed: nothing
   * showed). `surface`: where. `canStar`: the button starred with gh.
   * `checkedAt`: the already-starred check ran (a done-screen page at load)
   * and the ask is still open; later loads reuse it without gh.
   */
  starAsk?: {
    checkedAt?: string;
    shownAt?: string;
    answer?: "starred" | "opened" | "not-now" | "already";
    answeredAt?: string;
    surface?: "inbox" | "plan" | "review" | "annotate";
    canStar?: boolean;
  };
  /**
   * The launch switch's one-time dialog (packages/shared/launch-switch.ts reads and writes it, nothing else does),
   * per campaign: `shownAt` once a surface showed it, so none shows it again on this computer; `answer`: `opened`
   * (the launch link opened) or `dismissed`.
   */
  launch?: Record<string, { shownAt?: string; answer?: "opened" | "dismissed"; answeredAt?: string }>;
  /**
   * Code review in the Inbox (approval "inbox-code-review-direction",
   * 2026-11-03): something the person turns on, off by default. On: the
   * review skills in the reply box's "/" list, the review card and its
   * full-window review with Approve / Send feedback, and submit_guide's
   * `review` field. Off: none of it; guided reviews and `plannotator review`
   * stay as they are. Three readings, like the Board's: unset = not decided
   * yet (off), `true` = on, `false` = the person switched it off. Written by
   * the Inbox's Settings → Capabilities (`POST /api/inbox/settings`
   * `{ code_review: { on } }`), read on every request.
   */
  inboxCodeReview?: boolean;
  /**
   * The Inbox for code review only (docs/agent-guides/inbox-review-only.md): `true` while the person uses it only for
   * code review, `false` once they turned the full Inbox on, unset for everyone who never chose (the full Inbox). This
   * computer's own: never shared with a linked computer. While true, Code review is on whatever `inboxCodeReview`
   * says. Written by `plannotator inbox --review` on a computer where the Inbox was never on, and by Settings →
   * Capabilities → Full Inbox and the welcome dialog's switch (`POST /api/inbox/settings` `{ full_inbox: { on } }`).
   * Every host reads it through `inboxAgentWords` (packages/shared/inbox/connection.ts), once per session start.
   */
  inboxReviewOnly?: boolean;
  /**
   * Machine state: the Inbox notes code review only takes out of agents' instructions files and puts back
   * (packages/server/inbox-review-only-notes.ts). Saved before any file or record changes, so a pass that stops halfway
   * is finished by the next one. `for`: the mode the files are being made to match; `back`: the agents whose note goes
   * back with the full Inbox (the person's last choice: a note they turn on or off meanwhile leaves the list); `out`:
   * those whose note is still to come out; `edited`: each section a person edited, by the file it came out of
   * (resolved through links), put back there as they left it.
   */
  inboxReviewOnlyNotes?: { for: "review_only" | "full"; back: string[]; out: string[]; edited?: Record<string, string> };
  /**
   * Machine state: an edited section from `inboxReviewOnlyNotes.edited` that could not be put back (no agent reads its
   * file any more, or the file holds another section now), kept here rather than lost. The 16 newest (`file`, `text`,
   * `at`); nothing reads them back by itself.
   */
  inboxNoteSectionsKept?: { file: string; text: string; at: string }[];
  /** Machine state: the welcome dialog `plannotator inbox --review` asked for on a first run (`dueAt`); its one showing is the line's (`inboxReveals.review_welcome`). */
  inboxReviewWelcome?: { dueAt?: string };
  /**
   * PR risk ranking in the Inbox (approval "code-review-launch-build", item 4),
   * under Code review: the person's "no slop zone rules" and the agent that judges
   * each new pull request against them. Empty or unset `rules`: nothing runs.
   * Written by the dialog (`POST /api/inbox/pulls/risk`), read on every request.
   * The rules are the person's own words: never logged, never sent in telemetry.
   * `branches` (Branch reviews): rank the branches agents report too; off unless `true`.
   */
  inboxPullRisk?: { rules?: string; provider?: string | null; model?: string | null; branches?: boolean };
  /**
   * Chapter diagrams, under Code review (Settings → Capabilities → Chapter diagrams): on unless `false`. On, the
   * guide brief and the review skills offer agents one diagram per chapter (`sections[].diagram`). Off, no agent
   * text names one, and a guide that still has one draws it folded under its Diagram header. Written by
   * `POST /api/inbox/settings` `{ chapter_diagrams: { on } }`, read on every request (`inboxChapterDiagramsOn`).
   */
  inboxChapterDiagrams?: boolean;
  /**
   * The canvas in every thread (docs/agent-guides/inbox-canvas.md): on unless `false`; Settings has no row for it.
   * On: Canvas in the reply box's + menu, and `plannotator inbox canvas` for agents. Off: none of it, and every stored
   * canvas is kept. Written by `POST /api/inbox/settings` `{ canvas: { on } }` (`plannotator inbox capability canvas`).
   */
  inboxCanvas?: boolean;
  /**
   * System in the Inbox (approval "system-inbox"): a drawing of each project's code, kept current by an agent.
   * Shown only while Code review is on. Off unless turned on; config only until Settings → Capabilities' switch
   * lands. Read on every request.
   */
  inboxSystem?: boolean;
  /**
   * A preview of the Inbox's second thread pane ("Open to the side" in a row's menu): off unless `true`. Config only, no
   * Settings row; the settings read carries `split_view` only while on. Read on every request.
   */
  inboxSplitView?: boolean;
  /**
   * Branch reviews in the Inbox (docs/agent-guides/inbox-files-and-guides.md, "Branch reviews"): agents report a branch
   * ready for review (`send_message`'s `branch`), each report one review thread per project and branch in Reviews, and
   * the by-hand list of branches nobody reported. Off unless `true`, and only while Code review is on. Config only, no
   * Settings row; the Reviews read (`GET /api/inbox/reviews`) carries `branch_reviews` only while on. Read on every
   * request.
   */
  inboxBranchReviews?: boolean;
  /**
   * Who the one-time "themes" dialog is for (approval "inbox-theme-chooser";
   * packages/shared/inbox/theme-chooser.ts). Written only by the Inbox server,
   * at the first release start of the version that ships the dialog: `dueAt`
   * for someone on the default theme (Plannotator Original on both halves),
   * `notNeededAt` for anyone on another theme, then or later (final). Its
   * claim is the line's (`inboxReveals.theme_chooser`).
   */
  inboxThemeChooser?: { dueAt?: string; notNeededAt?: string };
  /**
   * The queue of one-time reveals for returning users (approval
   * "inbox-feature-reveal"; rules in packages/shared/inbox/reveals.ts). Written
   * only by the server. `lastShownAt`: the last one-time announcement claimed
   * on this machine (list options, voice, Snooze, the Board), the one-day
   * spacing's clock. `waitingSince`: when each reveal first became next, for
   * the 3-day patience. `board.shownAt`: the Board reveal was claimed.
   * `steps.shownAt`: the Checklist reveal was claimed. `bro.shownAt`: the Bro
   * mode offer was claimed. `key` beside any of them:
   * the claiming page's own key, so that page's retry after a lost answer is
   * shown it again (any other key is not). The schedule (approval
   * "inbox-one-time-dialogs"): `dayShownAt`, the last dialog of the line on
   * any kind (the agent note included: the 40-minute gap counts from it); `notNowAt`, the last offer
   * closed with Not now (three days before the next); `shownLoad`, the page
   * load that showed the last dialog (a record only since 2026-11-09:
   * nothing reads it). `agentNote.shownFor`: the agents the
   * agent note was shown for (once each, so an unanswered note never takes
   * another day). `waitingSince` also counts the 14 days after which an offer
   * retires (an update-day dialog never does).
   */
  inboxReveals?: {
    lastShownAt?: string;
    dayShownAt?: string;
    notNowAt?: string;
    shownLoad?: string;
    agentNote?: { shownFor?: string[] };
    waitingSince?: { review_welcome?: string; theme_chooser?: string; code_review?: string; sound?: string; list_intro?: string; voice?: string; tab_icon?: string; snooze?: string; bro?: string; grill_me_tip?: string; board?: string; steps?: string; agent_rules?: string; list_view?: string; view_choice?: string; simple_intro?: string; smart_suggest?: string; deep_inbox?: string; personal_agents?: string; priority?: string; routines?: string; grid_notice?: string; thread_pane?: string };
    /**
     * Code review's one-time offer (approval "inbox-code-review-offer"), decided as the tab icon's: `dueAt` for someone
     * who used an earlier Inbox, `freshAt` for a fresh install (never due), both written at the first release start that
     * shows it (packages/server/inbox-code-review-offer.ts); then claimed once, as the Board's.
     */
    code_review?: { dueAt?: string; freshAt?: string; shownAt?: string; key?: string };
    /** The welcome to the code review Inbox (reveals.ts `review_welcome`): claimed once, as the Board's. */
    review_welcome?: { shownAt?: string; key?: string };
    board?: { shownAt?: string; key?: string };
    /** The Checklist's dialog, retired (the checklist is on for everybody, 2026-12-04): kept as written, read by nothing. */
    steps?: { shownAt?: string; key?: string };
    agent_rules?: { shownAt?: string; key?: string };
    /** The personal agents dialog (core/inbox-personal-agents.ts): claimed once, as the Board's; nothing to turn on. */
    personal_agents?: { shownAt?: string; key?: string };
    /**
     * The Priority dialog (reveals.ts `priority`): claimed once, as the Board's; nothing to turn on. `dueAt`: the first
     * release start that knew it; it is never due on that local day (packages/server/inbox-priority-intro.ts).
     */
    priority?: { shownAt?: string; key?: string; dueAt?: string };
    /** The Bro mode offer (approval "bro-mode"): claimed once, as the Board's. */
    bro?: { shownAt?: string; key?: string };
    /** The Routines intro (reveals.ts `routines`): claimed once, as the Board's; its "Turn on" writes `inboxScheduledThreads`. */
    routines?: { shownAt?: string; key?: string };
    /** Grid's removal notice (reveals.ts `grid_notice`, held back by `GRID_REMOVAL_NOTICE_ON`): claimed once; nothing to turn on. */
    grid_notice?: { shownAt?: string; key?: string };
    /** The Work and decisions offer (reveals.ts `thread_pane`): claimed once; its "Turn it on" writes `experimental.threadPane`. */
    thread_pane?: { shownAt?: string; key?: string };
    /** The grill-me tip (shared/inbox/grill-me-tip.ts): claimed once, as the Board's; nothing to turn on. */
    grill_me_tip?: { shownAt?: string; key?: string };
    /** The "Star the repo" ask's claim in the line (config.json `starAsk` is its record across surfaces). */
    star?: { shownAt?: string; key?: string };
    /** List view's two-choice dialog, retired (its entry left the line): kept as written, read by nothing. */
    list_view?: { shownAt?: string; key?: string };
    /** "Which view do you prefer?" (reveals.ts `view_choice`): claimed once, as the Board's; a pick sets the browser's view. */
    view_choice?: { shownAt?: string; key?: string };
    /** Simple list's dialogs (reveals.ts `simple_intro`, `smart_suggest`, `deep_inbox`): each claimed once per Inbox. */
    simple_intro?: { shownAt?: string; key?: string };
    smart_suggest?: { shownAt?: string; key?: string };
    deep_inbox?: { shownAt?: string; key?: string };
    /**
     * The tab icon dialog (an update-day dialog): `dueAt` for someone who used an earlier Inbox, `freshAt` for a fresh
     * install (never due), both written at the first release start of the version that ships it; then claimed once.
     */
    tab_icon?: { dueAt?: string; freshAt?: string; shownAt?: string; key?: string };
    /** The "themes" dialog's claim in the line (who it is for: config.json `inboxThemeChooser`). */
    theme_chooser?: { shownAt?: string; key?: string };
    /** The Launch tip (approval "launch-tip"; packages/shared/inbox/launch-tip.ts): stamped once when shown, outside the line. */
    launch_tip?: { shownAt?: string; key?: string; launchedAt?: string };
    /** The Sidebar tip (packages/shared/inbox/sidebar-tip.ts): held while unseen, stamped once seen, outside the line. */
    sidebar_tip?: { shownAt?: string; key?: string; heldKey?: string; heldAt?: string; holds?: number };
    /** The Swarm tip (packages/shared/inbox/swarm-tip.ts): stamped once when shown, outside the line. */
    swarm_tip?: { shownAt?: string; key?: string };
    /** The "straight into the list" tip (packages/shared/inbox/held-tip.ts): stamped once when shown, outside the line. */
    held_tip?: { shownAt?: string; key?: string };
    /** The Search tip (packages/shared/inbox/search-tip.ts): stamped once when shown, outside the line. */
    search_tip?: { shownAt?: string; key?: string };
    /**
     * The message rail pointer at the thread's ⋯ (packages/shared/inbox/ticks-tip.ts): stamped once when shown, outside
     * the line. (An earlier tip beside the rail kept `ticks_tip`, read by nothing now.)
     */
    rail_tip?: { shownAt?: string; key?: string; heldKey?: string; heldAt?: string; holds?: number };
    /** The Refresh tip at the Inbox control (packages/shared/inbox/refresh-tip.ts): seen once, or not needed (`refreshedAt`). */
    refresh_tip?: { shownAt?: string; key?: string; heldKey?: string; heldAt?: string; holds?: number; refreshedAt?: string };
    /** The "Update Claude Code" dialog (packages/shared/inbox/old-claude-code.ts): stamped once when shown, outside the line. */
    old_claude_code?: { shownAt?: string; key?: string; version?: string };
  };
  /** `enabled` / `volume` are settings (config.json); `dialogDueFor` / `dialogShownFor` are machine state (state.json). */
  inboxSound?: {
    enabled?: boolean;
    volume?: number;
    /** What rings it: "messages" (any new agent message; the default when absent) or "asks" (only an agent asking). */
    when?: "messages" | "asks";
    dialogDueFor?: string;
    dialogShownFor?: string;
  };
  /**
   * The Plannotator Inbox's note in each agent's own instructions file
   * (packages/server/inbox-agent-notes.ts). `offered`: the window's question
   * was answered at least once, or `plannotator inbox --notes` added a note;
   * `asked` names each agent it covered (each agent is asked once). Which
   * notes exist is kept in `inbox/agent-notes.json`, beside the files they are in.
   */
  inboxAgentNotes?: {
    offered?: boolean;
    /**
     * The agents the window's question was asked about, each once (Add, Not
     * now, Don't add a note, or `plannotator inbox --notes`). Absent before
     * 0.28.19: `offered` alone then counts for the agents that could take a
     * note when it is first read (notesAsked in inbox-agent-notes.ts).
     * Since the note is written by itself (approval "inbox-agent-note-auto"),
     * an agent it was written for is listed too, and one the person turned
     * off in Settings → Agents, so neither is ever written again by itself.
     */
    asked?: string[];
    /** Notes written by themselves that the window has not said yet (`{ agent, path }`, path with `~`); cleared when said. */
    auto?: { agent: string; path: string }[];
  };
  /**
   * The Plannotator Inbox's phone surface: pairing, the device door
   * (`/api/inbox/device/*`), the tailnet and Wi-Fi listeners, the relay and
   * Settings' Phones block. Hidden until the iPhone app ships, so `true` is
   * for the app's own development and proofs. PLANNOTATOR_INBOX_PHONES wins
   * over this key. Read once when the Inbox starts. Default: false.
   */
  inboxPhones?: boolean;
  /**
   * Publish the Plannotator Inbox over the tailnet (`tailscale serve`, HTTPS,
   * never funnel) at every start, for the Tailscale login that owns this
   * machine. Written by the Inbox's Settings ("Over your tailnet");
   * PLANNOTATOR_INBOX_TAILSCALE wins over this key, and `plannotator inbox
   * --tailscale` turns it on for one run. Default: false.
   */
  inboxTailscale?: boolean;
  /**
   * Extra Tailscale logins (`Tailscale-User-Login`, e.g. "me@example.com")
   * the tailnet-published Inbox lets in besides the machine's owner: for a
   * shared tailnet where you sign in as another login on another device, or
   * a tagged machine, which has no owner. Config only. Default: none.
   */
  inboxTailscaleAllow?: string[];
  /**
   * The address the person opens the Plannotator Inbox at when it is not this
   * computer's localhost (a reverse proxy, a tunnel, another device), e.g.
   * `https://inbox.example.com/`. The base of every link the Inbox hands to
   * agents (MCP tool results, the replies the bridge delivers), so a link an
   * agent pastes opens from where the person reads it. Without it, those links
   * use the Inbox's tailnet address while "Over your tailnet" serves it, else
   * localhost. The registry, the startup line and the window keep the local
   * address. An http(s) URL with an optional path; no query, fragment or
   * credentials. PLANNOTATOR_INBOX_PUBLIC_URL wins over this key. Read once
   * when the Inbox starts. Default: unset.
   */
  inboxPublicUrl?: string;
  /**
   * The Plannotator Inbox's own port on 127.0.0.1 (#4148), so its address stays the same across restarts and
   * updates. A start that finds it busy runs on another port that once and tries this one again at the next start.
   * PLANNOTATOR_INBOX_PORT wins over this key. Default: unset (the port the Inbox last wanted, else a free one).
   */
  inboxPort?: number;
  inboxCloudflareAccess?: {
    on?: boolean;
    host?: string;
    team?: string;
    aud?: string;
    allow?: string[];
    port?: number;
    account?: string;
    zone?: string;
    tunnel?: string;
    app?: string;
    dnsRecord?: string;
  };
  /**
   * Exact origins of an app on this computer that may show the Plannotator
   * Inbox window in a frame (#3299), e.g. "app://myapp" or
   * "http://localhost:5173": loopback http(s) (no port means the default port only), or an app scheme.
   * Anything else is dropped (packages/server/inbox-framing.ts). Applies to
   * the window's own port only, never the tailnet. Config only, read once
   * when the Inbox starts. Default: none (nothing may frame it).
   */
  inboxFrameAncestors?: string[];
  /**
   * Exact HTTPS origins with DNS hosts that may frame the Inbox, merged with
   * inboxFrameAncestors. No IP literals, wildcards, paths or credentials.
   * Applies only to the window's own port, never the tailnet or device door.
   * Config only, read once at start. Default: none.
   */
  inboxFrameAncestorsRemote?: string[];
  gitlabHosts?: string[];
  /**
   * Launch agents from the Inbox (New message's "New session" rows;
   * packages/server/inbox-launch.ts). `enabled`: Settings → Agents' "Start
   * agents from New message" switch, default on (absent is on); `false`
   * turns it off: no New session rows, and every launch route answers 404.
   * `fullPermissions`: Settings → Agents' "Start new sessions with full
   * permissions" (bypass mode); never set, a launch follows the person's
   * login shell (CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS). `model`: config only, a model name such as
   * `haiku` for each launch's settings file (the manual smoke); anything that
   * is not a plain model name is ignored. `scratchDir`: Settings → Agents'
   * "Scratch folders", where "New scratch folder" makes each new folder (an
   * absolute path; default `<dataDir>/scratch`). Moving it applies to new
   * folders only. `startIn`: Settings → Agents' "Start new agents in": `rex` starts each new agent that can run in
   * Rex in a tab of Rex (superlogical.com/rex) when Rex is on this computer; `t3` starts each new agent that T3 Code
   * can run as a thread of T3 Code when T3 Code is open on this computer; anything else (the default) runs it in
   * the background.
   */
  inboxLaunch?: { enabled?: boolean; fullPermissions?: boolean; model?: string; settingsFile?: string; scratchDir?: string; startIn?: "inbox" | "rex" | "t3" | "orca" | "boat" };
  /**
   * New message's own start commands (issue #4209, config only): `[{ name, start, stop? }]`, each command a list of
   * strings run without a shell. Read and checked by packages/server/inbox-own-start.ts `readInboxStarts`.
   */
  inboxStarts?: unknown;
  /**
   * Inject a Plannotator Flavored Markdown reminder into every EnterPlanMode
   * call so the agent is aware it can enrich plans with code-file links,
   * callouts, tables, diagrams, task lists, and the other PFM extensions.
   * Read by the `improve-context` PreToolUse handler. Default: false.
   */
  pfmReminder?: boolean;
  /**
   * Open Plannotator in a Glimpse native window when available.
   * When true (default), the server spawns `glimpseui` if it is on PATH,
   * no explicit browser is configured, and the session is local.
   * Set to false to always use the system browser even when Glimpse is installed.
   */
  glimpse?: boolean;
  /**
   * Control URL sharing (Share tab, copy link, short URLs, import review).
   * Defaults to enabled. Set to "disabled" to hide all sharing UI — useful
   * for teams working with sensitive plans. Mirrors the PLANNOTATOR_SHARE
   * env var value, which takes precedence over this setting.
   */
  share?: "enabled" | "disabled";
  /**
   * Base URL of the guide host that `plannotator guide share` and the
   * in-app "Create share link" upload Guided Reviews to (default
   * https://guides.show; a self-hosted `apps/guides-show` origin otherwise).
   * Must be http(s); a trailing slash is trimmed. Mirrors the
   * PLANNOTATOR_GUIDE_SHARE_URL env var, which takes precedence. Guide sharing
   * is off entirely while `share` is "disabled".
   */
  guideShareUrl?: string;
  /**
   * Atlassian account email for Bitbucket Cloud PR review (basic auth with
   * `bitbucketToken`). Mirrors PLANNOTATOR_BITBUCKET_EMAIL, which takes
   * precedence. Omit it to send the token as a Bearer token instead.
   */
  bitbucketEmail?: string;
  /**
   * Atlassian API token (with Bitbucket scopes) for Bitbucket Cloud PR review.
   * Mirrors PLANNOTATOR_BITBUCKET_TOKEN, which takes precedence. Stored in
   * plain text in config.json, so prefer the env var. Never sent to the
   * browser: getServerConfig() allowlists its keys.
   */
  bitbucketToken?: string;
  /**
   * A command that prints the Atlassian API token for Bitbucket Cloud, as an
   * argument list run without a shell, e.g. `["security",
   * "find-generic-password", "-s", "bitbucket", "-w"]`. Plannotator runs it
   * only when it is about to call Bitbucket and keeps the token in memory: it
   * never lands in an environment variable, a file or a child process. Pairs
   * with `bitbucketEmail`. PLANNOTATOR_BITBUCKET_TOKEN still takes precedence;
   * this takes precedence over `bitbucketToken`.
   */
  bitbucketTokenCommand?: string[];
  /**
   * API tokens for Forgejo / Gitea instances, keyed by origin: scheme, host and
   * port as they appear in the PR URL (`"https://forgejo.example.com"`,
   * `"http://forgejo.lan:3000"`). A token is sent only to the origin it is keyed
   * to, so a link to any other host, or to the same host over another scheme,
   * never receives it. Scopes: `read:repository` and `read:issue` to read a PR and its
   * attachments, `write:repository` to post a review.
   * Stored in plain text in config.json, so prefer PLANNOTATOR_FORGEJO_TOKEN
   * with PLANNOTATOR_FORGEJO_URL. Never sent to the browser: getServerConfig()
   * allowlists its keys.
   */
  forgejoTokens?: Record<string, string>;
  /**
   * Pass `--sandbox enabled` when launching Cursor's `agent` CLI for review
   * jobs. When true (default), review jobs run with Cursor's sandbox forced
   * on as part of their read-only posture. Set to false on systems where
   * Cursor's sandbox cannot start (e.g. NixOS / AppArmor-restricted Linux):
   * the flag pair is then OMITTED entirely, deferring to the user's own
   * Cursor Agent sandbox configuration. Mirrors the
   * PLANNOTATOR_CURSOR_SANDBOX env var, which takes precedence.
   */
  cursorSandbox?: boolean;
  /**
   * Let Claude Code agent jobs (code review, Guided Review) run
   * under the user's own Claude Code sandbox setting. When true (default),
   * Plannotator passes nothing sandbox-related and the user's settings decide.
   * Set to false on systems where Claude Code's sandbox cannot start (Linux
   * without bubblewrap/socat, AppArmor-restricted user namespaces): jobs run
   * with `--permission-mode dontAsk`, so the unsandboxed fallback is refused
   * and every Bash call dead-ends (#1627). False passes
   * `--settings {"sandbox":{"enabled":false}}` for the job only, so its
   * commands run WITHOUT OS containment, the same as for any user who never
   * enabled Claude's sandbox (the default). The job's command allowlist still
   * limits what the model can run, but it is not a containment boundary.
   * Managed (enterprise) settings still win. Mirrors the PLANNOTATOR_CLAUDE_SANDBOX env var, which takes precedence.
   */
  claudeSandbox?: boolean;
  /**
   * Query the git remote during code review (issue #1553). When true
   * (default), a local git review runs `git ls-remote --symref origin HEAD`
   * to discover the remote default branch and to tell whether the baseline is
   * behind it ("Baseline is behind GitHub"). Set to false when that network
   * call is unwanted — most sharply when SSH authentication is backed by a
   * hardware token, where every probe is a physical touch prompt. With it off
   * the session runs entirely from local refs: the base stays what local
   * discovery resolved and the behind-the-remote banner never shows — and with
   * it the one-click Fetch, which lives in that banner, though the
   * `/api/fetch-base` endpoint itself stays reachable. Mirrors the
   * PLANNOTATOR_GIT_REMOTE_CHECK env var,
   * which takes precedence; `review --no-git-remote-check` beats both.
   */
  gitRemoteCheck?: boolean;
  /**
   * Package changes in code review (the table under a changed package.json or
   * lockfile). `card: false` hides it everywhere, leaving the plain diff
   * (default true). `lookup: true` lets the review server ask npm for
   * downloads, license and release dates, sending the names of the changed
   * public packages to registry.npmjs.org and api.npmjs.org (default false;
   * the card's "Look up on npm" sets it). PLANNOTATOR_PACKAGE_LOOKUP=0 keeps
   * the lookup off whatever this says.
   */
  packageChanges?: { card?: boolean; lookup?: boolean };
  /**
   * Full HTTP(S) reverse-proxy origin for remote sessions; range: first port only.
   * Never changes binding; PLANNOTATOR_PUBLIC_URL overrides the config value.
   * Paths, credentials, queries, and fragments are rejected. Ignored in local
   * sessions, and it wins over urlHost (including plannotator.localhost) on
   * the port it fronts.
   */
  publicUrl?: string;
  /**
   * Host-only override with runtime port; used when publicUrl does not apply.
   * PLANNOTATOR_URL_HOST overrides the config value. Local sessions accept
   * localhost and *.localhost names only (`plannotator.localhost` isolates
   * preference cookies, #2184); remote sessions ignore those names.
   */
  urlHost?: string;
  /**
   * Publish every `plannotator review`, `annotate` and `annotate-last`/`last`
   * session over the tailnet, as if `--tailscale` were passed, so a host or
   * agent need not add the flag each time. PLANNOTATOR_TAILSCALE wins over
   * this key; the flag turns it on for one run. Other subcommands ignore it.
   * The Inbox has its own key (`inboxTailscale`). Default: false.
   */
  tailscale?: boolean;
  /**
   * Mirror the approved plan checklist into an editable todo provider during
   * execution (issue #484). "auto" (default) syncs whenever a provider is
   * detected — currently pi-todos. Detection checks the configured todo
   * directory; PI_TODO_PATH only redirects which directory is checked.
   *
   * The mirror is additive: the progress widget is left alone. pi-todos has no
   * live surface of its own (its list renders on demand in `/todos`), so the
   * widget stays the at-a-glance tracker while the provider contributes
   * editable, session-durable todos. Sync is one-way; provider-side edits are
   * never read back. Failures are non-fatal.
   */
  todoProvider?: "auto" | "off";
  /**
   * The favicon style older releases let people pick ('glass', 'yellow', 'totman'). No longer read or written: there
   * is one favicon for everybody (core/favicon.ts). A value already in config.json stays there, untouched.
   */
  favicon?: unknown;
}

/** Parse the only server-writable call-review analysis flags. */
export function parseReviewAnalysisConfig(value: unknown): PlannotatorConfig["reviewAnalysis"] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const result: NonNullable<PlannotatorConfig["reviewAnalysis"]> = {};
  if (input.semanticDiff !== undefined) {
    if (typeof input.semanticDiff !== "boolean") return undefined;
    result.semanticDiff = input.semanticDiff;
  }
  if (input.callFlow !== undefined) {
    if (typeof input.callFlow !== "boolean") return undefined;
    result.callFlow = input.callFlow;
  }
  return result;
}

/** Parse the server-writable package changes switches: booleans only, or undefined (the route answers 400). */
export function parsePackageChangesConfig(value: unknown): PlannotatorConfig["packageChanges"] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const result: NonNullable<PlannotatorConfig["packageChanges"]> = {};
  for (const key of ["card", "lookup"] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean") return undefined;
    result[key] = input[key] as boolean;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

const DISPLAY_OPTION_TYPES = {
  textSize: "number",
  fontFamily: "string",
  showGrid: "boolean",
  diagramShadow: "number",
  autoOpenSidebar: "boolean",
  stickyActions: "boolean",
  planWidth: "string",
  taterMode: "boolean",
  inputMethod: "string",
  htmlAnnotateOnStartup: "boolean",
} as const satisfies Record<keyof DisplayOptions, "number" | "string" | "boolean">;

/**
 * Parse `displayOptions`: a plain object, or undefined (the route answers 400).
 * Only the known keys with the right primitive type are kept; the UI checks
 * each value against its own choices (shared cannot import packages/ui).
 */
export function parseDisplayOptionsConfig(value: unknown): DisplayOptions | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, type] of Object.entries(DISPLAY_OPTION_TYPES)) {
    if (typeof input[key] === type) result[key] = input[key];
  }
  return result as DisplayOptions;
}

/** Whether HTML pages and live apps start in Interact ("Start in Annotate mode" turned off). */
export function resolveHtmlStartsInInteract(config: PlannotatorConfig): boolean {
  return parseDisplayOptionsConfig(config.displayOptions)?.htmlAnnotateOnStartup === false;
}

/** PLANNOTATOR_PACKAGE_LOOKUP: `0` / `false` / `off` / `disabled` is a hard off; anything else decides nothing. */
export function parsePackageLookupEnv(env: NodeJS.ProcessEnv = process.env): false | undefined {
  const v = env.PLANNOTATOR_PACKAGE_LOOKUP?.trim().toLowerCase();
  return v === "0" || v === "false" || v === "off" || v === "disabled" ? false : undefined;
}

/** Whether the review server may ask npm about package changes: only after the reviewer said yes. */
export function resolvePackageLookup(config: PlannotatorConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  if (parsePackageLookupEnv(env) === false) return false;
  return coerceConfigBoolean(config.packageChanges?.lookup, false);
}

// Resolved per call, not at module scope: tests sandbox the data dir by
// setting PLANNOTATOR_DATA_DIR at runtime, and a module-scope constant would
// freeze whatever the env held at first import (bun runs every test file in
// one process).
function getConfigDir(): string {
  return getPlannotatorDataDir();
}
function getConfigPath(): string {
  return join(getConfigDir(), "config.json");
}
function getStatePath(): string {
  return join(getConfigDir(), "state.json");
}

/**
 * Machine state (#2852): records the server writes by itself (one-time dialogs, their claims and version
 * stamps), kept in `state.json` beside config.json so config.json changes only when the person changes a
 * setting and can live in a dotfiles repo. loadConfig returns both files as one; saveConfig writes these keys
 * to state.json only. A copy still in config.json (an older version, another machine sharing the file, a test
 * seed) is never removed or rewritten: other machines and older versions keep reading it, and loadConfig merges
 * it with state.json's (mergeMachineRecord).
 */
const MACHINE_STATE_KEYS = [
  "inboxAgentNotes", "inboxTour", "inboxBoardIntro", "inboxListIntro", "inboxVoiceIntro", "inboxSnoozeIntro",
  "inboxReveals", "starAsk", "inboxThemeChooser", "inboxPriorityIntro", "inboxTagsUsed", "launch", "inboxReviewWelcome", "inboxReviewOnlyNotes",
  "inboxNoteSectionsKept", "inboxSidebarConnectOff", "inboxCloudflareAccess", "firstRunSeen",
] as const;
type MachineStateKey = (typeof MACHINE_STATE_KEYS)[number];
/** Machine-state fields inside a key whose other fields are settings (`inboxSound.enabled` / `volume`, `inboxNotifications.enabled` / `dismissed`). */
const MACHINE_STATE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  inboxSound: ["dialogDueFor", "dialogShownFor"],
  inboxNotifications: ["allowedOrigin"],
};

function pickFields(value: Record<string, unknown>, fields: readonly string[], keep: boolean): Record<string, unknown> | undefined {
  return withoutUndefined(Object.fromEntries(Object.entries(value).filter(([field]) => fields.includes(field) === keep)));
}

const STATE_IS_FOLDER = "it is a folder";

/**
 * Write state.json, under saveConfig's lock. One that exists but holds no state this version can read is set aside
 * first (state.json.corrupt-<time>, never deleted) with one warning, so the records in it can still be recovered; a
 * folder there is left alone and the write refused with a warning naming it. Returns whether state.json holds `state`.
 */
function writeState(state: Record<string, unknown>, read: ReturnType<typeof readState>): boolean {
  const statePath = getStatePath();
  try {
    if (read.problem === STATE_IS_FOLDER) {
      process.stderr.write(`[plannotator] Warning: not saving state.json because ${read.problem}; remove ${statePath} to save the Inbox's dialog records again.\n`);
      return false;
    }
    if (read.problem) {
      const aside = `${statePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      forgetConfigRead(statePath);
      renameSync(statePath, aside);
      process.stderr.write(`[plannotator] Warning: state.json could not be used (${read.problem}); kept it as ${aside} and started a new one.\n`);
    }
    const text = JSON.stringify(state, null, 2) + "\n";
    if (text !== read.raw) writeConfigAtomic(statePath, text);
    return true;
  } catch (e) {
    process.stderr.write(`[plannotator] Warning: failed to write state.json: ${e}\n`);
    return false;
  }
}

/**
 * state.json as text and object. Missing or empty: no state. `problem`: it exists but holds no state this version
 * can read (not JSON, not an object, unreadable, a folder); it reads as no state, and a save sets it aside first.
 */
function readState(): { raw: string | null; state: Record<string, unknown>; problem?: string } {
  let raw: string;
  try {
    raw = readForLoad(getStatePath());
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { raw: null, state: {} };
    return { raw: null, state: {}, problem: code === "EISDIR" ? STATE_IS_FOLDER : `it could not be read (${code ?? String(e)})` };
  }
  const text = raw.replace(/^﻿/, "");
  if (text.trim() === "") return { raw, state: {} };
  try {
    const state = plainRecord(JSON.parse(text));
    return state ? { raw, state } : { raw, state: {}, problem: "it is not a JSON object" };
  } catch {
    return { raw, state: {}, problem: "it is not valid JSON" };
  }
}

/** An ISO time (`2026-11-06T…`): a stamp, compared as text. */
const STAMP = /^\d{4}-\d{2}-\d{2}T/;
/** Stamps whose earliest value is the true one: when a reveal first became next, Snooze's first use. */
const EARLIEST_STAMPS = new Set(["waitingSince", "firstUseAt"]);

/**
 * One record that both files hold, field by field, so the more protective copy wins: a list is the union (an agent
 * asked anywhere stays asked), a stamp beats no stamp (a dialog shown anywhere stays shown) and the later stamp beats
 * the earlier (the spacing clocks run from the last dialog; EARLIEST_STAMPS the other way), `true` beats `false`,
 * the larger number wins. Anything else, or two kinds that differ: state.json's.
 */
function mergeStamps(fromConfig: unknown, fromState: unknown, earliest = false): unknown {
  if (fromConfig === undefined || fromConfig === null) return fromState ?? fromConfig;
  if (fromState === undefined || fromState === null) return fromConfig;
  if (Array.isArray(fromConfig) && Array.isArray(fromState)) {
    const seen = new Set(fromState.map((item) => JSON.stringify(item)));
    return [...fromState, ...fromConfig.filter((item) => !seen.has(JSON.stringify(item)))];
  }
  const a = plainRecord(fromConfig);
  const b = plainRecord(fromState);
  if (a && b) {
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) out[key] = mergeStamps(a[key], b[key], earliest || EARLIEST_STAMPS.has(key));
    return out;
  }
  if (typeof fromConfig === "string" && typeof fromState === "string" && STAMP.test(fromConfig) && STAMP.test(fromState)) {
    return (earliest ? fromConfig < fromState : fromConfig > fromState) ? fromConfig : fromState;
  }
  if (typeof fromConfig === "boolean" && typeof fromState === "boolean") return fromConfig || fromState;
  if (typeof fromConfig === "number" && typeof fromState === "number") return Math.max(fromConfig, fromState);
  return fromState;
}

/** A record's version (`inboxListIntro`: none is version 1). */
const recordVersion = (record: Record<string, unknown>, none?: number) => (typeof record.version === "number" ? record.version : none);

/** Which copy a starAsk record is further along in: answered, then shown, then only checked. */
const starAskRank = (record: Record<string, unknown>) => (record.answer ? 2 : record.shownAt ? 1 : 0);
const starAskTime = (record: Record<string, unknown>) => String(record.answeredAt ?? record.shownAt ?? record.checkedAt ?? "");

/**
 * When config.json still holds a record that state.json holds too: an older Plannotator (an older Pi extension, a
 * downgrade) or another machine sharing config.json may have written it after this one wrote state.json, so neither
 * copy simply wins. Per key:
 *
 * | key                                     | both files hold it                                                      |
 * | --------------------------------------- | ----------------------------------------------------------------------- |
 * | inboxAgentNotes                         | `asked` union, `offered` either; `auto` (notes not yet said): state.json |
 * | inboxTour                               | higher `version` whole; same: stamps (mergeStamps), `notify_again` state |
 * | inboxListIntro                          | higher `version` whole (none: 1); same: stamps                          |
 * | starAsk                                 | the copy further along (answered, shown, checked) whole; tie: later     |
 * | inboxReveals                            | stamps: later spacing clocks, earliest `waitingSince`, `shownFor` union |
 * | inboxSnoozeIntro                        | stamps, earliest `firstUseAt`                                           |
 * | inboxBoardIntro, inboxVoiceIntro,       | stamps: shown, skipped, used or not-needed anywhere stays so            |
 * | inboxThemeChooser, inboxPriorityIntro,  |                                                                         |
 * | inboxSidebarConnectOff, inboxTagsUsed   |                                                                         |
 * | launch                                  | stamps per campaign: shown anywhere stays shown                         |
 * | inboxSound dialog fields                | newer `dialogShownFor` and `dialogDueFor`; due only while the due       |
 * |                                         | version is newer than the shown one (soundDialog)                       |
 * | inboxCloudflareAccess                   | state.json wins (one machine's tunnel/app/zone)                         |
 * | firstRunSeen                            | per dialog: the higher counted version, else state.json's               |
 */
function mergeMachineRecord(key: MachineStateKey, fromConfig: unknown, fromState: unknown): unknown {
  const a = plainRecord(fromConfig);
  const b = plainRecord(fromState);
  if (!a || !b) return fromState ?? fromConfig;
  if (key === "starAsk") {
    const order = starAskRank(a) - starAskRank(b) || (starAskTime(a) > starAskTime(b) ? 1 : 0);
    return order > 0 ? a : b;
  }
  if (key === "inboxTour" || key === "inboxListIntro") {
    const none = key === "inboxListIntro" ? 1 : undefined;
    const va = recordVersion(a, none);
    const vb = recordVersion(b, none);
    if (va !== undefined && vb !== undefined && va !== vb) return va > vb ? a : b;
  }
  if (key === "inboxCloudflareAccess") {
    return Object.keys(b).length > 0 ? b : a;
  }
  if (key === "firstRunSeen") return mergeFirstRunSeen(parseFirstRunSeen(a) ?? {}, parseFirstRunSeen(b) ?? {});
  const merged = mergeStamps(a, b) as Record<string, unknown>;
  if (key === "inboxTour") merged.notify_again = b.notify_again;
  if (key === "inboxAgentNotes") merged.auto = b.auto;
  return withoutUndefined(merged) ?? {};
}

/** `1.2.3` against `1.2.4`: negative, zero or positive; null when either is not a version. */
function compareVersions(a: string, b: string): number | null {
  const parse = (v: string) => /^(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number);
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return null;
  return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
}
function newerVersion(fromConfig: unknown, fromState: unknown): string | undefined {
  const a = typeof fromConfig === "string" && fromConfig !== "" ? fromConfig : undefined;
  const b = typeof fromState === "string" && fromState !== "" ? fromState : undefined;
  if (a === undefined || b === undefined) return b ?? a;
  return (compareVersions(a, b) ?? 0) > 0 ? a : b;
}

/**
 * The sound dialog's fields from both files: the newer of each, and due only while the due version is newer than the
 * shown one, so an old `dialogShownFor` left in config.json never hides a dialog that is due. Versions that cannot be
 * compared: state.json's own fields.
 */
function soundDialog(fromConfig: Record<string, unknown>, fromState: Record<string, unknown>): Record<string, unknown> {
  const shown = newerVersion(fromConfig.dialogShownFor, fromState.dialogShownFor);
  const due = newerVersion(fromConfig.dialogDueFor, fromState.dialogDueFor);
  if (due === undefined) return shown === undefined ? {} : { dialogShownFor: shown };
  if (shown === undefined) return { dialogDueFor: due };
  const order = compareVersions(due, shown);
  if (order === null) return pickFields(fromState, MACHINE_STATE_FIELDS.inboxSound, true) ?? {};
  return order > 0 ? { dialogDueFor: due } : { dialogShownFor: shown };
}

/**
 * One key's machine-state fields from both files.
 * `inboxSound`: soundDialog compares version strings.
 * Other keys (e.g. `inboxNotifications.allowedOrigin`): state.json's field wins, falling back to config.json's.
 */
function mergeMachineFields(key: string, fromConfig: Record<string, unknown>, fromState: Record<string, unknown>): Record<string, unknown> {
  if (key === "inboxSound") return soundDialog(fromConfig, fromState);
  return withoutUndefined({ ...fromConfig, ...fromState }) ?? {};
}

/** config.json's settings with state.json's machine state merged in (mergeMachineRecord). */
function withMachineState(config: Record<string, unknown>, state: Record<string, unknown>): PlannotatorConfig {
  const merged: Record<string, unknown> = { ...config };
  for (const key of MACHINE_STATE_KEYS) {
    // An explicit local removal must not revive another machine's legacy tunnel.
    if (key === "inboxCloudflareAccess" && state[key] === null) {
      delete merged[key];
      continue;
    }
    if (state[key] !== undefined) merged[key] = config[key] === undefined ? state[key] : mergeMachineRecord(key, config[key], state[key]);
  }
  for (const [key, fields] of Object.entries(MACHINE_STATE_FIELDS)) {
    const saved = plainRecord(state[key]);
    if (!saved) continue;
    const kept = plainRecord(config[key]) ?? {};
    merged[key] = withoutUndefined({
      ...pickFields(kept, fields, false),
      ...mergeMachineFields(key, pickFields(kept, fields, true) ?? {}, saved),
    });
  }
  return merged as PlannotatorConfig;
}

/** Chapter diagrams (config.json `inboxChapterDiagrams`): on unless the person turned it off. */
export function inboxChapterDiagramsOn(config: Pick<PlannotatorConfig, "inboxChapterDiagrams">): boolean {
  return config.inboxChapterDiagrams !== false;
}

/**
 * Load config from ~/.plannotator/config.json, with the machine state in
 * state.json beside it (MACHINE_STATE_KEYS).
 * Returns {} on missing file or malformed JSON. `quiet`: no warning for a
 * malformed file (a read that must not add a line to what a command printed
 * before it existed: a later read in the same command still warns).
 */
export function loadConfig(options: { quiet?: boolean } = {}): PlannotatorConfig {
  return withMachineState(loadSettings(options), loadState());
}

// --- config.json / state.json read cache --------------------------------------
//
// loadConfig is called many times per request (one settings read asks it ~80
// times), so each file's parse is kept, keyed by its path and its stat: an
// unchanged file costs one stat per call and no read. The key is mtime, ctime,
// size, device and inode (the pattern of inbox-launch.ts's config cache, with
// ctime and device added: a copy that keeps the old mtime still changes
// ctime), so a hand edit,
// an editor's rename over the file, a delete or a write by another process is
// read on the next call. A parse is kept only once the file is older than any
// filesystem's timestamp tick (CONFIG_READ_SETTLE_MS: HFS+ 1 s, FAT 2 s, and
// a margin for the lag at a tick's edge), so
// two writes in one tick with the same size can never hide the second one. A
// write from this process (writeConfigAtomic, writeState's set-aside) drops
// the entry at once. Only a good parse is kept: a missing, unreadable or
// invalid file is read again on every call, as before, with its warning.
// Every call gets its own copy, so a caller that changes what it got changes
// nothing for the next one.

const CONFIG_READ_SETTLE_MS = 3000;
const CONFIG_READ_CACHE_LIMIT = 8;
const configReadCache = new Map<string, { key: string; value: Record<string, unknown> }>();

let statForLoad: (path: string) => { mtimeMs: number; ctimeMs: number; size: number; dev: number; ino: number; isFile(): boolean } = (path) => statSync(path);
let readForLoad: (path: string) => string = (path) => readFileSync(path, "utf-8");
let nowForLoad: () => number = Date.now;

/**
 * Test-only seam: replaces the stat, the read and the clock loadConfig uses, so a test can count the reads and
 * stats, or let a file it just wrote count as settled. Null, or a field left out, restores the real one.
 */
export function __setConfigReadForTest(
  seams: { stat?: typeof statForLoad; read?: (path: string) => string; now?: () => number } | null,
): void {
  statForLoad = seams?.stat ?? ((path) => statSync(path));
  readForLoad = seams?.read ?? ((path) => readFileSync(path, "utf-8"));
  nowForLoad = seams?.now ?? Date.now;
  configReadCache.clear();
}

/** The file's stat as a cache key, and whether it is old enough to keep a parse under. "absent": no stat (not there, or not reachable); null: not a regular file (read as before, never kept). */
function configFileSignature(path: string): { key: string; settled: boolean } | "absent" | null {
  let stat: ReturnType<typeof statForLoad>;
  try {
    stat = statForLoad(path);
  } catch {
    return "absent";
  }
  if (!stat.isFile()) return null;
  return {
    key: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.dev}:${stat.ino}`,
    settled: nowForLoad() - Math.max(stat.mtimeMs, stat.ctimeMs) >= CONFIG_READ_SETTLE_MS,
  };
}

function rememberConfigRead(path: string, signature: { key: string; settled: boolean }, value: Record<string, unknown>): void {
  configReadCache.delete(path);
  if (!signature.settled) return;
  configReadCache.set(path, { key: signature.key, value: copyJson(value) });
  if (configReadCache.size > CONFIG_READ_CACHE_LIMIT) configReadCache.delete(configReadCache.keys().next().value!);
}

/** A write to `path` from this process: the next load reads it again. */
function forgetConfigRead(path: string): void {
  configReadCache.delete(path);
}

/** A parsed JSON value, copied all the way down (own keys kept as own keys, `__proto__` included). */
function copyJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copyJson) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, copyJson(inner)])) as T;
  }
  return value;
}

/**
 * config.json for a caller that must not act on a failed read: null when the
 * file is there but cannot be read or is not a JSON object (loadConfig answers
 * `{}` then, which reads as "nothing set"). Missing or blank: `{}`. The note
 * refresh uses it, so an unreadable file never rewrites notes without rules.
 */
export function loadConfigOrNull(): PlannotatorConfig | null {
  const read = readConfigForSave(getConfigPath());
  return read.ok ? withMachineState(read.config as Record<string, unknown>, readState().state) : null;
}

function loadSettings(options: { quiet?: boolean }): Record<string, unknown> {
  try {
    const configPath = getConfigPath();
    // Not there (or not reachable): {}, as existsSync said before.
    const signature = configFileSignature(configPath);
    if (signature === "absent") {
      forgetConfigRead(configPath);
      return {};
    }
    const kept = signature && configReadCache.get(configPath);
    if (kept && kept.key === signature.key) return copyJson(kept.value);
    if (kept) forgetConfigRead(configPath);
    // A UTF-8 BOM (Notepad's "UTF-8 with BOM") is not part of the JSON.
    const raw = readForLoad(configPath).replace(/^\uFEFF/, "");
    const settings = plainRecord(JSON.parse(raw));
    if (!settings) return {};
    if (signature) rememberConfigRead(configPath, signature, settings);
    return settings;
  } catch (e) {
    if (!options.quiet) process.stderr.write(`[plannotator] Warning: failed to read config.json: ${e}\n`);
    return {};
  }
}

/**
 * state.json's records for loadConfig, through the read cache. saveConfig reads it with readState, never from here.
 * Any failure (no data dir to name, as readState's own) reads as no state, without a warning, as readState did.
 */
function loadState(): Record<string, unknown> {
  try {
    const statePath = getStatePath();
    const signature = configFileSignature(statePath);
    if (signature === "absent") {
      forgetConfigRead(statePath);
      return {};
    }
    const kept = signature && configReadCache.get(statePath);
    if (kept && kept.key === signature.key) return copyJson(kept.value);
    if (kept) forgetConfigRead(statePath);
    const read = readState();
    if (signature && read.raw !== null && !read.problem) rememberConfigRead(statePath, signature, read.state);
    return read.state;
  } catch {
    return {};
  }
}

/**
 * config.json as saveConfig reads it before a merge. A missing file, or one
 * holding only whitespace, is an empty config: there is nothing in it to lose,
 * so a save writes it (writeConfigAtomic never leaves one empty). A file that
 * exists but cannot be read, or whose content is not a JSON object, is
 * refused: merging onto loadConfig's `{}` and writing would replace every
 * setting in it with the one key being saved.
 */
function readConfigForSave(configPath: string): { ok: true; config: PlannotatorConfig } | { ok: false; reason: string } {
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf-8").replace(/^\uFEFF/, "");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { ok: true, config: {} };
    return { ok: false, reason: `it could not be read (${code ?? String(e)})` };
  }
  if (raw.trim() === "") return { ok: true, config: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "it is not valid JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, reason: "it is not a JSON object" };
  return { ok: true, config: parsed as PlannotatorConfig };
}

// --- config.json write serialization ----------------------------------------
//
// saveConfig is a read-merge-write, and one data dir is routinely shared by
// several Plannotator processes (an annotate session and a review session at
// once is ordinary). Two of them settling a POST /api/config in the same
// window both read the pre-change file, both merge onto it, and the second
// write silently drops the first writer's key while both callers are told the
// save succeeded. An advisory lockfile makes the read-merge-write a critical
// section across processes.
//
// Advisory, bounded, and never fatal, in that order of priority:
//  - O_EXCL create of `${configDir}/config.json.lock` is the only primitive
//    required, so this stays node:fs-only and portable to every runtime that
//    vendors this file (no flock, no native deps, no fcntl semantics).
//  - A lock whose mtime is older than the stale window is assumed to belong
//    to a process that died holding it and is taken over. Holding the lock
//    spans one read plus one write, i.e. microseconds, so a lock this old is
//    not a live writer.
//  - Waiting is bounded by the wait budget. When the budget runs out the
//    write proceeds unlocked with a warning: a lost update is a bad outcome,
//    a server wedged forever on a lockfile is a worse one.
//
// Residual failure mode, stated plainly: two writers that both judge the same
// lock stale in the same instant can both take it, and one update is lost
// exactly as it was before. That needs a >1.5s stall inside a critical
// section that costs microseconds, and the cost of closing it (owner tokens,
// re-verification, a second lock) is not worth paying for a settings file.

const CONFIG_LOCK_SUFFIX = ".lock";
const DEFAULT_CONFIG_LOCK_WAIT_BUDGET_MS = 3000;
const DEFAULT_CONFIG_LOCK_STALE_MS = 1500;
const CONFIG_LOCK_POLL_MS = 10;

let configLockWaitBudgetMs = DEFAULT_CONFIG_LOCK_WAIT_BUDGET_MS;
let configLockStaleMs = DEFAULT_CONFIG_LOCK_STALE_MS;

/**
 * Test-only seam for the lock windows. The bounded-wait and stale-takeover
 * paths are otherwise only reachable by waiting out multi-second real time
 * inside a synchronous function, which no test should do. Pass null to
 * restore the shipping values.
 */
export function __setConfigLockTimingsForTest(
  timings: { waitBudgetMs?: number; staleMs?: number } | null,
): void {
  configLockWaitBudgetMs = timings?.waitBudgetMs ?? DEFAULT_CONFIG_LOCK_WAIT_BUDGET_MS;
  configLockStaleMs = timings?.staleMs ?? DEFAULT_CONFIG_LOCK_STALE_MS;
}

/**
 * Test-only seam: runs inside the lock, after the config has been read and
 * before the merged result is written. It exists so a test can inspect the
 * critical section itself (is the lock actually held across the merge?)
 * rather than racing two writers and hoping the interleaving reproduces.
 */
let configSaveMergeWindowHook: (() => void) | null = null;
export function __setConfigSaveMergeWindowHookForTest(hook: (() => void) | null): void {
  configSaveMergeWindowHook = hook;
}

export function getConfigLockPath(): string {
  return getConfigPath() + CONFIG_LOCK_SUFFIX;
}

/** Block the calling thread without a timer: saveConfig is synchronous, so an
 * event-loop-based sleep would never run. Falls back to a spin when
 * SharedArrayBuffer/Atomics.wait is unavailable on the host runtime. */
function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) { /* spin */ }
  }
}

/**
 * Take the advisory config lock, or return false when the wait budget ran out
 * (the caller then writes unlocked rather than hanging).
 */
function acquireConfigLock(lockPath: string): boolean {
  const deadline = Date.now() + configLockWaitBudgetMs;
  for (;;) {
    try {
      // wx: create-exclusive. Whoever wins the create owns the section.
      const handle = openSync(lockPath, "wx");
      try {
        writeSync(handle, `${process.pid} ${new Date().toISOString()}\n`);
      } catch { /* the lock is the file's existence, not its contents */ }
      closeSync(handle);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") {
        // Unwritable directory, read-only fs: locking is not available here,
        // so do not let it block the write it was only meant to serialize.
        return false;
      }
    }

    // Held by someone else. Take it over once it is too old to be live.
    try {
      const age = Date.now() - statSync(lockPath).mtimeMs;
      if (age > configLockStaleMs) {
        unlinkSync(lockPath);
        continue;
      }
    } catch { /* vanished between the create and the stat: just retry */ }

    if (Date.now() >= deadline) return false;
    sleepSync(CONFIG_LOCK_POLL_MS);
  }
}

function releaseConfigLock(lockPath: string): void {
  try {
    unlinkSync(lockPath);
  } catch { /* already gone (stale takeover by another writer): nothing to do */ }
}

/** Rename errors Windows gives while another program (antivirus, a sync client, an indexer) holds the file for a moment. */
const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
/** Backoff between rename tries: about 2 s in all. The config lock is touched before each wait so it never looks stale meanwhile. */
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 320, 500, 500, 500];
/** fsync errors that mean "this filesystem has no fsync", not "the data did not reach the disk". */
const FSYNC_UNSUPPORTED_CODES = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP"]);

let renameForWrite: (from: string, to: string) => void = renameSync;
let fsyncForWrite: (handle: number) => void = fsyncSync;
let sleepForRetry: (ms: number) => void = sleepSync;
/**
 * Test-only seam: replaces the rename, fsync and retry wait writeConfigAtomic uses, so a test can make them fail
 * (or skip the real waits) without a broken disk. Null, or a field left out, restores the real one.
 */
export function __setConfigWriteForTest(
  seams: { rename?: (from: string, to: string) => void; fsync?: (handle: number) => void; sleep?: (ms: number) => void } | null,
): void {
  renameForWrite = seams?.rename ?? renameSync;
  fsyncForWrite = seams?.fsync ?? fsyncSync;
  sleepForRetry = seams?.sleep ?? sleepSync;
}

/**
 * Write config.json (or state.json) in one step so a concurrent reader never observes a half-written file: readers
 * deliberately take no lock, and loadConfig treats malformed JSON as an empty config, which would silently present
 * as "all settings reset". Writes through an existing symlink rather than replacing it, so a dotfile-managed
 * config.json keeps its link: the temp file goes beside the link's target, in the target's folder, so the rename
 * never crosses a device.
 *
 * The file itself is never written in place. A plain write empties it first, so one that stopped partway (disk full,
 * an I/O error, the process killed) left config.json empty, and the next save then wrote only its own keys. The temp
 * file is fsynced before the rename, and an fsync error (a full disk or quota on a network home can show up only
 * there) stops the write before the rename, unless it only says the filesystem has no fsync. A rename that fails
 * with a Windows lock error is retried for about 2 s; when the temp file cannot be written, synced or renamed (a
 * folder that is not writable, a full disk, a file still held after the retries), this throws and the file keeps
 * its old bytes, and the caller reports the save as failed.
 */
function writeConfigAtomic(configPath: string, contents: string): void {
  try {
    writeConfigFile(configPath, contents);
  } finally {
    // Written or not, the next load reads the file again.
    forgetConfigRead(configPath);
  }
}

function writeConfigFile(configPath: string, contents: string): void {
  let targetPath = configPath;
  try {
    if (existsSync(configPath)) targetPath = realpathSync(configPath);
  } catch { /* unreadable link: fall back to the literal path */ }
  // Rename replaces the destination's metadata with the temp file's, so carry
  // the existing file's permissions across instead of re-deciding them.
  let mode = 0o600;
  try {
    if (existsSync(targetPath)) mode = statSync(targetPath).mode & 0o777;
  } catch { /* new file: keep the private default */ }
  const tempPath = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  let handle: number | null = null;
  try {
    handle = openSync(tempPath, "wx", mode);
    writeFileSync(handle, contents, "utf-8");
    // On disk before the rename, so a crash right after it cannot leave a renamed but empty file, and a write-back
    // error (ENOSPC, EDQUOT, EIO) that only fsync reports never renames a short temp file over config.json.
    try {
      fsyncForWrite(handle);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (!code || !FSYNC_UNSUPPORTED_CODES.has(code)) throw e;
    }
    closeSync(handle);
    handle = null;
    for (let attempt = 0; ; attempt++) {
      try {
        renameForWrite(tempPath, targetPath);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (attempt >= RENAME_RETRY_DELAYS_MS.length || !code || !RENAME_RETRY_CODES.has(code)) throw e;
        // The wait runs under saveConfig's lock: keep it fresh so no other writer takes it over as stale.
        try {
          const now = new Date();
          utimesSync(getConfigLockPath(), now, now);
        } catch { /* no lock held (writing unlocked): nothing to refresh */ }
        sleepForRetry(RENAME_RETRY_DELAYS_MS[attempt]);
      }
    }
  } catch (e) {
    if (handle !== null) {
      try {
        closeSync(handle);
      } catch { /* already closed */ }
    }
    try {
      unlinkSync(tempPath);
    } catch { /* nothing to clean up */ }
    throw e;
  }
}

/**
 * Save config by merging partial values into the existing file.
 * Creates ~/.plannotator/ directory if needed.
 *
 * The read-merge-write runs under an advisory lockfile so concurrent writers
 * (in this process or another one sharing the data dir) cannot drop each
 * other's keys. See the lock notes above for the failure mode: it degrades to
 * the old unlocked behavior with a warning, never to a hang.
 *
 * A config.json that exists but cannot be read or is not a JSON object is
 * never written over (readConfigForSave): the save is refused with a warning
 * and the file is left in place, so fixing it brings every setting back.
 * Machine state goes to state.json instead (MACHINE_STATE_KEYS), and
 * config.json is rewritten only when its settings change.
 * Returns whether the save landed; callers that report a save check it
 * (or read the value back).
 */
export function saveConfig(partial: Partial<PlannotatorConfig>): boolean {
  return saveConfigLocked(partial) === "saved";
}

/**
 * saveConfig as a compare-and-set: `decide` runs inside the lock, with the config as both files hold it now, and
 * returns what to save, or null to save nothing (`declined`). The check and its write are one critical section, so two
 * processes sharing the data dir cannot both pass the check (the launch switch's one-time stamp). `failed`: decided,
 * but the save did not land.
 */
export function saveConfigIf(decide: (current: PlannotatorConfig) => Partial<PlannotatorConfig> | null): "saved" | "declined" | "failed" {
  return saveConfigLocked(decide);
}

/**
 * `POST /api/config`'s `permissionMode` on the plan servers (#1052): a known mode, saved to config.json with the other
 * settings; anything else is left out and never fails the request (the store batches settings into one write).
 */
export function permissionModeToSave(body: unknown): PermissionMode | undefined {
  return body && typeof body === "object" ? parsePermissionMode((body as { permissionMode?: unknown }).permissionMode) : undefined;
}

/**
 * `POST /api/config`'s `firstRunSeen` (#1052): the one-time dialogs a browser saw, added to the ones kept (never
 * replacing them: another browser's stay). Nothing well-formed, or nothing new: nothing is written. False only when a
 * write did not land.
 */
export function saveFirstRunSeen(value: unknown): boolean {
  const incoming = parseFirstRunSeen(value);
  if (!incoming) return true;
  try {
    return saveConfigIf((current) => {
      const kept = parseFirstRunSeen(current.firstRunSeen) ?? {};
      // Per dialog the higher version seen stays (mergeFirstRunSeen): an older install never undoes a newer one's.
      const next = mergeFirstRunSeen(kept, incoming);
      if (Object.entries(next).every(([key, seen]) => kept[key] === seen)) return null;
      return { firstRunSeen: next };
    }) !== "failed";
  } catch (e) {
    process.stderr.write(`[plannotator] Warning: could not save the dialogs seen: ${e}\n`);
    return false;
  }
}

function saveConfigLocked(input: Partial<PlannotatorConfig> | ((current: PlannotatorConfig) => Partial<PlannotatorConfig> | null)): "saved" | "declined" | "failed" {
  let lockPath: string | null = null;
  let locked = false;
  let saved = false;
  try {
    mkdirSync(getConfigDir(), { recursive: true });
    lockPath = getConfigLockPath();
    locked = acquireConfigLock(lockPath);
    if (!locked) {
      process.stderr.write(
        `[plannotator] Warning: config.json lock unavailable after ${configLockWaitBudgetMs}ms; `
        + `saving without it (a concurrent save may be overwritten).\n`,
      );
    }

    const read = readConfigForSave(getConfigPath());
    if (!read.ok) {
      process.stderr.write(
        `[plannotator] Warning: not saving config.json because ${read.reason}; `
        + `the settings in it are kept. Fix or remove ${getConfigPath()} to save settings again.\n`,
      );
      return "failed";
    }
    const current = read.config;
    configSaveMergeWindowHook?.();
    const stateRead = readState();
    let partial: Partial<PlannotatorConfig>;
    if (typeof input === "function") {
      const decided = input(withMachineState(current as Record<string, unknown>, stateRead.state));
      if (decided === null) return "declined";
      partial = decided;
    } else partial = input;
    // The nested settings merge key by key (one experimental switch saved keeps the others), but a
    // hand-edited config.json may hold anything there. A key the write does not name is kept verbatim,
    // whatever it holds; one it names merges only when both sides are plain objects, else the write's
    // value replaces it (a string `theme` is never spread into characters).
    const plain = (value: unknown): value is Record<string, unknown> =>
      !!value && typeof value === "object" && !Array.isArray(value);
    const merged: Record<string, unknown> = { ...current, ...partial };
    const nested = (key: "experimental" | "diffOptions" | "displayOptions" | "reviewDefaults" | "theme" | "reviewAnalysis" | "prompts" | "packageChanges" | "inboxLaunch" | "inboxCapabilityFlips") => {
      const cur = (current as Record<string, unknown>)[key];
      const par = (partial as Record<string, unknown>)[key];
      if (par === undefined) {
        if (cur !== undefined) merged[key] = cur;
        return;
      }
      if (!plain(cur) || !plain(par)) {
        merged[key] = par;
        return;
      }
      merged[key] = key === "prompts" ? mergePromptConfig(cur as PromptConfig, par as PromptConfig) : { ...cur, ...par };
    };
    // `inboxCapabilityFlips` too: a switch's flip time saved never drops another's saved meanwhile.
    for (const key of ["experimental", "diffOptions", "displayOptions", "reviewDefaults", "theme", "reviewAnalysis", "prompts", "packageChanges", "inboxLaunch", "inboxCapabilityFlips"] as const) nested(key);
    // Machine state named by the save goes to state.json only (MACHINE_STATE_KEYS): config.json's copy, if any, is
    // kept as it is, for other machines and older versions that read it.
    const state = { ...stateRead.state };
    let stateNamed = false;
    for (const key of MACHINE_STATE_KEYS) {
      if (!(key in partial)) continue;
      stateNamed = true;
      const value = (partial as Record<string, unknown>)[key];
      // Cloudflare Access removed: its tunnel, app and DNS records are gone from the account, so a copy in
      // config.json names deleted resources and goes too (older versions reading config.json then see it off).
      const cfRemoved = key === "inboxCloudflareAccess" && value === undefined;
      state[key] = cfRemoved ? null : value;
      merged[key] = cfRemoved ? undefined : (current as Record<string, unknown>)[key];
    }
    for (const [key, fields] of Object.entries(MACHINE_STATE_FIELDS)) {
      if (!(key in partial)) continue;
      stateNamed = true;
      const par = (partial as Record<string, unknown>)[key];
      const cur = plainRecord((current as Record<string, unknown>)[key]);
      const parFields = plainRecord(par);
      // The saved record replaces state.json's fields, as it replaces config.json's settings: every writer saves from
      // loadConfig's merged view, and a field it leaves out is dropped (the sound dialog's claim drops `dialogDueFor`).
      state[key] = parFields && pickFields(parFields, fields, true);
      if (parFields || par === undefined) {
        // The settings fields from the save, each in its place; config.json's own dialog fields kept.
        const next: Record<string, unknown> = {};
        for (const [field, value] of Object.entries(cur ?? {})) next[field] = fields.includes(field) ? value : parFields?.[field];
        for (const [field, value] of Object.entries(parFields ?? {})) if (!fields.includes(field) && !(field in next)) next[field] = value;
        merged[key] = withoutUndefined(next);
      }
    }
    let stateSaved = true;
    if (stateNamed) stateSaved = writeState(state, stateRead);
    // config.json is written only when its settings change: a save of machine state alone never touches it.
    if (JSON.stringify(merged) !== JSON.stringify(current)) writeConfigAtomic(getConfigPath(), JSON.stringify(merged, null, 2) + "\n");
    saved = stateSaved;
  } catch (e) {
    process.stderr.write(`[plannotator] Warning: failed to write config.json: ${e}\n`);
  } finally {
    if (locked && lockPath) releaseConfigLock(lockPath);
  }
  return saved ? "saved" : "failed";
}

/**
 * Detect the git user name from `git config user.name`.
 * Returns null if git is unavailable, not in a repo, or user.name is not set.
 */
export function detectGitUser(cwd?: string): string | null {
  try {
    const name = execSync("git config user.name", { cwd, env: childEnv(), encoding: "utf-8", timeout: 3000, windowsHide: true }).trim();
    return name || null;
  } catch {
    return null;
  }
}

/**
 * Build the serverConfig payload for API responses.
 * Reads config.json fresh each call so the response reflects the latest file on disk.
 */
export function getServerConfig(
  gitUser: string | null,
  agentToolIntegration?: string | null,
  /** `cookieHost`: advertise the cookie switch (local sessions only: never remote mode or `--tailscale`). */
  options: { cookieHost?: boolean } = {},
): {
  displayName?: string;
  diffOptions?: DiffOptions;
  displayOptions?: DisplayOptions;
  reviewDefaults?: ReviewDefaults;
  theme?: ThemeConfig;
  reviewAnalysis: NonNullable<PlannotatorConfig["reviewAnalysis"]>;
  gitUser?: string;
  conventionalComments?: boolean;
  conventionalLabels?: CCLabelConfig[] | null;
  quickLabels?: QuickLabelConfig[] | null;
  firstRunSeen?: FirstRunSeen;
  /** Present (true) only under managed `server` / `offline`: the page loads nothing from the web. */
  managedOffline?: true;
  permissionMode?: PermissionMode;
  agentSwitch?: AgentSwitchConfigValue;
  annotateView?: AnnotateView;
  autoUpdate: boolean;
  autoUpdateEnv?: boolean;
  updateCheck: boolean;
  updateCheckEnv?: boolean;
  agentTool?: boolean;
  agentToolConfigured?: boolean;
  agentToolEnv?: boolean;
  agentToolHost?: AgentToolHost;
  agentToolEnabled?: boolean;
  packageChanges: { card: boolean; lookup: boolean; lookupEnv?: false };
  cookieHost?: CookieHostState;
} {
  const cfg = loadConfig();
  const packageLookupEnv = parsePackageLookupEnv();
  const autoUpdateEnv = parseAutoUpdateEnv();
  const updateCheckEnv = parseUpdateCheckEnv();
  const agentToolEnv = parseAgentToolEnv();
  const agentToolHost = agentToolHostOf(agentToolIntegration);
  const annotateView = parseAnnotateView(cfg.annotateView);
  const firstRunSeen = parseFirstRunSeen(cfg.firstRunSeen);
  const permissionMode = parsePermissionMode(cfg.permissionMode);
  return {
    displayName: cfg.displayName,
    diffOptions: cfg.diffOptions,
    ...displayOptionsAdvert(cfg.displayOptions),
    ...(cfg.reviewDefaults !== undefined && { reviewDefaults: cfg.reviewDefaults }),
    ...(cfg.theme !== undefined && { theme: cfg.theme }),
    // These values gate server-side work, so always make the resolved defaults
    // explicit. The client must not revive a stale cookie that disagrees with
    // the server when the config leaves either optional leaf unset.
    reviewAnalysis: {
      semanticDiff: cfg.reviewAnalysis?.semanticDiff !== false,
      callFlow: cfg.reviewAnalysis?.callFlow === true,
    },
    gitUser: gitUser ?? undefined,
    ...(cfg.conventionalComments !== undefined && { conventionalComments: cfg.conventionalComments }),
    ...(cfg.conventionalLabels !== undefined && { conventionalLabels: cfg.conventionalLabels }),
    ...(cfg.quickLabels !== undefined && { quickLabels: cfg.quickLabels }),
    ...(firstRunSeen && { firstRunSeen }),
    ...(managedOffline() && { managedOffline: true as const }),
    ...(permissionMode && { permissionMode }),
    ...agentSwitchAdvert(cfg.agentSwitch),
    // Only a known view is advertised; a typo leaves the page on today's default.
    ...(annotateView !== undefined && { annotateView }),
    // Always explicit (the config-file value, default false) so a stale
    // cookie can never show the toggle on while the config says off.
    // autoUpdateEnv carries PLANNOTATOR_AUTO_UPDATE when it overrides the file.
    autoUpdate: coerceConfigBoolean(cfg.autoUpdate, false),
    ...(autoUpdateEnv !== undefined && { autoUpdateEnv }),
    // Same shape for update notices (default true); updateCheckEnv carries
    // PLANNOTATOR_UPDATE_CHECK when it overrides the file.
    updateCheck: coerceConfigBoolean(cfg.updateCheck, true),
    ...(updateCheckEnv !== undefined && { updateCheckEnv }),
    ...agentToolAdvert(cfg, agentToolEnv, agentToolHost),
    // Always explicit: the lookup is server-enforced, so the page must never
    // show it on from a stale value. lookupEnv carries the env hard off.
    packageChanges: {
      card: coerceConfigBoolean(cfg.packageChanges?.card, true),
      lookup: resolvePackageLookup(cfg),
      ...(packageLookupEnv === false && { lookupEnv: false as const }),
    },
    // Settings' "Open Plannotator at plannotator.localhost" (#2184), only where the server says it is local.
    ...(options.cookieHost === true && { cookieHost: cookieHostState(cfg) }),
  };
}

/** displayOptions as getServerConfig advertises it: the parsed known keys, left out when none remain. */
function displayOptionsAdvert(value: unknown): { displayOptions?: DisplayOptions } {
  const parsed = parseDisplayOptionsConfig(value);
  return parsed && Object.keys(parsed).length > 0 ? { displayOptions: parsed } : {};
}

/**
 * The agent switch as getServerConfig advertises it: only a value that parses
 * (a hand-edited typo is left out, so the client keeps its cookie or the
 * surface default), re-serialized to its canonical shape.
 */
function agentSwitchAdvert(value: unknown): { agentSwitch?: AgentSwitchConfigValue } {
  const choice = parseAgentSwitchConfig(value);
  const canonical = choice && agentSwitchConfigValue(choice);
  return canonical !== undefined ? { agentSwitch: canonical } : {};
}

/**
 * The POST /api/config allowlist entry for the agent switch, shared by every
 * plan, review and annotate server in both runtimes. Returns the value to
 * save, `undefined` when the body leaves it out, or `null` when it is present
 * and invalid (the route answers 400 and saves nothing).
 */
export function agentSwitchConfigToSave(body: { agentSwitch?: unknown }): AgentSwitchConfigValue | undefined | null {
  if (body.agentSwitch === undefined) return undefined;
  const choice = parseAgentSwitchConfig(body.agentSwitch);
  return (choice && agentSwitchConfigValue(choice)) ?? null;
}

/**
 * What a Settings toggle or a one-time "turn the tool on" offer needs about
 * the `plannotator` agent tool (see getServerConfig):
 *  - agentToolHost: the integration that started this server, when it is one
 *    that registers the tool (`agentToolIntegration`: the session-bridge host,
 *    see agentToolHostOf); absent otherwise, and then so are the fields below
 *    except a value config.json sets;
 *  - agentTool: the config-file value, or the host's default while unset
 *    (always explicit when the host is known, like autoUpdate);
 *  - agentToolConfigured: whether config.json holds an explicit choice;
 *  - agentToolEnv: PLANNOTATOR_AGENT_TOOL when it overrides the file;
 *  - agentToolEnabled: the effective value for this host (env, then file,
 *    then default). It describes the NEXT session: a running session read the
 *    setting when it started and never re-reads it.
 */
function agentToolAdvert(
  cfg: PlannotatorConfig,
  env: boolean | undefined,
  host: AgentToolHost | null,
): {
  agentTool?: boolean;
  agentToolConfigured?: boolean;
  agentToolEnv?: boolean;
  agentToolHost?: AgentToolHost;
  agentToolEnabled?: boolean;
} {
  const configured = parseConfigBoolean(cfg.agentTool);
  if (!host) return configured !== undefined ? { agentTool: configured, agentToolConfigured: true } : {};
  const value = configured ?? AGENT_TOOL_DEFAULTS[host];
  return {
    agentTool: value,
    agentToolConfigured: configured !== undefined,
    ...(env !== undefined && { agentToolEnv: env }),
    agentToolHost: host,
    agentToolEnabled: env ?? value,
  };
}

/**
 * Read the user's preferred default diff type from config, falling back to
 * 'since-base' (the composite "what would GitHub show" view). Users with an
 * explicit defaultDiffType keep their choice.
 */
export function resolveDefaultDiffType(cfg?: PlannotatorConfig): DefaultDiffType {
  const v = cfg?.diffOptions?.defaultDiffType as string | undefined;
  if (v === 'branch') return 'merge-base';
  return v === 'since-base' || v === 'local-vs-remote' || v === 'uncommitted' || v === 'unstaged' || v === 'staged' || v === 'merge-base' || v === 'all' ? v : 'since-base';
}

/**
 * The saved default diff a local review opens on for one VCS. Jujutsu reads
 * its own `reviewDefaults.jj` value (unset or invalid: `jj-current`, as
 * before it could be saved); every other VCS reads the Git default above.
 */
export function resolveDefaultDiffTypeFor(
  cfg: PlannotatorConfig | undefined,
  vcsId: string | undefined,
): DefaultDiffType | JjDefaultDiffType {
  if (vcsId !== 'jj') return resolveDefaultDiffType(cfg);
  const v = cfg?.reviewDefaults?.jj?.defaultDiffType;
  return v === 'jj-current' || v === 'jj-last' || v === 'jj-line' || v === 'jj-evolog' || v === 'jj-all' ? v : 'jj-current';
}

/** A model name as Claude Code takes it (`haiku`, `claude-opus-4-1`, `opus[1m]`): letters, digits, `.`, `_`, `-`, `[`, `]`. */
const LAUNCH_MODEL = /^[\w.\-[\]]{1,64}$/;

/** A hand-edited on/off: false, 0, "false", "0", "off", "no" are off; true, 1, "true", "1", "on", "yes" on; anything else says nothing. */
function parseLaunchFlag(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 0 || value === 1) return value === 1;
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "on" || v === "yes") return true;
  if (v === "false" || v === "0" || v === "off" || v === "no") return false;
  return undefined;
}

/**
 * config.inboxLaunch, coerced. `enabled`: Settings → Agents' "Start agents from New message" switch writes it. Absent,
 * on, but off on Windows, where launch has no support (Claude Code's mod, which carries the messages, stands down
 * there): only an explicit true turns it on. Any false-like value (`false`, `0`, `"false"`, `"0"`, `"off"`, `"no"`),
 * in `enabled` or as `inboxLaunch` itself, is off. A config.json that does not parse reads as `{}` (`loadConfig`),
 * so as the default. `model` only when it is a plain model name;
 * `settingsFile` (Claude settings file) as typed, read at each start;
 * `scratchDir` only when it is an absolute path other than `/` (null: the default, `<dataDir>/scratch`);
 * `startIn` `rex`, `t3`, `orca` or `boat` only when it says exactly that (anything else: `inbox`).
 */
export function resolveInboxLaunch(
  config: PlannotatorConfig,
  platform: NodeJS.Platform = process.platform,
): { enabled: boolean; fullPermissions: boolean | null; model: string | null; settingsFile: string | null; scratchDir: string | null; startIn: "inbox" | "rex" | "t3" | "orca" | "boat" } {
  const raw: unknown = config.inboxLaunch;
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as NonNullable<PlannotatorConfig["inboxLaunch"]>) : {};
  // `"inboxLaunch": false` (or "off") by hand: the whole feature off.
  const whole = raw === undefined || (typeof raw === "object" && raw !== null) ? undefined : parseLaunchFlag(raw);
  return {
    enabled: whole ?? parseLaunchFlag(value.enabled) ?? platform !== "win32",
    // null: the person never set the switch (a launch follows their login shell).
    fullPermissions: parseConfigBoolean(value.fullPermissions) ?? null,
    model: typeof value.model === "string" && LAUNCH_MODEL.test(value.model) ? value.model : null,
    settingsFile: typeof value.settingsFile === "string" && value.settingsFile.trim() ? value.settingsFile.trim() : null,
    scratchDir: typeof value.scratchDir === "string" && isAbsolute(value.scratchDir) && resolve(value.scratchDir) !== resolve("/") ? resolve(value.scratchDir) : null,
    startIn: value.startIn === "rex" || value.startIn === "t3" || value.startIn === "orca" || value.startIn === "boat" ? value.startIn : "inbox",
  };
}

/**
 * Coerce a config.json value that should be a boolean. JSON parsing preserves
 * whatever type the user typed, so a hand-edited `"false"` (quoted) arrives as
 * a string and would fail `=== false` checks downstream. Accepts real booleans
 * plus "true"/"false"/"1"/"0" strings; anything else falls back to the default.
 */
export function coerceConfigBoolean(value: unknown, fallback: boolean): boolean {
  return parseConfigBoolean(value) ?? fallback;
}

/** `coerceConfigBoolean` without a fallback: undefined when the value is not a recognizable boolean. */
function parseConfigBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "true" || v === "1") return true;
    if (v === "false" || v === "0") return false;
  }
  return undefined;
}

/**
 * Resolve whether to use Glimpse native window.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_GLIMPSE env var  →  config.glimpse  →  default true
 */
export function resolveUseGlimpse(config: PlannotatorConfig): boolean {
  const envVal = process.env.PLANNOTATOR_GLIMPSE;
  if (envVal !== undefined) {
    return envVal === "1" || envVal.toLowerCase() === "true";
  }
  return coerceConfigBoolean(config.glimpse, true);
}

/**
 * Resolve whether to use Jina Reader for URL annotation.
 *
 * Priority (highest wins):
 *   --no-jina CLI flag  →  PLANNOTATOR_JINA env var  →  config.jina  →  default true
 */
/**
 * Resolve whether annotate mode saves per-file version history.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_ANNOTATE_HISTORY env var  →  config.annotateHistory  →  default true
 */
export function resolveAnnotateHistory(config: PlannotatorConfig): boolean {
  const envVal = process.env.PLANNOTATOR_ANNOTATE_HISTORY;
  if (envVal !== undefined) {
    return envVal === "1" || envVal.toLowerCase() === "true";
  }
  return coerceConfigBoolean(config.annotateHistory, true);
}

/**
 * Resolve whether submitted feedback is archived under feedback/.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_FEEDBACK_HISTORY env var  →  config.feedbackHistory  →  default true
 *
 * Deliberately a separate knob from annotateHistory: that one governs copying
 * ANNOTATED CONTENT into the data dir, this one governs keeping the user's own
 * SUBMISSIONS, and a code-review user must be able to control the second
 * without touching the first. Annotate surfaces honor both.
 */
export function resolveFeedbackHistory(config: PlannotatorConfig): boolean {
  const envVal = process.env.PLANNOTATOR_FEEDBACK_HISTORY;
  if (envVal !== undefined) {
    return envVal === "1" || envVal.toLowerCase() === "true";
  }
  return coerceConfigBoolean(config.feedbackHistory, true);
}

/**
 * Resolve whether successful Guided Reviews are persisted to disk.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_GUIDE_HISTORY env var  →  config.guideHistory  →  default true
 */
export function resolveGuideHistory(config: PlannotatorConfig): boolean {
  const envVal = process.env.PLANNOTATOR_GUIDE_HISTORY;
  if (envVal !== undefined) {
    return envVal === "1" || envVal.toLowerCase() === "true";
  }
  return coerceConfigBoolean(config.guideHistory, true);
}

/**
 * Resolve whether code review persists viewed-file progress across sessions.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_REVIEW_PROGRESS env var  →  config.reviewProgress  →  default true
 *
 * Env `0` / `false` / `off` / `disabled` turn it off and `1` / `true` / `on`
 * turn it on; an empty (or unrecognized) value counts as unset, so the config
 * key still decides.
 */
export function resolveReviewProgress(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const v = env.PLANNOTATOR_REVIEW_PROGRESS?.trim().toLowerCase();
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  if (v === "1" || v === "true" || v === "on") return true;
  return coerceConfigBoolean(config.reviewProgress, true);
}

/**
 * Resolve whether the compiled CLI keeps itself up to date in the background.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_AUTO_UPDATE env var  →  config.autoUpdate  →  default false
 *
 * Env `1` / `true` / `on` turn it on and `0` / `false` / `off` / `disabled`
 * turn it off; an empty or unrecognized value counts as unset.
 */
export function resolveAutoUpdate(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const fromEnv = parseAutoUpdateEnv(env);
  if (fromEnv !== undefined) return fromEnv;
  return coerceConfigBoolean(config.autoUpdate, false);
}

/**
 * Resolve whether Plannotator checks for a newer release and shows update
 * notices (default on; this is the opt-out). Off also stops auto-update,
 * which needs the check.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_UPDATE_CHECK env var  →  config.updateCheck  →  default true
 *
 * Env `0` / `false` / `off` / `disabled` turn it off and `1` / `true` / `on`
 * turn it on; an empty or unrecognized value counts as unset.
 */
/** Whether config.json has the canvas on: on unless `inboxCanvas` is false (the Inbox and the agent's `--help` both ask this). */
export const inboxCanvasOn = (config: { inboxCanvas?: boolean }): boolean => config.inboxCanvas !== false;

export function resolveUpdateCheck(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const fromEnv = parseUpdateCheckEnv(env);
  if (fromEnv !== undefined) return fromEnv;
  return coerceConfigBoolean(config.updateCheck, true);
}

/** What outside Settings turns the daily ping off (it can only turn it off): managed settings, or the environment. */
export type TelemetryEnvOff = "managed" | "NO_ANON_PING" | "CI";

/** The CI variables that turn the daily ping off when set (CI itself: unless "0" or "false"). */
export const TELEMETRY_CI_VARS = ["CI", "GITHUB_ACTIONS", "GITLAB_CI", "BUILDKITE", "CIRCLECI", "JENKINS_URL", "TF_BUILD", "CODEBUILD_BUILD_ID"] as const;

/**
 * The hard off for the daily ping, or undefined. In order: managed
 * `telemetry: false`; NO_ANON_PING set to any non-empty value other than "0"
 * (the NO_COLOR convention); a CI variable. Nothing here turns the ping on.
 * DO_NOT_TRACK is not read here: the ping's one environment switch is
 * NO_ANON_PING (see doNotTrackSet).
 */
export function parseTelemetryEnvOff(env: NodeJS.ProcessEnv = process.env): TelemetryEnvOff | undefined {
  if (loadManagedSettings().telemetry === false) return "managed";
  const noPing = env.NO_ANON_PING;
  if (noPing !== undefined && noPing !== "" && noPing.trim() !== "0") return "NO_ANON_PING";
  for (const name of TELEMETRY_CI_VARS) {
    const v = env[name]?.trim().toLowerCase();
    if (v && v !== "0" && v !== "false") return "CI";
  }
  return undefined;
}

/**
 * Whether DO_NOT_TRACK (the donottrack.sh convention) is set: any value but
 * empty, 0, false, no or off. For usage metrics only. The anonymous daily ping
 * deliberately ignores it and obeys only NO_ANON_PING (owner decision,
 * 2026-12-01: "DO_NOT_TRACK stops only the new metrics; the ping obeys only
 * NO_ANON_PING").
 */
export function doNotTrackSet(env: NodeJS.ProcessEnv = process.env): boolean {
  const dnt = env.DO_NOT_TRACK?.trim().toLowerCase();
  return !!dnt && !["0", "false", "no", "off"].includes(dnt);
}

/** The PLANNOTATOR_UPDATE_CHECK override, or undefined when it does not decide. */
export function parseUpdateCheckEnv(env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const v = env.PLANNOTATOR_UPDATE_CHECK?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return undefined;
}

/**
 * Resolve whether the Claude Code mod is on (default on; this is the opt-out).
 *
 * Priority (highest wins):
 *   PLANNOTATOR_CLAUDE_MOD env var  →  config.claudeCodeMod  →  default true
 *
 * Env `1` / `true` / `on` turn it on and `0` / `false` / `off` / `disabled`
 * turn it off; an empty or unrecognized value counts as unset. The mod is a
 * hooks module that cannot import this file, so it carries a mirror
 * (`apps/hook/hooks/mod/enabled.ts`) that `enabled.test.ts` keeps in step.
 */
export function resolveClaudeCodeMod(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const v = env.PLANNOTATOR_CLAUDE_MOD?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return coerceConfigBoolean(config.claudeCodeMod, true);
}

/**
 * The hosts that register the `plannotator` agent tool. `oh-my-pi` is the Pi
 * extension running inside Oh My Pi (a Pi fork), which the extension tells
 * from plain Pi itself (`apps/pi-extension/pi-host.ts`): it is the same
 * extension and the same session bridge (host `pi`), with its own default.
 */
export type AgentToolHost = "claude-code" | "pi" | "oh-my-pi" | "opencode" | "dsh";

/**
 * Whether each host registers the `plannotator` agent tool when nothing is
 * set: the owner's call, and the one place it lives. On for the Claude Code
 * mod (the tool is deferred behind tool search there, so it costs only its
 * name until used) and for Oh My Pi (owner's call 2026-10-12: OMP lists an
 * extension tool as one line in its system prompt, about 50 tokens, and loads
 * the schema only when the model reads it); off on Pi, OpenCode 2 and
 * DeepSeek Harness (`dsh`, the `@plannotator/dsh` plugin; owner's call
 * 2026-11-02): a full tool definition, about 800 tokens, in every request,
 * and DSH keeps its tool list fixed for request caching. The mod's mirror
 * (`apps/hook/hooks/mod/enabled.ts`) is kept equal to the claude-code entry by
 * `enabled.test.ts`.
 */
export const AGENT_TOOL_DEFAULTS: Readonly<Record<AgentToolHost, boolean>> = {
  "claude-code": true,
  pi: false,
  "oh-my-pi": true,
  opencode: false,
  dsh: false,
};

/**
 * The tool host for a server's launching integration, or null. Callers pass
 * the session-bridge host that started the server (the Claude Code mod and
 * the OpenCode 2 plugin hand one to the CLI), or, for the servers that run
 * inside the Pi extension, the extension's own host (`pi` or `oh-my-pi`).
 * Never the agent origin: an origin of claude-code or opencode also covers
 * the classic hook and OpenCode 1, which have no tool, and the CLI's origin
 * `oh-my-pi` is a `plannotator` run from OMP's shell, which has none either
 * (the CLI only ever passes a session-bridge host, which is never `oh-my-pi`).
 */
export function agentToolHostOf(host: string | null | undefined): AgentToolHost | null {
  return host === "claude-code" || host === "pi" || host === "oh-my-pi" || host === "opencode" ? host : null;
}

/** The PLANNOTATOR_AGENT_TOOL override, or undefined when it does not decide. */
export function parseAgentToolEnv(env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const v = env.PLANNOTATOR_AGENT_TOOL?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return undefined;
}

/**
 * Whether Pi and the Claude Code mod reload an updated Plannotator when neither
 * the env var nor config.json decides (owner's call 2026-10-29: on). The one
 * place to flip the default (the mod's mirror: apps/hook/hooks/mod/enabled.ts).
 */
export const AUTO_RELOAD_DEFAULT = true;

/**
 * Whether Pi or the Claude Code mod reloads itself to load an updated
 * Plannotator (see `autoReload`, apps/pi-extension/auto-reload.ts and
 * apps/hook/hooks/mod/auto-reload.ts).
 *
 * Priority (highest wins):
 *   PLANNOTATOR_AUTO_RELOAD env var  →  config.autoReload  →  AUTO_RELOAD_DEFAULT
 *
 * Env `1` / `true` / `on` and `0` / `false` / `off` / `disabled` decide; an
 * empty or unrecognized value counts as unset.
 */
export function resolveAutoReload(config: PlannotatorConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  return parseAutoReloadEnv(env) ?? parseConfigBoolean(config.autoReload) ?? AUTO_RELOAD_DEFAULT;
}

/** Whether the Claude Code mod runs the person's Inbox slash commands when neither the env var nor config.json decides. */
export const INBOX_COMMANDS_DEFAULT = false;

/**
 * Whether the Claude Code mod runs a slash command the person sends through
 * the Inbox (`inboxCommands`; the mod's mirror: apps/hook/hooks/mod/enabled.ts).
 *
 * Priority (highest wins):
 *   PLANNOTATOR_INBOX_COMMANDS env var  →  config.inboxCommands  →  INBOX_COMMANDS_DEFAULT
 *
 * Env values as PLANNOTATOR_AUTO_RELOAD's.
 */
export function resolveInboxCommands(config: PlannotatorConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  return parseInboxCommandsEnv(env) ?? parseConfigBoolean(config.inboxCommands) ?? INBOX_COMMANDS_DEFAULT;
}

/** The PLANNOTATOR_INBOX_COMMANDS override, or undefined when it does not decide. */
export function parseInboxCommandsEnv(env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const v = env.PLANNOTATOR_INBOX_COMMANDS?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return undefined;
}

/** The PLANNOTATOR_AUTO_RELOAD override, or undefined when it does not decide. */
export function parseAutoReloadEnv(env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const v = env.PLANNOTATOR_AUTO_RELOAD?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return undefined;
}

/**
 * Resolve whether `host` registers the `plannotator` agent tool.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_AGENT_TOOL env var  →  config.agentTool  →  AGENT_TOOL_DEFAULTS[host]
 *
 * Env `1` / `true` / `on` turn it on and `0` / `false` / `off` / `disabled`
 * turn it off; an empty or unrecognized value counts as unset. The env var and
 * the config key override the host default in both directions. Hosts call it
 * ONCE per session start and never again for that session: the tool list is
 * part of the model's prompt, so changing it mid-session would change the
 * prompt prefix (and miss the cache). A change applies to the next session.
 */
export function resolveAgentTool(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv,
  host: AgentToolHost,
): boolean {
  return parseAgentToolEnv(env) ?? parseConfigBoolean(config.agentTool) ?? AGENT_TOOL_DEFAULTS[host];
}

/** The PLANNOTATOR_PLAN_REVIEW override, or undefined when it does not decide. */
export function parsePlanReviewEnv(env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const v = env.PLANNOTATOR_PLAN_REVIEW?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return undefined;
}

/**
 * Whether Plannotator reviews Claude Code's ExitPlanMode.
 * Priority: PLANNOTATOR_PLAN_REVIEW → config.planReview → on.
 */
export function resolvePlanReview(config: PlannotatorConfig, env: NodeJS.ProcessEnv): boolean {
  return parsePlanReviewEnv(env) ?? parseConfigBoolean(config.planReview) ?? true;
}

/**
 * The hosts that register the Inbox's `plannotator_inbox` tool. The Pi
 * extension registers it as `pi` in Oh My Pi too: OMP has no Inbox host key
 * of its own (yet), so `inboxTool.pi` decides there, with OMP's own default
 * (on: resolvePiInboxTool).
 * `dsh` is the DeepSeek Harness plugin (`@plannotator/dsh`), `cline` the
 * Cline plugin (`@plannotator/cline`).
 */
export type InboxToolHost = "claude-code" | "pi" | "opencode" | "dsh" | "cline" | "openclaw" | "hermes" | "amp";

/**
 * Whether each host registers the Inbox's `plannotator_inbox` tool when
 * nothing is set: the agent tool's rule (on for the Claude Code mod, where
 * tools are deferred behind tool search; off on Pi, OpenCode 2 and DeepSeek
 * Harness, which send every tool's full definition with each request; DSH
 * also keeps its tool list fixed for request caching). Cline sends every
 * tool's definition too and has no `plannotator` agent tool, so its entry is
 * its own, off like Pi's.
 */
export const INBOX_TOOL_DEFAULTS: Readonly<Record<InboxToolHost, boolean>> = {
  "claude-code": AGENT_TOOL_DEFAULTS["claude-code"],
  pi: AGENT_TOOL_DEFAULTS.pi,
  opencode: AGENT_TOOL_DEFAULTS.opencode,
  dsh: AGENT_TOOL_DEFAULTS.dsh,
  cline: false,
  openclaw: false,
  hermes: false,
  amp: false,
};

export const INBOX_TOOL_HOSTS: readonly InboxToolHost[] = ["claude-code", "pi", "opencode", "dsh", "cline", "openclaw", "hermes", "amp"];

/**
 * The hosts that give a session the Inbox reminder (INBOX_REMINDER_TEXT) with
 * the tool. DeepSeek Harness does not yet: it has no hidden-message slot like
 * Pi's, and a context message there shows as the person's own words. Nor does
 * Cline (its plugin has no hidden-message slot either).
 */
export const INBOX_REMINDER_HOSTS: readonly InboxToolHost[] = ["claude-code", "pi", "opencode"];

/** The PLANNOTATOR_INBOX_TOOL override, or undefined when it does not decide. */
export function parseInboxToolEnv(env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const v = env.PLANNOTATOR_INBOX_TOOL?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return undefined;
}

/**
 * An Inbox MCP command (`inboxMcpCommand`, PLANNOTATOR_INBOX_MCP_COMMAND) as it
 * must be: 1 to 4 non-empty strings with no control characters, the first an
 * absolute path. Anything else: null.
 */
export function parseInboxMcpCommand(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 4) return null;
  if (!value.every((word) => typeof word === "string" && word !== "" && !/[\u0000-\u001f\u007f]/.test(word))) return null;
  return isAbsolute(value[0]) ? [...value] : null;
}

/**
 * The PLANNOTATOR_INBOX_MCP_COMMAND override: a JSON array of strings
 * (`["/opt/wrap/bin/inbox", "--sandbox"]`), or one absolute path on its own
 * (`/opt/wrap/bin/inbox`, spaces and all). Unset, empty or invalid: undefined
 * (it does not decide).
 */
export function parseInboxMcpCommandEnv(env: Readonly<Record<string, string | undefined>> = process.env): string[] | undefined {
  const raw = env.PLANNOTATOR_INBOX_MCP_COMMAND?.trim();
  if (!raw) return undefined;
  let value: unknown = [raw];
  if (raw.startsWith("[")) {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const command = parseInboxMcpCommand(value);
  if (!command) warnInvalidInboxMcpCommand("PLANNOTATOR_INBOX_MCP_COMMAND", raw);
  return command ?? undefined;
}

/** Each invalid Inbox MCP command is said once per process, on one line; it is then ignored. */
const warnedInvalidInboxMcpCommands = new Set<string>();
function warnInvalidInboxMcpCommand(source: string, value: unknown): void {
  const shown = (JSON.stringify(value) ?? String(value)).slice(0, 300);
  if (warnedInvalidInboxMcpCommands.has(`${source} ${shown}`)) return;
  warnedInvalidInboxMcpCommands.add(`${source} ${shown}`);
  process.stderr.write(
    `[plannotator] Warning: ignoring ${source} ${shown}: expected a list of 1 to 4 strings whose first is an absolute path${source.startsWith("PLANNOTATOR_") ? ", or one absolute path" : ""}\n`,
  );
}

/**
 * The command that replaces `<this CLI> inbox mcp` in the agents' entries, and
 * where it comes from: PLANNOTATOR_INBOX_MCP_COMMAND → config.inboxMcpCommand.
 * Null: neither is set (or valid), so the Inbox writes its own command.
 */
export function resolveInboxMcpCommand(
  config: PlannotatorConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { command: string[]; source: "env" | "config" } | null {
  const fromEnv = parseInboxMcpCommandEnv(env);
  if (fromEnv) return { command: fromEnv, source: "env" };
  const fromConfig = parseInboxMcpCommand(config.inboxMcpCommand);
  if (!fromConfig && config.inboxMcpCommand !== undefined) warnInvalidInboxMcpCommand("config.json inboxMcpCommand", config.inboxMcpCommand);
  return fromConfig ? { command: fromConfig, source: "config" } : null;
}

/**
 * `inboxTool` with `changes` applied, for saving. Every per-host entry already
 * there is kept, a host this version does not know included (a newer
 * Plannotator's), so saving one switch never drops another's. One boolean for
 * every host becomes that value for each host this version knows.
 */
export function inboxToolWith(
  current: PlannotatorConfig["inboxTool"],
  changes: Partial<Record<InboxToolHost, boolean>>,
): Partial<Record<InboxToolHost, boolean>> {
  // The readers' rule (configuredInboxTool): "true", "1", "false", "0" count too, so they are kept as booleans.
  const next: Record<string, boolean> = {};
  if (current && typeof current === "object" && !Array.isArray(current)) {
    for (const [host, value] of Object.entries(current)) {
      const parsed = parseConfigBoolean(value);
      if (parsed !== undefined) next[host] = parsed;
    }
  } else {
    const shared = parseConfigBoolean(current);
    if (shared !== undefined) for (const host of INBOX_TOOL_HOSTS) next[host] = shared;
  }
  return { ...next, ...changes } as Partial<Record<InboxToolHost, boolean>>;
}

/** config.inboxTool for one host: the shared boolean, the host's own entry, or undefined. */
export function configuredInboxTool(config: PlannotatorConfig, host: InboxToolHost): boolean | undefined {
  const value = config.inboxTool;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return parseConfigBoolean((value as Record<string, unknown>)[host]);
  }
  return parseConfigBoolean(value);
}

/**
 * Resolve whether `host` registers the Inbox tool. Priority (highest wins):
 * PLANNOTATOR_INBOX_TOOL → config.inboxTool (shared or per host) →
 * INBOX_TOOL_DEFAULTS[host]. Hosts call it once per session start, like
 * resolveAgentTool, so a change applies to the next session.
 */
export function resolveInboxTool(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv,
  host: InboxToolHost,
): boolean {
  return parseInboxToolEnv(env) ?? configuredInboxTool(config, host) ?? INBOX_TOOL_DEFAULTS[host];
}

/**
 * config.inboxReminder for any host name: the shared boolean, the host's own
 * entry, or undefined. ZCode's SessionStart hook is not an Inbox tool host but
 * honors the same setting, so it reads the shared or `runtimes.zcode` value
 * through here.
 */
export function configuredInboxReminderForHost(config: PlannotatorConfig, host: string): boolean | undefined {
  const value = config.inboxReminder;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return parseConfigBoolean((value as Record<string, unknown>)[host]);
  }
  return parseConfigBoolean(value);
}

/** config.inboxReminder for one Inbox tool host. */
export function configuredInboxReminder(config: PlannotatorConfig, host: InboxToolHost): boolean | undefined {
  return configuredInboxReminderForHost(config, host);
}

/**
 * Resolve whether a `host` session starts with the Inbox's one-line reminder
 * (INBOX_REMINDER_TEXT): only where that session gets the Inbox tool
 * (resolveInboxTool), then config.inboxReminder (shared or per host), on by
 * default. No env var of its own: PLANNOTATOR_INBOX_TOOL decides it through
 * the tool. Hosts call it once per session start, with the tool.
 */
export function resolveInboxReminder(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv,
  host: InboxToolHost,
  toolOn: boolean = resolveInboxTool(config, env, host),
): boolean {
  // Code review only (inboxAgentWords): no reminder, whatever the person's own switch says.
  return INBOX_REMINDER_HOSTS.includes(host) && toolOn && inboxAgentWords(config).reminder && (configuredInboxReminder(config, host) ?? true);
}

/** The Inbox tool's default in Oh My Pi (resolvePiInboxTool): on. Its own value, not the agent tool's, so either can change alone. */
export const INBOX_TOOL_OMP_DEFAULT = true;

/**
 * Whether the Pi extension registers the Inbox tool, and so polls for the
 * person's replies (the wake), in Pi or in Oh My Pi. Both read `inboxTool.pi`
 * and PLANNOTATOR_INBOX_TOOL exactly as resolveInboxTool does; only the
 * default differs, as the `plannotator` agent tool's does: off on Pi, on in
 * Oh My Pi (INBOX_TOOL_OMP_DEFAULT). The Inbox's connect step installs the extension in OMP with
 * `omp plugin install` and writes no `inboxTool` key for it, since that key
 * is Pi's too (inbox-agents.ts, the "oh-my-pi" agent).
 */
export function resolvePiInboxTool(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv,
  piHost: "pi" | "oh-my-pi",
): boolean {
  return parseInboxToolEnv(env) ?? configuredInboxTool(config, "pi") ?? (piHost === "oh-my-pi" ? INBOX_TOOL_OMP_DEFAULT : INBOX_TOOL_DEFAULTS.pi);
}

/**
 * The Inbox reminder a `host` session starts with, once resolveInboxReminder
 * said it gets one: the person's own text from config.json
 * (`prompts.inbox.runtimes.<host>.reminder`, then `prompts.inbox.reminder`;
 * `plannotator_inbox` in it renamed to `toolName`), else exactly today's line
 * (`inboxReminderText(toolName, { wakes })`). Hosts call it once per session
 * start, with the switch: the line sits in the cached prompt prefix.
 */
export function resolveInboxReminderText(
  config: PlannotatorConfig,
  host: InboxToolHost,
  options: { wakes?: boolean; toolName?: string; rules?: string | null } = {},
): string {
  const rules = options.rules === undefined ? inboxReminderRulesText(config, host) : options.rules;
  return inboxReminderFor(inboxReminderCustomText(config, host), options.toolName ?? INBOX_TOOL_NAME, { wakes: options.wakes, rules });
}

/**
 * The file a host's agent reads the Inbox note from, as the Inbox writes it
 * (`noteTarget` in packages/server/inbox-agent-notes.ts; inbox-note-rules.test.ts
 * keeps the two equal): Claude Code's `rules/plannotator-inbox.md` in its
 * config folder, Pi's first instructions file that exists (it reads one),
 * OpenCode's `AGENTS.md`. Null for any other host.
 */
export function inboxNoteFileOf(host: string, env: Readonly<Record<string, string | undefined>>, homeDir: string): string | null {
  const dir = (name: string): string | null => {
    const value = env[name]?.trim();
    if (!value) return null;
    const path = value === "~" ? homeDir : value.startsWith("~/") ? join(homeDir, value.slice(2)) : value;
    return isAbsolute(path) ? path : null;
  };
  if (host === "claude-code") return join(dir("CLAUDE_CONFIG_DIR") ?? join(homeDir, ".claude"), "rules", "plannotator-inbox.md");
  if (host === "opencode") return join(dir("OPENCODE_CONFIG_DIR") ?? join(dir("XDG_CONFIG_HOME") ?? join(homeDir, ".config"), "opencode"), "AGENTS.md");
  if (host === "pi") {
    const pi = dir("PI_CODING_AGENT_DIR") ?? join(homeDir, ".pi", "agent");
    const names = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];
    return names.map((name) => join(pi, name)).find((path) => existsSync(path)) ?? null;
  }
  return null;
}

/**
 * The rules a host's reminder carries this session: the person's rules
 * (inboxReminderRulesText), or null when the agent's own instructions file
 * already holds the Inbox note with exactly these rules (inboxNoteHoldsRules):
 * the agent reads them there, so they reach it once. Note off, no file, a file
 * Plannotator could not update, an older Inbox that has not written them yet,
 * or a note edited so the rules are gone: the reminder carries them, as before.
 * Read once per session start, with the switch; the file only when there are rules.
 */
export function inboxReminderRulesFor(
  config: PlannotatorConfig,
  host: InboxToolHost,
  place: { env: Readonly<Record<string, string | undefined>>; homeDir: string } = { env: process.env, homeDir: homedir() },
): string | null {
  const rules = inboxReminderRulesText(config, host);
  if (rules === null) return null;
  const file = inboxNoteFileOf(host, place.env, place.homeDir);
  try {
    if (file && inboxNoteHoldsRules(readFileSync(file, "utf8"), rules)) return null;
  } catch {
    // No file, or not readable: the reminder carries them.
  }
  return rules;
}

/** A file's size, time and inode (a key that changes when the file does), or `none`. */
function statKey(path: string | null): string {
  try {
    if (path) {
      const stat = statSync(path);
      return `${path}:${stat.size}:${stat.mtimeMs}:${stat.ino}`;
    }
  } catch {
    // No file.
  }
  return `${path}:none`;
}

/**
 * config.json as it is now, for a process that runs for long: read again only
 * when the file's size, time or inode changed (one stat per call), so a save in
 * Settings reaches it. `initial` is the config the process just loaded. A read
 * that fails (loadConfigOrNull: the file there but unreadable, a save half
 * done) keeps the last good one, and is tried again at the next change.
 */
export function inboxConfigWatch(initial: PlannotatorConfig, path: string = getConfigPath(), read: () => PlannotatorConfig | null = loadConfigOrNull): () => PlannotatorConfig {
  let seen = statKey(path);
  let current = initial;
  return () => {
    const key = statKey(path);
    if (key !== seen) {
      const next = read();
      if (next !== null) {
        seen = key;
        current = next;
      }
    }
    return current;
  };
}

/**
 * inboxReminderRulesFor asked again on every request, for a host that builds
 * its system prompt per request (OpenCode reads its AGENTS.md then): the note
 * file is stat'ed each time and read again only when its path, size or
 * modification time changed, or the rules did, so the answer follows the note
 * and the rules as they change (the person saves new rules, the Inbox writes
 * them into the note, the note is turned off) and costs one stat. `config`: a
 * getter (inboxConfigWatch) for the rules as config.json holds them now, so
 * the note is compared with the current rules, never the ones of the start.
 */
export function inboxReminderRulesWatch(
  config: PlannotatorConfig | (() => PlannotatorConfig),
  host: InboxToolHost,
  place: { env: Readonly<Record<string, string | undefined>>; homeDir: string } = { env: process.env, homeDir: homedir() },
): () => string | null {
  const configNow = typeof config === "function" ? config : () => config;
  let seen: string | null = null;
  let answer: string | null = null;
  return () => {
    const now = configNow();
    const rules = inboxReminderRulesText(now, host);
    if (rules === null) return null;
    const key = `${statKey(inboxNoteFileOf(host, place.env, place.homeDir))}\0${rules}`;
    if (key !== seen) {
      seen = key;
      answer = inboxReminderRulesFor(now, host, place);
    }
    return answer;
  };
}

/**
 * Resolve whether the Plannotator Inbox serves phones (pairing, the device
 * door, the tailnet and Wi-Fi listeners, the relay, Settings' Phones block).
 *
 * Priority (highest wins):
 *   PLANNOTATOR_INBOX_PHONES env var  →  config.inboxPhones  →  default false
 *
 * Env `1` / `true` / `on` turn it on and `0` / `false` / `off` / `disabled`
 * turn it off; an empty or unrecognized value counts as unset. Off until the
 * iPhone app ships: the Inbox then does nothing phone-related at all.
 */
export function resolveInboxPhones(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const v = env.PLANNOTATOR_INBOX_PHONES?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return coerceConfigBoolean(config.inboxPhones, false);
}

const warnedInvalidInboxPublicUrls = new Set<string>();

/**
 * Resolve the address the person set for the links the Plannotator Inbox
 * hands to agents (`inboxAgentBaseUrl` in packages/server/inbox-agent-links.ts
 * puts it first).
 *
 * Priority (highest wins):
 *   PLANNOTATOR_INBOX_PUBLIC_URL env var  →  config.inboxPublicUrl  →  undefined
 *
 * An empty env var turns a config value off. The result always ends in one
 * slash so `#thread=<id>` appends to it. A value that is not an http(s) URL,
 * or carries a query, fragment or credentials, warns once on stderr and
 * resolves to undefined: agents then get the next address in the order.
 */
export function resolveInboxPublicUrl(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const envVal = env.PLANNOTATOR_INBOX_PUBLIC_URL;
  const raw = envVal !== undefined ? envVal : config.inboxPublicUrl;
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (text === "") return undefined;
  const parsed = text.length <= INBOX_PUBLIC_URL_MAX && URL.canParse(text) ? new URL(text) : null;
  if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.search && !parsed.hash && !parsed.username && !parsed.password) {
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}/`;
  }
  if (!warnedInvalidInboxPublicUrls.has(text)) {
    warnedInvalidInboxPublicUrls.add(text);
    process.stderr.write(
      `[plannotator] Warning: invalid Inbox public URL ${JSON.stringify(inboxPublicUrlForLog(text))}: expected an http(s) URL of at most ${INBOX_PUBLIC_URL_MAX} characters with no query, fragment or credentials; agents get the Inbox's own address\n`,
    );
  }
  return undefined;
}

const warnedInvalidInboxPorts = new Set<string>();

/** Ports browsers refuse to open (the Fetch standard's "bad port" list), from 1024 up. */
const BROWSER_BLOCKED_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
/** Ports the Inbox keeps for Plannotator itself: remote sessions' 19432 and the phones' door, 8443 to 8450. */
const INBOX_OWN_PORTS = new Set([19432, 8443, 8444, 8445, 8446, 8447, 8448, 8449, 8450]);

/**
 * The Inbox port the person set: PLANNOTATOR_INBOX_PORT, else config.inboxPort; an empty variable turns the key
 * off. A whole number from 1024 to 65535 that a browser opens and Plannotator does not keep for itself; anything
 * else warns once on stderr, naming why, and counts as unset.
 */
export function resolveInboxPort(config: PlannotatorConfig, env: NodeJS.ProcessEnv = process.env): number | undefined {
  const envVal = env.PLANNOTATOR_INBOX_PORT;
  const raw = envVal !== undefined ? envVal.trim() : config.inboxPort;
  if (raw === undefined || raw === "") return undefined;
  const port = typeof raw === "number" ? raw : /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
  const valid = Number.isInteger(port) && port >= 1024 && port <= 65535;
  const why = !valid ? "expected a whole number from 1024 to 65535"
    : BROWSER_BLOCKED_PORTS.has(port) ? "browsers refuse to open that port"
    : INBOX_OWN_PORTS.has(port) ? "Plannotator keeps that port for itself"
    : null;
  if (!why) return port;
  const text = String(raw).slice(0, 40);
  if (!warnedInvalidInboxPorts.has(text)) {
    warnedInvalidInboxPorts.add(text);
    process.stderr.write(`[plannotator] Warning: Inbox port ${JSON.stringify(text)} is not used: ${why}. The Inbox keeps the port it last used, else a free one.\n`);
  }
  return undefined;
}

/** The longest address `resolveInboxPublicUrl` takes. */
export const INBOX_PUBLIC_URL_MAX = 2048;

/**
 * A refused address as the warning shows it: never its credentials (`user:password@` becomes `***@`, parsed or not),
 * and at most 200 characters.
 */
export function inboxPublicUrlForLog(text: string): string {
  const redacted = text.replace(/^((?:[a-z][a-z0-9+.-]*:)?\/\/)?[^/?#]*@/i, "$1***@");
  return redacted.length > 200 ? `${redacted.slice(0, 200)}…` : redacted;
}

/**
 * The experimental features this build knows: the name PLANNOTATOR_EXPERIMENTAL
 * lists (kebab case) and the key it is saved under in config.json
 * `experimental` (camel case). Small on purpose: a fuller flag registry is a
 * separate piece of work and can grow out of this table.
 */
export const EXPERIMENTAL_FEATURES = {
  grid: "grid",
  swarm: "swarm",
  coordinator: "coordinator",
  "thread-pane": "threadPane",
  super: "super",
  // The Inbox assistant (docs/agent-guides/inbox-assistant.md): Settings → Capabilities → Experimental, this computer's own.
  assistant: "assistant",
  // Local spaces (docs/agent-guides/inbox-spaces.md): hidden, no Settings row; this computer's own.
  spaces: "spaces",
  // A person's clicks in an agent's html block reach its thread and its agent (inbox-artifact-actions.ts, #4904): hidden, no Settings row.
  views: "views",
  // Agents in the cloud on the person's boat and Conductor accounts (docs/agent-guides/inbox-notifications-and-agents.md,
  // "Start agents in the cloud"): on by default, no Settings row; this computer's own.
  "cloud-agents": "cloudAgents",
  // A Claude Code session's subagents under its thread (docs/agent-guides/inbox-subagents.md): hidden, no Settings row;
  // this computer's own.
  subagents: "subagents",
  // Agents rank what waits on the person (docs/agent-guides/inbox-messages.md, "Priority ranking"):
  // hidden, no Settings row, until its screen ships.
  "priority-ranking": "priorityRanking",
} as const;

export type ExperimentalFeature = keyof typeof EXPERIMENTAL_FEATURES;

/** On for everyone; their switch only turns them off. `cloud-agents`: the owner, 2026-12-15, "I want it on for all users"; 2026-12-18, "Turn it on". */
const ON_BY_DEFAULT: ReadonlySet<ExperimentalFeature> = new Set(["cloud-agents"]);

/**
 * What PLANNOTATOR_EXPERIMENTAL says about one feature, or undefined when it
 * says nothing. The variable is a comma list of feature names: a name listed
 * turns that feature on, a name with a leading `-` turns it off (`-grid`);
 * names are trimmed and compared case-insensitively, and unknown names are ignored.
 */
export function parseExperimentalEnv(name: ExperimentalFeature, env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const raw = env.PLANNOTATOR_EXPERIMENTAL;
  if (!raw) return undefined;
  let decided: boolean | undefined;
  for (const part of raw.split(",")) {
    const token = part.trim().toLowerCase();
    if (token === name) decided = true;
    else if (token === `-${name}`) decided = false;
  }
  return decided;
}

/**
 * Whether an experimental feature is on.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_EXPERIMENTAL (comma list)  →  config.experimental.<key>  →  default false (`ON_BY_DEFAULT`: true)
 */
export function resolveExperimental(
  config: PlannotatorConfig,
  name: ExperimentalFeature,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const fromEnv = parseExperimentalEnv(name, env);
  if (fromEnv !== undefined) return fromEnv;
  return savedExperimental(config, name) ?? ON_BY_DEFAULT.has(name);
}

/** The person's saved choice for an experimental feature (config.json `experimental`), or undefined at its default. */
export function savedExperimental(config: PlannotatorConfig, name: ExperimentalFeature): boolean | undefined {
  const saved = config.experimental;
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return undefined;
  return parseConfigBoolean((saved as Record<string, unknown>)[EXPERIMENTAL_FEATURES[name]]);
}

/**
 * Whether PLANNOTATOR_EXPERIMENTAL turns Decision mode off: its documented "minus" form (`-decision-mode`, any case,
 * anywhere in the comma list) still does, now that the feature left Experimental. Any other mention of it (the plain
 * `decision-mode`) is ignored, without error: it is on by default.
 */
export function inboxDecisionModeEnvOff(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.PLANNOTATOR_EXPERIMENTAL;
  return !!raw && raw.split(",").some((part) => part.trim().toLowerCase() === "-decision-mode");
}

/**
 * Whether the Inbox's Decision mode is on: off when PLANNOTATOR_EXPERIMENTAL says `-decision-mode`; else config.json
 * `inboxDecisionMode` when it is a boolean; else the old experimental switch (`experimental.decisionMode`), so a
 * choice made there is kept (false stays off, true stays on); else on.
 */
export function inboxDecisionModeOn(config: PlannotatorConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  if (inboxDecisionModeEnvOff(env)) return false;
  const saved = parseConfigBoolean(config.inboxDecisionMode);
  if (saved !== undefined) return saved;
  const old = config.experimental;
  const legacy = old && typeof old === "object" && !Array.isArray(old) ? parseConfigBoolean((old as Record<string, unknown>).decisionMode) : undefined;
  return legacy ?? true;
}

/** The PLANNOTATOR_INBOX_TAILSCALE override, or undefined when it does not decide. */
export function parseInboxTailscaleEnv(env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const v = env.PLANNOTATOR_INBOX_TAILSCALE?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return undefined;
}

export type InboxTailscaleSource = "flag" | "env" | "config" | "default";

/**
 * Resolve whether the Plannotator Inbox publishes itself over the tailnet.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_INBOX_TAILSCALE  →  `plannotator inbox --tailscale` (this run,
 *   also the control route)  →  config.inboxTailscale  →  default false
 *
 * The env var is a hard switch: `0` / `false` / `off` / `disabled` keeps it
 * off even against the flag, `1` / `true` / `on` keeps it on; an empty or
 * unrecognized value counts as unset. The flag only turns it on.
 */
export function resolveInboxTailscale(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
  flag = false,
): { on: boolean; source: InboxTailscaleSource } {
  const fromEnv = parseInboxTailscaleEnv(env);
  if (fromEnv !== undefined) return { on: fromEnv, source: "env" };
  if (flag) return { on: true, source: "flag" };
  const fromConfig = parseConfigBoolean(config.inboxTailscale);
  if (fromConfig !== undefined) return { on: fromConfig, source: "config" };
  return { on: false, source: "default" };
}

export type SessionTailscaleSource = "flag" | "env" | "config" | "default";

/**
 * Resolve whether a review / annotate / annotate-last session is published
 * over the tailnet (the per-session `--tailscale` transport, not the Inbox's).
 *
 * Priority (highest wins):
 *   `--tailscale`  →  PLANNOTATOR_TAILSCALE  →  config.tailscale  →  default false
 *
 * The flag only turns it on. The env var takes the same words as
 * PLANNOTATOR_INBOX_TAILSCALE: `1` / `true` / `on` turn it on, `0` / `false` /
 * `off` / `disabled` keep it off against the config key (a one-run opt-out);
 * an empty or unrecognized value counts as unset.
 */
export function resolveSessionTailscale(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
  flag = false,
): { on: boolean; source: SessionTailscaleSource } {
  if (flag) return { on: true, source: "flag" };
  const v = env.PLANNOTATOR_TAILSCALE?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return { on: true, source: "env" };
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return { on: false, source: "env" };
  const fromConfig = parseConfigBoolean(config.tailscale);
  if (fromConfig !== undefined) return { on: fromConfig, source: "config" };
  return { on: false, source: "default" };
}

/**
 * How to run one session without the tailnet, worded for what turned it on:
 * dropping the flag does nothing when the env var or config key decided.
 */
export function sessionTailscaleOptOut(source: SessionTailscaleSource): string {
  return source === "flag"
    ? "run the same command without --tailscale"
    : source === "env"
      ? "run the same command with PLANNOTATOR_TAILSCALE unset or set to 0"
      : "run the same command with PLANNOTATOR_TAILSCALE=0 (config.json's \"tailscale\" key turned it on)";
}

/**
 * config.inboxTailscaleAllow, normalized: trimmed, lower-cased (logins are
 * compared case-insensitively), deduplicated. Entries that are not strings,
 * are empty, or carry whitespace or control characters are dropped: a login
 * is one token.
 */
export function resolveInboxTailscaleAllow(config: PlannotatorConfig): string[] {
  const value = config.inboxTailscaleAllow;
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const login = entry.trim().toLowerCase();
    if (login === "" || /[\s\u0000-\u001f\u007f]/.test(login) || out.includes(login)) continue;
    out.push(login);
  }
  return out;
}

/**
 * After a POST /api/config saveConfig: whether an `agentTool` change did NOT
 * reach config.json. saveConfig logs a write failure and returns normally, so
 * the handlers check the file and answer 500 instead of `ok`: the one-time
 * "turn the tool on" offer and the Settings switch then report that nothing
 * changed rather than promising the tool in the next session.
 */
export function agentToolSaveFailed(toSave: { agentTool?: unknown }): boolean {
  if (typeof toSave.agentTool !== "boolean") return false;
  return parseConfigBoolean(loadConfig().agentTool) !== toSave.agentTool;
}

/** The PLANNOTATOR_AUTO_UPDATE override, or undefined when it does not decide. */
export function parseAutoUpdateEnv(env: NodeJS.ProcessEnv = process.env): boolean | undefined {
  const v = env.PLANNOTATOR_AUTO_UPDATE?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off" || v === "disabled") return false;
  return undefined;
}

// --- Managed settings (#4804) -------------------------------------------------
//
// An organization's values for the settings that control calls out of the
// computer, in a file only an administrator can write. Each resolver below asks
// it first: a managed value wins over the environment, config.json, a CLI flag
// and the Settings page. The words a locked setting shows a person:
// packages/core/managed-settings.ts.
//
// Example file, and what each key locks:
//
//   {
//     "share": "disabled",                           // every share link, Guided Review links included (PLANNOTATOR_SHARE)
//     "shareUrl": "https://share.example.com",       // the share portal (PLANNOTATOR_SHARE_URL)
//     "pasteUrl": "https://paste.example.com",       // the paste service short links use (PLANNOTATOR_PASTE_URL)
//     "guideShareUrl": "https://guides.example.com", // the Guided Review host (PLANNOTATOR_GUIDE_SHARE_URL)
//     "telemetry": false,                            // the daily ping and usage totals (NO_ANON_PING, DO_NOT_TRACK)
//     "jina": false                                  // Jina Reader for URL annotation (PLANNOTATOR_JINA)
//   }

export interface ManagedSettings {
  share?: "disabled" | "enabled";
  shareUrl?: string;
  pasteUrl?: string;
  guideShareUrl?: string;
  /** Only `false` can be managed: an organization can turn the anonymous ping and usage totals off, never on. */
  telemetry?: false;
  jina?: boolean;
  /** The company's own server: share, paste, guides, relay, sign-in, feedback and updates go to it, and every other connection of ours is off. */
  server?: string;
  /** Only `true` can be managed: nothing of ours and no third party is contacted; sharing stays off unless a share and paste address is given. */
  offline?: true;
  /** Set by `withManagedImplications` only, never read from the file: Guided Review sharing is off (no `guideShareUrl`, or `share: "disabled"`). */
  guideShare?: "disabled";
}

/**
 * Parse the managed settings file. Never throws: invalid JSON, a value of the
 * wrong type or an unknown key is left out and named in `problems`, for one
 * warning, and what is valid still applies.
 *
 *   '{"share":"disabled","jina":false}'  → { settings: { share: "disabled", jina: false }, problems: [] }
 *   '{"telemetry":true,"theme":"dark"}'  → { settings: {}, problems: ['"telemetry" can only be false', 'unknown key "theme"'] }
 *   'not json'                           → { settings: {}, problems: ["not valid JSON"] }
 */
export function parseManagedSettings(text: string): { settings: ManagedSettings; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { settings: {}, problems: ["not valid JSON"] };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { settings: {}, problems: ["not a JSON object"] };

  const settings: ManagedSettings = {};
  const problems: string[] = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    switch (key) {
      case "share":
        if (value === "disabled" || value === "enabled") settings.share = value;
        else problems.push('"share" must be "disabled" or "enabled"');
        break;
      case "shareUrl":
      case "pasteUrl":
      case "guideShareUrl": {
        // The same rules as PLANNOTATOR_GUIDE_SHARE_URL: http(s), no credentials, query or fragment.
        const url = typeof value === "string" ? normalizeGuideShareUrl(value) : null;
        if (url) settings[key] = url;
        else problems.push(`"${key}" must be an http(s) URL`);
        break;
      }
      case "telemetry":
        if (value === false) settings.telemetry = false;
        else problems.push('"telemetry" can only be false');
        break;
      case "jina":
        if (typeof value === "boolean") settings.jina = value;
        else problems.push('"jina" must be true or false');
        break;
      case "server": {
        const url = typeof value === "string" ? normalizeGuideShareUrl(value) : null;
        if (url) settings.server = url;
        else problems.push('"server" must be an http(s) URL');
        break;
      }
      case "offline":
        if (value === true) settings.offline = true;
        else problems.push('"offline" can only be true');
        break;
      default:
        problems.push(`unknown key ${JSON.stringify(key)}`);
    }
  }
  return { settings, problems };
}

/**
 * Where the managed settings file lives on each platform, in a folder only an
 * administrator can write. Windows follows `%ProgramData%` (normally
 * `C:\\ProgramData`), so a Windows installed on another drive finds it there,
 * and also reads the fixed `C:\\ProgramData` file when the variable points
 * elsewhere, so changing the variable cannot hide a deployed file.
 */
export function managedSettingsPaths(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === "darwin") return ["/Library/Application Support/Plannotator/managed-settings.json"];
  if (platform !== "win32") return ["/etc/plannotator/managed-settings.json"];
  const fixed = "C:\\ProgramData\\Plannotator\\managed-settings.json";
  // Unset only in a stripped environment: Windows always sets it.
  const fromEnv = `${(env.ProgramData || "C:\\ProgramData").replace(/\\+$/, "")}\\Plannotator\\managed-settings.json`;
  return fromEnv.toLowerCase() === fixed.toLowerCase() ? [fixed] : [fromEnv, fixed];
}

/** Larger than this, the file locks nothing: no real managed file comes close. */
export const MANAGED_SETTINGS_MAX_BYTES = 64 * 1024;

/**
 * On Windows any user can create files under `C:\\ProgramData`, so a file
 * there may have been planted rather than deployed: only the values that turn
 * something off are honoured. The addresses, `share: "enabled"` and
 * `jina: true` are left out and named in `problems`.
 */
function onlyTurningOff(settings: ManagedSettings, problems: string[]): ManagedSettings {
  const kept: ManagedSettings = {};
  if (settings.share === "disabled") kept.share = "disabled";
  else if (settings.share !== undefined) problems.push('"share": "enabled" is not honoured on Windows');
  if (settings.telemetry === false) kept.telemetry = false;
  if (settings.jina === false) kept.jina = false;
  else if (settings.jina !== undefined) problems.push('"jina": true is not honoured on Windows');
  if (settings.offline) kept.offline = true;
  for (const key of ["shareUrl", "pasteUrl", "guideShareUrl", "server"] as const) {
    if (settings[key] !== undefined) problems.push(`"${key}" is not honoured on Windows`);
  }
  return kept;
}

/**
 * The file's text: UTF-8 with or without a byte-order mark, or UTF-16 with
 * one. Windows PowerShell 5.1 writes both marked forms.
 */
export function decodeManagedSettings(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const body = Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2)));
    return body.swap16().toString("utf16le");
  }
  return bytes.toString("utf-8").replace(/^\uFEFF/, "");
}

/**
 * Read the managed settings files at `paths`, each warning once on stderr when
 * it is unreadable, too large or partly ignored; a missing file is silent. On
 * Windows only the values that turn something off apply, from every file, so
 * after that filter the files can simply be combined: a later file wins only
 * on a key both set, and there both hold the same "off" value. Also on
 * Windows, a file that is there but cannot be read turns off everything that
 * can be turned off, so holding it open cannot lift the lock.
 */
export function readManagedSettings(
  paths: string[],
  platform: NodeJS.Platform,
  read: (path: string) => Buffer = (path) => readFileSync(path),
): ManagedSettings {
  const combined: ManagedSettings = {};
  for (const path of paths) {
    try {
      if (statSync(path).size > MANAGED_SETTINGS_MAX_BYTES) {
        process.stderr.write(`[plannotator] Warning: managed settings ${path} is larger than 64 KB; nothing in it is locked\n`);
        continue;
      }
      const parsed = parseManagedSettings(decodeManagedSettings(read(path)));
      const settings = platform === "win32" ? onlyTurningOff(parsed.settings, parsed.problems) : parsed.settings;
      if (parsed.problems.length > 0) {
        process.stderr.write(`[plannotator] Warning: managed settings ${path}: ignored ${parsed.problems.join("; ")}\n`);
      }
      Object.assign(combined, settings);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      const reason = code ?? String(err);
      if (platform === "win32") {
        Object.assign(combined, { share: "disabled", telemetry: false, jina: false, offline: true } satisfies ManagedSettings);
        process.stderr.write(`[plannotator] Warning: could not read managed settings ${path} (${reason}); sharing, telemetry and Jina Reader are turned off\n`);
      } else {
        process.stderr.write(`[plannotator] Warning: could not read managed settings ${path} (${reason}); nothing in it is locked\n`);
      }
    }
  }
  return withManagedImplications(combined);
}

/**
 * What `server` and `offline` imply for the keys that already exist, so every
 * resolver below and in the OpenCode plugin and Pi extension reads one answer.
 * The company's server serves sign-in, the Inbox and release files, not share,
 * paste or guide hosting, so those are off unless the file names an address:
 * plan sharing needs both `shareUrl` and `pasteUrl` (a short link would
 * otherwise go to the default paste service), Guided Review sharing needs
 * `guideShareUrl`. An explicit `share: "disabled"` turns both off.
 */
export function withManagedImplications(settings: ManagedSettings): ManagedSettings {
  const out: ManagedSettings = { ...settings };
  if (!out.server && !out.offline) return out;
  out.telemetry = false;
  out.jina ??= false;
  if (out.share === "disabled" || !out.guideShareUrl) out.guideShare = "disabled";
  if (out.share === undefined && !(out.shareUrl && out.pasteUrl)) out.share = "disabled";
  return out;
}

/** Whether the managed settings say this computer contacts nothing of ours: `server` or `offline` is set. */
export function managedOffline(settings: ManagedSettings = loadManagedSettings()): boolean {
  return settings.offline === true || settings.server !== undefined;
}

/** The company server's address from the managed settings, or null. */
export function managedServer(settings: ManagedSettings = loadManagedSettings()): string | null {
  return settings.server ?? null;
}

/**
 * Where each service lives under the company's `server`. A guess until the rebuilt server's routes are named:
 * this table is the one place to change (environment.md, "Managed settings").
 */
export const MANAGED_SERVER_ROUTES = {
  latestRelease: "/releases/latest",
  releaseDownload: "/releases/download",
  releasePage: (version: string) => `/releases/tag/v${version}`,
  installSh: "/install.sh",
  installPs1: "/install.ps1",
} as const;

/**
 * The environment the managed settings imply for the switches that are read
 * from it (update check, install script, release downloads, launch switch,
 * icon sets, relay, sign-in, feedback). Applied over the real environment at
 * startup (`applyManagedEnv`), so a person's own value cannot undo it and every
 * child process inherits it. Empty when nothing is managed.
 */
export function managedEnvAssignments(settings: ManagedSettings, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (!managedOffline(settings)) return {};
  const env: Record<string, string> = {
    PLANNOTATOR_LAUNCH_URL: "off",
    PLANNOTATOR_ICON_SETS_URL: "off",
    PLANNOTATOR_UPDATE_CHECK: "0",
    PLANNOTATOR_AUTO_UPDATE: "0",
  };
  const server = settings.server;
  env.PLANNOTATOR_RELAY_URL = "off";
  env.PLANNOTATOR_FEEDBACK_URL = "off";
  if (!server) return { ...env, PLANNOTATOR_ACCOUNT_URL: "off" };
  const secure = server.startsWith("https:") || /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(server);
  if (secure) {
    env.PLANNOTATOR_UPDATE_CHECK = "1";
    env.PLANNOTATOR_UPDATE_API_URL = `${server}${MANAGED_SERVER_ROUTES.latestRelease}`;
    env.PLANNOTATOR_RELEASE_DOWNLOAD_URL = `${server}${MANAGED_SERVER_ROUTES.releaseDownload}`;
    env.PLANNOTATOR_INSTALL_SCRIPT_URL = `${server}${platform === "win32" ? MANAGED_SERVER_ROUTES.installPs1 : MANAGED_SERVER_ROUTES.installSh}`;
    delete env.PLANNOTATOR_AUTO_UPDATE;
  }
  env.PLANNOTATOR_ACCOUNT_URL = server;
  return env;
}

/** Put the managed settings' environment over `env` (default: this process's). A no-op without a managed file. */
export function applyManagedEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const [key, value] of Object.entries(managedEnvAssignments(loadManagedSettings()))) env[key] = value;
}

/**
 * The test seam, on globalThis so the Pi extension's vendored copy of this
 * module shares it: the test preload points it at a missing file, so no test
 * reads the real system path, and a test points it at its own file.
 */
const MANAGED_SETTINGS_TEST_KEY = Symbol.for("plannotator.managedSettings.test");
type ManagedSettingsTestState = { path?: string; platform?: NodeJS.Platform; cache?: ManagedSettings };
function managedSettingsState(): ManagedSettingsTestState {
  const g = globalThis as unknown as Record<symbol, ManagedSettingsTestState | undefined>;
  return (g[MANAGED_SETTINGS_TEST_KEY] ??= {});
}

/**
 * Tests only: read managed settings from `path` (null: the platform's paths) as `platform` would (default: this
 * one), and forget what was read. Returns the path it replaces, for the test to put back.
 */
export function __setManagedSettingsPathForTest(path: string | null, platform?: NodeJS.Platform): string | null {
  const state = managedSettingsState();
  const previous = state.path ?? null;
  if (path === null) delete state.path;
  else state.path = path;
  if (platform) state.platform = platform;
  else delete state.platform;
  delete state.cache;
  return previous;
}

/**
 * The managed settings, read once per process: a change takes effect at the
 * next start. No file is the usual case and locks nothing, silently. Invalid
 * JSON locks nothing either, nor does an unreadable file except on Windows
 * (see readManagedSettings), and a value of the
 * wrong type or an unknown key is ignored while the rest applies; each of those
 * warns once on stderr. A broken file never stops Plannotator from starting.
 */
export function loadManagedSettings(): ManagedSettings {
  const state = managedSettingsState();
  state.cache ??= readManagedSettings(state.path ? [state.path] : managedSettingsPaths(), state.platform ?? process.platform);
  return state.cache;
}

/**
 * Resolve whether URL annotation goes through Jina Reader.
 *
 * Priority (highest wins):
 *   managed `jina`  →  --no-jina CLI flag  →  PLANNOTATOR_JINA env var  →  config.jina  →  default true
 */
export function resolveUseJina(cliNoJina: boolean, config: PlannotatorConfig): boolean {
  const managed = loadManagedSettings().jina;
  if (managed !== undefined) return managed;

  // CLI flag
  if (cliNoJina) return false;

  // Environment variable
  const envVal = process.env.PLANNOTATOR_JINA;
  if (envVal !== undefined) {
    return envVal === "1" || envVal.toLowerCase() === "true";
  }

  // Config file (default: enabled)
  return coerceConfigBoolean(config.jina, true);
}

/**
 * Resolve whether URL sharing is enabled.
 *
 * Priority (highest wins):
 *   managed `share`  →  `requested` (a host's own share setting, e.g. OpenCode's)  →  PLANNOTATOR_SHARE env var  →  config.share  →  default true
 */
export function resolveSharingEnabled(config: PlannotatorConfig, env: NodeJS.ProcessEnv = process.env, requested?: boolean): boolean {
  const managed = loadManagedSettings().share;
  if (managed !== undefined) return managed !== "disabled";
  if (requested !== undefined) return requested;
  const envVal = env.PLANNOTATOR_SHARE;
  if (envVal !== undefined) return envVal !== "disabled";
  if (config.share !== undefined) return config.share !== "disabled";
  return true;
}

/**
 * Resolve the share portal's base URL, or undefined for the default
 * (share.plannotator.ai).
 *
 * Priority (highest wins):
 *   managed `shareUrl`  →  `requested` (passed by a host or a bridge)  →  PLANNOTATOR_SHARE_URL env var
 */
export function resolveShareBaseUrl(requested?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return loadManagedSettings().shareUrl ?? (requested || env.PLANNOTATOR_SHARE_URL || undefined);
}

/**
 * Resolve the paste service short links are stored on, or undefined for the
 * default.
 *
 * Priority (highest wins):
 *   managed `pasteUrl`  →  `requested` (passed by a host or a bridge)  →  PLANNOTATOR_PASTE_URL env var
 */
export function resolvePasteApiUrl(requested?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return loadManagedSettings().pasteUrl ?? (requested || env.PLANNOTATOR_PASTE_URL || undefined);
}

/** Whether Guided Review sharing is on: the managed settings' own answer for guides, else `resolveSharingEnabled`. */
export function resolveGuideSharingEnabled(config: PlannotatorConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  const managed = loadManagedSettings();
  if (managed.guideShare === "disabled") return false;
  if (managed.guideShareUrl) return true;
  return resolveSharingEnabled(config, env);
}

/** Where shared Guided Reviews are uploaded by default (guide share hosting contract, §7). */
export const DEFAULT_GUIDE_SHARE_URL = "https://guides.show";

/**
 * Validate and normalize a guide share service URL: http(s) only, credentials,
 * query and fragment dropped, trailing slashes trimmed so callers can append
 * `/api/g`. Null when the value must not be used.
 */
export function normalizeGuideShareUrl(input: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const path = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.protocol}//${parsed.host}${path}`;
}

const warnedInvalidGuideShareUrls = new Set<string>();

/**
 * Resolve the guide host that guide share links are created on.
 *
 * Priority (highest wins):
 *   managed `guideShareUrl`  →  PLANNOTATOR_GUIDE_SHARE_URL env var  →  config.guideShareUrl  →  https://guides.show
 *
 * An empty (but set) env var counts as unset. A value that is not an http(s)
 * URL warns once per value on stderr and falls back to the default: a share
 * setting must never break a server launch or a CLI run. Whether sharing is
 * allowed at all is a separate question (`resolveSharingEnabled`).
 */
export function resolveGuideShareUrl(config: PlannotatorConfig, env: NodeJS.ProcessEnv = process.env): string {
  const managed = loadManagedSettings().guideShareUrl;
  if (managed) return managed;
  const envVal = env.PLANNOTATOR_GUIDE_SHARE_URL;
  const raw = envVal !== undefined && envVal.trim() !== "" ? envVal : config.guideShareUrl;
  if (typeof raw !== "string" || raw.trim() === "") return DEFAULT_GUIDE_SHARE_URL;
  const normalized = normalizeGuideShareUrl(raw);
  if (normalized) return normalized;
  if (!warnedInvalidGuideShareUrls.has(raw)) {
    warnedInvalidGuideShareUrls.add(raw);
    process.stderr.write(
      `[plannotator] Warning: invalid guide share URL ${JSON.stringify(raw)} — expected an http(s) URL; using ${DEFAULT_GUIDE_SHARE_URL}\n`,
    );
  }
  return DEFAULT_GUIDE_SHARE_URL;
}

/** Validate a public reverse-proxy URL as an HTTP(S) origin without a path. */
export function isValidPublicUrl(value: string): boolean {
  const publicUrl = value.trim();
  if (!/^https?:\/\/[^\s/?#\\]+\/?$/i.test(publicUrl) || !URL.canParse(publicUrl)) {
    return false;
  }
  const url = new URL(publicUrl);
  return (url.protocol === "http:" || url.protocol === "https:")
    && url.username === ""
    && url.password === ""
    && (url.pathname === "" || url.pathname === "/")
    && url.search === ""
    && url.hash === "";
}

const warnedInvalidPublicUrls = new Set<string>();

/**
 * Resolve the full public origin advertised for a reverse-proxied remote session.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_PUBLIC_URL env var  →  config.publicUrl  →  undefined
 *
 * Valid values are normalized to an origin, so a trailing slash and default
 * port do not leak into the displayed link. Invalid values warn once and fall
 * back to urlHost or localhost at the caller.
 */
export function resolvePublicUrl(config: PlannotatorConfig): string | undefined {
  const envVal = process.env.PLANNOTATOR_PUBLIC_URL;
  const raw = envVal !== undefined ? envVal : config.publicUrl;
  if (typeof raw !== "string") return undefined;
  const publicUrl = raw.trim();
  if (publicUrl === "") return undefined;
  if (isValidPublicUrl(publicUrl)) return new URL(publicUrl).origin;
  if (!warnedInvalidPublicUrls.has(publicUrl)) {
    warnedInvalidPublicUrls.add(publicUrl);
    process.stderr.write(
      `[plannotator] Warning: invalid public URL ${JSON.stringify(publicUrl)} — expected an HTTP(S) origin with no credentials, path, query, or fragment; using the advertised host or localhost\n`,
    );
  }
  return undefined;
}

// Bare hostname or IPv4: letters/digits/dots/hyphens, no leading/trailing
// dot or hyphen. Covers MagicDNS names ("my-machine.tailnet.ts.net").
const URL_HOST_HOSTNAME_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;
// Bracketed IPv6 literal, e.g. [fd7a::1]; dots allow IPv4-mapped forms.
const URL_HOST_IPV6_RE = /^\[[0-9A-Fa-f:.]+\]$/;

/**
 * Validate a display host for advertised URLs. Host only: anything carrying a
 * scheme, path, query, credentials, whitespace, or a port (":" outside IPv6
 * brackets — the runtime-chosen port is always appended) is rejected.
 */
export function isValidUrlHost(host: string): boolean {
  return URL_HOST_HOSTNAME_RE.test(host) || URL_HOST_IPV6_RE.test(host);
}

const warnedInvalidUrlHosts = new Set<string>();

/**
 * Resolve the display-only hostname used in advertised session URLs.
 * Returns undefined when unset (callers advertise localhost). An empty (but
 * set) env var suppresses the config key. Local sessions accept localhost
 * names only; remote sessions accept any valid host (see buildAdvertisedUrl).
 *
 * Priority (highest wins):
 *   PLANNOTATOR_URL_HOST env var  →  config.urlHost  →  undefined
 *
 * An invalid value warns once per value on stderr and falls back to
 * localhost — a display setting must never crash a server launch. The echoed
 * value is JSON-encoded so an embedded newline cannot forge extra stderr
 * lines (hosts surface "Plannotator session ready" lines as clickable links).
 *
 * The sentinel "auto" is returned verbatim (it matches the hostname shape);
 * the advertised-URL layer resolves it via Tailscale detection
 * (packages/server/remote.ts and the Pi network.ts mirror).
 */
export function resolveUrlHost(config: PlannotatorConfig): string | undefined {
  const envVal = process.env.PLANNOTATOR_URL_HOST;
  const raw = envVal !== undefined ? envVal : config.urlHost;
  if (typeof raw !== "string") return undefined;
  const host = raw.trim();
  if (host === "") return undefined;
  if (isValidUrlHost(host)) return host;
  if (!warnedInvalidUrlHosts.has(host)) {
    warnedInvalidUrlHosts.add(host);
    process.stderr.write(
      `[plannotator] Warning: invalid advertised URL host ${JSON.stringify(host)} — expected a bare hostname, IPv4, or bracketed IPv6 (no scheme, port, or path); using localhost\n`,
    );
  }
  return undefined;
}

/**
 * The localhost subdomain sessions are advertised at (#2184), lower-cased, or
 * undefined when the resolved url host is unset or anything else (`localhost`,
 * a tailnet name, an IP). The one subdomain the loopback Host checks accept
 * besides the plain loopback names (isLoopbackHostHeader's `localName`).
 */
export function resolveLocalUrlHostname(config: PlannotatorConfig): string | undefined {
  const host = resolveUrlHost(config);
  return host !== undefined && isLocalhostSubdomain(host) ? host.toLowerCase() : undefined;
}

/** The name Settings' "Open Plannotator at plannotator.localhost" switch writes as `urlHost`. */
export const ISOLATED_COOKIE_HOST = "plannotator.localhost";

/**
 * The cookie switch as Settings shows it: `on` is the effective value
 * (config.json, or PLANNOTATOR_URL_HOST when set). `env` is the env var's
 * value when it is set (empty included, which hides config.json's), and
 * locks the switch. `urlHost` is config.json's `urlHost` when it holds
 * anything other than ISOLATED_COOKIE_HOST (a tailnet name, `auto`, an IP):
 * the switch is locked and never writes over it.
 */
export interface CookieHostState {
  on: boolean;
  env?: string;
  urlHost?: string;
}

function otherConfigUrlHost(config: PlannotatorConfig): string | undefined {
  const raw = (config as Record<string, unknown>).urlHost;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") return JSON.stringify(raw);
  const host = raw.trim();
  if (host === "" || host.toLowerCase() === ISOLATED_COOKIE_HOST) return undefined;
  return host;
}

export function cookieHostState(config: PlannotatorConfig = loadConfig(), env: NodeJS.ProcessEnv = process.env): CookieHostState {
  const envValue = env.PLANNOTATOR_URL_HOST;
  if (envValue !== undefined) return { on: envValue.trim().toLowerCase() === ISOLATED_COOKIE_HOST, env: envValue };
  const urlHost = otherConfigUrlHost(config);
  if (urlHost !== undefined) return { on: false, urlHost };
  const raw = config.urlHost;
  return { on: typeof raw === "string" && raw.trim().toLowerCase() === ISOLATED_COOKIE_HOST };
}

export type CookieHostSaveOutcome = "saved" | "env" | "url_host" | "failed";

/**
 * Turn the cookie switch on (write `urlHost: "plannotator.localhost"`) or off
 * (remove `urlHost`). Refused while PLANNOTATOR_URL_HOST is set (`env`) and
 * when config.json holds another `urlHost` (`url_host`), which is checked
 * under the config lock, so a value written meanwhile is never replaced.
 */
export function saveCookieHost(on: boolean, env: NodeJS.ProcessEnv = process.env): { outcome: CookieHostSaveOutcome; state: CookieHostState } {
  if (env.PLANNOTATOR_URL_HOST !== undefined) return { outcome: "env", state: cookieHostState(loadConfig(), env) };
  let lockPath: string | null = null;
  let locked = false;
  let outcome: CookieHostSaveOutcome = "failed";
  try {
    mkdirSync(getConfigDir(), { recursive: true });
    lockPath = getConfigLockPath();
    locked = acquireConfigLock(lockPath);
    const read = readConfigForSave(getConfigPath());
    if (!read.ok) {
      process.stderr.write(`[plannotator] Warning: not saving config.json because ${read.reason}; the settings in it are kept.\n`);
    } else if (otherConfigUrlHost(read.config) !== undefined) {
      outcome = "url_host";
    } else {
      const next: Record<string, unknown> = { ...read.config };
      if (on) next.urlHost = ISOLATED_COOKIE_HOST;
      else delete next.urlHost;
      writeConfigAtomic(getConfigPath(), JSON.stringify(next, null, 2) + "\n");
      outcome = "saved";
    }
  } catch (e) {
    process.stderr.write(`[plannotator] Warning: failed to write config.json: ${e}\n`);
  } finally {
    if (locked && lockPath) releaseConfigLock(lockPath);
  }
  return { outcome, state: cookieHostState(loadConfig(), env) };
}

/**
 * `cookieHost` on POST /api/config (plan, review and annotate servers, both
 * runtimes): undefined when the body does not name it, else the answer.
 * `exposed` (remote mode, a `--tailscale` session) refuses it: the switch is
 * for the browser on this computer, and those sessions do not advertise it.
 */
export function cookieHostConfigWrite(value: unknown, exposed: boolean): { status: number; body: Record<string, unknown> } | undefined {
  if (value === undefined) return undefined;
  if (exposed) return { status: 403, body: { error: "This setting can be changed only on this computer.", code: "cookie_host_local_only" } };
  if (typeof value !== "boolean") return { status: 400, body: { error: "cookieHost: must be a boolean." } };
  const { outcome, state } = saveCookieHost(value);
  if (outcome === "saved") return { status: 200, body: { ok: true, cookieHost: state } };
  if (outcome === "env") return { status: 409, body: { error: "PLANNOTATOR_URL_HOST decides this setting.", code: "cookie_host_env_decides", cookieHost: state } };
  if (outcome === "url_host") return { status: 409, body: { error: "config.json already sets urlHost; it is not replaced.", code: "cookie_host_url_host_in_use", cookieHost: state } };
  return { status: 500, body: { error: "config.json could not be saved; nothing changed.", cookieHost: state } };
}

/**
 * Resolve whether Plannotator-managed AI features are enabled.
 *
 * Set PLANNOTATOR_AI=disabled to prevent provider runtime initialization and
 * hide the corresponding UI. External agents may still open Plannotator as a
 * review surface and submit annotations through the external annotation API.
 */
export function resolveAIEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.PLANNOTATOR_AI?.toLowerCase() !== "disabled";
}

/**
 * Resolve whether Cursor review jobs pass `--sandbox enabled` to the `agent` CLI.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_CURSOR_SANDBOX env var  →  config.cursorSandbox  →  default true
 *
 * Env values `0` / `false` / `disabled` turn the flag off (the pair is omitted
 * from the argv, deferring to the user's own Cursor Agent configuration);
 * anything else — including `1` / `true` / `enabled` — keeps the default.
 */
export function resolveCursorSandbox(config: PlannotatorConfig): boolean {
  const envVal = process.env.PLANNOTATOR_CURSOR_SANDBOX;
  if (envVal !== undefined) {
    const v = envVal.toLowerCase();
    return v !== "0" && v !== "false" && v !== "disabled";
  }
  return coerceConfigBoolean(config.cursorSandbox, true);
}

/**
 * Resolve whether Claude Code review jobs defer to the user's own Claude Code
 * sandbox setting (true) or run with the sandbox turned off for the job (false).
 *
 * Priority (highest wins):
 *   PLANNOTATOR_CLAUDE_SANDBOX env var  →  config.claudeSandbox  →  default true
 *
 * Env values `0` / `false` / `disabled` turn it off; anything else keeps the
 * default. See `claudeSandbox` on PlannotatorConfig for why (#1627).
 */
export function resolveClaudeSandbox(config: PlannotatorConfig): boolean {
  const envVal = process.env.PLANNOTATOR_CLAUDE_SANDBOX;
  if (envVal !== undefined) {
    const v = envVal.toLowerCase();
    return v !== "0" && v !== "false" && v !== "disabled";
  }
  return coerceConfigBoolean(config.claudeSandbox, true);
}

/**
 * Resolve whether code review may query the git remote (issue #1553).
 *
 * Priority (highest wins):
 *   `review --no-git-remote-check`  →  PLANNOTATOR_GIT_REMOTE_CHECK env var
 *   →  config.gitRemoteCheck  →  default true
 *
 * Env values `0` / `false` / `disabled` turn the remote check off; anything
 * else — including `1` / `true` — keeps it on. "Off" means the whole session
 * makes no `ls-remote` call at all, startup probes included: the compare
 * target stays whatever local ref discovery resolved, and the
 * behind-the-remote banner never shows (and with it the one-click Fetch it
 * carries). `POST /api/fetch-base` stays reachable on its own predicate: an
 * explicit Fetch is the user asking for the network.
 */
export function resolveGitRemoteCheck(
  cliNoGitRemoteCheck: boolean,
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (cliNoGitRemoteCheck) return false;
  const envVal = env.PLANNOTATOR_GIT_REMOTE_CHECK;
  if (envVal !== undefined) {
    const v = envVal.trim().toLowerCase();
    return v !== "0" && v !== "false" && v !== "disabled";
  }
  return coerceConfigBoolean(config.gitRemoteCheck, true);
}

/**
 * Resolve whether the approved plan checklist is mirrored into an editable todo
 * provider during execution.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_TODO_PROVIDER env var  →  config.todoProvider  →  default auto
 *
 * Env values `off` / `0` / `false` / `disabled` turn the mirror off, matching
 * the vocabulary the other flags accept; anything else — including `auto` —
 * keeps it on. Enabled only means "sync when a provider is detected": with no
 * provider present, the progress widget is the whole experience either way.
 */
export function resolveTodoProviderEnabled(config: PlannotatorConfig): boolean {
  const envVal = process.env.PLANNOTATOR_TODO_PROVIDER;
  if (envVal !== undefined) {
    const v = envVal.toLowerCase();
    return v !== "off" && v !== "0" && v !== "false" && v !== "disabled";
  }
  if (config.todoProvider !== undefined) return config.todoProvider !== "off";
  return true;
}

/** Default Bitbucket Cloud REST API base. */
export const DEFAULT_BITBUCKET_API_URL = "https://api.bitbucket.org/2.0";

/** Resolved Bitbucket Cloud credentials. Never log `token`. */
export interface BitbucketCredentials {
  /** Atlassian account email for basic auth; absent means Bearer auth. */
  email?: string;
  token: string;
}

/**
 * Resolve Bitbucket Cloud API credentials.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_BITBUCKET_TOKEN / _EMAIL env vars  →  config.bitbucketTokenCommand / bitbucketEmail
 *   (`resolveBitbucketTokenCommand`; this function answers null for it)  →  config.bitbucketToken / bitbucketEmail
 *
 * The token and email are resolved together from one source: an env token
 * never pairs with a config-file email (a stale email would turn a valid
 * Bearer token into failing basic auth). Empty values count as unset.
 * Returns null when no token is configured.
 */
export function resolveBitbucketCredentials(
  config: PlannotatorConfig,
  env: Record<string, string | undefined> = process.env,
): BitbucketCredentials | null {
  const clean = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
  const envToken = clean(env.PLANNOTATOR_BITBUCKET_TOKEN);
  if (envToken) {
    const email = clean(env.PLANNOTATOR_BITBUCKET_EMAIL);
    return { token: envToken, ...(email ? { email } : {}) };
  }
  if (resolveBitbucketTokenCommand(config, env)) return null;
  const cfgToken = clean(config.bitbucketToken);
  if (cfgToken) {
    const email = clean(config.bitbucketEmail);
    return { token: cfgToken, ...(email ? { email } : {}) };
  }
  return null;
}

/** A configured token command: what runs, and the email the token pairs with. */
export interface BitbucketTokenCommand {
  argv: string[];
  email?: string;
}

/**
 * The configured `bitbucketTokenCommand`, or null when there is none or the
 * PLANNOTATOR_BITBUCKET_TOKEN env var wins over it. A value that is not a
 * non-empty list of non-empty strings counts as unset.
 */
export function resolveBitbucketTokenCommand(
  config: PlannotatorConfig,
  env: Record<string, string | undefined> = process.env,
): BitbucketTokenCommand | null {
  if (typeof env.PLANNOTATOR_BITBUCKET_TOKEN === "string" && env.PLANNOTATOR_BITBUCKET_TOKEN.trim() !== "") return null;
  const argv = config.bitbucketTokenCommand;
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((part) => typeof part === "string" && part !== "")) return null;
  const email = typeof config.bitbucketEmail === "string" && config.bitbucketEmail.trim() !== "" ? config.bitbucketEmail.trim() : undefined;
  return { argv: [...argv], ...(email ? { email } : {}) };
}

/**
 * The origin of an http(s) URL in its canonical form (lower-case host, default
 * port dropped), or null for anything else, including a URL with credentials.
 * Forgejo tokens are matched on this, so `https://Forgejo.Example.com:443` and
 * `https://forgejo.example.com` are one instance.
 */
export function normalizeForgejoOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The API token for one Forgejo / Gitea instance, or null. A token goes only to
 * the origin it is configured for (scheme, host and port), so a PR or a link
 * naming any other host, or the same host over http, gets none.
 *
 * Priority (highest wins):
 *   PLANNOTATOR_FORGEJO_TOKEN, used only for the origin named by
 *   PLANNOTATOR_FORGEJO_URL  →  config.forgejoTokens[origin]
 *
 * Empty values count as unset. Never log the result.
 */
export function resolveForgejoToken(
  config: PlannotatorConfig,
  origin: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const wanted = normalizeForgejoOrigin(origin);
  if (!wanted) return null;
  const clean = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
  const envToken = clean(env.PLANNOTATOR_FORGEJO_TOKEN);
  const envUrl = clean(env.PLANNOTATOR_FORGEJO_URL);
  if (envToken && envUrl && normalizeForgejoOrigin(envUrl) === wanted) return envToken;
  const tokens = config.forgejoTokens;
  if (tokens && typeof tokens === "object" && !Array.isArray(tokens)) {
    for (const [key, value] of Object.entries(tokens)) {
      const token = clean(value);
      if (token && normalizeForgejoOrigin(key) === wanted) return token;
    }
  }
  return null;
}

/**
 * The hosts (`host`, or `host:port`) of the https Forgejo / Gitea origins a token is configured for, the same
 * sources `resolveForgejoToken` reads: the only Forgejo hosts the Inbox ever asks about a pull request (#4700). An
 * http origin is left out: a pull request's link, and so its key, is always https.
 */
export function forgejoTokenHosts(config: PlannotatorConfig, env: Record<string, string | undefined> = process.env): Set<string> {
  const hosts = new Set<string>();
  const add = (origin: string | undefined) => {
    const normalized = origin ? normalizeForgejoOrigin(origin) : null;
    if (normalized?.startsWith("https://") && resolveForgejoToken(config, normalized, env)) hosts.add(normalized.slice("https://".length));
  };
  add(env.PLANNOTATOR_FORGEJO_URL?.trim());
  const tokens = config.forgejoTokens;
  if (tokens && typeof tokens === "object" && !Array.isArray(tokens)) for (const key of Object.keys(tokens)) add(key);
  return hosts;
}

/**
 * Resolve the Bitbucket Cloud REST API base URL. PLANNOTATOR_BITBUCKET_API_URL
 * overrides the default for tests (a local fake API) and proxies. Credentials
 * are sent to this URL, so anything that is not `https:` — or `http:` on a
 * loopback host — is refused with a warning and the default is used.
 */
export function resolveBitbucketApiUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = env.PLANNOTATOR_BITBUCKET_API_URL?.trim();
  if (!raw) return DEFAULT_BITBUCKET_API_URL;
  try {
    const u = new URL(raw);
    const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    if ((u.protocol === "https:" || (u.protocol === "http:" && loopback)) && !u.username && !u.password) {
      return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
    }
  } catch { /* fall through */ }
  if (!warnedBitbucketApiUrls.has(raw)) {
    warnedBitbucketApiUrls.add(raw);
    console.error(
      `[plannotator] Ignoring PLANNOTATOR_BITBUCKET_API_URL: must be an https URL (or http on localhost). Using ${DEFAULT_BITBUCKET_API_URL}`,
    );
  }
  return DEFAULT_BITBUCKET_API_URL;
}
const warnedBitbucketApiUrls = new Set<string>();

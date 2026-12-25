export type DefaultDiffType = 'since-base' | 'local-vs-remote' | 'uncommitted' | 'unstaged' | 'staged' | 'merge-base' | 'all';
/** The diff types a Jujutsu review can open on by default. */
export type JjDefaultDiffType = 'jj-current' | 'jj-last' | 'jj-line' | 'jj-evolog' | 'jj-all';

/**
 * Saved review defaults for a VCS other than Git, keyed by VCS id (today:
 * `jj`). Git keeps its original `diffOptions.defaultDiffType`.
 */
export type ReviewDefaults = Record<string, { defaultDiffType?: string }>;
export type DiffLineBgIntensity = 'subtle' | 'normal' | 'strong';

/**
 * The user's appearance choice: a palette for the light half, a palette for
 * the dark half, and which of them the mode selects. `system` follows the OS,
 * so the two halves swap with `prefers-color-scheme`.
 */
export interface ThemeConfig {
  mode?: 'light' | 'dark' | 'system';
  light?: string;
  dark?: string;
}

/**
 * The view an annotate session opens in (config.json `annotateView`): the
 * document toolbar's Wide, Focus or Edit. Config only; the UI never writes it.
 */
export const ANNOTATE_VIEWS = ['wide', 'focus', 'edit'] as const;
export type AnnotateView = (typeof ANNOTATE_VIEWS)[number];

/** A known view, or undefined (unset, a typo, another type: today's default). */
export function parseAnnotateView(value: unknown): AnnotateView | undefined {
  return (ANNOTATE_VIEWS as readonly unknown[]).includes(value) ? (value as AnnotateView) : undefined;
}

/**
 * The permission mode Claude Code is put in after a plan is approved (Settings → Permission Mode and its first-run
 * setup; packages/ui/utils/permissionMode.ts). config.json `permissionMode` keeps the last one chosen on this computer
 * (#1052), so a browser that keeps no cookies uses it instead of asking again.
 */
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'default'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** A known mode, or undefined (unset, a typo, a mode this version does not know). */
export function parsePermissionMode(value: unknown): PermissionMode | undefined {
  return (PERMISSION_MODES as readonly unknown[]).includes(value) ? (value as PermissionMode) : undefined;
}

/**
 * The one-time dialogs of plan review, annotate and code review that were seen (#1052): each dialog's own storage
 * key (`plannotator-announce-inbox-seen`) and the version seen (`"1"`). Kept by the server (state.json), beside each
 * dialog's cookie, so a browser that keeps no cookies (a temporary profile, another browser) never shows one again.
 */
export type FirstRunSeen = Record<string, string>;

const FIRST_RUN_SEEN_KEY = /^plannotator-[a-z0-9-]{1,80}$/;
const FIRST_RUN_SEEN_MAX = 64;

/** The well-formed entries (a known key shape, a short string version), or undefined when there are none. */
export function parseFirstRunSeen(value: unknown): FirstRunSeen | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: FirstRunSeen = {};
  let count = 0;
  for (const [key, seen] of Object.entries(value as Record<string, unknown>)) {
    if (count >= FIRST_RUN_SEEN_MAX) break;
    if (!FIRST_RUN_SEEN_KEY.test(key) || typeof seen !== 'string' || seen.length === 0 || seen.length > 32) continue;
    out[key] = seen;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

/** A dialog version that counts up (`"1"`, `"2"`): two of them compare as numbers. Any other version only as equal. */
const COUNTED_VERSION = /^\d{1,9}$/;

/** Whether the version kept as seen covers this one: the same, or a higher counted version (a newer dialog was seen). */
export function firstRunSeenCovers(seen: string | undefined, version: string): boolean {
  if (seen === undefined) return false;
  if (seen === version) return true;
  return COUNTED_VERSION.test(seen) && COUNTED_VERSION.test(version) && Number(seen) >= Number(version);
}

/**
 * Two records of dialogs seen, per dialog: the entry that marks the higher version seen, so two installs at different
 * dialog versions sharing one machine's state never undo each other. Two versions that do not count up: `next`'s.
 */
export function mergeFirstRunSeen(kept: FirstRunSeen, next: FirstRunSeen): FirstRunSeen {
  const out: FirstRunSeen = { ...kept };
  for (const [key, seen] of Object.entries(next)) {
    if (!firstRunSeenCovers(out[key], seen)) out[key] = seen;
  }
  return out;
}

export interface DiffOptions {
  diffStyle?: 'split' | 'unified';
  overflow?: 'scroll' | 'wrap';
  diffIndicators?: 'bars' | 'classic' | 'none';
  lineDiffType?: 'word-alt' | 'word' | 'char' | 'none';
  showLineNumbers?: boolean;
  showDiffBackground?: boolean;
  fontFamily?: string;
  fontSize?: string;
  tabSize?: number;
  hideWhitespace?: boolean;
  expandUnchanged?: boolean;
  defaultDiffType?: DefaultDiffType;
  lineBgIntensity?: DiffLineBgIntensity;
  semantic?: boolean;
  /** Power Up: ask the chosen model about the engine's unsure calls (code review's Settings › Semantic diffs; on unless false). */
  powerUp?: boolean;
  /** How Power Up's notes arrive: all at once, or as each answer comes. */
  powerUpMotion?: 'stream' | 'still';
}

/**
 * The plan / annotate Display settings (Settings > Display) and the markdown
 * selection mode (the toolbar's Select / Pinpoint toggle), saved under
 * `displayOptions` in config.json. Values are the UI's own values; the UI
 * validates each one and ignores what it does not recognize.
 */
export interface DisplayOptions {
  /** Document text size in px: 13 / 15 / 17 / 19 / 21. */
  textSize?: number;
  /** Document font family; an empty string means the theme's font. */
  fontFamily?: string;
  /** Grid background behind the document. */
  showGrid?: boolean;
  /** Diagram shadow strength, 0-100. */
  diagramShadow?: number;
  /** Auto-open the sidebar (table of contents). */
  autoOpenSidebar?: boolean;
  /** Sticky action buttons in the header. */
  stickyActions?: boolean;
  /** Plan width: 'compact' / 'default' / 'wide'. */
  planWidth?: string;
  /** Tater mode. */
  taterMode?: boolean;
  /** HTML pages and live apps open in Annotate (true, the default) or in Interact. */
  htmlAnnotateOnStartup?: boolean;
  /** Markdown selection mode: 'drag' (shown as Select) or 'pinpoint'. */
  inputMethod?: string;
  /** Line overflow in code views (annotate code files and code popout): 'scroll' (default) or 'wrap'. */
  codeOverflow?: 'scroll' | 'wrap';
}

/**
 * Settings registry — declares all config settings and their resolution rules.
 *
 * Each SettingDef describes:
 *   - defaultValue: fallback (can be a lazy factory for expensive defaults)
 *   - fromCookie/toCookie: serialization to/from cookie storage
 *   - serverKey + fromServer/toServer: opt-in sync to ~/.plannotator/config.json
 *
 * Add new settings here. Cookie-only settings omit serverKey.
 */

import {
  isAnnotateAgentTerminalSide,
  type AnnotateAgentTerminalSide,
} from '@plannotator/core/agent-terminal';
import { parseFirstRunSeen, parsePermissionMode, type DiffLineBgIntensity, type FirstRunSeen, type PermissionMode, type ReviewDefaults } from '@plannotator/core/config-types';
import { DEFAULT_FAVICON_STYLE, isFaviconStyle, type FaviconStyle } from '@plannotator/core/favicon-style';
import {
  agentSwitchConfigValue,
  isAgentSwitchName,
  parseAgentSwitchConfig,
  type AgentSwitchChoice,
} from '@plannotator/core/agent-switch';
import {
  DEFAULT_TOKEN_HOVER_DELAY_MS,
  isTokenHoverDelay,
  resolveStoredTokenHoverTrigger,
  type TokenHoverDelay,
  type TokenHoverTrigger,
} from '@plannotator/core/token-hover';
import { DEFAULT_DIAGRAM_SHADOW, isDiagramShadow } from '../utils/diagramShadow';
import {
  DEFAULT_DOCUMENT_TEXT_SIZE,
  isDocumentTextSize,
  type DocumentTextSize,
} from '../utils/documentTextSize';
import { normalizeFontFamilyName } from '../utils/cssFontFamily';
import type { PlanWidth } from '../utils/uiPreferences';
import type { InputMethod } from '../types';
import { storage } from '../utils/storage';
import { isLookChoiceResolved } from '../utils/lookAndFeelAnnouncement';
import { generateIdentity } from '../utils/generateIdentity';
import {
  getDefaultThemePair,
  normalizeThemePair,
  seedThemePair,
  type ThemePair,
} from '../utils/themeRegistry';
import { parseThemeMode } from '../components/themeModes';

/** Legacy single-palette key, still written so a downgrade renders styled. */
const COLOR_THEME_COOKIE = 'plannotator-color-theme';
const MODE_COOKIE = 'plannotator-theme';
const LIGHT_THEME_COOKIE = 'plannotator-light-theme';
const DARK_THEME_COOKIE = 'plannotator-dark-theme';

/**
 * Where a host keeps the two PRE-PAIR values, if not under Plannotator's own
 * keys. These mirror ThemeProvider's `storageKey` / `colorThemeStorageKey`
 * props, which existed before the pair and are what a host's already-stored
 * user preference lives under.
 *
 * Only these two legacy keys are overridable. The pair halves are a new
 * concept with no pre-existing host data, so they always use the fixed
 * `plannotator-light-theme` / `plannotator-dark-theme` keys; two hosts sharing
 * one origin with different key prefixes would share those halves.
 */
export interface ThemePairLegacyKeys {
  /** Where the mode is stored (ThemeProvider's `storageKey`). */
  mode?: string;
  /** Where the single pre-pair palette is stored (`colorThemeStorageKey`). */
  colorTheme?: string;
}

/**
 * Persist a pair to its cookies without touching the server.
 *
 * ThemeProvider calls this once it has resolved a pair, because a pair
 * migrated from the legacy single-palette key is DERIVED until it is written:
 * the provider then mirrors the active palette back onto that legacy key, so
 * leaving the halves underived would lose the migration on the next load.
 */
export function writeThemePairCookies(pair: ThemePair, keys?: ThemePairLegacyKeys): void {
  storage.setItem(keys?.mode ?? MODE_COOKIE, pair.mode);
  storage.setItem(LIGHT_THEME_COOKIE, pair.light);
  storage.setItem(DARK_THEME_COOKIE, pair.dark);
}

/**
 * Read the persisted pair, seeding either half from the single palette older
 * releases stored. Returns undefined only when the user has never expressed a
 * theme preference at all — ThemeProvider reads that as "my props decide".
 *
 * `keys` points the two legacy reads at a host's own storage keys so an
 * upgrade migrates that host's stored preference instead of discarding it.
 */
export function readThemePairCookies(keys?: ThemePairLegacyKeys): ThemePair | undefined {
  const mode = storage.getItem(keys?.mode ?? MODE_COOKIE);
  const light = storage.getItem(LIGHT_THEME_COOKIE);
  const dark = storage.getItem(DARK_THEME_COOKIE);
  const legacy = storage.getItem(keys?.colorTheme ?? COLOR_THEME_COOKIE);
  if (!mode && !light && !dark && !legacy) return undefined;
  const seeded = seedThemePair(legacy, parseThemeMode(mode, getDefaultThemePair().mode));
  return normalizeThemePair({ mode, light: light ?? seeded.light, dark: dark ?? seeded.dark }, seeded);
}

/** Pre-registry cookie keys of the agent switch, kept so an upgrade keeps the choice. */
const AGENT_SWITCH_COOKIE = 'plannotator-agent-switch';
const AGENT_SWITCH_CUSTOM_COOKIE = 'plannotator-agent-custom';

function readAgentSwitchCookies(): AgentSwitchChoice | undefined {
  const choice = parseAgentSwitchConfig(storage.getItem(AGENT_SWITCH_COOKIE));
  if (!choice) return undefined;
  const customName = storage.getItem(AGENT_SWITCH_CUSTOM_COOKIE);
  return isAgentSwitchName(customName) ? { switchTo: choice.switchTo, customName } : choice;
}

function writeAgentSwitchCookies(choice: AgentSwitchChoice | null): void {
  // null = never chosen: write nothing, so the surface default keeps applying.
  if (!choice) return;
  storage.setItem(AGENT_SWITCH_COOKIE, choice.switchTo);
  if (choice.customName) storage.setItem(AGENT_SWITCH_CUSTOM_COOKIE, choice.customName);
  // Custom with its name cleared: drop the old name, or the next read would
  // pair it with "custom" and switch to that old agent again.
  else if (choice.switchTo === 'custom') storage.removeItem(AGENT_SWITCH_CUSTOM_COOKIE);
}

/**
 * One leaf of `displayOptions` in config.json: the plan / annotate Display
 * settings and the markdown selection mode share that one server key, the way
 * the diff options share `diffOptions`.
 */
function displayOption(sc: Record<string, unknown>, key: string): unknown {
  const options = sc.displayOptions;
  if (!options || typeof options !== 'object' || Array.isArray(options)) return undefined;
  return (options as Record<string, unknown>)[key];
}

function parseBooleanCookie(key: string): boolean | undefined {
  const v = storage.getItem(key);
  return v === 'true' ? true : v === 'false' ? false : undefined;
}

function parsePlanWidth(v: unknown): PlanWidth | undefined {
  return v === 'compact' || v === 'default' || v === 'wide' ? v : undefined;
}

/** `word` was a third method for a short while; its click is part of Select now (see utils/inputMethod). */
function parseMarkdownInputMethod(v: unknown): InputMethod | undefined {
  if (v === 'word') return 'drag';
  return v === 'drag' || v === 'pinpoint' ? v : undefined;
}

export type DiffMinimapMode = 'auto' | 'always' | 'off';
const DIFF_MINIMAP_MODES = ['auto', 'always', 'off'] as const;
function isDiffMinimapMode(v: unknown): v is DiffMinimapMode {
  return typeof v === 'string' && (DIFF_MINIMAP_MODES as readonly string[]).includes(v);
}

const DIFF_LINE_BG_INTENSITY_VALUES = ['subtle', 'normal', 'strong'] as const;
function isDiffLineBgIntensity(v: unknown): v is DiffLineBgIntensity {
  return typeof v === 'string' && (DIFF_LINE_BG_INTENSITY_VALUES as readonly string[]).includes(v);
}

function parseReviewDefaults(value: unknown): ReviewDefaults | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const defaults: ReviewDefaults = {};
  for (const [providerId, providerValue] of Object.entries(value)) {
    if (!providerId || !providerValue || typeof providerValue !== 'object' || Array.isArray(providerValue)) continue;
    const defaultDiffType = (providerValue as Record<string, unknown>).defaultDiffType;
    if (typeof defaultDiffType === 'string' && defaultDiffType) {
      defaults[providerId] = { defaultDiffType };
    }
  }
  return defaults;
}

export interface SettingDef<T> {
  defaultValue: T | (() => T);
  fromCookie: () => T | undefined;
  toCookie: (value: T) => void;
  /** If set, this setting syncs to server via POST /api/config */
  serverKey?: string;
  fromServer?: (serverConfig: Record<string, unknown>) => T | undefined;
  toServer?: (value: T) => Record<string, unknown>;
}

/** Typed registry of persisted UI settings and their storage codecs. */
export const SETTINGS = {
  displayName: {
    defaultValue: () => generateIdentity(),
    fromCookie: () => storage.getItem('plannotator-identity') || undefined,
    toCookie: (v: string) => storage.setItem('plannotator-identity', v),
    serverKey: 'displayName',
    fromServer: (sc: Record<string, unknown>) =>
      typeof sc.displayName === 'string' && sc.displayName ? sc.displayName : undefined,
    toServer: (v: string) => ({ displayName: v }),
  },

  /**
   * Appearance: the mode plus the palette assigned to each half of the pair.
   * Stored as one value because the three fields are only meaningful together —
   * `mode: system` picks between `light` and `dark` at render time.
   *
   * Cookies: `plannotator-theme` (mode) keeps its meaning, joined by
   * `plannotator-light-theme` / `plannotator-dark-theme`. A user arriving from
   * an older release has neither half, so the pair is seeded from the single
   * `plannotator-color-theme` palette they were on (ThemeProvider keeps writing
   * that key, so a downgrade still finds a palette and never renders unstyled).
   *
   * Server: round-trips through `theme` in ~/.plannotator/config.json exactly
   * like `diffOptions` does, so the choice survives the random port each hook
   * invocation runs on.
   */
  themePair: {
    defaultValue: () => getDefaultThemePair(),
    fromCookie: () => readThemePairCookies(),
    toCookie: (v: ThemePair) => writeThemePairCookies(v),
    serverKey: 'theme',
    fromServer: (sc: Record<string, unknown>) => {
      const theme = sc.theme as Record<string, unknown> | undefined;
      if (!theme || typeof theme !== 'object') return undefined;
      if (theme.mode === undefined && theme.light === undefined && theme.dark === undefined) return undefined;
      return normalizeThemePair(theme, getDefaultThemePair());
    },
    toServer: (v: ThemePair) => ({ theme: { mode: v.mode, light: v.light, dark: v.dark } }),
  },
  faviconStyle: {
    defaultValue: DEFAULT_FAVICON_STYLE as FaviconStyle,
    fromCookie: () => {
      const v = storage.getItem('plannotator-favicon');
      return isFaviconStyle(v) ? v : undefined;
    },
    toCookie: (v: FaviconStyle) => storage.setItem('plannotator-favicon', v),
    serverKey: 'favicon',
    fromServer: (sc: Record<string, unknown>) => {
      const v = sc.favicon;
      return isFaviconStyle(v) ? v : undefined;
    },
    toServer: (v: FaviconStyle) => ({ favicon: v }),
  },

  gridEnabled: {
    // Default OFF: plans open in the Clean look (the document edge to edge).
    // Grid (the classic floating card on grid paper) is a choice, made in the
    // first-run chooser or in Settings.
    defaultValue: false as boolean,
    fromCookie: () => {
      // ConfigStore writes the default into this cookie on first load, so every
      // browser that ran an older build stored 'true' (the old default) without
      // anyone choosing it. The stored value counts only once the person has
      // resolved the Grid/Clean choice under the Clean default (the v2 marker;
      // a v1 marker with Grid stored is moved to Clean once, see
      // utils/lookAndFeelAnnouncement); until then they get Clean.
      if (!isLookChoiceResolved()) return undefined;
      const v = storage.getItem('plannotator-grid-enabled');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-grid-enabled', String(v)),
    // config.json's value wins over the cookie once init() runs. The first-run
    // Grid/Clean chooser still decides from the cookie marker at mount.
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'showGrid');
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (v: boolean) => ({ displayOptions: { showGrid: v } }),
  },

  /**
   * How strong the drop shadow under Mermaid diagram nodes is, 0..100, where
   * 100 is Mermaid 12's own default geometry. Default 70: the shipped neo look
   * with its halo toned down (the colour is always derived from the palette,
   * see `utils/mermaidTheme`). Synced to config.json like the other Display
   * settings (`displayOptions.diagramShadow`).
   */
  diagramShadow: {
    defaultValue: DEFAULT_DIAGRAM_SHADOW as number,
    fromCookie: () => {
      // `Number(null)` and `Number('')` are 0, which is a VALID amount here
      // (unlike the token-hover steps), so an absent cookie must be rejected
      // before the guard sees it — otherwise no cookie reads as "no shadow".
      const raw = storage.getItem('plannotator-diagram-shadow');
      if (raw === null || raw.trim() === '') return undefined;
      const parsed = Number(raw);
      return isDiagramShadow(parsed) ? parsed : undefined;
    },
    toCookie: (value: number) => storage.setItem('plannotator-diagram-shadow', String(value)),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'diagramShadow');
      return isDiagramShadow(v) ? v : undefined;
    },
    toServer: (value: number) => ({ displayOptions: { diagramShadow: value } }),
  },

  /**
   * The document's body text size in plan review and annotate, in px (#2066;
   * see `utils/documentTextSize`). Default 15, today's size. Synced to
   * config.json (`displayOptions.textSize`); an unknown value reads as the default.
   */
  documentTextSize: {
    defaultValue: DEFAULT_DOCUMENT_TEXT_SIZE as DocumentTextSize,
    fromCookie: () => {
      const raw = storage.getItem('plannotator-document-text-size');
      if (raw === null || raw.trim() === '') return undefined;
      const parsed = Number(raw);
      return isDocumentTextSize(parsed) ? parsed : undefined;
    },
    toCookie: (value: DocumentTextSize) =>
      storage.setItem('plannotator-document-text-size', String(value)),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'textSize');
      return isDocumentTextSize(v) ? v : undefined;
    },
    toServer: (value: DocumentTextSize) => ({ displayOptions: { textSize: value } }),
  },

  /**
   * The document's font in plan review and annotate (#1657; see
   * `utils/documentFont`): a generic preset or an installed family name.
   * Empty = the theme's font. Synced to config.json like Text size
   * (`displayOptions.fontFamily`).
   */
  documentFontFamily: {
    defaultValue: '' as string,
    fromCookie: () =>
      normalizeFontFamilyName(storage.getItem('plannotator-document-font-family') ?? '') || undefined,
    toCookie: (value: string) => storage.setItem('plannotator-document-font-family', value),
    serverKey: 'displayOptions',
    // An empty string is a value here (the theme's font), so config.json can
    // choose it over a cookie that names a family.
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'fontFamily');
      return typeof v === 'string' ? normalizeFontFamilyName(v) : undefined;
    },
    toServer: (value: string) => ({ displayOptions: { fontFamily: value } }),
  },

  /** Settings → Display → Auto-open Sidebar (the table of contents). Default ON. */
  tocEnabled: {
    defaultValue: true as boolean,
    fromCookie: () => parseBooleanCookie('plannotator-toc-enabled'),
    toCookie: (value: boolean) => storage.setItem('plannotator-toc-enabled', String(value)),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'autoOpenSidebar');
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (value: boolean) => ({ displayOptions: { autoOpenSidebar: value } }),
  },

  /** Settings → Display → Sticky Actions. Default ON. */
  stickyActionsEnabled: {
    defaultValue: true as boolean,
    fromCookie: () => parseBooleanCookie('plannotator-sticky-actions-enabled'),
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-sticky-actions-enabled', String(value)),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'stickyActions');
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (value: boolean) => ({ displayOptions: { stickyActions: value } }),
  },

  /** Settings → Display → Plan Width (see `utils/uiPreferences`). Default compact. */
  planWidth: {
    defaultValue: 'compact' as PlanWidth,
    fromCookie: () => parsePlanWidth(storage.getItem('plannotator-plan-width')),
    toCookie: (value: PlanWidth) => storage.setItem('plannotator-plan-width', value),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => parsePlanWidth(displayOption(sc, 'planWidth')),
    toServer: (value: PlanWidth) => ({ displayOptions: { planWidth: value } }),
  },

  /** Settings → Display → Tater Mode. Default OFF. */
  taterMode: {
    defaultValue: false as boolean,
    fromCookie: () => parseBooleanCookie('plannotator-tater-mode'),
    toCookie: (value: boolean) => storage.setItem('plannotator-tater-mode', String(value)),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'taterMode');
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (value: boolean) => ({ displayOptions: { taterMode: value } }),
  },

  /**
   * The markdown surface's selection mode (the toolbar's Select / Pinpoint
   * toggle). Same cookie as `utils/inputMethod`, which keeps reading it for
   * hosts without a server; plan review and annotate read it here so
   * config.json can supply it. The raw-HTML surface keeps its own expiring
   * cookie and is not synced.
   */
  inputMethod: {
    defaultValue: 'drag' as InputMethod,
    fromCookie: () => parseMarkdownInputMethod(storage.getItem('plannotator-input-method')),
    toCookie: (value: InputMethod) => storage.setItem('plannotator-input-method', value),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) =>
      parseMarkdownInputMethod(displayOption(sc, 'inputMethod')),
    toServer: (value: InputMethod) => ({ displayOptions: { inputMethod: value } }),
  },

  /**
   * Show each rendered block's source lines in plan review and annotate
   * (#1650). Default OFF: today's document with no gutter. Cookie-only, like
   * Text size and Document font. `42` for one line, `42–45` for a span.
   */
  documentSourceLineNumbers: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-document-source-line-numbers');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-document-source-line-numbers', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  /**
   * Enter saves a comment and Shift+Enter adds a new line (#1934). Default
   * OFF: comments save with Cmd/Ctrl+Enter only, as they always have, and
   * Cmd/Ctrl+Enter keeps saving with it on. Read by every comment composer
   * through `isCommentSubmitKey` (`utils/commentSubmitKey`). Cookie-only.
   */
  enterSavesComment: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-enter-saves-comment');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-enter-saves-comment', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  /**
   * Hide the owner in the repository's label: `payments-service` (on) instead
   * of `acme/payments-service`. Default OFF, today's look. Applies beside the
   * document, in the plan diff, in code review's header and in the tab
   * titles; hovering the label always shows the full `owner/repo`. Read
   * through `repoLabel` (`utils/repoLabel`). Cookie-only.
   */
  hideRepoOwner: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-hide-repo-owner');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-hide-repo-owner', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  vimModeEnabled: {
    // Vim bindings deliberately default OFF. Unmodified letter keys must remain
    // inert for existing users until they explicitly opt into modal document
    // navigation from Settings > Vim.
    defaultValue: false as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-vim-mode-enabled');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-vim-mode-enabled', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  vimHudEnabled: {
    // The larger command HUD is an optional presentation layer on top of Vim
    // controls. It has no effect while Vim mode itself is disabled.
    defaultValue: false as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-vim-hud-enabled');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-vim-hud-enabled', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  vimHudKeyPanelEnabled: {
    // Preserve the existing full HUD for current users while allowing the
    // bottom-right key panel to be hidden independently from the reticle.
    defaultValue: true as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-vim-hud-key-panel-enabled');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-vim-hud-key-panel-enabled', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  // --- Diff display options (namespaced under diffOptions in config.json) ---

  // Which left-panel view a code review OPENS in. 'sections' = the git-status
  // view (Committed/Changes/Untracked); 'tree' = the classic file tree.
  // Cookie-only. Written ONLY by Settings — the in-review header toggle is
  // session-scoped and never writes this (looking at another view mid-review
  // must not silently change the default).
  //
  // The default is 'tree': the classic file tree renders every diff type, so
  // the (reviewPanelView, defaultDiffType) pair is trivially consistent for a
  // reviewer who has chosen neither. 'sections' is reachable from the panel's
  // Tree | Git status | Commits toggle and settable as the default here in
  // Settings. Anyone with a persisted cookie keeps whatever they chose.
  //
  // Deliberately NOT a value here: 'commits'. The Commits view is session-only
  // and never the opening view — a review always opens on files. A
  // previously-persisted 'commits' cookie is treated as unset.
  reviewPanelView: {
    defaultValue: 'tree' as 'sections' | 'tree',
    fromCookie: () => {
      const v = storage.getItem('plannotator-review-panel-view');
      return v === 'tree' || v === 'sections' ? v : undefined;
    },
    toCookie: (v: string) => storage.setItem('plannotator-review-panel-view', v),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  // The view the user last SELECTED via the in-review header toggle. Layered
  // between the session state and the persisted reviewPanelView default, so a
  // new session opens on what the user was actually using. Cookie-only.
  // null = no last-used recorded (fall through to reviewPanelView).
  //
  // 'commits' is never recorded here for the same reason reviewPanelView
  // rejects it: the Commits view is session-only and never an opening view.
  reviewPanelViewLastUsed: {
    defaultValue: null as 'sections' | 'tree' | null,
    fromCookie: () => {
      const v = storage.getItem('plannotator-review-panel-view-last-used');
      return v === 'tree' || v === 'sections' ? v : undefined;
    },
    toCookie: (v: 'sections' | 'tree' | null) => {
      // The null default seeds through here on first load — "unrecorded" has
      // no cookie representation, so write nothing.
      if (v === 'sections' || v === 'tree') {
        storage.setItem('plannotator-review-panel-view-last-used', v);
      }
    },
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  // Compact left-panel preferences. These are deliberately cookie-only: they
  // shape the local file-list chrome without changing review semantics or the
  // repository state, and should follow the reviewer across review sessions.
  reviewShowViewedControls: {
    defaultValue: true as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-review-show-viewed-controls');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-review-show-viewed-controls', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  // Mark a file viewed when the reviewer scrolls past it or moves on to
  // another file. Cookie-only like the other review-chrome preferences: it
  // shapes how the local file list checks itself off and changes no review
  // semantics (viewed gates nothing on submit).
  reviewAutoViewed: {
    defaultValue: true as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-review-auto-viewed');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-review-auto-viewed', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  // Hovering a token in a code-review diff opens a card with what the search
  // backend knows about that symbol. Cookie-only like the other review-chrome
  // preferences: it is presentational, per-browser, and changes no review
  // semantics — `off` simply means no listeners, no requests and no card.
  //
  // This one select REPLACED the original `tokenHoverCards` boolean rather
  // than sitting beside it: a toggle plus a mode has an unreachable state
  // (disabled + modifier) and asks one question with two controls. The legacy
  // cookie is still read — on every load until the user touches this setting,
  // since a migrating read returns a value and so never triggers the
  // registry's default-seeding write — so an early adopter who turned cards
  // off stays off. Resolution is pure and identical every time; see
  // resolveStoredTokenHoverTrigger.
  tokenHoverTrigger: {
    defaultValue: 'hover' as TokenHoverTrigger,
    fromCookie: () => resolveStoredTokenHoverTrigger(
      storage.getItem('plannotator-token-hover-trigger'),
      storage.getItem('plannotator-token-hover-cards'),
    ),
    toCookie: (value: TokenHoverTrigger) =>
      storage.setItem('plannotator-token-hover-trigger', value),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  // How long the pointer rests on a symbol before a card is requested. Three
  // fixed steps, not a slider: "too eager" is a real complaint that neither
  // `modifier` nor `off` answers, but nobody can tell 340ms from 360ms.
  tokenHoverDelay: {
    defaultValue: DEFAULT_TOKEN_HOVER_DELAY_MS as TokenHoverDelay,
    fromCookie: () => {
      const parsed = Number(storage.getItem('plannotator-token-hover-delay'));
      return isTokenHoverDelay(parsed) ? parsed : undefined;
    },
    toCookie: (value: TokenHoverDelay) =>
      storage.setItem('plannotator-token-hover-delay', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  reviewShowStageControls: {
    defaultValue: true as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-review-show-stage-controls');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-review-show-stage-controls', String(value)),
    serverKey: undefined, fromServer: undefined, toServer: undefined,
  },

  reviewDefaults: {
    defaultValue: {} as ReviewDefaults,
    fromCookie: () => {
      const value = storage.getItem('plannotator-review-defaults');
      if (!value) return undefined;
      try {
        return parseReviewDefaults(JSON.parse(value));
      } catch {
        return undefined;
      }
    },
    toCookie: (value: ReviewDefaults) =>
      storage.setItem('plannotator-review-defaults', JSON.stringify(value)),
    serverKey: 'reviewDefaults',
    fromServer: (serverConfig: Record<string, unknown>) =>
      parseReviewDefaults(serverConfig.reviewDefaults),
    toServer: (value: ReviewDefaults) => ({ reviewDefaults: value }),
  },

  defaultDiffType: {
    defaultValue: 'since-base' as 'since-base' | 'local-vs-remote' | 'uncommitted' | 'unstaged' | 'staged' | 'merge-base' | 'all',
    fromCookie: () => {
      const v = storage.getItem('plannotator-default-diff-type');
      if (v === 'branch') return 'merge-base' as const;
      return v === 'since-base' || v === 'local-vs-remote' || v === 'uncommitted' || v === 'unstaged' || v === 'staged' || v === 'merge-base' || v === 'all' ? v : undefined;
    },
    toCookie: (v: string) => storage.setItem('plannotator-default-diff-type', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.defaultDiffType;
      if (v === 'branch') return 'merge-base' as const;
      return v === 'since-base' || v === 'local-vs-remote' || v === 'uncommitted' || v === 'unstaged' || v === 'staged' || v === 'merge-base' || v === 'all' ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { defaultDiffType: v } }),
  },

  diffStyle: {
    defaultValue: 'split' as 'split' | 'unified',
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-style') ?? storage.getItem('review-diff-style');
      return v === 'split' || v === 'unified' ? v : undefined;
    },
    toCookie: (v: string) => storage.setItem('plannotator-diff-style', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.diffStyle;
      return v === 'split' || v === 'unified' ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { diffStyle: v } }),
  },

  diffOverflow: {
    defaultValue: 'scroll' as 'scroll' | 'wrap',
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-overflow');
      return v === 'scroll' || v === 'wrap' ? v : undefined;
    },
    toCookie: (v: string) => storage.setItem('plannotator-diff-overflow', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.overflow;
      return v === 'scroll' || v === 'wrap' ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { overflow: v } }),
  },

  diffIndicators: {
    defaultValue: 'bars' as 'bars' | 'classic' | 'none',
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-indicators');
      return v === 'bars' || v === 'classic' || v === 'none' ? v : undefined;
    },
    toCookie: (v: string) => storage.setItem('plannotator-diff-indicators', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.diffIndicators;
      return v === 'bars' || v === 'classic' || v === 'none' ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { diffIndicators: v } }),
  },

  diffLineDiffType: {
    defaultValue: 'word-alt' as 'word-alt' | 'word' | 'char' | 'none',
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-line-diff-type');
      return v === 'word-alt' || v === 'word' || v === 'char' || v === 'none' ? v : undefined;
    },
    toCookie: (v: string) => storage.setItem('plannotator-diff-line-diff-type', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.lineDiffType;
      return v === 'word-alt' || v === 'word' || v === 'char' || v === 'none' ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { lineDiffType: v } }),
  },

  diffShowLineNumbers: {
    defaultValue: true as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-show-line-numbers');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-diff-show-line-numbers', String(v)),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.showLineNumbers;
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { showLineNumbers: v } }),
  },

  diffShowBackground: {
    defaultValue: true as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-show-background');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-diff-show-background', String(v)),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.showDiffBackground;
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { showDiffBackground: v } }),
  },

  diffFontFamily: {
    defaultValue: '' as string, // empty = theme default
    fromCookie: () => storage.getItem('plannotator-diff-font-family') || undefined,
    toCookie: (v: string) => storage.setItem('plannotator-diff-font-family', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.fontFamily;
      return typeof v === 'string' ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { fontFamily: v } }),
  },

  diffSemantic: {
    defaultValue: true as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-semantic');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-diff-semantic', String(v)),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.semantic;
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { semantic: v } }),
  },

  diffPowerUp: {
    defaultValue: true as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-power-up');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-diff-power-up', String(v)),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.powerUp;
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { powerUp: v } }),
  },

  diffPowerUpMotion: {
    defaultValue: 'still' as 'stream' | 'still',
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-power-up-motion');
      return v === 'stream' || v === 'still' ? v : undefined;
    },
    toCookie: (v: 'stream' | 'still') => storage.setItem('plannotator-diff-power-up-motion', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.powerUpMotion;
      return v === 'stream' || v === 'still' ? v : undefined;
    },
    toServer: (v: 'stream' | 'still') => ({ diffOptions: { powerUpMotion: v } }),
  },

  diffHideWhitespace: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-hide-whitespace');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-diff-hide-whitespace', String(v)),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.hideWhitespace;
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { hideWhitespace: v } }),
  },

  diffExpandUnchanged: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-expand-unchanged');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-diff-expand-unchanged', String(v)),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.expandUnchanged;
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { expandUnchanged: v } }),
  },

  diffFontSize: {
    defaultValue: '' as string, // empty = theme default
    fromCookie: () => storage.getItem('plannotator-diff-font-size') || undefined,
    toCookie: (v: string) => storage.setItem('plannotator-diff-font-size', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.fontSize;
      return typeof v === 'string' ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { fontSize: v } }),
  },
  diffTabSize: {
    defaultValue: 2 as number,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-tab-size');
      const n = v ? parseInt(v, 10) : NaN;
      return Number.isFinite(n) && n >= 1 && n <= 8 ? n : undefined;
    },
    toCookie: (v: number) => storage.setItem('plannotator-diff-tab-size', String(v)),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.tabSize;
      return typeof v === 'number' && v >= 1 && v <= 8 ? v : undefined;
    },
    toServer: (v: number) => ({ diffOptions: { tabSize: v } }),
  },
  diffLineBgIntensity: {
    defaultValue: 'subtle' as DiffLineBgIntensity,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-line-bg-intensity');
      return isDiffLineBgIntensity(v) ? v : undefined;
    },
    toCookie: (v: DiffLineBgIntensity) =>
      storage.setItem('plannotator-diff-line-bg-intensity', v),
    serverKey: 'diffOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = (sc.diffOptions as Record<string, unknown> | undefined)?.lineBgIntensity;
      return isDiffLineBgIntensity(v) ? v : undefined;
    },
    toServer: (v: DiffLineBgIntensity) => ({ diffOptions: { lineBgIntensity: v } }),
  },
  diffMinimap: {
    defaultValue: 'auto' as DiffMinimapMode,
    fromCookie: () => {
      const v = storage.getItem('plannotator-diff-minimap');
      return isDiffMinimapMode(v) ? v : undefined;
    },
    toCookie: (v: DiffMinimapMode) => storage.setItem('plannotator-diff-minimap', v),
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },
  /** Experimental: author suggestions by editing code in place in the review
   *  all-files view. Cookie-only (no server sync) while the feature is
   *  experimental — default OFF, and when off no edit UI renders and no
   *  editor is ever constructed. (In code-split hosts the editor chunk is
   *  never fetched; Plannotator's single-file production build inlines all
   *  dynamic imports, so there the module namespace exists at page load —
   *  audited free of top-level side effects — but stays inert.) */
  editSuggestions: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-experimental-edit-suggestions');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) =>
      storage.setItem('plannotator-experimental-edit-suggestions', String(v)),
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },
  semanticDiffEnabled: {
    defaultValue: true as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-semantic-diff-enabled');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-semantic-diff-enabled', String(value)),
    serverKey: 'reviewAnalysis',
    fromServer: (serverConfig: Record<string, unknown>) => {
      const value = (serverConfig.reviewAnalysis as Record<string, unknown> | undefined)?.semanticDiff;
      return typeof value === 'boolean' ? value : undefined;
    },
    toServer: (value: boolean) => ({ reviewAnalysis: { semanticDiff: value } }),
  },
  callFlowEnabled: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const value = storage.getItem('plannotator-call-flow-enabled');
      return value === 'true' ? true : value === 'false' ? false : undefined;
    },
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-call-flow-enabled', String(value)),
    serverKey: 'reviewAnalysis',
    fromServer: (serverConfig: Record<string, unknown>) => {
      const value = (serverConfig.reviewAnalysis as Record<string, unknown> | undefined)?.callFlow;
      return typeof value === 'boolean' ? value : undefined;
    },
    toServer: (value: boolean) => ({ reviewAnalysis: { callFlow: value } }),
  },
  /**
   * Opt-in background auto-update of the compiled CLI (#1634). The server
   * always sends the config-file value (default false), so the cookie is only
   * a mirror and can never turn this on by itself.
   */
  autoUpdate: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-auto-update');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-auto-update', String(v)),
    serverKey: 'autoUpdate',
    fromServer: (sc: Record<string, unknown>) =>
      typeof sc.autoUpdate === 'boolean' ? sc.autoUpdate : undefined,
    toServer: (v: boolean) => ({ autoUpdate: v }),
  },
  conventionalComments: {
    defaultValue: false as boolean,
    fromCookie: () => {
      const v = storage.getItem('plannotator-conventional-comments');
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    toCookie: (v: boolean) => storage.setItem('plannotator-conventional-comments', String(v)),
    serverKey: 'conventionalComments',
    fromServer: (sc: Record<string, unknown>) => {
      const v = sc.conventionalComments;
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (v: boolean) => ({ conventionalComments: v }),
  },
  /** JSON-serialized array of label configs, or null for defaults.
   *  Synced to ~/.plannotator/config.json as a parsed array (not a string). */
  conventionalLabels: {
    defaultValue: null as string | null,
    fromCookie: () => storage.getItem('plannotator-cc-labels') || undefined,
    toCookie: (v: string | null) => {
      if (v) storage.setItem('plannotator-cc-labels', v);
      else storage.removeItem('plannotator-cc-labels');
    },
    serverKey: 'conventionalLabels',
    fromServer: (sc: Record<string, unknown>) => {
      const v = sc.conventionalLabels;
      if (v === null) return null;
      if (Array.isArray(v)) return JSON.stringify(v);
      return undefined;
    },
    toServer: (v: string | null) => {
      if (v === null) return { conventionalLabels: null };
      try {
        return { conventionalLabels: JSON.parse(v) };
      } catch {
        return {};
      }
    },
  },
  /** JSON-serialized array of Quick Label configs, or null for defaults.
   *  Synced to ~/.plannotator/config.json as a parsed array (not a string),
   *  so every device reviewing the same machine sees the same labels. */
  quickLabels: {
    defaultValue: null as string | null,
    fromCookie: () => storage.getItem('plannotator-quick-labels') || undefined,
    toCookie: (v: string | null) => {
      if (v) storage.setItem('plannotator-quick-labels', v);
      else storage.removeItem('plannotator-quick-labels');
    },
    serverKey: 'quickLabels',
    fromServer: (sc: Record<string, unknown>) => {
      const v = sc.quickLabels;
      if (v === null) return null;
      if (Array.isArray(v)) return JSON.stringify(v);
      return undefined;
    },
    toServer: (v: string | null) => {
      if (v === null) return { quickLabels: null };
      try {
        return { quickLabels: JSON.parse(v) };
      } catch {
        return {};
      }
    },
  },
  /**
   * OpenCode's agent switch after plan approval / review feedback (#1390).
   * null = never chosen: each surface applies its own default (plan approval
   * switches to "build", review feedback stays), see utils/agentSwitch.
   *
   * Server-synced to `agentSwitch` in ~/.plannotator/config.json because some
   * webviews (Glimpse's WKWebView) keep no cookies between runs, and a lost
   * choice silently hands the session to the build agent. The cookie keys
   * are the pre-registry ones, so an upgrade keeps an existing choice.
   */
  agentSwitch: {
    defaultValue: null as AgentSwitchChoice | null,
    fromCookie: () => readAgentSwitchCookies(),
    toCookie: (v: AgentSwitchChoice | null) => writeAgentSwitchCookies(v),
    serverKey: 'agentSwitch',
    fromServer: (sc: Record<string, unknown>) => {
      const choice = parseAgentSwitchConfig(sc.agentSwitch);
      // Custom with no name means no switch: never pair it with an old name.
      if (!choice || choice.customName || choice.switchTo === 'custom') return choice;
      // A plain choice keeps the name typed in the Custom field earlier, so
      // picking Custom again shows it (the cookie is the only place it lives).
      const customName = storage.getItem(AGENT_SWITCH_CUSTOM_COOKIE);
      return isAgentSwitchName(customName) ? { ...choice, customName } : choice;
    },
    toServer: (v: AgentSwitchChoice | null) => {
      const value = v ? agentSwitchConfigValue(v) : undefined;
      return value === undefined ? {} : { agentSwitch: value };
    },
  },
  /**
   * Whether an HTML page or live app opens in Annotate (pinpoint armed) or in
   * Interact. Default on, as sessions always opened. Synced to config.json
   * like the other Display settings (`displayOptions.htmlAnnotateOnStartup`),
   * so every browser and computer that opens a session gets the same start.
   */
  htmlAnnotateOnStartup: {
    defaultValue: true as boolean,
    fromCookie: () => parseBooleanCookie('plannotator-html-annotate-on-startup'),
    toCookie: (value: boolean) =>
      storage.setItem('plannotator-html-annotate-on-startup', String(value)),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'htmlAnnotateOnStartup');
      return typeof v === 'boolean' ? v : undefined;
    },
    toServer: (value: boolean) => ({ displayOptions: { htmlAnnotateOnStartup: value } }),
  },

  /**
   * What plan mode asks the agent to write: 'markdown' (the default) or
   * 'html', a self-contained page the review renders like an annotated HTML
   * file. Rendering follows the submitted file's extension, not this value.
   */
  planFormat: {
    defaultValue: 'markdown' as 'markdown' | 'html',
    fromCookie: () => {
      const v = storage.getItem('plannotator-plan-format');
      return v === 'html' || v === 'markdown' ? v : undefined;
    },
    toCookie: (value: 'markdown' | 'html') => storage.setItem('plannotator-plan-format', value),
    serverKey: 'displayOptions',
    fromServer: (sc: Record<string, unknown>) => {
      const v = displayOption(sc, 'planFormat');
      return v === 'html' || v === 'markdown' ? v : undefined;
    },
    toServer: (value: 'markdown' | 'html') => ({ displayOptions: { planFormat: value } }),
  },

  /**
   * Where the annotate-mode Agent TUI docks: 'left' (where it always docked),
   * 'right', or 'hidden' (no slot until the user opens it for the session).
   *
   * Server-synced so the placement survives the random port every annotate
   * session runs on — a cookie alone is per-origin, and each invocation is a
   * new origin, so a cookie-only preference is effectively per-session.
   *
   * The cookie key is the pre-registry one, so a user who already picked a
   * side keeps it across the upgrade.
   */
  agentTerminalSide: {
    defaultValue: 'left' as AnnotateAgentTerminalSide,
    fromCookie: () => {
      const v = storage.getItem('plannotator-annotate-agent-terminal-side');
      return isAnnotateAgentTerminalSide(v) ? v : undefined;
    },
    toCookie: (v: AnnotateAgentTerminalSide) =>
      storage.setItem('plannotator-annotate-agent-terminal-side', v),
    serverKey: 'agentTerminalSide',
    fromServer: (sc: Record<string, unknown>) =>
      isAnnotateAgentTerminalSide(sc.agentTerminalSide) ? sc.agentTerminalSide : undefined,
    toServer: (v: AnnotateAgentTerminalSide) => ({ agentTerminalSide: v }),
  },
  /**
   * Which agent the annotate-mode Agent TUI preselects. Empty string = no
   * choice recorded yet, in which case the first available agent wins.
   * Server-synced for the same reason as the placement above.
   */
  agentTerminalDefaultAgent: {
    defaultValue: '' as string,
    fromCookie: () =>
      storage.getItem('plannotator-annotate-agent-terminal-default') || undefined,
    toCookie: (v: string) => {
      if (v) storage.setItem('plannotator-annotate-agent-terminal-default', v);
      else storage.removeItem('plannotator-annotate-agent-terminal-default');
    },
    serverKey: 'agentTerminalDefaultAgent',
    fromServer: (sc: Record<string, unknown>) =>
      typeof sc.agentTerminalDefaultAgent === 'string' && sc.agentTerminalDefaultAgent
        ? sc.agentTerminalDefaultAgent
        : undefined,
    toServer: (v: string) => ({ agentTerminalDefaultAgent: v }),
  },
  /**
   * The permission mode last chosen on this computer (#1052; config.json `permissionMode`), or '' when none was. No
   * cookie of its own: the browser's own choice keeps its cookies, and it wins in that browser
   * (utils/permissionMode.ts). Written only when a person chooses a mode (the first-run setup or Settings).
   */
  savedPermissionMode: {
    defaultValue: '' as PermissionMode | '',
    fromCookie: (): PermissionMode | '' | undefined => undefined,
    toCookie: (_v: PermissionMode | '') => {},
    serverKey: 'permissionMode',
    fromServer: (sc: Record<string, unknown>) => parsePermissionMode(sc.permissionMode),
    toServer: (v: PermissionMode | '') => ({ permissionMode: v }),
  },
  /**
   * The one-time dialogs seen, as the server keeps them (#1052; utils/firstRunSeen.ts). No cookie of its own: each
   * dialog keeps its own cookie, and either one saying "seen" is enough. Server writes add to the kept ones.
   */
  firstRunSeen: {
    defaultValue: {} as FirstRunSeen,
    fromCookie: (): FirstRunSeen | undefined => undefined,
    toCookie: (_v: FirstRunSeen) => {},
    serverKey: 'firstRunSeen',
    fromServer: (sc: Record<string, unknown>) => parseFirstRunSeen(sc.firstRunSeen),
    toServer: (v: FirstRunSeen) => ({ firstRunSeen: v }),
  },
  /* SettingDef<any>, not <unknown>: consumers compile this shipped source under
     their own strictFunctionTypes, where a narrow `toCookie: (v: string) => void`
     is contravariantly incompatible with `(value: unknown) => void`. */
} satisfies Record<string, SettingDef<any>>;

export type SettingsMap = typeof SETTINGS;
export type SettingName = keyof SettingsMap;

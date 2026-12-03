import type { UpdateCheckSetting } from '@plannotator/ui/hooks/useUpdateCheckSetting';
import type { CookieHostSetting } from '@plannotator/ui/hooks/useCookieHostSetting';
import React from 'react';
import type { Origin } from '@plannotator/shared/agents';
import type { UpdateInfo } from '@plannotator/ui/hooks/useUpdateCheck';
import { FeedbackButton, ApproveButton, ExitButton } from '@plannotator/ui/components/ToolbarButtons';
import { DecisionControl, type DecisionControlProps, type DecisionHandler } from '@plannotator/ui/components/DecisionControl';
import { QuestionProgressChip } from '@plannotator/ui/components/QuestionProgressChip';
import type { DecisionActionId, DecisionSpec } from '@plannotator/ui/utils/decisionSpec';
import { Settings } from '@plannotator/ui/components/Settings';
import { PlanHeaderMenu } from '@plannotator/ui/components/PlanHeaderMenu';
import type { CallbackConfig } from '@plannotator/ui/utils/callback';
import type { UIPreferences } from '@plannotator/ui/utils/uiPreferences';
import type { PermissionMode } from '@plannotator/ui/utils/permissionMode';
import type { AgentToolSetting } from '@plannotator/ui/utils/agentToolSetting';
import { SparklesIcon } from '@plannotator/ui/components/SparklesIcon';
import type { CompactPlanAction } from '@plannotator/ui/components/PlanHeaderMenu';
import { HtmlSurfaceControls } from '@plannotator/ui/components/HtmlSurfaceControls';
import { Tooltip } from '@plannotator/ui/components/Tooltip';
import { StartCutPath } from '@plannotator/ui/components/StartCutPath';
import { BundleSwitcher, type BundleSwitcherProps } from './BundleSwitcher';

/** Plannotator's refresh strings for the published control: the document
 * is a file on disk, so the refresh says so. */
export const PLANNOTATOR_HTML_REFRESH_LABELS = {
  refreshTitle: 'Refresh HTML from disk',
  refreshingTitle: 'Refreshing HTML from disk',
} as const;

interface AppHeaderProps {
  /** Mobile document-scroll surfaces let Safari own the top edge and scroll
   * this header with the page. Desktop keeps the incumbent sticky header. */
  sticky?: boolean;
  /** HTML annotate surface (raw HTML or live app): shows the pen toggle. */
  htmlSurface?: boolean;
  /** Interact/Annotate toggle for HTML and live-app surfaces: armed means
   *  clicks annotate; unarmed hands the page back its native interaction
   *  (text drag-selection commenting stays live either way). */
  htmlAnnotateArmed?: boolean;
  onToggleHtmlAnnotate?: () => void;
  /** Floating tools (sidebar tongue tabs + comment/attachments cluster) are
   *  fully removed from the DOM while hidden; this button is the way back. */
  htmlToolsHidden?: boolean;
  onToggleHtmlTools?: () => void;
  canRefreshHtml?: boolean;
  isRefreshingHtml?: boolean;
  onRefreshHtml?: () => void;
  /** Leave a linked HTML document. Passed only while one is open; the sidebar's
   *  own "Back to …" header is not reachable when the sidebar stays closed. */
  onHtmlLinkedDocBack?: () => void;
  /** "Back to <root file name>" for the control's tooltip and accessible name. */
  htmlLinkedDocBackDescription?: string;
  /** Compact touch layouts replace the brand mark with a task-focused entry
   * into the full-stage document navigator. Desktop never receives it. */
  compactTouchLayout?: boolean;
  compactNavigatorAvailable?: boolean;
  compactNavigatorOpen?: boolean;
  onCompactNavigatorToggle?: () => void;
  compactDocumentTitle?: string;
  compactSessionActions?: CompactPlanAction[];
  compactDocumentActions?: CompactPlanAction[];
  /** A review of several files: the "2 of 3 · mock.html ‹ ›" switcher beside
   *  the logo. Desktop only; the compact shell names the position in its
   *  title and offers previous/next in its Options menu. */
  bundleSwitcher?: BundleSwitcherProps;
  /** The open document's name beside the logo ("Plannotator / notes.md"),
   *  its full path or URL in a tooltip. Desktop only, and not drawn beside
   *  a `bundleSwitcher`, which already names the open file. */
  documentName?: { name: string; title?: string; cutsFromStart?: boolean };
  // Mode flags (stable after mount)
  isApiMode: boolean;
  annotateMode: boolean;
  archiveMode: boolean;
  goalSetupMode: boolean;
  goalSetupCanSubmit: boolean;
  goalSetupIsSubmitting: boolean;
  goalSetupSubmitLabel: string;
  isSharedSession: boolean;
  origin: Origin | null;

  // Dynamic state
  isSubmitting: boolean;
  isExiting: boolean;
  isPanelOpen: boolean;
  aiAvailable: boolean;
  isAIChatOpen: boolean;
  aiHasMessages: boolean;
  annotationCount: number;
  linkedDocIsActive: boolean;
  callbackShareUrlReady: boolean;
  canShareCurrentSession: boolean;
  /** `:::question` progress: the "N/M answered" chip beside the decision
   *  control. Absent (or total 0): no chip. */
  questionProgress?: { done: number; total: number; hasOpen: boolean; onJump: () => void };
  /** The review loop's count, informative only ("Round 2 · 3 open"): the
   *  round under way and the sent threads still open (experimental
   *  "persistent-comments"). Absent: nothing. */
  reviewRound?: { round: number; open: number };
  /** The review loop's Live mode switch: on, every thread is live and each
   *  new comment goes as soon as it is saved (experimental
   *  "persistent-comments"). Absent: no switch. */
  reviewLiveMode?: { on: boolean; onToggle: () => void };
  /** Plan review's decision control (#1057): the same DecisionControl as
   *  annotate, without the ghost Close (a plan review ends with a decision).
   *  App owns the spec and every handler; `menuFooter` carries the OpenCode
   *  agent picker or Claude Code's permission-mode line. */
  planDecision?: {
    spec: DecisionSpec;
    handlers: Record<DecisionActionId, DecisionHandler>;
    menuFooter?: DecisionControlProps['menuFooter'];
  };
  /** The unified annotate decision control (spec + handlers + close title).
   *  App owns the spec derivation and every handler; the header only mounts
   *  the control beside the ghost Close. Absent outside annotate mode. */
  annotateDecision?: {
    spec: DecisionSpec;
    handlers: Record<DecisionActionId, DecisionHandler>;
    closeTitle: string;
    /** Framed surfaces (raw-HTML srcdoc / live-app proxy): iframe focus
     *  dismisses the popover since clicks never reach the parent document. */
    dismissOnIframeFocus?: boolean;
  };
  /** Bumped by Mod+Shift+Enter to open the decision control's note composer. */
  decisionNoteRequest?: number;

  // Callback config (null when no bot callback)
  callbackConfig: CallbackConfig | null;

  // Settings props
  taterMode: boolean;
  mobileSettingsOpen: boolean;
  gitUser: string | undefined;
  /** Present when the server advertises the auto-update setting; Settings shows its switch. */
  autoUpdateSetting?: { env?: boolean };
  updateCheckSetting?: UpdateCheckSetting;
  /** "Open Plannotator at plannotator.localhost" (#2184); Settings shows its row when present. */
  cookieHostSetting?: CookieHostSetting;
  /** The `plannotator` agent tool switch (parseAgentToolSetting of serverConfig); Settings shows its row. */
  agentToolSetting?: AgentToolSetting;
  onAgentToolChange?: (enabled: boolean) => Promise<void>;
  /** This session offers the Agent TUI, so Settings shows its Position row. */
  agentTerminalAvailable: boolean;
  /** The browser exposes WebMCP, so Settings shows the "Agent tools" opt-out.
   *  Nothing in the header renders for this alone. */
  webmcpAvailable?: boolean;
  /** The open document is markdown or text, so Settings offers Text size and Document font (raw HTML and diagram files draw themselves). */
  documentTextSizeAvailable?: boolean;
  /** A browser agent has completed at least one tool call in this session.
   *  Only then does the unobtrusive "Agent" indicator appear. */
  agentConnected?: boolean;

  // Handlers — App owns all decision logic, header just calls these
  onCallbackFeedback: () => void;
  onCallbackApprove: () => void;
  onAnnotateExit: () => void;
  onGoalSetupExit: () => void;
  onGoalSetupSubmit: () => void;
  onAnnotationPanelToggle: () => void;
  onAIChatToggle: () => void;
  onArchiveCopy: () => void;
  onArchiveDone: () => void;
  onTaterModeChange: (enabled: boolean) => void;
  onIdentityChange: (oldId: string, newId: string) => void;
  onUIPreferencesChange: (prefs: UIPreferences) => void;
  /** Settings changed Claude Code's permission mode (plan review). */
  onPermissionModeChange?: (mode: PermissionMode) => void;
  onOpenSettings: () => void;
  onCloseSettings: () => void;
  onOpenExport: () => void;
  onCopyAgentInstructions: () => void;
  onDownloadAnnotations: () => void;
  onPrint: () => void;
  onCopyShareLink: () => void;
  onOpenImport: () => void;
  onSaveToObsidian: () => void;
  onSaveToBear: () => void;
  onSaveToOctarine: () => void;
  onSaveToNotion?: () => void;

  // PlanHeaderMenu config
  appVersion: string;
  updateInfo?: UpdateInfo | null;
  isWSL?: boolean;
  agentInstructionsEnabled: boolean;
  obsidianConfigured: boolean;
  bearConfigured: boolean;
  octarineConfigured: boolean;
  notionConfigured?: boolean;
}

export const AppHeader = React.memo<AppHeaderProps>(({
  sticky = true,
  htmlSurface,
  htmlAnnotateArmed,
  onToggleHtmlAnnotate,
  htmlToolsHidden,
  onToggleHtmlTools,
  canRefreshHtml,
  isRefreshingHtml,
  onRefreshHtml,
  onHtmlLinkedDocBack,
  htmlLinkedDocBackDescription,
  compactTouchLayout = false,
  compactNavigatorAvailable = false,
  compactNavigatorOpen = false,
  onCompactNavigatorToggle,
  compactDocumentTitle,
  compactSessionActions,
  compactDocumentActions,
  bundleSwitcher,
  documentName,
  isApiMode,
  annotateMode,
  archiveMode,
  goalSetupMode,
  goalSetupCanSubmit,
  goalSetupIsSubmitting,
  goalSetupSubmitLabel,
  isSharedSession,
  origin,
  isSubmitting,
  isExiting,
  isPanelOpen,
  aiAvailable,
  isAIChatOpen,
  aiHasMessages,
  annotationCount,
  linkedDocIsActive,
  callbackShareUrlReady,
  canShareCurrentSession,
  questionProgress,
  reviewRound,
  reviewLiveMode,
  annotateDecision,
  planDecision,
  decisionNoteRequest,
  callbackConfig,
  taterMode,
  mobileSettingsOpen,
  gitUser,
  autoUpdateSetting,
  updateCheckSetting,
  cookieHostSetting,
  agentToolSetting,
  onAgentToolChange,
  agentTerminalAvailable,
  webmcpAvailable = false,
  documentTextSizeAvailable = false,
  agentConnected = false,
  onCallbackFeedback,
  onCallbackApprove,
  onAnnotateExit,
  onGoalSetupExit,
  onGoalSetupSubmit,
  onAnnotationPanelToggle,
  onAIChatToggle,
  onArchiveCopy,
  onArchiveDone,
  onTaterModeChange,
  onIdentityChange,
  onUIPreferencesChange,
  onPermissionModeChange,
  onOpenSettings,
  onCloseSettings,
  onOpenExport,
  onCopyAgentInstructions,
  onDownloadAnnotations,
  onPrint,
  onCopyShareLink,
  onOpenImport,
  onSaveToObsidian,
  onSaveToBear,
  onSaveToOctarine,
  onSaveToNotion,
  appVersion,
  updateInfo,
  isWSL,
  agentInstructionsEnabled,
  obsidianConfigured,
  bearConfigured,
  octarineConfigured,
  notionConfigured = false,
}) => {
  return (
    <header
      data-app-header="true"
      className={`${compactTouchLayout ? 'h-[52px] grid grid-cols-[44px_minmax(0,1fr)_44px] items-center px-1' : 'h-12 flex items-center justify-between px-2 md:px-4'} border-b border-border/50 bg-card/50 backdrop-blur-xl z-[50] ${sticky ? 'sticky top-0' : 'relative'}`}
    >
      <div className={compactTouchLayout ? 'flex items-center justify-start' : 'flex min-w-0 items-center gap-2'}>
        {compactTouchLayout ? (
          compactNavigatorAvailable && onCompactNavigatorToggle ? (
            <CompactPlanNavigatorTrigger
              open={compactNavigatorOpen}
              onToggle={onCompactNavigatorToggle}
            />
          ) : (
            <span className="block h-11 w-11" aria-hidden="true" />
          )
        ) : (
          <>
            <AppHeaderLogo />
            {bundleSwitcher ? (
              <BundleSwitcher {...bundleSwitcher} />
            ) : documentName ? (
              <HeaderDocumentName {...documentName} />
            ) : null}
          </>
        )}
      </div>

      {compactTouchLayout && (
        <div
          data-pn-compact-document-title="true"
          className="min-w-0 px-2 text-center text-sm font-medium tracking-tight text-foreground"
          title={compactDocumentTitle}
        >
          <span className="block truncate">{compactDocumentTitle || 'Plan'}</span>
        </div>
      )}

      <div className={`flex items-center gap-1 md:gap-2 ${compactTouchLayout ? 'justify-end' : 'shrink-0'}`}>
        {/* Bot callback buttons — only shown when ?cb=&ct= params are present */}
        {!compactTouchLayout && callbackConfig && !isApiMode && isSharedSession && (
          <>
            <div className="w-px h-5 bg-border/50 mx-1 hidden md:block" />
            <FeedbackButton
              onClick={onCallbackFeedback}
              disabled={isSubmitting || !callbackShareUrlReady}
              isLoading={isSubmitting}
              title="Send feedback to bot"
            />
            <ApproveButton
              onClick={onCallbackApprove}
              disabled={isSubmitting || !callbackShareUrlReady}
              isLoading={isSubmitting}
              title="Approve design and notify bot"
            />
          </>
        )}

        {!compactTouchLayout && isApiMode && !linkedDocIsActive && archiveMode && (
          <>
            <button
              onClick={onArchiveCopy}
              className="px-2.5 py-1 rounded-md text-xs font-medium transition-all bg-muted text-foreground hover:bg-muted/80 border border-border"
              title="Copy plan content"
            >
              <span className="hidden md:inline">Copy</span>
              <svg className="w-4 h-4 md:hidden" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
            </button>
            <button
              onClick={onArchiveDone}
              className="px-2.5 py-1 rounded-md text-xs font-medium transition-all bg-success text-success-foreground hover:opacity-90"
              title="Close archive"
            >
              Done
            </button>
          </>
        )}

        {!compactTouchLayout && isApiMode && !linkedDocIsActive && goalSetupMode && (
          <>
            <ExitButton
              onClick={onGoalSetupExit}
              disabled={isExiting || goalSetupIsSubmitting}
              isLoading={isExiting}
              title="Close goal setup without submitting"
            />
            <ApproveButton
              onClick={onGoalSetupSubmit}
              disabled={!goalSetupCanSubmit || goalSetupIsSubmitting || isExiting}
              isLoading={goalSetupIsSubmitting}
              label={goalSetupSubmitLabel}
              loadingLabel="Submitting..."
              mobileLabel="Submit"
              title={goalSetupSubmitLabel}
            />
            <div className="w-px h-5 bg-border/50 mx-1 hidden md:block" />
          </>
        )}

        {!compactTouchLayout && isApiMode && (!linkedDocIsActive || annotateMode) && !archiveMode && !goalSetupMode && (
          <>
            {reviewRound && (
              <span data-review-loop-count="" className="mr-1 hidden whitespace-nowrap text-[11px] text-muted-foreground md:inline">
                Round {reviewRound.round} · {reviewRound.open} open
              </span>
            )}
            {reviewLiveMode && (
              <button
                type="button"
                data-review-live-mode=""
                aria-pressed={reviewLiveMode.on}
                onClick={reviewLiveMode.onToggle}
                title={reviewLiveMode.on
                  ? 'Live mode is on: every thread is live and each new comment goes as soon as it is saved. Click to turn it off.'
                  : 'Turn Live mode on: every thread live, and each new comment sent as soon as it is saved.'}
                className={`mr-1 hidden items-center whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] md:inline-flex ${reviewLiveMode.on ? 'ib-sentc-chip ib-sentb-live' : 'border border-border/60 text-muted-foreground hover:text-foreground'}`}
              >
                {'\u26a1'} Live mode
              </button>
            )}
            {questionProgress && questionProgress.total > 0 && (
              <QuestionProgressChip
                done={questionProgress.done}
                total={questionProgress.total}
                hasOpen={questionProgress.hasOpen}
                onJump={questionProgress.onJump}
              />
            )}
            {annotateMode ? (
              <>
                <ExitButton
                  appearance="ghost"
                  onClick={onAnnotateExit}
                  disabled={isSubmitting || isExiting}
                  isLoading={isExiting}
                  title={annotateDecision?.closeTitle}
                />
                {annotateDecision && (
                  <DecisionControl
                    spec={annotateDecision.spec}
                    handlers={annotateDecision.handlers}
                    busy={isSubmitting || isExiting}
                    isLoading={isSubmitting}
                    dismissOnIframeFocus={annotateDecision.dismissOnIframeFocus}
                    openNoteRequest={decisionNoteRequest}
                  />
                )}
              </>
            ) : planDecision ? (
              <DecisionControl
                spec={planDecision.spec}
                handlers={planDecision.handlers}
                busy={isSubmitting}
                isLoading={isSubmitting}
                menuFooter={planDecision.menuFooter}
                openNoteRequest={decisionNoteRequest}
              />
            ) : null}

            <div className="w-px h-5 bg-border/50 mx-1 hidden md:block" />
          </>
        )}

        {/* HTML and live-app surfaces only: back (while a linked document is
            open), the eye (show/hide tools, the only way back from hidden),
            the refresh, and the Interact/Annotate pen, in that order. The
            published control carries the markup; the compact touch shell
            offers the same actions in its Options menu instead
            (compactDocumentActions in App: Back to <file>, Show/Hide tools,
            Interact/Annotate, Refresh from disk). */}
        {htmlSurface && (onToggleHtmlTools || onToggleHtmlAnnotate || onHtmlLinkedDocBack) && (
          <HtmlSurfaceControls
            compact={compactTouchLayout}
            armed={!!htmlAnnotateArmed}
            onToggleArmed={onToggleHtmlAnnotate}
            toolsHidden={!!htmlToolsHidden}
            onToggleTools={onToggleHtmlTools}
            canRefresh={!!canRefreshHtml && !!onRefreshHtml}
            onRefresh={() => onRefreshHtml?.()}
            isRefreshing={!!isRefreshingHtml}
            onBack={onHtmlLinkedDocBack}
            backDescription={htmlLinkedDocBackDescription}
            labels={PLANNOTATOR_HTML_REFRESH_LABELS}
          />
        )}

        {/* WebMCP activity indicator. Deliberately absent until a browser
            agent has completed a tool call: the API merely existing must not
            change the page (maintainer ruling). Non-interactive; the opt-out
            lives in Settings. */}
        {!compactTouchLayout && agentConnected && (
          <span
            data-webmcp-indicator="true"
            className="hidden md:inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
            title="A browser agent has used Plannotator's tools in this session. Its comments are marked browser-agent. Turn the tools off in Settings."
          >
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
            Agent
          </span>
        )}

        {/* Annotations panel toggle */}
        {!compactTouchLayout && !goalSetupMode && (
          <button
            onClick={onAnnotationPanelToggle}
            className={`relative p-1.5 rounded-md text-xs font-medium transition-all ${
              isPanelOpen
                ? 'bg-primary/15 text-primary'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted'
            }`}
            title={isPanelOpen ? 'Hide annotations' : 'Show annotations'}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z" />
            </svg>
            {annotationCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] flex items-center justify-center rounded-full bg-primary text-[8px] font-bold text-primary-foreground px-0.5">
                {annotationCount > 99 ? '99+' : annotationCount}
              </span>
            )}
          </button>
        )}
        {!compactTouchLayout && !goalSetupMode && aiAvailable && (
          <button
            onClick={onAIChatToggle}
            className={`relative p-1.5 rounded-md text-xs font-medium transition-all ${
              isAIChatOpen
                ? 'bg-primary/15 text-primary'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted'
            }`}
            title={isAIChatOpen ? 'Hide AI chat' : 'Show AI chat'}
            aria-label={isAIChatOpen ? 'Hide AI chat' : 'Show AI chat'}
          >
            <SparklesIcon className="w-4 h-4" />
            {aiHasMessages && !isAIChatOpen && (
              <span className="absolute top-0 right-0 w-1.5 h-1.5 rounded-full bg-primary" />
            )}
          </button>
        )}

        {/* Settings dialog (controlled, button hidden — opened from PlanHeaderMenu) */}
        <div className="hidden">
          <Settings
            taterMode={taterMode}
            onTaterModeChange={onTaterModeChange}
            onIdentityChange={onIdentityChange}
            origin={origin}
            mode={annotateMode ? 'annotate' : 'plan'}
            annotateParity
            showHtmlAnnotateStartup={Boolean(onToggleHtmlAnnotate)}
            onUIPreferencesChange={onUIPreferencesChange}
            onPermissionModeChange={onPermissionModeChange}
            externalOpen={mobileSettingsOpen}
            onExternalClose={onCloseSettings}
            gitUser={gitUser}
            autoUpdateSetting={autoUpdateSetting}
            updateCheckSetting={updateCheckSetting}
            cookieHostSetting={cookieHostSetting}
            agentToolSetting={agentToolSetting}
            onAgentToolChange={onAgentToolChange}
            agentTerminalAvailable={agentTerminalAvailable}
            webmcpAvailable={webmcpAvailable}
            showDocumentTextSize={documentTextSizeAvailable}
            showDocumentFont={documentTextSizeAvailable}
          />
        </div>

        <PlanHeaderMenu
          appVersion={appVersion}
          updateInfo={updateInfo}
          origin={origin}
          isWSL={isWSL}
          onOpenSettings={onOpenSettings}
          onOpenExport={onOpenExport}
          onCopyAgentInstructions={onCopyAgentInstructions}
          onDownloadAnnotations={onDownloadAnnotations}
          onPrint={onPrint}
          onCopyShareLink={onCopyShareLink}
          onOpenImport={onOpenImport}
          onSaveToObsidian={onSaveToObsidian}
          onSaveToBear={onSaveToBear}
          onSaveToOctarine={onSaveToOctarine}
          onSaveToNotion={onSaveToNotion}
          sharingEnabled={canShareCurrentSession}
          isApiMode={isApiMode}
          agentInstructionsEnabled={agentInstructionsEnabled}
          obsidianConfigured={!archiveMode && !goalSetupMode && obsidianConfigured}
          bearConfigured={!archiveMode && !goalSetupMode && bearConfigured}
          octarineConfigured={!archiveMode && !goalSetupMode && octarineConfigured}
          notionConfigured={!archiveMode && !goalSetupMode && notionConfigured}
          compactTouchLayout={compactTouchLayout}
          compactSessionActions={compactSessionActions}
          compactDocumentActions={compactDocumentActions}
        />
      </div>
    </header>
  );
});

export const CompactPlanNavigatorTrigger = ({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) => (
  <button
    id="pn-compact-plan-navigator-trigger"
    type="button"
    onClick={onToggle}
    data-pn-touch-target="true"
    data-pn-touch-target-icon="true"
    data-pn-compact-navigator-trigger="true"
    className={`flex h-11 w-11 items-center justify-center rounded-lg text-sm font-semibold tracking-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 ${
      open
        ? 'bg-primary/15 text-primary'
        : 'text-foreground hover:bg-muted'
    }`}
    aria-label={open ? 'Close plan navigator' : 'Open plan navigator'}
    aria-expanded={open}
    aria-controls="pn-compact-plan-navigator"
    title={open ? 'Close navigator' : 'Navigate plan'}
  >
    <svg className="h-[18px] w-[18px] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 6h14M5 12h14M5 18h9" />
    </svg>
    <span className="sr-only">Plan navigation</span>
  </button>
);

/** "/ notes.md" after the logo: the name cut with an ellipsis when the header
 *  runs short, the full path in the app's tooltip (and to screen readers).
 *  A path (a folder session's folder) is cut from the start instead, so the
 *  folder's own name stays whole. The tooltip wraps a long path rather than
 *  running off a narrow window. */
const HeaderDocumentName: React.FC<{ name: string; title?: string; cutsFromStart?: boolean }> = ({ name, title, cutsFromStart }) => {
  const descriptionId = React.useId();
  const label = (
    <span
      data-header-document-name="true"
      className={`min-w-0 ${cutsFromStart ? 'flex' : 'truncate'} text-sm text-foreground/90 rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`}
      tabIndex={title ? 0 : undefined}
      aria-describedby={title ? descriptionId : undefined}
    >
      {cutsFromStart ? <StartCutPath path={name} /> : name}
    </span>
  );
  return (
    <div className="flex min-w-0 items-center gap-2 md:gap-2.5 pl-0.5">
      <span className="shrink-0 text-sm text-muted-foreground/60" aria-hidden="true">/</span>
      {title ? (
        <>
          <Tooltip
            content={<span className="block max-w-[min(560px,calc(100vw-2rem))] whitespace-normal font-mono [overflow-wrap:anywhere]">{title}</span>}
            side="bottom"
            align="start"
            delayDuration={400}
          >
            {label}
          </Tooltip>
          <span id={descriptionId} className="sr-only">{title}</span>
        </>
      ) : label}
    </div>
  );
};

const AppHeaderLogo = () => (
  <div className="flex items-center gap-2 md:gap-3">
    <a
      href="https://plannotator.ai"
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-1.5 md:gap-2 hover:opacity-80 transition-opacity"
    >
      <span className="text-sm font-semibold tracking-tight">Plannotator</span>
    </a>
  </div>
);

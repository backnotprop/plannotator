/**
 * Plannotator Inbox server: one long-lived local process per machine
 * (`plannotator inbox`), Bun-only. Pi and OpenCode are its clients; it needs
 * no node:http mirror.
 *
 * LOCAL ONLY by default: it always binds 127.0.0.1 and ignores
 * PLANNOTATOR_REMOTE and PLANNOTATOR_PORT. It holds tokens and everything
 * agents sent, so a wide bind with no auth is not acceptable. "Over your
 * tailnet" (`plannotator inbox --tailscale`, PLANNOTATOR_INBOX_TAILSCALE,
 * config.json `inboxTailscale`; inbox-tailscale.ts) publishes the window
 * through `tailscale serve` to a second loopback listener that lets in only
 * the Tailscale login that owns this machine, and hands it no connection
 * route, no `/mcp` and no device door (`via: "tailnet"` below). Plannotator
 * is single player: the owner over the tailnet has what the computer has,
 * and every other Tailscale account gets the refusal page
 * (`@plannotator/shared/inbox/tailnet-refusal`). A paired phone reaches it through the device door only, over a path the
 * person switched on ("Reach from my tailnet": a door-only listener that
 * `tailscale serve` points at, inbox-devices.ts; "Reach from this Wi-Fi": a
 * door-only TLS listener on every interface, inbox-lan.ts). All of the phone
 * surface exists only when PLANNOTATOR_INBOX_PHONES (or config.json
 * `inboxPhones`) turns it on, until the iPhone app ships. Port: the
 * last one it had (from the registry) first, else random; never 19432.
 *
 * Security, on every request, in order:
 *  1. The Host allowlist (request-host-guard.ts), local rule: loopback names.
 *     The device door, `/api/inbox/device/*` (no Origin, a phone's bearer
 *     token, an allowlist), sits beside the window here; the tailnet and the
 *     Wi-Fi reach it through their own door-only listeners, never here.
 *     The tailnet listener checks its own Host (the served MagicDNS name),
 *     the owner's `Tailscale-User-Login` and `Sec-Fetch-Site` instead, then
 *     hands the request here marked `tailnet`.
 *  2. `/mcp`: any Origin and any non-loopback Host is refused (a browser is
 *     never an MCP client here), and the tailnet never reaches it.
 *  3. Connection routes (`/api/inbox/control/*`, `/api/inbox/bridge/*`): a
 *     loopback Host naming this port, no Origin, and the registry's bearer
 *     token (the pull-bridge pattern).
 *  4. State-changing window routes: `isSameOriginOrNoOrigin`, then the
 *     `serverSession` nonce (409 for a tab left open on an older Inbox).
 * No CORS headers anywhere, so another site cannot read an answer.
 */

import { INBOX_FIRST_ID, isInboxBoxId, type InboxBoxId, type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import { createAgentTellRoute } from "./inbox-agent-command";
import { createLaunchedSessions } from "./inbox-launched-sessions";
import { commandAuthorOf } from "./inbox-command-by";
import { INBOX_AGENT_READER, INBOX_AGENT_READER_HEADER } from "@plannotator/shared/inbox/agent-pairing";
import { inboxSettingsSources } from "./inbox-settings-sources";
import { inboxHabitParagraph, inboxHabits } from "@plannotator/shared/inbox/habit";
import { isInboxCloudHost } from "@plannotator/core/inbox-cloud";
import { inboxCanRemove, inboxCardStartTitle } from "@plannotator/core/inbox-types";
import type { InboxQuestionRecord, InboxStepsPresence } from "@plannotator/core/inbox-types";
import { decisionQueueItem, INBOX_ASSISTANT_WAITING_HOST, INBOX_INTO_TURN_MARK, INBOX_LINKED_MARKS, INBOX_PROMPT_HOSTS, inboxMachineTags, inboxRowsBy, inboxSectionWaitsOnPerson, inboxRowInDone, inboxTagColoursOf, isInboxCombineRun, type InboxRowsBy, isAgentAuthor, isPersonAuthor } from "@plannotator/core/inbox-types";
import { inboxDiffOptionsOf, inboxDiffOptionsSaved, parseInboxDiffOptionsChange } from "./inbox-diff-options";
import { inboxReviewAnalysisOf, parseInboxReviewAnalysisChange } from "./inbox-review-analysis";
import { listIntroAtStart, listIntroDue, listIntroLookPicked } from "./inbox-list-intro";
import { codeReviewOfferAtStart, codeReviewOfferDue } from "./inbox-code-review-offer";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { freemem, homedir, totalmem } from "node:os";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { addFolderGate, folderHeld } from "@plannotator/shared/inbox/folder-asks";
import { createInboxFolderGate, unansweredToolCall } from "./inbox-folder-gate";
import { inboxMcpReadForm, inboxMcpToolLabel } from "./inbox-mcp-tool-names";
import { timingSafeEqual } from "node:crypto";
import { type InboxSidebarLayout } from "@plannotator/core/inbox-sidebar";
import { inboxSidebarOff, inboxSidebarState, saveInboxSidebar } from "./inbox-sidebar-save";
import { createConnectPillOff, firstAgentMessageAt, sidebarCustomizedByPerson } from "./inbox-connect-pill-off";
import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  INBOX_APP_ID,
  INBOX_CARD_COLUMNS,
  INBOX_CARD_LIVE_COLUMNS,
  INBOX_CARD_AUTO_SHIP_COLUMNS,
  inboxCardAutoShip,
  inboxCardColumnOf,
  inboxCardsTwice,
  inboxCardRefsOf,
  inboxCardShipPrs,
  inboxCardMarkRef,
  isInboxCardDropUnseen,
  inboxCardColumnIndex,
  INBOX_CARD_MARKS_MAX,
  type InboxCardColumn,
  type InboxCardWire,
  type InboxCardMark,
  type InboxCardRef,
  INBOX_SOUND_DEFAULT_VOLUME,
  INBOX_TEXT_SIZE_DEFAULT,
  INBOX_ROWS_OPTIONS,
  INBOX_TOUR_VERSION,
  type InboxTourChange,
  type InboxTourState,
  INBOX_CODEX_HOST,
  inboxLaunchInOrca,
  inboxLaunchInT3,
  INBOX_VIBE_HOST,
  INBOX_QWEN_HOST,
  isQwenSessionId,
  INBOX_T3_HOST,
  isT3ThreadId,
  INBOX_ANTIGRAVITY_DATA_DIRS,
  INBOX_ANTIGRAVITY_HOST,
  INBOX_ANTIGRAVITY_NAME,
  INBOX_MUSE_HOST,
  INBOX_CONDUCTOR_HOST,
  INBOX_MUSE_NAME,
  INBOX_GROK_HOST,
  INBOX_GROK_NAME,
  INBOX_ACP_TABLE_AGENTS,
  INBOX_ANTIGRAVITY_LINK_COMMAND,
  antigravityCallNamesConversation,
  antigravityConversationOfCall,
  INBOX_MCP_WAKING_HOSTS,
  INBOX_WAKING_HOSTS,
  INBOX_HOST_NAMES,
  codexThreadOfCall,
  codexTurnStartedAt,
  isCodexThreadId,
  isInboxId,
  isInboxSoundVolume,
  inboxSoundWhen,
  INBOX_SOUND_WHEN,
  isInboxTextSize,
  type InboxTextSize,
  normalizeInboxFont,
  isInboxReactionEmoji,
  parseInboxReaction,
  parseInboxSavedReactions,
  parseInboxReactionChange,
  applyInboxReactionChange,
  INBOX_SAVED_REACTIONS_MAX,
  type InboxReaction,
  inboxRowsList,
  inboxRowsRead,
  inboxRowsSaved,
  INBOX_ROWS_DEFAULTS_VERSION,
  INBOX_ROWS_DEFAULT,
  type InboxRowsOption,
  type InboxHealth,
  type InboxLine,
  type InboxAgent,
  type InboxAgentsGroup,
  type InboxListRow,
  type InboxMessage,
  type InboxSentFrom,
  type InboxProject,
  type InboxProjectRepo,
  type InboxRestartAgents,
  type InboxTag,
  type InboxThread,
} from "@plannotator/core/inbox-types";
import { checkServerSession, createServerSessionNonce, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import {
  INBOX_REMINDER_HOSTS,
  INBOX_TOOL_HOSTS,
  cookieHostState,
  inboxChapterDiagramsOn,
  inboxDecisionModeEnvOff,
  inboxDecisionModeOn,
  inboxCanvasOn,
  loadConfig,
  saveCookieHost,
  parseExperimentalEnv,
  resolveExperimental,
  savedExperimental,
  parseInboxToolEnv,
  resolveInboxMcpCommand,
  resolveInboxPhones,
  resolveInboxPort,
  resolveInboxPublicUrl,
  resolveInboxTool,
  saveConfig,
  loadConfigOrNull,
  configuredInboxTool,
  inboxToolWith,
  configuredInboxReminder,
  resolveInboxReminder,
  type InboxToolHost,
  type PlannotatorConfig,
  type ThemeConfig,
} from "@plannotator/shared/config";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { decodePathSegment } from "@plannotator/shared/path-segment";
import { normalizeStableVersion, readUpdateState } from "@plannotator/shared/update-check";
import { scheduleDailyPing } from "@plannotator/shared/daily-ping";
import { isLoopbackHostHeader, isLoopbackForwardedFor } from "@plannotator/shared/loopback-host";
import { encodeAppHtml, negotiateAppHtmlEncoding, prepareAppHtml } from "@plannotator/shared/app-html";
import { openPackedApp, packedAppResponse, PACKED_ASSET_ROUTE_PREFIX, PACKED_ASSETS_MARKER } from "@plannotator/shared/packed-app";
import { encodeInboxResponse } from "./inbox-encoding";
import type { InboxSearchIndex, InboxSearchIndexOptions } from "@plannotator/shared/inbox/search";
import { DecisionDataAborted, decisionDataCsv, decisionDataSummary, readDecisionLines } from "@plannotator/shared/inbox/decision-data";
import { createInboxSearchRoutes, INBOX_SEARCH_RECENT_PATH, recentSearchesQuotedReader } from "./inbox-search";
import { createInboxCombine } from "./inbox-combine";
import { createInboxMove, placementLinks } from "./inbox-move";
import { createAgentInboxes, createInboxJoin } from "./inbox-agent-inboxes";
import { createInboxesLinked, linkedMarks } from "./inbox-several-linked";
import { createInboxCombineFar, type InboxCombineFar } from "./inbox-combine-far";
import { batchMovedOn, markMovedOn } from "./inbox-held-marks";
import { combineArchiveAgain, combineArchiveSkip } from "./inbox-combine-guard";
import { createInboxSkillsCache, inboxSkillsBlockFor, inboxSkillsRouteAsync } from "./inbox-skills";
import { assertTestHome } from "./test-home-guard";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { answerSemDiffRequest, createSemDiffAssets, isSemDiffRequest, type SemDiffSource } from "@plannotator/shared/sem-diff-assets";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { inboxPlanWindowRefusal } from "@plannotator/core/inbox-actions";
import { inboxLaunchedWakeOf } from "@plannotator/core/inbox-run-line";
import { createInboxReplyLaunch, replyStartsSession } from "./inbox-reply-launch";
import { createInboxReplyStarts } from "./inbox-reply-starts";
import { foldCheckoutFolderProjects } from "./inbox-checkout-folders";
import { combineSuggestions } from "./inbox-combine-suggestions";
import { createInboxTidy } from "./inbox-tidy";
import { createInboxListBatch, createInboxListVersions } from "./inbox-list-delta";
import { createInboxListFrames } from "./inbox-list-frames";
import { hasMovingDelivery, inboxAgentsApart } from "@plannotator/core/inbox-list-delta";
import { inboxMovedBoth, type InboxMoved } from "@plannotator/core/inbox-types";
import { debugRoute, INBOX_DEBUG_PATH, pullCloseFields, pullKeyForLog, resolveInboxDebug } from "@plannotator/shared/inbox/debug-log";
import { createThreadUpdates } from "./inbox-thread-updates";
import { firstThreadWindow } from "./inbox-thread-window";
import { inboxTimerStats, nameTimedRoute, perfPhase, retainPerfPhases, syncSection, watchLoopStalls, withServerTiming } from "./inbox-perf";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";
import { compareRanked } from "@plannotator/core/inbox-priority";
import { compareProjectNames } from "@plannotator/core/inbox-project-labels";
import { saveUpdateSwitches, updateSwitchesState } from "./inbox-update-switches";
import { inboxPromptsModel, parseInboxPromptsChange, saveInboxPromptsChange } from "./inbox-prompts";
import { createInboxDontAsk } from "./inbox-dont-ask";
import { permissionCovered } from "@plannotator/core/inbox-permission-scope";
import { inboxRulesModel } from "./inbox-rules";
import { askedBefore, forgeChangedSince } from "./inbox-asked-before";
import { InboxCatchUpError, InboxStore, type InboxDiskUsage, type InboxStoredMessageLine } from "@plannotator/shared/inbox/store";
import { InboxByteChunks, inboxEventPayload, inboxEventPayloadParts } from "./inbox-event-payload";
import { inboxClaimDirs } from "@plannotator/shared/inbox/claims";
import { INBOX_DB_FILE, inboxReturnHoldFromEnv, returnFromSqlite } from "@plannotator/shared/inbox/store-log/sqlite-return/return";
import { inboxSavedIndex } from "@plannotator/shared/inbox/store-log/saved-index-bun";
import { INBOX_TIDY_WITHDRAWN_HOST, inboxTidyBodyStepsOff, inboxTidyIsStepsOnly, inboxTidyStepsOnlyWakes } from "@plannotator/shared/inbox/tidy";
import { inboxArchivedRows, inboxListSections, inboxRowArchived } from "@plannotator/shared/inbox/list";
import { archiveProject, markProjectRead, unarchiveProject, unmarkProjectRead } from "@plannotator/shared/inbox/project-batch";
import { messageReaskInput, reaskAllReachable, reaskThreadAll } from "@plannotator/shared/inbox/reask-all";
import {
  INBOX_ASK_BRIDGE_PREFIX,
  INBOX_ASK_WAITS_FIELD,
  INBOX_BRIDGE_INTO_TURN_EVENT, INBOX_BRIDGE_STEPS_EVENT,
  INBOX_BRIDGE_WORDS_EVENT,
  INBOX_BRIDGE_MESSAGE_EVENT,
  INBOX_MESSAGES_WANTED_FIELD,
  INBOX_BRIDGE_SUBAGENTS_EVENT,
  INBOX_SUBAGENTS_DO_FIELD,
  INBOX_SUBAGENTS_SEEN_FIELD,
  INBOX_SUBAGENTS_WANTED_FIELD,
  INBOX_STEPS_WANTED_FIELD,
  INBOX_BRIDGE_EVENT_PATH,
  INBOX_BRIDGE_POLL_MAX_MS,
  INBOX_BRIDGE_POLL_PATH,
  inboxHandedAwayLine,
  inboxHandoffLine,
  inboxReaskItemsOf,
  INBOX_MAX_REQUEST_BYTES,
  INBOX_REMOVED_ACTION,
  INBOX_REMOVED_ACTION_TEXT,
  INBOX_SEND_NOW_POLL_FIELD,
  INBOX_AUTO_RELOAD_POLL_FIELD,
  INBOX_SESSION_LIVE_MS,
  INBOX_STEER_POLLS_POLL_FIELD,
  INBOX_TAGS_POLL_FIELD,
  INBOX_PLAN_LIMITS_POLL_FIELD,
  inboxStopNoticeId,
  type InboxPlace,
  type InboxReplyCommand,
} from "@plannotator/shared/inbox/connection";
import {
  createInboxToken,
  inboxRegistryPath,
  isOwnDataDir,
  probeInboxData,
  inboxHome,
  inboxPortMovedLine,
  inboxSessionLineage,
  readInboxRegistry,
  writeInboxRegistry,
  type InboxRegistryEntry,
} from "@plannotator/shared/inbox/registry";
import { openBrowser } from "./browser";
import { isAddressInUseError } from "./remote";
import { createRequestHostGuard } from "./request-host-guard";
import { markPlannotatorResponse, withPlannotatorServerHeader } from "./plannotator-server-marker";
import { createInboxMcpServer, INBOX_BOARD_OFF_TEXT, INBOX_STEPS_OFF_TEXT, inboxMcpInitializeClient, inboxNoticeReaches, resolveInboxMcpReminder, type InboxMcpClient, type InboxMcpContext } from "./inbox-mcp";
import { withoutOffSteps } from "./inbox-mcp-steps";
import { guideReviewOf, guidePullKey, inboxGuideFileContents, inboxGuideRoute } from "./inbox-guides";
import { guideReviewImage, pullReviewImage, reviewImageHttp } from "./inbox-review-image";
import { guideReviewMarkdownImage, pullReviewMarkdownImage } from "./inbox-review-markdown-image";
import { guidePackageChanges, packageCardOn, pullPackageChanges } from "./inbox-package-changes";
import { createInboxRepoCache, type InboxProjectRepoRead } from "./inbox-repos";
import { createGitlabHosts, unnamedForgeHost, type GitlabHosts } from "./inbox-gitlab-hosts";
import { createProjectRepoHost } from "./inbox-project-host";
import { createInboxForgejoHosts, type ForgejoHosts } from "./inbox-forgejo-hosts";
import { classifyForgeHost, normalizeForgeHost } from "@plannotator/core/forge-refs";
import { systemSetupRoute } from "./inbox-system-setup";
import { SYSTEM_READ_PATHS, systemFilesCache, systemReadRoute, systemSwitch } from "./inbox-system";
import { createInboxCanvas } from "./inbox-canvas";
import { canvasAgentRoute } from "./inbox-canvas-agent";
import { canvasSwitch, INBOX_CANVAS_OFF_ANSWER } from "./inbox-canvas-switch";
import { capabilityNoteOf, postCapabilityNotes } from "./inbox-capability-note";
import { capabilityRoute, type InboxCapabilityContext } from "./inbox-capability-agent";
import { farSwarmAnswer, swarmAddBody, swarmRoute, swarmWindowRoute } from "./inbox-swarm-route";
import { convertToSwarm, swarmConvertBody } from "./inbox-swarm-convert";
import { inboxSwarmContext } from "./inbox-swarm-context";
import { createSwarmMoves } from "./inbox-swarm-moves";
import { swarmWakeOf } from "./inbox-swarm-wake";
import { swarmWire } from "@plannotator/shared/inbox/swarm";
import { swarmOnWrite } from "./inbox-swarm-on-write";
import { createInboxScheduled, INBOX_SCHEDULED_ERROR_STATUS, INBOX_SCHEDULED_OFF_TEXT, type InboxScheduled } from "./inbox-scheduled";
import { createRoutineGrants, sendRecipients } from "./inbox-routine-grants";
import { scheduledRoute, scheduledSwitch } from "./inbox-scheduled-routes";
import { createInboxInboxes } from "./inbox-inboxes";
import { childPath } from "@plannotator/shared/child-env";
import { fileVault, spawnVaultRun, systemSecretVault, type InboxSecretVault } from "./inbox-secret-vault";
import { createInboxSuperThreads, type InboxSuperThreads } from "./inbox-super";
import type { ComposioFetch } from "./inbox-super-composio";
import type { SuperCurateLauncher, SuperCurateSessionDeliverResult } from "./inbox-super-curate";
import type { GitHubFetch, GitHubTokenResolver } from "./inbox-super-github";
import { superThreadsRoute } from "./inbox-super-routes";
import { createInboxAlertHold, inboxAlertHoldMs } from "./inbox-alert-hold";
import { assistantRoute } from "./inbox-assistant-routes";
import { isWindowPagePath, spacesRoute } from "./inbox-spaces-routes";
import { SpaceStore } from "@plannotator/shared/inbox/spaces/store";
import { wireInboxAssistant } from "./inbox-assistant-wire";
import { noSignInTerminal, oncePerSignIn, systemSignInTerminal, type SignInTerminal } from "./inbox-super-signin";
import { execLoginCommand, removeInboxLoginItem } from "./inbox-scheduled-login";
import { setStartAtLogin, startsAtLogin } from "./inbox-start-at-login";
import { isManagedBinary, managedBinaryPath } from "./auto-update";
import { bitbucketRefReader, createForgejoRefReader, createRefCards, readSignedInHosts, refCliRunner, type BitbucketRefReader, type RefRunner } from "./ref-cards";
import { closePull, reopenAllowed, reopenPull, PULL_REOPEN_WINDOW_MS } from "@plannotator/shared/inbox-pull-close";
import { createLinearCards, linearRefsRoute, withLinearCards } from "./inbox-linear-cards";
import { createLinearKey } from "./inbox-linear-key";
import { inboxLineByOf } from "./inbox-line-by";
import { refuseRenameSince } from "./inbox-rename-since";
import { INBOX_CLOUD_MOVE_OFFERED } from "@plannotator/core/inbox-cloud-accounts";
import { createCloudAccounts } from "./inbox-cloud-accounts";
import { boatAccount, boatMachine } from "./inbox-boat-machine";
import { claudeTranscriptFile, codexRolloutFile, createCloudMoves } from "./inbox-cloud-move";
import { createInboxAccountRoutes } from "./inbox-account-routes";
import { createPlannotatorAccount, type PlannotatorAccount } from "./plannotator-account";
import { computerName as thisComputerName } from "./computer-name";
import { resolveBrowserIntent } from "@plannotator/shared/browser-intent";
import { isRemoteSessionEnv } from "@plannotator/shared/remote-session";
import { approveHeadNow, mergePull } from "@plannotator/shared/inbox-pull-merge";
import { createInboxProjectRoots, folderHoldsOtherWork, guessableProjects, isHomeOrRootFolder, nearestProjectHolding, projectUnresolved, type InboxGitRunner, type InboxProjectRoot } from "./inbox-project-root";
import { handleCustomThemesScript, handleFavicon } from "./shared-handlers";
import { isRegisteredThemeId, pageWithCustomThemes } from "@plannotator/shared/theme-files";
import { createInboxAttachmentRoutes } from "./inbox-attachments";
import { checkedAttachmentVerdict, INBOX_APPROVAL_WINDOW_ONLY_TEXT } from "./inbox-attachment-approval";
import { createInboxLiveSites, type InboxLiveBridgeSources, type InboxLiveSites } from "./inbox-live";
import type { WebFraming } from "./inbox-web-prototypes";
import { createInboxImageCapture, inboxMessageImageRoute, type InboxImageCapture } from "./inbox-message-images";
import { INBOX_DECISION_EXPORT_ROUTE, inboxAgentReads, inboxDecisionExportRoute } from "./inbox-decision-export";
import { INBOX_DECISION_POST_ROUTE, postThreadDecisions } from "./inbox-decision-post";
import { DECISION_POST_DESTINATIONS, decisionPostDestinationOf } from "@plannotator/shared/inbox/decision-post";
import { accountsTestOptions } from "./inbox-accounts";
import { createClaudeUsage } from "./inbox-claude-usage";
import { claudeInstallFolders } from "./inbox-claude-cli";
import { createInboxAntigravityUsage } from "./inbox-antigravity-usage";
import type { PlanUsageTool } from "./inbox-usage-reader";
import { accountName, type AccountTool } from "./inbox-account-folders";
import { createClaudeAccounts } from "./inbox-claude-accounts";
import { createCodexAccounts } from "./inbox-codex-accounts";
import { INBOX_ACTIVITY_MAX_DAYS, type InboxLaunchRecord, type InboxNoteAutoAdd, type InboxPullRiskAnswer } from "@plannotator/core/inbox-types";
import { createInboxOpenInRoute, inboxDataDirs, inboxViewRefusal, systemOpenInLauncher, type InboxLinkPulls, type InboxOpenInLauncher } from "./inbox-open-in";
import type { InboxSendLinkPulls } from "./inbox-links-not-found";
import { checkInboxReadableFile, recordInboxAttachments, sweepStaleInboxSendTemps } from "@plannotator/shared/inbox/attachments";
import { makeInboxImageCopiesOnStore, noteInboxRequest } from "./inbox-image-copies";
import { startInboxCompaction } from "./inbox-compact";
import { startInboxIndexSaves } from "./inbox-index";
import { dropCoordinatorFiles, keepCoordinatorFiles } from "./inbox-coordinator-files";
import { inboxBodyForAgent, inboxDiskFullError, readInboxUpload, removeInboxAttachmentFiles, removeInboxUploads } from "@plannotator/shared/inbox/uploads";
import { commentedFiles, replyAttachments } from "./inbox-reply-files";
import { createInboxSessionsOff, inboxOffHold } from "./inbox-sessions-off";
import { inboxModClaimState, inboxNoteHolder } from "./inbox-stuck-delivery";
import { lookAhead, passInterval, passTimeout, statAhead } from "@plannotator/shared/stat-ahead";
import { createInboxLiveSessions, takesOver, thereInThread } from "./inbox-sessions";
import { inboxUndeliverableNotes } from "./inbox-undeliverable";
import { parseInboxContinues } from "./inbox-continuations";
import { INBOX_CONTEXT_SINCE_POLL_FIELD, INBOX_CONTINUES_POLL_FIELD, INBOX_MCP_CLIENT_HEADER, INBOX_RULES_CHANGED_POLL_FIELD, INBOX_TOGETHER_EVENT_FIELD, INBOX_TOGETHER_MAX, INBOX_UNDELIVERABLE_POLL_FIELD, inboxMcpClientOfHeader, inboxStepsWakeLine } from "@plannotator/shared/inbox/connection";
import { inboxWritingStyleOf } from "@plannotator/shared/inbox/writing-style";
import { withRuntimeAgentName } from "./inbox-runtime-name";
import { inboxAgentsEndedSince, inboxAgentsGroup, inboxFolderProject, inboxMergedAgents, inboxStartOfDay, type InboxAgentWait } from "./inbox-agents-list";
import { createInboxFirstSeen } from "./inbox-first-seen";
import { codexQueueMessage, createInboxCodexWake, type InboxCodexWake } from "./inbox-codex-wake";
import { codexReachable } from "./inbox-codex-reachable";
import { t3Reachable } from "./inbox-t3-reachable";
import { combineInboxVibeWakes, createInboxVibeWake } from "./inbox-vibe-wake";
import { createConductorApi } from "./inbox-conductor-api";
import { createInboxConductorWake } from "./inbox-conductor-wake";
import { antigravityLaunchOn } from "./inbox-launch-antigravity";
import { createT3Local, INBOX_T3_PROBE_MS, type T3Route } from "./inbox-t3-local";
import { createT3CodexThreads, createT3ThreadStates, createT3Turns, T3_TURNS_READ_MS, t3AgentListed, t3SessionBusyOf, t3ThreadOfSession, t3ThreadRuns, t3TurnsHomeOf, t3WarmSessions } from "./inbox-t3-turns";
import { t3SettingsStatus } from "./inbox-t3-settings";
import { createInboxVoice } from "./inbox-voice";
import { createInboxQwenWake, type InboxQwenWake } from "./inbox-qwen-wake";
import { createInboxT3Wake, createT3ModOwner, type InboxT3Wake, type T3Connect } from "./inbox-t3-wake";
import { createInboxOrcaWake, orcaWakeHold } from "./inbox-orca-chat-wake";
import { createInboxAntigravityWake, type InboxAntigravityWake } from "./inbox-antigravity-wake";
import { antigravityHandoverAdmit, createAntigravityHandovers } from "./inbox-antigravity-handovers";
import { antigravityOpenAdmit, createAntigravityOpen } from "./inbox-antigravity-open";
import { INBOX_ANTIGRAVITY_LINKS_FOLDER, INBOX_ANTIGRAVITY_STEPS_FOLDER, isAntigravityConversationId } from "@plannotator/core/inbox-types";
import { createAntigravitySide } from "./inbox-antigravity-side";
import { readInboxAsk } from "@plannotator/shared/inbox/ask";
import { createAntigravityNames } from "./inbox-antigravity-title";
import { CloudAgentError, createInboxCloudAgents, hasCloudWake } from "./inbox-cloud-agents";
import { createInboxOwnStarts, readInboxStarts } from "./inbox-own-start";
import { PERSONAL_AGENTS_BANNER_BASE } from "@plannotator/core/inbox-personal-agents";
import { DIFF_FONT_SOURCES } from "@plannotator/shared/diff-fonts";
import { personalAgentConnectedHere } from "./inbox-personal-agents";
import { createInboxAgentDoor, INBOX_AGENT_DOOR_PATH } from "./inbox-agent-door";
import { createInboxCloudWake, type InboxCloudWaker } from "./inbox-cloud-wake";
import {
  claudePluginBehindInbox,
  claudeRestartCommand,
  CLAUDE_PLUGIN_UPDATE_COMMAND,
  createOpenCodeSpecReader,
  createPiPinReader,
  openCodeSessionOutdated,
  piSessionOutdated,
} from "./inbox-restart";
import { createClaudeRestartVerdicts, type PluginVerdictFs } from "./inbox-restart-verdicts";
import { createInboxCompose, INBOX_UPLOAD_SWEEP_MS } from "./inbox-compose";
import { createInboxLiveReview } from "./inbox-live-review";
import { powerUpRoute } from "./inbox-power-up";
import { INBOX_CROSS_SITE_BODY, INBOX_MACHINE_PULL_WINDOW_ONLY_BODY, INBOX_MACHINE_WINDOW_ONLY_BODY, INBOX_OPEN_WINDOW_ONLY_BODY, INBOX_RESET_WINDOW_ONLY_BODY, isCrossSiteRequest, isWindowRequest } from "./inbox-cross-site";
import { createInboxKeptRows, createRowsOfMachine } from "./inbox-kept-rows";
import { createInboxLaunch, launchedRow, type InboxLaunchRowWords, type InboxLaunchTarget } from "./inbox-launch";
import type { LaunchBoat } from "./inbox-launch-boat";
import { agentInstallFolders } from "./inbox-launch-cli-lookup";
import { linkedLaunchBoat } from "./inbox-launch-boat-linked";
import { boatFiles } from "./inbox-launch-boat-files";
import { createLaunchBoatTools } from "./inbox-launch-boat-tools";
import { boatSay } from "./inbox-launch-boat-say";
import { changesNotOnOrigin, createBoatLanding, launchBoatWork } from "./inbox-launch-boat-work";
import { createRunSteps, type RunSteps } from "./inbox-run-steps";
import { inboxCloudFactsChecked } from "@plannotator/shared/inbox/cloud-facts";
import { createCloudFacts } from "./inbox-cloud-facts";
import { createCoordinatorOutside } from "./inbox-coordinator-outside";
import { createInboxSubagents } from "./inbox-subagents";
import { createSubagentEnds } from "./inbox-subagent-ends";
import { readSubagentWork } from "./inbox-subagent-work";
import { createStepWatches, stepWatchLaunches } from "./inbox-machine-run-steps";
import { createFileLive } from "./inbox-file-live";
import { createFileEdits, outsideEdits } from "./inbox-file-edits";
import { createRunStepFeeds } from "./inbox-run-steps-feed";
import { codexCallFacts, createCodexContextReader, createHostFacts, type HostFactsSaid } from "./inbox-host-facts";
import { createOutsideSteps, type OutsideFeed, type OutsideSteps } from "./inbox-outside-steps";
import { createAntigravitySteps, readAntigravityHookFact } from "./inbox-antigravity-steps";
import { antigravityPidAlive } from "@plannotator/shared/inbox/antigravity-links";
import { createCodexRollouts, createCodexTurnWords, type CodexRollouts } from "./inbox-codex-rollout";
import { postTurnWords } from "./inbox-turn-words";
import { createSharedSessions } from "./inbox-shared-session";
import { reloadsOnlyWhenWritten } from "./inbox-reload-hold";
import { createInboxRex, type InboxRex, type InboxRexReach, type InboxRexStatus } from "./inbox-rex";
import { inboxRaiseAfterFarShow } from "./inbox-rex-far";
import { inboxRexProgram } from "./inbox-rex-program";
import { inboxRexHeadless, inboxRexSockets } from "./inbox-rex-where";
import { withRexMark, withRexStatus } from "./inbox-rex-status";
import { createInboxAgentStatusSetting } from "./inbox-agent-status-setting";
import { createInboxUsage } from "./inbox-usage";
import { claudePlanWindows, codexPlanWindows, createPlanLimits } from "./inbox-plan-limits";
import { codexRoom, codexResetReading, claudeRoom, reportedRoom, type LimitReading } from "./inbox-limit-waits";
import { createInboxCodexAccount } from "./inbox-codex-account";
import { createInboxOpenCodeUsage } from "./inbox-opencode-usage";
import { macMemoryOf, macSysctl, readComputerLoad } from "./inbox-computer-load";
import { createUsageRefresh } from "./inbox-usage-refresh";
import { COORDINATOR_USAGE_OLD_MS } from "@plannotator/shared/inbox/coordinator-usage";
import { launchDataDirArg, type LaunchHost, type LaunchHostContext } from "./inbox-launch-host";
import { desktopEnv } from "./desktop-env";
import { createLoginEnv, launchPlainEnv } from "./inbox-launch-env";
import { createInboxRunSetup } from "./inbox-run-setup";
import { replyDraftPreview } from "@plannotator/core/inbox-reply-draft";
import { createInboxReplyDrafts } from "./inbox-reply-drafts";
import { createInboxCommentDrafts } from "./inbox-comment-drafts";
import { decidedQueryOf, mergedDecided } from "./inbox-decided";
import { pullReleases } from "./inbox-pull-release";
import type { InboxLookItem } from "@plannotator/core/inbox-looks";
import { allLookGood, FAR_RELEASES_READ_MS, joinLooks, ownLooksRead, readFarLooks, readFarReleases } from "./inbox-looks";
import { readApprovals } from "./inbox-approvals";
import { readApprovalLinks } from "@plannotator/core/inbox-approvals";
import { ownApprovals } from "@plannotator/shared/inbox/approvals";
import { mergeDecisions, personDecisions } from "./inbox-decisions-merged";
import { mergeCoordinators } from "./inbox-coordinators-far";
import { createInboxTakeBack } from "./inbox-take-back";
import { createFarTakeBack } from "./inbox-far-take-back";
import { createInboxLater } from "./inbox-later";
import type { InboxLater } from "@plannotator/core/inbox-later";
import { laterPutBack } from "./inbox-later-putback";
import { inboxLaterFacts, inboxLaterListRows, type InboxLaterRowsDeps } from "./inbox-later-rows";
import { createInboxResumeSaved } from "./inbox-resume-saved";
import { createInboxAsk } from "./inbox-ask";
import type { InboxAskTimes } from "./inbox-ask-live";
import { createInboxPins } from "./inbox-pins";
import { createInboxActedRoute } from "./inbox-acted";
import { createInboxActed, laterActed } from "@plannotator/shared/inbox/acted";
import { createInboxPriority } from "./inbox-priority";
import { createInboxThreadTags } from "./inbox-thread-tags";
import { createInboxTagsUsed, inboxTagsUsedIn, isInboxTagUse } from "./inbox-tags-used";
import { createInboxProjectTagsRoute, farProjectTags } from "./inbox-project-tags";
import { createInboxProjectTags } from "@plannotator/shared/inbox/project-tags";
import { createInboxBoardColumnsRoute } from "./inbox-board-columns";
import { createInboxBoardColumns } from "@plannotator/shared/inbox/board-columns";
import { createInboxAgentFaces } from "./inbox-agent-faces";
import { agentIconHeaders, createAgentIcons, createInboxAgentIcons, INBOX_AGENT_ICONS_DIR } from "./inbox-agent-icons";
import { createInboxIconAnimate } from "./inbox-icon-animate";
import { projectFaceKept, projectFacePicture, type ProjectFaceSources } from "./inbox-project-faces";
import { createBuiltInIconSets, createInboxIconSets } from "./inbox-icon-sets";
import { createIconSetFetcher, iconSetsPointer, INBOX_ICON_SETS_DIR } from "./inbox-icon-set-fetch";
import { createInboxAgentFacesFile } from "@plannotator/shared/inbox/agent-faces";
import type { InboxAgentFacesWire } from "@plannotator/core/inbox-types";
import { createInboxArtifactPins } from "./inbox-artifact-pins";
import { createInboxArtifactMarks } from "./inbox-artifact-marks";
import { InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";
import { inboxCapabilitySwitchesOf, isInboxNote, isInboxRecipientSessionId } from "@plannotator/core/inbox-types";
import { artifactPinsWire } from "./inbox-artifacts-merged";
import { createInboxSnoozes } from "./inbox-snooze";
import { inboxRowAsOf, inboxRowSnoozed, inboxSnoozeRunning, inboxSplitSnoozed } from "@plannotator/core/inbox-snooze";
import { changedFileOf } from "./inbox-pull-diff-files";
import { snoozeIntroDue, snoozeIntroFirstUse, type SnoozeIntroSaved } from "./inbox-snooze-intro";
import {
  CODE_REVIEW_OFFER_SHOWN,
  GRID_REMOVAL_NOTICE_ON,
  INBOX_REVEALS,
  revealAgentNoteAgents,
  revealAgentNoteNew,
  revealDay,
  revealAhead,
  revealAsideNow,
  revealLastShown,
  revealLineFree,
  revealLoadId,
  revealMayClaim,
  revealNext,
  revealNotNowAllowed,
  revealAgainAt,
  revealStamp,
  revealStampNotNow,
  revealWaitStarts,
  revealsWithCodeReviewOffer,
  revealsWithShown,
  type RevealId,
  type RevealState,
} from "@plannotator/shared/inbox/reveals";
import { launchTipClaim, launchTipDue, launchTipLaunched, type LaunchTipState } from "@plannotator/shared/inbox/launch-tip";
import { seenTipWritten, type SeenTipStep } from "@plannotator/shared/inbox/seen-tip";
import { refreshTipClaim, refreshTipDue, refreshTipSeen, refreshTipUsed, type RefreshTipState } from "@plannotator/shared/inbox/refresh-tip";
import { sidebarTipClaim, sidebarTipDue, sidebarTipSeen, type SidebarTipState } from "@plannotator/shared/inbox/sidebar-tip";
import { swarmTipClaim } from "@plannotator/shared/inbox/swarm-tip";
import { heldTipClaim, heldTipDue, type HeldTipState } from "@plannotator/shared/inbox/held-tip";
import { searchTipClaim, searchTipDue, type SearchTipState } from "@plannotator/shared/inbox/search-tip";
import { ticksTipClaim, ticksTipDue, ticksTipSeen, type TicksTipState } from "@plannotator/shared/inbox/ticks-tip";
import { inboxAgentWork, inboxGrillMeGap, inboxHeavyUse, inboxRoutinesGoodDays } from "./inbox-store-walks";
import { routinesIntroOpen, routinesIntroWaits } from "@plannotator/shared/inbox/routines-intro";
import { configStarAskStore, createStarAsk, readStarAskRecord, runGh, starAskEnabled, starAskOpen, type StarAskClaim } from "@plannotator/shared/star-ask";
import { setLoginPathFolders } from "@plannotator/shared/cli-lookup";
import { claimInboxStar, inboxStarAction } from "./inbox-star-ask";
import { configLaunchShownStore, createLaunchSwitch, launchSwitchEndpointNow } from "@plannotator/shared/launch-switch";
import { createInboxLaunchQueue } from "./inbox-launch-queue";
import { createInboxEmbedPages, createInboxEmbeds } from "./inbox-embeds";
import { createInboxArtifactActions } from "./inbox-artifact-actions";
import { createInboxPages } from "./inbox-pages";
import { createInboxFeedback, INBOX_FEEDBACK_PATH } from "./inbox-feedback";
import { forgeCardRefResolver, resolveInboxCardRefs } from "./inbox-card-refs";
import { createCardFavicons, type CardFaviconOptions } from "./inbox-card-favicons";
import { createLinkPreviews, type LinkPreviewOptions } from "./inbox-link-previews";
import { themeChooserLook, themeChooserOpen } from "@plannotator/shared/inbox/theme-chooser";
import { createCardMarks } from "./inbox-card-marks";
import { validateFilePath } from "@plannotator/shared/review-core";
import { createInboxPullLookups, refCardsKindReader } from "./inbox-pull-lookups";
import { createInboxPulls, InboxPullsError, linkInboxPulls, linkUnlistedPulls, pullCards, threadAgent, type InboxPullLinkStore, type InboxPullRepo } from "./inbox-pulls";
import { pullMissingAnswer, pullToAct, pullToActNow } from "./inbox-pull-missing";
import { pullDiffScopeOf } from "./inbox-pull-diff-scope";
import { parseFileLevelComments, parsePRReviewAction, submitPRReview as submitForgeReview, type PRRef, type PRReviewFileComment, type PRRuntime } from "@plannotator/shared/pr-provider";
import { prCommandRuntime } from "./pr";
import { createInboxPullLinks } from "./inbox-pull-links";
import { createInboxPullLooked, pullLookedSeenOf } from "./inbox-pull-looked";
import { createInboxGridSeen, gridSeenOf } from "./inbox-grid-seen";
import { createInboxGridHidden, gridHiddenAnswer } from "./inbox-grid-hidden";
import { gridRowDecorator, gridRowStripped } from "./inbox-grid-row";
import { doneRowDecorator, stepsSettledByDone } from "./inbox-done-row";
import { createInboxDone, doneNoticeOf } from "./inbox-done-route";
import { gridNudgeCheck, gridNudgeReader, gridStretchReader } from "./inbox-grid-nudge";
import { createFarQuestions, createGoalReleases, goalQuestionFact, goalThreadAsks, goalThreadFact } from "./inbox-coordinator-goal-facts";
import { createInboxPullHidden, pullHiddenBodyOf, reviewRowsShown, threadPullsHidden, threadStaysHidden, type PullToHide } from "./inbox-pull-hidden";
import { localProjectsShown, localRepoUnread, pullProjectsOf, reposChangedOf } from "./inbox-pull-hidden-reads";
import { chosenPullKeys, createForkUpstreams, forkParentReader } from "./inbox-pull-upstream";
import { createInboxPullReviewed, createInboxPullReviewedRoute } from "./inbox-pull-reviewed";
import { createInboxPullDocket, createInboxPullDocketRoute } from "./inbox-pull-docket";
import { createShipReader } from "./inbox-ship-read";
import { shipBinds, shipLaunchFailed, shipSessionEnded, shipShipper, type InboxShipAgentDeps } from "./inbox-ship-agent";
import { inboxNoticeOf, shipActive, shipsMergedShown, type InboxShip } from "@plannotator/core/inbox-pull-handoff";
import { createInboxShipRoutes } from "./inbox-ship-routes";
import { AGENT_DONE_MARK, agentDone, agentNotDone } from "./inbox-agent-done";
import { createInboxDoneRemind } from "./inbox-done-remind";
import { createInboxPullEnds } from "./inbox-pull-ends";
import { createInboxShipIt, shipItRoute, type InboxShipItControl } from "./inbox-ship-it";
import { coordinatorChatOwner, coordinatorPanel, coordinatorSettings, createInboxCoordinators, coordinatorGoalReply } from "./inbox-coordinators";
import { coordinatorLinked, coordinatorOpens, linkedProjectName } from "@plannotator/shared/inbox/coordinator-fields";
import { createCoordinatorItems } from "./inbox-coordinator-items";
import { coordinatorFolders } from "./inbox-coordinator-folders";
import { isInboxPersonSend } from "@plannotator/core/inbox-last-sent";
import { coordinatorRuleUnits, coordinatorRulesLines, coordinatorSetupLines } from "@plannotator/shared/inbox/coordinator-setup-words";
import type { CoordinatorComputersWire, InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { questionsOf, stuckThreadsOf, waiting, workStateOf } from "@plannotator/shared/inbox/coordinator-view";
import { createCoordinatorManage } from "./inbox-coordinator-manage";
import { createInboxCoordinatorRoutes } from "./inbox-coordinator-routes";
import { createCoordinatorBrought } from "./inbox-coordinator-brought";
import { createCoordinatorMadeNotes, type CoordinatorMadeNotes } from "./inbox-coordinator-made";
import { createCoordinatorSwitch, type CoordinatorSwitch } from "./inbox-coordinator-switch";
import { createCoordinatorSettle } from "./inbox-coordinator-settle";
import { createCoordinatorSteps } from "./inbox-coordinator-steps";
import { coordinatorThreadReader, createCoordinatorAgentRoute } from "./inbox-coordinator-agent";
import { coordinatorWakeOf } from "@plannotator/shared/inbox/coordinator-words";
import { coordinatorNoteName, createCoordinatorRun, type CoordinatorRunDeps } from "./inbox-coordinator-run";
import { inboxHostName } from "@plannotator/core/inbox-types";
import { createCoordinatorUnread } from "./inbox-coordinator-unread";
import { inboxLateLine } from "@plannotator/shared/inbox/late-words";
import { createLinkedAnswers, createLinkedComputers, createLinkedCoordinatorDoor, createLinkedReadings, startedByLinked } from "./inbox-coordinator-linked";
import { createCoordinatorHanded } from "./inbox-coordinator-handed";
import { createInboxThreadAgents } from "./inbox-thread-agent";
import { agentFailed, agentStopped } from "./inbox-coordinator-stop";
import { coordinatorThreadFinished, type CoordinatorThreadWork } from "./inbox-coordinator-close";
import { createInboxAgentClose, type AgentOwes, type InboxAgentCloseDeps } from "./inbox-agent-close";
import { createInboxHerdr, inboxHerdrSocket } from "./inbox-herdr";
import { runsInReader, type InboxRunsInReader } from "./inbox-runs-in";
import { createInboxSessionReopen } from "./inbox-session-reopen";
import { COORDINATOR_LOOK_REUSE_MS, COORDINATOR_RECONNECT_MS, createCoordinatorWatch, type CoordinatorWatch } from "./inbox-coordinator-watch";
import { createCoordinatorRemind } from "./inbox-coordinator-remind";
import { createCoordinatorAnswer, type CoordinatorAnswerDeps } from "./inbox-coordinator-answer";
import { coordinatorHolding, coordinatorOfChat, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { createCoordinatorStandIn, type CoordinatorStandIn } from "./inbox-coordinator-stand-in";
import { questionOfItem } from "./inbox-coordinator-inbox";
import { questionParts } from "@plannotator/shared/inbox/coordinator-pass-up";
import { coordinatorStartAgents } from "@plannotator/shared/inbox/coordinator-fields";
import { createInboxShipStore } from "./inbox-ship-store";
import { createInboxShipWatch, shipEndedWaiting } from "./inbox-ship-watch";
import { createPullRisk, type PullRiskOptions } from "./inbox-pull-risk";
import { createPullRiskAuto, type PullRiskAuto } from "./inbox-pull-risk-auto";
import { lastStartedReviewAgent, pullRiskAutoAgent, pullRiskAutoSettled, pullRiskAutoStart } from "./inbox-pull-risk-auto-start";
import { createPullAvatars, type PullAvatarOptions } from "./inbox-pull-avatars";
import { pullMediaResponse, pullMediaSizesResponse } from "./inbox-pull-media";
import { createProjectPictures, parseProjectLook, pictureSources, type ProjectPictureOptions } from "./inbox-project-pictures";
import { INBOX_INITIATIVE_PEEK_THREADS, INBOX_PULL_OWNER_KEYS_MAX, inboxPullIsOpen, inboxPullItems, inboxPullSafeBranch, inboxPullStacks, inboxReviewLandingChanges, inboxReviewLinkOf, inboxReviewRows, inboxReviewStartOf, type InboxPullReason, type InboxReviewStart, inboxPullRepoKey } from "@plannotator/core/inbox-types";
import { onceATurn, projectsIn, reviewRowsIn, rowsWithInbox } from "./inbox-several";
import { createInboxPullStates, createInboxReviewIndex, readInboxReviewLink } from "./inbox-reviews";
import { INBOX_PULL_ASKS, inboxPullRiskAutoOf, inboxPullRefOfKey, inboxPullUrlOfKey, isInboxPullAsk, type InboxPull, type InboxPullLink } from "@plannotator/core/inbox-types";
import { inboxThreadPullsSummary, parseInboxThreadPullRef, type InboxThreadPull } from "@plannotator/core/inbox-types";
import { readInboxReviewChanges } from "./inbox-review-changes";
import { BranchDiffTooLarge, createInboxLocalWork, localBranchInPull } from "./inbox-local-work";
import { createInboxLocalReviews, localReviewCommentsRoute } from "./inbox-local-review";
import { createInboxLocalRefs, localFolderFormOk } from "./inbox-local-refs";
import { createInboxBranchService } from "./inbox-branch-service";
import { inboxFarBranchReviewRow } from "@plannotator/core/inbox-branch-reports";
import { runtime as gitRuntime } from "./git";
import { isInboxBoardSeq, readInboxBoardSeen, writeInboxBoardSeen } from "@plannotator/shared/inbox/board-seen";
import { createInboxTagsRoute, type InboxStartedAgent } from "./inbox-tags";
import { createInboxFarTags, FAR_DELIVERED_ROUTE, FAR_WAKES_WAIT_MS, farWakeKey, farWakeOfKey } from "./inbox-far-tags";
import { farSendMessage } from "./inbox-far-send";
import { createInboxFarWakes, type FarWake } from "./inbox-far-wakes";
import { isInboxCloudSession } from "@plannotator/core/inbox-cloud";
import { FAR_WOKEN_HOSTS, farWakeItem, farWakeStore, startedAndWoken } from "./inbox-far-host-wakes";
import type { LinkedFiles } from "./inbox-linked-files";
import { farAgentReply, farReplyDeps, heldFarReplies } from "./inbox-mcp-far-reply";
import { createThreadPullStates, createThreadPullsRoute, threadPullsChangedForWake, type ThreadPullFixture } from "./inbox-thread-pulls";
import { createInboxStepsRoute, inboxStepsStale, inboxStepsWakeOf, inboxStepsWaitOnPerson as stepsListWaitsOnPerson } from "./inbox-steps";
import { createInboxDebugLog } from "./inbox-debug-log";
import { keepPullClose } from "./inbox-pull-closes";
import { createInboxDevices, DOOR_PREFIX, MACHINE_PLATFORM, type InboxDoorCaller, type InboxDoorTimers } from "./inbox-devices";
import { inboxRequestSentFrom } from "./inbox-sent-from";
import { doorHealth } from "./inbox-door-version";
import { createInboxAlertFeed, inboxWaitingRows } from "./inbox-push-alerts";
import { createInboxPhoneLinked, phoneFrame, phoneList, type InboxPhoneLinked } from "./inbox-phone-linked";
import { createInboxMachines, type HeldKind, type InboxMachines, type MachineFrame, type MachineLinkTimings } from "./inbox-machines";
import { agentFileDoorAnswer, agentReadDoorAnswer, farWakeBody } from "./inbox-far-read";
import { AGENT_READ_MARK } from "./inbox-machine-agent-read";
import { agentSearchDoorAnswer, agentThreadsDoorAnswer } from "./inbox-far-find";
import { farRemoteOf, within } from "./inbox-machine-agent-find";
import { archivedAskOf, farRowTags, mergeArchived } from "./inbox-archived-merged";
import { createShowArchived, type InboxShowArchived } from "./inbox-show-archived";
import { createRulesShared, rulesOfConfig, savedByKept, savedByOf, type RulesStampFile, type SharedRules } from "./inbox-rules-shared";
import { createRuleChanges } from "./inbox-rules-changes";
import { createRulesTold, inboxCoordinatorRulesFor, jsonFile } from "./inbox-rules-told";
import type { InboxPromptsChange } from "@plannotator/core/inbox-types";
import { capabilitySetKeysIn, createCapabilitySet } from "./inbox-capability-set";
import { createReviewOnly, reviewOnlyShares } from "./inbox-review-only";
import { createAgentNotes } from "./inbox-review-only-notes";
import { nextSharedReactionsRev, settleSharedReactions, type SharedReactions } from "./inbox-reactions-shared";
import { mergePullBoards } from "./inbox-machine-pulls";
import { doorRefusesBare, replyIsStale } from "./inbox-outbox";
import { outboxHeldUploadFiles } from "./inbox-outbox-files";
import { unreadUploadFiles } from "./inbox-unread-files";
import type { PairingProbes } from "./inbox-pairing-checks";
import { createInboxRelay, readRelayFile, relayUrl as defaultRelayUrl } from "./inbox-relay";
import { createInboxCloudGate } from "./inbox-cloud-gate";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { createInboxTailscale, isDoorTailnetPort, type InboxTailscale, type InboxTailscaleTimers } from "./inbox-tailscale";
import { createInboxCfAccess, type InboxCfAccess, type InboxCfAccessContext } from "./inbox-cf-access";
import { CF_ACCESS_ROUTE, createCfAccessRoutes, type CfAccessRouteHooks } from "./inbox-cf-access-routes";
import { hasCfEdgeHeaders } from "@plannotator/shared/inbox/cf-access";
import { createInboxUpdates, type InboxUpdatesOptions } from "./inbox-updates";
import { readWhatsNewSeen, whatsNewSeenRoute } from "./inbox-whats-new-seen";
import { INBOX_WHATS_NEW_IMAGE_PATH, whatsNewImageRoute } from "./inbox-whats-new-images";

/** What's new's releases panel (inbox-whats-new-releases.ts). */
const INBOX_WHATS_NEW_RELEASES_PATH = "/api/inbox/whats-new/releases";
import { inboxCanonicalBaseUrl, inboxCanonicalRedirect } from "./inbox-canonical";
import { createInboxLookCarry } from "./inbox-look-carry";
import { inboxAgentBaseUrl, inboxThreadLink } from "./inbox-agent-links";
import { createInboxWindows, parseThreadTab, parseWindowId, parseWindowOrigin, parseWindowPermission } from "./inbox-windows";
import { inboxAppIconResponse } from "./inbox-app-icons";
import { inboxServiceWorkerResponse } from "./inbox-service-worker";
import { handleInboxTourRequest } from "./inbox-tour";
import { framedWindowHeaders, NO_FRAME_ANCESTORS, resolveInboxFrameAncestors } from "./inbox-framing";
import { claudeCodeFloorRead, claudeCodeNotesRead, claudeCodeToolGone, type ClaudeCodeFloorSources } from "./inbox-claude-code-floor";
import { claimOldClaudeCode, oldClaudeCodeFields, oldClaudeCodeHere } from "./inbox-old-claude-code";
import {
  agentHomeAllowed,
  agentSpec,
  claudeCodeModOn,
  claudeConfigDir,
  codexHome,
  connectInboxAgents,
  createAgentEnvironment,
  createAgentEnvironmentFor,
  displayPath,
  forgetOmpToolBeforeOff,
  inboxAgentReach,
  inboxConnectDisabled,
  inboxPluginStatus,
  readInboxAgents,
  setInboxAgentReach,
  setInboxTool,
  writeInboxAgents,
  type AgentEnvironment,
} from "./inbox-agents";
import { autoAddInboxNotes, inboxNoteBlockFor, inboxNoteBlockWith, inboxNotesDisabled, markAutoNotesSaid, markNotesAsked, noteCandidateIds, noteRulesConfig, noteRulesStates, notesAsked, noteStatus, refreshInboxNotes, removeInboxNote, sharedNoteRules, unsaidAutoNotes } from "./inbox-agent-notes";
import {
  displayInboxSubject,
  INBOX_AGENT_IDS,
  INBOX_AGENT_LABELS,
  INBOX_AUTO_SEND_AFTER_MS,
  INBOX_CARD_ACTION_ON,
  INBOX_NOTE_AGENT_IDS,
  isInboxStartInOwn,
  type InboxAgentId,
  type InboxConnectReport,
  type InboxNoteAgentId,
  type InboxSteps,
  inboxStepsNewestFirst,
  inboxStepsProgress,
  type InboxStepsWire,
} from "@plannotator/core/inbox-types";
import { createInboxSessionLabels, inboxListSessionNames } from "./inbox-session-labels";

/**
 * The hosts whose own connection polls the bridge and wakes its session with the reply: the waking hosts but Codex,
 * which the Inbox wakes itself, and T3 Code, whose thread's Claude polls only where it runs the Claude Code mod.
 */
const BRIDGE_WAKING_HOSTS: ReadonlySet<string> = new Set(INBOX_WAKING_HOSTS.filter((host) => !INBOX_MCP_WAKING_HOSTS.includes(host)));

/**
 * A host whose session's bridge may poll: T3 Code's too, for a thread whose Claude runs the Claude Code mod, and
 * Orca's, for a chat whose plugin polls as it. Only a session that polls now is woken (`live.pollsNow`).
 */
/** Whose connection sends a session's steps when asked, and in which host's words: Claude Code's plugin (also as the T3 Code thread it runs in), Pi's extension, OpenCode's plugin. */
const OUTSIDE_STEP_HOSTS: ReadonlyMap<string, OutsideFeed> = new Map([["claude-code", "claude"], [INBOX_T3_HOST, "claude"], ["pi", "pi"], ["opencode", "opencode"], [INBOX_CODEX_HOST, "codex"], [INBOX_ANTIGRAVITY_HOST, "claude"]]);
const stepsFeedOf = (host: string | null): OutsideFeed | null => (host !== null && OUTSIDE_STEP_HOSTS.get(host)) || null;
const pollingWakeHost = (host: string): boolean => BRIDGE_WAKING_HOSTS.has(host) || host === INBOX_T3_HOST || host === "orca";

/** Where a request came in: the window's loopback port, or the tailnet-only listener `tailscale serve` points at. */
type RequestVia = "local" | "tailnet";

/**
 * PLANNOTATOR_TEST_FORGE_STATES (the test sandbox only, PLANNOTATOR_TEST_SANDBOX): a JSON file of stand-in states for a
 * thread's PRs, `{ "<owner/repo#n, group/project!n, URL or key>": { state, title, base, head, checks, review } }`, read
 * again on each pass. With it the Inbox runs no gh or glab for them. Null otherwise.
 */
function threadPullFixtureFromEnv(): (() => ThreadPullFixture | null) | null {
  const file = process.env.PLANNOTATOR_TEST_FORGE_STATES;
  if (!file || !process.env.PLANNOTATOR_TEST_SANDBOX) return null;
  return () => {
    try {
      const value: unknown = JSON.parse(readFileSync(file, "utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? (value as ThreadPullFixture) : {};
    } catch {
      return {};
    }
  };
}

/** Headers `tailscale serve` sets on every proxied request (the identity headers for a user's device). */
const SERVE_IDENTITY_HEADERS = ["tailscale-headers-info", "tailscale-user-login"] as const;

const LOOPBACK = "127.0.0.1";
/** A palette id as packages/ui/themes names them (`plannotator`, `tokyo-night`). */
const THEME_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Remote mode's fixed port: the Inbox never takes it. */
export const INBOX_FORBIDDEN_PORT = 19432;
const SSE_HEARTBEAT_MS = 15_000;
/** How often idle threads' messages are let go (store-log/thread-cache.ts sweep), and below what share of available memory all go. */
const INBOX_THREAD_SWEEP_MS = 60_000;
const INBOX_MEMORY_SHORT = 0.1;

async function inboxMemoryShort(): Promise<boolean> {
  if (process.platform !== "darwin") return freemem() < totalmem() * INBOX_MEMORY_SHORT;
  // macOS's freemem counts only free pages (under 10% on a Mac with most memory available); the kernel's level is what its memory pressure reads.
  const level = macMemoryOf(await macSysctl(["kern.memorystatus_level"])).memory_free_percent;
  return level !== null && level > 0 && level < INBOX_MEMORY_SHORT * 100;
}
/** The cards read's list rows per initiative for its tagged threads: what the preview lists, plus the thread it is opened in (left out there). */
const INITIATIVE_THREAD_ROWS = INBOX_INITIATIVE_PEEK_THREADS + 1;
/**
 * A window's stream (`window=`) beats every 10 s with a named frame
 * (`event: heartbeat`), not the `: ping` comment the other streams get:
 * EventSource never shows a comment to the page, and the page needs to hear
 * the stream to tell a quiet Inbox from a dead connection
 * (packages/inbox/liveStream.ts treats 25 s of silence as dead).
 */
export const INBOX_WINDOW_HEARTBEAT_MS = 10_000;
const DEFAULT_HEALTH_TICK_MS = 60_000;
/** How often a running Inbox checks the daily ping (it sends at most once a UTC day). */
const DAILY_PING_CHECK_MS = 60 * 60 * 1000;
/** When the usage facts' question summaries are worked out after the start: away from the first window's load, before the first report. */
const USAGE_PREPARE_MS = 60_000;
/** How often the sidebar's "Reload Claude Code N" is checked against the live sessions (a session restarted or went away). */
const INBOX_RESTART_WATCH_MS = 5_000;
/** What moves the live sessions within this of the last `event: deliveries` shares the next one. */
const INBOX_DELIVERIES_GATHER_MS = 100;
/** A record's list waits this long: what the agent does right after it (its turn ends) is in the same list. */
const INBOX_RECORD_LIST_MS = 30;
/** Lines no window reads its list for (App.tsx `onRecord`). */
const LINES_NO_LIST: ReadonlySet<string> = new Set(["steps", "card", "initiative", "thread_pull"]);
const NOTHING_DELIVERED = { labels: false, sessions: false, agents: false, moved: { runs: [], steps: {} } };
/** How often the live sessions' delivery signature is compared while a window listens (`event: deliveries`). */
const INBOX_DELIVERY_WATCH_MS = 1_000;
/**
 * How often the Inbox looks for replies that waited `INBOX_AUTO_SEND_AFTER_MS`
 * on a busy session (approval "inbox-busy-agent-reply"): a few seconds late at
 * most, and every poll of a busy session looks too.
 */
export const INBOX_AUTO_SEND_SWEEP_MS = 5_000;
/**
 * How often the Inbox checks that `inbox.json` is still there and still its
 * own (`probeInboxData`); two misses in a row end it, so an Inbox whose data
 * folder was removed stops within about twice this. A check that cannot tell
 * (EACCES, EIO, ...) is neither a miss nor a pass.
 */
export const INBOX_DATA_CHECK_MS = 5_000;
/** `http://localhost:52817`: an origin as the page reports it, nothing more. */
function isPageOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
  } catch {
    return false;
  }
}

export interface InboxServerOptions {
  /** Default: `getPlannotatorDataDir()`. */
  dataDir?: string;
  /** This computer's Rex (inbox-rex.ts). Default: where Rex's server listens on this system (inbox-rex-where.ts; under a sandboxed test, only the socket it names). */
  rex?: InboxRex;
  liveReviewCommand?: string[];
  /** The running binary's version; `dev` for a source run. */
  version?: string;
  /**
   * The installed binary to ask for its version on each health tick
   * (`<binary> --version`). Default: the compiled binary itself; none for a
   * source run.
   */
  binaryPath?: string | null;
  healthTickMs?: number;
  /** The folders macOS asks about, and the child that asks (tests stand in for macOS). */
  folderGate?: Partial<Pick<Parameters<typeof createInboxFolderGate>[0], "home" | "probe" | "timeoutMs">>;
  /** Called after the stop route was used, once the server has stopped. */
  onStopRequested?: () => void;
  /**
   * Called once the Inbox found its data folder or `inbox.json` gone, or
   * `inbox.json` naming another Inbox (`probeInboxData`), after it has
   * stopped: nothing can find it and it has no store, so the caller ends the
   * process. Absent: the server only stops.
   */
  onDataGone?: (reason: string) => void;
  /** How often that is checked. Default `INBOX_DATA_CHECK_MS`. Tests shorten it. */
  dataCheckMs?: number;
  /** How long a streamed attachment answer may go unread before its file handle closes (inbox-byte-range.ts). Default `STREAM_IDLE_CLOSE_MS`; tests shorten it. */
  streamIdleMs?: number;
  /**
   * Called after the window's Restart (the "A new version is ready" line),
   * once this server has stopped listening: the caller starts the binary on
   * disk in its place and ends this process. Absent: Restart answers 409.
   */
  onRestartRequested?: () => void;
  /**
   * The update control's seams (packages/server/inbox-updates.ts): the
   * release fetch, the installer, whether the binary is the install script's,
   * the sessions list and the clock. Defaults: the real ones. Tests inject.
   */
  updates?: Pick<
    InboxUpdatesOptions,
    "fetchReleasePage" | "fetchRelease" | "fetchReleaseTag" | "fetchReleaseList" | "fetchImage" | "whatsNewWaitMs" | "launchInstaller" | "isManaged" | "listSessions" | "now" | "probeVersion" | "home"
  >;
  /**
   * The window: the built app (`apps/hook/dist/inbox.html`, which the binary
   * embeds): one file, the page with its scripts packed behind it
   * (build/pack-inbox.ts), served as `/` and `/assets/<name>`. Absent (a source
   * run before `build:hook`, the server tests): `/` answers a one-line page
   * saying so.
   */
  htmlContent?: string;
  /** The live bridge's sources for live sites (`inbox-live.ts`), passed by the CLI as annotate's are, so the server never imports ui. Absent: sites are listed but do not open. */
  liveBridge?: InboxLiveBridgeSources;
  semDiff?: SemDiffSource;
  /** Tests: how long a live site's proxy lives with no open or ping (default `INBOX_LIVE_IDLE_MS`, 10 minutes). */
  liveIdleMs?: number;
  /** Tests: the live probe's fetch. */
  liveProbeFetch?: typeof fetch;
  webPrototypeFraming?: (url: URL) => Promise<WebFraming>;
  /**
   * Tests: where the Feedback dialog's send goes (inbox-feedback.ts). Default:
   * `PLANNOTATOR_FEEDBACK_URL`, else the feedback Worker's constant URL.
   */
  feedbackUrl?: string;
  /** Tests: the debug log on or off. Default: `PLANNOTATOR_INBOX_DEBUG=1` or the config's `inboxDebug`. */
  debug?: boolean;
  /** Tests: how long a window's record outlives its last event stream (default `WINDOW_GRACE_MS`). */
  windowGraceMs?: number;
  /** Tests: the clock (epoch ms) send_message's "not read since" line reads (packages/server/inbox-session-reads.ts). Default: the wall clock. */
  mcpNow?: () => number;
  /** Tests: injected Super Threads GitHub/Composio fetch and pacing controls (never run real `gh` or hit external APIs). */
  superGithubToken?: GitHubTokenResolver;
  superGithubFetch?: GitHubFetch;
  superGithubApiBase?: string;
  superComposioFetch?: ComposioFetch;
  /** Tests: how Settings → Cloud agents reaches boat and Conductor (inbox-cloud-accounts.ts). */
  cloudAccountsFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Tests: where agents on boat read their output (the fake boat's stream server), and a machine's home there. */
  boatOrigin?: string;
  boatHome?: (machine: string) => string;
  /** Tests: the `cloud-agents` experimental switch, without a config.json. */
  cloudAgents?: boolean | (() => boolean);
  /** Tests: the `views` experimental switch, without a config.json. */
  views?: boolean;
  /** Tests: where Conductor's API is (the fake's origin), and how often its one check runs while an agent works (ms). */
  conductorOrigin?: string;
  conductorCheckMs?: number;
  superComposioApiBase?: string;
  superComposioVault?: InboxSecretVault;
  /** Tests: this computer's sign-in (plannotator-account.ts), with its own vault and sign-in service. */
  plannotatorAccount?: PlannotatorAccount;
  superPaceMs?: number;
  superPerThreadGapMs?: number;
  superBurstThreshold?: number;
  superNow?: () => number;
  /** Tests and the sandbox: the terminal Super Threads' "Sign in" opens (inbox-super-signin.ts). Default: Terminal, or none under a test. */
  superSignInTerminal?: SignInTerminal;
  /** Tests: injected Super Threads agent-curates controls (never start real agents in unit tests). */
  superCurateLauncher?: SuperCurateLauncher;
  superCurateSessionDeliver?: (input: {
    superThreadId: string;
    host: string;
    session: string;
    promptText: string;
    command: import("@plannotator/shared/inbox/connection").InboxReplyCommand;
  }) => Promise<SuperCurateSessionDeliverResult> | SuperCurateSessionDeliverResult;
  superCurateMaxPerHour?: number;
  superCurateSessionBatchMs?: number;
  superCurateTimeoutMs?: number;
  /** Tests: the store's clock (what it stamps on messages, cards and deliveries), so a test can write what reads as hours old. Default: the wall clock. */
  storeNow?: () => Date;
  /** Tests: the thread cache's limits (default `INBOX_THREAD_CACHE_LIMITS`). */
  threadCache?: NonNullable<Parameters<typeof InboxStore.open>[1]>["threadCache"];
  /** A clock for the live sessions (their grace), for tests. */
  sessionsNow?: () => number;
  /** Tests: the file system the Claude Code restart verdicts read with (inbox-restart-verdicts.ts), so a test can make it slow. */
  claudePluginFs?: PluginVerdictFs;
  /**
   * The argv that runs this CLI (the compiled binary's absolute path, or bun
   * plus the entry script), so the window's connect snippets name a command
   * that works where PATH is not the shell's. Default: the compiled binary,
   * else `plannotator`.
   */
  selfCommand?: readonly string[];
  /** The agent guide `plannotator inbox --help` prints, served as the MCP `inbox_help` tool (inbox-mcp-help.ts). Absent: no such tool. */
  inboxHelp?: InboxMcpContext["help"];
  /** The phone door's clock (packages/server/inbox-devices.ts): the pairing offer's expiry. Default: the wall clock. */
  now?: () => Date;
  /** Tests: how long the tailnet door stays up for a machine unlinked while it could not be told. Default a week (`UNLINKED_REFUSAL_KEPT_MS`). */
  unlinkedRefusalKeptMs?: number;
  /** How "Reach from my tailnet" runs the `tailscale` CLI. Default: the CLI on PATH. */
  tailscale?: TailscaleRunner;
  /** Tests: the clock of "Over your tailnet"'s publish-again retry (inbox-tailscale.ts). Default: unref'd timers. */
  tailscaleTimers?: InboxTailscaleTimers;
  /** Tests: the tailnet door's look-again clock (`INBOX_DOOR_REPUBLISH` in inbox-devices.ts). */
  doorTimers?: InboxDoorTimers;
  cloudflareAccess?: Pick<InboxCfAccessContext, "fetchKeys" | "now" | "tunnel" | "sessionAlive" | "log">;
  cloudflareAccessRoutes?: CfAccessRouteHooks;
  /** Tests: more agents beside Claude Code (`createInboxLaunch`'s `hosts`), for a sandbox with no CLI to start. */
  launchHosts?: (context: LaunchHostContext) => LaunchHost[];
  /** Tests: every process's command line (`createInboxLaunch`'s `processListing`), so an agent running on this computer holds no restart back. */
  processListing?: () => Promise<string | null>;
  /** Tests: how step 1 of Pair a phone reads this computer (packages/server/inbox-pairing-checks.ts). Default: its own tools. */
  pairingProbes?: Partial<PairingProbes>;
  /**
   * Phones: pairing, the device door, the tailnet and Wi-Fi listeners, the
   * relay and Settings' Phones block. Default: `resolveInboxPhones`
   * (PLANNOTATOR_INBOX_PHONES, then config.json `inboxPhones`, else off).
   * Off, none of it exists: its routes answer the unknown-route 404 and
   * nothing listens, connects, spawns or makes a certificate.
   */
  phones?: boolean;
  /** Tests: the origins that may frame the window, checked as config.json `inboxFrameAncestors` is (inbox-framing.ts). Default: that key. */
  frameAncestors?: unknown;
  /** Tests: Ask AI's waits (inbox-ask-live.ts). */
  askTimes?: InboxAskTimes;
  /** Tests: linked machines' clocks (packages/server/inbox-peer-link.ts): heartbeat silence, backoff. */
  machineLinkTimings?: MachineLinkTimings;
  /** Test seam: how long a question its agent could settle waits to alert (inbox-alert-hold.ts). */
  alertHoldMs?: number;
  /** Tests: how often a window's event stream sends `event: heartbeat` (default `INBOX_WINDOW_HEARTBEAT_MS`). */
  windowHeartbeatMs?: number;
  /** The Board, decided here instead of config.json `inboxBoard` (tests). Absent: config.json decides on every request. */
  board?: boolean;
  /** The Checklist shown in the window, decided here instead of config.json `inboxSteps` (tests); agents keep steps either way. Absent: config.json decides on every request. */
  steps?: boolean;
  /** Tests: routines on or off, over config.json `inboxScheduledThreads`. */
  scheduled?: boolean;
  /** Code review, decided here instead of config.json `inboxCodeReview` (tests). Absent: config.json decides on every request. */
  codeReview?: boolean;
  /** The canvas, decided here instead of config.json `inboxCanvas` (tests). Absent: config.json decides on every request. */
  canvas?: boolean;
  /** The experimental switch `coordinator`, decided here instead of config.json and PLANNOTATOR_EXPERIMENTAL (tests: two Inboxes in one process). Absent: they decide on every request. */
  coordinator?: boolean;
  /** Code review only, decided here instead of config.json `inboxReviewOnly` (tests). Takes effect only with Code review on. */
  reviewOnly?: boolean;
  /**
   * Tests: Code review's one-time offer shown or not, over `CODE_REVIEW_OFFER.enabled` (packages/shared/inbox/reveals.ts,
   * `CODE_REVIEW_OFFER_SHOWN`), so either state can be tested whichever way the release has it. Absent: the entry decides.
   */
  codeReviewOffer?: boolean;
  /** Tests: Grid's removal notice on or off, over `GRID_REMOVAL_NOTICE_ON` (packages/shared/inbox/reveals.ts). Absent: that switch decides. */
  gridNotice?: boolean;
  /**
   * Tests: entries of the line shown or not, over their `enabled` (packages/shared/inbox/reveals.ts `revealsWithShown`):
   * the Board's and Routines' offers, off since 2026-12-08 (`BOARD_ROUTINES_OFFERS_SHOWN`), as the line's examples. Absent: the entries decide.
   */
  revealShown?: Partial<Record<RevealId, boolean>>;
  /** Tests: when this Inbox counts as started (`Date.now()` ms; the "Update Claude Code" dialog's start grace). Absent: now. */
  startedAtMs?: number;
  /** Branch reviews, decided here instead of config.json `inboxBranchReviews` (tests). Absent: config.json decides on every request. Only with Code review on. */
  branchReviews?: boolean;
  /** System, decided here instead of config.json `inboxSystem` (tests). Absent: config.json decides on every request. Shown only while Code review is on. */
  system?: boolean;
  /** Chapter diagrams, decided here instead of config.json `inboxChapterDiagrams` (tests). Absent: config.json decides on every request (on unless false). */
  chapterDiagrams?: boolean;
  /**
   * `plannotator inbox --tailscale`: publish over the tailnet for this run
   * whatever PLANNOTATOR_INBOX_TAILSCALE / config.json `inboxTailscale` say
   * (packages/server/inbox-tailscale.ts). Default false.
   */
  publishTailnet?: boolean;
  /**
   * How "Open in" launches an attachment's app (packages/server/inbox-open-in.ts).
   * Default: this host's launcher. Tests pass a recording one, so no real app starts.
   */
  openInLauncher?: InboxOpenInLauncher;
  /** The person's home folder for Open in, by default this process's. */
  openInHome?: string;
  /** Tests: how a project root's `origin` is read (default `readInboxProjectRepo`, inbox-repos.ts). */
  readProjectRepo?: (root: string) => Promise<InboxProjectRepoRead | null>;
  /** Tests: run the hover cards' `gh` / `glab` through this instead of the real ones (ref-cards.ts). */
  refRunner?: RefRunner;
  gitlabHosts?: GitlabHosts;
  /** Tests: Bitbucket Cloud PRs' cards and states (default: the real API, unless `refRunner` is given). */
  bitbucketRefReader?: BitbucketRefReader;
  /** Tests: the Forgejo / Gitea hosts (inbox-forgejo-hosts.ts; default: config's token hosts, and no probe when `refRunner` is given or sandboxed). */
  forgejoHosts?: ForgejoHosts;
  /** Tests: a thread's PRs read their states from this instead of gh / glab (inbox-thread-pulls.ts). */
  threadPullFixture?: () => ThreadPullFixture | null;
  /**
   * Tests: the `gh` / `glab` a review posted to the forge runs through (Pull requests' Post to GitHub/GitLab; the review
   * app's providers, `submitPRReview`). Default the Bun command runtime (pr.ts).
   */
  prRuntime?: PRRuntime;
  /** Tests: how a person's web link's favicon is fetched (inbox-card-favicons.ts): a scripted fetch and DNS, never the network. */
  cardFavicons?: CardFaviconOptions;
  /** Tests: how a message's link card is fetched (inbox-link-previews.ts): a scripted fetch and DNS, never the network. */
  linkPreviews?: LinkPreviewOptions;
  /** Tests: how a PR author's picture is fetched (inbox-pull-avatars.ts): a scripted fetch and DNS, never the network. */
  pullAvatars?: Partial<PullAvatarOptions>;
  /** Tests: the risk agent and the CLIs found (inbox-pull-risk.ts): a scripted answer, never a real agent. */
  pullRisk?: Pick<PullRiskOptions, "run" | "agents" | "listModels">;
  /** Tests: how a project's GitHub picture is fetched (inbox-project-pictures.ts): a scripted fetch, never the network. */
  projectPictures?: Partial<ProjectPictureOptions>;
  /** Tests: the git that decides a path's project (default `inboxGitRunner`, inbox-project-root.ts). */
  projectRootGit?: InboxGitRunner;
  /** Tests: the home folder no repository project is made at (default this user's, inbox-project-root.ts `isHomeOrRootFolder`). */
  projectRootHome?: string | null;
  /**
   * How long after a Mark read the asking agents are told what it closed (the
   * window's Undo lasts 7 s). Default `INBOX_SET_ASIDE_DELAY_MS`. Tests shorten it.
   */
  setAsideDelayMs?: number;
  /**
   * How long a reply (a message, a Re-ask note; never a 👍 note) waits on a busy session before
   * it goes into the running turn by itself, where that session's connection
   * can take it mid-turn. Default `INBOX_AUTO_SEND_AFTER_MS` (5 minutes).
   * Tests shorten it.
   */
  autoSendAfterMs?: number;
  /** Tests: how often the Inbox looks for replies due to go in by itself. Default `INBOX_AUTO_SEND_SWEEP_MS`. */
  autoSendSweepMs?: number;
  /**
   * Where the agents the Inbox connects itself to live (home, environment,
   * PATH, running their CLIs; inbox-agents.ts). Default: this process's.
   * Tests give temp folders and fake CLIs.
   */
  agentEnvironment?: AgentEnvironment;
  /** Tests: how the search index slices its build (packages/shared/inbox/search.ts). Default: 5 ms slices that yield. */
  searchIndex?: InboxSearchIndexOptions;
  /**
   * The Codex wake (packages/server/inbox-codex-wake.ts): where to look for a
   * Codex CLI besides `agentEnvironment`'s PATH (default: the ChatGPT app's,
   * never under the test sandbox), and how often to look for replies to queue.
   */
  codexWake?: { extraClis?: readonly string[]; now?: () => number; queueTimeoutMs?: number; wholeReadLookMs?: number; cutLookMs?: number; cutWaitMs?: number };
  /** Tests: how often a hand-started Codex session's rollout is looked at for its turn's end, and how long it must be still. */
  codexTurnWords?: { tickMs?: number; quietMs?: number };
  /** Tests: voice dictation's endpoints, and where to look for a Codex CLI besides PATH (packages/server/inbox-voice.ts). */
  voice?: { chatgptUrl?: string; openaiUrl?: string; extraClis?: readonly string[] };
  /** Tests: the `claude` the Accounts read and Add run, how long a read waits, when a stuck run is killed, and how long an answer serves (inbox-claude-usage.ts). */
  accounts?: { environment?: AgentEnvironment; codexEnvironment?: AgentEnvironment; timeoutMs?: number; hardLimitMs?: number; cacheMs?: number };
  /** The Qwen Code wake's clock and time limits (inbox-qwen-wake.ts): tests shorten them. */
  qwenWake?: { now?: () => number; sendTimeoutMs?: number; receiptTimeoutMs?: number; comebackMs?: number; socketParent?: string };
  /** The T3 Code wake (inbox-t3-wake.ts): tests pass a scripted T3, a clock and a log. */
  t3Wake?: { connect?: T3Connect; now?: () => number; log?: (line: string) => void; lookupTimeoutMs?: number; grantCheckMs?: number };
  /** The Orca wake (inbox-orca-chat-wake.ts): a test's clock, log and send limit. */
  orcaWake?: { now?: () => number; log?: (line: string) => void; sendTimeoutMs?: number };
  cloudWake?: { now?: () => number; gapMs?: number; timeoutMs?: number; retryMs?: number; log?: (line: string) => void };
  /** The Antigravity wake (inbox-antigravity-wake.ts): tests shorten its time limits and log. */
  /** Tests: the processes, terminals and apps a coordinator's `close` acts on, in place of this computer's. */
  agentClose?: Partial<InboxAgentCloseDeps>;
  antigravityWake?: { now?: () => number; log?: (line: string) => void; sendTimeoutMs?: number; lookupTimeoutMs?: number; waitCheckMs?: number; appClients?: readonly string[] };
}

/**
 * After a Mark read, the set-aside note waits out the window's 7 s Undo with
 * 3 s to spare (a slow click, a slow network), so an Undo never reaches an agent.
 */
export const INBOX_SET_ASIDE_DELAY_MS = 10_000;

/** A review posted to the forge from the Inbox: its main comment (GitHub refuses one over 65,536), and its comments. */
const PULL_REVIEW_BODY_MAX = 65_536;
const PULL_REVIEW_COMMENTS_MAX = 500;
const PULL_REVIEW_POSTED_MAX = 1_000;

/** The review's line comments as the review app builds them (`PRReviewFileComment`), or null when any is malformed. */
function pullReviewComments(value: unknown): PRReviewFileComment[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > PULL_REVIEW_COMMENTS_MAX) return null;
  const line = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n > 0 && n < 10_000_000;
  const side = (v: unknown) => v === "LEFT" || v === "RIGHT";
  const out: PRReviewFileComment[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const c = item as Record<string, unknown>;
    if (typeof c.path !== "string" || c.path.length === 0 || c.path.length > 1000 || !line(c.line) || !side(c.side) || typeof c.body !== "string" || c.body.length > PULL_REVIEW_BODY_MAX) return null;
    if (c.start_line !== undefined && !line(c.start_line)) return null;
    if (c.start_side !== undefined && !side(c.start_side)) return null;
    out.push({
      path: c.path,
      line: c.line as number,
      side: c.side as "LEFT" | "RIGHT",
      body: c.body,
      ...(c.start_line !== undefined ? { start_line: c.start_line as number } : {}),
      ...(c.start_side !== undefined ? { start_side: c.start_side as "LEFT" | "RIGHT" } : {}),
    });
  }
  return out;
}

/** Settings' Archived block: rows per page of `GET /api/inbox/threads/archived`, and the most one page may ask for. */
export const INBOX_ARCHIVED_PAGE = 50;
export const INBOX_ARCHIVED_PAGE_MAX = 200;

export interface InboxServer {
  port: number;
  url: string;
  token: string;
  serverSession: string;
  /** The last port could not be reused: notifications must be re-allowed once. */
  portChanged: boolean;
  store: InboxStore;
  /** Its launched agents' steps, in memory (inbox-run-steps.ts): what its launchers feed, read by tests that feed it alone. */
  runSteps: RunSteps;
  registry: InboxRegistryEntry;
  /** "Over your tailnet": its state, the window's switch and the run's flag. */
  tailscale: InboxTailscale;
  /**
   * Connect the agents on this computer (inbox-agents.ts): what
   * `plannotator inbox` runs, here or over `/api/inbox/control/connect`. One
   * run at a time; a call while one runs gets that run's report. `except`:
   * agents left alone; when the call or the run going has some, the call
   * waits for that run, then runs its own.
   */
  connectAgents: (except?: readonly InboxAgentId[]) => Promise<InboxConnectReport>;
  /** The search index (built on the first search): tests and the benchmark read its build stats. */
  search: InboxSearchIndex;
  /** The background capture of images messages show (inbox-message-images.ts): tests wait on its `idle`. */
  imageCapture: InboxImageCapture;
  /** The Codex wake (inbox-codex-wake.ts): tests run its sweep. */
  codexWake: InboxCodexWake;
  /** The live sites' proxies (inbox-live.ts): tests read which run and run the idle sweep. */
  liveSites: Pick<InboxLiveSites, "running" | "sweep">;
  /** The Qwen Code wake (inbox-qwen-wake.ts): tests run its sweep. */
  qwenWake: InboxQwenWake;
  /** The upload sweep that runs as the Inbox starts: done. */
  uploadsSwept: Promise<void>;
  t3Wake: InboxT3Wake;
  /** The Antigravity wake (inbox-antigravity-wake.ts): tests run its sweep. */
  antigravityWake: InboxAntigravityWake;
  cloudWake: InboxCloudWaker;
  /** The coordinator's view of this Inbox's rows and uncapped agents (tests and parity checks). */
  coordinatorList: (onlyIds?: ReadonlySet<string>) => { rows: InboxListRow[]; agents: InboxAgent[] };
  settled: () => Promise<void>; stop: () => void;
}

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function json(body: unknown, status = 200): Response {
  return new Response(perfPhase("json", () => JSON.stringify(body)), { status, headers: JSON_HEADERS });
}

const ERROR_STATUS: Record<string, number> = {
  ...INBOX_SCHEDULED_ERROR_STATUS,
  validation_error: 422,
  project_unresolved: 503,
  inbox_not_found: 404,
  inbox_name_taken: 409,
  owner_only: 403,
  card_moved: 409,
  card_changed: 409,
  card_sent: 409,
  card_not_startable: 409,
  card_exists: 409,
  // Ask AI: only the person's own window asks or reads (inbox-ask.ts).
  window_only: 403,
  // Ask AI: no agent owns the thread, so nobody can answer.
  ask_no_owner: 409,
  // Ask AI: the conversation's file. Refused so nothing replaces it (shared/inbox/ask.ts).
  ask_unreadable: 503,
  ask_damaged: 409,
  ask_full: 409,
  // Ask AI: the slot is taken, or this session's connection can't answer live (nothing new is saved).
  ask_busy: 409,
  ask_no_live_path: 409,
  // Ask AI: a client polling for a session no question asked for (it stops).
  ask_no_bridge: 404,
  message_not_found: 404,
  thread_not_found: 404,
  project_not_found: 404,
  already_combined: 409,
  question_not_found: 404,
  question_revision_conflict: 409,
  question_already_sent: 409,
  // A plan card's Start or Send back on a plan already answered, or one a newer version replaced (shared/inbox/plan-reply.ts).
  plan_settled: 409,
  plan_superseded: 409,
  // Replaced questions: answering one the agent superseded, or superseding
  // an id that names no question of the thread.
  question_superseded: 422,
  invalid_supersedes: 422,
  // A pick on a question a Mark read closed: end that Mark read first (Mark unread, `E`, the toast's Undo).
  question_set_aside: 409,
  // The Board's columns file was written by a newer Plannotator (shared/inbox/board-columns.ts): never written over.
  board_columns_newer: 409,
  // Re-ask: every question of that session is answered, picked or closed already.
  nothing_to_reask: 409,
  // Tidy: none of the sessions asked has anything to tidy now (asked a moment ago, or nothing left).
  nothing_to_tidy: 409,
  thread_resolved: 409,
  // A reply held for this machine whose thread an agent wrote to after the person read it (linked machines, rule 11).
  thread_moved_on: 409,
  // A nudge on a thread that had one in this quiet stretch already, under any key (inbox-grid-nudge.ts).
  nudge_sent: 409,
  // Linking machines (inbox-machines.ts).
  machine_not_linked: 404,
  machine_unreachable: 502,
  machine_needs_update: 409,
  // Another agent's words by command (inbox-agent-command.ts): its key used for other words, or a session this Inbox
  // never saw (an addressee outside the thread is `not_in_thread`).
  key_used: 409,
  unknown_session: 409,
  machine_mismatch: 409,
  link_to_self: 409,
  link_failed: 502,
  no_way_back: 409,
  offer_expired: 410,
  // 👍 Looks good: refused on a person's message, on an older agent message, and while a question is open.
  ack_not_allowed: 422,
  look_replaced: 409,
  look_sent: 409,
  ack_stale: 409,
  ack_after_reply: 409,
  ack_sent: 409,
  question_open: 409,
  idempotency_key_reused: 409,
  // Action items (approval "inbox-next-actions"): a Done already sent (no Undo), an action item no longer open, an agent's `done` that names no open action item.
  action_already_sent: 409,
  action_closed: 409,
  invalid_done: 422,
  invalid_answered_in_reply: 422,
  question_answered_in_reply: 409,
  // The project menu: a batch_id already answered another project or action.
  batch_id_reused: 409,
  config_not_saved: 500,
  start_at_login_not_saved: 500,
  // pins.json from a newer Plannotator: kept as it is (packages/shared/inbox/pins.ts).
  pins_newer: 409,
  tags_newer: 409,
  // Artifact pins (packages/shared/inbox/artifact-pins.ts): a key that is not one of the thread's artifacts, and a file from a newer Plannotator.
  artifact_not_found: 404,
  artifact_pins_newer: 409,
  agent_last_inbox: 409,
  agent_starting: 409,
  // Snoozes (packages/shared/inbox/snoozes.ts): a time gone by, and a file from a newer Plannotator.
  snooze_past: 409,
  snoozes_newer: 409,
  // priority.json from a newer Plannotator (packages/shared/inbox/priority.ts).
  priority_newer: 409,
  priority_nothing_waits: 409,
  priority_taken_out: 409,
  priority_not_yours: 409,
  // Attachments and annotations (step 2).
  attachment_not_found: 404,
  attachment_missing: 404,
  attachment_removed: 410,
  attachment_in_trash: 409,
  attachment_changed_type: 409,
  attachment_version_changed: 409,
  attachment_not_text: 415,
  attachment_not_image: 415,
  attachment_not_video: 415,
  attachment_not_audio: 415,
  attachment_not_html: 415,
  // "Open in" (packages/server/inbox-open-in.ts): an app the per-kind policy refuses, or one not installed.
  open_not_allowed: 422,
  app_not_available: 422,
  attachment_too_large: 413,
  // A page an attached HTML page links to, shown read-only in its pane (inbox-attachments.ts `linked-page`).
  linked_page_not_html: 415,
  linked_page_refused: 403,
  linked_page_outside: 403,
  linked_page_missing: 404,
  linked_page_too_large: 413,
  annotation_not_allowed: 422,
  annotation_not_found: 404,
  annotation_closed: 409,
  annotation_changed: 409,
  // A comment on a guided review's diff, on a message that carries none.
  guide_not_found: 404,
  // A verdict on a review while the person has Code review off (Settings → Capabilities).
  code_review_off: 409,
  // System's routes while System (or Code review, which it needs) is off.
  system_off: 409,
  // New message (step 8).
  session_not_live: 409,
  // Launch (inbox-launch.ts): the project's folder is gone, the agent can't be started, or the feature is off.
  folder_missing: 422,
  // Create a folder: the folder can't be made there (no permission, a file has the name, a folder that can't be opened).
  folder_unavailable: 422,
  // A new scratch folder could not be made (the root can't be written, or every name is taken).
  scratch_unavailable: 422,
  agent_unavailable: 409,
  // New message's "Starts in": the place picked in that runtime isn't listed there now (inbox-launch-places.ts).
  place_unavailable: 409,
  // … or that runtime couldn't list its places in time: nothing was sent, and the pick stays for the next Send.
  place_unread: 409,
  launch_not_found: 404,
  // Stop of a session that runs in Rex: Rex owns it.
  launch_in_rex: 409,
  // Stop, Open or Try again of an agent that runs in T3 Code: T3 Code owns it.
  launch_in_t3: 409,
  launch_off: 404,
  open_unavailable: 409,
  // Trust folder: the agent's own config could not be changed; nothing was, and the message stays kept.
  trust_failed: 409,
  // Trust folder: the folder's warning is no longer the one the person read; nothing was saved.
  trust_warning_changed: 409,
  // Send now: the session's connection does not poll now, or cannot deliver into a running turn.
  send_now_unavailable: 409,
  // Tags: a live session whose Plannotator is too old to word a tag truthfully.
  tag_needs_update: 409,
  // Tags: the session is known, but as another agent than the tag says.
  tag_host_mismatch: 409,
  // Add or Hand off (approval "inbox-tag-handoff"): a session that is not woken, the thread's own owner, a hand-off already sent.
  mode_needs_live: 409,
  already_owner: 409,
  handoff_settled: 409,
  // Remove an agent from a thread (approval "inbox-remove-agent-from-thread"): one not in it, or the last one there.
  not_in_thread: 422,
  last_agent: 409,
  // Compose: a new thread the person starts (packages/server/inbox-compose.ts).
  already_delivered: 409,
  agent_has_it: 409,
  taken_back: 409,
  cannot_take_back: 422,
  not_addressed: 422,
  session_still_live: 422,
  // A thread name another open thread of the project already has.
  thread_name_taken: 409,
  renamed_since: 409,
  name_taken: 409,
  draft_conflict: 409,
  upload_refused: 422,
  upload_too_large: 413,
  markup_too_large: 413,
  upload_not_found: 404,
  upload_no_space: 507,
  // The Board's cards (approval "inbox-board"): who may move a card.
  card_not_found: 404,
  card_no_project: 404,
  card_other_project: 422,
  card_backlog_person_only: 409,
  card_dropped_by_person: 409,
  card_person_only: 403,
  // The Board's initiatives (approval "board-initiatives"): one name each.
  initiative_not_found: 404,
  initiative_exists: 409,
  initiative_person_only: 403,
  not_ended: 409,
  // Over your tailnet (packages/server/inbox-tailscale.ts).
  tailscale_env_decides: 409,
  // Settings → Capabilities → Experimental, while PLANNOTATOR_EXPERIMENTAL decides.
  experimental_env_decides: 409,
  // Settings → General → "Open Plannotator at plannotator.localhost" (#2184): locked by the env var or another urlHost.
  cookie_host_env_decides: 409,
  cookie_host_url_host_in_use: 409,
  tailscale_unavailable: 409,
  local_only: 403,
  live_unavailable: 503,
  live_not_answering: 422,
  live_site_not_found: 404,
  super_thread_not_found: 404,
  super_event_not_found: 404,
  super_quiet_not_found: 404,
  super_threads_off: 404,
  verdict_session_mismatch: 403,
};

/**
 * The window is one built file: its styles are inline and its scripts are
 * packed behind the page and served by this server (`/assets/`, #2593), so the
 * policy allows inline code and code from this origin only. Nothing may frame
 * it (but the apps config.json `inboxFrameAncestors` lists, on this
 * computer's port: inbox-framing.ts), and it may only talk to this server.
 *
 * One more place for styles and fonts: Settings → Reviews → Code Font offers
 * web fonts, and picking one loads its stylesheet and font files from Google
 * Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`) or, for Hack, from its
 * one folder on jsDelivr (`DIFF_FONT_SOURCES`, shared/diff-fonts.ts; the menu's
 * table, ui/utils/diffFonts.ts, is checked against it by
 * inbox-code-fonts.test.ts). Only stylesheets and font files: no script, picture, media or
 * request comes from there. A srcdoc frame under this policy (an agent page's
 * small preview) inherits them, so such a page can make the browser fetch a
 * stylesheet or font from those two places when it is drawn (Google or
 * jsDelivr see the request), never from anywhere else.
 */
export const WINDOW_CSP = [
  "default-src 'self'",
  // 'wasm-unsafe-eval' lets the Graphviz engine (@viz-js/viz) compile its
  // WebAssembly; it does not allow eval() or new Function().
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  `style-src 'self' 'unsafe-inline' ${DIFF_FONT_SOURCES.stylesheets.join(" ")}`,
  // Never a picture from the web: an agent's text (a markdown image, a
  // diagram's) must not make the browser call a site when the person reads it.
  // An attached HTML page shows its web pictures from a document of its own,
  // under its own policy (inbox-pages.ts), never as a srcdoc under this one.
  // The exceptions are two folders of the project's own site: the hosted
  // folder, for the one-time dialogs' banners (core/inbox-personal-agents.ts),
  // and the launch dialog's art (ui utils/launchDialogWords.ts LAUNCH_ART_BASE).
  `img-src 'self' data: blob: ${PERSONAL_AGENTS_BANNER_BASE} https://plannotator.ai/launch/`,
  // Video and audio as the pictures: an attached HTML page drawn as a srcdoc
  // inherits this policy, so its `<video src="data:…">` (or a blob:) plays.
  // Never from the web, for the same reason.
  "media-src 'self' data: blob:",
  `font-src 'self' data: ${DIFF_FONT_SOURCES.files.join(" ")}`,
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  // 'self', not 'none': a page drawn in a srcdoc frame here (the tour's)
  // inherits this policy, with a <base href> at its own folder's asset route
  // on this origin (annotate's #1554 serving path). Without it the base is
  // blocked and the page's frames resolve onto the Inbox.
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

/**
 * The window's policy, on this computer's port and through the tailnet alike (exported for the tests that pin it). `frame-src` stays at `default-src 'self'`,
 * never a localhost port: a live site's proxy is framed through a same-origin wrapper page whose own policy names that one port (`liveFrameCsp` in
 * inbox-live.ts). A srcdoc frame (an HTML attachment) is checked against THIS policy when it navigates itself, so naming `http://localhost:*` here would let
 * any attachment send its frame to any local port (proved by tests/e2e/inbox-live-sites.spec.ts).
 */
export { WINDOW_CSP as INBOX_WINDOW_CSP };

/** `/` before the window is built (a source run, the server tests). */
const NOT_BUILT_PAGE =
  '<!doctype html><meta charset="utf-8"><title>Plannotator Inbox</title><p data-inbox-not-built>The Inbox window is not built: run <code>bun run build:hook</code>.</p>';

/** The window page's security headers, on every answer for `/`. */
const WINDOW_PAGE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": WINDOW_CSP,
} as const;

/** One tag per page body, computed once (the page is ~22 MB; it changes only with the binary). */
let windowPageTag: { page: string; etag: string } | null = null;
function windowPageEtag(page: string): string {
  if (windowPageTag?.page !== page) windowPageTag = { page, etag: `W/"${Bun.hash(page).toString(36)}"` };
  return windowPageTag.etag;
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  const bare = etag.replace(/^W\//, "");
  return header.split(",").some((tag) => {
    const t = tag.trim();
    return t === "*" || t.replace(/^W\//, "") === bare;
  });
}

/**
 * `/` on every listener the browser reaches (the window's loopback port, so a
 * plain reverse proxy or ssh tunnel in front of it too, and the tailnet
 * listener, #2032): the page compressed through the shared
 * `packages/shared/app-html.ts` helper (brotli or gzip on `Accept-Encoding`,
 * `Vary: Accept-Encoding`), made in brotli when the Inbox starts. `compress`
 * is false only for a browser on this computer while that body is still being
 * made (`compressWindowAsset`): it gets the plain page at once. Loopback once got the page
 * uncompressed and `no-store`, which left a proxy or tunnel to that port with
 * the whole 2 MB page on every load.
 *
 * Cache: `private, no-cache` with a weak ETag, not `no-store`. The page is the
 * same bytes until a restart to update swaps the binary, so a revalidation that
 * answers 304 saves the body on every reload; `no-cache` still asks every time,
 * so a new build is never missed. The tag is weak because the br, gzip and
 * identity bodies are one page (one tag fits all three under
 * `Vary: Accept-Encoding`). The data routes stay `no-store`.
 * A listener's own checks (on the tailnet: owner login, served Host,
 * Sec-Fetch-Site) ran before this. `framers`: the app origins that may frame
 * this answer (inbox-framing.ts), always none through the tailnet.
 */
async function windowPage(req: Request, page: string, compress: boolean, framers: readonly string[]): Promise<Response> {
  const etag = windowPageEtag(page);
  const cacheHeaders = { "Cache-Control": "private, no-cache", ETag: etag, Vary: "Accept-Encoding" };
  const security = framers.length === 0 ? WINDOW_PAGE_HEADERS : framedWindowHeaders(WINDOW_PAGE_HEADERS, framers);
  if (etagMatches(req.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...security, ...cacheHeaders } });
  }
  const prepared = await prepareAppHtml(page, req.headers.get("accept-encoding"), compress);
  const headers = { ...prepared.headers, ...security, ...cacheHeaders, "Content-Type": "text/html; charset=utf-8" };
  // A Buffer is a valid fetch body; the lib types lag.
  return new Response(req.method === "HEAD" ? null : (prepared.body as BodyInit), { headers });
}

/** How long after start the window's lazy scripts start being compressed: after the first load's own work. */
const LAZY_ASSET_WARM_DELAY_MS = 15_000;

/** The text assets packed behind the window page (scripts, styles), by route path; none for an unpacked page. */
function packedTextAssetPaths(bundle: string): string[] {
  const markerAt = bundle.indexOf(PACKED_ASSETS_MARKER);
  if (markerAt < 0) return [];
  const from = markerAt + PACKED_ASSETS_MARKER.length;
  try {
    const index = JSON.parse(bundle.slice(from, bundle.indexOf("\n", from))) as Record<string, { base64?: true }>;
    return Object.entries(index)
      .filter(([, entry]) => !entry.base64)
      .map(([path]) => path);
  } catch {
    return [];
  }
}

function errorResponse(error: unknown): Response {
  if (error instanceof InboxError) {
    return json({ error: error.message, code: error.code, ...error.details }, ERROR_STATUS[error.code] ?? 400);
  }
  const full = inboxDiskFullError(error);
  if (full) return errorResponse(full);
  return json({ error: "Internal error.", code: "internal_error" }, 500);
}

function tokensEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The project root for a path an agent named (the rules: packages/server/inbox-project-root.ts). */
export { resolveInboxProjectRoot } from "./inbox-project-root";

/** The first of `ports` that is free (the port the Inbox wants, then the last run's), else a random one. */
function startOnLoopback(fetch: Parameters<typeof Bun.serve>[0]["fetch"], ports: readonly (number | null | undefined)[]): ReturnType<typeof Bun.serve> {
  const serve = (port: number) =>
    Bun.serve(withPlannotatorServerHeader({ hostname: LOOPBACK, port, idleTimeout: 0, maxRequestBodySize: INBOX_MAX_REQUEST_BYTES, fetch }) as Parameters<typeof Bun.serve>[0]);
  // Never remote mode's port, and never one the device door may take (8443 to 8450):
  // the window's tailnet mapping uses the Inbox's own port, so the two never meet.
  const forbidden = (port: number) => port === INBOX_FORBIDDEN_PORT || isDoorTailnetPort(port);
  for (const port of ports) {
    if (!port || forbidden(port)) continue;
    try {
      return serve(port);
    } catch (error) {
      if (!isAddressInUseError(error)) throw error;
    }
  }
  for (;;) {
    const server = serve(0);
    if (!forbidden(server.port as number)) return server;
    server.stop(true);
  }
}

/** A snooze write: this machine's thread, or a linked machine's through the forward (`/api/inbox/m/<machine>/…`). */
const INBOX_SNOOZE_WRITE = /^\/api\/inbox\/(?:m\/[^/]+\/)?threads\/[^/]+\/snooze$/;

/**
 * Whether an Inbox ran on this machine before this start, from evidence that
 * predates it (read before this start writes the version, the store or the
 * registry): the version an earlier Inbox recorded (0.28.12 and later), the
 * registry every Inbox writes, a project in the store, or a setting the Inbox
 * page wrote. Builds 0.28.7 to 0.28.11 recorded no version, so the version
 * alone would call their people fresh.
 */
export function inboxUsedBefore(dataDir: string): boolean {
  try {
    if (readUpdateState(dataDir).inboxVersion) return true;
  } catch {}
  if (existsSync(inboxRegistryPath(dataDir))) return true;
  try {
    if (readdirSync(join(dataDir, "inbox", "projects")).length > 0) return true;
  } catch {}
  const config = loadConfig();
  return config.inboxNotifications !== undefined || config.inboxTool !== undefined;
}

/** Start the Inbox server and write the registry. */
export async function startInboxServer(options: InboxServerOptions = {}): Promise<InboxServer> {
  assertTestHome();
  const startedAtMs = options.startedAtMs ?? Date.now();
  const dataDir = options.dataDir ?? getPlannotatorDataDir();
  const version = options.version ?? "dev";
  // Read before the store, the update state and the registry are written below.
  const usedBefore = inboxUsedBefore(dataDir);
  let previousInboxVersion: string | null = null;
  try {
    previousInboxVersion = readUpdateState(dataDir).inboxVersion ?? null;
  } catch {}
  const storeLoadStarted = performance.now();
  const returned = returnFromSqlite(dataDir, { ...(options.storeNow ? { now: options.storeNow } : {}), step: inboxReturnHoldFromEnv(process.env) });
  if (returned) process.stderr.write(`Inbox: moved back from ${INBOX_DB_FILE} into its files (${returned.lines} lines, ${returned.ms} ms).\n`);
  const store = InboxStore.open(dataDir, { ...(options.storeNow ? { now: options.storeNow } : {}), ...(options.threadCache ? { threadCache: options.threadCache } : {}), savedIndex: inboxSavedIndex });
  const indexFailed = store.indexStatus().failed;
  if (indexFailed) process.stderr.write(`Inbox: the saved index could not be read (${indexFailed.slice(0, 200)}); started from the files.\n`);
  const indexSaves = startInboxIndexSaves(store, dataDir, { log: (event, data) => debugLog?.note(event, data) });
  // Threads idle past the cache's limit leave memory each minute; when the computer runs short, every thread that may.
  const threadSweep = setInterval(() => {
    void inboxMemoryShort().then((pressure) => {
      store.sweepThreads({ pressure });
      // Short of memory: the search index goes after a minute without a search. Otherwise it stays built.
      if (pressure) search.index.dropIfIdle(60_000);
    });
    indexSaves.tick();
  }, INBOX_THREAD_SWEEP_MS);
  threadSweep.unref?.();
  // Read every project's log and replayed it (store.ts load): the debug log notes how long that took.
  const storeLoadMs = performance.now() - storeLoadStarted;
  // A send a crash interrupted leaves a temp blob; the next start removes it once it is stale.
  sweepStaleInboxSendTemps(store.dir);
  // A picture stored from now on gets its smaller copies made soon after; recent ones stored before, in a quiet pass (inbox-image-copies.ts).
  const stopImageCopies = makeInboxImageCopiesOnStore(store);
  /** The tags the person put on projects (project-tags.ts): only the filters read them. */
  const projectTags = createInboxProjectTags(store);
  /** The Board's columns as the person names them (board-columns.ts): the window's alone, never an agent's. */
  const boardColumns = (inbox: unknown) => createInboxBoardColumns(store, store.inboxes.means(store.inboxes.asked(inbox) ?? INBOX_FIRST_ID));
  /** The person used tags, once and for good (inbox-tags-used.ts): the list's `tags_used`. */
  const tagsUsed = createInboxTagsUsed({ loadConfig: () => loadConfig({ quiet: true }), saveConfig });
  const serverSession = createServerSessionNonce();
  // The requests the device door hands in, in-process, after it checked the device's token (inbox-devices.ts
  // `toWindow`), with the device that asked: a paired phone answers a permission prompt as a window does; a linked
  // machine does for a press in a window there (`window`), and may start, stop or trust for one (remote launch).
  const fromDeviceDoor = new WeakMap<Request, InboxDoorCaller>();
  // The tailnet's requests this computer opened itself (a browser here on the tailnet address: inbox-tailscale.ts
  // `ownNode`). Still the tailnet for every guard but the ones that act on this computer's screen (`screenVia`).
  const fromOwnTailnetNode = new WeakSet<Request>();
  /** A press in a window here, on a paired device, or in a window of a linked computer: never an agent's call. */
  const personsWindow = (req: Request, body: Record<string, unknown>): boolean => {
    const door = fromDeviceDoor.get(req);
    return door ? door.platform !== MACHINE_PLATFORM || door.window : isWindowRequest(req, body, serverSession);
  };
  /** This computer's own window (Show in Rex's `here`): its loopback port, or its tailnet address opened here; never the door. */
  const thisComputersWindow = (req: Request, via: RequestVia): boolean => !fromDeviceDoor.has(req) && (via === "local" || fromOwnTailnetNode.has(req));
  /** For the routes that act on this computer's screen (Open in, Finder, Terminal, sign-in's browser): a window here on the tailnet address counts as here. */
  const screenVia = (req: Request, via: RequestVia): RequestVia => (fromOwnTailnetNode.has(req) ? "local" : via);
  /** The localhost window's look, set once on this computer's first page load of the tailnet address (inbox-look-carry.ts). */
  const lookCarry = createInboxLookCarry();
  // The person's Send of /create-routine: a one-time grant on its thread, so the routine it asks for is made on
  // (inbox-routine-grants.ts). Only the person's own call mints one, by the bar a permission prompt's answer has: a
  // window's (its Origin, this Host and serverSession), a paired phone's, or a linked machine's for a press in a window
  // there. An agent's bare call to the same Send routes writes as the person but never mints. Only a session the Send
  // went to takes it, read when the create comes: its owner by the store's rule, a session it tags, and a launched
  // thread's agent (its session is known only once it started).
  const routineGrants = createRoutineGrants(sendRecipients(store));
  const noteSend = (req: Request, body: Record<string, unknown>, message: InboxMessage) => {
    const door = fromDeviceDoor.get(req);
    if (door ? door.platform !== MACHINE_PLATFORM || door.window : isWindowRequest(req, body, serverSession)) {
      routineGrants.noteSend(message);
      // The anonymous usage totals: a Send the person made, by the same bar (inbox-usage.ts).
      usage.count("inbox.person.sends");
    }
  };
  // A PR's close, reopen or merge through the door: only a linked machine's, sent with its window's mark (mark `pulls`).
  // The mark stops a bare call there, not a program there that imitates the window (inbox-launch.md "Accepted, not defended").
  const pullWriteFromWindow = (req: Request): boolean => {
    const door = fromDeviceDoor.get(req);
    return !door || (door.platform === MACHINE_PLATFORM && door.window);
  };
  // Search (packages/server/inbox-search.ts): the index is built on the first search, not here.
  const search = createInboxSearchRoutes({ store, serverSession, index: options.searchIndex });
  // Skills (packages/server/inbox-skills.ts): cached with async non-blocking discovery and warmed quietly off the main path.
  const skillsCache = createInboxSkillsCache();
  skillsCache.scheduleWarm();
  // Mark read: the note to the asking agents goes once the Undo window has passed.
  const setAsideDelayMs = options.setAsideDelayMs ?? INBOX_SET_ASIDE_DELAY_MS;
  const setAsideTimers = new Set<ReturnType<typeof setTimeout>>();
  const tellSetAside = (threadId: string) => {
    try {
      store.tellSetAside(threadId, setAsideDelayMs);
    } catch (error) {
      process.stderr.write(`Inbox: the set-aside note for ${threadId} was not written: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  const scheduleSetAside = (threadId: string) => {
    const timer = setTimeout(() => {
      setAsideTimers.delete(timer);
      tellSetAside(threadId);
    }, setAsideDelayMs + 50);
    (timer as { unref?: () => void }).unref?.();
    setAsideTimers.add(timer);
  };
  // 👍 Looks good: once the same Undo window has passed with it standing, the ack is sent to the agent (a note, delivered like a reply).
  const settleAcks = () => {
    try {
      store.settleAcks(setAsideDelayMs);
      store.settleLooks(setAsideDelayMs);
    } catch (error) {
      process.stderr.write(`Inbox: an acknowledgment was not settled: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  const scheduleAckSettle = () => {
    const timer = setTimeout(() => {
      setAsideTimers.delete(timer);
      settleAcks();
    }, setAsideDelayMs + 50);
    (timer as { unref?: () => void }).unref?.();
    setAsideTimers.add(timer);
  };
  // A hand-off (approval "inbox-tag-handoff", A2): held for the same Undo window, then handed to the new owner and the former one.
  const settleHandoffs = () => {
    try {
      store.settleHandoffs(setAsideDelayMs);
    } catch (error) {
      process.stderr.write(`Inbox: a hand-off was not settled: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  const scheduleHandoffSettle = () => {
    const timer = setTimeout(() => {
      setAsideTimers.delete(timer);
      settleHandoffs();
    }, setAsideDelayMs + 50);
    (timer as { unref?: () => void }).unref?.();
    setAsideTimers.add(timer);
  };
  // Action items (approval "inbox-next-actions"): the person's Done or Can't do it goes to the agent once the same Undo window has passed.
  const settleActions = () => {
    try {
      store.settleActions(setAsideDelayMs);
    } catch (error) {
      process.stderr.write(`Inbox: an action item's Done was not sent: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  const scheduleActionSettle = () => {
    const timer = setTimeout(() => {
      setAsideTimers.delete(timer);
      settleActions();
    }, setAsideDelayMs + 50);
    (timer as { unref?: () => void }).unref?.();
    setAsideTimers.add(timer);
  };
  const token = createInboxToken();
  // Read once per start: the phone surface stays hidden until the iPhone app ships.
  const phonesOn = options.phones ?? resolveInboxPhones(loadConfig());
  // Read once per start, as the phones: a change applies at the next Restart.
  const framingConfig = loadConfig();
  const frameAncestors = resolveInboxFrameAncestors(options.frameAncestors !== undefined ? options.frameAncestors : framingConfig.inboxFrameAncestors, (line) => process.stderr.write(line), framingConfig.inboxFrameAncestorsRemote);
  const hostGuard = createRequestHostGuard({ localOnly: true });
  const previous = readInboxRegistry(dataDir);
  // The store is open, so the folder exists: its identity, and the earlier runs of this same folder (registry.ts).
  const home = inboxHome(dataDir);
  const follows = inboxSessionLineage(previous, home);
  let port = 0;
  let baseUrl = "";
  // Over your tailnet (packages/server/inbox-tailscale.ts), made once the port is known.
  let tailscale: InboxTailscale;
  // The links agents are handed: the address the person set, else the tailnet's while it serves, else baseUrl
  // (inbox-agent-links.ts). The window, the registry and the startup line keep baseUrl.
  const publicUrl = resolveInboxPublicUrl(loadConfig());
  const agentBaseUrl = () => inboxAgentBaseUrl({ configured: publicUrl, tailnet: tailscale?.url() ?? null, local: baseUrl });
  let portChanged = false;
  const statusListeners = new Set<(restartAgents: InboxRestartAgents) => void>();
  /**
   * A reply draft was saved or deleted (inbox-reply-drafts.ts), or a compose draft saved, deleted or sent
   * (inbox-compose.ts, no thread: null): the windows' streams say `event: drafts`.
   */
  const draftListeners = new Set<(data: string) => void>();
  // Build once per edit, independent of how many windows and peers are listening.
  const tellDraft = (threadId: string | null) => {
    if (!draftListeners.size) return;
    const listed = threadId && store.listRow(threadId);
    const row = listed ? { ...withActed(withSnooze(launch.rowDecorator()(listed))), reply_preview: replyDraftPreview(store.replyDraft(listed.thread_id)) } : undefined;
    const data = JSON.stringify(threadId === null ? { compose: true } : { thread_id: threadId, row });
    for (const listener of draftListeners) listener(data);
  };
  /** An Ask AI conversation changed (inbox-ask.ts): the owner's windows' streams say `event: ask`. */
  const askListeners = new Set<(threadId: string) => void>();
  /** The sidebar's pins changed (inbox-pins.ts): the windows' streams say `event: pins`. */
  const pinListeners = new Set<() => void>();
  /** Hidden PRs changed (inbox-pull-hidden.ts): the windows' streams say `event: pulls-hidden` and read the lists again. */
  const pullHiddenListeners = new Set<() => void>();
  /** The Priority ranking changed (inbox-priority.ts): the windows' streams say `event: priority`. */
  const priorityListeners = new Set<() => void>();
  /** Grid's looks changed (inbox-grid-seen.ts): the windows' streams say `event: grid-seen`. */
  const gridSeenListeners = new Set<() => void>();
  /** The pinned artifacts changed (inbox-artifact-pins.ts): the windows' streams say `event: artifact-pins`. */
  const artifactPinListeners = new Set<() => void>();
  /** The Board's columns or a card's column changed (inbox-board-columns.ts), or an agent picked a card up: the streams say `event: cards`. */
  const boardColumnListeners = new Set<() => void>();
  /** A thread's tags changed (inbox-thread-tags.ts): the windows' streams say `event: tags`. */
  const threadTagListeners = new Set<() => void>();
  /** `plannotator inbox --open <thread>`: the thread, and the window (inbox-windows.ts `lastUsed`) that shows it. */
  const showListeners = new Set<(threadId: string | null, windowId: string, page?: string) => void>();
  /** A snooze changed or ran out (inbox-snooze.ts): the streams of windows and linked machines say `event: snoozes`. */
  const snoozeListeners = new Set<() => void>();
  /**
   * A read of a thread's PRs changed what only the reader keeps (checks, the review verdict; inbox-thread-pulls.ts),
   * which writes no record: the windows' streams say `event: thread-pulls` and each reads those threads' PRs again.
   */
  const threadPullLiveListeners = new Set<(threadIds: readonly string[]) => void>();
  /** A ship changed (inbox-ship-watch.ts): the windows' streams say `event: ships` and each reads the ships again. */
  const shipListeners = new Set<() => void>();
  // Ship it on a thread (inbox-ship-it.ts): made once Ship's agent rules are (below); the list and the tools read it later.
  let shipIt!: InboxShipItControl;
  // A `:::run` card's state changed (a run started, ended or was stopped; a secret saved or removed: null, every card).
  const runStateListeners = new Set<(messageIds: readonly string[] | null) => void>();
  const runSteps = createRunSteps();
  /** Which of this Inbox's launches each linked machine's windows show (`launch/steps-watch`, inbox-machine-run-steps.ts). */
  const stepWatches = createStepWatches();
  const hostFacts = createHostFacts();
  const noteCodexFacts = (thread: string, said: HostFactsSaid) => hostFacts.note(thread, INBOX_CODEX_HOST, said);
  const readCodexContext = createCodexContextReader({ home: () => codexHome(agentEnvironment), note: noteCodexFacts });
  /** Whether a session works in other open threads too: its thread shows no working line (inbox-shared-session.ts). */
  const sharedSessions = createSharedSessions({ wrote: (session) => store.sessionThreadDates(session), asked: (session) => store.addressedThreadsOf(session), ownChat: (thread) => coordinators.chat(thread) !== null, now: () => live.clock() });
  const quietIn = (session: string, thread: string): boolean => sharedSessions.elsewhere([session, ...live.continuesOf(session)], thread);
  /** The same of the agent the thread has now: its run line shows no work there (`InboxRun.quiet`). */
  const quietNow = (thread: string): boolean => {
    const agent = threadAgents.now(thread);
    return !!agent && quietIn(live.continuedBy(agent.session) ?? agent.session, thread);
  };
  /** The Antigravity conversations a watched thread's agent record names: its host there outlives a restart, `live`'s does not. */
  const antigravityAgents = new Set<string>();
  const watchedIds = (): string[] => [...(machines?.ownStepsShown() ?? []), ...stepWatches.all()];
  const outsideWatched = () => new Set(watchedIds().filter((id) => id.startsWith("msg_")));
  const fileThreads = () => new Set(watchedIds().flatMap((id) => (id.startsWith("att_") ? (store.attachment(id)?.message.thread_id ?? []) : [])));
  /** A thread's agent now that this Inbox did not start, that lives here and whose steps reach it, and its host's feed. */
  const outsideAgentOf = (thread: string): { feed: OutsideFeed; session: string } | null => {
    const agent = threadAgents.now(thread);
    const feed = stepsFeedOf(agent?.host ?? null);
    if (!agent || !feed || threadAgents.machineOf(thread, agent.session)) return null;
    // One New message started has its steps from its own `agy acp`.
    if (agent.host === INBOX_ANTIGRAVITY_HOST) {
      if (launchedAntigravity().has(agent.session)) return null;
      antigravityAgents.add(agent.session);
      return { feed, session: agent.session };
    }
    const session = live.continuedBy(agent.session) ?? agent.session;
    // One the Inbox started has its steps from its launch.
    if (feed !== "claude") return launch.hasLaunchedSession(session) ? null : { feed, session };
    return launch.claudeLaunchOf(session) === null ? { feed, session } : null;
  };
  /** The steps of the sessions this Inbox did not start, while a window shows their thread (inbox-outside-steps.ts). */
  const outsideSteps: OutsideSteps = createOutsideSteps({
    steps: runSteps,
    feeds: createRunStepFeeds(runSteps),
    fileThreads,
    onEvents: outsideEdits((session, said) =>
      fileEdits.take(session, () => {
        const host = live.hostOf(session);
        return host ? { host, name: live.labelOf(session) ?? inboxHostName(host), cwd: live.workFolderOf(session) ?? undefined } : null;
      }, said),
    ),
    watched: outsideWatched,
    agentOf: (thread) => outsideAgentOf(thread)?.session ?? null,
    state: (session) => {
      const rollout = codexRollouts.state(session);
      if (rollout) return rollout;
      if (isAntigravityAgent(session)) return antigravitySteps.state(session);
      const state = live.runStateOf(session);
      if (!state) return null;
      // Not said busy yet: the turn its steps say began took what it was handed since it went idle.
      const took = state.tookId && state.tookAt !== null && state.idleSince !== null && state.tookAt >= state.idleSince ? state.tookId : undefined;
      return { busy: state.busy, busySince: state.busySince, idleSince: state.idleSince, blocked: state.blocked, turnItem: state.busy ? state.turnItem : took };
    },
    belongs: (session, thread, item) => {
      const of = item ? store.message(item)?.thread_id : undefined;
      if (of) return of === thread;
      return store.lastThreadOf(session) === thread || live.continuesOf(session).some((one) => store.lastThreadOf(one) === thread) || coordinators.list().some((c) => !c.ended_at && c.thread_id === thread);
    },
    quiet: quietIn,
    now: () => live.clock(),
    onWatch: () => codexRollouts.sync(),
    onTurnEnd: (_thread, session) => codexTurnWords.check(session),
  });
  /** A Codex session's turns and steps, from its own rollout file while a shown thread wants them (inbox-codex-rollout.ts). */
  const codexRollouts: CodexRollouts = createCodexRollouts({
    home: () => codexHome(agentEnvironment),
    wanted: () => {
      const wanted = outsideSteps.wantedSessions();
      if (wanted.size === 0) return wanted;
      const sessions = new Set<string>();
      for (const thread of [...outsideWatched(), ...fileThreads()]) {
        const agent = outsideAgentOf(thread);
        if (agent?.feed === "codex" && wanted.has(agent.session)) sessions.add(agent.session);
      }
      return sessions;
    },
    take: (session, events) => outsideSteps.take(session, events, "codex"),
    facts: noteCodexFacts,
  });
  /** A hand-started Codex session's last words of a turn an Inbox item began, shown or not (inbox-codex-rollout.ts). */
  const codexTurnWords = createCodexTurnWords({
    ...options.codexTurnWords,
    home: () => codexHome(agentEnvironment),
    post: (session, item, since, text) =>
      void postTurnWords({ store, onChange: () => {} }, { item, since, author: { host: INBOX_CODEX_HOST, session, name: inboxHostName(INBOX_CODEX_HOST) }, text }, (line) => process.stderr.write(`${line}\n`)),
  });
  const isAntigravityAgent = (session: string): boolean => antigravityAgents.has(session);
  /** What an Antigravity conversation's hooks say, while a window wants it (inbox-antigravity-steps.ts). */
  const antigravitySteps = createAntigravitySteps({
    dir: join(inboxDir(dataDir), ...INBOX_ANTIGRAVITY_STEPS_FOLDER),
    now: () => live.clock(),
    live: (conversation) => live.isSessionLive(conversation),
    running: (pid) => antigravityPidAlive(pid),
    moved: () => outsideSteps.sync(),
    take: (conversation, events) => outsideSteps.take(conversation, events),
    ended: (conversation) => alertHold.turnEnded(conversation),
  });
  // A question its agent was told it could settle alerts a moment later (inbox-alert-hold.ts).
  const alertHold = createInboxAlertHold(store, {
    onChange: () => wantAntigravitySteps(),
    tellFar: ({ session, machine, messageId }) => void machines?.holdWrite(machine, FAR_DELIVERED_ROUTE, { idempotency_key: `turn-ended:${messageId}`, message_id: messageId, session, turn_ended: true }, null, 0),
  });
  /** Before the outside lines look again: the Antigravity conversations whose hooks are wanted now, by a window or by a held alert. */
  const wantAntigravitySteps = (): void =>
    antigravitySteps.want([...[...outsideSteps.wantedSessions()].filter(isAntigravityAgent), ...alertHold.waitingOn(INBOX_ANTIGRAVITY_HOST).filter(isAntigravityConversationId)]);
  /** The files a window, here or on a linked machine, shows now (inbox-file-live.ts). */
  const fileLive = createFileLive({
    dir: store.dir,
    attachment: (id) => {
      const hit = store.attachment(id);
      return hit && !artifactMarkBook.removedFile(hit.message.thread_id, id) ? hit.attachment : null;
    },
    resting: (id) => {
      const thread = store.attachment(id)?.message.thread_id;
      const launched = thread ? store.message(thread)?.launch : null;
      const turn = launched ? runSteps.read(launched.id) : null;
      if (turn) return turn.ended_at !== undefined;
      const agent = thread ? threadAgents.now(thread) : null;
      return !!agent && live.runStateOf(live.continuedBy(agent.session) ?? agent.session)?.busy === false;
    },
  });
  const fileEdits = createFileEdits(fileLive);
  // A launched agent's turn ended, or it was stopped, whichever way its host says so.
  runSteps.subscribe((steps) => void (steps.ended_at !== undefined && fileEdits.over(steps.launch_id)));
  const outsideWatchChanged = (): void => {
    fileLive.want([...(machines?.ownStepsShown() ?? []), ...stepWatches.all()].filter((id) => id.startsWith("att_")));
    wantAntigravitySteps();
    outsideSteps.watchChanged();
  };
  /** How the list's rows look was saved (config.json `inboxRows`): the windows' streams say `event: rows`. */
  const rowsListeners = new Set<(rows: readonly InboxRowsOption[], rev: number, last: { prev: readonly InboxRowsOption[] | null; by: InboxRowsBy | null }) => void>();
  /** The sound's settings were saved (config.json `inboxSound`): the windows' streams say `event: sound`, so a window in the background rings by the new choice at once. */
  const soundListeners = new Set<(sound: unknown, rev: number) => void>();
  /**
   * The sound's save count, for ordering only (a window never takes an older save's frame over a newer one): it starts at
   * this start's clock and only grows, so it stays ahead of an earlier start's. In memory.
   */
  let soundRev = Date.now();
  /** The sidebar's layout was saved (config.json `inboxSidebar`): the windows' streams say `event: sidebar`. */
  const sidebarListeners = new Set<(sidebar: InboxSidebarLayout, rev: number) => void>();
  /** An agent icon's face was saved (inbox/agent-faces.json): the windows' streams say `event: agent-faces`. */
  const agentFaceListeners = new Set<(wire: InboxAgentFacesWire) => void>();
  // The pictures uploaded for agents' icons ("Your own…", inbox-agent-icons.ts): every faces wire carries them.
  const agentIconFiles = createAgentIcons({ dir: join(inboxDir(dataDir), INBOX_AGENT_ICONS_DIR) });
  // When each agent session was first seen and its first thread (inbox/agents-first-seen.json): the Agents list's order and last-resort name.
  const agentFirstSeen = createInboxFirstSeen(inboxDir(dataDir));
  const agentFacesFile = createInboxAgentFacesFile(inboxDir(dataDir), (wire) => {
    const withIcons = { ...wire, icons: agentIconFiles.list() };
    for (const listener of agentFaceListeners) listener(withIcons);
  });
  const sessionLabelStore = createInboxSessionLabels(inboxDir(dataDir));
  /** The reaction tray's saved emoji changed (config.json `inboxReactions`): the windows' streams say `event: reactions`. */
  const reactionsListeners = new Set<(reactions: readonly InboxReaction[], rev: number) => void>();
  /** A capability switch was saved (Settings → Capabilities): the windows' streams say `event: capabilities`. `changed`: which one, for a switch whose frame names it only then. */
  const capabilityListeners = new Set<(changed?: "code_review" | "decision_mode" | "float_drafts" | "mark_read_warning" | "straight_in" | "split_view" | "thread_ticks" | "scheduled_threads" | "experimental") => void>();
  /** "Over your tailnet" published by itself once Tailscale came back: the windows' streams say `event: tailscale` with the new state. */
  const tailscaleListeners = new Set<() => void>();
  // The Inbox windows open now and whether any can show a notification (inbox-windows.ts).
  const windows = createInboxWindows({ graceMs: options.windowGraceMs });
  // A linked machine's launch is watched for as long as the window showing it is open.
  windows.subscribe(() => machines?.windowsChanged());
  /** Event streams open now (health's `event_streams`): Inbox tabs of one origin share one. */
  let openEventStreams = 0;
  const binaryPath = options.binaryPath !== undefined ? options.binaryPath : version !== "dev" ? process.execPath : null;
  // The sidebar's Update button (packages/server/inbox-updates.ts): the release
  // check, the binary on disk, Update now, Remind me tomorrow.
  // The launch switch (packages/shared/launch-switch.ts): its reader runs in the background from the start, at most
  // every 3 hours while no launch is on (launchRefreshMs); the window's claim answers from the kept copy only.
  const launchSwitch = createLaunchSwitch({ dataDir: () => dataDir, endpoint: () => launchSwitchEndpointNow(), shown: configLaunchShownStore });
  launchSwitch.start();
  // Its place in the line of one-time dialogs: first, until a claim is answered (inbox-launch-queue.ts), after only the
  // welcome to the code review Inbox while that is due and can still show (`reviewOnly.welcomeAhead`).
  const launchQueue = createInboxLaunchQueue(launchSwitch, () => dataDir, () => reviewOnly.welcomeAhead());
  let lastDailyPingCheck = 0;
  // The anonymous usage totals (inbox-usage.ts). Its hourly part is a no-op until the Inbox has finished starting.
  let usageTick: () => void = () => {};
  let usagePrepare: ReturnType<typeof setTimeout> | undefined;
  const usage = createInboxUsage({
    dataDir,
    version,
    serverSession,
    loadConfig: () => loadConfig({ quiet: true }),
    saveConfig: (change) => saveConfig(change),
    facts: {
      store,
      config: () => loadConfig({ quiet: true }),
      links: () => (machines ? machines.machinesView().filter((machine) => !machine.self && machine.state !== "revoked") : []),
      devices: () => phones?.devices.list() ?? [],
    },
  });
  /** The installed version the saved index was last asked for. */
  let indexedFor: string | null = null;
  const updates = createInboxUpdates({
    dataDir,
    version,
    binaryPath,
    healthTickMs: options.healthTickMs ?? DEFAULT_HEALTH_TICK_MS,
    // The daily ping (packages/shared/daily-ping.ts): checked when the Inbox
    // starts, then at most once an hour on the update timer; in the background.
    onTick: () => {
      const at = Date.now();
      if (at - lastDailyPingCheck < DAILY_PING_CHECK_MS) return;
      lastDailyPingCheck = at;
      scheduleDailyPing({ version, dataDir, tool: "inbox" });
      usageTick();
    },
    // Update now's installer also gets the last login shell's PATH (claude, nvm's node), once launch has read it.
    installerPath: () => (launchReady ? launch.loginPath() : []),
    ...options.updates,
    onChange: () => {
      const ready = updates.current();
      if (ready?.state === "ready" && ready.version !== indexedFor) {
        indexedFor = ready.version;
        indexSaves.installed();
      }
      if (statusListeners.size === 0) return;
      const restartAgents = live.restartAgents();
      for (const listener of statusListeners) listener(restartAgents);
    },
    onRestartWanted: () => requestRestart(),
  });
  // The newest release whose What's new the person opened (inbox-whats-new-seen.ts): kept here, read once at start.
  let whatsNewSeenNow = readWhatsNewSeen(dataDir);

  // Each project's git `origin` (#1840), for the window's `#123` links:
  // resolved for every known project once the server listens (below) and
  // when a project is first seen, never while a request waits (inbox-repos.ts).
  let cardReposVersion = 0;
  const repos = createInboxRepoCache({ ...(options.readProjectRepo ? { read: options.readProjectRepo } : {}), onChange: (root) => void (store.repoChanged(root) && cardReposVersion++) });
  store.setProjectRepo((root) => (repos.known(root) ? repos.peek(root) : undefined));
  const gitlabHosts = options.gitlabHosts ?? createGitlabHosts(options.refRunner ? { run: options.refRunner } : {});
  const learnGitlabRemote = (repo: { host: string | null } | null): Promise<void> => (unnamedForgeHost(repo?.host) ? gitlabHosts.refresh().catch(() => undefined) : Promise.resolve());
  const gitlabRemote = (host: string | null): boolean => {
    const name = normalizeForgeHost(host);
    return !!name && classifyForgeHost(name) === "gitlab";
  };
  /** Where a short `group/project!45` points: the project's remote host, or the person's GitLab when it has none (inbox-project-host.ts). */
  const forgejoHosts = options.forgejoHosts ?? createInboxForgejoHosts({ probe: !options.refRunner && !process.env.PLANNOTATOR_TEST_SANDBOX && process.env.NODE_ENV !== "test" });
  // Token hosts are known from the start, so the mentioned-PRs hint reads their links before any lookup.
  forgejoHosts.tokenHosts();
  const projectRepoHost = createProjectRepoHost({ store, repos, gitlabHosts, forgejoHosts });
  /** A project's own origin, host and path, as cached (no git): its github.com rows that are never read or posted to (#4700). */
  const projectRemote = (projectId: string) => {
    const project = store.project(projectId);
    const repo = project ? repos.get(project.root) : null;
    return repo?.host ? { host: repo.host, path: repo.display } : null;
  };
  // Until the startup read of every project's origin has begun, an empty cache says nothing yet about Tidy's suggestions.
  let repoReadsBegun = false;

  // Hover cards for issue, PR and MR links (ref-cards.ts): nothing runs until a card is asked for (or the attach line looks a number up after a send, `pullLookups` below).
  // github.com, gitlab.com and the hosts this computer's own gh / glab is signed in to; nothing else.
  // Bitbucket Cloud PRs through the review app's credentials; a test that runs its own CLIs passes its own reader.
  // Linear issue links answer from Linear (inbox-linear-cards.ts); a test's own runner gets no real Linear.
  const linearKey = createLinearKey({ dataDir, serverSession, json, readBody: (req) => readBody(req), changed: () => linearCards?.forget() });
  // This computer's sign-in to a Plannotator account (Settings → Accounts → Plannotator; `plannotator login`). Signed
  // out, nothing reads the vault and nothing leaves this computer.
  const plannotatorAccount = options.plannotatorAccount ?? createPlannotatorAccount({ dataDir });
  const accountRoutes = createInboxAccountRoutes({
    account: plannotatorAccount,
    serverSession,
    json,
    readBody: (req) => readBody(req),
    openBrowser: (url) => openBrowser(url),
    browserHere: () => resolveBrowserIntent(process.env).kind !== "none" && !isRemoteSessionEnv(process.env),
    computerName: thisComputerName,
    relay: () => relay,
  });
  plannotatorAccount.onChange(() => relay?.accountChanged());
  const linearCards = options.refRunner ? null : createLinearCards({ apiKey: () => linearKey.apiKey() });
  const refCards = withLinearCards(
    // Forgejo / Gitea PRs only on a host with a token (inbox-forgejo-hosts.ts); a test's own runner gets no real one.
    createRefCards({
      ...(options.refRunner ? { run: options.refRunner, bitbucket: options.bitbucketRefReader } : { bitbucket: options.bitbucketRefReader ?? bitbucketRefReader }),
      ...(options.refRunner ? {} : { forgejo: createForgejoRefReader(forgejoHosts.tokenHosts) }),
    }),
    linearCards,
  );
  // The Board's links, one resolver per source (inbox-card-refs.ts): GitHub and GitLab through the hover cards' lookup.
  const cardRefResolvers = [forgeCardRefResolver(refCards)];
  const cardFavicons = createCardFavicons(options.cardFavicons ?? {});
  const linkPreviews = createLinkPreviews(options.linkPreviews ?? {});
  // The Board's lane marks (inbox-card-marks.ts): GitHub batched per repository, GitLab through the hover cards.
  const cardMarks = createCardMarks({ refCards, ...(options.refRunner ? { run: options.refRunner } : {}) });
  // A thread's PRs (approval "inbox-pr-binding", inbox-thread-pulls.ts): their state, read only on view, GitHub batched
  // per repository and GitLab through the hover cards. A sandboxed test Inbox may name a file of stand-in states
  // (PLANNOTATOR_TEST_FORGE_STATES), so pictures and tests never run gh or glab.
  const threadPullStates = createThreadPullStates({
    store,
    refCards,
    ...(options.refRunner ? { run: options.refRunner } : {}),
    fixture: options.threadPullFixture ?? threadPullFixtureFromEnv(),
    // A project's own origin host: a host a sign-in command may name (problem-words.ts commandHostTrusted).
    projectHostOf: (projectId) => {
      const project = store.project(projectId);
      return project ? (repos.get(project.root)?.host ?? null) : null;
    },
    projectRemoteOf: projectRemote,
    onLiveChange: (threadIds) => {
      for (const listener of threadPullLiveListeners) listener(threadIds);
    },
    // Why a PR is not read, once per change, in the Inbox's own log (inbox.log).
    log: (line) => process.stderr.write(`${line}\n`),
  });
  // Pull requests (inbox-pulls.ts): read only while the page is open and Code review is on; the route refuses first otherwise.
  // The project roots whose origin the Pull requests list has waited for once.
  const pullRepoRead = new Set<string>();
  const pullRepoReading = new Map<string, Promise<InboxProjectRepo | null>>();
  // A PR that left the list stays readable for an open page, unless the person hid it (inbox-pull-departed.ts).
  // A list read that fails writes one line to the Inbox's own log (inbox.log), never a PR's title.
  // `keepOn`: asked when a read ends, long after setup (`codeReviewOn` is defined further down).
  const pulls = createInboxPulls({ ...(options.refRunner ? { run: options.refRunner } : {}), hidden: (key) => pullHidden.has(key), repoHidden: (repo) => pullHidden.hasRepo(repo), dir: inboxDir(dataDir), log: (line) => process.stderr.write(`${line}\n`), keepOn: () => codeReviewOn(), kept: () => chosenPullKeys(pullDocket.all(), pullOwnersNow(), pullOwners.landings(), (threadId) => store.message(threadId) !== null) });
  // Code review turned off: the pull request lists kept past a restart leave the disk (also when it is off at start).
  capabilityListeners.add((changed) => {
    if (changed === "code_review" && !codeReviewOn()) pulls.forgetSaved();
  });
  // The attach line's lookups (inbox-pull-lookups.ts): a number an agent named, after its send, through the hover
  // cards' read; only while Code review is on and this computer's gh is signed in to the host.
  const pullLookups = createInboxPullLookups({
    usable: async (ref) => codeReviewOn() && (await pulls.signedInTo("gh", ref.host)),
    read: refCardsKindReader(refCards),
  });
  /**
   * PRs this Inbox closed (the board's Close), by key: when, and the PR as it was. A reopen is taken only for these
   * (`reopenAllowed`), and finds the PR here once a fresh list no longer holds it (an open-only search drops it).
   */
  const closedByInbox = new Map<string, { at: number; pull: InboxPull }>();
  // The PR authors' pictures (inbox-pull-avatars.ts): only for logins the last list showed, served from this origin.
  const pullAvatars = createPullAvatars({ ...options.pullAvatars, dir: options.pullAvatars?.dir ?? join(inboxDir(dataDir), "pull-avatars") });
  // The projects' letter-mark pictures (inbox-project-pictures.ts; Settings → Rows, all off by default).
  const projectPictures = createProjectPictures({ ...options.projectPictures, dir: options.projectPictures?.dir ?? join(inboxDir(dataDir), "project-pictures") });
  /** Reviews posted to a forge while this Inbox runs (PR key, head, action, body): an identical one is refused. */
  const postedReviews = new Set<string>();
  // Which agent thread owns a PR, as the person chose it (Hand to an agent, Launch an agent): inbox/pull-links.json.
  const pullOwners = createInboxPullLinks(dataDir);
  const pullLooked = createInboxPullLooked(dataDir);
  // Grid's looks at this Inbox's threads (inbox-grid-seen.ts): inbox/grid-seen.json, written only when a window with Grid on sends one.
  const gridSeen = createInboxGridSeen(dataDir, (thread) => store.message(thread) !== null);
  // Grid's Nudge on a row (inbox-grid-nudge.ts): kept for the server's life, each thread read again only when it changed.
  const gridNudgeOf = gridNudgeReader(store);
  // The threads the person hid from Grid (inbox-grid-hidden.ts): inbox/grid-hidden.json, written only when a window with Grid on hides one.
  const gridHidden = createInboxGridHidden(dataDir, (thread) => store.message(thread) !== null);
  // `coordinator`'s record (inbox-coordinators.ts): read lazily, written only when one is made.
  const coordinators = createInboxCoordinators(dataDir);
  // This computer's threads that joined a coordinator on a linked computer (inbox-coordinator-handed.ts).
  const coordinatorHanded = createCoordinatorHanded(inboxDir(dataDir));
  const heldByLinked = (threadId: string, machine: string, coordinator: string) => startedByLinked(store.message(threadId), machine, coordinator) || coordinatorHanded.has(threadId, machine, coordinator);
  const coordinatorItems = createCoordinatorItems(dataDir, (line) => process.stderr.write(`${line}\n`));
  const describeHeld = (threadId: string) => {
    const thread = store.windowThread(threadId) ?? linkedThreads.get(threadId)?.thread;
    const owner = threadAgents.now(threadId);
    return { name: thread?.thread_name || thread?.subject || threadId, project: thread?.project?.name ?? null, agent: owner ? threadAgents.nameOf(threadId, owner) : null };
  };
  // What its agents write to a coordinator outside their threads goes to its inbox (inbox-coordinator-outside.ts).
  const coordinatorOutside = createCoordinatorOutside({
    on: () => coordinatorOn(),
    coordinators,
    items: coordinatorItems,
    chatSession: (threadId) => store.threadOwner(threadId)?.session ?? null,
    agentSession: (threadId) => threadAgents.now(threadId)?.session ?? null,
    describe: (threadId) => describeHeld(threadId),
    claudeDirs: () => claudeDirsHere(),
    changed: () => coordinatorWatch?.changed(),
    log: (line) => process.stderr.write(`${line}\n`),
    now: () => Date.now(),
  });
  // Before every wake's own listener, so none hands out words the inbox took. Their delivery is written after the line
  // that brought them has gone round: a stop in between hands them out once more, and loses nothing.
  const ghostKept = new Set<string>();
  store.setGhostKept((messageId, session) => ghostKept.has(`${messageId}\n${session}`));
  const unsubscribeCoordinatorGhost = store.subscribe((line) => {
    if (line.kind !== "message" || line.at !== line.record.created_at || !store.isGhostSay(line.record)) return;
    const { record } = line;
    const parent = store.ghostParentOf(record.thread_id);
    if (!parent || !isAgentAuthor(record.author)) return;
    for (const tag of record.tags ?? []) {
      const key = `${record.id}\n${tag.session}`;
      if (tag.delivery || ghostKept.has(key) || !store.ghostWaitsFor(record).includes(tag.session)) continue;
      if (!coordinatorOutside.ghostWords({ id: record.id, body: record.body, author: record.author.session ?? null }, parent, tag.session)) continue;
      ghostKept.add(key);
      queueMicrotask(() => {
        try {
          store.recordDelivery(record.id, { host: tag.host ?? "agent", session: tag.session });
        } catch (error) {
          process.stderr.write(`[coordinator] ${record.id} is in the coordinator's inbox; its delivery was not written: ${error instanceof Error ? error.message : String(error)}\n`);
        }
      });
    }
  });
  /** The windows' streams, told when which held threads' agents are stopped moved (`heldStoppedSoon`). */
  const heldStoppedListeners = new Set<() => void>();
  let heldStoppedSoon: () => void = () => {};
  /** The coordinators' watch (inbox-coordinator-watch.ts), made below: told when a run line moved; the recap a coordinator's chat adds. */
  let coordinatorWatch: CoordinatorWatch | null = null;
  /** It is in a turn, or at a prompt in one: a note now would go into it. */
  let coordinatorPass: {
    thread: Map<string, ReturnType<typeof store.windowThread>>;
    steps: Map<string, ReturnType<typeof store.threadSteps>[number] | null>;
    run: Map<string, ReturnType<typeof launch.threadRun>>;
    rootRun: Map<string, ReturnType<typeof launch.rootRun>>;
  } | null = null;
  const readCoordinatorThread = (threadId: string): ReturnType<typeof store.windowThread> => {
    if (!coordinatorPass) return store.windowThread(threadId);
    if (!coordinatorPass.thread.has(threadId)) coordinatorPass.thread.set(threadId, store.windowThread(threadId));
    return coordinatorPass.thread.get(threadId)!;
  };
  const readCoordinatorSteps = (threadId: string): ReturnType<typeof store.threadSteps>[number] | null => {
    if (!coordinatorPass) return store.threadSteps(threadId)[0] ?? null;
    if (!coordinatorPass.steps.has(threadId)) coordinatorPass.steps.set(threadId, store.threadSteps(threadId)[0] ?? null);
    return coordinatorPass.steps.get(threadId)!;
  };
  const readCoordinatorRun = (threadId: string): ReturnType<typeof launch.threadRun> => {
    if (!coordinatorPass) return launch.threadRun(threadId);
    if (!coordinatorPass.run.has(threadId)) coordinatorPass.run.set(threadId, launch.threadRun(threadId));
    return coordinatorPass.run.get(threadId)!;
  };
  const readCoordinatorRootRun = (threadId: string): ReturnType<typeof launch.rootRun> => {
    if (!coordinatorPass) return launch.rootRun(threadId);
    if (!coordinatorPass.rootRun.has(threadId)) coordinatorPass.rootRun.set(threadId, launch.rootRun(threadId));
    return coordinatorPass.rootRun.get(threadId)!;
  };
  const inCoordinatorPass = <T>(fn: () => T): T => {
    if (coordinatorPass) return fn();
    return launch.onePass(() => {
      coordinatorPass = { thread: new Map(), steps: new Map(), run: new Map(), rootRun: new Map() };
      try {
        return fn();
      } finally {
        coordinatorPass = null;
      }
    });
  };
  const coordinatorChatWorking = (c: { thread_id: string }, list: ReturnType<typeof coordinatorReads.list>): boolean => {
    const owner = coordinatorChatOwner(store, c);
    const agent = owner ? list.agents.find((a) => a.session === owner.session || a.continues?.includes(owner.session)) : null;
    const run = readCoordinatorRun(c.thread_id)?.run?.state;
    return agent?.state === "working" || run === "starting" || run === "working" || run === "waiting_answer" || run === "waiting_terminal";
  };
  // What each agent here runs in (inbox-runs-in.ts), bound once the launch engine and the wakes exist.
  let runsInNow: () => InboxRunsInReader = () => () => null;
  /** The made note held while a new coordinator's agent starts (inbox-coordinator-made.ts), made below. */
  let coordinatorMadeNotes: CoordinatorMadeNotes | null = null;
  /** The person giving a coordinator's chat to another agent (inbox-coordinator-switch.ts). */
  let coordinatorSwitch: CoordinatorSwitch | null = null;
  /** What a linked computer's coordinator asks of this one (inbox-coordinator-linked.ts). */
  let coordinatorDoor: ReturnType<typeof createLinkedCoordinatorDoor> | null = null;
  /** Super Threads engine (inbox-super.ts), made below beside Routines. */
  let superThreads: InboxSuperThreads | null = null;
  // PRs the person hid from Reviews, the PR board and the Inbox list (inbox-pull-hidden.ts): nothing is done on the forge.
  const pullHidden = createInboxPullHidden(dataDir);
  // The person's Reviewed marks (inbox-pull-reviewed.ts): kept on this machine, as Hide is; nothing goes to the forge.
  const pullReviewed = createInboxPullReviewed(dataDir);
  // The person's docket (inbox-pull-docket.ts): kept on this machine, as Hide is; nothing goes to the forge.
  const pullDocket = createInboxPullDocket(dataDir);
  const pullHiddenChanged = () => {
    for (const listener of pullHiddenListeners) listener();
  };
  // The thread each open PR's review or hand-off links it to, as the lists last read it (`linkInboxPulls`): with the
  // threads' own PR lists, how the Inbox list knows a thread whose PRs are all hidden. In memory; a hidden PR keeps
  // its thread in its record. `pullThreadsRead`: a pulls or reviews read filled it since this Inbox started.
  const pullThreads = new Map<string, { thread_id: string; title: string; url: string }>();
  let pullThreadsRead = false;
  const notePullThreads = (listed: readonly InboxPull[], links: Readonly<Record<string, { thread_id: string }>>) => {
    let touched = !pullThreadsRead && pullHidden.list().length > 0;
    pullThreadsRead = true;
    for (const pull of listed) {
      const thread = inboxPullIsOpen(pull) ? links[pull.key]?.thread_id : undefined;
      const was = pullThreads.get(pull.key)?.thread_id;
      if (thread) pullThreads.set(pull.key, { thread_id: thread, title: pull.title, url: pull.url });
      else pullThreads.delete(pull.key);
      if (was !== thread && pullHidden.atOf(pull.key) !== null) touched = true;
    }
    if (touched) pullHiddenChanged();
  };
  /** The thread a PR belongs to now (its review's or hand-off's, else a thread whose own PR list has it): built once per call. */
  const pullThreadLookup = (): ((key: string) => string | null) => {
    const owners = pullOwners.all();
    const coupled = new Map<string, string>();
    for (const record of store.allThreadPulls()) if (!coupled.has(record.pull)) coupled.set(record.pull, record.thread_id);
    return (key) => pullThreads.get(key)?.thread_id ?? owners.get(key)?.thread_id ?? coupled.get(key) ?? null;
  };
  /** The hidden PRs, each with its thread (as hidden, else as now). */
  const hiddenList = () => {
    const list = pullHidden.list();
    const threadOf = list.some((hidden) => !hidden.thread_id) ? pullThreadLookup() : null;
    return list.map((hidden) => {
      const thread = hidden.thread_id ?? threadOf?.(hidden.key);
      return thread && !hidden.thread_id ? { ...hidden, thread_id: thread } : hidden;
    });
  };
  /**
   * Each thread's PRs still in play, for the Inbox list's Hide: its own PR list's (not merged or closed), its review's
   * and hand-off's open PRs, and the hidden PRs that belong to it. A thread PR seen merged or closed forgets its hide and leaves the docket.
   * Until a pulls or reviews read has filled the links since start, its own PR list alone: a thread is never left out
   * on what is not known yet.
   */
  const threadPullsInPlay = (records: readonly InboxThreadPull[]) => {
    const seen = records.map((record) => ({ key: record.pull, state: record.state === "unknown" ? ("open" as const) : record.state }));
    if (pullHidden.settle(seen)) pullHiddenChanged();
    // The docket forgets a thread PR seen merged or closed after it went in (a record can be older than a reopen).
    pullDocket.settle(records.map((record, i) => ({ ...seen[i]!, seen_at: record.read_at })));
    const out = new Map<string, Map<string, PullToHide>>();
    const add = (threadId: string, pull: PullToHide) => {
      let pulls = out.get(threadId);
      if (!pulls) out.set(threadId, (pulls = new Map()));
      if (!pulls.has(pull.key)) pulls.set(pull.key, pull);
    };
    for (const record of records) {
      if (record.state !== "merged" && record.state !== "closed") add(record.thread_id, { key: record.pull, title: record.title ?? record.url, url: record.url, thread_id: record.thread_id });
    }
    if (!pullThreadsRead) return out;
    for (const [key, link] of pullThreads) add(link.thread_id, { key, ...link });
    for (const owner of pullOwners.all()) {
      const pull = pulls.find(owner[0]);
      if (pull && inboxPullIsOpen(pull)) add(owner[1].thread_id, { key: pull.key, title: pull.title, url: pull.url, thread_id: owner[1].thread_id });
    }
    for (const hidden of pullHidden.list()) if (hidden.thread_id) add(hidden.thread_id, hidden);
    return out;
  };
  /**
   * The Inbox list's Hide now (inbox-pull-hidden.ts), or null while Code review is off (nothing left out, no Hide
   * offered): each thread's PRs to hide, and whether a thread stays out (`threadStaysHidden`: never pinned or snoozed,
   * and only until something newer than its newest hide happens in it). `rows` are as the list draws them (a snooze
   * already applied). A thread that came back is kept back (`markBack`, on `keep`).
   */
  const listHiding = (records: readonly InboxThreadPull[], now: Date) => {
    if (!codeReviewOn()) return null;
    const inPlay = threadPullsInPlay(records);
    const { gone, hideable } = threadPullsHidden(inPlay, (key) => pullHidden.atOf(key));
    const pinned = new Set(store.pins().map((pin) => pin.thread_id));
    const attention = gone.size > 0 ? launch.attentionSince() : () => null;
    const back: { thread_id: string; at: string }[] = [];
    /** Its newest hide: its PRs' newest, or its own re-hide when later. */
    const hiddenAtOf = (threadId: string) => {
      const at = gone.get(threadId);
      if (at === undefined) return undefined;
      const again = pullHidden.rehidOf(threadId);
      return again && again > at ? again : at;
    };
    /**
     * The row menu's and the picks' Hide: the PRs not hidden yet; for a thread whose PRs are all hidden and that is
     * listed (it came back, or began after they were hidden), its hidden ones, so it can be hidden again.
     */
    const offer = (row: InboxListRow): string[] | undefined => {
      const left = hideable.get(row.thread_id);
      if (left) return left.map((pull) => pull.key);
      if (!gone.has(row.thread_id) || pinned.has(row.thread_id) || inboxRowSnoozed(row, now)) return undefined;
      return [...(inPlay.get(row.thread_id)?.keys() ?? [])];
    };
    const out = (row: InboxListRow): boolean => {
      const hiddenAt = hiddenAtOf(row.thread_id);
      if (hiddenAt === undefined) return false;
      const activity = [row.last_at, row.snooze_back, attention(row.thread_id), pullHidden.backOf(row.thread_id)];
      const stays = threadStaysHidden(hiddenAt, { pinned: pinned.has(row.thread_id), snoozed: inboxRowSnoozed(row, now), activity });
      if (!stays && !pinned.has(row.thread_id) && !inboxRowSnoozed(row, now)) {
        const newest = activity.reduce<string>((max, at) => (at && at > max ? at : max), "");
        if (newest > hiddenAt) back.push({ thread_id: row.thread_id, at: newest });
      }
      return stays;
    };
    return { out, offer, inPlay, keep: () => back.length > 0 && pullHidden.markBack(back) };
  };
  /** The threads (not archived) the Inbox list leaves out for their hidden PRs now, by id: a Hide's toast counts the change. */
  const threadsHiddenNow = (): Set<string> => {
    const hiding = listHiding(store.allThreadPulls(), new Date());
    if (!hiding) return new Set();
    const byThread = snoozesById();
    const now = new Date();
    return new Set(
      store
        .listRows({ inbox: "all" })
        .map((row) => withSnooze(row, byThread, now))
        .filter((row) => !inboxRowArchived(row) && hiding.out(row))
        .map((row) => row.thread_id),
    );
  };
  // PR risk ranking (inbox-pull-risk.ts): judged in the background from the list reads below, while Code review is on and rules exist.
  let pullRiskAuto: PullRiskAuto | null = null;
  const pullRisk = createPullRisk({ dataDir, pulls, roots: (key) => pullRoots(key), isOn: () => codeReviewOn(), branchesOn: () => branchReviewsOn(), onJudged: (pull, level, earlier) => pullRiskAuto?.judged(pull, level, earlier), autoRuns: () => pullRiskAuto?.runs() ?? {}, repoHidden: (repo) => pullHidden.hasRepo(repo), ...options.pullRisk });
  // Branch reviews (inbox-branch-service.ts): agents report a branch ready for review; nothing in it runs by itself.
  const branchService = createInboxBranchService({
    store,
    dataDir,
    runtime: gitRuntime,
    on: () => branchReviewsOn(),
    risk: pullRisk,
    originOf: (root) => {
      const repo = repos.peek(root);
      return repo?.host ? `${repo.host}/${repo.display}`.toLowerCase() : null;
    },
    // A report thread whose PR merged: new work reported on that branch starts a new thread.
    landed: (threadId) => pullOwners.landings().some((landing) => landing.thread_id === threadId && landing.state === "merged"),
  });
  // Reviews (inbox-reviews.ts): every thread with a review card, derived from the store's messages on read.
  const reviewIndex = createInboxReviewIndex(store);
  // Reviews' "On this computer" (inbox-local-work.ts): the projects newest activity first, and a branch with an open PR
  // (or, with Branch reviews on, an agent's report) left to its own row.
  const localProjects = () => {
    const seen = new Map<string, InboxProject>();
    for (const row of store.listRows({ inbox: "all" })) {
      const project = row.project?.id ? store.project(store.canonicalProjectId(row.project.id)) : null;
      if (project && !seen.has(project.id)) seen.set(project.id, project);
    }
    for (const project of store.listProjects().reverse()) if (!seen.has(project.id)) seen.set(project.id, project);
    return [...seen.values()];
  };
  const localRepoOf = (root: string) => {
    const repo = repos.peek(root);
    return repo?.host ? inboxPullRepoKey(repo.host, repo.display) : null;
  };
  // A project on a hidden repository lists nothing here, and a folder whose repository the last read left out (hidden
  // then) no branch until a read lists its PRs (inbox-pull-hidden-reads.ts): by the folder's own origin, not its
  // combined project's.
  const localFolderRepo = (projectId: string) => {
    const root = store.project(projectId)?.root;
    return root ? localRepoOf(root) : null;
  };
  const localSkip = (projectId: string, branch: string, head: string) =>
    (!!lastReviewsRead && (localRepoUnread(lastReviewsRead, localFolderRepo(projectId)) || localBranchInPull(lastReviewsRead.listed.pulls, lastReviewsRead.projectsByRepo, store.canonicalProjectId(projectId), branch, head))) ||
    (branchReviewsOn() && branchService.reported(projectId, branch));
  const localWork = createInboxLocalWork({ runtime: gitRuntime, projects: () => localProjectsShown(localProjects(), localRepoOf, (repo) => pullHidden.hasRepo(repo)), skip: localSkip });
  // The person's comments on that work in the review page, kept with no thread (inbox-local-review.ts).
  const localReviews = createInboxLocalReviews(dataDir);
  // Its + (inbox-local-refs.ts): any branch or worktree folder of a project, or a folder New message's folder opener
  // accepts by its own rules (`launch.pickedFolder`); what the person opened is read again with the list (`keep`).
  const localRefs = createInboxLocalRefs({
    runtime: gitRuntime,
    projects: localProjects,
    project: (id) => store.project(id),
    skip: localSkip,
    pickedFolder: (folder) => launch.pickedFolder(folder),
    anotherFolder: () => launch.enabled(),
    get home() {
      return launch.home;
    },
  });
  let lastReviewsRead: (Awaited<ReturnType<typeof pullProjects>> & { listed: Awaited<ReturnType<typeof pulls.list>> }) | null = null;
  // A review thread's PR that left the list: one read of its state, so a closed PR, or one merged long ago, is recorded.
  // A PR's owner as the lists use it. A thread archived before any review came is no one's to curate: its PR is
  // listed again and a new review can start. Unarchived, it owns the PR again, unless the PR was handed on since.
  /**
   * Which threads may own a PR now: not one whose first message the person took back (it is a draft again, and no
   * thread: a root is taken back only while it is the thread's only message), and not archived unless it holds a
   * review (archiving frees the PR).
   */
  const pullOwnable = () => {
    const reviewed = new Set(reviewIndex.threads().map((thread) => thread.thread_id));
    return (threadId: string) => {
      if (store.message(threadId)?.taken_back_at) return false;
      if (reviewed.has(threadId)) return true;
      const row = store.listRow(threadId);
      return !row || !inboxRowArchived(row);
    };
  };
  const pullOwnersNow = () => {
    const ownable = pullOwnable();
    return new Map([...pullOwners.all()].filter(([, owner]) => ownable(owner.thread_id)));
  };
  const pullStates = createInboxPullStates({ run: options.refRunner, onLand: (record, forget) => pullOwners.land(record, forget) });
  const pullLinkStore: InboxPullLinkStore = {
    threadsOf: (id) => store.threadsOf(id, "all"),
    threadMessageIds: (id) => store.threadMessageIds(id),
    message: (id) => store.message(id),
    messageSeq: (id) => store.messageCursor(id),
    threadSubject: (id) => store.threadSubject(id),
    threadProject: (id) => {
      const root = store.message(id);
      return root && root.thread_id === id ? store.canonicalProjectId(root.project_id) : null;
    },
    // An agent that sent with a wake and polls no more is marked ended in the stack view (`live` is set up below).
    sessionLive: (session) => live.isSessionLive(session),
    launchDead: (threadId) => launch.didNotStart(threadId),
    // A thread started from a PR's page is found by the same rule a hand-off's owner is kept by.
    ownable: () => pullOwnable(),
  };
  // The folders of this computer's clones of a PR's repository.
  const pullRoots = async (key: string): Promise<string[]> => {
    const pull = pulls.find(key);
    if (!pull) return [];
    const ids = (await pullProjects()).projectsByRepo.get(inboxPullRepoKey(pull.host, pull.repo)) ?? [];
    return ids.flatMap((id) => store.project(id)?.root ?? []);
  };
  // A file path a window asked to read: repository-relative, nothing that climbs out or could split a git spec.
  const changedFilePath = (value: string | null): string => {
    const candidate = value ?? "";
    let safe = candidate.length > 0 && candidate.length <= 4096 && !/[\0\r\n]/.test(candidate);
    if (safe) {
      try {
        validateFilePath(candidate);
      } catch {
        safe = false;
      }
    }
    if (!safe) throw new InboxError("validation_error", "path: a file path in the repository.", { field: "path" });
    return candidate;
  };
  // A repository the person forked is read through their own lists only (inbox-pull-upstream.ts). A read never waits
  // for the fork check; one that lands with a changed answer reads the lists again.
  const forkUpstreams = createForkUpstreams({
    parent: forkParentReader(options.refRunner ?? refCliRunner),
    onChange: () => {
      lastReviewsRead = null;
      pullHiddenChanged();
    },
  });
  // The repositories the last list read through the person's own lists only (null before the first): one that turns
  // so, or back, has its automatic-agent marks forgotten, as a hidden repository has (`forgetRepos`).
  let mineOnlyBefore: ReadonlySet<string> | null = null;
  // Every project on a repository (two clones are two projects), and the repositories to ask the forge about: not a
  // hidden one (inbox-pull-hidden-reads.ts). A project's origin is read once before its first list (the cache is
  // read-behind), so the first open after a start is not empty; after that the cache's own refresh keeps it.
  const pullProjects = async (): Promise<{ projectsByRepo: Map<string, string[]>; wanted: InboxPullRepo[]; hosts: string[] }> => {
    const projectsNow = store.allProjects();
    const reposNow = await Promise.all(
      projectsNow.map(async (project) => {
        const repo = repos.get(project.root);
        // A second list read while the first waits on git waits too: it must not answer "no project is on a forge".
        if (repo || pullRepoRead.has(project.root)) return repo ?? pullRepoReading.get(project.root);
        pullRepoRead.add(project.root);
        const reading = repos.refresh(project.root).finally(() => pullRepoReading.delete(project.root));
        pullRepoReading.set(project.root, reading);
        return reading;
      }),
    );
    const origins = projectsNow.flatMap((project, i) => {
      const repo = reposNow[i];
      return repo?.host ? [{ project_id: store.canonicalProjectId(project.id), host: repo.host, repo: repo.display, origin: repos.origin(project.root) }] : [];
    });
    const mineOnly = forkUpstreams.known(origins);
    const changed = mineOnlyBefore ? reposChangedOf(mineOnlyBefore, mineOnly) : [];
    mineOnlyBefore = mineOnly;
    if (changed.length > 0) pullRiskAuto?.forgetRepos(changed);
    return pullProjectsOf(origins, (repo) => pullHidden.hasRepo(repo), (repo) => mineOnly.has(repo));
  };
  /**
   * Keys this Inbox has not read yet (it restarted since the window's list): read the list once, then look again. An
   * Others PR lands only when the background Others read does, so while one is still missing, wait for that read (its
   * own deadline) and list once more. A caller answers `pull_unknown` for any key still missing after.
   */
  /** The PRs New review's links read, by key: what Start review takes for whose it is. */
  const linkReads = new Map<string, InboxPull>();
  /** One PR no list holds, from a host this computer's CLI is signed in to; nothing is asked of any other host. */
  const readUnlistedPull = async (ref: NonNullable<ReturnType<typeof inboxPullRefOfKey>>): Promise<InboxPull | null> => {
    if (!(await pulls.signedInTo(ref.platform === "gitlab" ? "glab" : "gh", ref.host))) return null;
    const login = lastReviewsRead?.listed.hosts.find((host) => host.host === ref.host)?.login ?? null;
    return readInboxReviewLink(options.refRunner, { ref }, login);
  };

  const findPulls = async (keys: readonly string[], wanted: InboxPullRepo[]): Promise<void> => {
    if (keys.every((key) => pulls.find(key))) return;
    await pulls.list(wanted, { refresh: false });
    if (keys.every((key) => pulls.find(key))) return;
    await pulls.othersSettled();
    await pulls.list(wanted, { refresh: false });
  };

  // A thread's PRs and a file's text at one: the referenced-file view reads them first.
  const linkPulls: InboxLinkPulls = {
    threadPulls: (thread) => pullOwners.keys(thread).reverse(),
    // An Inbox just started has no list yet: read it for a PR it does not know.
    pullFile: async (pull, path) => {
      const { wanted } = await pullProjects();
      if (!pulls.find(pull)) await findPulls([pull], wanted);
      return pulls.file(pull, path, wanted);
    },
  };
  // The send's `links_not_found` asks the same PRs only what is kept in memory: a send never waits on the forge.
  const sendLinkPulls: InboxSendLinkPulls = {
    threadPulls: linkPulls.threadPulls,
    cachedFile: (pull, path) => pulls.cachedFile(pull, path),
  };

  const folderGate =
    process.platform === "darwin" || options.folderGate
      ? createInboxFolderGate({
          home: process.env.PLANNOTATOR_TEST_SANDBOX ? join(dataDir, "agents-home") : homedir(),
          ...options.folderGate,
          onAnswered: (root) => {
            const roots = store.allProjects().map((project) => project.root).filter((at) => at === root || at.startsWith(`${root}/`));
            for (const at of new Set([...roots, ...repos.held()])) void repos.refresh(at).then(learnGitlabRemote);
            // The open threads read their files again: they were shown as sent meanwhile.
            for (const listener of artifactPinListeners) listener();
          },
        })
      : null;
  const removeFolderGate = folderGate && addFolderGate(folderGate);
  // Asked once now, in the background: later calls and reads find them answered.
  for (const project of store.allProjects()) folderHeld(project.root);
  // Where a path an agent named files its messages: its repository (a linked
  // worktree folds into its main repository's project) or the folder, cached
  // per folder (packages/server/inbox-project-root.ts). One cache for sends
  // and live sessions, so they always agree.
  const projectRoots = createInboxProjectRoots({
    ...(options.projectRootGit ? { git: options.projectRootGit } : {}),
    ...(options.projectRootHome !== undefined ? { home: options.projectRootHome } : {}),
  });
  // The projects a guess (git past its time limit) may file into (inbox-project-root.ts `guessableProjects`).
  const repositoryProjects = () => guessableProjects(store.allProjects(), projectRoots.home);
  // Images messages show that have no captured file yet: copied in the background after a read of their thread (inbox-message-images.ts).
  const imageCapture = createInboxImageCapture(store);
  const projectLocks = new Map<string, Promise<InboxProject>>();
  const resolveProject = async (path: string): Promise<InboxProject> => {
    const { root, name, folder, settled, waits } = await projectRoots.resolve(path);
    const existing = store.projectByRoot(root);
    if (existing) return existing;
    if (!settled) {
      // git ran past its time limit, so `root` is a guess. A project the
      // store would keep forever is never made from it: the nearest existing
      // REPOSITORY project holding the folder (its root has a `.git`; read
      // from disk, no git), else the agent is told to try again. A folder
      // project (`~`, a notes folder) never takes a guess: a new worktree or
      // repository under it would be filed there for good.
      const holder = waits ? null : nearestProjectHolding(repositoryProjects(), folder);
      if (holder) return holder;
      throw projectUnresolved(folder);
    }
    void repos.refresh(root).then(learnGitlabRemote);
    // One creation per root even when two calls race through the await above.
    let pending = projectLocks.get(root);
    if (!pending) {
      pending = Promise.resolve().then(() => store.ensureProject({ name, root }));
      projectLocks.set(root, pending);
      pending.finally(() => projectLocks.delete(root));
    }
    return pending;
  };

  /**
   * The projects a path names, never making one (the agents' search writes
   * nothing): resolveProject's lookup without its creation, plus the project
   * an Inbox from before worktrees folded kept for the worktree itself.
   */
  const findProjects = async (path: string, known?: InboxProjectRoot): Promise<{ projects: InboxProject[]; unresolved: boolean }> => {
    const { root, folder, settled, waits, worktree } = known ?? (await projectRoots.resolve(path));
    const projects: InboxProject[] = [];
    const existing = store.projectByRoot(root);
    if (existing) projects.push(existing);
    else if (!settled && !waits) {
      const holder = nearestProjectHolding(repositoryProjects(), folder);
      if (holder) projects.push(holder);
    }
    const earlier = worktree ? store.projectByRoot(worktree) : null;
    if (earlier && !projects.some((project) => project.id === earlier.id)) projects.push(earlier);
    return { projects, unresolved: !settled && projects.length === 0 };
  };

  // Tag an agent on another computer: the wakes a linked computer hands this Inbox's sessions (inbox-far-wakes.ts).
  const farWakes = createInboxFarWakes({ dataDir, hostOf: (session) => store.hostOfSession(session), inPlaceOf: (session) => store.sessionInPlaceOf(session), mayHaveGone: (id, session) => (store.unsure(id, session) ? "unsure" : store.mayHaveGone(id, session) ? "on_its_way" : null), abandoned: (session, id) => live.stuck(session, id), beingStopped: (session) => store.beingStopped(session), onTaken: (far) => tellFarDelivered(far, far.session) });
  /** A linked machine's thread for an id an agent has (a message's or a thread's), as send_message finds it; else the id as given. */
  const farThreadIdOf = async (id: string): Promise<string> => (machines ? ((await farReplyDeps(machines, farWakes, store.dir).placeOf(id.trim()).catch(() => null))?.thread_id ?? id) : id);
  /** A session took a far wake: the thread's computer is told through the outbox (`machines` is made further down). */
  const tellFarDelivered = (far: FarWake, taker: string) => {
    for (const session of far.asked_as ?? [taker]) void machines?.holdWrite(far.machine, FAR_DELIVERED_ROUTE, { idempotency_key: `far-delivered:${far.reply_id}:${session}`, reply_id: far.reply_id, id: far.command.id, session }, far.thread_id, 0, { again: true });
  };
  /** The computers linked now; null until the links are read. */
  let linkedIds: ReadonlySet<string> | null = null;
  const computerGone = (session: string) => linkedIds !== null && store.sessionComputerGone(session, linkedIds);
  /** Whether a reply was sent to its session's computer: null for one that never left, or that it refused. */
  const wentThere = (id: string, session: string): "took" | "maybe" | null => {
    // Before the links are read, `machines` is not made yet: a start asks this for every waiting reply.
    const wake = linkedIds === null ? null : machines.heldWrite(farWakeKey(id, session));
    return !wake?.left || wake.state === "refused" ? null : wake.state === "delivered" ? "took" : "maybe";
  };
  /** Sent to a computer that was unlinked before it answered: sent nowhere again, linked again or not, so its line promises no turn. */
  const maybeThere = (id: string, session: string) => wentThere(id, session) === "maybe" && (computerGone(session) || machines.heldWrite(farWakeKey(id, session))?.state === "dropped");
  /** Codex here not knowing a thread says nothing of one on a linked computer. */
  const codexStatus = (session: string) => {
    const status = codexWake.status(session);
    return status === "dead" && !["here", null].includes(store.sessionMachine(session)) && !computerGone(session) ? "alive" : status;
  };
  /** `farTags.wakesThere`; null before the links are read: a start lists the rows before `machines` is made. */
  const wakesThere = (id: string, session: string): boolean | null => (linkedIds === null ? null : farTags.wakesThere(id, session));
  /** What a linked computer's agent waits for that reads as saved: it may have gone there, or that computer cannot wake it. */
  const savedThereOf = (session: string): string[] =>
    !["here", null].includes(store.sessionMachine(session)) ? (store.pendingRepliesFor(new Set([session]), { tags: true }).get(session) ?? []).flatMap((item) => (maybeThere(item.id, session) || wakesThere(item.id, session) === false ? [item.id] : [])) : [];
  /** Its computer said it wakes the session for a reply that waits, whatever it said when the session wrote. */
  const wokenThere = (session: string): boolean =>
    !["here", null].includes(store.sessionMachine(session)) && (store.pendingRepliesFor(new Set([session]), { tags: true }).get(session) ?? []).some((item) => wakesThere(item.id, session) === true);
  const t3ComputerGone = (session: string) => computerGone(session) && store.hostOfSession(session) === INBOX_T3_HOST;
  /** Its computer is not linked any more: not connected, whatever that computer last said. One that may have gone there keeps its own line (`uncertain` is said on the connection). */
  const goneConnection = (session: string) => {
    const last = store.pendingRepliesFor(new Set([session]), { tags: true }).get(session)?.at(-1);
    return last && maybeThere(last.id, session) ? { busy: null, send_now: false } : null;
  };

  // Local spaces (docs/agent-guides/inbox-spaces.md): reads and writes only while experimental.spaces is on.
  const spaceStore = SpaceStore.open(dataDir);
  let coordinatorStandIn: CoordinatorStandIn | null = null;
  const artifactMarkBook = new InboxArtifactMarkBook(store);
  const mcpContext: InboxMcpContext = {
    store,
    artifactMarks: artifactMarkBook,
    alertHoldMs: options.alertHoldMs ?? inboxAlertHoldMs(),
    standIn: () => coordinatorStandIn,
    // The Inbox assistant's runs read without moving anything (`launch` is made below; read only when a call comes).
    quietReaders: () => launch.ephemeralSessions("assistant"),
    // A Codex thread's own read of what Codex still holds queued for it (`codexWake` is made below; used only when a call comes).
    readWhole: (meta, session, ids, answer) => {
      if (codexThreadOfCall(meta) === session) codexWake.noteWholeRead(session, ids, meta, answer);
    },
    coordinates: (threadId, session) => {
      const c = coordinatorOn() ? coordinatorOfChat(coordinators.list(), threadId) : null;
      return !!c && coordinatorManages(c) && coordinatorChatOwner(store, c)?.session === session;
    },
    subagentsOn: () => subagentsOn(),
    subagentThread: (session, id) => subagents.threadOf(session, id),
    subagentDirect: (session) => subagents.direct(session),
    baseUrl: agentBaseUrl,
    resolveProject,
    projectRootOf: (path) => projectRoots.resolve(path),
    recordAttachments: (paths, project, base) =>
      recordInboxAttachments(store.dir, paths, { base, at: new Date().toISOString() }),
    linkPulls: sendLinkPulls,
    // A question's running-app prototypes, checked and probed before anything is written (inbox-live.ts).
    checkPrototypeApps: (apps, probing) => liveSites.checkPrototypeApps(apps, probing),
    // The agents' read-only search reads the window's own ⌘K index, and finds projects without making one.
    searchIndex: search.index,
    findProjects,
    help: options.inboxHelp,
    // A Claude Code, Pi or OpenCode session whose bridge polls now is woken by the reply, whoever sent for it
    // (the stdio shim run inside that session sends as it: PLANNOTATOR_SESSION_TAG, PI_SESSION_ID). A Codex
    // thread's messages wake it when this Inbox can run `codex queue` (inbox-codex-wake.ts); a running Qwen
    // Code session's, when this Inbox is its trusted sender (inbox-qwen-wake.ts).
    sessionWakes: async (host, session, meta) =>
      (typeof host === "string" && typeof session === "string" && pollingWakeHost(host) && live.pollsNow(host, session)) ||
      (await codexWake.wakes(host, session, meta)) ||
      (await qwenWake.wakes(host, session, meta)) ||
      (await t3Wake.wakes(host, session)) ||
      (await antigravityWake.wakes(host, session, meta)) ||
      vibeWake.wakes(host, session) ||
      antigravityStartedWake.wakes(host, session) ||
      museStartedWake.wakes(host, session) ||
      grokStartedWake.wakes(host, session) ||
      acpTableStartedWake.wakes(host, session) ||
      claudeBoatWake.wakes(host, session) ||
      conductorWake.wakes(host, session),
    // An agy CLI conversation not handed over yet is told how, by the same rule as the person's line (`linkCommandOf`).
    antigravityLinkNeeded: (conversation, meta) => antigravityWake.linkNeeded(conversation, meta),
    bridgePolls: (host, session) => pollingWakeHost(host) && live.pollsNow(host, session),
    sessionName: (session) => live.labelOf(session) ?? live.titleOf(session),
    sessionOff: (session) => live.inboxOff(session) || offHold(session),
    t3WakeReaches: (session) => t3Wake.wakes(INBOX_T3_HOST, session),
    // A send nothing wakes, with no window open and no push to a paired phone for it, asks the agent to send the person the link.
    noticeReaches: (messageId) => inboxNoticeReaches(windows.reach(notificationsState().enabled), messageId, relay),
    // The Board: the card tool is listed and served only while the person has it on (never while code review only).
    boardOn: () => boardOn() && reviewOnly.words().action("card"),
    // Thread steps: the steps tool and field are listed and served to every agent, whatever the person's Checklist
    // switch says (it only hides the checklist in the window); never while code review only.
    severalInboxes: () => store.inboxes.several(),
    stepsOn: () => agentStepsOn(),
    looksOn: () => coordinatorOn() || (machines?.farCoordinators.held().size ?? 0) > 0,
    // Tidy's steps rule follows the person's switch: a Tidy wake hands no steps lines while the checklist is hidden.
    stepsShown: () => stepsOn(),
    // Routines: the routine tool is listed and served only while the person has them on.
    scheduledOn: () => scheduledCap.on(),
    // Local spaces: their tools are listed and served only while the experimental switch `spaces` is on.
    spacesOn: () => spacesOn(),
    spaces: spaceStore,
    scheduled: () => scheduled,
    routineGrants: () => routineGrants,
    // A thread's PRs: the reader's live checks, and a read of the PRs an agent just added.
    pulls: threadPullStates,
    projectHost: projectRepoHost,
    // Ship: the shipping agent's `thread_pulls` `ship` (inbox-ship-watch.ts), only while Code review is on.
    shipStep: (threadId, step, session) => (codeReviewOn() ? shipWatch.step(threadId, step, session) : null),
    // Ship it on a thread (inbox-ship-it.ts), behind no switch: `merged` archives it, `stuck` gives it to the person.
    shipItReport: (...args) => shipIt.report(...args),
    // The attach hint's `#12`: the project's cached origin, and a PR the Pull requests list, a hover card or a lookup
    // already read. Never a git or forge call on the send's path: a number not known yet is looked up after it.
    knownPulls: (projectId) => {
      const project = store.project(projectId);
      const origin = project ? repos.peek(project.root) : null;
      return {
        repo: origin?.host ? { host: origin.host.toLowerCase(), repo: origin.display } : null,
        isPull: (key) => !!pulls.find(key) || refCards.cached(key)?.kind === "pull" || pullLookups.answer(key)?.kind === "pull",
        settled: (key) => !!refCards.cached(key) || !!pullLookups.answer(key),
        lookUp: (refs, found) => pullLookups.lookUp(refs, found),
      };
    },
    // How agents write to you: send_message's `body` field carries the person's text while it is on.
    writingStyle: () => inboxWritingStyleOf(loadConfig()),
    // Code review: submit_guide's `review` field is listed and served only while the person has it on.
    codeReviewOn: () => codeReviewOn(),
    // The person's own Inbox rules and reminder reach MCP sessions too, read on every connection.
    inboxReminder: () => resolveInboxMcpReminder(loadConfig()),
    // This computer's agent words (inboxAgentWords; code review only's rule), read on every connection.
    words: () => reviewOnly.words(),
    // Branch reviews: send_message's `branch` field is listed and served only while the person has it on.
    branches: branchService.mcp,
    walkthroughThread: (threadId) => pullOwners.started().get(threadId)?.kind === "walkthrough",
    // Chapter diagrams: get_guide_brief and submit_guide name a chapter's diagram only while it is on.
    chapterDiagramsOn: () => chapterDiagramsOn(),
    // A thread only a linked machine holds goes through the window's own forward (inbox-machines.ts).
    // A message id there is its thread's, found as send_message finds it (inbox-mcp-far-reply.ts `placeOf`).
    snoozeOnMachine: async (id, until) => (machines ? machines.snoozeThread(await farThreadIdOf(id), until) : null),
    renameOnMachine: async (id, input) => (machines ? machines.renameThread(await farThreadIdOf(id), input) : null),
    agentLive: (session) => agentLive(session),
    resolveOnMachine: async (id, resolved, agent) => (machines ? machines.resolveThread(await farThreadIdOf(id), resolved, agent) : null),
    readOnMachine: async (ask) => (machines ? machines.readThread(ask) : null),
    filePieceOnMachine: async (args, offset) => (machines ? machines.filePiece(args, offset) : null),
    noteReadOnMachine: (session, machine, ids) => farWakes.noteRead(session, machine, ids),
    farThreadMachine: (threadId) => machines?.farThreadMachine(threadId) ?? null,
    heldFarReplies: (ids, session) => (machines ? heldFarReplies(machines.agentAnswers(), machines.nameOf, ids, session) : []),
    // A send into a thread on another computer goes there, and runs there (inbox-mcp-far-reply.ts).
    farReply: async (input, nextStep, working, sent, wakes) => {
      const said = machines ? await farAgentReply(farReplyDeps(machines, farWakes, store.dir), input, nextStep, working, sent, wakes) : null;
      if (said) farWakes.noteWriter(typeof input.agent_session === "string" ? input.agent_session.trim() : null, input.agent_host, input.project_path);
      const asked = said?.structured as { message_id?: unknown; questions?: unknown; machine?: { id: string } } | undefined;
      if (typeof asked?.message_id === "string" && asked.machine && Array.isArray(asked.questions) && asked.questions.length > 0 && typeof input.agent_session === "string" && typeof input.agent_host === "string") {
        alertHold.askedFar({ session: input.agent_session.trim(), host: input.agent_host, machine: asked.machine.id, messageId: asked.message_id });
      }
      return said;
    },
    // search and read_thread's list ask the linked machines too, naming a project by its git remote (inbox-mcp-far-find.ts).
    findOnMachines: () => machines?.agentFind ?? null,
    projectRemoteKey: (root, waitMs) => farRemoteOf(repos, root, waitMs),
    snoozeMade: () => markSnoozeUsed(),
    ...(options.mcpNow ? { now: options.mcpNow } : {}),
  };
  // Swarm (inbox-swarm-route.ts), behind the experimental switch: `plannotator inbox swarm`, the window's ghost pane,
  // and a linked computer's agent's command through its door.
  const swarmCtx = inboxSwarmContext({
    store,
    on: () => swarmOn(),
    connectionOf: (session) => live.deliveryConnectionOf(session) ?? farTags.connectionOf(session),
    machines: () => machines,
    farWakes,
    ownSession: (session) => live.allLive().some((entry) => entry.session === session),
    wakes: (session) => live.wakesTagged(session),
    // Add an agent: the agent picked, resolved as a reply's tag is (this computer's, or a linked one's).
    tagOf: (value) => swarmTargets(value),
    startNew: async (threadId, start, words, key, req) => {
      const door = req ? fromDeviceDoor.get(req) : undefined;
      const from = door?.platform === MACHINE_PLATFORM ? { from: machines.machineOfDevice(door.device_id), window: door.window } : null;
      const starting = await replyStarts.prepare(threadId, { starts: [start], words, idempotency_key: key }, from);
      replyStarts.begin(starting, threadId, store.message(threadId)!, { words, idempotency_key: key, sent_from: undefined }, { own: true });
    },
    serverSession,
  });
  // `plannotator inbox capability` (inbox-capability-agent.ts): this computer's switches, turned through the settings
  // route as Settings turns them, so every linked computer takes the flip (inbox-capability-set.ts).
  const capabilityAgent: InboxCapabilityContext = {
    resolveProject,
    here: () => inboxCapabilitySwitchesOf(settingsModel("local", null)),
    cloud: () => (cloudAgentsOn() ? cloudAccounts.linked().linked.map((one) => one.provider) : null),
    set: async (key, on) => {
      // Swarm is an experimental switch: saved as `experimental: { swarm }`, as its Settings row saves it.
      const change = key === "swarm" ? { experimental: { swarm: on } } : { [key]: { on } };
      const answer = await globalThis.fetch(`${baseUrl.replace(/\/+$/, "")}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
      const body = (await answer.json().catch(() => ({}))) as { code?: unknown; error?: unknown };
      if (!answer.ok) throw new InboxError(typeof body.code === "string" ? body.code : "validation_error", typeof body.error === "string" ? body.error : "The switch did not turn.");
      return inboxCapabilitySwitchesOf(settingsModel("local", null));
    },
    // `project`: the agent's own project, by the lookup of the door it came through (a paired agent's is the door's).
    tell: async (by, threadId, project, body) => {
      const author = { kind: "agent" as const, host: by.host, session: by.session, name: by.name };
      const thread = threadId ? store.message(threadId) : null;
      // The Inbox's own kind of note: no sound (`launch_note`).
      if (thread) return store.sendMessage({ author, body, launch_note: true, project_id: thread.project_id, reply_to: store.threadMessageIds(thread.thread_id).at(-1) ?? thread.thread_id }).message.thread_id;
      const projectId = await project();
      return projectId && store.project(projectId) ? store.sendMessage({ author, body, launch_note: true, project_id: projectId, subject: body }).message.thread_id : null;
    },
  };
  const mcp = createMcpHandler(() => createInboxMcpServer(mcpContext), { legacy: "stateless", maxRequestBodySize: INBOX_MAX_REQUEST_BYTES });
  // An initialize request gets a server built for its client: the person's rules are sized to what that client keeps.
  const mcpForInitialize = (client: InboxMcpClient) =>
    createMcpHandler(() => createInboxMcpServer({ ...mcpContext, mcpClient: client }), { legacy: "stateless", maxRequestBodySize: INBOX_MAX_REQUEST_BYTES });

  const health = (): InboxHealth => ({
    ok: true,
    app: INBOX_APP_ID,
    version,
    serverSession,
    // Additive: the earlier runs of this data folder (registry.ts `inboxSessionLineage`). A window that loaded from
    // one of them, on this version, takes this run's session and keeps writing (packages/inbox/sessionAdopt.ts).
    ...(follows.length > 0 ? { follows } : {}),
    pid: process.pid,
    update: updates.current(),
    notify_reach: windows.reach(notificationsState().enabled),
    // Additive: event streams open now (windows' and the phone door's). Inbox tabs of one origin share one.
    event_streams: openEventStreams,
    // Additive: read_thread honours the peek mark (the session's thread list after a compaction or resume).
    peek: true,
    // Additive (linked machines, inbox-machines.ts): this Inbox's stable id and the link protocol it speaks.
    inbox_id: machines.selfId,
    machine_links: 1,
    // Additive: this Inbox's door takes `update` (a linked machine can update it), whether the install script owns
    // this copy, and a linked machine's Update that ended with no error and no new binary.
    machine_update: 1,
    self_update: updates.selfUpdates(),
    update_no_change: updates.noChange(),
    // Additive (remote launch): a linked machine may start agents here (1: launch is on; the door takes its Stop, Try again, Trust folder and Delete).
    // 0 while launch is off there: an Inbox new enough says so, an older one has no field ("update Plannotator there").
    launch_from_machines: launch.enabled() ? 1 : 0,
    // Additive: the store takes a Delete on an agent message's words. An older one refuses the DELETION (422): a linked
    // machine's window then says this Inbox needs an update, not the store's words (approval "inbox-toolbar-delete").
    message_deletions: 1,
    // Additive: the page honours --pn-window-controls-width and -height on :root and names their line in
    // --pn-window-controls-center-y (inbox.css, for a desktop host).
    window_controls: 2,
  });

  /** Which list rows each window already holds, so a list read sends only the changed ones (#2593). */
  const listVersions = createInboxListVersions();
  const listFrames = createInboxListFrames(() => liveStateText(liveState()), () => store.cursor());
  const readWindowList = createInboxListBatch();

  /**
   * When the person last did something in each thread (approval "inbox-recent-activity-filter", shared's acted.ts):
   * what the log holds (`store.personActedAt`) and what acted.json holds (a film, a draft, an Ask AI question; not an open). `withActed` puts
   * it on the rows the window and the phone read as `acted_at`, never on `store.listRow`, which agents read through.
   * With it, the same way, `last_sent` (core inbox-last-sent.ts, `store.personLastSent`): the list's Last sent
   * view. A linked machine's row keeps the `last_sent` its own Inbox gave it (this store holds none of its messages).
   */
  // A thread this store held and deleted leaves the file at its next write (acted.ts `sweep`); a linked machine's stays.
  const acted = createInboxActed(store.dir, { held: (id) => store.message(id)?.thread_id === id });
  store.onDeletion(() => acted.sweep());
  const withActed = (row: InboxListRow): InboxListRow => {
    const at = laterActed(laterActed(row.acted_at, store.personActedAt(row.thread_id)), acted.at(row.thread_id));
    const lastSent = store.personLastSent(row.thread_id);
    return at || lastSent ? { ...row, ...(at ? { acted_at: at } : {}), ...(lastSent ? { last_sent: lastSent } : {}) } : row;
  };
  const snoozesById = () => new Map(store.snoozes().map((snooze) => [snooze.thread_id, snooze]));
  /**
   * A row as the window and the phone read it (approval "inbox-snooze"): its
   * `snoozed`, and a return drawn by the clock now (core inbox-snooze.ts). Only
   * here, never in `store.listRow`, which agents read through.
   */
  const withSnooze = (row: InboxListRow, byThread = snoozesById(), now = new Date()): InboxListRow => {
    const snooze = byThread.get(row.thread_id);
    if (snooze) return inboxRowAsOf({ ...row, snoozed: { until: snooze.until, at: snooze.at } }, now);
    const back = store.snoozeBacks().get(row.thread_id);
    return back !== undefined && back > row.last_at ? { ...row, last_at: back } : row;
  };

  /**
   * The sidebar's folders: every project, with its thread and unread counts,
   * and (additive) `listed`, the threads the window's list holds, and
   * `archived`, the rest. The window leaves out a project with nothing listed
   * (the project menu's automatic hiding); an older window ignores both.
   */
  const shownInbox = (url: URL): InboxScope => store.inboxes.shown(url.searchParams.get("inbox"));
  /** A linked computer's routines or super threads, each in the Inbox it is in here, and only the asked one's. */
  const farIn = <R extends object>(rows: readonly R[], url: URL) => {
    const inbox = shownInbox(url);
    return inboxesLinked.placed(rows).filter((row) => inbox === "all" || (row.inbox ?? INBOX_FIRST_ID) === inbox);
  };
  const projectFolders = (rows?: readonly InboxListRow[], inbox: InboxScope = "all") => {
    const byThread = snoozesById();
    const counted = rows ?? store.listRows({ inbox }).map((row) => withSnooze(row, byThread));
    // The tags the person put on projects (project-tags.ts): null, and no work, while no project is tagged.
    const tagsOf = projectTags.reader();
    return store.listProjects().map((project) => {
      const mine = counted.filter((row) => row.project.id === project.id);
      const archived = mine.filter((row) => inboxRowArchived(row)).length;
      // The projects combined into this one: a link to one opens this project. Additive, and only when there are any.
      // Each with its own threads and given name, so a command speaks of it as itself.
      const combined = store.combinedInto(project.id).map(({ id, name, root, display_name }) => ({ id, name, root, ...(display_name ? { display_name } : {}), threads: counted.filter((row) => row.project_id === id).length }));
      // A snoozed thread is listed (its project stays, for the band) and not unread (nothing shows until it is back).
      const unread = mine.filter((row) => row.unread && !inboxRowSnoozed(row)).length;
      // When its letter mark's picture was set (Set icon… → Your own…), additive: the window's key for the picture.
      const picture = projectPictures.uploadedAt(project.id);
      // Its icon picked with Set icon… (a glyph on one of eight colours), additive: an older window passes over it.
      const look = projectPictures.look(project.id);
      // Its git origin's host (null: a remote that names none), additive and only for a project with a repo: the window
      // links an owner/repo#123 in a repoless thread on the host most projects use. `peek` never runs git.
      const repo = repos.peek(project.root);
      // Its tags, additive and only when there are any.
      const tags = tagsOf?.(project.id) ?? [];
      return { ...project, ...(tags.length > 0 ? { tags } : {}), ...(combined.length > 0 ? { combined } : {}), ...(picture !== undefined ? { picture } : {}), ...(look ? { look } : {}), ...(repo ? { repo_host: repo.host, ...(gitlabRemote(repo.host) ? { repo_forge: "gitlab" as const } : {}) } : {}), threads: mine.length, unread, listed: mine.length - archived, archived };
    });
  };

  /**
   * The project menu's batches remember their answer by `batch_id` (the
   * last 50, in memory), so a retried request answers what the first one did
   * and its Undo still names the threads it touched.
   */
  const batches = new Map<string, { route: string; answer: unknown }>();
  const BATCH_MEMORY = 50;
  const batchIdOf = (body: Record<string, unknown>): string | null => {
    const id = body.batch_id;
    if (id === undefined || id === null) return null;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      throw new InboxError("validation_error", "batch_id: 1 to 128 letters, digits, _ or -.", { field: "batch_id" });
    }
    return id;
  };
  const rememberBatch = (id: string | null, route: string, answer: unknown) => {
    if (id === null) return;
    batches.set(id, { route, answer });
    while (batches.size > BATCH_MEMORY) batches.delete(batches.keys().next().value!);
  };
  /** Thread ids a body names: a list of msg_ ids (an Undo). */
  const threadIdList = (value: unknown, field: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 10_000 || !value.every((id) => isInboxId("msg", id))) {
      throw new InboxError("validation_error", `${field}: a list of thread ids (msg_).`, { field });
    }
    return value as string[];
  };

  /**
   * A checklist still waits on the person (the row's `steps_waiting`): a waiting step, its session not ended, and
   * the person has not answered in the thread since the list was last written: no message of theirs and no 👍 Looks
   * good (`store.personAnsweredSince`, which reads the stored messages, 👍 included).
   */
  const inboxStepsWaitOnPerson = (list: Parameters<typeof stepsListWaitsOnPerson>[0], now: number): boolean =>
    stepsListWaitsOnPerson(list, live, now, (threadId, since) => store.personAnsweredSince(threadId, since));

  // Both fields describe the same sessions. The old Claude-only field reads
  // from this response's snapshot so it never rechecks the plugin folders.
  const restartStatus = (agents = live.restartAgents()) => ({
    restart_claude_code: agents.runtimes["claude-code"] ?? 0,
    restart_agents: agents,
  });

  /**
   * The list model: one row per thread, placed in the approved sections, with
   * the project as a label and an optional filter (`?project=prj_...`), which
   * keeps the sections and drops other projects' rows.
   */
  /**
   * `merged` (`?machines=1`, the window only; the door refuses it to a linked
   * machine): every linked machine's rows join this Inbox's, each row with
   * its `machine`, plus the `machines` block. Without it, this Inbox's own.
   */
  /**
   * `hidePulls` (the window's and the phone's reads, never a linked machine's; only while Code review is on): a thread
   * whose PRs still in play are all hidden (inbox-pull-hidden.ts) is left out, from the sections, the folders' counts
   * and the agents' counts alike, until something newer than its newest hide happens in it; never a pinned or a
   * snoozed one (`listHiding`). Each row carries `hide_pulls`, its open PRs not hidden. Nothing is written to the thread.
   */
  // `grid`: the read asked for Grid's fields (`grid=1`, sent only while Grid is on there); without it, the list as before Grid.
  // `machineRead`: a linked machine's read, which carries `now` Grid on or off (that machine's `clock_ms`).
  // `agentsRead`: the list's 40 (`listed`); with a coordinator's own past it apart (`held`, this Inbox's own window and a linked machine's read); or
  // all of them (`every`: what decides a coordinator's wake), never a window's read.
  /** The threads this Inbox's coordinators hold on linked computers, with the computer each is on (inbox-coordinator-linked.ts). */
  const coordinatorThreadsThere = () => coordinators.namedThreads().there;
  /** `plan_limit` on a row (additive): the limit its agent is near. Boat's agents run on a login of their own. */
  const planLimitDecorator = (): ((row: InboxListRow) => InboxListRow) => {
    if (!planLimits.anyNear()) return (row) => row;
    const codex = new Set<string>();
    const away = new Set<string>();
    for (const agent of launch.agents()) {
      if (agent.boat) away.add(agent.session);
      else if (agent.host === INBOX_CODEX_HOST) codex.add(agent.session);
    }
    return (row) => {
      // A wait takes priority. A recovery receipt lasts until the next threshold crossing.
      if (row.plan_limit && row.plan_limit.state !== "went_on") return row;
      const after = row.plan_limit ? Date.parse(row.plan_limit.at) : undefined;
      const session = inboxRowArchived(row) ? null : store.threadOwner(row.thread_id)?.session;
      const near = session && !away.has(session) ? planLimits.near(session, codex.has(session) ? "codex" : undefined, after) : null;
      return near ? { ...row, plan_limit: near } : row;
    };
  };
  const keptRows = createInboxKeptRows();
  const rowOfMachine = createRowsOfMachine();
  /**
   * Finish this Inbox's own rows for a list read (`readListModel` or `readCoordinatorList`), backed by `keptRows`.
   * Single source of truth for row decoration and `madeFrom`: any field added to a finished row lands in both reads
   * and in `madeFrom` together. When `scoped` is true (`baseRows` is a subset of `store.listRows`), reads per-thread
   * steps/PRs/tags and merges updated rows via `keptRows.partial` without evicting unrelated threads from the cache.
   */
  const buildOwnRows = ({
    hidePulls,
    grid,
    now,
    baseRows,
    scoped,
    wordsOf,
    byThread,
  }: {
    hidePulls: boolean;
    grid: boolean;
    now: Date;
    baseRows: readonly InboxListRow[];
    scoped: boolean;
    wordsOf: (threadId: string) => InboxLaunchRowWords | null;
    byThread: ReturnType<typeof snoozesById>;
  }) => {
    const kind = `${hidePulls ? "hide" : ""}|${grid ? "grid" : ""}`;
    const kept = scoped ? keptRows.partial(kind) : keptRows.read(kind);
    const pinnedAt = new Map(store.pins().map((pin) => [pin.thread_id, pin.pinned_at]));
    const rankedIds = new Set(store.priorityRanking().map((entry) => entry.thread_id));
    // Every row carries `priority`, how a window knows this Inbox ranks, and never a mark.
    const withPriority = (row: InboxListRow): InboxListRow => ({ ...row, priority: null, ...(rankedIds.has(row.thread_id) ? { ranked: true as const } : {}) });
    const withPlanLimit = planLimitDecorator();
    // `steps_waiting` (additive, approval "inbox-checklist-spinners-2026-11-07"): while the Checklist switch is on, a
    // thread whose checklist has a step waiting on the person; the row's still amber pause (and the Board lane card's,
    // which reads this flag). Only while the thread still waits: the person has written nothing there since that list
    // was last written, and its session has not ended (an ended session never updates the list). Off: never.
    const checklists = stepsOn() ? (scoped ? baseRows.flatMap((row) => store.threadSteps(row.thread_id)) : store.allSteps()) : null;
    const stepsWaiting = checklists ? new Set(checklists.filter((list) => inboxStepsWaitOnPerson(list, now.getTime()) && !stepsSettledByDone(list, store.doneMark(list.thread_id))).map((list) => list.thread_id)) : null;
    const withStepsWaiting = (row: InboxListRow): InboxListRow => (stepsWaiting?.has(row.thread_id) ? { ...row, steps_waiting: true } : row);
    // `pulls` (additive, approval "inbox-pr-binding"): the thread's PRs, from their stored state, so a row paints its
    // mark without a read. The threads not archived have their PRs still in play read now, off the request path:
    // a changed state lands as a `thread_pull` line and the window reads the list again.
    const pullsByThread = new Map<string, InboxThreadPull[]>();
    const threadPulls = scoped ? baseRows.flatMap((row) => store.threadPulls(row.thread_id)) : store.allThreadPulls();
    const hiddenPulls = hidePulls ? listHiding(threadPulls, now) : null;
    const withHidePulls = (row: InboxListRow): InboxListRow => {
      const keys = hiddenPulls?.offer(row);
      return keys && keys.length > 0 ? { ...row, hide_pulls: keys } : row;
    };
    for (const pull of threadPulls) {
      const list = pullsByThread.get(pull.thread_id);
      if (list) list.push(pull);
      else pullsByThread.set(pull.thread_id, [pull]);
    }
    for (const list of pullsByThread.values()) {
      if (list.length > 1) list.sort((a, b) => a.added_at.localeCompare(b.added_at) || a.id.localeCompare(b.id));
    }
    const withPulls = (row: InboxListRow): InboxListRow => {
      const pulls = pullsByThread.get(row.thread_id);
      const summary = pulls ? inboxThreadPullsSummary(pulls, grid ? threadPullStates.live : undefined) : undefined;
      return summary ? { ...row, pulls: summary } : row;
    };
    // Grid (approval "inbox-agent-grid", inbox-grid-row.ts): the thread's last look on Grid and its checklist's progress.
    // Nudge (`grid_nudge`) on every read, Grid on or off: the Inbox list's picks nudge too.
    // Its stretch's start (`quiet_from`, Grid's own rule) is read at each read: PRs, check runs and steps move it without a new message.
    // Cross-thread PR ownership (`gridPullOwners`) needs every thread sharing a PR key.
    const stretchPulls = scoped ? [...new Set(threadPulls.map((pull) => pull.pull))].flatMap((key) => store.threadPullsOfKey(key)) : threadPulls;
    const stretchOf = gridStretchReader(stretchPulls, threadPullStates.live, checklists);
    const nudgeNow = (row: InboxListRow) => {
      const nudge = gridNudgeOf(row);
      return nudge && { ...nudge, quiet_from: new Date(stretchOf(row, nudge.last, now.getTime())).toISOString() };
    };
    const withGrid = grid ? gridRowDecorator(gridSeen, checklists, gridHidden, nudgeNow) : gridRowDecorator({ get: () => undefined }, null, undefined, nudgeNow);
    // `tags` (additive, approval "inbox-thread-tags"): the live tags a thread is in, on the window's and the phone's rows only.
    const allTags = scoped ? null : store.allThreadTags();
    const tagsOf = (threadId: string): string[] | undefined => {
      if (allTags) return allTags.get(threadId);
      const tags = store.threadTags(threadId);
      return tags.length > 0 ? tags : undefined;
    };
    const withTags = (row: InboxListRow, tags: string[] | undefined): InboxListRow => (tags ? { ...row, tags } : row);
    // `done` (additive; the Done pile, core inbox-done.ts): how the thread's work ended, after `last_sent` is on the row.
    const withDone = doneRowDecorator(threadPulls, checklists, (id) => store.threadDoneLog(id), (id) => store.doneMark(id), (id) => store.waitingPlanAt(id), (id) => store.agentDone(id));
    const stepsOf = new Map<string, InboxSteps[]>();
    for (const list of checklists ?? []) {
      const lists = stepsOf.get(list.thread_id);
      if (lists) lists.push(list);
      else stepsOf.set(list.thread_id, [list]);
    }
    for (const lists of stepsOf.values()) {
      if (lists.length > 1) lists.sort(inboxStepsNewestFirst);
    }
    const withStepsCount = (row: InboxListRow): InboxListRow => {
      const latest = stepsOf.get(row.thread_id)?.find((list) => list.steps.length > 0);
      if (!latest) return row;
      const { done, total } = inboxStepsProgress(latest.steps);
      return done < total ? { ...row, steps_count: { done, total } } : row;
    };
    /**
     * Everything a finished row is made from. `base` stands for all the store reads of the thread itself (its messages,
     * questions, Ship it, last send, nudge, return log): the store makes it again when any of them changes. The rest is
     * kept outside the thread, or moves with the clock. A part added to a row below must be added here.
     */
    const madeFrom = (base: InboxListRow, words: InboxLaunchRowWords | null, tags: string[] | undefined): unknown[] => {
      const id = base.thread_id;
      const snooze = byThread.get(id);
      const from: unknown[] = [
        base,
        words && JSON.stringify(words),
        pinnedAt.get(id),
        stepsWaiting?.has(id),
        snooze?.until,
        snooze?.at,
        snooze && inboxSnoozeRunning(snooze.until, now),
        rankedIds.has(id),
        store.doneMark(id),
        store.agentDoneMark(id),
        store.snoozeBacks().get(id),
        tags?.join(),
        acted.at(id),
        store.personActedAt(id),
        hiddenPulls?.offer(snooze ? inboxRowAsOf({ ...base, snoozed: { until: snooze.until, at: snooze.at } }, now) : base)?.join(),
        gridNudgeOf.has(id),
        checklists !== null,
      ];
      if (grid) {
        const look = gridSeen.get(id);
        from.push(look?.through, look?.at, gridHidden.hidden(id));
      }
      // Two lists of any length: a mark between them.
      for (const list of stepsOf.get(id) ?? []) from.push(list);
      from.push("pulls");
      for (const pull of pullsByThread.get(id) ?? []) {
        const live = threadPullStates.live(pull.pull);
        from.push(pull, stretchOf.owns(pull), live?.checks, live?.review, live?.checks_at);
      }
      return from;
    };
    const allOwn = baseRows.map((base) => {
      const words = wordsOf(base.thread_id);
      const tags = tagsOf(base.thread_id);
      const row = kept.row(base.thread_id, madeFrom(base, words, tags), () => {
        const pinned = pinnedAt.has(base.thread_id) ? { ...base, pinned_at: pinnedAt.get(base.thread_id)! } : base;
        const waiting = withStepsCount(withStepsWaiting(shipIt.row(launchedRow(pinned, words))));
        const tagged = withTags(withPriority(withPulls(withSnooze(waiting, byThread, now))), tags);
        return withDone(withGrid(withActed(withHidePulls(tagged))));
      });
      // Worked out at every read: the limits move with every session's word. A shipping thread sits in Quiet while its
      // agent works, so its plan limit goes on the final row.
      return withPlanLimit(row);
    });
    kept.done();
    if (pullsByThread.size > 0) {
      // A thread left out for its hidden PRs is read too: a merge or close seen there brings it back.
      const onView = allOwn.filter((row) => row.pulls && !inboxRowArchived(row)).flatMap((row) => pullsByThread.get(row.thread_id) ?? []);
      if (onView.length > 0) void threadPullStates.refresh(onView);
    }
    return { allOwn: rowsWithInbox(store, allOwn), hiddenPulls, hasTaggedThreads: (allTags?.size ?? 0) > 0 };
  };
  const inboxes = createInboxInboxes({
    store,
    on: () => loadConfig().inboxMultipleInboxes !== false,
    fromWindow: personsWindow,
    json,
    readBody: (req) => readBody(req),
    changed: () => threadTagListeners.forEach((listener) => listener()),
  });
  type ListModelArgs = [projectFilter: string | null, archived: "include" | "exclude", merged?: boolean, snoozedMode?: "include" | "exclude", hidePulls?: boolean, grid?: boolean, machineRead?: boolean, agentsRead?: "listed" | "held" | "every", coordinatorRows?: boolean];
  const listModel = (...args: ListModelArgs) => launch.oneRead(() => readListModel(...args));
  const readListModel = (...[projectFilter, archived, merged = false, snoozedMode = "include", hidePulls = false, grid = false, machineRead = false, agentsRead = "listed", coordinatorRows = false]: ListModelArgs) => {
    // One pass over the store feeds both the folders' counts and the sections.
    // `pinned_at`, `snoozed` and `priority` (additive) on the window's and the phone's rows only: never on anything an agent reads.
    // Launched threads (only while launch is on): "Starting" / "Working", and a session blocked on a prompt in Stopped on you.
    // Resolved once per list: off, it is the identity and no row costs anything. Only this Inbox's own rows: a linked
    // machine's launches are that machine's to decorate.
    const wordsOf = launch.rowWords();
    // Snoozes, by this reader's clock now (core inbox-snooze.ts): a row past its time stands as a return, in every mode.
    // Applied after the launch decoration, so a launched row keeps its run word and section under a snooze.
    const now = new Date();
    const byThread = snoozesById();
    const { allOwn, hiddenPulls, hasTaggedThreads } = buildOwnRows({ hidePulls, grid, now, baseRows: store.listRows({ inbox: "all" }), scoped: false, wordsOf, byThread });
    const own = hiddenPulls ? allOwn.filter((row) => !hiddenPulls.out(row)) : allOwn;
    hiddenPulls?.keep();
    // A linked machine never lists an id this store holds (archived and pinned included): its row is dropped, never merged.
    // The same clock over its rows: a machine asleep past a thread's `until` still gives that thread back.
    // Tags across machines (approval "inbox-thread-tags"): one tag per name over this Inbox and every linked machine that
    // takes tags, and a far row's tags read as those; a row of a machine that does not take them carries none here.
    // Each tag with its colour (inbox-tag-colours.ts), merged by name with the linked machines' as the tags are.
    const ownTags = store.shownTags().map((tag) => {
      const look = store.tagLook(tag.id);
      return look ? { ...tag, look } : tag;
    });
    const farTagLists = merged ? machines.tagLists() : [];
    const machineTags = merged ? inboxMachineTags(machines.selfId, ownTags, farTagLists) : null;
    const tagsTaken = new Set(farTagLists.map((list) => list.machine));
    const farTagsOf = (row: InboxListRow & { machine: string }) => (row.tags && tagsTaken.has(row.machine) ? [...new Set(row.tags.flatMap((id) => machineTags?.idOn(row.machine, id) ?? []))] : []);
    const keptFar = merged ? keptRows.read(`far|${grid ? "grid" : ""}`) : null;
    // `row` is what that machine sent, replaced when it sends another (inbox-peer-link.ts); this store holds nothing of the thread.
    const linkedRow = (row: InboxListRow & { machine: string }) => {
      const tags = farTagsOf(row);
      const from = [row, tags.join(), acted.at(row.thread_id), row.snoozed && inboxSnoozeRunning(row.snoozed.until, now)];
      return keptFar!.row(`${row.machine} ${row.thread_id}`, from, () => {
        const { tags: _theirs, ...rest } = grid ? row : gridRowStripped(row);
        const tagged: InboxListRow = tags.length > 0 ? { ...rest, tags } : rest;
        return withActed(inboxRowAsOf(tagged, now));
      });
    };
    // Send later's waiting New messages (inbox-later-rows.ts): rows of the person's list, never of a coordinator's wake.
    const laterRows = agentsRead === "every" ? [] : laterListRows();
    const rows: InboxListRow[] = merged
      ? [...own.map((row) => rowOfMachine(row, machines.selfId)), ...laterRows.map((row) => ({ ...row, machine: machines.selfId })), ...machines.rows().filter((row) => !store.message(row.thread_id)).map(linkedRow)]
      : [...own, ...laterRows];
    keptFar?.done();
    // Rows carry the head of a combined project; an id from before the combine (a phone, an API client) means that head.
    const shownProject = projectFilter ? store.canonicalProjectId(projectFilter) : null;
    const scoped = shownProject ? rows.filter((row) => row.project.id === shownProject) : rows;
    const byId = new Map(rows.map((row) => [row.thread_id, row]));
    const unarchived = archived === "exclude" ? scoped.filter((row) => !inboxRowArchived(row)) : scoped;
    const listed = snoozedMode === "exclude" ? inboxSplitSnoozed(unarchived, now) : null;
    // Reuse the decorated local rows. A coordinator can still open archived work and work hidden by a PR
    // filter without reading the whole archive or fetching each worker separately. Snoozes already travel below.
    let outside: InboxListRow[] | undefined;
    if (coordinatorRows) {
      const held = coordinators.namedThreads().all;
      outside = [];
      for (const row of allOwn) {
        if (!held.has(row.thread_id) || (shownProject && row.project.id !== shownProject)) continue;
        const local = byId.get(row.thread_id);
        if (!local || inboxRowArchived(row)) outside.push(local ?? rowOfMachine(row, machines.selfId));
      }
      // A linked computer's coordinator holds that computer's threads: its archived ones come from that computer's list,
      // named by it, as its own window has them. Its snoozed ones are in `snoozed` already, as every far row is.
      // So do those this computer's coordinators started on it; and one a coordinator there started here is this store's.
      const farHeld = new Map([...machines.farCoordinators.held(), ...coordinatorThreadsThere()]);
      for (const row of allOwn) {
        if (!held.has(row.thread_id) && farHeld.get(row.thread_id) === machines.selfId && inboxRowArchived(row) && !(shownProject && row.project.id !== shownProject)) outside.push(byId.get(row.thread_id) ?? rowOfMachine(row, machines.selfId));
      }
      for (const row of rows) {
        if (row.machine && row.machine !== machines.selfId && farHeld.get(row.thread_id) === row.machine && inboxRowArchived(row) && !(shownProject && row.project.id !== shownProject)) outside.push(row);
      }
    }
    // The sidebar's Agents (inbox-agents-list.ts): this machine's from its own rows, every linked machine's from its list.
    // Its rows before the Hide's filter (the archived set), but a thread left out for its hidden PRs is no wait: a
    // running agent stays listed in its own state, and its waiting count, "Waiting on you" and rank come from the
    // threads still listed.
    const ownAgents = agentsOf(allOwn, now, own.length === allOwn.length ? undefined : new Set(own.map((row) => row.thread_id)), agentsRead, machineRead);
    const projects = merged ? [...projectFolders(own).map((project) => ({ ...project, machine: machines.selfId })), ...machines.projects().filter((project) => typeof project.id !== "string" || !store.project(project.id)).map((project) => farProjectTags(project, tagsTaken, machineTags!.idOn))] : projectFolders(own);
    const listTags = machineTags ? machineTags.tags : ownTags;
    return {
      serverSession,
      version,
      cursor: store.cursor(),
      /**
       * This Inbox's clock as it answered (additive; a Grid read, and a linked machine's read Grid on or off, as the Inbox
       * list's Nudge says how long a linked thread has been quiet with Grid off too): a linked machine reads how far apart
       * the two run (`clock_ms`). Never on this computer's window's or a phone's plain read: their answer stays byte-equal
       * from one read to the next while nothing changed.
       */
      ...(grid || machineRead ? { now: now.toISOString() } : {}),
      update: updates.current(),
      /** This Inbox started on a newer version than the last one: the sidebar's "What's new in X" link. */
      updated: updates.updated(),
      /** The newest release whose What's new the person opened: the Help menu's dot goes once it reaches `updated`. Additive. */
      whats_new_seen: whatsNewSeenNow,
      ...restartStatus(),
      /** Checking for updates has failed for hours: the sidebar's quiet "Can't check for updates". Additive. */
      update_check_failing: updates.checkFailing(),
      notice: portChanged ? "The Inbox moved to a new port: allow notifications again on this page." : null,
      projects,
      project: projectFilter,
      // `?archived=exclude` (the window): archived threads leave every section,
      // Quiet included, and Settings lists them (GET /api/inbox/threads/archived).
      // Without it they stay in Quiet, as an older window and the phone expect.
      // `?snoozed=exclude` (the window): snoozed threads leave every section for `snoozed`, soonest back first.
      // Without it they stay in their sections, each with its `snoozed` field, as an older window and the phone expect.
      sections: inboxListSections(listed ? listed.rows : unarchived),
      ...(listed ? { snoozed: listed.snoozed } : {}),
      ...(outside ? { coordinator_rows: outside } : {}),
      /** This Inbox keeps snoozes: a linked machine offers Snooze on this machine's rows only when its list says so. Additive. */
      snoozes: true,
      /**
       * The sidebar's pinned threads (approval "inbox-pinned-threads"), in pin
       * order: every pinned thread whatever the project filter or `archived`
       * (an archived thread stays pinned). Additive: absent from an older Inbox.
       */
      pins: [
        ...store
          .pins()
          .map((pin) => byId.get(pin.thread_id))
          .filter((row): row is InboxListRow => row !== undefined),
        // Merged: then each linked machine's own stars, in that machine's order (they live there, inbox-linked-marks).
        ...(merged ? machines.pinnedIds().flatMap((id) => byId.get(id) ?? []) : []),
      ],
      /** The Priority ranking, in order (merged: every linked machine's too): the list's Priority view, a phone's too. Additive. */
      ranking: merged ? [...store.priorityRanking(), ...machines.ranking().filter((ranked) => !store.message(ranked.thread_id))].sort(compareRanked) : store.priorityRanking(),
      ...(machineRead ? {} : inboxes.wire()),
      /** The marks a linked machine may send to this Inbox for its own threads and agents (inbox-linked-marks). Additive. */
      marks: linkedMarks(store),
      /**
       * The live tags, oldest first (approval "inbox-thread-tags"): the sidebar's Tags and the Add tag list. Additive.
       * Merged: one per name across the machines, each with `machines`, its id on every machine that holds it.
       */
      tags: listTags,
      /**
       * The person has used tags (inbox-tags-used.ts): marked once, by their tag write or the first read that finds
       * their tags (`tagsOf`: every thread in a live tag, archived ones included), so the window's Add tag stays after the last tag goes. Additive.
       */
      tags_used: tagsUsed.seen(() => hasTaggedThreads || inboxTagsUsedIn(listTags, rows, projects)),
      /** "Show tag colors" and the person's own colours (inbox-tag-colours.ts); merged: over every machine that takes them. Additive. */
      tag_colours: merged ? inboxTagColoursOf([store.tagColours(), ...machines.tagColourLists()]) : store.tagColours(),
      ...(merged ? { self: machines.selfId, machines: machines.machinesView() } : {}),
      /**
       * Each machine's agents (additive; the Agents section, inbox-agents-list.ts): one group, this Inbox's own; on the
       * merged view, this Inbox's first and then each linked machine whose list carried one, each with its `machine`.
       * Labels are stripped for a reader who is not this computer's owner (the route).
       */
      // A linked machine's agents past its cap only for what reads this one's too (never a phone).
      agents: merged ? inboxMergedAgents(machines.selfId, ownAgents, agentsRead === "held" ? machines.agents() : machines.agents().map(({ past_cap: _, ...group }) => group)) : [ownAgents],
    };
  };

  /** "Agent status" (config.json `inboxAgentStatus`, off by default): the windows draw every agent's status mark. */
  const agentStatus = createInboxAgentStatusSetting({
    loadConfig,
    saveConfig,
    // config.json's stat: parsed again only when it changed (the 1 s delivery watch asks, as inbox-launch.ts's cache).
    configKey: () => {
      const stat = statAhead(join(getPlannotatorDataDir(), "config.json"));
      return stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : "absent";
    },
  });
  const withCoordinator = coordinatorPanel(coordinators, store);
  const CARDS_WITH_AGENTS = new Set(INBOX_CARD_LIVE_COLUMNS);
  /** The unfinished cards' agents, and which of them ended (`cards_ended`). */
  const cardSessions = () => store.listCards({ inbox: "all", columns: CARDS_WITH_AGENTS }).flatMap(({ agent }) => (agent?.kind === "agent" && agent.session ? [{ session: agent.session, ended: live.cardAgentEnded(agent.session, agent.host) }] : []));
  /** This Inbox's agents for the list model (inbox-agents-list.ts), from its own rows (decorated) and the live sessions. */
  const agentsOf = (own: InboxListRow[], now: Date, listed?: ReadonlySet<string>, agentsRead: "listed" | "held" | "every" = "listed", machineRead = false): InboxAgentsGroup => {
    const projectById = (id: string) => {
      const project = store.project(store.canonicalProjectId(id));
      return project ? { id: project.id, name: project.name } : null;
    };
    let lastThreads: ReturnType<InboxStore["lastThreadsBySession"]> | null = null;
    let keptTitles: Record<string, string> | null = null;
    const waits: InboxAgentWait[] = [];
    const archived = new Set<string>();
    for (const row of own) {
      if (inboxRowArchived(row)) {
        archived.add(row.thread_id);
        continue;
      }
      if (!inboxSectionWaitsOnPerson(row.section) || inboxRowSnoozed(row, now)) continue;
      const owner = store.threadOwner(row.thread_id);
      // A thread left out for its hidden PRs is no wait: no count, no "Waiting on you", no rank, and it lists no agent
      // that is not running (an ended one shows ended, with nothing waiting).
      // The Inbox assistant's could-not-place thread waits on the person, but no agent of theirs has it.
      if (owner && owner.host !== INBOX_ASSISTANT_WAITING_HOST && (!listed || listed.has(row.thread_id))) waits.push({ thread_id: row.thread_id, session: owner.session, host: owner.host, project: row.project, at: row.last_agent_at ?? row.last_at });
    }
    const runsIn = runsInNow();
    const panel = agentsRead === "held" ? withCoordinator(own, machines.selfId) : undefined;
    const group = inboxAgentsGroup({
      movedOf: cloudMoves.movedOf,
      // Every listed agent says what it runs in (its tooltip). Past the cap only Conductor does, for its badge: the
      // usual reader resolves launch precedence.
      runsIn: (session, host, full) => {
        if (!full && live.saidPlaceOf(session)?.kind !== "conductor") return;
        const runs = runsIn(session, host);
        return runs && (full || runs.in === "conductor") ? runs : undefined;
      },
      // The Inbox assistant's own runs are no agent of the person's: never a row in Agents.
      sessions: ((all, hidden) => (hidden.size > 0 ? all.filter((s) => !hidden.has(s.session)) : all))(live.agentSessions(inboxAgentsEndedSince(live.clock())), launch.ephemeralSessions("assistant")),
      today: inboxStartOfDay(live.clock()),
      launches: launch.agents(),
      waits,
      archived,
      t3Settled: (thread) => t3ThreadStates.stateOf(thread) === "settled",
      hostFactsOf: hostFacts.of,
      t3FactsOf: (session, host) => {
        const thread = t3ThreadOfSession(session, host, codexInT3);
        return t3ThreadStates.factsOf(thread ?? session);
      },
      projectOf: (root, session) => {
        if (root !== null) {
          const known = store.projectByRoot(root);
          return (known && projectById(known.id)) ?? inboxFolderProject(root);
        }
        lastThreads ??= store.lastThreadsBySession();
        const wrote = lastThreads.get(session);
        return wrote ? projectById(wrote.project_id) : null;
      },
      projectById,
      inboxesOf: store.inboxes.seenIn(), keptOf: (session) => store.inboxes.keptIn(session),
      cardSessions: cardSessions(),
      lastHeardOf: live.lastHeardOf,
      continuedBy: live.continuedBy,
      continuesOf: live.continuesOf,
      firstThreadOf: (sessions) => {
        let first: { id: string; name: string | null; at: string } | null = null;
        for (const session of sessions) {
          const got = store.firstThreadOf(session);
          if (got && (!first || got.at < first.at)) first = got;
        }
        return first;
      },
      threadNameOf: (threadId) => store.threadShortName(threadId) ?? store.threadSubject(threadId),
      cardTitleOf: (threadId) => inboxCardStartTitle(store.message(threadId)?.body ?? ""),
      // A started Antigravity session named by its own title (ACP's title update), as an agentapi one is.
      launchTitleOf: (l) => (l.host === INBOX_ANTIGRAVITY_HOST ? ((keptTitles ??= sessionLabelStore.titles())[l.session] ?? null) : null),
      kept: agentFirstSeen,
      labels: true,
    }, agentsRead === "every" ? Number.POSITIVE_INFINITY : undefined, panel?.keep, panel && { apart: panel.apart, machineRead });
    if (INBOX_CLOUD_MOVE_OFFERED && cloudAccounts.isLinked("boat")) group.boat = true;
    // The person's "Agent status" setting, for every window that reads this list (inbox-agent-status-setting.ts).
    return agentStatus.on() ? { ...group, status_marks: true } : group;
  };

  /** `GET /api/inbox/activity`'s `from` and `to`: ISO times, `from` first, at most INBOX_ACTIVITY_MAX_DAYS apart. */
  const activitySpanOf = (url: URL): { fromMs: number; toMs: number } => {
    const fromMs = Date.parse(url.searchParams.get("from") ?? "");
    const toMs = Date.parse(url.searchParams.get("to") ?? "");
    if (!Number.isFinite(fromMs)) throw new InboxError("validation_error", "from: an ISO time.", { field: "from" });
    if (!Number.isFinite(toMs) || toMs <= fromMs) throw new InboxError("validation_error", "to: an ISO time after from.", { field: "to" });
    if (toMs - fromMs > INBOX_ACTIVITY_MAX_DAYS * 86_400_000) throw new InboxError("validation_error", `to: at most ${INBOX_ACTIVITY_MAX_DAYS} days after from.`, { field: "to" });
    return { fromMs, toMs };
  };

  const projectFilterOf = (url: URL): string | null => {
    const value = url.searchParams.get("project");
    if (value === null || value === "") return null;
    if (!isInboxId("prj", value)) throw new InboxError("validation_error", "project: a prj_ id.", { field: "project" });
    // In the merged view a project may be another machine's.
    if (url.searchParams.get("machines") === "1" && machines.projectOwner(value)) return value;
    if (!store.project(value)) throw new InboxError("project_not_found", `No project ${value}.`);
    return value;
  };

  /**
   * The Board's cards (`GET /api/inbox/cards`): `?project=prj_…` and
   * `?column=in_progress,in_review` filter; every card otherwise, in the
   * Board's column order, the latest move first.
   */
  const cardColumnsOf = (url: URL): Set<InboxCardColumn> | null => {
    const raw = url.searchParams.get("column");
    if (raw === null || raw === "") return null;
    const columns = new Set<InboxCardColumn>();
    for (const value of raw.split(",")) {
      const column = inboxCardColumnOf(value);
      if (column === null) throw new InboxError("validation_error", `column: one or more of ${INBOX_CARD_COLUMNS.join(", ")}, comma-separated.`, { field: "column" });
      columns.add(column);
    }
    return columns;
  };
  const cardsModel = (url: URL) => {
    const project = projectFilterOf(url);
    const columns = cardColumnsOf(url);
    const inbox = shownInbox(url);
    const board = inbox === "all" ? INBOX_FIRST_ID : inbox;
    const cards = store.listCards({ inbox, projectIds: project ? new Set([project]) : null, columns }).map((card) => store.cardWire(card));
    // An agent's drops the person has not seen, in the project (or everywhere): the Board's "N dropped by an agent".
    const droppedUnseen = store.listCards({ inbox, projectIds: project ? new Set([project]) : null, columns: new Set(["dropped"]) }).filter(isInboxCardDropUnseen).length;
    // `seen_seq` (additive): the person's last look at the Board (a store seq); a card an agent wrote to in a later line is unread (isInboxCardUnread).
    // `threads` (additive): each linked thread's list row, archived ones included (the window's list leaves
    // them out), so the opened card names a done card's thread; a deleted thread is not linked at all.
    const threads: Record<string, ReturnType<typeof store.listRow>> = {};
    for (const card of cards) for (const id of card.threads) if (!(id in threads)) threads[id] = store.listRow(id);
    // `steps` (additive, approval "inbox-thread-steps", part 4): while the person's switch is on, each linked
    // thread's lists that hold steps, with each session's presence, for the lane card's mark and the opened
    // card's checklist. Switch off: absent, so the Board shows none.
    let steps: Record<string, InboxStepsWire[]> | undefined;
    if (stepsOn()) {
      steps = {};
      for (const id of Object.keys(threads)) {
        const lists = stepsRoute.threadSteps(id).filter((list) => list.steps.length > 0);
        if (lists.length > 0) steps[id] = lists;
      }
    }
    // `initiative_threads` (additive, approval "board-hashtags"): per live initiative, the latest-tagged threads
    // (`#Shape`) no card of it links, at most INITIATIVE_THREAD_ROWS, with their list rows in `threads`, and
    // `total`, how many such threads there are, for the preview's "+N more". From the store's in-memory tag
    // index, read from its newest end: a tag used in thousands of threads costs the same as one in a few.
    const linkedTo = new Map<string, Set<string>>();
    for (const card of cards) {
      if (!card.initiative || card.column === "dropped") continue;
      const linked = linkedTo.get(card.initiative) ?? new Set<string>();
      for (const id of card.threads) linked.add(id);
      linkedTo.set(card.initiative, linked);
    }
    const initiativeThreads = store.initiativeThreads({ inbox, limit: INITIATIVE_THREAD_ROWS, linked: (id) => linkedTo.get(id) });
    for (const read of Object.values(initiativeThreads)) for (const id of read.threads) if (!(id in threads)) threads[id] = store.listRow(id);
    // `initiatives` (additive, approval "board-initiatives"): every one, deleted ones too (an opened card's
    // history names them); the window offers only the live ones.
    return {
      serverSession,
      cursor: store.cursor(),
      cards,
      dropped_unseen: droppedUnseen,
      seen_seq: readInboxBoardSeen(store.dir, board),
      ...(inbox === "all" && store.inboxes.said() ? { seen_in: Object.fromEntries(store.inboxes.places.list().flatMap(({ id }) => ((seq) => (seq === null || id === INBOX_FIRST_ID ? [] : [[id, seq]]))(readInboxBoardSeen(store.dir, id)))) } : {}),
      threads,
      ...(steps ? { steps } : {}),
      initiatives: store.initiatives(inbox),
      initiative_threads: initiativeThreads,
      // `board_columns` (additive): the person's columns and where they put cards (board-columns.ts); the window's only.
      board_columns: boardColumns(board).read(),
    };
  };

  /**
   * The merged Board (`GET /api/inbox/cards?machines=1`, mark `cards`): this Inbox's cards, and every linked machine's
   * that takes `cards`, each with `machine`. A far card's tag reads as the merged tag of its name (the list's `tags`), its
   * threads' rows come with it, and `machines` holds each linked machine's look and cursor, for its cards' bold and the
   * look the window records there. A linked machine never lists a card, thread or project this store holds.
   */
  const mergedCardsModel = async (url: URL) => {
    const own = cardsModel(url);
    const self = machines.selfId;
    const project = projectFilterOf(url);
    const columns = cardColumnsOf(url);
    const shown = shownInbox(url);
    const far = await machines.cardLists();
    const ownTags = store.shownTags();
    const merged = inboxMachineTags(self, ownTags, machines.tagLists());
    const cards: InboxCardWire[] = [...own.cards];
    const threads: Record<string, unknown> = { ...own.threads };
    const seen: Record<string, { cursor: number; seen_seq: number | null }> = {};
    let droppedUnseen = own.dropped_unseen;
    const initiatives = [...own.initiatives];
    const listed = new Set(cards.map((card) => card.id));
    const all = [...own.cards, ...far.flatMap(({ cards: board }) => board.cards)];
    const byId = new Map(all.map((card) => [card.id, card]));
    const old = inboxCardsTwice(all, (id) => store.card(id) ?? byId.get(id));
    for (const { machine, cards: board } of far) {
      seen[machine] = { cursor: board.cursor, seen_seq: shown === "all" || shown === INBOX_FIRST_ID ? board.seen_seq : (board.seen_in[shown] ?? null) };
      // Its live tags are the list's merged ones; a deleted one (or one no merged tag names) stays for its cards' history.
      for (const tag of board.initiatives) if (tag.deleted_at !== null || !merged.idOn(machine, tag.id)) initiatives.push(tag);
      for (const card of inboxesLinked.placed(board.cards)) {
        if (shown !== "all" && (card.inbox ?? INBOX_FIRST_ID) !== shown) continue;
        if (listed.has(card.id) || old.has(card.id) || store.card(card.id) || store.project(card.project_id)) continue;
        if (project && card.project_id !== project) continue;
        if (isInboxCardDropUnseen(card)) droppedUnseen += 1;
        if (columns && !columns.has(card.column)) continue;
        listed.add(card.id);
        const initiative = card.initiative ? (merged.idOn(machine, card.initiative) ?? card.initiative) : null;
        cards.push({ ...card, initiative, machine });
        for (const id of card.threads) if (!(id in threads) && !store.message(id)) threads[id] = board.threads[id] ?? null;
      }
    }
    if (old.size > 0) {
      for (let i = cards.length - 1; i >= 0; i -= 1) if (old.has(cards[i]!.id)) cards.splice(i, 1);
      // The threads a card linked before it came from another computer, on the one that holds each.
      for (const card of cards) for (const { id } of card.moved_from?.threads ?? []) {
        if (id in threads) continue;
        if (store.message(id)) threads[id] = store.listRow(id);
        else for (const { cards: board } of far) if (board.threads[id]) threads[id] = board.threads[id];
      }
    }
    cards.sort((a, b) => inboxCardColumnIndex(a.column) - inboxCardColumnIndex(b.column) || b.moved_at.localeCompare(a.moved_at) || a.id.localeCompare(b.id));
    return { ...own, cards, threads, initiatives, dropped_unseen: droppedUnseen, self, machines: seen };
  };

  /** The sessions a card's move calls off: refused or cut off in the store's own step, ended after it. */
  const callOffs = () => {
    const left: (() => Promise<void>)[] = [];
    return {
      add: (message: InboxMessage) => void left.push(launch.callOff(message.id)),
      end: async () => {
        for (const end of left) await end().catch((error) => process.stderr.write(`Inbox: a session called off was not ended: ${error instanceof Error ? error.message : String(error)}\n`));
      },
    };
  };

  /**
   * The person's moves on a card (`POST /api/inbox/cards/:id`): `op` move
   * (`column`, any; a move to dropped may carry `reason`), icebox (a window
   * from before v2: Backlog, where the Icebox folded in), drop (`reason`
   * optional), restore (back to the column the card left for Dropped),
 * priority (`priority`: urgent, high, medium, low, or null for none).
   */
  const personCardMove = async (id: string, body: Record<string, unknown>) => {
    if (!isInboxId("crd", id)) throw new InboxError("validation_error", "A card id (crd_).", { field: "card" });
    // A command's change is that agent's, never the person's (inbox-command-by.ts).
    const by = commandAuthorOf(body) ?? ({ kind: "person" } as const);
    const reason = body.reason === undefined || body.reason === null || body.reason === "" ? undefined : body.reason;
    switch (body.op) {
      case "move":
        if (body.column === undefined) throw new InboxError("validation_error", "column: where the card goes.", { field: "column" });
        return store.updateCard(id, { by, column: body.column, reason: body.column === "dropped" ? reason : undefined });
      case "icebox":
        return store.updateCard(id, { by, column: "backlog" });
      case "drop":
        return store.updateCard(id, { by, column: "dropped", reason });
      case "restore":
        return store.updateCard(id, { by, restore: true });
      case "edit":
        // The opened card: the title and the notes (either; notes "" or null clears them).
        return store.updateCard(id, { by, title: body.title === undefined ? undefined : body.title, notes: body.notes === undefined ? undefined : body.notes ?? "" });
      case "link":
        // A thread or a reference (issue, PR) the person links from the opened card.
        return store.updateCard(id, { by, threads: body.thread_id ? [body.thread_id] : [], refs: body.ref ? [body.ref] : [] });
      case "unlink":
        // A link (issue, PR, web link) the person removes from the opened card, by its `url`.
        return store.unlinkCardRef(id, body.url);
      case "send":
        // An older window's give: `thread_id` is the thread it just started for the card. A newer one's Send carries `card`.
        return store.sendCard(id, { thread_id: body.thread_id, session_name: body.session_name });
      case "unsend": {
        // Take back: its agent has not picked it up. A session started for the card alone goes with it.
        const calledOff = callOffs();
        store.unsendCard(id, body.sent, by, calledOff.add);
        await calledOff.end();
        return store.card(id)!;
      }
      case "route": {
        // Who the person is giving it to, before the message goes: `route` { to, machine?, machine_name?, sent?, instead? }, or null.
        const route = body.route as { to: unknown; machine?: unknown; machine_name?: unknown; sent?: unknown } | null | undefined;
        if (route !== null && typeof route !== "object") throw new InboxError("validation_error", "route: who the card goes to, or null.", { field: "route" });
        const calledOff = callOffs();
        // A linked machine's window names this computer by its id: its agents are the card's own computer's.
        store.setCardRoute(id, route && route.machine === machines.selfId ? { ...route, machine: undefined } : route, by, calledOff.add);
        await calledOff.end();
        return store.card(id)!;
      }
      case "initiative":
        // The card's initiative (approval "board-initiatives"): an `ini_` id, or null for none. A linked machine's
        // window names it by `name` instead: the live tag of that name here, made when none is.
        if (body.initiative === undefined && body.name !== undefined) return store.setCardInitiativeNamed(id, body.name, by);
        if (body.initiative === undefined) throw new InboxError("validation_error", "initiative: an ini_ id, or null for none.", { field: "initiative" });
        return store.setCardInitiative(id, body.initiative, by);
      case "priority":
        if (body.priority === undefined) throw new InboxError("validation_error", "priority: urgent, high, medium, low or null.", { field: "priority" });
        return store.setCardPriority(id, body.priority, by);
      default:
        throw new InboxError("validation_error", "op: move, icebox, drop, restore, edit, link, unlink, send, unsend, route, initiative or priority.", { field: "op" });
    }
  };

  /** Where a card of a linked machine is made here: `project`, or the project of the running `session` it goes to. */
  const cardProjectFor = async (body: Record<string, unknown>): Promise<string> => {
    if (isInboxId("prj", body.project)) return body.project;
    const root = typeof body.session === "string" ? compose.rootOf(body.session) : null;
    if (root === null) throw new InboxError("session_not_live", "That session is not live any more: nothing was sent.");
    return (await resolveProject(root)).id;
  };

  /** `?archived=include|exclude` on the list: where archived threads go. Default `include` (in Quiet). */
  const archivedModeOf = (url: URL): "include" | "exclude" => {
    const value = url.searchParams.get("archived");
    if (value === null || value === "" || value === "include") return "include";
    if (value === "exclude") return "exclude";
    throw new InboxError("validation_error", "archived: include or exclude.", { field: "archived" });
  };

  /** `?snoozed=include|exclude` on the list: where snoozed threads go. Default `include` (in their sections). */
  const snoozedModeOf = (url: URL): "include" | "exclude" => {
    const value = url.searchParams.get("snoozed");
    if (value === null || value === "" || value === "include") return "include";
    if (value === "exclude") return "exclude";
    throw new InboxError("validation_error", "snoozed: include or exclude.", { field: "snoozed" });
  };

  /** A whole number from a query parameter, within bounds; absent or empty is the default. */
  const queryCount = (url: URL, name: string, fallback: number, min: number, max: number): number => {
    const value = url.searchParams.get(name);
    if (value === null || value === "") return fallback;
    const n = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
    if (!Number.isSafeInteger(n) || n < min || n > max) {
      throw new InboxError("validation_error", `${name}: a whole number from ${min} to ${max}.`, { field: name });
    }
    return n;
  };

  /**
   * Settings' Archived block: the archived threads, newest archived first, a
   * page at a time (`offset`, `limit` up to 200), with every project that has
   * any and how many, for its project filter. `total` is the count in the
   * filtered scope, so the page says how many lie beyond it. `head`: the first `offset + limit` rows, which the
   * merged read slices with the linked machines' (a project of another machine has none here).
   */
  const archivedModel = (url: URL, head = false) => {
    const projectFilter = projectFilterOf(url);
    const offset = queryCount(url, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = queryCount(url, "limit", INBOX_ARCHIVED_PAGE, 1, INBOX_ARCHIVED_PAGE_MAX);
    const archived = inboxArchivedRows(store.listRows({ inbox: shownInbox(url) }));
    const counts = new Map<string, { id: string; name: string; archived: number }>();
    for (const row of archived) {
      const entry = counts.get(row.project.id) ?? { id: row.project.id, name: row.project.name, archived: 0 };
      entry.archived += 1;
      counts.set(row.project.id, entry);
    }
    const shownProject = projectFilter && store.project(projectFilter) ? store.canonicalProjectId(projectFilter) : projectFilter;
    const scoped = shownProject ? archived.filter((row) => row.project.id === shownProject) : archived;
    // Each row's live tags, as the list's rows carry them: the Archived group's rows take their tag's colour.
    const tagsOf = store.allThreadTags();
    return {
      serverSession,
      cursor: store.cursor(),
      project: projectFilter,
      projects: [...counts.values()].sort((a, b) => compareProjectNames(a.name, b.name) || a.id.localeCompare(b.id)),
      total: scoped.length,
      offset,
      limit,
      threads: scoped.slice(head ? 0 : offset, offset + limit).map((row): InboxListRow => {
        const tags = tagsOf.get(row.thread_id);
        // Ship it (inbox-ship-it.ts): an archived thread still shipping, or shipped, says so here too.
        return shipIt.row(withActed(tags ? { ...row, tags } : row));
      }),
    };
  };

  /** The Archived group's read across linked machines (inbox-archived-merged.ts): only the machine a project lives on. */
  const mergedArchivedModel = async (url: URL) => {
    const own = archivedModel(url, true);
    const ask = archivedAskOf(own.project || null, !!own.project && !!store.project(own.project), machines.projectOwner);
    const far = ask ? await machines.archivedPages(own.offset + own.limit, own.project, ask.owner, shownInbox(url)) : [];
    const page = mergeArchived(own, far, (id) => store.message(id) !== null);
    if (!page.threads.some((row) => row.machine)) return page;
    // A far row's tags read as the merged list's, as listModel's far rows do.
    const farTagLists = machines.tagLists();
    const { idOn } = inboxMachineTags(machines.selfId, store.shownTags(), farTagLists);
    const taken = new Set(farTagLists.map((list) => list.machine));
    return { ...page, threads: page.threads.map((row) => (row.machine ? farRowTags({ ...row, machine: row.machine }, taken, idOn) : row)) };
  };

  const selfCommand = options.selfCommand?.length
    ? [...options.selfCommand]
    : version !== "dev"
      ? [process.execPath]
      : ["plannotator"];

  /** The agents on this computer (inbox-agents.ts): connected by `plannotator inbox`, one run at a time. */
  // A test that starts an Inbox without its own agent environment gets an empty scratch one
  // (no PATH, a home inside its data dir): nothing reads or runs the person's real agents.
  const agentEnvironment =
    options.agentEnvironment ??
    (process.env.PLANNOTATOR_TEST_SANDBOX
      ? createAgentEnvironmentFor({ platform: process.platform, homeDir: join(dataDir, "agents-home"), env: { HOME: join(dataDir, "agents-home"), PATH: "" } })
      : createAgentEnvironment());
  // The notes the person installed, brought up to this version while untouched (an update reaches
  // them when the Inbox restarts onto it); an edited, damaged, read-only or busy file is left alone.
  try {
    refreshInboxNotes(dataDir, agentEnvironment);
  } catch {
    // Never holds up a start.
  }
  // The block a note writes, with the person's rules for all agents (the dialog, Settings → Agents, Cursor's
  // copy), and each agent's own where it differs (its own rules).
  const noteTexts = (): { note_text: string; note_texts: Partial<Record<InboxNoteAgentId, string>> } => {
    const config = noteRulesConfig(dataDir, loadConfig());
    const shared = inboxNoteBlockWith(sharedNoteRules(config));
    const own: Partial<Record<InboxNoteAgentId, string>> = {};
    for (const id of INBOX_NOTE_AGENT_IDS) {
      // What that agent's file gets: one several agents read carries the rules they share (inboxNoteBlockFor).
      const block = id === "cursor" ? shared : inboxNoteBlockFor(id, dataDir, agentEnvironment, config);
      if (block !== shared) own[id] = block;
    }
    return { note_text: shared, note_texts: own };
  };
  let connecting: Promise<InboxConnectReport> | null = null;
  /** The run going leaves some agents alone (`except`), so a call that wants every agent connected does not share it. */
  let connectingExcept = false;
  // The Inbox's stop ends a run still going: its agent CLIs are killed, never left running.
  const connectStop = new AbortController();
  // The note in each connected agent's instructions, written by itself for the agents proven to load it
  // (approval "inbox-agent-note-auto"; autoAddInboxNotes): at this start, and after each connecting run (an
  // agent connected by it can take one now). One pass at a time; the agents' model waits for the one going,
  // so the window reads the notes it wrote. Every writer of the notes is in this one queue (inbox-review-only-notes.ts):
  // the automatic add, code review only's pass (out while on, back with the full Inbox), and the person's own switch.
  // Code review only is read here from config.json, not through `reviewOnly`, which the start makes later.
  const reviewOnlyHere = () => options.reviewOnly ?? loadConfig().inboxReviewOnly === true;
  // Claude Code's floor (inbox-claude-code-floor.ts): the sessions table and launch's env, set below once both exist.
  // Until then (the start's first automatic note pass) no session has polled yet, and the agent environment is asked.
  let claudeCodeFloorSources: ClaudeCodeFloorSources = { polled: () => false, versionEnvironment: () => agentEnvironment };
  /** The options of one read of the agents, with Claude Code's floor asked once for all of it. */
  const agentReadOptions = () => claudeCodeFloorRead({ dataDir, selfCommand, environment: agentEnvironment }, claudeCodeFloorSources);
  const agentNotes = createAgentNotes({
    dataDir,
    environment: agentEnvironment,
    reviewOnly: reviewOnlyHere,
    load: () => loadConfig(),
    save: (patch) => saveConfig(patch),
    markAsked: async (agents) => markNotesAsked(agents, await agentReadOptions()),
    // A Claude Code whose mod polled this Inbox gets its note even when the `claude` found on PATH is old. Notes off: no `claude` asked.
    autoAdd: async (mayWrite) => autoAddInboxNotes(await claudeCodeNotesRead({ dataDir, selfCommand, environment: agentEnvironment }, claudeCodeFloorSources), mayWrite),
    stopped: () => connectStop.signal.aborted,
  });
  const autoNotes = (): Promise<void> => agentNotes.auto();
  // At every start: the notes are made to match the mode (retried until they do), then the automatic add.
  void agentNotes.sync();
  void autoNotes();
  const connectAgents = async (except: readonly InboxAgentId[] = []): Promise<InboxConnectReport> => {
    // A call shares a run going only when neither leaves agents alone: a run going may reach the agents this call
    // leaves alone, and a run that leaves some alone would not connect them for a call that wants every one.
    while (connecting && (except.length > 0 || connectingExcept)) await connecting.catch(() => null);
    if (!connecting) connectingExcept = except.length > 0;
    connecting ??= connectInboxAgents({ dataDir, selfCommand, environment: agentEnvironment, signal: connectStop.signal, version, ...(except.length > 0 ? { except } : {}) })
      .then(async (report) => {
        await autoNotes();
        return report;
      })
      .finally(() => {
        connecting = null;
      });
    return connecting;
  };
  /** What the window reads about the agents: the records (paths shown with ~), the last run's report, and whether a run is going. */
  const agentsModel = async () => {
    await agentNotes.idle();
    const file = readInboxAgents(dataDir);
    const records = Object.fromEntries(
      Object.entries(file.agents).map(([id, record]) => [id, { ...record, path: displayPath(record!.path, agentEnvironment) }]),
    );
    const config = loadConfig();
    const env = agentEnvironment.env as NodeJS.ProcessEnv;
    const toolEnv = parseInboxToolEnv(env);
    const notesOff = inboxNotesDisabled(agentEnvironment.env);
    // Claude Code's floor asked once for the whole read: a session that polled since the start counts it new enough.
    const options = await agentReadOptions();
    const agents = await Promise.all(
      INBOX_AGENT_IDS.map(async (id) => {
        const detected = agentSpec(id).detect(agentEnvironment);
        const reach = await inboxAgentReach(id, options);
        const host = (INBOX_TOOL_HOSTS as readonly string[]).includes(id) ? (id as InboxToolHost) : null;
        // The Inbox tool switch of the three Plannotator hosts stays reachable whether or not the agent was found.
        // chosen_off: config.json turns it off by name (the person's choice, e.g. Settings' switch), not the host default.
        // Claude Code's tool comes from its plugin's mod: with the mod off (PLANNOTATOR_CLAUDE_MOD / claudeCodeMod), or a
        // Claude Code too old to load it (the reach says not connected, and why), there is none.
        const modOff = id === "claude-code" && claudeCodeToolGone(options);
        const tool = host
          ? {
              on: !modOff && resolveInboxTool(config, env, host),
              locked: toolEnv !== undefined,
              chosen_off: toolEnv === undefined && configuredInboxTool(config, host) === false,
              ...(modOff ? { mod_off: true } : {}),
            }
          : id === "oh-my-pi" && detected
            ? // Oh My Pi, found: its own state (the Pi extension's tool, on by default there), never Pi's switch.
              { on: reach.on, locked: toolEnv !== undefined, chosen_off: toolEnv === undefined && configuredInboxTool(config, "pi") === false }
            : null;
        // No tool (the inboxTool switch, or Claude Code's mod off): no reminder.
        const reminder = host && INBOX_REMINDER_HOSTS.includes(host)
          ? { on: !modOff && resolveInboxReminder(config, env, host), locked: toolEnv !== undefined, needs_tool: modOff || !resolveInboxTool(config, env, host) }
          : null;
        // With PLANNOTATOR_INBOX_NOTES=0 only a note already written is listed, so it can still be turned off.
        const status = (INBOX_NOTE_AGENT_IDS as readonly string[]).includes(id) ? noteStatus(id as InboxNoteAgentId, dataDir, agentEnvironment) : null;
        const note = status && (!notesOff || status.state === "added" || status.state === "edited") ? status : null;
        // Codex through MCP: whether this Inbox can wake it (a Codex CLI with `codex queue`; inbox-codex-wake.ts).
        // Probed only for a connected one, so reading the agents runs no CLI otherwise. Qwen Code: whether
        // Plannotator holds its trusted-sender token (inbox-qwen-trust.ts), read from disk, no CLI.
        const wakes =
          INBOX_MCP_WAKING_HOSTS.includes(id) && reach.kind === "mcp" && reach.on
            ? { wakes: id === INBOX_QWEN_HOST ? qwenWake.canWake() : id === INBOX_ANTIGRAVITY_HOST ? antigravityWake.canWake() : (await codexWake.cli()) !== null }
            : {};
        return { id, label: INBOX_AGENT_LABELS[id], detected, reach, tool, reminder, note, plugin: inboxPluginStatus(id, agentEnvironment), ...wakes };
      }),
    );
    // "Open sessions" names what to run: wait (off the event loop) for the Claude Code verdicts read from disk now.
    await settleRestartVerdicts();
    return {
      agents,
      records,
      last_report: file.last_report ?? null,
      connecting: connecting !== null,
      connect_env_off: inboxConnectDisabled(agentEnvironment.env),
      notes_env_off: notesOff,
      tool_env: toolEnv ?? null,
      notes_offered: loadConfig().inboxAgentNotes?.offered === true,
      notes_asked: await notesAsked(options),
      ...noteTexts(),
      notes_auto: unsaidAutoNotes(),
      // The open sessions that poll now, per host, and which need a restart or an update (inbox-restart.ts).
      sessions: live.hostSessions((host) => {
        if (host !== "claude-code") return { installed: host === "pi" && version !== "dev" ? version : null, update_command: null };
        const install = claudeVerdicts.installed();
        return {
          installed: install?.version ?? null,
          update_command: claudePluginBehindInbox(install, version) ? CLAUDE_PLUGIN_UPDATE_COMMAND : null,
        };
      }),
      t3: await t3SettingsStatus(agentEnvironment, t3Local, t3Wake),
      // The one-time "Update Claude Code" dialog (inbox-old-claude-code.ts): due while this read found it too old, never
      // shown, past the start grace. The route leaves it out for a window on another device (`oldClaudeCodeHere`).
      ...oldClaudeCodeFields(options, agents.find((row) => row.id === "claude-code")?.reach.state, loadConfig().inboxReveals?.old_claude_code, Date.now() - startedAtMs),
    };
  };

  /** Settings → Agents: one agent's switches (reach, reminder, note). Each applies to that agent's next session. */
  const saveAgent = async (body: Record<string, unknown>) => {
    const id = body.agent;
    if (typeof id !== "string" || !(INBOX_AGENT_IDS as readonly string[]).includes(id)) {
      throw new InboxError("validation_error", "agent: one of the agents the Inbox knows.", { field: "agent" });
    }
    const agent = id as InboxAgentId;
    for (const field of ["reach", "tool", "reminder", "note"] as const) {
      if (body[field] !== undefined && typeof body[field] !== "boolean") throw new InboxError("validation_error", `${field}: a boolean.`, { field });
    }
    if (body.reach === undefined && body.tool === undefined && body.reminder === undefined && body.note === undefined) {
      throw new InboxError("validation_error", "body: reach, tool, reminder or note is required.");
    }
    const problems: string[] = [];
    if (typeof body.reach === "boolean") {
      const problem = await setInboxAgentReach(agent, body.reach, { dataDir, selfCommand, environment: agentEnvironment });
      if (problem) problems.push(problem);
    }
    if (typeof body.tool === "boolean") {
      if (!(INBOX_TOOL_HOSTS as readonly string[]).includes(agent)) throw new InboxError("validation_error", "tool: only Claude Code, Pi, OpenCode, DeepSeek Harness, Cline, OpenClaw, Hermes Agent and Amp have one.", { field: "tool" });
      const problem = setInboxTool(agent as InboxToolHost, body.tool, agentEnvironment);
      if (problem) problems.push(problem);
    }
    if (typeof body.reminder === "boolean") {
      if (!(INBOX_REMINDER_HOSTS as readonly string[]).includes(agent)) throw new InboxError("validation_error", "reminder: only Claude Code, Pi and OpenCode have one.", { field: "reminder" });
      if (parseInboxToolEnv(agentEnvironment.env as NodeJS.ProcessEnv) !== undefined) problems.push("PLANNOTATOR_INBOX_TOOL decides this");
      else {
        const current = loadConfig().inboxReminder;
        const next: Partial<Record<InboxToolHost, boolean>> = {};
        for (const host of INBOX_TOOL_HOSTS) {
          const value = configuredInboxReminder({ inboxReminder: current }, host);
          if (value !== undefined) next[host] = value;
        }
        next[agent as InboxToolHost] = body.reminder;
        saveConfig({ inboxReminder: next });
        if (configuredInboxReminder(loadConfig(), agent as InboxToolHost) !== body.reminder) problems.push("Plannotator's config.json can't be written");
      }
    }
    if (typeof body.note === "boolean") {
      if (!(INBOX_NOTE_AGENT_IDS as readonly string[]).includes(agent)) throw new InboxError("validation_error", "note: this agent has no Inbox note workflow.", { field: "note" });
      if (agent === "cursor") throw new InboxError("validation_error", "note: Cursor's note is copied by hand into Customize → Rules; Show note in Settings → Agents.", { field: "note" });
      if (inboxNotesDisabled(agentEnvironment.env) && body.note) throw new InboxError("notes_disabled", "PLANNOTATOR_INBOX_NOTES=0 is set: notes are off.");
      // Adding one needs the agent here, as the note dialog and --notes ask; switching one off never does.
      if (body.note && !agentSpec(agent).detect(agentEnvironment)) {
        problems.push(`${INBOX_AGENT_LABELS[agent]} was not found on this computer`);
      } else {
        // In the notes' one queue; code review only's list follows the person's choice (inbox-review-only-notes.ts).
        const change = body.note ? await agentNotes.add(agent as InboxNoteAgentId) : await agentNotes.person(agent as InboxNoteAgentId, () => removeInboxNote(agent as InboxNoteAgentId, dataDir, agentEnvironment));
        if (!change.ok) problems.push(change.reason);
        // Either way the person decided for this agent: a note turned off stays off (never written again by
        // itself, never asked again), and removing one turned on later never asks again.
        else await markNotesAsked([agent as InboxNoteAgentId], await agentReadOptions());
      }
    }
    return { ...(await agentsModel()), error: problems.length ? problems.join("; ") : null };
  };

  /**
   * The note dialog's answer: add the notes the person ticked (none for Not
   * now or Don't add a note). `asked` names the agents the dialog showed:
   * each is asked once, except one whose add failed, which is asked again.
   * Without `asked` (an older window) the agents that can take a note now
   * count as asked. `seen`: the dialog's band showed the last run's news.
   */
  const answerNotes = async (body: Record<string, unknown>) => {
    const isNoteList = (value: unknown) => Array.isArray(value) && value.every((id) => typeof id === "string" && (INBOX_NOTE_AGENT_IDS as readonly string[]).includes(id));
    const add = body.add;
    if (!isNoteList(add)) {
      throw new InboxError("validation_error", `add: a list of agents (${INBOX_NOTE_AGENT_IDS.join(", ")}).`, { field: "add" });
    }
    if (body.asked !== undefined && !isNoteList(body.asked)) {
      throw new InboxError("validation_error", `asked: a list of agents (${INBOX_NOTE_AGENT_IDS.join(", ")}).`, { field: "asked" });
    }
    if (body.seen !== undefined && typeof body.seen !== "boolean") throw new InboxError("validation_error", "seen: a boolean.", { field: "seen" });
    const adding = [...new Set(add as InboxNoteAgentId[])];
    if (inboxNotesDisabled(agentEnvironment.env) && adding.length > 0) throw new InboxError("notes_disabled", "PLANNOTATOR_INBOX_NOTES=0 is set: notes are off.");
    const options = await agentReadOptions();
    // Read before adding: an agent whose note is added is no longer a candidate.
    const shown = (body.asked as InboxNoteAgentId[] | undefined) ?? (await noteCandidateIds(options));
    const results = [];
    for (const agent of adding) {
      results.push(
        // Never a note, written or to copy, for an agent that is not on this computer.
        !agentSpec(agent).detect(agentEnvironment)
          ? ({ ok: false, agent, reason: `${INBOX_AGENT_LABELS[agent]} was not found on this computer`, path: null } as const)
          : agent === "cursor"
            ? // Cursor keeps its rules in the app: nothing is written, the window shows the note to copy.
              ({ ok: true, agent, action: "manual", path: null } as const)
            : // In the notes' one queue, as the Settings switch.
              await agentNotes.add(agent),
      );
    }
    const failed = new Set(results.filter((result) => !result.ok).map((result) => result.agent));
    await markNotesAsked([...new Set([...shown, ...adding])].filter((id) => !failed.has(id)), options);
    if (body.seen === true) {
      const file = readInboxAgents(dataDir);
      if (file.last_report && !file.last_report.seen) writeInboxAgents(dataDir, { ...file, last_report: { ...file.last_report, seen: true } });
    }
    return { results, ...(await agentsModel()) };
  };

  /** The stdio MCP entry every connect path writes, and where it comes from: "default", or an override's "config" / "env". */
  const mcpEntryState = () => {
    const override = resolveInboxMcpCommand(loadConfig(), agentEnvironment.env);
    return { command: override?.command ?? [...selfCommand, "inbox", "mcp"], source: override?.source ?? "default" };
  };

  /** The agent tool knob per host: the effective value, and whether the env var decides it. */
  const inboxToolState = () => {
    const config = loadConfig();
    const env = parseInboxToolEnv();
    const hosts = Object.fromEntries(INBOX_TOOL_HOSTS.map((host) => [host, resolveInboxTool(config, process.env, host)])) as Record<InboxToolHost, boolean>;
    return { hosts, env: env ?? null };
  };

  /** The browser notifications (record 6.x, 7.2), resolved from config.json: on and not dismissed unless set. */
  const notificationsState = () => {
    const value = loadConfig().inboxNotifications;
    const saved = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return {
      enabled: saved.enabled !== false,
      dismissed: saved.dismissed === true,
      allowed_origin: typeof saved.allowedOrigin === "string" ? saved.allowedOrigin : null,
    };
  };

  /** Save the fields named, keeping the others as they are. `validateOnly`: check the input and write nothing. */
  const saveNotifications = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new InboxError("validation_error", "notifications: an object.", { field: "notifications" });
    }
    const current = loadConfig().inboxNotifications;
    const next: NonNullable<PlannotatorConfig["inboxNotifications"]> =
      current && typeof current === "object" && !Array.isArray(current) ? { ...current } : {};
    for (const [field, value] of Object.entries(input as Record<string, unknown>)) {
      switch (field) {
        case "enabled":
        case "dismissed":
          if (typeof value !== "boolean") throw new InboxError("validation_error", `notifications.${field}: must be a boolean.`, { field: `notifications.${field}` });
          next[field] = value;
          break;
        case "allowed_origin":
          if (value !== null && (typeof value !== "string" || !isPageOrigin(value))) {
            throw new InboxError("validation_error", "notifications.allowed_origin: an http origin or null.", { field: "notifications.allowed_origin" });
          }
          next.allowedOrigin = value as string | null;
          break;
        default:
          throw new InboxError("validation_error", `notifications.${field}: not a setting (enabled, dismissed, allowed_origin).`, { field: `notifications.${field}` });
      }
    }
    if (validateOnly) return notificationsState();
    saveConfig({ inboxNotifications: next });
    // Field by field: loadConfig puts state.json's allowedOrigin after config.json's settings, whatever order `next` has.
    const kept: Record<string, unknown> = loadConfig().inboxNotifications ?? {};
    if (Object.entries(next).some(([field, value]) => JSON.stringify(kept[field]) !== JSON.stringify(value))) {
      throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    }
    return notificationsState();
  };

  /**
   * The Inbox's sound (the "Ding-dong"), resolved from config.json: on, at
   * 60, for every agent message, unless set. `dialog_shown_for`: the version the one-time dialog was
   * shown for, or that a fresh install was marked with; null while it never
   * was. `dialog_due`: the dialog waits for a page on this computer to claim it.
   */
  const soundState = () => {
    const value = loadConfig().inboxSound;
    const saved = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const shownFor = typeof saved.dialogShownFor === "string" && saved.dialogShownFor !== "" ? saved.dialogShownFor : null;
    return {
      enabled: saved.enabled !== false,
      volume: isInboxSoundVolume(saved.volume) ? saved.volume : INBOX_SOUND_DEFAULT_VOLUME,
      // Nothing chosen yet (an update included): every agent message rings, the owner's default.
      when: inboxSoundWhen(saved.when),
      dialog_shown_for: shownFor,
      dialog_due: shownFor === null && typeof saved.dialogDueFor === "string" && saved.dialogDueFor !== "",
    };
  };

  /** The sound's config entry as it is on disk, to merge a change into. */
  const savedSound = (): NonNullable<PlannotatorConfig["inboxSound"]> => {
    const current = loadConfig().inboxSound;
    return current && typeof current === "object" && !Array.isArray(current) ? { ...current } : {};
  };

  /** Save `enabled` / `volume`, keeping the rest. `validateOnly`: check the input and write nothing. */
  const saveSound = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new InboxError("validation_error", "sound: an object.", { field: "sound" });
    }
    const next = savedSound();
    for (const [field, value] of Object.entries(input as Record<string, unknown>)) {
      switch (field) {
        case "enabled":
          if (typeof value !== "boolean") throw new InboxError("validation_error", "sound.enabled: must be a boolean.", { field: "sound.enabled" });
          next.enabled = value;
          break;
        case "volume":
          if (!isInboxSoundVolume(value)) {
            throw new InboxError("validation_error", "sound.volume: a whole number from 10 to 100.", { field: "sound.volume" });
          }
          next.volume = value;
          break;
        case "when":
          if (!INBOX_SOUND_WHEN.includes(value as never)) throw new InboxError("validation_error", 'sound.when: "messages" or "asks".', { field: "sound.when" });
          next.when = value as NonNullable<typeof next.when>;
          break;
        default:
          // The dialog's marks are the server's to write (below), never the page's.
          throw new InboxError("validation_error", `sound.${field}: not a setting (enabled, volume, when).`, { field: `sound.${field}` });
      }
    }
    if (validateOnly) return soundState();
    saveConfig({ inboxSound: next });
    const kept = loadConfig().inboxSound;
    if (kept?.enabled !== next.enabled || kept?.volume !== next.volume || kept?.when !== next.when) {
      throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    }
    const state = soundState();
    soundRev = Math.max(soundRev + 1, Date.now());
    for (const listener of soundListeners) listener(state, soundRev);
    return state;
  };

  /**
   * Plannotator's appearance (config.json `theme`, the same value plan
   * review, code review and annotate read and write through POST
   * /api/config): the mode and the palette for each half. The Inbox's
   * light/dark toggle and its Settings row write it here, so a choice made in
   * the Inbox holds in the next plan review too, and one made there holds
   * here. null: never chosen (the cookies, else the OS, decide).
   */
  /** Set once the "themes" dialog's record exists (below): a theme saved from the Inbox is looked at again. */
  let themeChooserNoteTheme: () => void = () => {};
  const themeState = (): ThemeConfig | null => {
    const theme = loadConfig().theme;
    return theme && typeof theme === "object" ? theme : null;
  };

  const saveTheme = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new InboxError("validation_error", "theme: { mode?, light?, dark? }.", { field: "theme" });
    }
    const next: ThemeConfig = {};
    for (const [field, value] of Object.entries(input as Record<string, unknown>)) {
      switch (field) {
        case "mode":
          if (value !== "light" && value !== "dark" && value !== "system") {
            throw new InboxError("validation_error", "theme.mode: light, dark or system.", { field: "theme.mode" });
          }
          next.mode = value;
          break;
        case "light":
        case "dark":
          // A palette id: a built-in (packages/ui/themes) or a custom theme in this data dir
          // (`plannotator theme add`, packages/shared/theme-files.ts), and nothing else.
          if (typeof value !== "string" || !THEME_ID.test(value) || !isRegisteredThemeId(dataDir, value)) {
            throw new InboxError("validation_error", `theme.${field}: a palette id (a built-in theme, or one added with plannotator theme add).`, { field: `theme.${field}` });
          }
          next[field] = value;
          break;
        default:
          throw new InboxError("validation_error", `theme.${field}: not a setting (mode, light, dark).`, { field: `theme.${field}` });
      }
    }
    if (Object.keys(next).length === 0) throw new InboxError("validation_error", "theme: mode, light or dark is required.", { field: "theme" });
    if (validateOnly) return themeState();
    saveConfig({ theme: next });
    const saved = themeState();
    if (!saved || Object.entries(next).some(([key, value]) => saved[key as keyof ThemeConfig] !== value)) {
      throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    }
    // A palette picked: the "themes" dialog is no longer needed (shared/inbox/theme-chooser.ts).
    themeChooserNoteTheme();
    return saved;
  };

  /** The name on the person's comments (config.json `displayName`); null when never set. */
  const displayNameState = (): string | null => {
    const name = loadConfig().displayName;
    return typeof name === 'string' && name ? name : null;
  };
  /**
   * The window's text size (config.json `inboxTextSize`): the body size in px
   * the Inbox's type ramp scales from, 12 to 15; 14 (the window as it has
   * always been drawn) while unset or unreadable.
   */
  const textSizeState = (): InboxTextSize => {
    const value = loadConfig().inboxTextSize;
    return isInboxTextSize(value) ? value : INBOX_TEXT_SIZE_DEFAULT;
  };

  const saveTextSize = (input: unknown, validateOnly = false): InboxTextSize => {
    if (!isInboxTextSize(input)) throw new InboxError("validation_error", "text_size: 12, 13, 14 or 15.", { field: "text_size" });
    if (validateOnly) return textSizeState();
    saveConfig({ inboxTextSize: input });
    if (loadConfig().inboxTextSize !== input) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    return input;
  };

  /**
   * The window's font (config.json `inboxFont`): '' (the theme's, the window as
   * it has always been drawn) while unset or unreadable, a generic stack's name
   * or an installed family's name (core `normalizeInboxFont`).
   */
  const fontState = (): string => normalizeInboxFont(loadConfig().inboxFont) ?? '';

  const saveFont = (input: unknown, validateOnly = false): string => {
    const font = normalizeInboxFont(input);
    if (font === null) throw new InboxError("validation_error", "font: a font's name, or '' for the theme's.", { field: "font" });
    if (validateOnly) return fontState();
    saveConfig({ inboxFont: font });
    if (fontState() !== font) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    return font;
  };

  /**
   * The reaction tray's saved emoji (config.json `inboxReactions`, approval
   * "inbox-reaction-tray"): up to INBOX_SAVED_REACTIONS_MAX emoji, each with
   * the person's name for it (optional), in the order saved. Lenient on read
   * (an entry that is not one is dropped), strict on write (a `422`).
   *
   * A window sends one change (`reaction_change`: add, name, change or remove
   * an emoji), applied here to the list as it is now, so two windows (a
   * laptop and a phone) never write over each other's emoji. `reactions`
   * replaces the whole list. `inboxReactionsRev` counts the saves; every
   * answer and `event: reactions` carries it, so a window takes a list only
   * when it is newer than the last it took.
   */
  const reactionsState = (): SharedReactions => {
    const config = loadConfig();
    const rev = config.inboxReactionsRev;
    return {
      reactions: parseInboxSavedReactions(config.inboxReactions) ?? [],
      rev: typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0 ? rev : 0,
      ...(config.inboxReactionsSynced === true ? { synced: true } : {}),
    };
  };
  const reactionsWire = (state: { reactions: InboxReaction[]; rev: number }) => ({ reactions: state.reactions, reactions_rev: state.rev });

  /** The list `body` asks for (`reactions`, else `reaction_change` on the list now), or a `422`. */
  const reactionsWanted = (body: { reactions?: unknown; reaction_change?: unknown }): InboxReaction[] => {
    if (body.reactions !== undefined) {
      const input = body.reactions;
      const list = parseInboxSavedReactions(input);
      // A skill that is not a skill name is refused here (strict on write), not dropped as on read.
      const skillDropped = (entry: unknown, i: number) =>
        !!entry && typeof entry === "object" && (entry as { skill?: unknown }).skill !== undefined && list?.[i]?.skill !== (entry as { skill?: unknown }).skill;
      if (!list || !Array.isArray(input) || list.length !== input.length || input.length > INBOX_SAVED_REACTIONS_MAX || input.some(skillDropped)) {
        throw new InboxError("validation_error", `reactions: up to ${INBOX_SAVED_REACTIONS_MAX} of { emoji: one emoji, label?: string, skill?: a skill name }, each emoji once.`, { field: "reactions" });
      }
      return list;
    }
    const change = parseInboxReactionChange(body.reaction_change);
    if (!change) {
      throw new InboxError("validation_error", "reaction_change: { op: add | remove, emoji } or { op: name, emoji, label } or { op: change, emoji, to } or { op: skill, emoji, skill: a skill name or '' }, each one emoji other than 👍.", { field: "reaction_change" });
    }
    const list = applyInboxReactionChange(reactionsState().reactions, change);
    if (!list) throw new InboxError("validation_error", `reaction_change: your tray already has ${INBOX_SAVED_REACTIONS_MAX} emoji. Remove one to save another.`, { field: "reaction_change" });
    return list;
  };

  const saveReactions = (body: { reactions?: unknown; reaction_change?: unknown }, validateOnly = false): { reactions: InboxReaction[]; rev: number } => {
    const list = reactionsWanted(body);
    const before = reactionsState();
    if (validateOnly) return before;
    // Nothing to change (a name for an emoji another window took out): no write, no event.
    if (JSON.stringify(before.reactions) === JSON.stringify(list)) return before;
    // One set on every linked machine (inbox-reactions-shared.ts): past the newest revision any of them holds.
    return writeReactions(list, nextSharedReactionsRev(before.rev, machines?.reactionsCopies() ?? []));
  };
  const writeReactions = (list: InboxReaction[], rev: number, synced = false): { reactions: InboxReaction[]; rev: number } => {
    saveConfig({ inboxReactions: list, inboxReactionsRev: rev, ...(synced ? { inboxReactionsSynced: true } : {}) });
    const saved = reactionsState();
    if (saved.rev !== rev || JSON.stringify(saved.reactions) !== JSON.stringify(list)) {
      throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    }
    for (const listener of reactionsListeners) listener(list, rev);
    return saved;
  };
  /**
   * A linked machine's saved emoji, read in its list: taken when newer, or merged with this set the first time
   * (inbox-reactions-shared.ts `settleSharedReactions`); every window here hears a change.
   */
  const adoptReactions = (far: SharedReactions): void => {
    const held = reactionsState();
    const next = settleSharedReactions(held, far);
    if (next) writeReactions(next.reactions, next.rev, true);
    else if (!held.synced) saveConfig({ inboxReactionsSynced: true });
  };

  /**
   * How the list's rows look (config.json `inboxRows`, approval "inbox-customize-rows"): the options that are on.
   * Null until a window first saves it, so the first window adopts its browser's old cookies. Lenient on read (a name
   * this build does not know is dropped, so a downgrade or a typo never reads as "never saved"), strict on write (a
   * `422`). `inboxRowsRev` counts the saves: every answer and `event: rows` carries it, so a window takes a look only
   * when it is newer than the last it took, whatever order the answers and events arrive in. `inboxRowsDefaults`
   * says which defaults it was saved under: a look that is exactly those, since replaced, is read as today's
   * (core `inboxRowsSaved`).
   */
  const rowsState = (): { rows: InboxRowsOption[] | null; rev: number } => {
    const config = loadConfig();
    const rev = config.inboxRowsRev;
    return { rows: inboxRowsSaved(inboxRowsRead(config.inboxRows), config.inboxRowsDefaults), rev: typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0 ? rev : 0 };
  };

  /** The look before the last save and who made that save, for Undo and "<agent> changed" (core inbox-rows-words.ts). */
  const rowsLast = (): { prev: InboxRowsOption[] | null; by: InboxRowsBy | null } => {
    const config = loadConfig();
    return { prev: inboxRowsRead(config.inboxRowsPrev), by: inboxRowsBy(config.inboxRowsBy) };
  };
  const saveRows = (input: unknown, validateOnly = false, by: InboxRowsBy | null = null): { rows: InboxRowsOption[]; rev: number } => {
    const rows = inboxRowsList(input);
    if (!rows) throw new InboxError("validation_error", `rows: a list of row options (${INBOX_ROWS_OPTIONS.join(", ")}).`, { field: "rows" });
    const before = rowsState();
    const rev = before.rev + 1;
    if (validateOnly) return { rows, rev };
    // The look before this save is kept (as the windows read it: never saved is the defaults), so one Undo puts it back.
    const prev = before.rows ?? [...INBOX_ROWS_DEFAULT];
    saveConfig({ inboxRows: rows, inboxRowsRev: rev, inboxRowsDefaults: INBOX_ROWS_DEFAULTS_VERSION, inboxRowsPrev: prev, inboxRowsBy: by });
    const saved = rowsState();
    if (saved.rev !== rev || saved.rows?.join() !== rows.join()) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    for (const listener of rowsListeners) listener(rows, rev, { prev, by });
    return { rows, rev };
  };
  /** Undo the last save: the look before it is saved again (so a second undo is a redo). Null: nothing to put back. */
  const undoRows = (by: InboxRowsBy | null): { rows: InboxRowsOption[]; rev: number; prev: InboxRowsOption[] } | null => {
    const { prev } = rowsLast();
    const now = rowsState().rows;
    if (!prev || prev.join() === (now ?? []).join()) return null;
    return { ...saveRows(prev, false, by), prev: now ?? [...INBOX_ROWS_DEFAULT] };
  };
  const rowsWire = (state: { rows: InboxRowsOption[] | null; rev: number }) => ({ rows: state.rows, rows_rev: state.rev, rows_prev: rowsLast().prev, rows_by: rowsLast().by });

  /**
   * The sidebar's layout (config.json `inboxSidebar`, approval "inbox-sidebar-customize"): which items show, their
   * order, top or bottom. Null until first saved (the window draws today's sidebar). Lenient on read (core
   * `inboxSidebarRead`: a name this build does not know is dropped, an item the layout does not name takes its
   * default place), strict on write (a `422`). `inboxSidebarRev` counts the saves, as `inboxRowsRev` does.
   */
  const sidebarState = inboxSidebarState;

  const saveSidebar = (input: unknown, validateOnly = false): { sidebar: InboxSidebarLayout; rev: number } => {
    // An item of a capability that is off (Grid) is never written (inbox-sidebar-save.ts).
    const { sidebar, rev } = saveInboxSidebar(input, { off: inboxSidebarOff(gridOn()), validateOnly });
    if (validateOnly) return { sidebar, rev };
    for (const listener of sidebarListeners) listener(sidebar, rev);
    return { sidebar, rev };
  };
  const sidebarWire = (state: { sidebar: InboxSidebarLayout | null; rev: number }) => ({ sidebar: state.sidebar, sidebar_rev: state.rev });
  // The Connect agent pill switches itself off once, a day after the first agent wrote here, as its Customize switch
  // would (inbox-connect-pill-off.ts): checked at each settings read and each agent message.
  const connectPillOff = createConnectPillOff({ firstAgentAt: () => firstAgentMessageAt(store), saveSidebar: (layout) => saveSidebar(layout) });
  const unsubscribeConnectPill = store.subscribe((line) => {
    if (line.kind !== "message" || !isAgentAuthor(line.record.author)) return;
    connectPillOff.heard(line.record.created_at);
    connectPillOff.check();
  });

  /**
   * The onboarding tour (config.json `inboxTour`, approval
   * "inbox-onboarding-tour"): when it was started, finished or skipped, and
   * whether the first real thread offers notifications once more. Kept per
   * machine, so a port change keeps it.
   */
  const tourState = (): InboxTourState => {
    const value = loadConfig().inboxTour;
    const stamp = (v: unknown) => (typeof v === "string" && v ? v : null);
    return {
      version: typeof value?.version === "number" ? value.version : INBOX_TOUR_VERSION,
      seen_at: stamp(value?.seen_at),
      finished_at: stamp(value?.finished_at),
      skipped_at: stamp(value?.skipped_at),
      notify_again: value?.notify_again === true,
    };
  };

  const saveTour = (input: unknown, validateOnly = false): InboxTourState => {
    const keys = ["seen", "finished", "skipped", "notify_again"];
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).length === 0 ||
      Object.entries(input).some(([key, value]) => !keys.includes(key) || typeof value !== "boolean")
    ) {
      throw new InboxError("validation_error", "tour: { seen?, finished?, skipped?, notify_again? }, each a boolean.", { field: "tour" });
    }
    if (validateOnly) return tourState();
    const change = input as InboxTourChange;
    const now = new Date().toISOString();
    const current = tourState();
    const next: InboxTourState = {
      version: INBOX_TOUR_VERSION,
      seen_at: change.seen ? now : current.seen_at,
      finished_at: change.finished ? now : current.finished_at,
      skipped_at: change.skipped ? now : current.skipped_at,
      notify_again: change.notify_again ?? current.notify_again,
    };
    saveConfig({ inboxTour: next });
    const saved = tourState();
    if (saved.seen_at !== next.seen_at || saved.finished_at !== next.finished_at || saved.skipped_at !== next.skipped_at || saved.notify_again !== next.notify_again) {
      throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    }
    return saved;
  };

  /**
   * The diff layout guided reviews draw (config.json `diffOptions.diffStyle`),
   * the same setting code review reads and writes, so a choice in either holds
   * in the other: `split` or `unified`, null while never chosen.
   */
  const diffStyleState = (): "split" | "unified" | null => inboxDiffOptionsOf(loadConfig().diffOptions).diff_style;
  const diffOptionsState = () => inboxDiffOptionsOf(loadConfig().diffOptions);

  /**
   * The diff display settings (inbox-diff-options.ts): `diff_options`, any of its fields, and the `diff_style`
   * alias, each checked. saveConfig merges diffOptions per field, so code review's other diff options stay.
   */
  const saveDiffOptions = (body: { diff_options?: unknown; diff_style?: unknown }, validateOnly = false) => {
    const change = parseInboxDiffOptionsChange(body);
    if (!change.ok) throw new InboxError("validation_error", change.error, { field: change.field });
    if (validateOnly) return diffOptionsState();
    saveConfig({ diffOptions: change.diffOptions });
    if (!inboxDiffOptionsSaved(change.diffOptions, loadConfig().diffOptions)) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    return diffOptionsState();
  };

  /** Code review's "Semantic changes" switch (config.json `reviewAnalysis.semanticDiff`, inbox-review-analysis.ts). */
  const reviewAnalysisState = () => inboxReviewAnalysisOf(loadConfig().reviewAnalysis);
  const saveReviewAnalysis = (value: unknown, validateOnly = false) => {
    const change = parseInboxReviewAnalysisChange(value);
    if (!change.ok) throw new InboxError("validation_error", change.error, { field: change.field });
    if (validateOnly) return reviewAnalysisState();
    saveConfig({ reviewAnalysis: change.reviewAnalysis });
    const saved = reviewAnalysisState();
    if (saved.semantic_diff !== change.reviewAnalysis.semanticDiff) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    return saved;
  };

  /**
   * The one-time sound dialog, claimed by the page that will show it: a
   * compare-and-set from `dialogDueFor` to `dialogShownFor`, so of several
   * tabs (or a reload) only the first ever gets `show: true`. This computer's
   * page or its owner's on another device (owner ruling 2026-11-11). The server is one process and this runs with no await,
   * so two claims cannot interleave.
   */
  const claimSoundDialog = (load: string | null = null): boolean => {
    if (!soundState().dialog_due) return false;
    // The line of one-time dialogs (shared/inbox/reveals.ts): 40 minutes apart, on any load.
    if (!lineFree("spaced", load)) return false;
    const { dialogDueFor, ...rest } = savedSound();
    saveConfig({ inboxSound: { ...rest, dialogShownFor: dialogDueFor }, ...lineStamp(new Date().toISOString(), true, load) });
    // Not written (a read-only data dir): showing it anyway would show it on every load.
    return loadConfig().inboxSound?.dialogShownFor === dialogDueFor;
  };

  // Release builds decide the dialog at start, from what was here before:
  // - a fresh install (no Inbox ran here) never sees it: it is marked shown,
  //   and the notification ask line says the sound is on;
  // - someone who used an earlier Inbox, on this version for the first time
  //   (or after a build that recorded no version), gets it due, kept in
  //   config.json until a page on this computer claims it, so a start that
  //   ends before any window opens (a --background start) does not lose it.
  if (normalizeStableVersion(version) !== null) {
    const sound = soundState();
    if (sound.dialog_shown_for === null && !sound.dialog_due) {
      if (!usedBefore) saveConfig({ inboxSound: { ...savedSound(), dialogShownFor: version } });
      else if (previousInboxVersion !== version) saveConfig({ inboxSound: { ...savedSound(), dialogDueFor: version } });
    }
  }

  /**
   * The one-time "Choose how your list looks" dialog: `due` while it waits for a page on this computer to claim it.
   * Decided at the first release start of each version (inbox-list-intro.ts): version 2, the three looks (approval
   * "inbox-rows-dialog"), is due once for everyone, fresh installs and those who saw version 1 included. The page
   * waits for a list of five threads or more.
   */
  const listIntroState = () => {
    const config = loadConfig();
    // Never for someone who already picked a look (the owner, 2026-11-09: "Yes, skip it for them"), read live: a
    // pick before its moment drops it, and it no longer holds the dialogs behind it.
    return { due: listIntroDue(config.inboxListIntro) && !listIntroLookPicked(config) };
  };
  const listIntroMinThreads = INBOX_REVEALS.find((entry) => entry.id === "list_intro")?.minThreads ?? 0;
  /** The threads the person's list can hold: this computer's and the linked ones'. */
  const threadsHeld = () => store.threadIds("all").length + (machines?.rows().length ?? 0);
  /** Due, with the threads the dialog waits for: what holds the dialogs after it back. */
  const listIntroWaits = () => listIntroState().due && threadsHeld() >= listIntroMinThreads;
  if (normalizeStableVersion(version) !== null) {
    const next = listIntroAtStart(loadConfig().inboxListIntro, new Date().toISOString());
    if (next) saveConfig({ inboxListIntro: next });
  }

  /**
   * The "themes" dialog (approval "inbox-theme-chooser"; `theme_chooser` in shared/inbox/reveals.ts, who it is for in
   * shared/inbox/theme-chooser.ts): decided at the first release start of the version that ships it, as the tab icon's
   * is. Someone on the default theme gets it due (config.json `inboxThemeChooser.dueAt`), a fresh install too, from its
   * first day. Anyone on another theme is marked as not needing it (`notNeededAt`), then or at
   * any later look (each start, a theme saved from the Inbox, a claim), and going back to the default theme never
   * brings it up. A dev build decides nothing.
   */
  const themeChooserLookNow = () => {
    if (normalizeStableVersion(version) === null) return;
    const config = loadConfig();
    const next = themeChooserLook(config.inboxThemeChooser, config.theme, new Date().toISOString());
    if (next) saveConfig({ inboxThemeChooser: next });
  };
  themeChooserLookNow();
  themeChooserNoteTheme = themeChooserLookNow;
  /** Due, never marked as not needed, and on the default theme now (read live: a theme picked anywhere drops it). */
  const themeChooserUndecided = () => {
    const config = loadConfig();
    return themeChooserOpen(config.inboxThemeChooser, config.theme);
  };
  /**
   * The page that is about to show the dialog claims it: only the first claim ever gets `show: true`, so two tabs
   * never both show it. This computer's page or its owner's on another device.
   * No await between the read and the write, so two claims cannot interleave.
   */
  const claimListIntro = (load: string | null = null): boolean => {
    if (!listIntroState().due || !lineFree("spaced", load)) return false;
    const at = new Date().toISOString();
    // A one-time announcement: it keeps the line's day and spacing (shared/inbox/reveals.ts). A dev build never stamps
    // that clock.
    saveConfig({ inboxListIntro: { ...loadConfig().inboxListIntro, shownAt: at }, ...lineStamp(at, true, load) });
    // Not written (a read-only data dir): showing it anyway would show it on every load.
    return loadConfig().inboxListIntro?.shownAt === at;
  };

  /**
   * The one-time Snooze announcement (approval "inbox-snooze-announce"; the rules are inbox-snooze-intro.ts):
   * due on a release build for someone who first used the Inbox two days ago or more, never snoozed and never saw it.
   * Decided live, not at start: the two days pass while the Inbox runs. A dev build reads and writes nothing.
   */
  const snoozeIntroRelease = normalizeStableVersion(version) !== null;
  /** First use from the event log; undefined when a line could not be read (worked out again next time). */
  const snoozeIntroFirstUseOfLog = (): string | null | undefined => {
    try {
      return snoozeIntroFirstUse(store.changesSince(0));
    } catch (error) {
      if (!(error instanceof InboxCatchUpError)) throw error;
      return undefined;
    }
  };
  /** The saved state, with first use filled in from the event log when it is missing (an empty log at the backfill). */
  const snoozeIntroSaved = (): SnoozeIntroSaved | undefined => {
    const saved = loadConfig().inboxSnoozeIntro;
    if (!snoozeIntroRelease || !saved || saved.firstUseAt) return saved;
    const firstUseAt = snoozeIntroFirstUseOfLog();
    if (!firstUseAt) return saved;
    saveConfig({ inboxSnoozeIntro: { ...saved, firstUseAt } });
    return { ...saved, firstUseAt };
  };
  // The backfill, once, at the first release start that knows the key (an upgrade): first use from the event log, and
  // a snooze running now is a snooze the person made.
  if (snoozeIntroRelease && loadConfig().inboxSnoozeIntro === undefined) {
    const firstUseAt = snoozeIntroFirstUseOfLog();
    if (firstUseAt !== undefined) saveConfig({ inboxSnoozeIntro: { ...(firstUseAt ? { firstUseAt } : {}), ...(store.snoozes().length > 0 ? { snoozedAt: new Date().toISOString() } : {}) } });
  }
  /**
   * Whether it is due, and for this page: the owner's (this computer or their phone). Its own
   * rules, and the reveals' queue (shared/inbox/reveals.ts): the one-day spacing, and the Board going first once Snooze waited
   * three days for its moment.
   */
  const snoozeIntroState = (load: string | null = null) => ({
    due: revealNow(load) === "snooze",
  });
  /** The person snoozed something: the dialog never shows. Once; a dev build marks too (only showing is release-only). */
  const markSnoozeUsed = () => {
    const saved = loadConfig().inboxSnoozeIntro;
    if (saved?.snoozedAt) return;
    saveConfig({ inboxSnoozeIntro: { ...saved, snoozedAt: new Date().toISOString() } });
  };
  /**
   * The page about to show it claims it: only the first claim ever gets `show: true` (no await between the read and
   * the write, so two claims cannot interleave). A claim that could not be saved shows nothing.
   */
  const claimSnoozeIntro = (load: string | null = null): boolean => {
    if (!snoozeIntroState(load).due) return false;
    const at = new Date().toISOString();
    // One save: the stamp and the line's.
    return saveConfig({ inboxSnoozeIntro: { ...loadConfig().inboxSnoozeIntro, shownAt: at }, inboxReveals: revealStamp(loadConfig().inboxReveals, at, { spaced: true, load }) });
  };

  /** Settings → About's switches: update checks, auto-update, and sessions' auto reload (inbox-update-switches.ts). */
  const updatesState = updateSwitchesState;

  /**
   * "Open Plannotator at plannotator.localhost" (#2184): config.json `urlHost:
   * "plannotator.localhost"`, shared with plan review, code review and
   * annotate. `env` is PLANNOTATOR_URL_HOST when set and `url_host` another
   * config.json `urlHost`: either locks the switch. Applies from the next start.
   */
  const cookieHostWire = () => {
    const state = cookieHostState();
    return { on: state.on, env: state.env ?? null, url_host: state.urlHost ?? null };
  };

  /** Save the cookie switch. `validateOnly`: check the input and write nothing. */
  const saveCookieHostSwitch = (input: unknown, validateOnly = false) => {
    if (typeof input !== "boolean") throw new InboxError("validation_error", "cookie_host: must be a boolean.", { field: "cookie_host" });
    if (validateOnly) return cookieHostWire();
    const { outcome } = saveCookieHost(input);
    if (outcome === "env") throw new InboxError("cookie_host_env_decides", "PLANNOTATOR_URL_HOST decides this setting.", { cookie_host: cookieHostWire() });
    if (outcome === "url_host") throw new InboxError("cookie_host_url_host_in_use", "config.json already sets urlHost; it is not replaced.", { cookie_host: cookieHostWire() });
    if (outcome === "failed") throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    return cookieHostWire();
  };

  /**
   * Settings → General → Start at login (inbox-start-at-login.ts), this computer's own: null where there is none (Windows,
   * a source run, Linux without a systemd user manager). An Inbox under a test keeps the item under its own home.
   */
  const startAtLoginOptions = () => {
    const { platform, env } = process;
    if (!binaryPath || (platform !== "darwin" && platform !== "linux")) return null;
    if (platform === "linux" && !existsSync(join(env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`, "systemd"))) return null;
    const home = env.PLANNOTATOR_TEST_SANDBOX || env.NODE_ENV === "test" ? join(dataDir, "agents-home") : homedir();
    return { platform, home, dataDir, program: isManagedBinary(binaryPath) ? managedBinaryPath() : binaryPath };
  };
  const startAtLoginWire = () => {
    const options = startAtLoginOptions();
    return options ? { start_at_login: { on: startsAtLogin(options) } } : {};
  };
  const checkStartAtLogin = (input: unknown): boolean => {
    const on = (input as { on?: unknown } | null)?.on;
    if (typeof on !== "boolean" || !startAtLoginOptions()) throw new InboxError("validation_error", "start_at_login: { on: boolean }, on macOS and on Linux with systemd.", { field: "start_at_login" });
    return on;
  };
  const saveStartAtLogin = (on: boolean) => {
    try {
      setStartAtLogin(startAtLoginOptions()!, on);
    } catch (error) {
      throw new InboxError("start_at_login_not_saved", `Start at login could not be changed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /**
   * Decision mode (Settings → Capabilities, the owner 2026-11-24): on unless the person turned it off (config.json
   * `inboxDecisionMode`, or the old `experimental.decisionMode`: shared `inboxDecisionModeOn`). A window feature
   * only: nothing an agent reads changes. Read on every request; every window follows a save through
   * `event: capabilities`, as the Board's.
   */
  const decisionModeOn = () => inboxDecisionModeOn(loadConfig());
  /** Its wire: `env` false while PLANNOTATOR_EXPERIMENTAL turns it off (Settings locks the switch then), else null. */
  const decisionModeWire = () => ({ on: decisionModeOn(), env: inboxDecisionModeEnvOff() ? (false as const) : null });
  const saveDecisionMode = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "decision_mode: { on: boolean }.", { field: "decision_mode" });
    }
    const on = (input as { on: boolean }).on;
    // PLANNOTATOR_EXPERIMENTAL=-decision-mode decides (as it did while experimental): saving on would change nothing.
    if (on && inboxDecisionModeEnvOff()) {
      throw new InboxError("experimental_env_decides", "PLANNOTATOR_EXPERIMENTAL is set in this Inbox's environment, so decision mode stays off.", { field: "decision_mode" });
    }
    if (validateOnly) return decisionModeWire();
    const was = decisionModeOn();
    saveConfig({ inboxDecisionMode: on });
    if (decisionModeOn() !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    if (was !== on) for (const listener of capabilityListeners) listener("decision_mode");
    return decisionModeWire();
  };
  /**
   * Experimental features (config.json `experimental`, PLANNOTATOR_EXPERIMENTAL
   * wins): each switch, and whether the env var decides it. Read on every
   * request, so a switch applies at once.
   */
  /** Grid (approval "inbox-agent-grid"), off by default: its sidebar row is never saved while it is off. */
  const gridOn = () => resolveExperimental(loadConfig(), "grid");
  /** Swarm (docs/agent-guides/inbox-swarm.md), off by default: Settings → Capabilities, config `experimental.swarm` (a historical name), or PLANNOTATOR_EXPERIMENTAL=swarm. */
  const swarmOn = () => resolveExperimental(loadConfig(), "swarm");
  // Off, no ghost thread's words wait for any agent (store.ts `isSwarmMember`): no wake hands them.
  store.setSwarmSwitch(swarmOn);
  /** The thread's side pane, "Work and decisions" (docs/agent-guides/inbox-window.md), off by default: a window feature only, nothing an agent reads. */
  const threadPaneOn = () => resolveExperimental(loadConfig(), "thread-pane");
  /** `coordinator` (docs/agent-guides/inbox-coordinator.md), off by default, this computer's own: never a capability shared with a linked computer. */
  const coordinatorOn = () => options.coordinator ?? resolveExperimental(loadConfig(), "coordinator");
  /** A linked computer's streams that asked `coordinators=1`: told when the switch turns, either way, so it reads again (its 404 then is none). */
  const coordinatorSwitchListeners = new Set<() => void>();
  /** `super` (`PLANNOTATOR_EXPERIMENTAL=super`), off by default, local-only while Step 1 proves storage and pacing. */
  const superThreadsOn = () => resolveExperimental(loadConfig(), "super");
  /** `assistant` (docs/agent-guides/inbox-assistant.md), off by default: the Inbox assistant. */
  const assistantOn = () => resolveExperimental(loadConfig(), "assistant");
  /** `spaces` (docs/agent-guides/inbox-spaces.md), off by default and hidden: local spaces' store, tools and routes. */
  const spacesOn = () => resolveExperimental(loadConfig(), "spaces");
  /** `subagents` (docs/agent-guides/inbox-subagents.md), off by default and hidden: a Claude Code session's subagents under its thread. */
  /** Where the person's Claude Code keeps its files. CLAUDE_CONFIG_DIR may be set only in their shell. */
  const claudeDirsHere = () => options.agentClose?.claudeDirs?.() ?? (process.env.PLANNOTATOR_TEST_SANDBOX ? [] : [launch.shellClaudeDir(), process.env.CLAUDE_CONFIG_DIR, join(options.openInHome ?? homedir(), ".claude")].filter((dir): dir is string => !!dir));
  const subagentsOn = () => resolveExperimental(loadConfig(), "subagents");
  /** Another word each time this Inbox starts, so every session tells it its whole list again. */
  const subagentsWanted = crypto.randomUUID();
  /** Each session's connection that was told so: its first poll is answered at once, so one that starts a subagent right away shows it. */
  const subagentsToldTo = new Map<string, unknown>();
  /**
   * Agents in the cloud on the person's boat and Conductor accounts: on by default, and nothing goes to either until
   * one is linked. Off (`cloud-agents`), no request goes to either (every one goes through `cloudAccounts.fetch` below),
   * their routes answer as unknown ones do, and no window or agent is told of them. A linked key stays where it is kept.
   */
  const cloudAgentsOn = () => (typeof options.cloudAgents === "function" ? options.cloudAgents() : options.cloudAgents) ?? resolveExperimental(loadConfig(), "cloud-agents");
  // A person's clicks in an agent's html block (inbox-artifact-actions.ts): hidden behind experimental.views.
  const viewsOn = () => options.views ?? resolveExperimental(loadConfig(), "views");
  /** Super Thread readers and the Inbox assistant's agent are woken through one queue (`superThreads.curateWakes`). */
  const readerWakesOn = () => superThreadsOn() || assistantOn();
  /** The message is in a live coordinator's chat, with the switch on (its replies keep no tags). Off: nothing is read. */
  /** Whether `session` is the agent of this chat now: its owner, or the session its conversation goes on in. */
  const agentOfChat = (threadId: string, session: string): boolean => {
    const owner = store.threadOwner(threadId)?.session;
    return !!owner && (owner === session || live.inheritedBy(session).includes(owner));
  };
  /**
   * Whether `session` coordinates now: the agent of a coordinator's chat the person has not stopped, by this Inbox's own
   * record. Never by what a session says. One a coordinator started is not one, nor is one whose chat went to another.
   */
  const coordinating = (session: string): boolean => coordinatorOn() && coordinators.switchChats().some((c) => !c.ended_at && agentOfChat(c.thread_id, session));
  store.setCoordinatorOver((id) => !coordinatorOn() || coordinators.switchChats().some((c) => c.id === id && !!c.ended_at));
  const inCoordinatorChat = (messageId: string) => coordinatorOn() && coordinators.chat(store.message(messageId)?.thread_id ?? "") !== null;
  /**
   * The Board (approval "inbox-board", 2026-10-26): on only when the person
   * turned it on (config.json `inboxBoard`), and only in a build that has the
   * card action at all (INBOX_CARD_ACTION_ON). Read on every request, never
   * cached: turning it off takes effect at the next request, with no timer
   * and no lock. Cards are never deleted by it.
   */
  const boardOn = () => INBOX_CARD_ACTION_ON && (options.board ?? loadConfig().inboxBoard === true);
  const saveBoard = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "board: { on: boolean }.", { field: "board" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: boardOn() };
    const was = boardOn();
    saveConfig({ inboxBoard: on });
    if ((loadConfig().inboxBoard === true) !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    // Every window follows at once (its sidebar's Board row, its Settings switch), as the Checklist's.
    if (was !== boardOn()) for (const listener of capabilityListeners) listener();
    return { on: boardOn() };
  };
  /**
   * The Checklist switch (approval "inbox-thread-steps", 2026-11-03; on for everybody since the owner's 2026-12-04
   * decision): whether the window shows checklists. On unless the person turned it off (config.json `inboxSteps`
   * false; unset is on, so someone who never touched it sees it, and an explicit off from before stays off). Off, the
   * window shows no checklist and Tidy has no steps rule; agents still keep their lists (`agentStepsOn`). Read on every
   * request; the lists kept are never deleted by it.
   */
  const stepsOn = () => options.steps ?? loadConfig().inboxSteps !== false;
  /**
   * Thread steps for agents: the `steps` action and field, read_thread's lines, the wake lines and the compaction
   * count, for every agent whatever the person's switch says (the owner, 2026-12-04). Not while code review only,
   * which lists none of the full Inbox's actions.
   */
  const agentStepsOn = () => reviewOnly.words().action("steps");
  /**
   * A Tidy wake that listed only steps, not yet delivered, once steps are off: withdrawn, so no turn goes out
   * (amendment 2: turning the switch off stops a Tidy that is already running). Recorded delivered by the Inbox
   * itself (`INBOX_TIDY_WITHDRAWN_HOST`): no connection, wake or next call hands it, and the run reads "nothing".
   * Every such wake when the switch turns off; and one at a time (`withdrawnTidy`) as a poll or an MCP next call is
   * about to hand it (a switch turned off in config.json by hand), so the off state scans nothing more per poll.
   */
  const withdraw = (note: InboxMessage) => {
    try {
      // Never `recordDelivery`: that would settle the person's earlier replies in the thread as read.
      store.recordTidyWithdrawn(note.id, INBOX_TIDY_WITHDRAWN_HOST);
    } catch {
      // Gone or no longer this session's: nothing to withdraw.
    }
  };
  const withdrawStepsOnlyTidies = () => {
    if (!stepsOn()) for (const note of inboxTidyStepsOnlyWakes(store)) withdraw(note);
  };
  /** Whether a pending item is a steps-only Tidy wake with steps off; if so, it is withdrawn now. */
  const withdrawnTidy = (item: InboxMessage): boolean => {
    if (!item.tidy?.wake || !inboxTidyIsStepsOnly(item.body) || stepsOn()) return false;
    withdraw(item);
    return true;
  };
  const saveSteps = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "steps: { on: boolean }.", { field: "steps" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: stepsOn() };
    const was = stepsOn();
    saveConfig({ inboxSteps: on });
    if ((loadConfig().inboxSteps !== false) !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    // Every window follows at once (its Settings switch, the thread's steps button).
    if (was !== stepsOn()) for (const listener of capabilityListeners) listener();
    if (was && !stepsOn()) withdrawStepsOnlyTidies();
    return { on: stepsOn() };
  };

  /**
   * Floating reply drafts (approval "inbox-reply-floaters"; the owner, 2026-11-08: off by default): on only when the
   * person turned it on (config.json `inboxFloatDrafts`). Off or unset, a reply draft stays in Drafts and never floats
   * in the corner. A window preference, so nothing an agent reads changes. `event: capabilities` names it only while it
   * is on or when it was the change, so a frame stays as it was for everyone who never turned it on.
   */
  const floatDraftsOn = () => loadConfig().inboxFloatDrafts === true;
  const saveFloatDrafts = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "float_drafts: { on: boolean }.", { field: "float_drafts" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: floatDraftsOn() };
    const was = floatDraftsOn();
    saveConfig({ inboxFloatDrafts: on });
    if ((loadConfig().inboxFloatDrafts === true) !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    if (was !== floatDraftsOn()) for (const listener of capabilityListeners) listener("float_drafts");
    return { on: floatDraftsOn() };
  };

  /**
   * The warning before a Mark read that sets questions aside (the owner's ask, 2026-11-10): on unless the person
   * ticked "Don't show this again" (config.json `inboxMarkReadWarning: false`). A window preference: nothing an agent
   * reads changes. `event: capabilities` names it only when it was the change, so every other window stops (or
   * starts) asking at once, and a frame stays as it was for everyone else.
   */
  const markReadWarningOn = () => loadConfig().inboxMarkReadWarning !== false;
  const saveMarkReadWarning = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "mark_read_warning: { on: boolean }.", { field: "mark_read_warning" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: markReadWarningOn() };
    const was = markReadWarningOn();
    saveConfig({ inboxMarkReadWarning: on });
    if (markReadWarningOn() !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    if (was !== on) for (const listener of capabilityListeners) listener("mark_read_warning");
    return { on };
  };

  /**
   * "Put new messages straight into the list" (the owner, 2026-12-09; config.json `inboxStraightIn`, off unless true):
   * on, every window adopts new agent activity as it lands instead of holding it behind "N new · Show". A window
   * preference, as the Mark read warning: nothing an agent reads changes, and `event: capabilities` names it only when
   * it was the change, so every other window follows at once.
   */
  const straightInOn = () => loadConfig().inboxStraightIn === true;
  const saveStraightIn = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "straight_in: { on: boolean }.", { field: "straight_in" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: straightInOn() };
    const was = straightInOn();
    saveConfig({ inboxStraightIn: on });
    if (straightInOn() !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    if (was !== on) for (const listener of capabilityListeners) listener("straight_in");
    return { on };
  };

  /**
   * Thread panes, several threads side by side (config.json `inboxSplitView`; Settings → General → Appearance, off
   * unless the person turned it on; docs/agent-guides/inbox-window.md "Free layout"). A window preference: nothing an
   * agent reads changes. `event: capabilities` names it only when it was the change, so every window, the one that
   * saved it too, turns the panes on or off at once, with no reload.
   */
  const splitViewOn = () => loadConfig().inboxSplitView === true;
  const saveSplitView = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "split_view: { on: boolean }.", { field: "split_view" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: splitViewOn() };
    const was = splitViewOn();
    saveConfig({ inboxSplitView: on });
    if (splitViewOn() !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    if (was !== on) for (const listener of capabilityListeners) listener("split_view");
    return { on };
  };

  /**
   * The thread's message rail (config.json `inboxThreadTicks`; packages/inbox/parts/ThreadTickRail.tsx), off unless the
   * person turned it on from the thread's ⋯ menu (the owner, 2026-12-13: not shown by default, for everyone; a person
   * who never chose has no key, so only a saved `true` shows it). A window preference: nothing an agent reads changes.
   * `event: capabilities` names it only when it was the change, so every window hides or shows the rail at once.
   */
  const threadTicksOn = () => loadConfig().inboxThreadTicks === true;
  const saveThreadTicks = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "thread_ticks: { on: boolean }.", { field: "thread_ticks" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: threadTicksOn() };
    const was = threadTicksOn();
    saveConfig({ inboxThreadTicks: on });
    if (threadTicksOn() !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    if (was !== on) for (const listener of capabilityListeners) listener("thread_ticks");
    return { on };
  };

  /**
   * The list's "Show archived" (approval "inbox-archived-group", off by default): one switch on every linked machine
   * (inbox-show-archived.ts). `event: show-archived` tells every window, and a linked machine that asks
   * (`show-archived=1`), which then reads this list and takes the newer switch.
   */
  const showArchived = createShowArchived({
    load: () => loadConfig().inboxShowArchived,
    save: (value) => saveConfig({ inboxShowArchived: value }),
    self: () => machines?.selfId ?? null,
    far: () => machines?.showArchivedCopies() ?? [],
  });
  const showArchivedSwitch = (input: unknown): boolean => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "show_archived: { on: boolean }.", { field: "show_archived" });
    }
    return (input as { on: boolean }).on;
  };
  const saveShowArchived = (on: boolean): InboxShowArchived => {
    try {
      return showArchived.set(on);
    } catch (cause) {
      throw new InboxError("config_not_saved", cause instanceof Error ? cause.message : String(cause));
    }
  };

  /**
   * Code review in the Inbox (approval "inbox-code-review-direction",
   * 2026-11-03): on only when the person turned it on (config.json
   * `inboxCodeReview`). Off or unset, agents get nothing of it (no
   * submit_guide `review` field, no skill in the catalog) and the window
   * shows nothing new. Read on every request.
   */
  // Code review only (inbox-review-only.ts) holds it on, whatever its own key says: the mode never hangs on a second switch.
  const codeReviewOn = () => options.codeReview ?? (loadConfig().inboxCodeReview === true || reviewOnlyHere());
  const branchReviewsOn = () => codeReviewOn() && (options.branchReviews ?? loadConfig().inboxBranchReviews === true);
  if (!codeReviewOn()) pulls.forgetSaved();
  /**
   * System (approval "system-inbox"): a drawing of each project, shown only while Code review is on. The one
   * reading every System route and the settings answer use. `systemSwitchOn` is the person's switch alone
   * (Settings → Capabilities → System, config.json `inboxSystem`), which Settings shows only while Code review is on.
   */
  const system = systemSwitch({
    codeReviewOn,
    saved: () => loadConfig().inboxSystem === true,
    fixed: options.system,
    save: (on) => saveConfig({ inboxSystem: on }),
    // Every window follows at once (its Settings switch, the Reviews System button).
    changed: () => {
      for (const listener of capabilityListeners) listener();
    },
  });
  const systemOn = system.on;
  /** The switch's state for the window: present only while Code review is on (the row shows only then). */
  const systemWire = system.wire;
  /** The open PRs' files by head commit, for "Open PRs that change this" (read again only for a PR that moved). */
  const systemFiles = systemFilesCache();
  /**
   * Chapter diagrams, under Code review (Settings → Capabilities): on unless the person turned it off (config.json
   * `inboxChapterDiagrams`). Off, get_guide_brief, submit_guide's `guide` field and the review skills name no chapter
   * diagram, and the window draws one that still arrives folded. Read on every request.
   */
  const chapterDiagramsOn = () => options.chapterDiagrams ?? inboxChapterDiagramsOn(loadConfig());
  /** The switch's state for the window: present only while Code review is on (the row shows only then), as System's. */
  const chapterDiagramsWire = (): { chapter_diagrams?: { on: boolean } } => (codeReviewOn() ? { chapter_diagrams: { on: chapterDiagramsOn() } } : {});
  const saveChapterDiagrams = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "chapter_diagrams: { on: boolean }.", { field: "chapter_diagrams" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: chapterDiagramsOn() };
    const was = chapterDiagramsOn();
    saveConfig({ inboxChapterDiagrams: on });
    if (inboxChapterDiagramsOn(loadConfig()) !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    // Every window follows at once (its Settings switch, the review skills it pastes, a chapter diagram's fold).
    if (was !== chapterDiagramsOn()) for (const listener of capabilityListeners) listener();
    return { on: chapterDiagramsOn() };
  };
  /** The canvas in every thread (inbox-canvas-switch.ts): on, with no row in Settings; only config.json `inboxCanvas: false` (or `plannotator inbox capability canvas off`) turns it off. */
  const canvasCap = canvasSwitch({
    saved: () => inboxCanvasOn(loadConfig()),
    fixed: options.canvas,
    save: (on) => saveConfig({ inboxCanvas: on }),
    // Every window follows, and each linked machine's stream asks again with or without its canvas frames and jobs.
    changed: () => {
      capabilityListeners.forEach((listener) => listener());
      machines?.canvasChanged();
    },
  });
  const saveCodeReview = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "code_review: { on: boolean }.", { field: "code_review" });
    }
    const on = (input as { on: boolean }).on;
    if (validateOnly) return { on: codeReviewOn() };
    // Code review only holds it on: off changes nothing here (the Full Inbox switch is the one way out).
    if (!on && reviewOnlyHere()) return { on: codeReviewOn() };
    const was = codeReviewOn();
    saveConfig({ inboxCodeReview: on });
    if ((loadConfig().inboxCodeReview === true) !== on) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    // Every window follows at once (its Settings switch, the review cards, the "/" list).
    if (was !== codeReviewOn()) for (const listener of capabilityListeners) listener("code_review");
    return { on: codeReviewOn() };
  };
  /** The Inbox for code review only (inbox-review-only.ts): Settings' Full Inbox row, the welcome, the agent words. */
  const reviewOnly = createReviewOnly({
    load: () => loadConfig(),
    save: (patch) => saveConfig(patch),
    fixed: options.reviewOnly,
    release: snoozeIntroRelease,
    // Every flip: the notes are made to match (retried until they do), then the automatic add a full Inbox runs.
    syncNotes: async () => {
      await agentNotes.sync();
      await autoNotes();
    },
    changed: () => {
      for (const listener of capabilityListeners) listener();
    },
    // Back to the full Inbox: Code review, on, is the person's newest flip of it (shared again from now on).
    codeReviewFlipped: () => capabilitySet.flipped(["code_review"]),
  });


  /**
   * The line of one-time dialogs (approval "inbox-feature-reveal", and its schedule, "inbox-one-time-dialogs"; the queue
   * is packages/shared/inbox/reveals.ts): the update-day dialogs (sound, list options, voice, the tab icon), then Snooze, the Board
   * and the Checklist, with the agent note keeping the day. Read live: the days pass while the Inbox runs. A dev build
   * decides nothing.
   * The Board can be revealed only while config.json `inboxBoard` is unset (nobody decided): `true` and `false` are
   * the person's (a `true` from 0.28.49's reveal, which turned it on at the claim, is theirs now and never touched), and
   * a test's `board` option decides it too.
   */
  const boardUndecided = () => INBOX_CARD_ACTION_ON && options.board === undefined && loadConfig().inboxBoard === undefined;
  /** The personal agents dialog: open while no personal agent is connected (core/inbox-personal-agents.ts). */
  const noPersonalAgent = () => !personalAgentConnectedHere({ dataDir, config: loadConfig(), store });
  const agentRulesUnset = () => {
    const config = loadConfig();
    const rules = rulesOfConfig(config);
    return rules.shared === null && INBOX_PROMPT_HOSTS.every((host) => rules.runtimes[host] === null);
  };
  // Code review's one-time offer shown at all (`CODE_REVIEW_OFFER_SHOWN`, off since 0.29.6; a test may decide it), and
  // the line's queue with the offer as that says (and a test's `revealShown`): every reveal rule below reads this queue.
  const codeReviewOfferShown = options.codeReviewOffer ?? CODE_REVIEW_OFFER_SHOWN;
  // Grid's removal notice too (`GRID_REMOVAL_NOTICE_ON`, held back; a test may decide it, by `gridNotice` or `revealShown`).
  const revealTable = revealsWithShown({ grid_notice: options.gridNotice ?? GRID_REMOVAL_NOTICE_ON, ...options.revealShown }, revealsWithCodeReviewOffer(codeReviewOfferShown));
  /** The entry is on in this Inbox's queue: an entry off (the Board's and Routines' offers, Grid's notice while held) is never open, next or claimed. */
  const revealShown = (id: RevealId) => revealTable.some((entry) => entry.id === id && entry.enabled);
  // Who Code review's offer is for, decided at the first release start that shows it, as the tab icon's is
  // (inbox-code-review-offer.ts): someone who used an earlier Inbox is marked due; a fresh install never sees it.
  if (codeReviewOfferShown && normalizeStableVersion(version) !== null) {
    const mark = codeReviewOfferAtStart(loadConfig().inboxReveals?.code_review, loadConfig().inboxCodeReview !== undefined, usedBefore, new Date().toISOString());
    if (mark) saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, code_review: mark } });
  }
  /**
   * Code review's one-time offer (approval "code-review-offer-card", 2026-11-06; its slot: `CODE_REVIEW_OFFER` in
   * shared/inbox/reveals.ts): only for someone who used an earlier Inbox (marked due at a release start, above), only
   * while config.json `inboxCodeReview` is unset (nobody decided; `false` is the person's own off; `true` is theirs
   * too), and only while the offer is shown at all: `CODE_REVIEW_OFFER_SHOWN` (held from 2026-11-17, shown again from
   * the release after 2026-11-23, approval "inbox-code-review-offer": "for people who already use the Inbox"; off again
   * from 0.29.6, when it is never open and nothing is marked at a release start).
   */
  const codeReviewUndecided = () =>
    codeReviewOfferShown && options.codeReview === undefined && loadConfig().inboxCodeReview === undefined && codeReviewOfferDue(loadConfig().inboxReveals?.code_review);
  /**
   * The offers the line claims for itself (approval "inbox-one-time-dialogs"): each one's "undecided" (the person never
   * set its switch). The claim stamps `inboxReveals[id]` with the page's key and turns nothing on; its dialog's "Turn it
   * on" writes the switch. A registered offer (Bro mode, the view choice) adds its own here, and its id to `INBOX_REVEALS`.
   */
  /**
   * The "Star the repo" ask (approval "star-ask"; packages/shared/star-ask.ts): open while no surface showed or answered
   * it (config.json `starAsk`, shared with plan review, code review and annotate), in a release build. It stands aside
   * from the line (reveals.ts `aside`): the line gives it its day and a free moment, never a turn; its claim
   * (`claimStarReveal`, inbox-star-ask.ts) runs the already-starred check before any stamp and stamps nothing of the line.
   */
  const starUndecided = () => {
    if (!starAskEnabled()) return false;
    const config = loadConfig();
    return starAskOpen(readStarAskRecord(config), (config as { starAsk?: unknown }).starAsk);
  };
  const starAsk = createStarAsk({ store: configStarAskStore, run: runGh, enabled: () => starAskEnabled(), returning: () => true });
  const lineOffers: Partial<Record<RevealId, (state?: RevealState, now?: Date) => boolean>> = {
    // The welcome to the code review Inbox (inbox-review-only.ts): while code review only, once `--review` asked for it.
    review_welcome: () => reviewOnly.welcomeOpen(),
    code_review: codeReviewUndecided,
    board: boardUndecided,
    // Routines (shared/inbox/routines-intro.ts): offered here and never decided, no routine made, launches on, and three
    // good days of sends. Read once the routines module exists (`routinesIntroUndecided`), on a release build only.
    // Inside the line's state (`state`, `now`), the walk waits while the line would refuse it anyway (its tenure).
    routines: (state, now) => routinesIntroUndecided(state && now ? () => routinesIntroWaits(state, now) : undefined),
    // The Checklist's dialog is retired (the checklist is on for everybody): no `steps` here, so an older page's claim
    // or Not now for it is refused, and its old `inboxReveals.steps` stamps are read by nothing.
    agent_rules: agentRulesUnset,
    personal_agents: noPersonalAgent,
    // Work and decisions (reveals.ts `thread_pane`): open while the person never set the switch, read live (config.json
    // `experimental.threadPane`; a flip on a linked computer is saved here too, inbox-capability-set.ts, so it closes),
    // and while no PLANNOTATOR_EXPERIMENTAL decides it. The page brings the moment: a thread that would fill the pane.
    thread_pane: () => parseExperimentalEnv("thread-pane") === undefined && typeof savedExperimental(loadConfig(), "thread-pane") !== "boolean",
    // Bro mode's offer is off (`BRO_OFFER_SHOWN`: the writing style, on for everyone, replaced it, 2026-12-08), so the
    // queue's guard (`revealShown`) never opens or claims it. Listed only so an older page's claim answers `show: false`
    // rather than 422; there is no switch left to be undecided. Its old `inboxReveals.bro` stamps still parse.
    bro: () => false,
    // The grill-me tip (shared/inbox/grill-me-tip.ts): nothing to decide, so open until shown; its need (the gap) is
    // read in `revealState`, only while it is unshown and could go today.
    grill_me_tip: () => true,
    star: starUndecided,
    // "Which view do you prefer?" (reveals.ts `view_choice`) is retired (2026-12-16, Simple list's dialogs took its
    // place): closed, so it is never next or ahead. Listed so an older page's claim answers `show: false` rather than 422.
    view_choice: () => false,
    // Simple list's three dialogs and Priority's are retired (2026-12-21) with Smart groups and its Priority group.
    simple_intro: () => false,
    smart_suggest: () => false,
    deep_inbox: () => false,
    priority: () => false,
    // The list's new default (reveals.ts `list_default`): for everyone, until it was shown.
    list_default: () => true,
    // The introduction to several Inboxes (reveals.ts `inboxes`): while the switch is on and there is one.
    inboxes: () => store.inboxes.on() && store.inboxes.places.list().length === 1,
    // The "themes" dialog: due since the release start and still on the default theme, read live.
    theme_chooser: () => themeChooserUndecided(),
    // Grid's removal notice (reveals.ts `GRID_REMOVAL_NOTICE`, held back while `GRID_REMOVAL_NOTICE_ON` is false): open
    // while Grid is on here (config or PLANNOTATOR_EXPERIMENTAL), read live; its one showing is the line's stamp.
    grid_notice: () => gridOn(),
  };
  type LineOfferSaved = { shownAt?: string; key?: string };
  const lineOfferSaved = (id: RevealId): LineOfferSaved | undefined => (loadConfig().inboxReveals as Record<string, LineOfferSaved | undefined> | undefined)?.[id];
  const shownToday = (id: RevealId): boolean => {
    const at = Date.parse(lineOfferSaved(id)?.shownAt ?? "");
    return !Number.isNaN(at) && revealDay(at) === revealDay(Date.now());
  };
  /** Voice's who (inbox-voice.ts), read once the voice module exists. */
  let voiceIntroOpen: () => boolean = () => false;
  /** The Routines intro's who (shared/inbox/routines-intro.ts), read once the routines switch and launch exist. */
  let routinesIntroUndecided: (waits?: () => boolean) => boolean = () => false;
  /** The intro's three good days: once found, kept. */
  let routinesGoodDaysFound = false;
  const routinesGoodDays = () => (routinesGoodDaysFound ||= inboxRoutinesGoodDays(store));
  const revealState = (now: Date, load: string | null = null): RevealState => {
    const snooze = snoozeIntroSaved();
    const config = loadConfig();
    const reveals = config.inboxReveals;
    // A list options or voice `shownAt` without `dueAt` is a fresh install's mark (never shown), not a show.
    const shown = (intro: { dueAt?: string; shownAt?: string } | undefined) => (intro?.dueAt ? intro.shownAt : undefined);
    // Version 1 of the list dialog, kept under `before` when version 2 became due (inbox-list-intro.ts).
    const open: RevealState["open"] = {
      // The update-day dialogs: who they are for was decided at a release start (and is kept until claimed).
      sound: soundState().dialog_due,
      list_intro: listIntroState().due,
      voice: voiceIntroOpen(),
      snooze: snoozeIntroDue(snooze, now, snoozeIntroRelease),
      // Every undecided owner (the owner: "the board we just show every user"), also someone who saw the first-visit
      // dialog before the Board was a switch: the reveal offers it to them too (`claimReveal`). Unreachable while
      // `BOARD_ROUTINES_OFFERS_SHOWN` is false; kept so the offers can return by flipping it. The Checklist's dialog
      // (approval "inbox-checklist-reveal") is retired: the Checklist is on for everybody (2026-12-04).
      // The offers are read below, once the line's stamps are known.
    };
    const state: RevealState = {
      release: snoozeIntroRelease,
      firstUseAt: snooze?.firstUseAt ?? null,
      // The spacing clock: the reveals' own stamp, and every announcement shown before this key existed (an upgrade).
      lastShownAt: revealLastShown([reveals?.lastShownAt, snooze?.shownAt, shown(config.inboxListIntro), shown(config.inboxListIntro?.before), shown(config.inboxVoiceIntro), config.inboxBoardIntro?.shownAt]),
      dayShownAt: reveals?.dayShownAt ?? null,
      notNowAt: reveals?.notNowAt ?? null,
      // Read below, once the offers are known.
      heavy: false,
      // The onboarding tour's threads live in the window only (tour/content), never here.
      threads: threadsHeld(),
      open,
      waitingSince: reveals?.waitingSince,
      // The star ask's show (aside): the grill-me tip (`lastResort`) never goes on its day.
      // The grill-me tip's too: the gap counts from either (`revealGapFree`).
      asideShownAt: revealLastShown([reveals?.star?.shownAt, reveals?.grill_me_tip?.shownAt]),
      // The tips outside the line (the Sidebar tip, the Launch tip, the Search tip, the message rail pointer), the launch
      // dialog and the "Update Claude Code" alert: they start the gap too.
      tipShownAt: revealLastShown([reveals?.sidebar_tip?.shownAt, reveals?.launch_tip?.shownAt, reveals?.search_tip?.shownAt, reveals?.rail_tip?.shownAt, reveals?.refresh_tip?.shownAt, reveals?.held_tip?.shownAt, reveals?.old_claude_code?.shownAt, ...Object.values(config.launch ?? {}).map((record) => record?.shownAt)]),
      // The launch dialog (launch-switch.ts), due here: ahead of everything, so the line holds until it is shown.
      launchDue: launchQueue.holdsLine(),
    };
    // The offers, each one's "undecided" while unshown. They read the state above (Routines' walk waits while the line
    // would refuse it anyway), so they come after it. An entry off in the queue is not read (Routines' walk of the store).
    for (const [id, undecided] of Object.entries(lineOffers)) open[id as RevealId] = revealShown(id as RevealId) && !lineOfferSaved(id as RevealId)?.shownAt && undecided!(state, now);
    // Code review only (inboxAgentWords): no dialog offers a full-Inbox feature (each stays open for the full Inbox).
    const words = reviewOnly.words();
    for (const id of Object.keys(open) as RevealId[]) if (open[id] && !words.reveal(id)) open[id] = false;
    // Read only while an entry that asks for heavy use is still open (a walk of every thread; a release build).
    state.heavy = snoozeIntroRelease && revealTable.some((entry) => entry.heavyUse && entry.enabled && open[entry.id] === true) && inboxHeavyUse(store, now);
    // The grill-me tip (reveals.ts `lastResort`): its gap (a walk of the store) is read only while it is unshown, in a
    // release build, and the line has nothing else for this moment; otherwise it could not be claimed anyway.
    if (open.grill_me_tip) open.grill_me_tip = snoozeIntroRelease && revealMayClaim("grill_me_tip", state, now, revealTable) && inboxGrillMeGap(store);
    return state;
  };
  /** The line's stamps to save with a claim at `at` (a release build only): the day, the load and, unless `spaced` is false, the spacing clock. */
  const lineStamp = (at: string, spaced: boolean, load: string | null): Partial<PlannotatorConfig> =>
    snoozeIntroRelease ? { inboxReveals: revealStamp(loadConfig().inboxReveals, at, { spaced, load }) } : {};
  /** The line's own rules hold for this page load (`setup`: the agent note, which keeps no spacing). A dev build: free. */
  const lineFree = (kind: "setup" | "spaced", load: string | null): boolean => revealLineFree(kind, revealState(new Date(), load), new Date());
  /**
   * The dialog this page may arm, or null. The first time an entry is next, or an `ahead` offer is armed beside it, is
   * kept, for the patience and the retirement (reveals.ts `revealWaitStarts`).
   */
  const revealNow = (load: string | null = null, read?: { now: Date; state: RevealState }): RevealId | null => {
    if (!snoozeIntroRelease) return null;
    const now = read?.now ?? new Date();
    const state = read?.state ?? revealState(now, load);
    const starts = revealWaitStarts(state, now, revealTable);
    if (starts.length > 0) {
      const reveals = loadConfig().inboxReveals;
      saveConfig({ inboxReveals: { ...reveals, waitingSince: { ...reveals?.waitingSince, ...Object.fromEntries(starts.map((id) => [id, now.toISOString()])) } } });
    }
    return revealNext(state, now, revealTable);
  };
  /**
   * The page about to show a reveal claims it: a compare-and-set over the whole queue (no await between the read and
   * the write, so two claims cannot interleave). Only `next` can be claimed, and only while the line is free. A claim
   * turns nothing on (the owner, 2026-11-04: reveals are opt-in): the dialog offers the feature, and only its "Turn it
   * on" writes the switch (`POST /api/inbox/settings`). The Board's claim stamps its reveal and the line in one
   * save, never the first-visit dialog (the owner, 2026-11-04, review of #2598 finding 5): the offer has no Copy prompt,
   * so the first visit to a Board turned on (from the offer, or later in Settings after "Not now") shows the welcome
   * with Copy prompt; someone who saw it before (its `inboxBoardIntro.shownAt`) does not see it again. `show`: the page
   * draws the dialog. `key` (the page's own, kept with the stamp): the same page's retry after a lost answer gets
   * `show: true` again, without a write, while the feature is still undecided; any other key, window or device does not.
   * `agent_note`: the agent note (a setup dialog), the owner's on any of their devices: the line's gap, not an offer's Not now.
   * The Board's and Routines' claims are unreachable while `BOARD_ROUTINES_OFFERS_SHOWN` is false; kept so the offers
   * can return by flipping it.
   */
  const claimReveal = (
    id: RevealId | "agent_note",
    key: string | null = null,
    load: string | null = null,
    via: RequestVia = "local",
    agents: string[] | null = null,
  ): boolean => {
    if (id === "agent_note") return claimAgentNote(load, agents);
    if (id === "snooze") return claimSnoozeIntro(load);
    const undecided = lineOffers[id];
    // An entry off in the queue is never claimed, not even by the page whose key an earlier claim kept.
    if (!undecided || !snoozeIntroRelease || !revealShown(id)) return false;
    if (key && lineOfferSaved(id)?.key === key) return undecided();
    const now = new Date();
    // A theme picked elsewhere (plan review, code review) since the last look: marked now, so the claim is refused for good.
    if (id === "theme_chooser") themeChooserLookNow();
    if (!revealMayClaim(id, revealState(now, load), now, revealTable) || !undecided()) return false;
    const at = now.toISOString();
    // An `aside` card (the grill-me tip) stamps only its own record: no other dialog's day moves.
    const aside = INBOX_REVEALS.some((entry) => entry.id === id && entry.aside);
    const saved = loadConfig().inboxReveals;
    // The entry's own record keeps what it already held (the tab icon's `dueAt`), so the same page's retry still holds.
    saveConfig({ inboxReveals: { ...(aside ? saved : revealStamp(saved, at, { spaced: true, load })), [id]: { ...lineOfferSaved(id), shownAt: at, ...(key ? { key } : {}) } } });
    if (id === "inboxes") placesChanged();
    // Not written (a read-only data dir): showing it anyway would show it on every load.
    return lineOfferSaved(id)?.shownAt === at;
  };
  /**
   * The "Star the repo" ask's claim (inbox-star-ask.ts `claimInboxStar`): only while the line is free (checked before
   * the already-starred check and again after it), then one save stamps `inboxReveals.star` and config.json `starAsk`,
   * nothing of the line. Starred already: `starAsk.answer` "already", nothing shown. `key`: the same page's retry after
   * a lost answer is shown it again, while it is still unanswered.
   */
  const claimStarReveal = (key: string | null, load: string | null): Promise<StarAskClaim> =>
    claimInboxStar(
      {
        service: starAsk,
        release: snoozeIntroRelease,
        mayClaim: () => {
          const now = new Date();
          return revealMayClaim("star", revealState(now, load), now, revealTable);
        },
      },
      key,
    );
  /**
   * The agent note (approval "inbox-one-time-dialogs": setup): never within the gap of another dialog. It stamps
   * `dayShownAt`, which the gap reads, not the line's `lastShownAt`. Once for each agent (`agents`, the ones it would ask about): a note left
   * unanswered is not shown again for the same agents, so it never takes another day (`revealAgentNoteNew`). A dev
   * build keeps no line: always yes.
   */
  const claimAgentNote = (load: string | null, agents: string[] | null): boolean => {
    if (!snoozeIntroRelease) return true;
    const saved = loadConfig().inboxReveals;
    if (!revealAgentNoteNew(saved?.agentNote?.shownFor, agents) || !lineFree("setup", load)) return false;
    const at = new Date().toISOString();
    const shownFor = agents ? [...new Set([...(saved?.agentNote?.shownFor ?? []), ...agents])] : saved?.agentNote?.shownFor;
    return saveConfig({ inboxReveals: { ...revealStamp(saved, at, { spaced: false, load }), ...(shownFor ? { agentNote: { shownFor } } : {}) } });
  };
  /**
   * The Launch tip (approval "launch-tip"; packages/shared/inbox/launch-tip.ts): the owner's, while Launch is on and no
   * agent was ever started here, until it was shown once. Outside the line's order: its claim stamps only
   * `inboxReveals.launch_tip`. Since the gap replaced the one-a-day rule (2026-11-09) it keeps the gap as the Sidebar
   * tip does (`tipFree`): never within 40 minutes of a dialog or the other tip, and no dialog within 40 minutes of it.
   */
  /** A tip outside the line may show now: no dialog or tip within the gap (a release build; a dev build keeps none). */
  const tipFree = (): boolean => lineFree("setup", null);
  /** An agent was started from this Inbox: kept in `inboxReveals.launch_tip.launchedAt`, so deleting that thread never brings the tip back. */
  const keepLaunchedOnce = () => {
    const kept = launchTipLaunched(loadConfig().inboxReveals?.launch_tip, new Date().toISOString());
    if (kept) saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, launch_tip: kept } });
  };
  const launchTipState = (): LaunchTipState => {
    const launched = store.launchedRoots().length > 0;
    // One started before this Inbox kept the mark (an upgrade): kept now, while its thread is still here.
    if (launched) keepLaunchedOnce();
    return { launched, saved: loadConfig().inboxReveals?.launch_tip };
  };
  // Each new launched root (this computer's Send, or a linked machine's start here) keeps the mark at once.
  const unsubscribeLaunchTip = store.subscribe((line) => {
    if (line.kind === "message" && line.record.launch !== undefined && line.record.thread_id === line.record.id) keepLaunchedOnce();
  });
  const claimLaunchTip = (key: string | null): boolean => {
    const at = new Date().toISOString();
    const claim = launchTipClaim(launchTipState(), key, at);
    if (!claim.save) return claim.show;
    if (!tipFree()) return false;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, launch_tip: claim.save } });
    // Not written (a read-only data dir): showing it anyway would show it on every New message.
    return loadConfig().inboxReveals?.launch_tip?.shownAt === at;
  };
  /**
   * The Sidebar tip (packages/shared/inbox/sidebar-tip.ts): the owner's, a day or more after first use, while no
   * sidebar layout was ever saved, until it was shown once. Outside the line's order, as the Launch tip: its claim
   * stamps only `inboxReveals.sidebar_tip`, and it keeps the gap both ways (`tipFree`; `revealState` `tipShownAt`).
   */
  const sidebarTipState = (): SidebarTipState => {
    const config = loadConfig();
    return {
      // The pill's own switch-off is not the person customizing (inbox-connect-pill-off.ts).
      customized: sidebarCustomizedByPerson(config, sidebarState().rev),
      firstUseAt: snoozeIntroSaved()?.firstUseAt ?? null,
      tenure: snoozeIntroRelease,
      saved: config.inboxReveals?.sidebar_tip,
      // The rail pointer's or Refresh tip's card held unseen in some window: its gap has not started yet, so this one waits (seen-tip.ts).
      other: [config.inboxReveals?.rail_tip, config.inboxReveals?.refresh_tip],
    };
  };
  // At start too: an Inbox upgraded after a day of agents drops the pill
  // before its first page asks.
  connectPillOff.check();
  /** `step`: held for that page until it says the card was seen (seen-tip.ts); none: an older page, stamped now. */
  const claimSidebarTip = (key: string | null, step: SeenTipStep | null): boolean => {
    const at = new Date().toISOString();
    const claim = sidebarTipClaim(sidebarTipState(), key, at, step);
    if (!claim.save) return claim.show;
    // Inside the gap after a dialog or the other tip: not now (nothing is spent; a later moment asks again).
    if (!tipFree()) return false;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, sidebar_tip: claim.save } });
    // Not written (a read-only data dir): showing it anyway would show it on every load.
    return seenTipWritten(loadConfig().inboxReveals?.sidebar_tip, at);
  };
  const seenSidebarTip = (key: string): boolean => {
    const at = new Date().toISOString();
    const seen = sidebarTipSeen(sidebarTipState(), key, at);
    if (!seen.save) return seen.seen;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, sidebar_tip: seen.save } });
    return loadConfig().inboxReveals?.sidebar_tip?.shownAt === at;
  };
  /**
   * The "straight into the list" tip (packages/shared/inbox/held-tip.ts): once, the next time the "N new · Show" line
   * appears while the setting is off, a day or more after first use. It keeps the gap both ways, as the Search tip.
   */
  const heldTipState = (): HeldTipState => ({
    firstUseAt: snoozeIntroSaved()?.firstUseAt ?? null,
    tenure: snoozeIntroRelease,
    straightIn: straightInOn(),
    saved: loadConfig().inboxReveals?.held_tip,
  });
  const claimHeldTip = (key: string | null): boolean => {
    const at = new Date().toISOString();
    const claim = heldTipClaim(heldTipState(), key, at);
    if (!claim.save) return claim.show;
    // Inside the gap after a dialog or another tip: not now (nothing is spent; the line's next appearance asks again).
    if (!tipFree()) return false;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, held_tip: claim.save } });
    // Not written (a read-only data dir): showing it anyway would show it every time the line appears.
    return loadConfig().inboxReveals?.held_tip?.shownAt === at;
  };
  /** The Swarm tip (packages/shared/inbox/swarm-tip.ts): once, the first time New message's Swarm badge appears; no tenure, no gap. */
  const claimSwarmTip = (key: string | null): boolean => {
    const at = new Date().toISOString();
    const claim = swarmTipClaim(loadConfig().inboxReveals?.swarm_tip, key, at);
    if (!claim.save) return claim.show;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, swarm_tip: claim.save } });
    // Not written (a read-only data dir): showing it anyway would show it on every load.
    return loadConfig().inboxReveals?.swarm_tip?.shownAt === at;
  };
  /**
   * The Search tip (packages/shared/inbox/search-tip.ts): at the search palette's box, a day or more after first use,
   * until it was shown once, and never for someone whose recent searches already hold a quote. Outside the line's
   * order, as the Sidebar tip: its claim stamps only `inboxReveals.search_tip`, and it keeps the gap both ways.
   */
  const recentSearchesQuoted = recentSearchesQuotedReader(store.dir);
  const searchTipState = (): SearchTipState => ({
    // Asked only while it could still be due (never once stamped, nor before the person's first day is over); the file
    // is read again only when it changed.
    quoted: recentSearchesQuoted,
    firstUseAt: snoozeIntroSaved()?.firstUseAt ?? null,
    tenure: snoozeIntroRelease,
    saved: loadConfig().inboxReveals?.search_tip,
  });
  const claimSearchTip = (key: string | null): boolean => {
    const at = new Date().toISOString();
    const claim = searchTipClaim(searchTipState(), key, at);
    if (!claim.save) return claim.show;
    // Inside the gap after a dialog or another tip: not now (nothing is spent; the next open asks again).
    if (!tipFree()) return false;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, search_tip: claim.save } });
    // Not written (a read-only data dir): showing it anyway would show it at every open.
    return loadConfig().inboxReveals?.search_tip?.shownAt === at;
  };
  /**
   * The message rail pointer (packages/shared/inbox/ticks-tip.ts): at the thread's ⋯ while the rail is off, until it
   * was shown once. Outside the line's order, as the Search tip: its claim stamps only `inboxReveals.rail_tip`, and it
   * keeps the gap both ways.
   */
  const ticksTipState = (): TicksTipState => ({
    shown: threadTicksOn(),
    saved: loadConfig().inboxReveals?.rail_tip,
    other: [loadConfig().inboxReveals?.sidebar_tip, loadConfig().inboxReveals?.refresh_tip],
  });
  /** `step`: held for that page until it says the card was seen (seen-tip.ts); none: an older page, stamped now. */
  const claimTicksTip = (key: string | null, step: SeenTipStep | null): boolean => {
    const at = new Date().toISOString();
    const claim = ticksTipClaim(ticksTipState(), key, at, step);
    if (!claim.save) return claim.show;
    // Inside the gap after a dialog or another tip: not now (nothing is spent; a later thread asks again).
    if (!tipFree()) return false;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, rail_tip: claim.save } });
    // Not written (a read-only data dir): showing it anyway would show it on every thread.
    return seenTipWritten(loadConfig().inboxReveals?.rail_tip, at);
  };
  /** The holding page saw it: shown for good, and the other tips' gap starts. */
  const seenTicksTip = (key: string): boolean => {
    const at = new Date().toISOString();
    const seen = ticksTipSeen(ticksTipState(), key, at);
    if (!seen.save) return seen.seen;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, rail_tip: seen.save } });
    return loadConfig().inboxReveals?.rail_tip?.shownAt === at;
  };
  /**
   * The Refresh tip (packages/shared/inbox/refresh-tip.ts): at the Inbox control, a day or more after first use, until
   * it was seen once or the person refreshed by clicking Inbox themselves. Outside the line, as the Sidebar tip.
   */
  const refreshTipState = (): RefreshTipState => {
    const reveals = loadConfig().inboxReveals;
    return { firstUseAt: snoozeIntroSaved()?.firstUseAt ?? null, tenure: snoozeIntroRelease, saved: reveals?.refresh_tip, other: [reveals?.sidebar_tip, reveals?.rail_tip] };
  };
  const claimRefreshTip = (key: string | null, step: SeenTipStep | null): boolean => {
    const at = new Date().toISOString();
    const claim = refreshTipClaim(refreshTipState(), key, at, step);
    if (!claim.save) return claim.show;
    if (!tipFree()) return false;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, refresh_tip: claim.save } });
    return seenTipWritten(loadConfig().inboxReveals?.refresh_tip, at);
  };
  const seenRefreshTip = (key: string): boolean => {
    const at = new Date().toISOString();
    const seen = refreshTipSeen(refreshTipState(), key, at);
    if (!seen.save) return seen.seen;
    saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, refresh_tip: seen.save } });
    return loadConfig().inboxReveals?.refresh_tip?.shownAt === at;
  };
  /** The person clicked Inbox to refresh: the tip is not needed (never shown, and no gap started). */
  const usedRefreshTip = (): void => {
    const kept = refreshTipUsed(loadConfig().inboxReveals?.refresh_tip, new Date().toISOString());
    if (kept) saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, refresh_tip: kept } });
  };
  /**
   * What a settings read reports of the line (`reveal`), from one read of its state (one walk of the threads for heavy
   * use): the dialog this page may arm, the `ahead` offers it may also arm at their moment, and the agent note's `setup`.
   */
  const againIn = (at: number | null, now: Date): number | null => (at === null ? null : at - now.getTime());
  const soonest = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));
  /** `state` with the waits `revealNow` starts at `now` (reveals.ts `revealWaitStarts`) kept. */
  const waitingFrom = (state: RevealState, now: Date): RevealState => {
    const starts = revealWaitStarts(state, now, revealTable);
    return starts.length === 0 ? state : { ...state, waitingSince: { ...state.waitingSince, ...Object.fromEntries(starts.map((id) => [id, now.toISOString()])) } };
  };
  const lineReport = (load: string | null) => {
    const now = new Date();
    const state = revealState(now, load);
    const next = revealNow(load, { now, state });
    return {
      next,
      ahead: snoozeIntroRelease ? revealAhead(state, now, revealTable) : [],
      // The star ask (reveals.ts `aside`): armed beside `next` while the line is free; it moves no one.
      aside: snoozeIntroRelease ? revealAsideNow(state, now, revealTable) : [],
      // Day 0's setup asks: this computer's, and its owner's on their other devices (owner ruling 2026-11-11).
      // Code review only: no note is wanted, so the agent note's setup dialog never asks (inboxAgentWords `notes`).
      setup: reviewOnly.words().notes && revealLineFree("setup", state, now),
      line: snoozeIntroRelease,
      // How long until a date can change the line (reveals.ts `revealAgainAt`: the gap's end, a Not now's, a tenure),
      // null when none can: a page left loaded asks again once, then, and keeps no other timer for the line.
      // With `next` and the `ahead` offers waiting from this read on (`revealNow` has just kept them), so the end of
      // their patience and their 14 days is named too.
      // A kept launch that starts later names its start too (inbox-launch-queue.ts `startsIn`).
      again_in: soonest(snoozeIntroRelease ? againIn(revealAgainAt(waitingFrom(state, now), now, revealTable), now) : null, launchQueue.startsIn(now.getTime())),
      // The Launch tip (outside the line): compose may claim it at the first plain New message.
      launch_tip: launchTipDue(launchTipState()) && revealLineFree("setup", state, now),
      // The Sidebar tip (outside the line): the page may claim it at a calm moment beside the open sidebar.
      sidebar_tip: sidebarTipDue(sidebarTipState(), now.toISOString()) && revealLineFree("setup", state, now),
      // The Search tip (outside the line): the search palette may claim it as it opens.
      search_tip: searchTipDue(searchTipState(), now.toISOString()) && revealLineFree("setup", state, now),
      // The message rail pointer (outside the line): the page may claim it at the ⋯ of a thread of more than five messages.
      rail_tip: ticksTipDue(ticksTipState()) && revealLineFree("setup", state, now),
      // The Refresh tip (outside the line): the page may claim it at a calm moment on the Inbox list.
      refresh_tip: refreshTipDue(refreshTipState(), now.toISOString()) && revealLineFree("setup", state, now),
      // The "straight into the list" tip (outside the line): the page may claim it when the "N new · Show" line appears.
      held_tip: heldTipDue(heldTipState(), now.toISOString()) && revealLineFree("setup", state, now),
      // The launch dialog (launch-switch.ts): due on this computer, so the page claims it now (`/api/inbox/launch-switch`).
      launch: launchQueue.due(),
    };
  };
  /** An offer closed with Not now (Escape, a click outside): the next dialog waits three days. A release build. */
  const revealNotNow = () => {
    if (!snoozeIntroRelease) return;
    saveConfig({ inboxReveals: revealStampNotNow(loadConfig().inboxReveals, new Date().toISOString()) });
  };
  const experimentalState = () => ({
    // For an Inbox window from before Decision mode left Experimental, which reads `experimental.decision_mode.on`:
    // the real state (the new place is `decision_mode`). Remove after one release.
    decision_mode: { on: decisionModeOn(), env: inboxDecisionModeEnvOff() ? false : null },
    // Grid (approval "inbox-agent-grid"): the window's page of work in flight, drawn from what the window already reads.
    grid: { on: gridOn(), env: parseExperimentalEnv("grid") ?? null },
    // Swarm (docs/agent-guides/inbox-swarm.md): its Settings row, and every swarm piece of the window.
    swarm: { on: swarmOn(), env: parseExperimentalEnv("swarm") ?? null },
    // Work and decisions (docs/agent-guides/inbox-window.md, "The thread pane"): its Settings row, and the pane's every way in.
    thread_pane: { on: threadPaneOn(), env: parseExperimentalEnv("thread-pane") ?? null },
    // Coordinator (inbox-coordinator.md): its Settings row, and every coordinator piece of the window. This computer's own.
    coordinator: { on: coordinatorOn(), env: parseExperimentalEnv("coordinator") ?? null },
    // Super Threads (Step 1: hidden behind experimental.super / PLANNOTATOR_EXPERIMENTAL=super).
    super: { on: superThreadsOn(), env: parseExperimentalEnv("super") ?? null },
    // The Inbox assistant (inbox-assistant.md): its Settings row; on, its Settings section and New message's To row. This computer's own.
    assistant: { on: assistantOn(), env: parseExperimentalEnv("assistant") ?? null },
    // Local spaces (inbox-spaces.md): hidden, no Settings row; sent only while on, so a window with it off learns nothing of it.
    ...(spacesOn() ? { spaces: { on: true, env: parseExperimentalEnv("spaces") ?? null } } : {}),
    // Agents in the cloud (boat and Conductor accounts): the same.
    ...(cloudAgentsOn() ? { cloud_agents: { on: true, env: parseExperimentalEnv("cloud-agents") ?? null } } : {}),
    // A person's clicks in an agent's html block (inbox-artifact-actions.ts): the same, hidden. This computer's own.
    ...(viewsOn() ? { views: { on: true, env: parseExperimentalEnv("views") ?? null } } : {}),
    // A Claude Code session's subagents (inbox-subagents.md): the same.
    ...(subagentsOn() ? { subagents: { on: true, env: parseExperimentalEnv("subagents") ?? null } } : {}),
  });

  /**
   * Save `experimental: { grid?, swarm?, thread_pane?, coordinator?, super?, assistant? }` (one switch or more). `validateOnly`: check and write nothing. An older window's Decision mode switch
   * (`experimental: { decision_mode }`) saves the new setting, as `decision_mode: { on }` does. Remove after one release.
   */
  const saveExperimental = (input: unknown, validateOnly = false) => {
    const switches = { grid: ["grid", "grid", "Grid"], swarm: ["swarm", "swarm", "Swarm"], thread_pane: ["thread-pane", "threadPane", "Work and decisions"], coordinator: ["coordinator", "coordinator", "Coordinator"], super: ["super", "super", "Super threads"], assistant: ["assistant", "assistant", "Inbox assistant"] } as const;
    const all = input && typeof input === "object" && !Array.isArray(input) ? Object.entries(input as Record<string, unknown>) : [];
    const legacy = all.find(([key]) => key === "decision_mode");
    const named = all.filter(([key]) => key !== "decision_mode");
    if (all.length === 0 || (legacy && typeof legacy[1] !== "boolean") || named.some(([key, value]) => !Object.hasOwn(switches, key) || typeof value !== "boolean")) {
      throw new InboxError("validation_error", "experimental: { grid?: boolean, swarm?: boolean, thread_pane?: boolean, coordinator?: boolean, super?: boolean, assistant?: boolean }.", { field: "experimental" });
    }
    if (legacy) saveDecisionMode({ on: legacy[1] }, true);
    const change: { grid?: boolean; swarm?: boolean; threadPane?: boolean; coordinator?: boolean; super?: boolean; assistant?: boolean } = {};
    for (const [key, on] of named as [keyof typeof switches, boolean][]) {
      const [feature, configKey, words] = switches[key];
      // The env var decides (like PLANNOTATOR_INBOX_TAILSCALE): saving to config.json would change nothing.
      const env = parseExperimentalEnv(feature);
      if (env !== undefined) {
        throw new InboxError("experimental_env_decides", `PLANNOTATOR_EXPERIMENTAL is set in this Inbox's environment, so ${words} stays ${env ? "on" : "off"}.`, { field: "experimental" });
      }
      change[configKey] = on;
    }
    if (validateOnly) return experimentalState();
    if (legacy) saveDecisionMode({ on: legacy[1] });
    if (named.length === 0) return experimentalState();
    const gridWas = gridOn();
    const coordinatorWas = coordinatorOn();
    saveConfig({ experimental: change });
    const saved = loadConfig().experimental as Record<string, unknown> | undefined;
    if (Object.entries(change).some(([key, on]) => saved?.[key] !== on)) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
    // The coordinators' watch runs its timer only while the switch is on: it looks again (and stops when turned off).
    if (change.coordinator !== undefined) {
      coordinatorWatch?.changed();
      for (const listener of coordinatorSwitchListeners) listener();
    }
    if (change.super !== undefined) {
      superThreads?.changed();
      scheduled.sync();
    }
    // The Inbox assistant turned on or off (`switched` acts only on a change, as `gridWas` here): off stops its runs.
    if (change.assistant !== undefined) assistant.switched();
    // Grid or the coordinator turned on or off: the linked machines are asked again with or without Grid's fields and looks.
    if (gridOn() !== gridWas || coordinatorOn() !== coordinatorWas) machines?.gridChanged();
    // Every window follows at once (its Settings switch, Grid's sidebar row, Decision mode).
    for (const listener of capabilityListeners) listener("experimental");
    return experimentalState();
  };

  /**
   * Settings → Prompts: the Inbox reminder (config.json `prompts.inbox`) and
   * the plan, review and annotate prompts. `on` per agent is what Settings →
   * Agents shows: the reminder switch, with the Inbox tool (and, for Claude
   * Code, its mod).
   */
  const promptsState = () => {
    const config = loadConfig();
    const env = agentEnvironment.env as NodeJS.ProcessEnv;
    const modOff = !claudeCodeModOn(agentEnvironment);
    const on = Object.fromEntries(
      INBOX_TOOL_HOSTS.map((host) => [host, !(host === "claude-code" && modOff) && resolveInboxReminder(config, env, host)]),
    ) as Record<InboxToolHost, boolean>;
    // Who the rules do not reach: never at the cost of Settings (null when it could not tell: no lines).
    const notes = noteRulesStates(dataDir, agentEnvironment, config);
    return inboxPromptsModel(config, on, promptWakes(), notes ? { notes, mcp: mcpConnectedNoteAgents() } : undefined);
  };
  /**
   * The note agents connected to the Inbox through MCP, from inbox/agents.json (an entry Plannotator added or
   * found, not removed since): they read the shared rules in the MCP server's instructions too.
   */
  const mcpConnectedNoteAgents = (): Partial<Record<InboxNoteAgentId, boolean>> => {
    const records = readInboxAgents(dataDir).agents;
    const out: Partial<Record<InboxNoteAgentId, boolean>> = {};
    for (const id of INBOX_NOTE_AGENT_IDS) {
      const record = records[id];
      if (record?.reach === "mcp" && (record.state === "added" || record.state === "found") && !record.removed_outside_at) out[id] = true;
    }
    return out;
  };
  // OpenCode 1 cannot bring a reply back as a turn: its default is the no-wake line.
  const promptWakes = () => ({ "claude-code": true, pi: true, opencode: inboxPluginStatus("opencode", agentEnvironment)?.generation !== "1" });
  // The rules agents took out or reworded, this computer's own (inbox-rules-changes.ts).
  const ruleChanges = createRuleChanges(jsonFile(join(dataDir, "inbox", "rule-changes.json"), () => ({})));
  // The person's rules, one list on every linked machine, merged three ways (inbox-rules-shared.ts).
  const rulesShared = createRulesShared({
    loadConfig,
    saveConfig,
    savePrompts: saveInboxPromptsChange,
    refreshNotes: () => agentNotes.refresh(),
    readable: () => loadConfigOrNull() !== null,
    stamps: jsonFile<RulesStampFile>(join(dataDir, "inbox", "rules-stamp.json"), () => ({})),
    rulesChanged: ruleChanges.changed,
  });
  const saveRulesChange = (change: InboxPromptsChange, saver?: { session: string; host: string | null }) => rulesShared.save(change, saver ?? null);
  // Running sessions hear a change of the rules once, on their next wake or Inbox tool result, across restarts (inbox-rules-told.ts).
  /** The setup page in words of the coordinator `session` is the chat agent of (set below, with coordinatorSetup). */
  let setupOfSession: ((session: string) => string | null) | null = null;
  const rulesTold = createRulesTold(loadConfig, {
    file: join(dataDir, "inbox", "rules-told.json"),
    wroteBefore: (session, at) => {
      const first = store.sessionFirstAt(session);
      return first !== null && first < at;
    },
    coordinating,
    // Its setup page in words, given as its rules are (inbox-rules-told.ts); bound once coordinatorSetup exists below.
    coordinatorSetup: (session) => setupOfSession?.(session) ?? null,
  });
  // "Don't ask again" (inbox-dont-ask.ts): the card's tick, the person's own rule and Undo; the agents' add_rule.
  const dontAsk = createInboxDontAsk({
    store,
    loadConfig,
    saveRules: saveRulesChange,
    refreshNotes: () => agentNotes.refresh(),
    wakes: promptWakes,
    saving: rulesTold.saving,
    coordinating,
    // The person's own press, by the bar a Send's grant has (`noteSend`): a window here, a paired phone, a linked machine's window.
    personPress: (req, body) => {
      const door = fromDeviceDoor.get(req);
      return door ? door.platform !== MACHINE_PLATFORM || door.window : isWindowRequest(req, body, serverSession);
    },
  });
  mcpContext.dontAsk = dontAsk;
  // A question already answered, or a merge of a look the person approved, is not posted (inbox-asked-before.ts).
  const changedSince = forgeChangedSince(options.refRunner ?? refCliRunner);
  mcpContext.askedBefore = (threadId, body, base) => askedBefore({ store, changedSince }, threadId, body, base);
  mcpContext.rulesTold = rulesTold;

  const phonesDoor = (req: Request) => fromDeviceDoor.has(req) && fromDeviceDoor.get(req)?.platform !== MACHINE_PLATFORM;
  /**
   * A list read (`GET /api/inbox/threads`) of `url`: its kind (inbox-list-delta.ts), and the model, built when called,
   * with the answer for a version of it held.
   */
  const windowListRead = (req: Request, url: URL, via: RequestVia) => {
    const projectFilter = projectFilterOf(url);
    const archivedMode = archivedModeOf(url);
    const merged = url.searchParams.get("machines") === "1";
    const snoozedMode = snoozedModeOf(url);
    const apartAsked = url.searchParams.get("apart");
    const apart = apartAsked === "1" || apartAsked === "2";
    const phone = phonesDoor(req);
    // Grid's fields only for a read that asks (`grid=1`): a window while Grid is on, a linked machine while it is on there,
    // and this computer's own window while the `coordinator` switch is on (its list reads threads as Grid does).
    const gridNow = () => url.searchParams.get("grid") === "1" && (fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM || gridOn() || (coordinatorOn() && !fromDeviceDoor.get(req)));
    const kindNow = (grid: boolean) => `${projectFilter ?? ""}|${archivedMode}|${merged ? 1 : 0}|${snoozedMode}|${phone ? 1 : 0}${grid ? "|grid" : ""}${apart ? `|apart${apartAsked}` : ""}`;
    const model = () => {
      const gridRead = gridNow();
      // A linked machine's read lists every thread: its own window hides by its own records (inbox-pull-hidden.ts).
      const machineRead = fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM;
      const coordinatorWindow = coordinatorOn() && !fromDeviceDoor.get(req);
      const coordinatorRows = coordinatorWindow && gridRead && merged && archivedMode === "exclude" && req.headers.get("sec-fetch-site") === "same-origin";
      const rows = perfPhase("rows", () => listModel(projectFilter, archivedMode, merged, snoozedMode, !machineRead, gridRead, machineRead, coordinatorWindow || (machineRead && coordinatorOn()) ? "held" : "listed", coordinatorRows));
      const liveNow = new Set(live.allLive().map((s) => s.session));
      const { labels, titles } = inboxListSessionNames(sessionLabelStore, live, liveNow, merged ? machines.sessionNames() : null);
      // A linked machine's read carries this Inbox's agent faces and given names in its group: they live here
      // (inbox-linked-marks), and that machine's windows show them. This Inbox's own windows read them apart.
      const door = fromDeviceDoor.get(req);
      const fromMachine = door?.platform === MACHINE_PLATFORM;
      const faces = fromMachine ? agentFacesFile.wire() : null;
      const listed = faces ? rows.agents.map((group) => ({ ...group, faces: faces.faces, faces_rev: faces.rev, face_tiles: true as const })) : rows.agents;
      // Where this computer's agents live and what their panes say, as Rex says now, in every window; Show in Rex by where the window is.
      const agents = withRexPlaces(listed, phone ? null : thisComputersWindow(req, via) ? "here" : "away");
      // And the "Show archived" switch, which every linked machine keeps the same (inbox-show-archived.ts), the artifacts pinned here (mark `artifact-pins`): that
      // machine's windows show them on this Inbox's threads, and the saved reaction emoji (inbox-reactions-shared.ts), the capability switches with their flips
      // (inbox-capability-set.ts), and the computers this one is linked to (link-through).
      const whole = { ...(phone ? phoneList(rows) : rows), agents, session_labels: labels, session_titles: titles, ...(fromMachine ? { show_archived: showArchived.state(), ...inboxesLinked.wire(), rules: rulesShared.state(machines.machineOfDevice(door.device_id)?.machine ?? null), artifact_pins: artifactPinsWire(store.artifactPins()), reactions: reactionsState(), capability_set: capabilitySet.wire(), link_through: machines.linkThroughWire() } : {}) };
      return { whole, agents, kind: kindNow(gridRead) };
    };
    return {
      whole: () => model().whole,
      // `since` (the window and a linked machine, #2593): only the rows changed since the list it holds (inbox-list-delta.ts). `apart=2`: a window that takes the
      // agents apart, only those that changed (`1`: only the ones past the list's 40, an older window). `same=1`: the fields left out are filled from the list it
      // holds; `order=2`: so is an order that stands, and one that moved comes as the threads that moved (`1`: whole, an older window).
      build: () => {
        const { whole, agents, kind } = model();
        const answered = apart ? { ...whole, ...inboxAgentsApart(agents, apartAsked === "2") } : whole;
        const same = url.searchParams.get("same") === "1", order = url.searchParams.get("order"), moves = order === "2";
        return {
          answer: (base: string) => listVersions.answer(kind, answered, base || null, { same, order: moves || order === "1", moves, ...(apart ? { maps: ["agents_more"] } : {}) }),
          moving: hasMovingDelivery(whole.sections),
        };
      },
      mark: () => listVersions.mark(kindNow(gridNow())),
    };
  };
  /** Reads that share one answer: the same query (but its `since`) from the same place. */
  const windowListKey = (req: Request, url: URL, via: RequestVia): string => {
    const query = new URLSearchParams(url.searchParams);
    query.delete("since");
    return JSON.stringify([thisComputersWindow(req, via), req.headers.get("sec-fetch-site"), query.toString()]);
  };
  /** What changes the list each window's open stream carries. */
  const windowLists = new Map<string, (query: string, agents: boolean, at: number) => void>();
  /** The frames of the list `query` names, for the stream `req` opened; null: a query this Inbox cannot read. */
  const joinListFrames = (req: Request, query: string, via: RequestVia) => {
    const url = new URL(`/api/inbox/threads?${query}`, req.url);
    try {
      return listFrames.join(windowListKey(req, url, via), query, windowListRead(req, url, via));
    } catch (error) {
      if (error instanceof InboxError) return null;
      throw error;
    }
  };

  /**
   * What Settings and the connect snippets read. `sizes`: the
   * Storage sizes too, a walk of every file, for a page older than GET /api/inbox/settings/storage (it reads
   * `settings.store` and breaks without it); a current page asks with `?store=0` and reads the sizes on their own.
   */
  const settingsModel = (via: RequestVia, sizes: InboxDiskUsage | null, load: string | null = null, line = lineReport(load)) => ({
    serverSession,
    /** Over your tailnet: the switch, the address or why not, and who may open it. */
    tailscale: tailscale.state(),
    cloudflareAccess: cfAccess?.state() ?? null,
    /** Whether this page reached the Inbox through the tailnet (the switch cannot be turned on from there). */
    via,
    version,
    port,
    url: baseUrl,
    /** The address the person set for links agents are handed (`inboxPublicUrl`), so the window knows links to it as its own. */
    public_url: publicUrl ?? null,
    mcp_url: `http://127.0.0.1:${port}/mcp`,
    /**
     * This CLI as argv, `<this CLI> inbox mcp`: the window builds the commands it shows people from it (the connect
     * prompt, Help, feedback), so an override never changes it.
     */
    mcp_command: [...selfCommand, "inbox", "mcp"],
    /** What the connect step writes into agents' entries: `mcp_command`, or the override (`inboxMcpCommand`). */
    mcp_entry: mcpEntryState(),
    home: homedir(),
    data_dir: dataDir,
    inbox_tool: inboxToolState(),
    notifications: notificationsState(),
    /** Whether a notification can reach the person now: the windows open and how many may notify. */
    notify_reach: windows.reach(notificationsState().enabled),
    /** The Inbox's sound: the Settings row, and whether the one-time dialog was shown. */
    sound: soundState(),
    /** The one-time list options dialog: whether it waits to be claimed (POST /api/inbox/list-intro). */
    list_intro: listIntroState(),
    /** The one-time Snooze announcement: whether it waits to be claimed by this page (POST /api/inbox/snooze-intro). */
    snooze_intro: { due: line.next === "snooze" },
    /**
     * The line of one-time dialogs (shared/inbox/reveals.ts): the one this page may arm, or null;
     * `setup`: the agent note may show on this load (the line's gap; a dev build: always). `line`: this
     * Inbox keeps the line (a release build): the update-day dialogs show only when they are `next`.
     */
    reveal: line,
    /** Settings → Voice: off unless turned on. Never a key: its source and, for a saved one, its last 4. */
    voice: voice.settings(via),
    /** Settings → Accounts → Linear: never the key, only its source and, for a saved one, its last 4. */
    linear_key: linearKey.state(),
    /** Settings → About: update notices and automatic updates. */
    updates: updatesState(),
    /** Settings → General: "Open Plannotator at plannotator.localhost" (#2184). */
    cookie_host: cookieHostWire(),
    /** Settings → General: Start at login, read from the item on this computer. */
    ...startAtLoginWire(),
    /** Plannotator's appearance (config.json `theme`), shared with plan review; null when never chosen. */
    theme: themeState(),
    /** The name on this person's comments (config.json `displayName`), shared with plan and code review; null when never set. */
    display_name: displayNameState(),
    /** The window's text size in px (config.json `inboxTextSize`), 14 unless chosen. */
    text_size: textSizeState(),
    /** The window's font (config.json `inboxFont`): '' (the theme's) unless chosen. */
    font: fontState(),
    /** The reaction tray's saved emoji (config.json `inboxReactions`): up to 5, in the order saved; [] until one is saved. `reactions_rev` counts the saves. */
    ...reactionsWire(reactionsState()),
    /** How the list's rows look (config.json `inboxRows`): the options that are on, null until first saved; `rows_rev` counts the saves. */
    ...rowsWire(rowsState()),
    /** The sidebar's layout (config.json `inboxSidebar`): null until first saved; `sidebar_rev` counts the saves. */
    ...sidebarWire(sidebarState()),
    /** The guided review's diff layout (config.json `diffOptions.diffStyle`), shared with code review; null when never chosen. Also `diff_options.diff_style`. */
    diff_style: diffStyleState(),
    /** How diffs are drawn (config.json `diffOptions`, inbox-diff-options.ts), shared with code review; each field null when never chosen. */
    diff_options: diffOptionsState(),
    /** Code review's "Semantic changes" switch (config.json `reviewAnalysis.semanticDiff`): off, no semantic diff in the Inbox either; null when never chosen. */
    review_analysis: reviewAnalysisState(),
    /** Experimental features, each off unless switched on (Settings → Capabilities → Experimental). */
    experimental: experimentalState(),
    /** The Board (config.json `inboxBoard`): off unless the person turned it on. */
    board: { on: boardOn() },
    /** Decision mode (config.json `inboxDecisionMode`): on unless the person turned it off; `env` false while PLANNOTATOR_EXPERIMENTAL turns it off. */
    decision_mode: decisionModeWire(),
    /** Routines (config.json `inboxScheduledThreads`): off unless the person turned them on. */
    ...scheduledCap.wire(),
    /** Launch (config.json `inboxLaunch`, on unless `enabled` is false; off by default on Windows): Settings → Agents' "Start agents from New message" switch, and while on its full-permissions switch and scratch root. */
    // Rex is not asked here (every window load reads this): Settings → Agents reads its own, which asks (`rex_here`).
    launch: launch.settingsState(),
    /** The Checklist shown in the window (config.json `inboxSteps`): on unless the person turned it off. */
    steps: { on: stepsOn() },
    /** Agent status (config.json `inboxAgentStatus`): off unless the person turned it on. */
    agent_status: { on: agentStatus.on() },
    /** Floating reply drafts (config.json `inboxFloatDrafts`): off unless the person turned it on. */
    float_drafts: { on: floatDraftsOn() },
    /** The warning before a Mark read that sets questions aside (config.json `inboxMarkReadWarning`): on unless turned off. */
    mark_read_warning: { on: markReadWarningOn() },
    /** "Put new messages straight into the list" (config.json `inboxStraightIn`): off unless the person turned it on. */
    straight_in: { on: straightInOn() },
    /** The list's "Show archived" (config.json `inboxShowArchived`), the same on every linked machine: off unless turned on. */
    show_archived: { on: showArchived.state().on, rev: showArchived.state().rev },
    /** Code review (config.json `inboxCodeReview`): off unless the person turned it on. */
    code_review: { on: codeReviewOn() },
    /** Full Inbox, off while the person uses it for code review only (inbox-review-only.ts); `chosen` once they were. */
    ...reviewOnly.wire(),
    /** The canvas (config.json `inboxCanvas`): on unless false. */
    canvas: { on: canvasCap.on() },
    /** System (config.json `inboxSystem`): its switch, present only while Code review is on (Settings shows the row only then). */
    ...systemWire(),
    /** Chapter diagrams (config.json `inboxChapterDiagrams`, on unless false): present only while Code review is on, as System's. */
    ...chapterDiagramsWire(),
    /** Thread panes (config.json `inboxSplitView`, Settings → General → Appearance): off unless the person turned them on. */
    split_view: { on: splitViewOn() },
    /** The thread's message rail (config.json `inboxThreadTicks`): off unless the person turned it on. */
    thread_ticks: { on: threadTicksOn() },
    /** The onboarding tour: started, finished or skipped, and whether the first real thread offers notifications once more. */
    tour: tourState(),
    /** Settings → Prompts: the Inbox reminder and the plan, review and annotate prompts. */
    prompts: promptsState(),
    ...(sizes ? { store: sizes } : {}),
    /** Settings → Storage's folder, so its line is drawn before the count. The sizes are their own read: GET /api/inbox/settings/storage. */
    store_dir: store.dir,
    /** Whether this Inbox serves phones; the window shows the Phones block only then. */
    phones: phonesOn,
    /** Ask AI, on in every Inbox: always true, kept for older windows that read it. */
    ask_ai: true,
  });

  /** Save the knob for the hosts named, keeping the others as they are. `validateOnly`: check the input and write nothing. */
  const saveInboxTool = (input: unknown, validateOnly = false) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new InboxError("validation_error", "inbox_tool: an object of host to boolean.", { field: "inbox_tool" });
    }
    const changes: Partial<Record<InboxToolHost, boolean>> = {};
    for (const [host, value] of Object.entries(input as Record<string, unknown>)) {
      if (!(INBOX_TOOL_HOSTS as readonly string[]).includes(host)) {
        throw new InboxError("validation_error", `inbox_tool.${host}: not a host (claude-code, pi, opencode, dsh, cline, openclaw, hermes, amp).`, { field: `inbox_tool.${host}` });
      }
      if (typeof value !== "boolean") {
        throw new InboxError("validation_error", `inbox_tool.${host}: must be a boolean.`, { field: `inbox_tool.${host}` });
      }
      changes[host as InboxToolHost] = value;
    }
    if (validateOnly) return inboxToolState();
    // Every other entry is kept, a host this version does not know included.
    saveConfig({ inboxTool: inboxToolWith(loadConfig().inboxTool, changes) });
    if (changes.pi !== undefined) forgetOmpToolBeforeOff(dataDir);
    const saved = loadConfig();
    for (const [host, value] of Object.entries(changes)) {
      if (configuredInboxTool(saved, host as InboxToolHost) !== value) {
        throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
      }
    }
    return inboxToolState();
  };

  const eventPayload = (line: InboxLine) => inboxEventPayload(store, line);
  /** One `record` event: what a window's stream and a tab's catch-up send for a store line. */
  const addRecordEvent = (chunks: InboxByteChunks, line: InboxLine | InboxStoredMessageLine) => {
    const [first, ...rest] = inboxEventPayloadParts(store, line);
    chunks.add(`id: ${line.seq}\nevent: record\ndata: ${first}`);
    for (const piece of rest) chunks.add(piece);
    chunks.add("\n\n");
  };

  const eventStream = (req: Request, url: URL, via: RequestVia): Response => {
    // A reconnect: EventSource sends the last id it saw, while its URL still carries the cursor it first opened with. The last id wins, so a tab that slept or
    // lost its connection catches up from where it was (and raises what it missed) instead of replaying everything since it loaded. Only a usable id counts (a
    // non-negative whole number): an empty or malformed header falls back to the URL's cursor, never to a full replay or to none.
    const seqOf = (raw: string | null): number | null => {
      if (raw === null || !/^\d+$/.test(raw.trim())) return null;
      const value = Number(raw.trim());
      return Number.isSafeInteger(value) ? value : null;
    };
    const cursor = seqOf(req.headers.get("last-event-id")) ?? seqOf(url.searchParams.get("cursor"));
    // `once=1` (additive): the hello and the replay after the cursor, then the response ends. A tab that
    // listens to another tab's stream (packages/inbox/sharedEvents.ts) fetches what it missed (it slept,
    // or the new leader started past it) without holding a connection open. Not counted as a stream.
    if (url.searchParams.get("once") === "1") {
      // Sent as it is read, about 256 KB at a time: a far cursor never becomes one string of the whole store.
      const hello = `event: hello\ndata: ${JSON.stringify({ serverSession, cursor: store.cursor() })}\n\n`;
      const lines = cursor === null ? null : store.eachChangeSince(cursor, true);
      const chunks = new InboxByteChunks();
      chunks.add(hello);
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          let done = lines === null;
          try {
            while (!done && chunks.size < 262_144) {
              const next = lines!.next();
              if (next.done) done = true;
              else addRecordEvent(chunks, next.value);
            }
          } catch (error) {
            // A line that could not be read fails the whole answer: the tab keeps its cursor and fetches again.
            if (!(error instanceof InboxCatchUpError)) throw error;
            controller.error(error);
            return;
          }
          if (chunks.size) controller.enqueue(chunks.take());
          if (done) controller.close();
        },
        cancel() {
          lines?.return(undefined);
        },
      });
      return new Response(body, {
        headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
      });
    }
    const encoder = new TextEncoder();
    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (text: string) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        };
        openEventStreams += 1;
        let counted = true;
        const sendLine = (line: InboxLine) => send(`id: ${line.seq}\nevent: record\ndata: ${JSON.stringify(eventPayload(line))}\n\n`);
        send(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ serverSession, cursor: store.cursor() })}\n\n`);
        if (cursor !== null) {
          const chunks = new InboxByteChunks();
          const flush = () => {
            if (!chunks.size) return;
            try {
              controller.enqueue(chunks.take());
            } catch {
              cleanup();
            }
          };
          try {
            for (const line of store.eachChangeSince(cursor, true)) {
              addRecordEvent(chunks, line);
              if (chunks.size >= 262_144) flush();
            }
            flush();
          } catch (error) {
            // A line that could not be read: the stream ends after the lines before it, before any live line, so the
            // client reconnects from the last id it got and nothing is skipped.
            if (!(error instanceof InboxCatchUpError)) throw error;
            flush();
            openEventStreams -= 1;
            counted = false;
            try {
              controller.close();
            } catch {
              // Already closed.
            }
            return;
          }
        }
        const unsubscribe = store.subscribe(sendLine);
        // `updated` (additive): the "What's new in X" link appears or goes once its notes are fetched or cannot be.
        // `restart_claude_code` (additive): the sidebar's "Reload Claude Code N" follows the sessions as they restart.
        const onStatus = (restartAgents: InboxRestartAgents) =>
          send(
            `event: status\ndata: ${JSON.stringify({ update: updates.current(), updated: updates.updated(), whats_new_seen: whatsNewSeenNow, ...restartStatus(restartAgents), update_check_failing: updates.checkFailing(), update_no_change: updates.noChange() })}\n\n`,
          );
        statusListeners.add(onStatus);
        // An Inbox window (not the phone's door): counted while its stream is open, with what it reported.
        const windowId = parseWindowId(url.searchParams.get("window"));
        const leave = windowId
          ? windows.connect(windowId, {
              permission: parseWindowPermission(url.searchParams.get("permission")),
              origin: parseWindowOrigin(url.searchParams.get("origin")),
              via,
            })
          : () => {};
        // Whether a notification can reach the person: every window's Settings shows it live.
        // Windows only: the phone's door (contract 7.9) gets hello, record, status and the heartbeat.
        const sendReach = () => send(`event: reach\ndata: ${JSON.stringify(windows.reach(notificationsState().enabled))}\n\n`);
        const stopReach = windowId ? windows.subscribe(sendReach) : () => {};
        // A window opens its stream after its first list read, whose restart verdicts may be the ones last published
        // (inbox-restart-verdicts.ts): a read that lands in between was pushed before this stream listened. So a
        // window hears the status as it is now, at once; a later change comes as it lands.
        if (windowId) onStatus(live.restartAgents());
        // A reply draft changed (any window's, or this one's): send just its row to each subscriber. Windows, and a
        // linked machine that asks (`drafts=1`, mark `reply-drafts`: its windows show this Inbox's threads' drafts).
        // A compose draft has no thread: `{ compose: true }` (additive; a window that predates it skips the frame).
        const onDraft = (data: string) => send(`event: drafts\ndata: ${data}\n\n`);
        if (windowId || url.searchParams.get("drafts") === "1") draftListeners.add(onDraft);
        const onLater = () => send(`event: later\ndata: {}\n\n`);
        if (windowId) laterListeners.add(onLater);
        // An Ask AI conversation changed: the window reads it again. Only the owner's own window hears of it, and a linked
        // machine that asks (`ask=1`, mark `side-chat`): its windows show this Inbox's threads' chats (inbox-machine-ask.ts).
        const onAsk = (threadId: string) => send(`event: ask\ndata: ${JSON.stringify({ thread_id: threadId })}\n\n`);
        if ((windowId && ask.allowed(req, via)) || (url.searchParams.get("ask") === "1" && fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM)) askListeners.add(onAsk);
        // The sidebar's pins changed (any window's, a linked machine's, or a deletion): the list reads `pins` again.
        // Windows, and a linked machine that asks (`pins=1`: a star writes no record, inbox-peer-link.ts).
        const onPins = () => send(`event: pins\ndata: {}\n\n`);
        if (windowId || url.searchParams.get("pins") === "1") pinListeners.add(onPins);
        // Hidden PRs changed (inbox-pull-hidden.ts; this window's Hide, another's, or a read that saw one merged): the
        // list, Reviews and the board read again. Windows only: a linked machine's lists hide by its own records.
        const onPullsHidden = () => send(`event: pulls-hidden\ndata: {}\n\n`);
        if (windowId) pullHiddenListeners.add(onPullsHidden);
        // The Priority ranking changed (any window's, a phone's, a linked machine's, an archive, or a deletion): the list
        // is read again. Windows, and a linked machine that asks (`priority=1`, as `pins=1`).
        const onPriority = () => send(`event: priority\ndata: {}\n\n`);
        if (windowId || url.searchParams.get("priority") === "1") priorityListeners.add(onPriority);
        // Grid's looks changed (inbox-grid-seen.ts): the list reads `grid_seen` again. Windows, and a linked machine that asks.
        // A window hears it only while Grid is on here; a linked machine asks only while Grid is on there.
        const gridSeenAsked = url.searchParams.get("grid-seen") === "1";
        const onGridSeen = () => (gridSeenAsked || gridOn() ? send(`event: grid-seen\ndata: {}\n\n`) : undefined);
        if (windowId || gridSeenAsked) gridSeenListeners.add(onGridSeen);
        // A local space took an event (inbox-spaces.md): its page reads what it missed. Windows only, while `spaces` is on.
        const offSpaces = windowId ? spaceStore.listen((id, seq) => (spacesOn() ? send(`event: spaces\ndata: ${JSON.stringify({ id, seq })}\n\n`) : undefined)) : () => {};
        // A thread's tags changed (any window's, a linked machine's, a rename's marks, or a deletion): the list reads
        // `tags` again. Windows, and a linked machine that asks (`tags=1`, as `pins=1`).
        const onThreadTags = () => send(`event: tags\ndata: {}\n\n`);
        if (windowId || url.searchParams.get("tags") === "1") threadTagListeners.add(onThreadTags);
        // The pinned artifacts changed (any window's, a linked machine's, or a deletion): the window reads them again.
        // Windows, and a linked machine that asks (`artifact-pins=1`, as `pins=1`: a pin writes no record).
        const onArtifactPins = () => send(`event: artifact-pins\ndata: {}\n\n`);
        if (windowId || url.searchParams.get("artifact-pins") === "1") artifactPinListeners.add(onArtifactPins);
        // The Board's columns changed in any window, or an agent picked a card up: every window re-reads the Board, and a linked machine that asks (`cards=1`).
        const onBoardColumns = () => send(`event: cards\ndata: {}\n\n`);
        if (windowId || url.searchParams.get("cards") === "1") boardColumnListeners.add(onBoardColumns);
        // Show a thread (`plannotator inbox --open <thread>`): every tab hears it, only the window it names moves. This computer's windows only.
        const onShow = (threadId: string | null, target: string, page?: string) => send(`event: show\ndata: ${JSON.stringify(page ? { page, window: target } : { thread_id: threadId, window: target })}\n\n`);
        if (windowId && via === "local") showListeners.add(onShow);
        // A snooze changed or ran out: the list is read again. Windows, and a linked machine that asks (`snoozes=1`:
        // a snooze writes no record, so its copy of this machine's rows would not move). The phone's door hears nothing new.
        const onSnoozes = () => send(`event: snoozes\ndata: {}\n\n`);
        if (windowId || url.searchParams.get("snoozes") === "1") snoozeListeners.add(onSnoozes);
        // A thread's PRs read behind the window's answer changed their checks or review: those threads' PRs are read
        // again. Windows only (additive; a window that predates it skips the frame).
        const onThreadPullsLive = (threadIds: readonly string[]) => send(`event: thread-pulls\ndata: ${JSON.stringify({ thread_ids: threadIds })}\n\n`);
        if (windowId) threadPullLiveListeners.add(onThreadPullsLive);
        // A ship changed (started, stopped, the watch saw a change, the agent logged a step): the ships are read again. Windows only.
        const onShips = () => send(`event: ships\ndata: {}\n\n`);
        if (windowId) shipListeners.add(onShips);
        // `coordinator`'s record changed (inbox-coordinators.ts): read it again. This computer's windows, and a linked
        // computer that asks (`coordinators=1`, mark `coordinators`); never a phone; only while the switch is on.
        const onCoordinators = () => coordinatorOn() && send(`event: coordinators\ndata: {}\n\n`);
        const coordinatorsAsked = url.searchParams.get("coordinators") === "1" && fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM;
        const coordinatorsHeard = (windowId && !fromDeviceDoor.has(req)) || coordinatorsAsked;
        const stopRecord = coordinatorsHeard ? coordinators.subscribe(onCoordinators) : () => {};
        // Which held threads' agents are stopped moved (a Stop, a start again): the record's answer says so, so read it again.
        if (coordinatorsHeard) heldStoppedListeners.add(onCoordinators);
        // The switch turned, on or off: that linked computer reads again, so turned off its coordinators go there at once.
        const onCoordinatorSwitch = () => send(`event: coordinators\ndata: {}\n\n`);
        if (coordinatorsAsked) coordinatorSwitchListeners.add(onCoordinatorSwitch);
        const stopCoordinators = () => {
          stopRecord();
          heldStoppedListeners.delete(onCoordinators);
          coordinatorSwitchListeners.delete(onCoordinatorSwitch);
        };
        // Super Threads quiet/surfaced counts travel off-list (at most once per 10s) so raw/quiet bursts never invalidate rowsMemo.
        const stopSuperCounts =
          windowId && !fromDeviceDoor.has(req) && superThreads
            ? superThreads.subscribeCounts((counts) => {
                if (superThreadsOn()) send(`event: super-counts\ndata: ${JSON.stringify({ counts })}\n\n`);
              })
            : () => {};
        // A run card's state changed here (any window's press, a phone's, a run ending): the cards showing it read
        // again, so a window polls only while a command it shows is running. Windows only (additive).
        const onRunState = (messageIds: readonly string[] | null) => send(`event: runs\ndata: ${JSON.stringify(messageIds ? { message_ids: messageIds } : { all: true })}\n\n`);
        if (windowId) runStateListeners.add(onRunState);
        // Rolling lines: this computer's windows only, never through a device door.
        // A linked machine's stream that asks (`run-steps=1`, mark `run-steps`): only the launches its windows show,
        // as it named them (`launch/steps-watch`); none until it does. Never a phone's.
        const stepsDevice = url.searchParams.get("run-steps") === "1" && fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM ? fromDeviceDoor.get(req)!.device_id : null;
        const sendSteps = (frame: object) => send(`event: run-steps\ndata: ${JSON.stringify(frame)}\n\n`);
        // Each named launch's whole steps (`whole`), as it names them and as this stream takes another's place.
        const stopStepSets = stepsDevice
          ? stepWatches.onSet(stepsDevice, (launches) => {
              for (const launch of launches) {
                fileLive.again(launch);
                const steps = runSteps.read(launch);
                if (steps) sendSteps({ ...steps, whole: true });
              }
            })
          : () => {};
        const stopRunSteps =
          windowId && !fromDeviceDoor.has(req)
            ? runSteps.subscribe(sendSteps)
            : stepsDevice
              ? runSteps.subscribe(sendSteps, (launchId) => stepWatches.wants(stepsDevice, launchId))
              : () => {};
        const stopFileLive =
          windowId && !fromDeviceDoor.has(req)
            ? fileLive.subscribe(sendSteps)
            : stepsDevice
              ? fileLive.subscribe(sendSteps, (id) => stepWatches.wants(stepsDevice, id))
              : () => {};
        // A thread's subagents moved (inbox-subagents.ts), at most once a second for each thread: a window showing it reads
        // them again. This computer's windows, and a linked machine that asks (`subagents=1`, mark `subagents`); never a phone.
        const stopSubagents = (windowId && !fromDeviceDoor.has(req)) || (url.searchParams.get("subagents") === "1" && fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM) ? subagents.subscribe((threadId) => send(`event: subagents\ndata: ${JSON.stringify({ thread_id: threadId })}\n\n`)) : () => {};
        // A thread's canvas changed, or the server asks a window to draw (inbox-canvas.ts). Windows, and a linked machine
        // that asks (`canvas=1`, mark `canvas`): its windows show this computer's threads' canvases and draw for its agents.
        const stopCanvas = windowId || url.searchParams.get("canvas") === "1" ? canvas.listen((event, data) => canvasCap.on() && send(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) : null;
        // How the rows look was saved (any window's, a phone's too): every window takes it at once. Windows only.
        const onRows = (rows: readonly InboxRowsOption[], rev: number, last: { prev: readonly InboxRowsOption[] | null; by: InboxRowsBy | null }) => send(`event: rows\ndata: ${JSON.stringify({ rows, rev, prev: last.prev, by: last.by })}\n\n`);
        if (windowId) rowsListeners.add(onRows);
        // The sound's switch, volume or choice was saved (any window's, a phone's too): every window rings by it at once. Windows only.
        const onSound = (sound: unknown, rev: number) => send(`event: sound\ndata: ${JSON.stringify({ sound, rev })}\n\n`);
        if (windowId) soundListeners.add(onSound);
        // "Show archived" was saved here or taken from a linked machine: every window, and a linked machine that asks
        // (`show-archived=1`: a switch writes no record, inbox-peer-link.ts).
        const stopShowArchived =
          windowId || url.searchParams.get("show-archived") === "1" ? showArchived.subscribe(({ on, rev }) => send(`event: show-archived\ndata: ${JSON.stringify({ on, rev })}\n\n`)) : () => {};
        // The person's rules changed here (a Settings edit writes no record): a linked machine that asks reads this list and
        // merges them, and a window showing the rules a coordinator saved reads them again.
        const stopRules = windowId || url.searchParams.get("rules") === "1" ? rulesShared.subscribe(() => send("event: rules\ndata: {}\n\n")) : () => {};
        // A capability switch flipped or taken here: a linked computer that asks reads this list and takes the newer flip.
        const stopCapabilitySet = url.searchParams.get("capability-set") === "1" ? capabilitySet.subscribe(() => send(`event: capability-set\ndata: {}\n\n`)) : () => {};
        // The sidebar's layout was saved (any window's, a phone's too): every window takes it at once. Windows only.
        const onSidebar = (sidebar: InboxSidebarLayout, rev: number) => send(`event: sidebar\ndata: ${JSON.stringify({ sidebar, rev })}\n\n`);
        if (windowId) sidebarListeners.add(onSidebar);
        // An agent icon's face or given name was saved (any window's, a linked machine's): every window draws it at
        // once. Windows, and a linked machine that asks (`agent-faces=1`: a face writes no record, inbox-peer-link.ts).
        const onAgentFaces = (wire: InboxAgentFacesWire) => send(`event: agent-faces\ndata: ${JSON.stringify(wire)}\n\n`);
        if (windowId || url.searchParams.get("agent-faces") === "1") agentFaceListeners.add(onAgentFaces);
        // The tray's saved emoji changed (any window's, a phone's, a linked machine's): every window takes the list at once.
        // Windows, and a linked machine that asks (`reactions=1`: it reads this list and takes the newer set).
        const onReactions = (reactions: readonly InboxReaction[], rev: number) => send(`event: reactions\ndata: ${JSON.stringify({ reactions, rev })}\n\n`);
        if (windowId || url.searchParams.get("reactions") === "1") reactionsListeners.add(onReactions);
        // The steps switch was saved (any window's): every window reads its settings and the open thread's steps again. Windows only.
        const onCapabilities = (changed?: "code_review" | "decision_mode" | "float_drafts" | "mark_read_warning" | "straight_in" | "split_view" | "thread_ticks" | "scheduled_threads" | "experimental") => {
          const floats = floatDraftsOn();
          // Decision mode: while off, and to the save that changed it (on is everyone's default: a window keeps what it
          // read), a linked computer's flip taken here too (saveDecisionMode says "decision_mode"). Grid (`experimental`,
          // which still carries decision_mode for an older window): only when it was the change.
          const deciding = decisionModeOn();
          const frame = { board: { on: boardOn() }, ...(!deciding || changed === "decision_mode" ? { decision_mode: { on: deciding } } : {}), steps: { on: stepsOn() }, ...(floats || changed === "float_drafts" ? { float_drafts: { on: floats } } : {}), ...(changed === "mark_read_warning" ? { mark_read_warning: { on: markReadWarningOn() } } : {}), ...(changed === "straight_in" ? { straight_in: { on: straightInOn() } } : {}),...(changed === "split_view" ? { split_view: { on: splitViewOn() } } : {}), ...(changed === "thread_ticks" ? { thread_ticks: { on: threadTicksOn() } } : {}), ...(changed === "experimental" ? { experimental: experimentalState() } : {}), code_review: { on: codeReviewOn() }, ...(reviewOnly.chosen() ? reviewOnly.wire() : {}), canvas: { on: canvasCap.on() }, ...systemWire(), ...chapterDiagramsWire() };
          // Routines: while on, and to the save that turned them off.
          if (scheduledCap.on() || changed === "scheduled_threads") Object.assign(frame, scheduledCap.wire());
          send(`event: capabilities\ndata: ${JSON.stringify(frame)}\n\n`);
        };
        if (windowId) capabilityListeners.add(onCapabilities);
        // The same state GET /api/inbox/settings answers every window with, so Settings' row follows without a reload.
        const onTailscale = () => send(`event: tailscale\ndata: ${JSON.stringify({ tailscale: tailscale.state() })}\n\n`);
        if (windowId) tailscaleListeners.add(onTailscale);
        if (windowId) sendReach();
        // A row's delivery moved with the live sessions (no store line): windows, and a linked machine that asks
        // (`deliveries=1`), whose copy of this machine's rows would otherwise keep a "Session ended" that is over.
        // `list=<the query of the window's list read>`: the frame carries that list's change too, so the window reads nothing.
        // The window's report changes it when the window shows another (Grid's, the coordinator's): no reconnect.
        let listStream: ReturnType<typeof joinListFrames> = null;
        let listAsked: string | null = null;
        let drawsAgents = false;
        let listAskedAt = 0;
        const askList = (query: string, agents: boolean, at: number) => {
          if (at < listAskedAt) return;
          listAskedAt = at;
          drawsAgents = agents;
          if (query === listAsked) return;
          listAsked = query;
          listStream?.leave();
          listStream = query.length <= 300 ? joinListFrames(req, query, via) : null;
        };
        const firstList = windowId && !fromDeviceDoor.has(req) ? url.searchParams.get("list") : null;
        if (firstList) {
          askList(firstList, url.searchParams.get("list_agents") === "1", 0);
          windowLists.set(windowId!, askList);
        }
        const sendDeliveriesFrame = (data: { labels?: boolean; sessions?: boolean; agents?: boolean }, watched: string | null, lines: boolean) => {
          const text = JSON.stringify(data);
          const list = listStream?.frame(watched, lines || !!data.labels || !!data.sessions || (!!data.agents && drawsAgents)) ?? null;
          send(`event: deliveries\ndata: ${list ? `${text.slice(0, -1)}${text === "{}" ? "" : ","}"list":${list}}` : text}\n\n`);
        };
        // `moved=1`, a linked machine that asks: which threads' runs and steps moved here, for its windows that show them.
        const hearsFar = url.searchParams.get("machines") === "1";
        const hearsMoved = url.searchParams.get("moved") === "1";
        const hearsOwn = !!windowId || url.searchParams.get("deliveries") === "1";
        const sendDeliveries = ({ all, own, far, lines }: { all: Deliveries | null; own: Deliveries | null; far: Deliveries | null; lines: boolean }, watched: string | null) => {
          const change = (!hearsFar ? own : hearsOwn ? all : far) ?? (lines && listStream ? NOTHING_DELIVERED : null);
          if (!change) return;
          const { labels, sessions, agents, moved } = change;
          sendDeliveriesFrame({ ...(labels ? { labels: true } : {}), ...(sessions ? { sessions: true } : {}), ...(agents ? { agents: true } : {}), ...(listStream || hearsMoved ? moved : {}) }, watched, lines);
        };
        if (hearsOwn || hearsFar) deliveryListeners.add(sendDeliveries);
        // Linked machines (`machines=1`, the window only; the door refuses it to a machine): their records, states and
        // the outbox, each in its own frame and never with an `id:`, so the local seq and Last-Event-ID stay this Inbox's.
        // A `machines` snapshot opens every stream: a resync, never a notification.
        const toPhone = phonesDoor(req);
        const sendMachine = (said: MachineFrame) => {
          const frame = toPhone ? (phoneFrame(said) as MachineFrame | null) : said;
          if (!frame) return;
          // A linked computer's list was read again: the window would read its own, so the frame has its change.
          const list = frame.event === "machines" && frame.lists ? listStream?.frame(null, true) : null;
          send(`event: ${frame.event}\ndata: ${JSON.stringify(frame.data).slice(0, list ? -1 : undefined)}${list ? `,"list":${list}}` : ""}\n\n`);
        };
        const stopMachines = hearsFar ? machines.subscribe(sendMachine, toPhone) : () => {};
        // This Inbox's links moved (one linked, unlinked, asleep or back, or a link through it under way): a linked
        // computer that asks (`links=1`) reads this list again for its `link_through` (inbox-link-through.ts).
        const stopLinks = url.searchParams.get("links") === "1" && fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM ? machines.onLinks(() => send(`event: links\ndata: {}\n\n`)) : () => {};
        // A message here that notifies, summed up for the phones paired with a linked computer that asks (`push=1`).
        const stopPush = url.searchParams.get("push") === "1" && fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM ? alertFeed.listen((summary) => send(`event: push\ndata: ${JSON.stringify(summary)}\n\n`)) : () => {};
        if (hearsFar) sendMachine({ event: "machines", data: { machines: machines.machinesView() } });
        // A window hears its heartbeat (a named frame, so the page sees it and can tell a dead connection from a
        // quiet Inbox); the phone's door, a linked machine and agents keep the comment line, as before.
        const heartbeat = windowId
          ? setInterval(() => send("event: heartbeat\ndata: {}\n\n"), options.windowHeartbeatMs ?? INBOX_WINDOW_HEARTBEAT_MS)
          : setInterval(() => send(": ping\n\n"), SSE_HEARTBEAT_MS);
        cleanup = () => {
          if (counted) {
            counted = false;
            openEventStreams -= 1;
          }
          clearInterval(heartbeat);
          listStream?.leave();
          if (windowId && windowLists.get(windowId) === askList) windowLists.delete(windowId);
          unsubscribe();
          statusListeners.delete(onStatus);
          stopReach();
          draftListeners.delete(onDraft);
          laterListeners.delete(onLater);
          askListeners.delete(onAsk);
          pinListeners.delete(onPins);
          pullHiddenListeners.delete(onPullsHidden);
          priorityListeners.delete(onPriority);
          gridSeenListeners.delete(onGridSeen);
          offSpaces();
          threadTagListeners.delete(onThreadTags);
          artifactPinListeners.delete(onArtifactPins);
          boardColumnListeners.delete(onBoardColumns);
          showListeners.delete(onShow);
          snoozeListeners.delete(onSnoozes);
          threadPullLiveListeners.delete(onThreadPullsLive);
          shipListeners.delete(onShips);
          stopCoordinators();
          stopSuperCounts();
          runStateListeners.delete(onRunState);
          stopRunSteps();
          stopFileLive();
          stopSubagents();
          stopStepSets();
          stopCanvas?.();
          rowsListeners.delete(onRows);
          soundListeners.delete(onSound);
          stopShowArchived();
          stopRules();
          stopCapabilitySet();
          sidebarListeners.delete(onSidebar);
          agentFaceListeners.delete(onAgentFaces);
          reactionsListeners.delete(onReactions);
          capabilityListeners.delete(onCapabilities);
          tailscaleListeners.delete(onTailscale);
          deliveryListeners.delete(sendDeliveries);
          stopMachines();
          stopLinks(), stopPush();
          leave();
        };
        req.signal.addEventListener("abort", () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        });
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        Connection: "keep-alive",
      },
    });
  };

  // ── Agent connections: the reply wake (step 6) ──
  //
  // A connection (the Claude Code mod) long-polls for the person's replies to
  // its session's messages and posts `delivered` once a reply entered the
  // session as a turn. Nothing is queued in memory: the replies a session
  // waits for are read from the store (`pendingReplies`), so a reply is handed
  // out again on every poll until it is delivered or an agent read it, and it
  // survives an Inbox restart.
  const threadPageUrl = (threadId: string) => inboxThreadLink(agentBaseUrl(), threadId);
  /** The session a person's message without `to` goes to: the author of the message it answers. */
  const recipientOf = (reply: InboxMessage): string | null => {
    const parent = reply.reply_to ? store.message(reply.reply_to) : null;
    return parent?.author.kind === "agent" ? parent.author.session : null;
  };
  /**
   * An agent named from a known host only (`Claude Code`), never from a name
   * or a host string it chose itself: these go into another session's
   * prompt. Anything else is "another agent" (`fallback`).
   */
  const hostAgentName = (host: string | null | undefined, fallback = "another agent"): string =>
    host && Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : fallback;
  /**
   * The reply route's `tags`, with each one's mode from the reply box's line
   * (approval "inbox-tag-handoff", A2): none is an Ask (today's tag), `add`
   * joins the session to the thread, `handoff` hands it the thread (at most
   * one). Each is resolved by `tagTargets` first (its refusals unchanged);
   * Add and Hand off reach a live, woken session only. A hand-off to the
   * session that owns the thread already is refused (`already_owner`).
   */
  const tagModes = (
    messageId: string,
    value: unknown,
  ): { tags: InboxTag[]; handoff?: NonNullable<Parameters<typeof store.sendReply>[1]["handoff"]> } => {
    // A tag naming a session on another linked computer is resolved against that computer's agents (inbox-far-tags.ts).
    const resolved = farTags.targets(value, (near) => live.tagTargets(near, true), true);
    const list = value as Record<string, unknown>[];
    const modeOf = (session: string) => {
      const mode = list.find((item) => item && item.session === session)?.mode;
      if (mode === undefined || mode === null || mode === "ask") return "ask";
      if (mode === "add" || mode === "handoff") return mode;
      throw new InboxError("validation_error", "tags: mode is ask, add or handoff.", { field: "tags" });
    };
    const handoffs = resolved.filter((tag) => modeOf(tag.session) === "handoff");
    if (handoffs.length > 1) throw new InboxError("validation_error", "tags: a reply hands the thread to one session at most.", { field: "tags" });
    for (const tag of resolved) {
      if (modeOf(tag.session) !== "ask" && tag.host === INBOX_CONDUCTOR_HOST) {
        throw new InboxError("mode_needs_live", "An agent in Conductor can't be added to a thread or handed one: it can't read the Inbox. Nothing was sent. Send it as an Ask instead.", { sessions: [tag.session] });
      }
      if (modeOf(tag.session) !== "ask" && (!tag.wakes || !tag.host)) {
        throw new InboxError(
          "mode_needs_live",
          `Add and Hand off reach a live session only: ${tag.label || tag.name || hostAgentName(tag.host, "an agent you picked")} reads the Inbox through MCP. Nothing was sent. Send it as an Ask instead.`,
          { sessions: [tag.session] },
        );
      }
    }
    const tags = resolved.filter((tag) => modeOf(tag.session) !== "handoff").map((tag) => (modeOf(tag.session) === "add" ? { ...tag, joined: true } : tag));
    const target = handoffs[0];
    if (!target) return { tags };
    const message = store.message(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const owner = store.threadOwner(message.thread_id);
    if (owner?.session === target.session) throw new InboxError("already_owner", "That session owns this thread already: nothing was sent.");
    return {
      tags,
      handoff: {
        to: { host: target.host!, session: target.session, ...(target.machine ? { machine: target.machine } : {}) },
        label: target.label ?? null,
        // The former owner reads by its agent and this thread's project in the person's lines ("Claude Code (plannotator)").
        from: owner
          ? {
              host: owner.host,
              session: owner.session,
              // One the Inbox started never polls: told while it runs.
              wakes: live.wakesTagged(owner.session) || (launchReady && wokenAsStarted(owner.session) && launch.busyOf(owner.session) !== null),
              label: `${hostAgentName(owner.host, "An agent")} (${store.project(message.project_id)?.name ?? "this project"})`,
            }
          : null,
      },
    };
  };
  /**
   * `sendNow`: the polling connection said it can deliver into a running turn;
   * only then does a Send now reply carry `now`. `session`: the polling
   * session, when the reply may tag it (approval "inbox-tag-agents"): a
   * session the reply tags gets the tagged wake, and the owner of a reply
   * that tags others is told who else it went to.
   */
  const replyCommand = (reply: InboxMessage, sendNow = false, session: string | null = null): InboxReplyCommand => asHandedNow(reply, replyCommandWorded(reply, sendNow, session), session);
  /** The command as it goes now, on the computer its session runs on: what changed since it was written, and how long ago that was. */
  const asHandedNow = (reply: InboxMessage, command: InboxReplyCommand, session: string | null): InboxReplyCommand => {
    const told = withRulesChanged(reply, command, session);
    // That session had it before (Try again, a usage limit over): it does not reach it only now.
    const again = !!reply.sent_again_to && (session === null || reply.sent_again_to === session);
    if (command.tidy || command.ack_of || command.handed_away || again) return told;
    const late = inboxLateLine(reply.created_at, Date.now());
    return late ? { ...told, late } : told;
  };
  /**
   * The person keeps answering this kind of question the same way (shared/inbox/habit.ts): what the wake says of it, ""
   * for none. Never to a cloud agent, whose `add_rule` is refused. Worked out once per reply and session, as a wake can
   * be handed out again.
   */
  const habitSaid = new Map<string, string>();
  const habitOf = (reply: InboxMessage, session: string, host: string | null): string => {
    if (isInboxCloudHost(host) || !store.answersQuestionsOf(reply, session)) return "";
    const key = `${reply.id} ${session}`;
    const said = habitSaid.get(key);
    if (said !== undefined) return said;
    const threadOf = (question: InboxQuestionRecord) => store.message(question.message_id)?.thread_id ?? null;
    const now = store.sentBy(reply.id).filter((question) => {
      const asker = store.message(question.message_id)?.author;
      return asker?.kind === "agent" && asker.session === session;
    });
    const at = Date.parse(reply.created_at);
    const text = inboxHabitParagraph(inboxHabits(now, { [Symbol.iterator]: () => store.habitAnswersBefore(at) }, threadOf, at), reply.id);
    if (habitSaid.size > 500) habitSaid.clear();
    habitSaid.set(key, text);
    return text;
  };
  /**
   * The person's rules changed since this session last heard them (inbox-rules-told.ts): the wake's own paragraph,
   * after the words. Never on a command worded here for another machine's session (`commandFor`): that machine adds its own.
   */
  const withRulesChanged = (reply: InboxMessage, command: InboxReplyCommand, session: string | null): InboxReplyCommand => {
    if (command.tidy || command.ack_of || command.handed_away || command.moved) return command;
    const owner = store.recipientOf(reply);
    const receiver = session ?? owner?.session ?? null;
    if (!receiver) return command;
    const host = reply.tags?.find((t) => t.session === receiver)?.host ?? (owner?.session === receiver ? owner.host : null);
    // One of its subagents is not told: the session itself is, on its next wake or tool result.
    const rules = command.subagent ? "" : rulesTold.paragraph(receiver, host, reply.id);
    // In the rules' own paragraph, which every connection prints already (one started before this build too).
    const told = [rules, habitOf(reply, receiver, host)].filter(Boolean).join("\n\n");
    return told ? { ...command, rules_changed: told } : command;
  };
  /** Whether `session` wrote this message. */
  const ownedBy = (messageId: string, session: string): boolean => {
    const author = store.message(messageId)?.author;
    return author?.kind === "agent" && author.session === session;
  };
  const replyCommandWorded = (reply: InboxMessage, sendNow = false, session: string | null = null): InboxReplyCommand => {
    // Swarm (inbox-swarm-wake.ts): a ghost thread's words are a notice; a swarm's first message carries its join line.
    const receiver = session ?? store.recipientOf(reply)?.session ?? null;
    const wake = swarmWakeOf(store, reply, replyCommandOf(reply, sendNow, session), swarmOn());
    const one = receiver && subagentsOn() ? store.subagentOf(reply, receiver) : null;
    // A coordinator's tell, answer or plan is itself a notice (moved). It too starts the worker's next turn.
    const body = receiver && !one && !wake.tidy && !wake.ack_of && !wake.handed_away && (!wake.moved || reply.coordinator_note) && agentStepsOn()
      ? store.withStepNotice(reply, receiver, wake.body) : wake.body;
    const command = body === wake.body ? wake : { ...wake, body };
    // A Tidy body is written when the run starts: with steps turned off since, it goes without its steps lines.
    if (command.tidy && !stepsOn()) return { ...command, body: inboxTidyBodyStepsOff(command.body) };
    // Never on a Tidy, a 👍, a hand-off notice or the note that questions moved: those are not about the thread's work.
    if (command.tidy || command.ack_of || command.handed_away || command.moved) return command;
    // The details line (approval "inbox-wake-context"). A brand new thread has nothing to say yet: its only message is this one.
    const context = command.new_thread ? {} : wakeContextOf(reply, receiver);
    // Thread steps (approval "inbox-thread-steps"): the session's own list in this thread, one wake line, for every
    // agent but one while code review only (`agentStepsOn`).
    // A thread's PRs (approval "inbox-pr-binding"): what the person changed since the thread's owner last saw it, one line.
    const pulls = receiver ? pullsChangedFor(reply.thread_id, receiver) : null;
    const withPulls = pulls ? { pulls_changed: pulls } : {};
    // For one subagent of this session (inbox-subagents.md): its connection hands it over there.
    if (one) return { ...command, ...context, subagent: one };
    // No list of the session's there yet: a reply that answers its questions carries the line that says when to start
    // one (`steps_start`), never a plain reply or a 👍, and never once the session has kept a list there.
    const doneKnown = receiver && !command.reask && !command.tagged ? { done_known: true as const } : {};
    if (!agentStepsOn() || !receiver) return { ...command, ...context, ...withPulls, ...doneKnown };
    const list = store.stepsOf(reply.thread_id, receiver);
    if (!list) return { ...command, ...context, ...withPulls, ...doneKnown, ...(store.answersQuestionsOf(reply, receiver) ? { steps_start: true as const } : {}) };
    const steps = inboxStepsWakeOf(list, Date.now());
    return { ...command, ...context, ...withPulls, ...doneKnown, ...(steps ? { steps } : {}) };
  };
  /** The command for a session on a linked computer. One known to be too old for `fetch_file` gets the paths, as before. */
  const farCommandOf = (reply: InboxMessage, session: string, now: boolean): InboxReplyCommand => {
    const worded = replyCommandWorded(reply, now, session);
    const machine = store.farSessions(reply.thread_id).get(session)?.machine ?? store.sessionMachine(session);
    const marks = machines?.peerLinks().find((peer) => peer.id === machine)?.list?.marks;
    // An older computer's resolve_message there archives: its agent is not told of Done.
    const { done_known: _done, ...plain } = worded;
    const command = marks?.includes(AGENT_DONE_MARK) ? worded : plain;
    if (command.handed_away || (marks && !marks.includes(AGENT_READ_MARK))) return command;
    return { ...command, body: farWakeBody(store.dir, reply, command.body, phones?.machineDoor.computerName() ?? thisComputerName()) };
  };
  /**
   * What the person changed in a thread's PRs since `session` last saw the thread (a read, a delivery to it, its own
   * message, its own PR change), for a wake to the thread's owner only; null when nothing, or another session. An edit
   * alone never wakes anyone: it rides the next wake, and once that is delivered it is seen.
   */
  const pullsChangedFor = (threadId: string, session: string) => threadPullsChangedForWake(store, threadId, session);
  /** Words for the wake, never a condition of it: with no context, the reply goes as it would from an older Inbox. */
  const wakeContextOf = (reply: InboxMessage, receiver: string | null): Pick<InboxReplyCommand, "context"> => {
    try {
      return { context: store.wakeContext(reply, receiver) };
    } catch {
      return {};
    }
  };
  const ownWords = (reply: InboxMessage) => {
    const own = store.ownWordsOf(reply.id);
    return own ? { own } : {};
  };
  const replyCommandOf = (reply: InboxMessage, sendNow: boolean, session: string | null): InboxReplyCommand => {
    const tag = session && !store.isOwner(reply, session) ? (reply.tags?.find((t) => t.session === session) ?? null) : null;
    // Every wake's title, decided once: null on a plain reply in a thread with no name (an older connection says `a reply` too).
    const subject = store.agentTitle(reply, session);
    // The former owner of a handed-off thread: the notice alone (its body, so an older connection still says it).
    if (tag?.handed_away) {
      const to = hostAgentName(reply.to?.host);
      return {
        type: "reply",
        id: inboxStopNoticeId(reply.id),
        thread_id: reply.thread_id,
        reply_to: reply.reply_to,
        subject,
        body: inboxHandedAwayLine(to),
        url: threadPageUrl(reply.thread_id),
        handed_away: { to },
      };
    }
    if (tag) {
      return {
        type: reply.to && !reply.reply_to ? "message" : "reply",
        id: reply.id,
        thread_id: reply.thread_id,
        reply_to: reply.reply_to,
        subject,
        body: inboxBodyForAgent(reply, store.reviewBatchOf(reply), store.reviewAnchorAbove(reply)),
        url: threadPageUrl(reply.thread_id),
        // A message addressed to nobody else (Swarm's Add an agent): the thread's owner.
        tagged: { owner: hostAgentName((store.recipientOf(reply) ?? store.threadOwner(reply.thread_id))?.host) },
        // Added to the thread ("Add instead"): it works alongside the owner.
        ...(tag.joined ? { added: true } : {}),
        ...(tag.deliver_now_at && sendNow ? { now: true, ...ownWords(reply) } : {}),
      };
    }
    const alsoTagged = (reply.tags ?? []).filter((t) => !t.handed_away).map((t) => hostAgentName(t.host));
    // Handed this thread ("Hand off instead"): the wake says it is this session's now.
    // A coordinator's chat given to it says so in its own words (coordinator-switch-words.ts).
    // Nothing the person wrote (decided on what they sent, before the Inbox's own lines join it): the wake says so.
    const handedFrom =
      reply.coordinator_note?.kind !== "switch" && reply.handoff && !reply.handoff.undone_at && reply.to
        ? { handoff: { from: hostAgentName(reply.handoff.from?.host), ...(store.carriesTheirWords(reply) ? {} : { no_note: true as const }) } }
        : {};
    return { ...ownerCommand(reply, sendNow, subject, session), ...handedFrom, ...(alsoTagged.length > 0 ? { also_tagged: alsoTagged } : {}) };
  };
  const ownerCommand = (reply: InboxMessage, sendNow: boolean, subject: string | null, session: string | null): InboxReplyCommand => {
    // Tidy: the note's body is the whole wake (inboxWakeText words it); never a reply to anything.
    if (reply.tidy) {
      return { type: "message", id: reply.id, thread_id: reply.thread_id, reply_to: null, subject: isInboxCombineRun(reply.tidy.id) ? "Combine" : "Tidy", body: reply.body, url: threadPageUrl(reply.thread_id), tidy: true };
    }
    // A reply the person sent to another session because the one that asked
    // had ended: the wake says so, naming the agent that asked.
    const asked = store.redirectedFrom(reply);
    // Named from the host (`Claude Code`), never from the name the agent gave
    // itself: this line goes into another session's prompt.
    const redirected = asked && !reply.started_with ? hostAgentName(asked.host, "agent") : null;
    // More words in a thread the person started, handed to a session that has
    // seen nothing of it (the person moved them there): read the thread first.
    const continues = store.continuesThread(reply);
    // A new session in place of one whose conversation was lost: its first words say what that one's first did.
    const startedOver = store.startedOverFor(reply);
    const launchedWake = inboxLaunchedWakeOf(reply) ?? (startedOver ? inboxLaunchedWakeOf(startedOver) : null);
    // A new agent a reply started is told of that reply's files, which stay on the reply.
    const told = reply.started_with && !reply.started_with.own ? { ...reply, attachments: store.message(reply.started_with.reply)?.attachments } : reply;
    const forAgent = inboxBodyForAgent(told, store.reviewBatchOf(reply), store.reviewAnchorAbove(reply));
    // A coordinator's message (experimental `coordinator`): a notice saying whose words they are (coordinator-words.ts).
    const doneNotice = doneNoticeOf(store, reply);
    const fromCoordinator = coordinatorWakeOf(reply, forAgent, hostAgentName(reply.coordinator_note?.host, "an agent"), launchedWake);
    // The person's own words in a coordinator's chat: the Inbox adds its threads' recap under them (inbox-coordinator-watch.ts).
    // Only for the chat's agent: not for another agent's message answered there, nor for one of its subagents.
    const receiver = session ?? store.recipientOf(reply)?.session ?? null;
    const another = receiver !== null && ((store.threadOwner(reply.thread_id) !== null && !agentOfChat(reply.thread_id, receiver)) || (subagentsOn() && store.subagentOf(reply, receiver) !== null));
    const recap = fromCoordinator || another ? null : (coordinatorWatch?.recap(reply) ?? null);
    if (recap) coordinatorMadeNotes?.recapped(reply.thread_id);
    // An older connection's wakes never show the rules paragraph (inbox-rules-told.ts `wakesHide`), so it would never be
    // given the person's rules only for coordinators: it reads them under each wake it gets as the coordinator, as before.
    // A switch's note goes to the agent that takes the chat as it is delivered.
    const toCoordinator = recap !== null || (reply.coordinator_note?.kind === "watch" && !another) || reply.coordinator_note?.kind === "switch";
    const hides = receiver !== null && rulesTold.wakesHide(receiver);
    const onlyRules = hides && toCoordinator && inCoordinatorChat(reply.id) ? coordinatorRuleUnits(inboxCoordinatorRulesFor(loadConfig(), reply.to?.host ?? coordinatorChatOwner(store, reply)?.host ?? null)) : [];
    const only = onlyRules.length ? coordinatorRulesLines(onlyRules) : "";
    return {
      type: reply.to && !reply.reply_to ? "message" : "reply",
      id: reply.id,
      thread_id: reply.thread_id,
      reply_to: reply.reply_to,
      subject,
      body: [fromCoordinator?.body ?? forAgent, startedOver && (fromCoordinator || (!continues && !redirected)) ? inboxHandoffLine(hostAgentName(startedOver.to?.host), reply.id) : null, recap, only].filter(Boolean).join("\n\n"),
      url: threadPageUrl(reply.thread_id),
      ...(redirected ? { redirected_from: redirected } : {}),
      // A thread the person started: the wake says so (INBOX_NEW_THREAD_INSTRUCTION).
      ...(reply.started_by_person && reply.thread_id === reply.id ? { new_thread: true } : {}),
      ...(continues && !redirected ? { continues_thread: true } : {}),
      // Send now: the connection delivers it at once, into the running turn when one runs.
      ...(reply.deliver_now_at && sendNow ? { now: true, ...ownWords(reply) } : {}),
      // A launched thread's root, to the session its launch started: the wake says the person reads the Inbox
      // (approval "inbox-launched-agent-note"). Only the root, so only that session's first wake.
      ...(launchedWake ? { launched: launchedWake } : {}),
      // Started beside the thread's agent: added to it, as "Add instead" adds one.
      ...(reply.started_with ? { tagged: { owner: hostAgentName(store.threadOwner(reply.thread_id)?.host) }, added: true } : {}),
      // A thread the person started with no name yet, handed to a session that may name it: the wake asks it to.
      ...(!reply.ack_of && !reply.moved_note && !reply.ship_note && store.canNameThread(reply.thread_id, reply.to?.session ?? recipientOf(reply)) ? { name_thread: true } : {}),
      // The person's 👍 Looks good (amended 2026-10-16): the wake is the one ack line,
      // with the tray reaction the ack had when its window closed (approval "inbox-reaction-tray").
      ...(reply.ack_of ? { ack_of: reply.ack_of, ...(reply.ack_reaction ? { ack_reaction: reply.ack_reaction } : {}) } : {}),
      // The Inbox's note that this session's questions moved to another thread: the wake is a notice with no reply
      // instruction (INBOX_MOVED_WAKE_INSTRUCTION). An older connection words it as a reply. Ship's note to the shipping
      // agent is the same kind of notice with its own first line (`notice`, SHIP_NOTE_WAKE_INSTRUCTION): it is about the
      // PR the agent ships, to act on, and asks for no answer (core `inboxNoticeOf`). Done's set-aside note is one
      // too (`doneNoticeOf`).
      ...(fromCoordinator ? { moved: true as const, notice: fromCoordinator.notice, ...(fromCoordinator.lead ? { lead: fromCoordinator.lead } : {}) } : doneNotice ? { moved: true as const, notice: doneNotice } : inboxNoticeOf(reply)),
      // The Inbox's own note (Mark read's set-aside note, a late Undo's): it goes in alone, never counted as the person's words.
      ...(isInboxNote(reply) ? { note: true } : {}),
      // The person's Re-ask (approval "inbox-reask"): the wake takes INBOX_REASK_INSTRUCTION.
      ...((reply.reask?.length ?? 0) > 0 ? { reask: true } : {}),
      // What the note lists (#2059): the wake names action items only when it lists some.
      ...(inboxReaskItemsOf(reply.reask) ? { reask_items: inboxReaskItemsOf(reply.reask) } : {}),
      // A note that lists one question or action item: the wake says it in the singular.
      ...(reply.reask?.length === 1 ? { reask_one: true } : {}),
    };
  };

  const bridgeSession = (body: Record<string, unknown>): string => {
    const session = typeof body.session === "string" ? body.session.trim() : "";
    if (!session) throw new InboxError("validation_error", "session: the agent session id is required.", { field: "session" });
    return session;
  };

  /** A connection's word that its next reply keeps failing before a claim: one log line when it starts or changes. */
  const undeliverable = inboxUndeliverableNotes();

  /** `{ session, waitMs? }`: answers at once when a reply waits, else holds up to 25 s for one. */
  const bridgePoll = async (req: Request): Promise<Response> => {
    const body = await readBody(req);
    const session = bridgeSession(body);
    // Its first contact: it read the person's rules as they are now when it started; and whether its wakes' words carry
    // the "rules changed" paragraph (an older connection drops it). inbox-rules-told.ts.
    rulesTold.seen(session, bridgeHost(body), body[INBOX_RULES_CHANGED_POLL_FIELD] === true, body[INBOX_CONTEXT_SINCE_POLL_FIELD]);
    undeliverable.note(session, body[INBOX_UNDELIVERABLE_POLL_FIELD]);
    const requested = typeof body.waitMs === "number" && Number.isFinite(body.waitMs) ? body.waitMs : 0;
    const waitMs = Math.min(Math.max(requested, 0), INBOX_BRIDGE_POLL_MAX_MS);
    // Step 8: a polling session is live (New message can reach it) while its poll is held.
    const started = await live.pollStarted(session, bridgeHost(body), body);
    if (bridgeHost(body) === "claude-code") planLimits.heard(session, "claude", claudePlanWindows(body[INBOX_PLAN_LIMITS_POLL_FIELD]));
    // Released once, whatever happens (#4208): a poll that threw before it answered left its session live until a restart,
    // so the person's new threads went to a session that never read them. Released twice, it would end another poll's hold.
    let released = false;
    const answered = () => {
      if (released) return;
      released = true;
      started();
    };
    // Set once a held poll's listeners are all in place: from then on its `finish` releases it.
    let held = false;
    try {
      // A connection that reloads itself acts on its verdict (auto reload): wait, off the event loop, for it read from disk now.
      if (body[INBOX_AUTO_RELOAD_POLL_FIELD] === true) {
        live.reloadOfferFor(session);
        await claudeVerdicts.settle();
      }
      const sendNow = body[INBOX_SEND_NOW_POLL_FIELD] === true;
      // Tags: what this session was only tagged in goes to a connection that words it truthfully.
      const tags = body[INBOX_TAGS_POLL_FIELD] === true;
      // A busy session that can take an item mid-turn: what has waited long enough goes in now.
      const steer = live.deliveryConnectionOf(session);
      if (sendNow && steer?.busy === true && steer.send_now) autoSendFor(session, tags);
      // What waits for this session, and for the sessions its conversation continues that no longer poll
      // (`continues`, inbox-continuations.ts): each worded for the session it waits for.
      // A T3 thread's: never what the T3 wake handed for a send in flight (one owner per reply, `t3ModDelivers`).
      const t3Thread = bridgeHost(body) === INBOX_T3_HOST;
      const handedOut = () => {
        // What the thread's own Claude Code claimed goes to it as to any other: the process that resumes it looks after it.
        const t3Handed = t3Thread ? new Set(store.handover.handedTo(session).filter((id) => inboxModClaimState(store.dir, id, session) === null)) : null;
        // Nor anything the T3 wake works on now or holds a `t3 thread send` claim for (on disk: across restarts too).
        return live.pendingOf(session, { tags }).filter(item => {
          const root = store.message(item.message.thread_id);
          const pause = root?.launch?.limit_pause;
          if (!pause || pause.session !== item.as || pause.phase === "cancelled") return true;
          if (pause.phase === "waiting") return !!root && launch.supersedesWait(root, item.message);
          return pause.items.some(message => message.id === item.message.id);
        }).filter((item) => !withdrawnTidy(item.message) && !t3Handed?.has(item.message.id) && !(t3Thread && t3Wake.holds(item.as, item.message)));
      };
      const farWaiting = () => farWakes.pendingFor(session).filter((wake) => !(t3Thread && t3Wake.holds(session, farWakeItem(wake))));
      const commands = (items = handedOut()) => {
        // Then what a linked computer handed it from a thread there (inbox-far-wakes.ts), to a connection that words a tag,
        // followed by any Super Thread curation wakes queued for this session.
        const curate = readerWakesOn() && superThreads ? superThreads.curateWakes.pendingFor(session) : [];
        const list = [
          ...items.map((item) => replyCommand(item.message, sendNow, item.as)),
          ...(tags ? farWaiting().map((wake) => asHandedNow(farWakeItem(wake), wake.command, session)) : []),
          ...curate,
        ];
        // Handed an item for the running turn: an older connection does not poll again until it goes in.
        if (body[INBOX_STEER_POLLS_POLL_FIELD] !== true && list.some((command) => command.now === true)) live.steerHanded(session);
        return list;
      };
      // Ask AI: said on every answer until the client connects, so an answer that no one read loses nothing.
      const askWaits = () => (ask.waits(session) ? { [INBOX_ASK_WAITS_FIELD]: true } : {});
      // Auto reload (owner approval "cc-auto-reload"): a Claude Code connection that reloads itself is told the
      // version a /reload-plugins loads while the session is outdated (fix `restart`). An agent that reloads only
      // when written to is told with its items held back, so the reload runs before the turn they start.
      const reloadFor = (list: readonly unknown[]) => live.reloadAnswerFor(session, body, list.length > 0);
      // Its steps: always from a session the Inbox started, from any other only while a window shows its thread.
      const stepsFeed = stepsFeedOf(bridgeHost(body));
      const stepsSent = stepsFeed !== null;
      const stepsLaunched = stepsFeed === "claude" && ((thread) => thread !== null && !quietIn(session, thread))(launch.claudeLaunchThread(session));
      const stepsDue = stepsSent && !stepsLaunched && outsideSteps.due(session, body.started_at ?? null);
      const stepsWanted = () => (stepsLaunched || (stepsSent && outsideSteps.answer(session, body.started_at ?? null)) ? { [INBOX_STEPS_WANTED_FIELD]: true } : {});
      if (bridgeHost(body) === "claude-code") subagents.polled(session, body[INBOX_SUBAGENTS_DO_FIELD] === true);
      // Their list from every Claude Code session; `subagents_wanted` (the switch) also tells each subagent of the Inbox.
      const subagentsAsked = bridgeHost(body) === "claude-code" ? { [INBOX_SUBAGENTS_SEEN_FIELD]: subagentsWanted, ...(subagentsOn() ? { [INBOX_SUBAGENTS_WANTED_FIELD]: subagentsWanted } : {}) } : {};
      const firstAsked = INBOX_SUBAGENTS_SEEN_FIELD in subagentsAsked && subagentsToldTo.get(session) !== (body.started_at ?? null);
      if (firstAsked) {
        subagentsToldTo.set(session, body.started_at ?? null);
        subagents.back(session);
      }
      const subagentOrders = () => {
        const list = subagents.ordersFor(session);
        return list.length > 0 ? { [INBOX_SUBAGENTS_DO_FIELD]: list } : {};
      };
      const ordered = subagentOrders();
      const messagesAsked = bridgeHost(body) === "claude-code" && coordinatorOutside.wanted(session) ? { [INBOX_MESSAGES_WANTED_FIELD]: true } : {};
      const items = handedOut();
      const now = commands(items);
      const reload = reloadFor(now);
      const handed = reload.holdMs === null ? now : [];
      if (requested === 0 && reload.holdMs === null) {
        store.handover.asked(items.map((item) => item.message), session, wakeId(body));
        if (tags) farWakes.holds.asked(farWaiting(), session, wakeId(body));
      }
      if (handed.length > 0 || reload.first || waitMs === 0 || ask.waits(session) || firstAsked || stepsDue || INBOX_SUBAGENTS_DO_FIELD in ordered) {
        answered();
        return json({ commands: handed, ...askWaits(), ...reload.answer, ...stepsWanted(), ...subagentsAsked, ...messagesAsked, ...ordered });
      }
      return new Promise<Response>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          try {
            clearTimeout(timer);
            unsubscribe();
            stopFarWakes();
            stopCurateWakes();
            stopAskWaits();
            stopOrders();
            stopStepsWanted();
            req.signal.removeEventListener("abort", finish);
          } finally {
            answered();
          }
          const list = commands();
          // A connection that went away reads nothing: a hold starts only on an answer that arrives.
          const reload = req.signal.aborted ? { answer: {}, holdMs: null } : reloadFor(list);
          resolve(json({ commands: reload.holdMs === null ? list : [], ...askWaits(), ...reload.answer, ...stepsWanted(), ...subagentsAsked, ...messagesAsked, ...subagentOrders() }));
        };
        const timer = setTimeout(finish, Math.min(waitMs, reload.holdMs ?? waitMs));
        const unsubscribe = store.subscribe((line) => {
          if (line.kind === "message" && (isPersonAuthor(line.record.author) || store.isGhostSay(line.record)) && live.pendingOf(session, { tags }).length > 0) {
            // A New coordinator's root and setup are saved together in this turn. Read the recap after both.
            if (line.record.id === line.record.thread_id) queueMicrotask(finish);
            else finish();
          }
        });
        const stopOrders = subagents.onOrders((waiting) => {
          if (waiting === session) finish();
        });
        const stopStepsWanted = stepsSent ? outsideSteps.onWanted((waiting) => void (waiting === session && finish())) : () => {};
        const stopAskWaits = ask.onWaits((waiting) => {
          if (waiting === session) finish();
        });
        const stopFarWakes = farWakes.onWake((waiting) => {
          if (waiting === session && tags) finish();
        });
        const stopCurateWakes = superThreads
          ? superThreads.curateWakes.onWake((waiting) => {
              if (waiting === session && readerWakesOn()) finish();
            })
          : () => {};
        req.signal.addEventListener("abort", finish);
        held = true;
      });
    } finally {
      if (!held) answered();
    }
  };

  const wakeId = (body: Record<string, unknown>): string | null => (typeof body.wake_id === "string" && body.wake_id ? body.wake_id.slice(0, 100) : null);

  const bridgeHost = (body: Record<string, unknown>): string => (typeof body.host === "string" && body.host.trim() ? body.host.trim() : "agent");

  /**
   * `{ session, host, type: "delivered", id }`: the reply or message entered
   * the session as a turn. `{ session, host, type: "state", busy }` (step 8):
   * a turn started or ended, for the live sessions New message lists.
   */
  const bridgeEvent = async (req: Request): Promise<Response> => {
    const body = await readBody(req);
    const session = bridgeSession(body);
    const host = bridgeHost(body);
    if (body.type === "state") {
      live.stateChanged(session, host, body);
      if (body.busy === false) fileEdits.over(session);
      if (stepsFeedOf(host)) outsideSteps.sync();
      if (body.busy === false) alertHold.turnEnded(session);
      return json({ ok: true });
    }
    if (body.type === INBOX_BRIDGE_STEPS_EVENT) {
      const feed = stepsFeedOf(host);
      const launchId = feed === "claude" ? launch.claudeLaunchOf(session) : null;
      if (launchId) launch.claudeSteps(launchId, body.events);
      else if (feed) outsideSteps.take(session, body.events, feed);
      return json({ ok: true });
    }
    if (body.type === INBOX_BRIDGE_SUBAGENTS_EVENT) {
      if (host === "claude-code") subagents.take(session, body);
      return json({ ok: true });
    }
    if (body.type === INBOX_BRIDGE_MESSAGE_EVENT) return json({ ok: true, kept: host === "claude-code" && coordinatorOutside.claudeMessage(session, body.text) });
    if (body.type === INBOX_BRIDGE_WORDS_EVENT) {
      const turn = live.runStateOf(session);
      const posted = typeof body.text === "string" && !!turn?.turnItem && postTurnWords({ store, onChange: () => {} }, { item: turn.turnItem, since: turn.turnAt ?? 0, author: { host, session }, text: body.text }, (line) => process.stderr.write(`${line}\n`));
      return json({ ok: true, posted });
    }
    if (body.type === "given_back") {
      store.handover.letGo(session, wakeId(body));
      farWakes.holds.letGo(session, wakeId(body));
      return json({ ok: true });
    }
    // An item this session took for a session its conversation continues is recorded for that one, the session
    // the thread knows (`continues`, inbox-continuations.ts).
    // The acknowledgement names those ids again (`continues`), so it lands even after the stand-in changed.
    const acting = typeof body.id === "string" ? live.actingFor(session, body.id, parseInboxContinues(body[INBOX_CONTINUES_POLL_FIELD], session)) : session;
    // A linked computer's reply in this session's running turn, or no longer: its line there says the same. False when none there could be told.
    const tellFarInTurn = (id: string, handed: boolean): boolean => {
      let told = false;
      for (const far of farWakes.find(id)) if (far.session === session && !far.delivered_at && machines?.takes(far.machine, INBOX_INTO_TURN_MARK)) {
        told = true;
        for (const asked of far.asked_as ?? [session]) void machines.holdWrite(far.machine, FAR_DELIVERED_ROUTE, { idempotency_key: `far-handed:${far.reply_id}:${asked}:${Date.now()}`, message_id: far.reply_id, session: asked, handed }, far.thread_id, 0);
      }
      return told;
    };
    // Send now could not go into the running turn, or did not stay in it: the reply reads as queued again and waits for idle.
    if (body.type === "send_now_failed" && typeof body.id === "string") {
      live.steerDone(session);
      if (!store.message(body.id) && tellFarInTurn(body.id, false)) return json({ ok: true });
      store.handover.giveBack(body.id, acting);
      store.clearDeliverNow(body.id, acting);
      return json({ ok: true });
    }
    // In the running turn, not read yet (a running tool holds back the request that carries it): handed over, not delivered.
    // `handed: false`: nobody could be told (an older app there), so the plugin says Delivered now.
    if (body.type === INBOX_BRIDGE_INTO_TURN_EVENT && typeof body.id === "string") {
      live.steerDone(session);
      inboxNoteHolder(store.dir, body.id, session, body.pid);
      const item = store.message(body.id);
      if (item) store.handover.hand(item, acting, host);
      // Asked again by the plugin until the first try to reach that computer ended (this Inbox just started).
      else if (farWakes.find(body.id).some((far) => far.session === session && !far.delivered_at && (!machines || machines.notReadYet(far.machine)))) return json({ error: "Not known yet." }, 503);
      return json({ ok: true, handed: !!item || tellFarInTurn(body.id, true) });
    }
    if (body.type !== "delivered" || typeof body.id !== "string") {
      throw new InboxError("validation_error", 'type: "delivered" with the reply id, or "state" with busy.', { field: "type" });
    }
    live.steerDone(session);
    live.tookItem(session, body.id, body.began_turn === true);
    // A wake a linked computer handed it (inbox-far-wakes.ts): marked here, and that computer is told through the outbox.
    const far = store.message(body.id) ? null : farWakes.delivered(session, body.id);
    if (far) {
      tellFarDelivered(far, session);
      return json({ ok: true });
    }
    if (superThreads?.curateWakes.delivered(session, body.id)) {
      return json({ ok: true });
    }
    // An item the Inbox marked to go in by itself: whether it went into the running turn, or waited for the
    // turn to end (the session was seen idle after the mark: its own Ask question held the turn).
    const marked = store.message(body.id);
    const markedAt = marked
      ? marked.tags?.find((tag) => tag.session === acting && tag.deliver_now_by === "auto")?.deliver_now_at ??
        (marked.deliver_now_by === "auto" ? marked.deliver_now_at : null)
      : null;
    const intoTurn = markedAt ? live.deliveredIntoTurn(session, markedAt) : undefined;
    const together = body[INBOX_TOGETHER_EVENT_FIELD];
    const reply = store.recordDelivery(body.id, {
      host,
      session: acting,
      ...(intoTurn !== undefined ? { intoTurn } : {}),
      ...(typeof together === "number" && Number.isInteger(together) && together > 1 && together <= INBOX_TOGETHER_MAX ? { together } : {}),
    });
    // The Claude Code mod in a T3 thread's Claude put it in.
    if (host === INBOX_T3_HOST) noteT3Route({ route: "mod", agent: "claude", thread: reply.thread_id, reply: reply.id });
    return json({ ok: true, delivery: reply.delivery });
  };

  /**
   * A tool call answered here as a tool result, before the MCP server (which
   * has no such tool) would say "unknown tool", with nothing written:
   * `wait_for_reply`, gone from the Inbox while an older plugin, skill or
   * client may still call it, and `card` while the Board is off (a session
   * listed the tool while it was on; its tool list is fixed for the session),
   * and `steps` while code review only. Anything else, or a body that does not read, goes on to the MCP server
   * unchanged.
   */
  const refusedToolCall = (body: unknown): object | null => {
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    const call = body as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: { name?: unknown } };
    if (call.method !== "tools/call" || call.id === undefined) return null;
    const text =
      call.params?.name === INBOX_REMOVED_ACTION
        ? INBOX_REMOVED_ACTION_TEXT
        : call.params?.name === "card" && !boardOn()
          ? INBOX_BOARD_OFF_TEXT
          : call.params?.name === "steps" && !agentStepsOn()
            ? INBOX_STEPS_OFF_TEXT
            : call.params?.name === "routine" && !scheduledCap.on()
              ? INBOX_SCHEDULED_OFF_TEXT
              : null;
    return text ? { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text }], isError: true } } : null;
  };
  /**
   * A call on its way to the MCP server, from `/mcp` or from an agent on boat (inbox-launch-boat-tools.ts). Naming an
   * agent_session is presence: that session is not "ended" while it talks to the Inbox, connection or not. Oh My Pi's
   * sessions write as "Oh My Pi" (inbox-runtime-name.ts); a call carrying steps while they are off goes without them.
   */
  const admitMcpCall = (body: unknown): { refused: object } | { body: unknown; changed: boolean } => {
    void noteMcpPresence(body);
    const refused = refusedToolCall(body);
    if (refused) return { refused };
    const stripped = withoutOffSteps(body, agentStepsOn());
    const named = withRuntimeAgentName(stripped ?? body, live.runtimeOfSession);
    return { body: named ?? stripped ?? body, changed: !!(stripped || named) };
  };

  /** The agent sessions a `/mcp` POST's tool calls name (a batch included), as MCP presence. */
  const noteMcpPresence = async (body: unknown): Promise<void> => {
    try {
      for (const call of Array.isArray(body) ? body : [body]) {
        if ((call as { method?: unknown } | null)?.method !== "tools/call") continue;
        const params = (call as { params?: { arguments?: Record<string, unknown>; _meta?: unknown } }).params;
        const args = params?.arguments;
        const session = typeof args?.agent_session === "string" ? args.agent_session.trim() : null;
        // Who it is, when the call says: an MCP agent the person can tag (inbox-tags.ts).
        if (session) live.seenOverMcp(session, { host: args?.agent_host, name: args?.agent_name });
        // A Codex thread (inbox-codex-wake.ts). Codex names its thread on every call (`_meta.threadId`), so a
        // tool without a session (search, get_guide_brief) counts too: it is there, and it read what was queued
        // before this turn started. While this Inbox can wake it (not a `codex exec` run), it is live for New
        // message, compose and tags. A command its shell runs (host codex, CODEX_THREAD_ID) names no turn, so
        // it marks a queued Tidy wake delivered but no reply; it is live when the wake reaches its thread.
        const meta = params?._meta;
        const thread = codexThreadOfCall(meta);
        const antigravity = thread ? null : antigravityConversationOfCall(meta);
        if (antigravity && (!session || session === antigravity.conversation)) {
          // An Antigravity conversation (inbox-antigravity-wake.ts): it names itself on every call, so a tool without a
          // session counts too. While a server that holds it answers, it is live for New message, compose and tags.
          if (!session) live.seenOverMcp(antigravity.conversation, { host: INBOX_ANTIGRAVITY_HOST });
          antigravityWake.noteToolCall(antigravity.conversation, meta);
          if (await antigravityWake.wakes(INBOX_ANTIGRAVITY_HOST, antigravity.conversation, meta)) await live.seenWakeOnly(antigravity.conversation, INBOX_ANTIGRAVITY_HOST, args?.project_path);
          // Named by its conversation's own title (inbox-antigravity-title.ts): it never polls to say it.
          void antigravityNames.refresh(antigravity.conversation);
        } else if (thread && (!session || session === thread)) {
          if (!session) live.seenOverMcp(thread, { host: INBOX_CODEX_HOST });
          codexWake.noteToolCall(thread, codexTurnStartedAt(meta));
          const said = codexCallFacts(meta);
          if (said) noteCodexFacts(thread, said);
          void readCodexContext(thread);
          if (await codexWake.wakes(INBOX_CODEX_HOST, thread, meta)) {
            await live.seenWakeOnly(thread, INBOX_CODEX_HOST, args?.project_path);
          }
        } else if (session && args?.agent_host === INBOX_T3_HOST && isT3ThreadId(session)) {
          // A T3 Code thread (inbox-t3-wake.ts; the shim names it from T3CODE_THREAD_ID): it is there, and while
          // a saved T3 grant reaches it, it is live for New message, compose and tags.
          t3Wake.noteToolCall(session);
          if (await t3Wake.wakes(INBOX_T3_HOST, session)) await live.seenWakeOnly(session, INBOX_T3_HOST, args?.project_path);
        } else if (session && args?.agent_host === INBOX_CODEX_HOST && isCodexThreadId(session)) {
          // A command its shell runs: live when the wake reaches its thread (its rollout says it keeps running), as a call.
          codexWake.noteToolCall(session, null);
          if (await codexWake.wakes(INBOX_CODEX_HOST, session, undefined)) await live.seenWakeOnly(session, INBOX_CODEX_HOST, args?.project_path);
        } else if (session && args?.agent_host === INBOX_ANTIGRAVITY_HOST && isAntigravityConversationId(session) && !launchedAntigravity().has(session) && !antigravityCallNamesConversation(meta)) {
          // A command its shell runs (ANTIGRAVITY_CONVERSATION_ID): live when a server holds it, as a call.
          antigravityWake.noteToolCall(session, meta);
          if (await antigravityWake.wakes(INBOX_ANTIGRAVITY_HOST, session, meta)) await live.seenWakeOnly(session, INBOX_ANTIGRAVITY_HOST, args?.project_path);
          void antigravityNames.refresh(session);
        } else if (session && args?.agent_host === INBOX_QWEN_HOST && isQwenSessionId(session)) {
          // A Qwen Code session (inbox-qwen-wake.ts; the shim names it from Qwen's registry): it is there, and
          // what Qwen queued for it before now has reached it. While this Inbox can wake it, it is live for New
          // message, compose and tags, until its record goes.
          qwenWake.noteToolCall(session);
          if (await qwenWake.wakes(INBOX_QWEN_HOST, session, meta)) await live.seenWakeOnly(session, INBOX_QWEN_HOST, args?.project_path);
        }
      }
    } catch {
      // A shape it does not know: the MCP handler answers it.
    }
  };

  // ── New message (step 8): the live sessions and the window's two routes (packages/server/inbox-sessions.ts) ──
  // Which polling sessions run an older plugin than a restart loads (inbox-restart.ts), read off the event loop
  // (inbox-restart-verdicts.ts): a list read answers with the verdicts last published, and a read that changes one
  // pushes the sidebar's count at once.
  const claudeVerdicts = createClaudeRestartVerdicts(agentEnvironment, {
    cliVersion: version,
    ...(options.claudePluginFs ? { fs: options.claudePluginFs } : {}),
    onChange: () => pushRestartCount(),
  });
  /** A route that acts on a verdict: ask for every live session's (queues the stale ones), then wait for the read. */
  const settleRestartVerdicts = async (): Promise<void> => {
    live.restartAgents();
    await claudeVerdicts.settle();
  };
  /** The sidebar's "Reload Claude Code N", pushed to every window when it changes. */
  let lastRestartCount = "";
  const pushRestartCount = () => {
    const restartAgents = live.restartAgents();
    const count = JSON.stringify(restartAgents);
    if (count === lastRestartCount) return;
    lastRestartCount = count;
    for (const listener of statusListeners) listener(restartAgents);
  };
  // Pi's settings pin an exact extension version: `pi update --extensions` skips it.
  const piPinned = createPiPinReader(agentEnvironment);
  // OpenCode 2's configured spec: `opencode2 plugin update` takes it as its target (only Plannotator), and a pinned one never moves.
  const openCodeSpec = createOpenCodeSpecReader(agentEnvironment);
  let offWakeStatus: (session: string) => "alive" | "dead" | null = () => null;
  let t3Reach: ReturnType<typeof t3Reachable> | null = null;
  /** The launch's `orca` and its env (`launch.orcaCall`), for the Orca wake: set once the launch is made below. */
  let orcaCallOfLaunch: (() => Promise<{ command: string; env: Record<string, string> } | null>) | null = null;
  const sessionsOff = createInboxSessionsOff({
    dataDir,
    statusOf: (session) => offWakeStatus(session),
    apply: (session, off) => live.markOff(session, off),
  });
  const offHold = inboxOffHold(sessionsOff, (session) => live.keepsOwnOff(session));
  // Whether a turn runs in a T3 Code thread, from T3's own state (inbox-t3-turns.ts): its agents that say nothing of it.
  const t3Turns = createT3Turns({ home: () => t3TurnsHomeOf(agentEnvironment) });
  // Whether a T3 Code thread is open or settled (inbox-t3-turns.ts), so Claude, Codex and launched agents match in the sidebar.
  const t3ThreadStates = createT3ThreadStates({ home: () => t3TurnsHomeOf(agentEnvironment) });
  const live = createInboxLiveSessions({
    farStuck: (session, itemId) => farTags.stuck(session, itemId),
    wakeLost: (session, itemId) => codexWake.lost(session, itemId),
    ...(options.sessionsNow ? { now: options.sessionsNow } : {}),
    reloadsOnlyWhenWritten: (session) =>
      reloadsOnlyWhenWritten([session, ...live.continuesOf(session)], {
        on: coordinatorOn,
        coordinators: () => coordinators.list(),
        owner: (threadId) => store.threadOwner(threadId)?.session ?? null,
        wrote: (one) => store.listRows({ inbox: "all", session: one }).map((row) => ({ thread_id: row.thread_id, archived: inboxRowArchived(row) })),
        messages: (threadId) => store.thread(threadId)?.messages ?? [],
      }),
    // A session tagged in from another computer (inbox-far-tags.ts).
    // On a computer no longer linked, a T3 thread waits to come back: not ended, and not connected.
    farLive: (session) => t3ComputerGone(session) || farTags.lists(session),
    refreshFar: (sessions) => farTags.refresh(sessions),
    farConnection: (session) => (computerGone(session) ? goneConnection(session) : (farTags.connectionOf(session) ?? (wokenThere(session) ? { busy: null, send_now: false } : null))),
    store,
    serverSession,
    // The root, and the linked worktree a session works in (the To list tells two alike sessions apart by it).
    resolveRoot: (path) =>
      projectRoots.resolveNamed(path).catch((error) => {
        const known = folderHeld(path) ? (store.projectByRoot(path) ?? nearestProjectHolding(repositoryProjects(), path)) : null;
        if (!known) throw error;
        return { root: known.root, worktree: null };
      }),
    outdatedOf: (host, plugin, folder) => {
      if (host === "claude-code") return claudeVerdicts.get({ loaded: plugin, folder });
      if (host === "pi") return piSessionOutdated(plugin, version, { pinned: piPinned() });
      return host === "opencode" ? openCodeSessionOutdated(plugin, version, { spec: openCodeSpec() }) : null;
    },
    displayFolder: (path) => displayPath(path, agentEnvironment) ?? path,
    restartCommandOf: (host, folder, session) => (host === "claude-code" ? claudeRestartCommand(folder, session) : null),
    settleVerdicts: settleRestartVerdicts,
    autoSendAfterMs: options.autoSendAfterMs ?? INBOX_AUTO_SEND_AFTER_MS,
    // A Codex thread has no connection that polls: it is there until Codex says its thread is gone.
    // A Qwen Code session too, until its registry record goes (inbox-qwen-wake.ts).
    // A Claude Code session in an Orca chat that Orca put to sleep: there while Orca has the chat (inbox-orca-chat-wake.ts).
    wakeOnlyStatus: (session) => codexStatus(session) ?? qwenWake.status(session) ?? (t3ComputerGone(session) ? null : t3Wake.status(session)) ?? antigravityWake.status(session) ?? vibeWake.status(session) ?? antigravityStartedWake.status(session) ?? museStartedWake.status(session) ?? grokStartedWake.status(session) ?? acpTableStartedWake.status(session) ?? claudeBoatWake.status(session) ?? cloudWake.status(session) ?? orcaWake.status(session),
    // An agy CLI conversation stays listed while an agy has it open, or its hand-over stands and its agy runs, however long since its last call.
    // A Codex thread a reply reaches through its own queue, and a reachable T3 Code thread, too (inbox-codex-reachable.ts, inbox-t3-reachable.ts).
    wakeOnlyHeld: (session) => antigravityOpen.holds(session) || antigravityHandovers.holds(session) || codexReach.holds(session) || (t3Reach?.holds(session) ?? false),
    wakeOnlyBusy: (session, host) => t3SessionBusyOf(session, host, t3Turns, codexInT3) ?? (host === INBOX_CODEX_HOST ? codexRollouts.busyOf(session) : null),
    prepareAgentListed: (entries) => t3WarmSessions(entries, t3ThreadStates, codexInT3),
    agentListed: (session, host, liveNow, busy) => t3AgentListed(session, host, liveNow, busy, t3ThreadStates, codexInT3, (id) => t3Reach?.holds(id) ?? false),
    turnWaitsOf: (session) => vibeWake.waits(session) ?? antigravityStartedWake.waits(session) ?? museStartedWake.waits(session) ?? grokStartedWake.waits(session) ?? acpTableStartedWake.waits(session) ?? claudeBoatWake.waits(session),
    pollsItself: (session) => cloudPollsItself(session),
    started: (session) => wokenAsStarted(session),
    startedUnheard: (session) => (launchReady && wokenAsStarted(session) ? (tagsRoute.unheard().find((agent) => agent.session === session)?.host ?? null) : null),
    tagWaitsForStart: (threadId, session) => store.message(threadId)?.to?.session !== session && (startFailed(session) || (farTags.away(session) && !computerGone(session))),
    deleted: (session, lastAt) => startedDeletedAt(session) !== null && lastAt <= startedDeletedAt(session)!,
    reopen: async (threadId, sessions) => {
      const thread = store.thread(threadId);
      return thread ? sessionReopen(thread.messages, thread.project.root, sessions) : {};
    },
    sessionOff: offHold,
    uncertainItemsOf: (session) => [...savedThereOf(session), ...codexWake.uncertainItems(session), ...qwenWake.uncertainItems(session), ...t3Wake.uncertainItems(session), ...antigravityWake.uncertainItems(session), ...vibeWake.uncertainItems(session), ...antigravityStartedWake.uncertainItems(session), ...museStartedWake.uncertainItems(session), ...grokStartedWake.uncertainItems(session), ...acpTableStartedWake.uncertainItems(session), ...claudeBoatWake.uncertainItems(session)],
    linkCommandOf: (session) => (antigravityWake.linkNeeded(session) ? INBOX_ANTIGRAVITY_LINK_COMMAND : null),
    // A session that is an agent with a face (its conversation's earlier id, its launch): its threads show that face too.
    firstSeen: agentFirstSeen,
    onSent: noteSend,
    // A pane a session names by its block alone (Rex 0.1): which Rex session holds it, as Rex last said.
    rexSessionOf: (block) => rex.heldBy(block),
    onOrcaChat: (session, chat) => {
      orcaWake.noteChat(session, chat);
      // A chat the Inbox started in Orca: its launch's message becomes this session's (inbox-launch.ts `orcaChat`).
      launch.orcaChat(session, chat);
    },
    onPoll: (session, continues) =>
      agentFacesFile.link(session, () => [
        ...continues,
        ...launch
          .agents()
          .filter((agent) => agent.session === session)
          .map((agent) => agent.launch_id),
      ]),
    onLabel: (session, label, title) => sessionLabelStore.note(session, label, title),
  });

  // The Codex wake: the person's items for a Codex thread go in as a new turn through `codex queue`,
  // once each (inbox-codex-wake.ts). Worded like any bridge command.
  /** The launch engine exists (the Codex wake is made before it). */
  let launchReady = false;
  let sweepConductor = () => {};
  const { sessions: launchedSessions, to: launchedTo } = createLaunchedSessions(store);
  /**
   * A Codex thread a launch of this Inbox started (not deleted): only its host takes the thread's items. Not one an
   * Orca chat runs (a Codex started in Orca): its items go the wake's own way, as any Codex thread's.
   */
  const launchedCodex = (session: string) => launchedSessions("codex:not-orca", (m) => m.launch?.agent === INBOX_CODEX_HOST && !inboxLaunchInOrca(m.launch) && m.to?.host === INBOX_CODEX_HOST).has(session);
  // T3 Code on this machine: both T3 wakes send through its `t3` command first, with no sign-in (inbox-t3-local.ts).
  const t3Local = createT3Local({ environment: agentEnvironment });
  // A Codex thread the person started in T3 Code: its T3 thread, for whether a turn runs there (inbox-t3-turns.ts).
  const codexInT3 = createT3CodexThreads({ ownedByT3: (codex) => codexWake.ownedByT3(codex), threadOf: (codex) => t3Local.threadOfCodexThread(codex) });
  // Which way each reply to a T3 thread went, one debug-log line each (`t3_route`); the log is made below.
  const t3Routes: { note: ((route: T3Route) => void) | null } = { note: null };
  const noteT3Route = (route: T3Route) => t3Routes.note?.(route);
  const wokenAsStarted = (session: string) => launchedSessions("woken here", startedAndWoken).has(session);
  const startFailed = (session: string) => launchReady && wokenAsStarted(session) && launch.startFailed(session);
  const startedDeletedAt = (session: string): string | null =>
    wokenAsStarted(session) ? null : (store.launchedRoots().findLast((m) => m.to?.session === session && !!m.launch?.deleted_at && startedAndWoken(m))?.launch?.deleted_at ?? null);
  // A linked computer's wake for a session this Inbox wakes itself goes the same way as a tag here
  // (inbox-far-host-wakes.ts): their store holds it as one more item, worded as that computer worded it.
  const farHosts = farWakeStore(store, farWakes, tellFarDelivered, (far, session, wait) => {
    // Never as a delivery, which an older computer would take it for: it names no `reply_id`, and is refused there.
    void machines?.holdWrite(far.machine, FAR_DELIVERED_ROUTE, { idempotency_key: `far-waits:${far.reply_id}:${session}:${wait}:${Date.now()}`, message_id: far.reply_id, session, t3_wait: wait }, far.thread_id, 0);
  }, computerGone, (id, session) => wentThere(id, session) !== null, wokenAsStarted);
  const wakeCommandOf = (item: InboxMessage, session: string) => {
    const far = farHosts.commandOf(item, session);
    return far ? asHandedNow(item, far, session) : replyCommand(item, false, session);
  };
  const codexWake = createInboxCodexWake({
    store: farHosts.store,
    environment: agentEnvironment,
    commandOf: wakeCommandOf,
    // A Codex thread the Inbox launched: its host puts the item in as a turn over the app-server it runs (the launch
    // engine is made below; the wake's first look runs after this function's synchronous part, when it exists).
    // Until it exists, a launched thread's item waits (never `codex queue`), and any other goes the queue's way.
    deliver: (session, text, item, how) => (launchReady ? launch.deliver(INBOX_CODEX_HOST, session, text, item, how) : Promise.resolve(launchedCodex(session) ? ("hold" as const) : ("queue" as const))),
    launched: (session) => launchedCodex(session),
    waits: (item, session) => launchReady && launch.cardWaitsForTurn(INBOX_CODEX_HOST, item, session),
    queued: (session, item, at) => codexTurnWords.expect(session, item, at),
    // A steps-only Tidy wake with steps off is withdrawn, never handed (a switch turned off in config.json by hand).
    skip: (item) => withdrawnTidy(item),
    hold: offHold,
    // A Codex thread T3 Code runs: its items go into the T3 thread with T3's own `t3` command (inbox-t3-local.ts).
    t3: t3Local,
    t3Delivers: (thread, item) => t3Wake.delivers(thread, item),
    route: noteT3Route,
    ...(options.codexWake?.extraClis ? { extraClis: options.codexWake.extraClis } : {}),
    ...(options.codexWake?.now ? { now: options.codexWake.now } : {}),
    ...(options.codexWake?.queueTimeoutMs ? { queueTimeoutMs: options.codexWake.queueTimeoutMs } : {}),
    ...(options.codexWake?.wholeReadLookMs ? { wholeReadLookMs: options.codexWake.wholeReadLookMs } : {}),
    ...(options.codexWake?.cutLookMs ? { cutLookMs: options.codexWake.cutLookMs } : {}),
    ...(options.codexWake?.cutWaitMs ? { cutWaitMs: options.codexWake.cutWaitMs } : {}),
  });
  const codexReach = codexReachable(store, codexWake, live.clock);
  // At start, every Codex thread a reply reaches is listed (last heard when it last wrote), not only after its next call.
  void (async () => {
    const reached = codexReach.sessions();
    if (reached.size === 0 || (await codexWake.cli()) === null) return;
    for (const [session, { root, at }] of reached) await live.seenWakeOnly(session, INBOX_CODEX_HOST, root, { at });
  })().catch(() => {});

  // The Mistral Vibe wake: the person's items for a Vibe session this Inbox launched go in as a turn over the
  // `vibe-acp` its host runs (inbox-vibe-wake.ts). A Vibe session the person started has no way in: it reads.
  const vibeWake = createInboxVibeWake({
    store: farHosts.store,
    commandOf: wakeCommandOf,
    // Until the launch engine exists (it is made below), a launched session's item waits.
    deliver: (session, text, item) => (launchReady ? launch.deliver(INBOX_VIBE_HOST, session, text, item) : Promise.resolve("hold" as const)),
    launched: () => launchedTo(INBOX_VIBE_HOST),
    skip: (item) => withdrawnTidy(item),
  });

  // The same wake for an Antigravity session New message started: the person's items go in as a turn over the
  // `agy acp` its host runs (inbox-launch-antigravity.ts). Every other Antigravity session keeps the agentapi wake below.
  const antigravityLaunches = () => [...store.launchedRoots(), ...store.scheduledRunLaunches()].filter((m) => m.launch?.agent === INBOX_ANTIGRAVITY_HOST);
  const NO_SESSIONS: ReadonlySet<string> = new Set();
  // With the testing switch off and no Antigravity session ever started here, none can be: no scan of the launches.
  let antigravityStartedHere = antigravityLaunches().length > 0;
  // Asked for every session of every list read: the launches are gone over again only when one changed.
  let antigravityLookedAt = store.launchesVersion();
  const launchedAntigravity = (): ReadonlySet<string> => {
    if (!antigravityStartedHere && !antigravityLaunchOn()) return NO_SESSIONS;
    if (!antigravityStartedHere && antigravityLookedAt !== store.launchesVersion()) {
      antigravityLookedAt = store.launchesVersion();
      antigravityStartedHere = antigravityLaunches().length > 0;
    }
    return launchedTo(INBOX_ANTIGRAVITY_HOST);
  };
  const antigravityStartedWake = createInboxVibeWake({
    store: farHosts.store,
    commandOf: wakeCommandOf,
    deliver: (session, text, item, how) => (launchReady ? launch.deliver(INBOX_ANTIGRAVITY_HOST, session, text, item, how) : Promise.resolve("hold" as const)),
    // agy takes a prompt into its running turn: Send now, and the 5 minutes (`autoSendSweep`), work there.
    steerable: (session) => launchReady && launch.steerable(INBOX_ANTIGRAVITY_HOST, session),
    launched: launchedAntigravity,
    skip: (item) => withdrawnTidy(item),
    agent: { host: INBOX_ANTIGRAVITY_HOST, name: INBOX_ANTIGRAVITY_NAME, claimDir: "antigravity-deliver" },
  });

  // The same wake for a Muse Code session New message started: its items go in as a turn over the `muse acp` its host
  // runs (inbox-launch-muse.ts). A Muse session the person started has no way in: it reads its thread, as before.
  const museStartedWake = createInboxVibeWake({
    store: farHosts.store,
    commandOf: wakeCommandOf,
    deliver: (session, text, item) => (launchReady ? launch.deliver(INBOX_MUSE_HOST, session, text, item) : Promise.resolve("hold" as const)),
    launched: () => launchedTo(INBOX_MUSE_HOST),
    skip: (item) => withdrawnTidy(item),
    agent: { host: INBOX_MUSE_HOST, name: INBOX_MUSE_NAME, claimDir: "muse-deliver" },
  });

  // The same for a Grok Build session New message started (inbox-launch-grok.ts). One the person started is not woken.
  const grokStartedWake = createInboxVibeWake({
    store: farHosts.store,
    commandOf: wakeCommandOf,
    deliver: (session, text, item) => (launchReady ? launch.deliver(INBOX_GROK_HOST, session, text, item) : Promise.resolve("hold" as const)),
    launched: () => launchedTo(INBOX_GROK_HOST),
    skip: (item) => withdrawnTidy(item),
    agent: { host: INBOX_GROK_HOST, name: INBOX_GROK_NAME, claimDir: "grok-deliver" },
  });

  // The same, one wake each, for Kiro, Copilot CLI, Devin CLI and Droid sessions New message started (inbox-launch-acp-agents.ts).
  const acpTableStartedWake = combineInboxVibeWakes(
    INBOX_ACP_TABLE_AGENTS.map(({ host, name }) =>
      createInboxVibeWake({
        store: farHosts.store,
        commandOf: wakeCommandOf,
        deliver: (session, text, item) => (launchReady ? launch.deliver(host, session, text, item) : Promise.resolve("hold" as const)),
        launched: () => launchedTo(host),
        skip: (item) => withdrawnTidy(item),
        agent: { host, name, claimDir: `${host}-deliver` },
      }),
    ),
  );

  // The same wake for a Claude Code that runs on boat (inbox-launch-claude-boat.ts): its plugin can't poll this Inbox
  // from there, so its items go in as turns over the `claude -p` its host runs. Every other Claude Code polls, as before.
  const launchedClaudeOnBoat = () => launchedSessions("claude-code:boat", (m) => m.launch?.agent === "claude-code" && m.launch.boat === true && m.to?.host === "claude-code");
  const claudeBoatWake = createInboxVibeWake({
    store: farHosts.store,
    commandOf: wakeCommandOf,
    deliver: (session, text, item) => (launchReady ? launch.deliver("claude-code", session, text, item) : Promise.resolve("hold" as const)),
    launched: launchedClaudeOnBoat,
    skip: (item) => withdrawnTidy(item),
    agent: { host: "claude-code", name: "Claude Code", claimDir: "claude-boat-deliver" },
    confirms: true,
  });

  // The Qwen Code wake: the person's items for a running Qwen session go in over Qwen's cross-session
  // messaging, once each, as Plannotator's trusted sender (inbox-qwen-wake.ts, inbox-qwen-trust.ts).
  const qwenWake = createInboxQwenWake({
    store: farHosts.store,
    environment: agentEnvironment,
    dataDir,
    commandOf: wakeCommandOf,
    // A steps-only Tidy wake with steps off is withdrawn, never handed (a switch turned off in config.json by hand).
    skip: (item) => withdrawnTidy(item),
    hold: offHold,
    ...options.qwenWake,
  });

  // The Antigravity wake: the person's items for an Antigravity conversation go in through Antigravity's own
  // `agentapi send-message`, once each (inbox-antigravity-wake.ts). Its sessions are named by their conversations'
  // own titles, read on their calls and when a lookup finds them (inbox-antigravity-title.ts).
  const antigravityNames = createAntigravityNames({
    titleOf: (conversation) => antigravityWake.title(conversation),
    note: (session, label, title) => sessionLabelStore.note(session, label, title),
    name: (session, label, title) => live.nameWakeOnly(session, label, title),
  });
  // Which running agy has each CLI conversation open (inbox-antigravity-open.ts): it stays listed and its replies go in
  // for as long as it is, with no step for the agent. Not on Windows: there it hands over, as before.
  const antigravityOpen = createAntigravityOpen({
    dataDir: () => (agentHomeAllowed(agentEnvironment) ? join(agentEnvironment.homeDir, ".gemini", INBOX_ANTIGRAVITY_DATA_DIRS.cli) : null),
    any: () => antigravityWake.knowsAny(),
    knows: (conversation) => antigravityWake.knows(conversation),
    admit: antigravityOpenAdmit({
      wake: { noteHandover: (s) => antigravityWake.noteHandover(s), noteToolCall: (s, meta) => antigravityWake.noteToolCall(s, meta), wakes: (h, s, meta) => antigravityWake.wakes(h, s, meta) },
      live,
      names: antigravityNames,
      wrote: (conversation) => {
        const message = store.latestAgentMessages().get(conversation);
        if (message) return { root: store.project(message.project_id)?.root, at: Date.parse(message.created_at) };
        const far = farWakes.writer(conversation);
        return far ? { root: far.path, at: far.at } : null;
      },
    }),
    gone: (conversation) => {
      if (!antigravityHandovers.holds(conversation)) antigravityWake.ended(conversation);
    },
  });
  const antigravityWake = createInboxAntigravityWake({
    open: antigravityOpen,
    store: farHosts.store,
    environment: agentEnvironment,
    commandOf: wakeCommandOf,
    skip: (item) => withdrawnTidy(item),
    hold: offHold,
    startedHere: (session) => launchedAntigravity().has(session),
    onFound: (conversation) => void antigravityNames.refresh(conversation),
    // A hand-over's server refused: its listed agy is re-checked now (a reused pid drops it).
    linkRefused: () => void antigravityHandovers.look(),
    ...options.antigravityWake,
  });
  // An agy CLI conversation is listed from its hand-over alone, before any Inbox call, while its agy runs
  // (inbox-antigravity-handovers.ts): the command tells this Inbox, and the links folder is looked at besides.
  // Not on Windows (no owner, mode or `ps` to check there): listed at its first Inbox call, as before.
  const antigravityHandovers = createAntigravityHandovers({
    linksDir: join(farHosts.store.dir, ...INBOX_ANTIGRAVITY_LINKS_FOLDER),
    admit: antigravityHandoverAdmit({ wake: antigravityWake, live, names: antigravityNames }),
    gone: (conversation) => {
      if (!antigravityOpen.holds(conversation)) antigravityWake.ended(conversation);
    },
    openAt: antigravityOpen.at,
    // One the Inbox started itself is there through its own path.
    skip: (conversation) => launchedAntigravity().has(conversation),
    // Why a hand-over is not listed, once per file per reason (the debug log is made further down; a look runs later).
    note: (fields) => {
      try {
        debugLog?.note("agy_handover", fields);
      } catch {}
    },
  });

  // The T3 Code wake: the person's items for a T3 thread go in as a T3 turn, through T3's `t3` command on this
  // machine, else T3's MCP API under the grant `plannotator t3 login` saved (inbox-t3-wake.ts).
  // One owner per reply to a T3 Code thread: the mod while it polls as the thread, else the T3 wake
  // (`createT3ModOwner`). The bridge poll, for its part, never hands the mod what the T3 wake handed for a send in flight.
  const t3Resweeps = new Map<number, ReturnType<typeof setTimeout>>();
  const t3ModDelivers = createT3ModOwner({
    local: t3Local,
    holdsPoll: (session) => live.holdsPollNow(INBOX_T3_HOST, session),
    polledLately: (session) => live.pollsNow(INBOX_T3_HOST, session),
    claimed: (item, session) => inboxClaimDirs(store.dir, store.deliveryIdOf(item, session), session).some((dir) => existsSync(dir)),
    resweep: (ms) => {
      if (t3Resweeps.has(ms)) return;
      const timer = setTimeout(() => {
        t3Resweeps.delete(ms);
        void t3Wake.sweep();
      }, ms);
      (timer as { unref?: () => void }).unref?.();
      t3Resweeps.set(ms, timer);
    },
    liveMs: INBOX_SESSION_LIVE_MS,
    probeMs: INBOX_T3_PROBE_MS,
  });
  // The Orca wake (its `hold`: off by `plannotator inbox off`, or as the session's last poll said, since a sleeping
  // chat no longer polls): a Claude Code session in an Orca chat that Orca put to sleep is woken by a doorbell mail through
  // Orca's own `orca orchestration send`, once per waiting reply, while the mod does not poll; the mod then hands the
  // reply over itself (inbox-orca-chat-wake.ts, #3869).
  const orcaWake = createInboxOrcaWake({
    store,
    environment: agentEnvironment,
    // The `orca` a start in Orca runs, with the launch's env (the login PATH; a sandbox's fakes), once the launch is up.
    orcaCall: async () => (orcaCallOfLaunch ? orcaCallOfLaunch() : null),
    polls: (session) => live.pollsNow("claude-code", session),
    skip: (item) => withdrawnTidy(item),
    hold: orcaWakeHold(offHold, live),
    // A reply from a thread on a linked computer: the chat's mod gets it as its poll's far wake.
    far: { idsFor: (session) => farWakes.pendingFor(session).map((wake) => wake.command.id), onWake: (listener) => farWakes.onWake(listener) },
    ...options.orcaWake,
  });
  const t3Wake = createInboxT3Wake({
    store: farHosts.store,
    dataDir,
    commandOf: wakeCommandOf,
    // A steps-only Tidy wake with steps off is withdrawn, never handed (a switch turned off in config.json by hand).
    skip: (item, session) => withdrawnTidy(item) || t3ModDelivers(item, session),
    hold: orcaWakeHold(offHold, live),
    local: t3Local,
    route: noteT3Route,
    ...options.t3Wake,
  });
  offWakeStatus = (session) => codexWake.status(session) ?? qwenWake.status(session) ?? t3Wake.status(session) ?? antigravityWake.status(session);
  let t3ReachStopped = false;
  const seedT3Reach = async () => {
    if (t3ReachStopped || !t3Reach) return;
    const reached = t3Reach.sessions();
    // One read of T3's state answers for every thread it has; only the others are asked one by one.
    t3ThreadStates.prime([...reached.keys()]);
    for (const [session, { root, at }] of reached) {
      if (t3ReachStopped || t3Wake.status(session) === "dead") continue;
      if (t3ThreadStates.stateOf(session) !== null || (await t3Wake.wakes(INBOX_T3_HOST, session))) {
        if (!t3ReachStopped) await live.seenWakeOnly(session, INBOX_T3_HOST, root, { at });
      }
    }
  };
  t3Reach = t3Reachable(store, t3Wake, live.clock, {
    onEligible: (session, root) => {
      if (t3ReachStopped || t3Wake.status(session) === "dead") return;
      if (live.allLive().some((entry) => entry.host === INBOX_T3_HOST && entry.session === session)) {
        void live.seenWakeOnly(session, INBOX_T3_HOST, root).catch(() => {});
        return;
      }
      void (async () => {
        if (t3ReachStopped) return;
        if (await t3Wake.wakes(INBOX_T3_HOST, session)) {
          if (!t3ReachStopped) await live.seenWakeOnly(session, INBOX_T3_HOST, root);
        }
      })().catch(() => {});
    },
  });
  void seedT3Reach().catch(() => {});
  // If T3 Code opens after Inbox starts, re-seed startup T3 threads once it comes up.
  if (t3Reach.sessions().size > 0 && !t3Local.running()) {
    t3Local.onceRunning(() => {
      if (!t3ReachStopped) void seedT3Reach().catch(() => {});
    });
  }

  const cloudAgents = createInboxCloudAgents({
    store,
    dataDir,
    onChange: (agents) => {
      cloudWake.agentsChanged(agents);
      // An own start's agent called in: its run line says Connected.
      if (agents.some((agent) => agent.started)) ownStartsChanged();
    },
    ...(options.cloudWake?.timeoutMs ? { timeoutMs: options.cloudWake.timeoutMs } : {}),
    devices: () => phones?.agentDevices ?? null,
    relayUp: () => relay?.reachable() ?? null,
  });
  // New message's own start commands (issue #4209, inbox-own-start.ts): config.json's `inboxStarts`, read live. A bad
  // entry is logged once per wording; a run line that moves tells the windows as a launch's does.
  const ownStartsLogged = new Set<string>();
  const ownStartsChanged = () => {
    tellDeliveries(false, false, true);
  };
  const ownStarts = createInboxOwnStarts({
    dataDir,
    store,
    cloudAgents,
    entries: () =>
      readInboxStarts(loadConfig({ quiet: true }).inboxStarts, (line) => {
        if (ownStartsLogged.has(line)) return;
        ownStartsLogged.add(line);
        process.stderr.write(`${line}\n`);
      }),
    onChange: ownStartsChanged,
  });
  // Archived: its start ends as on Stop (the pairing goes, the stop command runs).
  const unsubscribeOwnStarts = store.subscribe((line) => {
    if (line.kind !== "message" || !ownStarts.openFor(line.record.thread_id)) return;
    const row = store.listRow(line.record.thread_id);
    if (!row || inboxRowArchived(row)) ownStarts.threadEnded(line.record.thread_id);
  });
  const cloudPollsItself = (session: string): boolean => {
    const agent = cloudAgents.agent(session);
    return agent !== null && !hasCloudWake(agent);
  };
  store.setCloudPolling(cloudPollsItself);
  const cloudGate = createInboxCloudGate({ dataDir, relayUrl: () => readRelayFile(dataDir)?.url ?? defaultRelayUrl() });
  const agentSignalsFor = (line: InboxLine): string[] => {
    // Words in a ghost thread (Swarm, an agent's or the person's): only the members they wait for, never their author.
    if (line.kind === "message" && store.ghostParentOf(line.record.thread_id)) {
      const waits = line.at === line.record.created_at ? store.ghostWaitsFor(line.record) : [];
      return cloudAgents.list().flatMap((agent) => (agent.device_id && waits.includes(agent.session) ? [agent.device_id] : []));
    }
    if (line.kind !== "message" || !isPersonAuthor(line.record.author) || line.at !== line.record.created_at) return [];
    const threadId = line.record.thread_id;
    return cloudAgents
      .list()
      .flatMap((agent) => (agent.device_id && agentDoor.inScopeOf(threadId, agent.device_id) ? [agent.device_id] : []));
  };
  // `route`: the window routes a paired agent's `inbox rows`, `projects`, `icon` and `export-decisions` use, answered by
  // this listener's own handler as the same commands on this computer are (inbox-agent-routes.ts).
  const agentDoor = createInboxAgentDoor({ store, agents: cloudAgents, devices: () => phones?.agentDevices ?? null, mcp: mcpContext, route: (req) => handle(req, "local") });
  const cloudWake = createInboxCloudWake({
    store: farHosts.store,
    agents: cloudAgents,
    pin: (session, root, name, host, unlisted) => live.pinCloud(session, root, name, host, unlisted),
    threadUrl: (threadId) => threadPageUrl(threadId),
    rules: (session) => rulesTold.wake(session),
    ...options.cloudWake,
  });
  // A start the last run left open ends its pairing now (its line says the Inbox restarted), as does one never begun.
  ownStarts.sweep();

  // A reply that waited 5 minutes on a busy session goes into its running turn by itself, as if the person
  // pressed Send now (owner approval "inbox-busy-agent-reply", 2026-10-21). Only where that session's
  // connection can take it mid-turn (`send_now`). The wait is the live sessions' clock, started the first
  // time that session was seen busy and able to take it while the item waited (never the item's
  // `created_at`); a restart or the session going away starts it again. The store marks it once
  // (`deliver_now_by: "auto"`); the mark is a store line, which answers the session's held poll with `now: true`.
  const autoSendFor = (session: string, tags: boolean) => {
    try {
      // Its own items, and those of the sessions its conversation continues: their clocks run under this session.
      for (const owed of [session, ...live.inheritedBy(session)]) {
        store.autoSendDue(owed, { afterMs: live.autoSendAfterMs, tags, clockOf: (id) => live.waitClockOf(session, id) });
      }
    } catch (error) {
      process.stderr.write(`Inbox: a reply did not go in by itself: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  const autoSendSweep = () =>
    syncSection("timer:auto-send", () => {
      live.trackWaits();
      for (const { session, tags } of live.steerableSessions()) if (live.hasAutoWait(session)) autoSendFor(session, tags);
      for (const session of antigravityStartedWake.tick()) if (live.hasAutoWait(session)) autoSendFor(session, true);
    });
  // A person's item written while its session is already busy starts its clock at once, not at the next sweep.
  let waitsQueued = false;
  const unsubscribeWaits = store.subscribe((line) => {
    if (line.kind !== "message" || (!isPersonAuthor(line.record.author) && !store.isGhostSay(line.record)) || waitsQueued) return;
    waitsQueued = true;
    queueMicrotask(() => {
      waitsQueued = false;
      live.trackWaits();
    });
  });
  const autoSendWatch = setInterval(autoSendSweep, options.autoSendSweepMs ?? INBOX_AUTO_SEND_SWEEP_MS);
  (autoSendWatch as { unref?: () => void }).unref?.();
  // The sidebar's "Reload Claude Code N" is pushed as it changes (a session restarts, goes away, or an update lands).
  // Each tick also asks for the stale Claude Code verdicts, so a served one is never much older than this interval.
  const restartWatch = setInterval(() => syncSection("timer:restart", pushRestartCount), INBOX_RESTART_WATCH_MS);
  // Read Claude Code's plugin registry now, before the first session polls: its first verdict then needs only its own folders.
  claudeVerdicts.warm();
  (restartWatch as { unref?: () => void }).unref?.();

  // The list rows' delivery (approval "inbox-row-delivery"): the store reads the live sessions for it.
  store.setDeliveryPresence({
    connection: live.deliveryConnectionOf,
    askerLive: live.askerLive,
    launchResumes: (threadId, session) => launch.resumes(threadId, session),
    launchGone: (threadId, session) => launch.gone(threadId, session),
    onePass: (read) => launch.onePass(read),
    hostOf: live.hostOf,
    farHostOf: (session) => farTags.hostOf(session),
    rootOf: (session) => live.allLive().find((entry) => entry.session === session)?.root ?? null,
    // A Codex reply whose `codex queue` ran out of time may not have gone: its row says it is saved, not queued.
    uncertain: (session, itemId) => maybeThere(itemId, session) || codexWake.uncertain(session, itemId) || qwenWake.uncertain(session, itemId) || t3Wake.uncertain(session, itemId) || antigravityWake.uncertain(session, itemId) || vibeWake.uncertain(session, itemId) || antigravityStartedWake.uncertain(session, itemId) || museStartedWake.uncertain(session, itemId) || grokStartedWake.uncertain(session, itemId) || acpTableStartedWake.uncertain(session, itemId) || claudeBoatWake.uncertain(session, itemId),
    notWoken: (session, itemId) => wakesThere(itemId, session) === false,
    // Claimed by its session's connection and never to be delivered there (a wake killed mid-delivery).
    stuck: live.stuck,
    // Taken by Claude Code with no turn started: not delivered, with Try again.
    noTurn: live.noTurn,
    autoSendAfterMs: live.autoSendAfterMs,
    waitOf: live.waitOf,
    // A reply to a T3 thread or a cloud agent waits for it, against other agents' reads, until that wake knows it gone.
    wakeGone: (session) => t3Wake.gone(session) || cloudWake.status(session) === "dead",
    standsInFor: live.inheritedBy,
  });
  // A session's turn starting or ending, its connection going away, or an asker grace running out moves a row's delivery without writing a store line. The
  // sessions' delivery signature is compared on a short timer, only while a window listens, and `event: deliveries` tells the windows to read the list again. A
  // poll that changed a session's label (issue #2450) says `labels` on the same frame: the rows' agents and the open thread's authors read the list again.
  // `moved`: a row's delivery moved (every window hears it); `labels`: a label changed (the owner's windows only); `sessions`: a session ended or came back,
  // which moves a row's "Session ended" whatever else it says; or a reply was found lost, or no longer is (`listDeliveryAlerts`), which moves a row that showed
  // no delivery. `agents`: the sidebar's Agents moved (inbox-agents-list.ts): a session started or ended, a turn started or ended, a session's folder changed,
  // an ended one passed midnight, or a launch's line moved. A label says `labels`; a thread waiting on the person moves it through a store line, which the
  // windows read the list for anyway. `carried`: what a window that holds a list by frames applies in place (`list=`): each thread whose run line moved, and
  // the presence of the steps it reads. `own`: this Inbox's alone, which is all a linked computer hears from here. `far`: the linked computers' (`moved` null:
  // one did not say). `all`: both, null when neither moved. `lines`: store lines were written, which the windows read their list for.
  interface Deliveries { labels: boolean; sessions: boolean; agents: boolean; moved: InboxMoved | null }
  const deliveryListeners = new Set<(change: { all: Deliveries | null; own: Deliveries | null; far: Deliveries | null; lines: boolean }, watched: string | null) => void>();
  let lastLaunchLines = new Set<string>();
  const swarmMoves = createSwarmMoves({ live: swarmCtx.live, has: (threadId) => swarmOn() && store.swarmOf(threadId) !== null });
  /** Threads read with a run line no frame has told: the next frame names them, even if the line is back to the told one by then. */
  const readAhead = new Set<string>();
  let deliveriesOwed: { own: Deliveries | null; far: Deliveries | null; lines: boolean; watched: string | null } | null = null;
  let deliveriesTimer: (() => void) | null = null;
  let deliveriesSentAt = -Infinity;
  /**
   * One frame for what moved together: the first at once, the next `INBOX_DELIVERIES_GATHER_MS` after it. Never inside
   * the caller, whose change may be half made: the frame builds the list. `watched`: only `liveState` moved, to this,
   * so a list already given out with it needs no other.
   */
  const bothDeliveries = (a: Deliveries | null, b: Deliveries): Deliveries =>
    a ? { labels: a.labels || b.labels, sessions: a.sessions || b.sessions, agents: a.agents || b.agents, moved: a.moved && b.moved && inboxMovedBoth(a.moved, b.moved) } : b;
  /** `far`: a linked computer's, once its list is read here; it says what moved there. */
  const tellDeliveries = (labels: boolean, sessions: boolean, agents: boolean, watched: string | null = null, far: { moved: InboxMoved | null } | null = null) => {
    if (deliveryListeners.size === 0) return;
    const now: Deliveries = { labels, sessions, agents, moved: far ? far.moved : { runs: [], steps: {} } };
    oweDeliveries({
      lines: deliveriesOwed?.lines === true,
      own: far ? (deliveriesOwed?.own ?? null) : bothDeliveries(deliveriesOwed?.own ?? null, now),
      far: far ? bothDeliveries(deliveriesOwed?.far ?? null, now) : (deliveriesOwed?.far ?? null),
      watched: deliveriesOwed && deliveriesOwed.watched === null ? null : watched,
    });
  };
  /** Every record goes out on its own at once; the list it changed follows, once for the lines written together. */
  const unsubscribeListLines = store.subscribe((line) => {
    if (!listFrames.asked() || LINES_NO_LIST.has(line.kind)) return;
    oweDeliveries({ own: deliveriesOwed?.own ?? null, far: deliveriesOwed?.far ?? null, lines: true, watched: null }, INBOX_RECORD_LIST_MS);
  });
  const oweDeliveries = (owed: NonNullable<typeof deliveriesOwed>, after = 0) => {
    deliveriesOwed = owed;
    deliveriesTimer ??= passTimeout(() => syncSection("timer:delivery:listeners", () => {
      const moved = deliveriesOwed!;
      deliveriesTimer = null;
      deliveriesOwed = null;
      deliveriesSentAt = performance.now();
      askRecheck();
      const lines = launch.lines();
      const runs = [...new Set([...lines.flatMap(({ thread_id, line }) => (lastLaunchLines.has(line) && !readAhead.has(thread_id) ? [] : [thread_id])), ...swarmMoves.moved()])];
      readAhead.clear();
      lastLaunchLines = new Set(lines.map(({ line }) => line));
      const here: Deliveries = { labels: false, sessions: false, agents: false, ...moved.own, moved: { runs, steps: stepsRoute.presenceMoved() } };
      // A linked computer's move can change this Inbox's own threads (an agent there works in one): then it is told of that.
      const own = moved.own || here.moved!.runs.length > 0 || Object.keys(here.moved!.steps).length > 0 ? here : null;
      const all = moved.far ? bothDeliveries(here, moved.far) : own;
      for (const listener of deliveryListeners) listener({ all, own, far: moved.far, lines: moved.lines }, moved.watched);
    }), Math.max(after, deliveriesSentAt + INBOX_DELIVERIES_GATHER_MS - performance.now()));
  };
  let lastDeliverySignature = "";
  let lastDeliveryAlerts = "[]";
  let lastCardsGiven = "";
  let lastPresenceSignature = live.presenceSignature();
  let lastLabelVersion = `${live.labelVersion()}#${cardReposVersion}`;
  /** A started Antigravity session's title changed (launch's `sessionTitle`, below): the Agents list names it. */
  let launchTitleVersion = 0;
  // From the start, as the presence: a session's first poll moves the Agents however soon a window opened. The launches'
  // part is learned at the first look (they are made below), so an Inbox with launches says `agents` once then.
  let lastAgentsSignature = `${live.agentsSignature(inboxAgentsEndedSince(live.clock()))}#`;
  // What the list shows from Rex (inbox-rex.ts, made below): a place line or the app moving says `agents` too.
  let rexVersion: () => number = () => 0;
  let rexWatch: () => void = () => {};
  // Ask AI's (made below): a linked computer's window hears when one of the far chats it reads can be asked or not.
  let askRecheck: () => void = () => {};
  // Moves to boat and back (inbox-cloud-move.ts): each change of one is news to the Agents list.
  let cloudMovesVersion = 0;
  let lastT3Launched = "";
  let lastT3Stamp: string | null | undefined;
  let lastT3RetryAt = 0;
  let lastT3Settled = "";
  /** The launches whose T3 thread is settled there, read again only when T3 wrote or a launch moved. */
  const t3SettledOf = (launched: string) => syncSection("timer:delivery:t3-settled", () => {
    const stamp = t3ThreadStates.stamp();
    const nowMs = live.clock();
    if (stamp !== null && nowMs < lastT3RetryAt) return lastT3Settled;
    if (launched === lastT3Launched && stamp === lastT3Stamp) return lastT3Settled;
    if (stamp === null) {
      lastT3Launched = launched;
      lastT3Stamp = null;
      lastT3RetryAt = 0;
      return (lastT3Settled = "");
    }
    const agents = launch.agents();
    const threads = [...new Set(agents.flatMap((a) => (a.t3_thread ? [a.t3_thread] : [])))];
    if (threads.length === 0) {
      lastT3Launched = launched;
      lastT3Stamp = stamp;
      lastT3RetryAt = 0;
      lastT3Settled = "";
      return lastT3Settled;
    }
    if (!t3ThreadStates.prime(threads)) {
      lastT3RetryAt = nowMs + T3_TURNS_READ_MS;
      return lastT3Settled;
    }
    lastT3Launched = launched;
    lastT3Stamp = t3ThreadStates.cachedStamp();
    lastT3RetryAt = nowMs + T3_TURNS_READ_MS;
    lastT3Settled = agents.flatMap((a) => (a.t3_thread && t3ThreadStates.stateOf(a.t3_thread) === "settled" ? [a.launch_id] : [])).join();
    return lastT3Settled;
  });
  /** What the windows are told of that no store line says: the watch below tells them when a part of it moves, and a list made with the same has it (`listFrames`). */
  const liveState = () => {
    const launched = syncSection("timer:delivery:launch-signature", () => launch.signature());
    // Swarm: a linked computer's agents as last read here are its members' states there (inbox-swarm-context.ts).
    const signature = syncSection("timer:delivery:signature", () => live.deliverySignature()) + launched + (swarmOn() ? `#${syncSection("timer:delivery:far-tags", () => farTags.liveSignature())}` : "");
    const agents = `${syncSection("timer:delivery:agents-signature", () => live.agentsSignature(inboxAgentsEndedSince(live.clock())))}#${launched}#${rexVersion()}#${agentStatus.on() ? 1 : 0}#${launchTitleVersion}#${cloudMovesVersion}#${syncSection("timer:delivery:cards-ended", () => cardSessions().flatMap((card) => (card.ended ? [card.session] : [])).join())}#${t3SettledOf(launched)}#${t3ThreadStates.factsSignature()}#${hostFacts.version()}`;
    return { signature, agents, presence: live.presenceSignature(), alerts: syncSection("timer:delivery:alerts", () => store.listDeliveryAlerts()), labels: `${live.labelVersion()}#${cardReposVersion}` };
  };
  const liveStateText = (state: ReturnType<typeof liveState>) => Object.values(state).join("\n");
  let cloudWasOn = cloudAgentsOn();
  /**
   * Linked computers' replies a session here claimed and will never deliver: that computer is told, once. The session is
   * there again: that computer is asked whether the reply is still for it (the person may have moved it while this one
   * was away), and only then it goes in. Asked again when the answer was lost; an unlinked one is not asked.
   */
  const farSaid = new Map<string, { stuck: boolean; key: string }>();
  const tellFarAbandoned = () => {
    if (!machines) return;
    for (const far of farWakes.waiting()) {
      const stuck = live.stuck(far.session, far.command.id);
      if (far.read && (stuck || far.stuck)) {
        const taken = farWakes.delivered(far.session, far.command.id);
        if (taken) tellFarDelivered(taken, far.session);
        continue;
      }
      if (!far.stuck) {
        if (!stuck || !machines.takes(far.machine, INBOX_INTO_TURN_MARK)) continue;
        farWakes.holds.giveBack(far.command.id, far.session);
        farWakes.recordStuck(far);
      }
      // Right after a start every session counts as there: one that did not ask yet is not back.
      else if (!stuck && live.lastPollOf(far.session) === null) continue;
      const session = far.asked_as?.[0] ?? far.session;
      const one = `${far.machine} ${far.reply_id} ${session}`;
      const said = farSaid.get(one);
      if (said?.stuck !== stuck) {
        const key = `far-stuck:${far.reply_id}:${session}:${Date.now()}`;
        if (machines.holdWrite(far.machine, FAR_DELIVERED_ROUTE, { idempotency_key: key, message_id: far.reply_id, session, stuck }, far.thread_id, 0)) farSaid.set(one, { stuck, key });
        else if (!stuck && !machines.linkedIds().includes(far.machine)) farWakes.goesOn(far, !far.stuck_told);
        continue;
      }
      const entry = machines.heldWrite(said.key);
      if (stuck) {
        if (!far.stuck_told && entry?.state === "delivered" && (entry.answer as { stuck?: unknown } | null)?.stuck === true) farWakes.recordStuck(far, true);
        continue;
      }
      if (entry?.state === "queued" || entry?.state === "sending") continue;
      farSaid.delete(one);
      const answer = entry?.answer as { stuck?: unknown; theirs?: unknown; code?: unknown } | null | undefined;
      // Refused for another reason: an older Inbox there now, which cannot say. It goes in, as it always did with one.
      if (entry?.state === "refused") farWakes.goesOn(far, answer?.code !== "not_your_session" && answer?.code !== "message_not_found");
      else if (entry?.state === "delivered" && answer?.stuck !== true) farWakes.goesOn(far, answer?.theirs !== false);
    }
  };
  const stopDeliveryWatch = passInterval(() => syncSection("timer:delivery", () => {
    // Launched threads: respawn a stopped session someone wrote to; read the CLI only while a window watches.
    syncSection("timer:delivery:launch-sweep", () => {
      // The switch has no event of its own (config.json, or an env): what waited for boat goes on as after linking it.
      const on = cloudAgentsOn();
      if (on && !cloudWasOn && cloudAccounts.isLinked("boat")) boatBack();
      cloudWasOn = on;
      launch.sweep(deliveryListeners.size > 0);
    });
    syncSection("timer:delivery:sessions-off", () => sessionsOff.check());
    syncSection("timer:delivery:far-abandoned", tellFarAbandoned);
    syncSection("timer:delivery:cards", () => store.returnUnsentCards((root) => launch.notStarted(root), (session) => launch.stoppedAt(session)));
    syncSection("timer:delivery:cards-given", () => {
      const given = store.cardsGiven().join();
      if (given === lastCardsGiven) return;
      lastCardsGiven = given;
      for (const listener of boardColumnListeners) listener();
    });
    if (deliveryListeners.size === 0) return;
    syncSection("timer:delivery:outside-steps", () => {
      wantAntigravitySteps();
      outsideSteps.sync();
      codexRollouts.sync();
    });
    // While a window watches: Rex's read of the panes agents live in stays fresh (what each says it is doing), at most
    // every few seconds; its news moves `rexVersion` below.
    syncSection("timer:delivery:rex", () => rexWatch());
    const now = liveState();
    const sessions = now.presence !== lastPresenceSignature || now.alerts !== lastDeliveryAlerts;
    const moved = sessions || now.signature !== lastDeliverySignature;
    const labels = now.labels !== lastLabelVersion;
    const agents = now.agents !== lastAgentsSignature;
    lastAgentsSignature = now.agents;
    if (!moved && !labels && !agents) return;
    lastDeliverySignature = now.signature;
    lastPresenceSignature = now.presence;
    lastDeliveryAlerts = now.alerts;
    lastLabelVersion = now.labels;
    tellDeliveries(labels, sessions, agents, liveStateText(now));
  }), INBOX_DELIVERY_WATCH_MS);

  /** One look per agent, and one limit from its start: the wakes and take backs behind a slow one never wait for it again. */
  const wakesLooks = new Map<string, { answer: Promise<boolean | null>; until: number }>();
  const wakesNowSoon = (session: string): Promise<boolean | null> => {
    let look = wakesLooks.get(session);
    if (!look) {
      look = { answer: codexWake.wakesNow(session).catch(() => null).finally(() => wakesLooks.delete(session)), until: performance.now() + FAR_WAKES_WAIT_MS };
      wakesLooks.set(session, look);
    }
    return within(look.answer, look.until - performance.now());
  };
  // Tag an agent on another computer, this Inbox as the thread's computer (inbox-far-tags.ts).
  const farTags = createInboxFarTags({
    store,
    selfId: () => machines?.selfId ?? null,
    selfName: () => phones?.machineDoor.computerName() ?? "This computer",
    peers: () => machines?.peerLinks() ?? [],
    nameOf: (machine) => machines?.nameOf(machine) ?? null,
    holdWrite: (machine, route, body, thread, waitMs) => machines?.holdWrite(machine, route, body, thread, waitMs) ?? null,
    heldWrite: (key) => machines?.heldWrite(key) ?? null, gone: { computer: computerGone, went: (reply, session) => wentThere(reply, session) !== null },
    commandFor: farCommandOf,
    sendAs: (input) => farSendMessage(mcpContext, input),
    arrived: (message) => coordinatorUnread.arrived(message),
    leaving: (reply) => farTakeBack.leaving(reply),
    waits: (machine, thread) => farTakeBack.waits(machine, thread),
    ownSession: (session) => live.allLive().some((entry) => entry.session === session),
    knownHere: (session) => live.allLive().some((entry) => entry.session === session) || (store.sessionMachine(session) === null && live.mcpAgents().some((agent) => agent.session === session)),
  });
  const unsubscribeFarTags = store.subscribe((line) => {
    if (line.kind !== "message" || (!isPersonAuthor(line.record.author) && !store.isGhostSay(line.record))) return;
    const record = line.record;
    queueMicrotask(() => farTags.onPersonMessage(record));
    // Swarm: a person's message naming `/swarm` starts its thread's swarm, once, when written (inbox-swarm-on-write.ts).
    swarmOnWrite(store, swarmOn, { at: line.at, record });
  });
  const tagsRoute = createInboxTagsRoute({
    store,
    serverSession,
    live,
    json,
    far: farTags,
    // A cloud agent is tagged from a linked computer while it has a wake here (its webhook, inbox-far-host-wakes.ts).
    wokenHere: (session, host) => {
      const cloud = isInboxCloudSession(session) ? cloudAgents.agent(session) : null;
      return FAR_WOKEN_HOSTS.has(host) || wokenAsStarted(session) || (cloud !== null && hasCloudWake(cloud));
    },
    started: wokenAsStarted,
    startedAgents: () => (launchReady ? startedAgents() : []),
  });
  /** The launches as the Agents list reads them (inbox-agents-list.ts): one at rest or stopped is idle, a failed start ended. */
  const startedAgents = (): InboxStartedAgent[] => {
    const since = inboxAgentsEndedSince(live.clock());
    const [last, labels, titles] = [store.lastThreadsBySession(), sessionLabelStore.labels(), sessionLabelStore.titles()];
    return launch.agents().map((agent) => {
      const { session, thread_id, run } = agent;
      const heard = Math.max(Date.parse(agent.started_at), Date.parse(last.get(session)?.at ?? agent.started_at));
      return {
        session,
        host: agent.host,
        project_id: agent.project_id,
        started_at: agent.started_at,
        name: live.labelOf(session) ?? live.titleOf(session) ?? labels[session] ?? titles[session] ?? inboxCardStartTitle(store.message(thread_id)?.body ?? "") ?? store.threadShortName(thread_id) ?? store.threadSubject(thread_id),
        busy: run === "working" || run === "starting",
        ended: (run === "failed" && !agent.turn_error) || run === "missing" || run === "clone_failed" || run === "clone_cancelled",
        // What T3 Code or Orca runs is reached through them, and listed while it is.
        resting: agent.connected && agent.started && !agent.t3 && !agent.orca && !agent.scheduled && agent.host !== INBOX_CONDUCTOR_HOST && heard >= since && !store.message(thread_id)?.resolved_at && live.continuedBy(session) === null,
      };
    });
  };
  /** The agents the person puts in a swarm (New message, Add an agent, Make this a swarm): one this Inbox started is woken as To's first is, but never one in Conductor's cloud, which can't join. */
  const swarmTargets = async (value: unknown) => {
    // To read a linked computer's agents its own way: they may not have been read here yet.
    await farTags.prepare(value);
    return farTags.targets(value, (near) => {
      if (!Array.isArray(near)) return live.tagTargets(near);
      const started = new Map(tagsRoute.offered().flatMap((one) => (one.started ? [[one.session, one] as const] : [])));
      const of = (item: { host?: unknown; session?: unknown } | null) => {
        const one = started.get(String(item?.session));
        return one && (item?.host === undefined || item.host === one.host) ? one : null;
      };
      const rest = live.tagTargets(near.filter((item) => !of(item))).map((tag) => (tag.host === INBOX_CONDUCTOR_HOST ? { ...tag, wakes: false } : tag));
      return near.map((item) => {
        const one = of(item);
        return one ? { host: one.host, session: one.session, ...(typeof item.label === "string" ? { label: item.label } : {}), wakes: true } : rest.shift()!;
      });
    }, false, true);
  };
  const stepsRoute = createInboxStepsRoute({ store, serverSession, live, stepsOn, json });
  const subagents = createInboxSubagents({
    fileEdits,
    on: subagentsOn,
    threadOf: (session) => store.lastThreadOf(session),
    // Which thread each is on, by evidence (inbox-subagent-place.ts): the session's turn and the message that began it, its open threads.
    turn: (session) => {
      const state = live.runStateOf(session);
      if (!state || state.busy === null) return undefined;
      if (!state.busy || state.busySince === null) return null;
      return { since: state.busySince, thread: state.turnItem ? (store.message(state.turnItem)?.thread_id ?? null) : null };
    },
    open: (session) => sharedSessions.open([session, ...live.continuesOf(session)]),
    threadOfId: (id) => store.message(id)?.thread_id ?? null,
    isLive: (session) => live.isSessionLive(session),
    work: (threadId) => readSubagentWork(store, threadId),
    file: join(dataDir, "inbox", "subagents.json"),
  });
  // The ones that ended, for the coordinators (the switch), here and on linked computers (inbox-subagent-ends.ts).
  const subagentEnds = createSubagentEnds();
  subagents.onEnd((end) => {
    if (!subagentsOn()) return;
    subagentEnds.put(end);
    if (coordinatorHolding(coordinators.list(), end.thread) || coordinators.list().some((c) => !c.ended_at && coordinatorItems.prefs(c.id).followed.some((f) => f.thread === end.thread))) coordinatorWatch?.changed();
  });
  const unsubscribeSubagents = store.subscribe((line) => {
    const threadId = line.kind === "message" || line.kind === "steps" ? line.record.thread_id : line.kind === "question" ? store.message(line.record.message_id)?.thread_id : null;
    if (threadId) subagents.moved(threadId);
    // An agent's own message or checklist: evidence of where its session's subagents are.
    const by = line.kind === "message" ? line.record.author : line.kind === "steps" ? line.record.agent : null;
    if (threadId && by?.kind === "agent" && by.session) {
      // A subagent's own checklist is signed with its address, `<session>.<id>`.
      const address = by.subagent ? `.${by.subagent.id}` : "";
      subagents.wrote(address && by.session.endsWith(address) ? by.session.slice(0, -address.length) : by.session, threadId, by.subagent?.id ?? null);
    }
  });

  // Launch: compose starts Claude Code, Pi or Codex in a project, behind `inboxLaunch.enabled`, on unless false (packages/server/inbox-launch.ts).
  // A start gets the person's login-shell env (read for that start only); a sandboxed test Inbox reads no shell and finds no CLI.
  // The plain env launch finds agents on: this Inbox's own, or a sandboxed test's fakes.
  const launchOwnEnv = (): Readonly<Record<string, string | undefined>> =>
    process.env.PLANNOTATOR_TEST_SANDBOX ? { HOME: join(dataDir, "agents-home"), PATH: process.env.PLANNOTATOR_TEST_LAUNCH_PATH ?? "" } : process.env;
  // The person's login-shell env: a launch's, and a `:::run` command's (inbox-run-routes.ts).
  const loginEnv = process.env.PLANNOTATOR_TEST_SANDBOX
    ? async () => ({ HOME: join(dataDir, "agents-home"), PATH: process.env.PLANNOTATOR_TEST_LAUNCH_PATH ?? "" })
    : createLoginEnv({
        run: (argv, o) => createAgentEnvironmentFor({ platform: process.platform, homeDir: homedir(), env: o.env }).run(argv, { timeoutMs: o.timeoutMs }),
        env: async () => ({ ...process.env, ...(await desktopEnv()) }),
        log: (line) => process.stderr.write(`${line}\n`),
      });
  // Rex (superlogical.com/rex): where agents live and what their panes say, starting agents in Rex, Show in Rex. Only an existing server is ever reached.
  // Under test (bun test, or a sandboxed binary) no Rex is reached but one a test names: `options.rex`, or a sandbox's
  // PLANNOTATOR_TEST_REX_SOCKET (its fake). The person's own Rex never is. Any system Rex runs on (inbox-rex-where.ts):
  // on a Mac the app's server; elsewhere a server with no app beside it (`headless`; a sandbox says so itself with
  // PLANNOTATOR_TEST_REX_HEADLESS, whatever system the test runs on).
  const rexSocket = process.env.NODE_ENV === "test" ? null : process.env.PLANNOTATOR_TEST_SANDBOX ? (process.env.PLANNOTATOR_TEST_REX_SOCKET || null) : inboxRexSockets(process.platform, homedir(), process.env, process.getuid?.() ?? null);
  const rexHeadless = process.env.PLANNOTATOR_TEST_SANDBOX ? process.env.PLANNOTATOR_TEST_REX_HEADLESS === "1" : inboxRexHeadless(process.platform);
  const rex = options.rex ?? createInboxRex({ socketPath: rexSocket, headless: rexHeadless, version, sessionsFile: join(store.dir, "rex-sessions.json"), ...(process.platform === "win32" && process.env.NODE_ENV !== "test" && (!process.env.PLANNOTATOR_TEST_SANDBOX || process.env.PLANNOTATOR_TEST_REX_PROGRAM === "1") ? { program: () => inboxRexProgram((name) => Bun.which(name, { PATH: childPath() })) } : {}) });
  rexVersion = rex.version;
  rexWatch = () => rex.watch(rexHints([...live.placedSessions(), ...(launch.rexPanes()?.keys() ?? [])]));
  /**
   * Where the given live sessions say they live (their polls' place hints). While "Start new agents in" is Rex: every
   * one in a Rex pane, one the person started there by hand included. Otherwise only the sessions the Inbox started in
   * Rex (`launch.rexSessions()`) and the conversations that go on from them, until they end. None (the default
   * setting and no such agent, or no agent in a Rex pane): no hints, so no Rex read at all. An agent the Inbox
   * started in the background is in no Rex pane, whatever its connection says (it may have inherited one).
   */
  const rexHints = (sessions: Iterable<string>): Map<string, InboxPlace> => {
    const hints = new Map<string, InboxPlace>();
    const every = launch.startsInRex();
    const inRex = launch.rexPanes();
    if (!every && (!inRex || inRex.size === 0)) return hints;
    const background = launch.backgroundSessions();
    const unconnected = rexUnconnectedNow();
    for (const session of sessions) {
      if (background.has(session)) continue;
      if (!every && !inRex!.has(session) && !live.continuesOf(session).some((old) => inRex!.has(old))) continue;
      const place = rexPlaceOf(session, inRex, unconnected);
      if (place) hints.set(session, place);
    }
    return hints;
  };
  /** The engine's not-yet-connected Rex sessions (`rexUnconnected`), less any whose connection was heard since its start. */
  const rexUnconnectedNow = (): Set<string> => {
    const out = new Set<string>();
    for (const [session, startedAt] of launch.rexUnconnected()) {
      const heard = live.lastHeardOf(session);
      if (heard === null || heard < startedAt) out.add(session);
    }
    return out;
  };
  /**
   * Where a session runs in Rex: the place its connection reports (Claude Code's), else, for one the Inbox started in
   * Rex, the pane Rex made for it (Pi and OpenCode report none): while it is live, or before it connected (a prompt
   * in its tab, such as the agent's own trust question, shows then too; Rex confirms the pane is still there).
   */
  const rexPlaceOf = (session: string, inRex: ReadonlyMap<string, InboxPlace | null> | null, unconnected: Pick<ReadonlySet<string>, "has">): InboxPlace | null =>
    live.placeOf(session) ?? (live.isSessionLive(session) || unconnected.has(session) ? (inRex?.get(session) ?? null) : null);
  /**
   * This Inbox's agents with where they live (inbox-rex.ts), for every window (a phone, the tailnet and a linked
   * machine too): each place Rex last confirmed, as one line, and what that pane says the agent is doing
   * (`withRexStatus`, the marks). `show` (Show in Rex) by where the window is (`reach`; null: a phone, which has no
   * such item): this computer's own while Rex's app is attached here; another computer's (the tailnet, a linked
   * machine) while a Rex app is attached to this Rex from elsewhere, never through a Mac's own app, which would move
   * a screen no one there looks at. Answered at once from the last read; a stale one starts the next in the
   * background (never waited on).
   */
  const withRexPlaces = (groups: InboxAgentsGroup[], reach: InboxRexReach | null): InboxAgentsGroup[] => {
    const at = groups.findIndex((group) => !group.machine || group.machine === machines.selfId);
    const own = at >= 0 ? groups[at]! : null;
    if (!own) return groups;
    const hints = rexHints([...own.agents, ...(own.past_cap ?? [])].filter((agent) => agent.live).map((agent) => agent.session));
    if (hints.size === 0) return groups;
    const shown = rex.places(hints);
    if (shown.size === 0) return groups;
    const statuses = rex.statuses(hints);
    const show = reach !== null && rex.offersShow(reach);
    // The icons' status marks, from a fresh read.
    const fresh = rex.freshStatuses(hints);
    const placedIn = (agent: InboxAgent): InboxAgent => {
      const line = shown.get(agent.session);
      if (!line) return agent;
      const placed = withRexStatus({ ...agent, place: { kind: "rex" as const, line, ...(show ? { show: true as const } : {}) } }, statuses.get(agent.session));
      return withRexMark(placed, fresh.get(agent.session));
    };
    const out = [...groups];
    out[at] = { ...own, agents: own.agents.map(placedIn), ...(own.past_cap ? { past_cap: own.past_cap.map(placedIn) } : {}) };
    return out;
  };
  /**
   * Rex's word on a launched session that runs in Rex (its run line's `waiting_terminal`). The engine asks only for
   * sessions it started in Rex, so its own pane hint is used as is: going through `rexHints` would ask the engine's
   * agent list, whose runs ask this again.
   */
  const rexStatusOf = (session: string): InboxRexStatus | null => {
    // Asked for every launch in Rex each second: most ended long ago, and Rex says nothing of them.
    if (!rex.hasStatus(session)) return null;
    // Only a session the Inbox started in Rex (`rexPanes` reads no runs: no loop).
    const inRex = launch.rexPanes();
    if (!inRex?.has(session)) return null;
    const place = rexPlaceOf(session, inRex, { has: (one) => rexUnconnectedNow().has(one) });
    return place ? (rex.statuses(new Map([[session, place]])).get(session) ?? null) : null;
  };
  // Ship's watch, made below: a launch that moved binds a new session's ship, or says Stuck when it failed.
  let shipLaunchMoved: (() => void) | null = null;
  // Agents on boat (inbox-launch-boat-linked.ts): made when a launch first needs it, again when the linked key changes.
  const cloudReady = Promise.withResolvers<void>();
  const sayOnBoat = boatSay(store, (line) => process.stderr.write(`${line}\n`));
  // Puts what came from a machine into the person's folder: one for all, with nothing of boat.
  // What passes by of an agent in the cloud, kept for who looks it up (inbox-cloud-facts.ts).
  const cloudFacts = createCloudFacts({ launchDir: (id) => join(store.dir, "launch", id) });
  const boatLanding = createBoatLanding({ folders: join(store.dir, "boat-folders"), came: cloudFacts.came, say: sayOnBoat, log: (line) => process.stderr.write(`${line}\n`) });
  let cloudBoat: LaunchBoat | null = null;
  const linkedFiles: LinkedFiles = {
    fetch: (file) => machines.fetchFile(file),
    isLinked: (computer) => computer !== machines.selfId && machines.nameOf(computer) !== null,
    handedBy: (id) => farWakes.find(id).map((wake) => wake.machine),
  };
  const launchBoat = linkedLaunchBoat({
    dataDir,
    // A turn an earlier Inbox left running is taken up as the launches are made, before the accounts are.
    keyOf: async () => {
      await cloudReady.promise;
      const key = await cloudAccounts.keyOf("boat");
      if (key === null && cloudAccounts.isLinked("boat")) throw new Error("boat: your key could not be read on this computer.");
      return key;
    },
    fetch: (url, init) => cloudAccounts.fetch(url, init),
    ...(options.boatOrigin ? { origin: options.boatOrigin } : {}),
    ...(options.boatHome ? { home: options.boatHome } : {}),
    work: (calls) => launchBoatWork(calls, { folders: join(store.dir, "boat-folders"), log: (line) => process.stderr.write(`${line}\n`), say: sayOnBoat, landing: boatLanding }),
    landing: boatLanding,
    facts: cloudFacts,
    say: sayOnBoat,
    on: cloudAgentsOn,
    files: (calls, home) => boatFiles({ key: calls.key, fetch: calls.fetch, dir: store.dir, home, far: (file) => machines.fetchFile(file) }),
    tools: (calls, home, files) => createLaunchBoatTools({ calls, mcp: mcpContext, home, files, admit: admitMcpCall, log: (line) => process.stderr.write(`${line}\n`) }),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  // Agents in Conductor's cloud (inbox-launch-conductor.ts), with the key Settings → Cloud agents links (made below).
  let conductorAccount: { key: () => Promise<string | null>; linked: () => boolean; fetch: (url: string, init: RequestInit) => Promise<Response> } | null = null;
  const conductorApi = createConductorApi({
    key: async () => (conductorAccount ? await conductorAccount.key() : null),
    fetch: (url, init) => (conductorAccount ? conductorAccount.fetch(url, init) : Promise.reject(new Error("not ready"))),
    ...(options.conductorOrigin ? { origin: options.conductorOrigin } : {}),
  });
  /** `InboxAgent.cloud`, for a read of one thread or agent. */
  const withCloud = (session: string) => {
    const cloud = launch.cloudOf(session);
    return cloud ? { cloud } : {};
  };
  // How full the person's plans are, from what their agents say anyway (inbox-plan-limits.ts).
  const planLimits = createPlanLimits();
  const unsubscribePlanLimits = planLimits.subscribe(({ crossed }) => {
    // A mark passed: the rows say it, in every window, on every linked computer and to the coordinator's watch.
    if (!crossed) return;
    tellDeliveries(false, false, true);
    coordinatorWatch?.changed();
  });
  const shareReading = (plan: "codex" | "claude", read: LimitReading | null) => {
    if (read) planLimits.put(plan, read.login ?? null, read.windows.map(w => ({ window: w.window ?? "other", model: w.model, resets_at: w.end, used_percent: w.used })), read.at);
    return read;
  };
  // The person's Always allow lines (inbox-permission-scope.ts), read where they live: their shared rules.
  const rememberedLines = () => (inboxRulesModel(loadConfig(), promptWakes()).shared ?? "").split("\n");
  const launch = createInboxLaunch({
    quiet: quietNow,
    limitLatest: (host, login) => reportedRoom(planLimits.last(host === "codex" ? "codex" : "claude", login ?? null), login),
    limitRead: async host => {
      if (host === "codex") return shareReading("codex", codexRoom(await codexAccount.read(), codexAccount.readAt() ?? Date.now()));
      const read = await claudeUsage.read();
      return read.state === "accounts" ? shareReading("claude", claudeRoom(read.accounts.find(a => a.active), Date.now())) : null;
    },

    codexLimits: (params) => planLimits.put("codex", null, codexPlanWindows(params)),
    hostFacts: noteCodexFacts,
    fileEdits,
    far: { waiting: farHosts.waiting, item: (id) => farHosts.store.message(id) },
    conductor: { api: conductorApi, linked: () => conductorAccount?.linked() === true, changes: (folder) => changesNotOnOrigin(folder, join(store.dir, "boat-folders")), linkedFiles, ...(options.conductorCheckMs ? { quickMs: options.conductorCheckMs, slowMs: options.conductorCheckMs * 5, aloneMs: options.conductorCheckMs * 3 } : {}) },
    runSteps,
    rex,
    rexStatus: (session) => rexStatusOf(session),
    placeOf: (session) => live.placeOf(session),
    store,
    live,
    t3BusyOf: (thread) => t3Turns.busyOf(thread),
    // A started Antigravity session's own title names it, as an agentapi conversation's does (inbox-antigravity-title.ts).
    // Kept in the session labels file, which the Agents list reads for it (`launchTitleOf`): it is in no live session.
    sessionTitle: (session, title) => {
      if (sessionLabelStore.titles()[session] === title) return;
      sessionLabelStore.note(session, null, title);
      launchTitleVersion += 1;
    },
    dataDir,
    serverSession,
    folderGate,
    // The sandbox's own home: Trust folder writes to `<home>/.claude.json`, so a test never reaches the real one.
    homeDir: process.env.PLANNOTATOR_TEST_SANDBOX ? join(dataDir, "agents-home") : homedir(),
    platform: process.platform,
    // A sandboxed test Inbox finds agents only on the PATH its test names (PLANNOTATOR_TEST_LAUNCH_PATH: the fakes), never the person's.
    loginEnv,
    ownEnv: launchOwnEnv,
    installDirs: process.env.PLANNOTATOR_TEST_SANDBOX ? [] : agentInstallFolders(homedir(), process.env),
    // Read once: the env this Inbox started with. Over SSH, macOS keeps Claude Code's login locked (remote launch);
    // that is the Keychain's rule, so only on a Mac.
    startedOverSsh: process.platform === "darwin" && !!process.env.SSH_CONNECTION,
    machineName: () => phones?.machineDoor.computerName() ?? null,
    version,
    displayFolder: (path) => displayPath(path, agentEnvironment) ?? path,
    // Commands the person allowed, kept as lines of their own rules (inbox-permission-scope.ts).
    subagentEndedAt: (session, subagent) => subagents.endedAt(session, subagent),
    rememberedPermissions: { lines: rememberedLines, remember: (line) => void dontAsk.addRule(line) },
    readBody: (req) => readBody(req),
    json,
    lookAgain: (started) => {
      if (started) for (const wake of [codexWake, vibeWake, antigravityStartedWake, museStartedWake, grokStartedWake, acpTableStartedWake, claudeBoatWake]) wake.startedAgain(started);
      for (const wake of [codexWake, vibeWake, qwenWake, antigravityWake, antigravityStartedWake, museStartedWake, grokStartedWake, acpTableStartedWake, claudeBoatWake, t3Wake]) void wake.sweep();
      sweepConductor();
    },
    onChange: () => {
      // A run line moved: a delivery move to every window, no label change; the Agents section shows the launch's state.
      tellDeliveries(false, false, true);
      shipLaunchMoved?.();
      heldStoppedSoon();
      coordinatorWatch?.changed();
      coordinatorMadeNotes?.changed();
    },
    // Any start of a thread's agent (the run line's Try again, a reply's respawn): a coordinator's "not running" goes at once, and a worker's next crash is news again.
    // What waits for an ACP agent goes in with the start, once the engine has begun it.
    onStart: (threadId) => {
      coordinatorWatch?.agentStarted(threadId);
      setTimeout(() => {
        for (const wake of [vibeWake, antigravityStartedWake, museStartedWake, grokStartedWake, acpTableStartedWake, claudeBoatWake]) void wake.sweep();
        sweepConductor();
      }, 0);
    },
    log: (line) => process.stderr.write(`${line}\n`),
    // The permission hook runs this Plannotator.
    selfCommand,
    // Agents on boat: the one LaunchBoat, on the account Settings → Cloud agents links (made when first needed).
    boat: (dir) => (cloudBoat = launchBoat.boat(dir)),
    facts: cloudFacts,
    boatLinked: () => cloudAccounts.isLinked("boat"),
    boatOn: cloudAgentsOn,
    boatSeating: launchBoat.seating,
    hosts: options.launchHosts,
    processListing: options.processListing,
    // An Orca start that settles on a chat whose Claude Code session already polled (and may sleep now) links it at once.
    orcaSessionsOf: (chat) => orcaWake.sessionsOf(chat),
    // T3 Code's `t3 thread start` takes the first message: the same words the T3 wake sends a T3 thread
    // (`codexQueueMessage` of the bridge command), launched lines and all.
    firstTurn: (root) => codexQueueMessage(replyCommand(root, false, root.to?.session ?? null)),
  });
  orcaCallOfLaunch = () => launch.orcaCall();
  launchReady = true;
  // A launched Vibe session's items held while the engine did not exist yet (left from before a restart) go now.
  void vibeWake.sweep();
  void antigravityStartedWake.sweep();
  void museStartedWake.sweep();
  void grokStartedWake.sweep();
  void acpTableStartedWake.sweep();
  void claudeBoatWake.sweep();
  // gh and glab are also looked up in the login shell's PATH folders, once launch has read them (never a new read).
  setLoginPathFolders(() => launch.loginPath());
  // Claude Code's floor: a Claude Code session that polled since the start counts it new enough, and the `claude` asked
  // is the one New message would start (launch's env). A test's or sandbox's own agent environment is asked as it is,
  // so no test reaches a real `claude` in the install folders.
  const ownAgentEnvironment = !options.agentEnvironment && !process.env.PLANNOTATOR_TEST_SANDBOX && process.env.NODE_ENV !== "test";
  claudeCodeFloorSources = {
    polled: (host) => live.hostPolled(host),
    versionEnvironment: ownAgentEnvironment ? () => launch.environment() : () => agentEnvironment,
  };
  // Routines (inbox-scheduled.ts): a run is a launch. The clock follows the switch; nothing is added at login.
  const underTest = !!process.env.PLANNOTATOR_TEST_SANDBOX || process.env.NODE_ENV === "test";
  const scheduledCap = scheduledSwitch({
    saved: () => options.scheduled ?? loadConfig().inboxScheduledThreads,
    save: (on) => saveConfig({ inboxScheduledThreads: on }),
    changed: (on) => {
      if (on) scheduled.switchedOn();
      scheduled.sync();
      for (const listener of capabilityListeners) listener("scheduled_threads");
    },
  });
  // The start-at-login item an older version added with Routines goes, quietly (inbox-scheduled-login.ts). An Inbox
  // under a test (the sandbox, or bun test's NODE_ENV) looks under its own home and runs nothing.
  void removeInboxLoginItem({
    platform: process.platform,
    home: underTest ? join(dataDir, "agents-home") : homedir(),
    dataDir,
    run: underTest ? async () => ({ code: 1 }) : execLoginCommand,
  })
    .then((done) => done === "removed" && process.stderr.write("Inbox: removed the start-at-login item an older version added for Routines.\n"))
    .catch((error) => process.stderr.write(`Inbox: the old start-at-login item was not removed (${(error as { code?: unknown })?.code ?? "error"}).\n`));
  const scheduled: InboxScheduled = createInboxScheduled({
    store,
    launch,
    on: scheduledCap.on,
    launchOn: () => launch.enabled(),
    superOn: superThreadsOn,
    onSuperTick: () => superThreads?.tick(),
    resolveProject,
    recordAttachments: (paths, project, base) => recordInboxAttachments(store.dir, paths, { base, at: new Date().toISOString() }),
    displayFolder: (path) => displayPath(path, agentEnvironment) ?? path,
    log: (line) => process.stderr.write(`${line}\n`),
  });
  const composioSandbox = !!process.env.PLANNOTATOR_TEST_SANDBOX;
  const composioVault =
    options.superComposioVault ??
    (composioSandbox
      ? fileVault(join(dataDir, "inbox", "secrets"))
      : systemSecretVault({
          platform: process.platform,
          dir: join(dataDir, "inbox", "secrets"),
          run: spawnVaultRun,
          env: process.env,
          which: (cmd) => Bun.which(cmd, { PATH: childPath() }) ?? null,
        }));
  // Settings → Cloud agents: the person's boat and Conductor keys, in the same vault (inbox-cloud-accounts.ts).
  // A machine an earlier run of this Inbox still owed boat (a create with no answer, a delete not taken), and one whose
  // thread went while no account was linked: deleted now.
  const settleBoat = () => void launchBoat.settleLeft().then(() => launch.boatIsLinked());
  const boatBack = () => (launch.boatLinkedNow(), settleBoat());
  const cloudAccounts = createCloudAccounts({
    onLinked: (provider) => (provider === "boat" ? boatBack() : void launch.threadsGone()),
    onUnlinked: (provider) => {
      if (provider === "boat") launchBoat.unlinked();
    },
    on: cloudAgentsOn,
    dataDir,
    vault: composioVault,
    serverSession,
    json,
    readBody: (req) => readBody(req),
    fetch:
      options.cloudAccountsFetch ??
      (composioSandbox
        ? async () => {
            throw new Error("boat and Conductor are not reached from the test sandbox without cloudAccountsFetch.");
          }
        : undefined),
  });
  settleBoat();
  cloudReady.resolve();
  conductorAccount = { key: () => cloudAccounts.keyOf("conductor"), linked: () => cloudAccounts.isLinked("conductor"), fetch: cloudAccounts.fetch };
  // The person's items for a Conductor agent this Inbox started go into its Conductor session (inbox-conductor-wake.ts).
  const conductorWake = createInboxConductorWake({
    store: farHosts.store,
    deliver: (session, text, item) => (launchReady ? launch.deliver(INBOX_CONDUCTOR_HOST, session, text, item) : Promise.resolve("hold" as const)),
    launched: () => launchedTo(INBOX_CONDUCTOR_HOST),
  });
  sweepConductor = () => void conductorWake.sweep();
  // Move an agent to the person's boat account and back (inbox-cloud-move.ts), with the key Settings → Cloud agents keeps.
  const cloudMoves = createCloudMoves({
    dataDir,
    computer: () => phones?.machineDoor.computerName() ?? "this computer",
    session: (session) => {
      const host = live.hostOf(session);
      return host ? { host, name: null, folder: live.workFolderOf(session), busy: live.runStateOf(session)?.busy === true } : null;
    },
    sessionFile: async (host, session, folder) => (host === "codex" ? codexRolloutFile(codexHome(agentEnvironment), session) : claudeTranscriptFile(claudeConfigDir(agentEnvironment), session, folder)),
    boat: async () => {
      const key = await cloudAccounts.keyOf("boat");
      return key ? { account: boatAccount(key, cloudAccounts.fetch), machine: (id) => boatMachine(id, key, cloudAccounts.fetch) } : null;
    },
    recordMove: (threadId, move) => {
      store.recordMove(threadId, move);
    },
    changed: () => {
      cloudMovesVersion += 1;
    },
  });
  const composioFetch: ComposioFetch | undefined =
    options.superComposioFetch ??
    (composioSandbox
      ? async () => {
          throw new Error("Composio network fetch is disabled in test sandbox without superComposioFetch.");
        }
      : undefined);
  superThreads = createInboxSuperThreads({
    dataDir,
    store,
    on: superThreadsOn,
    resolveProject,
    curateSessionDeliver:
      options.superCurateSessionDeliver ??
      (async ({ superThreadId, host, session, promptText, command }) => {
        const conn = live.deliveryConnectionOf(session);
        if (conn && !conn.inbox_off) {
          superThreads!.curateWakes.enqueue(superThreadId, session, command);
          return { ok: true };
        }
        if (launchReady && launch.launched(host, session)) {
          const delivered = await launch.deliver(host, session, promptText, command.id);
          if (delivered === "delivered") return { ok: true };
          if (typeof delivered === "object" && "failed" in delivered) {
            return { ok: false, code: "deliver_failed", error: delivered.failed };
          }
        }
        return { ok: false, code: "session_not_live", error: `Session ${session} is not connected.` };
      }),
    curateLauncher:
      options.superCurateLauncher ??
      {
        startEphemeral: async ({ superThreadId, name, curator, promptText, watch }) => {
          const where = curator.folder;
          const target = (
            "project_id" in where
              ? { agent: curator.agent, project_id: where.project_id }
              : "path" in where
                ? { agent: curator.agent, folder: where.path }
                : { agent: curator.agent, scratch: true }
          ) as InboxLaunchTarget;
          if (curator.model || curator.effort) {
            target.choice = { ...(curator.model ? { model: curator.model } : {}), ...(curator.effort ? { effort: curator.effort } : {}) };
          }
          // `own:<name>` never reaches the launch engine (inbox-launch-start-in.ts); the reader starts in the background.
          if (curator.start_in && !isInboxStartInOwn(curator.start_in)) target.start_in = curator.start_in;
          return launch.startEphemeral({ superThreadId, target, name, promptText, resolveProject, ...(watch ? { watch } : {}) });
        },
        stopEphemeral: (launchId) => launch.stopEphemeral(launchId),
      },
    isCurateSessionLive: (session, host) => {
      const conn = live.deliveryConnectionOf(session);
      if (conn && !conn.inbox_off) return true;
      return launchReady && launch.launched(host, session);
    },
    checkCurateLaunchReady: async (agent) => {
      if (!launch.enabled()) return { ok: false, code: "unknown" };
      const avail = launch.availableFor(agent);
      if (!avail) return { ok: false, code: "missing" };
      const res = await avail;
      if (res.ok) return { ok: true };
      const code =
        res.code === "missing" ||
        res.code === "too_old" ||
        res.code === "plugin_off" ||
        res.code === "tool_off" ||
        res.code === "signed_out"
          ? res.code
          : "unknown";
      return { ok: false, code };
    },
    curateMaxPerHour: options.superCurateMaxPerHour,
    curateSessionBatchMs: options.superCurateSessionBatchMs,
    curateTimeoutMs: options.superCurateTimeoutMs,
    githubToken: options.superGithubToken,
    githubFetch: options.superGithubFetch,
    githubApiBase: options.superGithubApiBase,
    composioVault,
    composioFetch,
    composioApiBase: options.superComposioApiBase,
    paceMs: options.superPaceMs,
    perThreadGapMs: options.superPerThreadGapMs,
    burstDigestThreshold: options.superBurstThreshold,
    now: options.superNow,
    log: (line) => process.stderr.write(`${line}\n`),
  });
  superThreads.changed();
  const superSignInTerminal = oncePerSignIn(options.superSignInTerminal ?? (underTest ? noSignInTerminal : systemSignInTerminal()));
  scheduled.sync();
  // One set of Capabilities switches across linked computers (inbox-capability-set.ts): a switch an env var, the build
  // or a test decides here is not shared. Taking a flip turns it as its Settings row does. `chosen`: its own key is
  // set (a choice from before flips were kept counts as a flip at time 0; an untouched default as none). Decision mode:
  // its own key or its old place under `experimental`; shared unless PLANNOTATOR_EXPERIMENTAL turns it off here.
  const experimentalFree = (feature: "grid" | "swarm" | "thread-pane") => parseExperimentalEnv(feature) === undefined;
  const chosen = (read: (config: PlannotatorConfig) => unknown) => () => typeof read(loadConfig()) === "boolean";
  const capabilitySet = createCapabilitySet({
    switches: {
      board: { on: boardOn, chosen: chosen((c) => c.inboxBoard), shared: () => INBOX_CARD_ACTION_ON && options.board === undefined, apply: (on) => saveBoard({ on }) },
      steps: { on: stepsOn, chosen: chosen((c) => c.inboxSteps), shared: () => options.steps === undefined, apply: (on) => saveSteps({ on }) },
      scheduled_threads: { on: scheduledCap.on, chosen: chosen((c) => c.inboxScheduledThreads), shared: () => options.scheduled === undefined && scheduledCap.wire().scheduled_threads !== undefined, apply: (on) => scheduledCap.answer({ scheduled_threads: { on } }) },
      // Code review only holds Code review on here: neither given nor taken then (inbox-review-only.ts), so a linked computer is never changed by it, nor ends it.
      code_review: { on: codeReviewOn, chosen: chosen((c) => c.inboxCodeReview), shared: () => options.codeReview === undefined && reviewOnlyShares("code_review", reviewOnly.on()), apply: (on) => saveCodeReview({ on }) },
      chapter_diagrams: { on: chapterDiagramsOn, chosen: chosen((c) => c.inboxChapterDiagrams), shared: () => options.chapterDiagrams === undefined, apply: (on) => saveChapterDiagrams({ on }) },
      float_drafts: { on: floatDraftsOn, chosen: chosen((c) => c.inboxFloatDrafts), shared: () => true, apply: (on) => saveFloatDrafts({ on }) },
      decision_mode: { on: decisionModeOn, chosen: chosen((c) => (typeof c.inboxDecisionMode === "boolean" ? c.inboxDecisionMode : (c.experimental as Record<string, unknown> | undefined)?.decisionMode)), shared: () => !inboxDecisionModeEnvOff(), apply: (on) => saveDecisionMode({ on }) },
      grid: { on: gridOn, chosen: chosen((c) => savedExperimental(c, "grid")), shared: () => experimentalFree("grid"), apply: (on) => saveExperimental({ grid: on }) },
      canvas: { on: canvasCap.on, chosen: chosen((c) => c.inboxCanvas), shared: () => options.canvas === undefined, apply: (on) => canvasCap.answer({ canvas: { on } }) },
      swarm: { on: swarmOn, chosen: chosen((c) => savedExperimental(c, "swarm")), shared: () => experimentalFree("swarm"), apply: (on) => saveExperimental({ swarm: on }) },
      thread_pane: { on: threadPaneOn, chosen: chosen((c) => savedExperimental(c, "thread-pane")), shared: () => experimentalFree("thread-pane"), apply: (on) => saveExperimental({ thread_pane: on }) },
    },
    times: () => loadConfig().inboxCapabilityFlips,
    // Key by key under the config lock (saveConfig merges it), so a stamp saved meanwhile is never lost.
    saveTimes: (times) => void saveConfig({ inboxCapabilityFlips: times }),
    self: () => machines?.selfId ?? null,
  });
  routinesIntroUndecided = (waits) =>
    snoozeIntroRelease &&
    routinesIntroOpen({
      saved: () => options.scheduled ?? loadConfig().inboxScheduledThreads,
      routineMade: () => store.scheduledEverMade(),
      launchOn: () => launch.enabled(),
      waits,
      goodDays: routinesGoodDays,
    });
  // No login-shell read at start: the launch module reads it the first time New message asks (`warmLogin`).

  // Compose: a new thread the person starts with a live agent, drafts and uploads (packages/server/inbox-compose.ts).
  /**
   * A hand-off from the PR page (Hand to an agent, Launch an agent, a review started for a PR) also couples its PRs to
   * the thread it starts, added by the person (approval "inbox-pr-binding"), so that thread shows them. Never refuses
   * the hand-off: a PR past the thread's 20 is left out.
   */
  const couplePulls = (keys: readonly string[], threadId: string) => {
    try {
      const refs = keys.flatMap((key) => {
        const url = inboxPullUrlOfKey(key);
        const ref = url ? parseInboxThreadPullRef(url) : null;
        return ref && !("error" in ref) ? [ref] : [];
      });
      if (refs.length > 0) store.changeThreadPulls({ thread_id: threadId, add: refs, by: { kind: "person" } });
    } catch {
      // The hand-off stands without the coupling.
    }
  };
  const pullRepoProjects = async (pull: Pick<InboxPull, "host" | "repo">) => (await pullProjects()).projectsByRepo.get(`${pull.host}/${pull.repo}`.toLowerCase()) ?? [];
  // Ship (inbox-ship-*.ts): the records, the watch that wakes the shipping agent, and the routes.
  const ships = createInboxShipStore(dataDir);
  // Who ships it: the session Ship was given (a new session: the one its launch started), never the thread's latest agent.
  const shipAgentDeps: InboxShipAgentDeps = {
    message: (id) => store.message(id),
    threadMessageIds: (threadId) => store.threadMessageIds(threadId),
    sessionLive: (session) => live.isSessionLive(session),
    launchDead: (threadId) => launch.didNotStart(threadId),
  };
  // A GitLab merge request is read as the Reviews list reads it (its own read, its cache); off the list, its state alone.
  const shipListedPull = async (ship: InboxShip): Promise<InboxPull | { failed: string }> => {
    const listed = await pulls.list((await pullProjects()).wanted, { refresh: false }).catch(() => null);
    const found = pulls.find(ship.key);
    if (found) return found;
    // Off the list: its state and head only. Its pipeline is not known, never read as passing (no "merge it now").
    const pull = await readUnlistedPull({ key: ship.key, platform: "gitlab", host: ship.host, repo: ship.repo, number: ship.number }).catch(() => null);
    if (pull) return pull.state === "open" || pull.state === "draft" ? { ...pull, checks: "pending" } : pull;
    const host = listed?.hosts.find((h) => h.host === ship.host);
    return { failed: !host ? `glab isn't signed in to ${ship.host}` : host.error === "rate_limited" ? `${ship.host} is rate limiting glab` : `glab couldn't read ${ship.host}` };
  };
  const shipWatch = createInboxShipWatch({
    ships,
    read: createShipReader({ run: options.refRunner ?? refCliRunner, listed: shipListedPull }),
    shipper: (ship) => shipShipper(shipAgentDeps, ship),
    // A new session's ship binds only to its own launch's session or its instruction's delivery's, never a first caller.
    mayBind: (ship, session) => shipBinds(shipAgentDeps, ship).includes(session),
    launchOf: (messageId) => store.message(messageId)?.launch?.id ?? null,
    launchFailed: (ship) => shipLaunchFailed(shipAgentDeps, ship),
    note: (ship, body, kind) => {
      // Only ever to the shipping session: with none known, nobody is told (never the thread's latest agent).
      const to = shipShipper(shipAgentDeps, ship);
      if (!to) return void process.stderr.write(`Inbox: Ship's note for ${ship.url} has nobody to go to.\n`);
      store.tellShip(ship.thread_id, { body, to, ship_note: { ship: ship.id, kind } });
    },
    endedWaiting: (ship) => shipEndedWaiting(store, ship, (one) => shipSessionEnded(shipAgentDeps, one)),
    // One ship per PR across computers: each linked computer hears of this one, now or when it is back (the outbox),
    // and stops an older ship of it there; `to`: the one computer whose older ship's word this one answers.
    onStart: (ship, to) => {
      for (const machine of to ? [to] : (machines?.linkedIds() ?? [])) {
        const body = { key: ship.key, id: ship.id, started_at: ship.started_at, generation: ship.generation ?? 1, idempotency_key: `ship-newer-${ship.id}-${machine}${to ? `-${Date.now()}` : ""}` };
        void machines.holdWrite(machine, "ships/newer", body, null, 0)?.catch(() => {});
      }
    },
    onChange: () => {
      for (const listener of shipListeners) listener();
    },
  });
  shipWatch.resume();
  shipLaunchMoved = () => shipWatch.starting();
  // Ship it on a thread (inbox-ship-it.ts): who ships it as Ship's rules read it; the clock picks up after a restart.
  shipIt = createInboxShipIt({ store, agents: shipAgentDeps, live: (session) => agentLive(session) });
  shipIt.resume();
  const agentLive = (session: string) => live.isSessionLive(session) || farTags.lists(session);
  const doneRemind = createInboxDoneRemind({ store, file: join(inboxDir(dataDir), "done-reminder.json"), reachable: agentLive, stepsOn: agentStepsOn });
  doneRemind.start();
  const pullEnds = createInboxPullEnds({ store, states: threadPullStates });
  /** A coordinator's held threads that are stuck now, each with why (set below, once its threads can be read). `list`: one read to share. */
  let stuckThreads: (c: InboxCoordinator, list?: { rows: InboxListRow[]; agents: InboxAgent[] }) => Record<string, string | null> = () => ({});
  // The coordinator list's stopped and failed agents (`stopped_threads`, `failed_threads` on the record's
  // answer): when which held threads are stopped or failed moves, a window reads the record again. Looked at once a run line moved, after it settled.
  let heldStoppedKey = "";
  // What each coordinator's last look found stuck (`looked` below): a clock or a message can change it with no run line moving.
  const heldStuckKeys = new Map<string, string>();
  // What windows were given since that look: one that read a moment that has passed is told to read again.
  const servedStuckKeys = new Map<string, Set<string>>();
  let heldStoppedTimer: ReturnType<typeof setTimeout> | null = null;
  heldStoppedSoon = () => {
    if (heldStoppedTimer || heldStoppedListeners.size === 0 || !coordinatorOn()) return;
    heldStoppedTimer = setTimeout(() => {
      heldStoppedTimer = null;
      const snapshot = coordinators.list();
      const held = snapshot.flatMap((c) => (c.ended_at ? [] : c.managed.filter(isLiveEntry).map((m) => m.thread_id)));
      // And which coordinators say they are not running (the watch's `notRunning`, coordinator-wake.ts).
      const notRunning = snapshot.flatMap((c) => (c.ended_at ? [] : [`${c.id}=${JSON.stringify(coordinatorWatch?.notRunning(c.id) ?? null)}`]));
      // And the agent a coordinator is being given to, while it starts (inbox-coordinator-switch.ts `switching`).
      const switching = snapshot.flatMap((c) => (c.ended_at ? [] : [JSON.stringify(coordinatorSwitch?.switching(c) ?? null)]));
      const key = `${held.filter((id) => agentStopped(launch.threadRun(id))).sort().join(",")}|${held.filter((id) => agentFailed(launch.threadRun(id))).sort().join(",")}|${notRunning.join(",")}|${switching.join(",")}`;
      if (key === heldStoppedKey) return;
      heldStoppedKey = key;
      for (const listener of heldStoppedListeners) listener();
    }, 50);
  };
  // Folders a coordinator's agent has open, each with its projects. Looked up, never made: a project the person deleted
  // stays deleted while its folder is still open here.
  const coordinatorPicked = (folders: readonly string[]) =>
    Promise.all(folders.map(async (one) => {
      // Exactly a project's own folder: that project's alone (an older worktree may be one beside its repository's).
      const own = store.projectByRoot(one);
      const found = own ? null : await findProjects(one).catch(() => null);
      return { folder: one, projects: own ? [own.id] : (found?.projects.map((p) => p.id) ?? []), unknown: found?.unresolved === true };
    }));
  /**
   * The folders a coordinator's ticked projects open by, kept on its record, so they hold whoever is its agent. `before`:
   * the projects ticked until this Save; `added`: the folder just picked. Null once it ended. Its record is read again
   * after each wait on git, until nothing changed meanwhile.
   */
  const settleCoordinatorFolders = async (id: string, before: readonly string[] | null = null, added: string | null = null): Promise<string[] | null> => {
    for (let tries = 0; ; tries++) {
      const c = coordinators.get(id);
      if (!c || c.ended_at) return null;
      const open = launch.openFolders(c.thread_id);
      const last = launch.lastFolders(c.thread_id);
      const base = c.folders ?? [...(open?.folders ?? []), ...last];
      const root = store.message(c.thread_id);
      const [picked, [started]] = await Promise.all([coordinatorPicked([...new Set([...base, ...(added ? [added] : [])])]), coordinatorPicked(root?.launch?.folder ? [root.launch.folder] : [])]);
      const home = started && root?.project_id && (started.unknown || started.projects.includes(root.project_id)) ? { folder: started.folder, project: root.project_id } : null;
      const now = coordinators.get(id);
      if (!now || now.ended_at) return null;
      const ids = coordinatorOpens(coordinatorSettings(now));
      if (tries < 5 && JSON.stringify([c.folders, coordinatorOpens(coordinatorSettings(c))]) !== JSON.stringify([now.folders, ids])) continue;
      const settled = !!c.folders || !!open?.also || last.length > 0;
      const folders = coordinatorFolders({ ids, before: settled ? (before ?? ids) : [], picked, home, rootOf: (one) => store.project(one)?.root ?? null });
      coordinators.setFolders(id, folders);
      return folders;
    }
  };
  const coordinatorBrought = createCoordinatorBrought({ on: coordinatorOn, store, linked: (threadId) => linkedThreads.get(threadId)?.thread ?? null });
  // An item came or was answered, wherever it was answered: every window, and each linked computer that asks, reads again.
  const unsubscribeBrought = coordinatorBrought.subscribe(() => {
    for (const listener of heldStoppedListeners) listener();
  });
  /** Its finished threads archived as it ends; made below, with its commands' reads. */
  let settleCoordinator: ReturnType<typeof createCoordinatorSettle> | null = null;
  const coordinatorRoutes = createInboxCoordinatorRoutes({
    on: coordinatorOn,
    settle: async (c) => settleCoordinator?.(c),
    coordinators,
    brought: (c) => coordinatorBrought.withNow(c),
    root: (threadId) => store.message(threadId),
    owner: (threadId) => store.threadOwner(threadId),
    // Its agent's session, the agents a switch took the chat from, and the ids each one's conversation had before or has now.
    sessions: (threadId) => {
      const owner = store.threadOwner(threadId);
      const held = [...(owner ? [owner.session] : []), ...store.coordinatorFormerAgents(threadId).map((former) => former.session)];
      return [...new Set(held.flatMap((session) => [session, ...(live.continuedBy(session) ? [live.continuedBy(session)!] : []), ...live.continuesOf(session)]))];
    },
    // Every agent its page offers ("Starts new threads with"), and any the Inbox can wake.
    knownAgent: (host) => coordinatorStartAgents(() => true).includes(host) || (INBOX_WAKING_HOSTS as readonly string[]).includes(host),
    projectExists: (id) => store.project(id) !== null,
    isLinked: (machine) => machine !== machines.selfId && machines.nameOf(machine) !== null,
    computers: async (machine) => {
      const said = machine && machine !== machines.selfId ? ((await machines.askCoordinatorLinked(machine, { op: "computers" })).computers as CoordinatorComputersWire["computers"]) : await linkedComputers();
      return (Array.isArray(said) ? said : []).map((one) => (one.machine === machines.selfId ? { ...one, self: true } : one));
    },
    // The thread's newest launch is stopped, a session the person started there too: a stopped agent never reads working.
    stopped: (threadId) => linkedThreads.get(threadId)?.stopped ?? agentStopped(launch.threadRun(threadId)),
    failed: (threadId) => linkedThreads.get(threadId)?.failed ?? agentFailed(launch.threadRun(threadId)),
    stuck: (c) => {
      const stuck = stuckThreads(c);
      const key = JSON.stringify(stuck);
      servedStuckKeys.set(c.id, (servedStuckKeys.get(c.id) ?? new Set()).add(key));
      return stuck;
    },
    notRunning: (id) => coordinatorWatch?.notRunning(id) ?? null,
    // The person's Restart: a start that never ran is Try again (the run line's own); else the watch's note starts it again.
    restart: async (c) => {
      const run = launch.threadRun(c.thread_id)?.run ?? null;
      if (run?.state === "failed" && !run.again && !run.turn_error) {
        await launch.retryLatest(c.thread_id);
        // Started: the warning goes at once (the route's answer reads it), not at the watch's next look.
        return void coordinatorWatch?.started(c.id);
      }
      if (!coordinatorWatch?.restart(c.id)) throw new InboxError("not_restarted", "It could not be started again; try again in a moment.");
    },
    fromDeviceDoor: (req) => fromDeviceDoor.has(req),
    machineDoor: (req) => ((door) => (door?.platform === MACHINE_PLATFORM ? { window: door.window } : null))(fromDeviceDoor.get(req)),
    far: () => machines.farCoordinators.read(),
    farAskDetails: (id, keys) => machines.farCoordinators.askDetails(id, keys),
    holds: (threadId) => !!store.thread(threadId),
    startedHere: heldByLinked,
    readBody: (req) => readBody(req),
    json,
    serverSession,
    // The chat's agent is told at once that it is a coordinator now (inbox-coordinator-made.ts).
    // Its agent still starting (New coordinator's Send): the same note once it is live, unless the recap told it first.
    onMade: (c, by) => coordinatorMadeNotes!.made(c, by),
    onInstructions: (c) => coordinatorMadeNotes!.instructionsChanged(c),
    onSetup: (c) => coordinatorMadeNotes!.setupChanged(c),
    onFiles: (c, change) => coordinatorMadeNotes!.filesChanged(c, change),
    files: { keep: (id, uploads) => keepCoordinatorFiles(store.dir, id, uploads), drop: (id, files) => dropCoordinatorFiles(store.dir, id, files) },
    // Its ticked projects' folders go on the chat's launch, which every start and restart reads; then it is told.
    onProjects: async (c, { before, folder, setup }) => {
      const folders = await settleCoordinatorFolders(c.id, before, folder);
      const now = coordinators.get(c.id);
      if (!folders || !now) return;
      if ((launch.setAlsoFolders(c.thread_id, folders) || before) && !setup) coordinatorMadeNotes!.projectsChanged(now);
    },
    projectOfFolder: async (folder, create) => {
      const real = await launch.folderToOpen(folder, create);
      return { id: (store.projectByRoot(real) ?? (await resolveProject(real))).id, folder: real };
    },
    ticked: async (threadId) => {
      const root = store.message(threadId);
      if (!root) return [];
      // A session already running: nothing was ticked beside its own project, and "All projects" off still means only that.
      if (!root.launch) return [root.project_id];
      const ids = [root.project_id];
      for (const folder of root.launch.also_folders ?? []) ids.push((store.listProjects().find((p) => p.root === folder) ?? (await resolveProject(folder))).id);
      return [...new Set(ids)];
    },
    // The other windows hear a press too (the start under way is no part of the record's own events).
    switching: { press: (id, body) => coordinatorSwitch!.switchAgent(id, body).finally(() => heldStoppedSoon()), of: (c) => coordinatorSwitch?.switching(c) ?? null },
  });
  // Whether its agent was handed the ticked projects' folders: not once the chat went to a session that launch did not start.
  const coordinatorGiven = (threadId: string): boolean => {
    const open = launch.openFolders(threadId);
    const owner = store.threadOwner(threadId)?.session;
    return !!open?.given && (!owner || open.sessions.length === 0 || open.sessions.includes(owner));
  };
  /** It has agents to hand work to: not once the person unticked every worker on its setup page. */
  const coordinatorManages = (c: InboxCoordinator): boolean => {
    const { workers, cloud } = coordinatorSettings(c);
    return !workers || workers.length > 0 || (cloudAgentsOn() && !!cloud?.providers.includes("conductor"));
  };
  /** A file of a project: under a folder the Inbox knows, or in a checkout (a worktree). Never a note's draft in a scratch folder. */
  const inProject = (file: string): boolean => {
    if (!isAbsolute(file)) return true;
    if (store.listProjects().some((p) => p.root && file.startsWith(p.root + sep))) return true;
    for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) if (existsSync(join(dir, ".git"))) return true;
    return false;
  };
  // What its setup page says, under the recap and the made note (coordinator-setup-words.ts).
  setupOfSession = (session) => {
    const chat = coordinators.switchChats().find((c) => !c.ended_at && agentOfChat(c.thread_id, session));
    const c = chat ? coordinators.get(chat.id) : null;
    return c ? coordinatorSetup(c) || null : null;
  };
  const coordinatorSetup = (c: InboxCoordinator): string => {
    const { looks_after: looks, opens, workers, cloud } = coordinatorSettings(c);
    const names = (ids: readonly string[]) => ids.flatMap((id) => store.project(id)?.name ?? []);
    const linked = coordinatorLinked(coordinatorSettings(c)).filter((one) => machines.nameOf(one.machine) !== null).map(linkedProjectName);
    const computers = workers ? machines.machinesView() : [];
    const selected = workers?.flatMap(({ machine, agent }) => {
      const computer = computers.find((m) => m.id === machine)?.name;
      return computer ? [{ agent: inboxHostName(agent), computer }] : [];
    });
    const providers = cloudAgentsOn() && (cloud || c.welcome) ? cloudAccounts.linked().linked.map((one) => one.provider) : [];
    return coordinatorSetupLines({
      linked, projects: looks === "all" ? null : names(looks), opens: names(opens), given: coordinatorGiven(c.thread_id),
      workers: selected ?? (c.welcome ? "all" : undefined),
      cloud: providers.length ? { providers: providers.filter((one) => !cloud || cloud.providers.includes(one)), rule: cloud?.rule ?? "" } : undefined,
      instructions: c.instructions?.text,
      files: c.files,
    });
  };
  // Whose agent a thread is, for its coordinator: never whoever wrote last there.
  const threadAgents = createInboxThreadAgents({
    store,
    appWriter: (messageId) => launch.appWriter(messageId),
    continues: (session) => live.continuesOf(session),
    there: (threadId, session) => thereInThread(live, launch, threadId).askerLive(session),
    selfId: () => machines.selfId,
  });
  // What a coordinator's commands and the Inbox's watch read of the threads it holds.
  const EMPTY_THREAD_IDS: ReadonlySet<string> = new Set();
  /**
   * The coordinator's view of the list (`rows` with Grid's fields and `agents` uncapped), without sorting sections,
   * counting project folders, or decorating unrelated threads. When `onlyIds` is provided, only those threads
   * (archived ones included, so goals still see archived threads) receive full row decoration; `agents` still sees
   * every archived thread and every open thread's wait state identically to `listModel(..., "every")`.
   */
  const coordinatorList = (onlyIds?: ReadonlySet<string>) => launch.oneRead(() => readCoordinatorList(onlyIds));
  /** A push's badge and `time_sensitive` (push version 2): the rows as the window places them, a session on a prompt in Stopped on you. */
  const pushFacts = {
    rows: () => store.listRows({ inbox: "all" }).map(launch.rowDecorator()),
    inDone: (threadId: string) => coordinatorList(new Set([threadId])).rows.some(inboxRowInDone),
  };
  const alertFeed = createInboxAlertFeed({ store, now: options.now ? () => options.now!().getTime() : Date.now, ...pushFacts });
  const readCoordinatorList = (onlyIds?: ReadonlySet<string>): { rows: InboxListRow[]; agents: InboxAgent[] } => {
    const now = new Date();
    const baseRows = store.listRows({ inbox: "all" });
    const wordsOf = launch.rowWords();
    const byThread = snoozesById();
    if (!onlyIds) {
      const { allOwn } = buildOwnRows({ hidePulls: false, grid: true, now, baseRows, scoped: false, wordsOf, byThread });
      const ownAgents = agentsOf(allOwn, now, undefined, "every", false);
      return { rows: allOwn, agents: ownAgents.agents };
    }
    const agentRows: InboxListRow[] = new Array(baseRows.length);
    const targetRows: InboxListRow[] = [];
    const wantRows = onlyIds.size > 0;
    for (let i = 0; i < baseRows.length; i++) {
      const row = baseRows[i]!;
      if (wantRows && onlyIds.has(row.thread_id)) targetRows.push(row);
      agentRows[i] = inboxRowArchived(row) ? row : withSnooze(shipIt.row(launchedRow(row, wordsOf(row.thread_id))), byThread, now);
    }
    const ownAgents = agentsOf(agentRows, now, undefined, "every", false);
    if (targetRows.length === 0) return { rows: [], agents: ownAgents.agents };
    const { allOwn } = buildOwnRows({ hidePulls: false, grid: true, now, baseRows: targetRows, scoped: true, wordsOf, byThread });
    return { rows: allOwn, agents: ownAgents.agents };
  };
  const coordinatorAgents = () => coordinatorList(EMPTY_THREAD_IDS).agents;
  const coordinatorWatchedThreadIds = (list: readonly InboxCoordinator[]): Set<string> => {
    const ids = new Set<string>();
    for (const c of list) {
      if (c.ended_at) continue;
      ids.add(c.thread_id);
      for (const m of c.managed) if (!m.released_at) ids.add(m.thread_id);
      for (const f of coordinatorItems.prefs(c.id).followed) ids.add(f.thread);
      for (const ask of c.asks ?? []) {
        if (ask.state === "complete") continue;
        for (const id of ask.threads ?? []) ids.add(id);
      }
      for (const r of c.reminders ?? []) {
        if (r.thread_id) ids.add(r.thread_id);
        for (const id of r.threads ?? []) ids.add(id);
      }
    }
    return ids;
  };
  const goalThreadIds = (c: InboxCoordinator): Set<string> => {
    const ids = new Set<string>();
    for (const ask of c.asks ?? []) for (const id of ask.threads ?? []) ids.add(id);
    for (const m of c.managed) if (!m.released_at) ids.add(m.thread_id);
    return ids;
  };
  const coordinatorReadsFrom = Date.now();
  const coordinatorReads = {
    threadOwner: (threadId: string) => store.threadOwner(threadId),
    thread: readCoordinatorThread,
    // Every agent: the window's list leaves out the oldest past its cap, often a coordinator, which would read as not running.
    list: (onlyIds?: ReadonlySet<string>) => coordinatorList(onlyIds),
    steps: readCoordinatorSteps,
    stopped: (threadId: string) => agentStopped(readCoordinatorRun(threadId)),
    failed: (threadId: string) => agentFailed(readCoordinatorRun(threadId)),
    runLine: (threadId: string) => readCoordinatorRun(threadId)?.run ?? null,
    reconnecting: () => Date.now() - coordinatorReadsFrom < COORDINATOR_RECONNECT_MS,
    oldPlugin: (_threadId: string, session: string) => live.reloadOfferFor(session) !== null,
  };
  // Count this computer's own connections too, including agents the Inbox can reach but cannot start.
  const coordinatorWorkers = () => {
    const records = readInboxAgents(dataDir).agents;
    const hosts = new Set<string>(live.allLive().filter((entry) => !entry.unlisted).map((entry) => entry.host));
    for (const agent of live.mcpAgents()) if (agent.host && store.sessionMachine(agent.session) === null) hosts.add(agent.host);
    const connected = new Map<string, string>();
    for (const id of INBOX_AGENT_IDS) {
      const record = records[id];
      if (hosts.has(id) || (record && (record.state === "added" || record.state === "found") && !record.removed_outside_at)) connected.set(id, INBOX_AGENT_LABELS[id]);
    }
    return launch.coordinatorWorkers(connected);
  };
  /** What "Looks after" lists on this Inbox's coordinators. */
  const linkedComputers = createLinkedComputers({
    self: () => ({ ...coordinatorWorkers(), machine: machines.selfId, name: machines.machinesView().find((m) => m.id === machines.selfId)?.name ?? "This computer", home: homedir(), projects: store.listProjects().map(({ id, name, root }) => ({ id, name, root })) }),
    machines: () => machines.machinesView().filter((m) => m.id !== machines.selfId).map((m) => ({ id: m.id, name: m.name })),
    ask: (machine, body) => machines.askCoordinatorLinked(machine, body),
  });
  // The threads its coordinators started on linked computers, as those last said them (inbox-coordinator-linked.ts).
  const linkedThreads = createLinkedReadings({
    coordinators,
    on: () => coordinatorOn(),
    followed: (c) => coordinatorItems.prefs(c.id).followed.flatMap((f) => (f.machine ? [{ thread: f.thread, machine: f.machine }] : [])),
    ask: (machine, body) => machines.askCoordinatorLinked(machine, body),
    rowsOf: (machine) => machines?.rowsOf(machine) ?? null,
    machines: () => machines?.machinesView().flatMap((m) => (m.id === machines.selfId ? [] : [m.id])) ?? [],
    takeOn: (c, machine, { thread, name, agent }) => {
      coordinators.add(c.id, { thread_id: thread, how: "started", from_message_id: null, machine });
      // Its own start, found now: never the agent's whose command had these read.
      coordinators.asItself(() => coordinators.log(c.id, { kind: "started", thread_id: thread, text: `${name} (${agent}, on ${machines.nameOf(machine) ?? "a linked computer"})` }));
    },
    changed: () => {
      coordinatorWatch?.changed();
      coordinatorStandIn?.changed();
      // What it said of their questions and runs moved: the windows read the record again.
      if (coordinatorOn()) for (const listener of heldStoppedListeners) listener();
    },
  });
  // A command still on its way when the person ends its coordinator is taken back.
  coordinators.subscribe(() => machines?.cancelCoordinatorLinked((id) => coordinators.readNow((all) => all.some((c) => c.id === id && !c.ended_at))));
  const linkedTimer = setInterval(() => syncSection("timer:linked-threads", () => void linkedThreads.tick()), 3_000);
  (linkedTimer as { unref?: () => void }).unref?.();
  /** This computer's reads, with those threads beside its own. */
  const withLinked = <R extends typeof coordinatorReads>(reads: R): R => ({
    ...reads,
    threadOwner: (id: string) => linkedThreads.get(id)?.owner ?? reads.threadOwner(id),
    ...("threadAgent" in reads ? { threadAgent: (id: string) => linkedThreads.get(id)?.owner ?? (reads as unknown as { threadAgent: typeof reads.threadOwner }).threadAgent(id) } : {}),
    thread: (id: string) => linkedThreads.get(id)?.thread ?? reads.thread(id),
    list: (onlyIds?: ReadonlySet<string>) => {
      const here = reads.list(onlyIds);
      const far = linkedThreads.readings();
      // Not read since this Inbox started (that computer is away): its row as its list last had it.
      const unread = [...coordinatorThreadsThere()].flatMap(([id, machine]) => (linkedThreads.get(id) ? [] : (machines.rowsOf(machine)?.find((row) => row.thread_id === id) ?? [])));
      return far.length + unread.length === 0 ? here : { rows: [...here.rows, ...far.flatMap((one) => (one.row ? [one.row] : [])), ...unread], agents: [...here.agents, ...far.flatMap((one) => (one.agent ? [one.agent] : []))] };
    },
    steps: (id: string) => linkedThreads.get(id)?.steps ?? reads.steps(id),
    stopped: (id: string) => linkedThreads.get(id)?.stopped ?? reads.stopped(id),
    failed: (id: string) => linkedThreads.get(id)?.failed ?? reads.failed(id),
    oldPlugin: (id: string, session: string) => {
      const there = linkedThreads.get(id);
      return there ? there.old_plugin === true : reads.oldPlugin(id, session);
    },
    runLine: (id: string) => {
      const there = linkedThreads.get(id);
      return there ? there.run : reads.runLine(id);
    },
  });
  // Whether a coordinator chat's agent is live now: a person-authored note to one that is not would start it again
  // (the launch engine's respawn), so the watch and the made note write none then.
  const coordinatorChatLive = (c: { thread_id: string }, list: ReturnType<typeof coordinatorReads.list>): boolean => {
    const owner = coordinatorChatOwner(store, c);
    const agent = owner ? list.agents.find((a) => a.session === owner.session || a.continues?.includes(owner.session)) : null;
    const run = readCoordinatorRun(c.thread_id)?.run?.state;
    return !!agent?.live && agent.state !== "ended" && run !== "stopped" && run !== "missing" && run !== "failed";
  };
  // What each agent here runs in (inbox-runs-in.ts): a reader per read of the list, so the launches are gone over once.
  runsInNow = () =>
    runsInReader({
      launched: () => launch.launchedSessions(),
      said: (session) => live.saidPlaceOf(session),
      orcaChat: (session) => orcaWake.chatOf(session),
      cloud: (session) => cloudAgents.agent(session) !== null || cloudMoves.movedOf(session)?.state === "there",
    });
  const sessionReopen = createInboxSessionReopen({
    environment: agentEnvironment,
    dataDir: launchDataDirArg({ dataDir, homeDir: agentEnvironment.homeDir }),
    displayFolder: (path) => displayPath(path, agentEnvironment) ?? path,
    polls: (session) => live.pollsFor(session),
    runs: (session, host) =>
      host === INBOX_QWEN_HOST ? qwenWake.status(session) === "alive" : host === INBOX_ANTIGRAVITY_HOST ? antigravityOpen.holds(session) || antigravityHandovers.holds(session) : host === INBOX_CODEX_HOST && codexRollouts.busyOf(session) === true,
    runtimeOf: (session) => live.runtimeOfSession(session),
    folderOf: (session) => live.workFolderOf(session),
    runsIn: (session, host) => runsInNow()(session, host),
    elsewhere: (session) => (store.sessionMachine(session) ?? "here") !== "here",
    launched: (session) => launch.launchedSessions().get(session) ?? null,
    claudeDirs: () => claudeDirsHere(),
  });
  // For its commands: the thread's own agent. The watch keeps the last writer, so a reviewer's report in a busy author's
  // thread is told when the reviewer rests, not when the author does. A coordinator's own chat is its owner's, who may command.
  const commandReads = { ...coordinatorReads, threadAgent: (id: string) => (coordinators.chat(id) ? coordinatorReads.threadOwner(id) : threadAgents.now(id)) };
  /** Its held threads as its commands read them, a linked computer's too. */
  const coordinatorShown = (c: InboxCoordinator, list: ReturnType<typeof coordinatorReads.list>) => {
    const held = c.managed.filter(isLiveEntry);
    return held.map(coordinatorThreadReader(withLinked(commandReads), list, held.map((m) => m.thread_id)));
  };
  settleCoordinator = createCoordinatorSettle({
    threads: (entries) => {
      const ids = entries.map((m) => m.thread_id);
      const reads = withLinked(commandReads);
      return inCoordinatorPass(() => entries.map(coordinatorThreadReader(reads, reads.list(new Set(ids)), ids)));
    },
    drafted: (threadId) => store.replyDraft(threadId) !== null,
    heldByAnother: (threadId, id) => coordinators.list().some((one) => one.id !== id && !one.ended_at && one.managed.some((m) => m.thread_id === threadId && isLiveEntry(m))),
    archiveHere: (threadId) => void store.resolveThread(threadId, true, "person"),
    archiveThere: (threadId) => machines.resolveThread(threadId, true, null),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  /** Which of them are stuck, and why, for the windows (`stuck_threads`): the same reading as the commands'. */
  let stuckList: { at: number; list: ReturnType<typeof coordinatorReads.list> } | null = null;
  stuckThreads = (c, list) => {
    const at = Date.now();
    if (!c.managed.some(isLiveEntry)) return {};
    // Several windows read the record again at the same moment: one list for all of them.
    return inCoordinatorPass(() => {
      if (!list && (!stuckList || at - stuckList.at >= COORDINATOR_LOOK_REUSE_MS || at < stuckList.at)) stuckList = { at, list: withLinked(commandReads).list(coordinators.readNow(coordinatorWatchedThreadIds)) };
      return stuckThreadsOf(coordinatorShown(c, list ?? stuckList!.list), at);
    });
  };
  /** A thread as its coordinator's `close` weighs it, from one read of the list. */
  const threadWork = (entry: InboxCoordinatorThread, list: ReturnType<typeof coordinatorReads.list>): CoordinatorThreadWork => {
    const one = coordinatorThreadReader(commandReads, list, [entry.thread_id])(entry);
    const steps = one.row?.steps_progress;
    return { state: workStateOf(one, Date.now()), stepsLeft: steps ? Math.max(0, steps.total - steps.done) : 0, asks: questionsOf(one).some(waiting) };
  };
  /** What each thread linked to a coordinator's goals came to (inbox-coordinator-goal-facts.ts), from one read of the list, linked computers' too. */
  const goalRelease = createGoalReleases(undefined, undefined, async () => {
    for (const project of store.listProjects()) {
      const origin = await gitRuntime.runGit(["remote", "get-url", "origin"], { cwd: project.root, timeoutMs: 2000, interaction: "forbid" }).catch(() => null);
      if (origin?.exitCode === 0 && /[/:]backnotprop\/plannotator(\.git)?$/i.test(origin.stdout.trim())) return project.root;
    }
    return null;
  });
  const goalFacts = (c: InboxCoordinator, existing?: ReturnType<typeof coordinatorReads.list>) => {
    const reads = withLinked(commandReads);
    const list = existing ?? reads.list(goalThreadIds(c));
    const rows = new Map<string, InboxListRow>();
    for (const row of list.rows) if (!rows.has(row.thread_id)) rows.set(row.thread_id, row);
    return (id: string) => {
      const entry = [...c.managed].reverse().find((m) => m.thread_id === id) ?? null;
      const row = rows.get(id) ?? null;
      let merged = false;
      if (entry && row && !entry.done_at && !entry.released_at) {
        const one = coordinatorThreadReader(reads, list, [id])(entry);
        const steps = one.row?.steps_progress;
        merged = workStateOf(one, Date.now()) === "merged" && (!steps || steps.done >= steps.total) && !questionsOf(one).some(waiting);
      }
      // A PR's release is the repository's, not the thread's: every thread, here or on a linked computer, reads it from a
      // Plannotator checkout here, so the same PR reads the same on both computers (ops, 2026-12-16).
      const fact = goalThreadFact(id, entry, row, merged, (pr) => goalRelease(null, pr));
      return fact && { ...fact, ...goalThreadAsks(reads.thread(id), row) };
    };
  };
  // Read there as a followed thread is (`op: "read"`), for this one answer: the coordinator gets nothing of the thread.
  const farQuestions = createFarQuestions(async (coordinator, message) => {
    const place = await farReplyDeps(machines, farWakes, store.dir).placeOf(message);
    if (!place) return null;
    const answer = await machines.askCoordinatorLinked(place.machine, { op: "read", coordinator: { id: coordinator }, threads: { [place.thread_id]: "" }, follow: [place.thread_id] });
    return (answer.threads as Record<string, { reading?: { thread?: InboxThread | null } }> | undefined)?.[place.thread_id]?.reading?.thread ?? null;
  });
  /** A question in a thread of this computer or a linked one's read already; undefined: neither has it. */
  const questionHere = (id: string) => {
    const parts = questionParts(id);
    if (!parts) return null;
    const local = store.message(parts.message)?.thread_id;
    if (local) return goalQuestionFact(store.windowThread(local), parts.message, parts.key);
    const linked = linkedThreads.threadOfMessage(parts.message);
    return (linked && goalQuestionFact(linkedThreads.get(linked)?.thread ?? null, parts.message, parts.key)) || undefined;
  };
  const goalQuestion = (c: InboxCoordinator, id: string) => {
    const here = questionHere(id);
    return here === undefined ? farQuestions.fact(c.id, id) : here;
  };
  const readGoalQuestion = async (c: InboxCoordinator, id: string) => {
    const here = questionHere(id);
    return here === undefined ? await farQuestions.look(c.id, id) : here;
  };
  /** What is left to see of a thread's work: steps not done, a PR still open. */
  const rowWorkLeft = (row: InboxListRow): boolean => (!!row.steps_progress && row.steps_progress.done < row.steps_progress.total) || (row.pulls?.items ?? (row.pulls ? [row.pulls.headline] : [])).some((pull) => pull.state === "open" || pull.state === "draft");
  /**
   * What an agent (by its conversation's session ids) still owes in a thread here, for `close`: an answer it waits for,
   * snoozed or not and in a finished thread too, else work in one not of `finished`. An archived thread is over.
   */
  const owesHere = (sessions: readonly string[], finished: readonly string[], waiting: readonly string[] = []): AgentOwes | null => {
    const candidates = new Set<string>();
    for (const row of store.listRows({ inbox: "all" })) {
      if (inboxRowArchived(row) || waiting.includes(row.thread_id)) continue;
      if ([store.threadOwner(row.thread_id), threadAgents.now(row.thread_id)].some((agent) => agent && sessions.includes(agent.session))) candidates.add(row.thread_id);
    }
    if (candidates.size === 0) return null;
    const list = coordinatorReads.list(candidates);
    const held = new Map<string, InboxCoordinatorThread>();
    // One coordinator's "done" never hides another's that looks after the thread now.
    for (const c of coordinators.list()) if (!c.ended_at) for (const m of c.managed) if (!m.released_at && (!m.done_at || !held.has(m.thread_id))) held.set(m.thread_id, m);
    let work: AgentOwes | null = null;
    for (const row of list.rows) {
      // Its own thread where another wrote last is still its work, and so is one where it has the last word.
      if (inboxRowArchived(row) || waiting.includes(row.thread_id) || ![store.threadOwner(row.thread_id), threadAgents.now(row.thread_id)].some((agent) => agent && sessions.includes(agent.session))) continue;
      const at = { id: row.thread_id, name: row.thread_name ?? row.subject ?? row.thread_id };
      if (inboxSectionWaitsOnPerson(row.section) || store.openQuestionsOf(row.thread_id).length > 0) return { ...at, waits: true };
      if (work || finished.includes(row.thread_id)) continue;
      const entry = held.get(row.thread_id);
      // A coordinator's own word first; else what is left to see of it: steps not done, a PR still open.
      const left = entry ? !coordinatorThreadFinished(entry, threadWork(entry, list)) : rowWorkLeft(row);
      if (left) work = { ...at, waits: false };
    }
    return work;
  };
  /**
   * The same in the linked computers' threads, each asked once. One that cannot say now (asleep, or too old) is read
   * from its list as last held here: refused only when a thread there that woke this agent had something left, or no
   * list was ever read. `asker` made its own checks before it asked for the close.
   */
  const owesElsewhere = async (sessions: readonly string[], asker: string | null): Promise<AgentOwes | null> => {
    const said = await Promise.all(machines.machinesView().map(async (m) => ({ m, look: await machines.lookAtAgent(m.id, sessions) })));
    const owes = said.flatMap(({ look }) => (typeof look === "object" && look.owes ? [look.owes] : []));
    if (owes.length > 0) return owes.find((one) => one.waits) ?? owes[0]!;
    const woke = sessions.flatMap(farWakes.threadsOf);
    for (const { m, look } of said) {
      if (typeof look === "object" || m.id === asker) continue;
      const threads = new Set(woke.filter((w) => w.machine === m.id).map((w) => w.thread_id));
      const held = machines.rowsOf(m.id);
      if (threads.size === 0 || (held && !held.some((row) => threads.has(row.thread_id) && !inboxRowArchived(row) && (inboxSectionWaitsOnPerson(row.section) || row.waiting_since !== null || rowWorkLeft(row))))) continue;
      throw look === "older"
        ? new InboxError("machine_needs_update", `Its agent also works in a thread on ${m.name}, whose Plannotator is too old to say whether it is finished there. Nothing was closed.`)
        : new InboxError("machine_offline", `Its agent also works in a thread on ${m.name}, which cannot be reached now. Nothing was closed.`);
    }
    return null;
  };
  const herdr = createInboxHerdr({ defaultSocket: process.env.PLANNOTATOR_TEST_SANDBOX || process.env.NODE_ENV === "test" ? null : inboxHerdrSocket(homedir()) });
  // End a finished agent here (inbox-agent-close.ts): a coordinator's `close`, this computer's or a linked one's.
  const agentClose = createInboxAgentClose({
    agents: () => coordinatorAgents(),
    runsIn: (session, host) => runsInNow()(session, host),
    launched: (session) => launch.launchedSessions().get(session) ?? null,
    // Either may speak for a run the other knows nothing of: a turn in one is a turn.
    busy: (session) => {
      const said = [live.deliveryConnectionOf(session)?.busy ?? null, launch.busyOf(session)];
      return said.includes(true) ? true : said.includes(false) ? false : null;
    },
    stop: (session) => launch.stopSession(session),
    said: (session) => live.saidPlaceOf(session),
    lastPoll: (session) => live.lastPollOf(session),
    pending: (session) => store.pendingReplies(session).length > 0 || farWakes.pendingFor(session).length > 0,
    coordinates: (sessions) => coordinators.list().some((c) => !c.ended_at && sessions.includes(coordinatorChatOwner(store, c)?.session ?? "")),
    owes: owesHere,
    owesElsewhere,
    rex,
    herdr,
    t3: launch.t3Thread,
    hostPids: (host, session, listing) => launch.hostPids(host, session, listing),
    saysBusy: (session) => live.deliveryConnectionOf(session)?.busy ?? null,
    // CLAUDE_CONFIG_DIR may be set only in the person's shell.
    claudeDirs: () => claudeDirsHere(),
    ...options.agentClose,
  });
  /** The linked computer a thread's agent runs on, for an agent that is not this computer's own. */
  const farAgentOf = (threadId: string, session: string): { id: string; name: string } | null => {
    if (live.isSessionLive(session)) return null;
    const machine = store.farSessions(threadId).get(session)?.machine;
    return machine && machine !== machines.selfId ? { id: machine, name: machines.nameOf(machine) ?? "a linked computer" } : null;
  };
  // What its commands run on here: for this computer's coordinators, and for a linked one's threads here (`coordinatorDoor`).
  /** This agent of the thread is live here: words for it start no process of its own again. */
  const agentRunning = (threadId: string, session: string): boolean => {
    const agent = coordinatorAgents().find((a) => a.session === session || a.continues?.includes(session));
    const run = launch.threadRun(threadId, session)?.run?.state;
    return !!agent?.live && agent.state !== "ended" && run !== "stopped" && run !== "missing" && run !== "failed";
  };
  /**
   * With "Starting agents" off, a coordinator's words are refused only where they would start an agent: one this Inbox
   * launched (the launch engine starts those again on a message) that is not running now. Any other just has them saved
   * until it next reads the thread, and one on a linked computer is that computer's to decide.
   */
  const mayWake = (threadId: string, session: string) => launch.enabled() || !launch.hasLaunchedSession(session) || agentRunning(threadId, session) || farAgentOf(threadId, session) !== null;
  const coordinatorRunDeps: Omit<CoordinatorRunDeps, "coordinators" | "start" | "linked"> = {
    launchOn: () => launch.enabled(),
    mayWake,
    heldUp: (session) => {
      const connection = live.deliveryConnectionOf(session);
      if (connection?.inbox_off) return { by: "inbox_off" };
      if (connection?.held) return { by: "held" };
      const since = undeliverable.since((polled) => threadAgents.isMe(session, polled));
      return since === null ? null : { by: "not_taking", since };
    },
    root: (threadId) => store.message(threadId),
    threadOwner: (threadId) => store.threadOwner(threadId),
    agents: threadAgents,
    handedOn: (threadId) => (store.threadHolder(threadId)?.message_id ?? threadId) !== threadId,
    projects: () => store.listProjects(),
    projectRootOf: async (folder) => (await projectRoots.resolve(folder)).root,
    trusts: (agent, folder) => launch.trustsFolder(agent, folder),
    offered: (agent) => launch.offers(agent),
    selfId: () => machines.selfId,
    localStartIn: (agent) => launch.localStartIn(agent),
    startsIn: (place, agent) => launch.startsIn(place, agent),
    boatLinked: () => launch.boatLinked(),
    home: homedir(),
    // agents, send: New message's To list, and a retried send's own thread.
    sessions: () => compose.sessionsModel(),
    threadByKey: (key) => store.personThreadByKey(key)?.thread_id ?? null,
    pairedCloud: (session) => cloudAgents.agent(session) !== null,
    tell: (threadId, input) => store.tellAsCoordinator(threadId, input),
    newestChatMessage: (chatId, session) => (store.windowThread(chatId)?.messages ?? []).filter((m) => m.author.kind === "agent" && m.author.session === session).at(-1)?.id ?? null,
    chatLaunch: (chatId) => launch.launchOfThread(chatId),
    // stop, restart (inbox-coordinator-stop.ts): the run line's own Stop and Try again.
    launches: { run: (threadId, session) => launch.threadRun(threadId, session), root: (threadId) => launch.rootRun(threadId), stop: (threadId) => launch.stopThread(threadId), retry: (threadId) => launch.retryThread(threadId) },
    runsIn: () => runsInNow(),
    // close (inbox-coordinator-close.ts): a finished thread's agent ends where it runs, here or on a linked computer.
    closing: {
      work: (entry) => threadWork(entry, coordinatorReads.list(new Set([entry.thread_id]))),
      drafted: (threadId) => store.replyDraft(threadId) !== null,
      machineOf: farAgentOf,
      owes: owesHere,
      pending: (session) => store.pendingReplies(session).length > 0,
      restarts: (threadId, session) => launch.enabled() && launch.threadRun(threadId, session) !== null,
      here: (session, finished, waiting) => agentClose.close(session, { finished, waiting }),
      far: (machine, session, waiting) => machines.closeAgent(machine, session, waiting),
    },
    now: () => Date.now(),
  };
  // Its own questions that stand for its workers' (`For:`): checked as they are sent, then both are kept level.
  const standIns = createCoordinatorStandIn({
    store,
    coordinators,
    on: () => coordinatorOn(),
    threadOwner: (threadId) => store.threadOwner(threadId),
    linked: (threadId) => linkedThreads.get(threadId)?.thread ?? null,
    questionOf: (c, id) => questionOfItem(coordinatorItems, c, id),
    givenTo: (asked) => {
      const agent = threadAgents.since(asked);
      if (!agent?.host) return null;
      const machine = threadAgents.machineOf(asked.thread_id, agent.session);
      return { host: agent.host, session: agent.session, ...(machine ? { machine } : {}) };
    },
    hold: (machine, route, body, thread, files, waitMs = 0) => machines.holdWrite(machine, route, body, thread, waitMs, { ...(waitMs ? {} : { notify: true }), files })?.catch(() => null) ?? null,
    held: (key) => machines.heldWrite(key),
    cancel: (key) => void machines.cancelHeld(key),
    tell: (c, thread, key, detail, said) => {
      if (!coordinatorItems.has(c.id, thread, "closed", key)) coordinatorItems.add(c.id, [{ kind: "closed", at: Date.now(), thread, key, ...describeHeld(thread), detail, ...(said ? { said } : {}) }]);
      coordinatorWatch?.changed();
    },
  });
  coordinatorStandIn = standIns;
  store.heldAnswers = standIns.heldAnswers;
  const coordinatorAnswerDeps: Omit<CoordinatorAnswerDeps, "coordinators"> = {
    standIn: standIns,
    mayWake,
    thread: (threadId) => store.windowThread(threadId),
    threadOfMessage: (messageId) => store.message(messageId)?.thread_id ?? null,
    threadOwner: (threadId) => store.threadOwner(threadId),
    agents: threadAgents,
    reply: (messageId, input) => store.sendReply(messageId, input),
    runs: (threadId) => launch.threadRuns(threadId),
    delivery: (threadId) => store.listRow(threadId)?.delivery ?? null,
    now: () => Date.now(),
  };
  /** Someone looks at these threads: boat is asked how the machines are when one of them runs there, how busy those it asks `about` are (if awake), and waited for a moment. */
  const cloudLook = async (threadIds: readonly string[], about: readonly string[] = []): Promise<void> => {
    const ids = new Set(threadIds);
    const there = store.launchedRoots().filter((m) => ids.has(m.thread_id) && m.launch?.boat && !m.launch.deleted_at);
    if (there.length === 0) return;
    // Known as theirs, also right after a start of the Inbox.
    for (const m of there) cloudBoat?.machineOf(m.launch!.id);
    const loads = there.filter((m) => about.includes(m.thread_id)).map((m) => m.launch!.id);
    await Promise.race([launchBoat.look().then(() => Promise.all(loads.map((id) => launchBoat.load(id)))), Bun.sleep(loads.length > 0 ? 3_000 : 2_000)]);
  };
  const coordinatorSteps = createCoordinatorSteps(store, agentStepsOn);
  const coordinatorUnread = createCoordinatorUnread({
    store,
    coordinator: (id) => coordinators.get(id),
    ask: (machine, c, body) => machines.askCoordinatorLinked(machine, { op: "run", verb: "take-back", coordinator: { id: c.id, name: c.name ?? null, host: coordinatorChatOwner(store, c)?.host ?? null }, ...body }),
    farOf: (message) => {
      const session = message.to?.session ?? store.threadOwner(message.thread_id)?.session ?? "";
      const far = store.farSessions(message.thread_id).get(session);
      return far ? { computer: machines.nameOf(far.machine) ?? "another computer", away: !machines.isOnline(far.machine), withdrawn: farTags.withdrawn(message.id, session) } : null;
    },
    nameOf: (machine) => machines.nameOf(machine) ?? "the linked computer",
    tell: (c, body) => {
      const to = c.ended_at ? null : coordinatorChatOwner(store, c);
      if (to?.host) store.tellAsCoordinator(c.thread_id, { body, to: { host: to.host, session: to.session }, coordinator_note: { coordinator: c.id, name: coordinatorNoteName(c), host: to.host, kind: "watch" } });
    },
  });
  /** The coordinator on a linked computer that holds this thread of ours now, as that computer says; null: none, or only `but`. */
  const linkedHolder = async (root: InboxMessage, but?: { machine: string; coordinator: string }) => {
    const handed = coordinatorHanded.of(root.id);
    const [machine, id] = handed ? [handed.machine, handed.coordinator] : [root.launch?.from?.machine, root.coordinator_note?.coordinator];
    if (!machine || !id || !heldByLinked(root.id, machine, id) || (but?.machine === machine && but.coordinator === id)) return null;
    const computer = machines.nameOf(machine);
    if (!computer) return null;
    const holder = await machines.farCoordinators.holding(machine, id, root.id);
    return holder === null ? null : { name: holder?.name ?? null, computer, away: holder === undefined };
  };
  coordinatorDoor = createLinkedCoordinatorDoor({
    unread: coordinatorUnread,
    cloudLook,
    checklists: coordinatorSteps,
    threadOfMessage: coordinatorAnswerDeps.threadOfMessage,
    answer: (held, host) => createCoordinatorAnswer({ ...coordinatorAnswerDeps, coordinators: held, threadOwner: (threadId) => (threadId ? store.threadOwner(threadId) : host ? { host, session: "" } : null) }),
    machineName: (machine) => machines.nameOf(machine),
    root: (threadId) => store.message(threadId),
    projects: () => store.listProjects(),
    home: () => homedir(),
    computers: () => linkedComputers(),
    holderHere: (threadId) => {
      const holder = coordinatorHolding(coordinators.list(), threadId);
      return holder && `The coordinator "${holder.name ?? store.message(holder.thread_id)?.thread_name ?? "Coordinator"}"`;
    },
    handed: coordinatorHanded,
    holderThere: async (root, machine, coordinator) => {
      const holder = await linkedHolder(root, { machine, coordinator });
      return holder && `${holder.name ? `The coordinator "${holder.name}"` : "A coordinator"} on ${holder.computer}`;
    },
    isChat: (threadId) => coordinators.list().some((c) => !c.ended_at && c.thread_id === threadId),
    launchOn: () => launch.enabled(),
    startedBy: (machine, coordinator) => {
      const held = coordinators.list();
      return store.launchedRoots().flatMap((root) =>
        // One a coordinator here took on meanwhile is its own.
        root.thread_id === root.id && !root.taken_back_at && root.launch && startedByLinked(root, machine, coordinator) && !coordinatorHolding(held, root.id)
          ? [{ thread: root.id, name: root.thread_name ?? root.subject ?? root.id, agent: root.launch.agent }]
          : [],
      );
    },
    agents: () => (launch.enabled() ? coordinatorStartAgents((kind) => launch.offers(kind)) : []),
    workers: coordinatorWorkers,
    command: (ask, by) => coordinatorAgentRoute.fromLinked(ask, by),
    run: (held, host, from) =>
      createCoordinatorRun({
        ...coordinatorRunDeps,
        coordinators: held,
        // Its chat is on the other computer: no session here is it, and no launch here is its own.
        threadOwner: (threadId) => (threadId ? store.threadOwner(threadId) : host ? { host, session: "" } : null),
        chatLaunch: () => null,
        newestChatMessage: () => null,
        start: (body, note) => compose.startForCoordinator(body, note, from),
        fromLinked: { keepsTrust: (agent) => launch.keepsTrust(agent) },
      }),
    subagentEnds,
    readings: (threadIds) =>
      inCoordinatorPass(() => {
        const list = coordinatorReads.list(new Set(threadIds));
        const at = new Date().toISOString();
        const read = coordinatorThreadReader(commandReads, list, threadIds);
        const runs = runsInNow();
        return new Map(
          threadIds.map((id) => {
            const { entry: _entry, agentHere: _here, ...one } = read({ thread_id: id, how: "started", from_message_id: null, added_at: at });
            const runsIn = one.owner ? runs(one.owner.session, one.owner.host) : null;
            return [
              id,
              {
                ...one,
                checklists: coordinatorSteps.read(id),
                agent: one.agent && { ...one.agent, ...(runsIn ? { runs_in: runsIn } : {}), ...withCloud(one.agent.session) },
                stopped: one.stopped === true,
                failed: one.failed === true,
                run: readCoordinatorRun(id)?.run ?? null,
                own_stop: !!store.message(id)?.launch?.stopped_by_coordinator_at,
                taken_over: readCoordinatorRootRun(id)?.taken_over === true,
              },
            ] as const;
          }),
        );
      }),
  });
  /** The linked computer of a thread a coordinator only follows. */
  const followedMachine = (threadId: string) => coordinators.readNow((all) => all.flatMap((c) => (c.ended_at ? [] : coordinatorItems.prefs(c.id).followed)).find((f) => f.thread === threadId)?.machine);
  // `plannotator inbox coordinator <verb>` (inbox-coordinator-agent.ts): the coordinator chat's agent; this computer's own.
  /** The person's Rename…. A coordinator's chat: its own name from now on too, so what it sends its agents says it. */
  const renameForPerson = (threadId: string, name: unknown) => {
    const renamed = store.renameThread(threadId, name);
    const chat = coordinatorOn() ? coordinators.chat(threadId) : null;
    if (chat && chat.name !== renamed.thread_name) coordinators.setName(chat.id, renamed.thread_name);
    return renamed;
  };
  // Review's items: the window's read, and `plannotator inbox coordinator review`.
  /** The releases of these threads of this computer; only Plannotator's own checkout says which (inbox-pull-release.ts). */
  const looksReleases = async (threadIds: readonly string[], forMs?: number) => {
    const threads = [...new Set(threadIds)].flatMap((id) => {
      const project = store.project(store.message(id)?.project_id ?? "");
      return project ? [{ id, project }] : [];
    });
    const ours = new Set<string>();
    for (const project of new Set(threads.map((t) => t.project))) {
      const remote = await projectRepoHost(project.id);
      if (remote && typeof remote !== "string" && remote.host === "github.com" && remote.path?.toLowerCase() === "backnotprop/plannotator") ours.add(project.id);
    }
    return Object.fromEntries(await pullReleases(threads.filter((t) => ours.has(t.project.id)).map((t) => ({ id: t.id, root: t.project.root, pulls: store.threadPulls(t.id) })), forMs));
  };
  const looksRead = async ({ inbox, linked, of, good }: { inbox: InboxScope; linked: boolean; of: string | null; good: boolean }) => {
    const mine = coordinatorOn() ? coordinators.list() : [];
    const own = ownLooksRead(store, mine, setAsideDelayMs, inbox);
    const [far, others] = await Promise.all([linked ? readFarLooks(machines.decidedPeers()) : { parts: [], away: [] }, linked && of ? machines.farCoordinators.read() : []]);
    const holder = of ? [...mine, ...others.flat()].find((c) => c.id === of) : null;
    if (of && !holder) throw new InboxError("coordinator_not_found", `No coordinator ${of}.`);
    const only = holder ? new Set(holder.managed.flatMap((m) => (m.released_at ? [] : [m.thread_id]))) : null;
    const parts = far.parts.map((part) => ({ ...part, items: part.items.filter((item) => !item.machine || machines.inInbox(inbox, item.machine, item.thread.id)) }));
    return { items: joinLooks([own, ...parts], only, good, of), away: far.away };
  };
  const coordinatorAgentRoute = createCoordinatorAgentRoute({
    // make, set, switch, wake, clear, end (inbox-coordinator-manage.ts): the window's own presses.
    manage: createCoordinatorManage({
      routes: coordinatorRoutes,
      rename: renameForPerson,
      computers: linkedComputers,
      start: (body, note) => compose.startCoordinator(body, note),
      offered: (agent) => launch.offers(agent),
      trusts: (agent, folder) => launch.trustsFolder(agent, folder),
      fromLinked: { keepsTrust: (agent) => launch.keepsTrust(agent), projectRootOf: async (folder) => (await projectRoots.resolve(folder)).root, projects: () => store.listProjects() },
      launchOn: () => launch.enabled(),
      home: homedir(),
      key: () => `coordinator-manage-${crypto.randomUUID()}`,
    }),
    notRunning: (id) => coordinatorWatch?.notRunning(id) ?? null,
    switching: (c) => coordinatorSwitch?.switching(c) ?? null,
    machines: () => machines.machinesView().filter((m) => m.id !== machines.selfId).map((m) => ({ id: m.id, name: m.name })),
    releasesOf: async (items) => {
      // The newest first: what a reader that runs out of time leaves unknown is the oldest.
      const ids = new Map<string, string[]>();
      for (const { machine = "", thread } of [...items].sort((a, b) => b.at.localeCompare(a.at))) {
        const there = ids.get(machine) ?? [];
        if (!there.includes(thread.id)) ids.set(machine, [...there, thread.id]);
      }
      const [own, far] = await Promise.all([looksReleases(ids.get("") ?? []), readFarReleases(machines.decidedPeers(), ids)]);
      return { ...far, ...own };
    },
    review: async (of) => {
      const { items, away } = await looksRead({ inbox: "all", linked: true, of, good: true });
      return { items, away: away.map((id) => machines.nameOf(id) ?? "a linked computer") };
    },
    selfId: () => machines.selfId,
    projectAt: async (folder) => (await findProjects(folder)).projects[0]?.id ?? null,
    goalFacts,
    goalQuestion,
    readGoalQuestion,
    items: coordinatorItems,
    where: (threadId) => {
      if (store.message(threadId)?.thread_id === threadId) return { machine: null, name: null };
      const there = machines.machinesView().find((m) => m.id !== machines.selfId && machines.rowsOf(m.id)?.some((row) => row.thread_id === threadId));
      return there ? { machine: there.id, name: there.name } : undefined;
    },
    followed: (coordinatorId) => {
      coordinatorWatch?.changed();
      void linkedThreads.refresh(coordinatorId);
    },
    acted: (id) => coordinatorWatch?.acted(id),
    far: {
      list: async () => {
        const read = await machines.farCoordinators.read(true);
        return read.flatMap((coordinators) => {
          const id = coordinators[0]?.machine;
          return id ? [{ machine: { id, name: machines.nameOf(id) ?? "a linked computer" }, coordinators }] : [];
        });
      },
      ask: (machine, body) => machines.askCoordinatorLinked(machine, body),
    },
    on: coordinatorOn,
    coordinators,
    ...withLinked(commandReads),
    checklists: {
      ...coordinatorSteps,
      read: (id) => linkedThreads.get(id)?.checklists ?? coordinatorSteps.read(id),
    },
    agentNames: {
      nameOf: (threadId, agent) => (linkedThreads.get(threadId) ? inboxHostName(agent.host ?? "") || "Agent" : threadAgents.nameOf(threadId, agent)),
      others: (threadId, me) => (linkedThreads.get(threadId) ? [] : threadAgents.others(threadId, me)),
    },
    // A command reads its threads on linked computers as they are now, when those answer.
    linked: (coordinatorId, look, about) => linkedThreads.refresh(coordinatorId, look, about),
    place: async (threadId, owner) => {
      const there = linkedThreads.get(threadId);
      if (there) {
        const on = coordinators.list().flatMap((one) => one.managed).find((m) => m.thread_id === threadId && m.machine)?.machine ?? followedMachine(threadId);
        return { runs_in: there.agent?.runs_in ?? null, machine: (on && machines.nameOf(on)) || "a linked computer", agent: there.agent, cloud: inboxCloudFactsChecked(there.agent?.cloud) };
      }
      const far = farAgentOf(threadId, owner.session);
      if (!far) return { runs_in: runsInNow()(owner.session, owner.host), machine: null, cloud: launch.cloudOf(owner.session) };
      const group = machines.agents().find((one) => one.machine === far.id);
      const listed = [...(group?.agents ?? []), ...(group?.past_cap ?? [])].find((a) => a.session === owner.session || a.continues?.includes(owner.session));
      // Past that computer's list (it lists its newest only): asked for this one.
      const look = listed ? null : await machines.lookAtAgent(far.id, [owner.session]);
      const agent = listed ?? (typeof look === "object" ? (look?.agent ?? null) : null);
      return { runs_in: agent?.runs_in ?? null, machine: far.name, agent, cloud: agent?.cloud ?? null };
    },
    formerAgents: (threadId) => store.coordinatorFormerAgents(threadId),
    arrived: (session) => coordinatorSwitch?.arrived(session),
    continues: (session) => live.continuesOf(session),
    threadOfMessage: (messageId) => store.message(messageId)?.thread_id ?? null,
    projects: () => store.listProjects(),
    offered: (agent) => launch.offers(agent),
    // The Accounts page's readers: what they last heard, after a new read of any that is 15 minutes old.
    refreshUsage: () => refreshUsage(),
    cloudLook,
    cloudOf: (session) => launch.cloudOf(session),
    usage: () => ({ claude: claudeUsage.last(), codex: codexAccount.last(), opencode: openCodeUsage.last(), antigravity: antigravityUsage.last() }),
    computerLoad: readComputerLoad,
    runsIn: () => runsInNow(),
    personWaits: (c, session) => store.pendingReplies(session).find((m) => m.thread_id === c.thread_id && isPersonAuthor(m.author) && !m.coordinator_note && !isInboxNote(m))?.created_at ?? null,
    computers: () => {
      const all = machines.machinesView();
      const self = all.find((m) => m.id === machines.selfId);
      return [{ id: machines.selfId, name: self?.name ?? "This computer" }, ...all.filter((m) => m.id !== machines.selfId && m.state !== "revoked").map((m) => ({ id: m.id, name: m.name }))];
    },
    // The person's linked boat and Conductor accounts, with boat's room now.
    cloud: async () => (cloudAgentsOn() ? cloudAccounts.room() : []),
    // `open <path>`: what the window's file view would show.
    fileHere: async (path) => {
      const file = await checkInboxReadableFile([path], inboxViewRefusal(inboxDataDirs(store.dir, options.openInHome ?? homedir())));
      return "code" in file ? file.code : "ok";
    },
    readBody: (req) => readBody(req),
    // remind, reminders, forget, wait (inbox-coordinator-remind.ts): kept in the record, fired by the watch below.
    remind: createCoordinatorRemind({ coordinators, watch: () => coordinatorWatch, now: () => Date.now(), follows: (c, threadId) => coordinatorItems.prefs(c.id).followed.some((f) => f.thread === threadId) }),
    answers: createLinkedAnswers({
      isHere: (messageId) => store.message(messageId) !== null,
      local: createCoordinatorAnswer({
        ...coordinatorAnswerDeps,
        unread: { isOwn: (id, coordinator) => store.message(id)?.coordinator_note?.coordinator === coordinator, takeBack: coordinatorUnread.takeBack },
        coordinators,
        thread: (threadId) => linkedThreads.get(threadId)?.thread ?? store.windowThread(threadId),
        threadOfMessage: (messageId) => coordinatorAnswerDeps.threadOfMessage(messageId) ?? linkedThreads.threadOfMessage(messageId),
      }),
      readings: linkedThreads,
      coordinators,
      nameOf: (machine) => machines.nameOf(machine),
      host: (c) => coordinatorChatOwner(store, c)?.host ?? null,
      ask: (machine, body) => machines.askCoordinatorLinked(machine, body),
    }),
    computerOf: (entry) => (entry.machine ? { name: machines.nameOf(entry.machine) ?? "a computer no longer linked", away: !machines.isOnline(entry.machine) } : null),
    // start, tell, adopt, release, done (inbox-coordinator-run.ts): New message's own start and Ship's kind of note.
    run: createCoordinatorRun({
      ...coordinatorRunDeps,
      unread: coordinatorUnread,
      coordinators,
      linkedHolder,
      inboxes: store.inboxes,
      start: (body, note) => compose.startForCoordinator(body, note),
      linked: {
        machines: () => machines.machinesView().filter((m) => m.id !== machines.selfId).map((m) => ({ id: m.id, name: m.name })),
        ask: (machine, body) => machines.askCoordinatorLinked(machine, body),
        refresh: (coordinatorId) => linkedThreads.refresh(coordinatorId),
        look: (coordinatorId, machine) => linkedThreads.look(coordinatorId, machine),
      },
    }),
  });
  // The Inbox watches a coordinator's threads and wakes it only when one changed (inbox-coordinator-watch.ts): no tokens.
  coordinatorWatch = createCoordinatorWatch({
    goalFacts,
    goalQuestion,
    on: coordinatorOn,
    coordinators,
    items: coordinatorItems,
    onePass: inCoordinatorPass,
    // Built once per look for only the threads coordinators watch, follow, finish, or link to open goals.
    look: () => withLinked(coordinatorReads).list(coordinators.readNow(coordinatorWatchedThreadIds)),
    threads: (c, list) => {
      // One on a linked computer not read yet (it is away since this Inbox started) is no news: left out until it is.
      const live = c.managed.filter((m) => isLiveEntry(m) && (!m.machine || linkedThreads.get(m.thread_id)));
      return live.map(coordinatorThreadReader(withLinked(coordinatorReads), list, live.map((m) => m.thread_id)));
    },
    shown: coordinatorShown,
    looked: (c, list) => {
      const key = JSON.stringify(stuckThreads(c, list));
      const was = heldStuckKeys.get(c.id) ?? "{}";
      heldStuckKeys.set(c.id, key);
      const served = servedStuckKeys.get(c.id);
      servedStuckKeys.delete(c.id);
      if (key !== was || [...(served ?? [])].some((one) => one !== key)) for (const listener of heldStoppedListeners) listener();
    },
    machineName: (machine) => machines.nameOf(machine) ?? null,
    followed: (c, list) => {
      const mine = new Set(c.managed.filter(isLiveEntry).map((m) => m.thread_id));
      const entries = coordinatorItems.prefs(c.id).followed.filter((f) => !mine.has(f.thread) && (f.machine ? linkedThreads.get(f.thread) : store.message(f.thread))).map((f) => ({ thread_id: f.thread, how: "adopted" as const, from_message_id: null, added_at: new Date(f.at).toISOString(), ...(f.machine ? { machine: f.machine } : {}) }));
      return entries.length ? entries.map(coordinatorThreadReader(withLinked(coordinatorReads), list, entries.map((m) => m.thread_id))) : [];
    },
    // Done, its agent still live: read only for `idle`. A linked computer's is kept while its agent may run (inbox-coordinator-linked.ts).
    done: (c, list) => {
      const live = new Set(list.agents.filter((a) => a.live && a.state !== "ended" && a.launch?.run !== "stopped").map((a) => a.session));
      const done = coordinators.readNow((all) => c.managed.filter((m) => !!m.done_at && !m.released_at && !coordinatorHolding(all, m.thread_id) && (m.machine ? !!linkedThreads.get(m.thread_id) : live.has(threadAgents.now(m.thread_id)?.session ?? ""))));
      if (done.length === 0) return [];
      return done.map(coordinatorThreadReader(withLinked(coordinatorReads), list, c.managed.filter((m) => !m.released_at).map((m) => m.thread_id)));
    },
    run: (threadId) => linkedThreads.get(threadId)?.run ?? readCoordinatorRun(threadId)?.run ?? null,
    // The coordinator's own stop is kept on the root launch's record (the launch it started): never news to it.
    heardAt: (threadId, at) => linkedThreads.heardAt(threadId, at),
    subagentEnds: (threadId) => linkedThreads.subagentEnds(threadId) ?? subagentEnds.of(threadId),
    ownStop: (threadId) => linkedThreads.get(threadId)?.own_stop ?? !!store.message(threadId)?.launch?.stopped_by_coordinator_at,
    takenOver: (threadId) => linkedThreads.get(threadId)?.taken_over ?? readCoordinatorRootRun(threadId)?.taken_over === true,
    owner: (threadId) => linkedThreads.get(threadId)?.owner ?? store.threadOwner(threadId),
    // A note to a session that ended would start it again: the watch holds its news until the person writes there.
    chatLive: coordinatorChatLive,
    chatWorking: coordinatorChatWorking,
    computerOf: (threadId) => {
      const machine = coordinatorThreadsThere().get(threadId) ?? followedMachine(threadId);
      return machine ? (machines.nameOf(machine) ?? null) : null;
    },
    // Its waits end only when its session ended for good: not a failed turn, a gap in its presence or a missing agent.
    chatEnded: (c, list) => {
      const owner = coordinatorChatOwner(store, c);
      const agent = owner ? list.agents.find((a) => a.session === owner.session || a.continues?.includes(owner.session)) : null;
      return readCoordinatorRun(c.thread_id)?.run?.state === "stopped" || agent?.state === "ended";
    },
    chat: (c) => ({ thread: readCoordinatorThread(c.thread_id), session: coordinatorChatOwner(store, c)?.session ?? "", former: store.coordinatorFormerAgents(c.thread_id).map((a) => a.session), summary: c.summary ?? null, activity: c.activity ?? [] }),
    personWroteAt: (c) => Date.parse(store.personLastSentAt(c.thread_id) ?? "") || null,
    personWords: (c, from, to) => store.coordinatorPersonWords(c.thread_id, from, to),
    personWaits: (c, from, to) => store.coordinatorPersonWaits(c.thread_id, from, to),
    ownWork: (c) => {
      const id = launch.launchOfThread(c.thread_id)?.id;
      if (!id || !coordinatorManages(c)) return [];
      return runSteps.work(id).filter((one) => !("file" in one) || inProject(one.file));
    },
    manages: coordinatorManages,
    staleChecklist: (c, session, at) => {
      const list = agentStepsOn() ? store.stepsOf(c.thread_id, session) : null;
      const wake = list && inboxStepsWakeOf(list, at);
      return wake?.stale ? inboxStepsWakeLine(wake) : null;
    },
    messageAt: (c, id) => store.messageWrittenAt(c.thread_id, id),
    note: (c, to, body) => {
      const sent = !!store.tellAsCoordinator(c.thread_id, { body, to, coordinator_note: { coordinator: c.id, name: coordinatorNoteName(c), host: to.host, kind: "watch" } });
      if (sent) coordinatorPass?.thread.delete(c.thread_id);
      return sent;
    },
    // Its session ended: urgent news starts it again through the launch engine's respawn (coordinator-wake.ts).
    chatRun: (c) => readCoordinatorRun(c.thread_id)?.run ?? null,
    // A chat whose agent the Inbox did not launch (a running session, an agent's own thread): never started by a note.
    launched: (c) => launch.launchOfThread(c.thread_id) !== null,
    wakePending: (c, session) => store.pendingReplies(session).some((m) => m.thread_id === c.thread_id && m.coordinator_note?.kind === "watch"),
    onNotRunning: () => heldStoppedSoon(),
    // Its setup is given once, as the rules are (inbox-rules-told.ts); under each recap only for an older connection,
    // whose wakes never show that paragraph.
    setup: (c) => {
      const owner = coordinatorChatOwner(store, c);
      return owner?.session && rulesTold.wakesHide(owner.session) ? coordinatorSetup(c) : "";
    },
    log: (line) => process.stderr.write(`${line}\n`),
  });
  // A new coordinator's agent still starting at the make: the made note is written once it is live (inbox-coordinator-made.ts).
  coordinatorMadeNotes = createCoordinatorMadeNotes({
    on: coordinatorOn,
    coordinators,
    threadOwner: (id) => store.threadOwner(id),
    // A note that holds the setup page's words gives them to its agent: no wake repeats them (inbox-rules-told.ts).
    tellAsCoordinator: (id, input) => {
      const note = store.tellAsCoordinator(id, input);
      if (note && input.to?.session) rulesTold.setupCarried(input.to.session, input.body);
      return note;
    },
    look: () => ({ rows: [], agents: coordinatorAgents() }),
    chatLive: coordinatorChatLive,
    setup: coordinatorSetup,
    // Its start failed, went missing or was stopped: not live, read without building the list (Try again starts it again).
    startEnded: (id) => {
      const run = launch.threadRun(id)?.run;
      // A failed turn is no failed start: its session runs on.
      return run?.state === "stopped" || run?.state === "missing" || (run?.state === "failed" && !run.turn_error);
    },
    personWaits: (threadId, session) => store.pendingReplies(session).some((m) => m.thread_id === threadId && isPersonAuthor(m.author) && !m.coordinator_note),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  // The person gives the chat to another agent (inbox-coordinator-switch.ts): one running, or a new one.
  coordinatorSwitch = createCoordinatorSwitch({
    on: coordinatorOn,
    coordinators,
    store,
    sessions: () => compose.sessionsModel(),
    launch,
    resolveProject,
    opens: async (c) => (await settleCoordinatorFolders(c.id)) ?? [],
    running: (session) => live.isSessionLive(session),
    continues: (session) => live.continuesOf(session),
    onSwitched: (id, from, to) => {
      // Given back to an agent this chat started before: its launch opens what is ticked now, from its next start on.
      const chat = coordinators.get(id)?.thread_id;
      if (chat) void settleCoordinatorFolders(id).then((folders) => folders && launch.setAlsoFolders(chat, folders)).catch((error) => process.stderr.write(`[coordinator switch] ${id}: its folders were not brought up to date: ${error instanceof Error ? error.message : String(error)}\n`));
      coordinatorWatch?.switched(id);
      heldStoppedSoon();
      // An agent the Inbox launched has its face under its launch's id (the window's `InboxAgent.id`).
      const launched = (session: string) => launch.agents().find((agent) => agent.session === session)?.launch_id;
      try {
        if (from && to) agentFacesFile.carry([from.session, launched(from.session) ?? ""], { agent: launched(to) ?? to, sessions: [to] });
      } catch {
        // Not saved (a newer file, a full disk): the new agent shows its own mark.
      }
    },
    log: (line) => process.stderr.write(`${line}\n`),
  });
  // Another agent's words in a coordinator's chat never take it while its agent is there (`coordinator_guest`): only the
  // person's switch does. Not a session that goes on from its agent's (a new id for the same conversation), nor one a
  // switch is waiting on.
  store.setCoordinatorGuest((threadId, { host, session, reply_to }) => {
    if (!inCoordinatorChat(threadId)) return false;
    const owner = store.threadOwner(threadId);
    if (!owner || owner.session === session || isInboxPermissionSession(session)) return false;
    if (live.continuesOf(session).includes(owner.session)) return false;
    const inApp = (l: InboxLaunchRecord | null | undefined): l is InboxLaunchRecord => !!l && (inboxLaunchInT3(l) || inboxLaunchInOrca(l));
    const own = launch.launchOfThread(threadId);
    // Never given to another agent, and its own has not written here yet: T3 Code or Orca runs it, so it may have written elsewhere first.
    // Not Claude Code: T3 Code's writes as its T3 thread, the owner already.
    if (inApp(own) && own.agent !== "claude-code" && own.agent === host && owner.host !== host && !store.hasCoordinatorSwitch(threadId)) return false;
    const first = store.firstThreadsBySession().get(session);
    const onlyHere = !first || first.id === threadId;
    // The person cancelled it before it took the chat: what it still writes (T3 Code and Orca run on) never takes it.
    // There it writes under a session of its own: known by the note it answers, else as a newcomer no other start explains.
    const cancelled = store.coordinatorCancelled(threadId);
    if (cancelled.some((m) => m.id === reply_to || m.to?.session === session || launch.appWriterOf(m.id) === session || (inApp(m.launch) && m.launch?.agent === host && onlyHere && !inApp(own) && !inApp(store.coordinatorSwitchWaiting(threadId)?.launch)))) return true;
    if (store.coordinatorSwitchWaiting(threadId)?.to?.session === session) return false;
    if (inApp(own)) {
      // The chat's own agent writes under a session of its own there: until it has written, or answers its switch, a newcomer may be it.
      const heard = !store.coordinatorSwitchWaiting(threadId) && store.threadsWrittenBy(owner.host ?? "", owner.session).has(threadId);
      const answersSwitch = !!reply_to && reply_to === store.coordinatorSwitchOf(threadId)?.id;
      if (onlyHere && (!heard || answersSwitch)) return false;
      // Its T3 thread went on with another agent (Codex to Claude, or back).
      const t3Thread = inboxLaunchInT3(own) ? own.session_ref : null;
      const t3Home = t3Thread ? t3TurnsHomeOf(agentEnvironment) : null;
      if (t3Thread && (session === t3Thread || (t3Home && t3ThreadRuns(t3Home, t3Thread, session)))) return false;
    }
    return thereInThread(live, launch, threadId).askerLive(owner.session);
  });
  // Stop coordinator while a new agent starts: that start is cancelled (inbox-coordinator-switch.ts `settle`).
  const unsubscribeCoordinatorSwitch = coordinators.subscribe(() => coordinatorSwitch?.changed());
  const coordinatorChatNames = new Map<string, string | null>();
  const unsubscribeCoordinatorWatch = store.subscribe((line) => {
    // Fold a promotion when the goal lands, even if the agent is asleep. A watch note is not a goal.
    if (line.kind === "message" && line.record.id !== line.record.thread_id && isInboxPersonSend(line.record) && coordinatorOn()) {
      const chat = coordinators.chat(line.record.thread_id);
      const coordinator = chat && coordinators.get(chat.id);
      if (coordinator?.welcome === "pending" && line.record.created_at >= coordinator.created_at)
        coordinators.setSettings(coordinator.id, {}, { welcome: "done" });
    }
    // A coordinator with no name of its own goes by its chat's thread name: the windows read it again when that moved.
    if (line.kind === "message" && line.record.id === line.record.thread_id && coordinatorOn() && coordinators.chat(line.record.id)?.name === null) {
      const name = line.record.thread_name ?? null;
      if (coordinatorChatNames.get(line.record.id) !== name) {
        coordinatorChatNames.set(line.record.id, name);
        for (const listener of heldStoppedListeners) listener();
      }
    }
    coordinatorWatch?.changed();
    coordinatorMadeNotes?.changed();
    coordinatorSwitch?.changed();
  });
  // A switch an Inbox restart cut off between the chat's move and its settling.
  coordinatorSwitch.changed();
  const shipRoutes = createInboxShipRoutes({
    ships,
    watch: shipWatch,
    serverSession,
    json,
    readBody: (req) => readBody(req),
    // A PR this Inbox's list has, else one read of it: a linked machine's window ships here a PR its own list has.
    findPull: async (key) => {
      if (!pulls.find(key)) await findPulls([key], (await pullProjects()).wanted);
      const ref = pulls.find(key) || linkReads.get(key) ? null : inboxPullRefOfKey(key);
      const read = ref ? await readUnlistedPull(ref) : null;
      if (read) linkReads.set(key, read);
      return pulls.find(key) ?? linkReads.get(key) ?? null;
    },
    repoProjects: async () => Object.fromEntries((await pullProjects()).projectsByRepo),
    threadProject: (threadId) => pullLinkStore.threadProject(threadId),
    threadAgent: (threadId) => {
      const agent = threadAgent(pullLinkStore, threadId);
      return agent ? { host: agent.host, session: agent.session, name: agent.name } : null;
    },
    guard: (req, write, body) => {
      if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
        return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
      }
      if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
      if (write && !pullWriteFromWindow(req)) return json(INBOX_MACHINE_PULL_WINDOW_ONLY_BODY, 403);
      if (write && body && checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
      return null;
    },
    // The person's reply to the chosen agent in the thread, as the reply route sends one: a live session it names, or
    // a new session started for it (Ship is the person's own choice, so a live agent already there never refuses it).
    sendInstruction: async ({ threadId, to, words, idempotencyKey }) => {
      const ids = store.threadMessageIds(threadId);
      const answered = [...ids].reverse().map((id) => store.message(id)).find((m) => m?.author.kind === "agent") ?? store.message(threadId);
      if (!answered) throw new InboxError("thread_not_found", "That thread isn't in this Inbox.");
      if ("launch" in to) {
        if (!launch.enabled()) throw new InboxError("launch_off", "Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
        const target = launch.target(to);
        if (!target) throw new InboxError("launch_off", "That agent can't be started here.");
        const prepared = await launch.prepare(target, { name: null, body: words, resolveProject });
        let result: ReturnType<typeof store.sendReply>;
        try {
          result = store.sendReply(answered.id, { words, to: prepared.to, launch: prepared.launch, took_over: true, questions: [], idempotency_key: idempotencyKey } as never);
        } catch (error) {
          launch.abandon(prepared.launch, prepared.project);
          throw error;
        }
        if (result.replayed) launch.abandon(prepared.launch, prepared.project);
        else launch.begin(result.reply);
        // The new session's placeholder: the session its launch starts is read from the reply (inbox-ship-agent.ts).
        return { agent: { host: prepared.to.host, session: prepared.to.session, name: INBOX_HOST_NAMES[to.launch.agent] ?? to.launch.agent }, message_id: result.reply.id };
      }
      const target = live.replyTarget(threadId, to);
      if (!target) throw new InboxError("session_not_live", "That agent isn't running any more. Pick another.");
      const sent = store.sendReply(answered.id, { words, to: target, questions: [], idempotency_key: idempotencyKey } as never);
      const agent = threadAgent(pullLinkStore, threadId);
      return { agent: { host: target.host, session: target.session, name: agent?.session === target.session ? agent.name : (INBOX_HOST_NAMES[target.host] ?? target.host) }, message_id: sent.reply.id };
    },
    fromMachine: (req) => {
      const door = fromDeviceDoor.get(req);
      const from = door?.platform === MACHINE_PLATFORM ? machines?.machineOfDevice(door.device_id) : null;
      return from ? { id: from.machine, name: from.name ?? null } : null;
    },
  });
  const pullRiskAutoPick = { launch, lastReviewAgent: () => lastStartedReviewAgent(store, [...[...pullOwners.all().values()].map((owner) => owner.thread_id), ...pullOwners.started().keys()]) };
  const pullRiskAutoAgentWords = async (on: boolean): Promise<Pick<InboxPullRiskAnswer, "auto_agent" | "auto_agent_unavailable">> => {
    if (!on) return { auto_agent: null };
    const configured = (loadConfig().inboxPullRisk as { auto?: { agent?: unknown } } | undefined)?.auto?.agent;
    const picked = await pullRiskAutoAgent(pullRiskAutoPick, typeof configured === "string" && configured.trim() ? configured.trim() : null);
    if (picked && "unavailable" in picked) return { auto_agent: null, auto_agent_unavailable: picked.unavailable };
    return { auto_agent: picked ? { agent: picked.agent, name: picked.name } : null };
  };
  pullRiskAuto = createPullRiskAuto({
    dataDir,
    settings: () => (codeReviewOn() ? inboxPullRiskAutoOf((loadConfig().inboxPullRisk as { auto?: unknown } | undefined)?.auto) : null),
    listed: () => pullRisk.listed(),
    covered: () => pullRisk.covered(),
    pullOf: (key) => pulls.find(key),
    stackOf: (key) => pulls.stack(key),
    levelOf: (pull) => pullRisk.levelOf(pull),
    hasThread: async (pull) => machines?.pullLinkedThere(pull.key) === true || !!linkInboxPulls([pull], pullLinkStore, new Map([[`${pull.host}/${pull.repo}`.toLowerCase(), await pullRepoProjects(pull)]]), pullOwnersNow())[pull.key],
    settled: (run) => pullRiskAutoSettled(pullLinkStore, run),
    repoHidden: (repo) => pullHidden.hasRepo(repo),
    start: pullRiskAutoStart({
      ...pullRiskAutoPick,
      store,
      resolveProject,
      projectOf: async ({ stack }) => (await pullRepoProjects(stack))[0] ?? null,
      skillsBlock: (names) => inboxSkillsBlockFor(names, { codeReview: codeReviewOn(), routines: scheduledCap.on(), diagrams: chapterDiagramsOn(), swarm: swarmOn() }),
      own: (layers, threadId, made) => {
        const keys = layers.map((layer) => layer.key);
        const theirs = layers.every((layer) => !layer.mine);
        pullOwners.set(keys, threadId, { ask: made, theirs });
        couplePulls(keys, threadId);
      },
    }),
  });
  /**
   * A thread started from a PR's page that the window never tied (a list found it by its first message,
   * `linkInboxPulls`): kept as the PR's owner now, as the tie would have, with the same coupling (`theirs`, the
   * thread's PR list, `pull_keys`), so its reviews follow that PR's rules (no verdict on a teammate's PR).
   */
  const adoptStartedThreads = (listed: readonly InboxPull[], links: Readonly<Record<string, InboxPullLink>>, owners: ReadonlyMap<string, unknown>) => {
    const byThread = new Map<string, InboxPull[]>();
    for (const pull of listed) {
      const link = links[pull.key];
      if (!link || link.via !== "owner" || link.ask !== "thread" || owners.has(pull.key)) continue;
      byThread.set(link.thread_id, [...(byThread.get(link.thread_id) ?? []), pull]);
    }
    for (const [threadId, found] of byThread) {
      const keys = found.map((pull) => pull.key);
      pullOwners.set(keys, threadId, { ask: "thread", theirs: found.every((pull) => !pull.mine) });
      couplePulls(keys, threadId);
    }
  };
  // A reply sent to a new session in place of the one that ended (packages/server/inbox-reply-launch.ts).
  const replyLaunch = createInboxReplyLaunch({
    store, launch, live, resolveProject,
    opens: async (threadId) => {
      const c = coordinatorOn() ? coordinators.list().find((one) => !one.ended_at && one.thread_id === threadId) : null;
      return c ? ((await settleCoordinatorFolders(c.id)) ?? []) : [];
    },
    orcaChatOf: (session) => orcaWake.chatOf(session) });
  const replyStarts = createInboxReplyStarts({ store, launch, resolveProject });
  // A Combine's files copied from a linked computer wait as uploads until its new thread is here (inbox-combine-across.ts).
  let combineUploads: () => string[] = () => [];
  let assistantUploads: () => string[] = () => [];
  const compose = createInboxCompose({
    beforeMove: (message, earlier, from) => farTakeBack.beforeMove(message, earlier, from),
    coordinatorWorkers: () => coordinators.workerSessions(store),
    coordinator: {
      on: coordinatorOn,
      make: coordinatorRoutes.make,
      byChat: (id) => coordinators.list().find((c) => !c.ended_at && c.thread_id === id),
    },
    // So do an agent's files held with its answer for a linked computer (inbox-outbox-files.ts), read from the outbox's
    // own files, so the first sweep at start, before the linked machines are made, keeps them too.
    // And a message waiting on the Inbox assistant keeps its files until it is written somewhere (the draft it came from is gone).
    keepUploads: () => [...combineUploads(), ...assistantUploads(), ...later.uploads()],
    keepUploadFiles: () => [outboxHeldUploadFiles(dataDir), unreadUploadFiles(store.dir)],
    store,
    serverSession,
    live,
    // New message's Ship it (inbox-ship-it.ts): the thread starts shipping.
    shipIt: { started: (message) => shipIt.started(message) },
    // Swarm: New message's other agents, resolved as a reply's tags (this computer's and a linked one's).
    severalAgents: () => (swarmOn() ? swarmTargets : null),
    newAgents: () => (swarmOn() ? replyStarts : null),
    offered: () => tagsRoute.offered(),
    resolveProject,
    readBody: (req) => readBody(req),
    json,
    boardOn,
    ownStarts,
    onReviewStart: (threadId, review, where) => {
      const start = codeReviewOn() ? inboxReviewStartOf(review, where) : null;
      if (!start) return;
      // Whose PR it is comes from what the Inbox read itself (the list, or the link's read just before Start), never the window's word.
      const read = start.pull && (pulls.find(start.pull.key) ?? linkReads.get(start.pull.key));
      const started = start.pull ? { ...start, pull: { ...start.pull, mine: read?.mine === true } } : start;
      pullOwners.start(threadId, started);
      // A link's PR belongs to this thread from now on, on the list or not: only its own state is read, while its row is listed.
      // A link's ask is never `comments` (local only, inboxReviewStartOf): narrowed for the type.
      if (started.pull) pullOwners.set([started.pull.key], threadId, { ask: started.ask === "comments" ? null : started.ask, theirs: !started.pull.mine });
      if (started.pull) couplePulls([started.pull.key], threadId);
    },
    launch,
    machine: () => machines.selfId,
    places: (sessions) => rex.places(rexHints(sessions)),
    onDraftsChange: () => {
      tellDraft(null);
    },
    farReplies: async (inbox) => (await machines.replyDraftRows()).filter((row) => !row.machine || machines.inInbox(inbox, row.machine, row.thread_id)),
    heldSend: (key) => machines.heldWrite(key),
    onSent: noteSend,
    background: () => launch.ephemeralSessions("assistant"),
    readsNow: (host, session) => host === INBOX_CODEX_HOST && launch.inBackground(session),
  });
  // The Inbox assistant (inbox-assistant-wire.ts): a message still waiting on it from before this start goes to the person,
  // its files kept from the sweep below until it is written; its runs a restart left going are stopped.
  void launch.stopKeptAssistantRuns();
  const assistant = wireInboxAssistant({
    dataDir,
    on: assistantOn,
    store,
    compose,
    launch,
    resolveProject,
    wake: (session, command) => superThreads?.curateWakes.enqueue("assistant", session, command),
    // As a normal reply's: a running agent, or a launched one a reply starts again.
    reaches: (threadId, session) => thereInThread(live, launch, threadId).askerLive(session),
    draftsChanged: () => {
      tellDraft(null);
    },
  });
  assistantUploads = () => assistant.pendingUploads();
  assistant.recover();
  const liveReview = createInboxLiveReview({
    store,
    serverSession,
    live,
    resolveProject,
    findProjects,
    readBody: (req) => readBody(req),
    json,
    dataDir,
    reviewCommand: () => options.liveReviewCommand ?? (binaryPath ? [binaryPath] : [process.execPath, join(import.meta.dir, "..", "..", "apps", "hook", "server", "index.ts")]),
  });
  // Reply drafts: the words typed in a thread's reply box, kept per thread (packages/server/inbox-reply-drafts.ts).
  const replyDrafts = createInboxReplyDrafts({
    store,
    serverSession,
    // A page an earlier run of this data folder served keeps saving reply drafts (a compare-and-set): typing is never lost.
    follows,
    readBody: (req) => readBody(req),
    json,
    onChange: (threadId) => {
      tellDraft(threadId);
    },
    // A draft changed or dropped is the person's doing in the thread ("Recent activity", acted.ts); a save of the same draft is not.
    onEdited: (threadId) => acted.note(threadId),
  });
  const commentDrafts = createInboxCommentDrafts({ store, serverSession, readBody: (req) => readBody(req), json, onSaved: (threadId) => acted.note(threadId), linked: (machine) => machines.nameOf(machine) !== null });
  // A film played: "Recent activity"'s one write of its own (inbox-acted.ts).
  const actedRoute = createInboxActedRoute({ acted, serverSession, readBody: (req) => readBody(req), json });
  // Reviews' Add to docket (inbox-pull-docket.ts): kept on this machine, as Hide is.
  const pullDocketRoute = createInboxPullDocketRoute({ docket: pullDocket, serverSession, codeReviewOn: () => codeReviewOn(), readBody: (req) => readBody(req), json });
  // Reviews' Mark reviewed (inbox-pull-reviewed.ts): stamped with the commit the window showed; this machine's head only when it sent none.
  const pullReviewedRoute = createInboxPullReviewedRoute({ reviewed: pullReviewed, serverSession, codeReviewOn: () => codeReviewOn(), headOf: (key) => pulls.find(key)?.head_sha ?? pulls.readHead(key), readBody: (req) => readBody(req), json });
  // Send later (inbox-later.ts): at its time the Send the window would have made, answered by this server itself.
  const laterListeners = new Set<() => void>();
  const laterInboxOf = ({ thread_id, request }: InboxLater) => {
    if (thread_id) return store.inboxes.inboxOf(thread_id);
    if (isInboxBoxId(request.inbox)) return store.inboxes.means(request.inbox);
    const session = (request.to as { session?: unknown } | null | undefined)?.session;
    return store.inboxes.lookIn(typeof session === "string" ? session : null)[0]!;
  };
  const laterRowsDeps: InboxLaterRowsDeps = {
    inboxOf: (record) => (store.inboxes.said() ? laterInboxOf(record) : null),
    project: (id) => {
      const project = store.project(store.canonicalProjectId(id));
      return project ? { id: project.id, name: project.display_name ?? project.name } : null;
    },
    projectOfSession: (session) => store.listRows({ inbox: "all", session })[0]?.project ?? null,
  };
  const later = createInboxLater({
    dir: store.dir,
    send: async (path, body) => {
      const origin = new URL(baseUrl || `http://127.0.0.1:${port}`).origin;
      const headers = { origin, host: new URL(origin).host, "sec-fetch-site": "same-origin", "content-type": "application/json" };
      const res = await handle(new Request(new URL(path, origin), { method: "POST", headers, body: JSON.stringify({ ...body, serverSession }) }), "local");
      return { status: res.status, body: ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
    },
    threadState: (threadId) => {
      const thread = store.thread(threadId);
      return !thread ? "gone" : thread.resolved_at ? "archived" : "open";
    },
    threadOf: (messageId) => store.message(messageId)?.thread_id ?? null,
    inboxOf: laterInboxOf,
    shown: (inbox) => store.inboxes.shown(inbox),
    putBack: (record) => {
      const draft = laterPutBack(store, record, undefined, (id) => store.project(id));
      if (record.kind === "reply" && record.thread_id) tellDraft(record.thread_id);
      return draft;
    },
    facts: (record) => inboxLaterFacts(record, laterRowsDeps, (id) => readInboxUpload(store.dir, id)),
    changed: () => {
      for (const listener of laterListeners) listener();
      // A waiting New message is a row of the list (inbox-later-rows.ts): windows and linked machines read it again, as for a snooze.
      for (const listener of snoozeListeners) listener();
    },
    log: (line) => process.stderr.write(`${line}\n`),
  });
  const laterListRows = () => inboxLaterListRows(later.records(), laterRowsDeps);
  const farTakeBack = createFarTakeBack({
    store,
    online: (machine) => (machines.linkedIds().includes(machine) ? machines.isOnline(machine) : null),
    marks: (machine) => machines.peerLinks().find((peer) => peer.id === machine)?.list?.marks ?? null,
    justLinked: (machine) => machines.justLinked(machine),
    goOver: (machine) => machines.goOver(machine),
    nameOf: (machine) => machines.nameOf(machine) ?? null,
    hold: (machine, route, body, thread, waitMs, own) => machines.holdWrite(machine, route, body, thread, waitMs, own),
    held: (key) => machines.heldWrite(key),
    allHeld: () => machines.linkedIds().flatMap((machine) => machines.heldWrites(machine)),
    cancel: (key) => machines.cancelHeld(key),
    commandFor: farCommandOf,
    movedOff: (reply, session) => farTags.movedOff(reply, session),
  });
  const takeBack = createInboxTakeBack({ store, first: async (message) => {
    await standIns.beforeTakeBack(message);
    const undo = await farTakeBack.before(message);
    try {
      const starts = await replyStarts.callOff(message.id);
      return () => (starts(), undo());
    } catch (error) {
      undo();
      throw error;
    }
  }, serverSession, readBody: (req) => readBody(req), json });
  // The saved line's Resume: a reply saved for an ended session brings that same session back (inbox-resume-saved.ts).
  const resumeSaved = createInboxResumeSaved({ store, launch, live, resolveProject, serverSession, readBody: (req) => readBody(req), json });
  // A started session's launch by its Inbox id. Asked for every row of a list: gone over again only when a launch changed.
  let antigravityLaunchBy = { at: -1, by: new Map<string, InboxLaunchRecord>() };
  const antigravityLaunchOf = (session: string): InboxLaunchRecord | undefined => {
    if (antigravityLaunchBy.at !== store.launchesVersion()) antigravityLaunchBy = { at: store.launchesVersion(), by: new Map(antigravityLaunches().flatMap((m) => (m.to ? [[m.to.session, m.launch!] as const] : []))) };
    return antigravityLaunchBy.by.get(session);
  };
  const antigravitySide = createAntigravitySide({
    dir: store.dir,
    environment: agentEnvironment,
    loginEnv: process.platform === "win32" ? async () => launchPlainEnv(launchOwnEnv(), [], "win32") : loginEnv,
    conversationOf: (session) => antigravityLaunchOf(session)?.session_ref ?? session,
  });
  // Ask AI: the conversation a thread keeps with its agent (packages/server/inbox-ask.ts).
  const ask = createInboxAsk({
    store,
    serverSession,
    readBody: (req) => readBody(req),
    json,
    onChange: (threadId) => {
      for (const listener of askListeners) listener(threadId);
    },
    // A question the person asked is their doing in the thread ("Recent activity", acted.ts).
    onAsked: (threadId) => acted.note(threadId),
    token,
    askerOf: (session, host) => live.askerOf(session, host),
    ended: (session) => store.hasWakingMessage(session) && !live.askerLive(session),
    connected: (session) => live.connectionOf(session) !== null,
    side: {
      answers: antigravitySide.answers,
      bridge: (session, turn) =>
        antigravitySide.bridge(session, () => {
          const { threadId, turnId } = turn();
          const turns = readInboxAsk(store.dir, threadId)?.turns ?? [];
          const at = turns.findIndex((one) => one.id === turnId);
          return { folder: antigravityLaunchOf(session)?.folder ?? live.workFolderOf(session), earlier: turns.slice(0, at < 0 ? turns.length : at).filter((one) => one.host === INBOX_ANTIGRAVITY_HOST) };
        }),
    },
    // A linked machine's window, through the door (mark `side-chat`): the person's own window there.
    linkedWindow: (req) => ((door) => door?.platform === MACHINE_PLATFORM && door.window)(fromDeviceDoor.get(req)),
    ...(options.askTimes ? { times: options.askTimes } : {}),
  });
  askRecheck = () => ask.recheck();
  // Pins: threads pinned to the window's sidebar (packages/server/inbox-pins.ts). A deletion's prune tells the windows too.
  const pins = createInboxPins({ store, serverSession, readBody: (req) => readBody(req), json });
  // The person's Add to Priority and Remove from Priority (packages/server/inbox-priority.ts).
  const donePress = createInboxDone({ store, serverSession, readBody: (req) => readBody(req), json, scheduleSetAside });
  const priority = createInboxPriority({ store, serverSession, readBody: (req) => readBody(req), json, byOf: (req, body) => lineByOf(req, body) });
  // Tags on threads (packages/server/inbox-thread-tags.ts).
  const threadTags = createInboxThreadTags({ store, serverSession, readBody: (req) => readBody(req), json });
  const projectTagsRoute = createInboxProjectTagsRoute({ tags: projectTags, serverSession, readBody: (req) => readBody(req), json });
  const boardColumnsRoute = createInboxBoardColumnsRoute({ columns: boardColumns, serverSession, readBody: (req) => readBody(req), json, onChanged: () => { for (const listener of boardColumnListeners) listener(); } });
  // Pinned artifacts and the Artifacts wall (packages/server/inbox-artifact-pins.ts).
  // Across linked machines with `?machines=1` (inbox-artifacts-merged.ts); `machines` is made further down.
  const farArtifacts = { inboxAsk: (machine: string, inbox: InboxScope) => machines.inboxAsk(machine, inbox), inInbox: (inbox: InboxScope, machine: string, id: string) => machines.inInbox(inbox, machine, id), pinLists: () => machines.artifactPins.pinLists(), walls: (searchOf: (machine: string) => string | null, mark?: string) => machines.artifactPins.walls(searchOf, mark) };
  const artifactPins = createInboxArtifactPins({ store, serverSession, readBody: (req) => readBody(req), json, machines: farArtifacts, marks: artifactMarkBook });
  const artifactMarks = createInboxArtifactMarks({ book: artifactMarkBook, inboxes: store.inboxes, serverSession, readBody: (req) => readBody(req), json, fromLinkedWindow: (req) => fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM && fromDeviceDoor.get(req)?.window === true });
  // Icon sets for agents' icons ("Sets": built in, or fetched into the data folder on one click; inbox-icon-sets.ts).
  const builtInIconSets = createBuiltInIconSets();
  const iconSetFetcher = createIconSetFetcher({ dir: join(inboxDir(dataDir), INBOX_ICON_SETS_DIR), pointer: iconSetsPointer(), builtIn: builtInIconSets.ids });
  // A download a stop cut short goes on (only one the person started; nothing is asked otherwise).
  iconSetFetcher.resume();
  // Agent icons' faces (packages/server/inbox-agent-faces.ts).
  // "Animate it": an agent hands an animated picture back for the one icon it was asked about (inbox-icon-animate.ts).
  const iconAnimate = createInboxIconAnimate({
    inboxDir: inboxDir(dataDir),
    icons: agentIconFiles,
    faces: agentFacesFile,
    serverSession,
    readBody: (req) => readBody(req),
    json,
    touch: () => void agentFacesFile.touch(),
    setIconKept: async (set, icon) => (builtInIconSets.ids.has(set) ? !!(await builtInIconSets.read(set, icon)) : !!iconSetFetcher.read(set, icon)),
    // A project's icon too (Set icon… → Sets, inbox-project-faces.ts); its change reads as a tags change does.
    projects: { has: (id) => !!store.project(id), look: (id) => projectPictures.look(id), setLook: (id, look) => projectPictures.setLook(id, look), changed: () => projectIconChanged() },
  });
  const agentIcons = createInboxAgentIcons({
    icons: agentIconFiles,
    faces: agentFacesFile,
    serverSession,
    readBody: (req) => readBody(req),
    json,
    kept: () => new Set([...iconAnimate.kept(), ...projectPictures.faces()]),
  });
  /** The pictures a project's icon draws from (inbox-project-faces.ts): the agents' pictures and the sets' icons. */
  const projectFaceSources: ProjectFaceSources = { icons: agentIconFiles, setIcon: (set, icon) => (builtInIconSets.ids.has(set) ? builtInIconSets.read(set, icon) : iconSetFetcher.read(set, icon)) };
  /** A project's icon changed outside a window's own write (an agent's hand-back): every window and linked machine reads the projects again, as for its tags. */
  const projectIconChanged = () => {
    for (const listener of threadTagListeners) listener();
  };
  const agentFaces = createInboxAgentFaces({ file: agentFacesFile, serverSession, readBody: (req) => readBody(req), json, icons: () => agentIconFiles.list() });
  const iconSets = createInboxIconSets({ builtIn: builtInIconSets, fetcher: iconSetFetcher, serverSession, readBody: (req) => readBody(req), json });
  // Snoozes: threads out of the list until a time (packages/server/inbox-snooze.ts).
  const snoozes = createInboxSnoozes({
    store,
    serverSession,
    readBody: (req) => readBody(req),
    json,
    tell: () => {
      for (const listener of snoozeListeners) listener();
    },
  });
  // Live HTML embeds (approval "inbox-inline-html"): the documents the window frames for a message's ```html fences (inbox-embeds.ts).
  const embeds = createInboxEmbeds({ readBody: (req) => readBody(req), json, actionsOn: viewsOn });
  const artifactActions = createInboxArtifactActions({
    on: viewsOn,
    store,
    serverSession,
    json,
    readBody: (req) => readBody(req),
    personsPress: (req, body) => {
      const door = fromDeviceDoor.get(req);
      return door ? door.platform !== MACHINE_PLATFORM || door.window : isWindowRequest(req, body, serverSession);
    },
  });
  // The same block while the person comments on it: the window's own build of its page, under the same policy.
  const embedPages = createInboxEmbedPages({ readBody: (req) => readBody(req), json });
  // Attached HTML pages ("Pages only"): the documents the window frames for an attached page, under their own policy (inbox-pages.ts).
  const attachedPages = createInboxPages({ readBody: (req) => readBody(req), json });
  // The sidebar's Feedback dialog: forwards what the person typed to the feedback Worker (inbox-feedback.ts),
  // with the names of the agents that wrote here (names only, read at each Send).
  const feedback = createInboxFeedback({ version, json, store, ...(options.feedbackUrl ? { url: () => options.feedbackUrl! } : {}) });
  const stopPinEvents = store.onPinsChange(() => {
    for (const listener of pinListeners) listener();
  });
  // A deletion writes no record either: the other windows and the linked machines (an older one too) read the list again
  // on the same frame, so a deleted thread's row leaves them.
  const stopDeletionEvents = store.onDeletion(() => {
    indexSaves.stale();
    for (const listener of pinListeners) listener();
  });
  const stopPriorityEvents = store.onPriorityChange(() => {
    for (const listener of priorityListeners) listener();
  });
  const stopThreadTagEvents = store.onThreadTagsChange(() => {
    for (const listener of threadTagListeners) listener();
  });
  // A project's tags changed: the same `event: tags`, so windows and linked machines read the list again.
  const stopProjectTagEvents = projectTags.onChange(() => {
    for (const listener of threadTagListeners) listener();
  });
  const stopArtifactPinEvents = store.onArtifactPinsChange(() => {
    for (const listener of artifactPinListeners) listener();
  });
  // Key, archive and trash tell windows as a pin does: they read the artifacts again.
  artifactMarkBook.onChange(() => {
    for (const listener of artifactPinListeners) listener();
  });
  // The trash timer runs with the sweep, never at start: by then every record that names a blob has been read.
  const uploadSweep = setInterval(() => {
    void compose.sweep();
    syncSection("timer:upload-sweep:artifact-marks", () => artifactMarks.timer());
  }, INBOX_UPLOAD_SWEEP_MS);
  (uploadSweep as { unref?: () => void }).unref?.();

  let stopRequested = false;
  /** Stop and start again on the binary on disk: the window's Restart, or a linked machine's Update once its install is in. False: this Inbox cannot. */
  const requestRestart = (): boolean => {
    if (!options.onRestartRequested) return false;
    if (!stopRequested) {
      stopRequested = true;
      setTimeout(() => {
        stop();
        options.onRestartRequested?.();
      }, 50);
    }
    return true;
  };
  let server: ReturnType<typeof Bun.serve>;
  let attachmentRoutes: ReturnType<typeof createInboxAttachmentRoutes>;
  // The device door: always made (linked machines use it with Phones off); with Phones off it serves machines only,
  // and pairing a phone, the Wi-Fi listener, the relay and the phone routes do not exist.
  let phones: ReturnType<typeof createInboxDevices> | null = null;
  // Linked machines (inbox-machines.ts): made with the door, once the port is known.
  let machines: InboxMachines;
  let relay: ReturnType<typeof createInboxRelay> | null = null, phoneLinked: InboxPhoneLinked | null = null;
  let cfAccess: InboxCfAccess | null = null;
  let cfRoutes: ReturnType<typeof createCfAccessRoutes> | null = null;
  const fromCfDoor = new WeakSet<Request>();
  /**
   * Where the person wrote a message, told from this request (inbox-sent-from.ts): `here` for this computer's own
   * window (its marks are in `body`, `isWindowRequest`), null when not known (a program's call, among others).
   */
  const sentFromOf = (req: Request, via: RequestVia, body?: Record<string, unknown>): InboxSentFrom | null => {
    const door = fromDeviceDoor.get(req);
    // The name this Inbox shows for a linked computer, else (missing or empty) its device's name: inbox-sent-from.ts picks.
    const machineName = door?.platform === MACHINE_PLATFORM ? (machines?.machineOfDevice(door.device_id)?.name ?? null) : null;
    return inboxRequestSentFrom({
      via,
      ownNode: fromOwnTailnetNode.has(req),
      cloudflare: fromCfDoor.has(req),
      window: !door && body !== undefined && isWindowRequest(req, body, serverSession),
      door: door ? { platform: door.platform, machineName, deviceName: door.name, place: door.place ?? null } : null,
    });
  };

  /**
   * A thread change an agent asked for by command (`plannotator inbox threads`, its `by`), in the Inbox's log: these
   * keep no author of their own (rename, archive, read and delete record theirs where they are written).
   */
  const COMMAND_LOGGED = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/(pin|priority|tags|snooze|mark-unread|remove-agent|remove-agent\/undo)$/;
  /** The routes `plannotator inbox` commands write (here, or through the forward to a linked computer) that a bare call reaches, after `/api/inbox/` (not a route pattern of its own). */
  const AGENT_UNLESS_PRESSED = /^(?:m\/[^/]+\/)?(?:agent-faces|projects\/[^/]+\/(?:picture|tags)|initiatives(?:\/[^/]+)?|messages\/[^/]+\/to|combine(?:\/cmb_[^/]+\/(?:cancel|undo))?|tidy|artifact-pins|settings\/storage\/old-archived\/delete|cards\/crd_[^/]+|cloud-moves\/[^/]+\/(?:move|move-cancel|bring-back))$/;
  /** (Matched after `/api/inbox/`.) The other changes a command makes that keep no author of their own: an agent's name or face, a project's icon or tags, a tag's rename, delete or restore, a message sent on, an agent's Delete. */
  const COMMAND_LOGGED_MORE = /^(?:(agent-faces|artifact-pins|open-in\/file\/attach|combine|tidy|settings\/storage\/old-archived\/delete)|(?:projects|initiatives|messages|launch|scheduled|cloud-moves|cloud-agents)\/([A-Za-z0-9_.-]+)(?:\/(picture|tags|to|delete|stop|restore|move|move-cancel|bring-back|test))?)$/;
  const logCommandWrite = (req: Request, body: Record<string, unknown>) => {
    const path = new URL(req.url).pathname;
    const more = req.method === "POST" && body.by && path.startsWith("/api/inbox/") ? COMMAND_LOGGED_MORE.exec(path.slice("/api/inbox/".length)) : null;
    const moreBy = more ? lineByOf(req, body) : undefined;
    if (more && moreBy) process.stderr.write(`Inbox: ${path.slice("/api/inbox/".length)} by ${JSON.stringify(moreBy)}\n`);
    const match = req.method === "POST" ? COMMAND_LOGGED.exec(path) : null;
    const by = match ? lineByOf(req, body) : undefined;
    if (match && by) process.stderr.write(`Inbox: thread ${match[1]} ${match[2]} ${JSON.stringify({ ...body, by: undefined, idempotency_key: undefined, serverSession: undefined })} by ${JSON.stringify(by)}\n`);
  };

  /** Who made a project change (inbox-line-by.ts): the caller's words, and the computer this server knows it came from. A phone is the person. */
  const lineByOf = (req: Request, body: Record<string, unknown>) => {
    const door = fromDeviceDoor.get(req);
    if (door && door.platform !== MACHINE_PLATFORM) return undefined;
    return inboxLineByOf(body.by, door ? (machines?.machineOfDevice(door.device_id)?.name ?? door.name ?? "a linked computer") : (phones?.machineDoor.computerName() ?? null));
  };

  const readBody = async (req: Request): Promise<Record<string, unknown>> => {
    try {
      const value = await req.json();
      const body = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      // A bare call to a route a command uses, that is not a window's press (no `by`, no page): an agent's, never the
      // person's. It is named as "An agent" (inbox-command-by.ts), as a command's `by` is.
      if (req.method === "POST" && body.by === undefined && !fromDeviceDoor.has(req) && AGENT_UNLESS_PRESSED.test(new URL(req.url).pathname.replace(/^\/api\/inbox\//, "")) && !isWindowRequest(req, body, serverSession)) body.by = {};
      logCommandWrite(req, body);
      return body;
    } catch {
      throw new InboxError("validation_error", "body: expected a JSON object.");
    }
  };

  /** A route the tailnet never reaches: it would hand a tailnet peer this machine's agent surface, or widen the Inbox's exposure. */
  const localOnly = () =>
    json({ error: "This answers only on this computer, not over the tailnet.", code: "local_only" }, 403);

  /** A thread's canvas (inbox-canvas.ts): its routes, the agent's `plannotator inbox canvas` and its frames, all only while the canvas is on. */
  const canvas = createInboxCanvas({
    store,
    serverSession,
    json,
    readBody,
    sessionMismatch: (body) => (checkServerSession(body, serverSession) === "mismatch" ? json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409) : null),
    on: () => canvasCap.on(),
  });
  /**
   * A thread's PRs in the window (approval "inbox-pr-binding", inbox-thread-pulls.ts): the read, and the person's
   * add and remove from the popover.
   */
  const threadPullsRoute = createThreadPullsRoute({
    store,
    states: threadPullStates,
    serverSession,
    json,
    readBody,
    sessionMismatch: (body) => (checkServerSession(body, serverSession) === "mismatch" ? json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409) : null),
    projectHost: projectRepoHost,
    fromWindow: (req, body) => {
      const door = fromDeviceDoor.get(req);
      return door ? door.platform !== MACHINE_PLATFORM || door.window : isWindowRequest(req, body, serverSession);
    },
  });

  /** Running local sites shown in a thread through the live proxy (inbox-live.ts): this computer, and its owner over the tailnet. */
  const liveSites = createInboxLiveSites({
    store,
    serverSession,
    dataDir,
    readBody,
    json,
    errorResponse,
    localOnly,
    port: () => port,
    windowUrl: () => baseUrl,
    bridge: options.liveBridge ?? null,
    idleMs: options.liveIdleMs,
    fetchImpl: options.liveProbeFetch,
    webFraming: options.webPrototypeFraming,
    // The owner's phone over the tailnet: the prototype relay (inbox-live-relay.ts), mapped on first use.
    tailnet: {
      openRelay: (handlers) => tailscale.openRelay(handlers),
      windowOrigin: () => tailscale.windowOrigin(),
    },
  });

  /** Voice dictation (inbox-voice.ts): Settings → Voice, its one-time announcement and its routes. */
  // Settings → Agents' Codex account line: read from Codex when the page asks, never polled (inbox-codex-account.ts).
  // The same `codex` and Codex home a launch finds (the plain env launch uses), so the line is the account a launch runs as.
  const codexEnvironment = () => options.accounts?.codexEnvironment ?? createAgentEnvironmentFor({ platform: process.platform, homeDir: process.env.PLANNOTATOR_TEST_SANDBOX ? join(dataDir, "agents-home") : homedir(), env: launchOwnEnv() });
  const codexAccount = createInboxCodexAccount({
    environment: codexEnvironment,
    ready: () => launch.availableFor(INBOX_CODEX_HOST),
    dataDir,
    ...(options.voice?.extraClis ? { extraClis: options.voice.extraClis } : {}),
  });
  const readCodexUsage = async () => {
    const account = await codexAccount.read();
    launch.observeLimits("codex", shareReading("codex", codexRoom(account, codexAccount.readAt() ?? Date.now())));
    return account.state === "signed_in" ? { ...account, waiting_agents: launch.limitCount("codex") } : account;
  };
  const resetCodexUsage = async (seen: number) => {
    const result = await codexAccount.useReset(seen);
    const room = codexResetReading(result, Date.now());
    if (room?.windows.length) shareReading("codex", room);
    launch.observeLimits("codex", room);
    return result;
  };
  // OpenCode's usage (Settings → Agents, the Accounts overview): read with the env its model lists are read with.
  const openCodeUsage = createInboxOpenCodeUsage({ run: (hardLimitMs) => launch.usageRunFor("opencode", hardLimitMs) });
  /** Antigravity's (inbox-antigravity-usage.ts), by its own `agy usage`, from its launch host. */
  const antigravityUsage = createInboxAntigravityUsage({ run: (hardLimitMs) => launch.usageRunFor(INBOX_ANTIGRAVITY_HOST, hardLimitMs) });
  const refreshUsage = createUsageRefresh({
    claude: { readAt: () => claudeUsage.readAt(), read: () => claudeUsage.read({ keepMs: COORDINATOR_USAGE_OLD_MS }) },
    codex: { readAt: () => codexAccount.readAt(), read: () => codexAccount.read() },
    opencode: { readAt: () => openCodeUsage.readAt(), read: () => openCodeUsage.read() },
    antigravity: { readAt: () => antigravityUsage.readAt(), read: () => antigravityUsage.read() },
  });
  const voice = createInboxVoice({
    dataDir,
    environment: agentEnvironment,
    version,
    serverSession,
    usedBefore,
    decidesIntro: normalizeStableVersion(version) !== null,
    computerName: () => phones?.machineDoor.computerName() ?? "this computer",
    // It goes last: the sound dialog first, and the list dialog while it can show (due, and the five threads it waits
    // for: below that it is due but no page shows it, so it never holds voice back); and the line's day, load and
    // spacing (shared/inbox/reveals.ts).
    otherDialogDue: (load) => soundState().dialog_due || listIntroWaits() || !lineFree("spaced", load),
    lineStamp: (at, load) => lineStamp(at, true, load),
    json,
    readBody,
    ...options.voice,
  });

  voiceIntroOpen = () => voice.introOpen();

  /**
   * The Accounts page: this computer's Claude accounts, Main and one folder per added account, each read by Claude
   * Code itself (inbox-claude-usage.ts). A spec in a sandbox may name a fake `claude`'s folder (`accountsTestOptions`).
   */
  const forSpec = accountsTestOptions(process.env);
  // Claude's usage is read at every window's first list, so a test that named no `claude` of its own gets an empty
  // PATH: it never reaches the real one, or the person's login.
  const testedWithoutClaude = (!!process.env.PLANNOTATOR_TEST_SANDBOX || process.env.NODE_ENV === "test") && !options.agentEnvironment;
  const claudeDir = forSpec.claudeDir ?? (testedWithoutClaude ? "" : undefined);
  const accountsEnvironment =
    options.accounts?.environment ??
    (claudeDir !== undefined ? createAgentEnvironmentFor({ platform: process.platform, homeDir: agentEnvironment.homeDir, env: { HOME: agentEnvironment.homeDir, PATH: claudeDir } }) : agentEnvironment);
  /** Reading Claude's usage, and Add and Remove (inbox-claude-accounts.ts). */
  // The person's own: `claude` is also found where a launch finds it, past a short PATH (inbox-claude-cli.ts).
  // A test's own agent home only: never a login shell's folders, which are the person's.
  const claudeAlsoIn =
    !options.accounts?.environment && claudeDir === undefined
      ? { alsoIn: () => [...(process.env.PLANNOTATOR_TEST_SANDBOX || process.env.NODE_ENV === "test" ? [] : launch.loginPath()), ...claudeInstallFolders(accountsEnvironment.homeDir)] }
      : {};
  const claudeUsage = createClaudeUsage({ dataDir, cacheMs: forSpec.cacheMs, ...claudeAlsoIn, ...options.accounts, environment: accountsEnvironment });
  const claudeAccounts = createClaudeAccounts({ environment: accountsEnvironment, dataDir, ...claudeAlsoIn });
  /** Codex's accounts, the read too, as Claude's (inbox-codex-accounts.ts). */
  const codexAccounts = createCodexAccounts({ environment: codexEnvironment, main: { read: readCodexUsage }, dataDir, ...(options.voice?.extraClis ? { extraClis: options.voice.extraClis } : {}) });

  /** "Open in" for attachments: launches an app on this computer, so local only (never the tailnet, never the device door). */
  const openInLauncher = options.openInLauncher ?? systemOpenInLauncher();
  const openInRoute = createInboxOpenInRoute({
    store,
    serverSession,
    readBody,
    json,
    localOnly,
    launcher: openInLauncher,
    home: options.openInHome,
    doorOf: (req) => fromDeviceDoor.get(req) ?? null,
    codeReviewOn,
    // The PR page read the pull list first, which read each project's origin.
    repoRoots: (repo) =>
      store
        .allProjects()
        .filter((project) => {
          const origin = repos.get(project.root);
          return origin?.host && inboxPullRepoKey(origin.host, origin.display) === repo;
        })
        .map((project) => project.root),
    ...linkPulls,
  });

  // Run and Secret (`:::run`, `:::secret`; inbox-run-setup.ts): the person's press runs a command here, as them; a
  // secret's value goes to this computer's keychain (a sandboxed test Inbox: a file in its own folder, never a keychain).
  const runRoutes = createInboxRunSetup({
    store,
    serverSession,
    dataDir,
    sandbox: !!process.env.PLANNOTATOR_TEST_SANDBOX,
    readBody,
    json,
    readLoginEnv: process.platform === "win32" && !process.env.PLANNOTATOR_TEST_SANDBOX ? async () => launchPlainEnv(launchOwnEnv(), [], "win32") : loginEnv,
    door: (req) => fromDeviceDoor.get(req),
    computer: (viaDoor) => (viaDoor ? phones?.machineDoor.computerName() : null) ?? (process.platform === "darwin" ? "your Mac" : process.platform === "win32" ? "your PC" : "your computer"),
    displayFolder: (path) => displayPath(path, agentEnvironment) ?? path,
    openInLauncher,
    herdr,
    placeOf: (session) => (/^(?:herdr|terminal)$/.test(runsInNow()(session, null)?.in ?? "") ? live.saidPlaceOf(session) : null),
    changed: (messageIds) => {
      for (const listener of runStateListeners) listener(messageIds);
    },
  });

  const agentWorkOf = inboxAgentWork(store);

  // Tidy (packages/server/inbox-tidy.ts): the list header's and the Board's ⋮ menu.
  const tidy = createInboxTidy({
    store,
    serverSession,
    deliveryConnectionOf: (session) => live.deliveryConnectionOf(session),
    // The last idle transition, kept through a busy turn and the session's end (not the live idle_since).
    idleSince: (session) => live.lastIdleOf(session),
    mcpAgents: () => live.mcpAgents(),
    boardOn,
    // Thread steps (approval "inbox-thread-steps", part 5): a stale step in progress is a Tidy item only while the switch is on.
    stepsStale: () => {
      if (!stepsOn()) return null;
      const t = Date.now();
      return (record) => inboxStepsStale(record, live, t);
    },
    readBody,
    json,
    combineSuggestions: () => {
      // Runs on every list read, so it costs nothing without a duplicate: the repo cache as it stands (no git), and threads counted only for a pair.
      let threads: Map<string, number> | null = null;
      const threadsOf = (id: string) => {
        if (!threads) {
          threads = new Map();
          for (const row of store.listRows({ inbox: "all" })) threads.set(row.project.id, (threads.get(row.project.id) ?? 0) + 1);
        }
        return threads.get(id) ?? 0;
      };
      return combineSuggestions({
        projects: store.listProjects(),
        everyProject: store.allProjects(),
        repoOf: (root) => repos.peek(root),
        threads: threadsOf,
        sameProject: (a, b) => store.sameProject(a, b),
        // A folder above a repository (read from disk, no git): not a repository, the home folder or `/`.
        plainFolder: (root) => !existsSync(join(root, ".git")) && !isHomeOrRootFolder(root, projectRoots.home),
        holdsOtherWork: folderHoldsOtherWork,
        agentWork: agentWorkOf,
      });
    },
    combineLoading: () => !repoReadsBegun || repos.reading(),
    titleOf: (session) => live.labelOf(session) ?? live.titles()[session] ?? null,
    runtimeOf: live.runtimeOfSession,
  });

  // Combine (packages/server/inbox-combine.ts): picked threads, one agent writes a new thread, then they are archived.
  let combineFar: InboxCombineFar | undefined;
  const inboxesLinked = createInboxesLinked({
    store,
    tell: () => placesChanged(),
    intro: {
      shownAt: () => lineOfferSaved("inboxes")?.shownAt,
      shownThere: (shownAt) => saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, inboxes: { shownAt } } }),
    },
  });
  /** A thread, card or agent is in another Inbox, or the Inboxes changed: windows and linked computers read their lists again. */
  const placesChanged = () => {
    for (const listener of [...snoozeListeners, ...boardColumnListeners]) listener();
  };
  const pressedInWindow = (req: Request, body: Record<string, unknown>): boolean => ((door) => (door ? door.platform === MACHINE_PLATFORM && door.window : isWindowRequest(req, body, serverSession)))(fromDeviceDoor.get(req));
  const moveThreads = createInboxMove({ store, serverSession, readBody, json, fromWindow: personsWindow, changed: placesChanged });
  const agentHere = (session: string) => coordinatorAgents().find((agent) => agent.session === session);
  const agentTicks = createAgentInboxes({
    store,
    serverSession,
    readBody,
    json,
    fromWindow: pressedInWindow,
    seen: (session) => (agentHere(session)?.inboxes as InboxBoxId[] | undefined) ?? null,
    changed: placesChanged,
  });
  const agentJoins = createInboxJoin({
    store,
    readBody,
    json,
    fromDoor: (req) => fromDeviceDoor.has(req),
    projectAt: async (folder) => store.projectByRoot((await projectRoots.resolve(folder)).root)?.id ?? null,
    listed: (session) => !!agentHere(session),
    changed: placesChanged,
  });
  const combine = createInboxCombine({
    store,
    serverSession,
    reachFor: () => tidy.reachFor(),
    idleSince: (session) => live.lastIdleOf(session),
    titleOf: (session) => live.labelOf(session) ?? live.titles()[session] ?? null,
    runtimeOf: live.runtimeOfSession,
    readBody,
    json,
    // Picked threads on a linked machine (inbox-combine-far.ts): read there, archived there through the outbox.
    far: () => {
      if (!machines?.hasLinks()) return null;
      const linked = machines;
      return (combineFar ??= createInboxCombineFar({
        readThread: (ask) => linked.readThread(ask),
        rowOf: (threadId) => linked.rows().find((row) => row.thread_id === threadId) ?? null,
        hold: (machine, route, body, thread, waitMs, own) => linked.holdWrite(machine, route, body, thread, waitMs, own),
        heldWrite: (key) => linked.heldWrite(key),
        listedRows: (machine) => linked.listedRows(machine),
        cancelHeld: (key) => linked.cancelHeld(key),
        fetchFile: (args) => linked.fetchFile(args),
        online: (machine) => linked.machinesView().some((m) => m.id === machine && m.state === "online"),
      }));
    },
    // Every running agent here: the ones with a connection (New message's), and the ones reached at their next MCP call.
    liveSessions: () => [...live.allLive().filter((entry) => !entry.unlisted), ...live.mcpAgents().map((agent) => ({ session: agent.session, host: agent.host, root: store.project(agent.project_id ?? "")?.root ?? null }))],
    nameOf: (machine) => machines?.nameOf(machine) ?? "another computer",
    doorMachine: (req) => {
      const door = fromDeviceDoor.get(req);
      return door?.platform === MACHINE_PLATFORM ? (machines?.machineOfDevice(door.device_id)?.machine ?? null) : null;
    },
  });
  combineUploads = () => combine.uploads();
  // The first sweep, once everything that keeps an upload can say so. Nothing waits for it.
  const uploadsSwept = compose.sweep();

  /** The optional debug log (inbox-debug-log.ts): null, the default, changes nothing and writes nothing. */
  const debugLog = (options.debug ?? resolveInboxDebug(loadConfig(), process.env)) ? createInboxDebugLog(join(dataDir, "inbox")) : null;
  // Read only with the log on: from source, its table is built as it loads.
  const routeName = debugLog ? (await import("./inbox-route-names")).inboxRouteName : debugRoute;
  if (debugLog) t3Routes.note = (route) => debugLog.note("t3_route", { ...route });

  /**
   * The window: its page, with its scripts packed behind it (build/pack-inbox.ts, #2593) and answered under
   * `/assets/`, so the page loads its entry script up front and the rest (the guided and code review, the
   * diagram runtimes, the syntax grammars) on first use. An unpacked page (the not-built line) serves whole.
   */
  // A window left open across an update asks for its release's font and picture names: answered by this release's
  // file of the same name (`sameNameFiles`), so its text keeps its font and its pictures show.
  const windowApp = openPackedApp(options.htmlContent ?? NOT_BUILT_PAGE, { page: (html) => pageWithCustomThemes(html, dataDir, themeState()), sameNameFiles: true });
  // The page as it goes out (the person's themes written in), and a number that changes with it: a compressed
  // body made for one page is ready only for that page.
  let windowPageNow = "";
  let windowPageVersion = 0;
  const currentWindowPage = (): string => {
    const page = windowApp.page();
    if (page !== windowPageNow) {
      windowPageNow = page;
      windowPageVersion++;
    }
    return page;
  };
  const readyKey = (encoding: string, path: string) => (path === "/" ? `${encoding} /#${windowPageVersion}` : `${encoding} ${path}`);
  const semDiffAssets = createSemDiffAssets(options.semDiff);
  const windowEntryScripts = [...windowApp.html.matchAll(/<script type="module"[^>]*\ssrc="(\/assets\/[^"]+)"/g)].map((m) => m[1]!);
  // Every listener sends the page and its scripts compressed. Each compressed body is made once per Inbox run,
  // off the event loop, and kept: the page and the entry script it asks for next now, in brotli (what Chromium
  // asks of localhost and of an HTTPS address); gzip (a plain-http address, Safari) on first ask.
  const compressedReady = new Set<string>();
  const warmCompressed = (path: string, encoding: "br" | "gzip"): Promise<void> => {
    if (path === "/") currentWindowPage();
    const key = readyKey(encoding, path);
    if (compressedReady.has(key)) return Promise.resolve();
    const made: Promise<boolean> =
      path === "/" ? encodeAppHtml(windowPageNow, encoding).then(() => true) : windowApp.answer(path, "GET", encoding, true).then((answer) => answer.status === 200);
    return made.then(
      (ok) => {
        if (ok) compressedReady.add(key);
      },
      () => {},
    );
  };
  /**
   * Whether this answer of the page or a script goes out compressed. Always, except to a browser on this
   * computer (the window's port, no proxy in between) while that body is still being made: the transfer is
   * free there, so it gets the plain body at once rather than wait on the one-time pass (the window opens the
   * moment the Inbox starts). A proxy, a tunnel or the tailnet always waits for the compressed body.
   */
  const compressWindowAsset = (req: Request, via: RequestVia, path: string): boolean => {
    if (via !== "local" || req.headers.has("x-forwarded-for")) return true;
    const encoding = negotiateAppHtmlEncoding(req.headers.get("accept-encoding"));
    if (path === "/") currentWindowPage();
    if (encoding === "identity" || compressedReady.has(readyKey(encoding, path))) return true;
    void warmCompressed(path, encoding);
    return false;
  };
  void warmCompressed("/", "br");
  for (const entry of windowEntryScripts) void warmCompressed(entry, "br");
  // The window starts this import as soon as it mounts. Have it compressed too,
  // even on a cold local start, so it can finish before the first page switch.
  const windowScripts = packedTextAssetPaths(options.htmlContent ?? "");
  for (const path of windowScripts) {
    if (path.endsWith(".js") && basename(path).startsWith("secondaryPages-")) void warmCompressed(path, "br");
  }
  // The window's other text scripts (Mermaid, Graphviz, each code grammar…) are compressed one by one a while
  // after start, so the first diagram or code block over a slow link never waits on its one-time pass either
  // (the largest takes ~0.1-0.3 s). One at a time, off the event loop; a stop ends it.
  const lazyAssetWarm = setTimeout(() => {
    void (async () => {
      for (const path of windowScripts) {
        if (stopped) return;
        await warmCompressed(path, "br");
      }
    })();
  }, LAZY_ASSET_WARM_DELAY_MS);
  lazyAssetWarm.unref?.();

  /**
   * The window's read of one thread (`GET /api/inbox/threads/<id>`), or null when there is none: each message's seq
   * (what is new since the last look) and a reply's sent annotations. A Send asks for it with its reply
   * (`with_thread`), so the window draws the sent reply from that answer instead of reading the thread again.
   */
  const writerRepo = (from: { root: string } | null | undefined): { repo?: InboxProjectRepo | null } => {
    if (!from) return {};
    const repo = repos.get(from.root);
    return repos.known(from.root) ? { repo } : {};
  };
  const threadUpdates = createThreadUpdates();
  const windowThreadRead = async (threadId: string) => {
    // Images the messages show with no captured file yet: copied in the background; the read never waits (approval "inbox-image-viewer").
    const thread = perfPhase("thread", () => store.windowThread(threadId));
    if (thread) imageCapture.schedule(threadId);
    const cursor = store.cursor();
    if (!thread) return null;
    // Links' repos as known now, never waiting for a folder: while one is not, the thread says so and the window reads it again.
    const reposPending = [thread.project, ...thread.messages.map((message) => message.from_project)].some((from) => from && !repos.known(from.root));
    // `pull_theirs`: the person handed this thread only teammates' PRs, so its reviews take no verdict.
    // `pull_keys`: the PRs it owns, which its review may be posted to (Post to GitHub/GitLab). With `review_started`,
    // sent whatever the Code review switch says: a flip of it re-reads no thread, so the window applies the switch.
    const pullKeys = pullOwners.keys(thread.thread_id);
    const withRepo = {
      ...thread,
      messages: thread.messages.map((stored) => (stored.started_with ? { ...stored, start_run: launch.runOfMessage(stored.id) } : stored)).map((message) => (message.from_project ? { ...message, from_project: { ...message.from_project, ...writerRepo(message.from_project) } } : message)),
      // `repo_known` (additive): resolved, so a null repo is "no origin" and the window need not read again for it.
      project: { ...thread.project, root_shown: displayPath(thread.project.root, agentEnvironment) ?? thread.project.root, repo: repos.get(thread.project.root), ...(repos.known(thread.project.root) ? { repo_known: true as const } : {}) },
      ...(reposPending ? { repos_pending: true as const } : {}),
      ...(pullOwners.theirs(thread.thread_id) ? { pull_theirs: true as const } : {}),
      ...(pullKeys.length > 0 ? { pull_keys: pullKeys } : {}),
      // An agent's add to Priority (its command's `by`): the thread says who added it.
      ...((added) => (added?.by && !thread.resolved_at ? { priority_by: { at: added.at, by: added.by } } : {}))(store.priorities().threads.find((e) => e.thread_id === thread.thread_id)),
      ...(pullOwners.started().has(thread.thread_id) ? { review_started: true as const } : {}),
      // A live coordinator's chat: the window holds its first draw until the coordinators' record is in (chatReady.ts).
      ...(coordinatorOn() && coordinators.chat(thread.thread_id) ? { coordinator_chat: true as const } : {}),
      ...(launch.opensOf(thread.thread_id, (session) => rexHints([session]).has(session) && rex.offersShow("anywhere")) ? { agent_opens: true as const } : {}),
      // Swarm (additive, only while its switch is on): the summary row, the Ghost button and the status view read it.
      ...(swarmOn() && store.swarmOf(thread.thread_id) ? { swarm: swarmWire(store, thread.thread_id, swarmCtx.live, swarmCtx.far?.nameOf) } : {}),
    };
    if (withRepo.swarm) swarmMoves.read(thread.thread_id, withRepo.swarm.members);
    // `run` (additive, launch only): the launched thread's run line; null while the agent rests.
    // `attach_command` (with `run`): the host's attach command, there while the agent rests too.
    // An own start's thread (inbox-own-start.ts) has its line from there: no launch record of the engine's.
    const run = ownStarts.runOf(thread.thread_id) ?? (await launch.runOf(thread.thread_id, true));
    if (launch.lines(thread.thread_id).some(({ line }) => !lastLaunchLines.has(line))) {
      readAhead.add(thread.thread_id);
      lastDeliverySignature = "";
    }
    if (run?.state === "waiting_limit") run.waiting_agents = launch.limitCount(run.agent);
    // Its session works in other open threads too: no working line here (inbox-shared-session.ts).
    else if (run?.state === "working" && quietNow(thread.thread_id)) run.quiet = true;
    const listed = store.listRow(thread.thread_id);
    // Its `tags` too, as the list's rows have them: an archived thread's header line reads them (approval "inbox-thread-tags").
    const tags = listed ? store.allThreadTags().get(thread.thread_id) : undefined;
    const row = listed && tags ? { ...listed, tags } : listed;
    // `row` (additive): the thread's list row, also for an archived thread, which the window's list leaves out.
    return { serverSession, cursor, thread: withRepo, row: row ? withSnooze(launch.rowDecorator()(row)) : row, ...(run === undefined ? {} : { run, attach_command: launch.attachOf(thread.thread_id) }) };
  };

  const handle = async (req: Request, via: RequestVia): Promise<Response> => {
    // The tailnet listener checked its own Host (the served MagicDNS name)
    // and the owner's Tailscale login before handing the request here.
    if (via === "local") {
      const refused = hostGuard.check(req);
      if (refused) return refused;
      if (req.headers.has("cookie") && !fromDeviceDoor.has(req) && !req.headers.has("x-forwarded-for") && isLoopbackHostHeader(req.headers.get("host"), port, new URL(baseUrl).hostname)) lookCarry.note(req);
    }
    // An HTTP/1.0 request with no Host passes the guard (a non-browser client)
    // but leaves Bun a relative req.url; read it against this server.
    let url: URL;
    try {
      url = new URL(req.url, `http://127.0.0.1:${port}`);
    } catch {
      return json({ error: "Bad request.", code: "bad_request" }, 400);
    }
    const path = url.pathname;
    const origin = req.headers.get("origin");
    // Only the window's own port may be framed by a listed app (inbox-framing.ts): the tailnet and the door answer as without the list.
    const framers = via === "local" && !fromDeviceDoor.has(req) ? frameAncestors : NO_FRAME_ANCESTORS;
    /** The Board's reads carry the person's notes: another site's read is refused, as on the other read routes. */
    const crossSiteCardRead = (request: Request): Response | null =>
      isSameOriginOrNoOrigin(origin, request.headers.get("host") ?? "", request.headers.get("sec-fetch-site"))
        ? null
        : json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);

    // Phones (packages/server/inbox-devices.ts): the device door. The tailnet
    // reaches the door only, through its own listener, never this port.
    // Off, the door's paths fall through to the unknown-route 404 below.
    if (path === "/api/inbox/device" || path.startsWith(DOOR_PREFIX)) {
      if (via === "tailnet") return localOnly();
      const answer = phones ? await phones.door(req, url, "local") : null;
      if (answer) return answer;
    }

    // A paired cloud agent's door (inbox-agent-door.ts): this computer only for now, never the tailnet or a browser.
    if (path === INBOX_AGENT_DOOR_PATH) {
      if (via === "tailnet") return localOnly();
      const forwarded = req.headers.get("x-forwarded-for");
      if (!isLoopbackHostHeader(req.headers.get("host"), port) || (forwarded !== null && !isLoopbackForwardedFor(forwarded)) || req.headers.has("forwarded")) {
        return json({ error: "The agent door answers only this machine.", code: "forbidden_host" }, 403);
      }
      if (origin !== null) return json({ error: "Browser requests are not accepted here.", code: "origin_not_allowed" }, 403);
      return agentDoor.handle(req);
    }

    if (path === "/mcp") {
      // MCP has no token: only agents on this computer, never the tailnet,
      // and never a non-loopback Host (PLANNOTATOR_ALLOWED_HOSTS cannot widen it).
      if (via === "tailnet") return localOnly();
      const host = req.headers.get("host");
      if (host !== null && !isLoopbackHostHeader(host, port)) {
        return json({ error: "/mcp answers only this machine.", code: "forbidden_host" }, 403);
      }
      if (origin !== null) {
        return json({ error: "Browser requests are not accepted on /mcp.", code: "origin_not_allowed" }, 403);
      }
      if (req.method === "POST") {
        const body = (await req.clone().json().catch(() => undefined)) as unknown;
        const admitted = admitMcpCall(body);
        if ("refused" in admitted) return json(admitted.refused);
        // The client: an initialize's own, else the one `plannotator inbox mcp` names on its later calls (the room its
        // instructions had, for the rules-changed paragraph: inbox-rules-told.ts).
        const initialize = inboxMcpInitializeClient(body);
        const client = initialize !== undefined ? initialize : inboxMcpClientOfHeader(req.headers.get(INBOX_MCP_CLIENT_HEADER));
        const handler = client !== undefined ? mcpForInitialize(client) : mcp;
        let call = req;
        if (admitted.changed) {
          const headers = new Headers(req.headers);
          headers.delete("content-length");
          call = new Request(req.url, { method: "POST", headers, body: JSON.stringify(admitted.body) });
        }
        const tool = inboxMcpToolLabel(body);
        if (!tool) return handler.fetch(call);
        // Before and after: a stall between the two is this call's.
        nameTimedRoute(tool);
        const began = Date.now();
        debugLog?.note("mcp_start", { tool, ...inboxMcpReadForm(body) });
        try {
          const refused = await unansweredToolCall(body, (id) => store.project(store.message(id)?.project_id ?? "")?.root ?? null);
          return refused ? json(refused) : await syncSection(`mcp:${tool}`, () => handler.fetch(call));
        } finally {
          debugLog?.note("mcp_end", { tool, ms: Date.now() - began });
        }
      }
      return mcp.fetch(req);
    }

    // A launched session's permission hook (Claude Code's: inbox-launch-claude-permission.ts): guarded like the bridge below
    // (this machine, no browser, the Inbox token), then the launch's own key. Never a window route.
    // Its Stop hook (`…/waiting`, what its turn left running) comes the same way.
    const isPermissionHook = /^\/api\/inbox\/launch\/[^/]+\/(permission|waiting|skip-rm-prompts)$/.test(path);
    // Ask AI's client (inbox-ask-live.ts).
    const askClient = path.startsWith(INBOX_ASK_BRIDGE_PREFIX);
    if (path.startsWith("/api/inbox/control/") || path.startsWith("/api/inbox/bridge/") || isPermissionHook || askClient) {
      // A tailnet peer can claim a loopback Host (serve passes it through, and
      // the tailnet HTTPS port is this port), so the listener decides.
      if (via === "tailnet") return localOnly();
      if (!isLoopbackHostHeader(req.headers.get("host"), port)) {
        return json({ error: "Connection routes answer only this machine.", code: "forbidden_host" }, 403);
      }
      if (origin !== null) return json({ error: "Browser requests are not accepted here.", code: "origin_not_allowed" }, 403);
      const match = /^Bearer\s+(\S+)$/i.exec((req.headers.get("authorization") ?? "").trim());
      if (!match || !tokensEqual(match[1]!, token)) {
        return json({ error: "Missing or wrong Inbox token.", code: "unauthorized" }, 401);
      }
      if (isPermissionHook) {
        try {
          return (await launch.permissionRoute(req, path)) ?? (await launch.waitingRoute(req, path)) ?? (await launch.skipRmPromptsRoute(req, path)) ?? json({ error: "Not found", code: "not_found" }, 404);
        } catch (error) {
          return errorResponse(error);
        }
      }
      if (askClient) {
        try {
          return await ask.hostRoute(req, url);
        } catch (error) {
          return errorResponse(error);
        }
      }
      if (path === "/api/inbox/control/stop") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        // `plannotator inbox stop` names its data dir: a copied data dir's record names this
        // Inbox too, and its stop must not end this one. No body (an older CLI) stops, as before.
        const request = (await req.json().catch(() => null)) as { data_dir?: unknown } | null;
        if (typeof request?.data_dir === "string" && !isOwnDataDir(dataDir, request.data_dir)) {
          return json({ error: "This Inbox runs on another data dir.", code: "not_ours" }, 409);
        }
        // Read before the stop: `plannotator inbox restart` passes a run published only by
        // `--tailscale` on to the next start, as the window's Restart does (additive).
        const tailscaleRunOnly = tailscale.runOnly();
        if (!stopRequested) {
          stopRequested = true;
          setTimeout(() => {
            stop();
            options.onStopRequested?.();
          }, 50);
        }
        return json({ ok: true, stopping: true, tailscale_run_only: tailscaleRunOnly });
      }
      // A Claude Code session's Bash prompt (the hooks module's remembered-permission.ts): covered by an Always allow line
      // for the repo of that folder, by this Inbox's own name for it.
      if (path === "/api/inbox/control/permission-covered") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const asked = (await req.json().catch(() => null)) as { folder?: unknown; command?: unknown } | null;
        if (typeof asked?.folder !== "string" || !isAbsolute(asked.folder) || typeof asked.command !== "string") return json({ covered: false });
        const named = await projectRoots.resolveNamed(asked.folder).catch(() => null);
        const repo = named ? (store.projectByRoot(named.root)?.name ?? null) : null;
        return json({ covered: !!repo && permissionCovered(asked.command, repo, rememberedLines()) });
      }
      // `plannotator inbox --tailscale` while this Inbox runs: publish for this run.
      if (path === "/api/inbox/control/tailscale") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        return json({ tailscale: await tailscale.enableForRun() });
      }
      if (path === "/api/inbox/control/cloudflare-access") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        cfAccess?.restart();
        return json({ cloudflare_access: cfAccess?.state() ?? null });
      }
      // `plannotator inbox` while this Inbox runs (an agent started it with
      // --background): connect the agents on this computer, as a start does.
      // `{ except: [<agent id>, …] }`: those are left alone (an id this version does not know names nothing).
      if (path === "/api/inbox/control/connect") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = (await req.json().catch(() => null)) as { except?: unknown } | null;
        const except = body?.except ?? [];
        if (!Array.isArray(except) || !except.every((id) => typeof id === "string")) return json({ error: "except: a list of agent ids." }, 400);
        return json({ connect: await connectAgents(INBOX_AGENT_IDS.filter((id) => except.includes(id))) });
      }
      // `plannotator inbox --open <thread>`: the window on this computer the person used last shows the thread, as a row click would, when it is
      // an Inbox tab or the thread's own tab. `shown: false`: no window is open, or the one in front shows another thread alone, and the caller opens one at the thread.
      // `{ page: "reviews" }` (`plannotator inbox --review`): Reviews, only while Code review is on.
      if (path === "/api/inbox/control/show") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = (await req.json().catch(() => null)) as { thread?: unknown; page?: unknown } | null;
        if (body?.page !== undefined) {
          const page = body.page === "reviews" && codeReviewOn() ? "reviews" : undefined;
          const target = page ? windows.showTarget(null) : null;
          if (page && target) for (const listener of showListeners) listener(null, target, page);
          return json({ shown: target !== null });
        }
        const ref = typeof body?.thread === "string" ? body.thread.trim() : "";
        // A thread id, or any message's id (its thread); or a linked machine's thread, as the window lists it.
        const local = ref ? (store.message(ref)?.thread_id ?? null) : null;
        const here = local && store.thread(local) ? local : null;
        const far = () => !!ref && machines.farThreadMachine(ref) !== null;
        // Just started (`--open` may have started it): a linked machine's list may not be read yet. Wait for it, 5 s at most, as the window waits.
        const unread = () => machines.peerLinks().some((peer) => !peer.list && (peer.state === "connecting" || peer.state === "online"));
        for (const until = Date.now() + 5_000; ref && !here && !far() && unread() && Date.now() < until; ) await Bun.sleep(100);
        const threadId = here ?? (far() ? ref : null);
        if (!threadId) return json({ error: `No thread ${ref || "named"} in this Inbox.`, code: "thread_unknown" }, 404);
        // The window used last, if it is an Inbox tab or the thread's own tab; never another thread's own tab (inbox-windows.ts `pickShowWindow`).
        const target = windows.showTarget(threadId);
        if (target) for (const listener of showListeners) listener(threadId, target);
        return json({ shown: target !== null, thread: threadId });
      }
      if (path === "/api/inbox/control/session-off") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = (await req.json().catch(() => null)) as { session?: unknown } | null;
        if (typeof body?.session !== "string" || !body.session) return json({ error: "Name the session." }, 400);
        if (live.keepsOwnOff(body.session)) return json({ off: false, polls: true });
        const off = sessionsOff.refresh(body.session);
        if (!off) for (const wake of [codexWake, qwenWake, t3Wake, antigravityWake]) void wake.sweep();
        return json({ off });
      }
      // `plannotator inbox antigravity` wrote a hand-over: look at it now (inbox-antigravity-handovers.ts). Only the
      // conversation id comes; the file is read here, and nothing about it is answered.
      if (path === "/api/inbox/control/antigravity-link") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = (await req.json().catch(() => null)) as { conversation?: unknown } | null;
        if (!isAntigravityConversationId(body?.conversation)) return json({ error: "Name the conversation." }, 400);
        void antigravityHandovers.notice(body.conversation);
        return json({ ok: true });
      }
      // An Antigravity hook's step (inbox-antigravity-steps.ts): taken only from a conversation wanted now.
      if (path === "/api/inbox/control/antigravity-steps") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const fact = readAntigravityHookFact(await req.json().catch(() => null));
        if (!fact) return json({ error: "Not a hook's step." }, 400);
        antigravitySteps.take(fact);
        return json({ ok: true });
      }
      // `plannotator inbox link`: offer, link, unlink and list linked machines (inbox-machines.ts).
      if (path.startsWith("/api/inbox/control/machines")) {
        try {
          const answer = await machines.control(req, path);
          if (answer) return answer;
        } catch (error) {
          return errorResponse(error);
        }
      }
      if (path === INBOX_BRIDGE_POLL_PATH || path === INBOX_BRIDGE_EVENT_PATH) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        try {
          return await (path === INBOX_BRIDGE_POLL_PATH ? bridgePoll(req) : bridgeEvent(req));
        } catch (error) {
          return errorResponse(error);
        }
      }
      return json({ error: "Not found", code: "not_found" }, 404);
    }

    // Through the tailnet every method but a read is state-changing.
    const writes = via === "tailnet" ? req.method !== "GET" && req.method !== "HEAD" : req.method === "POST";
    if (writes && path.startsWith("/api/")) {
      if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
        return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
      }
    }
    // The window's debug records (inbox-debug-log.ts): off, this falls through to the unknown-route 404.
    if (debugLog && path === INBOX_DEBUG_PATH) {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      return debugLog.accept(req);
    }

    // The onboarding tour's fixture and assets (inbox-tour.ts): read only, served from the binary on demand.
    const tourAnswer = await handleInboxTourRequest(req, path, framers);
    if (tourAnswer) return tourAnswer;

    try {
      // Ask AI's session and query routes. On any other server path, they do not exist here.
      if (path.startsWith("/api/ai/")) {
        const answer = await ask.aiRoute(req, path, via);
        if (answer) return answer;
      }
      // Power Up's second opinion and its key (inbox-power-up.ts): code review's own paths, so the page's worker and the
      // shared settings need no fork. This computer's key, in the data dir code review reads; never a door's.
      if (path === "/api/sem-diff/opinion" || path === "/api/sem-diff/opinion/settings") {
        return await powerUpRoute(req, path, { dataDir, serverSession, fromDoor: fromDeviceDoor.has(req), fromCloudflare: fromCfDoor.has(req) });
      }
      if (path === CF_ACCESS_ROUTE || path.startsWith(`${CF_ACCESS_ROUTE}/`)) {
        if (fromCfDoor.has(req)) return json({ error: "Cloudflare settings change only on this computer or over your tailnet.", code: "local_only" }, 403);
        const answer = await cfRoutes?.handle(req, path);
        if (answer) return answer;
      }
      if (path === "/api/inbox/health" && req.method === "GET") {
        // Through the device door only (section 14): the contract, and the routes this caller's token reaches.
        const caller = fromDeviceDoor.get(req);
        if (caller && phones) return json({ ...health(), door: doorHealth(phones.doorReach(caller.platform)) });
        // What the Inbox's timers cost lately (inbox-perf.ts), only when asked for and never through a door.
        const timers = url.searchParams.get("timers") === "1" && !caller && !fromCfDoor.has(req);
        return json(timers ? { ...health(), timers: inboxTimerStats() } : health());
      }
      if (path === "/api/inbox/threads" && req.method === "GET") {
        const since = url.searchParams.get("since");
        const read = windowListRead(req, url, via);
        if (since === null) return json((await lookAhead())(read.whole));
        // Door reads have per-device fields. Only window reads with matching
        // visibility and query options may share work across different bases.
        if (fromDeviceDoor.has(req)) return json((await lookAhead())(() => read.build().answer(since)));
        const key = windowListKey(req, url, via);
        const build = () => {
          const given = listFrames.built(key);
          const { answer, moving } = read.build();
          return (base: string) => {
            const list = answer(base);
            given(list.list_version, moving);
            return list;
          };
        };
        return new Response(await readWindowList(key, since, build), { headers: JSON_HEADERS });
      }
      // Show in Rex (inbox-rex.ts): Rex's app goes to the pane a live session said it lives in, on the person's click,
      // for any session the list places in Rex (`rexHints`). From this computer's own window: this computer's app (on a
      // Mac). From another computer's (the tailnet, or a linked machine's window through its door): the Rex apps
      // attached to this Rex from elsewhere. Another site's page never asks.
      if (path === "/api/inbox/rex/show") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        // From a linked machine: only for a press in a window there (its Inbox marks it), never an agent's bare call.
        const rexDoor = fromDeviceDoor.get(req);
        if (rexDoor && !rexDoor.window) return json(INBOX_MACHINE_WINDOW_ONLY_BODY, 403);
        // `there` moves the app on the agent's own computer: the person's press, as an answer to its prompt is.
        if (body.there === true && !rexDoor && !isWindowRequest(req, body, serverSession)) return json(INBOX_OPEN_WINDOW_ONLY_BODY, 403);
        const session = typeof body.session === "string" ? body.session : "";
        const place = session ? rexHints([session]).get(session) : undefined;
        if (!place) return json({ error: "That session isn't in Rex.", code: "not_in_rex" }, 404);
        return json(await rex.show(place, thisComputersWindow(req, via) ? "here" : body.there === true ? "anywhere" : "away"));
      }
      // Linked machines (inbox-machines.ts): the forward /api/inbox/m/<machine>/<route>, the machines and the outbox.
      if (path.startsWith("/api/inbox/m/") || path.startsWith("/api/inbox/machines") || path.startsWith("/api/inbox/outbox")) {
        const answer = await machines.route(req, url, via);
        // A linked machine's Rex showed a pane for this computer's own window: this computer's Rex app comes to the front (inbox-rex-far.ts).
        if (answer) return thisComputersWindow(req, via) ? await inboxRaiseAfterFarShow(path, answer, rex) : answer;
      }
      const moving = (await moveThreads(req, url)) ?? (await agentTicks(req, url)) ?? (await agentJoins(req, url));
      if (moving) return moving;
      if (path === "/api/inbox/threads/archived" && req.method === "GET") return json(url.searchParams.get("machines") === "1" ? await mergedArchivedModel(url) : archivedModel(url));
      // Decision mode (Settings → Capabilities, on unless turned off): a read-only projection of every decision
      // waiting on the person. Turned off, the route does not exist.
      if (path === "/api/inbox/decisions") {
        if (!decisionModeOn()) return json({ error: "Not found", code: "not_found" }, 404);
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        // Another site's page must not read (or time) what waits on the person.
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        // Each decision's project carries its repo (as a thread does), so refs on its card link there.
        // A snoozed thread's decisions wait with it (approval "inbox-snooze"): they come back with the thread.
        const snoozedNow = store.snoozedThreads();
        // A worker expanded in its own coordinator can still be answered there without ending a personal snooze.
        // A linked computer's window asks for its coordinators' workers here (inbox-decisions-merged.ts): a machine's read
        // that says a window asked (`X-Plannotator-Window`), never a phone's, nor an agent's through that computer's forward.
        const queue = url.searchParams.get("queue") === "1";
        const asked = queue ? [] : url.searchParams.getAll("worker");
        const door = fromDeviceDoor.get(req);
        const workersRead = coordinatorOn() && (door ? door.platform === MACHINE_PLATFORM && door.window : req.headers.get("sec-fetch-site") === "same-origin");
        const requested = new Set(asked.filter((id) => snoozedNow.has(id)));
        const snoozedWorkers: string[] = [];
        if (requested.size && workersRead) {
          for (const c of coordinators.list()) {
            if (c.ended_at) continue;
            for (const m of c.managed) {
              if (!m.released_at && requested.has(m.thread_id) && snoozedNow.delete(m.thread_id)) snoozedWorkers.push(m.thread_id);
            }
          }
        }
        // `counts=1` with `thread=` (the window's read of the threads it draws): those threads' decisions, and how many wait
        // in every thread. Without it, every decision, as before (a linked computer's read, the queue, an older window).
        const counted = !queue && url.searchParams.get("counts") === "1";
        const only = counted ? new Set(url.searchParams.getAll("thread")) : undefined;
        const counts = counted ? new Map<string, number>() : undefined;
        // Decide's queue index (`summary=1`) answers ids and threads alone: no card is built in full, nor its repos read.
        const bare = queue && url.searchParams.get("summary") === "1";
        const open = store.openDecisions({ inbox: shownInbox(url), projectId: projectFilterOf(url), only, counts, bare, without: snoozedNow });
        // Each card has its repos as known now, never waiting for a folder: one found later moves the thread's `decide_key`.
        if (!bare) for (const { thread, message } of open) for (const project of [store.threadProject(thread.id), store.askFromProject(thread.id, message.id)]) if (project) repos.get(project.root);
        // `machines=1` (the window's): each linked computer's too, through its door (inbox-decisions-merged.ts).
        // A linked computer's coordinator's worker snoozed there comes only for this window's own `worker=` read of it.
        const linked = url.searchParams.get("machines") === "1";
        // A worker and the coordinator deciding which questions to bring up can live on different computers.
        // Read both before selecting the cards. An explicit thread sitting keeps its full set as before.
        const [far, others] = await Promise.all([
          linked ? machines.farDecisions.readWorkers(new Set(workersRead && !door ? asked : []), queue || url.searchParams.get("fresh") === "1") : { lists: [], snoozed: [], behind: false },
          linked && queue ? machines.farCoordinators.read(true) : [],
        ]);
        snoozedWorkers.push(...far.snoozed);
        const holds = (id: string) => store.hasMessage(id);
        const all = mergeDecisions(open, far.lists.map((list) => list.filter((d) => !d.machine || machines.inInbox(shownInbox(url), d.machine, d.thread.id))), holds, projectFilterOf(url));
        // A linked computer's decisions come whole (its door answers every one): counted here, kept for the threads asked.
        const merged = counts && only ? all.filter((d) => !d.machine || (counts.set(d.thread.id, (counts.get(d.thread.id) ?? 0) + 1), only.has(d.thread.id))) : all;
        // A snoozed worker listed for its coordinator's disclosure is not counted, as the window's own count left it out.
        for (const id of snoozedWorkers) counts?.delete(id);
        const cards = queue ? personDecisions(merged, mergeCoordinators(coordinatorOn() ? coordinators.list() : [], others, holds,
          heldByLinked)) : merged;
        return json({ serverSession, cursor: store.cursor(), ...(snoozedWorkers.length ? { snoozed_workers: snoozedWorkers } : {}), ...(far.behind ? { behind: true } : {}), ...(counts ? { counts: Object.fromEntries(counts) } : {}), decisions:
          bare ? cards.map(decisionQueueItem) : cards });

      }
      // What agents settled without asking, and the rules they saved (inbox-decided.ts). Read only.
      if (path === "/api/inbox/decided") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const linked = url.searchParams.get("machines") === "1" && !fromDeviceDoor.get(req);
        const config = loadConfig();
        const rules = savedByKept(savedByOf(config.inboxRulesSavedBy), rulesOfConfig(config));
        const read = await mergedDecided(store, decidedQueryOf(url, projectFilterOf(url), shownInbox(url)), linked ? machines.decidedPeers() : [], rules);
        return json({ serverSession, ...read, rules });
      }
      // The approval record (inbox-approvals.ts): what the person said about things they were shown.
      if (path === "/api/inbox/approvals") {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        const linked = url.searchParams.get("machines") === "1" && !fromDeviceDoor.get(req);
        const approvals = await readApprovals(ownApprovals(store, shownInbox(url)), linked ? machines.decidedPeers() : []);
        return json({ serverSession, ...approvals, entries: approvals.entries.filter((entry) => !entry.machine || machines.inInbox(shownInbox(url), entry.machine, entry.thread.id)) });
      }
      // Review's items (inbox-looks.ts): what agents made that the person looks at, and "All look good".
      if (path === "/api/inbox/looks") {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (req.method === "POST") {
          const body = await readBody(req);
          if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
          if (Array.isArray(body.seen)) return json(store.markLooksSeen(body.seen, true));
          if (!Array.isArray(body.good)) throw new InboxError("validation_error", "good: a list of message ids.", { field: "good" });
          return json(allLookGood(store, body.good, setAsideDelayMs));
        }
        if (req.method !== "GET") return json({ error: "Use GET or POST." }, 405);
        // A linked computer's read: this one's part as it is, joined there.
        if (fromDeviceDoor.get(req)) {
          const asked = url.searchParams.get("releases");
          if (asked) return json({ serverSession, releases: await looksReleases(asked.split(","), FAR_RELEASES_READ_MS) });
          return json({ serverSession, cursor: store.cursor(), ...ownLooksRead(store, coordinatorOn() ? coordinators.list() : [], setAsideDelayMs, shownInbox(url)) });
        }
        const read = await looksRead({ inbox: shownInbox(url), linked: url.searchParams.get("machines") === "1", of: url.searchParams.get("coordinator"), good: url.searchParams.get("good") === "1" });
        return json({ serverSession, cursor: store.cursor(), ...read });
      }
      if (path === "/api/inbox/projects" && req.method === "GET") {
        // `?machines=1`: every linked machine's projects too, as its list last said them, each with its `machine` (as the merged list's).
        if (url.searchParams.get("machines") !== "1") return json({ serverSession, cursor: store.cursor(), projects: projectFolders(undefined, shownInbox(url)) });
        const far = machines.projectsIn(shownInbox(url)).filter((project) => typeof project.id !== "string" || !store.project(project.id));
        return json({ serverSession, cursor: store.cursor(), projects: [...projectFolders(undefined, shownInbox(url)).map((project) => ({ ...project, machine: machines.selfId })), ...far], self: machines.selfId, machines: machines.machinesView() });
      }
      // Settings → Activity: each thread's messages by hour over `from`..`to` (ISO times; the window sends its local
      // midnight so hours line up with its clock), one project (`project=prj_…`, its combined ones too) or all.
      // Thread names go only into this answer: nothing is written or logged.
      if (path === "/api/inbox/activity") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const span = activitySpanOf(url);
        return json(perfPhase("activity", () => store.activity({ inbox: shownInbox(url), ...span, projectId: projectFilterOf(url) })));
      }
      // From another machine a Combine, and a Tidy with the person's words, start only from a press in a window there
      // (`forwardsNow`): its Inbox checked that and marked it; this door trusts its token, never a bare call.
      if (req.method === "POST" && (path === "/api/inbox/combine" || path === "/api/inbox/tidy")) {
        const door = fromDeviceDoor.get(req);
        if (door && !door.window) {
          const body = path === "/api/inbox/tidy" ? ((await req.clone().json().catch(() => null)) as Record<string, unknown> | null) : null;
          if (doorRefusesBare(door, path.slice("/api/inbox/".length), body ?? {})) return json(INBOX_MACHINE_WINDOW_ONLY_BODY, 403);
        }
      }
      // Tidy: who it would ask (GET) and asking them (POST).
      const tidied = await tidy.route(req, url);
      if (tidied) return tidied;
      const combined = await combine.route(req, url);
      if (combined) return combined;
      const linearRefs = await linearRefsRoute(req, path, linearCards, serverSession, json);
      if (linearRefs) return linearRefs;
      // A hover card's data for an issue, PR or MR link (ref-cards.ts). Read only, the window's own
      // read guard; the owner over the tailnet gets it too. Never on the device door (not in its
      // allowlist), so nothing of it reaches a phone or the relay.
      if (path === "/api/inbox/ref") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const href = url.searchParams.get("url") ?? "";
        if (href.length > 2048) throw new InboxError("validation_error", "url: at most 2048 characters.", { field: "url" });
        const result = await refCards.get(href);
        if (!result) throw new InboxError("validation_error", "url: an https link to an issue, pull request or merge request.", { field: "url" });
        return json({ serverSession, ...result });
      }
      // Pull requests (inbox-pulls.ts; approval "inbox-code-review-direction", items 4 and 5): the PRs of the
      // projects' repositories, read with this computer's gh / glab, and the agent thread each is tied to. Only
      // while Code review is on (refused before anything runs otherwise), only the owner's window (this computer's,
      // or the owner's over the tailnet), never on the device door (not on its allowlist), never another site.
      // PR risk ranking (inbox-pull-risk.ts): the rules, the agent and the judgments; the same guards as the list, so a
      // web page can neither read the rules nor change them. Inbox-only (Bun).
      if (path === "/api/inbox/pulls/risk" || path === "/api/inbox/pulls/risk/models") {
        if (req.method !== "GET" && !(req.method === "POST" && path === "/api/inbox/pulls/risk")) return json({ error: "Use GET or POST." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        if (path === "/api/inbox/pulls/risk/models") {
          const provider = url.searchParams.get("provider") ?? "";
          if (!pullRisk.answer().agents.some((agent) => agent.id === provider)) throw new InboxError("validation_error", "provider: an agent from the list.", { field: "provider" });
          return json({ serverSession, ...(await pullRisk.models(provider)) });
        }
        if (req.method === "POST") {
          const body = await readBody(req);
          if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
          if (body && typeof body === "object" && (body as { make_now?: unknown }).make_now === true) {
            if (!launch.enabled()) return json({ error: "Starting agents from the Inbox is off in Settings \u2192 Agents.", code: "launch_off" }, 409);
            const keys = (body as { keys?: unknown }).keys;
            await pullRiskAuto?.makeNow(Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : []);
          } else if (body && typeof body === "object" && (body as { not_now?: unknown }).not_now === true) {
            const keys = (body as { keys?: unknown }).keys;
            await pullRiskAuto?.notNow(Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : []);
          } else {
            pullRisk.save(body);
            pullRiskAuto?.resume();
          }
        }
        const answer = pullRisk.answer();
        const waiting = (await pullRiskAuto?.waiting()) ?? { high: [], medium: [] };
        return json({ serverSession, ...answer, auto_would_start: { high: waiting.high.length, medium: waiting.medium.length }, auto_waiting: answer.auto ? waiting[answer.auto.level] : [], auto_dismissed: answer.auto ? waiting[answer.auto.level].filter((key) => pullRiskAuto?.dismissed().has(key)) : [], ...(await pullRiskAutoAgentWords(!!answer.auto || url.searchParams.get("auto_agent") === "1")) });
      }
      // "Changed since you looked" (inbox-pull-looked.ts): the PR page's look at PRs this machine lists, from its window,
      // the owner's over the tailnet, or a linked machine's window through the forward (rule 8's `set`). Same guards as the list.
      if (path === "/api/inbox/pulls/looked") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json({ serverSession, looked: pullLooked.mark(pullLookedSeenOf(body, Date.now())) });
      }
      // Hide a PR from Reviews, the PR board, the Inbox list and their counts, or show it again (inbox-pull-hidden.ts).
      // `threads`: the Inbox list's Hide, every open PR of those threads not hidden yet. `hide_repos` / `show_repos`: the
      // board's Hide repository, every PR in it (new ones too). Kept on this machine only, never
      // sent to the forge; same guards as the list. Answers the hidden list and `hid`, the keys this write hid (Undo
      // shows exactly those). Inbox-only (Bun).
      if (path === "/api/inbox/pulls/hidden") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const input = pullHiddenBodyOf(body);
        const inPlay = input.threads.length > 0 ? threadPullsInPlay(store.allThreadPulls()) : null;
        const threadIds = [...new Set(input.threads.map((id) => store.message(id)?.thread_id ?? id))];
        const fromThreads = threadIds.flatMap((id) => [...(inPlay?.get(id)?.values() ?? [])]);
        const threadOf = input.hide.length > 0 ? pullThreadLookup() : () => null;
        // Hidden one by one (`atOf`): a PR in a hidden repository is hidden for itself too, so its thread can leave the list.
        // With its head repository as the PR list knows it (a fork's): the Hidden fold's project rule.
        const hide = [...input.hide.map((pull) => ({ ...pull, thread_id: threadOf(pull.key) })), ...fromThreads].map((pull) => ({ ...pull, head_repo: pulls.find(pull.key)?.head_repo ?? null })).filter((pull, i, all) => pullHidden.atOf(pull.key) === null && all.findIndex((other) => other.key === pull.key) === i);
        // A thread whose PRs were all hidden already (it came back, or began after they were hidden): hidden again as
        // a thread (`rehid`), newer than what brought it back. Undo (`show_threads`) takes that off; its PRs stay hidden.
        const rehid = threadIds.filter((id) => {
          const pulls = inPlay?.get(id);
          return !!pulls && pulls.size > 0 && [...pulls.keys()].every((key) => pullHidden.atOf(key) !== null);
        });
        // `threads_left`: the threads this write takes out of the Inbox list (the toast says so; Undo brings them back).
        // A repository's hide never takes a thread out of the Inbox list: only PRs hidden one by one do.
        // `threads_back`: the ones it brings back (Undo, Show again): the window puts them back in place at once, as
        // its own write, never behind "N new".
        const before = threadsHiddenNow();
        const at = new Date();
        const reposBefore = pullHidden.repos().map((repo) => repo.key);
        pullHidden.change({ hide, show: input.show, hide_repos: input.hide_repos, show_repos: input.show_repos }, at);
        // A repository really hidden or shown again is read without, or with, on the next list (inbox-pull-hidden-reads.ts):
        // its waiting risk judgments go, and the automatic agents take none of its PRs for new ones until it is read whole.
        const reposChanged = reposChangedOf(reposBefore, pullHidden.repos().map((repo) => repo.key));
        if (reposChanged.length > 0) {
          pullRisk.forgetRepos(reposChanged);
          pullRiskAuto?.forgetRepos(reposChanged);
        }
        if (rehid.length > 0 || input.show_threads.length > 0) pullHidden.rehide({ hide: rehid, show: input.show_threads }, at);
        const after = threadsHiddenNow();
        const left = [...after].filter((id) => !before.has(id));
        const back = [...before].filter((id) => !after.has(id));
        pullHiddenChanged();
        return json({ serverSession, hidden: hiddenList(), hidden_repos: pullHidden.repos(), hid: hide.map((pull) => pull.key), rehid, threads_left: left, threads_back: back });
      }
      // Mark a PR reviewed, or take the mark off (inbox-pull-reviewed.ts): kept on this machine, never sent to the forge.
      const markedReviewed = await pullReviewedRoute.route(req, url);
      if (markedReviewed) return markedReviewed;
      // Put a PR in the docket, or take it out (inbox-pull-docket.ts): kept on this machine, never sent to the forge.
      const docketed = await pullDocketRoute.route(req, url);
      if (docketed) return docketed;
      if (path === "/api/inbox/pulls" || path === "/api/inbox/pulls/pull" || path === "/api/inbox/pulls/diff" || path === "/api/inbox/pulls/details" || path === "/api/inbox/pulls/file" || path === "/api/inbox/pulls/avatar" || path === "/api/inbox/pulls/repo-files" || path === "/api/inbox/pulls/repo-file" || path === "/api/inbox/pulls/media" || path === "/api/inbox/pulls/media/sizes" || path === "/api/inbox/pulls/review-image" || path === "/api/inbox/pulls/review-markdown-image" || path === "/api/inbox/pulls/package-changes") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        // A PR author's picture (the list's top-left spot): only a login the last list showed on that host, fetched by
        // the Inbox from the URL the forge gave (inbox-pull-avatars.ts); the window's CSP never loads a remote image.
        if (path === "/api/inbox/pulls/media/sizes") return pullMediaSizesResponse(pulls, url.searchParams.get("key") ?? "");
        if (path === "/api/inbox/pulls/media") {
          return pullMediaResponse(pulls, url.searchParams.get("key") ?? "", url.searchParams.get("url") ?? "", req.headers.get("range"));
        }
        if (path === "/api/inbox/pulls/avatar") {
          const host = url.searchParams.get("host") ?? "";
          const login = url.searchParams.get("login") ?? "";
          if (host.length === 0 || host.length > 255) throw new InboxError("validation_error", "host: a forge host from the list.", { field: "host" });
          if (login.length === 0 || login.length > 100) throw new InboxError("validation_error", "login: an author's login from the list.", { field: "login" });
          if (!pullAvatars.known(host, login)) return json({ error: "No such author in the list.", code: "avatar_unknown" }, 404);
          const picture = await pullAvatars.get(host, login);
          if (!picture.ok) return json({ error: "No picture for this author.", code: "avatar_miss", miss: picture.miss }, 404);
          return new Response(picture.body, {
            headers: {
              "content-type": picture.type,
              "cache-control": "private, max-age=86400",
              "x-content-type-options": "nosniff",
              "content-security-policy": "sandbox; default-src 'none'",
              "cross-origin-resource-policy": "same-origin",
            },
          });
        }
        // Reviewers, checks, labels and comments beside the diff, from the forge's own answer. The pictures of the people
        // it names join the avatar route's allow-list, and stay while the PR is on the list.
        // One PR for a page open on it that the list no longer names (merged, closed, a reload since): inbox-pull-forge.ts.
        if (path === "/api/inbox/pulls/pull") {
          const key = url.searchParams.get("key") ?? "";
          if (key.length === 0 || key.length > 600) throw new InboxError("validation_error", "key: a pull request's key from the list.", { field: "key" });
          const { pull, unreadable, missing } = await pulls.pull(key, (await pullProjects()).wanted);
          if (pull) pullAvatars.allow(pull.host, pulls.avatarUrls(pull.host));
          // `unreadable`: the forge did not answer, which says nothing of the PR; the page keeps what it shows.
          // `missing`: the forge has no such PR now (deleted, or no longer visible): what the page shows is its last read.
          return json({ serverSession, pull, ...(unreadable ? { unreadable: true } : {}), ...(missing ? { missing: true } : {}) });
        }
        if (path === "/api/inbox/pulls/details") {
          const key = url.searchParams.get("key") ?? "";
          if (key.length === 0 || key.length > 600) throw new InboxError("validation_error", "key: a pull request's key from the list.", { field: "key" });
          try {
            const answer = await pulls.details(key);
            const host = (pulls.find(key) ?? pulls.held(key))?.host;
            if (host) pullAvatars.allow(host, pulls.avatarUrls(host));
            return json({ serverSession, ...answer });
          } catch (cause) {
            if (cause instanceof InboxPullsError) {
              const held = cause.code === "pull_details_held" && cause.retryAt ? { retry_at: cause.retryAt } : {};
              return json({ error: cause.message, code: cause.code, ...held }, cause.code === "pull_unknown" ? 404 : cause.code === "pull_details_held" ? 429 : 502);
            }
            throw cause;
          }
        }
        // The rail's All files: the PR's repository at a head this Inbox read for it, and one file of it, answered as the
        // review app's `/api/repo-files` and `/api/repo-file` (its tree and file view read them unchanged). Read only.
        if (path === "/api/inbox/pulls/repo-files" || path === "/api/inbox/pulls/repo-file") {
          const key = url.searchParams.get("key") ?? "";
          if (key.length === 0 || key.length > 600) throw new InboxError("validation_error", "key: a pull request's key from the list.", { field: "key" });
          const result = path === "/api/inbox/pulls/repo-files" ? await pulls.repoFiles(key, url.searchParams) : await pulls.repoFile(key, url.searchParams);
          return json(result.body, result.status);
        }
        if (path === "/api/inbox/pulls/diff") {
          const key = url.searchParams.get("key") ?? "";
          const scoped = pullDiffScopeOf(url.searchParams);
          if (!scoped) throw new InboxError("validation_error", "scope: layer, stack, range with from (a layer's key) or since with from (a commit).", { field: "scope" });
          if (key.length === 0 || key.length > 600) throw new InboxError("validation_error", "key: a pull request's key from the list.", { field: "key" });
          try {
            // A PR no list names (merged or closed elsewhere, a restart since): the projects' repositories, so a restart
            // reads its list once first and the PR kept from before is still found (as `pull` does).
            return json({ serverSession, ...(await pulls.diff(key, scoped.scope, scoped.from, undefined, pulls.find(key) ? undefined : (await pullProjects()).wanted)) });
          } catch (cause) {
            if (cause instanceof InboxPullsError) return json({ error: cause.message, code: cause.code }, cause.code === "pull_unknown" ? 404 : cause.code === "pull_diff_fork" ? 409 : 502);
            throw cause;
          }
        }
        // One side of a changed image, for the review app's own image preview on the PR page (inbox-review-image.ts):
        // only a file the diff at the head the window names changes, every check the shared handler's.
        // And a picture a changed Markdown file shows, for code review's rendered view (inbox-review-markdown-image.ts).
        if (path === "/api/inbox/pulls/review-image" || path === "/api/inbox/pulls/review-markdown-image") {
          const key = url.searchParams.get("key") ?? "";
          const scoped = pullDiffScopeOf(url.searchParams);
          if (!scoped) throw new InboxError("validation_error", "scope: layer, stack, range with from (a layer's key) or since with from (a commit).", { field: "scope" });
          if (key.length === 0 || key.length > 600) throw new InboxError("validation_error", "key: a pull request's key from the list.", { field: "key" });
          const asked = { pulls, key, scope: scoped.scope, ...(scoped.from ? { from: scoped.from } : {}), params: url.searchParams, roots: () => pullRoots(key), ifNoneMatch: req.headers.get("if-none-match"), signal: req.signal };
          return reviewImageHttp(await (path === "/api/inbox/pulls/review-image" ? pullReviewImage(asked) : pullReviewMarkdownImage(asked)));
        }
        // The package changes card under a package.json or lockfile the diff changes (inbox-package-changes.ts): the
        // shared service's rows, from the diff at the head the window names; never npm.
        if (path === "/api/inbox/pulls/package-changes") {
          const key = url.searchParams.get("key") ?? "";
          const scoped = pullDiffScopeOf(url.searchParams);
          if (!scoped) throw new InboxError("validation_error", "scope: layer, stack, range with from (a layer's key) or since with from (a commit).", { field: "scope" });
          if (key.length === 0 || key.length > 600) throw new InboxError("validation_error", "key: a pull request's key from the list.", { field: "key" });
          const out = await pullPackageChanges({ pulls, key, scope: scoped.scope, ...(scoped.from ? { from: scoped.from } : {}), params: url.searchParams, roots: () => pullRoots(key), cardOn: packageCardOn(loadConfig()) });
          return Response.json(out.body, { status: out.status, headers: { "Cache-Control": "no-store" } });
        }
        if (path === "/api/inbox/pulls/file") {
          const key = url.searchParams.get("key") ?? "";
          const scoped = pullDiffScopeOf(url.searchParams);
          if (!scoped) throw new InboxError("validation_error", "scope: layer, stack, range with from (a layer's key) or since with from (a commit).", { field: "scope" });
          const { scope, from } = scoped;
          if (key.length === 0 || key.length > 600) throw new InboxError("validation_error", "key: a pull request's key from the list.", { field: "key" });
          const filePath = changedFilePath(url.searchParams.get("path"));
          try {
            const [oldId, newId] = [url.searchParams.get("old"), url.searchParams.get("new")];
            const ids = oldId && newId && /^[0-9a-f]{7,64}$/.test(oldId) && /^[0-9a-f]{7,64}$/.test(newId) ? { oldId, newId } : null;
            // Only a file the diff changes: the route is for that diff's arrows, not for any file whose blob id one knows.
            // Parsed once per diff (`changedFileOf`): the PR page asks for every changed file as it nears the viewport.
            const head = ids ? null : url.searchParams.get("head");
            const pinned = head && /^[0-9a-f]{40,64}$/.test(head) ? head : null;
            const answer = ids || pinned ? await pulls.diff(key, scope, from, pinned ?? undefined) : null;
            const changed = answer ? changedFileOf(answer, filePath) : null;
            if (answer && (!changed || (pinned && (answer.head_sha !== pinned || (changed.status !== "modified" && changed.status !== "renamed"))))) {
              return json({ serverSession, oldContent: null, newContent: null });
            }
            const check = ids ?? (pinned && changed ? { patch: changed.patch } : null);
            return json({ serverSession, ...(await pulls.fileContents(key, scope, filePath, check ? await pullRoots(key) : [], check, changed?.oldPath, from, req.signal)) });
          } catch (cause) {
            if (cause instanceof InboxPullsError) return json({ error: cause.message, code: cause.code }, 404);
            throw cause;
          }
        }
        const { projectsByRepo, wanted, hosts } = await pullProjects();
        // `others=1`: the person has the Others view open, so Others is read as often as the list. `everywhere=1`: the
        // Pull requests page, the person's own PRs in any repository (approval "inbox-pr-dashboard"). `machines=1` with
        // it: the linked machines' boards too, read beside this one and never waited for (a machine's door never passes
        // `machines`): what each had once this list is done, the rest on the window's next read (`pending`).
        const everywhere = url.searchParams.get("everywhere") === "1";
        const refresh = url.searchParams.get("refresh") === "1";
        const far = everywhere && url.searchParams.get("machines") === "1" ? machines.pullLists(refresh) : null;
        const listed = await pulls.list(wanted, { refresh, others: url.searchParams.get("others") === "1", everywhere, hosts });
        // Risk is judged for the projects' PRs only, as before: the page never starts an agent on a repository it doesn't work in.
        pullRisk.assess(everywhere ? listed.pulls.filter((pull) => projectsByRepo.has(`${pull.host}/${pull.repo}`.toLowerCase())) : listed.pulls, { covered: pulls.othersCovered(listed), board: everywhere });
        pullRiskAuto?.resume();
        // Only this list's authors: a host it did not list (project removed, CLI signed out) keeps no login.
        pullAvatars.allowOnly(listed.hosts.map(({ host }) => ({ host, avatars: pulls.avatarUrls(host) })));
        const owners = new Map([...(await branchService.owners(listed.pulls, projectsByRepo)), ...pullOwnersNow()]);
        const links = linkInboxPulls(listed.pulls, pullLinkStore, projectsByRepo, owners);
        adoptStartedThreads(listed.pulls, links, owners);
        // The Board is optional: a card that links a PR is a quiet extra, only while the Board is on.
        const cards = boardOn() ? pullCards(listed.pulls, store.listCards({ inbox: "all" })) : {};
        // Hidden PRs leave the window's lists (a linked machine reading this board gets them all: its window hides by its own).
        // A record goes only when a read sees its PR merged or closed: a PR this read does not list is kept.
        const byWindow = fromDeviceDoor.get(req)?.platform !== MACHINE_PLATFORM;
        let settled = pullHidden.settle(listed.pulls);
        notePullThreads(listed.pulls, links);
        const own = { ...listed, pulls: pullLooked.on(listed.pulls), links, projects: Object.fromEntries(projectsByRepo), cards };
        const farBoards = far ? far() : [];
        const board = farBoards.length > 0 ? mergePullBoards(own, farBoards) : own;
        if (farBoards.length > 0) settled = pullHidden.settle(board.pulls) || settled;
        if (settled) pullHiddenChanged();
        pullReviewed.settle(board.pulls);
        pullDocket.settle(board.pulls);
        return json({ serverSession, ...board, ...(byWindow ? { pulls: pullHidden.shown(board.pulls), hidden: hiddenList(), hidden_repos: pullHidden.repos(), marked_reviewed: pullReviewed.all(), docket: pullDocket.all() } : {}) });
      }
      // Reviews (approval "inbox-reviews-page"; inbox-reviews.ts and core's inbox-reviews.ts): one row per thread with
      // a review card (the same thread the Inbox lists, never a copy), with the PRs it owns, plus the listed PRs no
      // review thread owns. The PR part is the pulls list's own read (same cache, same hosts). Same guards as the
      // pulls list: refused before anything runs (no git, gh or glab) while Code review is off.
      // Ship (inbox-ship-routes.ts): ship a pull request, stop, read the ships and a ship's log.
      if (path.startsWith("/api/inbox/ships")) {
        const answer = await shipRoutes(req, path, url);
        if (answer) return answer;
      }
      if (path === "/api/inbox/reviews") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        // `cached`: the store changed, not the forge: the rows again from what the forges last answered.
        // Never a forge call: nothing read yet answers `cold`, and the next real read brings the rows.
        const cached = url.searchParams.get("cached") === "1";
        if (cached && !lastReviewsRead) return json({ serverSession, cold: true });
        const last = cached ? lastReviewsRead : null;
        const { projectsByRepo, wanted, hosts } = last ?? (await pullProjects());
        const listed = last?.listed ?? (await pulls.list(wanted, { refresh: url.searchParams.get("refresh") === "1", others: url.searchParams.get("others") === "1", hosts }));
        lastReviewsRead = { projectsByRepo, wanted, hosts, listed };
        if (!cached) shipWatch.saw(listed.pulls);
        pullRisk.assess(listed.pulls, { covered: pulls.othersCovered(listed) });
        pullRiskAuto?.resume();
        // A reported branch's thread owns the person's own PR on that branch (the person's own choice still wins).
        const branchOwners = await branchService.owners(listed.pulls, projectsByRepo);
        const owners = new Map([...branchOwners, ...pullOwnersNow()]);
        const links = linkInboxPulls(listed.pulls, pullLinkStore, projectsByRepo, owners);
        // Hidden PRs (inbox-pull-hidden.ts) are left out of the rows, never out of the records below; a linked machine's read gets them all.
        const byWindow = fromDeviceDoor.get(req)?.platform !== MACHINE_PLATFORM;
        if (!cached && pullHidden.settle(listed.pulls)) pullHiddenChanged();
        if (!cached) pullReviewed.settle(listed.pulls);
        if (!cached) pullDocket.settle(listed.pulls);
        if (!cached) notePullThreads(listed.pulls, links);
        if (!cached) adoptStartedThreads(listed.pulls, links, owners);
        const shownPulls = byWindow ? pullHidden.shown(listed.pulls) : listed.pulls;
        const hiddenKeys = byWindow ? listed.pulls.filter((pull) => pullHidden.has(pull.key)).map((pull) => pull.key) : [];
        const stacks = inboxPullStacks(shownPulls);
        const pullReasons = new Map<string, InboxPullReason>(inboxPullItems(stacks, (pull) => !!links[pull.key]).map((item) => [item.stack.id, item.reason]));
        const threads = reviewIndex.threads();
        const changes = inboxReviewLandingChanges({ threads, pulls: listed.pulls, links, landed: pullOwners.landings() });
        pullOwners.land(changes.record, changes.forget);
        if (!cached) pullStates.look({ threads, pulls: listed.pulls, hosts: listed.hosts, owners: pullOwners.all(), landed: pullOwners.landings(), repoHidden: (repo) => pullHidden.hasRepo(repo) });
        // A New review's row shows until its thread is archived or gone.
        // A reported branch's thread is a review thread from its first report (Branch reviews, while on).
        // Only the person's own read (not a linked machine's) tries a failed branch judgment once more.
        const started = new Map<string, InboxReviewStart>(await branchService.started(fromDeviceDoor.get(req)?.platform !== MACHINE_PLATFORM));
        for (const [threadId, start] of pullOwners.started()) {
          const row = store.listRow(threadId);
          if (row && !inboxRowArchived(row)) started.set(threadId, { ...start, name: row.thread_name ?? row.subject });
        }
        const allOwners = new Map([...branchOwners, ...pullOwners.all()]);
        // The PRs whose ship merged and still says so, here and on each linked machine (that machine's as last read,
        // never waited for; a linked machine reading this list gets this machine's own).
        const shipList = [...ships.all(), ...(byWindow ? machines.mergedShips() : [])];
        const shipMerged = shipsMergedShown(shipList);
        // A PR seen landed before its ship's watch marks it merged keeps its row in between.
        const shipGoing = new Set(shipList.filter(shipActive).map((ship) => ship.key));
        // A teammate's PR leaves the list once merged: the thread the person tied it to keeps it while Merged shows.
        linkUnlistedPulls(shipMerged.keys(), links, pullLinkStore, owners);
        const rows = reviewRowsIn(store, shownInbox(url), reviewRowsShown(
          inboxReviewRows({ threads, stacks, links, pulls: shownPulls, pullReasons, landed: pullOwners.landings(), owners: allOwners, posted: pullOwners.posted(), started, ended: (threadId) => threadAgent(pullLinkStore, threadId)?.ended === true, shipMerged, shipActive: shipGoing }),
          hiddenKeys,
          (key) => links[key]?.thread_id ?? allOwners.get(key)?.thread_id ?? null,
        ), projectsByRepo);
        // Branch reviews: the branches agents reported on each linked machine, as last read (never waited for). A
        // linked machine reading this list gets this machine's own rows only.
        const branchesOn = branchReviewsOn();
        const farBranches = branchesOn && fromDeviceDoor.get(req)?.platform !== MACHINE_PLATFORM ? machines.branchLists()() : null;
        if (farBranches) rows.push(...farBranches.rows.filter((row) => !row.machine || machines.inInbox(shownInbox(url), row.machine.id, row.thread_id)).map(inboxFarBranchReviewRow));
        return json({ serverSession, fetched_at: listed.fetched_at, hosts: listed.hosts, rows, projects: Object.fromEntries(projectsByRepo), ...(branchesOn ? { branch_reviews: true } : {}), ...(farBranches?.pending ? { branches_pending: true } : {}), ...(byWindow ? { hidden: hiddenList(), hidden_repos: pullHidden.repos(), marked_reviewed: pullReviewed.all(), docket: pullDocket.all() } : {}) });
      }
      // New review's Pull request link: what a pasted link is. One read of that one PR, unless the list already has it.
      if (path === "/api/inbox/reviews/link") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        const link = inboxReviewLinkOf(url.searchParams.get("ref") ?? "");
        if (!link) return json({ serverSession, ok: false, reason: "not_a_link" });
        if ("unsupported" in link) return json({ serverSession, ok: false, reason: link.unsupported });
        const { ref } = link;
        const cli = ref.platform === "gitlab" ? ("glab" as const) : ("gh" as const);
        const pull = pulls.find(ref.key) ?? (await readUnlistedPull(ref));
        if (pull) linkReads.set(ref.key, pull);
        if (!pull) return json({ serverSession, ok: false, reason: "unreadable", cli, host: ref.host });
        const { projectsByRepo } = await pullProjects();
        const owner = pullOwners.get(ref.key);
        const row = owner ? store.listRow(owner.thread_id) : null;
        const inReview = owner && row && !inboxRowArchived(row) && threadAgent(pullLinkStore, owner.thread_id)?.ended !== true;
        return json({ serverSession, ok: true, cli, pull, projects: projectsByRepo.get(`${ref.host}/${ref.repo}`.toLowerCase()) ?? [], thread_id: inReview ? owner.thread_id : null });
      }
      // New review's change summary: what `plannotator review` would show for a project's local changes. Same guards.
      if (path === "/api/inbox/reviews/changes") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        const project = store.project(url.searchParams.get("project") ?? "");
        const changes = url.searchParams.get("changes");
        if (!project || (changes !== "uncommitted" && changes !== "last" && changes !== "branch")) return json({ error: "A project and which changes.", code: "validation_error" }, 400);
        // A named branch's whole diff or last commit (Reviews' "On this computer", New review's Branch row), not the
        // checked-out one's; `folder=` a worktree of this project; `base=` the base a whole branch is against. Each is
        // checked before any diff (inbox-review-where.ts): a local branch, a worktree git lists; else refused, plainly.
        const named = changes === "branch" || changes === "last" ? url.searchParams.get("branch") : null;
        const where = await localRefs.where(project, { folder: url.searchParams.get("folder"), branch: named, base: changes === "branch" ? url.searchParams.get("base") : null });
        if ("refused" in where) return json({ error: where.refused, code: "validation_error" }, 400);
        // A branch's diff that can't be read, or is past its cap, is said so, never "No changes" (the box would move To).
        return await readInboxReviewChanges(where.top, changes, where.branch, undefined, where.base).then(json, (cause: unknown) =>
          cause instanceof BranchDiffTooLarge ? json({ error: cause.message, code: "diff_too_large" }, 413) : json({ error: cause instanceof Error ? cause.message : "The diff could not be read.", code: "git_failed" }, 500),
        );
      }
      // Reviews' "On this computer" (inbox-local-work.ts): this computer's work in no PR, and a row's diff, read only.
      // The window's own reads: never through the door, never a program without the window's same-origin mark.
      if (path === "/api/inbox/reviews/local" || path === "/api/inbox/reviews/local/diff" || path === "/api/inbox/reviews/local/refs" || path === "/api/inbox/reviews/local/comments") {
        const comments = path === "/api/inbox/reviews/local/comments";
        if (req.method !== "GET" && !(comments && req.method === "POST")) return json({ error: comments ? "Use GET or POST." : "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        // An agent's read by command on this computer (`plannotator inbox pulls branches|branch-diff`, the mark every
        // command sends): the list and a diff only, never the person's comments on local work.
        const commandRead = req.method === "GET" && !comments && req.headers.get(INBOX_AGENT_READER_HEADER) === INBOX_AGENT_READER;
        if (fromDeviceDoor.get(req) || (!commandRead && req.headers.get("sec-fetch-site")?.trim().toLowerCase() !== "same-origin")) {
          return json({ error: "Only the Inbox window reads this computer's local work.", code: "window_only" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        // `?project=`: a list filtered to one project gets all of its rows, up to the cap, whatever the others have.
        // `keep=<row key>` (its +): what the person opened there, each read again (inbox-local-refs.ts), at most 20.
        if (path === "/api/inbox/reviews/local") {
          const keep = url.searchParams.getAll("keep");
          const inbox = shownInbox(url);
          const isIn = projectsIn(store, inbox);
          const [answer, kept] = await Promise.all([localWork.list(url.searchParams.get("project") || null, inbox === "all" ? null : isIn), keep.length > 0 ? localRefs.kept(keep) : null]);
          // A folder of no project shows in every Inbox: it was opened by hand.
          return json({ serverSession, ...answer, ...(kept ? { kept: kept.filter((row) => !row.project_id || isIn([row.project_id])) } : {}) });
        }
        // The + (inbox-local-refs.ts): the projects, or one project's worktree folders and branches.
        if (path === "/api/inbox/reviews/local/refs") {
          const id = url.searchParams.get("project");
          if (id === null) {
            const isIn = projectsIn(store, shownInbox(url));
            const answer = await localRefs.projects();
            return json({ serverSession, ...answer, projects: answer.projects.filter((one) => isIn([one.project_id])) });
          }
          const project = store.project(id);
          if (!project) return json({ error: "A project, and a branch or none.", code: "validation_error" }, 400);
          const answer = await localRefs.refs(project).catch(() => undefined);
          if (answer === undefined) return json({ error: "The branches could not be read.", code: "git_failed" }, 500);
          if (!answer) return json({ error: "This project's folder isn't a git repository on this computer.", code: "not_git" }, 404);
          return json({ serverSession, ...answer });
        }
        // The person's comments on a piece of local work, with no thread and no agent (inbox-local-review.ts).
        if (comments) {
          const write = req.method === "POST";
          const body = write ? (((await readBody(req)) as Record<string, unknown> | null) ?? {}) : null;
          if (body && checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
          const asked = body ?? Object.fromEntries(url.searchParams);
          // A base named: the project's default branch, so `&base=main` keys as the work on the default base does.
          const sinceOf = typeof asked.base === "string" && asked.base && typeof asked.project === "string" ? store.project(asked.project) : null;
          const answer = localReviewCommentsRoute(localReviews, asked, write, (id) => !!store.project(id), inboxPullSafeBranch, sinceOf ? await localRefs.defaultBase(sinceOf).catch(() => null) : null);
          return json(answer.status === 200 ? { serverSession, ...answer.body } : answer.body, answer.status);
        }
        const projectId = url.searchParams.get("project");
        const project = store.project(projectId ?? "");
        const branch = url.searchParams.get("branch");
        // `folder=` (the +): a worktree git lists for that project's repository, or a folder the folder opener's own
        // rules accept (no project then); never a path taken as given (inbox-local-refs.ts).
        const folder = url.searchParams.get("folder");
        // New review's Branch row (inbox-review-where.ts): `changes=` one kind of a worktree's changes (`folder=`, a
        // worktree git lists for the project, nothing else), a branch's last commit by ref, `base=` a whole branch's base.
        const changesOf = url.searchParams.get("changes");
        const kind = changesOf === "uncommitted" || changesOf === "last" || changesOf === "branch" ? changesOf : null;
        const base = url.searchParams.get("base");
        if (folder !== null && kind === null) {
          if (branch !== null || base !== null || (projectId && !project) || !localFolderFormOk(folder)) return json({ error: "A project, and a branch or none.", code: "validation_error" }, 400);
          try {
            const answer = await localRefs.diff(project, folder);
            if (!answer) return json({ error: "This folder isn't a git repository on this computer.", code: "not_git" }, 404);
            return json({ serverSession, ...answer });
          } catch (cause) {
            if (cause instanceof BranchDiffTooLarge) return json({ error: cause.message, code: "diff_too_large" }, 413);
            return json({ error: cause instanceof Error ? cause.message : "The diff could not be read.", code: "git_failed" }, 500);
          }
        }
        // `changes=last` (the review page, LocalReview.tsx): the checked-out commit's own diff, or a named branch's.
        const last = kind === "last";
        if (!project || (branch !== null && !inboxPullSafeBranch(branch))) return json({ error: "A project, and a branch or none.", code: "validation_error" }, 400);
        const where = folder !== null || branch !== null || base !== null ? await localRefs.where(project, { folder, branch, base }) : null;
        if (where && "refused" in where) return json({ error: where.refused, code: "validation_error" }, 400);
        try {
          if (where?.folder) return json({ serverSession, ...(await localRefs.diffIn(project, where.folder, kind!, where.base)) });
          const answer = await localWork.diff(project, branch, last, where?.base ?? null);
          if (!answer) return json({ error: "This project's folder isn't a git repository on this computer.", code: "not_git" }, 404);
          return json({ serverSession, ...answer });
        } catch (cause) {
          // Past the cap: said, never a cut diff.
          if (cause instanceof BranchDiffTooLarge) return json({ error: cause.message, code: "diff_too_large" }, 413);
          return json({ error: cause instanceof Error ? cause.message : "The diff could not be read.", code: "git_failed" }, 500);
        }
      }
      // Branch reviews (inbox-branch-service.ts): the reported branches and a reported branch's Rank. Refused before any
      // git while Branch reviews (or Code review) is off.
      if (path === "/api/inbox/reviews/branches" || path === "/api/inbox/reviews/branches/rank") {
        const rank = path === "/api/inbox/reviews/branches/rank";
        if (req.method !== (rank ? "POST" : "GET")) return json({ error: rank ? "Use POST." : "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!branchReviewsOn()) return json({ error: "Branch reviews are off.", code: "branch_reviews_off" }, 409);
        if (!rank) return json({ serverSession, reports: await branchService.rows() });
        const body = (await readBody(req)) as { thread_id?: unknown };
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (!isInboxId("msg", body?.thread_id)) return json({ error: "thread_id: a reported branch's thread.", code: "validation_error" }, 400);
        return json({ serverSession, started: await branchService.rank(body.thread_id) });
      }
      // System's project setup (inbox-system-setup.ts): the projects found on this Mac with a git remote, and the
      // save of one project's setup.json. Owner only, same origin, and only while System is on.
      if (path === "/api/inbox/system/setup") {
        // Awaited: a thrown InboxError reaches this handler's error answer.
        return await systemSetupRoute(req, {
          dataDir,
          repoOf: async (root: string) => repos.get(root) ?? (await repos.refresh(root)),
          store,
          serverSession,
          systemOn,
          readBody,
          json,
        });
      }
      // System's reads (inbox-system.ts): the projects with their drawing's state, one project's drawing, and the open
      // PRs whose files touch it (the pulls list's own read and cached patches). Same guards as the setup route.
      if ((SYSTEM_READ_PATHS as readonly string[]).includes(path)) {
        return await systemReadRoute(req, path, {
          dataDir,
          repoOf: async (root: string) => repos.get(root) ?? (await repos.refresh(root)),
          store,
          serverSession,
          systemOn,
          listPulls: async () => (await pulls.list((await pullProjects()).wanted)).pulls,
          patchOf: async (key: string) => (await pulls.diff(key, "layer")).patch,
          filesCache: systemFiles,
          json,
        });
      }
      // Pull requests: the person hands a PR (or a stack's PRs) to an agent's thread, the one compose's Send (to a
      // live session, or to an agent it launches) just started for it. The Inbox keeps that choice
      // (inbox/pull-links.json); verdicts and Reply go there. Same guards as the list.
      if (path === "/api/inbox/pulls/owner") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        if (!pullWriteFromWindow(req)) return json(INBOX_MACHINE_PULL_WINDOW_ONLY_BODY, 403);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const keys = Array.isArray(body.keys) ? body.keys : null;
        if (!keys || keys.length === 0 || keys.length > INBOX_PULL_OWNER_KEYS_MAX || !keys.every((k: unknown) => typeof k === "string" && k.length > 0 && k.length <= 600)) {
          throw new InboxError("validation_error", `keys: 1 to ${INBOX_PULL_OWNER_KEYS_MAX} pull request keys from the list.`, { field: "keys" });
        }
        // `validate_only` with `project_id`: may these PRs go to an agent in that project? Asked before the hand-off is
        // sent, so nothing reaches an agent that the Inbox would then refuse to keep as the PRs' owner.
        const validateOnly = body.validate_only === true;
        const threadId = typeof body.thread_id === "string" ? body.thread_id : "";
        const projectId = validateOnly
          ? typeof body.project_id === "string" && store.project(body.project_id)
            ? store.canonicalProjectId(body.project_id)
            : null
          : threadId
            ? pullLinkStore.threadProject(threadId)
            : null;
        if (!projectId) {
          throw validateOnly
            ? new InboxError("validation_error", "project_id: a project in the Inbox.", { field: "project_id" })
            : new InboxError("validation_error", "thread_id: a thread in the Inbox.", { field: "thread_id" });
        }
        const { projectsByRepo, wanted } = await pullProjects();
        // A key this Inbox has not read yet (it restarted since the window's list): read the list once, then look again;
        // still missing while Others is being read (an Others PR), wait for that read (its own deadline) and look again.
        await findPulls(keys as string[], wanted);
        let theirs = true;
        for (const key of keys as string[]) {
          // A kept copy that is still open is acted on as the list's (inbox-pull-missing.ts).
          const pull = pullToAct(pulls, key);
          if (pull && pull.mine) theirs = false;
          if (!pull) return json(...pullMissingAnswer(pulls, key));
          if (!(projectsByRepo.get(`${pull.host}/${pull.repo}`.toLowerCase()) ?? []).includes(projectId)) {
            const field = validateOnly ? "project_id" : "thread_id";
            throw new InboxError("validation_error", `${field}: ${validateOnly ? "a project" : "a thread in a project"} of that pull request's repository.`, { field });
          }
        }
        // Already given to a thread (another window's Start a thread, a hand-off): which, so that window opens it, not a second.
        // Its own thread as the list links it: a hand-off's, or a thread started from the PR's page and not tied yet.
        if (validateOnly) {
          const links = linkInboxPulls((keys as string[]).map((key) => pullToAct(pulls, key)!), pullLinkStore, projectsByRepo, pullOwnersNow());
          return json({ serverSession, ok: true, owner: Object.values(links).find((link) => link.via === "owner")?.thread_id ?? null });
        }
        if (body.ask !== undefined && !isInboxPullAsk(body.ask)) throw new InboxError("validation_error", `ask: ${INBOX_PULL_ASKS.join(", ")}.`, { field: "ask" });
        pullOwners.set(keys as string[], threadId, { ask: body.ask ?? null, theirs });
        couplePulls(keys as string[], threadId);
        return json({ serverSession, ok: true });
      }
      // Post to GitHub/GitLab (the owner's answer C on #2590: the person chooses at the end): the review the person
      // wrote in the Inbox goes on the pull request, as `plannotator review <PR url>` posts it (the review app's
      // providers). The Inbox's only write to a forge: as the person's own gh / glab account, so only the owner may
      // (on this computer, or the owner over the tailnet); every other gh / glab call the Inbox makes reads.
      if (path === "/api/inbox/pulls/review") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const key = typeof body.key === "string" && body.key.length > 0 && body.key.length <= 600 ? body.key : null;
        if (!key) throw new InboxError("validation_error", "key: a pull request key from the list.", { field: "key" });
        const action = parsePRReviewAction(body.action);
        if (!action) throw new InboxError("validation_error", "action: approve, comment or request_changes.", { field: "action" });
        const text = typeof body.body === "string" ? body.body : "";
        if (text.length > PULL_REVIEW_BODY_MAX) throw new InboxError("validation_error", `body: at most ${PULL_REVIEW_BODY_MAX} characters.`, { field: "body" });
        const fileComments = pullReviewComments(body.fileComments);
        if (!fileComments) throw new InboxError("validation_error", `fileComments: at most ${PULL_REVIEW_COMMENTS_MAX} comments, each { path, line, side, body }.`, { field: "fileComments" });
        // All of them go or none: the page forgets what it sent once the forge has it.
        const fileLevelComments = parseFileLevelComments(body.fileLevelComments);
        const fileLevelSent = Array.isArray(body.fileLevelComments) ? body.fileLevelComments.length : 0;
        if (fileLevelSent !== fileLevelComments.length || fileLevelSent > PULL_REVIEW_COMMENTS_MAX) throw new InboxError("validation_error", `fileLevelComments: at most ${PULL_REVIEW_COMMENTS_MAX} comments, each { path, body }.`, { field: "fileLevelComments" });
        if (!pulls.find(key)) await findPulls([key], (await pullProjects()).wanted);
        // A PR a thread owns but no list has (reached by its link): its own read says what the list would. Any other stays unknown.
        // A kept copy (the list no longer names it) is checked with the forge first: merged elsewhere since, refused.
        const unlisted = !pullToAct(pulls, key) && pullOwners.get(key) ? inboxPullRefOfKey(key) : null;
        const pull = (await pullToActNow(pulls, key)) ?? (unlisted ? await readUnlistedPull(unlisted) : null);
        if (!pull && unlisted) return json({ error: "Couldn't check that link. Try again.", code: "pull_unknown" }, 404);
        if (!pull) return json(...pullMissingAnswer(pulls, key));
        if (!inboxPullIsOpen(pull)) return json({ error: "That pull request is no longer open.", code: "pull_closed" }, 409);
        if (pull.platform === "bitbucket") return json({ error: "Open it on Bitbucket to post a review.", code: "pull_platform" }, 409);
        // Pinned to the commit the person read: the list's head, or the head of the patch they read (the list can be a
        // minute behind the forge). A comment or a change request: on GitHub also an older commit of this PR, as GitHub
        // takes a review there and marks what moved outdated; one no longer on the PR (a force-push) is refused for the
        // page to put its words in the review's body. GitLab likewise, at the MR version whose head is that commit. An
        // approval: only at the head the forge names now (asked below, as Merge asks it).
        const heads = [pull.head_sha, pulls.readHead(key)].filter((sha): sha is string => !!sha);
        const named = typeof body.head_sha === "string" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(body.head_sha) ? body.head_sha : null;
        const known = !!named && heads.includes(named);
        if (!known && (!named || (pull.platform !== "github" && pull.platform !== "gitlab"))) {
          if (heads.length === 0) return json({ error: "The forge did not say which commit this pull request is at. Refresh the list and try again.", code: "pull_head_unknown" }, 409);
          return json({ error: "This pull request has new commits since you read it.", code: "pull_moved" }, 409);
        }
        const commitGone = () => json({ error: "The commit you read is no longer on this pull request.", code: "pull_commit_gone" }, 409);
        if (!known && (await pulls.hasCommit(key, named!)) === false) return commitGone();
        if (!known && pull.platform === "gitlab" && fileComments.length > 0 && (await pulls.hasVersion(key, named!)) === false) return commitGone();
        const headSha = named!;
        const ref: PRRef | null =
          pull.platform === "github"
            ? (() => {
                const [owner, repo] = pull.repo.split("/");
                return owner && repo ? { platform: "github" as const, host: pull.host, owner, repo, number: pull.number } : null;
              })()
            : { platform: "gitlab" as const, host: pull.host, projectPath: pull.repo, iid: pull.number };
        if (!ref) return json({ error: "That pull request's repository can't be read here.", code: "pull_unknown" }, 404);
        // The same review twice (a second click, a replayed request): refused, never posted again. Kept while this
        // Inbox runs, for a review that fully went.
        const fingerprint = JSON.stringify([pull.key, headSha, action, text, fileComments, fileLevelComments]);
        if (postedReviews.has(fingerprint)) return json({ error: "This review is already on the pull request.", code: "already_posted" }, 409);
        // An approval acts on the commit the person saw, checked with the forge now as Merge checks it (never the list's
        // copy): a push since, an older commit still on the PR, or a forge that can't say, and nothing is approved.
        if (action === "approve") {
          const verdict = await approveHeadNow(options.refRunner ?? refCliRunner, { ...pull, platform: pull.platform }, headSha);
          if (!verdict.ok) return json({ error: verdict.message, code: verdict.code }, 409);
        }
        try {
          const submission = await submitForgeReview(options.prRuntime ?? prCommandRuntime, ref, headSha, action, text, fileComments, fileLevelComments);
          if (submission.status === "complete") {
            postedReviews.add(fingerprint);
            pullOwners.markPosted(pull.key, headSha);
            // An approval marks it reviewed (inbox-pull-reviewed.ts), at the commit the person approved.
            if (action === "approve") pullReviewed.change({ keys: [pull.key], on: true, headOf: () => headSha }, new Date());
            while (postedReviews.size > PULL_REVIEW_POSTED_MAX) postedReviews.delete(postedReviews.values().next().value!);
          }
          // The list reads the forge again on its next look: the review moved the PR's state there.
          return json({ serverSession, ok: true, prUrl: pull.url, submission });
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "The review was not posted.";
          // A refusal of the commit or its lines, or GitHub's 422 giving no reason: nothing went, and the words have a way.
          // Any other reason (your own PR, a pending review, too quickly) is the person's to read.
          if (/no commit found|commit_id|not part of the pull request|part of the (?:diff|same hunk)|\bpath could not be resolved|\(HTTP 422\)\s*$|HTTP 422: (?:Unprocessable Entity|Validation Failed)\s*$/i.test(message)) {
            // At a head the list still names, only if a force-push really took it.
            if (!known || (await pulls.hasCommit(key, headSha)) === false) return commitGone();
          }
          return json({ error: message, code: "pull_review_failed" }, 502);
        }
      }
      // Merge from the Pull requests page (approval "inbox-pr-dashboard", q-f71fc8d1): the tile popover's Merge, sent after
      // the person's second click (`confirmed`). The forge is asked again now and must say it can merge at the head the
      // person saw (`mergePull`'s guard); the merge pins that head and uses the repository's own method. A write to the
      // forge as the person's own gh / glab, so the same guards as Post: the owner only, same origin, Code review on.
      if (path === "/api/inbox/pulls/merge") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        if (!pullWriteFromWindow(req)) return json(INBOX_MACHINE_PULL_WINDOW_ONLY_BODY, 403);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const key = typeof body.key === "string" && body.key.length > 0 && body.key.length <= 600 ? body.key : null;
        if (!key) throw new InboxError("validation_error", "key: a pull request key from the list.", { field: "key" });
        const seen = typeof body.head_sha === "string" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(body.head_sha) ? body.head_sha : null;
        if (!seen) throw new InboxError("validation_error", "head_sha: the head commit the person saw.", { field: "head_sha" });
        // The second click: a request that does not say so never merges.
        if (body.confirmed !== true) return json({ error: "Confirm the merge first.", code: "merge_unconfirmed" }, 409);
        // After a restart the list may not have been read yet: read it once, as the review route does.
        if (!pulls.find(key)) await findPulls([key], (await pullProjects()).wanted);
        const pull = pullToAct(pulls, key);
        if (!pull) return json(...pullMissingAnswer(pulls, key));
        if (!inboxPullIsOpen(pull)) return json({ error: "That pull request is no longer open.", code: "pull_closed" }, 409);
        if (pull.platform === "bitbucket") return json({ error: "Merge it on Bitbucket.", code: "pull_platform" }, 409);
        const result = await mergePull(options.refRunner ?? refCliRunner, { ...pull, platform: pull.platform }, seen);
        if (!result.ok) return json({ error: result.message, code: result.code }, result.code === "pull_merge_failed" ? 502 : 409);
        // The next list shows it merged at once, even from the read cache or a forge search that still says open.
        pulls.markMerged(key);
        return json({ serverSession, ok: true, key, method: result.method, url: pull.url });
      }
      // Close and reopen from the board (approval "inbox-pr-board-bulk": Close with the count and Undo). The person's
      // action from the window: merge's guards (the owner only, same origin, Code review on, the server session). The
      // forge is asked first (`closePull` / `reopenPull`); a reopen is taken only for a PR this Inbox closed in the last
      // `PULL_REOPEN_WINDOW_MS`, so Undo can never reopen anything else.
      if (path === "/api/inbox/pulls/close" || path === "/api/inbox/pulls/reopen") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
        if (!pullWriteFromWindow(req)) return json(INBOX_MACHINE_PULL_WINDOW_ONLY_BODY, 403);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const key = typeof body.key === "string" && body.key.length > 0 && body.key.length <= 600 ? body.key : null;
        if (!key) throw new InboxError("validation_error", "key: a pull request key from the list.", { field: "key" });
        const reopen = path === "/api/inbox/pulls/reopen";
        // One line per close and per reopen, whatever its end (a throw too): kept in pull-closes.jsonl always, with the
        // PR's key; in the debug log while it is on, without it (`pull_close`, debug-log.ts). Never the title.
        const by = fromDeviceDoor.has(req) ? "machine" : "window";
        const line = (status: number, code: unknown) => {
          const fields = pullCloseFields(reopen ? "reopen" : "close", status, code, via, by);
          keepPullClose(inboxDir(dataDir), { ...fields, key: pullKeyForLog(key) });
          debugLog?.note("pull_close", fields);
        };
        const [answer, status] = await (async (): Promise<[Record<string, unknown>, number]> => {
          const closedHere = closedByInbox.get(key);
          if (reopen && !reopenAllowed(closedHere?.at, Date.now())) {
            return [{ error: `Only a pull request closed here in the last ${PULL_REOPEN_WINDOW_MS / 60_000} minutes can be reopened here.`, code: "reopen_not_closed_here" }, 409];
          }
          if (!reopen && !pulls.find(key)) await findPulls([key], (await pullProjects()).wanted);
          const pull = reopen ? (pulls.find(key) ?? closedHere?.pull) : pullToAct(pulls, key);
          if (!pull) return pullMissingAnswer(pulls, key);
          if (!reopen && !inboxPullIsOpen(pull)) return [{ error: pull.state === "merged" ? "It is already merged." : "It is already closed.", code: pull.state === "merged" ? "pull_merged" : "pull_closed" }, 409];
          if (pull.platform === "bitbucket") return [{ error: "Close it on Bitbucket.", code: "pull_platform" }, 409];
          const target = { ...pull, platform: pull.platform };
          const result = reopen ? await reopenPull(options.refRunner ?? refCliRunner, target) : await closePull(options.refRunner ?? refCliRunner, target);
          if (!result.ok) return [{ error: result.message, code: result.code }, result.code === "pull_close_failed" ? 502 : 409];
          if (reopen) {
            closedByInbox.delete(key);
            pulls.markReopened(key);
          } else {
            closedByInbox.set(key, { at: Date.now(), pull });
            pulls.markClosed(key);
          }
          return [{ serverSession, ok: true, key, url: pull.url }, 200];
        })().catch((cause: unknown) => {
          line(0, "threw");
          throw cause;
        });
        line(status, answer.code);
        return json(answer, status);
      }
      if (path === "/api/inbox/events" && req.method === "GET") {
      // Another site's page must not hold (or time) a stream of everything the Inbox holds:
      // refused like the other read routes. The phone's door and agents send no fetch metadata.
      if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
        return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
      }
      return eventStream(req, url, via);
    }
      // A window's report: its browser's notification permission for its own origin changed (inbox-windows.ts).
      if (path === "/api/inbox/window") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const windowId = parseWindowId(body.window);
        if (!windowId) throw new InboxError("validation_error", "window: 8 to 64 letters, digits, - or _.", { field: "window" });
        // `at` (additive): when the tab said it, so a `gone` that arrives after something newer is known as old.
        const at = typeof body.at === "number" && Number.isFinite(body.at) ? body.at : undefined;
        // The tab closed (its pagehide beacon, or the tab that holds the shared stream saw it go): it stops counting.
        if (body.gone === true) {
          windows.leave(windowId, at);
          return json({ notify_reach: windows.reach(notificationsState().enabled) });
        }
        const permission = parseWindowPermission(body.permission);
        if (!permission) throw new InboxError("validation_error", "permission: granted, default, denied or unsupported.", { field: "permission" });
        // `served_by` (additive): the tab whose event stream this tab listens to (tabs share one stream).
        const servedBy = body.served_by === undefined || body.served_by === null ? null : parseWindowId(body.served_by);
        if (body.served_by !== undefined && body.served_by !== null && !servedBy) {
          throw new InboxError("validation_error", "served_by: 8 to 64 letters, digits, - or _.", { field: "served_by" });
        }
        // `used` (additive): the window got focus, so `plannotator inbox --open <thread>` moves this one.
        // `thread_tab` (additive): the thread this tab shows alone ("Open in its own tab"); `--open` never moves it to another.
        windows.report(windowId, { permission, origin: parseWindowOrigin(body.origin), via, servedBy, used: body.used === true, threadTab: parseThreadTab(body.thread_tab), at });
        // `list`, `list_agents` (additive): the list it shows now, for its own stream's frames (`list=`).
        if (typeof body.list === "string") windowLists.get(windowId)?.(body.list, body.list_agents === true, at ?? 0);
        return json({ notify_reach: windows.reach(notificationsState().enabled) });
      }
      if (path === "/api/inbox/restart") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (!requestRestart()) {
          return json({ error: "This Inbox cannot restart itself; quit it and run plannotator inbox.", code: "restart_unavailable" }, 409);
        }
        return json({ ok: true, restarting: true });
      }
      // What's new and its images (inbox-whats-new-images.ts) only read public release
      // notes, so they answer every window: this computer, the owner over the tailnet
      // and a login the allow list let in. Fetching missing notes by a release's tag is limited to the versions
      // this Inbox knows, the cached release list's included (inbox-updates.ts
      // fetchableVersion), and stays inside the update-notes folder of the
      // data directory. The releases panel (inbox-whats-new-releases.ts) asks
      // GitHub for the release list at most once a day.
      if (path === "/api/inbox/whats-new" || path === INBOX_WHATS_NEW_RELEASES_PATH || path === INBOX_WHATS_NEW_IMAGE_PATH) {
        // A stored image of a release's notes: read only, never fetched here.
        if (path === INBOX_WHATS_NEW_IMAGE_PATH) return whatsNewImageRoute(req, url, dataDir);
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (path === INBOX_WHATS_NEW_RELEASES_PATH) return json(await updates.whatsNewReleases());
        // Notes this machine never saved (a version installed outside the
        // Inbox, an older release from the panel) come from the release list
        // or by the release's tag, waited for at most 3 s; past that the page
        // is told to ask again (503 notes_loading). `retry=1`: the person's
        // Try again, which asks GitHub whatever the throttle says.
        const version = url.searchParams.get("version") ?? "";
        const answer = await updates.whatsNew(version, undefined, { retry: url.searchParams.get("retry") === "1" });
        if (answer.kind === "notes") return json(answer.notes);
        if (answer.kind === "loading") {
          const res = json({ error: "Fetching the release notes…", code: "notes_loading", retry_after_ms: 1000 }, 503);
          res.headers.set("Retry-After", "1");
          return res;
        }
        if (answer.reason === "unreachable") {
          return json({ error: "Can't reach GitHub for these release notes.", code: "notes_unreachable" }, 404);
        }
        return json(
          {
            error:
              answer.reason === "checks_off"
                ? "These release notes aren't saved on this computer, and update checks are off, so the Inbox doesn't ask GitHub for them."
                : "No release notes for that version.",
            code: "notes_not_found",
          },
          404,
        );
      }
      // The update control (packages/server/inbox-updates.ts). Updating changes
      // this computer, so it answers the owner only.
      if (path === "/api/inbox/update" || path.startsWith("/api/inbox/update/")) {
        if (path === "/api/inbox/update" && req.method === "GET") return json(updates.details());
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (path === "/api/inbox/update") {
          const result = await updates.updateNow();
          if (result.outcome === "launched") return json({ ok: true, version: result.version, update: updates.current() });
          const refused: Record<string, string> = {
            locked: "An update is already running.",
            unmanaged: "This copy of Plannotator was not installed by the install script, so it can't update itself.",
            "dev-build": "This is a development build; there is nothing to update.",
            "no-release": "No newer release is known yet.",
            "up-to-date": "Plannotator is up to date.",
            "launch-failed": "The install script could not be started; see update.log.",
          };
          return json({ error: refused[result.outcome] ?? "The update could not start.", code: `update_${result.outcome.replace(/-/g, "_")}`, update: updates.current() }, 409);
        }
        if (path === "/api/inbox/update/snooze") {
          return updates.snooze() ? json({ ok: true, update: updates.current() }) : json({ error: "No update to put off.", code: "update_not_available" }, 409);
        }
        if (path === "/api/inbox/update/check") {
          const checked = await updates.checkNow();
          return json({ ...updates.details(), checked });
        }
        return json({ error: "Not found", code: "not_found" }, 404);
      }
      // Codex's account (Settings → Agents): the person's own login.
      if (path === "/api/inbox/codex/account") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
        return json({ account: await readCodexUsage() });
      }
      // OpenCode's usage (Settings → Agents): the person's own login, read by OpenCode.
      if (path === "/api/inbox/opencode/usage") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
        return json({ usage: await openCodeUsage.read() });
      }
      if (path === "/api/inbox/cloud-agents" || path.startsWith("/api/inbox/cloud-agents/")) {
        if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
        // An own start's agents are the thread's, never Settings' list.
        const cloudView = () => ({ agents: cloudAgents.listed().map(cloudAgents.view) });
        if (path === "/api/inbox/cloud-agents" && req.method === "GET") return json({ ...cloudView(), available: await cloudGate.available(cloudAgents.listed().length) });
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        // Paired agents (pairing, Test, keys, the wake address) are not behind `cloud-agents`, which is boat and Conductor alone.
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        try {
          if (path === "/api/inbox/cloud-agents") {
            const paired = await cloudAgents.pair(body);
            return json({ agent: cloudAgents.view(paired.agent), pairing: paired.pairing, setup: paired.setup, ...cloudView() });
          }
          const match = /^\/api\/inbox\/cloud-agents\/(cloud\.[0-9a-f]{12})\/(test|key|wake|pairing|remove)$/.exec(path);
          if (!match) return json({ error: "Not found", code: "not_found" }, 404);
          const [, session, action] = match as unknown as [string, string, "test" | "key" | "wake" | "pairing" | "remove"];
          if (action === "test") return json({ test: await cloudAgents.test(session), ...cloudView() });
          if (action === "key") return json({ agent: cloudAgents.view(cloudAgents.rekey(session, body)), ...cloudView() });
          if (action === "wake") return json({ agent: cloudAgents.view(cloudAgents.setWake(session, body)), ...cloudView() });
          if (action === "pairing") {
            const paired = await cloudAgents.repair(session);
            return json({ agent: cloudAgents.view(paired.agent), pairing: paired.pairing, setup: paired.setup, ...cloudView() });
          }
          return json({ removed: cloudAgents.remove(session), ...cloudView() });
        } catch (error) {
          if (error instanceof CloudAgentError) return json({ error: error.message, code: error.code, ...(error.field ? { field: error.field } : {}) }, error.code === "cloud_agent_not_found" ? 404 : 422);
          throw error;
        }
      }
      // The agents on this computer: paths in the person's home, and writes to their real agent files.
      if (path === "/api/inbox/agents" || path.startsWith("/api/inbox/agents/")) {
        // The person's own agent files. The "Update Claude Code" dialog is about this computer's `claude` and names no
        // computer: a window on another device (the tailnet, a phone's door) is never told about it.
        const agentsJson = <T extends Parameters<typeof oldClaudeCodeHere>[0]>(model: T) => json(oldClaudeCodeHere(model, thisComputersWindow(req, via)));
        if (path === "/api/inbox/agents" && req.method === "GET") return agentsJson(await agentsModel());
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (path === "/api/inbox/agents") return agentsJson(await saveAgent(body));
        if (path === "/api/inbox/agents/notes") return agentsJson(await answerNotes(body));
        if (path === "/api/inbox/agents/seen") {
          // The window's line said the last run's news and the notes written by themselves: only what it showed
          // (`report_at`: the report's time, null for none; `notes`), so news that came after its read is said next
          // time. A window without these fields (older) says all.
          const shown = seenFields(body);
          if (!shown) return json({ error: "notes must be a list of { agent, path }, report_at a string or null", code: "invalid" }, 422);
          const file = readInboxAgents(dataDir);
          const report = file.last_report;
          if (report && !report.seen && (shown.reportAt === undefined || shown.reportAt === report.at)) {
            writeInboxAgents(dataDir, { ...file, last_report: { ...report, seen: true } });
          }
          markAutoNotesSaid(shown.notes);
          return agentsJson(await agentsModel());
        }
        return json({ error: "Not found", code: "not_found" }, 404);
      }
      // Settings -> Decision data's numbers, asked for only while that section is shown. Read only, nothing kept: the
      // calculation hands the server back every few ms and stops when the reader leaves (decision-data.ts).
      // Never on the device door (not on its allowlist).
      if (path === "/api/inbox/decision-data") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const days = Number(url.searchParams.get("days") ?? "0");
        const tz = Number(url.searchParams.get("tz") ?? "0");
        const now = Date.now();
        const since = Number.isFinite(days) && days > 0 ? now - days * 86_400_000 : null;
        const input = { ...store.decisionDataInput(), deleted: await readDecisionLines(store.dir) };
        try {
          if (url.searchParams.get("format") === "csv") {
            const csv = await decisionDataCsv(input, since, req.signal);
            return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="plannotator-decisions.csv"' } });
          }
          return json(await decisionDataSummary(input, { since, until: now, tz_offset_min: Number.isFinite(tz) ? Math.max(-840, Math.min(840, tz)) : 0, now }, req.signal));
        } catch (error) {
          if (error instanceof DecisionDataAborted) return new Response(null, { status: 499 });
          throw error;
        }
      }
      // Post decisions (the thread's ⋯ More, Export decisions › Post on a pull request, and the PR card's row): the
      // thread's decisions as one comment on one of its PRs, edited in place on a later post (inbox-decision-post.ts).
      // A write to the forge as the person's own gh / glab: the review post's guards, the owner only and same origin.
      {
        const posting = INBOX_DECISION_POST_ROUTE.exec(path);
        if (posting) {
          if (req.method !== "POST") return json({ error: "Use POST." }, 405);
          if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
            return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
          }
          const body = await readBody(req);
          if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
          const result = await postThreadDecisions(store, posting[1]!, { pull: body.pull, tz: body.tz }, { runtime: options.prRuntime ?? prCommandRuntime, version, destination: loadConfig().inboxDecisionsPostTo, signedIn: (cli) => readSignedInHosts(options.refRunner ?? refCliRunner, cli), agent: inboxAgentReads(req, fromDeviceDoor.has(req)), projectRemoteOf: projectRemote });
          return json(result.status === 200 ? { serverSession, ...result.body } : result.body, result.status);
        }
      }
      // Export decisions (the thread's ⋯ More): one thread's decisions as a Markdown, HTML or JSON download. Read only,
      // the same origin as the thread's own read; the phone door carries it (inbox-decision-export.ts).
      if (INBOX_DECISION_EXPORT_ROUTE.test(path)) {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        return (await inboxDecisionExportRoute(url, store, { version, agent: inboxAgentReads(req, fromDeviceDoor.has(req)) }))!;
      }
      // Settings → Storage's sizes walk every file in the store, so only that panel asks for them, when it is shown.
      // Where Post decisions puts them (config.json `inboxDecisionsPostTo`; the Post group's "Where" in Export decisions):
      // read by any window that may post, changed by the owner only, like the post itself.
      if (path === "/api/inbox/settings/decisions-post") {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (req.method === "GET") return json({ serverSession, post_to: decisionPostDestinationOf(loadConfig().inboxDecisionsPostTo) });
        if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (!DECISION_POST_DESTINATIONS.includes(body.post_to as never)) throw new InboxError("validation_error", "post_to: description, comment or both.", { field: "post_to" });
        saveConfig({ inboxDecisionsPostTo: body.post_to as "description" | "comment" | "both" });
        const saved = decisionPostDestinationOf(loadConfig().inboxDecisionsPostTo);
        if (saved !== body.post_to) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
        return json({ serverSession, post_to: saved });
      }
      if (path === "/api/inbox/sem-diff") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        return json({ advert: (await semDiffAssets.advert()) ?? null });
      }
      if (path === "/api/inbox/settings/storage") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        return json(await store.diskUsageInTurns());
      }
      // Settings → Capabilities' switches alone, for a linked computer's window (the door's `GET capabilities`); the door's
      // `POST capabilities` writes them through the settings route below, with those keys only.
      if (path === "/api/inbox/capabilities") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        return json({ capabilities: inboxCapabilitySwitchesOf(settingsModel(via, null)) });
      }
      // An agent's `plannotator inbox capability` (inbox-capability-agent.ts): this computer's own, never a device door's.
      if (path === "/api/inbox/capability") {
        const answer = await capabilityRoute(req, url, capabilityAgent, readBody, fromDeviceDoor.has(req));
        if (answer) return answer;
      }
      // An agent's `plannotator inbox canvas` (inbox-canvas-agent.ts): this computer's own, only while the canvas is on.
      if (path === "/api/inbox/canvas/agent") {
        const answer = await canvasAgentRoute(req, url, { canvas, on: () => canvasCap.on(), readBody, fromDeviceDoor: fromDeviceDoor.has(req) });
        if (answer) return answer;
      }
      // Swarm (inbox-swarm-route.ts): an agent's `plannotator inbox swarm` (never a device door's), and the ghost pane's.
      if (path === "/api/inbox/swarm") {
        const answer = await swarmRoute(req, url, swarmCtx, readBody, fromDeviceDoor.has(req));
        if (answer) return answer;
      }
      if ((path.endsWith("/swarm") || path.endsWith("/swarm/add") || path.endsWith("/swarm/start")) && path.startsWith("/api/inbox/threads/")) {
        const answer = await swarmWindowRoute(req, url, swarmCtx, readBody);
        if (answer) return answer;
      }
      // Ship it on a thread (inbox-ship-it.ts), behind no switch: a window's, a phone's and a linked computer's (the door).
      if (path.startsWith("/api/inbox/threads/") && path.endsWith("/ship-it")) {
        const answer = await shipItRoute(req, path, shipIt, store, readBody, serverSession);
        if (answer) return answer;
      }
      // `coordinator` (inbox-coordinator-routes.ts): the window's, and a linked computer's window through the door; the plain 404 while the switch is off.
      if (path.startsWith("/api/inbox/coordinators")) {
        const answer = await coordinatorRoutes(req, path);
        if (answer) return answer;
      }
      // An agent's `plannotator inbox coordinator` (inbox-coordinator-agent.ts): never a device door's; the plain 404 while off.
      if (path === "/api/inbox/coordinator") {
        const answer = await coordinatorAgentRoute(req, url, fromDeviceDoor.has(req));
        if (answer) return answer;
      }
      if (path === "/api/inbox/settings/sources" || path === "/api/inbox/settings/rule-changes") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        return json(path.endsWith("sources") ? inboxSettingsSources(loadConfig()) : { removed: ruleChanges.removed(rulesOfConfig(loadConfig())) });
      }
      if (path === "/api/inbox/reactions") return req.method === "GET" ? json(reactionsWire(reactionsState())) : json({ error: "Use GET." }, 405);
      if (path === "/api/inbox/settings") {
        if (req.method === "GET") {
          // The page's load id (api.ts): kept with a claim's stamp as a record (`inboxReveals.shownLoad`).
          const load = revealLoadId(req.headers.get("x-plannotator-load"));
          connectPillOff.check();
          return json(settingsModel(via, url.searchParams.get("store") !== "0" ? await store.diskUsageInTurns() : null, load));
        }
        if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const updateSwitches = body.update_check !== undefined || body.auto_update !== undefined || body.auto_reload !== undefined;
        if (
          body.inbox_tool === undefined &&
          body.notifications === undefined &&
          body.sound === undefined &&
          body.tailscale === undefined &&
          body.theme === undefined &&
          body.text_size === undefined &&
          body.font === undefined &&
          // `favicon`: what an older window still sends from its old Favicon row. Taken and ignored: there is one favicon.
          body.favicon === undefined &&
          body.reactions === undefined &&
          body.reaction_change === undefined &&
          body.rows === undefined &&
          body.rows_undo === undefined &&
          body.sidebar === undefined &&
          body.diff_style === undefined &&
          body.diff_options === undefined &&
          body.review_analysis === undefined &&
          body.experimental === undefined &&
          body.tour === undefined &&
          body.prompts === undefined &&
          body.board === undefined &&
          body.decision_mode === undefined &&
          body.steps === undefined &&
          body.agent_status === undefined &&
          body.float_drafts === undefined &&
          body.mark_read_warning === undefined &&
          body.straight_in === undefined &&
          body.split_view === undefined &&
          body.thread_ticks === undefined &&
          body.code_review === undefined &&
          body.full_inbox === undefined &&
          body.system === undefined &&
          body.scheduled_threads === undefined &&
          body.chapter_diagrams === undefined &&
          body.canvas === undefined &&
          body.cookie_host === undefined &&
          body.start_at_login === undefined &&
          body.voice === undefined &&
          body.show_archived === undefined &&
          !updateSwitches
        ) {
          throw new InboxError("validation_error", "body: inbox_tool, notifications, sound, tailscale, theme, text_size, font, reactions, reaction_change, rows, sidebar, diff_style, diff_options, review_analysis, experimental, tour, prompts, board, decision_mode, steps, agent_status, float_drafts, mark_read_warning, straight_in, split_view, thread_ticks, code_review, full_inbox, system, scheduled_threads, chapter_diagrams, canvas, voice, update_check, auto_update, auto_reload, show_archived, start_at_login or cookie_host is required.");
        }
        // System: a malformed value throws here.
        system.check(body);
        canvasCap.check(body);
        scheduledCap.check(body);
        const promptsChange = body.prompts === undefined ? undefined : parseInboxPromptsChange(body.prompts);
        let tailscaleChange: { on: boolean; replaceExposed: boolean } | undefined;
        if (body.tailscale !== undefined) {
          const value = body.tailscale as { on?: unknown; replace_exposed?: unknown } | null;
          if (
            !value ||
            typeof value !== "object" ||
            Array.isArray(value) ||
            typeof value.on !== "boolean" ||
            (value.replace_exposed !== undefined && typeof value.replace_exposed !== "boolean") ||
            Object.keys(value).some((key) => key !== "on" && key !== "replace_exposed")
          ) {
            throw new InboxError("validation_error", "tailscale: { on: boolean, replace_exposed?: boolean }.", { field: "tailscale" });
          }
          tailscaleChange = { on: value.on, replaceExposed: value.replace_exposed === true };
        }
        // Every part is checked before anything is written, and the tailnet
        // change (the one that can be refused: the env var, Tailscale itself)
        // goes first, so a refusal never leaves the others half saved.
        if (body.notifications !== undefined) saveNotifications(body.notifications, true);
        if (body.sound !== undefined) saveSound(body.sound, true);
        if (body.inbox_tool !== undefined) saveInboxTool(body.inbox_tool, true);
        if (updateSwitches) saveUpdateSwitches(body, true);
        if (body.theme !== undefined) saveTheme(body.theme, true);
        if (body.text_size !== undefined) saveTextSize(body.text_size, true);
        if (body.font !== undefined) saveFont(body.font, true);
        const reactionsChange = body.reactions !== undefined || body.reaction_change !== undefined;
        if (reactionsChange) saveReactions(body, true);
        if (body.rows !== undefined) saveRows(body.rows, true);
        if (body.sidebar !== undefined) saveSidebar(body.sidebar, true);
        const diffOptionsChange = body.diff_style !== undefined || body.diff_options !== undefined;
        if (diffOptionsChange) saveDiffOptions(body, true);
        if (body.review_analysis !== undefined) saveReviewAnalysis(body.review_analysis, true);
        if (body.experimental !== undefined) saveExperimental(body.experimental, true);
        if (body.tour !== undefined) saveTour(body.tour, true);
        if (body.board !== undefined) saveBoard(body.board, true);
        if (body.decision_mode !== undefined) saveDecisionMode(body.decision_mode, true);
        if (body.steps !== undefined) saveSteps(body.steps, true);
        if (body.agent_status !== undefined) agentStatus.save(body.agent_status, true);
        if (body.float_drafts !== undefined) saveFloatDrafts(body.float_drafts, true);
        if (body.mark_read_warning !== undefined) saveMarkReadWarning(body.mark_read_warning, true);
        if (body.straight_in !== undefined) saveStraightIn(body.straight_in, true);
        if (body.split_view !== undefined) saveSplitView(body.split_view, true);
        if (body.thread_ticks !== undefined) saveThreadTicks(body.thread_ticks, true);
        if (body.code_review !== undefined) saveCodeReview(body.code_review, true);
        if (body.full_inbox !== undefined) await reviewOnly.save(body.full_inbox, true);
        if (body.chapter_diagrams !== undefined) saveChapterDiagrams(body.chapter_diagrams, true);
        if (body.cookie_host !== undefined) saveCookieHostSwitch(body.cookie_host, true);
        const startAtLogin = body.start_at_login === undefined ? undefined : checkStartAtLogin(body.start_at_login);
        if (body.voice !== undefined) voice.save(body.voice, true);
        const showArchivedOn = body.show_archived === undefined ? undefined : showArchivedSwitch(body.show_archived);
        const tailnet = tailscaleChange === undefined ? tailscale.state() : await tailscale.set(tailscaleChange.on, { via, replaceExposed: tailscaleChange.replaceExposed });
        // After the tailnet change, so a tailnet refusal saves nothing; the cookie switch can be
        // refused too (the env var, another urlHost), so it comes before the other saves.
        const cookieHost = body.cookie_host === undefined ? undefined : saveCookieHostSwitch(body.cookie_host);
        if (startAtLogin !== undefined) saveStartAtLogin(startAtLogin);
        const notifications = body.notifications === undefined ? notificationsState() : saveNotifications(body.notifications);
        const sound = body.sound === undefined ? soundState() : saveSound(body.sound);
        const inboxTool = body.inbox_tool === undefined ? inboxToolState() : saveInboxTool(body.inbox_tool);
        const updateState = updateSwitches ? saveUpdateSwitches(body) : updatesState();
        if (updateSwitches) updates.refresh();
        const theme = body.theme === undefined ? themeState() : saveTheme(body.theme);
        const textSize = body.text_size === undefined ? textSizeState() : saveTextSize(body.text_size);
        const font = body.font === undefined ? fontState() : saveFont(body.font);
        const reactions = reactionsWire(reactionsChange ? saveReactions(body) : reactionsState());
        // `rows_by`: an agent's command says who it is (`plannotator inbox rows set`). `rows_undo`: the look before the last
        // save, put back (with no `rows`); with nothing to put back the answer says `rows_undone: false`.
        const rowsBy = inboxRowsBy(body.rows_by);
        const rowsUndone = body.rows === undefined && body.rows_undo === true ? undoRows(rowsBy) : null;
        const rows = { ...rowsWire(rowsUndone ?? (body.rows === undefined ? rowsState() : saveRows(body.rows, false, rowsBy))), ...(body.rows_undo === true ? { rows_undone: rowsUndone !== null } : {}) };
        const sidebar = sidebarWire(body.sidebar === undefined ? sidebarState() : saveSidebar(body.sidebar));
        const diffOptions = diffOptionsChange ? saveDiffOptions(body) : diffOptionsState();
        const reviewAnalysis = body.review_analysis === undefined ? reviewAnalysisState() : saveReviewAnalysis(body.review_analysis);
        const experimental = body.experimental === undefined ? experimentalState() : saveExperimental(body.experimental);
        const tour = body.tour === undefined ? tourState() : saveTour(body.tour);
        const board = body.board === undefined ? { on: boardOn() } : saveBoard(body.board);
        const decisionMode = body.decision_mode === undefined ? decisionModeWire() : saveDecisionMode(body.decision_mode);
        const steps = body.steps === undefined ? { on: stepsOn() } : saveSteps(body.steps);
        const agentStatusNow = body.agent_status === undefined ? { on: agentStatus.on() } : agentStatus.save(body.agent_status);
        const floatDrafts = body.float_drafts === undefined ? { on: floatDraftsOn() } : saveFloatDrafts(body.float_drafts);
        const markReadWarning = body.mark_read_warning === undefined ? { on: markReadWarningOn() } : saveMarkReadWarning(body.mark_read_warning);
        const straightIn = body.straight_in === undefined ? { on: straightInOn() } : saveStraightIn(body.straight_in);
        const splitView = body.split_view === undefined ? { on: splitViewOn() } : saveSplitView(body.split_view);
        const threadTicks = body.thread_ticks === undefined ? { on: threadTicksOn() } : saveThreadTicks(body.thread_ticks);
        const codeReview = body.code_review === undefined ? { on: codeReviewOn() } : saveCodeReview(body.code_review);
        // Code review only (inbox-review-only.ts): after Code review; either way of it leaves Code review on.
        if (body.full_inbox !== undefined) await reviewOnly.save(body.full_inbox);
        const systemAnswer = { ...system.answer(body), ...canvasCap.answer(body) };
        // Present while Code review is on, and always to the save that set it.
        const chapterDiagrams = body.chapter_diagrams === undefined ? chapterDiagramsWire() : { chapter_diagrams: saveChapterDiagrams(body.chapter_diagrams) };
        // The person's flips, stamped now, before Routines' save: every linked computer takes them,
        // and a linked computer's older flip read meanwhile never undoes them (inbox-capability-set.ts).
        capabilitySet.flipped(capabilitySetKeysIn(body));
        const scheduledAnswer = await scheduledCap.answer(body);
        if (body.voice !== undefined) voice.save(body.voice);
        if (promptsChange) {
          saveRulesChange(promptsChange);
          // The person's rules ride in each agent's note: every note Plannotator wrote, untouched, is
          // rewritten with them now (an edited, read-only or busy one is left; Settings → Prompts says so),
          // in the notes' one queue (inbox-review-only-notes.ts), so it never races another writer.
          if (promptsChange.inbox && ("rules" in promptsChange.inbox || "remove_rule" in promptsChange.inbox || "restore_rule" in promptsChange.inbox || "replace_rule" in promptsChange.inbox || Object.values(promptsChange.inbox.runtimes ?? {}).some((entry) => entry && "rules" in entry))) {
            await agentNotes.refresh();
          }
        }
        const showArchivedNow = showArchivedOn === undefined ? showArchived.state() : saveShowArchived(showArchivedOn);
        return json({ ...(startAtLogin === undefined ? {} : startAtLoginWire()), show_archived: { on: showArchivedNow.on, rev: showArchivedNow.rev }, inbox_tool: inboxTool, notifications, sound, ...(body.sound === undefined ? {} : { sound_rev: soundRev }), tailscale: tailnet, updates: updateState, theme, text_size: textSize, font, ...reactions, ...rows, ...sidebar, diff_style: diffOptions.diff_style, diff_options: diffOptions, review_analysis: reviewAnalysis, experimental, tour, board, decision_mode: decisionMode, steps, agent_status: agentStatusNow, float_drafts: floatDrafts, mark_read_warning: markReadWarning, straight_in: straightIn, split_view: splitView, thread_ticks: threadTicks, code_review: { on: body.full_inbox === undefined ? codeReview.on : codeReviewOn() }, ...reviewOnly.wire(), ...systemAnswer, ...scheduledAnswer, ...chapterDiagrams, voice: voice.settings(via), prompts: promptsState(), cookie_host: cookieHost ?? cookieHostWire() });
      }
      // Routines (inbox-scheduled-routes.ts): the window's list, editor, Run now and Stop.
      if (path === "/api/inbox/scheduled" || path.startsWith("/api/inbox/scheduled/")) {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const launchOn = () => launch.enabled();
        // Linked computers: the merged read (`machines=1`), and a press in a window there through the door (its mark).
        const farWindow = (r: Request) => fromDeviceDoor.get(r)?.platform === MACHINE_PLATFORM && fromDeviceDoor.get(r)?.window === true;
        const answer = await scheduledRoute(req, path, { shown: (inbox) => store.inboxes.shown(inbox), scheduled, on: scheduledCap.on, launchOn, serverSession, json, readBody, far: async () => (await machines.farRoutines.read()).map((one) => ({ ...one, rows: farIn(one.rows, url) })), farWindow });
        if (answer) return answer;
      }
      const inboxesAnswer = await inboxes.route(req, path);
      if (inboxesAnswer) return inboxesAnswer;
      // Super Threads (inbox-super-routes.ts): hidden behind experimental.super / PLANNOTATOR_EXPERIMENTAL=super.
      if (path === "/api/inbox/super" || path.startsWith("/api/inbox/super/")) {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        // The person at the door (inbox-super-door.ts): a paired phone, or a press in a linked computer's window.
        const personAtDoor = (r: Request) => ((door) => door !== undefined && (door.platform !== MACHINE_PLATFORM || door.window))(fromDeviceDoor.get(r));
        const answer = await superThreadsRoute(req, path, {
          superThreads: superThreads!,
          shown: (inbox) => store.inboxes.shown(inbox),
          on: superThreadsOn,
          serverSession,
          json,
          readBody,
          via,
          farWindow: personAtDoor,
          // A linked computer's read is its own list alone: it merges its links itself.
          ...(fromDeviceDoor.get(req)?.platform === MACHINE_PLATFORM ? {} : { far: async () => (await machines.farSupers.read()).map((one) => ({ ...one, rows: farIn(one.rows, url) })) }),
          here: (r) => thisComputersWindow(r, via),
          signInTerminal: superSignInTerminal,
          fromDeviceDoor: fromDeviceDoor.has(req),
          replayed: fromDeviceDoor.get(req)?.replay === true,
        });
        if (answer) return answer;
      }
      // Local spaces (inbox-spaces-routes.ts): hidden behind experimental.spaces.
      if (path === "/api/inbox/spaces" || path.startsWith("/api/inbox/spaces/")) {
        // The person at the door: a paired phone, or a press in a linked computer's window (`noteSend`'s bar).
        const personAtDoor = (r: Request) => ((door) => door !== undefined && (door.platform !== MACHINE_PLATFORM || door.window))(fromDeviceDoor.get(r));
        const answer = await spacesRoute(req, url, path, { on: spacesOn, spaces: spaceStore, store, personName: () => displayNameState() ?? "You", serverSession, json, readBody, personAtDoor });
        if (answer) return answer;
      }
      // A person's clicks in an agent's html block (inbox-artifact-actions.ts): hidden behind experimental.views.
      const pageActed = await artifactActions.route(req, path);
      if (pageActed) return pageActed;
      // The Inbox assistant (inbox-assistant-routes.ts): hidden behind experimental.assistant.
      if (path === "/api/inbox/assistant" || path.startsWith("/api/inbox/assistant/")) {
        const farWindow = (r: Request) => fromDeviceDoor.get(r)?.platform === MACHINE_PLATFORM && fromDeviceDoor.get(r)?.window === true;
        const answer = await assistantRoute(req, path, { assistant, on: assistantOn, serverSession, json, readBody, fromDeviceDoor: fromDeviceDoor.has(req), farWindow });
        if (answer) return answer;
      }
      // Voice dictation (inbox-voice.ts). A read here can start a `codex`, so another site's is refused too.
      if (path.startsWith("/api/inbox/voice/")) {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const answer = await voice.route(req, url, via);
        if (answer) return answer;
      }
      if (cloudAgentsOn() && (path === "/api/inbox/cloud-accounts" || path.startsWith("/api/inbox/cloud-accounts/"))) {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const answer = await cloudAccounts.route(req, path, via);
        if (answer) return answer;
      }
      if (path === "/api/inbox/linear/key") {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const answer = await linearKey.route(req, path, via);
        if (answer) return answer;
      }
      // Settings → Accounts → Plannotator (inbox-account-routes.ts): this computer's sign-in. Another site gets no answer.
      if (path === "/api/inbox/account" || path.startsWith("/api/inbox/account/")) {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const answer = await accountRoutes.route(req, path, screenVia(req, via));
        if (answer) return answer;
      }
      // Settings → Accounts: the owner's logins and usage, and a read that goes to the Keychain and to Anthropic,
      // so another site gets no answer and no way to start one. One check for this
      // computer's read and a linked machine's, which is not forwarded any other way. On the door for a machine only.
      // Add and Remove: Claude Code's or Codex's own sign-in and sign-out, in a folder of this Inbox's. The same two
      // checks as the read, and the server session on writes.
      const addedAccount = /^\/api\/inbox\/accounts(?:\/(ibx_[0-9A-HJKMNP-TV-Z]{26}))?\/(claude|codex)(?:\/([a-z0-9][a-z0-9-]{0,39})(\/code)?)?$/.exec(path);
      // Codex's accounts and their usage, here or on a linked machine.
      const codexRead = addedAccount?.[2] === "codex" && !addedAccount[3] && req.method === "GET";
      if (addedAccount && !(addedAccount[2] === "codex" && addedAccount[4])) {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        // A linked machine's row: the same step on that machine, through its door (inbox-machines.ts `accountStepOf`).
        const [, machine, named, id, code] = addedAccount;
        const tool = named as AccountTool;
        if (codexRead) return json(machine ? await machines.codexAccountsOf(machine, req.signal) : await codexAccounts.read());
        const accounts = tool === "codex" ? codexAccounts : claudeAccounts;
        const write = async () => {
          const body = await readBody(req);
          return checkServerSession(body, serverSession) === "mismatch" ? null : body;
        };
        const stale = () => json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (!id) {
          if (req.method !== "POST") return json({ error: "Use POST." }, 405);
          const body = await write();
          if (!body) return stale();
          const name = accountName(body.name);
          if (!name) throw new InboxError("validation_error", "name: the account's name, one line, at most 80 characters.", { field: "name" });
          return json(machine ? await machines.accountStepOf(machine, tool, { op: "add", name }) : await accounts.add(name, { here: thisComputersWindow(req, via) }));
        }
        if (code) {
          if (req.method !== "POST") return json({ error: "Use POST." }, 405);
          const body = await write();
          if (!body) return stale();
          const given = typeof body.code === "string" ? body.code : "";
          return json(machine ? await machines.accountStepOf(machine, tool, { op: "code", id, code: given }) : { ok: claudeAccounts.code(id, given) });
        }
        if (req.method === "GET") return json(machine ? await machines.accountStepOf(machine, tool, { op: "status", id }) : (accounts.status(id) ?? { state: "not_found" }));
        if (req.method === "DELETE") {
          if (!(await write())) return stale();
          return json(machine ? await machines.accountStepOf(machine, tool, { op: "remove", id }) : await accounts.remove(id));
        }
        return json({ error: "Use GET or DELETE." }, 405);
      }
      // Antigravity's and OpenCode's plan usage, this computer's or a linked machine's: the same guard, and no forward either.
      const planUsage = /^\/api\/inbox\/accounts(?:\/(ibx_[0-9A-HJKMNP-TV-Z]{26}))?\/(antigravity|opencode)$/.exec(path);
      if (planUsage) {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const [, machine, tool] = planUsage;
        if (machine) return json({ usage: await machines.planUsageOf(machine, tool as PlanUsageTool, req.signal) });
        return json({ usage: await (tool === "opencode" ? openCodeUsage : antigravityUsage).read() });
      }
      // The person's press on a banked Codex reset, here or there (inbox-codex-account.ts). Codex's read is above.
      const codexReset = /^\/api\/inbox\/accounts(?:\/(ibx_[0-9A-HJKMNP-TV-Z]{26}))?\/codex-reset$/.exec(path);
      if (codexReset) {
        const [, machine] = codexReset;
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const door = fromDeviceDoor.get(req);
        if (door ? door.platform === MACHINE_PLATFORM && !door.window : !isWindowRequest(req, body, serverSession)) return json(INBOX_RESET_WINDOW_ONLY_BODY, 403);
        if (!Number.isSafeInteger(body.seen)) throw new InboxError("validation_error", "seen: how many resets the window showed.", { field: "seen" });
        return json(machine ? await machines.useCodexResetOf(machine, body.seen as number) : await resetCodexUsage(body.seen as number));
      }
      const machineAccounts = /^\/api\/inbox\/accounts\/(ibx_[0-9A-HJKMNP-TV-Z]{26})$/.exec(path);
      if (path === "/api/inbox/accounts" || machineAccounts) {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const fresh = url.searchParams.get("fresh") === "1";
        return json(machineAccounts ? await machines.accountsOf(machineAccounts[1]!, fresh, req.signal) : await claudeUsage.read({ fresh }));
      }

      // The one-time sound dialog: the page asks to show it, and only the first ask ever gets `show: true`.
      if (path === "/api/inbox/sound/dialog") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const show = claimSoundDialog(revealLoadId(req.headers.get("x-plannotator-load")));
        return json({ show, sound: soundState() });
      }

      // What's new was looked at (inbox-whats-new-seen.ts): a person's write only, as answering a permission prompt is.
      const whatsNewSeenAnswer = await whatsNewSeenRoute(req, path, {
        dataDir,
        serverSession,
        readBody,
        json,
        door: (request) => fromDeviceDoor.get(request),
        newestKnownRelease: () => updates.newestKnownRelease(),
        changed: () => {
          whatsNewSeenNow = readWhatsNewSeen(dataDir);
          const restartAgents = live.restartAgents();
          for (const listener of statusListeners) listener(restartAgents);
        },
      });
      if (whatsNewSeenAnswer) return whatsNewSeenAnswer;

      // The one-time list options dialog (approval "inbox-list-options-intro"): the first of the owner's pages to
      // ask gets `show: true`, once per machine.
      if (path === "/api/inbox/list-intro") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json({ show: claimListIntro(revealLoadId(req.headers.get("x-plannotator-load"))), list_intro: listIntroState() });
      }

      // The one-time Snooze announcement (approval "inbox-snooze-announce"): the first page to ask gets `show: true`,
      // once per machine, on this computer or the owner's phone.
      if (path === "/api/inbox/snooze-intro") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const load = revealLoadId(req.headers.get("x-plannotator-load"));
        return json({ show: claimSnoozeIntro(load), snooze_intro: snoozeIntroState(load) });
      }

      // The reveals for returning users (approval "inbox-feature-reveal"): one compare-and-set over the queue. Only the
      // reveal that is still next can be claimed. A claim turns nothing on (opt-in, 2026-11-04).
      if (path === "/api/inbox/reveal") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const id = body.id;
        if (body.answer !== undefined && body.answer !== "not_now") throw new InboxError("validation_error", "answer: not_now.", { field: "answer" });
        // A claim: Snooze, the agent note or an offer of the line. Not now: an offer of the queue (an update-day dialog's
        // Not now keeps the usual day, approval "inbox-one-time-dialogs").
        if (body.answer === "not_now") {
          if (!revealNotNowAllowed(id)) throw new InboxError("validation_error", `id: ${INBOX_REVEALS.filter((entry) => entry.kind === "offer").map((entry) => entry.id).join(", ")}.`, { field: "id" });
        } else if (!(id === "snooze" || id === "agent_note" || id === "launch_tip" || id === "sidebar_tip" || id === "search_tip" || id === "rail_tip" || id === "refresh_tip" || id === "held_tip" || id === "old_claude_code" || (id === "swarm_tip" && swarmOn()) || (typeof id === "string" && id in lineOffers))) {
          throw new InboxError("validation_error", `id: snooze, agent_note, launch_tip, sidebar_tip, search_tip, rail_tip, refresh_tip, held_tip, old_claude_code${swarmOn() ? ", swarm_tip" : ""} or ${Object.keys(lineOffers).join(", ")}.`, { field: "id" });
        }
        // The agent note's agents (the ones it would ask about): it shows once for each. Optional (an older page).
        const agents = id === "agent_note" ? revealAgentNoteAgents(body.agents) : null;
        if (agents === undefined) throw new InboxError("validation_error", "agents: a list of agent ids.", { field: "agents" });
        // The page's own key for this claim (a retry after a lost answer sends it again): optional, as an older page sends none.
        const key = body.key;
        if (key !== undefined && (typeof key !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(key))) throw new InboxError("validation_error", "key: 8 to 64 letters, digits, - or _.", { field: "key" });
        // `step`: the message rail pointer, the Sidebar and Refresh tips only, with a key (seen-tip.ts): "hold" claims it
        // for that page, "keep" renews that hold, "seen" makes it shown for good; "used" (the Refresh tip only): the
        // person clicked Inbox to refresh, so it is not needed.
        const stepOk = body.step === "hold" || body.step === "keep" || body.step === "seen" ? id === "rail_tip" || id === "sidebar_tip" || id === "refresh_tip" : body.step === "used" && id === "refresh_tip";
        if (body.step !== undefined && (!stepOk || typeof key !== "string")) throw new InboxError("validation_error", "step: hold, keep or seen, with id rail_tip, sidebar_tip or refresh_tip, or used with refresh_tip, and a key only.", { field: "step" });
        const load = revealLoadId(req.headers.get("x-plannotator-load"));
        // Not now on an offer already shown: the line waits three days. Nothing is claimed.
        if (body.answer === "not_now") {
          revealNotNow();
          return json({ show: false, reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The Launch tip: outside the line, its own stamp only (packages/shared/inbox/launch-tip.ts).
        if (id === "launch_tip") {
          return json({ show: claimLaunchTip(key ?? null), reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The Sidebar tip: outside the line too (packages/shared/inbox/sidebar-tip.ts).
        if (id === "sidebar_tip") {
          const show = body.step === "seen" ? seenSidebarTip(key as string) : claimSidebarTip(key ?? null, (body.step as SeenTipStep | undefined) ?? null);
          return json({ show, reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The Swarm tip (while Swarm is on): outside the line, its own stamp only (packages/shared/inbox/swarm-tip.ts).
        if (id === "swarm_tip") {
          return json({ show: claimSwarmTip(key ?? null), reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The "straight into the list" tip: outside the line, its own stamp only (packages/shared/inbox/held-tip.ts).
        if (id === "held_tip") {
          return json({ show: claimHeldTip(key ?? null), reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The Search tip: outside the line, its own stamp only (packages/shared/inbox/search-tip.ts).
        if (id === "search_tip") {
          return json({ show: claimSearchTip(key ?? null), reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The "Update Claude Code" dialog: an alert outside the line, with no gap before it; shown once, only while
        // Claude Code is too old for the mod now (inbox-old-claude-code.ts). Its stamp starts the gap for what follows.
        // Only this computer's own window may spend it: a window on another device is never shown it.
        if (id === "old_claude_code") {
          const show =
            thisComputersWindow(req, via) &&
            (await claimOldClaudeCode(
              {
                read: agentReadOptions,
                load: () => loadConfig().inboxReveals?.old_claude_code,
                save: (saved) => saveConfig({ inboxReveals: { ...loadConfig().inboxReveals, old_claude_code: saved } }),
                upMs: () => Date.now() - startedAtMs,
              },
              key ?? null,
            ));
          return json({ show, reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The message rail pointer: outside the line, its own stamp only (packages/shared/inbox/ticks-tip.ts).
        if (id === "rail_tip") {
          const show = body.step === "seen" ? seenTicksTip(key as string) : claimTicksTip(key ?? null, (body.step as SeenTipStep | undefined) ?? null);
          return json({ show, reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The Refresh tip: outside the line too (packages/shared/inbox/refresh-tip.ts).
        if (id === "refresh_tip") {
          if (body.step === "used") usedRefreshTip();
          const show = body.step === "used" ? false : body.step === "seen" ? seenRefreshTip(key as string) : claimRefreshTip(key ?? null, (body.step as SeenTipStep | undefined) ?? null);
          return json({ show, reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        // The star ask: its claim waits on the already-starred check (gh, up to 3 s) and says how the button works.
        if (id === "star") {
          const star = await claimStarReveal(key ?? null, load);
          return json({ show: star.show, star: { can_star: star.canStar }, reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
        }
        const show = claimReveal(id as RevealId | "agent_note", key ?? null, load, via, agents);
        return json({ show, reveal: { next: revealNow(load) }, board: { on: boardOn() }, steps: { on: stepsOn() } });
      }

      // The "Star the repo" ask once shown (packages/shared/star-ask.ts): `action: "star"` stars it with the person's
      // own gh (their click; only while the claim found gh able to), `action: "answer"` records Not now (and the line's
      // three-day wait) or the GitHub page opened from the link.
      if (path === "/api/inbox/star-ask") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json(await inboxStarAction(starAsk, body));
      }

      // The launch switch's one-time dialog (packages/shared/launch-switch.ts): `action` claim (the kept copy only),
      // shown (stamps it shown on this computer, once across every surface) or answer (`opened` | `dismissed`).
      if (path === "/api/inbox/launch-switch") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const action = body.action;
        if (action !== "claim" && action !== "shown" && action !== "answer") return json({ error: "action: claim, shown or answer." }, 400);
        const answered = launchQueue.action(action, body);
        return json(answered.body, answered.status);
      }

      // The Board's first-visit dialog (approval "inbox-board", intro amendment): the first page on this
      // computer or the owner's phone to open the Board claims it, once per machine (config.json
      // `inboxBoardIntro.shownAt`).
      if (path === "/api/inbox/board/intro") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        // Only once the Board is on: the dialog introduces a page the person can see.
        if (!boardOn() || loadConfig().inboxBoardIntro?.shownAt) return json({ show: false });
        const at = new Date().toISOString();
        saveConfig({ inboxBoardIntro: { shownAt: at } });
        // Not written (a read-only data dir): showing it anyway would show it on every visit.
        return json({ show: loadConfig().inboxBoardIntro?.shownAt === at });
      }

      // Usage totals: the Settings switch, the window's counters (inbox-usage.ts).
      const usageAnswer = await usage.handle(req, url);
      if (usageAnswer) return usageAnswer;
      // Search: a read route (and the recent searches the window writes on opening a result, counted as a search used).
      if (url.pathname === INBOX_SEARCH_RECENT_PATH && req.method === "POST") usage.count("inbox.search.uses");
      const searched = await search.handle(req, url, {
        linked: () => machines.machinesView().filter((machine) => !machine.self && machine.state !== "revoked").map((machine) => ({ id: machine.id, name: machine.name, online: machine.state === "online", marks: machine.marks })),
        projectOwner: (projectId) => machines.projectOwner(projectId),
        forward: (forwarded, target) => machines.route(forwarded, target, via),
        placed: (rows) => inboxesLinked.placed(rows) as typeof rows,
      });
      if (searched) return searched;
      // The composers' skill picker and the SKILL.md a Send pastes in (inbox-skills.ts): read routes.
      const skills = await inboxSkillsRouteAsync(req, url, {
        codeReview: codeReviewOn(),
        routines: scheduledCap.on(),
        swarm: swarmOn(),
        diagrams: chapterDiagramsOn(),
        cache: skillsCache,
        threadRoot: (threadId) => store.project(store.message(threadId)?.project_id ?? "")?.root ?? null,
      });
      if (skills) return skills;

      // Launch: Stop, Open in Terminal, Delete, Try again, Trust folder and its settings (404 while `inboxLaunch.enabled` is off, but for the settings route).
      const door = fromDeviceDoor.get(req) ?? null;
      // An own start's Stop (inbox-own-start.ts), on the run line's own route: its command ends, its pairing ends, its stop command runs.
      const ownStop = /^\/api\/inbox\/launch\/(own_[0-9a-f]{16})\/stop$/.exec(path);
      if (ownStop) {
        if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json({ run: ownStarts.stop(ownStop[1]!) });
      }
      // A linked machine names which of this Inbox's launches its windows show (mark `run-steps`): its stream carries
      // their steps alone. A machine's door only; in memory, its whole set each time, so a read that names it is enough.
      if (path === "/api/inbox/launch/steps-watch" && req.method === "GET") {
        const caller = fromDeviceDoor.get(req);
        if (caller?.platform !== MACHINE_PLATFORM) return json({ error: "Not found.", code: "not_found" }, 404);
        const launches = stepWatchLaunches(url.searchParams.get("launches") ?? "");
        const at = Number(url.searchParams.get("at"));
        if (!(at > 0)) return json({ error: "at: when that Inbox said it, in ms.", code: "validation_error", field: "at" }, 422);
        stepWatches.set(caller.device_id, launches, at);
        outsideWatchChanged();
        return json({ ok: true, launches });
      }
      const launched = await launch.route(req, path, screenVia(req, via), door);
      if (launched) return launched;
      // Compose: live sessions in every project, a new thread, Send to another session, drafts and uploads.
      // The device door is never the owner here: it may not trust a folder, so it is offered none.
      // A linked machine is the owner's other computer: it may trust a folder for a press in its window (remote launch).
      const machineDoor = door?.platform === MACHINE_PLATFORM;
      const composed = await compose.route(req, url, !door || machineDoor, door ? { machine: machineDoor, window: door.window, from: machineDoor ? machines.machineOfDevice(door.device_id) : null } : null, via === "local" && !door, (body) => sentFromOf(req, via, body));
      if (composed) return composed;
      const reviewed = await liveReview.route(req, url, !door, (body) => sentFromOf(req, via, body));
      if (reviewed) return reviewed;
      // Reply drafts: the reply box's words per thread (approval "inbox-reply-drafts").
      const drafted = await replyDrafts.route(req, url);
      if (drafted) return drafted;
      const commentDrafted = await commentDrafts.route(req, url);
      if (commentDrafted) return commentDrafted;
      const actedAnswer = await actedRoute.route(req, url);
      if (actedAnswer) return actedAnswer;
      const takenBack = await takeBack.route(req, url);
      if (takenBack) return takenBack;
      // Send later: only the person's own press (a window here, a phone, a window on a linked computer) is the person's.
      const laterAnswer = await later.route(req, url, readBody, (body) => {
        const laterDoor = fromDeviceDoor.get(req);
        return laterDoor ? laterDoor.platform !== MACHINE_PLATFORM || laterDoor.window : isWindowRequest(req, body, serverSession);
      });
      if (laterAnswer) return laterAnswer;
      const resumed = await resumeSaved.route(req, url, door ? { window: door.window, from: machineDoor ? machines.machineOfDevice(door.device_id) : null } : null);
      if (resumed) return resumed;
      // Ask AI: on for everyone; only the owner's own window is answered.
      const asked = await ask.route(req, url, via);
      if (asked) return asked;
      // Pins (approval "inbox-pinned-threads"): pin, unpin and the order of the sidebar's pinned threads.
      const pinned = await pins.route(req, url);
      if (pinned) return pinned;
      // Add to Priority and Remove from Priority.
      const doneAnswer = await donePress.route(req, url);
      if (doneAnswer) return doneAnswer;
      const prioritized = await priority.route(req, url);
      if (prioritized) return prioritized;
      // Tags on threads (approval "inbox-thread-tags"): Add tag, untick, Remove from.
      const threadTagged = await threadTags.route(req, url);
      if (threadTagged) return threadTagged;
      // Tags on projects (project-tags.ts): the project's ⋯ → Add tag.
      const projectTagged = await projectTagsRoute(req, url);
      if (projectTagged) return projectTagged;
      // The Board's columns as the person names them (inbox-board-columns.ts): Edit columns, and a card put in one.
      const boardColumned = await boardColumnsRoute(req, url);
      if (boardColumned) return boardColumned;
      // Pinned artifacts and the Artifacts wall (approval "inbox-artifact-stars").
      const artifactPinned = (await artifactPins.route(req, url)) ?? (await artifactMarks.route(req, url));
      if (artifactPinned) return artifactPinned;
      // Agent icons' faces: the face each agent shows in every window.
      const faced = await agentFaces.route(req, url);
      if (faced) return faced;
      // The pictures uploaded for agents' icons ("Your own…"): this computer's windows and the owner's.
      const iconed = await agentIcons.route(req, url);
      if (iconed) return iconed;
      const animated = await iconAnimate.route(req, url);
      if (animated) return animated;
      // Icon sets for agents' icons ("Sets"): built-in ones, fetched ones and downloads.
      const setIconed = await iconSets.route(req, url);
      if (setIconed) return setIconed;
      // Snooze and Unsnooze (approval "inbox-snooze").
      const snoozed = await snoozes.route(req, url);
      if (snoozed) return snoozed;
      // Live HTML embeds: keep a fence's page, and serve it under its own sandboxing policy.
      const embedded = await embeds.route(req, url, framers);
      if (embedded) return embedded;
      const embeddedPage = await embedPages.route(req, url, framers);
      if (embeddedPage) return embeddedPage;
      // Attached HTML pages: keep a page's frame document, and serve it under its own policy (web pictures, never in the window).
      const paged = await attachedPages.route(req, url, framers);
      if (paged) return paged;
      // Feedback (the sidebar's Feedback dialog): sent on, never stored here.
      const fed = await feedback.route(req, path);
      if (fed) return fed;

      // The Board's cards (approval "inbox-board", step 1): the person's read and moves.
      if (path === "/api/inbox/cards") {
        // Cards carry the person's notes: another site's read is refused, as on the other read routes.
        if (req.method === "GET") return crossSiteCardRead(req) ?? json(url.searchParams.get("machines") === "1" ? await mergedCardsModel(url) : cardsModel(url));
        if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
        // The person's New card: a title, notes and links, in any column but Cancelled (Backlog unless given; a window
        // from before v2 says icebox, which folded into it). An older window gives it to an agent at once with
        // `thread_id`, the thread it just started for it: the card lands in that thread's project, in In progress.
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        // A card of a linked machine, sent to an agent here (mark `card-take`).
        if (body.moved_from !== undefined) {
          const { card, replayed } = store.takeCard({ ...body, project_id: await cardProjectFor(body) });
          return json({ card: store.cardWire(card), replayed });
        }
        const column = body.column === "icebox" ? "backlog" : body.column;
        let projectId: unknown = body.session === undefined ? body.project : await cardProjectFor(body);
        if (body.thread_id !== undefined && body.thread_id !== null) {
          const message = typeof body.thread_id === "string" ? store.message(body.thread_id) : null;
          if (!message) throw new InboxError("thread_not_found", `No thread ${String(body.thread_id)}.`);
          projectId = message.project_id;
        }
        if (!isInboxId("prj", projectId)) throw new InboxError("validation_error", "project: a prj_ id.", { field: "project" });
        if (!store.project(projectId)) throw new InboxError("project_not_found", `No project ${projectId}.`);
        const refs = body.refs === undefined || body.refs === null ? [] : body.refs;
        if (!Array.isArray(refs)) throw new InboxError("validation_error", "refs: a list of issue or PR links.", { field: "refs" });
        // One store op: the send is checked before the card is written, so a refused thread leaves no card.
        const made = store.createCard({
          project_id: projectId,
          by: { kind: "person" },
          title: body.title,
          column,
          notes: body.notes,
          refs,
          idempotency_key: body.idempotency_key,
          id: body.id,
          inbox: body.inbox,
          send_thread_id: body.thread_id ?? undefined,
          // A New card on a Board filtered to an initiative starts in it (approval "board-initiatives"). A linked machine's
          // window names one this Inbox has not (`{ name }`): matched here, or made.
          ...(body.initiative && typeof body.initiative === "object" ? { initiative_name: (body.initiative as { name?: unknown }).name } : { initiative: body.initiative ?? undefined }),
        });
        return json({ card: store.cardWire(made.card), replayed: made.replayed });
      }
      // The Board's initiatives (approval "board-initiatives"): the person makes one (`POST`, `name`).
      if (path === "/api/inbox/initiatives") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json({ initiative: store.createInitiative({ name: body.name, by: commandAuthorOf(body) ?? { kind: "person" }, inbox: body.inbox }) });
      }
      // One initiative: `op` rename (`name`), delete (its cards read as in none; no card is written) or restore (the window's Undo).
      const initiativeAt = /^\/api\/inbox\/initiatives\/([^/]+)$/.exec(path);
      if (initiativeAt) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const id = decodePathSegment(initiativeAt[1]!);
        if (id === null) return json({ error: "Bad request.", code: "bad_request" }, 400);
        if (!isInboxId("ini", id)) throw new InboxError("validation_error", "An initiative id (ini_).", { field: "initiative" });
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (body.op === "rename") return json({ initiative: store.renameInitiative(id, body.name) });
        if (body.op === "delete") return json({ initiative: store.deleteInitiative(id) });
        // The window's Undo of a delete: the name taken since answers 409 initiative_exists.
        if (body.op === "restore") return json({ initiative: store.restoreInitiative(id) });
        throw new InboxError("validation_error", "op: rename, delete or restore.", { field: "op" });
      }
      // The Board's select mode: the person moves several of this Inbox's cards at once, every one or none
      // (store.moveCards: all checked first, nothing written when one is refused). `moves`: [{ card, column }].
      if (path === "/api/inbox/cards/move") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const moves = body.moves;
        if (!Array.isArray(moves) || moves.length === 0 || moves.length > 1000 || moves.some((m) => !m || typeof m !== "object" || !isInboxId("crd", (m as { card?: unknown }).card))) {
          throw new InboxError("validation_error", "moves: 1 to 1000 of { card: a crd_ id, column }.", { field: "moves" });
        }
        const asked = (moves as { card: string; column?: unknown }[]).map((m) => ({ id: m.card, column: m.column }));
        return json({ cards: store.moveCards(asked, { kind: "person" }).map((card) => store.cardWire(card)) });
      }
      // The person opened the Board: the look runs through the store's cursor when that Board was read (never back, never ahead).
      if (path === "/api/inbox/cards/seen") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (!isInboxBoardSeq(body.through_seq)) throw new InboxError("validation_error", "through_seq: the cursor of the Board read the person saw (a whole number).", { field: "through_seq" });
        return json({ seen_seq: writeInboxBoardSeen(store.dir, body.through_seq, store.cursor(), store.inboxes.means(store.inboxes.asked(body.inbox) ?? INBOX_FIRST_ID)) });
      }
      // The person looked at Dropped: an agent's drops there are seen (in `project`, or everywhere).
      if (path === "/api/inbox/cards/dropped/seen") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        let projectIds: Set<string> | null = null;
        if (body.project !== undefined && body.project !== null) {
          if (!isInboxId("prj", body.project)) throw new InboxError("validation_error", "project: a prj_ id.", { field: "project" });
          if (!store.project(body.project)) throw new InboxError("project_not_found", `No project ${body.project}.`);
          projectIds = new Set([body.project]);
        }
        // The drops the window showed the person: a drop that landed after the page drew is not seen.
        const ids = body.cards;
        if (!Array.isArray(ids) || ids.length > 1000 || ids.some((id) => !isInboxId("crd", id))) {
          throw new InboxError("validation_error", "cards: the crd_ ids of the drops the person was shown (at most 1000).", { field: "cards" });
        }
        return json({ cards: store.markCardDropsSeen(projectIds, new Set(ids as string[])).map((card) => store.cardWire(card)) });
      }
      // The lane cards' marks (inbox-card-marks.ts): the state of each card's one marked link, for the
      // cards on screen. Only the owner's window, only while the Board is on; never on the device
      // door (not on its allowlist). It writes only an automatic move to Done (Q3); it runs gh / glab, so
      // another site is refused first.
      if (path === "/api/inbox/cards/marks") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const refused = crossSiteCardRead(req);
        if (refused) return refused;
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (!boardOn()) return json({ error: "The Board is off.", code: "board_off" }, 409);
        const ids = body.cards;
        if (!Array.isArray(ids) || ids.length > INBOX_CARD_MARKS_MAX || ids.some((id) => !isInboxId("crd", id))) {
          throw new InboxError("validation_error", `cards: the crd_ ids of the cards on screen (at most ${INBOX_CARD_MARKS_MAX}).`, { field: "cards" });
        }
        const wanted: { id: string; ref: InboxCardRef }[] = [];
        // Auto-ship (approval "inbox-board-columns-v2", Q3): a card in Todo, In progress or In review has
        // its own PRs (linked through `pr`, inboxCardShipPrs) read with its mark, in the same queries; all
        // merged, one of them new since it was last in Done, moves it to Done (inboxCardAutoShip).
        const shipping: { id: string; refs: InboxCardRef[] }[] = [];
        for (const id of new Set(ids as string[])) {
          const card = store.card(id);
          // A linked machine's card (its Board as last read) gets its mark from here; only its own machine ships it.
          const shown = card ?? machines.farCard(id);
          const ref = shown ? inboxCardMarkRef(shown) : null;
          if (ref) wanted.push({ id, ref });
          if (card && INBOX_CARD_AUTO_SHIP_COLUMNS.includes(card.column)) {
            const own = new Set(inboxCardShipPrs(card));
            const prs = inboxCardRefsOf(card).filter((r) => r.kind === "pr" && own.has(r.url));
            if (prs.length > 0) shipping.push({ id, refs: prs });
          }
        }
        const resolved = await cardMarks.marks(
          [...wanted.map((w) => w.ref), ...shipping.flatMap((s) => s.refs)],
          { refresh: body.refresh === true },
        );
        const marks: Record<string, InboxCardMark> = {};
        for (const { id, ref } of wanted) {
          const mark = resolved.get(ref.url);
          if (mark) marks[id] = mark;
        }
        // Checked again against the card as it is now (it may have moved while gh ran); an unknown state does nothing.
        for (const { id } of shipping) {
          const card = store.card(id);
          const prs = card ? inboxCardAutoShip(card, (url) => resolved.get(url)?.state) : null;
          if (prs) store.autoShipCard(id, prs);
        }
        return json({ serverSession, marks });
      }
      // A web link's favicon on the opened card (inbox-card-favicons.ts): only a link the person added
      // (`by: "person"`), https, fetched here and served from this origin, since the window's CSP never
      // loads a remote image. An agent's link is refused before anything is fetched. Never on the device door.
      const faviconMatch = /^\/api\/inbox\/cards\/([A-Za-z0-9_]+)\/favicon$/.exec(path);
      if (faviconMatch) {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        // It makes this computer ask another host: never with the Board off.
        const refused = crossSiteCardRead(req);
        if (refused) return refused;
        if (!boardOn()) return json({ error: "The Board is off.", code: "board_off" }, 409);
        const card = store.card(faviconMatch[1]!) ?? machines.farCard(faviconMatch[1]!);
        if (!card) throw new InboxError("card_not_found", `No card ${faviconMatch[1]}.`);
        const href = url.searchParams.get("url") ?? "";
        const ref = inboxCardRefsOf(card).find((r) => r.url === href && r.source === "web");
        if (!ref) return json({ error: "No such web link on this card.", code: "favicon_no_link" }, 404);
        if (ref.by !== "person") return json({ error: "Only a link you added shows its site's icon.", code: "favicon_not_yours" }, 404);
        let host: string;
        try {
          const parsed = new URL(ref.url);
          if (parsed.protocol !== "https:") return json({ error: "Only an https link shows its site's icon.", code: "favicon_not_https" }, 404);
          host = parsed.host;
        } catch {
          return json({ error: "No such web link on this card.", code: "favicon_no_link" }, 404);
        }
        const icon = await cardFavicons.get(host);
        if (!icon.ok) return json({ error: "No icon for this site.", code: "favicon_miss", miss: icon.miss }, 404);
        return new Response(icon.body, {
          headers: {
            "content-type": icon.type,
            "cache-control": "private, max-age=86400",
            "x-content-type-options": "nosniff",
            "content-security-policy": "sandbox; default-src 'none'",
            "cross-origin-resource-policy": "same-origin",
          },
        });
      }
      // A link alone on its line in a message, as a card (inbox-link-previews.ts): its page's title and site, and its
      // picture or icon served from this origin. Public pages only; a picture only as one the page named.
      if (path === "/api/inbox/link-preview" || path === "/api/inbox/link-preview/picture") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        const refused = crossSiteCardRead(req);
        if (refused) return refused;
        const link = url.searchParams.get("url") ?? "";
        if (path === "/api/inbox/link-preview") {
          const found = await linkPreviews.get(link);
          return found.ok ? json({ preview: found.preview }) : json({ error: "No preview for this link.", code: "link_preview_miss", miss: found.miss }, 404);
        }
        const part = url.searchParams.get("part") === "icon" ? "icon" : "image";
        const picture = await linkPreviews.picture(link, part);
        if (!picture.ok) return json({ error: "No picture for this link.", code: "link_preview_miss", miss: picture.miss }, 404);
        return new Response(picture.body, {
          headers: {
            "content-type": picture.type,
            "cache-control": "private, max-age=86400",
            "x-content-type-options": "nosniff",
            "content-security-policy": "sandbox; default-src 'none'",
            "cross-origin-resource-policy": "same-origin",
          },
        });
      }
      // The opened card's links, resolved now (read only; each source's resolver, inbox-card-refs.ts).
      // Never on the device door, like /api/inbox/ref.
      const refsMatch = /^\/api\/inbox\/cards\/([A-Za-z0-9_]+)\/refs$/.exec(path);
      if (refsMatch) {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        const refused = crossSiteCardRead(req);
        if (refused) return refused;
        const card = store.card(refsMatch[1]!);
        if (!card) throw new InboxError("card_not_found", `No card ${refsMatch[1]}.`);
        return json({ serverSession, refs: await resolveInboxCardRefs(inboxCardRefsOf(card), cardRefResolvers) });
      }
      // The card went to a linked machine, where `card` is it now: it leaves this Board (store.retireCard).
      const movedMatch = /^\/api\/inbox\/cards\/([A-Za-z0-9_]+)\/moved$/.exec(path);
      if (movedMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json({ card: store.cardWire(store.retireCard(movedMatch[1]!, body, commandAuthorOf(body) ?? { kind: "person" })) });
      }
      const cardMatch = /^\/api\/inbox\/cards\/([A-Za-z0-9_]+)$/.exec(path);
      if (cardMatch && req.method === "GET") {
        const refused = crossSiteCardRead(req);
        if (refused) return refused;
        // The opened card: the card and its history, newest first, and (additive) its own
        // project's repo, so `#123` and `owner/repo#123` in its text link as in a thread.
        const card = store.card(cardMatch[1]!);
        if (!card) throw new InboxError("card_not_found", `No card ${cardMatch[1]}.`);
        const root = store.project(card.project_id)?.root;
        return json({ serverSession, card: store.cardWire(card), history: store.cardHistory(card.id), repo: root ? repos.get(root) : null });
      }
      if (cardMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json({ card: store.cardWire(await personCardMove(cardMatch[1]!, body)) });
      }

      // An address with only #msg=. The same read-only lookup as read_thread can
      // find a reply even when its thread isn't in a linked computer's list.
      const messageLink = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/thread$/.exec(path);
      if (messageLink && req.method === "GET") {
        const id = messageLink[1]!;
        if (!isInboxId("msg", id)) return json({ thread_id: null, machine: null });
        const local = store.message(id);
        if (local) return json({ thread_id: local.thread_id, machine: null });
        const far = url.searchParams.get("machines") === "1" && !fromDeviceDoor.has(req)
          ? await machines.readThread({ message_id: id, limit: 1 }) : null;
        return json({ thread_id: far?.answer.thread_id ?? null, machine: far?.machine ?? null });
      }

      const threadMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)$/.exec(path);
      if (threadMatch && req.method === "GET") {
        if (url.searchParams.get("machines") === "1" && !fromDeviceDoor.has(req)) {
          const linked = await machines.route(req, url, via);
          if (linked) return linked;
        }
        const read = await windowThreadRead(threadMatch[1]!);
        if (!read) return json({ error: "No such thread.", code: "thread_not_found" }, 404);
        const known = url.searchParams.get("known_messages");
        const gap = url.searchParams.get("known_gap");
        if (!known && (gap !== null || url.searchParams.get("newest") === "24")) {
          const chat = coordinatorOn() ? coordinators.chat(threadMatch[1]!) : null;
          const made = chat ? coordinators.get(chat.id) : null;
          const thread = firstThreadWindow(read, gap, made?.welcome ? made.created_at : null);
          // The stamp and all patch positions always describe a complete history.
          if (thread) return json({ ...read, thread });
        }
        return json(threadUpdates(read, known));
      }

      // A thread's Rename… (its ⋯ menu and its row's menu): `{ name }` gives it the person's name
      // (store.renameThread). The same guards as every window write. A linked machine's window and a phone send it
      // through the door (`threads/:id/name`, mark `thread-name`). An agent's `rename_thread` on a linked machine comes
      // the same way with `agent` (mark `agent-rename`, inbox-machines.ts renameThread): that agent's rename.
      // An agent's `resolve_message` from a linked computer (inbox-machines.ts resolveThread; mark `agent-done`), never on
      // the archive's route: held for a computer that is away, that one is drawn archived, unread or not.
      const agentDoneMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/agent-done$/.exec(path);
      if (agentDoneMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const threadId = agentDoneMatch[1]!;
        if (store.message(threadId)?.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
        const { session, host } = (body.agent ?? {}) as { session?: unknown; host?: unknown };
        const agent = { session: typeof session === "string" ? session : null, host: typeof host === "string" ? host : null };
        const done = body.done === false ? agentNotDone(store, threadId) : agentDone(store, threadId, agent, agentLive, typeof body.newest_at === "string" ? body.newest_at : undefined);
        return json({ done });
      }

      const threadNameMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/name$/.exec(path);
      if (threadNameMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const threadId = threadNameMatch[1]!;
        if (!isInboxId("msg", threadId)) throw new InboxError("validation_error", "A thread id (msg_).", { field: "thread" });
        if (body.agent !== null && typeof body.agent === "object") {
          const agent = body.agent as { session?: unknown; host?: unknown };
          const actor = { session: typeof agent.session === "string" ? agent.session : null, host: typeof agent.host === "string" ? agent.host : null };
          refuseRenameSince(body, store.message(threadId)?.thread_name ?? null, `Thread ${threadId}`);
          return json(store.renameThreadByAgent(threadId, { ...(body.name !== undefined ? { name: body.name } : {}), ...(body.subject !== undefined ? { subject: body.subject } : {}), actor }));
        }
        if (typeof body.name !== "string") throw new InboxError("validation_error", "name: the thread's new name.", { field: "name" });
        refuseRenameSince(body, store.message(threadId)?.thread_name ?? null, `Thread ${threadId}`);
        return json(renameForPerson(threadId, body.name));
      }

      // Grid's look (inbox-grid-seen.ts): the lines a window showed the person, kept with this Inbox's threads. A
      // linked machine's window sends its look at this Inbox's threads here (rule 8's `set`), a phone through the door.
      if (path === "/api/inbox/grid/seen") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const looks = gridSeenOf(body, Date.now()).filter((look) => store.message(look.thread));
        const before = JSON.stringify(looks.map((look) => gridSeen.get(look.thread) ?? null));
        const held = looks.length > 0 ? gridSeen.mark(looks) : {};
        if (JSON.stringify(looks.map((look) => held[look.thread] ?? null)) !== before) for (const listener of gridSeenListeners) listener();
        return json({ seen: held });
      }

      // Grid's Hide and Unhide (inbox-grid-hidden.ts), kept with this Inbox's threads, reached as a look is: a linked
      // machine's window through the forward (`set`), a phone through the door. Windows read the list again on the
      // same `event: grid-seen` (Grid's per-thread state changed).
      if (path === "/api/inbox/grid/hidden") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const answer = gridHiddenAnswer(body, {
          store: gridHidden,
          holds: (thread) => store.message(thread) !== null,
          changed: () => {
            for (const listener of gridSeenListeners) listener();
          },
          now: Date.now(),
        });
        return json(answer.body, answer.status);
      }

      const seenMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/seen$/.exec(path);
      if (seenMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        // `through_seq` (optional): the seq of the newest message the window showed; the look stops there.
        const through = body.through_seq;
        if (through !== undefined && through !== null && !(typeof through === "number" && Number.isSafeInteger(through) && through >= 0)) {
          throw new InboxError("validation_error", "through_seq: a message seq (a whole number, 0 or more).", { field: "through_seq" });
        }
        const looked = store.markSeen(seenMatch[1]!, typeof through === "number" ? through : undefined);
        // `opened` (additive): the person chose this thread (the window's opening look). Opening is not acting, so it
        // never sets "Recent activity" (acted.ts): only genuine work does (a reply, pick, 👍, comment, saved draft,
        // film, Ask AI). The anonymous usage totals still count the open (inbox-usage.ts).
        if (body.opened === true) {
          usage.count("inbox.person.threads_opened");
        }
        return json({ thread: looked });
      }

      // Mark read and its Undo: the thread leaves the top for Quiet, its waiting questions closed (store.markRead).
      // `/unread` is Move back (`E` again, Undo), which reopens them; Mark unread is `/mark-unread`, below.
      const readMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/(read|unread)$/.exec(path);
      if (readMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const read = readMatch[2] === "read";
        if (read && markMovedOn(store, readMatch[1]!, body.newest_at)) return json({ thread: store.listRow(readMatch[1]!), skipped: "thread_moved_on" });
        // An agent's command (its `by`): the read mark alone. Its questions stay as they are and nothing is said in the
        // person's name; the Inbox's log says who did it.
        const by = lineByOf(req, body);
        const row = store.markRead(readMatch[1]!, read, false, !by);
        if (by) process.stderr.write(`Inbox: thread ${readMatch[1]} ${read ? "marked read" : "moved back"} by ${JSON.stringify(by)}\n`);
        // A move back while Mark unread's reopened notes are held keeps them held: they go with the set-aside notes.
        else scheduleSetAside(readMatch[1]!);
        return json({ thread: row, ...(by ? { by } : {}) });
      }

      // Re-ask all (a group's menu in the list; shared/inbox/reask-all.ts): the thread's Re-ask to each session with a
      // question open that can still be woken, each delivered and woken as the thread's own Re-ask note. `batch_id`: the
      // press's key, so a retry answers the notes it wrote. A session past waking is counted (`unreached`), never written to.
      const reaskAllMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/reask$/.exec(path);
      if (reaskAllMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const threadId = reaskAllMatch[1]!;
        const wakes = {
          gone: (session: string) => t3Wake.gone(session) || cloudWake.status(session) === "dead",
          askerLive: (session: string) => live.askerLive(session),
          resumes: (thread: string, session: string) => launch.resumes(thread, session),
        };
        return json(reaskThreadAll(store, threadId, typeof body.batch_id === "string" ? body.batch_id : "", (message) => reaskAllReachable(message, threadId, wakes), sentFromOf(req, via, body)));
      }

      // Mark unread: the latest agent message is new again (New, bold); nothing is sent, and a Mark read ends (store.markUnread).
      const unreadMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/mark-unread$/.exec(path);
      if (unreadMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const threadId = unreadMatch[1]!;
        // `undo`: Mark unread's own Undo, exact on a thread it took out of Mark read (store.undoMarkUnread).
        // `look_only`: the look alone, a standing Mark read left as it is (store.takeLookBack: Mark read's Undo on a
        // row whose look was taken back). An older Inbox ignores both and does its look-only Mark unread.
        for (const field of ["undo", "look_only"] as const) {
          if (body[field] !== undefined && typeof body[field] !== "boolean") throw new InboxError("validation_error", `${field}: must be a boolean.`, { field });
        }
        if (body.undo === true) return json(store.undoMarkUnread(threadId));
        if (body.look_only === true) return json(store.takeLookBack(threadId));
        // An agent's command (its `by`): the look alone; questions the person set aside stay so (logged in readBody).
        const by = lineByOf(req, body);
        const result = store.markUnread(threadId, !by);
        // Reopened notes it held go once its Undo window has passed (store.tellSetAside).
        if (!by) scheduleSetAside(threadId);
        return json({ ...result, ...(by ? { by } : {}) });
      }

      // Move an agent to the person's boat account (`{ thread_id }`), Cancel a move under way, and Bring back.
      const moveMatch = /^\/api\/inbox\/cloud-moves\/([^/]+)\/(move|move-cancel|bring-back)$/.exec(path);
      if (moveMatch && INBOX_CLOUD_MOVE_OFFERED && cloudAgentsOn()) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const session = decodeURIComponent(moveMatch[1]!);
        if (moveMatch[2] === "move-cancel") {
          cloudMoves.cancel(session);
          return json({ session, moved: cloudMoves.movedOf(session) ?? null });
        }
        if (moveMatch[2] === "bring-back") return json({ session, moved: cloudMoves.back(session) });
        const threadId = typeof body.thread_id === "string" ? body.thread_id : "";
        if (!threadId || !store.thread(threadId)) throw new InboxError("validation_error", "thread_id: the agent's thread.", { field: "thread_id" });
        return json({ session, moved: cloudMoves.move(session, threadId) });
      }

      // Remove an agent from a thread, and the toast's Undo (approval "inbox-remove-agent-from-thread"): `{ session }`.
      // It gets nothing more from the thread until the person writes to it again; nothing is sent and nobody is woken.
      const removeAgentMatch = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/remove-agent(\/undo)?$/.exec(path);
      if (removeAgentMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const session = typeof body.session === "string" ? body.session.trim() : "";
        if (!session) throw new InboxError("validation_error", "session: the agent session to remove.", { field: "session" });
        const threadId = removeAgentMatch[1]!;
        // An agent this thread starts, not started yet: its start is called off, so it is stopped. One that began before
        // the press, or that a call-off can't stop, stays listed: never taken off the list while it runs with the words.
        const messages = store.threadMessageIds(threadId).flatMap((id) => store.message(id) ?? []);
        const starts = removeAgentMatch[2] ? undefined : messages.find((m) => m.launch && (m.id === threadId || m.started_with) && (`launch:${m.launch.id}` === session || (m.to?.session === session && !m.delivery)));
        if (starts?.launch) {
          const calledOff = () => json({ thread_id: threadId, called_off: true });
          const its = starts.to?.session ?? session;
          if (!starts.delivery && store.removedFrom(threadId).has(its)) return calledOff();
          if (!inboxCanRemove(messages, its)) throw new InboxError("last_agent", "It is the last agent in this thread, so it stays.", { field: "session" });
          try {
            if (!starts.delivery) {
              await launch.removeStart(starts.id);
              try {
                // The session it became, if it started while this waited.
                store.removeFromThread(threadId, store.message(starts.id)?.to?.session ?? its, lineByOf(req, body));
              } catch (cause) {
                // Gone already, or never counted in the thread: it is stopped all the same.
                if (!(cause instanceof InboxError && (cause.code === "not_in_thread" || cause.code === "last_agent"))) throw cause;
              }
              return calledOff();
            }
          } catch (cause) {
            if (!(cause instanceof InboxError && cause.code === "agent_has_it")) throw cause;
          }
          // By its session's name, one that got or read the words is a running agent's Remove. Any other runs on: never "Removed".
          const now = store.message(starts.id)!;
          const held = store.heldBy(now, true);
          const has = !session.startsWith("launch:") && !!held && held.by !== "handed" && held.session === now.to?.session;
          if (!has && !starts.launch.error) throw new InboxError("agent_has_it", "The agent already has this message.");
        }
        if (removeAgentMatch[2]) return json({ thread_id: threadId, removed: store.undoRemoveFromThread(threadId, session).removed ?? [] });
        // An agent's command (its `by`) is kept on the removal, so the thread says who removed it.
        const by = lineByOf(req, body);
        return json({ thread_id: threadId, removal: store.removeFromThread(threadId, session, by).removal, ...(by ? { by } : {}) });
      }

      // 👍 Looks good (design record "inbox-acknowledge"): silent, nothing sent and no
      // session woken; an ack on the agent's latest message and a Mark read.
      // `{ ack: false }` takes it back (the toast's Undo, the pressed button).
      const ackMatch = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/ack$/.exec(path);
      if (ackMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (body.ack !== undefined && typeof body.ack !== "boolean") throw new InboxError("validation_error", "ack: must be a boolean.", { field: "ack" });
        const on = body.ack !== false;
        // The tray's emoji (approval "inbox-reaction-tray"): the agent gets the one the window closes on; after that it never changes (`409 ack_sent`).
        let reaction: InboxReaction | null | undefined;
        if (body.reaction !== undefined && body.reaction !== null) {
          const emoji = (body.reaction as { emoji?: unknown } | null)?.emoji;
          if (!isInboxReactionEmoji(emoji)) throw new InboxError("validation_error", "reaction: { emoji: one emoji, label?: string }.", { field: "reaction" });
          reaction = parseInboxReaction(body.reaction);
        } else if (body.reaction === null) reaction = null;
        const result = on ? store.ackMessage(ackMatch[1]!, true, reaction) : store.ackMessage(ackMatch[1]!, false);
        if (on) scheduleAckSettle();
        return json(result);
      }

      // Review's Looks good on one item, or its Undo (store `markLook`). With something left to merge, its agent is told after the Undo window.
      const lookMatch = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/look$/.exec(path);
      if (lookMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (typeof body.good !== "boolean") throw new InboxError("validation_error", "good: must be a boolean.", { field: "good" });
        const look = store.markLook(lookMatch[1]!, body.good);
        if (look?.ship) scheduleAckSettle();
        return json({ look });
      }

      // What `inbox approvals` adds to the record about a message or one of its cards (store `linkApproval`).
      const approvalMatch = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/approval$/.exec(path);
      if (approvalMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const { key, links } = readApprovalLinks(body);
        return json({ links: store.linkApproval(approvalMatch[1]!, key, links) });
      }

      // Review: this version was on the person's screen, or Undo (store `markLooksSeen`).
      const lookSeenMatch = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/look-seen$/.exec(path);
      if (lookSeenMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (typeof body.seen !== "boolean") throw new InboxError("validation_error", "seen: must be a boolean.", { field: "seen" });
        const id = lookSeenMatch[1]!;
        if (!store.message(id)) throw new InboxError("message_not_found", `No message ${id}.`);
        store.markLooksSeen([id], body.seen);
        return json({ seen_at: store.message(id)!.look_seen?.at ?? null });
      }

      // An action item: the person's Done (with an optional note) or Can't do it (with a reason). `staged: true` (the window; approval
      // "inbox-action-items-in-reply") puts it in the reply draft, sent with the person's Send; without it (approval "inbox-next-actions") it is sent once the
      // Undo window passes. `{ outcome: null }` takes it back. `note_only` (a note typed under the marked row) never marks an item taken back.
      const actionMatch = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/actions\/(a-[0-9a-f]{8}(?:-\d{1,3})?)$/.exec(path);
      if (actionMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const questions = store.markAction(actionMatch[1]!, actionMatch[2]!, { outcome: body.outcome, note: body.note, staged: body.staged, note_only: body.note_only });
        // A staged mark waits for the person's Send: no timer.
        if (body.outcome !== null && body.staged !== true) scheduleActionSettle();
        return json({ questions });
      }

      // The project menu's Rename… and Reset name: `{ name: string | null }`
      // sets or clears the project's `display_name` (store.renameProject). The
      // same guards as every window write. Not on the phone's door. An agent
      // renames by command (`plannotator inbox projects rename`), and its `by`
      // is kept on the line; a linked machine's window through the door.
      const projectNameMatch = /^\/api\/inbox\/projects\/([A-Za-z0-9_]+)\/name$/.exec(path);
      if (projectNameMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const projectId = projectNameMatch[1]!;
        if (!isInboxId("prj", projectId)) throw new InboxError("validation_error", "A project id (prj_).", { field: "project" });
        if (!("name" in body) || (body.name !== null && typeof body.name !== "string")) {
          throw new InboxError("validation_error", "name: the project's new name, or null to go back to its folder's name.", { field: "name" });
        }
        const by = lineByOf(req, body);
        const shownId = store.canonicalProjectId(projectId);
        refuseRenameSince(body, store.project(projectId)?.display_name ?? null, `Project ${projectId}`, (name) => projectFolders().find((p) => p.id !== shownId && p.name.toLowerCase() === name.toLowerCase()) ?? null);
        store.renameProject(projectId, body.name as string | null, by);
        // A project combined into another is shown inside it: the one the person sees.
        const shown = store.canonicalProjectId(projectId);
        return json({ project: projectFolders().find((p) => p.id === shown) ?? null, ...(by ? { by } : {}) });
      }

      // A project's letter-mark picture (approval "inbox-letter-marks"; inbox-project-pictures.ts). GET: the picture
      // in order (the one set with Set icon… → Your own…, passed over with `upload=0`; then the repo's logo and the GitHub owner's picture when Settings →
      // Rows has them on, read from config.json `inboxRows`; the repo's logo also with `logo=1`, a local file, while
      // GitHub is never turned on by the request: `pictureSources`), or an empty 204 and the window draws the letters
      // (an <img> errors on it the same as on a 404, and the console stays clear; an older window draws its letters too). POST `{ picture: "data:image/…;base64,…" | null }`: a picture, or take it away; `{ look: { hue, glyph? } | null }`: Set icon…'s pick (inbox-project-pictures.ts `setLook`); the same
      // guards as every window write. Every window, and a linked
      // machine's window through the door; never an agent's.
      const projectPictureMatch = /^\/api\/inbox\/projects\/([A-Za-z0-9_]+)\/picture$/.exec(path);
      if (projectPictureMatch) {
        const projectId = projectPictureMatch[1]!;
        if (!isInboxId("prj", projectId)) throw new InboxError("validation_error", "A project id (prj_).", { field: "project" });
        const project = store.project(projectId);
        if (!project) throw new InboxError("project_not_found", `No project ${projectId}.`);
        if (req.method === "GET") {
          if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
            return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
          }
          // `face=1`: the icon from the agents' icons its look shows (inbox-project-faces.ts; `still=1` for its still),
          // with their headers; an empty 204 without one (the window draws the letters on the look's colour).
          if (url.searchParams.get("face") === "1") {
            const face = projectPictures.look(project.id)?.face;
            const drawn = face ? await projectFacePicture(face, url.searchParams.get("still") === "1", projectFaceSources) : null;
            if (!drawn) return new Response(null, { status: 204, headers: { "cache-control": "private, max-age=60" } });
            return new Response(drawn.body as BodyInit, { headers: { ...agentIconHeaders(drawn.type), "cache-control": "private, max-age=3600" } });
          }
          const picture = await projectPictures.get(
            { id: project.id, root: project.root },
            { ...pictureSources(rowsState().rows ?? [], url.searchParams), repo: () => repos.get(project.root) ?? repos.refresh(project.root) },
          );
          if (!picture) return new Response(null, { status: 204, headers: { "cache-control": folderHeld(project.root) ? "no-store" : "private, max-age=300" } });
          return new Response(picture.body, {
            headers: {
              "content-type": picture.type,
              "cache-control": folderHeld(project.root) ? "no-store" : "private, max-age=3600",
              "x-content-type-options": "nosniff",
              // An SVG opened as a page runs nothing, and downloads instead of showing (an <img> ignores both).
              "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
              ...(picture.type === "image/svg+xml" ? { "content-disposition": "attachment" } : {}),
              "cross-origin-resource-policy": "same-origin",
            },
          });
        }
        if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if ("look" in body) {
          // Set icon…: `{ look: { hue, glyph? } | null }`, kept beside the pictures; it takes the uploaded picture's place.
          const look = parseProjectLook(body.look);
          if (look === undefined) throw new InboxError("validation_error", "look: a color (0 to 7) and a glyph's name, or null.", { field: "look" });
          // An icon from the agents' icons (`face`): only one this Inbox keeps, the same check as the agents' faces get.
          if (look?.face && !(await projectFaceKept(look.face, projectFaceSources))) throw new InboxError("validation_error", "No such picture.", { field: "look" });
          if (!projectPictures.setLook(projectId, look)) throw new InboxError("config_not_saved", "That was not saved.");
          projectIconChanged();
        } else if (body.picture === null) {
          projectPictures.removeUpload(projectId);
        } else {
          // Only the approved words reach the toast: too big (however long the data URL), or not one of the five.
          const given = typeof body.picture === "string" ? body.picture : "";
          if (given.length > 800_000) throw new InboxError("validation_error", "Picture: at most 512 KB.", { field: "picture" });
          const dataUrl = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(given);
          const saved = dataUrl ? projectPictures.setUpload(projectId, new Uint8Array(Buffer.from(dataUrl[1]!, "base64"))) : ({ ok: false, reason: "not_image" } as const);
          if (!saved.ok) {
            if (saved.reason === "not_saved") throw new InboxError("config_not_saved", "The picture did not change.");
            throw new InboxError("validation_error", saved.reason === "too_big" ? "Picture: at most 512 KB." : "Picture: a PNG, JPEG, GIF, WebP or SVG image.", { field: "picture" });
          }
        }
        return json({ project: projectFolders().find((p) => p.id === projectId) ?? null });
      }

      // Combine a project into another, or undo that (approval
      // "project-combine"): `{ into: prj_… | null }`. One new project line
      // (store.combineProject). The same guards as every window write. Answers
      // the project the person now sees, the Undo the window keeps needs no more.
      const projectCombineMatch = /^\/api\/inbox\/projects\/([A-Za-z0-9_]+)\/combine$/.exec(path);
      if (projectCombineMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const projectId = projectCombineMatch[1]!;
        if (!isInboxId("prj", projectId)) throw new InboxError("validation_error", "A project id (prj_).", { field: "project" });
        if (!("into" in body) || (body.into !== null && !isInboxId("prj", body.into))) {
          throw new InboxError("validation_error", "into: the project to combine into, or null to undo a combine.", { field: "into" });
        }
        const by = lineByOf(req, body);
        store.combineProject(projectId, body.into as string | null, by);
        const shown = store.canonicalProjectId(projectId);
        return json({ project: projectFolders().find((p) => p.id === shown) ?? null, ...(by ? { by } : {}) });
      }

      // The project menu (design record "inbox-project-menu"): Mark all as
      // read and Archive all on one project, and their Undo. Loops over the
      // single actions (packages/shared/inbox/project-batch.ts); the same
      // guards as every window write. On the phone's door too (contract
      // 7.43 to 7.45), whose idempotency log replays a batch's answer.
      const projectBatchMatch = /^\/api\/inbox\/projects\/([A-Za-z0-9_]+)\/(read|unread|resolve)$/.exec(path);
      if (projectBatchMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const projectId = projectBatchMatch[1]!;
        if (!isInboxId("prj", projectId)) throw new InboxError("validation_error", "A project id (prj_).", { field: "project" });
        if (!store.project(projectId)) throw new InboxError("project_not_found", `No project ${projectId}.`);
        const action = projectBatchMatch[2]!;
        const batchId = batchIdOf(body);
        const route = `${action}:${projectId}:${action === "resolve" ? String(body.resolved !== false) : ""}`;
        if (batchId !== null) {
          const seen = batches.get(batchId);
          if (seen && seen.route !== route) throw new InboxError("batch_id_reused", "This batch_id answered another request.");
          if (seen) return json({ ...(seen.answer as object), replayed: true });
        }
        const rows = (ids: readonly string[]) => ids.map((id) => store.listRow(id)).filter((row): row is InboxListRow => row !== null);
        const asked = store.inboxes.asked(body.inbox);
        const inbox: InboxScope = asked ? store.inboxes.means(asked) : "all";
        const folder = () => projectFolders(undefined, inbox).find((p) => p.id === store.canonicalProjectId(projectId)) ?? null;
        let answer: Record<string, unknown>;
        // A batch that stopped partway (a write failed): the threads it changed get their notes, and the
        // answer names them with `error`, so the window offers Undo for what did apply and says the rest
        // did not change. The cause goes to stderr, never the page.
        const incomplete = (error: string | undefined) => {
          if (error === undefined) return {};
          process.stderr.write(`Inbox: the project menu's batch on ${projectId} stopped partway: ${error}\n`);
          return { error: { code: "batch_incomplete", message: "Stopped partway; the other threads did not change." } };
        };
        if (action === "read") {
          const { error, ...batch } = markProjectRead(store, projectId, inbox, batchMovedOn(store, body.newest_at));
          for (const id of batch.read) scheduleSetAside(id);
          answer = { project: folder(), batch, threads: rows([...batch.read, ...batch.looked]), ...incomplete(error) };
        } else if (action === "unread") {
          const ids = threadIdList(body.threads, "threads");
          const looked = body.looked === undefined ? [] : threadIdList(body.looked, "looked");
          const result = unmarkProjectRead(store, projectId, ids, looked);
          answer = { project: folder(), threads: rows(result.done), skipped: result.skipped };
        } else {
          if (body.resolved !== undefined && typeof body.resolved !== "boolean") throw new InboxError("validation_error", "resolved: must be a boolean.", { field: "resolved" });
          if (body.resolved !== false) {
            const { error, ...batch } = archiveProject(store, projectId, inbox, batchMovedOn(store, body.newest_at));
            // A came-back thread sent back by Mark read: its set-aside note, as for the single action.
            for (const id of batch.read) scheduleSetAside(id);
            answer = { project: folder(), batch, threads: rows([...batch.resolved, ...batch.read]), ...incomplete(error) };
          } else {
            const named = body.threads;
            if (!named || typeof named !== "object" || Array.isArray(named)) {
              throw new InboxError("validation_error", "threads: { resolved: [ids], read: [ids] } from the batch to undo.", { field: "threads" });
            }
            const { resolved, read } = named as Record<string, unknown>;
            const undo = { resolved: threadIdList(resolved, "threads.resolved"), read: threadIdList(read, "threads.read") };
            const result = unarchiveProject(store, projectId, undo);
            // Unarchived: a Mark read's set-aside note an archive held back is due again (as for the single Unarchive).
            for (const id of undo.resolved) if (result.done.includes(id)) scheduleSetAside(id);
            // An action item's Done an archive held back is sent once the thread is open again.
            if (result.done.length > 0) {
              settleActions();
              if (store.actionsPending() > 0) scheduleActionSettle();
            }
            answer = { project: folder(), threads: rows(result.done), skipped: result.skipped };
          }
        }
        rememberBatch(batchId, route, answer);
        return json({ ...answer, replayed: false });
      }

      // A guided review's expand arrows (packages/server/inbox-guides.ts): one changed file's whole text, for anyone
      // reading the guide. It reads the project's own git and working tree; only Code review may ask the forge.
      const guideFile = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/guide\/file$/.exec(path);
      if (guideFile) {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const filePath = changedFilePath(url.searchParams.get("path"));
        const message = store.message(guideFile[1]!);
        if (!message) return json({ error: "No such message.", code: "message_not_found" }, 404);
        if (!message.guide) return json({ error: "This message carries no guided review.", code: "guide_not_found" }, 404);
        const { sha256 } = message.guide;
        const projectRoot = store.project(message.project_id)?.root ?? null;
        const contents = await inboxGuideFileContents(store, sha256, filePath, projectRoot, (ids, oldPath) => {
          if (!codeReviewOn()) return null;
          const pullKey = guidePullKey(store, sha256);
          // Only a PR of this message's own project: a guide cannot name any PR on this machine to read its files.
          return pullKey && pulls.find(pullKey)
            ? pullRoots(pullKey).then((roots) => (projectRoot && roots.includes(projectRoot) ? pulls.fileContents(pullKey, "layer", filePath, roots, ids, oldPath) : { oldContent: null, newContent: null }))
            : null;
        });
        return json({ serverSession, ...contents });
      }

      // A guided review's image previews (inbox-review-image.ts): one side of a changed image, the blob the guide's patch
      // names, from the project's git or working tree; as for the arrows, only Code review may ask the forge.
      // And a picture a changed Markdown file shows (inbox-review-markdown-image.ts), and the package changes card
      // (inbox-package-changes.ts): the same reader (`guideSideReader`), given the same extras.
      const guideImage = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/guide\/(review-image|review-markdown-image|package-changes)$/.exec(path);
      if (guideImage) {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const message = store.message(guideImage[1]!);
        if (!message) return json({ error: "No such message.", code: "message_not_found" }, 404);
        if (!message.guide) return json({ error: "This message carries no guided review.", code: "guide_not_found" }, 404);
        const { sha256 } = message.guide;
        const projectRoot = store.project(message.project_id)?.root ?? null;
        const pullKey = codeReviewOn() ? guidePullKey(store, sha256) : null;
        const forge =
          pullKey && pulls.find(pullKey)
            ? async (side: "old" | "new", filePath: string, oldPath: string | undefined, maxBytes: number) => {
                const roots = await pullRoots(pullKey);
                // Only a PR of this message's own project: a guide cannot name any PR on this machine to read its files.
                return projectRoot && roots.includes(projectRoot) ? pulls.fileBytes(pullKey, "layer", side, filePath, oldPath, roots, maxBytes) : ({ kind: "missing" } as const);
              }
            : undefined;
        // One read of the guide: its patch, and the commit it pins (a pure rename's sides, a file the patch does not change).
        const review = guideReviewOf(store, sha256);
        const read = { patch: review?.patch ?? null, revision: review?.revision ?? null, root: projectRoot, ...(forge ? { forge } : {}) };
        if (guideImage[2] === "package-changes") {
          const out = await guidePackageChanges({ ...read, messageId: message.id, params: url.searchParams, cardOn: packageCardOn(loadConfig()) });
          return Response.json(out.body, { status: out.status, headers: { "Cache-Control": "no-store" } });
        }
        const asked = { ...read, messageId: message.id, params: url.searchParams, ifNoneMatch: req.headers.get("if-none-match"), signal: req.signal };
        return reviewImageHttp(await (guideImage[2] === "review-image" ? guideReviewImage(asked) : guideReviewMarkdownImage(asked)));
      }

      // Guided reviews (step 5): the snapshot a message carries (packages/server/inbox-guides.ts).
      const guide = await inboxGuideRoute(req, path, store, serverSession, codeReviewOn);
      if (guide) return guide;

      // Undo a hand-off inside its window (approval "inbox-tag-handoff"): the reply goes as an Ask instead.
      const handoffUndo = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/handoff\/undo$/.exec(path);
      if (handoffUndo) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json({ message: store.undoHandoff(handoffUndo[1]!) });
      }

      /**
       * Not a permission question, or the person's own call: a window's (the page's own Origin, this Host, and this
       * run's serverSession) or a paired device's through the device door (its token already checked).
       */
      const answeredFromWindow = (request: Request, body: Record<string, unknown>, target: InboxMessage | null | undefined): boolean => {
        // A verdict on a file the agent asked to approve is the person's own press too, never an agent's call (#4434).
        const fileVerdict = body.attachment_verdict !== undefined && body.attachment_verdict !== null;
        // A plan card's Start or Send back (`plan`) is the person's too: a window's or a paired device's press, never an agent's call.
        if (!fileVerdict && body.plan === undefined && (target?.author.kind !== "agent" || !isInboxPermissionSession(target.author.session))) return true;
        // A linked machine answers for a press in a window there only (its Inbox checked it), never for an agent's call.
        return personsWindow(request, body);
      };

      const messageMatch = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/(picks|reply|reask|resolve|reopen)$/.exec(path);
      if (messageMatch) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        const messageId = messageMatch[1]!;
        // A launched session's permission prompt is answered from a window only: the page's own Origin and
        // this run's serverSession, never a bare local call (an agent's curl). A tightening, not a secret:
        // see "Permission prompts" in docs/agent-guides/inbox-launch.md.
        if ((messageMatch[2] === "picks" || messageMatch[2] === "reply") && !answeredFromWindow(req, body, store.message(messageId))) {
          // A linked machine without the window's mark: an agent's call there, or a Plannotator there from before the mark.
          const door = fromDeviceDoor.get(req);
          const from = door?.platform === MACHINE_PLATFORM ? machines.machineOfDevice(door.device_id) : null;
          if (from) return json({ error: `Update Plannotator on ${from.name} to answer from there.`, code: "window_only" }, 403);
          // A file verdict says so; a plan's Start or Send back says so; a permission prompt's answer says that.
          return json({ error: body.attachment_verdict !== undefined && body.attachment_verdict !== null ? INBOX_APPROVAL_WINDOW_ONLY_TEXT : (inboxPlanWindowRefusal(body) ?? "A permission prompt is answered in the Inbox window."), code: "window_only" }, 403);
        }
        switch (messageMatch[2]) {
          case "reopen": {
            if (typeof body.key !== "string") throw new InboxError("validation_error", "key: required.", { field: "key" });
            return json({ message_id: messageId, questions: store.reopenAnswered(messageId, body.key) });
          }
          case "picks": {
            // `unsent_only` (decision mode): a pick that raced the Send of its reply never reopens what went.
            if (body.unsent_only !== undefined && typeof body.unsent_only !== "boolean") {
              throw new InboxError("validation_error", "unsent_only: a boolean.", { field: "unsent_only" });
            }
            // `confirm_full`: the person confirmed Full permissions on a launched session's permission question.
            if (body.confirm_full !== undefined && typeof body.confirm_full !== "boolean") {
              throw new InboxError("validation_error", "confirm_full: a boolean.", { field: "confirm_full" });
            }
            // `skip_now`: Skip on a question card closes it at once and wakes no one (store.savePicks).
            const questions = store.savePicks(messageId, body.questions as never, { unsentOnly: body.unsent_only === true, confirmFull: body.confirm_full === true, skipNow: body.skip_now === true, sentFrom: sentFromOf(req, via, body) });
            return json({ message_id: messageId, questions, reply: null });
          }
          case "reply": {
            // The sessions the person tagged with `@` (approval "inbox-tag-agents"): each one live
            // with a connection that understands tags, or an MCP agent the Inbox knows; any other
            // is refused before anything is written. A replay answers what it wrote, as it was.
            const tagKey = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
            // A coordinator's chat (experimental `coordinator`): a tag names the agent to use and goes to no one, so none
            // is read or kept: the words keep the name, and only the coordinator gets the reply (the window sends none).
            // A verdict on a file: the bytes the person read are the file's, checked before anything is written (a replay answers what it wrote).
            if (body.attachment_verdict !== undefined && body.attachment_verdict !== null && !(tagKey && store.replyByKey(messageId, tagKey))) {
              await checkedAttachmentVerdict(store, messageId, body.attachment_verdict);
            }
            const tagsNew = !(body.tags === undefined || body.tags === null || (tagKey && store.replyByKey(messageId, tagKey)) || inCoordinatorChat(messageId));
            // A far session its computer's agents do not list (that computer restarted since `@` opened) is read there
            // once more: before the check below, so an agent's message written while it is read is not missed.
            if (tagsNew) await farTags.prepare(body.tags);
            // Rule 11 (linked machines): a reply held on another machine says the newest seq of the thread the person
            // saw; when an agent wrote to the thread after it, the late words are refused, never put on the new question.
            // A replay answers what it wrote.
            if (body.seen_through_seq !== undefined) {
              if (typeof body.seen_through_seq !== "number" || !Number.isSafeInteger(body.seen_through_seq) || body.seen_through_seq < 0) {
                throw new InboxError("validation_error", "seen_through_seq: a whole number.", { field: "seen_through_seq" });
              }
              const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
              const target = store.message(messageId);
              const thread = target ? store.thread(target.thread_id) : null;
              if (thread && !(key && store.replyByKey(messageId, key)) && replyIsStale(thread.messages, body.seen_through_seq, (id) => store.messageCursor(id))) {
                throw new InboxError("thread_moved_on", "The agent wrote again after you read this thread; your reply was not sent. Read it again, then reply.");
              }
            }
            // Grid's Nudge (inbox-grid-nudge.ts), held while this computer was away: refused when the work moved since
            // its quiet stretch began (a step, a PR put on, a check run seen to start or end). A replay answers what it wrote.
            // The row as the list draws it (the launch decorator), steps counted only while the Checklist is on.
            if (body.nudge !== undefined) gridNudgeCheck(store, { live: threadPullStates.live, decorate: launch.rowDecorator(), stepsOn, now: Date.now() }, messageId, body);
            // The session that asked has ended and the person picked another
            // live session to take the reply: checked here as New message
            // checks its session (null: not live, 409 and nothing written).
            // An unknown message is the store's 404, never "not live".
            // Or a new session (`to.launch`): prepared here as New message's, started once the reply is written.
            const startsSession = replyStartsSession(body.to);
            const door = fromDeviceDoor.get(req);
            const fromMachine = door?.platform === MACHINE_PLATFORM;
            // Another machine starts an agent here only for what the person pressed in a window there: never an agent's call.
            const launching = startsSession ? await replyLaunch.prepare(messageId, body, fromMachine ? { from: machines.machineOfDevice(door.device_id), window: door.window } : null) : null;
            const asked = body.to === undefined || startsSession ? undefined : store.message(messageId);
            const to = launching ? launching.to : body.to === undefined || !asked ? undefined : live.replyTarget(asked.thread_id, body.to);
            const tagged = tagsNew ? tagModes(messageId, body.tags) : undefined;
            const tags = tagged?.tags;
            const handoff = tagged?.handoff;
            // Files the person pasted into the reply box: their uploads become
            // attachments on the reply, exactly as compose's become a thread's.
            // A replay answers the reply it wrote before anything is copied
            // (its uploads are gone by then); the rest checks the message first.
            // A reply to an earlier run of a routine says that run ended (inbox-scheduled.ts); a replay answers as before.
            if (!(tagKey && store.replyByKey(messageId, tagKey))) scheduled.checkReply(messageId, body.to);
            // With the pictures pasted into the answers it sends, whichever window sent it (answer-files.ts).
            const { attachments, uploads } = await replyAttachments(store, messageId, body, new Date().toISOString());
            const annotationFiles = await commentedFiles(store, body.annotation_ids);
            // Written to one subagent (inbox-subagents.md): it goes to its session, whose connection hands it over there.
            const oneOf = typeof body.subagent === "string" && subagentsOn() ? subagents.who(store.message(messageId)?.thread_id ?? "", body.subagent) : null;
            if (body.subagent !== undefined && !oneOf && !(tagKey && store.replyByKey(messageId, tagKey))) throw new InboxError("subagent_gone", "That subagent is not known here any more; nothing was sent. Write to its session instead.");
            // In a thread of several sessions: it answers what the subagent's own session last wrote there, so it goes to that one.
            const answersId = oneOf && !ownedBy(messageId, oneOf.session) ? (store.thread(store.message(messageId)!.thread_id)?.messages.findLast((one) => ownedBy(one.id, oneOf.session))?.id ?? messageId) : messageId;
            // `/ship` (inbox-ship-it.ts): a Send like any other, its words with the instruction after them; a replay answers as before.
            const ship = body.ship_it === true && !(tagKey && store.replyByKey(messageId, tagKey)) ? shipIt.shipWords(store.message(messageId)?.thread_id ?? "", typeof body.words === "string" ? body.words : "") : null;
            let goal: ReturnType<typeof coordinatorGoalReply> | undefined;
            let result: ReturnType<typeof store.sendReply>;
            let starting: Awaited<ReturnType<typeof replyStarts.prepare>> = null;
            try {
              // New agents beside its recipient (`starts`): all prepared now, or nothing is sent.
              starting = await replyStarts.prepare(messageId, body, fromMachine ? { from: machines.machineOfDevice(door.device_id), window: door.window } : null);
              if (body.goal !== undefined && !(tagKey && store.replyByKey(messageId, tagKey))) {
                goal = coordinatorGoalReply(coordinators, store.message(messageId)?.thread_id, body.goal, body.words);
              }
              result = store.sendReply(answersId, {
                ...(oneOf ? { for_subagent: { id: oneOf.id, name: oneOf.name } } : {}),
                ...(attachments.length > 0 ? { attachments } : {}),
                ...(to === undefined ? {} : { to }),
                ...(to && asked && takesOver(store, asked.thread_id, asked, asked.to?.session, thereInThread(live, launch, asked.thread_id)) ? { took_over: true } : {}),
                // The new session owns the thread from this reply on.
                ...(launching ? { launch: launching.launch, took_over: true } : {}),
                ...(tags && tags.length > 0 ? { tags } : {}),
                ...(body.recipient_tag !== undefined && !inCoordinatorChat(messageId) ? { recipient_tag: body.recipient_tag } : {}),
                ...(handoff ? { handoff } : {}),
                words: ship ? ship.words : typeof body.words === "string" ? body.words : undefined,
                questions: (body.questions as never) ?? [],
                idempotency_key: body.idempotency_key as string,
                feedback: typeof body.feedback === "string" ? body.feedback : undefined,
                annotation_ids: body.annotation_ids as never,
                annotation_files: annotationFiles,
                viewing: body.viewing,
                sent_from: sentFromOf(req, via, body),
                ...(!ship && !goal && personsWindow(req, body) ? { typed: true as const } : {}),
                // Sent from the thread's canvas: what they drew or picked, read from the stored scene, or from the reply's
                // own scene file when the save of it never landed (inbox-canvas.ts).
                ...(body.sketch && canvasCap.on() ? (() => { const thread = store.message(messageId)?.thread_id; const sketch = thread ? canvas.replySketch(thread, body.sketch, attachments) : undefined; return sketch ? { sketch } : {}; })() : {}),
                // A verdict on a review (Approve / Send feedback in the review's header): only while Code review is on.
                ...(body.review_verdict !== undefined && body.review_verdict !== null
                  ? codeReviewOn()
                    ? { review_verdict: body.review_verdict }
                    : (() => {
                        throw new InboxError("code_review_off", "Code review is off in this Inbox (Settings → Capabilities); nothing was sent.");
                      })()
                  : {}),
                // A verdict on a file the agent asked to approve (checked above): any Inbox, any capability.
                ...(body.attachment_verdict !== undefined && body.attachment_verdict !== null ? { attachment_verdict: body.attachment_verdict } : {}),
                // The questions the person chose to skip ("Skip them"): only these. The old
                // `skip_unanswered` flag is ignored (approval "inbox-explicit-skip", 2026-10-21).
                skip: body.skip,
                actions: body.actions,
                // Start / Send back on the agent's plan card (shared/inbox/plan-reply.ts); person-only (answeredFromWindow).
                ...(body.plan !== undefined ? { plan: body.plan } : {}),
                // The message the reply quotes (approval "inbox-reply-quote"); absent from an older window.
                ...(goal ? { goal_key: goal.ask.key, quote: { of: goal.ask.message_id } } : body.quote !== undefined ? { quote: body.quote } : {}),
                // New thread from this message: no #tag read from the words, and no "still open" line under them.
                ...(body.author_only === true ? { author_only: true } : {}),
                ...(body.from_card === true ? { from_card: true } : {}),
                // A skill emoji pressed in the reaction tray: kept on the reply; the words are the window's `/<skill>` reply.
                ...(body.skill_reaction !== undefined ? { skill_reaction: body.skill_reaction } : {}),
                // Nudge pressed on Grid's stale line: kept on the reply; the words are the window's.
                ...(body.nudge !== undefined ? { nudge: body.nudge } : {}),
              });
            } catch (error) {
              removeInboxAttachmentFiles(store.dir, attachments);
              replyLaunch.settle(launching, null);
              replyStarts.abandon(starting);
              // A skip-only Send whose questions closed meanwhile: a no-op, so
              // the rest of a Send to several sessions still goes.
              if (error instanceof InboxError && error.code === "nothing_to_send") {
                const dropped = Array.isArray(error.details.dropped) ? { dropped: error.details.dropped } : {};
                return json({ message_id: messageId, questions: store.questionsOf(messageId), reply: null, replayed: false, nothing_to_send: true, ...dropped });
              }
              throw error;
            }
            if (goal && !result.replayed && goal.ask.state === "complete") {
              coordinators.setAsk(goal.id, { ...goal.ask, state: "open" });
            }
            // A /create-routine Send's grant, before its session (a new one too) can read the reply.
            if (!result.replayed) noteSend(req, body, result.reply);
            if (ship?.instructs && !result.replayed) shipIt.began(result.reply, store.message(answersId) ?? result.reply);
            // Written: the new session starts before anything else this Send tidies, so nothing after can leave it unstarted.
            replyLaunch.settle(launching, { message: result.reply, replayed: result.replayed });
            const startWords = ship ? ship.words : typeof body.words === "string" ? body.words : undefined;
            // Swarm: a new agent in a swarm's thread joins it; the reply box's Make this a swarm makes the thread one with the agents it starts.
            const inThread = result.reply.thread_id;
            const asks = body.swarm === true && !!starting?.length && !result.replayed && swarmOn() && !store.swarmOf(inThread);
            // Refused, the reply still stands and its agents still start, in the thread as it is.
            const makes = asks && (await convertToSwarm(swarmCtx, inThread, { idempotency_key: `${String(body.idempotency_key).trim()}:swarm` }, starting!.length).then(() => true, (error) => (error instanceof InboxError && error.code === "too_few_agents" ? "too_few_agents" as const : "failed" as const)));
            const swarmBlock = !starting?.length || !swarmOn() || !store.swarmOf(inThread)?.on ? null : makes === true ? swarmConvertBody() : swarmAddBody();
            replyStarts.begin(starting, answersId, result.reply, { words: swarmBlock ? `${startWords ?? ""}\n\n${swarmBlock}` : startWords, idempotency_key: String(body.idempotency_key).trim(), sent_from: sentFromOf(req, via, body), ...(personsWindow(req, body) ? { typed: true as const } : {}) }, typeof makes === "string" ? { no_swarm: makes } : {});
            // The Send that carried the reply box's draft: its words go (a replay too, since the first one sent them)
            // while it is the draft those words were saved as (`updated_at`), with the files this Send carried (a file
            // it did not carry stays, as a draft of files only); or it goes whole while it holds exactly those words
            // and only files this Send carried. Another window's newer, different draft stays.
            if (typeof body.clear_draft === "string") {
              const threadId = store.message(messageId)?.thread_id;
              const words = typeof body.words === "string" ? body.words : undefined;
              if (threadId && store.clearSentReplyDraft(threadId, body.clear_draft, words, uploads)) {
                usage.count("inbox.drafts.sent");
                tellDraft(threadId);
              }
            }
            // Sent from the thread's canvas, and stored: the things the reply lists are now shown, as they were when it was
            // written, to the session the reply went to (its addressee, else the session that wrote the message
            // answered). Never before the store took the reply, never on a replay, never to anyone else.
            if (!result.replayed && result.reply.sketch) {
              const answered = store.message(messageId);
              const session = result.reply.to?.session ?? (answered?.author.kind === "agent" ? answered.author.session : null);
              if (session) canvas.replyShown(result.reply.thread_id, result.reply.sketch, session);
            }
            // A hand-off waits out its Undo window, then goes to both sessions.
            if (!result.replayed && result.reply.handoff) scheduleHandoffSettle();
            if (result.replayed) removeInboxAttachmentFiles(store.dir, attachments);
            // Sent: the uploads are the reply's attachments now, so no reply draft names them any more (one that kept
            // a paste this Send did not carry, or another thread's): each draft that changed is told to its windows.
            else if (attachments.length > 0) {
              removeInboxUploads(store.dir, uploads);
              for (const threadId of store.dropSentUploadsFromReplyDrafts(uploads)) tellDraft(threadId);
            }
            // `with_thread` (the window's Send, its last reply): the thread as a read of it would answer now, so the
            // sent reply is drawn from this answer, with no read of the thread after it.
            const threadRead = body.with_thread === true ? await windowThreadRead(store.message(messageId)?.thread_id ?? "") : null;
            return json({
              message_id: messageId,
              questions: store.questionsOf(messageId),
              reply: result.reply,
              replayed: result.replayed,
              // Answers left out, the rest sent: their question is not on the message (a stale card's key).
              ...(result.dropped ? { dropped: result.dropped } : {}),
              ...(threadRead ? { thread_read: threadRead } : {}),
              // `/ship`: the thread's record as it is now, so a window knows this Inbox took it (an older one leaves it out).
              ...(body.ship_it === true ? { ship_it: store.message(result.reply.thread_id)?.ship_it ?? null } : {}),
            });
          }
          case "reask": {
            // Re-ask (approval "inbox-reask"): a note asking the session that
            // wrote this message for its open questions again, in one message.
            // `to`: another live session, because the one that asked has ended
            // (checked as a reply's is; null: not live, 409, nothing written).
            const asked = body.to === undefined ? undefined : store.message(messageId);
            const to = body.to === undefined || !asked ? undefined : live.replyTarget(asked.thread_id, body.to);
            // The key and `to` only: Re-ask all's left picks are never taken from a body.
            const result = store.sendReask(messageId, { ...messageReaskInput(body, to), sent_from: sentFromOf(req, via, body) });
            return json({
              message_id: messageId,
              questions: store.questionsOf(messageId),
              reply: result.reply,
              replayed: result.replayed,
            });
          }
          case "resolve": {
            if (body.resolved !== undefined && typeof body.resolved !== "boolean") {
              throw new InboxError("validation_error", "resolved: must be a boolean.");
            }
            // A linked computer's Combine archive that lands late (inbox-combine-guard.ts): skipped, not refused, when
            // the thread moved on since that Combine read it.
            const skipped = combineArchiveSkip(store, messageId, body);
            if (skipped) return json({ skipped });
            if (body.resolved !== false && markMovedOn(store, messageId, body.newest_at)) return json({ thread: store.listRow(store.message(messageId)!.thread_id), skipped: "thread_moved_on" });
            combineArchiveAgain(store, messageId, body);
            // The person's Archive (the window, a phone, a linked machine's forward): it ends a snooze. One a command
            // made for an agent (`plannotator inbox threads archive`, its `by`) is that agent's, as `resolve_message` is.
            const resolvedBy = lineByOf(req, body);
            const thread = store.resolveThread(messageId, body.resolved !== false, resolvedBy ? "agent" : "person");
            // Unarchived: a Mark read's set-aside note an archive held back is due again.
            if (body.resolved === false) {
              scheduleSetAside(thread.thread_id);
              // An action item's Done an archive held back (archived inside its Undo window) is sent now, or when its window passes.
              settleActions();
              if (store.actionsPending() > 0) scheduleActionSettle();
            }
            return json({ thread, ...(resolvedBy ? { by: resolvedBy } : {}) });
          }
        }
      }

      // `/`, and the Spaces page's own address while the `spaces` switch is on (inbox-spaces-routes.ts).
      if (isWindowPagePath(path, spacesOn) && (req.method === "GET" || req.method === "HEAD")) {
        // One origin on the loopback port (inbox-canonical.ts); the tailnet address stays where it was opened.
        const canonical = inboxCanonicalRedirect(req, url, baseUrl, via);
        if (canonical) return canonical;
        const page = currentWindowPage();
        // A page load (or a refresh) asks for a new release when the answer is
        // over a minute old: fire-and-forget, the button follows on the event stream.
        if (req.method === "GET") updates.nudge();
        const answer = await windowPage(req, page, compressWindowAsset(req, via, "/"), framers);
        return fromOwnTailnetNode.has(req) ? lookCarry.carry(req, answer) : answer;
      }
      if (isSemDiffRequest(path)) {
        const answer = await answerSemDiffRequest(semDiffAssets, path, req.method, req.headers.get("accept-encoding"), via !== "local" || req.headers.has("x-forwarded-for"));
        return new Response(answer.body as BodyInit, { status: answer.status, headers: answer.headers });
      }
      // The window's scripts, fonts and pictures, by name from the pack (404 for any other); scripts and SVG compressed on every listener as the page is.
      if (path.startsWith(PACKED_ASSET_ROUTE_PREFIX)) return packedAppResponse(windowApp, req, path, compressWindowAsset(req, via, path));
      if ((path === "/favicon.png" || path === "/favicon.ico") && req.method === "GET") return handleFavicon(path);
      // The window's service worker, for notifications only (inbox-service-worker.ts).
      if (path === "/sw.js" && req.method === "GET") return inboxServiceWorkerResponse();
      // The person's own themes, for the window's first frame (packages/shared/theme-files.ts).
      // A literal (CUSTOM_THEMES_SCRIPT_PATH), so the API table check reads this route.
      if (path === "/plannotator-themes.js" && req.method === "GET") return handleCustomThemesScript(url.searchParams, dataDir);
      // The installed app's manifest and icons (inbox-app-icons.ts).
      if (req.method === "GET") {
        const appIcon = inboxAppIconResponse(path);
        if (appIcon) return appIcon;
      }

      // A running local site in a thread (inbox-live.ts): local only, since the proxy relays the
      // person's signed-in dev app; another site's page is refused, reads included.
      const liveAnswer = await liveSites.route(req, path, via);
      if (liveAnswer) return liveAnswer;

      // Step 8: the live sessions of a thread's project, and New message.
      // Session labels (issue #2450) ride these two.
      const newMessage = await live.route(req, path, (body) => sentFromOf(req, via, body));
      if (newMessage) return newMessage;
      // Tags (approval "inbox-tag-agents"): who the person can tag with `@` (packages/server/inbox-tags.ts).
      const taggable = await tagsRoute.route(req, path);
      if (taggable) return taggable;
      // Run on a `:::run` block and Save on a `:::secret` block (inbox-run-routes.ts): the person's press only.
      const ran = await runRoutes.route(req, path);
      if (ran) return ran;
      if (path.endsWith("/dont-ask") && !isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
        return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
      }
      const dontAskAnswer = await dontAsk.route(req, path, json, readBody);
      if (dontAskAnswer) return dontAskAnswer;
      // Thread steps (approval "inbox-thread-steps"): a thread's lists with each session's presence (packages/server/inbox-steps.ts).
      const steps = stepsRoute.route(req, path);
      if (steps) return steps;
      // A thread's Claude Code subagents (inbox-subagents.ts). Writing to one and Stop stay behind experimental.subagents.
      const subagentsOf = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/subagents$/.exec(path);
      if (subagentsOf && req.method === "GET") {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        return json(subagents.read(subagentsOf[1]!, url.searchParams.get("open"), url.searchParams.has("every")));
      }
      // Another agent's words into a thread by command (inbox-agent-command.ts): an Inbox note, never the person's reply.
      const agentTell = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/tell$/.exec(path);
      if (agentTell) {
        if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        // A linked computer's forward names a session of that computer: only this computer's own are checked here.
        const knownSession = fromDeviceDoor.get(req) ? undefined : (session: string) => live.hostOf(session) !== null || store.lastThreadOf(session) !== null;
        return json(createAgentTellRoute({ store, knownSession, subagent: (thread, key) => (subagentsOn() ? subagents.who(thread, key) : null) })(agentTell[1]!, body));
      }
      const subagentStop = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/subagents\/stop$/.exec(path);
      if (subagentStop && subagentsOn()) {
        if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await readBody(req);
        if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (!subagents.stop(subagentStop[1]!, typeof body.key === "string" ? body.key : "")) return json({ error: "It is not at work any more, or cannot be stopped from here.", code: "not_stoppable" }, 409);
        return json({ ok: true });
      }
      // A thread's canvas (inbox-canvas.ts): the window's read and save, and its answers to the server's drawing jobs.
      // Only while the canvas is on (Settings → Capabilities); off, every one is refused and nothing stored is touched.
      if (/^\/api\/inbox\/threads\/[A-Za-z0-9_]+\/canvas(\/picture|\/undo|\/files)?$/.test(path) || /^\/api\/inbox\/threads\/[A-Za-z0-9_]+\/canvas\/files\/[A-Za-z0-9_-]+$/.test(path) || path === "/api/inbox/canvases" || path.startsWith("/api/inbox/canvas/jobs/")) {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        if (!canvasCap.on()) return json(INBOX_CANVAS_OFF_ANSWER, 409);
        const canvasAnswer = await canvas.route(req, path);
        if (canvasAnswer) return canvasAnswer;
      }
      // A thread's PRs (approval "inbox-pr-binding"): the window's read and the person's add and remove (inbox-thread-pulls.ts).
      // Never another site. On the device door for a linked machine (mark `pulls`), never a phone.
      if (/^\/api\/inbox\/threads\/[A-Za-z0-9_]+\/pulls$/.test(path)) {
        if (!isSameOriginOrNoOrigin(origin, req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
          return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
        }
        const pullsAnswer = await threadPullsRoute.route(req, path);
        if (pullsAnswer) return pullsAnswer;
      }

      // #1813: an image a message's body shows, read from wherever it is on this
      // computer outside the home folder's hidden folders (packages/server/inbox-message-images.ts).
      const image = await inboxMessageImageRoute(req, url, store, imageCapture.shown);
      if (image) return image;

      // "Open in": an attachment in its own app, by id only (packages/server/inbox-open-in.ts).
      const opened = await openInRoute(req, path, screenVia(req, via));
      if (opened) return opened;

      // Step 2: attachments by id, annotations, the HTML asset route, delete
      // thread and delete project (packages/server/inbox-attachments.ts).
      const attached = await attachmentRoutes(req, url);
      if (attached) return attached;

      // Phones: pairing, the device list and revoke, the tailnet and Wi-Fi switches.
      const phoneRoute = phones ? await phones.windowRoute(req, url) : null;
      if (phoneRoute) return phoneRoute;

      if (path.startsWith("/api/")) return json({ error: "Not found", code: "not_found" }, 404);
      return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
    } catch (error) {
      return errorResponse(error);
    }
  };

  // Snooze, by any route the person has (the window and the phone here, a linked machine's thread through the
  // forward, a phone app or a linked machine through the door, which hands its write to this same path): once it went
  // through, the one-time Snooze announcement never shows (approval "inbox-snooze-announce"). snoozes.json cannot say
  // so: it deletes itself with the last snooze.
  const handleMarkingSnoozes = async (req: Request, via: RequestVia): Promise<Response> => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    const ask = req.method === "POST" && INBOX_SNOOZE_WRITE.test(pathname) ? req.clone() : null;
    // The same for tags, by the same routes (inbox-tags-used.ts): the person's first tag write marks them used.
    const tagUse = isInboxTagUse(req.method, pathname);
    const response = await handle(req, via);
    if (tagUse && response.ok) tagsUsed.mark();
    if (ask && response.ok) {
      const body = (await ask.json().catch(() => null)) as { until?: unknown } | null;
      if (typeof body?.until === "string") markSnoozeUsed();
    }
    return response;
  };
  // With the debug log on only (inbox-perf.ts): Server-Timing on every API answer, slow requests and a stalled loop
  // noted. Off, the handler is not wrapped and perfPhase does nothing but a compare.
  // The store's load time and the loop watch start with the first request the log keeps, so the log stays empty until then.
  let stopLoopWatch: (() => void) | null = null;
  const releasePerfPhases = debugLog ? retainPerfPhases() : null;
  const isLoggedApiPath = (req: Request): boolean => {
    try {
      const pathname = new URL(req.url, "http://127.0.0.1").pathname;
      return pathname.startsWith("/api/inbox/") && pathname !== INBOX_DEBUG_PATH;
    } catch {
      return false;
    }
  };
  const logged = debugLog
    ? debugLog.wrap(async (req: Request, via: RequestVia) => {
        if (!stopLoopWatch && isLoggedApiPath(req)) {
          stopLoopWatch = watchLoopStalls((ms, cause) => debugLog.note("loop_stall", { ms, ...cause }));
          let messages = 0;
          const threadIds = store.threadIds("all");
          for (const id of threadIds) messages += store.threadMessageIds(id).length;
          debugLog.note("store_load", { ms: Math.round(storeLoadMs), threads: threadIds.length, messages, from_index: store.indexStatus().restored });
        }
        return handleMarkingSnoozes(req, via);
      }, routeName)
    : handleMarkingSnoozes;
  const served = debugLog ? withServerTiming(logged, routeName, (slow) => debugLog.note("slow_req", { ...slow })) : handleMarkingSnoozes;

  /**
   * The window's own port: everything here came from this computer. A
   * request carrying what `tailscale serve` always adds (and a local client
   * never sends) came through a serve mapping pointed straight at this port,
   * such as a hand-made `tailscale serve --https=<port> http://127.0.0.1:<port>`.
   * Such a mapping hands the tailnet the whole Inbox, `/mcp` included (serve
   * passes a peer's own Host through), so the request is refused and Settings
   * offers the owner-only address instead.
   *
   * Note on X-Forwarded-For (#1867): a local reverse proxy (e.g. nginx, Caddy,
   * portless) also adds X-Forwarded-For with loopback IP(s). That is NOT tailscale
   * serve exposure. Tailscale serve forwards the peer's tailnet/remote IP. We only
   * treat X-Forwarded-For as tailnet exposure if it contains a non-loopback address.
   */
  const fetch = (req: Request): Promise<Response> => {
    noteInboxRequest();
    const hasTailscaleHeader = SERVE_IDENTITY_HEADERS.some((name) => req.headers.has(name));
    const forwardedFor = req.headers.get("x-forwarded-for");
    const hasExternalForwardedFor = forwardedFor !== null && !isLoopbackForwardedFor(forwardedFor);

    if (hasTailscaleHeader || hasExternalForwardedFor) {
      tailscale.noteServedRequest();
      return Promise.resolve(localOnly());
    }
    if (hasCfEdgeHeaders(req.headers)) return Promise.resolve(localOnly());
    return served(req, "local");
  };
  // What the window's own port answers the browser: the same answers, JSON compressed (inbox-encoding.ts). The
  // device door calls `fetch` above in process and reads plain bodies, so the encoding sits only here, on the
  // tailnet listener's dispatch, and on the door's own listeners (inbox-devices.ts `doorOnly`).
  const loopbackFetch = async (req: Request): Promise<Response> => encodeInboxResponse(req, await fetch(req));

  attachmentRoutes = createInboxAttachmentRoutes({
    store,
    serverSession,
    lineByOf,
    readBody,
    streamIdleMs: options.streamIdleMs,
    scheduleImageCapture: imageCapture.schedule,
    artifactMarksOf: (threadId: string) => artifactMarkBook.threadMarks(threadId, Date.now()),
    removedFile: (threadId: string, attachmentId: string) => artifactMarkBook.removedFile(threadId, attachmentId),
    // A deleted thread or project ends its own start, as archiving does.
    onThreadsGone: () => {
      ownStarts.threadsGone();
      void launch.threadsGone();
    },
  });
  // The port the person set, else the one the runs before wanted (a run that found it busy kept it as `home_port`).
  const homePort = resolveInboxPort(loadConfig()) ?? previous?.home_port ?? previous?.port;
  server = startOnLoopback(loopbackFetch, [homePort, previous?.port]);
  port = server.port as number;
  portChanged = !!previous?.port && port !== previous.port;
  baseUrl = inboxCanonicalBaseUrl(port);

  const registry: InboxRegistryEntry = {
    v: 1,
    pid: process.pid,
    port,
    url: baseUrl,
    version,
    token,
    serverSession,
    startedAt: new Date().toISOString(),
    home_port: homePort ?? port,
    // The runs this one follows, and the folder it is written in: a window left open across the restart keeps writing.
    ...(follows.length > 0 ? { follows } : {}),
    ...(home ? { home } : {}),
    ...(previous?.tailnet ? { tailnet: previous.tailnet } : {}),
    ...(previous?.lan ? { lan: previous.lan } : {}),
    // The mapping the last run made (its ports), so this start re-points or takes down its own.
    ...(previous?.tailscale ? { tailscale: previous.tailscale } : {}),
  };
  writeInboxRegistry(dataDir, registry);
  tailscale = createInboxTailscale({
    dataDir,
    port: () => port,
    registry: () => registry,
    dispatch: async (req, from) => {
      if (from?.ownNode) fromOwnTailnetNode.add(req);
      return markPlannotatorResponse(await encodeInboxResponse(req, await served(req, "tailnet")));
    },
    tailscale: options.tailscale,
    timers: options.tailscaleTimers,
    // Published by itself after Tailscale came back: every window's Settings row follows at once.
    onRepublished: () => {
      for (const listener of tailscaleListeners) listener();
    },
    flag: options.publishTailnet === true,
    maxRequestBodySize: INBOX_MAX_REQUEST_BYTES,
    // A terminal closing a foreground Inbox while published: the clean stop (both tailnet mappings), then exit.
    onHangup: () => {
      stop();
      process.exit(129);
    },
  });
  tailscale.start();
  cfAccess = createInboxCfAccess({
    dataDir,
    registry: () => registry,
    dispatch: async (req) => {
      fromCfDoor.add(req);
      return markPlannotatorResponse(await encodeInboxResponse(req, await served(req, "tailnet")));
    },
    forbiddenPort: (candidate) => candidate === port || candidate === INBOX_FORBIDDEN_PORT || isDoorTailnetPort(candidate),
    maxRequestBodySize: INBOX_MAX_REQUEST_BYTES,
    note: debugLog ? (event, data) => debugLog.note(event, data) : undefined,
    ...options.cloudflareAccess,
  });
  cfAccess.start();
  cfRoutes = createCfAccessRoutes({
    dataDir,
    door: cfAccess,
    json,
    readBody,
    sessionMismatch: (body) => (checkServerSession(body, serverSession) === "mismatch" ? json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409) : null),
    hooks: options.cloudflareAccessRoutes,
  });
  {
    const devices = createInboxDevices({
      dataDir,
      serverSession,
      // Add and Remove from a linked computer's window: this Inbox's own accounts.
      claudeAccounts,
      codexAccounts,
      planUsage: { antigravity: () => antigravityUsage.read(), opencode: () => openCodeUsage.read(), codex: readCodexUsage, useCodexReset: resetCodexUsage },
      port: () => port,
      registry: () => registry,
      readBody,
      // Only the door calls this, after the device's token: its requests may answer a permission prompt.
      dispatch: (req, from) => {
        fromDeviceDoor.set(req, from);
        return fetch(req);
      },
      now: options.now,
      refusalKeptMs: options.unlinkedRefusalKeptMs,
      tailscale: options.tailscale,
      probes: options.pairingProbes,
      removed: (deviceId) => stepWatches.forget(deviceId),
      relay: {
        paired: async (device, accountToken) => (relay ? relay.paired(device, accountToken) : null),
        admit: async (candidate, secret, accountToken) => (relay ? relay.admit(candidate, secret, accountToken) : "later"),
        carry: () => relay?.carry(),
        revoked: (device) => relay?.revoked(device),
      },
      phones: phonesOn,
      machines: () => machines ?? null,
      phoneLinked: () => phoneLinked,
      spacesOn,
      superOn: superThreadsOn,
      // A switch an agent on a linked computer turned here: this computer's own line for its person, in this
      // computer's home folder project (inbox-capability-note.ts). Its words are made here, never sent.
      noted: (device, note, written) => {
        const checked = capabilityNoteOf(note);
        const name = machines?.machineOfDevice(device.id)?.name ?? device.name;
        if (!checked || !name) return;
        void resolveProject(projectRoots.home ?? homedir())
          .then((project) => postCapabilityNotes(store, project.id, checked, name, written))
          .catch((error: unknown) => process.stderr.write(`Inbox: a capability line from ${name} was not posted (${error instanceof Error ? error.message : String(error)})\n`));
      },
      // A linked machine's agents read this Inbox's threads and their files (inbox-far-read.ts).
      // Each message's place is worded from the reading computer's side: who it is comes from its token (inbox-sent-from-reader.ts).
      agentRead: { read: (url, device) => agentReadDoorAnswer(mcpContext, url, machines?.readerNameOfDevice(device.id, device.name) ?? ""), file: (url) => agentFileDoorAnswer(store, url) },
      // ...and search and list them (inbox-far-find.ts): a project named by its git remote (unknown while git has not said).
      agentFind: {
        search: (url) => agentSearchDoorAnswer({ store, searchIndex: search.index, remoteOf: (root, waitMs) => farRemoteOf(repos, root, waitMs) }, url),
        threads: (url) => agentThreadsDoorAnswer({ store, remoteOf: (root, waitMs) => farRemoteOf(repos, root, waitMs) }, url),
      },
      // Tag an agent on another computer (inbox-far-tags.ts): this Inbox's agents for that computer's `@` list, a wake
      // for one of them (kept until it polls, inbox-far-wakes.ts), and that computer's sessions' answers and deliveries here.
      inboxes: inboxesLinked,
      farTags: {
        agents: () => json({ sessions: tagsRoute.liveHere(), away: [...new Set(farWakes.waiting().map((wake) => wake.session))].filter((session) => startFailed(session) || startedDeletedAt(session) !== null) }),
        wake: async (machine, body) => {
          const kept = farWakes.receive(machine, body, (threadId) => threadPageUrl(threadId));
          const session = body.session as string;
          if (body.withdrawn === true || (body.host || store.hostOfSession(session)) !== INBOX_CODEX_HOST) return kept;
          const wakes = await wakesNowSoon(store.sessionInPlaceOf(session) ?? session);
          return wakes === null ? kept : { ...kept, wakes };
        },
        reply: (machine, body) => farTags.agentReply(machine, body),
        delivered: (machine, body) => farTags.delivered(machine, body),
        look: (sessions) => {
          const agent = coordinatorAgents().find((a) => sessions.includes(a.session) || a.continues?.some((id) => sessions.includes(id))) ?? null;
          const runs = agent?.live ? runsInNow()(agent.session, agent.host) : null;
          return { agent: agent && { ...agent, ...(runs ? { runs_in: runs } : {}), ...withCloud(agent.session) }, owes: owesHere(sessions, []) };
        },
        // A coordinator there closes an agent here: every check is this Inbox's own, of its own threads.
        close: async (machine, body) => {
          if (!isInboxRecipientSessionId(body.session)) throw new InboxError("validation_error", "session: a session id.", { field: "session" });
          // Its agent only waits on the person in this thread: closed only where their reply starts it again here.
          const waits = typeof body.waiting === "string" && /^[A-Za-z0-9_]{1,80}$/.test(body.waiting) ? body.waiting : null;
          if (waits && !(launch.enabled() && launch.threadRun(waits, body.session) !== null)) throw new InboxError("agent_waits_on_person", "Its agent waits on the person's answer, and their reply would not start it again. Nothing was closed.");
          return agentClose.close(body.session, { asker: machine, ...(waits ? { finished: [waits], waiting: [waits] } : {}) });
        },
        coordinator: (machine, body) => coordinatorDoor!(machine, body),
        swarm: (machine, body) => farSwarmAnswer(swarmCtx, machine, body),
      },
      machineUpdate: {
        read: () => updates.machineRead(),
        start: () => updates.machineStart(),
      },
      doorTimers: options.doorTimers,
      // The door published again by itself (Tailscale came back): the windows' machines block loses its reason.
      // Linked machines dial again on their own (their back-off is 30 s at most).
      onDoorRepublished: () => machines?.machinesChanged(),
    });
    phones = devices;
    usageTick = () => usage.tick();
    // Worked out once, a minute after the start (the first report waits five at least), from memory: no thread is read.
    usagePrepare = setTimeout(() => {
      try {
        store.prepareUsageFacts();
      } catch {
        // Worked out on first use instead.
      }
    }, USAGE_PREPARE_MS);
    usagePrepare.unref?.();
    const holdsHere = (kind: HeldKind, id: string) =>
        kind === "projects" ? store.project(id) !== null : kind === "attachments" ? store.attachment(id) !== null : kind === "annotations" ? store.annotation(id) !== null : kind === "cards" ? store.card(id) !== null : store.message(id) !== null;
    machines = createInboxMachines({
      // Where a reply went is asked for as long as it is owed: forgotten, Codex here would run it too.
      outboxStillNeeds: (key) => {
        const wake = farWakeOfKey(key);
        return !!wake && !!store.pendingRepliesFor(new Set([wake.session]), { tags: true }).get(wake.session)?.some((item) => item.id === wake.reply);
      },
      ownStepsWatched: () => outsideWatchChanged(),
      ownFilesShown: (ids) => ids.forEach((id) => fileLive.again(id)),
      dataDir,
      serverSession,
      follows,
      computerName: devices.machineDoor.computerName,
      door: devices.machineDoor,
      windowPort: () => port,
      // The window's own address (start-time, as the canonical redirect reads it): its configured *.localhost name counts.
      windowHost: () => (baseUrl ? new URL(baseUrl).hostname : null),
      // Under the test sandbox only: the way back handed to an Inbox on this computer, one it cannot reach (WSL to Windows).
      ...(process.env.PLANNOTATOR_TEST_SANDBOX && /^\d{1,5}$/.test(process.env.PLANNOTATOR_TEST_WAY_BACK_PORT ?? "")
        ? { wayBackPort: () => Number(process.env.PLANNOTATOR_TEST_WAY_BACK_PORT) }
        : {}),
      readBody,
      json,
      knownSession: (session) => live.hostOf(session) !== null || store.lastThreadOf(session) !== null,
      holds: holdsHere,
      ownVersions: () => ({ current: version, latest: updates.knownLatest() }),
      gridOn,
      canvasOn: () => canvasCap.on(),
      windows,
      coordinatorOn: () => coordinatorOn(),
      coordinatorThreadsThere,
      onLinked: (machine) => farTakeBack.relinked(machine),
      onLinks: (linked, added) => {
        linkedIds = linked;
        store.dropT3HeldAway(linked);
        if (added) {
          farWakes.tellAgain(added);
          for (const one of [...farSaid.keys()]) if (one.startsWith(`${added} `)) farSaid.delete(one);
          // Taken while the link was gone: that computer was never told.
          for (const far of farWakes.takenOf(added)) tellFarDelivered(far, far.session);
        } else for (const wake of [codexWake, antigravityWake, qwenWake]) void wake.sweep();
      },
      onDeliveries: ({ labels, sessions, agents, moved }) => tellDeliveries(labels, sessions, agents, null, { moved }),
      // As a compose draft saved here: the windows read their Drafts again.
      onDraftsKept: () => {
        tellDraft(null);
      },
      showArchivedSaid: (value) => {
        try {
          showArchived.adopt(value);
        } catch {
          // config.json could not be written: this machine keeps its own switch until the next read.
        }
      },
      inboxes: inboxesLinked,
      marks: () => linkedMarks(store),
      rulesSaid: (machine: string, value: SharedRules) => {
        try {
          rulesShared.adopt(machine, value);
        } catch {
          // config.json could not be written: this machine keeps its own rules until the next read.
        }
      },
      reactionsSaid: (value) => {
        try {
          adoptReactions(value);
        } catch {
          // config.json could not be written: this machine keeps its own emoji until the next read.
        }
      },
      // Each flip newer than this computer's is taken (inbox-capability-set.ts); a switch not saved stays until the next read.
      capabilitySetSaid: (value) => void capabilitySet.take(value).catch(() => {}),
      sentFrom: sentFromOf,
      fromPhone: phonesDoor,
      onPush: (machine, summary) => {
        if (store.hasMessage(summary.thread_id) || store.hasMessage(summary.message_id)) return;
        phoneLinked?.pushed(machine, summary);
        void relay?.pushFar(summary);
      },
      timings: options.machineLinkTimings,
    });
    phoneLinked = createInboxPhoneLinked({
      storeDir: store.dir,
      selfId: () => machines.selfId,
      peers: machines.peerLinks,
      nameOf: machines.nameOf,
      holds: holdsHere,
      liveHere: (session) => live.hostOf(session) !== null,
      held: machines.heldWrite,
      heldWrites: machines.heldWrites,
      dismiss: machines.dismissHeld,
      find: machines.readThread,
      tags: () => inboxMachineTags(machines.selfId, store.shownTags(), machines.tagLists()),
    });
    store.inboxes.self = machines.selfId;
    store.inboxes.start();
    store.inboxes.on = onceATurn(() => loadConfig().inboxMultipleInboxes !== false);
    store.inboxes.links = placementLinks({
      store,
      coordinators: () => coordinators.list(),
      combined: combine.threadsOf,
      inboxesOf: machines.inboxesOf,
      follow: machines.follow,
      followAll: (key, ask) => {
        for (const { id } of machines.peerLinks()) machines.follow(id, key, ask);
      },
    });
    relay = createInboxRelay({
      dataDir,
      store,
      devices: devices.devices,
      payload: eventPayload,
      payloadParts: (line: InboxLine | InboxStoredMessageLine) => inboxEventPayloadParts(store, line),
      apply: devices.asDevice,
      dropDevice: devices.dropDevice,
      account: plannotatorAccount,
      phones: phonesOn,
      ...pushFacts,
      farWaiting: () => inboxWaitingRows(machines.rows(), new Set()),
      agents: {
        apply: (deviceId, request, commandId) => agentDoor.asAgent(deviceId, request, commandId),
        signalsFor: (line) => agentSignalsFor(line),
      },
    });
    relay.start();
    // With Phones off, only while a machine is linked.
    devices.startTailnet();
    if (phonesOn) devices.startLan();
    machines.start();
    farTakeBack.catchUp();
  }
  alertHold.start();
  later.start();

  updates.start();
  // An Inbox whose data folder was removed (a test's temp dir, an uninstall that could not reach it, a person deleting ~/.plannotator/inbox) is found by no
  // agent and keeps no store; it must not run on headless for days. Two misses in a row; an unknown answer leaves the count as it is. A timer: it cannot end an
  // Inbox stuck in a synchronous loop, only one whose event loop still turns.
  let dataMisses = 0;
  const dataCheck = setInterval(() => {
    if (stopped) return;
    const probe = syncSection("timer:data-check", () => probeInboxData(dataDir, serverSession));
    if (probe.state === "unknown") return;
    dataMisses = probe.state === "gone" ? dataMisses + 1 : 0;
    if (probe.state !== "gone" || dataMisses < 2) return;
    // Stop first: a write to a stderr that is gone must not keep it running.
    stop();
    try {
      process.stderr.write(`Plannotator Inbox: ${probe.reason}; stopped.\n`);
      if (tailnetStopFailedPort !== null) {
        process.stderr.write(`The tailnet address could not be taken down; run "tailscale serve --https=${tailnetStopFailedPort} off".\n`);
      }
    } catch {
      // Nowhere to say it.
    }
    options.onDataGone?.(probe.reason);
  }, options.dataCheckMs ?? INBOX_DATA_CHECK_MS);
  (dataCheck as { unref?: () => void }).unref?.();
  // Every known project's `origin`, after the server is listening; the cache
  // runs at most a few gits at once and queues the rest.
  setTimeout(() => {
    if (stopped) return;
    for (const project of store.allProjects()) void repos.refresh(project.root).then(learnGitlabRemote);
    repoReadsBegun = true;
    // Once: an earlier Inbox's folder project for a checkouts folder goes into its repository's project, by
    // Combine projects' own write (inbox-checkout-folders.ts). One debug line per fold.
    void foldCheckoutFolderProjects({
      store,
      ...(options.projectRootGit ? { git: options.projectRootGit } : {}),
      // The same home the sends' resolver keeps apart (projectRootHome in tests).
      home: projectRoots.home,
      log: (fold) => debugLog?.note("project_folded", fold),
    }).catch(() => {});
    // A set-aside note a stop interrupted (marked read, then the Inbox went away within the Undo window).
    for (const threadId of store.setAsideDue(setAsideDelayMs)) tellSetAside(threadId);
    for (const threadId of store.setAsideDue(0)) scheduleSetAside(threadId);
    // An ack a stop interrupted inside its Undo window.
    settleAcks();
    if (store.acksPending() > 0 || store.looksPending()) scheduleAckSettle();
    // An action item's Done a stop interrupted inside its Undo window.
    settleActions();
    if (store.actionsPending() > 0) scheduleActionSettle();
    // A hand-off a stop interrupted inside its Undo window.
    settleHandoffs();
    if (store.handoffsPending() > 0) scheduleHandoffSettle();
  }, 0);

  // Old record versions dropped in the background, a project at a time, in a child at low priority (inbox-compact.ts).
  const stopCompaction = startInboxCompaction(store, {
    version,
    log: (event, data) => {
      if (event === "compacted") indexSaves.stale();
      debugLog?.note(event, data);
    },
  });

  let stopped = false;
  /** The tailnet port whose take-down failed at the stop, for the data-gone message. */
  let tailnetStopFailedPort: number | null = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(lazyAssetWarm);
    clearTimeout(usagePrepare);
    stopImageCopies();
    folderGate?.stop();
    removeFolderGate?.();
    stopCompaction();
    stopLoopWatch?.();
    releasePerfPhases?.();
    // The debug log's kept lines go in now (it keeps lines in memory for a moment).
    debugLog?.close();
    // Recent activity's notes waiting for their write go in now too (acted.ts).
    acted.flush();
    clearInterval(dataCheck);
    clearInterval(threadSweep);
    indexSaves.stop();
    windows.stop();
    liveSites.stop();
    for (const timer of setAsideTimers) clearTimeout(timer);
    setAsideTimers.clear();
    artifactActions.stop();
    connectStop.abort();
    updates.stop();
    search.dispose();
    skillsCache.stop();
    // No capture writes after stop (a restart to update starts the next binary on this store).
    imageCapture.stop();
    clearInterval(uploadSweep);
    compose.stopSweep();
    stopPinEvents();
    stopDeletionEvents();
    stopPriorityEvents();
    stopThreadTagEvents();
    stopProjectTagEvents();
    stopArtifactPinEvents();
    snoozes.stop();
    clearInterval(restartWatch);
    stopDeliveryWatch();
    deliveriesTimer?.();
    codexRollouts.stop();
    codexTurnWords.stop();
    clearInterval(autoSendWatch);
    unsubscribeWaits();
    unsubscribeFarTags();
    unsubscribeListLines();
    scheduled.stop();
    later.stop();
    superThreads?.stop();
    launch.stop();
    fileLive.stop();
    unsubscribeSubagents();
    subagents.close();
    launchBoat.close();
    rex.close();
    unsubscribeLaunchTip();
    unsubscribeOwnStarts();
    ownStarts.close();
    unsubscribeCoordinatorGhost();
    unsubscribeConnectPill();
    // Every `:::run` still running stops with the Inbox: no command outlives it.
    runRoutes.stop();
    combine.close();
    codexWake.stop();
    qwenWake.stop();
    t3ReachStopped = true;
    t3Reach?.stop();
    t3Wake.stop();
    t3Local.stop();
    antigravityWake.stop();
    antigravityHandovers.stop();
    antigravityOpen.stop();
    vibeWake.stop();
    antigravityStartedWake.stop();
    museStartedWake.stop();
    grokStartedWake.stop();
    acpTableStartedWake.stop();
    claudeBoatWake.stop();
    conductorWake.stop();
    orcaWake.stop();
    cloudWake.stop();
    voice.stop();
    codexAccount.stop();
    codexAccounts.stop();
    // An answer in progress is saved. Open clients lose the connection (the force below cuts their
    // `closing` short); one that polls the next Inbox gets a 404, and stops.
    ask.stop();
    antigravitySide.stop();
    // No judgment written after stop, and no agent left running.
    pullRisk.stop();
    pullRiskAuto?.stop();
    shipWatch.close();
    shipIt.close();
    doneRemind.close();
    pullEnds.close();
    store.flushDoneMarks();
    unsubscribeCoordinatorWatch();
    unsubscribeCoordinatorSwitch();
    unsubscribePlanLimits();
    unsubscribeBrought();
    coordinatorBrought.stop();
    standIns.stop();
    coordinatorWatch?.close();
    clearInterval(linkedTimer);
    coordinatorMadeNotes?.close();
    coordinatorSwitch?.close();
    void mcp.close().catch(() => {});
    server.stop(true);
    // The tailnet mapping and the door listener, the Wi-Fi listener and its
    // Bonjour record, before a restart starts the new run.
    machines?.stop();
    phones?.stopTailnet();
    phones?.stopLan();
    alertHold.stop();
    relay?.stop();
    // Over your tailnet: the mapping and the tailnet-only listener, before a restart starts the new run.
    tailnetStopFailedPort = tailscale.stop().failedPort;
    cfAccess?.stop();
  };

  return { port, url: baseUrl, token, serverSession, portChanged, store, registry, tailscale, runSteps, connectAgents, search: search.index, imageCapture, codexWake, liveSites: { running: liveSites.running, sweep: liveSites.sweep }, qwenWake, uploadsSwept, t3Wake, antigravityWake, cloudWake, coordinatorList, settled: launch.settled, stop };
}

/** Print where the Inbox is, and open it when a person asked for it. */
export async function handleInboxServerReady(
  inbox: Pick<InboxServer, "url" | "portChanged" | "registry">,
  options: { open: boolean },
): Promise<void> {
  process.stderr.write(`Plannotator Inbox: ${inbox.url}\n`);
  const moved = inboxPortMovedLine(inbox.registry);
  if (moved) process.stderr.write(`${moved}\n`);
  if (inbox.portChanged) {
    process.stderr.write("The Inbox's port changed since its last run; allow notifications again when the page asks.\n");
  }
  if (options.open && process.env.PLANNOTATOR_SKIP_BROWSER_OPEN !== "1") await openBrowser(inbox.url);
}


/** POST /api/inbox/agents/seen's fields: what the window's line showed. null: malformed. */
function seenFields(body: Record<string, unknown>): { reportAt?: string | null; notes?: InboxNoteAutoAdd[] } | null {
  const out: { reportAt?: string | null; notes?: InboxNoteAutoAdd[] } = {};
  if ("report_at" in body) {
    if (body.report_at !== null && typeof body.report_at !== "string") return null;
    out.reportAt = body.report_at as string | null;
  }
  if ("notes" in body) {
    const notes = body.notes;
    if (!Array.isArray(notes)) return null;
    if (!notes.every((note) => !!note && typeof note === "object" && typeof (note as InboxNoteAutoAdd).agent === "string" && typeof (note as InboxNoteAutoAdd).path === "string")) return null;
    out.notes = notes.map((note: InboxNoteAutoAdd) => ({ agent: note.agent, path: note.path }));
  }
  return out;
}
